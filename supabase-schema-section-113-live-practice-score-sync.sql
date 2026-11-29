-- Section 113: enable Supabase Realtime for shared live Practice score sync.
-- Run this once in the Supabase SQL Editor for the production project.
alter publication supabase_realtime add table public.practice_games;
alter publication supabase_realtime add table public.practice_game_results;
