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
    const normalizedEntries = [];
    const rosterRows = [];
    const seenEntryIds = new Set();
    const allPlayers = new Map();
    const teamNumbers = [...new Set(entries.map(entry => clean(entry.teamNumber)).filter(Boolean))];

    for (const entry of entries) {
      const sourceEntryId = required(entry.sourceId ?? entry.sourceTeamEntryId, "team-entry ID");
      if (seenEntryIds.has(sourceEntryId)) throw new Error(`Duplicate IBA team entry ${sourceEntryId} in roster import.`);
      seenEntryIds.add(sourceEntryId);
      const rosterResponse = rosterByEntry.get(sourceEntryId);
      if (!rosterResponse?.parsed?.players?.length) throw new Error(`IBA roster for team entry ${sourceEntryId} is missing parsed players.`);
      const expectedTeam = clean(entry.name ?? entry.teamName).replace(/\s+/g, " ").toLocaleLowerCase("en-US");
      const actualTeam = clean(rosterResponse.parsed.teamName).replace(/\s+/g, " ").toLocaleLowerCase("en-US");
      if (!expectedTeam || expectedTeam !== actualTeam) {
        throw new Error(`IBA roster team name "${rosterResponse.parsed.teamName}" does not match selected bracket entry "${entry.name}".`);
      }
      const result = entry.officialResult || {};
      normalizedEntries.push({
        event_id: eventId, source_entry_id: sourceEntryId, entry_type: "Team",
        display_name: required(entry.name ?? entry.teamName, "team name"),
        source_team_number: clean(entry.teamNumber) || null,
        placement: clean(entry.placement) || null, finish_position: placementNumber(entry.placement),
        wins: Number.isInteger(result.wins) ? result.wins : null,
        losses: Number.isInteger(result.losses) ? result.losses : null,
        forfeits: Number.isInteger(result.forfeits) ? result.forfeits : null,
        source_payload: { ...json(entry.raw), ...(entry.officialResult ? { officialResult: entry.officialResult } : {}) },
        updated_at: importedAt,
      });
      rosterRows.push({ sourceTeamEntryId, parsed: rosterResponse.parsed, raw: rosterResponse.raw });
      for (const player of rosterResponse.parsed.players) {
        const previous = allPlayers.get(player.playerNumber);
        if (previous && previous.name !== player.name) {
          throw new Error(`IBA player number ${player.playerNumber} has conflicting names across team rosters.`);
        }
        allPlayers.set(player.playerNumber, player);
      }
    }

    const teamLookup = teamNumbers.length
      ? await client.from("teams").select("id,team_num").in("team_num", teamNumbers)
      : { data: [], error: null };
    if (teamLookup.error) throw new Error(`Could not resolve IBA team numbers: ${teamLookup.error.message}`);
    const teamsByNumber = new Map();
    for (const team of teamLookup.data || []) {
      teamsByNumber.set(team.team_num, [...(teamsByNumber.get(team.team_num) || []), team]);
    }
    for (const row of normalizedEntries) {
      const candidates = row.source_team_number ? (teamsByNumber.get(row.source_team_number) || []) : [];
      row.league_team_id = candidates.length === 1 ? candidates[0].id : null;
    }

    const savedEntries = await client.from("iba_tournament_entries")
      .upsert(normalizedEntries, { onConflict: "event_id,source_entry_id" })
      .select("id,source_entry_id");
    if (savedEntries.error) throw new Error(`Could not save IBA tournament entries: ${savedEntries.error.message}`);
    const entryIds = new Map((savedEntries.data || []).map(row => [row.source_entry_id, row.id]));
    if (entryIds.size !== normalizedEntries.length) throw new Error("IBA did not return every saved tournament entry.");

    const playerNumbers = [...allPlayers.keys()];
    const leaguePlayers = await client.from("players").select("num").in("num", playerNumbers);
    if (leaguePlayers.error) throw new Error(`Could not resolve IBA player numbers: ${leaguePlayers.error.message}`);
    const leagueNumbers = new Set((leaguePlayers.data || []).map(row => String(row.num)));
    const existingParticipants = await client.from("iba_tournament_participants")
      .select("id,source_player_num").eq("source_system", "IBA").in("source_player_num", playerNumbers);
    if (existingParticipants.error) throw new Error(`Could not find existing IBA participants: ${existingParticipants.error.message}`);
    const existingByNumber = new Map((existingParticipants.data || []).map(row => [String(row.source_player_num), row]));
    const participantRows = playerNumbers.map(number => {
      const player = allPlayers.get(number);
      return {
        source_system: "IBA",
        source_participant_id: number,
        source_player_num: number,
        display_name: player.name,
        league_player_num: leagueNumbers.has(number) ? number : null,
        source_payload: { eligibility: player.eligibility, rating: player.rating },
        updated_at: importedAt,
      };
    });
    const savedParticipants = await client.from("iba_tournament_participants")
      .upsert(participantRows, { onConflict: "source_system,source_player_num" })
      .select("id,source_player_num");
    if (savedParticipants.error) throw new Error(`Could not save IBA tournament participants: ${savedParticipants.error.message}`);
    const participantIds = new Map((savedParticipants.data || []).map(row => [String(row.source_player_num), row.id]));
    if (participantIds.size !== participantRows.length) throw new Error("IBA did not return every saved participant.");

    const memberships = [];
    const snapshots = [];
    for (const roster of rosterRows) {
      const entryId = entryIds.get(roster.sourceTeamEntryId);
      for (const player of roster.parsed.players) {
        memberships.push({
          entry_id: entryId, participant_id: participantIds.get(player.playerNumber),
          participant_role: "Player", position: player.position, is_captain: false,
        });
      }
      snapshots.push({
        import_id: importId, event_id: eventId, entry_id: entryId,
        source_team_entry_id: roster.sourceTeamEntryId, team_name: roster.parsed.teamName,
        captured_at: importedAt, roster: roster.parsed.players, source_payload: json(roster.raw),
      });
    }
    const membership = await client.from("iba_tournament_entry_participants")
      .upsert(memberships, { onConflict: "entry_id,participant_id" });
    if (membership.error) throw new Error(`Could not link IBA tournament roster players: ${membership.error.message}`);
    const snapshot = await client.from("iba_tournament_roster_snapshots").insert(snapshots);
    if (snapshot.error) throw new Error(`Could not save IBA roster history: ${snapshot.error.message}`);

    const participantsSeen = participantRows.length;
    const matchedPlayers = participantRows.filter(row => row.league_player_num !== null).length;
    const completed = await client.from("iba_tournament_imports").update({
      import_state: "Succeeded", completed_at: importedAt, participants_seen: participantsSeen,
      warnings: [], source_payload: {
        importType: "team-rosters", sourceEventId, rosterSnapshots: snapshots.length,
        matchedPlayers, unmatchedPlayers: participantsSeen - matchedPlayers,
      },
    }).eq("id", importId);
    if (completed.error) throw new Error(`Could not complete IBA roster import history: ${completed.error.message}`);
    return {
      importId, eventId, rosterSnapshotsSaved: snapshots.length,
      participantsSeen, matchedPlayers, unmatchedPlayers: participantsSeen - matchedPlayers,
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
