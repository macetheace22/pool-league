-- Permanently delete one Double or Nothing progression and every match
-- attached to it. This is intentionally separate from ending a progression.
create or replace function public.delete_dno_progression(p_progression_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select progression.*
    into v_progression
    from public.practice_dno_progressions progression
   where progression.id = p_progression_id
     and (
       progression.created_by = v_user_id
       or exists (
         select 1
           from public.profiles caller
          where caller.id = v_user_id
            and caller.player_num = progression.opponent_player_num
       )
       or exists (
         select 1
           from public.practice_opponents opponent
          where opponent.id = progression.opponent_id
            and opponent.linked_profile_id = v_user_id
       )
       or exists (
         select 1
           from public.practice_games shared_game
          where shared_game.dno_progression_id = progression.id
            and shared_game.shared_with_profile_id = v_user_id
       )
     )
   for update;

  if not found then
    raise exception 'Double or Nothing progression not found or access denied'
      using errcode = '42501';
  end if;

  -- shot_events uses a polymorphic context pointer, so remove its DNO match
  -- rows explicitly before deleting the practice_games records.
  delete from public.shot_events shot
   where shot.context_type = 'practice_game'
     and shot.context_id in (
       select game.id
         from public.practice_games game
        where game.dno_progression_id = p_progression_id
     );

  -- practice_game_results cascades from practice_games. This removes all
  -- completed and unfinished matches while leaving unrelated practice intact.
  delete from public.practice_games
   where dno_progression_id = p_progression_id;

  delete from public.practice_dno_progressions
   where id = p_progression_id;
end;
$$;

revoke all on function public.delete_dno_progression(uuid) from public, anon;
grant execute on function public.delete_dno_progression(uuid) to authenticated;
