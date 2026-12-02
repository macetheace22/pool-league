-- Repair the December 1 Bill/Jason match that was switched from Single Wager
-- to Double or Nothing during setup, but whose wager change did not persist.
--
-- Jason created the match and won 78-55. It is the first match in the shared
-- DNO progression, so the $20 starting amount should have advanced to $40.
-- Preserve all scores/results; remove only the incorrect Single Wager settlement.

do $precondition$
begin
  if not exists (
    select 1
    from public.practice_games g
    where g.id = '7edce999-7d55-4f63-8ce1-64753986fc82'
      and g.created_by = '62579738-b52c-45b5-b8a1-1fb4f5dffb95'
      and g.shared_with_profile_id = '8b5174ba-f298-4512-8017-05302923cff0'
      and g.practice_type = 'opponent'
      and g.wager_model = 'match'
      and g.bet_mode = 'single'
      and g.bet_amount = 20
      and g.my_score = 78
      and g.opponent_score = 55
      and g.winner = 'me'
      and g.completed_at is not null
      and g.wager_settled is true
      and g.my_winnings = 20
      and g.opponent_winnings = 0
      and g.dno_progression_id is null
  ) then
    raise exception 'Expected original Bill/Jason Single Wager match was not found in the expected state; no repair applied';
  end if;

  if not exists (
    select 1
    from public.practice_dno_progressions p
    where p.id = '436f83a9-6aa7-4b75-9fd5-8dafff34fd68'
      and p.created_by = '62579738-b52c-45b5-b8a1-1fb4f5dffb95'
      and p.opponent_player_num = '24193'
      and p.status = 'active'
      and p.starting_amount = 20
      and p.current_earned = 0
  ) then
    raise exception 'Expected active Bill/Jason DNO progression was not found in the expected state; no repair applied';
  end if;

  if not exists (
    select 1
    from public.practice_games g
    where g.id = 'a60998b4-522c-46c1-af7c-170ce7311eed'
      and g.dno_progression_id = '436f83a9-6aa7-4b75-9fd5-8dafff34fd68'
      and g.bet_mode = 'double_or_nothing'
      and g.completed_at is null
  ) then
    raise exception 'Expected unfinished follow-on DNO match was not found; no repair applied';
  end if;
end;
$precondition$;

-- The first DNO match was won by its creator (Jason): $20 doubles to $40.
update public.practice_dno_progressions
set current_earned = 40,
    updated_at = now()
where id = '436f83a9-6aa7-4b75-9fd5-8dafff34fd68';

-- Reclassify the completed 78-55 match as the first DNO match. The match
-- winner and all scoring fields remain unchanged; match-level cash settlement
-- is cleared because DNO settles at progression level.
update public.practice_games
set bet_mode = 'double_or_nothing',
    dno_progression_id = '436f83a9-6aa7-4b75-9fd5-8dafff34fd68',
    wager_settled = false,
    my_winnings = 0,
    opponent_winnings = 0,
    my_dno_value = 40,
    opponent_dno_value = 0,
    dno_wager_amount = 20,
    dno_earned_before = 0,
    dno_earned_after = 40,
    dno_match_outcome = 'won',
    dno_progression_result = null
where id = '7edce999-7d55-4f63-8ce1-64753986fc82';

-- Keep the seven per-game score records, but make their wager metadata match
-- the corrected parent match.
update public.practice_game_results
set bet_mode = 'double_or_nothing',
    bet_amount = 20
where practice_game_id = '7edce999-7d55-4f63-8ce1-64753986fc82';

-- The existing unfinished follow-on match remains attached to the same
-- progression. Its eventual DNO wager is read from progression.current_earned
-- by finish_practice_game, now correctly $40.
