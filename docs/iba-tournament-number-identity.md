# IBA tournament identity matching

Identity matching is based on the identifiers already used by the league app:

- IBA player number exactly equals `public.players.num` → automatically set `iba_tournament_participants.league_player_num`.
- IBA team number exactly equals `public.teams.team_num` → automatically set `iba_tournament_entries.league_team_id` only when exactly one league team has that number.
- Team numbers may repeat across divisions; ambiguous matches remain unlinked instead of being guessed.
- Names are display-only and never identity keys.
- Missing or not-yet-present numbers remain imported without a league link and can be resolved on a later import.
- No manager-confirmation workflow is used.

Team roster import will create participant records using the IBA player numbers, then connect them to the team's entry through `iba_tournament_entry_participants`. Scotch Doubles creates one pair entry with two participant links.
