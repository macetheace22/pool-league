# IBA catalogue visibility and tournament data retention

## Required behavior
The IBA Events/Tournaments catalogue is the source of truth for which events are currently offered for import. It is not the source of truth for retention.

- A successful, complete catalogue scan updates `is_listed_on_iba`, `last_seen_in_catalog_at`, and `last_catalog_scan_id` for events found.
- An event absent from a successful, complete scan is marked unlisted and receives `removed_from_catalog_at`; its event, entries, participants, entry-participant links, matches, import history, and confirmed league identity links remain stored.
- A failed, timed-out, partial, or malformed scan must not mark any event unlisted.
- An event can reappear in a later scan; mark it listed again and clear `removed_from_catalog_at`.
- `is_manually_hidden` is a separate manager visibility preference and never deletes records.
- The current import picker shows currently listed events. A separate previously imported/history view can show retained events no longer listed.

## Import and refresh behavior
- Upsert source records using stable IBA IDs and preserve internal UUIDs and identity links.
- A partial active-event refresh must not delete matches/entries/participants omitted from a partial response.
- For complete snapshots, missing source records should be marked inactive/absent only after the response is validated as complete; do not hard-delete by default.
- Keep an append-only import record for every attempt, including warnings and partial status.

## Deletion
No automatic deletion. If a manager delete action is added later, it must be explicit, clearly warn that dependent event data will be removed, and require confirmation. Prefer archival/soft deletion for ordinary cleanup.

## Rosters and player identity
For team entries, fetch the IBA team roster from the team entry's source ID using the existing `/Event/GetRoster?id=<team entry ID>` source method. Store every roster member as a participant and connect them through `iba_tournament_entry_participants`. Keep source participant IDs and raw roster payload where available. Do not infer league-account matches from display names alone; use identifiers and manager confirmation. A roster snapshot must be retained even if the roster later changes.

Scotch Doubles uses two participant links on a Pair entry; Singles/MVP uses one participant link on a Player entry. Team rosters can contain multiple participant links.

## SQL
Apply `supabase/migrations/20261201170000_iba_catalogue_retention.sql` after merge.
