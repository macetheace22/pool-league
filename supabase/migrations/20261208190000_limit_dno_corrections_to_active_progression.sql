-- Keep completed DNO result corrections blocked when later matches exist.
-- The current recalculation routine rebuilds completed matches only; it does
-- not yet recalculate an already-created later unfinished match's wager state.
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
  v_last_game_winner text;
  v_progression_status text;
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
    if v_parent.dno_progression_id is null then
      raise exception 'This DNO match cannot be corrected because its progression link is missing. No changes were made.';
    end if;
    select p.status into v_progression_status
    from public.practice_dno_progressions p
    where p.id = v_parent.dno_progression_id
      and p.created_by = v_parent.created_by
    for update;
    if not found or v_progression_status <> 'active' then
      raise exception 'This DNO progression has ended. Only the active progression can be corrected. No changes were made.';
    end if;
    if exists (
      select 1
      from public.practice_games later_game
      where later_game.dno_progression_id = v_parent.dno_progression_id
        and later_game.id <> v_parent.id
        and (
          later_game.completed_at is null
          or row(later_game.completed_at, later_game.played_at, later_game.id)
             > row(v_parent.completed_at, v_parent.played_at, v_parent.id)
        )
    ) then
      raise exception 'This DNO match cannot be corrected because later matches exist in the progression and cannot yet be safely recalculated. No changes were made.';
    end if;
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
      when v_parent.scoring_method = 'race_to_points' and v_my_score >= coalesce(v_parent.my_target, 2147483647)
       and v_opponent_score >= coalesce(v_parent.opponent_target, 2147483647) then null
      when v_parent.scoring_method = 'race_to_points' and v_my_score >= coalesce(v_parent.my_target, 2147483647) then 'me'
      when v_parent.scoring_method = 'race_to_points' and v_opponent_score >= coalesce(v_parent.opponent_target, 2147483647) then 'opponent'
      when v_parent.scoring_method = 'best_of_games' and v_my_score >= floor(v_parent.target_games / 2.0)::integer + 1
       and v_opponent_score >= floor(v_parent.target_games / 2.0)::integer + 1 then null
      when v_parent.scoring_method = 'best_of_games' and v_my_score >= floor(v_parent.target_games / 2.0)::integer + 1 then 'me'
      when v_parent.scoring_method = 'best_of_games' and v_opponent_score >= floor(v_parent.target_games / 2.0)::integer + 1 then 'opponent'
      when v_parent.scoring_method = 'race_to_games' and v_my_score >= coalesce(v_parent.target_games, 2147483647)
       and v_opponent_score >= coalesce(v_parent.target_games, 2147483647) then null
      when v_parent.scoring_method = 'race_to_games' and v_my_score >= coalesce(v_parent.target_games, 2147483647) then 'me'
      when v_parent.scoring_method = 'race_to_games' and v_opponent_score >= coalesce(v_parent.target_games, 2147483647) then 'opponent'
      when v_parent.scoring_method = 'single_game' and v_my_score >= 1 and v_opponent_score >= 1 then null
      when v_parent.scoring_method = 'single_game' and v_my_score >= 1 then 'me'
      when v_parent.scoring_method = 'single_game' and v_opponent_score >= 1 then 'opponent'
      else null
    end;
    if v_winner is null and v_parent.match_outcome <> 'draw'
       and (
         (v_parent.scoring_method = 'race_to_points' and v_my_score >= coalesce(v_parent.my_target, 2147483647) and v_opponent_score >= coalesce(v_parent.opponent_target, 2147483647))
         or (v_parent.scoring_method = 'best_of_games' and v_my_score >= floor(v_parent.target_games / 2.0)::integer + 1 and v_opponent_score >= floor(v_parent.target_games / 2.0)::integer + 1)
         or (v_parent.scoring_method = 'race_to_games' and v_my_score >= coalesce(v_parent.target_games, 2147483647) and v_opponent_score >= coalesce(v_parent.target_games, 2147483647))
         or (v_parent.scoring_method = 'single_game' and v_my_score >= 1 and v_opponent_score >= 1)
       ) then
      select r.winner into v_last_game_winner
      from public.practice_game_results r
      where r.practice_game_id = p_practice_game_id and r.result_status = 'scored'
      order by r.game_number desc limit 1;
      v_winner := v_last_game_winner;
    end if;
    update public.practice_games
    set my_score = v_my_score,
        opponent_score = v_opponent_score,
        winner = v_winner,
        completed_at = case when v_winner is null and v_parent.match_outcome <> 'draw' then null else completed_at end,
        match_outcome = case
          when v_parent.match_outcome = 'draw' then 'draw'
          when v_winner is null then null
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


revoke all on function public.update_practice_game_result(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.update_practice_game_result(uuid, uuid, integer, integer, text) to authenticated;
