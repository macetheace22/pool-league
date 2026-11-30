import { buildRegionalFallMatchCounts, buildRegionalQualificationSnapshot, rankRegionalByeCandidates } from "./regionalQualification";

/**
 * Load authoritative league records for the §5.11 Regional qualification
 * calculation. This is a data adapter only; it does not write or mutate data.
 *
 * The durable roster-history table is team/division scoped. Resolve the
 * historical season through teams -> divisions -> seasons rather than
 * assuming player_team_roster_history has a season_id column.
 */
export async function loadRegionalQualificationInputs(client, { calendarYear, fallSeasonId } = {}) {
  if (!client?.from) throw new Error("A Supabase client is required.");
  const year = Number(calendarYear);
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error("A valid Regional calendar year is required.");
  if (!fallSeasonId) throw new Error("The Fall season must be selected.");

  const { data: seasons, error: seasonsError } = await client
    .from("seasons").select("id,type,year").eq("year", year);
  if (seasonsError) throw new Error(`Could not load seasons for ${year}: ${seasonsError.message}`);
  const seasonRows = seasons ?? [];
  const fallSeason = seasonRows.find(row => String(row.id) === String(fallSeasonId));
  if (!fallSeason || String(fallSeason.type).toLowerCase() !== "fall") {
    throw new Error("The selected season is not a Fall season in the requested calendar year.");
  }
  const priorSeasonIds = seasonRows
    .filter(row => ["winter", "summer"].includes(String(row.type).toLowerCase()))
    .map(row => row.id);
  const eligibleSeasonIds = [...priorSeasonIds, fallSeason.id];

  const { data: divisions, error: divisionsError } = await client
    .from("divisions").select("id,season_id,format").in("season_id", eligibleSeasonIds);
  if (divisionsError) throw new Error(`Could not load Regional season divisions: ${divisionsError.message}`);
  const divisionRows = divisions ?? [];
  const divisionSeason = new Map(divisionRows.map(row => [String(row.id), String(row.season_id)]));
  const divisionFormat = new Map(divisionRows.map(row => [String(row.id), row.format ?? null]));
  const divisionIds = divisionRows.map(row => row.id);
  if (!divisionIds.length) {
    return { calendarYear: year, fallSeason, eligiblePriorSeasonIds: priorSeasonIds, fallTeams: [],
      rosterHistory: [], fallPlayerMatchCounts: [], rankingPoints: [], qualification: { complete: false, candidates: [], qualifyingTeam: null },
      byeRanking: { complete: false, rankedTeams: [], unresolvedTies: [] } };
  }

  const { data: teams, error: teamsError } = await client
    .from("teams").select("id,division_id,team_num,is_bye").in("division_id", divisionIds);
  if (teamsError) throw new Error(`Could not load Regional teams: ${teamsError.message}`);
  const teamRows = teams ?? [];
  const teamById = new Map(teamRows.map(row => [String(row.id), row]));
  const fallTeamRows = teamRows.filter(row => divisionSeason.get(String(row.division_id)) === String(fallSeason.id) && row.is_bye !== true);
  const fallTeamIds = fallTeamRows.map(row => row.id);
  const priorTeamRows = teamRows.filter(row => priorSeasonIds.map(String).includes(divisionSeason.get(String(row.division_id))));
  const priorTeamIds = priorTeamRows.map(row => row.id);

  const [rosterResult, historyResult, matchResult, pointsResult] = await Promise.all([
    fallTeamIds.length
      ? client.from("rosters").select("team_id,player_num").in("team_id", fallTeamIds)
      : Promise.resolve({ data: [], error: null }),
    priorTeamIds.length
      ? client.from("player_team_roster_history").select("team_id,division_id,player_num").in("team_id", priorTeamIds)
      : Promise.resolve({ data: [], error: null }),
    client.from("completed_matches").select("id,season_id,state").eq("season_id", fallSeason.id).eq("is_makeup_pending", false),
    client.from("regional_ranking_points").select("*").eq("calendar_year", year),
  ]);
  for (const [label, result] of [["Fall rosters", rosterResult], ["Historical roster relationships", historyResult],
    ["Completed Fall matches", matchResult], ["Regional ranking ledger", pointsResult]]) {
    if (result.error) throw new Error(`Could not load ${label}: ${result.error.message}`);
  }

  const playersByTeam = new Map();
  for (const row of rosterResult.data ?? []) {
    const teamId = String(row.team_id);
    const players = playersByTeam.get(teamId) ?? [];
    players.push(String(row.player_num));
    playersByTeam.set(teamId, players);
  }
  const fallTeams = fallTeamRows.map(team => ({
    teamId: team.id, teamNum: team.team_num ?? null, seasonId: fallSeason.id,
    divisionFormat: divisionFormat.get(String(team.division_id)) ?? null,
    playerNums: playersByTeam.get(String(team.id)) ?? [],
  }));
  const rosterHistory = (historyResult.data ?? []).map(row => ({
    teamId: row.team_id, playerNum: row.player_num, seasonId: divisionSeason.get(String(row.division_id)) ?? null,
  })).filter(row => row.seasonId && priorSeasonIds.map(String).includes(row.seasonId));
  const fallPlayerMatchCounts = buildRegionalFallMatchCounts(matchResult.data ?? [], fallSeason.id);
  const rankingPoints = pointsResult.data ?? [];
  const qualification = buildRegionalQualificationSnapshot({
    fallTeams, rosterHistory, fallPlayerMatchCounts, rankingPoints,
    calendarYear: year, eligiblePriorSeasonIds: priorSeasonIds,
  });
  const byeRanking = rankRegionalByeCandidates(qualification.candidates, rankingPoints, year);

  return {
    calendarYear: year,
    fallSeason,
    eligiblePriorSeasonIds: priorSeasonIds,
    fallTeams,
    rosterHistory,
    fallPlayerMatchCounts,
    rankingPoints,
    qualification,
    byeRanking,
  };
}
