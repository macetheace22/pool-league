-- Ensure both participants in a DNO use one shared active progression.
-- The unordered participant pair is locked with pg_advisory_xact_lock so two
-- accounts starting the same DNO concurrently cannot create duplicate rows.

create or replace function public.get_or_create_dno_progression(
  p_opponent_player_num text,
  p_opponent_id uuid,
  p_opponent_name text,
  p_starting_amount numeric
)
returns public.practice_dno_progressions
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_caller_player_num text;
  v_opponent_profile uuid;
  v_canonical_low text;
  v_canonical_high text;
  v_progression public.practice_dno_progressions%rowtype;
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
  where id = v_caller;

  -- Resolve the opponent profile from either a linked manual opponent or
  -- a player number. This lets either participant locate the same progression.
  if p_opponent_id is not null then
    select linked_profile_id
      into v_opponent_profile
    from public.practice_opponents
    where id = p_opponent_id
      and created_by = v_caller;
  end if;

  if v_opponent_profile is null and p_opponent_player_num is not null then
    select id
      into v_opponent_profile
    from public.profiles
    where player_num = p_opponent_player_num
      and id <> v_caller
      and is_active is true
    limit 1;
  end if;

  if v_opponent_profile is not null then
    select least(v_caller::text, v_opponent_profile::text),
           greatest(v_caller::text, v_opponent_profile::text)
      into v_canonical_low, v_canonical_high;
  else
    -- For an unlinked/manual opponent there is no second account identity yet.
    -- Preserve the existing creator/opponent identity model; this path is still
    -- protected against concurrent creation by creator + opponent identity.
    v_canonical_low := v_caller::text;
    v_canonical_high := coalesce(
      p_opponent_id::text,
      'player:' || coalesce(p_opponent_player_num, '')
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(v_canonical_low || ':' || v_canonical_high, 0)
  );

  -- First prefer the creator's active progression matching the opponent.
  select p.*
    into v_progression
  from public.practice_dno_progressions p
  where p.status = 'active'
    and p.created_by = v_caller
    and (
      (p.opponent_player_num is not null
       and p.opponent_player_num = p_opponent_player_num)
      or (p.opponent_id is not null
          and p.opponent_id = p_opponent_id)
      or (v_opponent_profile is not null
          and p.opponent_player_num = (
            select player_num from public.profiles where id = v_opponent_profile
          ))
    )
  order by p.created_at desc
  limit 1;

  if found then
    return v_progression;
  end if;

  -- If the other participant already owns the active progression, return it.
  if v_opponent_profile is not null then
    select p.*
      into v_progression
    from public.practice_dno_progressions p
    where p.status = 'active'
      and p.created_by = v_opponent_profile
      and (
        p.opponent_player_num = v_caller_player_num
        or p.opponent_player_num = p_opponent_player_num
      )
    order by p.created_at desc
    limit 1;

    if found then
      return v_progression;
    end if;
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
    p_opponent_player_num,
    p_opponent_id,
    p_opponent_name,
    p_starting_amount,
    0,
    'active'
  )
  returning * into v_progression;

  return v_progression;
end;
$function$;

revoke all on function public.get_or_create_dno_progression(text, uuid, text, numeric)
  from public, anon;
grant execute on function public.get_or_create_dno_progression(text, uuid, text, numeric)
  to authenticated;

-- Reconcile the known duplicate from the initial shared-DNO implementation.
-- Keep Jason's progression because it owns the existing active match; retire
-- Bill's empty duplicate without deleting any history.
update public.practice_dno_progressions duplicate
set status = 'ended',
    final_result = duplicate.current_earned,
    ended_at = coalesce(duplicate.ended_at, now()),
    updated_at = now()
where duplicate.id = '6739f242-9fb2-4770-8064-bd0904745a50'
  and duplicate.status = 'active'
  and not exists (
    select 1
    from public.practice_games g
    where g.dno_progression_id = duplicate.id
  );
