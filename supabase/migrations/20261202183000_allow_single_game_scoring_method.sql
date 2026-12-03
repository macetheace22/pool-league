-- Allow the Practice UI's Single Game scoring method in the database constraint.
alter table public.practice_games
  drop constraint if exists practice_games_scoring_method_check;

alter table public.practice_games
  add constraint practice_games_scoring_method_check
    check (
      scoring_method is null
      or scoring_method in ('single_game', 'race_to_points', 'race_to_games', 'best_of_games')
    );
