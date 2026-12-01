### IBA Team Championship importer/persistence contract audit — PR #419 baseline — 2026-12-01

PR #419 is merged. Its bye-record correction uses the official hidden played-match totals where present, retains the visible Results markers, and keeps schedule byes separate from played-match wins. The PR-head CI test and production build passed.

The completed Masters/Open source-discovery gate is closed. The next audit found that the existing importer is a completed-event results importer/viewer, not yet the full reusable tournament-history foundation. It currently persists event, team-entry, and schedule-match rows; official placement and W/L summary are retained in entry source payloads. It does not yet structure event-time team rosters, player participation/history, bracket progression, import-run history, or safe changed/removed-source reconciliation. The current import page also still uses hard-coded 2025 presets/manual IDs rather than the agreed Active/Completed → program → event discovery workflow.

See `docs/iba-team-championship-import-contract-audit.md` for the detailed implemented-vs-missing matrix, §5.11 and stats implications, and the recommended incremental sequence. The next technical gate is bounded program/event discovery plus a representative current/pending Team Championship network capture; do not assume completed-event payloads apply to active events. No schema rewrite or SQL is authorized by this audit alone.

### IBA tournament network-source contract — completed Team Championship validation — 2026-12-01

The completed 2025 Midwest Championship **Masters Championship** capture established the initial reusable source contract. The supplied completed **Open Championship** capture now validates that contract across a second Team Championship format/event record.

**Open event identity and published details**
- Event: **2025 Midwest Championship — Open Championship**
- Event ID: `284!7329640`
- Parent tournament: **2025 Midwest Championship**
- Play: Team
- Type: Double Elimination
- Teams: 9
- Rules: Open
- Completed event page exposes the same event-level Details, Bracket, Schedule, Teams, and Match Times surfaces.

**Open bracket/source identity**
- The event exposes a single published bracket/flight: **Flight 1**, bracket ID `188!8107287`.
- The bracket view is requested through the event Details POST using `view=Brackets&bracketId=188!8107287`.
- The bracket response contains match codes, team pairings, scores, bye nodes, loser/winner routing, and published placement bands. This confirms that the flight/bracket is a child structure of the Team Championship event rather than a separate event record.

**Open completed schedule/source identity**
- The Schedule → Complete view is requested with `view=Schedule&schdView=Complete`.
- The returned completed schedule includes flight, match code, scheduled/started/ended times, matchup, table(s), duration, and winner.
- Observed match codes include `A1`, `B1`, `B2`, `B3`, `B4`, `C1`, `C2`, `D1`, `E1`, `F1`, `F2`, `F3`, `F4`, `G1`, `G2`, `H1`, `H2`, `I1`, `J1`, `K1`, and `L1`.
- Bye rows are represented in the completed schedule with zero duration and the advancing team as winner; the importer must preserve the distinction between a played match and a bye rather than treating a bye as a completed match win for ranking purposes.

**Open official results/source identity**
- Details → Results publishes official placement labels including **1st, 2nd, 3rd, 4th, 5th/6th, 7th/8th, and 9th/12th**.
- Result rows carry the event identity `284!7329640` and separate IBA team-entry identities.
- The completed Open capture therefore confirms the same authoritative placement model observed in Masters: placement can be a shared range and must not be normalized into invented unique ordinal positions.

**Open team roster and match-history source identity**
- Selecting an Open result/team uses the team-entry ID in requests equivalent to `/Event/GetRoster?id=<IBA team ID>`.
- Team history uses the event ID plus team-entry ID in a request equivalent to `/Event/MatchHistory?id=<IBA event ID>&teamId=<IBA team ID>`.
- The captured MatchHistory response contains completed match codes, opponents, win/loss result, scores, and duration.
- This confirms that event identity and team-entry identity remain distinct source keys across Team Championship formats.

**Cross-event validation result**
- The Masters and Open completed Team Championship captures now support a reusable event-scoped source model with stable event identity, child flight/bracket identity, separate team-entry identity, match identity, completed schedule records, official placement bands, roster lookup, and team match history.
- IBA event type remains a structured event attribute; the importer must not infer Team Championship eligibility from finish position, bracket/flight, or generic tournament grouping.
- IBA catalogue event types such as **MVP** and **Scotch Doubles** have **not** been validated by these captures and are intentionally outside the current implementation scope. Do not assume their source contract is identical to Team Championship events.
- This validation covers **completed** Team Championship data only. It does **not** establish that the same requests, payloads, or fields are used before an event begins or while an event is In Progress/Scheduled. The reusable importer must therefore be designed around event-scoped refreshes and source-state-specific adapters/normalization rather than assuming the completed-event payload is the only representation.
- The Open capture is sufficient to close the completed Team Championship cross-event discovery gate. It is not a reason to start MVP/Scotch Doubles discovery or to claim live/pre-event source validation is complete.

**Import-size / operational boundary**
- The captured Open HAR is approximately 376 KB and contains six requests; the prior Masters HAR was much larger. Production ingestion must not depend on importing a full browser HAR.
- The planned importer should request only the event-scoped source records required for the current refresh: event details, published flights/brackets, schedule state(s), results/placements, team entries/rosters, and match history where needed.
- Refreshes should be incremental and repeatable, preserving source IDs and historical relationships rather than storing raw HARs or replacing an entire tournament snapshot.
- Fixtures/tests should use small extracted response payloads, not the full browser capture.

**Current disposition:** Completed Team Championship source discovery is validated across Masters and Open. The generic design gate is closed. The next step is to audit the reusable importer/schema contract against these two validated Team Championship payloads and identify exactly what must be persisted for Regional ranking/history/statistics. Do not implement MVP or Scotch Doubles ingestion from assumption. No UI is included in this validation step and no SQL migration is authorized by this documentation-only PR.

## Current reconciliation through PR #386 — latest Section 5 audit (2026-11-30)

This update supersedes the earlier PR #269 baseline and the stale Section 5 status/queue below. The latest three project work sessions continued the rulebook audit through PR #286. The merged work listed here is complete implementation, not future work to repeat.


### Section 5.10 scope and postseason sudden-death decision — 2026-11-29

**Tournament scope clarification — 2026-11-30:** The earlier §5.10 decision is limited to the league postseason bracket work implemented in PR #386; it must not be read as a decision to defer all IBA tournament functionality. The IBA Regional Championship is a distinct tournament program, and the app should support a reusable tournament model for IBA-managed events rather than treating tournaments as postseason brackets. The model must accommodate event groups (for example the Midwest Regional Championship or Midwest Shootout), multiple event types (Open, Advanced, Masters Team Championships; Scotch Doubles; Singles; MVP; Hard Luck; and other IBA events), and multiple flights/brackets within an event. IBA remains the tournament system of record for these externally managed events; the app should import and refresh published tournament information rather than duplicate IBA tournament administration. Tournament results must also be retained as player/team history and made available to future stats. The Regional Team Championship's §5.11 qualification/ranking rules are a special layer on top of this reusable tournament foundation.

- **Current tournament-development direction:** Audit and design the reusable IBA tournament integration/foundation before implementation. Do not begin with a generic standalone tournament-management system or assume one event equals one bracket.
- **Import/refresh requirement:** The app should support an initial import plus an explicit refresh operation that updates event details, participants, flights/brackets, rounds, matches, results, advancement, and final placements as IBA publishes them. Preserve historical tournament relationships/results rather than treating refresh as a destructive snapshot replacement.
- **Statistics requirement:** Imported tournament participation/results must be designed as first-class inputs to person and team history/statistics, including event participation, partners/teams, matches/results, placements, and other authoritative IBA-published results where appropriate.
- **Event scope examples:** The Midwest Regional Championship includes Open, Advanced, and Masters Team Championships, Scotch Doubles, Singles Championship, and MVP Championship. Hard Luck events and other IBA event groups such as the Shootout should also fit the same model.


The current §5.10 audit is limited to **league postseason bracket play**. Standalone tournaments and their Tournament Director/referee operations, 8/9/10-ball tournament formats, stopwatch/pace enforcement, tournament rules sheets, coaching penalties, and tournament sportsmanship penalties are intentionally deferred as a future product decision. They are not current development requirements and must not be treated as unfinished work.

- **Postseason sudden death — agreed development requirement:** A scheduled postseason bracket match may be ended before all five sets are played when the teams determine that the remaining match cannot change the outcome. The app must not independently calculate or declare that lead insurmountable.
- The early-finish action is available only **between sets**. An in-progress set must first be completed or resolved under the existing rules; partial rack scores must not be silently discarded.
- **Confirmation:** When both teams are participating in the app, each side must actively confirm the early finish. Preserve the existing one-sided submission path for cases where the opposing team is not using the app; the available scoring side may submit, as with the current end-of-match workflow. Do not represent an unavailable side as having confirmed.
- Preserve completed-set scores, mark all remaining sets explicitly **UNPLAYED**, and persist that this was an agreed/recorded early postseason finish. Keep the existing postseason winner/tiebreak and bracket-advancement rules intact, and ensure the early-finish record does not fabricate completed sets or trigger regular-season behavior.
- **Postseason forfeit scoring:** Existing format-specific postseason forfeit scoring is implemented; no rebuild is currently identified.
- Standalone tournament functionality is a future product-design discussion. No implementation is authorized by this §5.10 audit decision.


### Section 5.10 disposition and implementation — PR #386 (2026-11-29)

The agreed current §5.10 scope is **league postseason bracket play only**. Standalone tournament management and its TD/referee operations, 8/9/10-ball tournament formats, stopwatch/pace enforcement, tournament rules sheets, coaching penalties, and tournament sportsmanship penalties are intentionally deferred as a future product-design decision. They are not unfinished requirements for the current app phase.

- **Postseason sudden death is implemented in PR #386** (merged; merge commit `45e316d830b51552488a14b63779a04be243a417`). A scheduled postseason bracket match can be ended early between sets when the teams determine the remaining match cannot change the outcome. The app does not calculate or certify that the lead is insurmountable.
- The action is available only after at least one completed set, before all five sets are complete, and only when all remaining sets are unstarted (no players assigned and no racks recorded). A partially started set must first be completed or resolved under existing rules.
- The early-finish state preserves completed set results, marks remaining sets **UNPLAYED**, and enters the existing final confirmation/submission/archive/bracket-advancement flow.
- When both sides are using the app, each side confirms. The existing one-sided workflow remains available when the opposing side is unavailable/not using the app; the available scorer explicitly acknowledges the early-finish decision. An unavailable side is not represented as having confirmed.
- Focused regression tests cover scheduled-playoff eligibility, a clear winner, no completed sets/all five completed, assigned/in-progress set guards, transition into confirmation, and UNPLAYED display. PR-head CI run #1489 passed tests and production build. No SQL migration was required.
- Existing postseason forfeit scoring remains implemented; no rebuild is identified.
- **§5.10 is closed for the agreed current app scope.** The tournament-only provisions are explicitly deferred, not open development gaps.


### Section 8 disposition reaffirmed — 2026-11-29

Section 8 is **closed for the agreed app-development scope** and is not an active development phase. “Closed” does not mean every rule is automated: implemented app behavior, agreed manual processes, and deferred real-world acceptance remain distinct and must stay visible in the clause register.

- **Implemented for the agreed scope:** 8.1 roster reconciliation (PR #162); 8.3 illegal-substitution decision handling; 8.4 schedule monitoring/review/application and TBA-to-BYE conversion (PRs #206–#209); 8.5 makeup-deadline outcomes (PRs #210–#213); 8.6 manager/League Office weather-emergency declaration (PR #215); 8.7 manager-only dropout-resolution audit record (PR #216); and 8.8 replacement-team resolution and eligible makeup scheduling (PRs #217–#225).
- **Manual by agreement:** 8.2 table selection/one-or-two-table conduct; 8.9 smoke breaks; 8.10 rack-template mutual option; and 8.11 personal-ball compliance and mutual agreement. No app workflow is pending for these clauses.
- **Acceptance deferred, not a build gap:** Real roster-import/history acceptance for 8.1; real-world decision-path acceptance for 8.3; and a real replacement scenario for 8.8. Do not turn these into active development tasks or invent production data solely to test them.
- **No Section 8 re-audit or rebuild is queued.** Reopen only a specific clause if a concrete missing requirement or new evidence is identified. Keep Section 8 in the completed-scope register, not the active work queue.


### Section 5.1–5.4 — brackets, qualification, seeding, and byes

- **5.1 — official postseason bracket import/reconciliation:** PR #271 merged (`9544a0b7`). Imports published IBA bracket structures, creates provisional Championship/Consolation structures when needed, reconciles unplayed first-round matchups to the official structure, preserves completed playoff results, and surfaces structural/team-mapping conflicts. Official IBA standings remain authoritative. Remaining: targeted cross-division consolation consistency check and real imported-bracket acceptance; do not rebuild this feature.
- **5.2 — playoff pairings/home advantage:** Existing logic uses 1-v-4 and 2-v-3, with the higher seed hosting the final; PR #271 adds official bracket reconciliation. Remaining check is consistency across divisions, especially consolation brackets—not a broad implementation gap.
- **5.3 — seasonal qualification:** PR #272 merged (`8edd57af`). First place automatically qualifies for Championship; places 2–4 qualify only by winning the Division Championship; the Consolation bracket winner qualifies for Consolation. The read-only snapshot uses official final standings and playoff results; incomplete/ambiguous outcomes fail closed and retain manager-review reasons.
- **5.4 — seasonal seeding/byes/brackets:** PRs #273–#278 merged (PR #278 merge `50a5969a`). Sections 102–104 SQL were user-confirmed applied. Season-wide seeding categories and standard bracket/bye calculations are implemented; explicit trusted bye rank is honored; unresolved ties at the bye cutoff fail closed. Consolation priority uses actual playoff history rather than guesses. Manager review precedes creation. Manager-only transactional bracket creation persists separate Championship/Consolation brackets and bye advancement. Authoritative source changes flag active brackets for review; manager-approved reconciliation updates unplayed slots only and preserves completed/in-progress matches and winners. No automatic bracket mutation.

### Section 5.5–5.7 — tie-breaks, MVP, and eligibility

- **5.5 — team and Division MVP tie-breaks:** PRs #127/#128 provide audit helpers; #281 merged (`c5e79391`) implements postseason dead-heat resolution only after all five sets are complete (regular-season dead heats remain ties); #282 merged (`9a4b0c8d`) implements the constrained postseason Gladiator exception; #285 (`08d5f137`) hardens team tie-break audit data; #286 (`63ac3eb6`) hardens Division MVP tie resolution. Missing required evidence fails closed; MVP tie resolution occurs only when evidence uniquely identifies a winner. Official IBA standings/MVP positions remain authoritative and are not overridden. Live acceptance remains deferred.
- **5.6 — MVP formula and Annual MVP Tournament invitations:** PR #279 merged (`1853a278`) validates 125-point forfeit credit without the +200 set-win bonus and preserves official IBA positions. PR #280 merged (`19d26b28`) audits top-15 invitations per division from latest valid official reports, deduplicates registered player numbers, consolidates multiple divisions, and selects the highest qualifying format (Masters > Advanced > Open). Missing/invalid reports and unresolved identities require manager review; no invitation is guessed. Real official-report acceptance remains open.
- **5.7 — playoff eligibility:** PR #155 remains implemented baseline. Official IBA eligibility codes flow through the `rost` import; Unverified/missing data warns without automatically blocking; known ineligible players cannot shoot but may be listed as their team's forfeiting player where permitted. Real-PDF/live Supabase acceptance remains open.

### Section 5.11 Regional Team Championship — requirements audit and implementation foundation

**Regional prize-tier interpretation:** Each prior Winter/Summer season is assessed independently against the Fall roster. A season counts when at least four players from that season's team are also on the Fall roster; the same four players need not be common across every season. Fall itself counts as the current qualifying season. The §5.11 team prize table is Open: $2,000/$3,500/$5,000; Advanced: $5,000/$7,500/$10,000; Masters: $5,000/$7,500/$15,000 for one/two/three qualifying seasons. This interpretation avoids imposing a same-four-across-all-seasons restriction absent explicit wording.

**Requirements audited:** Regional ranking points accumulate throughout the **calendar year**, across Winter, Summer, and Fall. The Fall roster determines the qualifying team. At least four common players must connect the Fall roster to a prior Winter/Summer team for that prior team's ranking credits to carry forward. Regional eligibility also requires Fall-roster players to have played at least four matches. Ranking points are awarded for regular-season placement, Seasonal Championship Tournament placement, and Division Championship playoff wins. Regional bye ties use the highest points-per-set average across seasons in which Regional points were earned.

**Current-code/data evidence:** The existing app provides the underlying roster-history and completed-match concepts needed for this calculation, plus authoritative imported standings and the new regional_ranking_points ledger. The reusable seasonal tournament tables remain specific to the league's seasonal Championship/Consolation process and are not being repurposed as the permanent Regional tournament model.

**PR #389 — Regional ranking ledger foundation:** merged and SQL applied. The ledger stores one underlying award per row with calendar year, team, source season, source record, award category, achievement/placement, points, and the historical sets-played denominator needed by the Regional bye tie-break. It does not reset points at season boundaries.

**PR #394 — Regional qualification data adapter:** connects the pure §5.11 calculations to read-only Supabase queries. It resolves historical roster seasons through team → division → season relationships (the durable roster-history table itself has no season_id), selects the specified Fall season and same-calendar-year Winter/Summer seasons, excludes BYE placeholders, reads Fall rosters, counts actual participation in non-makeup-pending completed matches, and loads the year's Regional award ledger. It returns the qualification snapshot and bye ranking as structured data for a later manager workflow. This is not UI and does not write ledger awards. Tests use representative mocked records; live acceptance remains blocked by the currently empty production roster/match/ledger tables.\n\n**PR #393 — Regional bye points-per-set calculation foundation:** adds a pure tie-break calculator over the annual Regional award ledger. It sums ranking points across the Fall team's own and continuity-linked prior team IDs, counts the sets-played denominator once per team-season even when multiple award rows repeat it, and calculates total points divided by total sets across the seasons represented by awards. The rulebook tie-break is applied only when annual ranking points are tied. Missing/invalid season denominators or inconsistent repeated denominators leave the bye tie unresolved for manager review; equal points-per-set averages also remain tied because the rulebook provides no further tie-break. No SQL or UI is included, and live acceptance remains unavailable while the relevant ledger is empty.\n\n**PR #392 — Regional qualification season and match-count hardening:** extends the pure qualification layer so prior-team continuity can be limited to the actual Winter/Summer season IDs for the ranking year; ledger awards are summed only for the requested calendar year; and player eligibility counts distinct completed matches from the selected Fall season. Each match counts once per player even if the player appears in multiple sets, and a set with no recorded racks does not count as participation. The helper fails closed for match counting when no Fall season ID is supplied. This remains a calculation foundation; it does not yet query Supabase or present a manager workflow. The live database currently has no roster/match/ledger rows, so no production qualification result is claimed.

**PR #391 — Regional qualification foundation:** adds a pure calculation layer for Fall-team continuity and qualification inputs. It:
- identifies Fall teams from the supplied Fall roster and preserves team UUID as the primary team identity;
- compares Fall player numbers to historical player/team associations rather than team name, team number, captain, division, night, or location;
- requires at least four common players before a prior Winter/Summer team's Regional ranking credits can carry forward;
- keeps the Fall player four-match eligibility calculation separate from team continuity, so missing match evidence does not silently change historical roster relationships;
- combines direct and eligible carried ranking points into a Regional ranking total for candidate Fall teams;
- orders candidates by Regional ranking points and exposes the qualifying candidate without inventing a winner when required evidence is absent.

This PR is intentionally a **calculation foundation**, not the final production qualification workflow. PR #392 hardens the calculations by restricting historical continuity to explicitly supplied eligible prior-season IDs, restricting ledger totals to the requested calendar year, and deriving the Fall four-match counts from distinct completed matches. PR #393 adds the Regional points-per-set bye tie-break. PR #394 adds a read-only Supabase adapter that supplies season-scoped roster history, the selected Fall roster and completed matches, and authoritative annual ledger rows to these pure calculations. No separate Regional team table is introduced.

**Point rules captured by the foundation:**
- Regular-season placement: 1st = 6, 2nd = 4, 3rd = 2, 4th = 1.
- Seasonal Championship Tournament placement: 1st = 20, 2nd = 14, 3rd = 10, 4th = 7, 5th–8th = 4 each, 9th–16th = 2 each (full-band helper corrected in PR #399).
- Division Championship playoff win = 3 points.

**Important boundary:** The Regional ledger remains the award/history layer; authoritative IBA standings, roster imports, completed-match history, and the future reusable tournament import remain their respective sources. Calendar-year accumulation is represented by calendar year, not season.

### Section 5.8–5.14 — agreed dispositions and remaining audit

- **5.8:** Closed as Manual process — agreed. Captains/Tournament Director handle tournament multi-team/event limits, same-match restrictions/exceptions, delayed sets, withdrawals, resulting forfeits, and stalling. Existing forfeit recording is sufficient; no app changes.
- **5.9:** Closed as Manual process — agreed. League Office handles certification sheets, postseason rating comparisons/adjustments, disqualification determinations, investigations, and appeals; no app workflow.
- **5.10:** **Closed for the agreed current app scope.** PR #386 implements postseason sudden death; existing postseason forfeit scoring remains. Standalone tournament-only TD/referee, 8/9/10-ball, stopwatch, rules-sheet, coaching, and sportsmanship provisions are intentionally deferred as a future product-design decision.
- **5.11:** Partially implemented; PRs #391–#398 establish Fall-team continuity, four-match player eligibility, calendar-year ranking totals, points-per-set bye tie-break, official regular-season placement awards, individual Division Championship playoff match-win awards, and the validated manager-only persistence boundary. The corrected persistence SQL is user-confirmed applied. Remaining: live acceptance when source rows exist; import authoritative Seasonal Championship final placements and connect them to the ledger; verify the full source refresh workflow. PR #401 calculates the prize tier from Fall plus each prior Winter/Summer season that independently has at least four Fall-roster players in common; the same four individuals need not recur across seasons. The read-only adapter supplies the Fall division format and season. Rulebook Seasonal Championship ranking bands are 1st=20, 2nd=14, 3rd=10, 4th=7, 5th–8th=4, and 9th–16th=2. PR #399 corrected the pure placement helper to award the full 5th–8th and 9th–16th bands, with regression coverage; merged main CI passed. Authoritative tournament placement import and persistence remain outstanding.
- **5.12:** Audited against the current rulebook. Regional Singles is a double-elimination, rating-flighted individual event. Entry eligibility requires current IBA membership, a current Fall roster position, at least 12 IBA history scores, and at least 8 matches in the eligibility year. Multi-season prize eligibility requires at least 6 matches in each season: one season=$2,000; two=$3,500; three=$5,000. The rulebook also says event-specific formats/eligibility differences may be provided to players at entry. No current app calculation covers the full Singles eligibility/prize tiers; the reusable event model must preserve individual entry, rating, flight, and authoritative final placement. Treat event-specific published requirements as authoritative and do not hard-code assumed flight cutoffs.
- **5.13:** Decision needed / manual candidate. TD assignment/contact, referee authority, and appeal recordkeeping need an explicit app-vs-paper/League Office disposition.
- **5.14:** Gap / decision needed. Tournament practice prohibition, warnings, escalating penalties, responsible role, and evidence retention need an explicit disposition.

### Tournament integration direction — 2026-11-30\n\n**Source discovery update:** `docs/iba-tournament-source-audit.md` records the public IBA Tournaments/Events catalogue and representative completed event-page evidence. It confirms a program→event hierarchy, with event-level flights/brackets as a separate layer; some similarly named competitions (e.g. multiple Scotch events) are separate event listings, not internal flights. Entries may be teams, singles players, or doubles pairs. Event result summaries use shared placement bands (e.g. 5th/6th, 9th/12th), match-record strings, earnings, and event-dependent stats. Detail pages expose Brackets (Flight 1..Finals), Schedule (In Progress/Scheduled/Complete), Teams/Players, Stats, and History surfaces. Stable source IDs and the underlying machine-readable tab payloads remain unverified; no API or export contract is claimed. The next technical gate is inspecting the IBA network contract or obtaining a supported export before schema/importer work.\n\n

The current product direction is broader than the former §5.10 tournament deferral. The app is not intended to replace IBA's tournament administration. Instead, it should maintain an importable/refreshable local tournament representation that can expose IBA-managed event information and feed player/team history and stats. The initial design should be validated against the supplied IBA examples: 2026 Scotch Doubles, 2026 MVP Championship, 2026 Masters Championship, and 2025 Open Championship, plus Hard Luck and Shootout examples.

The reusable model should distinguish:
- **Tournament group/event program** — a named IBA gathering or championship program containing multiple events.
- **Event** — a specific competition such as Open Team, Advanced Team, Masters Team, Scotch Doubles, Singles, MVP, or Hard Luck.
- **Flight/bracket** — an event may contain multiple brackets/flights.
- **Round/match** — the individual competition units within a bracket.
- **Participant** — individual player, doubles pair, or team, depending on the event.
- **Source synchronization** — initial import plus manual refresh, with published IBA information treated as authoritative and historical relationships retained for statistics.

This design is a planning requirement, not an implementation claim. No tournament schema, importer, or stats changes are authorized by this documentation update alone.

### PR reconciliation since the previous audit baseline

| PR(s) | Reconciled progress |
|---|---|
| #270 | Documentation-only baseline reconciliation through #269; superseded by this update. |
| #271 | §5.1 official IBA postseason bracket import/reconciliation. |
| #272 | §5.3 seasonal tournament qualification snapshot. |
| #273–#278 | §5.4 seeding/bye planning, manager review, persistent brackets, source-change invalidation, manager-approved reconciliation; Sections 102–104 applied. |
| #279–#280 | §5.6 MVP formula validation and Annual MVP Tournament invitation audit. |
| #281–#282 | §5.5 postseason dead-heat and Gladiator-match behavior. |
| #283–#284 | Documentation reconciliation of §5.5; no additional scoring behavior. |
| #285–#286 | §5.5 team and Division MVP tie-break audit hardening. |
| #386 | §5.10 postseason sudden-death early finish, preserving completed sets, marking remaining sets UNPLAYED, and reusing two-sided or available-side final submission. |\n| #399 | Corrected §5.11 Seasonal Championship placement points to the full rulebook bands (1st–4th, 5th–8th, 9th–16th); tests and master-plan reconciliation. Merged; main CI passed. No SQL/UI. |
| #387 | Documentation reconciliation of §5.10 postseason scope. This remains merged; its broad tournament-deferral wording is superseded by the 2026-11-30 clarification above. |

**Evidence boundary:** merged PRs and automated tests/builds do not equal live IBA PDF/import acceptance, live Supabase workflow acceptance, or production user acceptance. User has deferred broad live acceptance while implementation continues. Keep these limitations visible without misclassifying implemented features as build gaps.

### Corrected next work

Do not restart or rebuild §§5.1–5.10. Section 8 is closed for the agreed development scope. The active §5.11 sequence is now:
1. **Regional ranking ledger foundation — PR #389.**
2. **Regional qualification —** Fall qualifying roster, four-player continuity to prior Winter/Summer teams, Fall player ≥4-match requirement, and carry-forward of eligible prior-team ranking credits.
3. **Regional bye ranking —** points-per-set tie-break using the seasons/events in which the underlying Regional points were earned.
4. **Tournament integration —** connect the reusable IBA event model/import-refresh foundation to Regional Team Championship and retain authoritative results for history/stats.

After §5.11, continue with §5.12 Regional Singles Championship against the same reusable tournament foundation, then §5.13–§5.14 operational decisions, then remaining unaudited earlier rulebook areas.

Do not restart or rebuild §§5.1–5.9. §§5.1–5.7 are implemented for the agreed scope; any remaining real-import, live-data, or production acceptance is deferred validation and is not active development. §§5.8–5.9 are closed as agreed manual processes. Section 8 is also closed for the agreed development scope as recorded above; do not re-audit or rebuild it absent a specific new gap. The active rulebook work queue is now: **(1) audit §5.11 Regional Team Championship requirements in the context of the reusable IBA tournament model, including annual ranking/qualification and imported-result dependencies; (2) audit §5.12 Regional Singles Championship against the same tournament foundation; (3) resolve §5.13–§5.14 tournament operational requirements as app/import/manual decisions; (4) audit the remaining unaudited earlier rulebook areas identified in the phase plan.** Do not treat generic tournament administration as deferred wholesale; design only the capabilities required by the actual IBA events we intend to support, with import/refresh and player/team statistics included in the architecture. Section 9 financial decisions remain a later, separate decision phase—not authorization to build financial features. The older phase queues below are subordinate to this current determination and must not re-open completed or acceptance-deferred work.

---

# IBA Pool League App — Master Rulebook Audit & Implementation Plan

Last reconciled: 2026-11-21 (local project date; GitHub timestamps may display the following UTC date)  
Code baseline: `main` at `6310a6527c90f13218c027ace3b696fd9497e477` (PR #269 merged). The post-#235 reconciliation below records the rulebook-relevant changes through PR #269, separates product/UI work from rulebook closure, and corrects stale status language that previously caused completed Section 8.6 work and the official standings snapshot implementation to appear unfinished.  
Documentation updates: PR #131, branch `docs/rulebook-audit-continuity-6-11` (merged); PR #132 implementation recorded after merge; PRs #137–#138 reconciled; PR #140 optional per-game innings display merged; PR #142 individual-forfeit trailing-set enforcement merged; PR #147 Section 6.7 simultaneous-finish correction verified; PR #148 reconciled Section 6.7 closure and the next audit step; PR #149 implementation and Sections 6.9–6.10 audit reconciled; PR #150 post-#149 documentation reconciliation merged; PR #151 Section 2.7 timeout allowance merged; PR #152 Section 2.7 multi-timeout support and final audit reconciliation merged; PR #153 corrected timeout terminology; PR #154 reconciled the audit baseline through PR #153; PR #155 implemented and merged the unified Section 5.7 playoff eligibility import/status workflow; PR #156–#157 reconciled the post-#155 documentation baseline and Section 5.8 manual disposition; PR #158 recorded the Section 5.9 manual League Office disposition; PR #159 implemented the Section 4.5 division-season player-transfer approval workflow and its Section 84 migration was confirmed applied; PR #160 reconciled the post-#159 documentation baseline; PR #162 implemented and merged Section 8.1 authoritative roster reconciliation (`6933594b`). PR #206 implemented and merged the Section 8.4 daily IBA schedule monitor (`6a0dc962`); PR #207 added manager review (`c3f834b1`); PR #208 added controlled application of approved schedule changes (`99b781ae`); PR #209 added manager-approved IBA TBA-to-BYE conversion (`e0a76065`). Section 89–92 SQL was user-confirmed applied and Section 92 live schema/RPC permissions were verified. Section 85 SQL was user-confirmed applied before merge; live roster-import/history acceptance remains open. PR #163 implemented and merged Section 8.3 illegal-substitution decision handling. PR #164 implemented and merged practice table-size capture and practice-data persistence normalization; the user confirmed the PR #164 SQL migration was applied. PR #165 normalized individual practice game results; SQL/live acceptance remains separate. PRs #166–#199 include practice and My Stats corrections plus admin workflow preservation; the Phase 3-relevant updates are PR #179 (weekly counter snapshot metadata restored in active roster imports), PR #184 (restored the empty-season Import Teams prompt and standalone official playoff-eligibility importer), and PR #185 (hardened season import navigation and expanded playoff-eligibility parser regression tests). PR #179 merge-commit checks passed; PR #184 and #185 merge-commit test/build checks passed. The current main baseline includes PR #205 (merge commit `c2b1b012`). PR #210 implemented the focused Section 8.5 makeup-deadline outcomes; PR #211 corrected the Section 93 date regex; PR #212 corrected the missing Scale import that caused the PR #210 blank-page runtime failure; PR #213 corrected the Section 93 seven-day cutoff boundary (`459f9a1a`); Section 93 SQL was user-confirmed applied and the live `resolve_makeup_deadline` function was verified. PR #206–#209 completed Section 8.4 schedule monitoring, manager review/application, and post-Week-5 TBA-to-BYE conversion (Sections 89–92 SQL applied and verified). PR #210–#213 completed Section 8.5's agreed seven-day cutoff and manager-recorded no-agreement/team-responsibility outcomes (Section 93 SQL verified). PR #214 reconciled the documentation baseline. PR #215 implemented Section 8.6 weather-emergency declarations (Section 94 SQL applied). PR #216 added the Section 8.7 dropout-resolution preview/audit framework (Section 95 SQL applied); the aligned disposition is audit-record only. The working assumption is that the next regular weekly IBA standings import reflects management's adjustment; this timing/behavior has not been independently confirmed with IBA. PR #217–#225 implemented Section 8.8 replacement-team resolution, official standings inheritance, schedule-history comparison, replacement schedule application, and up-to-three eligible makeup scheduling; Sections 96–100 SQL were user-confirmed applied, with Section 100 live schema/function/trigger/RLS/permission checks passing. PR #233 isolated My Stats scoresheet styling from the Practice presentation without changing Practice scoring or data behavior. PR #218 ensures imported IBA standings snapshots remain authoritative for inherited points. PR #235 aligns championship and consolation bracket seeding with the same official IBA standings snapshot used by Team Standings; it fails closed on mixed report weeks, unresolved team mappings, and missing/duplicate positions. Its documentation update records the Section 8.7 next-report timing as an unverified working assumption.

This file is the single source of truth for rulebook scope, decisions, current implementation, outstanding audit, data entry/import needs, and delivery order. It is deliberately honest about what has and has not been checked: a complete inventory is not the same as a completed clause-by-clause audit.

### Official standings consumers and playoff seeding audit (PR #235)
- The Team Standings and MVP Standings screens use `computeOfficialStandings` / `computeOfficialMvp` and label imported IBA reports as official. App-entered match calculations are shown separately as provisional comparisons.
- Team Lookup's record card and the replacement-team inherited standings snapshot also use the official IBA snapshot. Rule 5.5 tie-break audit receives official standings and does not replace IBA positions.
- The playoff seed helper was the remaining active team-standings consumer that added imported cumulative totals to app-entered completed matches. PR #235 changes championship and consolation seeding to use official IBA report positions only. It fails closed if the current per-team snapshots mix report weeks, if the latest report contains unmatched team numbers that still do not map to a team in that division (checked against the raw import table because the current view filters them out), or if positions are missing/duplicated. No SQL or data migration is required.
- The old `WeeklyImportPanel` additive preview is currently an unreferenced component in `AdminApp.jsx`; it has no active route/render consumer and is not part of the current manager workflow. Leave it untouched rather than expanding scope.
- The `standings_adjustments_current` view selects the latest row per team, not a single division-wide report batch. A partial import can therefore leave teams on different report weeks. The playoff workflow now blocks rather than silently mixing those snapshots; the manager must re-import/resolve the report before seeding.

### Current reconciliation through PR #269

This reconciliation supersedes stale sequencing/status statements elsewhere in this document. It uses current `main`, merged PR history, the rulebook decisions recorded in prior project discussions, and the implementation/SQL evidence already recorded in the project documentation. It does **not** convert deferred live acceptance into verified behavior.

#### Rulebook-relevant closure corrections

- **Section 8.1 — authoritative roster reconciliation:** PR #162 remains the implementation baseline. Section 85 SQL was user-confirmed applied. The implementation is complete for the agreed app scope; remaining live roster-import/history acceptance is validation, not a missing implementation item.
- **Section 8.6 — weather emergency / holiday rescheduling:** **Implemented for the agreed scope.** PR #215 and Section 94 implement the manager/League Office league-wide weather-emergency declaration that makes affected regular-season matches makeup-required without rewriting completed history. The user explicitly excluded captain self-declaration and the holiday 21-day workflow from app scope. Therefore Section 8.6 must no longer say “audit begins next” or imply that another weather implementation is pending.
- **Section 8.7 — dropped-team remedy:** The agreed app scope is an auditable League Office decision record, not an app-side standings-adjustment engine. PR #216 / Section 95 implements that record. Management's actual standings remedy remains outside the app and official IBA standings remain authoritative. The timing of when IBA reflects the remedy remains an operational assumption and is not an implementation gap.
- **Section 8.8 — replacement team:** PRs #217–#225 implement the agreed replacement resolution, official standings inheritance, schedule-history comparison, future schedule application, and up-to-three eligible makeup scheduling. Section 100 SQL was corrected/applied and live schema/function/trigger/RLS/permission checks passed. Real replacement scenario acceptance is deferred until an actual scenario exists; no fabricated production fixture is required.
- **Official division standings/MVP snapshot consistency:** PR #241 closes the implementation item previously labeled “implementation PR pending.” Team Standings and MVP Standings now use division-wide report-week/mapping/position consistency checks rather than independently selecting potentially mixed latest rows. PR #239 remains the playoff-seeding hardening baseline. Live acceptance against an actual partial import remains separate.
- **Sections 8.9–8.11:** Already closed as Manual process — agreed. No app build is pending.

#### Post-#235 PR reconciliation

| PR(s) | Reconciliation |
|---|---|
| #236 | Documentation reconciliation after PR #235; no new rulebook implementation. |
| #237–#238 | Practice presentation/styling corrections in My Stats; no league scoring/rulebook behavior change. |
| #239 | Hardened playoff seeding against incomplete/mixed official standings snapshots; rulebook-relevant implementation. |
| #240 | Practice rating-entry keypad/UI improvement; no rulebook change. |
| #241 | Completed the previously pending official division Team/MVP snapshot consistency implementation. No SQL/schema change. |
| #242–#247 | Practice identity/linking foundation and related navigation/data fixes (mutual confirmation, claim codes, score-input/navigation behavior, rerunnable Section 102 migration). These are product-contract work, not new rulebook clauses. |
| #248–#251 | Practice linked-history readability/perspective and identity-request UI corrections; no new rulebook behavior. |
| #252 | Player-relative league Match History; no change to official scoring/standings authority. |
| #253–#256 | Practice identity/full-name/Profile workflow corrections; no rulebook change. |
| #257 | Recent Activity unified league/Practice feed; no rulebook change. |
| #258–#260 | Practice Game Type filtering and visual alignment; no rulebook change. |
| #261 | League Office blank-page render fix; no rulebook decision change. |
| #262–#263 | Project documentation/handoff updates; evidence for current product state, not new implementation scope. |
| #264–#265 | League Office workflow UI standardization and Makeup Deadline Review shell styling; no business-rule change. |
| #266–#268 | Unfinished Practice-session recovery/refresh/navigation-preservation fixes; no league-rule change. |
| #269 | Practice shortcuts now include previously played league players while preserving identity keys; no rulebook change. |

**Important:** These PRs are all merged to `main`, but not every merged PR belongs in the rulebook clause register. UI fixes and Practice product work are recorded here so the plan does not imply that they were missed, while rulebook statuses remain driven by actual rule requirements.

#### Current next-work determination

The completed PR #241 implementation removes the last pending item in the official standings/MVP snapshot-consistency subsection. The next **rulebook** work is therefore not another standings-snapshot cleanup and not Section 8.6. The earliest remaining Phase 4 rulebook audit is **Section 5.1**, beginning with the end-to-end relationship between official regular-season standings, playoff qualification, championship/consolation brackets, cross-division consolation behavior, and byes. PR #239/#241 provide infrastructure/guardrails for that audit but do not by themselves close the full Section 5.1 clause.

Live acceptance items that are already implemented remain explicitly deferred and do not displace this next build/audit target.

## 1. Working agreement — how we prevent missed rules and repeated audits

1. **No rulebook clause is skipped.** Every numbered clause and material sub-rule appears in the register below. A rule may be implemented in the app, supplied by an official IBA import, or intentionally handled on paper/by league management.
2. **Audit once, track forever.** Once a clause is audited, record the evidence, decision, gaps, tests, PR/SQL, and verification state here. Do not ask the user to repeat a settled decision or re-audit a verified item without a specific new code change, contradictory evidence, failed test, or changed rule.
3. **Review before build.** Discovery and alignment happen before implementation. When a gap is found, explain what the rule requires, what the current app does, what is missing, and the proposed implementation path. Discuss and resolve the proposed behavior with the user before writing production code or opening an implementation PR.
4. **Separate the lifecycle statuses.** "Audited" does not mean implemented; "merged" does not mean verified; a table existing does not mean data has been imported; a test passing does not prove live Supabase data or manual league operations.
5. **Every gap gets a closure definition.** A rule is not closed until its implementation route (app/import/manual) is explicit, acceptance criteria are met, tests pass, required SQL is applied by the user, and live behavior is verified where applicable.
6. **No hidden assumptions.** When a rule requires a decision whether to build, import, or retain a paper/manual process, present the exact rule and practical choices when its phase is reached. Do not create unnecessary app workflows for duties the rulebook assigns to captains, referees, Tournament Directors, or the League Office.
7. **Official IBA data remains authoritative** where the user has chosen it: TruSpot ratings, official standings/MVP positions, and official playoff eligibility codes. Do not silently replace official data with locally inferred results.
8. **User's paper scoresheet decision remains in force.** Each team continues to keep its own paper scoresheet. The app supports one team's independent digital score entry; the opposing team's digital entry/comparison is optional. Paper captain signatures remain the acceptance record. Do not present app confirmations as signatures.
9. **SQL is manually applied by the user.** Any future migration creating a public table must include RLS and deliberate Data API grants in the same migration. Never claim a migration was applied unless the user confirms or a live read-only check proves the expected schema.
10. **PR discipline.** Focused PRs only; no cloning or local-computer changes. Do not merge without the user's approval. Inspect the latest PR-head CI, not a superseded run. After merge, verify the merge commit. Avoid unnecessary Vercel previews/deployments.
11. **Continuity at every new chat.** Read this file from current `main`, reread the exact rulebook clauses for the next task, reconcile main/PR/CI and the active Supabase project, then resume the earliest open item in the phase order. Never ask the user to re-provide known limits or decisions.

### Status definitions

| Status | Meaning |
|---|---|
| Verified | Implementation or agreed process checked against acceptance criteria; evidence and test/live verification recorded |
| Implemented — verification open | Code/SQL exists, but full behavior, live data, or edge cases are not yet verified |
| Partial | Some requirements are represented, but material requirements remain missing |
| Import-only | Official IBA report is the selected source; import, matching, freshness, missing-data behavior still need validation |
| Manual process — agreed | User has explicitly chosen paper, referee, Tournament Director, or League Office handling |
| Gap | A required behavior or data path is known to be missing or incomplete |
| Decision needed | Rulebook leaves an operational choice or user must choose app vs manual handling |
| Not audited | Exact clause has not yet been compared field-by-field with current code and workflow |
| Deferred | Audited and intentionally sequenced later; not complete |

## 2. Settled decisions — do not reopen without new evidence

- Formats are **Open, Advanced, Masters**.
- Section 2.7 coaching time-outs are per player, per set:
  - Open rating 30–50: 2 timeouts.
  - Open rating 51–150: 1 timeout.
  - Advanced rating 40–150: 1 timeout.
  - Masters rating 50–150: 0 timeouts.
  - NR uses the lowest timeout tier for that format.
  - Coaching timeout duration is one minute. The exact rulebook wording around occasional vs repeated over-one-minute periods must be implemented consistently with the user's settled one-minute rule and the warning/penalty procedure already discussed; do not ask for the rating limits again.
- Section 6.7: when both players reach their ratings in the same game, the winner of the last game wins the set. **Do not ask the scorekeeper who won.** Determine it from the recorded game result.
- Section 5.9: team rating certification sheets, postseason baseline/end-rating comparisons, rating adjustments for unsigned sheets, potential/automatic disqualification determinations, investigations, and appeals remain entirely manual League Office responsibilities. Existing player rating history and completed-match records may be consulted as supporting evidence, but the app does not track certification status, calculate postseason thresholds, apply rating adjustments, or determine disqualification.\n- Section 5.7: official IBA playoff-eligibility import is authoritative. Missing data means **Unverified with a warning**, not automatically ineligible. Do not create an independent eligibility calculator that overrides the official code. Known ineligible players cannot be selected to shoot, but may still be listed by their team as the forfeiting player for the rulebook's team-rating-limit treatment.
- Eligibility thresholds previously captured for reference: Division playoffs 4 times with team + 7 IBA scores; Seasonal tournaments 5 + 8; Regional Team Championship 6 + 9. New-player exception: exactly 50% of current roster qualifies; reduces calculated-score minimums to 5/6/7 respectively, not times-played requirements. Current-year IBA membership application is required. Drop/re-add resets times with team. At most one forfeited set can count, and only if the player was present, listed on the scoresheet, and met the calculated-score requirement. The official eligibility import remains the deciding source.
- Each team keeps its own paper scoresheet; the app supports one team's independent digital entry; second-team digital entry/comparison is optional. Both captains' paper signatures remain required by the agreed process; app confirmation is not a signature.
- Section 5.11: **Superseded correction:** ranking points accumulate throughout the calendar year across Winter, Summer, and Fall, as the rulebook states and as reaffirmed in the current audit. Do not apply a seasonal reset.
- Section 5.5 tie-break audit work does not replace official IBA standings/MVP positions. Official imported positions remain authoritative.
- Weekly Play/Win values are team-specific. In playoffs, the import supplies eligibility, not weekly Play/Win values; do not invent playoff counters.
- A player may be on multiple teams, and may be a player on one team and captain of another. Do not conflate player memberships with captain authority.
- Team numbers can contain letters (example: `76A01`); do not validate them as numeric-only.
- Live scoring records the points actually earned by each player in each game. Scorekeepers do not identify foul types or enter why a game ended; the app must not add foul-classification prompts or fields for this scoring distinction.
- Race to Points and Race to Games are distinct rulebook match/set formats, not merely alternate labels for per-game point entry. The current app is Race-to-Points: players accumulate recorded game points toward their rating (or the shared NR target). It does not track a games-won target or calculate the Race-to-Games margin. Do not claim Race to Games is supported unless an applicable IBA event is identified and the required behavior is designed with the user.
- The regular weekly match structure is five individual player sets between two five-player teams. Round Robin is not currently known to be part of that weekly workflow; its special NR=75 treatment is documented but no Round Robin app mode is authorized.

## 3. Verified implementation and delivery history

This is the known baseline from merged PRs and prior user-confirmed SQL actions. The individual rule register below identifies what remains to verify.

| Work | Current evidence/status |
|---|---|
| PR #120 — Open scoring correction (6.1) | Merged. Core Open scoring correction is in main; complete Section 6 clause audit and full-format acceptance remain. |
| PR #121 — Section 6.6 forfeit scoring coverage | Merged. Adds/extends focused forfeit-point tests; not proof that all 6.5 timed team-forfeit operations are implemented. |
| PR #122 — Sections 6.4, 6.9, 6.10 | Merged. Individual-forfeit rating treatment, pending-makeup rating adjustment behavior, and unplayed-set behavior were implemented/tested. |
| PR #123 — official IBA team/MVP positions | Merged. Section 81 adds official position storage. |
| PR #124 — official IBA snapshots as standings source | Merged. Official imported standings snapshots remain the standings source of truth. |
| PR #125 — cumulative played/won from IBA roster reports | Merged. Parser captures the counters. |
| PR #126 — persist team-specific weekly Play/Win counters | Merged. Section 82 SQL was user-applied; schema existence was verified. Population/currentness must be rechecked when eligibility workflows are validated. |
| PR #127 — Rule 5.5 team tie-break audit | Merged. Audit/reconciliation support; official published ranking is not overwritten. |
| PR #128 — Division MVP Rule 5.5 tie-break audit | Merged. Audit/reconciliation support; official published ranking is not overwritten. |
| PR #129 — Section 6.7 and pending-makeup correction | Merged. CI passed on final PR head and merge commit. Includes simultaneous-finish logic and pending-makeup rating treatment. One code-path verification item remains in the Section 6.7 register below. |
| PR #130 — initial master audit plan | Merged. Established this document. |
| PR #131 — continuity and full audit register | Merged. Documentation-only master-plan expansion is now on `main`. |
| PR #137 — Section 6.8 team-rating test coverage | Merged (`be5a1f3`). Adds tests for Advanced NR=50 versus established ratings, Open below/above 325, individual-forfeit over-limit penalty with receiver bonus, and exact-325 no-adjustment boundary. PR-head CI run 42941877619 passed tests, production build, and SQL-access guard. Vercel status on merge commit is success. Test coverage expanded; full five-set/makeup/manual acceptance remains open. |
| PR #138 — full-match forfeit zero team points | Merged (`166c8b0`). Explicit full-match-forfeit designation is persisted from the existing whole-match action; the forfeiting team receives exactly zero points even if over 325. Individual set forfeits retain Section 6.4 over-limit penalty behavior, including lone-shooter remaining sets. Symmetric tests distinguish the two cases. PR-head CI run 42943922380 passed tests, production build, and SQL-access guard. Vercel status on merge commit is success. No SQL migration or new live-scoring prompts/timers/foul fields. |
| PR #140 — optional per-game innings on completed Scoresheet (Section 6.11) | Merged (`27e190c`). Game Detail has a compact Show innings / Hide innings toggle; hidden by default to preserve phone space, with total innings still visible. Per-game innings already existed in saved rack data; no live-scoring change, new input, schema migration, or saved-data format change. Regression coverage added for per-game innings mapping, player identifiers on forfeited sets, and archived team-number persistence. PR merge-commit status currently reports Vercel pending; visual phone/desktop acceptance remains open. |
| PR #142 — individual-forfeit trailing-set enforcement (Section 6.4) | Merged (`10bb0bda`). A set may be forfeited only when no later set has started or been completed. Once recorded, every later set is locked, including the simultaneously available Sets 1–2 path. Regression coverage covers later-started detection. No schema migration or change to rack scoring. |
| PR #145 — practice types/scoring methods (Sections 6.1–6.3 practice support) | Merged (`f36250efb555b6c362a14892188b9ed97cd5dc7e`). Adds the aligned Practice Skills & Drills / Practice vs. Opponent distinction, Race to Points / Race to Games / Best of X Games selection, persistence of practice type/method/completion, and restored Best of X behavior. Section 83 SQL was user-applied. No live league scoring change. |
| PR #147 — Section 6.7 simultaneous-finish correction | Merged (`bad182ebbea8d4c7b7130e9c1e9e67769b3bc109`). Removes obsolete `tiebreak` fallback; when both ratings are reached in the same game, the higher per-game score determines the set winner. Adds regression coverage where cumulative set scores tie but the final game has a clear winner. A tied individual-game score remains a defensive invalid-data case, not a valid game outcome. Live scoring continues to derive and persist `winnerSlot`; Scoresheet displays that saved winner. PR-head CI run 43449199121 passed; merge-commit Vercel status is success. No schema/UI redesign. |
| PR #155 — unified Section 5.7 playoff eligibility import | **Merged** (`1c8b13c7`). Extends the existing weekly `rost` import to detect the alternate playoff `Rate / Num / Elig / Name` PDF layout and import current ratings plus official E/T/A/S eligibility codes together, through both automatic sync and manual roster/PDF import. Uses the validated `Ratings current as of` date for the eligibility snapshot; invalid, missing, conflicting, or inconsistent dates leave eligibility unchanged and warn while allowing ratings/roster import. Preserves one `rost` history record and does not create Play/Win counter snapshots. Removes the separate manual eligibility importer; Season Management has a read-only searchable, team-grouped status page with ratings, codes, and unmatched rows. Only the latest dated division-wide snapshot is trusted; omitted, undated, unmatched, and unresolved players remain Unverified/non-blocking. Known ineligible codes block shooting, but an ineligible player may still be listed by their own team as the forfeiting player for rating-limit purposes. No SQL migration/schema change and no rack-scoring or score-entry math changes. PR-head GitHub Actions CI run #672 passed (access-control SQL guard, full test suite, production build); Vercel status on merge commit is success. Live Supabase population and acceptance against an actual IBA playoff PDF remain open. |\n| PR #159 — Section 4.5 division-season player-transfer approval | **Merged** (`d5e54460`). Adds a durable player-to-team assignment ledger by division, locks the assignment when the player actually participates in a rack, and blocks unapproved same-division reassignment even after an old roster row is removed. Receiving-team captains submit transfer requests; League Managers can accept or decline in the Transfers inbox. Approval updates the assignment, roster, and linked profile-team membership transactionally. Weekly imports and direct roster writes are protected by database triggers; multi-team participation across different divisions/seasons remains supported. Provisional roster assignments may be corrected before play. The 75% team vote and Gladiator Match exception were intentionally not implemented. Section 84 SQL was confirmed applied by the user. PR-head CI run #688 passed the SQL-access guard, full tests, and production build; merge-commit Vercel status is success. Live workflow acceptance remains open because the active project had no completed-match records at the pre-merge read-only check. |
| PR #162 — Section 8.1 authoritative roster reconciliation | **Merged** (`6933594b`). Implements authoritative official-IBA roster reconciliation for complete, unambiguous divisions; preserves historical roster/team membership while reconciling current `rosters`; uses the shared reconciliation path for manual and automatic imports; fails closed on incomplete/ambiguous/unmatched report data and unapproved played-player transfers; enforces the Week 6 captain cutoff, restricted-period six-player limit, final-four/postseason manual freezes, and the structural eight-player maximum while retaining League Manager judgment for survival/exception cases. Adds the Section 85 roster-history ledger/RPC and related regression/security coverage. Section 85 SQL was user-confirmed applied before merge, including explicit authenticated access for the new public history table. PR-head CI runs #726 and #728 passed; the merge commit is `6933594b29670c81bad3bcf09aa9b141897188e6`. Vercel preview remained blocked by the existing deployment-rate limit, which is not a code/merge failure. Remaining acceptance: perform a real roster import and verify current roster reconciliation, retained history, warnings, and live Supabase population. |
| PR #179 — restore weekly counter snapshots in active roster imports | **Merged** (`a5b97f66`). Passes the pasted report text into the active roster-import callback and restores season, report-week(s), printed-on date, content hash, and source metadata before bulk import. Preserves cross-division roster display, ambiguity resolution, and unmatched-team reconciliation. Merge-commit `heartbeat` and `test-and-build` checks passed. This restores counter snapshot metadata plumbing; it does not establish live roster-import acceptance. |
| PR #184 — restore season setup and standalone playoff eligibility workflows | **Merged** (`85c9a908`). Restores the active-season Import Teams prompt when all divisions have zero teams and a standalone official playoff-eligibility importer that writes only a dated eligibility snapshot. The integrated roster-import path and eligibility status view remain unchanged. No schema migration. Merge-commit test-and-build passed. Live import acceptance with an actual IBA report remains open. |
| PR #185 — harden season import navigation and eligibility parser coverage | **Merged** (`6c99a818`). Prevents a failed team-count lookup from appearing as zero teams, refreshes counts when season data changes, synchronizes the manual-import screen with the season query, and adds parser regression coverage for player/team extraction, flattened multi-team rows, effective dates, and invalid/conflicting dates. No schema migration. Merge-commit test-and-build passed. |
| PR #149 — captain pending-makeup visibility and Sections 6.9–6.10 audit | **Merged** (`506a1175`). Adds pending-makeup visibility on Home and Leagues for every team the profile captains, including captain-only team assignments independent of active player membership. Extends team-overview aggregation to include captain-assigned teams. Adds regression tests for multi-team captain aggregation, captain-only team visibility, and excluding non-pending/non-captained matches. Adds explicit set dispositions to both regular live summaries and historical Scoresheet: played sets show scores; forfeits are final and labeled **FORFEIT** (with receiving/forfeiting player context); finalized incomplete sets are **UNPLAYED**; unfinished sets on a pending makeup are **AWAITING MAKEUP**. Historical team totals exclude unfinished sets from per-set rating rollups while preserving the stored match calculation. No database migration or change to live scoring calculations/forfeit rules. The audit confirms pending makeup records are excluded from official standings until finalized; resumed makeups preserve completed sets and reset unfinished sets for current-roster/current-rating selection; finalized makeups clear pending status and recalculate rating adjustments; unplayed-set calculations award points-to-date, suppress positive rating bonuses, and retain over-limit penalties. Makeup date and League Office notice date remain paper/manual by current decision. PR-head CI run 43469265215 (run 602) passed; Vercel preview was Ready; production deployment for merge commit `506a1175` is Ready. Supabase RLS inspection confirms authenticated read access for teams, schedules, divisions, and completed matches; live role acceptance with a captain who is not an active player remains open. Interactive historical Scoresheet acceptance against a saved completed match remains open because the active project has no completed match record available. |
### PR #151 — Section 2.7 live timeout allowances
Merged. Adds per-player/per-set timeout allowance calculation by format/rating, used/remaining display during live scoring, NR handling, per-set reset, and an over-limit confirmation rather than a hard block. Masters has no timeout controls. No subjective coaching workflow was added.

### PR #152 — Section 2.7 multi-timeout support and final audit reconciliation
Merged. Extends the Section 2.7 implementation so formats/ratings allowing two timeouts can record two distinct timeouts in one rack while preserving the familiar `Player TO` toggle and showing `2nd TO` only when a second timeout is actually allowed. Legacy boolean timeout markers remain readable; historical Scoresheet displays `TO` or `2 TO`. Focused regression coverage and the final Section 2.7 master-plan reconciliation are included. Masters and one-timeout tiers do not show a second control.

### Database / SQL baseline

- Active Supabase project: `iba-pool-league`, ref `mijhllycghzdryfvfgzv`. Never use the inactive project named `pool-league`.
- Sections 76–82 were previously confirmed applied by the user. Section 76 validation previously returned true for the cutoff function, captain permission, new-player function, trigger function, enabled roster cutoff trigger, and add/remove RPC enforcement.
- Section 81 official standings position columns and Section 82 team-specific weekly counters were previously confirmed present.
- Prior read-only audit found `league_news`, `iba_report_import_history`, `iba_player_weekly_counters`, `player_playoff_eligibility`, `standings_adjustments`, and `mvp_adjustments` with RLS enabled. At that time, `player_playoff_eligibility` and `iba_player_weekly_counters` had no rows. Recheck live rows before asserting imports are populated.
- Section 61 league news, Sections 77–80, and Sections 81–82 are historical infrastructure. They are not themselves proof of rulebook compliance.
- A schema/table existing is not proof that its import, UI, policy, RPC, data population, or user-facing warning works.

| PR #206 — Section 8.4 schedule monitor | Merged (`6a0dc962`). Adds recurring server-side monitoring of all active-season divisions across formats/days during Weeks 1–5, GET-only IBA retrieval, snapshots/change candidates, and no automatic live schedule writes. Section 89 SQL applied. |
| PR #207 — Section 8.4 manager review | Merged (`c3f834b1`). Adds manager review/approve/reject/note for meaningful schedule changes. Section 90 SQL applied. |
| PR #208 — Section 8.4 approved schedule application | Merged (`99b781ae`). Applies only manager-approved schedule snapshots transactionally with stale-snapshot protection and before/after history. Section 91 SQL applied. |
| PR #209 — Section 8.4 TBA-to-BYE conversion | Merged (`e0a76065`). Adds manager-approved post-Week-5 TBA-to-BYE conversion and audit record. Section 92 SQL applied; live schema/RPC permission checks passed. |
| PRs #210–#213 — Section 8.5 makeup deadline | Merged. Adds manager-recorded no-agreement/team-responsibility outcomes and enforces the seven-day cutoff; PR #213 corrects the boundary so exactly seven days is allowed. Section 93 SQL applied; live function/date-boundary/permission checks passed. |
| PR #214 — rulebook audit documentation reconciliation | Merged; docs-only reconciliation before Sections 8.6–8.8 implementation. |
| PR #215 — Section 8.6 weather emergency | Merged. Section 94 creates manager-only weather-emergency declarations and marks real regular-season team-v-team matches on that date makeup-required without rewriting completed records. SQL applied. Holiday 21-day process remains manual/out of scope. |
| PR #216 — Section 8.7 dropout resolution framework | Merged. Section 95 adds manager-only preview and auditable recording of selected remedies/affected matches and schedule weeks. SQL applied. It does not yet automatically apply all possible standings/schedule remedies. |
| PR #217 — Section 8.8 replacement resolution | Merged. Section 96 adds manager-only replacement resolution linked to an applied dropout resolution, with an auditable inherited-standings snapshot and makeup entitlement. SQL applied. |
| PR #218 — official standings inheritance | Merged. Replacement inheritance uses the latest imported official IBA standings snapshot, not locally recomputed standings. |
| PR #219 — IBA schedule import history | Merged. Section 97 stores before/after schedule-import snapshots for entitlement comparison. SQL applied. |
| PR #220 — replacement BYE entitlement | Merged. Section 98 compares before/after IBA schedule snapshots to identify actual post-dropout BYE weeks; eligible weeks are capped at three. SQL applied. |
| PR #221 — replacement schedule application | Merged. Section 99 applies replacement team to future regular-season schedule pairings, preserves completed match history, and prevents a replacement team from being double-booked in a week. SQL applied. |
| PR #223 — replacement-team makeup scheduling | Merged. Section 100 captures eligible BYE/opponent detail, creates up to three future normal schedule fixtures subject to the Section 8.5 cutoff, tracks scheduled/completed state, and preserves manager-created fixtures across later IBA imports. PR-head CI passed 37 test files / 306 tests and Vite build. |
| PR #225 — Section 100 SQL correction | Merged (`56ba8f27`). Repairs the trigger-function syntax and removes the duplicated SQL tail. User confirmed corrected Section 100 SQL applied; live tables, functions, trigger, RLS, and execute permissions verified. |

## 4. Master rule-by-rule register
The register covers every numbered clause in the supplied rulebook. "Not audited" is an intentional visible status, not a claim that the rule is unimportant. The next phase converts these entries into exact requirement/code/data/acceptance audits and then closes them.

### Section 1 — General Rules

| Clause | Rule area | Current status / next action |
|---|---|---|
| 1.1 | Playing table / start time / home advantage | Not audited. Determine which parts are enforced by schedule/venue workflow and which remain team responsibilities. |
| 1.2 | Who puts up first / coin flip / alternating order | Partial evidence: Live Entry has coin-flip and put-up sequencing. Audit exact alternating sequence, edge cases, and whether the UI clearly supports it. |
| 1.3 | Lag / first break / winner breaks next | Not audited. Likely referee/player process; decide whether any scorekeeping field is required. |
| 1.4 | Fouls and ball-in-hand penalties | Not audited. Broadly referee/opponent adjudication; identify only the digital recording/penalty behaviors the rulebook requires. |
| 1.5 | Cue ball in hand | Not audited; manual play rule unless a required scoring record is identified. |
| 1.6 | Pocket patch (Open format) | Not audited. Open-only rule; likely player process, no app workflow assumed. |
| 1.7 | Safety notification | Partial: safety counts are entered in Live Entry. Whether the app needs any separate notification/acknowledgement is not audited. |
| 1.8 | Frozen cue ball | Not audited; likely manual/referee rule. |
| 1.9 | Accidentally moved balls | Not audited; likely manual/referee rule. |
| 1.10 | Accidentally pocketed ball | Not audited; likely manual/referee rule. |
| 1.11 | Hanging ball | Not audited; likely manual/referee rule. |
| 1.12 | Jumped ball | Not audited; likely manual/referee rule. |
| 1.13 | Jump shots | Not audited; likely manual/referee rule. |
| 1.14 | Masse shots | Not audited; likely manual/referee rule. |
| 1.15 | Stalemated game | Not audited; determine if a re-rack/result entry is needed. |
| 1.16 | Accidentally shooting wrong group | Not audited; likely manual/referee rule. |
| 1.17 | Cue ball out of kitchen | Not audited; likely manual/referee rule. |
| 1.18 | Legal cue ball | Not audited; likely manual/referee rule. |
| 1.19 | Jawed balls | Not audited; likely manual/referee rule. |
| 1.20 | Interference with stroke | Not audited; likely manual/referee rule. |
| 1.21 | Final position of balls | Not audited; likely manual/referee rule. |
| 1.22 | Required warnings | Not audited. Cross-reference Section 2 coaching and Section 3 conduct; determine whether any warnings/penalties must be logged for League Office review. |

### Section 2 — Coaching

| Clause | Rule area | Current status / next action |
|---|---|---|
| 2.1 | Definition of coaching | Not audited. Define the app's role; likely incident/referee process rather than live shot adjudication. |
| 2.2 | Player chooses own coach at start of set | Gap. Live Entry has no coach selection field or persisted coach identity. |
| 2.3 | Changing coach only for two-table conflict exception | Gap. No coach assignment/change workflow identified. |
| 2.4 | Coach roster membership, conduct, position, no touching balls | Not audited; mostly manual enforcement. Determine whether incident record is needed. |
| 2.5 | When coaching is in effect | Not audited; manual enforcement. |
| 2.6 | Coaching period start/end and one-minute guidance | Gap. No period timer, duration, or warning/penalty workflow identified. Apply the settled one-minute user decision consistently with the rulebook's occasional-vs-habitual wording. |
| 2.7 | Timeout reasons, allowance, opponent acknowledgement, over-limit warning/foul | **Implemented — verification open.** Open/Advanced Live Entry now shows per-player/per-set allowance and used count, and can record multiple coaching periods for the same player within one rack. Masters has no timeout controls. Legacy boolean timeout markers remain readable. Over-limit entry is confirmed rather than hard-blocked. Subjective timeout reason, acknowledgement, coach selection, duration, warning history, violations, and BIH consequences remain out of scope. |
| 2.8 | Coaching violations | Gap. No structured violation/penalty record identified. |
| 2.9 | Sportsmanship in coaching | Not audited; connect to Section 3 incident handling. |

### Section 3 — Sportsmanship

| Clause | Rule area | Current status / next action |
|---|---|---|
| 3.1 | Good sportsmanship / honest answers / roster disclosure | Not audited; likely manual. Check if captain roster changes need a record/notice. |
| 3.2 | Poor sportsmanship examples, sharking, slow play, verbal/physical abuse | Not audited; likely League Office incident process. |
| 3.3 | Penalties (warning through expulsion, rating/points/captain role/postseason) | Decision needed. Ask which parts need app support versus manager-maintained records. |
| 3.4 | Right of appeal / neutral committee | Decision needed; likely manual governance. |
| 3.5 | Bad behavior of opponent / protest documentation | Decision needed. Scoresheet's League Office message area is paper today; determine whether a digital incident/protest record is wanted. |
| 3.6 | Tournament sportsmanship violations | Manual/TD rules are the likely path; verify tournament rules sheet and record-keeping expectations. |

### Section 4 — League Structure

| Clause | Rule area | Current status / next action |
|---|---|---|
| 4.1 | Divisions (4–16 teams, day/time, geography, special divisions) | Partial: seasons/divisions/schedules are represented. Audit minimum/maximum team count, special-division exceptions, and schedule constraints. |
| 4.2 | Teams (1–8 roster members; 2–6 play per match) | Partial: team rosters and five-set lineup workflow exist. Audit 1–8 roster boundaries and match participation exceptions. |
| 4.3 | Captain duties | Partial: captain identity, team management, roster, and schedule tools exist. Audit contact/communication, roster responsibility, and manager escalation duties. |
| 4.4 | Coach role | Gap with Section 2: no selected coach data path identified. |
| 4.5 | Player membership, amateur/age, identity, multiple teams/divisions, one set per match | **Implemented — verification open** for division-season exclusivity: PR #159 and user-applied Section 84 SQL establish one durable team assignment per player/division/season; after a player participates in a rack, a same-division move requires a receiving-team captain request and League Manager approval. Provisional assignments may be corrected before play; cross-division and cross-season memberships remain allowed. Proof-of-identity, amateur/pro status, and age/venue restrictions remain manual. The ordinary one-set-per-match guard exists in Live Entry and remains for targeted acceptance review; the Gladiator Match exception is intentionally not implemented. Section 5.8 tournament event/time-slot conflicts remain a manual captain/TD process. |

### Section 5 — Regular and Post-Season Play

| Clause | Rule area | Current status / next action |
|---|---|---|
| 5.1 | Regular-season standings determine seeding; championship/consolation brackets | Partial/import-led: official IBA standings are authoritative (PRs #123/#124). Audit bracket qualification, consolation cross-division brackets/byes, and trophy eligibility. |
| 5.2 | Division playoff pairings and home advantage | Not audited end-to-end. Verify playoff schedule generation, seed pairing, and home-field assignment. |
| 5.3 | Seasonal Championship/Consolation qualification | Not audited end-to-end. Verify first-place automatic qualification and division champion/consolation champion routes. |
| 5.4 | Seasonal tournament seeding/byes | Not audited. Audit seeding categories and bye assignment. |
| 5.5 — Team | Head-to-head points, sets won, points lost, record vs immediately lower team | PR #127 merged; audit helper exists. Official standings position remains authoritative. Verify exact tie-data completeness and display only; do not replace official position. |
| 5.5 — Division MVP | Head-to-head points, opponent average rating difference of 5, single-set playoff | PR #128 merged; audit helper exists. Official IBA MVP position remains authoritative. Verify exact tie-data completeness and display only; no independent ranking override. |
| 5.5 — Gladiator match | Postseason sudden-death exception allowing already-played player | **Implemented in PR #282 (merged; merge commit `9a4b0c8d`).** Live scoring offers the next unplayed, unassigned set as a marked Gladiator set only for a postseason match with tied current team points, after at least one completed non-forfeit set and before five sets are complete. Both teams independently confirm that no additional player is present to accept a forfeit; each team's scorer confirms their side, while managers may administer both. Each side selects a previously played, playoff-eligible player. The Gladiator set uses ordinary rack scoring. Team points remain primary; if they are tied before five sets, the Gladiator set winner resolves sudden death. If five sets are completed, the normal three-of-five dead-heat rule applies. Any later sets remain unplayed, and if a scheduled set remains unplayed, existing Section 6.10 logic suppresses positive rating bonuses. Ordinary one-set-per-player enforcement remains unchanged outside this marked set. Live acceptance remains open. |
| 5.5 — Dead heat | Regular-season tie stands; postseason tie resolved by three of five set wins | **Implemented in PR #281 (merged; merge commit `c5e79391`).** Live archive uses team points as the primary result, preserves regular-season ties, and applies the three-of-five fallback only after all five sets are complete. A Gladiator set follows the same scoring and result rules. Live acceptance remains open. |
| 5.6 | Division MVP formula, forfeit win 125 without 200 set-win bonus, top-15 invitations | PR #279 applies the fixed 125-point forfeit credit and validates imported rows without changing official IBA positions. Annual MVP invitation audit in PR #280 derives each division's top 15 from its latest complete official report, consolidates by registered player number, and assigns a player qualifying in multiple formats to the highest format (Masters > Advanced > Open). Missing reports, invalid report snapshots, and unlinked player identities remain explicit manager-review issues; no invitation is guessed or written as a final entry. |
| 5.7 | Postseason eligibility, times with team, scores history, membership, 50% new-player exception, forfeit credit | PR #155 implements the agreed official-code path: the regular `rost` PDF parser detects the alternate playoff `Rate / Num / Elig / Name` layout and imports ratings + eligibility together without inventing weekly Play/Win counters. Automatic and manual imports share the parser/storage path; no separate eligibility importer remains. The read-only status page is searchable and team-grouped with current ratings, codes, and unmatched entries. Only the latest dated division-wide snapshot can gate selection; omitted, undated, and unmatched players are Unverified/non-blocking. Ineligible players cannot shoot but may be listed by their own team as the forfeiting player for rating-limit purposes. CI/test/build passed; real-PDF and live Supabase acceptance remain open. Section 82 counters are supporting data only, not a substitute for official eligibility.
| 5.8 | Multi-team tournament eligibility, self-match restriction, first/second/third set, delayed set, TD decision, anti-stalling | **Audited — Manual process — agreed; no app changes needed.** Preserve existing multi-team memberships and official eligibility data. Captains and the Tournament Director handle the two-team/two-event limit, same-match self-play restriction and first/second/third-set exception (including any joint-captain waiver), overlapping-event commitments, delayed-set timing/placement, no-withdrawal-after-matchup, forfeits when a delayed player remains unavailable, and stalling warnings/penalties. Use existing forfeit functionality to record a resulting forfeit. Do not add tournament conflict tracking, delayed-set queues, new lineup restrictions, or live-scoring changes. |
| 5.9 | Team Rating Certification, potential/automatic disqualification, appeal | **Manual process — agreed.** League Office handles certification sheets, postseason rating comparisons, any unsigned-sheet rating adjustment, potential-DQ investigation and neutral appeal, and automatic-DQ determinations outside the app. Existing player rating history and completed-match snapshots remain supporting evidence only; no certification tracking, baseline snapshot, threshold calculator, rating adjustment, investigation/appeal workflow, or DQ logic will be built. |
| 5.10 | Sudden-death match end, postseason forfeit points, tournament referee exceptions, game formats, stopwatch, TD rules sheet, coaching/sportsmanship | Partial/manual. Forfeit point code exists. Tournament-only referee/stopwatch/TD authority and 8/9/10-ball tournament scoring are not a live app workflow; decide what needs recording and what remains manual. App's current match scoring is 8-ball. |
| 5.11 | Regional Team Championship eligibility, Fall roster, common players, seasons, ranking points, points/set average tiebreak | Partial implementation in PRs #389, #391–#401. Remaining: Seasonal Championship placement import/persistence, live data acceptance, and full source refresh verification. |
| 5.12 | Regional Singles eligibility, membership, Fall roster, scores, matches/seasons, flight seeding | Gap. No complete eligibility ledger/seeding workflow identified. |
| 5.13 | Tournament Directors / referee / appeals | Manual process candidate. Confirm whether TD assignment/contact and decisions need app records. |
| 5.14 | Tournament practice prohibition and escalating penalties | Gap/manual decision. No tournament practice-warning/penalty tracking identified. |

### Section 6 — Scoring Rules

| Clause | Rule area | Current status / next action |
|---|---|---|
| 6.1 | Winning shooter points by format | **Implemented — code/test coverage; live acceptance deferred.** Open = points scored + 100; Advanced = points scored + 100 + margin; Masters = 100 + margin. PR #120 corrected Open scoring. Per-game entry records actual points earned; no foul type/reason is collected. No known scoring build gap remains; full live acceptance is deferred and does not block subsequent build work. |
| 6.2 | Losing shooter points by format | **Implemented — code/test coverage; live acceptance deferred.** Open/Advanced = points scored; Masters = 0. Per-game entry records actual points earned without classifying why the game ended. No known scoring build gap remains; full live acceptance is deferred and does not block subsequent build work. |
| 6.3 | Margin of victory; Race to Points / Race to Games; NR exception | **Regular weekly Race-to-Points scoring implemented; NR exception covered in code/tests.** Race to Points margin = (opponent's rating/eligible NR target − opponent's points scored) × 3. The established-player-versus-NR exception uses the NR target (45 Open / 50 Advanced-Masters), not the established player's rating. Race to Games has a distinct margin formula based on the games-to-win target and games won; it is not part of the regular weekly five-set team-match workflow confirmed by the user, and live league scoring does not implement it. Practice vs. Opponent does support Race to Games and Best of X through PR #145. **No live league Race-to-Games build is authorized or queued** unless an applicable IBA competition is identified and its workflow is aligned. Round Robin NR=75 remains outside regular-weekly scope unless the user confirms a Round Robin event. Live acceptance is deferred and does not block subsequent build work. |
| 6.4 | Individual forfeit player selection, rating totals, no bonus to forfeiting team, last-set ordering | Implemented — verification open. PR #122 provides the core path; PR #142 adds enforcement that a forfeit is permitted only when no later set has started or completed, including the simultaneously available Sets 1–2 case, and locks all later sets once an individual forfeit is recorded. Automated lifecycle coverage passed on PR #142 CI run 43436353559. Remaining acceptance is live/manual Scoresheet/history verification; no live completed matches currently exist in the active Supabase project. |
| 6.5 | Team match timed forfeits at 15/30/45 minutes; emergency 15-minute allowance; no-show/lone shooter options | Manual process — agreed for 15/30/45-minute and emergency timing; the app records resulting forfeits rather than enforcing a clock. **Full-team-match forfeit is distinct from individual set forfeits:** the explicit whole-match action is marked in saved state so the forfeiting team receives exactly 0 points under 6.5, even if its ratings exceed 325. Individual set forfeits (including a lone shooter's remaining sets) retain the Section 6.4 rating-penalty treatment. Focused implementation/tests cover the distinction. Remaining acceptance is live/manual Scoresheet/history verification; no live completed matches currently exist in the active Supabase project. |
| 6.6 | Forfeit point values, regular vs postseason | Implemented — verification open. The supplied rulebook explicitly confirms Regular Season: Open 125, Advanced 150, Masters 100; Playoff/Tournament: Open 100 + player rating, Advanced 250, Masters 200. PR #121 added focused format/tier tests, and the same lookup is used by live and administrative make-up forfeit paths. Remaining acceptance is live/manual persistence verification; no live completed matches currently exist in the active Supabase project. |
| 6.7 | Game completion, same-game simultaneous rating finish, last-game winner | **Verified at code/test level.** When both players reach their ratings in the same game, the higher score in that game determines the set winner; cumulative set totals may be tied and do not change this rule. PR #147 removed the obsolete `tiebreak` fallback and added regression coverage for tied cumulative totals with a clear final-game winner. Live Entry derives and saves `winnerSlot`; Scoresheet displays that saved result. No scorekeeper prompt, extra winner field, or UI redesign is needed. A tied individual-game score is invalid under 8-ball scoring and remains a defensive malformed-data case. Live completed-match/Scoresheet/standings persistence acceptance remains open because the active Supabase project has no completed match record available for interactive verification. CI run 43449199121 passed; merge-commit Vercel status is success. |
| 6.8 | Team match totals and 325 rating limit; NR rating values | **Verified in code and automated coverage; live persistence acceptance remains unavailable.** Open/Advanced team totals below 325 receive the difference as a bonus; totals above 325 incur 5× the excess as a penalty; Masters receives no team rating adjustment. An NR player contributes the fixed team-total value (45 Open / 50 Advanced-Masters), while an established player paired against an NR player races to the same fixed target for that set but retains the established player's actual rating for the team-rating total. The same distinction is covered by `computeMatchPoints` and `ratingForTeamTotal`. Individual-forfeit player ratings are included when the set is complete; an individual-forfeit team can lose its positive bonus but still pays an over-limit penalty. A full-team-match forfeit under Section 6.5 explicitly overrides the forfeiting team's team-rating adjustment so its team total is exactly zero, including above 325 (PR #138); this is not equivalent to five individual set forfeits. Section 6.9 suspends adjustments while makeup is pending; Section 6.10 suppresses positive bonuses when a set remains unplayed while retaining over-limit penalties. Automated coverage includes five-set NR/established combinations, Open below/above 325, exact-325 boundary, individual-forfeit penalty/receiver bonus, makeup pending/finalized behavior, unplayed-set behavior, and Masters exclusion. The remaining acceptance limitation is live completed-match/Scoresheet/standings persistence because the active Supabase project has not supplied a completed match record for interactive verification. Round Robin NR=75 remains outside regular-weekly scope unless the user confirms a Round Robin event.
| 6.9 | Make-up agreement/date; suspend bonus/penalty; ratings at time played | **Core code lifecycle verified; live persistence acceptance remains open.** Pending makeup is explicitly marked and suppresses both positive bonus and over-limit penalty. Resuming preserves completed sets and their recorded player/rating snapshots; unfinished sets are cleared and repopulated from current rosters/ratings. Re-archiving a resumed match clears pending status and recalculates adjustments. Pending status is excluded from official standings until finalized. The app records the makeup reason/confirmation and pending status. Makeup date and League Office notice date are not digitally captured; keep paper/manual unless user chooses otherwise. Audit deadline/notice rules under 8.5 separately. || 6.10 | Unplayed sets when neither team has enough players; each gets points to date; no rating bonus | **Scoring and standings treatment verified in code/tests; scoresheet disposition display is implemented in PR #149.** Completed-set points to date are retained; positive rating bonuses are suppressed when a set remains unplayed; an over-limit penalty remains applicable. Pending makeups are excluded from official standings until finalized, while finalized matches with unplayed sets contribute their stored points/sets. Both regular live scoresheet summaries and historical Scoresheet explicitly distinguish **FORFEIT** (final result) from **UNPLAYED** (no result recorded); pending makeup sets display **AWAITING MAKEUP** and are not mislabeled as final. Historical team rating rollups exclude unplayed/pending sets. PR #149 also adds captain visibility for pending makeups. Live persistence acceptance remains open because the active Supabase project has no completed match record for interactive verification. |
| 6.11 | Independent team scorekeeping; required player/set fields; table size, League Office messages, signatures | Implemented — acceptance verification open. PR #132 is merged. Team numbers are copied into new live-match state and displayed on the completed Scoresheet; player numbers and ratings are displayed there as well. Per-game points, safeties, cumulative totals, winner bonus, and player totals are represented. Per-game innings are available through a compact, opt-in Show innings / Hide innings control on Game Detail (PR #140); the default remains hidden to preserve the mobile layout, and total innings remains visible. Regression coverage checks per-game innings data, forfeit player identifiers, and archived team-number persistence. No new live-scoring fields, database migration, or change to saved match data is required. Older archived matches without a stored team number show unavailable rather than guessing. Table size and League Office messages remain paper-back-of-sheet fields. Both captains' signatures remain paper/manual by user decision; digital confirmations are not signatures. Remaining work is mobile/desktop visual acceptance and the full field-by-field acceptance pass. |

### Section 7 — Rating System

| Clause | Rule area | Current status / next action |
|---|---|---|
| 7.1 | TruSpot player ratings / rating percentage | Import-only for official ratings; do not recreate TruSpot. Verify current rating import, historical rating snapshots on each played set, and rating percentage/match scoring behavior. |
| 7.2 | Team rating limit | Implemented in scoring: 325 limit, positive difference bonus and 5x over-limit penalty for Open/Advanced. Cross-check against Section 6.8; no duplicate implementation. |

### Section 8 — Miscellaneous Rules

| Clause | Rule area | Current status / next action |
|---|---|---|
| 8.1 | Roster windows: Weeks 1–5; survival-only through four weeks before end; max six; final four weeks closed; no postseason changes; extreme manager exception | **Implemented for the agreed scope** in PR #162. Section 85 SQL was user-confirmed applied. Official IBA imports reconcile complete, unambiguous divisions as the source of truth; removed members retain match/rating/account/team-history records; Section 4.5 played-player transfer approval remains enforced. Manual changes are captain-allowed through Week 5, manager-only from Week 6, capped at six during the restricted middle period, and frozen in the final four weeks/postseason. Imports above six in the restricted middle period are retained and flagged for manager review. Survival/exception judgment remains with the League Manager. Real roster-import/history acceptance is deferred validation, not an active build item; do not repeat the SQL or queue another implementation pass. |
| 8.2 | Home team's table choice; one/two-table demand at one hour; no delay/harassment | **Manual process — agreed.** The rule governs on-site match conduct: home team chooses the table at multi-table locations (subject to poorly maintained equipment), teams may agree to one or more tables, either team may demand one table until one hour after scheduled start, then may demand two tables if a second is available, and refusal/delay/harassment can risk forfeiture. The app does not need to adjudicate table choice, enforce the one-hour clock, or create a match approval workflow. Table size is explicitly not an issue under 8.2. The separate practice workflow now captures the table size used for practice sessions as a user-requested practice-data field; this does not alter league match scoring or the 8.2 manual disposition. |
| 8.3 | Illegal substitution / false identity / match points and postseason disqualification | **Implemented for the agreed scope.** Existing trusted player-number identity linking remains the preventative control. The manager-only post-match decision path records the League Management outcome: accept the recorded result or apply the rulebook's five-set forfeit. Investigation, proof-of-identity, suspension/expulsion, captain discipline, and postseason/prize consequences remain manual League Management processes. Real-world acceptance is deferred validation, not an active build item. |
| 8.4 | Schedule publication, odd-team BYE, first five weeks provisional, rotating byes, incomplete-cycle average points | Implemented. PRs #206–#208 monitor all divisions across formats/days during Weeks 1–5, create manager review items for meaningful IBA changes, and apply only manager-approved schedule changes with before/after history and stale-snapshot protection. PR #209 adds manager-approved post-Week-5 TBA-to-BYE conversion with an audit record. Sections 89–92 SQL were user-confirmed applied; live Section 92 schema/RPC permissions were verified. Official IBA standings imports remain authoritative for BYE points; the app does not independently calculate incomplete-cycle averages. |
| 8.5 | Make-up scheduling responsibility, 7-day cutoff, 5-day League Office notice, failure-to-agree consequences, suspend during regular play | Implemented for the user-approved app scope by PRs #210–#213. The seven-day cutoff is enforced, with exactly seven days allowed; managers can record no agreement by deadline (neither team receives points) or record which team was responsible (opponent receives the forfeit). Section 93 SQL is applied and live function/date-boundary/permission checks passed. Five-day office notice, reasonable-effort judgments, fees, and suspension timing remain manual/not automated by agreement. |
| 8.6 | Official weather emergency and holiday reschedule rights/notice | **Implemented for the agreed scope.** PR #215 / Section 94 provides a manager/League Office league-wide weather-emergency declaration that records season/date/note/actor/time and makes affected regular-season matches makeup-required without rewriting completed records. Captain self-declaration was excluded. The holiday/21-day notice workflow was explicitly excluded from app scope and remains manual/out of scope. No further 8.6 build is queued. |
| 8.7 | Dropped team standings remedies | **Implemented — audit-record-only app disposition.** PR #216 / Section 95 records the manager's selected remedy, affected matches/weeks, and decision context. The app does not create a parallel standings-adjustment layer or rewrite completed-match history. Official IBA standings remain authoritative. The working assumption that management's adjustment appears in the next regular IBA standings report is operational and remains unverified; it is not an open app implementation item.
| 8.8 | Replacement team inherits points and up to three makeups | Implemented; live scenario acceptance deferred until a real replacement is appropriate. PRs #217–#225 create manager-only replacement resolution linked to an applied dropout resolution; inherit the dropout team's latest imported official IBA standings snapshot; compare before/after schedule imports to identify actual post-dropout BYE weeks and preserve opponent/orientation; apply the replacement to future regular-season schedule pairings without rewriting completed history; and schedule up to three eligible makeup fixtures on future dates subject to the Section 8.5 cutoff. Makeups use normal schedule pairings/scoring/history and are preserved across later IBA imports. Sections 96–100 SQL were user-confirmed applied; Section 100 tables, functions, trigger, RLS, and execute permissions were verified live. No production makeup fixture was created solely for testing because that would mutate live schedule data. |
| 8.9 | No smoke breaks during a set | **Audited — Manual process — agreed.** Smoke breaks are not allowed during a set. Players/referees handle compliance; the app will not add a timer, pause, foul, penalty, incident field, or acknowledgment because the rule does not define those workflows. No app or SQL change required. |
| 8.10 | Rack templates allowed if both players have option | **Audited — Manual process — agreed.** Rack templates are permitted during a match when both players have the option to use one; neither player is required to use it. Players handle the mutual option at the table. No equipment field, checkbox, acknowledgment, manager approval, or SQL change required. |
| 8.11 | Personal balls allowed if regulation and both agree | **Audited — Manual process — agreed.** A personal ball set may be used only when it meets regulation standards and both players agree. Players remain responsible for compliance and agreement; the rule defines no inspection authority or reporting workflow. No equipment field, checkbox, acknowledgment, manager approval, or SQL change required. |

### Section 9 — Financial Rules

| Clause | Rule area | Current status / next action |
|---|---|---|
| 9.1 | $20 annual membership; $10 qualifying Fall-to-Winter renewal | Decision needed: determine whether app should track dues/payment eligibility or whether League Office/payment records remain external. |
| 9.2 | Other sanction fees | Decision needed; likely external/manual unless user requests fee ledger. |
| 9.3 | Team responsibility; hold prize money for arrears/returned checks | Decision needed; determine whether app needs account balances/prize holds or manager-only notes. |
| 9.4 | Unpaid roster players through Week 5; team assumes fees thereafter | Gap/decision needed. Related to 8.1 roster window; decide if membership-paid status is tracked in app. |
| 9.5 | $30 refundable team deposit / forfeiture conditions | Decision needed; likely manager finance ledger. |
| 9.6 | $40 weekly fees; both teams pay despite forfeits; bye and tournament exceptions | Decision needed; determine whether fees are tracked in app or remain external. |
| 9.7 | Split game cost / special pocketed-ball retrieval situations | Manual process candidate. |
| 9.8 | Check payee, returned-check amount + $20 within 30 days, team liability | Decision needed; likely external accounting process. |
| 9.9 | Dropout team full-season fees if roster not withdrawn 7 days before season; captain/member liability | Decision needed; align with Section 8.7; likely League Office finance process. |

## 5. Priority audit/implementation queue — the order we will follow

This order closes scoring, forfeits, eligibility, and scorekeeping before moving to less central rulebook areas. Within each phase, finish the audit, list every gap, implement focused PRs, apply any SQL, verify, then mark closed here. Do not jump ahead merely because a later feature is easier.

### Phase 0 — Establish the baseline and keep this tracker authoritative
1. Merge PR #131 after reviewing the expanded plan.
2. At the start of each work block, refresh main SHA, open PRs, latest CI, and relevant live Supabase facts.
3. Update this plan in the same PR as each material audit decision/status change, or a focused docs PR if implementation is separate.

### Phase 1 — Complete scoring, forfeits, coaching time-outs, and scorekeeping (Sections 6.1–6.11, then 2.7)
1. Complete the 6.11 acceptance check: verify player number and team number persistence/display on completed Scoresheet, plus existing ratings, safeties, points/game, innings/game, totals, winner bonus, and player totals. Per-game innings are an opt-in compact row (hidden by default) so mobile Game Detail remains uncluttered; total innings remains visible (PR #140 merged). Confirm the toggle and table fit on phone and desktop. No live-scoring identifier UI is required. Table size, League Office messages, and captain signatures remain paper/manual by settled decision.
2. **Section 6.4–6.6 implementation is merged (PR #135), with the Section 6.5 whole-match scoring distinction completed in PR #138.** The app supports explicit full-match forfeits before play, individual trailing forfeits after play begins, receiving/forfeiting player attribution and unused/present-player restrictions, started → makeup → later-forfeit lifecycle handling, the applicable makeup/forfeit deadline, and Section 6.6 point values. The app intentionally does **not** automate the rulebook's 15/30/45-minute clock or emergency allowance; those remain Manual process — agreed. Single-scorer match entry is also accounted for in makeup confirmation: an unavailable/non-participating side does not deadlock the workflow, while the available scorer explicitly reviews/acknowledges the makeup submission. Remaining verification is limited to focused Phase 1 acceptance checks, including live Scoresheet persistence. The Section 6.6 source-table values are now confirmed directly from the supplied rulebook; the active Supabase project currently has no completed matches to exercise against live data.
3. **Sections 6.1–6.3 are complete at the implementation/code-test audit level for the regular weekly Race-to-Points workflow.** Open/Advanced/Masters winning and losing formulas, the points-based margin, and the established-player-versus-NR target exception are implemented and covered by automated tests. PR #120 corrected Open scoring; PR #145 added the separate Practice Skills & Drills / Practice vs. Opponent modes, including Race to Points, Race to Games, and Best of X Games for opponent practice. Do not reopen these clauses as build work. Live league Race-to-Games is not implemented, but no applicable IBA competition has been identified and the user has not authorized that scope; revisit only if such an event is confirmed. Round Robin remains deferred. Live acceptance is explicitly deferred by the user and must not block the build queue. Do not add foul-type/reason data to live scoring.
4. **Section 6.8 is verified at the code/test level.** The team-rating calculation, NR handling, established-vs-NR distinction, 325 boundary, 5× over-limit penalty, individual/full-match forfeit distinction, pending/resumed makeup treatment, unplayed-set handling, and Masters exclusion are covered by the current implementation/tests. Live completed-match/Scoresheet/standings persistence remains an acceptance limitation because there is no completed match record available for interactive verification. Round Robin NR=75 is not implemented and remains out of regular-weekly scope unless a Round Robin event is confirmed.
5. **Section 6.7 is verified at code/test level** by PR #147. The last game's higher per-game score automatically determines the winner when both ratings are reached, even when cumulative set totals are tied. No winner-selection prompt or extra winner field. Live persistence acceptance remains limited by the absence of a completed match record in the active Supabase project.
6. **Sections 6.9/6.10 core calculation and lifecycle audit is complete at code/test level.** PR #149 adds captain visibility for pending makeups across all captain-assigned teams on Home and Leagues. Remaining: complete live persistence and role acceptance when a completed match and captain test account are available; retain paper/manual makeup-date and League Office notice handling unless the user requests digitization.
7. **Section 2.7's agreed minimal scoring support is complete (PRs #151–#152).** Per-player/per-set allowance, NR tier, used/remaining count, and multiple-timeout recording within a single rack are implemented. Do not build subjective coaching workflow fields unless a later audit decision explicitly requires them. Masters remains zero.
8. Focused automated tests and CI remain the implementation evidence. The user has deferred end-to-end/live acceptance in favor of build work. Keep those acceptance items visible as deferred follow-up, but do not make them a prerequisite for starting or delivering later build items. Only mark the phase Verified after acceptance is eventually completed.

**Phase 1 acceptance gate:** A match can be scored correctly in all three formats; regular and postseason forfeits produce exact rulebook points; team-match timing/forfeit exceptions are accounted for; all required scoresheet fields are available through the app or the explicitly retained paper process; no simultaneous-finish winner prompt exists; makeup/unplayed-set points and rating adjustments are correct; timeout allowances and penalties are enforced.

### Phase 2 — Postseason eligibility and multi-team/certification (Sections 5.7–5.9, related 4.5)
1. PR #155 is merged. Next validate the shared `rost` parser against an actual playoff-format PDF: week/as-of date, player-number linking, rating preservation, no Play/Win counter writes, one `rost` import-history record, duplicate handling, and roster attachment. Automated parser tests and PR-head CI/build pass; source-PDF and live Supabase acceptance remain open.
2. The implementation now shows missing/unmatched/stale eligibility as **Unverified** with a warning in the searchable status page and playoff lineup/forfeit surfaces. Only the latest dated division-wide snapshot is trusted; missing data does not block selection. Known official ineligible codes block shooting, while an ineligible player remains listable by their own team as the forfeiting player. Confirm these behaviors against a real imported playoff report when one is available.
3. Preserve the official IBA E/T/A/S code as the sole eligibility authority. The app displays the imported code and its established meaning; it does not recalculate times-with-team, score thresholds, membership-application status, new-player exceptions, or special forfeit credit. Do not add a competing eligibility calculator.
4. **Section 5.8 is audited and closed as Manual process — agreed.** No app changes: captains and the Tournament Director handle tournament event/time-slot limits, same-match player restrictions and exceptions, delayed sets, no-withdrawal-after-matchup, resulting forfeits, and stalling warnings/penalties. Existing forfeit functionality is sufficient to record a forfeit.
5. **Section 5.9 is audited and closed as Manual process — agreed.** The League Office handles signed certification-sheet return, the rulebook's unsigned-sheet rating adjustment, beginning/end postseason rating comparisons, +15 individual/+40 team potential-disqualification review and neutral appeal, and +20 individual/+60 team automatic disqualification outside the app. Existing rating history and completed-match records are supporting evidence only. No app tracking, baseline snapshot, rating adjustment, threshold calculator, investigation/appeal workflow, or disqualification logic will be added.
6. **Section 4.5 division-season membership is implemented** by PR #159 and the user-confirmed Section 84 SQL application. The ordinary one-set-per-match restriction is present in Live Entry and remains for targeted acceptance review; proof-of-identity, amateur/pro status, and age/venue rules remain manual. The Section 5.8 tournament two-team/two-event limit remains assigned to the manual captain/TD process.
7. Verify live data population and freshness for `player_playoff_eligibility` and Section 82 counters; no rows means no eligibility data can be claimed as loaded.

**Phase 2 acceptance gate:** Official import is the only eligibility authority; unknown data is visibly Unverified; known ineligible players cannot be selected to shoot but may be listed as the forfeiting player when the rulebook permits; Section 5.8 tournament conflicts are documented as a manual captain/TD process; Section 5.9 certification and disqualification requirements are documented as the manual League Office process; no app workflow is required.

### Phase 3 — Roster, schedule, makeup, and match administration (Sections 4.1–4.3, 8.1–8.11)
1. Complete Section 8.1 acceptance: PR #162 is merged and Section 85 SQL is confirmed applied. Code/schema checks are confirmed, but live acceptance is currently blocked: on 2026-11-16 the active project had 0 rosters, 0 player_team_roster_history, 0 rost import-history rows, and 0 completed/live matches. Verify a real roster import, current-roster reconciliation, retained roster history, warnings/fail-closed safeguards, and live Supabase population after an actual IBA roster report is imported. Survival/exception decisions remain League Manager judgment; do not add a separate captain request workflow.
2. Complete Section 8.3 live acceptance of the manager decision path on an appropriate completed match. Implementation is otherwise code/rule validated.
3. Section 8.2 remains a manual disposition. Sections 8.4–8.5 are implemented (PRs #206–#213); retain operational acceptance for real season transitions, actual schedule changes, BYE cycles, and makeup outcomes. Do not recalculate official IBA BYE/standings points locally.
4. Section 8.6 weather-emergency workflow is implemented (PR #215); holiday rescheduling and 21-day notice remain manual/out of scope unless the user later requests them.
5. **Section 8.7 source-of-truth audit — app disposition aligned, IBA timing assumption unverified.** No app-side standings adjustment layer will be built. Section 95 remains the auditable manager decision record. The working assumption is that the next regular IBA weekly standings import reflects the management adjustment, but IBA's timing/behavior has not been independently confirmed. Do not alter completed-match history or double-apply a remedy to an official import; revisit if the next report does not reflect the adjustment.
6. Section 8.8 replacement resolution and makeup scheduling are implemented (PRs #217–#225; Sections 96–100 SQL applied and Section 100 live-verified). Real-world scenario acceptance will occur when a genuine dropout/replacement exists; do not fabricate a live fixture for testing.
7. Finish remaining Section 8.1/8.3 live acceptance when real roster/match data is available, and reconcile team/division limits and captain responsibilities in Sections 4.1–4.3.
8. **Sections 8.9–8.11 are audited and closed as Manual process — agreed.** Smoke breaks are prohibited during a set; rack templates are allowed when both players have the option; personal balls are allowed only when regulation-compliant and both agree. Players/referees handle these at the table. No app fields, acknowledgments, timers, penalties, manager workflow, or SQL changes are required.

**Phase 3 acceptance gate:** Captains/managers cannot make prohibited roster changes; permitted exceptions are manager-controlled; schedule monitoring/review/application and post-Week-5 TBA-to-BYE conversion are manager-controlled; Section 8.5 cutoff and selected deadline outcomes are enforced; weather emergencies create the agreed makeup-required records; replacement teams inherit official standings and receive only actual eligible BYE makeups (maximum three). Remaining: real Section 8.1/8.3 acceptance and real-world Section 8.8 replacement scenario acceptance. Section 8.7 is an audit-record-only app disposition; the working assumption is that management's remedy will be reflected in the next regular official IBA standings import, but this has not been independently confirmed with IBA. Sections 8.9–8.11 are closed as Manual process — agreed.

### Phase 4 — Standings, playoffs, MVP, and regional/tournament administration (Sections 5.1–5.6, 5.10–5.14, 5.11–5.12)
1. Verify regular standings, playoff seeding, division brackets, consolation cross-division brackets, seasonal tournament qualification, seeding, and byes.
2. Verify official standings/MVP imports and positions; retain the completed 5.5 tie-break audit support without overriding IBA's published positions.
3. Finish Section 5.6 formula/forfeit-win handling and top-15 invitation eligibility audit.
4. Audit sudden-death match completion, postseason forfeit scoring, TD-specific scoring/shot calls/stopwatch, tournament rules sheet, and practice penalties.
5. Decide whether to build regional team ranking/prize eligibility and regional singles eligibility/flight seeding. Preserve the user's season-reset override for regional ranking.
6. Decide which TD decisions, appeals, and tournament incidents are stored in the app versus kept in official paper/League Office records.

**Phase 4 acceptance gate:** Official standings and MVP positions remain authoritative; all qualification/seeding calculations are reproducible and testable; tournament-only exceptions are either supported or documented as manual with an accountable role.

### Phase 5 — Coaching, general play, and sportsmanship (remaining Sections 1–3, 4.4)
1. Audit Sections 1.1–1.22 clause by clause. Classify each as app support, referee/player process, or manual; only build digital behavior when it improves required scoring, warning, or evidence capture.
2. Complete coaching rules 2.1–2.9 not already closed in Phase 1, including selected coach restrictions and coaching-violation handling.
3. Review sportsmanship 3.1–3.6 and ask the user for decisions on incident logs, evidence, penalties, and appeals. Preserve League Office/neutral committee authority.
4. Close the Section 4.4 coach role and its relationship to roster membership.

**Phase 5 acceptance gate:** Every general-play/coaching/sportsmanship clause has an explicit app/import/manual disposition; any required warning or incident data is captured without trying to automate subjective referee/management judgment.
### Phase 6 — Financial rules (Section 9)
1. Review each fee/dues/deposit/returned-check/prize-hold requirement with the user.
2. Decide which financial facts, if any, should be tracked in the app versus external accounting/League Office records.
3. Implement only the agreed scope with role protection and auditable history.

**Phase 6 acceptance gate:** Each financial clause has an explicit owner and record location; no fee or payment workflow is assumed or built without user approval.

### Final completion gate — whole rulebook
- Every clause in Sections 1–9 has a final status of Verified, Import-only, or Manual process — agreed (or a clearly documented exception/decision).
- No clause remains Not audited, Gap, Partial, Deferred, or Decision needed.
- Every implementation has tests and a merged PR; every required SQL migration is confirmed applied; live data/import checks are recorded; manual responsibilities are documented.
- The user receives a final rulebook-to-app coverage report with remaining operational limitations, not just a list of merged PRs.

## 6. Data-entry and import inventory

| Rule area | Required information / source | Current position and remaining work |
|---|---|---|
| Match setup / 1.1–1.3 | Scheduled time, home/away, table selection, coin flip, lag/break order, put-up sequence | Schedule and coin-flip/put-up code exist; audit the remaining rule fields and whether table/lag are manual. |
| Scoring / 6.1–6.8 | Format, player identity/number, rating, per-game points, innings, safeties, set winner, ratings used, forfeit status/points | Core live state and scoring exist; Section 6.8 calculation/test verification is complete. Live completed-match/Scoresheet persistence remains pending because no completed match record is currently available; Section 6.11 identifier display/persistence audit remains the separate verification item. |
| Coaching / 2.1–2.9 | Coach identity, roster membership, time-out reason, count, duration, acknowledgement, warnings, violations, BIH penalty | Agreed minimal timeout support is implemented for allowance/counting, including multiple periods in one rack; subjective coaching workflow remains manual/out of scope pending later clause decisions. |
| Forfeits / 6.4–6.6 | Forfeiting side, both listed players, player present/unused status, match start time, forfeit points, makeup deadline, trailing-set lifecycle | Individual and full-match forfeits, player attribution, trailing-set enforcement, makeup/deferred-set lifecycle, deadline handling, and solo-scoring makeup confirmation are implemented; 15/30/45-minute and emergency timing remains manual by agreement. |
| Makeup / 6.9–6.10 and 8.5 | Agreement, reason, date, office notice date, sets completed/unplayed, ratings at play time | Pending/resume/confirm flow exists; deadline and office-notice capture remain open or paper/manual by decision. |
| Eligibility / 5.7 | Official code, player number, report week/date, membership application status, team history, calculated-score evidence, special forfeit credit | PR #155 unifies playoff roster ratings + official eligibility through the existing `rost` import (automatic and manual), removes the separate manual eligibility importer, and keeps Season Setup status read-only. The latest dated division-wide snapshot alone can gate lineup selection; omitted, undated, and unmatched players are Unverified and non-blocking. Status page includes searchable team-grouped roster, current ratings, codes, and unmatched report entries. Merged in PR #155 (`1c8b13c7`); PR-head CI passed and Vercel status on the merge commit is success. Remaining acceptance: import an actual IBA playoff PDF and verify live Supabase population, matching, and snapshot freshness. |
| Multi-team / 4.5, 5.8 | Active team memberships, division/season, event/time slot, set order, delayed set, TD ruling | Section 4.5 division-season exclusivity and approval workflow are implemented by PR #159; Section 84 SQL was confirmed applied. Receiving-team captain request and League Manager accept/decline govern post-play same-division transfers; provisional corrections and cross-division/cross-season memberships remain allowed. Live acceptance remains open. Section 5.8 event/time-slot conflicts, set-order exceptions, delayed sets, TD rulings, and stalling enforcement remain manual for captains/Tournament Director; existing forfeit entry records any resulting forfeit. |
| Certification / 5.9 | Certification sheet, baseline/end ratings, team total, unsigned-sheet adjustment, investigation, appeal | Entirely manual League Office process by user decision. Existing player rating history and completed-match snapshots are supporting evidence only; no app tracking, calculation, adjustment, or DQ workflow. |
| Standings/MVP / 5.1–5.6 | Official positions, team points, sets, opponent totals, MVP points/wins/losses, tie-break evidence | Official positions and audit helpers exist; finish data completeness/edge-case audit. |
| Regional / 5.11–5.12 | Seasonal rosters, common players, match counts, ranking points, points/set average, singles score/match/season thresholds, flight rating | No complete ledger/workflow identified; user decision required. |
| Roster / 8.1 | Effective week/date, add/drop, roster size, survival eligibility, manager exception, postseason freeze, retained team history | PR #162 merged: complete official roster reconciliation and history ledger; manual Week 6/final-four/postseason guards; Section 4.5 transfer lock preserved. Section 85 SQL confirmed applied. Verify a real live import/history scenario. Survival/exception determination remains League Manager responsibility. |
| Scheduling / 8.2, 8.4–8.6 | Table choice, one/two-table request time, schedule version, BYE cycle, makeup date, notice, weather declaration, holiday notice | 8.2 remains manual by agreement. 8.4 is implemented through PRs #206–#209 (monitor/review/application/TBA-to-BYE); 8.5 through PRs #210–#213 (seven-day cutoff and selected manager outcomes); 8.6 weather emergency through PR #215. Holiday rescheduling/21-day notice remain manual/out of scope. Practice table size remains separately stored in `practice_games.table_size_feet`. |
| Dropped/replacement teams / 8.7–8.8 | Manager adjustment decision, affected match history/points, replacement team, inherited points, makeup entitlement | Section 8.7 preview/audit framework exists (PR #216), but applying the chosen remedies remains open and must preserve official imported standings as the source of truth. Section 8.8 replacement resolution, official standings inheritance, future schedule application, and up-to-three eligible makeup scheduling are implemented by PRs #217–#225; Sections 96–100 SQL applied, Section 100 live-verified. Actual scenario acceptance awaits a real replacement. |
| Conduct / 1.22, 2, 3, 5.10, 5.13–5.14 | Warning, player/team, incident, time, referee/TD, penalty, evidence, appeal | No complete workflow identified; decide app vs League Office/manual. |
| Finance / 9.1–9.9 | Membership dues, renewal exception, sanction fees, team deposit, weekly fees, unpaid roster members, returned checks, prize holds | No app scope assumed; user decision needed. |
| Paper scorekeeping / 6.11 | Table size, League Office message, both captain signatures, independent team scoresheet | Retained on paper by user decision; digital confirmation is not a signature. |


### Latest Section 8.4–8.6 scheduling audit reconciliation (2026-11-19)
- **Section 8.4 — Scheduling & Byes:** Implemented through PRs #206–#209. The app now independently monitors active season/division schedules against IBA during Weeks 1–5, records meaningful schedule-change snapshots without silently modifying live schedules, routes changes to League Manager review, applies only approved snapshots transactionally with history, and supports the explicit post-Week-5 manager decision to convert qualifying IBA TBA entries to BYE. IBA schedule data is authoritative for the imported schedule and official weekly standings supply BYE points. Monitoring stops after the Week 5 cutoff; a new season becomes monitorable automatically when its active division schedule reaches the Week 1–5 window. Sections 89–92 SQL was user-confirmed applied. Live Section 92 verification confirmed the conversion RPC and manager-only read permissions.
- **Section 8.5 — Make-ups & Re-Scheduling Matches:** Implemented through PRs #210–#213. The app objectively enforces the seven-day deadline through the manager decision workflow, while League Management retains judgment over whether teams failed to agree or which team caused the deadline to pass. `no_agreement` records zero match points for both teams; `team_responsible` requires the manager to identify the responsible side and supplies the existing full-match-forfeit scoring state rather than guessing scores in SQL. The decision is audited with actor/time/note and the completed match is taken out of pending-makeup status. Section 93 SQL was user-confirmed applied after the final cutoff-boundary correction. Live verification confirmed the corrected date parser, exact seven-day cutoff allowance, security-definer manager-only execution, authenticated execution enabled, and anonymous execution denied. The five-day League Office notice and reasonable-effort requirements remain intentionally manual and are not automatically inferred.
- **Section 8.6 — Team Rights To Re-Schedule:** **Implemented for the agreed app scope through PR #215 / Section 94.** League Office/manager declares the league-wide weather emergency; affected regular-season matches become makeup-required without rewriting completed history. Teams do not self-declare. Holiday rescheduling and the 21-day notice workflow remain manual/out of scope by explicit decision. No further 8.6 implementation is queued.

## 7. Specific verification cautions

- **Section 6.6 source table:** the available extracted text of the supplied rulebook has a blank after the Section 6.6 heading, likely because the values are in a table/image. The current code/tests contain values listed above. Do not mark 6.6 fully verified until the original page/table is checked.
- **Section 6.7 winner inference:** Closed at code/test level by PR #147. `detectSetWinner` compares the two recorded point totals in the game where both targets are reached; cumulative set totals can tie without creating a tie in the final game. A tied single-game score is invalid under 8-ball scoring. Live Entry persists the derived `winnerSlot`, and the Scoresheet renders it. Interactive completed-match persistence remains part of the later Phase 1 acceptance pass.
- **Sections 6.9–6.10 scoresheet dispositions:** Pending/resumed/finalized makeup and points-to-date calculations are covered in code/tests. Official standings exclude pending makeups and include finalized matches with unplayed sets. Per the user's aligned decision, both regular live scoresheet summaries and historical Scoresheet must show every set's disposition: **FORFEIT** is a final result, **UNPLAYED** is not a final forfeit, and pending makeup sets are **AWAITING MAKEUP**. Never infer a forfeit from missing scores. PR #149 is merged (`506a1175`) and adds this display plus regression coverage. Live interactive acceptance remains open.
- **Section 5.7 import:** PR #155 implements playoff eligibility through the weekly roster (`rost`) PDF path with ratings. The alternate `Rate / Num / Elig / Name` layout is parsed separately from regular `Play / Win` rows; the PDF's validated `Ratings current as of` date keys the eligibility snapshot. Automatic and manual imports share the parser and storage path; no separate manual eligibility importer or competing calculator is used. The latest dated division-wide snapshot alone is trusted, with omitted/undated/unmatched players remaining Unverified. Searchable team-grouped status page and non-blocking lineup/forfeit warnings are implemented. PR-head CI run #672 passed the access-control SQL guard, full test suite, and production build; Vercel status on merge commit `1c8b13c7` is success. No SQL migration was required. Live table population and real-PDF acceptance remain unverified because the prior read-only check found no eligibility rows.
- **Section 6.11 identifiers:** PR #132 is merged. Player and team numbers are now carried into the completed Scoresheet path. Do not add identifier controls to live scoring. Verify the merged behavior in the Phase 1 acceptance pass.
- **Section 6.4–6.6 forfeits:** PR #135 is merged, with PR #142 adding the final trailing-set lifecycle correction. The implementation covers the agreed full-match and individual trailing-forfeit lifecycle, including the Sets 1–2 simultaneous-start edge case, makeup deadline handling, Section 6.6 scoring, and solo-scorer makeup confirmation. The 15/30/45-minute team-forfeit clock and emergency allowance remain intentionally manual; do not add automatic timers unless the user later chooses that behavior. The supplied rulebook's Section 6.6 table confirms 125/150/100 regular-season and 100+rating/250/200 playoff-tournament values. Automated lifecycle/forfeit scoring coverage is passing; live persistence acceptance remains open because the active Supabase project currently has no completed matches.
- **Single-scorer workflow:** When one team is marked unavailable/not participating in-app, workflows that normally require both sides to confirm must use the existing solo-scoring pattern: the available scorer explicitly reviews and acknowledges the result rather than waiting indefinitely for an unavailable captain. This applies to makeup confirmation and should be preserved for future similar workflows.
- **Section 2.7:** Open/Advanced timeout controls now record a per-player/per-set count and can capture multiple coaching periods in one rack; Masters has no timeout controls. Legacy boolean timeout markers remain readable. The app confirms when an entry exceeds the remaining allowance rather than hard-blocking it, preserving the rulebook's acknowledged/no-warning exception. Subjective coaching details remain outside the agreed implementation scope.
- **Section 8.1:** PR #162 is merged and Section 85 SQL is confirmed applied. Authoritative roster reconciliation, history retention, roster-window safeguards, and import fail-closed behavior are implemented. Closure still requires a real import/history acceptance scenario against live Supabase data.
- **Section 8.1 live acceptance refresh (2026-11-16):** Confirmed the active Supabase project is iba-pool-league (`mijhllycghzdryfvfgzv`, ACTIVE_HEALTHY), not the inactive pool-league project. Read-only schema checks confirm player_team_roster_history exists with RLS enabled, its authenticated-read policy exists, and the Section 85 functions (sync_imported_team_rosters, track_player_team_roster_history) and roster triggers (track_player_team_roster_history, enforce_roster_change_cutoff, enforce_player_division_team_assignment) exist. The live rosters, player_team_roster_history, and rost import-history counts are all zero; teams has 40 rows and players has 176 rows. No completed/live matches exist. Therefore the Section 85 schema and safeguards are present, but no actual import/history scenario can be accepted yet. Do not mark Section 8.1 Verified until a complete IBA roster report is imported and current roster, retained history, and fail-closed/warning behavior are inspected.

- **Section 84 live schema check (after user-confirmed application):** Read-only Supabase verification confirms `player_division_team_assignments` and `player_transfer_requests` exist, all three Section 84 participation/assignment triggers exist, and the three core RPC functions exist. At the time checked, `rosters`, `completed_matches`, and `live_match` each contained 0 rows, so the assignment ledger and transfer-request table correctly contained 0 rows; no real played-player transfer or roster-import scenario can yet be acceptance-tested. Section 82 `iba_player_weekly_counters` exists and currently contains 0 rows; `player_playoff_eligibility` exists and currently contains 0 rows. These are unpopulated-data states, not evidence of missing schema. Recheck after the first roster, weekly import, and playoff-format `rost` import; do not claim eligibility/counter data is loaded until rows and freshness are verified.
- **Section 5.5:** tie-break audit tools are not the authoritative standings/MVP result; imported IBA positions are.
- **CI:** a passing CI run verifies the tested commit, not interactive production behavior, SQL application, imported row population, or paper responsibilities.

## 8. CI, SQL, and closure checklist

For every implementation PR:
- [ ] PR is focused on the current phase and references the exact rule clauses.
- [ ] Acceptance criteria cover each rulebook requirement and relevant formats/roles/edge cases.
- [ ] Automated tests cover normal, boundary, missing-data, and regression scenarios.
- [ ] Latest PR-head required CI checks pass: tests, production build, Supabase SQL-access guard.
- [ ] Any SQL file is included in the PR; new public tables include RLS and least-privilege grants.
- [ ] User applies SQL manually and confirms; verify expected live schema/data read-only when appropriate.
- [ ] User reviews and merges; do not merge on the user's behalf.
- [ ] Merge commit CI is checked.
- [ ] Live workflow/role verification is performed where possible; limitations are stated.
- [ ] This master plan is updated with PR, SQL, test, data, and verification evidence.

## 9. Cross-chat continuation prompt

> Continue the IBA Pool League App rulebook audit and implementation using `docs/rulebook-audit/MASTER-PLAN.md` from current `main` as the single source of truth. This is an ongoing, complete rulebook-to-app effort; do not assume a particular phase or restart the audit from the beginning.
>
> **First reconcile the actual current state:** read the master plan from current `main`; inspect the latest main SHA, merged/open PRs and branches, relevant CI/build status, current app code/tests, the exact rulebook text for the next task, and the active Supabase project/data/schema/policies/functions when relevant. Do not rely on stale conversation summaries when current repository evidence is available.
>
> **Core operating process:** audit → discuss/alignment → build → test → review/merge → verify → update master plan → continue.
>
> 1. Identify the earliest unfinished item in the master plan's priority queue.
> 2. Audit that rulebook requirement against the current code, data model, imports, UI/workflow, tests, and manual responsibilities. Identify the exact gap(s), including edge cases and affected formats/roles.
> 3. **Before implementing anything that changes product behavior, stop at the review/alignment gate.** Explain:
>    - what the rulebook requires;
>    - what the app currently does;
>    - what is actually missing;
>    - what should remain manual/import-only/audit-only;
>    - the proposed implementation, including data, UI, workflow, validation, edge cases, and acceptance criteria.
>    Discuss this with me and incorporate my decisions. Do not create production code or an implementation PR until we are aligned on the proposed behavior.
> 4. Once aligned, implement the agreed solution in a focused PR. Do not create unnecessary branches, clone the repo, or bundle unrelated work.
> 5. Include tests as part of the implementation. Do not claim tests, builds, SQL application, live data, or production behavior passed unless actually verified.
> 6. If SQL is required, include the migration in the focused PR. New public Supabase tables must include explicit RLS and least-privilege Data API grants in the same migration. I will apply SQL manually; never claim it is applied until I confirm or a live read-only verification proves it.
> 7. Do not merge PRs on my behalf. After I merge, verify the merged main state and relevant CI, then update the master plan with the actual evidence.
> 8. Continue automatically to the next unfinished task after verification. Do not stop at phase boundaries or ask me whether to proceed when the next task is already defined by the master plan.
> 9. Preserve all settled decisions in the master plan. Do not reopen them unless new rulebook evidence, code evidence, or a genuine contradiction requires discussion.
> 10. If the correct disposition is **Manual process — agreed**, **Import-only**, or **Audit/reconciliation only**, do not build unnecessary app functionality merely to make the clause look implemented. Document the responsible person/process and acceptance evidence.
> 11. If a genuine unresolved business decision is required, present the rulebook requirement and concrete options, explain the consequences, and wait for my decision before implementation.
>
> **Completion goal:** Continue this process until the entire rulebook Sections 1–9 has been audited and every clause has a final disposition of Verified, Import-only, or Manual process — agreed (or a clearly documented exception/decision), with required implementation/data persistence/import behavior/manual responsibilities, SQL, tests, and verification completed. Do not declare the audit complete merely because the PR queue is empty.

### Practice data persistence normalization
- PR #164 is **merged**.
- Practice table size is a separate user-requested practice attribute, not a Section 8.2 league-match enforcement feature.
- The practice session model stores durable configuration in first-class `practice_games` columns: `my_target`, `opponent_target`, `target_games`, and `table_size_feet`.
- Existing `target_config` values are backfilled by the migration and then cleared to `{}` so there is no second source of truth.
- `game_log` remains JSONB for now because it represents the detailed game-level event history; it is a separate data-model audit item from configuration fields.
- The PR #164 SQL migration was **confirmed applied by the user**. Live schema/data acceptance and the separate `game_log` JSON normalization audit remain open.

### Section 8.3 implementation record
- Preventative identity control remains the existing trusted player-number linking from PR #113 / Sections 77–78.
- Added a manager-only post-match decision path for a confirmed Section 8.3 incident.
- The manager can record either **Accept recorded match result** or **Five-set forfeit**.
- Five-set forfeit reuses the existing whole-match-forfeit scoring model rather than creating a second scoring implementation.
- The decision is retained in `completed_matches.correction_history` and the match state.
- The app deliberately does **not** adjudicate identity, collect proof of identity, determine suspension/expulsion, discipline captains, or determine postseason/prize consequences; those remain manual League Management processes.
- Remaining acceptance: execute the workflow against suitable live completed-match data and verify historical Scoresheet/standings behavior.


### Practice game-result persistence (PR #165)
- User approved normalizing `game_log` and recording every individual result for 8-ball, 9-ball, 10-ball, and Ultimate Pool.
- `practice_games` remains the session parent/configuration/summary; `practice_game_results` stores one row per individual game/rack with sequence, optional 8-ball point totals, winner, and timestamp. `shot_events` remains the separate optional shot-level ledger.
- Result entry and undo use transactional database RPCs that lock the parent, mutate the result ledger, and update aggregate scores together. Resume reloads result rows and totals from Supabase; browser active-session storage is not the authoritative result ledger.
- 8-ball requires both nonnegative whole-number point totals; Race to Points adds points, while Race to Games/Best of X adds one win. Other game types record a winner-only rack result and add one to that player's score.
- SQL backfills legacy `game_log` arrays before dropping the JSONB column. Shot events remain linked to the parent session UUID.
- PR #165 implements the normalized result ledger, database-backed scoring/undo, active-session resume, and explicit active-session finalization that preserves recorded results. SQL application and live acceptance remain pending.

- Active-session browser storage is retained only as a setup/navigation draft and session UUID; submitted game/rack results and aggregate scores are deliberately stripped from that JSON snapshot and rehydrated from Supabase. Leaving Practice remains supported through the active-session bar. Explicitly ending the active session from that bar finalizes the database practice row without deleting recorded results.


### Official division standings/MVP snapshot consistency (PR #241 implemented)
- PR #239 already hardened playoff seeding to reject mixed report weeks, unresolved team mappings, incomplete expected team sets, and invalid published positions. The Team Standings and MVP Standings screens still read `*_adjustments_current`, which independently selects each team's/player's newest row and can therefore mix report weeks after a partial import.
- The implementation in the current focused PR reuses `computeFinalStandings` for Team Standings so the displayed official table is shown only after the same division-wide expected-team, report-week, mapping, and position checks used for playoff seeding pass. This is read-only; it does not generate brackets or write data.
- MVP standings now use `prepareOfficialMvpStandings` to require one report week and valid, unique, contiguous IBA-published positions before displaying the official ranking. It intentionally does **not** require every rostered player to appear: the MVP report is a distinct IBA-published ranked population, not a roster census.
- Official IBA positions and MVP ranking totals remain authoritative; app-entered match calculations remain separately labeled provisional comparisons. Import history and manual paste/import behavior are not changed in this PR.
- Query errors from the current-snapshot readers now throw rather than silently becoming an empty report, so a failed database read cannot be mistaken for a valid no-data state.
- No SQL/schema change is expected. Automated tests cover valid single-week MVP snapshots, mixed/missing weeks, missing/duplicate/gapped positions, and empty reports; existing playoff standings tests cover complete/incomplete expected team sets and report-week consistency.
- PR #241 is merged to main. The implementation closes the code gap described above; no live IBA partial-import scenario is claimed as tested. Live acceptance remains a separate deferred validation item.


### §5.11 Regional ranking-award pipeline — PR #396 implementation

- The ranking rules helper supports source-traceable regular-season placement awards and **3 points for each individual Division Championship playoff match win**.
- The source builder excludes Consolation bracket results, bye advancements, and winner IDs that are not one of the recorded match participants. Each playoff award points to its individual playoff match record.
- The read-only getRegionalRankingAwardPreview(calendarYear) adapter assembles awards only from inactive/completed seasons, validated division-wide official IBA standings, and recorded Championship playoff results. Active seasons are skipped so an interim weekly standings report cannot be treated as final.
- PR #395 is merged and provides the read-only source preview. PR #396 adds the persistence boundary: the preview must be ready and every completed-season division must validate before any write is attempted.
- The persistence RPC validates active-manager authorization, calendar year, inactive/completed source season, team/division/season relationships, official standings source identity and placement points, and each individual Championship playoff match winner. It rejects duplicate source records and unsupported award categories.
- The RPC validates the full payload before mutation, then atomically replaces only generated regular-season placement and Division Championship match-win rows for the requested calendar year. Repeating the same refresh is idempotent; changed official standings replace the prior regular-season placement rather than leaving stale awards. Seasonal Championship placement rows are preserved and remain deferred until authoritative final-placement data is available.
- Each playoff match win remains a separate 3-point ledger row keyed to its playoff match. The sets-played denominator is carried forward from official standings. Division identity is retained in award metadata because the ledger schema does not have a dedicated division_id column.
- No UI is included. Automated tests cover persistence-payload readiness, supported categories, source identity, and the 3-point playoff rule; the SQL migration adds database-side validation and manager-only RPC execution. Live source-data acceptance and user application of the migration remain pending.


### Historical IBA tournament catalogue / importer UX decision — 2026-12-01

PR #405 validates the public IBA tournament catalogue as a useful multi-year source for both historical backfill and importer/source-contract research. The catalogue currently exposes Active/Pending and Completed programs across multiple years, including Midwest Championship, Midwest Shootout, Seasonal, and older Midwest Regional Championship programs. This confirms that the reusable tournament foundation must support historical as well as current events.

**Agreed importer discovery workflow:**
- Admin selects **Active** or **Completed** tournaments.
- Admin selects the tournament program.
- Admin selects the specific event within that program.
- Admin clicks **Import Results**.
- The importer retrieves and refreshes only the selected event.
- The same selected event can be imported repeatedly as a refresh while current, or re-imported later as historical data.
- Active/Completed is a discovery filter, not a different import contract.
- Event identity must be based on the confirmed IBA source event identity, with tournament-program context retained.

Historical catalogue evidence also confirms that one program can contain Team Championships, Singles, MVP, Scotch Doubles, Hard Luck, and other separately listed events. The importer must therefore never infer the target Team Championship from the tournament name alone.

**Current evidence boundary:** The public catalogue validates the discovery/modeling requirement but does not establish the complete machine-readable network contract for historical and current/pending event states. The next technical gate is targeted network comparison of representative historical completed and current/pending Team Championship events. No SQL or UI implementation is claimed by this documentation step.

**Next work:** complete the targeted network-contract comparison, then implement the event-scoped importer foundation and persistence contract once the source-state differences are understood.


### IBA importer request-minimization requirement — 2026-12-01

The importer must minimize load on the IBA website. It should **not crawl, continuously poll, or repeatedly request broad tournament/event data**.

The agreed design principles are:
- use Active/Completed discovery only to narrow the tournament picker;
- after tournament selection, retrieve only the event list needed for that tournament;
- after event selection, import only the selected Team Championship and required child data;
- avoid duplicate requests within an import by reusing retrieved identifiers/data;
- make current-event refreshes explicit/user-triggered rather than continuously polling;
- use staged, bounded requests and only fetch optional surfaces when required;
- retain import state and use idempotent upserts so repeated imports do not create duplicate work/data;
- back off on rate limiting, timeouts, and temporary source failures rather than retrying aggressively;
- once source-state behavior is validated, limit active-event refreshes to mutable data where practical instead of reloading unchanged historical records.

This requirement applies to the importer architecture and will be part of the acceptance criteria for the implementation. The exact request sequence remains subject to the next network-contract validation against representative historical and current/pending Team Championship events.

**Next work:** perform the targeted network-contract comparison and document the minimum viable request set before production importer code is written.


### Targeted Team Championship request-contract comparison — PR #407 scope — 2026-12-01

The completed 2025 Midwest Championship Masters and Open captures establish a reusable **completed Team Championship** request baseline. The comparison records concrete event IDs, bracket/flight IDs, event-scoped roster/history requests, completed schedule fields, placement bands, and bye representation. It does **not** claim that current/pending or in-progress events use the same payloads.

**Completed-event baseline now documented:**
- Event identity is distinct from tournament-program identity.
- Flights/brackets are child structures of the selected Team Championship event.
- Completed schedule, bracket, team roster, and team match-history are separate event-scoped source surfaces.
- Match codes provide match identity within the event/bracket.
- Official placements are published as exact labels/ranges.
- Completed schedule rows can represent byes; a zero-duration advancing row must not become a played match-win award.
- Scheduled, In Progress, and Complete are separate schedule states and must remain separate in the importer contract.

**Remaining source gate:** capture one representative current/pending Team Championship network sequence. That capture is required to establish pre-completion identifiers, schedule-state payloads, mutable-vs-immutable surfaces, and the minimum safe refresh request set.

**Next work:** once the current/pending capture is available, define the reusable event-scoped source adapter/request plan and persistence contract. No production UI or SQL is authorized by this documentation step.


### IBA Team Championship importer — implementation status after PRs #408–#411

- PR #408 adds the event-scoped source request client and completed/active refresh-plan boundary.
- PR #409 adds the event, team-entry, and match persistence schema. The user confirmed applying its migration.
- PR #410 adds idempotent persistence for normalized completed-event data, including source-keyed event/entry/match upserts, resolved entry foreign keys, published placement labels, and bye flags.
- The next endpoint step is deliberately manager-only and completed-event-only. It retrieves the selected event details, explicitly selected bracket/flight responses, and one Complete schedule response in a bounded sequence. It does not crawl the IBA catalogue or request rosters/match histories that are not yet persisted.
- The endpoint separates source retrieval from normalized persistence: the app must normalize the returned source capture, then submit the matching capture and normalized entries/matches for persistence. The capture is retained with the event source payload for traceability.
- This endpoint does not claim that the HTML response parser, catalogue discovery, admin UI, or current/pending event import is complete. Those remain subsequent implementation/validation steps. No new SQL is required for the endpoint.


### IBA general tournament import expansion — 2026-12-01

The scope has expanded beyond Team Championships. The manager should be able to discover and import all IBA catalogue event types from 2024 onward, including Hard Luck, Consolation, MVP, Singles, Scotch Doubles, Round Robin, qualifiers, and other published formats. Pending/Scheduled/In Progress events should support partial snapshots and repeat refreshes; Complete events receive final results. Preserve existing Team Championship tables and Regional ranking integration.

See `docs/iba-general-tournament-import-audit.md` for the source coverage, generic data model, active-event semantics, UX, and staged acceptance criteria. This is an audit/documentation step only; no schema migration or SQL is authorized by this PR.


### Tournament-to-league identity and statistics integration

Imported IBA tournament results must ultimately link to verified app player accounts/profiles and app teams/seasons, then contribute to overall/My Stats and relevant team history. Use manager-confirmed, auditable mappings based on stable IBA IDs/team numbers where possible; names only propose candidates. Keep unmatched imports intact and unlinked. Preserve historical roster/season context, model Scotch Doubles as two participants, and prevent tournament results from changing league standings, handicaps, eligibility, or Regional ranking unless separately approved. See the identity-mapping and statistics section in `docs/iba-general-tournament-import-audit.md`.
