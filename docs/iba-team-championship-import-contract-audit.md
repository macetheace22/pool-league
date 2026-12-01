# IBA Team Championship importer and persistence contract audit

**Reviewed:** 2026-12-01  
**Code baseline:** `main` after PR #419  
**Scope:** Completed Team Championship import only (Open, Advanced, Masters). This audit does not authorize MVP, Singles, Scotch Doubles, Hard Luck, or generic IBA tournament ingestion.

## Executive finding

The current implementation is a working **completed-event results importer and viewer**, not yet the reusable tournament-history foundation described in the product direction. It reliably retains the selected event's team entries, official placement/record summary, schedule match rows, scores, and bye rows. It does not yet persist several source concepts as structured, queryable records that will be needed for Regional ranking, team/player history, and broader tournament statistics.

Do not replace the current importer or its tables. Extend the model incrementally, preserving the current source IDs and historical records.

## What is implemented on main

### Source retrieval and authorization

- `api/iba-team-championship-import.js` requires an authenticated, active manager before using the service-role client to write.
- The browser supplies only an IBA event ID and explicitly selected bracket IDs; the server fetches event Details, each selected bracket, and the Complete schedule itself.
- Requests are sequential and bounded (maximum 12 brackets; timeout 15 seconds); the importer does not crawl the catalogue or poll continuously.
- The current server import path intentionally accepts completed events only.
- The source adapter has an additional `fetch` action, but the current UI uses the `persist` action.

### Normalization and results

- Event identity is retained as the IBA source event ID.
- Team entry identity is retained as the IBA team-entry ID; team numbers remain text to support values such as `76A01`.
- Schedule rows preserve match code, bracket ID, participants, winner, score, tables, duration, bye status, and raw source payload.
- Official Results placement labels are preserved exactly, including shared bands such as `5th/6th`.
- Official Results records and source markers are retained in each entry's JSON payload.
- PR #419 now uses IBA's hidden `Matches` and `Wins` values for played-match totals when present. Visible W/L markers are retained as source evidence; schedule bye rows are separately counted and compared diagnostically. A bye is not a played match win.
- Team W/L and points-for/against shown in the viewer are derived from completed, scored schedule matches; byes and incomplete rows are excluded.

### Persistence and access

The current schema consists of:

1. `iba_team_championship_events`
2. `iba_team_championship_entries`
3. `iba_team_championship_matches`

The server upserts by event source ID, event + team-entry source ID, and event + source match ID. Re-importing the same event refreshes those records. The schema keeps IBA source payloads for provenance. Authenticated users have read access; writes are performed through the manager-authorized server endpoint.

## Gaps against the agreed reusable model

| Source concept / requirement | Current state | Assessment |
|---|---|---|
| Tournament program identity | Event columns allow nullable program ID/name, but current parser/import UI do not resolve or populate them | Missing discovery/normalization |
| Event identity and format | Stored; formats constrained to Open/Advanced/Masters | Implemented for current scope |
| Flight/bracket identity | Bracket ID is copied onto match rows; no bracket entity or metadata record | Partial |
| Round and bracket progression | Not normalized from bracket payload | Missing |
| Team entry and official placement | Stored; exact placement band and official Results payload retained | Implemented |
| Official played W/L totals | Retained in entry payload; PR #419 separates visible bye markers from played-match totals | Implemented for available Results fields |
| Match score and bye distinction | Stored as structured schedule rows; bye excluded from performance totals | Implemented |
| Team roster snapshot at event time | Roster endpoint is known but not fetched/persisted by current import | Missing |
| Team-to-local-league identity reconciliation | No explicit link; source team entry is kept separate from app team IDs | Missing; must be explicit/reviewable, never inferred from name alone |
| Match-history source | Endpoint is known but not fetched/persisted; schedule rows currently supply the imported match ledger | Missing; determine whether it adds authoritative fields not present in schedule |
| Player-level participation/history | No structured event-player or match-player records | Missing |
| Event-level stats | Not imported | Missing; only add fields actually needed and published for supported event types |
| Scheduled / In Progress states | Schema allows these states, but importer rejects them and only fetches Complete schedule | Not validated/implemented |
| Import run/change history | Only last-import timestamp and current raw payload snapshots | Partial; no append-only import-run/reconciliation ledger |
| Removed/changed source rows | Upsert refreshes returned rows but does not reconcile records removed or changed at source | Missing; destructive deletion must not be introduced |
| Catalogue discovery | Current UI uses two hard-coded 2025 presets plus manually entered event/bracket IDs | Does not match agreed program/event picker workflow |

## Regional ranking and statistics implications

### §5.11 Regional Team Championship

- The existing Regional ranking ledger remains the award source of truth; do not replace it with tournament tables.
- Seasonal Championship placement awards must be derived from the correct official Team Championship event and exact IBA placement band, then written as traceable ledger awards.
- Each award should retain the source program, event ID, team-entry ID, official placement, calendar year, and import/source provenance so an award can be explained and safely refreshed.
- The event-entry-to-league-team relationship must be manager-confirmed or supported by a durable source mapping. Team names and team numbers alone are not safe identity keys.
- The current event Results summary is enough to preserve official placement and played W/L totals. Match rows are enough to derive aggregate event W/L and points-for/against where complete; bracket progression is a separate data need and must not be fabricated.

### Player/team history and stats

- A team roster snapshot is needed to identify which players represented a team at the event, even if that roster later changes.
- Event participation and player-level history require durable event-entry member records, including source player IDs/numbers/names as published and the event-time relationship to the team entry.
- If individual match history is needed for player stats, persist the source match-to-player participation/result facts rather than trying to reconstruct them from team-level scores.
- Keep tournament stats separate from league and practice stats, consistent with the existing product direction.

## Import UX discrepancy

The agreed manager workflow is:

1. Open **Tournament Setup & Management** below **Season Setup & Management** in League Office.
2. Choose Active or Completed tournaments.
3. Select a tournament program.
4. Select the specific Team Championship event.
5. Click **Import Results**; a repeat import is an explicit refresh.

The current `Tournaments.jsx` import page instead presents fixed 2025 Masters/Open presets and manual event/bracket ID fields. It does not discover programs/events, does not offer Active/Completed filtering, and does not populate bracket choices from the selected event. This is a known implementation gap, not a reason to broaden ingestion to unrelated event types.

## Recommended next implementation sequence

1. **Source discovery contract:** add bounded catalogue/program/event discovery for the agreed picker, and capture/validate one current or pending Team Championship's Details, bracket IDs, and Scheduled/In Progress schedule states before claiming active-event support. Keep discovery separate from the heavier Import Results action.
2. **Schema extension design:** add only the structured child records required for bracket/round relationships, event-time roster membership, and traceable import/reconciliation. Keep source IDs and raw payload provenance. Include explicit grants for any new public tables and appropriate RLS.
3. **Historical import enrichment:** fetch/persist roster snapshots and any match-history fields proven to be missing from the completed schedule; add explicit, manager-reviewable links to local league teams where needed.
4. **Regional award integration:** connect official Seasonal Championship placement to the existing Regional award ledger with idempotent source references and preserve the exact published placement band.
5. **Stats integration:** expose imported tournament participation/results as a distinct stats source after event-player membership and match semantics are validated.

Do not start with a full tournament schema rewrite. Do not implement current/pending imports by assuming that the completed-event HTML and schedule payload are identical. Do not automatically delete historical rows or overwrite manager-confirmed identity mappings during refresh.

## Validation boundary

- Completed 2025 Midwest Championship Masters and Open Team Championship sources are validated.
- PR #419's bye-adjusted official record fix is merged and CI passed.
- Current/pending Team Championship request/payload equivalence is **not** yet validated.
- Roster and match-history request families are known, but their structured persistence and their incremental value over schedule rows have not been implemented.
- No new SQL is included or required by this audit.
