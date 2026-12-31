-- Permit no-wager ($0) opponent practice matches during score entry.
-- Double or Nothing retains its positive starting amount requirement.
create or replace function public.record_practice_game_result(
  p_practice_game_id uuid,
  p_my_points integer,
  p_opponent_points integer,
  p_winner text,
  p_submission_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_is_shared_viewer boolean;
  v_winner text;
  v_my_points integer := p_my_points;
  v_opponent_points integer := p_opponent_points;
  v_result public.practice_game_results%rowtype;
  v_my_add integer;
  v_opponent_add integer;
  v_my_dno_after numeric(12,2);
  v_opponent_dno_after numeric(12,2);
  v_my_winnings_after numeric(12,2);
  v_opponent_winnings_after numeric(12,2);
  v_result_json jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_submission_key is null then
    raise exception 'A game submission key is required';
  end if;

  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and (
      created_by = auth.uid()
      or shared_with_profile_id = auth.uid()
    )
  for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  v_is_shared_viewer := v_parent.created_by <> auth.uid();

  -- Return the original persisted result before checking whether the match
  -- has since completed. This makes retries safe even after a successful
  -- completion response was lost in transit.
  select * into v_result
  from public.practice_game_results
  where practice_game_id = p_practice_game_id
    and submission_key = p_submission_key;

  if found then
    if v_is_shared_viewer then
      v_result_json := jsonb_build_object(
        'id', v_result.id,
        'practice_game_id', v_result.practice_game_id,
        'game_number', v_result.game_number,
        'my_points', v_result.opponent_points,
        'opponent_points', v_result.my_points,
        'winner', case when v_result.winner = 'me' then 'opponent' else 'me' end,
        'bet_mode', v_result.bet_mode,
        'bet_amount', v_result.bet_amount,
        'my_winnings', v_result.opponent_winnings,
        'opponent_winnings', v_result.my_winnings,
        'my_dno_value_after', v_result.opponent_dno_value_after,
        'opponent_dno_value_after', v_result.my_dno_value_after,
        'recorded_at', v_result.recorded_at
      );
      return jsonb_build_object(
        'result', v_result_json,
        'my_score', coalesce(v_parent.opponent_score, 0),
        'opponent_score', coalesce(v_parent.my_score, 0)
      );
    end if;
    return jsonb_build_object(
      'result', to_jsonb(v_result),
      'my_score', coalesce(v_parent.my_score, 0),
      'opponent_score', coalesce(v_parent.opponent_score, 0)
    );
  end if;

  if v_parent.practice_type <> 'opponent' or v_parent.completed_at is not null then
    raise exception 'This practice session is not open for scoring';
  end if;
  if v_parent.wager_model <> 'match' then
    raise exception 'This practice session is not using match-level wagers';
  end if;
  if v_parent.bet_mode not in ('single','double_or_nothing') then
    raise exception 'A valid match wager is required';
  end if;
  if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;
  if v_parent.bet_amount is null or v_parent.bet_amount < 0 then
    raise exception 'A valid match wager of $0 or more is required';
  end if;
  if v_parent.bet_mode = 'double_or_nothing' and v_parent.bet_amount <= 0 then
    raise exception 'Double or Nothing requires a starting wager greater than $0';
  end if;

  if v_parent.game_type = '8ball' then
    if p_my_points is null or p_opponent_points is null
       or p_my_points < 0 or p_opponent_points < 0 or p_my_points = p_opponent_points then
      raise exception '8-ball requires two different nonnegative point totals';
    end if;
    v_winner := case when p_my_points > p_opponent_points then 'me' else 'opponent' end;
  else
    if p_my_points is not null or p_opponent_points is not null or p_winner not in ('me', 'opponent') then
      raise exception 'Non-8-ball results require a rack winner and no point totals';
    end if;
    v_winner := p_winner;
  end if;

  if v_is_shared_viewer then
    v_my_points := p_opponent_points;
    v_opponent_points := p_my_points;
    v_winner := case when v_winner = 'me' then 'opponent' else 'me' end;
  end if;

  if v_parent.scoring_method = 'race_to_points' and v_parent.game_type = '8ball' then
    v_my_add := v_my_points;
    v_opponent_add := v_opponent_points;
  else
    v_my_add := case when v_winner = 'me' then 1 else 0 end;
    v_opponent_add := case when v_winner = 'opponent' then 1 else 0 end;
  end if;

  v_my_dno_after := coalesce(v_parent.my_dno_value, 0);
  v_opponent_dno_after := coalesce(v_parent.opponent_dno_value, 0);
  v_my_winnings_after := coalesce(v_parent.my_winnings, 0);
  v_opponent_winnings_after := coalesce(v_parent.opponent_winnings, 0);

  insert into public.practice_game_results
    (practice_game_id, game_number, my_points, opponent_points, winner,
     bet_mode, bet_amount, my_winnings, opponent_winnings,
     my_dno_value_after, opponent_dno_value_after, submission_key)
  select p_practice_game_id, coalesce(max(game_number), 0) + 1,
         v_my_points, v_opponent_points, v_winner,
         v_parent.bet_mode, v_parent.bet_amount, v_my_winnings_after, v_opponent_winnings_after,
         v_my_dno_after, v_opponent_dno_after, p_submission_key
  from public.practice_game_results
  where practice_game_id = p_practice_game_id
  returning * into v_result;

  update public.practice_games
  set my_score = coalesce(my_score, 0) + v_my_add,
      opponent_score = coalesce(opponent_score, 0) + v_opponent_add
  where id = p_practice_game_id;

  if v_is_shared_viewer then
    v_result_json := jsonb_build_object(
      'id', v_result.id,
      'practice_game_id', v_result.practice_game_id,
      'game_number', v_result.game_number,
      'my_points', v_result.opponent_points,
      'opponent_points', v_result.my_points,
      'winner', case when v_result.winner = 'me' then 'opponent' else 'me' end,
      'bet_mode', v_result.bet_mode,
      'bet_amount', v_result.bet_amount,
      'my_winnings', v_result.opponent_winnings,
      'opponent_winnings', v_result.my_winnings,
      'my_dno_value_after', v_result.opponent_dno_value_after,
      'opponent_dno_value_after', v_result.my_dno_value_after,
      'recorded_at', v_result.recorded_at
    );
  else
    v_result_json := to_jsonb(v_result);
  end if;

  return jsonb_build_object(
    'result', v_result_json,
    'my_score', case when v_is_shared_viewer
      then coalesce(v_parent.opponent_score, 0) + v_opponent_add
      else coalesce(v_parent.my_score, 0) + v_my_add end,
    'opponent_score', case when v_is_shared_viewer
      then coalesce(v_parent.my_score, 0) + v_my_add
      else coalesce(v_parent.opponent_score, 0) + v_opponent_add end
  );
end;
$function$;


revoke all on function public.record_practice_game_result(uuid, integer, integer, text, uuid) from public, anon;
grant execute on function public.record_practice_game_result(uuid, integer, integer, text, uuid) to authenticated;
