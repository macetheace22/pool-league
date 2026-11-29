-- Section 114: Allow app-only users to track their own Practice shots.
-- League and opponent shot tracking continue to use real IBA player numbers.
alter table public.shot_events
  add column if not exists profile_id uuid references public.profiles(id);

alter table public.shot_events
  alter column player_num drop not null;

alter table public.shot_events
  drop constraint if exists shot_events_player_or_profile_identity_check;

alter table public.shot_events
  add constraint shot_events_player_or_profile_identity_check
  check (
    (player_num is not null and profile_id is null)
    or
    (player_num is null and context_type = 'practice_game' and profile_id is not null)
  );

comment on column public.shot_events.profile_id is
  'App profile identity for practice-only shot tracking when the user has no IBA player number.';

create or replace function public.can_write_practice_shot_event(
  p_context_id uuid,
  p_player_num text,
  p_profile_id uuid default null
)
returns boolean
language sql
security definer
set search_path to public
as $function$
  select exists (
    select 1
    from public.practice_games pg
    left join public.profiles creator on creator.id = pg.created_by
    where pg.id = p_context_id
      and (pg.created_by = (select auth.uid()) or pg.shared_with_profile_id = (select auth.uid()))
      and (
        (p_player_num is not null and p_player_num in (creator.player_num, pg.opponent_player_num))
        or
        (p_profile_id is not null and p_profile_id in (pg.created_by, pg.shared_with_profile_id))
      )
      and (
        p_player_num is null
        or p_player_num in (creator.player_num, pg.opponent_player_num)
      )
  );
$function$;

drop policy if exists "log or manage own shot events" on public.shot_events;

create policy "log or manage own shot events"
on public.shot_events
for all
to authenticated
using (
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
with check (
  recorded_by = (select auth.uid())
  and (
    public.current_role_name() = 'manager'
    or (team_id is not null and public.is_on_team(team_id))
    or (
      team_id is null
      and context_type = 'practice_game'
      and public.can_write_practice_shot_event(context_id, player_num, profile_id)
    )
  )
  and (
    player_num is not null
    or (context_type = 'practice_game' and profile_id is not null)
  )
);

revoke all on function public.can_write_practice_shot_event(uuid, text, uuid) from public, anon;
grant execute on function public.can_write_practice_shot_event(uuid, text, uuid) to authenticated;

grant select, insert, update, delete on table public.shot_events to authenticated;
