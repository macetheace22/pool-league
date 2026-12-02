-- Shared DNO progression creation.
-- One active progression belongs to the participant pair, not to the account
-- that happened to start the next match. The pair is resolved from linked
-- profile identities and guarded by a transaction advisory lock so two
-- participants cannot create competing active progressions concurrently.

drop function if exists public.get_or_create_dno_progression(text, uuid, text, numeric);
create or replace function public.get_or_create_dno_progression(
  p_opponent_player_num text default null,
  p_opponent_id uuid default null,
  p_opponent_name text default null,
  p_starting_amount numeric default null
)
returns public.practice_dno_progressions
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_caller_player_num text;
  v_opponent_profile_id uuid;
  v_opponent_resolved_player_num text;
  v_existing public.practice_dno_progressions%rowtype;
  v_created public.practice_dno_progressions%rowtype;
  v_pair_key text;
begin
  if v_caller is null then
    raise exception 'Not authenticated';
  end if;

  if p_starting_amount is null or p_starting_amount <= 0 then
    raise exception 'A valid DNO starting amount is required';
  end if;

  select player_num
    into v_caller_player_num
  from public.profiles
  where id = v_caller
    and is_active is true;

  if not found then
    raise exception 'Caller profile not found or inactive';
  end if;

  if p_opponent_player_num is null and p_opponent_id is null then
    raise exception 'A DNO opponent is required';
  end if;

  if p_opponent_id is not null then
    select o.linked_profile_id
      into v_opponent_profile_id
    from public.practice_opponents o
    where o.id = p_opponent_id
      and o.created_by = v_caller;

    if not found then
      raise exception 'Practice opponent not found or access denied';
    end if;

    if v_opponent_profile_id is not null then
      select player_num
        into v_opponent_resolved_player_num
      from public.profiles
      where id = v_opponent_profile_id
        and is_active is true;

      if v_opponent_resolved_player_num is null then
        raise exception 'Linked opponent profile not found or inactive';
      end if;
    end if;
  else
    select id, player_num
      into v_opponent_profile_id, v_opponent_resolved_player_num
    from public.profiles
    where player_num = p_opponent_player_num
      and is_active is true
      and id <> v_caller
    limit 1;

    if v_opponent_profile_id is null then
      raise exception 'Opponent profile not found or inactive';
    end if;
  end if;

  -- For linked participants, canonicalize the pair so Bill->Jason and
  -- Jason->Bill use exactly the same lock and lookup key.
  if v_opponent_profile_id is not null then
    v_pair_key := 'profile:' ||
      least(v_caller::text, v_opponent_profile_id::text) || ':' ||
      greatest(v_caller::text, v_opponent_profile_id::text);
  else
    v_pair_key := 'player:' ||
      least(v_caller_player_num, coalesce(p_opponent_player_num, v_opponent_resolved_player_num)) || ':' ||
      greatest(v_caller_player_num, coalesce(p_opponent_player_num, v_opponent_resolved_player_num));
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_pair_key, 0));

  if v_opponent_profile_id is not null then
    select p.*
      into v_existing
    from public.practice_dno_progressions p
    where p.status = 'active'
      and (
        (p.created_by = v_caller and (
          p.opponent_player_num = v_opponent_resolved_player_num
          or p.opponent_id in (
            select o.id
            from public.practice_opponents o
            where o.created_by = v_caller
              and o.linked_profile_id = v_opponent_profile_id
          )
        ))
        or
        (p.created_by = v_opponent_profile_id
         and p.opponent_player_num = v_caller_player_num)
      )
    order by p.created_at desc
    limit 1;
  else
    select p.*
      into v_existing
    from public.practice_dno_progressions p
    where p.created_by = v_caller
      and p.status = 'active'
      and (
        p.opponent_player_num = p_opponent_player_num
        or p.opponent_id = p_opponent_id
      )
    order by p.created_at desc
    limit 1;
  end if;

  if found then
    return v_existing;
  end if;

  insert into public.practice_dno_progressions (
    created_by,
    opponent_player_num,
    opponent_id,
    opponent_name,
    starting_amount,
    current_earned,
    status
  )
  values (
    v_caller,
    coalesce(v_opponent_resolved_player_num, p_opponent_player_num),
    p_opponent_id,
    coalesce(p_opponent_name, 'Opponent'),
    p_starting_amount,
    0,
    'active'
  )
  returning * into v_created;

  return v_created;
end;
$function$;

revoke all on function public.get_or_create_dno_progression(text, uuid, text, numeric) from public, anon;
grant execute on function public.get_or_create_dno_progression(text, uuid, text, numeric) to authenticated;

-- Reconcile the currently observed duplicate case conservatively. If a
-- duplicate active progression has no matches while its reciprocal progression
-- owns matches, end only the empty duplicate. No match, score, wager, or result
-- row is deleted or changed.
do $$
declare
  v_row record;
begin
  for v_row in
    select p.id, p.created_by, p.current_earned
    from public.practice_dno_progressions p
    where p.status = 'active'
      and not exists (
        select 1
        from public.practice_games g
        where g.dno_progression_id = p.id
      )
      and exists (
        select 1
        from public.practice_dno_progressions q
        join public.profiles owner_profile on owner_profile.id = p.created_by
        where q.status = 'active'
          and q.id <> p.id
          and q.created_by <> p.created_by
          and q.opponent_player_num = owner_profile.player_num
          and p.opponent_player_num = (
            select qp.player_num
            from public.profiles qp
            where qp.id = q.created_by
          )
          and exists (
            select 1
            from public.practice_games g2
            where g2.dno_progression_id = q.id
          )
      )
  loop
    update public.practice_dno_progressions
    set status = 'ended',
        final_result = v_row.current_earned,
        ended_at = now(),
        updated_at = now()
    where id = v_row.id
      and status = 'active';
  end loop;
end
$$;
