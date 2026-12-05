-- Allow either explicitly authorized participant to finalize a shared Practice match.
-- SECURITY DEFINER is safe here because the function checks the caller against
-- created_by/shared_with_profile_id before reading or mutating the match, and
-- checks DNO progression membership before updating progression state.
create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
  v_last_game_winner text;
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
    elsif v_parent.my_score >= v_my_target and v_parent.opponent_score >= v_opponent_target then
      select r.winner into v_last_game_winner
      from public.practice_game_results r
      where r.practice_game_id = p_practice_game_id and r.result_status = 'scored'
      order by r.game_number desc limit 1;
      v_winner := v_last_game_winner;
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
