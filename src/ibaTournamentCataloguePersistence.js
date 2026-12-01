const EVENT_TYPES = new Set(["Team Championship","Hard Luck","Consolation","MVP","Singles","Scotch Doubles","Round Robin","Qualifier","Other"]);
function clean(value) { return String(value ?? "").trim(); }
function state(value) {
  const normalized = clean(value).toLowerCase();
  if (normalized === "active" || normalized === "in progress") return "In Progress";
  if (normalized === "pending") return "Pending";
  if (normalized === "scheduled" || normalized === "upcoming") return "Scheduled";
  if (normalized === "completed" || normalized === "complete" || normalized === "closed") return "Complete";
  return "Unknown";
}

/**
 * Saves one successful catalogue scan without touching imported entries, matches,
 * participants, snapshots, or confirmed identity links.
 * Missing events are marked unlisted only when the caller has verified that the
 * fetched Events catalogue is complete (no pagination/partial response).
 */
export async function persistIbaTournamentCatalogueScan({
  client, events = [], capturedAt = new Date().toISOString(), complete = false,
  programsSeen = 0, sourceUrls = {},
} = {}) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  if (!Array.isArray(events) || events.length === 0) throw new Error("A non-empty, validated IBA event catalogue is required.");
  const seenIds = [...new Set(events.map(event => clean(event.eventId)).filter(Boolean))];
  if (seenIds.length !== events.length) throw new Error("The IBA event catalogue contains missing or duplicate event IDs.");
  const scanStarted = await client.from("iba_tournament_catalog_scans").insert({
    scan_state: "Started", started_at: capturedAt, programs_seen: programsSeen,
    events_seen: events.length, source_payload: { ...sourceUrls, catalogueComplete: complete },
  }).select("id").single();
  if (scanStarted.error) throw new Error(`Could not start IBA catalogue scan: ${scanStarted.error.message}`);
  const scanId = scanStarted.data.id;
  let added = 0, updated = 0;
  try {
    for (const event of events) {
      const eventType = EVENT_TYPES.has(event.eventType) ? event.eventType : "Other";
      const row = {
        source_system: "IBA",
        source_event_id: clean(event.eventId),
        source_program_name: clean(event.programName) || null,
        program_year: Number.isInteger(event.programYear) ? event.programYear : null,
        event_name: clean(event.eventName) || "Unnamed IBA event",
        event_type: eventType,
        event_format: clean(event.format) || "Other",
        event_state: state(event.state),
        event_url: clean(event.sourceUrl) || null,
        is_listed_on_iba: true,
        last_seen_in_catalog_at: capturedAt,
        removed_from_catalog_at: null,
        last_catalog_scan_id: scanId,
      };
      const existing = await client.from("iba_tournament_events")
        .select("id").eq("source_system","IBA").eq("source_event_id",row.source_event_id).maybeSingle();
      if (existing.error) throw new Error(`Could not check IBA event ${row.source_event_id}: ${existing.error.message}`);
      const saved = await client.from("iba_tournament_events")
        .upsert(row,{onConflict:"source_system,source_event_id"}).select("id").single();
      if (saved.error) throw new Error(`Could not save IBA event ${row.source_event_id}: ${saved.error.message}`);
      if (existing.data) updated++; else added++;
    }

    let markedUnlisted = 0;
    if (complete) {
      const prior = await client.from("iba_tournament_events")
        .select("id,source_event_id")
        .eq("source_system","IBA").eq("is_listed_on_iba",true);
      if (prior.error) throw new Error(`Could not reconcile prior IBA events: ${prior.error.message}`);
      for (const event of prior.data || []) {
        if (seenIds.includes(event.source_event_id)) continue;
        const result = await client.from("iba_tournament_events")
          .update({is_listed_on_iba:false,removed_from_catalog_at:capturedAt,last_catalog_scan_id:scanId})
          .eq("id",event.id);
        if (result.error) throw new Error(`Could not mark missing IBA event as unlisted: ${result.error.message}`);
        markedUnlisted++;
      }
    }

    const completed = await client.from("iba_tournament_catalog_scans").update({
      scan_state:"Succeeded",completed_at:capturedAt,events_added:added,events_updated:updated,
      source_payload:{...sourceUrls,catalogueComplete:complete,eventsMarkedUnlisted:markedUnlisted},
    }).eq("id",scanId);
    if (completed.error) throw new Error(`Could not complete IBA catalogue scan: ${completed.error.message}`);
    return {scanId,eventsSeen:events.length,eventsAdded:added,eventsUpdated:updated,eventsMarkedUnlisted:markedUnlisted,catalogueComplete:complete};
  } catch(error) {
    await client.from("iba_tournament_catalog_scans").update({
      scan_state:"Failed",completed_at:new Date().toISOString(),error_message:error.message,
    }).eq("id",scanId);
    throw error;
  }
}
