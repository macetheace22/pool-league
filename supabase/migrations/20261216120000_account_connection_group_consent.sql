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
  v_creator uuid;
  v_other uuid;
begin
  perform set_config('app.account_history_share_authorized', 'true', true);
  for v_group in
    select g.*
    from public.account_connection_history_groups g
    join public.account_connections c on c.id = g.connection_id
    where g.connection_id = p_connection_id
      and c.status = 'connected'
      and g.requester_approved
      and g.recipient_approved
      and g.shared_at is null
    order by g.identity_key
    for update of g
  loop
    -- Share only the exact opponent and match IDs persisted for this mutually
    -- approved identity group. No name or player-number fallback grants access.
    for v_creator, v_other in
      select o.created_by,
        case when o.created_by = c.profile_low_id then c.profile_high_id
             else c.profile_low_id end
      from public.practice_opponents o
      join public.account_connections c on c.id = p_connection_id
      where o.id = any(coalesce(v_group.opponent_ids, '{}'::uuid[]))
        and o.created_by in (c.profile_low_id, c.profile_high_id)
        and (o.linked_profile_id is null or o.linked_profile_id =
          case when o.created_by = c.profile_low_id then c.profile_high_id else c.profile_low_id end)
    loop
      update public.practice_opponents
      set linked_profile_id = v_other
      where id = any(coalesce(v_group.opponent_ids, '{}'::uuid[]))
        and created_by = v_creator and linked_profile_id is null;

      update public.practice_games g
      set shared_with_profile_id = v_other
      where g.id = any(coalesce(v_group.match_ids, '{}'::uuid[]))
        and g.created_by = v_creator and g.practice_type = 'opponent'
        and (g.shared_with_profile_id is null or g.shared_with_profile_id = v_other);
    end loop;

    insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
    select g.id, g.created_by, 'creator_side', now()
    from public.practice_games g
    join public.account_connections c on c.id = p_connection_id
    where g.id = any(coalesce(v_group.match_ids, '{}'::uuid[]))
      and g.created_by in (c.profile_low_id, c.profile_high_id)
      and g.practice_type = 'opponent'
      and (g.shared_with_profile_id is null or g.shared_with_profile_id =
        case when g.created_by = c.profile_low_id then c.profile_high_id else c.profile_low_id end)
    on conflict (practice_game_id, profile_id) do update
      set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);

    insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
    select g.id,
      case when g.created_by = c.profile_low_id then c.profile_high_id else c.profile_low_id end,
      'opponent_side', now()
    from public.practice_games g
    join public.account_connections c on c.id = p_connection_id
    where g.id = any(coalesce(v_group.match_ids, '{}'::uuid[]))
      and g.created_by in (c.profile_low_id, c.profile_high_id)
      and g.practice_type = 'opponent'
      and (g.shared_with_profile_id is null or g.shared_with_profile_id =
        case when g.created_by = c.profile_low_id then c.profile_high_id else c.profile_low_id end)
    on conflict (practice_game_id, profile_id) do update
      set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);

    update public.practice_dno_progressions d
    set history_shared_at = coalesce(d.history_shared_at, now())
    where d.created_by in (
        select c.profile_low_id from public.account_connections c where c.id = p_connection_id
        union
        select c.profile_high_id from public.account_connections c where c.id = p_connection_id
      )
      and (
        d.opponent_id = any(coalesce(v_group.opponent_ids, '{}'::uuid[]))
        or exists (
          select 1 from public.practice_games g
          where g.dno_progression_id = d.id
            and g.id = any(coalesce(v_group.match_ids, '{}'::uuid[]))
        )
      )
      and d.participant_low_id in (
        select c.profile_low_id from public.account_connections c where c.id = p_connection_id
        union
        select c.profile_high_id from public.account_connections c where c.id = p_connection_id
      )
      and d.participant_high_id in (
        select c.profile_low_id from public.account_connections c where c.id = p_connection_id
        union
        select c.profile_high_id from public.account_connections c where c.id = p_connection_id
      );

    update public.account_connection_history_groups
    set shared_at = now()
    where id = v_group.id;
  end loop;
  perform set_config('app.account_history_share_authorized', 'false', true);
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


-- Keep the second participant's consent task visible even when the account
-- connection itself was completed by reciprocal Account Code entry.
create or replace function public.list_account_connection_tasks()
returns table(
  task_id uuid,
  task_type text,
  task_status text,
  connection_id uuid,
  requested_by uuid,
  other_profile_id uuid,
  other_name text,
  other_username text,
  match_count integer,
  history_preview jsonb,
  direction text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_connections as (
    select c.*, false as consent_only
    from public.account_connections c
    where (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
      and c.status = 'pending'
    union all
    select c.*, true as consent_only
    from public.account_connections c
    where (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
      and c.status = 'connected'
      and exists (
        select 1 from public.account_connection_history_groups g
        where g.connection_id = c.id
          and g.shared_at is null
          and (
            ((select auth.uid()) = c.requested_by and not g.requester_approved)
            or ((select auth.uid()) <> c.requested_by and not g.recipient_approved)
          )
      )
  )
  select c.id, 'connection'::text,
    case when c.consent_only then 'history_consent' else c.status end,
    c.id, c.requested_by,
    case when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end,
    coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username),
    p.username,
    coalesce((
      select sum(cardinality(g.match_ids))::integer
      from public.account_connection_history_groups g
      where g.connection_id = c.id and g.shared_at is null
    ), c.history_match_count, 0),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'identity_key', g.identity_key,
        'identity_name', g.identity_name,
        'match_count', cardinality(g.match_ids),
        'requester_approved', g.requester_approved,
        'recipient_approved', g.recipient_approved,
        'examples', '[]'::jsonb
      ) order by g.identity_name)
      from public.account_connection_history_groups g
      where g.connection_id = c.id and g.shared_at is null
    ), '[]'::jsonb),
    case
      when c.consent_only then 'incoming'
      when c.requested_by = (select auth.uid()) then 'outgoing'
      else 'incoming'
    end,
    c.created_at
  from visible_connections c
  join public.profiles p on p.id = case
    when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end
  order by c.created_at desc;
$$;

revoke all on function public.list_account_connection_tasks() from public, anon;
grant execute on function public.list_account_connection_tasks() to authenticated;
