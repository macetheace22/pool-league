-- Practice scoring and completion repair.
--
-- The history-consent rollout added participant-level visibility to DNO
-- progressions. The finalization RPC remained SECURITY INVOKER, so a shared
-- participant could save a result but could not read/update the progression.
-- This migration keeps the match's explicit participant authorization while
-- performing the narrow completion transaction with SECURITY DEFINER.
--
-- A submission key makes retrying a saved result idempotent. If recording
-- succeeds but finalization fails, retrying the same submission returns the
-- original result instead of inserting another game.

alter table public.practice_game_results
  add column if not exists submission_key uuid;

create unique index if not exists practice_game_results_submission_key
  on public.practice_game_results (practice_game_id, submission_key)
  where submission_key is not null;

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
  if v_parent.bet_amount is null or v_parent.bet_amount <= 0 then
    raise exception 'A match wager greater than $0 is required';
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
  v_my_reached boolean := false;
  v_opponent_reached boolean := false;
  v_last_game_winner text;
  v_owner_won boolean;
  v_actual_amount numeric(12,2) := 0;
  v_dno_before numeric(12,2) := 0;
  v_dno_after numeric(12,2);
  v_dno_outcome text;
  v_my_dno numeric(12,2) := 0;
  v_opponent_dno numeric(12,2) := 0;
  v_progression_ended boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  -- SECURITY DEFINER bypasses table RLS only after this explicit check:
  -- the caller must be the creator or a participant in this exact shared
  -- match whose history-sharing consent has been recorded.
  select g.* into v_parent
  from public.practice_games g
  where g.id = p_practice_game_id
    and exists (
      select 1
      from public.practice_match_participants mp
      where mp.practice_game_id = g.id
        and mp.profile_id = auth.uid()
        and (g.created_by = auth.uid() or mp.history_shared_at is not null)
    )
  for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', v_parent.completed_at,
      'winner', v_parent.winner,
      'dno_progression_result', v_parent.dno_progression_result,
      'dno_progression_ended', exists (
        select 1 from public.practice_dno_progressions p
        where p.id = v_parent.dno_progression_id and p.status = 'ended'
      )
    );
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

    v_my_reached := coalesce(v_parent.my_score, 0) >= coalesce(v_my_target, 2147483647);
    v_opponent_reached := coalesce(v_parent.opponent_score, 0) >= coalesce(v_opponent_target, 2147483647);

    if v_my_reached and v_opponent_reached then
      -- The last scored game's winner decides when both rating targets are
      -- reached by the same submitted game. Results are stored in the
      -- match creator's perspective, independent of who submitted the score.
      select r.winner into v_last_game_winner
      from public.practice_game_results r
      where r.practice_game_id = p_practice_game_id
        and r.result_status = 'scored'
        and r.winner in ('me', 'opponent')
      order by r.game_number desc
      limit 1;
      if v_last_game_winner is null then
        raise exception 'The last scored game winner is required to complete this match';
      end if;
      v_winner := v_last_game_winner;
    elsif v_my_reached then
      v_winner := 'me';
    elsif v_opponent_reached then
      v_winner := 'opponent';
    end if;
  end if;

  -- A previously recorded winner is retained only when neither target has
  -- determined the outcome. It must not override the last-game rule above.
  if v_winner is null then
    v_winner := v_parent.winner;
  end if;

  if v_parent.practice_type = 'opponent'
     and v_parent.bet_mode = 'double_or_nothing'
     and v_parent.dno_progression_id is not null then

    -- An active shared match is authorized by its consented participant
    -- rows above. Historical DNO progression visibility is a separate
    -- permission, so history_shared_at on the progression itself is not a
    -- prerequisite for finishing this currently shared match.
    select p.* into v_progression
    from public.practice_dno_progressions p
    where p.id = v_parent.dno_progression_id
      and (
        p.created_by = auth.uid()
        or (
          v_parent.shared_with_profile_id is not null
          and p.participant_low_id = least(v_parent.created_by, v_parent.shared_with_profile_id)
          and p.participant_high_id = greatest(v_parent.created_by, v_parent.shared_with_profile_id)
          and auth.uid() in (p.participant_low_id, p.participant_high_id)
        )
      )
    for update;

    if not found then
      raise exception 'DNO progression not found or access denied' using errcode = '42501';
    end if;
    if v_progression.status <> 'active' then
      raise exception 'This DNO progression has already ended';
    end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_winner is null then
      update public.practice_dno_progressions
      set status = 'ended', final_result = v_dno_before, ended_at = now(), updated_at = now()
      where id = v_progression.id;

      update public.practice_games
      set completed_at = coalesce(completed_at, now()), winner = null, wager_settled = false,
          my_winnings = 0, opponent_winnings = 0,
          my_dno_value = case when v_parent.created_by = v_progression.created_by
            then greatest(v_dno_before, 0) else greatest(-v_dno_before, 0) end,
          opponent_dno_value = case when v_parent.created_by = v_progression.created_by
            then greatest(-v_dno_before, 0) else greatest(v_dno_before, 0) end,
          dno_wager_amount = case when v_dno_before <> 0
            then abs(v_dno_before) * 2 else v_progression.starting_amount end,
          dno_earned_before = v_dno_before, dno_earned_after = v_dno_before,
          dno_match_outcome = 'interrupted', dno_progression_result = v_dno_before
      where id = p_practice_game_id;

      update public.practice_games
      set dno_progression_result = v_dno_before
      where dno_progression_id = v_progression.id;

      return jsonb_build_object(
        'id', p_practice_game_id,
        'completed_at', (select g.completed_at from public.practice_games g where g.id = p_practice_game_id),
        'winner', null,
        'dno_progression_result', v_dno_before,
        'dno_progression_ended', true
      );
    end if;

    v_actual_amount := case when v_dno_before <> 0
      then abs(v_dno_before) * 2 else v_progression.starting_amount end;

    -- DNO progression amounts are always from the progression owner's
    -- perspective, even when the linked opponent created this match.
    v_owner_won :=
      (v_parent.created_by = v_progression.created_by and v_winner = 'me')
      or
      (v_parent.created_by <> v_progression.created_by and v_winner = 'opponent');

    if v_owner_won then
      v_dno_after := case
        when v_dno_before > 0 then v_dno_before * 2
        when v_dno_before < 0 then 0
        else v_progression.starting_amount end;
      v_dno_outcome := 'won';
    else
      v_dno_after := case
        when v_dno_before < 0 then v_dno_before * 2
        when v_dno_before > 0 then 0
        else -v_progression.starting_amount end;
      v_dno_outcome := 'lost';
      v_progression_ended := true;
    end if;

    v_my_dno := case when v_parent.created_by = v_progression.created_by
      then greatest(v_dno_after, 0) else greatest(-v_dno_after, 0) end;
    v_opponent_dno := case when v_parent.created_by = v_progression.created_by
      then greatest(-v_dno_after, 0) else greatest(v_dno_after, 0) end;

    update public.practice_dno_progressions
    set current_earned = v_dno_after,
        status = case when v_progression_ended then 'ended' else status end,
        final_result = case when v_progression_ended then v_dno_after else null end,
        ended_at = case when v_progression_ended then now() else ended_at end,
        updated_at = now()
    where id = v_progression.id;

    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        winner = v_winner,
        my_winnings = 0,
        opponent_winnings = 0,
        my_dno_value = v_my_dno,
        opponent_dno_value = v_opponent_dno,
        wager_settled = false,
        dno_wager_amount = v_actual_amount,
        dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after,
        dno_match_outcome = v_dno_outcome,
        dno_progression_result = case when v_progression_ended then v_dno_after else null end
    where id = p_practice_game_id;

    if v_progression_ended then
      update public.practice_games
      set dno_progression_result = v_dno_after
      where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', (select g.completed_at from public.practice_games g where g.id = p_practice_game_id),
      'winner', (select g.winner from public.practice_games g where g.id = p_practice_game_id),
      'dno_progression_result', v_dno_after,
      'dno_progression_ended', v_progression_ended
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
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()),
      winner = v_winner,
      my_winnings = case when v_winner = 'me' then v_actual_amount else 0 end,
      opponent_winnings = case when v_winner = 'opponent' then v_actual_amount else 0 end,
      wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'completed_at', (select g.completed_at from public.practice_games g where g.id = p_practice_game_id),
    'winner', (select g.winner from public.practice_games g where g.id = p_practice_game_id)
  );
end;
$function$;

revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;

-- The finish RPC uses the active match's participant consent rather than the
-- separate historical DNO progression sharing marker.
comment on function public.finish_practice_game(uuid) is
  'Atomically finalizes an authorized Practice match, applies IBA target and last-game winner rules, and settles DNO from the progression owner perspective.';
