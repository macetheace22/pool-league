-- Allow either participant to discard an unfinished shared Practice match.
-- Remove only the selected unfinished match and its dependent details. Keep a
-- DNO progression whenever it still has any other match/history attached.

create or replace function public.discard_practice_game(p_practice_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game public.practice_games%rowtype;
begin
  select *
    into v_game
    from public.practice_games
   where id = p_practice_game_id
     and (
       created_by = (select auth.uid())
       or shared_with_profile_id = (select auth.uid())
     )
   for update;

  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied'
      using errcode = '42501';
  end if;

  if v_game.completed_at is not null or v_game.winner is not null then
    raise exception 'A completed practice match cannot be discarded';
  end if;

  delete from public.shot_events
   where context_type = 'practice_game'
     and context_id = p_practice_game_id;

  delete from public.practice_game_results
   where practice_game_id = p_practice_game_id;

  delete from public.practice_games
   where id = p_practice_game_id;

  -- A progression with earlier completed matches is historical data and must
  -- remain intact. Remove only an empty active progression with no matches left.
  if v_game.dno_progression_id is not null then
    delete from public.practice_dno_progressions progression
     where progression.id = v_game.dno_progression_id
       and progression.status = 'active'
       and not exists (
         select 1
           from public.practice_games remaining
          where remaining.dno_progression_id = progression.id
       );
  end if;
end;
$$;

revoke all on function public.discard_practice_game(uuid) from public, anon;
grant execute on function public.discard_practice_game(uuid) to authenticated;
