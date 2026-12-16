-- Require explicit, independent consent for each legacy practice identity group.
-- The original bulk-share implementation is retained privately for one approved group
-- at a time; all existing callers now pass through the group-consent gate.

create table if not exists public.account_connection_history_groups (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.account_connections(id) on delete cascade,
  identity_key text not null,
  identity_name text not null,
  match_ids uuid[] not null default '{}',
  opponent_ids uuid[] not null default '{}',
  requester_approved boolean not null default false,
  recipient_approved boolean not null default false,
  shared_at timestamptz,
  created_at timestamptz not null default now(),
  unique (connection_id, identity_key),
  check (cardinality(match_ids) > 0)
);

alter table public.account_connection_history_groups enable row level security;
revoke all on public.account_connection_history_groups from public, anon, authenticated;

-- Preserve the vetted row-sharing implementation, but make the public/internal
-- entry point share only groups approved by both account holders.
alter function private.share_account_connection_history(uuid)
  rename to share_account_connection_history_legacy;

create or replace function private.share_account_connection_history(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.account_connection_history_groups%rowtype;
  v_original_opponents uuid[];
  v_original_games uuid[];
begin
  select c.legacy_opponent_ids, c.legacy_practice_game_ids
    into v_original_opponents, v_original_games
  from public.account_connections c
  where c.id = p_connection_id and c.status = 'connected'
  for update;
  if not found then raise exception 'ACCOUNT_NOT_CONNECTED'; end if;

  for v_group in
    select g.*
    from public.account_connection_history_groups g
    where g.connection_id = p_connection_id
      and g.requester_approved
      and g.recipient_approved
      and g.shared_at is null
    order by g.identity_key
    for update
  loop
    update public.account_connections
    set legacy_opponent_ids = v_group.opponent_ids,
        legacy_practice_game_ids = v_group.match_ids
    where id = p_connection_id;

    perform private.share_account_connection_history_legacy(p_connection_id);

    update public.account_connection_history_groups
    set shared_at = now()
    where id = v_group.id;
  end loop;

  update public.account_connections
  set legacy_opponent_ids = coalesce(v_original_opponents, '{}'),
      legacy_practice_game_ids = coalesce(v_original_games, '{}')
  where id = p_connection_id;
end;
$$;

revoke all on function private.share_account_connection_history(uuid) from public, anon, authenticated;

-- Populate the immutable server-derived match membership once, then record the
-- caller's selections. The client submits identity keys only, never match IDs.
create or replace function public.approve_account_connection_history_groups(
  p_connection_id uuid,
  p_identity_keys text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_connection public.account_connections%rowtype;
  v_requester boolean;
  v_group_count integer := 0;
  v_shared_count integer := 0;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  select * into v_connection
  from public.account_connections c
  where c.id = p_connection_id
    and v_me in (c.profile_low_id, c.profile_high_id)
  for update;
  if not found then raise exception 'CONNECTION_NOT_FOUND'; end if;

  v_requester := (v_me = v_connection.requested_by);

  -- Build the authoritative grouping from the server's candidate ID arrays.
  -- Names/player numbers only classify candidates; they do not authorize access.
  if not exists (
    select 1 from public.account_connection_history_groups g
    where g.connection_id = p_connection_id
  ) then
    with candidate_games as (
      select g.id, g.opponent_id, g.opponent_player_num,
        coalesce(
          nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
          nullif(trim(o.display_name), ''),
          nullif(trim(o.name), ''),
          case when g.opponent_player_num is not null then 'IBA player #' || g.opponent_player_num
               else 'Practice opponent' end
        ) as identity_name,
        case
          when coalesce(nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
                        nullif(trim(o.display_name), ''), nullif(trim(o.name), '')) is not null
          then 'name:' || lower(regexp_replace(trim(coalesce(
            nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
            nullif(trim(o.display_name), ''), nullif(trim(o.name), '')
          )), '\s+', ' ', 'g'))
          when g.opponent_player_num is not null then 'player:' || trim(g.opponent_player_num)
          else 'game:' || g.id::text
        end as identity_key
      from public.practice_games g
      left join public.practice_opponents o
        on o.id = g.opponent_id and o.created_by = g.created_by
      where g.practice_type = 'opponent'
        and g.created_by in (v_connection.profile_low_id, v_connection.profile_high_id)
        and (g.id = any(coalesce(v_connection.legacy_practice_game_ids, '{}'))
             or g.opponent_id = any(coalesce(v_connection.legacy_opponent_ids, '{}')))
        and (g.shared_with_profile_id is null or g.shared_with_profile_id =
          case when g.created_by = v_connection.profile_low_id
            then v_connection.profile_high_id else v_connection.profile_low_id end)
    )
    insert into public.account_connection_history_groups
      (connection_id, identity_key, identity_name, match_ids, opponent_ids)
    select p_connection_id, cg.identity_key, min(cg.identity_name),
      array_agg(distinct cg.id order by cg.id),
      coalesce(array_agg(distinct cg.opponent_id order by cg.opponent_id)
        filter (where cg.opponent_id is not null), '{}')
    from candidate_games cg
    group by cg.identity_key
    on conflict (connection_id, identity_key) do nothing;
  end if;

  -- Replace only this participant's prior choices. A choice from one account
  -- cannot set or clear the other account's approval.
  if v_requester then
    update public.account_connection_history_groups
    set requester_approved = identity_key = any(coalesce(p_identity_keys, '{}'))
    where connection_id = p_connection_id;
  else
    update public.account_connection_history_groups
    set recipient_approved = identity_key = any(coalesce(p_identity_keys, '{}'))
    where connection_id = p_connection_id;
  end if;

  select count(*) into v_group_count
  from public.account_connection_history_groups
  where connection_id = p_connection_id;

  if v_connection.status = 'connected' then
    perform private.share_account_connection_history(p_connection_id);
  end if;

  select count(*) into v_shared_count
  from public.account_connection_history_groups
  where connection_id = p_connection_id and shared_at is not null;

  return jsonb_build_object(
    'group_count', v_group_count,
    'shared_group_count', v_shared_count,
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'identity_key', g.identity_key,
        'identity_name', g.identity_name,
        'match_count', cardinality(g.match_ids),
        'requester_approved', g.requester_approved,
        'recipient_approved', g.recipient_approved,
        'shared', g.shared_at is not null
      ) order by g.identity_name)
      from public.account_connection_history_groups g
      where g.connection_id = p_connection_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.approve_account_connection_history_groups(uuid, text[]) from public, anon;
grant execute on function public.approve_account_connection_history_groups(uuid, text[]) to authenticated;

-- Expose the persisted exact group list to both participants on their pending task.
create or replace function public.list_account_connection_history_groups(p_connection_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  if not exists (
    select 1 from public.account_connections c
    where c.id = p_connection_id
      and v_me in (c.profile_low_id, c.profile_high_id)
  ) then raise exception 'CONNECTION_NOT_FOUND'; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'identity_key', g.identity_key,
      'identity_name', g.identity_name,
      'match_count', cardinality(g.match_ids),
      'requester_approved', g.requester_approved,
      'recipient_approved', g.recipient_approved,
      'shared', g.shared_at is not null
    ) order by g.identity_name)
    from public.account_connection_history_groups g
    where g.connection_id = p_connection_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_account_connection_history_groups(uuid) from public, anon;
grant execute on function public.list_account_connection_history_groups(uuid) to authenticated;
