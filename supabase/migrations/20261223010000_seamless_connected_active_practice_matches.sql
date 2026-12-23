-- Seamless account connections: automatically share eligible active Practice matches.
-- Completed Practice history remains governed by the existing mutual-consent flow.
-- IBA player numbers are a preferred identifier, not a prerequisite.

create or replace function private.practice_name_match_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when lower(regexp_replace(trim(coalesce(p_name, '')), '\\s+', ' ', 'g')) = '' then ''
    else
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  lower(regexp_replace(trim(coalesce(p_name, '')), '\\s+', ' ', 'g')),
                  '^mike ', 'michael '
                ),
                '^bill ', 'william '
              ),
              '^bob ', 'robert '
            ),
            '^jimmy? ', 'james '
          ),
          '^tommy? ', 'thomas '
        ),
        '^dick ', 'richard '
      )
  end;
$$;

revoke all on function private.practice_name_match_key(text) from public, anon, authenticated;


-- Attach a manually entered opponent to a connected account when the identity
-- is unambiguous. Prefer the official player number; otherwise use a unique
-- normalized full-name match (including common first-name variants).
create or replace function public.attach_connected_practice_opponent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linked_profile_id uuid;
  v_player_profile_id uuid;
  v_player_match_count integer := 0;
  v_name_profile_id uuid;
  v_name_match_count integer := 0;
  v_opponent_name text;
begin
  if new.practice_type <> 'opponent' then
    return new;
  end if;

  if new.opponent_id is not null then
    select o.linked_profile_id,
      coalesce(
        nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
        nullif(trim(o.name), ''),
        nullif(trim(new.opponent_name), '')
      )
    into v_linked_profile_id, v_opponent_name
    from public.practice_opponents o
    where o.id = new.opponent_id
      and o.created_by = new.created_by;
  end if;

  v_opponent_name := coalesce(nullif(trim(v_opponent_name), ''), nullif(trim(new.opponent_name), ''));

  if nullif(trim(new.opponent_player_num), '') is not null then
    select count(*)::integer, (array_agg(p.id order by p.id))[1]
      into v_player_match_count, v_player_profile_id
    from public.profiles p
    where p.player_num = trim(new.opponent_player_num)
      and p.is_active is true
      and p.id <> new.created_by;
    if v_player_match_count <> 1 then
      v_player_profile_id := null;
    end if;
  end if;

  if nullif(v_opponent_name, '') is not null then
    select count(*)::integer, (array_agg(p.id order by p.id))[1]
      into v_name_match_count, v_name_profile_id
    from public.profiles p
    where p.is_active is true
      and p.id <> new.created_by
      and private.practice_name_match_key(concat_ws(' ', p.first_name, p.last_name))
          = private.practice_name_match_key(v_opponent_name)
      and private.practice_name_match_key(v_opponent_name) <> ''
      and (
        select count(*)
        from public.profiles p2
        where p2.is_active is true
          and private.practice_name_match_key(concat_ws(' ', p2.first_name, p2.last_name))
              = private.practice_name_match_key(v_opponent_name)
      ) = 1;
    if v_name_match_count <> 1 then
      v_name_profile_id := null;
    end if;
  end if;

  if v_linked_profile_id is not null
     and v_player_profile_id is not null
     and v_linked_profile_id <> v_player_profile_id then
    raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
  end if;

  if v_linked_profile_id is not null
     and v_name_profile_id is not null
     and v_linked_profile_id <> v_name_profile_id then
    raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
  end if;

  if v_player_profile_id is not null
     and v_name_profile_id is not null
     and v_player_profile_id <> v_name_profile_id then
    raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
  end if;

  v_linked_profile_id := coalesce(v_linked_profile_id, v_player_profile_id, v_name_profile_id);

  if v_linked_profile_id is not null
     and exists (
       select 1
       from public.account_connections c
       where c.status = 'connected'
         and new.created_by in (c.profile_low_id, c.profile_high_id)
         and v_linked_profile_id in (c.profile_low_id, c.profile_high_id)
     ) then
    if new.shared_with_profile_id is null then
      new.shared_with_profile_id := v_linked_profile_id;
    elsif new.shared_with_profile_id <> v_linked_profile_id then
      raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
    end if;
  else
    new.shared_with_profile_id := null;
  end if;

  return new;
end;
$$;


-- Share only unfinished opponent matches after both accounts are connected.
-- This helper is called by the connection trigger and once for existing pairs.
create or replace function private.share_active_connected_practice_matches(
  p_profile_low_id uuid,
  p_profile_high_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shared_count integer := 0;
begin
  if p_profile_low_id is null or p_profile_high_id is null
     or p_profile_low_id = p_profile_high_id then
    return 0;
  end if;

  if not exists (
    select 1
    from public.account_connections c
    where c.profile_low_id = p_profile_low_id
      and c.profile_high_id = p_profile_high_id
      and c.status = 'connected'
  ) then
    return 0;
  end if;

  perform set_config('app.account_history_share_authorized', 'true', true);

  with candidate_matches as (
    select
      g.id,
      case when g.created_by = p_profile_low_id
        then p_profile_high_id else p_profile_low_id end as other_profile_id,
      coalesce(
        nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
        nullif(trim(o.name), ''),
        nullif(trim(g.opponent_name), '')
      ) as opponent_name
    from public.practice_games g
    left join public.practice_opponents o
      on o.id = g.opponent_id
     and o.created_by = g.created_by
    where g.practice_type = 'opponent'
      and g.created_by in (p_profile_low_id, p_profile_high_id)
      and g.created_by <> case when g.created_by = p_profile_low_id
        then p_profile_high_id else p_profile_low_id end
      and g.shared_with_profile_id is null
      and g.completed_at is null
      and g.winner is null
  ),
  matched as (
    select cm.id, cm.other_profile_id
    from candidate_matches cm
    join public.profiles other_profile
      on other_profile.id = cm.other_profile_id
     and other_profile.is_active is true
    join public.practice_games g on g.id = cm.id
    where case
      when nullif(trim(g.opponent_player_num), '') is not null
       and (
         select count(*) from public.profiles p
         where p.is_active is true
           and p.player_num = g.opponent_player_num
       ) = 1
      then g.opponent_player_num = other_profile.player_num
      else (
        private.practice_name_match_key(cm.opponent_name) <> ''
        and private.practice_name_match_key(cm.opponent_name)
            = private.practice_name_match_key(concat_ws(' ', other_profile.first_name, other_profile.last_name))
        and (
          select count(*)
          from public.profiles p
          where p.is_active is true
            and private.practice_name_match_key(concat_ws(' ', p.first_name, p.last_name))
                = private.practice_name_match_key(cm.opponent_name)
        ) = 1
      )
    end
  )
  update public.practice_games g
  set shared_with_profile_id = m.other_profile_id
  from matched m
  where g.id = m.id
    and g.shared_with_profile_id is null
    and g.completed_at is null
    and g.winner is null;

  get diagnostics v_shared_count = row_count;

  perform set_config('app.account_history_share_authorized', 'false', true);
  return v_shared_count;
end;
$$;

revoke all on function private.share_active_connected_practice_matches(uuid, uuid) from public, anon, authenticated;


-- A connection becoming active is the single event that makes eligible active
-- Practice matches visible to both participants.
create or replace function private.on_account_connection_connected()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'connected' then
    if tg_op = 'INSERT' then
      perform private.share_active_connected_practice_matches(new.profile_low_id, new.profile_high_id);
    elsif old.status is distinct from new.status then
      perform private.share_active_connected_practice_matches(new.profile_low_id, new.profile_high_id);
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.on_account_connection_connected() from public, anon, authenticated;

drop trigger if exists account_connection_share_active_practice on public.account_connections;
create trigger account_connection_share_active_practice
after insert or update of status on public.account_connections
for each row
execute function private.on_account_connection_connected();


-- Existing connected pairs receive the same active-match treatment once.
do $$
declare
  v_connection record;
begin
  for v_connection in
    select c.profile_low_id, c.profile_high_id
    from public.account_connections c
    where c.status = 'connected'
  loop
    perform private.share_active_connected_practice_matches(
      v_connection.profile_low_id,
      v_connection.profile_high_id
    );
  end loop;
end;
$$;
