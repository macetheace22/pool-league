const FORMATS = new Set(["Open", "Advanced", "Masters"]);
const STATES = new Set(["Scheduled", "In Progress", "Complete"]);

function required(value, label) {
  const result = String(value ?? "").trim();
  if (!result) throw new Error(`IBA ${label} is required.`);
  return result;
}

function nullableTimestamp(value, label) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`IBA ${label} is not a valid date.`);
  return date.toISOString();
}

function jsonValue(value) {
  return value == null ? {} : value;
}

/**
 * Persists one already-normalized, completed Team Championship event.
 * The caller is responsible for obtaining and normalizing the confirmed IBA
 * source surfaces. This function intentionally refuses active events.
 */
export async function persistCompletedIbaTeamChampionship({
  client,
  event,
  entries = [],
  matches = [],
  importedAt = new Date().toISOString(),
} = {}) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  if (!event || typeof event !== "object") throw new Error("An IBA event is required.");

  const sourceEventId = required(event.sourceId ?? event.sourceEventId, "event ID");
  const eventName = required(event.name ?? event.eventName, "event name");
  const format = required(event.format ?? event.eventFormat, "event format");
  const state = required(event.state ?? event.eventState, "event state");
  if (!FORMATS.has(format)) throw new Error(`Unsupported IBA Team Championship format: ${format}.`);
  if (!STATES.has(state)) throw new Error(`Unsupported IBA event state: ${state}.`);
  if (state !== "Complete") throw new Error("Only completed IBA Team Championship events can be imported.");

  const eventRow = {
    source_event_id: sourceEventId,
    source_program_id: event.programId == null ? null : String(event.programId),
    source_program_name: event.programName ?? null,
    event_name: eventName,
    event_format: format,
    event_state: state,
    event_url: event.url ?? null,
    source_payload: jsonValue(event.raw),
    last_imported_at: nullableTimestamp(importedAt, "import timestamp"),
    updated_at: nullableTimestamp(importedAt, "import timestamp"),
  };

  const { data: savedEvent, error: eventError } = await client
    .from("iba_team_championship_events")
    .upsert(eventRow, { onConflict: "source_event_id" })
    .select("id,source_event_id")
    .single();
  if (eventError) throw new Error(`Could not save IBA event: ${eventError.message}`);

  const normalizedEntries = entries.map(entry => {
    const sourceId = required(entry.sourceId ?? entry.sourceTeamEntryId, "team-entry ID");
    return {
      event_id: savedEvent.id,
      source_team_entry_id: sourceId,
      source_team_number: entry.teamNumber == null ? null : String(entry.teamNumber),
      team_name: entry.name ?? entry.teamName ?? null,
      placement: entry.placement ?? null,
      source_payload: { ...jsonValue(entry.raw), ...(entry.officialResult ? { officialResult: entry.officialResult } : {}) },
      updated_at: importedAt,
    };
  });
  const entryIds = new Map();

  if (normalizedEntries.length) {
    const { data, error } = await client
      .from("iba_team_championship_entries")
      .upsert(normalizedEntries, { onConflict: "event_id,source_team_entry_id" })
      .select("id,source_team_entry_id");
    if (error) throw new Error(`Could not save IBA team entries: ${error.message}`);
    for (const row of data ?? []) entryIds.set(row.source_team_entry_id, row.id);
  }

  const normalizedMatches = matches.map(match => {
    const sourceId = required(match.sourceId ?? match.matchCode, "match ID");
    const bracketId = match.bracketId == null ? "" : String(match.bracketId).trim();
    const sourceMatchId = bracketId ? `${bracketId}:${sourceId}` : sourceId;
    const homeSourceId = match.homeTeamEntryId || null;
    const awaySourceId = match.awayTeamEntryId || null;
    const winnerSourceId = match.winnerTeamEntryId || null;
    for (const [label, id] of [["home", homeSourceId], ["away", awaySourceId], ["winner", winnerSourceId]]) {
      if (id && !entryIds.has(String(id))) {
        throw new Error(`IBA match ${sourceMatchId} references an unsaved ${label} team entry (${id}).`);
      }
    }
    return {
      event_id: savedEvent.id,
      bracket_id: bracketId || null,
      source_match_id: sourceMatchId,
      match_code: match.matchCode ?? null,
      scheduled_at: nullableTimestamp(match.scheduledAt, "scheduled time"),
      started_at: nullableTimestamp(match.startedAt, "start time"),
      ended_at: nullableTimestamp(match.endedAt, "end time"),
      home_entry_id: homeSourceId ? entryIds.get(String(homeSourceId)) : null,
      away_entry_id: awaySourceId ? entryIds.get(String(awaySourceId)) : null,
      winner_entry_id: winnerSourceId ? entryIds.get(String(winnerSourceId)) : null,
      score: match.score ?? null,
      tables: match.tables ?? null,
      duration_minutes: match.durationMinutes == null ? null : Number(match.durationMinutes),
      is_bye: Boolean(match.isBye),
      source_payload: jsonValue(match.raw),
      updated_at: importedAt,
    };
  });

  if (normalizedMatches.length) {
    const { error } = await client
      .from("iba_team_championship_matches")
      .upsert(normalizedMatches, { onConflict: "event_id,source_match_id" });
    if (error) throw new Error(`Could not save IBA matches: ${error.message}`);
  }

  return {
    eventId: savedEvent.id,
    sourceEventId,
    entriesUpserted: normalizedEntries.length,
    matchesUpserted: normalizedMatches.length,
    importedAt,
  };
}
