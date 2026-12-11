# Track-a-Rack implementation notes

## Foundation (stage 1)
- `track_a_rack_preferences`: persistent per-profile tracking defaults. Profile settings UI and profile-screen layout changes are intentionally deferred.
- `track_a_rack_racks`: durable rack records with context, optional opponent tracking, and a settings snapshot.
- `track_a_rack_pocketed_balls`: optional ball-level detail. Multiple balls can belong to one shot without multiplying shot attempts.
- Nullable structured fields on `shot_events` support intent, execution, distance, cut direction, foul subtype, turn result, carom, and winning-ball information.

Existing events remain in place and new fields are nullable. Existing scratch rows are normalized so scratch also counts as a foul while retaining the separate scratch flag. Runout and break-and-run provenance supports manual, automatic, or unknown values; later application logic must never overwrite an explicit manual result with inference.

## Deferred profile work
Later stages should expose Basic, Standard, Advanced, and Custom tracking settings, per-stat customization, and ball-identification preference in profile/settings UI. Session setup should initialize from those preferences and snapshot the effective settings per rack. Session overrides must not silently rewrite profile defaults.
