-- League Track-a-Rack is private to the player who records it.
-- Practice and manager workflows retain their existing access rules.
-- A League event must be recorded by the authenticated profile and use that
-- profile's own linked IBA player number. Managers do not get a read bypass.

drop policy if exists "log or manage own shot events" on public.shot_events;
create policy "log or manage own shot events"
on public.shot_events
for all
to authenticated
using (
  (
    context_type = 'live_match'
    and recorded_by = (select auth.uid())
    and profile_id is null
    and player_num = (select p.player_num from public.profiles p where p.id = (select auth.uid()))
  )
  or (
    context_type <> 'live_match'
    and (
      public.current_role_name() = 'manager'
      or (
        recorded_by = (select auth.uid())
        and (
          (team_id is not null and public.is_on_team(team_id))
          or (
            team_id is null
            and context_type = 'practice_game'
            and public.can_write_practice_shot_event(context_id, player_num, profile_id)
          )
        )
      )
    )
  )
)
with check (
  (
    context_type = 'live_match'
    and recorded_by = (select auth.uid())
    and profile_id is null
    and player_num = (select p.player_num from public.profiles p where p.id = (select auth.uid()))
    and team_id is not null
    and public.is_on_team(team_id)
  )
  or (
    context_type <> 'live_match'
    and recorded_by = (select auth.uid())
    and (
      public.current_role_name() = 'manager'
      or (team_id is not null and public.is_on_team(team_id))
      or (
        team_id is null
        and context_type = 'practice_game'
        and public.can_write_practice_shot_event(context_id, player_num, profile_id)
      )
    )
  )
);

drop policy if exists "read Track a Rack racks" on public.track_a_rack_racks;
create policy "read Track a Rack racks" on public.track_a_rack_racks
for select to authenticated
using (
  owner_profile_id = (select auth.uid())
  or (
    context_type <> 'live_match'
    and (
      public.current_role_name() = 'manager'
      or (team_id is not null and public.is_on_team(team_id))
      or exists (
        select 1 from public.practice_games pg
        where pg.id = context_id and context_type = 'practice_game'
          and pg.shared_with_profile_id = (select auth.uid())
      )
    )
  )
);

drop policy if exists "create Track a Rack racks" on public.track_a_rack_racks;
create policy "create Track a Rack racks" on public.track_a_rack_racks
for insert to authenticated
with check (
  owner_profile_id = (select auth.uid())
  and (
    (team_id is not null and public.is_on_team(team_id))
    or (team_id is null and context_type = 'practice_game')
  )
  and (
    context_type <> 'live_match'
    or exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.player_num is not null
    )
  )
);

drop policy if exists "update Track a Rack racks" on public.track_a_rack_racks;
create policy "update Track a Rack racks" on public.track_a_rack_racks
for update to authenticated
using (
  owner_profile_id = (select auth.uid())
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
)
with check (
  owner_profile_id = (select auth.uid())
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
);

drop policy if exists "delete Track a Rack racks" on public.track_a_rack_racks;
create policy "delete Track a Rack racks" on public.track_a_rack_racks
for delete to authenticated
using (
  owner_profile_id = (select auth.uid())
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
);

drop policy if exists "read Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls;
create policy "read Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls
for select to authenticated
using (
  exists (
    select 1 from public.track_a_rack_racks r
    where r.id = rack_id
      and (
        r.owner_profile_id = (select auth.uid())
        or (
          r.context_type <> 'live_match'
          and (
            public.current_role_name() = 'manager'
            or (r.team_id is not null and public.is_on_team(r.team_id))
            or exists (
              select 1 from public.practice_games pg
              where pg.id = r.context_id and r.context_type = 'practice_game'
                and pg.shared_with_profile_id = (select auth.uid())
            )
          )
        )
      )
  )
);
