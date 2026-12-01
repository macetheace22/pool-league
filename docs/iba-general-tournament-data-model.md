# General IBA tournament persistence model

## Purpose
The general IBA importer must represent team events, individual events (including MVP and Singles), Scotch Doubles, and other event types without changing the existing Team Championship tables that power the current viewer and Regional ranking work.

## Model
- `iba_tournament_events`: one source event identity, program metadata, event type/format/state, dates, and raw source payload.
- `iba_tournament_imports`: append-only import attempts, including Partial snapshots for Pending/Scheduled/In Progress events, counts, warnings, and source snapshot hashes.
- `iba_tournament_participants`: source people, optionally linked to `public.players(num)`. Unmatched people remain valid records; only manager-confirmed links should be used in league-wide player statistics.
- `iba_tournament_entries`: Team, Player, Pair, or Other entry. Team entries may link to `public.teams(id)`; player/pair composition is represented by the join table.
- `iba_tournament_entry_participants`: ordered participant membership, allowing Singles (one), Scotch Doubles (two), and team rosters (many).
- `iba_tournament_matches`: event matches with bracket/round/position metadata, status, scores, entrants, winner, and raw payload.

## Safety and compatibility
- Existing `iba_team_championship_*` tables and import code remain untouched. No migration/backfill is attempted in this increment.
- League identity links are nullable and explicit. Name similarity alone must never auto-link a person to a league account.
- Tournament results remain separate from league standings, handicaps, eligibility, MVP standings, and Regional ranking calculations unless a later approved feature explicitly consumes them.
- New public tables enable RLS, revoke PUBLIC/anon privileges, explicitly grant authenticated SELECT, and expose no client write privileges. The server-side importer will write using its privileged service-role client.
- IBA source IDs are text because their identifiers contain punctuation.

## Next implementation steps
1. Add a normalizer and idempotent persistence service for generic events, entries, participants, match data, and import snapshots.
2. Validate actual IBA Details, Roster, Schedule, Bracket, and Results response shapes for each event type before enabling import.
3. Add manager review/confirmation for participant and team links.
4. Include confirmed tournament history in My Stats, with a separate Tournament filter/source so league stats remain distinct.
5. Build the bracket viewer from actual round and position relationships, not inferred match-code ordering.

## SQL
Apply `supabase/migrations/20261201160000_iba_general_tournament_model.sql` manually in Supabase SQL Editor after merging the PR. This migration adds tables only; it does not migrate or rewrite existing Team Championship rows.
