-- Practice game closure is distinct from match closure.
-- No game, match, DNO progression, or shot-event row is deleted by these RPCs.

-- Drawn DNO matches are neutral and leave the progression active.
alter table public.practice_games
  drop constraint if exists practice_games_dno_match_outcome_valid;
alter table public.practice_games
  add constraint practice_games_dno_match_outcome_valid
  check (dno_match_outcome is null or dno_match_outcome in ('won', 'lost', 'interrupted', 'draw'));

alter table public.practice_game_results
  add column if not exists result_status text not null default 'scored';
alter table public.practice_game_results
  alter column winner drop not null;
alter table public.practice_game_results
  drop constraint if exists practice_game_results_winner_check;
alter table public.practice_game_results
  add constraint practice_game_results_status_winner_check
  check (
    (result_status = 'scored' and winner is not null and winner in ('me', 'opponent'))
    or (result_status = 'unscored' and winner is null and my_points is null and opponent_points is null)
  );

alter table public.practice_games
  add column if not exists match_outcome text;
alter table public.practice_games
  drop constraint if exists practice_games_match_outcome_check;
alter table public.practice_games
  add constraint practice_games_match_outcome_check
  check (match_outcome is null or match_outcome in ('draw', 'current_score'));

create or replace function public.record_unscored_practice_game_result(p_practice_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_result public.practice_game_results%rowtype;
  v_shared boolean;
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and (created_by = (select auth.uid()) or shared_with_profile_id = (select auth.uid()))
  for update;
  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;
  if v_parent.practice_type <> 'opponent' or v_parent.completed_at is not null then
    raise exception 'Only an open opponent Practice match can record an unscored game';
  end if;
  if v_parent.winner is not null then
    raise exception 'The match already has a winner; no additional game can be recorded';
  end if;
  v_shared := v_parent.created_by <> (select auth.uid());
  insert into public.practice_game_results
    (practice_game_id, game_number, my_points, opponent_points, winner, result_status)
  select p_practice_game_id, coalesce(max(game_number), 0) + 1, null, null, null, 'unscored'
  from public.practice_game_results where practice_game_id = p_practice_game_id
  returning * into v_result;
  return jsonb_build_object(
    'result', jsonb_build_object(
      'id', v_result.id, 'game_number', v_result.game_number,
      'my_points', null, 'opponent_points', null, 'winner', null,
      'result_status', 'unscored'
    ),
    'my_score', case when v_shared then v_parent.opponent_score else v_parent.my_score end,
    'opponent_score', case when v_shared then v_parent.my_score else v_parent.opponent_score end
  );
end;
$function$;
revoke all on function public.record_unscored_practice_game_result(uuid) from public, anon;
grant execute on function public.record_unscored_practice_game_result(uuid) to authenticated;

create or replace function public.finish_practice_match(p_practice_game_id uuid, p_decision text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_result jsonb;
  v_shared boolean;
  v_stored_winner text;
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and (created_by = (select auth.uid()) or shared_with_profile_id = (select auth.uid()))
  for update;
  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;
  if v_parent.practice_type <> 'opponent' or v_parent.completed_at is not null then
    raise exception 'Only an open opponent Practice match can be ended';
  end if;
  v_shared := v_parent.created_by <> (select auth.uid());
  if p_decision = 'draw' then
    update public.practice_games set match_outcome = 'draw', winner = null where id = p_practice_game_id;
  elsif p_decision = 'current_score' then
    if coalesce(v_parent.my_score, 0) = coalesce(v_parent.opponent_score, 0) then
      raise exception 'The match score is tied; choose a draw instead';
    end if;
    v_stored_winner := case
      when v_shared and coalesce(v_parent.opponent_score, 0) > coalesce(v_parent.my_score, 0) then 'opponent'
      when v_shared then 'me'
      when coalesce(v_parent.my_score, 0) > coalesce(v_parent.opponent_score, 0) then 'me'
      else 'opponent'
    end;
    update public.practice_games
    set match_outcome = 'current_score', winner = v_stored_winner
    where id = p_practice_game_id;
  else
    raise exception 'Choose draw or current_score';
  end if;
  v_result := public.finish_practice_game(p_practice_game_id);
  if v_shared and v_result->>'winner' in ('me', 'opponent') then
    v_result := jsonb_set(v_result, '{winner}', to_jsonb(
      case when v_result->>'winner' = 'me' then 'opponent' else 'me' end
    ));
  end if;
  return v_result;
end;
$function$;
revoke all on function public.finish_practice_match(uuid, text) from public, anon;
grant execute on function public.finish_practice_match(uuid, text) to authenticated;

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

    if v_parent.match_outcome = 'draw' then
      v_winner := null;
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

create or replace function public.update_practice_game_result(
  p_practice_game_id uuid,
  p_result_id uuid,
  p_my_points integer default null,
  p_opponent_points integer default null,
  p_winner text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_result public.practice_game_results%rowtype;
  v_is_shared_viewer boolean;
  v_winner text := p_winner;
  v_my_points integer := p_my_points;
  v_opponent_points integer := p_opponent_points;
  v_my_score integer := 0;
  v_opponent_score integer := 0;
  v_result_json jsonb;
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and (
      created_by = (select auth.uid())
      or shared_with_profile_id = (select auth.uid())
    )
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  if v_parent.practice_type <> 'opponent' then
    raise exception 'Only opponent Practice match games can be edited';
  end if;

  if v_parent.bet_mode = 'double_or_nothing' and v_parent.completed_at is not null then
    raise exception 'DNO game corrections in completed matches require progression-wide recalculation and are not available yet. No changes were made.';
  end if;

  select * into v_result
  from public.practice_game_results
  where id = p_result_id and practice_game_id = p_practice_game_id
  for update;

  if not found then
    raise exception 'The selected game was not found in this match';
  end if;

  if v_parent.game_type = '8ball' then
    if p_my_points is null or p_opponent_points is null
       or p_my_points < 0 or p_opponent_points < 0 or p_my_points = p_opponent_points then
      raise exception '8-ball requires two different nonnegative point totals';
    end if;
    v_winner := case when p_my_points > p_opponent_points then 'me' else 'opponent' end;
  else
    if p_my_points is not null or p_opponent_points is not null
       or p_winner not in ('me', 'opponent') then
      raise exception 'Non-8-ball results require a rack winner and no point totals';
    end if;
  end if;

  v_is_shared_viewer := v_parent.created_by <> (select auth.uid());
  if v_is_shared_viewer then
    v_my_points := p_opponent_points;
    v_opponent_points := p_my_points;
    v_winner := case when v_winner = 'me' then 'opponent' else 'me' end;
  end if;

  update public.practice_game_results
  set my_points = v_my_points,
      opponent_points = v_opponent_points,
      winner = v_winner,
      result_status = 'scored'
  where id = p_result_id;

  if v_parent.scoring_method = 'race_to_points' and v_parent.game_type = '8ball' then
    select coalesce(sum(my_points), 0)::integer,
           coalesce(sum(opponent_points), 0)::integer
    into v_my_score, v_opponent_score
    from public.practice_game_results
    where practice_game_id = p_practice_game_id;
  else
    select count(*) filter (where winner = 'me')::integer,
           count(*) filter (where winner = 'opponent')::integer
    into v_my_score, v_opponent_score
    from public.practice_game_results
    where practice_game_id = p_practice_game_id;
  end if;

  -- A completed match's winner and single wager must follow its corrected game ledger.
  if v_parent.completed_at is not null then
    v_winner := case
      when v_parent.scoring_method = 'race_to_points' and v_my_score >= coalesce(v_parent.my_target, 2147483647) then 'me'
      when v_parent.scoring_method = 'race_to_points' and v_opponent_score >= coalesce(v_parent.opponent_target, 2147483647) then 'opponent'
      when v_parent.scoring_method = 'best_of_games' and v_my_score >= floor(v_parent.target_games / 2.0)::integer + 1 then 'me'
      when v_parent.scoring_method = 'best_of_games' and v_opponent_score >= floor(v_parent.target_games / 2.0)::integer + 1 then 'opponent'
      when v_parent.scoring_method = 'race_to_games' and v_my_score >= coalesce(v_parent.target_games, 2147483647) then 'me'
      when v_parent.scoring_method = 'race_to_games' and v_opponent_score >= coalesce(v_parent.target_games, 2147483647) then 'opponent'
      when v_parent.scoring_method = 'single_game' and v_my_score >= 1 then 'me'
      when v_parent.scoring_method = 'single_game' and v_opponent_score >= 1 then 'opponent'
      else null
    end;
    update public.practice_games
    set my_score = v_my_score,
        opponent_score = v_opponent_score,
        winner = v_winner,
        my_winnings = case when v_winner = 'me' then coalesce(v_parent.bet_amount,0) else 0 end,
        opponent_winnings = case when v_winner = 'opponent' then coalesce(v_parent.bet_amount,0) else 0 end,
        wager_settled = (v_winner is not null)
    where id = p_practice_game_id;
  else
    update public.practice_games
    set my_score = v_my_score,
        opponent_score = v_opponent_score
    where id = p_practice_game_id;
  end if;

  select * into v_result
  from public.practice_game_results
  where id = p_result_id;

  if v_is_shared_viewer then
    v_result_json := jsonb_build_object(
      'id', v_result.id,
      'practice_game_id', v_result.practice_game_id,
      'game_number', v_result.game_number,
      'my_points', v_result.opponent_points,
      'opponent_points', v_result.my_points,
      'winner', case when v_result.winner = 'me' then 'opponent' else 'me' end,
      'result_status', v_result.result_status,
      'recorded_at', v_result.recorded_at
    );
  else
    v_result_json := to_jsonb(v_result);
  end if;

  return jsonb_build_object(
    'result', v_result_json,
    'my_score', case when v_is_shared_viewer then v_opponent_score else v_my_score end,
    'opponent_score', case when v_is_shared_viewer then v_my_score else v_opponent_score end
  );
end;
$function$;
revoke all on function public.update_practice_game_result(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.update_practice_game_result(uuid, uuid, integer, integer, text) to authenticated;
