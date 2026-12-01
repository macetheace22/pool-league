-- Track successful IBA catalogue scans independently from retained imports.
-- A missing event is hidden from the current import picker, never deleted.
begin;

create table if not exists public.iba_tournament_catalog_scans (
  id uuid primary key default gen_random_uuid(),
  source_system text not null default 'IBA',
  scan_state text not null default 'Started'
    check (scan_state in ('Started','Succeeded','Failed')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  programs_seen integer not null default 0 check (programs_seen >= 0),
  events_seen integer not null default 0 check (events_seen >= 0),
  events_added integer not null default 0 check (events_added >= 0),
  events_updated integer not null default 0 check (events_updated >= 0),
  error_message text,
  source_payload jsonb not null default '{}'::jsonb
);

alter table public.iba_tournament_events
  add column if not exists is_listed_on_iba boolean not null default false,
  add column if not exists last_seen_in_catalog_at timestamptz,
  add column if not exists removed_from_catalog_at timestamptz,
  add column if not exists last_catalog_scan_id uuid
    references public.iba_tournament_catalog_scans(id) on delete set null,
  add column if not exists is_manually_hidden boolean not null default false;

create index if not exists idx_iba_tournament_events_catalog_visibility
  on public.iba_tournament_events(is_listed_on_iba, is_manually_hidden, last_seen_in_catalog_at desc);

alter table public.iba_tournament_catalog_scans enable row level security;
revoke all on public.iba_tournament_catalog_scans from public, anon;
grant select on public.iba_tournament_catalog_scans to authenticated;
create policy "Authenticated users can view IBA tournament catalogue scans"
  on public.iba_tournament_catalog_scans for select to authenticated using (true);

comment on table public.iba_tournament_catalog_scans is
  'Successful/failed catalogue scan history; only successful complete scans may update event listing visibility.';
comment on column public.iba_tournament_events.is_listed_on_iba is
  'Whether the event appeared in the most recent successful complete IBA catalogue scan; does not control retention.';
comment on column public.iba_tournament_events.removed_from_catalog_at is
  'When the event was first observed missing from a successful complete IBA catalogue scan.';
comment on column public.iba_tournament_events.is_manually_hidden is
  'Manager-controlled visibility flag; does not delete or alter imported tournament data.';

commit;
