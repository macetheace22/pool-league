-- Track-a-Rack end-to-end compatibility and shared-rack integrity.
-- Ultimate Pool uses count-based capture; numbered-ball identification remains
-- available only for 8-ball, 9-ball, and 10-ball.

alter table public.track_a_rack_racks
  drop constraint if exists track_a_rack_racks_game_type_check,
  add constraint track_a_rack_racks_game_type_check
    check (game_type in ('8ball', '9ball', '10ball', 'ultimate'));

-- One rack ledger per Practice game/set/rack. The prior data audit found no
-- duplicate practice rack keys, so this can be enforced without data loss.
create unique index if not exists track_a_rack_practice_game_rack_unique
  on public.track_a_rack_racks (
    context_id,
    (coalesce(set_num, -2147483648)),
    rack_number
  )
  where context_type = 'practice_game';

create or replace function public.get_or_create_shared_practice_track_rack(
  p_context_id uuid,
  p_set_num integer,
  p_rack_number integer,
  p_game_type text
)
returns public.track_a_rack_racks
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_game public.practice_games%rowtype;
  v_rack public.track_a_rack_racks%rowtype;
  v_preferences public.track_a_rack_preferences%rowtype;
begin
  if v_caller is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  select * into v_game
  from public.practice_games pg
  where pg.id = p_context_id
    and pg.practice_type = 'opponent'
    and pg.shared_with_profile_id is not null
    and (pg.created_by = v_caller or pg.shared_with_profile_id = v_caller);

  if not found then
    raise exception 'NOT_A_SHARED_PRACTICE_PARTICIPANT' using errcode = '42501';
  end if;

  if p_rack_number is null or p_rack_number < 1
     or p_game_type is null
     or p_game_type not in ('8ball', '9ball', '10ball', 'ultimate') then
    raise exception 'INVALID_TRACK_A_RACK_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_context_id::text || ':' || coalesce(p_set_num::text, 'null') || ':' || p_rack_number::text,
      0
    )
  );

  select * into v_rack
  from public.track_a_rack_racks r
  where r.context_type = 'practice_game'
    and r.context_id = p_context_id
    and r.set_num is not distinct from p_set_num
    and r.rack_number = p_rack_number
  order by (r.owner_profile_id = v_game.created_by) desc, r.created_at
  limit 1
  for update;

  if found then
    -- Normalize any legacy participant-owned row to the creator-owned ledger.
    if v_rack.owner_profile_id <> v_game.created_by then
      update public.track_a_rack_racks
      set owner_profile_id = v_game.created_by
      where id = v_rack.id
      returning * into v_rack;
    end if;
    return v_rack;
  end if;

  select * into v_preferences
  from public.track_a_rack_preferences pref
  where pref.profile_id = v_game.created_by;

  insert into public.track_a_rack_racks (
    context_type, context_id, set_num, rack_number, game_type,
    owner_profile_id, team_id, opponent_tracking_enabled,
    tracking_profile, settings_snapshot, ball_identification_enabled
  ) values (
    'practice_game', p_context_id, p_set_num, p_rack_number, p_game_type,
    v_game.created_by, null, true,
    coalesce(v_preferences.tracking_profile, 'standard'),
    coalesce(v_preferences.settings, '{}'::jsonb),
    coalesce(v_preferences.ball_identification_enabled, false)
  )
  returning * into v_rack;

  return v_rack;
end;
$function$;

revoke all on function public.get_or_create_shared_practice_track_rack(uuid, integer, integer, text) from public, anon;
grant execute on function public.get_or_create_shared_practice_track_rack(uuid, integer, integer, text) to authenticated;

comment on index public.track_a_rack_practice_game_rack_unique is
  'Prevents duplicate Track-a-Rack ledgers for a Practice game, set, and rack, including null set numbers.';
