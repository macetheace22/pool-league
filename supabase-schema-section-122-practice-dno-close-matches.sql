-- When a DNO progression is explicitly ended, close every practice match
-- attached to it as well. Preserve each match's scores, winner, and wager
-- details; do not invent a winner for an interrupted/unfinished match.

drop function if exists public.end_dno_progression(uuid);
create or replace function public.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_caller_player_num text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p
  where p.id = (select auth.uid());

  select * into v_progression
  from public.practice_dno_progressions
  where id = p_progression_id
    and (created_by = (select auth.uid()) or opponent_player_num = v_caller_player_num)
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'DNO progression not found or access denied';
  end if;

  if v_progression.status = 'ended' then
    -- Repair any legacy rows left open by an earlier version of this function.
    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        dno_progression_result = coalesce(dno_progression_result, v_progression.final_result)
    where dno_progression_id = v_progression.id;

    return jsonb_build_object(
      'id', v_progression.id,
      'status', v_progression.status,
      'final_result', v_progression.final_result
    );
  end if;

  update public.practice_dno_progressions
  set status = 'ended',
      final_result = current_earned,
      ended_at = now(),
      updated_at = now()
  where id = v_progression.id;

  -- Close every match in this progression, including legacy rows that were
  -- never given completed_at. Keep winner/scores/results intact.
  update public.practice_games
  set completed_at = coalesce(completed_at, now()),
      dno_progression_result = v_progression.current_earned
  where dno_progression_id = v_progression.id;

  return jsonb_build_object(
    'id', v_progression.id,
    'status', 'ended',
    'final_result', v_progression.current_earned
  );
end;
$function$;

revoke all on function public.end_dno_progression(uuid) from public, anon;
grant execute on function public.end_dno_progression(uuid) to authenticated;
