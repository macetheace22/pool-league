-- Append-only history of the team roster returned by each IBA tournament import.
begin;

alter table public.iba_tournament_imports
  add column if not exists completed_at timestamptz;

drop index if exists public.idx_iba_tournament_participants_source_player_num;
create unique index idx_iba_tournament_participants_source_player_num
  on public.iba_tournament_participants(source_system, source_player_num);

create table if not exists public.iba_tournament_roster_snapshots (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.iba_tournament_imports(id) on delete cascade,
  event_id uuid not null references public.iba_tournament_events(id) on delete cascade,
  entry_id uuid not null references public.iba_tournament_entries(id) on delete cascade,
  source_team_entry_id text not null,
  team_name text not null,
  captured_at timestamptz not null default now(),
  roster jsonb not null default '[]'::jsonb,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (jsonb_typeof(roster) = 'array')
);

create index if not exists idx_iba_tournament_roster_snapshots_entry_time
  on public.iba_tournament_roster_snapshots(entry_id, captured_at desc);
create index if not exists idx_iba_tournament_roster_snapshots_import
  on public.iba_tournament_roster_snapshots(import_id);

alter table public.iba_tournament_roster_snapshots enable row level security;
revoke all on public.iba_tournament_roster_snapshots from public, anon;
grant select on public.iba_tournament_roster_snapshots to authenticated;

create policy "Authenticated users can view IBA tournament roster snapshots"
  on public.iba_tournament_roster_snapshots
  for select to authenticated
  using (true);

comment on table public.iba_tournament_roster_snapshots is
  'Append-only snapshots of IBA team rosters, one per imported team entry per import run.';

commit;
