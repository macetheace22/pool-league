-- Practice betting
-- Betting is optional and applies only to opponent practice matches.
-- DNO winnings are a current streak value: wins double it; a loss resets
-- that streak to $0. Single-wager wins add to settled winnings. Losing a
-- wager never creates a negative balance.
alter table public.practice_games
  add column if not exists bet_mode text,
  add column if not exists bet_amount numeric(12,2),
  add column if not exists my_winnings numeric(12,2) not null default 0,
  add column if not exists opponent_winnings numeric(12,2) not null default 0,
  add column if not exists my_dno_value numeric(12,2) not null default 0,
  add column if not exists opponent_dno_value numeric(12,2) not null default 0;

alter table public.practice_game_results
  add column if not exists bet_mode text,
  add column if not exists bet_amount numeric(12,2),
  add column if not exists my_winnings numeric(12,2) not null default 0,
  add column if not exists opponent_winnings numeric(12,2) not null default 0,
  add column if not exists my_dno_value_after numeric(12,2) not null default 0,
  add column if not exists opponent_dno_value_after numeric(12,2) not null default 0;

alter table public.practice_games
  drop constraint if exists practice_games_bet_mode_valid,
  drop constraint if exists practice_games_bet_amount_positive,
  drop constraint if exists practice_games_winnings_nonnegative,
  drop constraint if exists practice_games_dno_nonnegative;

alter table public.practice_games
  add constraint practice_games_bet_mode_valid
    check (bet_mode is null or bet_mode in ('single','double_or_nothing')),
  add constraint practice_games_bet_amount_positive
    check (bet_amount is null or bet_amount > 0),
  add constraint practice_games_winnings_nonnegative
    check (my_winnings >= 0 and opponent_winnings >= 0),
  add constraint practice_games_dno_nonnegative
    check (my_dno_value >= 0 and opponent_dno_value >= 0);

alter table public.practice_game_results
  drop constraint if exists practice_game_results_bet_mode_valid,
  drop constraint if exists practice_game_results_bet_amount_positive,
  drop constraint if exists practice_game_results_winnings_nonnegative,
  drop constraint if exists practice_game_results_dno_nonnegative;

alter table public.practice_game_results
  add constraint practice_game_results_bet_mode_valid
    check (bet_mode is null or bet_mode in ('single','double_or_nothing')),
  add constraint practice_game_results_bet_amount_positive
    check (bet_amount is null or bet_amount > 0),
  add constraint practice_game_results_winnings_nonnegative
    check (my_winnings >= 0 and opponent_winnings >= 0),
  add constraint practice_game_results_dno_nonnegative
    check (my_dno_value_after >= 0 and opponent_dno_value_after >= 0);

-- Drop the old four-argument RPC so there is one authoritative scoring
-- signature. The application now always supplies betting information.
drop function if exists public.record_practice_game_result(uuid, integer, integer, text);

create or replace function public.record_practice_game_result(
  p_practice_game_id uuid,
  p_my_points integer default null,
  p_opponent_points integer default null,
  p_winner text default null,
  p_bet_mode text default 'single',
  p_bet_amount numeric default null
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

  if p_bet_mode not in ('single','double_or_nothing') then
    raise exception 'A valid betting option is required';
  end if;

  if p_bet_amount is null or p_bet_amount <= 0 then
    raise exception 'A wager amount greater than $0 is required';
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

  v_my_dno_before := coalesce(v_parent.my_dno_value, 0);
  v_opponent_dno_before := coalesce(v_parent.opponent_dno_value, 0);
  v_my_settled_before := greatest(0, coalesce(v_parent.my_winnings, 0) - v_my_dno_before);
  v_opponent_settled_before := greatest(0, coalesce(v_parent.opponent_winnings, 0) - v_opponent_dno_before);

  v_my_dno_after := 0;
  v_opponent_dno_after := 0;
  v_my_winnings_after := v_my_settled_before;
  v_opponent_winnings_after := v_opponent_settled_before;

  if p_bet_mode = 'double_or_nothing' then
    if v_winner = 'me' then
      v_my_dno_after := case when v_my_dno_before > 0 then v_my_dno_before * 2 else p_bet_amount end;
      v_my_winnings_after := v_my_settled_before + v_my_dno_after;
      -- The opponent's DNO streak is not active because the match wager
      -- belongs to the player who selected it; a loss ends their current DNO
      -- value rather than creating a debt.
      v_opponent_winnings_after := v_opponent_settled_before;
    else
      v_opponent_dno_after := case when v_opponent_dno_before > 0 then v_opponent_dno_before * 2 else p_bet_amount end;
      v_opponent_winnings_after := v_opponent_settled_before + v_opponent_dno_after;
    end if;
  else
    if v_winner = 'me' then
      v_my_winnings_after := v_my_settled_before + p_bet_amount;
    else
      v_opponent_winnings_after := v_opponent_settled_before + p_bet_amount;
    end if;
  end if;

  insert into public.practice_game_results
    (practice_game_id, game_number, my_points, opponent_points, winner,
     bet_mode, bet_amount, my_winnings, opponent_winnings,
     my_dno_value_after, opponent_dno_value_after)
  select p_practice_game_id, coalesce(max(game_number), 0) + 1,
         v_my_points, v_opponent_points, v_winner,
         p_bet_mode, p_bet_amount, v_my_winnings_after, v_opponent_winnings_after,
         v_my_dno_after, v_opponent_dno_after
  from public.practice_game_results
  where practice_game_id = p_practice_game_id
  returning * into v_result;

  update public.practice_games
  set my_score = coalesce(my_score, 0) + v_my_add,
      opponent_score = coalesce(opponent_score, 0) + v_opponent_add,
      bet_mode = p_bet_mode,
      bet_amount = p_bet_amount,
      my_winnings = v_my_winnings_after,
      opponent_winnings = v_opponent_winnings_after,
      my_dno_value = v_my_dno_after,
      opponent_dno_value = v_opponent_dno_after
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

grant execute on function public.record_practice_game_result(uuid, integer, integer, text, text, numeric) to authenticated;

create or replace function public.undo_last_practice_game_result(p_practice_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_is_shared_viewer boolean;
  v_removed public.practice_game_results%rowtype;
  v_my_score integer;
  v_opponent_score integer;
  v_removed_json jsonb;
  v_last public.practice_game_results%rowtype;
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

  if v_parent.completed_at is not null then
    raise exception 'A completed practice session cannot be changed';
  end if;

  select * into v_removed
  from public.practice_game_results
  where practice_game_id = p_practice_game_id
  order by game_number desc
  limit 1
  for update;

  if not found then
    raise exception 'There is no game result to undo';
  end if;

  delete from public.practice_game_results where id = v_removed.id;

  select
    coalesce(sum(case when v_parent.scoring_method = 'race_to_points' and v_parent.game_type = '8ball'
      then coalesce(my_points, 0) when winner = 'me' then 1 else 0 end), 0)::integer,
    coalesce(sum(case when v_parent.scoring_method = 'race_to_points' and v_parent.game_type = '8ball'
      then coalesce(opponent_points, 0) when winner = 'opponent' then 1 else 0 end), 0)::integer
  into v_my_score, v_opponent_score
  from public.practice_game_results
  where practice_game_id = p_practice_game_id;

  select *
    into v_last
    from public.practice_game_results
   where practice_game_id = p_practice_game_id
   order by game_number desc
   limit 1;

  update public.practice_games
  set my_score = v_my_score,
      opponent_score = v_opponent_score,
      winner = null,
      completed_at = null,
      my_winnings = coalesce(v_last.my_winnings, 0),
      opponent_winnings = coalesce(v_last.opponent_winnings, 0),
      my_dno_value = coalesce(v_last.my_dno_value_after, 0),
      opponent_dno_value = coalesce(v_last.opponent_dno_value_after, 0),
      bet_mode = coalesce(v_last.bet_mode, bet_mode),
      bet_amount = coalesce(v_last.bet_amount, bet_amount)
  where id = p_practice_game_id;

  if v_is_shared_viewer then
    v_removed_json := jsonb_build_object(
      'id', v_removed.id,
      'practice_game_id', v_removed.practice_game_id,
      'game_number', v_removed.game_number,
      'my_points', v_removed.opponent_points,
      'opponent_points', v_removed.my_points,
      'winner', case when v_removed.winner = 'me' then 'opponent' else 'me' end,
      'bet_mode', v_removed.bet_mode,
      'bet_amount', v_removed.bet_amount,
      'my_winnings', v_removed.opponent_winnings,
      'opponent_winnings', v_removed.my_winnings,
      'my_dno_value_after', v_removed.opponent_dno_value_after,
      'opponent_dno_value_after', v_removed.my_dno_value_after,
      'recorded_at', v_removed.recorded_at
    );
  else
    v_removed_json := to_jsonb(v_removed);
  end if;

  return jsonb_build_object(
    'removed', v_removed_json,
    'my_score', case when v_is_shared_viewer then v_opponent_score else v_my_score end,
    'opponent_score', case when v_is_shared_viewer then v_my_score else v_opponent_score end
  );
end;
$function$;

grant execute on function public.undo_last_practice_game_result(uuid) to authenticated;
