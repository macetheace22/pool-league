-- Allow the verified winner/opponent to continue a DNO progression that
-- is owned by the other participant. Progression ownership remains the
-- account that started the DNO; the verified player identity is the only
-- cross-account lookup/settlement authorization.

drop function if exists public.get_active_dno_progression(text);
create or replace function public.get_active_dno_progression(p_opponent_player_num text)
returns public.practice_dno_progressions
language sql
security definer
set search_path = ''
stable
as $function$
  select p.*
  from public.practice_dno_progressions p
  join public.profiles caller on caller.id = (select auth.uid())
  where caller.player_num = p_opponent_player_num
    and p.status = 'active'
    and p.opponent_player_num = p_opponent_player_num
    and p.created_by <> (select auth.uid())
  order by p.created_at desc
  limit 1;
$function$;

revoke all on function public.get_active_dno_progression(text) from public, anon;
grant execute on function public.get_active_dno_progression(text) to authenticated;

drop function if exists public.end_dno_progression(uuid);
create or replace function public.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_caller_player_num text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p
  where p.id = (select auth.uid());

  select * into v_progression
  from public.practice_dno_progressions
  where id = p_progression_id
    and (created_by = (select auth.uid()) or opponent_player_num = v_caller_player_num)
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'DNO progression not found or access denied';
  end if;

  if v_progression.status = 'ended' then
    return jsonb_build_object('id', v_progression.id, 'status', v_progression.status, 'final_result', v_progression.final_result);
  end if;

  update public.practice_dno_progressions
  set status = 'ended', final_result = current_earned, ended_at = now(), updated_at = now()
  where id = v_progression.id;

  update public.practice_games
  set dno_progression_result = v_progression.current_earned
  where dno_progression_id = v_progression.id;

  return jsonb_build_object('id', v_progression.id, 'status', 'ended', 'final_result', v_progression.current_earned);
end;
$function$;

revoke all on function public.end_dno_progression(uuid) from public, anon;
grant execute on function public.end_dno_progression(uuid) to authenticated;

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
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then raise exception 'A valid match wager is required before completion'; end if;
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