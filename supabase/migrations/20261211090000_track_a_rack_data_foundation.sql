-- Track-a-Rack foundation (additive; preserves legacy shot_events rows).
-- Profile preferences are stored now; profile/settings UI is intentionally a later phase.
create table if not exists public.track_a_rack_preferences (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  tracking_profile text not null default 'standard' check (tracking_profile in ('basic','standard','advanced','custom')),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  ball_identification_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists public.track_a_rack_racks (
  id uuid primary key default gen_random_uuid(),
  context_type text not null, context_id uuid not null, set_num integer, rack_number integer,
  game_type text not null check (game_type in ('8ball','9ball','10ball')),
  owner_profile_id uuid not null references public.profiles(id),
  team_id uuid references public.teams(id),
  opponent_tracking_enabled boolean not null default false,
  tracking_profile text not null default 'standard' check (tracking_profile in ('basic','standard','advanced','custom')),
  settings_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(settings_snapshot) = 'object'),
  ball_identification_enabled boolean not null default false,
  winner_player_num text, winner_profile_id uuid references public.profiles(id),
  runout boolean, break_and_run boolean, winning_ball_pocketed boolean,
  balls_pocketed_total integer check (balls_pocketed_total is null or balls_pocketed_total between 0 and 15),
  runout_source text check (runout_source is null or runout_source in ('manual','automatic','unknown')),
  break_and_run_source text check (break_and_run_source is null or break_and_run_source in ('manual','automatic','unknown')),
  started_at timestamptz not null default now(), completed_at timestamptz, created_at timestamptz not null default now(),
  constraint track_a_rack_winner_identity_check check (not (winner_player_num is not null and winner_profile_id is not null))
);
create index if not exists track_a_rack_racks_context_idx on public.track_a_rack_racks(context_type,context_id,set_num,rack_number);
create index if not exists track_a_rack_racks_owner_idx on public.track_a_rack_racks(owner_profile_id,created_at desc);

alter table public.shot_events
  add column if not exists rack_id uuid references public.track_a_rack_racks(id) on delete set null,
  add column if not exists shot_intent text,
  add column if not exists execution_type text,
  add column if not exists distance text,
  add column if not exists cut_direction text,
  add column if not exists foul_subtype text,
  add column if not exists turn_result text,
  add column if not exists carom boolean,
  add column if not exists winning_ball_pocketed boolean;
alter table public.shot_events
  drop constraint if exists shot_events_shot_intent_check,
  add constraint shot_events_shot_intent_check check (shot_intent is null or shot_intent in ('offensive','safety')),
  drop constraint if exists shot_events_execution_type_check,
  add constraint shot_events_execution_type_check check (execution_type is null or execution_type in ('standard','jump','kick','bank','combo','masse','two_way','breakout','carom')),
  drop constraint if exists shot_events_distance_check,
  add constraint shot_events_distance_check check (distance is null or distance in ('short','medium','long')),
  drop constraint if exists shot_events_cut_direction_check,
  add constraint shot_events_cut_direction_check check (cut_direction is null or cut_direction in ('left','straight','right')),
  drop constraint if exists shot_events_foul_subtype_check,
  add constraint shot_events_foul_subtype_check check (foul_subtype is null or foul_subtype in ('scratch','wrong_first_contact','other')),
  drop constraint if exists shot_events_turn_result_check,
  add constraint shot_events_turn_result_check check (turn_result is null or turn_result in ('retained','passed','rack_won','unknown'));
update public.shot_events set is_foul = true where is_scratch = true and is_foul = false;
alter table public.shot_events
  drop constraint if exists shot_events_scratch_is_foul_check,
  add constraint shot_events_scratch_is_foul_check check (not is_scratch or is_foul);

create table if not exists public.track_a_rack_pocketed_balls (
  id uuid primary key default gen_random_uuid(),
  rack_id uuid not null references public.track_a_rack_racks(id) on delete cascade,
  shot_event_id uuid not null references public.shot_events(id) on delete cascade,
  ball_number integer not null check (ball_number between 1 and 15),
  ball_group text check (ball_group is null or ball_group in ('solid','stripe','eight','nine','ten','unknown')),
  is_winning_ball boolean not null default false,
  recorded_at timestamptz not null default now(),
  unique (shot_event_id,ball_number)
);
create index if not exists track_a_rack_pocketed_balls_rack_idx on public.track_a_rack_pocketed_balls(rack_id,recorded_at);

alter table public.track_a_rack_preferences enable row level security;
alter table public.track_a_rack_racks enable row level security;
alter table public.track_a_rack_pocketed_balls enable row level security;

drop policy if exists "manage own Track a Rack preferences" on public.track_a_rack_preferences;
create policy "manage own Track a Rack preferences" on public.track_a_rack_preferences for all to authenticated
using (profile_id = (select auth.uid())) with check (profile_id = (select auth.uid()));

drop policy if exists "read Track a Rack racks" on public.track_a_rack_racks;
create policy "read Track a Rack racks" on public.track_a_rack_racks for select to authenticated
using (
 owner_profile_id = (select auth.uid()) or public.current_role_name() = 'manager'
 or (team_id is not null and public.is_on_team(team_id))
 or exists (select 1 from public.practice_games pg where pg.id = context_id and context_type = 'practice_game' and pg.shared_with_profile_id = (select auth.uid()))
);
drop policy if exists "create Track a Rack racks" on public.track_a_rack_racks;
create policy "create Track a Rack racks" on public.track_a_rack_racks for insert to authenticated
with check (owner_profile_id = (select auth.uid()) and ((team_id is not null and public.is_on_team(team_id)) or (team_id is null and context_type = 'practice_game')));
drop policy if exists "update Track a Rack racks" on public.track_a_rack_racks;
create policy "update Track a Rack racks" on public.track_a_rack_racks for update to authenticated
using (owner_profile_id = (select auth.uid()) or public.current_role_name() = 'manager')
with check (owner_profile_id = (select auth.uid()) or public.current_role_name() = 'manager');
drop policy if exists "delete Track a Rack racks" on public.track_a_rack_racks;
create policy "delete Track a Rack racks" on public.track_a_rack_racks for delete to authenticated
using (owner_profile_id = (select auth.uid()) or public.current_role_name() = 'manager');

drop policy if exists "read Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls;
create policy "read Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls for select to authenticated
using (exists (select 1 from public.track_a_rack_racks r where r.id = rack_id and (
 r.owner_profile_id = (select auth.uid()) or public.current_role_name() = 'manager'
 or (r.team_id is not null and public.is_on_team(r.team_id))
 or exists (select 1 from public.practice_games pg where pg.id = r.context_id and r.context_type = 'practice_game' and pg.shared_with_profile_id = (select auth.uid()))
)));
drop policy if exists "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls;
create policy "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls for all to authenticated
using (exists (select 1 from public.track_a_rack_racks r where r.id = rack_id and r.owner_profile_id = (select auth.uid())))
with check (exists (select 1 from public.track_a_rack_racks r where r.id = rack_id and r.owner_profile_id = (select auth.uid())));

revoke all on public.track_a_rack_preferences from public, anon;
revoke all on public.track_a_rack_racks from public, anon;
revoke all on public.track_a_rack_pocketed_balls from public, anon;

grant select,insert,update,delete on table public.track_a_rack_preferences to authenticated;
grant select,insert,update,delete on table public.track_a_rack_racks to authenticated;
grant select,insert,update,delete on table public.track_a_rack_pocketed_balls to authenticated;
comment on table public.track_a_rack_preferences is 'Persistent per-profile Track-a-Rack defaults; profile settings UI is delivered in a later development phase.';
comment on table public.track_a_rack_racks is 'One durable rack per league or practice context; settings_snapshot preserves choices for historical interpretation.';
comment on table public.track_a_rack_pocketed_balls is 'Optional ball-level detail; multiple balls can reference one shot event without multiplying shot attempts.';
comment on column public.shot_events.foul_subtype is 'Scratch is a foul subtype; is_scratch remains for legacy statistics and is_foul must also be true.';
comment on column public.track_a_rack_racks.runout_source is 'Manual or automatic provenance; manual values take precedence over inferred values.';
