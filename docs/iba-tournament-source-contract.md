# IBA Tournament Source Contract — Network Discovery

**Status:** Network contract discovery complete for the completed 2025 Midwest Championship Masters Championship event.  
**Reviewed:** 2026-12-01  
**Source evidence:** User-supplied Chrome/Edge network capture from the public IBA event page.

## 1. Verified event under test

Event page:

https://www.ibapool.com/Event/Details/2025-masters-championship#stats

The captured page is the completed **2025 Midwest Championship — Masters Championship** event. The event-level source identity exposed by the page is:

- Event ID: `284!7329639`
- Event type: team
- Rules/division: Masters
- Format: double elimination
- Entries: 76
- Parent tournament: 2025 Midwest Championship

The readable event URL is therefore a useful locator/provenance value, but the captured event ID is the stronger source identity.

## 2. Verified bracket/flight identity

The event exposes separate bracket/flight records, including:

| Bracket | IBA ID |
|---|---|
| Flight 1 | `188!8105745` |
| Flight 2 | `188!8105765` |
| Flight 3 | `188!8105785` |
| Flight 4 | `188!8105805` |
| Flight 5 | `188!8105825` |
| Flight 6 | `188!8105845` |
| Flight 7 | `188!8105865` |
| Flight 8 | `188!8105885` |
| Finals | `188!8107254` |

Selecting a bracket generated a request carrying the event and bracket identity (for example, the captured request used `view=Brackets&bracketId=188!8105745`).

**Important model distinction:** these flights are internal children of one event. They must not be confused with separately listed IBA events such as Championship, Consolation, Hard Luck, or Scotch Doubles events.

## 3. Verified match/schedule data

The captured Schedule/Completed request returned match-level data including:

- bracket/flight
- IBA match code
- scheduled/started/ended times
- both teams
- score
- table(s)
- duration
- winner

Observed match codes include `A1`, `B1`, `AA1`, `AA2`, `BB1`, and `KK1`. The Finals therefore contain a structured match progression rather than only a rendered winner/loser summary.

The event page exposes separate Schedule states for **In Progress**, **Scheduled**, and **Complete**. These states must remain distinct in the eventual refresh model.

## 4. Verified official placement/results data

The Details/Results section publishes official team placement labels, including exact places and shared placement bands such as:

- 1st
- 2nd
- 3rd
- 4th
- 5th/6th
- 7th/8th
- 9th/12th
- 13th/16th
- 17th/24th
- 25th/32nd
- 33rd/48th

This confirms the earlier audit decision: **store the published placement label/range as authoritative source data. Do not force shared bands into a unique ordinal.**

The result rows also expose team identity and event context. The captured markup included `data-event="284!7329639"` and a separate `data-team="294!…"` identity.

## 5. Verified team roster and match-history linkage

Selecting a result/team caused requests using the team identity, including observed patterns equivalent to:

- `/Event/GetRoster?id=<IBA team ID>`
- `/Event/MatchHistory?id=<IBA event ID>&teamId=<IBA team ID>`

The captured MatchHistory response supplied the team's completed matches, opponents, scores, and durations.

This establishes a usable relationship:

`Event → Team Entry → Roster / Match History`

The team-entry ID is therefore distinct from the event ID and must not be synthesized from team name or team number.

## 6. Confirmed data model boundary

The network evidence is sufficient to move beyond the previous source-discovery blocker.

The reusable source model can now be based on:

`Tournament program → Event → Flight/Bracket → Match`

and, independently:

`Event → Entry/Team → Roster / Match History`

with:

`Event Entry → Official Placement`

The importer should retain the IBA source IDs at each level where confirmed, along with the canonical event URL as provenance.

## 7. Championship vs. Consolation / unrelated-event handling

The completed event is a distinct IBA **Masters Championship** event under the 2025 Midwest Championship program. The broader catalogue separately lists Championship, Consolation, Hard Luck, Singles, MVP, and Scotch Doubles events.

Therefore, the §5.11 ranking pipeline must select the authoritative **Team Championship event record** by structured event identity/name/program/format mapping. It must not infer Championship eligibility from a team's finishing position or from a flight name.

Consolation and Hard Luck events are separate event records and must not feed Regional Team Championship ranking awards.

## 8. Remaining validation before production importer

The source contract is sufficiently established for schema/importer design, but one validation pass should occur before production ingestion:

1. Capture one completed **Open Championship** event from the same Midwest Championship program.
2. Confirm its event ID, team-entry IDs, bracket IDs, schedule/match fields, and placement structure follow the same contract.
3. Confirm the importer can distinguish the Open event from Masters without relying solely on the readable URL slug.
4. Capture one completed seasonal Championship event if needed to validate that the same event/placement contract applies outside the Regional program.

This is a **validation gate for the implementation**, not a reason to return to generic source discovery.

## 9. Implementation guardrails

- Do not treat event slugs as immutable primary keys.
- Do not flatten internal flights into separate events.
- Do not treat match-summary W/L strings as substitutes for match records.
- Do not infer unique placement from a shared placement band.
- Do not import Consolation/Hard Luck/Singles/MVP/Scotch Doubles into the Team Championship ranking-award source.
- Preserve source IDs and raw/normalized provenance so a refresh can explain changes.
- Refresh must be non-destructive for completed historical matches and placements.
- Ambiguous or changed completed results should require manager review rather than silently rewriting history.

## 10. Disposition

**Source-discovery gate: passed for design/implementation.**

The next focused PR should implement the reusable source contract/data mapping and tests/fixtures around confirmed IBA identifiers. Production ingestion should remain read-only and should not introduce SQL/UI until the implementation design is reviewed and the Open Championship validation is complete.
