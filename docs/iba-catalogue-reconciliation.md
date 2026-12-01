# IBA catalogue reconciliation implementation

A manager scan now persists discovered IBA Events as records in `iba_tournament_events` and appends a scan record to `iba_tournament_catalog_scans`.

- Existing event UUIDs are retained through upsert on `(source_system, source_event_id)`.
- Discovery updates only catalogue metadata; it does not overwrite source payloads from imported event details, entries, matches, participants, or identity links.
- Events seen in the current scan are marked listed and have their removal timestamp cleared.
- Missing events are marked unlisted only when the Events page is detected as a complete single-page catalogue. If pagination is detected, the scan still refreshes visible events but does not mark any absent event unlisted.
- Failed/empty/duplicate scans do not reconcile removals.
- No tournament records are deleted.

The IBA team roster endpoint is available in the source client (`/Event/GetRoster?id=<team entry ID>`). Roster HTML must be captured and fixture-tested against the actual current response before enabling normalized participant writes; this PR intentionally does not guess roster DOM selectors. The next roster increment should store each roster snapshot and link roster people to entry participants, preserving unmatched people for later account reconciliation.
