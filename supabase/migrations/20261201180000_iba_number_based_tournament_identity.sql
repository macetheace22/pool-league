-- IBA tournament identity is deterministic: match IBA player/team numbers
-- to the corresponding league player/team numbers. Names are never identity keys.
begin;

alter table public.iba_tournament_participants
  add column if not exists source_player_num text;

-- This participant table is new and the generic importer has not populated it yet.
-- Remove the manager-confirmation workflow; exact player-number matching is automatic.
alter table public.iba_tournament_participants
  drop constraint if exists iba_tournament_participants_identity_status_check,
  drop constraint if exists iba_tournament_participants_check,
  drop column if exists identity_status,
  drop column if exists identity_confirmed_at,
  drop column if exists identity_confirmed_by;

create unique index if not exists idx_iba_tournament_participants_source_player_num
  on public.iba_tournament_participants(source_system, source_player_num)
  where source_player_num is not null;

create index if not exists idx_iba_tournament_entries_source_team_number
  on public.iba_tournament_entries(source_team_number)
  where source_team_number is not null;

comment on column public.iba_tournament_participants.source_player_num is
  'IBA player number; exact-match key to public.players.num. Names are display-only.';
comment on column public.iba_tournament_participants.league_player_num is
  'Automatically populated only when source_player_num exactly matches public.players.num.';
comment on column public.iba_tournament_entries.source_team_number is
  'IBA team number; exact-match key to public.teams.team_num when exactly one league team matches.';
comment on column public.iba_tournament_entries.league_team_id is
  'Automatically populated only when source_team_number exactly matches one public.teams.team_num.';

commit;
