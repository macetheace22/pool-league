# IBA Tournament Source Audit

**Status:** Source discovery only; no importer, database schema, synchronization job, or UI is implemented or authorized by this audit.  
**Reviewed:** 2026-11-30  
**Repository baseline:** `main` after PR #399, merge commit `d763366407947fd55f64791892a732351510edd7`.

## 1. Findings at a glance

The public IBA site exposes a useful hierarchy and several data surfaces:

- A **Tournament** page groups multiple **Events** under a named program (for example, 2025 Midwest Championship, 2026 Midwest Shootout, or 2026 Summer Seasonal).
- An **Event** is a specific competition. Its participant unit varies: team, singles player, or Scotch Doubles pair.
- An event may itself be **flighted**, with bracket tabs such as Flight 1, Flight 2, and Finals. Therefore, flights within an event are distinct from separately listed events that happen to be named Diamond Scotch, Bronze Scotch, Overflow Scotch, etc.
- Event pages expose metadata, registration information, result summaries, and navigation for brackets, schedule states, teams/players, statistics, and history.
- The accessible public HTML/search representation does not establish a stable API or a complete machine-readable payload for bracket/match/schedule/history tabs. That is the next technical discovery gate, not a reason to assume the importer must parse the rendered page only.

## 2. Tournament group / event catalogue evidence

IBA's public Tournaments catalogue lists named programs, dates, event counts, venue, payout summary, hotel, and completion/pending state. Examples visible in the current catalogue include:

- 2025 Midwest Championship — 12 events, Complete.
- 2026 Midwest Shootout — 3 events, Pending.
- 2026 Midwest Championship — 5 events, Pending.
- 2026 Summer Seasonal — 4 events, Complete.
- 2026 Winter Seasonal — 6 events, Complete.
- 2026 M8 Singles Qualifiers — 5 events.

The M8 league's Events listing shows the event records belonging to these programs. The 2025 Midwest Championship includes separate Advanced and Masters Hard Luck events, Open Championship, Masters Championship, Advanced Championship, Singles Championship, and several separately named Scotch Doubles competitions (Diamond, Overflow, Bronze, Silver, Gold, Platinum). These are separate event listings, not simply one event with six bracket flights.

Sources:
- https://www.ibapool.com/Tournaments
- https://www.ibapool.com/Events
- https://www.ibapool.com/League/Details/m8-pool-league

## 3. Event detail evidence

### 2025 Scotch Doubles (completed doubles example)

https://www.ibapool.com/Event/Details/2025-scotch-doubles

The page exposes:
- Parent tournament name, location, date/time, game, play type, double-elimination format, break format, entry count, rules, draw type, access, entry deadline, registration state, entry fee, purse, added money, tournament director, and description.
- A pair is the competitor: results display two player names together.
- Result rows expose official placement labels (1st, 2nd, 3rd, 4th, 5th/6th, 7th/8th), a W/L match record, earnings, and additional summary statistics.
- Navigation exposes Brackets (Flight 1, Flight 2, Finals), Schedule (In Progress, Scheduled, Complete), Teams, Match Times, and lower-page Team, Stats, and History tabs.

### 2025 MVP Championship (completed singles example)

https://www.ibapool.com/Event/Details/2025-mvp-championship

The page exposes:
- Parent tournament name, location/date, 8 Ball, Singles, double elimination, winner-break, 166 of 192 players, Advanced rules, flighted draw, league-player access, registration details, fee/purse/added money, and event-specific description.
- The result summary includes individual player names, official placement bands (including 9th/12th, 13th/16th, 17th/24th, 25th/32nd and 33rd/48th), W/L records, earnings, and match/game statistical summaries.
- The event has Flight 1 through Flight 16 and Finals, plus Schedule (In Progress, Scheduled, Complete), Players, Stats, and History navigation.
- The description contains an event-specific participation restriction between MVP and Scotch Doubles. This is evidence that event-level eligibility rules can differ; it is not a basis for hard-coding a global MVP/Scotch restriction. The supplied current-season example/rulebook must be checked independently before any such rule is applied.

### Catalogue-only evidence for 2025 Open and 2026 Masters

The M8 Events/League listing identifies 2025 Open Championship as a team event with double elimination, 9 entries, dates, venue, and payout. The 2026 Midwest Championship listing includes a separately listed Masters Team Championship. The exact event-detail pages supplied for 2025 Open and 2026 Masters were not independently retrievable in this pass, so no additional detail-page fields are inferred.

## 4. Important model distinctions

1. **Tournament program vs event:** One program can contain multiple event records; preserve both identities.
2. **Separate event vs internal flight:** Several Scotch Doubles events can be separately listed in the same program, while one event can also contain multiple internal flights and a Finals bracket. Never flatten both concepts into one generic "flight".
3. **Competitor/entry type:** Event entry must support individual, pair, and team. A pair/team entry is not a player and should retain member relationships/snapshots.
4. **Placement:** Preserve IBA's exact placement label/range as published. The site uses shared ranges such as 5th/6th, 9th/12th, 13th/16th, and 33rd/48th; do not force these into a unique ordinal or infer a single place.
5. **Match record vs match ledger:** A summary string of W/L outcomes (and, in at least one displayed result row, an F marker) is not sufficient to reconstruct individual match IDs, opponents, round, bracket progression, or result details. Keep the official summary separate from imported match-level records.
6. **Stats:** Result summaries expose additional match/game statistics. Preserve source labels and raw values; do not assume every event type publishes the same statistics.
7. **Schedule and brackets:** The page exposes separate bracket flights and schedule-state tabs. The public page extraction returns the tab names but not their full loaded payloads. The event page also contains loading placeholders for some lower-page panels. This indicates that browser-visible text alone is insufficient to claim that match-level data has been discovered.

## 5. Source identity and synchronization status

- Event detail URLs use readable event slugs (for example, `2025-scotch-doubles`). A canonical slug/URL is available as an observed locator, but immutability and uniqueness guarantees have not been established.
- Tournament group names and their event counts are visible in the catalogue, but the public page evidence reviewed here does not establish a stable group ID.
- No supported public API, stable numeric source identifiers, export contract, or documented rate/authorization behavior was confirmed in this pass.
- No importer should be implemented by guessing internal endpoints or treating page slugs as guaranteed permanent IDs.
- Before schema work, inspect the browser network contract (or obtain an IBA-supported export/API contract) for the catalogue, event detail, entries, bracket flights, match records, schedule, results/placements, statistics, and history. Confirm how IDs behave when events are edited, renamed, moved, or refreshed.

## 6. Recommended import/refresh behavior

Subject to source-contract confirmation:

- Import the tournament program and event separately.
- Upsert events and subrecords by confirmed stable IBA IDs; retain canonical URL/slug as provenance, not as an assumed immutable primary key until validated.
- Store each event's competitor entries independently from player/team identities; retain entry members and event-time composition.
- Model event flights/brackets, rounds, and matches as separate child concepts. Keep source order/labels and advancement relationships.
- Store official placement as an event-entry outcome with the exact published label/range and any safely parsed lower/upper bounds.
- Store event-level summary statistics separately from match-level results.
- Keep every import/refresh run and a raw/normalized source snapshot sufficient to explain what changed.
- Refresh must be non-destructive: preserve completed match/result/placement history and event-time membership. Mark removed/changed source items for reconciliation rather than deleting historical facts.
- If a completed result changes or a source identity becomes ambiguous, stop automatic reconciliation and require manager review.
- IBA remains the system of record. No write-back, registration, bracket creation, tournament scoring, or TD/referee adjudication is in scope.

## 7. Implications for §5.11 and §5.12

- §5.11 Seasonal Championship awards must consume only the official final placement of the correct team Championship event. Do not award points for Consolation, Hard Luck, Singles, MVP, Scotch Doubles, Round Robin, or an unrelated program/event.
- The event mapping must distinguish Open, Advanced, and Masters Team Championship events, and preserve the program/season context and official event identity.
- §5.12 Regional Singles needs individual player entries, rating/flight values, current membership/roster/score/match eligibility inputs, and official final placement. The same model can preserve its event-specific flights without creating a second tournament schema.
- Imported tournament participation, matches, placements, and partners/teams must remain a distinct stats category from league and practice records.

## 8. Remaining discovery tasks

1. Obtain/inspect the IBA event-page network requests for one completed team event, one completed singles event, and one completed doubles event.
2. Identify confirmed stable source identifiers for programs, events, entries, flights, rounds, matches, players/teams, and result/placement rows.
3. Confirm whether all tabs' data are publicly accessible, require login, or are exposed through a supported export.
4. Capture examples of scheduled, in-progress, complete, bye, forfeit, withdrawal, and changed-result states.
5. Validate event-specific and program-level metadata against the four user-supplied examples and representative seasonal, Hard Luck, and Shootout events.
6. Only then finalize the schema and refresh reconciliation contract. No SQL, importer, or UI should precede this gate.
