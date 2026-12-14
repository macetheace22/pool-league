-- Safely allow the linked opponent to end a shared DNO progression.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_caller_id uuid := auth.uid();
  v_caller_player_num text;
begin
  if v_caller_id is null then
    raise exception 'DNO progression not found or access denied';
  end if;

  select p.player_num into v_caller_player_num
  from public.profiles p
  where p.id = v_caller_id;

  select * into v_progression
  from public.practice_dno_progressions
  where id = p_progression_id
    and (
      created_by = v_caller_id
      or (v_caller_player_num is not null and opponent_player_num = v_caller_player_num)
    )
  for update;

  if not found then
    raise exception 'DNO progression not found or access denied';
  end if;

  if v_progression.status = 'ended' then
    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        dno_progression_result = coalesce(dno_progression_result, v_progression.final_result)
    where dno_progression_id = v_progression.id;
    return jsonb_build_object('id',v_progression.id,'status',v_progression.status,'final_result',v_progression.final_result);
  end if;

  update public.practice_dno_progressions
  set status='ended', final_result=current_earned, ended_at=now(), updated_at=now()
  where id=v_progression.id;

  update public.practice_games
  set completed_at=coalesce(completed_at,now()),
      dno_progression_result=v_progression.current_earned
  where dno_progression_id=v_progression.id;

  return jsonb_build_object('id',v_progression.id,'status','ended','final_result',v_progression.current_earned);
end;
$function$;

revoke all on function private.end_dno_progression(uuid) from public, anon;
grant execute on function private.end_dno_progression(uuid) to authenticated;

create or replace function public.end_dno_progression(p_progression_id uuid)
returns jsonb
language sql
security invoker
set search_path = pg_catalog, public, private
as $function$
  select private.end_dno_progression(p_progression_id);
$function$;

revoke all on function public.end_dno_progression(uuid) from public, anon;
grant execute on function public.end_dno_progression(uuid) to authenticated;
