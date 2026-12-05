-- Automatically finalize an opponent Practice match when either rating/game target is reached.
-- If both targets are reached by the same final game, that game's winner decides the match.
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
  v_last_game_winner text := null;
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

  if not found then
    raise exception 'Practice session not found or access denied';
  end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', v_parent.completed_at,
      'winner', v_parent.winner
    );
  end if;

  if v_parent.practice_type = 'opponent' then
    v_my_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.my_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games
    end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games
    end;

    if v_parent.match_outcome = 'draw' then
      v_winner := null;
    elsif v_parent.my_score >= v_my_target
       and v_parent.opponent_score >= v_opponent_target then
      -- If both players reach their targets on the same final game, the
      -- winner of that last recorded game decides the match.
      select r.winner into v_last_game_winner
      from public.practice_game_results r
      where r.practice_game_id = p_practice_game_id
        and r.result_status = 'scored'
      order by r.game_number desc
      limit 1;
      v_winner := v_last_game_winner;
    elsif v_parent.my_score >= v_my_target then
      v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then
      v_winner := 'opponent';
    end if;
  end if;

  v_winner := coalesce(v_parent.winner, v_winner);

  if v_parent.practice_type = 'opponent'
     and v_parent.bet_mode = 'double_or_nothing'
     and v_parent.dno_progression_id is not null then

    select * into v_progression
    from public.practice_dno_progressions
    where id = v_parent.dno_progression_id
      and (created_by = (select auth.uid()) or opponent_player_num = v_caller_player_num)
    for update;

    if not found then
      raise exception 'DNO progression not found or access denied';
    end if;

    if v_progression.status <> 'active' then
      raise exception 'This DNO progression has already ended';
    end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_parent.match_outcome = 'draw' then
      -- A drawn DNO match closes only this match. The progression remains active
      -- until the user explicitly chooses Continue or End Double or Nothing.
      update public.practice_games
      set completed_at = coalesce(completed_at, now()),
          winner = null,
          wager_settled = false,
          my_winnings = 0,
          opponent_winnings = 0,
          my_dno_value = v_dno_before,
          opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before,
          dno_earned_after = v_dno_before,
          dno_match_outcome = 'draw',
          dno_progression_result = null
      where id = p_practice_game_id;

      return jsonb_build_object(
        'id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null,
        'dno_progression_result', v_dno_before
      );
    end if;

    if v_winner is null then
      -- A no-winner match ends the progression but preserves the amount
      -- earned in prior completed matches.
      update public.practice_dno_progressions
      set status = 'ended',
          final_result = v_dno_before,
          ended_at = now(),
          updated_at = now()
      where id = v_progression.id;

      update public.practice_games
      set completed_at = coalesce(completed_at, now()),
          winner = null,
          wager_settled = false,
          my_winnings = 0,
          opponent_winnings = 0,
          my_dno_value = v_dno_before,
          opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before,
          dno_earned_after = null,
          dno_match_outcome = 'interrupted',
          dno_progression_result = v_dno_before
      where id = p_practice_game_id;

      update public.practice_games
      set dno_progression_result = v_dno_before
      where dno_progression_id = v_progression.id;

      return jsonb_build_object(
        'id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null,
        'dno_progression_result', v_dno_before
      );
    end if;

    v_actual_amount := case
      when v_dno_before > 0 then v_dno_before
      else v_progression.starting_amount
    end;

    if v_winner = 'me' then
      v_dno_after := v_actual_amount * 2;
      v_my_dno := v_dno_after;
      v_dno_outcome := 'won';

      update public.practice_dno_progressions
      set current_earned = v_dno_after,
          updated_at = now()
      where id = v_progression.id;
    else
      v_dno_after := 0;
      v_my_dno := 0;
      v_dno_outcome := 'lost';

      update public.practice_dno_progressions
      set current_earned = 0,
          status = 'ended',
          final_result = 0,
          ended_at = now(),
          updated_at = now()
      where id = v_progression.id;
    end if;

    -- A DNO match advances the shared progression; it does not settle money
    -- on the individual match row. The final financial result is represented
    -- by dno_progression_result when the progression ends.
    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        winner = coalesce(winner, v_winner),
        my_winnings = 0,
        opponent_winnings = 0,
        my_dno_value = v_my_dno,
        opponent_dno_value = 0,
        wager_settled = false,
        dno_wager_amount = v_actual_amount,
        dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after,
        dno_match_outcome = v_dno_outcome,
        dno_progression_result = case
          when v_dno_outcome = 'lost' then 0
          else null
        end
    where id = p_practice_game_id;

    if v_dno_outcome = 'lost' then
      update public.practice_games
      set dno_progression_result = 0
      where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', case when v_dno_outcome = 'lost' then 0 else v_dno_after end
    );
  end if;

  -- Non-DNO match-level wager behavior remains unchanged.
  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then
      raise exception 'A valid match wager is required before completion';
    end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then
      raise exception 'Single Game supports Single Wager only';
    end if;

    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then
      v_my_winnings := v_actual_amount;
    else
      v_opponent_winnings := v_actual_amount;
    end if;
  else
    v_my_winnings := coalesce(v_parent.my_winnings, 0);
    v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()),
      winner = coalesce(winner, v_winner),
      my_winnings = v_my_winnings,
      opponent_winnings = v_opponent_winnings,
      wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id)
  );
end;
$function$;


revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;
