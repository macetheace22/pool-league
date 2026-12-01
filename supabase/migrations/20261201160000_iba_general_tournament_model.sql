-- General IBA tournament persistence.
-- Keeps IBA source identities separate from league identity links. Unmatched
-- participants remain importable and can be reconciled later by a manager.
-- Team Championship tables remain the compatibility source for existing views
-- and Regional ranking calculations during the staged migration.

begin;

create table if not exists public.iba_tournament_events (
  id uuid primary key default gen_random_uuid(),
  source_system text not null default 'IBA',
  source_event_id text not null,
  source_program_id text,
  source_program_name text,
  program_year integer,
  event_name text not null,
  event_type text not null default 'Other'
    check (event_type in ('Team Championship','Hard Luck','Consolation','MVP','Singles','Scotch Doubles','Round Robin','Qualifier','Other')),
  event_format text not null default 'Other',
  event_state text not null default 'Unknown'
    check (event_state in ('Pending','Scheduled','In Progress','Complete','Unknown')),
  starts_on date,
  ends_on date,
  event_url text,
  source_payload jsonb not null default '{}'::jsonb,
  last_imported_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_system, source_event_id)
);

create table if not exists public.iba_tournament_imports (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.iba_tournament_events(id) on delete cascade,
  import_state text not null default 'Succeeded'
    check (import_state in ('Started','Succeeded','Partial','Failed')),
  source_event_state text not null default 'Unknown'
    check (source_event_state in ('Pending','Scheduled','In Progress','Complete','Unknown')),
  snapshot_hash text,
  source_fetched_at timestamptz,
  imported_at timestamptz not null default now(),
  entries_seen integer not null default 0 check (entries_seen >= 0),
  matches_seen integer not null default 0 check (matches_seen >= 0),
  participants_seen integer not null default 0 check (participants_seen >= 0),
  warnings jsonb not null default '[]'::jsonb,
  source_payload jsonb not null default '{}'::jsonb
);

create index if not exists idx_iba_tournament_imports_event_time
  on public.iba_tournament_imports(event_id, imported_at desc);

create table if not exists public.iba_tournament_participants (
  id uuid primary key default gen_random_uuid(),
  source_system text not null default 'IBA',
  source_participant_id text,
  display_name text not null,
  first_name text,
  last_name text,
  league_player_num text references public.players(num) on delete set null,
  identity_status text not null default 'Unmatched'
    check (identity_status in ('Unmatched','Needs Review','Confirmed')),
  identity_confirmed_at timestamptz,
  identity_confirmed_by uuid references public.profiles(id) on delete set null,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (identity_status = 'Confirmed' and league_player_num is not null)
    or identity_status <> 'Confirmed'
  )
);

create unique index if not exists idx_iba_tournament_participants_source
  on public.iba_tournament_participants(source_system, source_participant_id)
  where source_participant_id is not null;
create index if not exists idx_iba_tournament_participants_player
  on public.iba_tournament_participants(league_player_num);

create table if not exists public.iba_tournament_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.iba_tournament_events(id) on delete cascade,
  source_entry_id text not null,
  entry_type text not null
    check (entry_type in ('Team','Player','Pair','Other')),
  display_name text not null,
  source_team_number text,
  league_team_id uuid references public.teams(id) on delete set null,
  placement text,
  finish_position integer,
  wins integer check (wins is null or wins >= 0),
  losses integer check (losses is null or losses >= 0),
  forfeits integer check (forfeits is null or forfeits >= 0),
  prize_amount numeric(12,2),
  prize_currency text,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, source_entry_id)
);

create index if not exists idx_iba_tournament_entries_event
  on public.iba_tournament_entries(event_id);
create index if not exists idx_iba_tournament_entries_team
  on public.iba_tournament_entries(league_team_id);

create table if not exists public.iba_tournament_entry_participants (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.iba_tournament_entries(id) on delete cascade,
  participant_id uuid not null references public.iba_tournament_participants(id) on delete restrict,
  participant_role text not null default 'Player',
  position integer not null default 1 check (position > 0),
  is_captain boolean not null default false,
  created_at timestamptz not null default now(),
  unique (entry_id, participant_id),
  unique (entry_id, position)
);

create index if not exists idx_iba_tournament_entry_participants_participant
  on public.iba_tournament_entry_participants(participant_id);

create table if not exists public.iba_tournament_matches (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.iba_tournament_events(id) on delete cascade,
  source_match_id text not null,
  bracket_id text,
  bracket_name text,
  round_name text,
  round_number integer,
  match_number integer,
  bracket_position integer,
  match_state text not null default 'Unknown'
    check (match_state in ('Scheduled','In Progress','Complete','Bye','Unknown')),
  scheduled_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  entry_a_id uuid references public.iba_tournament_entries(id) on delete set null,
  entry_b_id uuid references public.iba_tournament_entries(id) on delete set null,
  winner_entry_id uuid references public.iba_tournament_entries(id) on delete set null,
  score jsonb,
  table_numbers jsonb,
  duration_minutes numeric,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, source_match_id)
);

create index if not exists idx_iba_tournament_matches_event
  on public.iba_tournament_matches(event_id);
create index if not exists idx_iba_tournament_matches_bracket_round
  on public.iba_tournament_matches(event_id, bracket_id, round_number, bracket_position);

alter table public.iba_tournament_events enable row level security;
alter table public.iba_tournament_imports enable row level security;
alter table public.iba_tournament_participants enable row level security;
alter table public.iba_tournament_entries enable row level security;
alter table public.iba_tournament_entry_participants enable row level security;
alter table public.iba_tournament_matches enable row level security;

revoke all on public.iba_tournament_events from public, anon;
revoke all on public.iba_tournament_imports from public, anon;
revoke all on public.iba_tournament_participants from public, anon;
revoke all on public.iba_tournament_entries from public, anon;
revoke all on public.iba_tournament_entry_participants from public, anon;
revoke all on public.iba_tournament_matches from public, anon;

grant select on public.iba_tournament_events to authenticated;
grant select on public.iba_tournament_imports to authenticated;
grant select on public.iba_tournament_participants to authenticated;
grant select on public.iba_tournament_entries to authenticated;
grant select on public.iba_tournament_entry_participants to authenticated;
grant select on public.iba_tournament_matches to authenticated;

create policy "Authenticated users can view IBA tournament events"
  on public.iba_tournament_events for select to authenticated using (true);
create policy "Authenticated users can view IBA tournament imports"
  on public.iba_tournament_imports for select to authenticated using (true);
create policy "Authenticated users can view IBA tournament participants"
  on public.iba_tournament_participants for select to authenticated using (true);
create policy "Authenticated users can view IBA tournament entries"
  on public.iba_tournament_entries for select to authenticated using (true);
create policy "Authenticated users can view IBA tournament entry participants"
  on public.iba_tournament_entry_participants for select to authenticated using (true);
create policy "Authenticated users can view IBA tournament matches"
  on public.iba_tournament_matches for select to authenticated using (true);

comment on table public.iba_tournament_events is
  'General IBA event catalogue identity, including team, individual, doubles, pending, active, and completed events.';
comment on table public.iba_tournament_imports is
  'Append-only record of IBA import attempts and partial/full source snapshots.';
comment on table public.iba_tournament_participants is
  'IBA people with optional confirmed links to the league players table; unlinked source people are retained.';
comment on table public.iba_tournament_entries is
  'A team, individual player, doubles pair, or other event entry; league team linkage is optional.';
comment on table public.iba_tournament_entry_participants is
  'Ordered people participating in an event entry, supporting rosters and multi-player pairs.';
comment on table public.iba_tournament_matches is
  'Normalized IBA tournament match/bracket data with source position metadata and raw source payload.';

commit;
