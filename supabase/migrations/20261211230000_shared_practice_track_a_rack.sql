-- Shared Practice Track-a-Rack: one rack ledger per shared Practice game.
-- The RPC validates the exact two participants and always anchors rack ownership
-- to the session creator, regardless of which participant opens tracking first.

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

  if p_rack_number < 1 or p_game_type not in ('8ball', '9ball', '10ball') then
    raise exception 'INVALID_TRACK_A_RACK_INPUT' using errcode = '22023';
  end if;

  -- Serialize first-open races for this exact match/set/rack.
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

-- The shared participant may update the shared Practice rack, but not League racks.
drop policy if exists "update Track a Rack racks" on public.track_a_rack_racks;
create policy "update Track a Rack racks" on public.track_a_rack_racks
for update to authenticated
using (
  owner_profile_id = (select auth.uid())
  or (
    context_type = 'practice_game'
    and exists (
      select 1 from public.practice_games pg
      where pg.id = context_id
        and pg.shared_with_profile_id = (select auth.uid())
        and owner_profile_id = pg.created_by
    )
  )
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
)
with check (
  owner_profile_id = (select auth.uid())
  or (
    context_type = 'practice_game'
    and exists (
      select 1 from public.practice_games pg
      where pg.id = context_id
        and pg.created_by = owner_profile_id
        and (pg.created_by = (select auth.uid()) or pg.shared_with_profile_id = (select auth.uid()))
    )
  )
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
);

-- Pocketed-ball details are writable by either participant only on their shared game.
drop policy if exists "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls;
create policy "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls
for all to authenticated
using (
  exists (
    select 1 from public.track_a_rack_racks r
    where r.id = rack_id and (
      r.owner_profile_id = (select auth.uid())
      or (
        r.context_type = 'practice_game'
        and exists (
          select 1 from public.practice_games pg
          where pg.id = r.context_id
            and (pg.created_by = (select auth.uid()) or pg.shared_with_profile_id = (select auth.uid()))
        )
      )
    )
  )
)
with check (
  exists (
    select 1 from public.track_a_rack_racks r
    where r.id = rack_id and (
      r.owner_profile_id = (select auth.uid())
      or (
        r.context_type = 'practice_game'
        and exists (
          select 1 from public.practice_games pg
          where pg.id = r.context_id
            and (pg.created_by = (select auth.uid()) or pg.shared_with_profile_id = (select auth.uid()))
        )
      )
    )
  )
);

-- Both participants can read each other's shot records within the exact shared game.
-- Writes still require recorded_by = auth.uid() and the existing participant/
-- player-identity validation in the "log or manage own shot events" policy.
drop policy if exists "read shared Practice Track a Rack events" on public.shot_events;
create policy "read shared Practice Track a Rack events" on public.shot_events
for select to authenticated
using (
  context_type = 'practice_game'
  and public.can_write_practice_shot_event(context_id, player_num, profile_id)
);

comment on function public.get_or_create_shared_practice_track_rack(uuid, integer, integer, text)
is 'Returns the single creator-owned Track-a-Rack ledger for an exact shared Practice game; validates both participants and serializes first-open races.';
