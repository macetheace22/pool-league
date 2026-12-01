const clean = value => String(value ?? "").trim();

/** Exact IBA player number -> public.players.num. No name matching. */
export async function resolveIbaPlayerNumber(client, sourcePlayerNum) {
  const playerNum = clean(sourcePlayerNum);
  if (!playerNum) return { playerNum: null, leaguePlayerNum: null, status: "missing-number" };
  const { data, error } = await client.from("players").select("num").eq("num", playerNum).maybeSingle();
  if (error) throw new Error(`Could not resolve IBA player number ${playerNum}: ${error.message}`);
  return data
    ? { playerNum, leaguePlayerNum: data.num, status: "matched" }
    : { playerNum, leaguePlayerNum: null, status: "not-in-league" };
}

/** Exact team-number match; ambiguous numbers are deliberately left unlinked. */
export async function resolveIbaTeamNumber(client, sourceTeamNumber) {
  const teamNum = clean(sourceTeamNumber);
  if (!teamNum) return { teamNum: null, leagueTeamId: null, status: "missing-number" };
  const { data, error } = await client.from("teams").select("id,team_num").eq("team_num", teamNum).limit(2);
  if (error) throw new Error(`Could not resolve IBA team number ${teamNum}: ${error.message}`);
  const rows = data || [];
  if (rows.length === 1) return { teamNum, leagueTeamId: rows[0].id, status: "matched" };
  if (rows.length > 1) return { teamNum, leagueTeamId: null, status: "ambiguous-number" };
  return { teamNum, leagueTeamId: null, status: "not-in-league" };
}

/**
 * Upsert without relying on inference of a partial unique index. The database
 * enforces the source-number uniqueness; lookup/update avoids PostgREST's
 * ON CONFLICT inference limitation for partial unique indexes.
 */
export async function upsertIbaTournamentParticipant({
  client, sourceSystem = "IBA", sourceParticipantId = null,
  sourcePlayerNum, displayName, firstName = null, lastName = null, sourcePayload = {},
} = {}) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  const name = clean(displayName);
  if (!name) throw new Error("An IBA participant display name is required.");
  const resolved = await resolveIbaPlayerNumber(client, sourcePlayerNum);
  const system = clean(sourceSystem) || "IBA";
  const row = {
    source_system: system,
    source_participant_id: clean(sourceParticipantId) || null,
    source_player_num: resolved.playerNum,
    display_name: name,
    first_name: firstName,
    last_name: lastName,
    league_player_num: resolved.leaguePlayerNum,
    source_payload: sourcePayload ?? {},
    updated_at: new Date().toISOString(),
  };

  let existingQuery = client.from("iba_tournament_participants").select("id");
  existingQuery = resolved.playerNum
    ? existingQuery.eq("source_system", system).eq("source_player_num", resolved.playerNum)
    : existingQuery.eq("source_system", system).eq("source_participant_id", row.source_participant_id);
  const existing = await existingQuery.maybeSingle();
  if (existing.error) throw new Error(`Could not find IBA participant ${name}: ${existing.error.message}`);

  const saved = existing.data
    ? await client.from("iba_tournament_participants").update(row).eq("id", existing.data.id).select("*").single()
    : await client.from("iba_tournament_participants").insert(row).select("*").single();
  if (saved.error) throw new Error(`Could not save IBA participant ${name}: ${saved.error.message}`);
  return { participant: saved.data, identityStatus: resolved.status };
}

/** Persist the league-team link using an exact, unique team number match. */
export async function linkIbaTournamentEntryByTeamNumber(client, entryId, sourceTeamNumber) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  const resolved = await resolveIbaTeamNumber(client, sourceTeamNumber);
  const { error } = await client.from("iba_tournament_entries")
    .update({
      source_team_number: resolved.teamNum,
      league_team_id: resolved.leagueTeamId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", entryId);
  if (error) throw new Error(`Could not link IBA team number ${resolved.teamNum ?? "(missing)"}: ${error.message}`);
  return resolved;
}
