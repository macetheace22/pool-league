-- Scope legacy cross-account DNO lookup to the selected opponent.
-- The previous one-argument RPC only knew the caller's player number, so it
-- could return an active progression with any opponent owned by that player.
-- Require the progression owner to be the selected opponent as well.

drop function if exists public.get_active_dno_progression(text);

create or replace function public.get_active_dno_progression(
  p_caller_player_num text,
  p_opponent_player_num text
)
returns public.practice_dno_progressions
language sql
security definer
set search_path = ''
stable
as $function$
  select d.*
  from public.practice_dno_progressions d
  join public.profiles caller on caller.id = (select auth.uid())
  join public.profiles progression_owner on progression_owner.id = d.created_by
  where caller.player_num = p_caller_player_num
    and caller.player_num = d.opponent_player_num
    and progression_owner.player_num = p_opponent_player_num
    and d.status = 'active'
    and d.created_by <> (select auth.uid())
  order by d.created_at desc
  limit 1;
$function$;

revoke all on function public.get_active_dno_progression(text, text) from public, anon;
grant execute on function public.get_active_dno_progression(text, text) to authenticated;
