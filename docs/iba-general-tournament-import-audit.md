# IBA general tournament importer scope and source-contract audit

**Reviewed:** 2026-12-01  
**Code baseline:** `main` after PR #422  
**Target historical range:** 2024 onward, with catalogue discovery kept data-driven so older events can be added without code changes.

## Decision

Replace the Team Championship-only direction with a general IBA tournament import capability. The Events/Tournaments catalogue is the discovery source; any event listed there should be selectable for import, including team championships, consolation and Hard Luck events, MVP, Singles, Scotch Doubles, Round Robin, qualifiers, and other published formats.

Keep the existing `iba_team_championship_*` tables and viewer intact for already-imported data and Regional Team Championship logic. General tournament history should use a new event/entry/participant/match model rather than broadening team-only constraints or treating every entry as a team.

## Confirmed public source coverage

The public IBA Tournaments catalogue groups events into programs and currently exposes programs from 2026 back through 2020. It includes (among others) 2026 Midwest Championship and Midwest Shootout, Summer/Winter Seasonals, 2025 and 2024 Midwest Championship/Shootout programs, and 2024 Summer Seasonal. The catalogue's program cards show dates, venue, event count, payout, and program status.

The public Events / league event listing exposes individual event cards with event name, parent program, date/time, game/play type, entry count, tournament format, venue, payout, registration state, and a Details link. The 2024+ examples include:
- Open, Advanced, and Masters team championships
- Advanced/Masters/other Hard Luck events
- Masters/Open/Advanced Consolation events
- MVP Championship (Singles)
- Singles Championship and local singles qualifiers
- Scotch Doubles and tiered Scotch events (Upper/Lower/Diamond/Platinum/Overflow, etc.)
- Round Robin team events
- Other event names/formats such as Rochester Singles

The event Details page has a shared structure but variable participant semantics. Examples validated in public source pages:
- Team championship: Results entries are teams.
- MVP / Singles: Results entries are individual players.
- Scotch Doubles: Results entries are pairs (two player names in one entry).
- Result rows can include placement, match-record markers, earnings, and additional statistics.
- Event metadata includes Play type, elimination type, break format, rules, draw, player/team count, entry fee, purse, added money, location, dates, and registration status.

Do not treat the catalogue's displayed program year as the calendar year of the actual event date; some 2024/2025 program events occur in the following calendar year.

## Existing implementation and hard limits

### Existing Team Championship implementation

- `iba_team_championship_events`, `iba_team_championship_entries`, and `iba_team_championship_matches` persist team-specific event data.
- `event_format` is constrained to Open, Advanced, Masters.
- Entries are modelled as teams; matches reference team entries.
- The current parser assumes team bracket markup, team IDs, and team schedule matchups.
- The current persistence service refuses any event whose state is not Complete.
- The current schedule parser only reads `tr-complete` rows and requires played scores/winner or an explicit bye.
- Current event import uses the Complete schedule only.
- PR #422 added a catalogue scan and one-click completed Team Championship import, but its discovery parser still filters to only the Open/Advanced/Masters Team Championship labels. It is not an archive-wide general tournament importer.

### Important consequence

Do not simply remove the `event_format` check or write Singles/Scotch Doubles into `iba_team_championship_entries`. A Scotch Doubles pair is one tournament entry with two player participants; a Singles/MVP entry is one player; a Team entry can have a roster snapshot. Those are different relationships and need structured representation.

## Proposed general data model

Add a separate generic tournament domain while retaining current Team Championship records:

1. **Tournament programs** — source program ID/name, program year/title, date range, venue, state, raw source payload.
2. **Tournament events** — source event ID, program relationship, event name, category/type, play format (Team/Singles/Scotch Doubles/etc.), elimination/draw/rules metadata, actual dates, venue, source URL, source status, last imported time, completeness status, raw source payload.
3. **Entries** — one row per team/player/pair/other published entrant, retaining source entry ID, display name, team number where relevant, placement, match-record summary, earnings, and raw result payload.
4. **Entry participants** — zero or more player records linked to an entry. Supports one player for Singles/MVP, two for Scotch Doubles, and roster members for Team events. Retain source player IDs/numbers/names and source role/relationship where available.
5. **Matches** — source match ID/code, bracket/flight, round/position, entry references, scores, winner, status, scheduled/started/ended values, bye/forfeit distinction, and raw source payload.
6. **Bracket structure** — source bracket ID/name, round/position relationships, feeder/next-match links when explicitly present in IBA markup. Never infer progression from match-code order.
7. **Import runs / snapshots** — append-only record of each manager-triggered scan/import/refresh, requested source surfaces, time, source state, counts, warnings, completeness, and errors. This supports auditability and partial active-event snapshots.

Every source ID remains text. Source payloads are retained for provenance. New public tables must enable RLS, explicitly revoke PUBLIC/anon access, grant authenticated SELECT as appropriate, and keep all writes behind the existing active-manager-authorized server endpoint.

## Active and pending import behavior

Yes: support partial imports from Pending, Scheduled, and In Progress events. The importer should not wait for completion.

- Pending event: import event metadata and any currently published entries/bracket structure; zero matches is a valid partial result.
- Scheduled event: import event metadata, entrants, brackets, and Scheduled matches without requiring scores or winners.
- In Progress event: import all currently available Scheduled, In Progress, and Complete rows; scores/winners remain nullable until source provides them.
- Complete event: import final results, official placements/records/earnings, completed schedule, and bracket structure.

Each manager click creates a new import-run/snapshot. Re-imports are additive/upserts by stable IBA source IDs. Changed rows are updated; absent rows are not automatically deleted. If IBA removes or hides rows, record the discrepancy and require explicit reconciliation rather than silently erasing historical data. The UI should display status such as Pending, In Progress, Partial Import, or Complete, plus the last imported timestamp and warnings.

The schedule parser must parse all three source views (Scheduled, In Progress, Complete) and accept incomplete rows. It must distinguish:
- an actual played match with scores,
- a scheduled but not started match,
- an in-progress match with one or both scores missing,
- a completed match,
- a bye,
- a forfeit or walkover where source explicitly identifies it.

Do not infer a bye from zero duration; existing source audit confirms zero-duration played matches exist.

## Discovery and UX

The manager workflow should be:
1. Scan IBA's Tournaments/program catalogue and event listings (not only the latest Events cards).
2. Filter by program year/date, program, event category/type, and source state.
3. Select one or more events.
4. Click **Import selected**.
5. Show per-event results, warnings, source status, and last-import time.
6. Allow an explicit **Refresh import** for active or completed events.

Default historical view starts at 2024 and includes every listed program/event from that date forward. Do not hardcode a finite list of event names. Preserve unfamiliar event names and expose them as importable "Other" event types if their source structures can be safely parsed. If an event's detail/bracket format is not yet supported, show a clear unsupported-source warning rather than silently excluding it.

The discovery scan should be bounded and cached/dated; do not recursively crawl unrelated pages or continuously poll IBA. Fetch detailed source surfaces only after the manager selects events for import. The scan should discover all available program and event IDs from source links, not derive IDs from slugs or names.

## Implementation sequence

1. **General discovery and archive coverage:** parse the full program catalogue and linked event listings; classify event types/play modes generically; retain all event links from 2024 onward; show unsupported source layouts instead of dropping them.
2. **Generic schema and import-run history:** add program/event/entry/participant/match/bracket/snapshot tables with explicit grants/RLS. Preserve existing Team Championship tables.
3. **Generic event Details + Results parser:** support event metadata and Results tables for team, singles/MVP, and Scotch Doubles; retain exact result labels and participant identities.
4. **Partial schedule and active-event import:** support Pending/Scheduled/In Progress/Complete source states, nullable score fields, and safe refresh reconciliation.
5. **Bracket tree:** capture source round/position/feeder relationships across event types; render a clickable bracket with match details.
6. **Historical backfill:** import selected events from 2024 onward, validate each format against representative source events, and report source gaps.
7. **Stats/league integration:** keep imported tournament stats separate from league/practice stats; add explicit player/team identity mapping only when a manager can verify the match.

## League account, team, and overall-statistics integration

Imported tournament history is intended to become part of the app's overall player and team statistics—not remain an isolated tournament archive. This is a required part of the overall design, but identity linking must be explicit and auditable.

### Identity relationships

1. **Player identity:** Link an IBA participant to an existing app player/profile only through a manager-reviewable identity mapping. Store the IBA source player ID when available, normalized source name, known aliases, mapping status, who confirmed it, and when. Names alone are not a safe unique key.
2. **Team identity:** Link an IBA team entry to the correct app team and season where a reliable team number/source ID or manager confirmation exists. Team names can change and the same name can be reused; preserve the IBA team number/source identity and effective season.
3. **Doubles identity:** A Scotch Doubles entry remains one event entry with two separately mapped player participants. Its team/pair result can contribute to each linked player's tournament history, but pair results must not be mistaken for ordinary league team results.
4. **Team roster snapshots:** For team events, preserve the event-time roster when the source provides it. Do not assume today's roster or today's team membership was the roster at a historical tournament.
5. **Unmatched records:** Keep imported results visible in tournament history as unlinked source identities. Never discard or silently attach them to a similarly named account.

### Matching and manager workflow

- Use stable IBA IDs and team numbers as strong matching evidence when available; use names only to propose candidates.
- Present uncertain matches in a manager reconciliation screen showing IBA source identity, event/season, suggested app player/team, and supporting identifiers.
- Require manager confirmation before an association affects account-level or team-level statistics.
- Allow a mapping to be corrected, deactivated, or re-associated with an audit trail. Corrections should recalculate derived statistics without rewriting the original IBA source payload.
- Keep player and team mappings separate; mapping a player must not automatically map a team, and vice versa.
- Support historical season-specific team associations and player roster membership. A player may represent different teams across seasons or events.

### Overall statistics behavior

- Add tournament results as a selectable source in the existing My Stats experience alongside league and practice, retaining the existing source-selection behavior and ordering conventions where possible.
- Once identity is confirmed, include relevant tournament appearances, matches, wins/losses, placements, earnings (where published), and format-specific measures in player tournament/overall stats.
- Add team tournament history and results to the appropriate team views when the IBA entry is linked to an app team.
- Preserve event format and context in every statistic (Team, Singles/MVP, Scotch Doubles, Hard Luck, etc.); do not collapse unlike formats into a misleading single performance rate.
- Clearly distinguish league-season results from external IBA tournament results. Tournament stats must not alter weekly league standings, MVP standings, league handicaps, eligibility, or Regional ranking calculations unless a separate rulebook-approved integration explicitly authorizes it.
- Avoid double counting: a team match and its individual player appearances are related views of the same tournament result, not separate wins in a combined total. Document aggregation rules for pair events and team roster participation.
- Provide drill-through from an overall stat to the source tournament, entry, and match/result record.

### Security and data integrity

- Account mappings must reference the app's canonical player/profile and team records, not duplicate login credentials or create new user accounts automatically.
- Do not expose private account identifiers in public tournament data. Respect existing profile visibility and role-based access.
- Mapping actions are manager-authorized and audited. Imported source records remain immutable evidence; mappings and derived stats are separate, reversible layers.
- Identity resolution and stats integration are not prerequisites for importing an event. Import first, reconcile identities when ready, then include only confirmed links in account/team aggregates.

## Acceptance criteria

- All programs and event types visible in IBA's public catalogue from 2024 onward are discoverable without hardcoded event presets.
- Team, Singles/MVP, and Scotch Doubles entries preserve correct participant semantics.
- Hard Luck, Consolation, Round Robin, qualifiers, and unfamiliar event types are not excluded by a narrow event-name allowlist.
- Pending/active events can be imported with whatever metadata/entrants/schedule/bracket data exists at that moment.
- Repeat import refreshes known source rows, preserves source snapshots/import history, and never silently deletes missing source rows.
- The same event can progress from Pending to In Progress to Complete through repeated manager-triggered imports.
- Bracket progression is based only on captured source relationships.
- Existing Team Championship imports and Regional ranking sources remain intact.
