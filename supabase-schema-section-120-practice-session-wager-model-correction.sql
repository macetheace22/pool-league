-- All opponent Practice sessions represent full matches, not individual rack games.
-- Correct the historical classification without changing wager configuration,
-- settlement flags, winnings, DNO progression, or per-game result history.
update public.practice_games
set wager_model = 'match'
where practice_type = 'opponent'
  and wager_model is distinct from 'match';

-- Keep the default aligned with the match-level model for future rows that do
-- not explicitly supply wager_model. Skills/drills remain a separate practice_type.
alter table public.practice_games
  alter column wager_model set default 'match';
