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

/**
 * Exact IBA team number -> public.teams.team_num.
 * A team number can occur in multiple divisions, so only a unique result is linked.
 */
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

/** Persist a participant keyed by IBA player number and auto-link by exact league number. */
export async function upsertIbaTournamentParticipant({
  client, sourceSystem = "IBA", sourceParticipantId = null,
  sourcePlayerNum, displayName, firstName = null, lastName = null, sourcePayload = {},
} = {}) {
  if (!client?.from) throw new Error("A privileged Supabase client is required.");
  const name = clean(displayName);
  if (!name) throw new Error("An IBA participant display name is required.");
  const resolved = await resolveIbaPlayerNumber(client, sourcePlayerNum);
  const row = {
    source_system: clean(sourceSystem) || "IBA",
    source_participant_id: clean(sourceParticipantId) || null,
    source_player_num: resolved.playerNum,
    display_name: name,
    first_name: firstName,
    last_name: lastName,
    league_player_num: resolved.leaguePlayerNum,
    source_payload: sourcePayload ?? {},
    updated_at: new Date().toISOString(),
  };
  const conflict = resolved.playerNum
    ? "source_system,source_player_num"
    : "source_system,source_participant_id";
  const { data, error } = await client.from("iba_tournament_participants")
    .upsert(row, { onConflict: conflict }).select("*").single();
  if (error) throw new Error(`Could not save IBA participant ${name}: ${error.message}`);
  return { participant: data, identityStatus: resolved.status };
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
