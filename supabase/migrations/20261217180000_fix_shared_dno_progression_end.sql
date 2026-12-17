-- Allow either explicitly connected participant to end a shared DNO
-- progression when every match in that progression has shared-history consent.
-- The progression-level history_shared_at marker is not populated by the
-- current account-connection/history-consent workflow; consent is stored on
-- each practice match participant row.

create or replace function private.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog', 'public', 'private'
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_caller_id uuid := auth.uid();
begin
  if v_caller_id is null then
    raise exception 'DNO progression not found or access denied'
      using errcode = '42501';
  end if;

  select d.* into v_progression
  from public.practice_dno_progressions d
  where d.id = p_progression_id
    and (
      d.created_by = v_caller_id
      or (
        d.participant_low_id is not null
        and d.participant_high_id is not null
        and v_caller_id in (d.participant_low_id, d.participant_high_id)
        and exists (
          select 1
          from public.account_connections c
          where c.status = 'connected'
            and d.participant_low_id in (c.profile_low_id, c.profile_high_id)
            and d.participant_high_id in (c.profile_low_id, c.profile_high_id)
        )
        -- Do not allow a shared participant to end a progression if any
        -- match within it lacks explicit two-sided history consent.
        and exists (
          select 1 from public.practice_games g
          where g.dno_progression_id = d.id
        )
        and not exists (
          select 1
          from public.practice_games g
          where g.dno_progression_id = d.id
            and (
              not exists (
                select 1 from public.practice_match_participants mp
                where mp.practice_game_id = g.id
                  and mp.profile_id = d.participant_low_id
                  and mp.history_shared_at is not null
              )
              or not exists (
                select 1 from public.practice_match_participants mp
                where mp.practice_game_id = g.id
                  and mp.profile_id = d.participant_high_id
                  and mp.history_shared_at is not null
              )
            )
        )
      )
    )
  for update;

  if not found then
    raise exception 'DNO progression not found or access denied'
      using errcode = '42501';
  end if;

  if v_progression.status = 'ended' then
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

revoke all on function private.end_dno_progression(uuid) from public, anon;
grant execute on function private.end_dno_progression(uuid) to authenticated;

comment on function private.end_dno_progression(uuid) is
  'Ends a DNO progression for its creator or a connected participant when both participants explicitly shared every match in the progression.';
