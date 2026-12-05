-- Recalculate the entire signed DNO progression whenever a match is
-- completed or any game result inside a completed match is corrected.
-- Consecutive wins/losses double in that direction; changing direction resets
-- the amount to zero. The next match in the new direction starts at the base wager.
-- DNO is one signed progression across all matches. Consecutive results in
-- the same direction double; switching direction resets the amount to zero.
-- A subsequent result in the new direction starts again at the base wager.
alter table public.practice_dno_progressions
  drop constraint if exists practice_dno_progressions_current_earned_check;
alter table public.practice_dno_progressions
  drop constraint if exists practice_dno_progressions_final_result_check;

alter table public.practice_games
  drop constraint if exists practice_games_dno_match_outcome_valid;
alter table public.practice_games
  add constraint practice_games_dno_match_outcome_valid
  check (dno_match_outcome is null or dno_match_outcome in ('won', 'lost', 'draw', 'interrupted'));

create or replace function public.recalculate_dno_progression(p_progression_id uuid)
returns numeric(12,2)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_match record;
  v_caller_player_num text;
  v_amount numeric(12,2) := 0;
  v_before numeric(12,2);
  v_after numeric(12,2);
  v_wager numeric(12,2);
  v_outcome text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p where p.id = (select auth.uid());

  select * into v_progression
  from public.practice_dno_progressions p
  where p.id = p_progression_id
    and (p.created_by = (select auth.uid()) or p.opponent_player_num = v_caller_player_num)
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'DNO progression not found or access denied' using errcode = '42501';
  end if;

  for v_match in
    select g.id, g.winner, g.match_outcome, g.completed_at
    from public.practice_games g
    where g.dno_progression_id = v_progression.id
      and g.completed_at is not null
    order by g.completed_at, g.created_at, g.id
  loop
    v_before := v_amount;
    if v_match.match_outcome = 'draw' then
      v_after := v_before;
      v_wager := case when v_before <> 0 then abs(v_before) else v_progression.starting_amount end;
      v_outcome := 'draw';
    elsif v_match.winner = 'me' then
      v_wager := case when v_before > 0 then v_before else v_progression.starting_amount end;
      v_after := case when v_before > 0 then v_before * 2
                      when v_before < 0 then 0
                      else v_progression.starting_amount end;
      v_outcome := 'won';
    elsif v_match.winner = 'opponent' then
      v_wager := case when v_before < 0 then abs(v_before) else v_progression.starting_amount end;
      v_after := case when v_before < 0 then v_before * 2
                      when v_before > 0 then 0
                      else -v_progression.starting_amount end;
      v_outcome := 'lost';
    else
      v_after := v_before;
      v_wager := case when v_before <> 0 then abs(v_before) else v_progression.starting_amount end;
      v_outcome := 'interrupted';
    end if;

    v_amount := v_after;
    update public.practice_games
    set dno_wager_amount = v_wager,
        dno_earned_before = v_before,
        dno_earned_after = v_after,
        dno_match_outcome = v_outcome,
        my_dno_value = greatest(v_after, 0),
        opponent_dno_value = greatest(-v_after, 0),
        my_winnings = 0,
        opponent_winnings = 0,
        wager_settled = false,
        dno_progression_result = case when v_progression.status = 'ended' then v_amount else null end
    where id = v_match.id;
  end loop;

  update public.practice_dno_progressions
  set current_earned = v_amount,
      final_result = case when status = 'ended' then v_amount else null end,
      updated_at = now()
  where id = v_progression.id;

  update public.practice_games
  set dno_progression_result = case when v_progression.status = 'ended' then v_amount else null end
  where dno_progression_id = v_progression.id;

  return v_amount;
end;
$function$;

revoke all on function public.recalculate_dno_progression(uuid) from public, anon;
grant execute on function public.recalculate_dno_progression(uuid) to authenticated;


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
  v_caller_player_num text;
  v_dno_result numeric(12,2);
begin
  select p.player_num into v_caller_player_num
  from public.profiles p where p.id = (select auth.uid());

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
      when v_parent.scoring_method = 'single_game' then 1 else v_parent.target_games end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1 else v_parent.target_games end;
    if v_parent.match_outcome = 'draw' then
      v_winner := null;
    elsif v_parent.match_outcome = 'current_score' then
      v_winner := case when coalesce(v_parent.my_score,0) > coalesce(v_parent.opponent_score,0) then 'me'
                       when coalesce(v_parent.opponent_score,0) > coalesce(v_parent.my_score,0) then 'opponent'
                       else null end;
    elsif v_parent.my_score >= v_my_target then v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then v_winner := 'opponent';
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
    if not found then raise exception 'DNO progression not found or access denied'; end if;
    if v_progression.status <> 'active' then raise exception 'This DNO progression has already ended'; end if;

    if v_winner is null and v_parent.match_outcome <> 'draw' then
      update public.practice_games
      set completed_at = coalesce(completed_at, now()), winner = null,
          match_outcome = coalesce(match_outcome, 'draw'),
          dno_match_outcome = 'interrupted', my_winnings = 0,
          opponent_winnings = 0, wager_settled = false
      where id = p_practice_game_id;
      update public.practice_dno_progressions
      set status = 'ended', ended_at = now(), updated_at = now()
      where id = v_progression.id;
    else
      update public.practice_games
      set completed_at = coalesce(completed_at, now()),
          winner = v_winner,
          my_winnings = 0, opponent_winnings = 0, wager_settled = false,
          match_outcome = case when v_parent.match_outcome = 'draw' then 'draw' else 'current_score' end
      where id = p_practice_game_id;
    end if;

    v_dno_result := public.recalculate_dno_progression(v_progression.id);
    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', v_dno_result
    );
  end if;

  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then
      raise exception 'A valid match wager is required before completion';
    end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then
      raise exception 'Single Game supports Single Wager only';
    end if;
    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then v_my_winnings := v_actual_amount; else v_opponent_winnings := v_actual_amount; end if;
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

  return jsonb_build_object('id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id));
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
      winner = v_winner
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
      when v_parent.match_outcome = 'draw' then null
      when v_parent.match_outcome = 'current_score' and v_my_score > v_opponent_score then 'me'
      when v_parent.match_outcome = 'current_score' and v_opponent_score > v_my_score then 'opponent'
      when v_parent.match_outcome = 'current_score' then null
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
        match_outcome = case
          when v_parent.match_outcome = 'current_score' and v_my_score = v_opponent_score then 'draw'
          else v_parent.match_outcome
        end,
        my_winnings = case when v_parent.bet_mode = 'double_or_nothing' then 0 when v_winner = 'me' then coalesce(v_parent.bet_amount,0) else 0 end,
        opponent_winnings = case when v_parent.bet_mode = 'double_or_nothing' then 0 when v_winner = 'opponent' then coalesce(v_parent.bet_amount,0) else 0 end,
        wager_settled = case when v_parent.bet_mode = 'double_or_nothing' then false else (v_winner is not null) end
    where id = p_practice_game_id;
    if v_parent.bet_mode = 'double_or_nothing' and v_parent.dno_progression_id is not null then
      perform public.recalculate_dno_progression(v_parent.dno_progression_id);
    end if;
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

