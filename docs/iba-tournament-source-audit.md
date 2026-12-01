# IBA Tournament Source Audit

**Status:** Network source contract confirmed for one completed team event; importer/schema/UI remain unimplemented and require the validation gate documented below.  
**Reviewed:** 2026-12-01  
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

## 8. Remaining validation tasks

1. Validate the same contract against the completed 2025 Midwest Championship Open Championship.
2. Confirm whether all captured identifiers remain stable across reloads and repeated tab navigation.
3. Capture representative bye, forfeit, withdrawal, and changed-result states before finalizing reconciliation behavior.
4. Validate the same event/placement contract against one completed seasonal Championship if needed.
5. Then finalize schema/importer implementation. No production ingestion or UI is authorized until this validation gate is complete.


## 9. Historical tournament catalogue validation — 2026-12-01

The public IBA catalogue was reviewed specifically to validate the proposed **Active / Completed tournament picker** and to broaden the source-contract evidence beyond the two completed 2025 Team Championship captures.

The current IBA catalogue exposes both current/pending and completed programs. Examples include:

- **2026 Midwest Championship** — 5 events, Pending, scheduled March 4–14, 2027.
- **2026 Midwest Shootout** — 3 events, Pending, December 2–6, 2026.
- **2026 Summer Seasonal** — 4 events, Complete.
- **2026 Winter Seasonal** — 6 events, Complete.
- **2025 Midwest Championship** — 12 events, Complete.
- **2025 Midwest Shootout** — 4 events, Complete.
- **2025 Summer Seasonal** — 4 events, Complete.
- **2025 Winter Seasonal** — 6 events, Complete.
- **2024 Midwest Championship** — 12 events, Complete.
- **2024 Midwest Shootout** — 3 events, Complete.
- **2024 Summer Seasonal** — 4 events, Complete.
- **2023 Midwest Regional Championship** — 9 events, Complete.
- **2023 Midwest Regional Shootout** — 4 events, Complete.
- **2022 Midwest Regional Championship** — 10 events, Complete.
- **2022 Midwest Regional Shootout** — 5 events, Complete.
- **2021 Midwest Regional Championship** — 9 events, Complete.
- **2021 Midwest Regional Shootout** — 4 events, Complete.
- **2020 Midwest Regional Championship** — 7 events, Complete.

This confirms that historical data is not a small afterthought: the catalogue provides a substantial multi-year source for both actual imports and source-contract regression research. The historical naming also demonstrates that the tournament program name itself can evolve over time (for example, Midwest Championship vs. Midwest Regional Championship) while retaining the same broad event-program concept.

### Event variation confirmed by historical/current catalogue

The M8 event listing demonstrates that a single tournament program can contain materially different event types and entry structures. For example, the 2025 Midwest Championship contains Team Championships, Singles Championship, multiple separately listed Scotch Doubles events, and Hard Luck events. The 2025 Midwest Shootout contains Round Robin Championship, MVP Championship, Scotch Doubles, and Hard Luck. The 2026 Midwest Championship currently lists Scotch Doubles, Advanced Championship, Single Championship, Master Championship, and Open Championship. citeturn572006search0turn572006search3

This reinforces the requirement that the importer select a specific **event record** after the user selects a tournament program. A generic tournament-name import is insufficient.

### Importer discovery UX requirement

The planned admin workflow is now:

1. Select **Active** or **Completed** tournaments.
2. Select a tournament program from the filtered catalogue.
3. Select the specific event within that program.
4. Click **Import Results**.
5. Retrieve and refresh only the selected event's source data.

Active/Completed is a discovery filter only. It must not change the underlying event import contract: a selected event is imported by its confirmed source identity regardless of whether it is current or historical.

The importer must support both:
- **historical backfill**, where a completed event is imported for Regional ranking/history/statistics; and
- **current-event refresh**, where the same event can be imported repeatedly as IBA publishes new schedules, results, placements, or match history.

The current catalogue evidence supports this product direction, but does **not** by itself establish the machine-readable IDs/endpoints or source-state payload differences required for implementation.

### Historical-source research boundary

Historical catalogue availability is sufficient to establish that we should use older events for discovery and regression fixtures, but the catalogue page alone does not prove that every historical event exposes identical network payloads. Before production importer code is finalized, inspect representative historical event network traffic and compare at least:

- a completed Team Championship from an older year;
- a completed seasonal Team Championship;
- a current/pending Team Championship;
- a current/pending non-Team event only if needed to ensure the event-type selector does not accidentally cross event boundaries.

Do not expand the Team Championship importer into MVP, Scotch Doubles, Singles, or Hard Luck ingestion merely because those events appear in the same catalogue. Their support remains a separate scope decision.

**Disposition:** Historical catalogue validation is complete for the discovery/modeling requirement. The next technical gate is targeted network-contract comparison for historical completed and current/pending Team Championship events, followed by the reusable event-scoped importer contract. No SQL or production UI implementation is authorized by this documentation update alone.


## 10. IBA request minimization / site-load requirement — 2026-12-01

The importer must deliberately minimize interaction with the live IBA site. The app should treat IBA as a source to query **only when needed**, not as a site to continuously poll or crawl.

### Request-minimization principles

1. **Never crawl the IBA site.** Do not recursively discover pages, follow every event, or download unrelated tournament data.
2. **Use the user's selection to bound the work.** Active/Completed filters should first identify candidate tournament programs; after the user selects a tournament, retrieve only the events needed to populate that tournament's event picker.
3. **Import only the selected event.** The Import Results action should request the selected Team Championship event and its required child data, not every event in the tournament program.
4. **Avoid redundant requests within one import.** Reuse event, team-entry, roster, bracket, and schedule identifiers/data already obtained during the import instead of requesting the same source record repeatedly.
5. **Do not poll continuously.** A manual refresh is an explicit user action. Current-event refreshes should not run on a timer unless a future requirement explicitly calls for scheduled synchronization.
6. **Use a staged request plan.** Fetch the minimum metadata needed to determine what additional event-scoped records are actually required, then request those records. Do not fetch optional surfaces unless they are needed for the application's supported results/statistics.
7. **Prefer bounded, event-scoped calls over broad catalogue downloads.** Historical backfill should still operate on one selected event at a time.
8. **Make imports idempotent and cache-aware.** The application should retain the last successful source identity/import state so an unchanged selection does not cause unnecessary duplicate work. Where source freshness cannot be determined without a request, make the smallest request needed to establish it.
9. **Respect failures and throttling.** Treat HTTP errors, rate limiting, timeouts, and temporary source failures as reasons to stop/back off rather than immediately retrying aggressively.
10. **Separate discovery from import.** The tournament/event picker may use lightweight catalogue requests, while the heavier event import happens only after the user clicks Import Results.

### Intended interaction pattern

The importer should ultimately follow this pattern:

**Admin opens importer**
→ lightweight tournament discovery  
→ **Active / Completed** filter  
→ select tournament  
→ lightweight event discovery  
→ select Team Championship event  
→ **Import Results**  
→ bounded event-scoped retrieval  
→ upsert/refresh locally  
→ record import outcome.

The app should not repeatedly revisit the IBA catalogue or event page after the data has been imported unless the user explicitly asks to refresh.

### Refresh behavior

For an active event, repeated imports are expected to be useful, but they remain **user-triggered**. The importer should not assume that every refresh requires a full reload of every historical child record. Once the source contract establishes which records change during an event, refresh can be limited to mutable surfaces such as scheduled/in-progress/completed matches and current placements while preserving already imported historical facts.

For completed events, the default behavior should favor a single bounded import. A later manual re-import is available for correction/reconciliation or when the administrator deliberately wants to refresh the source.

### Boundary

This is a design requirement, not a claim that the exact optimal request sequence has already been proven against IBA's live network contract. The next source-contract work must measure the actual requests needed for representative historical completed and current/pending Team Championship events and use those observations to finalize the importer request plan.


## 11. Targeted Team Championship request-contract comparison — 2026-12-01

The completed-event network captures now provide enough concrete evidence to define the comparison baseline without guessing production endpoints.

### Completed 2025 Midwest Championship — Masters Championship

Observed event identity:
- Event ID: `284!7329639`
- Team event, Masters, double elimination
- 76 entries
- Parent program: 2025 Midwest Championship

Observed bracket identities:
- Flight 1: `188!8105745`
- Flight 2: `188!8105765`
- Flight 3: `188!8105785`
- Flight 4: `188!8105805`
- Flight 5: `188!8105825`
- Flight 6: `188!8105845`
- Flight 7: `188!8105865`
- Flight 8: `188!8105885`
- Finals: `188!8107254`

The captured network traffic establishes these event-scoped request families:

1. **Bracket selection** — an event/bracket request equivalent to `view=Brackets&bracketId=188!8105745`.
2. **Completed schedule** — a schedule request equivalent to `view=Schedule&schdView=Complete`.
3. **Roster by team entry** — `/Event/GetRoster?id=<IBA team ID>`.
4. **Match history by event/team entry** — `/Event/MatchHistory?id=<IBA event ID>&teamId=<IBA team ID>`.

The completed schedule response supplies match-level fields including flight, match code, scheduled/started/ended times, matchup, table(s), duration, score, and winner. The bracket response supplies match codes, pairings, scores, bye/advancement relationships, and published placement bands.

Observed match-code examples include `A1`, `B1`, `AA1`, `AA2`, `BB1`, and `KK1`.

### Completed 2025 Midwest Championship — Open Championship

Observed event identity:
- Event ID: `284!7329640`
- Team event, Open, double elimination
- 9 entries
- Parent program: 2025 Midwest Championship

Observed bracket identity:
- Flight 1: `188!8107287`

The same request families are present:
- bracket selection equivalent to `view=Brackets&bracketId=188!8107287`;
- completed schedule equivalent to `view=Schedule&schdView=Complete`;
- roster by team-entry ID;
- match history by event ID plus team-entry ID.

The completed schedule also confirms an important edge case: bye rows can appear in the completed schedule with zero duration and the advancing team as winner. A bye must therefore not be imported as a played match win.

Observed Open match-code examples include `A1`, `B1`, `B2`, `B3`, `B4`, `C1`, `C2`, `D1`, `E1`, `F1`, `F2`, `F3`, `F4`, `G1`, `G2`, `H1`, `H2`, `I1`, `J1`, `K1`, and `L1`.

### Contract comparison matrix

| Source surface | Completed Masters | Completed Open | Current/pending |
|---|---|---|---|
| Event identity | Confirmed | Confirmed | **Not yet captured** |
| Event → bracket/flight IDs | Confirmed | Confirmed | **Not yet captured** |
| Bracket payload | Confirmed | Confirmed | **Not yet captured** |
| Completed schedule payload | Confirmed | Confirmed | **Not yet captured** |
| In-progress schedule payload | Not required for completed baseline | Not required for completed baseline | **Not yet captured** |
| Scheduled schedule payload | Not required for completed baseline | Not required for completed baseline | **Not yet captured** |
| Team roster request | Confirmed | Confirmed | **Not yet captured** |
| Team match-history request | Confirmed | Confirmed | **Not yet captured** |
| Placement labels | Confirmed | Confirmed | **Not yet captured** |
| Bye representation | Confirmed | Confirmed | **Not yet captured** |

### What this proves

The importer can be designed around a bounded **event → bracket/flight → schedule/results → team-entry roster/history** retrieval model. The exact source identifiers observed in the completed captures are concrete evidence, not inferred URL patterns.

It also establishes that the importer must treat the three schedule states separately:
- **Scheduled**
- **In Progress**
- **Complete**

The Completed Open capture additionally proves that schedule rows alone are not sufficient to distinguish a played win from a bye; bracket/advancement context must participate in normalization.

### Remaining evidence gate

The current/pending Team Championship contract is still the one material source-contract gap. It must be captured before production importer requests are finalized so we can determine:

- whether the same event/bracket/schedule request families are used while an event is pending or in progress;
- whether IDs are exposed before the event is completed;
- whether scheduled and in-progress responses use the same match identity as completed results;
- which surfaces actually change during a manual refresh;
- whether the minimum refresh request set can omit immutable historical data after an event has progressed.

No production importer, SQL, or UI is added by this comparison step. Once the current/pending capture is available, the next implementation step is the reusable event-scoped source adapter/request plan, followed by persistence and the explicit admin import workflow.
