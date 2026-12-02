-- Keep DNO match-level financial fields unsettled until the shared
-- Double or Nothing progression itself ends.
--
-- Non-DNO practice wagering remains unchanged.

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

    if v_parent.my_score >= v_my_target then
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

    if v_winner is null then
      -- Ending the current match without a winner ends the progression while
      -- preserving the value already earned by prior completed DNO matches.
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

-- Repair existing active DNO matches created by the prior function version.
-- Their progression value and match outcome fields are preserved; only the
-- premature match-level financial settlement is cleared.
update public.practice_games g
set my_winnings = 0,
    opponent_winnings = 0,
    wager_settled = false
from public.practice_dno_progressions p
where g.dno_progression_id = p.id
  and p.status = 'active'
  and g.bet_mode = 'double_or_nothing'
  and g.completed_at is not null
  and g.dno_progression_result is null;
