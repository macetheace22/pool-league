-- Match-level wager settlement for opponent Practice.
-- Individual practice_game_results remain a score/shot-history ledger only.
alter table public.practice_games
  add column if not exists wager_settled boolean not null default false,
  add column if not exists wager_model text not null default 'match';

alter table public.practice_games
  drop constraint if exists practice_games_wager_model_valid;
alter table public.practice_games
  add constraint practice_games_wager_model_valid
    check (wager_model in ('rack', 'match'));

-- Preserve completed history as rack-level, while existing unfinished opponent
-- matches and new rows use the match-level model. This also keeps the brief
-- SQL-before-deploy window compatible with older app versions.
update public.practice_games
set wager_model = 'rack'
where completed_at is not null or practice_type = 'skills_drills';

update public.practice_games
set wager_model = 'match'
where practice_type = 'opponent' and completed_at is null;

-- Preserve historical completed records created under the former rack-level model.
update public.practice_games
set wager_settled = true
where completed_at is not null and bet_mode is not null;

drop function if exists public.record_practice_game_result(uuid, integer, integer, text, text, numeric);
create or replace function public.record_practice_game_result(
  p_practice_game_id uuid,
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
  v_is_shared_viewer boolean;
  v_winner text;
  v_my_points integer := p_my_points;
  v_opponent_points integer := p_opponent_points;
  v_result public.practice_game_results%rowtype;
  v_my_add integer;
  v_opponent_add integer;
  v_my_dno_before numeric(12,2);
  v_opponent_dno_before numeric(12,2);
  v_my_settled_before numeric(12,2);
  v_opponent_settled_before numeric(12,2);
  v_my_dno_after numeric(12,2);
  v_opponent_dno_after numeric(12,2);
  v_my_winnings_after numeric(12,2);
  v_opponent_winnings_after numeric(12,2);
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

  v_is_shared_viewer := v_parent.created_by <> (select auth.uid());

  if v_parent.practice_type <> 'opponent' or v_parent.completed_at is not null then
    raise exception 'This practice session is not open for scoring';
  end if;

  if v_parent.wager_model <> 'match' then
    raise exception 'This practice session is not using match-level wagers';
  end if;

  -- Wager configuration belongs to the parent match, not an individual
  -- game submission. Shared participants cannot overwrite it while scoring.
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

  -- Per-game rows record only the result. The single wager is settled once
  -- when finish_practice_game completes the match.
  v_my_dno_after := coalesce(v_parent.my_dno_value, 0);
  v_opponent_dno_after := coalesce(v_parent.opponent_dno_value, 0);
  v_my_winnings_after := coalesce(v_parent.my_winnings, 0);
  v_opponent_winnings_after := coalesce(v_parent.opponent_winnings, 0);

  insert into public.practice_game_results
    (practice_game_id, game_number, my_points, opponent_points, winner,
     bet_mode, bet_amount, my_winnings, opponent_winnings,
     my_dno_value_after, opponent_dno_value_after)
  select p_practice_game_id, coalesce(max(game_number), 0) + 1,
         v_my_points, v_opponent_points, v_winner,
         v_parent.bet_mode, v_parent.bet_amount, v_my_winnings_after, v_opponent_winnings_after,
         v_my_dno_after, v_opponent_dno_after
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
revoke all on function public.record_practice_game_result(uuid, integer, integer, text) from public, anon;
grant execute on function public.record_practice_game_result(uuid, integer, integer, text) to authenticated;

-- Compatibility overload for app tabs that were open before the frontend deploy.
-- The old six-argument call now records only the per-game score; its wager
-- arguments are intentionally ignored because the parent match owns the wager.
create or replace function public.record_practice_game_result(
  p_practice_game_id uuid,
  p_my_points integer,
  p_opponent_points integer,
  p_winner text,
  p_bet_mode text,
  p_bet_amount numeric
)
returns jsonb
language sql
security invoker
set search_path = public, pg_temp
as $function$
  select public.record_practice_game_result(
    p_practice_game_id, p_my_points, p_opponent_points, p_winner
  );
$function$;

revoke all on function public.record_practice_game_result(uuid, integer, integer, text, text, numeric) from public, anon;
grant execute on function public.record_practice_game_result(uuid, integer, integer, text, text, numeric) to authenticated;

create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  v_parent public.practice_games%rowtype;
  v_winner text := null;
  v_my_target integer;
  v_opponent_target integer;
  v_previous public.practice_games%rowtype;
  v_actual_amount numeric(12,2) := 0;
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and created_by = (select auth.uid())
  for update;

  if not found then
    raise exception 'Practice session not found or access denied';
  end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object('id', p_practice_game_id, 'completed_at', v_parent.completed_at, 'winner', v_parent.winner);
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
  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then
      raise exception 'A valid match wager is required before completion';
    end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then
      raise exception 'Single Game supports Single Wager only';
    end if;
    if v_parent.bet_mode = 'double_or_nothing' then
      select * into v_previous
      from public.practice_games previous
      where previous.created_by = v_parent.created_by
        and previous.id <> v_parent.id
        and previous.practice_type = 'opponent'
        and previous.wager_model = 'match'
        and previous.completed_at is not null
        and previous.completed_at < now()
        and (
          (v_parent.opponent_id is not null and previous.opponent_id = v_parent.opponent_id)
          or (v_parent.opponent_player_num is not null and previous.opponent_player_num = v_parent.opponent_player_num)
        )
      order by previous.completed_at desc
      limit 1;
      v_actual_amount := case
        when found and v_previous.bet_mode = 'double_or_nothing'
          and v_previous.winner = 'me' and coalesce(v_previous.my_dno_value, 0) > 0
          then v_previous.my_dno_value * 2
        else v_parent.bet_amount
      end;
    else
      v_actual_amount := v_parent.bet_amount;
    end if;
    if v_winner = 'me' then
      v_my_winnings := v_actual_amount;
      v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
      v_my_dno := case when v_parent.bet_mode = 'double_or_nothing' then v_actual_amount else 0 end;
    else
      v_my_winnings := coalesce(v_parent.my_winnings, 0);
      v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0) + v_actual_amount;
      v_my_dno := 0;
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
      my_dno_value = v_my_dno,
      opponent_dno_value = 0,
      wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id)
  );
end;
$$;
revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;

drop function if exists public.update_completed_practice_wagers(uuid, jsonb);

create or replace function public.update_completed_practice_wagers(
  p_practice_game_id uuid,
  p_bet_mode text,
  p_bet_amount numeric
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_previous public.practice_games%rowtype;
  v_amount numeric(12,2);
  v_my_winnings numeric(12,2);
  v_opponent_winnings numeric(12,2);
  v_my_dno numeric(12,2);
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id and created_by = (select auth.uid())
  for update;
  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;
  if v_parent.practice_type <> 'opponent' or v_parent.wager_model <> 'match' or v_parent.completed_at is null then
    raise exception 'Only completed match-level opponent sessions can have wager history edited';
  end if;
  if v_parent.winner is null then
    raise exception 'A wager can only be edited when the completed match has a winner';
  end if;
  if v_parent.winner not in ('me','opponent') then
    raise exception 'A wager can only be edited when the completed match has a winner';
  end if;
  if p_bet_mode not in ('single','double_or_nothing') or p_bet_amount is null or p_bet_amount <= 0 then
    raise exception 'Enter a valid match wager greater than $0';
  end if;
  if v_parent.scoring_method = 'single_game' and p_bet_mode <> 'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;

  v_amount := p_bet_amount;
  if p_bet_mode = 'double_or_nothing' then
    select * into v_previous
    from public.practice_games previous
    where previous.created_by = v_parent.created_by
      and previous.id <> v_parent.id
      and previous.practice_type = 'opponent'
      and previous.wager_model = 'match'
      and previous.completed_at is not null
      and previous.completed_at < v_parent.completed_at
      and (
        (v_parent.opponent_id is not null and previous.opponent_id = v_parent.opponent_id)
        or (v_parent.opponent_player_num is not null and previous.opponent_player_num = v_parent.opponent_player_num)
      )
    order by previous.completed_at desc limit 1;
    if found and v_previous.bet_mode = 'double_or_nothing'
      and v_previous.winner = 'me' and coalesce(v_previous.my_dno_value,0) > 0 then
      v_amount := v_previous.my_dno_value * 2;
    end if;
  end if;

  v_my_winnings := 0;
  v_opponent_winnings := 0;
  v_my_dno := 0;
  if v_parent.winner = 'me' then
    v_my_winnings := v_amount;
    if p_bet_mode = 'double_or_nothing' then v_my_dno := v_amount; end if;
  elsif v_parent.winner = 'opponent' then
    v_opponent_winnings := v_amount;
  end if;

  update public.practice_games
  set bet_mode = p_bet_mode, bet_amount = p_bet_amount,
      my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings,
      my_dno_value = v_my_dno, opponent_dno_value = 0, wager_settled = true
  where id = p_practice_game_id;

  return jsonb_build_object('practice_game_id', p_practice_game_id,
    'bet_mode', p_bet_mode, 'bet_amount', p_bet_amount,
    'my_winnings', v_my_winnings, 'opponent_winnings', v_opponent_winnings,
    'my_dno_value', v_my_dno);
end;
$function$;

revoke all on function public.update_completed_practice_wagers(uuid, text, numeric) from public, anon;
grant execute on function public.update_completed_practice_wagers(uuid, text, numeric) to authenticated;
