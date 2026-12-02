-- Allow a zero-dollar wager. Blank input remains invalid; zero is a valid
-- entered amount and should not be confused with an omitted wager.

alter table public.practice_games
  drop constraint if exists practice_games_bet_amount_positive;
alter table public.practice_games
  add constraint practice_games_bet_amount_positive
    check (bet_amount is null or bet_amount >= 0);

alter table public.practice_game_results
  drop constraint if exists practice_game_results_bet_amount_positive;
alter table public.practice_game_results
  add constraint practice_game_results_bet_amount_positive
    check (bet_amount is null or bet_amount >= 0);

create or replace function public.update_practice_game_wager_config(
  p_practice_game_id uuid,
  p_bet_mode text,
  p_bet_amount numeric,
  p_dno_progression_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_game public.practice_games%rowtype;
  v_progression public.practice_dno_progressions%rowtype;
  v_caller uuid := (select auth.uid());
  v_creator_player_num text;
  v_shared_player_num text;
begin
  if v_caller is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_game
  from public.practice_games
  where id = p_practice_game_id
    and (created_by = v_caller or shared_with_profile_id = v_caller)
  for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  if v_game.completed_at is not null then
    raise exception 'A completed practice session cannot be changed';
  end if;
  if v_game.practice_type <> 'opponent' or v_game.wager_model <> 'match' then
    raise exception 'Only opponent match wagers can be changed';
  end if;
  if p_bet_mode not in ('single', 'double_or_nothing')
     or p_bet_amount is null or p_bet_amount < 0 then
    raise exception 'A valid wager mode and amount are required';
  end if;
  if v_game.scoring_method = 'single_game' and p_bet_mode <> 'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;

  if p_bet_mode = 'double_or_nothing' then
    if p_dno_progression_id is null then
      raise exception 'A DNO progression is required';
    end if;

    select * into v_progression
    from public.practice_dno_progressions
    where id = p_dno_progression_id
      and status = 'active'
    for update;

    if not found then
      raise exception 'The DNO progression is not active';
    end if;

    select player_num into v_creator_player_num
    from public.profiles where id = v_game.created_by;
    select player_num into v_shared_player_num
    from public.profiles where id = v_game.shared_with_profile_id;

    if not (
      (v_progression.created_by = v_game.created_by
       and (
         (v_game.opponent_player_num is not null
          and v_progression.opponent_player_num = v_game.opponent_player_num)
         or (v_game.opponent_id is not null
             and v_progression.opponent_id = v_game.opponent_id)
       ))
      or
      (v_game.shared_with_profile_id is not null
       and v_progression.created_by = v_game.shared_with_profile_id
       and v_progression.opponent_player_num = v_creator_player_num)
    ) then
      raise exception 'The DNO progression does not belong to these match participants'
        using errcode = '42501';
    end if;
  elsif p_dno_progression_id is not null then
    raise exception 'A single wager cannot reference a DNO progression';
  end if;

  update public.practice_games
  set bet_mode = p_bet_mode,
      bet_amount = p_bet_amount,
      dno_progression_id = p_dno_progression_id,
      wager_settled = false,
      my_winnings = 0,
      opponent_winnings = 0,
      my_dno_value = 0,
      opponent_dno_value = 0,
      dno_wager_amount = null,
      dno_earned_before = null,
      dno_earned_after = null,
      dno_match_outcome = null,
      dno_progression_result = null
  where id = p_practice_game_id;

  update public.practice_game_results
  set bet_mode = p_bet_mode,
      bet_amount = p_bet_amount
  where practice_game_id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'bet_mode', p_bet_mode,
    'bet_amount', p_bet_amount,
    'dno_progression_id', p_dno_progression_id
  );
end;
$function$;

revoke execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) from public, anon;
grant execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) to authenticated;

create or replace function public.update_completed_practice_wagers(
  p_practice_game_id uuid, p_bet_mode text, p_bet_amount numeric
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_is_creator boolean;
  v_winner text;
  v_previous_winner text;
  v_previous_dno numeric(12,2);
  v_other_profile_id uuid;
  v_amount numeric(12,2);
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
  v_opponent_dno numeric(12,2) := 0;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;

  select g.* into v_parent from public.practice_games g
  where g.id=p_practice_game_id and (
    g.created_by=(select auth.uid())
    or g.shared_with_profile_id=(select auth.uid())
    or exists (
      select 1 from public.practice_opponents po
      where po.id=g.opponent_id and po.created_by=g.created_by
        and po.linked_profile_id=(select auth.uid())
    )
  ) for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode='42501';
  end if;
  v_is_creator := v_parent.created_by=(select auth.uid());

  if v_parent.practice_type<>'opponent' or v_parent.wager_model<>'match'
     or v_parent.completed_at is null then
    raise exception 'Only completed match-level opponent sessions can have wager history edited';
  end if;
  if v_parent.winner is null or v_parent.winner not in ('me','opponent') then
    raise exception 'A wager can only be edited when the completed match has a winner';
  end if;
  if p_bet_mode is null or p_bet_mode not in ('single','double_or_nothing') or p_bet_amount is null or p_bet_amount<0 then
    raise exception 'Enter a valid match wager of $0 or more';
  end if;
  if v_parent.scoring_method='single_game' and p_bet_mode<>'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;

  v_winner := case when v_is_creator then v_parent.winner
    when v_parent.winner='me' then 'opponent' else 'me' end;
  if v_is_creator then
    select po.linked_profile_id into v_other_profile_id
    from public.practice_opponents po
    where po.id=v_parent.opponent_id and po.created_by=v_parent.created_by;
  else
    v_other_profile_id := v_parent.created_by;
  end if;
  v_amount := p_bet_amount;

  if p_bet_mode='double_or_nothing' then
    select
      case when previous.created_by=(select auth.uid()) then previous.winner
        when previous.winner='me' then 'opponent'
        when previous.winner='opponent' then 'me' else null end,
      case when previous.created_by=(select auth.uid())
        then coalesce(previous.my_dno_value,0)
        else coalesce(previous.opponent_dno_value,0) end
    into v_previous_winner,v_previous_dno
    from public.practice_games previous
    where previous.practice_type='opponent' and previous.wager_model='match'
      and previous.completed_at is not null and previous.completed_at<v_parent.completed_at
      and (
        (previous.created_by=(select auth.uid()) and (
          (v_other_profile_id is not null and exists (
            select 1 from public.practice_opponents po
            where po.id=previous.opponent_id and po.created_by=previous.created_by
              and po.linked_profile_id=v_other_profile_id
          ))
          or (v_other_profile_id is null and previous.opponent_id=v_parent.opponent_id)
        ))
        or
        (v_other_profile_id is not null and previous.created_by=v_other_profile_id and exists (
          select 1 from public.practice_opponents po
          where po.id=previous.opponent_id and po.created_by=previous.created_by
            and po.linked_profile_id=(select auth.uid())
        ))
      )
    order by previous.completed_at desc limit 1;

    if found and v_previous_winner='me' and coalesce(v_previous_dno,0)>0 then
      v_amount:=v_previous_dno*2;
    end if;
  end if;

  if v_winner='me' then
    v_my_winnings:=v_amount;
    if p_bet_mode='double_or_nothing' then v_my_dno:=v_amount; end if;
  else
    v_opponent_winnings:=v_amount;
  end if;

  update public.practice_games set
    bet_mode=p_bet_mode, bet_amount=p_bet_amount,
    my_winnings=case when v_is_creator then v_my_winnings else v_opponent_winnings end,
    opponent_winnings=case when v_is_creator then v_opponent_winnings else v_my_winnings end,
    my_dno_value=case when v_is_creator then v_my_dno else 0 end,
    opponent_dno_value=case when v_is_creator then 0 else v_my_dno end,
    wager_settled=true
  where id=p_practice_game_id;

  return jsonb_build_object('practice_game_id',p_practice_game_id,
    'bet_mode',p_bet_mode,'bet_amount',p_bet_amount,
    'my_winnings',case when v_is_creator then v_my_winnings else v_opponent_winnings end,
    'opponent_winnings',case when v_is_creator then v_opponent_winnings else v_my_winnings end,
    'my_dno_value',case when v_is_creator then v_my_dno else 0 end,
    'opponent_dno_value',case when v_is_creator then 0 else v_my_dno end);
end;
$function$;

revoke all on function public.update_completed_practice_wagers(uuid,text,numeric) from public,anon;
grant execute on function public.update_completed_practice_wagers(uuid,text,numeric) to authenticated;

drop function if exists public.finish_practice_game(uuid);
create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_progression public.practice_dno_progressions%rowtype;
  v_winner text := null;
  v_my_target integer;
  v_opponent_target integer;
  v_actual_amount numeric(12,2) := 0;
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
  v_dno_before numeric(12,2) := 0;
  v_dno_after numeric(12,2);
  v_dno_outcome text;
  v_caller_player_num text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p
  where p.id = (select auth.uid());

  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and (created_by = (select auth.uid()) or shared_with_profile_id = (select auth.uid()))
  for update;

  if not found then raise exception 'Practice session not found or access denied'; end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object('id', p_practice_game_id, 'completed_at', v_parent.completed_at, 'winner', v_parent.winner);
  end if;

  if v_parent.practice_type = 'opponent' then
    v_my_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.my_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    if v_parent.my_score >= v_my_target then v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then v_winner := 'opponent';
    end if;
  end if;

  v_winner := coalesce(v_parent.winner, v_winner);

  if v_parent.practice_type = 'opponent' and v_parent.bet_mode = 'double_or_nothing' and v_parent.dno_progression_id is not null then
    select * into v_progression
    from public.practice_dno_progressions
    where id = v_parent.dno_progression_id
      and (created_by = (select auth.uid()) or opponent_player_num = v_caller_player_num)
    for update;

    if not found then raise exception 'DNO progression not found or access denied'; end if;
    if v_progression.status <> 'active' then raise exception 'This DNO progression has already ended'; end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_winner is null then
      update public.practice_dno_progressions
      set status = 'ended', final_result = v_dno_before, ended_at = now(), updated_at = now()
      where id = v_progression.id;
      update public.practice_games
      set completed_at = coalesce(completed_at, now()), winner = null, wager_settled = false,
          my_winnings = 0, opponent_winnings = 0, my_dno_value = v_dno_before, opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before, dno_earned_after = null,
          dno_match_outcome = 'interrupted', dno_progression_result = v_dno_before
      where id = p_practice_game_id;
      update public.practice_games set dno_progression_result = v_dno_before where dno_progression_id = v_progression.id;
      return jsonb_build_object('id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null, 'dno_progression_result', v_dno_before);
    end if;

    v_actual_amount := case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end;

    if v_winner = 'me' then
      v_dno_after := v_actual_amount * 2;
      v_my_winnings := v_dno_after;
      v_my_dno := v_dno_after;
      v_dno_outcome := 'won';
      update public.practice_dno_progressions set current_earned = v_dno_after, updated_at = now() where id = v_progression.id;
    else
      v_dno_after := 0;
      v_my_winnings := 0;
      v_opponent_winnings := 0;
      v_my_dno := 0;
      v_dno_outcome := 'lost';
      update public.practice_dno_progressions
      set current_earned = 0, status = 'ended', final_result = 0, ended_at = now(), updated_at = now()
      where id = v_progression.id;
    end if;

    update public.practice_games
    set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
        my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings,
        my_dno_value = v_my_dno, opponent_dno_value = 0, wager_settled = true,
        dno_wager_amount = v_actual_amount, dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after, dno_match_outcome = v_dno_outcome,
        dno_progression_result = case when v_dno_outcome = 'lost' then 0 else null end
    where id = p_practice_game_id;

    if v_dno_outcome = 'lost' then
      update public.practice_games set dno_progression_result = 0 where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object('id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', case when v_dno_outcome = 'lost' then 0 else v_dno_after end);
  end if;

  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount < 0 then raise exception 'A valid match wager of $0 or more is required before completion'; end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then raise exception 'Single Game supports Single Wager only'; end if;
    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then v_my_winnings := v_actual_amount; else v_opponent_winnings := v_actual_amount; end if;
  else
    v_my_winnings := coalesce(v_parent.my_winnings, 0);
    v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
      my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings, wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object('id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id));
end;
$function$;

revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;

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

  if p_starting_amount is null or p_starting_amount < 0 then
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
    created_by, opponent_player_num, opponent_id, opponent_name,
    starting_amount, current_earned, status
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
