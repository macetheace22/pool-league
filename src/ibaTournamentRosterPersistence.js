import {
  linkIbaTournamentEntryByTeamNumber,
  upsertIbaTournamentParticipant,
} from "./ibaTournamentNumberIdentity";

const clean = value => String(value ?? "").trim();
const json = value => value == null ? {} : value;

function required(value, label) {
  const result = clean(value);
  if (!result) throw new Error(`IBA ${label} is required.`);
  return result;
}

function placementNumber(value) {
  const match = clean(value).match(/^\s*(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * Save the roster side of a completed team-event import into the general
 * tournament model. Each run creates append-only roster snapshots; current
 * participant and entry links are safely upserted by exact source numbers.
 */
export async function persistIbaTournamentRosterImport({
  client,
  event,
  entries = [],
  rosterResponses = [],
  importedAt = new Date().toISOString(),
} = {}) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  const sourceEventId = required(event?.sourceId ?? event?.sourceEventId, "event ID");
  if (!Array.isArray(entries) || !entries.length) throw new Error("IBA team entries are required.");
  if (rosterResponses.length !== entries.length) throw new Error("Every imported IBA team entry must have one roster response.");

  const existingEvent = await client.from("iba_tournament_events")
    .select("id,event_state").eq("source_system", "IBA").eq("source_event_id", sourceEventId).maybeSingle();
  if (existingEvent.error) throw new Error(`Could not find IBA catalogue event: ${existingEvent.error.message}`);
  let eventId = existingEvent.data?.id;
  if (!eventId) {
    const created = await client.from("iba_tournament_events").insert({
      source_system: "IBA",
      source_event_id: sourceEventId,
      event_name: required(event.name, "event name"),
      event_type: "Team Championship",
      event_format: required(event.format, "event format"),
      event_state: "Complete",
      event_url: event.url || null,
      source_payload: json(event.raw),
      last_imported_at: importedAt,
      updated_at: importedAt,
    }).select("id,event_state").single();
    if (created.error) throw new Error(`Could not create IBA catalogue event: ${created.error.message}`);
    eventId = created.data.id;
  } else {
    const updated = await client.from("iba_tournament_events")
      .update({ last_imported_at: importedAt, updated_at: importedAt }).eq("id", eventId);
    if (updated.error) throw new Error(`Could not update IBA catalogue event: ${updated.error.message}`);
  }

  const importStarted = await client.from("iba_tournament_imports").insert({
    event_id: eventId,
    import_state: "Started",
    source_event_state: existingEvent.data?.event_state || "Complete",
    source_fetched_at: importedAt,
    imported_at: importedAt,
    entries_seen: entries.length,
    source_payload: { importType: "team-rosters", sourceEventId },
  }).select("id").single();
  if (importStarted.error) throw new Error(`Could not start IBA roster import history: ${importStarted.error.message}`);
  const importId = importStarted.data.id;

  try {
    const rosterByEntry = new Map(rosterResponses.map(item => [clean(item.sourceTeamEntryId), item]));
    const snapshotEntryIds = new Set();
    let participantsSeen = 0, matchedPlayers = 0;
    for (const entry of entries) {
      const sourceEntryId = required(entry.sourceId ?? entry.sourceTeamEntryId, "team-entry ID");
      const rosterResponse = rosterByEntry.get(sourceEntryId);
      if (!rosterResponse?.parsed?.players?.length) {
        throw new Error(`IBA roster for team entry ${sourceEntryId} is missing parsed players.`);
      }
      const expectedTeam = clean(entry.name ?? entry.teamName).replace(/\\s+/g, " ").toLocaleLowerCase("en-US");
      const actualTeam = clean(rosterResponse.parsed.teamName).replace(/\\s+/g, " ").toLocaleLowerCase("en-US");
      if (!expectedTeam || expectedTeam !== actualTeam) {
        throw new Error(`IBA roster team name "${rosterResponse.parsed.teamName}" does not match selected bracket entry "${entry.name}".`);
      }
      const result = entry.officialResult || {};
      const row = {
        event_id: eventId,
        source_entry_id: sourceEntryId,
        entry_type: "Team",
        display_name: required(entry.name ?? entry.teamName, "team name"),
        source_team_number: clean(entry.teamNumber) || null,
        placement: clean(entry.placement) || null,
        finish_position: placementNumber(entry.placement),
        wins: Number.isInteger(result.wins) ? result.wins : null,
        losses: Number.isInteger(result.losses) ? result.losses : null,
        forfeits: Number.isInteger(result.forfeits) ? result.forfeits : null,
        source_payload: {
          ...json(entry.raw),
          ...(entry.officialResult ? { officialResult: entry.officialResult } : {}),
        },
        updated_at: importedAt,
      };
      const saved = await client.from("iba_tournament_entries")
        .upsert(row, { onConflict: "event_id,source_entry_id" })
        .select("id,source_entry_id").single();
      if (saved.error) throw new Error(`Could not save IBA tournament entry ${sourceEntryId}: ${saved.error.message}`);
      snapshotEntryIds.add(saved.data.id);
      await linkIbaTournamentEntryByTeamNumber(client, saved.data.id, entry.teamNumber);
      const participants = [];
      for (const player of rosterResponse.parsed.players) {
        const savedParticipant = await upsertIbaTournamentParticipant({
          client,
          sourceParticipantId: player.playerNumber,
          sourcePlayerNum: player.playerNumber,
          displayName: player.name,
          sourcePayload: {
            eligibility: player.eligibility,
            rating: player.rating,
            sourceTeamEntryId: sourceEntryId,
          },
        });
        if (savedParticipant.identityStatus === "matched") matchedPlayers++;
        participantsSeen++;
        participants.push({
          entry_id: saved.data.id,
          participant_id: savedParticipant.participant.id,
          participant_role: "Player",
          position: player.position,
          is_captain: false,
        });
      }
      if (participants.length) {
        const membership = await client.from("iba_tournament_entry_participants")
          .upsert(participants, { onConflict: "entry_id,participant_id" });
        if (membership.error) throw new Error(`Could not link roster players for team entry ${sourceEntryId}: ${membership.error.message}`);
      }
      const snapshot = await client.from("iba_tournament_roster_snapshots").insert({
        import_id: importId,
        event_id: eventId,
        entry_id: saved.data.id,
        source_team_entry_id: sourceEntryId,
        team_name: rosterResponse.parsed.teamName,
        captured_at: importedAt,
        roster: rosterResponse.parsed.players,
        source_payload: json(rosterResponse.raw),
      });
      if (snapshot.error) throw new Error(`Could not save roster history for team entry ${sourceEntryId}: ${snapshot.error.message}`);
    }

    const completed = await client.from("iba_tournament_imports").update({
      import_state: "Succeeded",
      completed_at: importedAt,
      participants_seen: participantCount,
      warnings: [],
      source_payload: { importType: "team-rosters", sourceEventId, rosterSnapshots: snapshotEntryIds.size, matchedPlayers, unmatchedPlayers: participantsSeen - matchedPlayers },
    }).eq("id", importId);
    if (completed.error) throw new Error(`Could not complete IBA roster import history: ${completed.error.message}`);
    return {
      importId,
      eventId,
      rosterSnapshotsSaved: snapshotEntryIds.size,
      participantsSeen: participantCount,
      matchedPlayers,
      unmatchedPlayers: participantCount - matchedPlayers,
    };
  } catch (error) {
    await client.from("iba_tournament_imports").update({
      import_state: "Failed",
      completed_at: new Date().toISOString(),
      warnings: [{ message: error.message }],
    }).eq("id", importId);
    throw error;
  }
}
