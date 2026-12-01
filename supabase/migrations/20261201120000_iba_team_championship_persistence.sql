-- Persistence boundary for imported IBA Team Championship events.
-- Source IDs remain text because IBA identifiers contain values such as "284!7329640".
-- This migration stores source truth separately from league playoff structures.

create table if not exists public.iba_team_championship_events (
  id uuid primary key default gen_random_uuid(),
  source_event_id text not null unique,
  source_program_id text,
  source_program_name text,
  event_name text not null,
  event_format text not null check (event_format in ('Open', 'Advanced', 'Masters')),
  event_state text not null check (event_state in ('Scheduled', 'In Progress', 'Complete')),
  event_url text,
  source_payload jsonb not null default '{}'::jsonb,
  last_imported_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.iba_team_championship_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.iba_team_championship_events(id) on delete cascade,
  source_team_entry_id text not null,
  source_team_number text,
  team_name text,
  placement text,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, source_team_entry_id)
);

create table if not exists public.iba_team_championship_matches (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.iba_team_championship_events(id) on delete cascade,
  bracket_id text,
  source_match_id text not null,
  match_code text,
  scheduled_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  home_entry_id uuid references public.iba_team_championship_entries(id) on delete set null,
  away_entry_id uuid references public.iba_team_championship_entries(id) on delete set null,
  winner_entry_id uuid references public.iba_team_championship_entries(id) on delete set null,
  score jsonb,
  tables jsonb,
  duration_minutes numeric,
  is_bye boolean not null default false,
  source_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, source_match_id)
);

create index if not exists idx_iba_team_championship_entries_event
  on public.iba_team_championship_entries(event_id);

create index if not exists idx_iba_team_championship_matches_event
  on public.iba_team_championship_matches(event_id);

create index if not exists idx_iba_team_championship_matches_bracket
  on public.iba_team_championship_matches(event_id, bracket_id);

alter table public.iba_team_championship_events enable row level security;
alter table public.iba_team_championship_entries enable row level security;
alter table public.iba_team_championship_matches enable row level security;

-- Explicitly remove default table privileges from PUBLIC and anon; RLS remains enabled.
revoke all on table public.iba_team_championship_events from public, anon;
revoke all on table public.iba_team_championship_entries from public, anon;
revoke all on table public.iba_team_championship_matches from public, anon;

grant select on public.iba_team_championship_events to authenticated;
grant select on public.iba_team_championship_entries to authenticated;
grant select on public.iba_team_championship_matches to authenticated;

comment on table public.iba_team_championship_events is
  'Imported IBA Regional Team Championship event identity and import metadata.';
comment on table public.iba_team_championship_entries is
  'Imported IBA team entries scoped to one Team Championship event.';
comment on table public.iba_team_championship_matches is
  'Imported IBA Team Championship bracket/schedule matches; bye rows remain distinct from played matches.';
