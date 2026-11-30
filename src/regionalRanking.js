const REGULAR_SEASON_POINTS = new Map([[1, 6], [2, 4], [3, 2], [4, 1]]);
const SEASONAL_CHAMPIONSHIP_POINTS = new Map([[1, 20], [2, 14], [3, 10], [4, 7], [5, 4], [6, 2]]);

export function regionalRegularSeasonPlacementPoints(position) {
  return REGULAR_SEASON_POINTS.get(Number(position)) ?? 0;
}

export function regionalSeasonalChampionshipPlacementPoints(position) {
  return SEASONAL_CHAMPIONSHIP_POINTS.get(Number(position)) ?? 0;
}

export function regionalDivisionChampionshipWinPoints() {
  return 3;
}

/**
 * Build the immutable award rows that will be persisted by the Regional
 * ranking ledger. This layer deliberately does not read standings, matches,
 * or tournament tables itself; callers provide authoritative source rows.
 */
export function buildRegionalRankingAwards({
  calendarYear,
  teamId,
  seasonId = null,
  divisionId = null,
  regularSeasonPlacement = null,
  seasonalChampionshipPlacement = null,
  divisionChampionshipWins = 0,
  setsPlayed = null,
  sourceRecordIds = {},
} = {}) {
  if (!Number.isInteger(Number(calendarYear))) throw new Error("calendarYear is required");
  if (!teamId) throw new Error("teamId is required");

  const awards = [];

  const regularPoints = regionalRegularSeasonPlacementPoints(regularSeasonPlacement);
  if (regularPoints > 0) {
    awards.push({
      calendarYear: Number(calendarYear),
      teamId,
      seasonId,
      divisionId,
      sourceType: "regular_season",
      sourceRecordId: sourceRecordIds.regularSeason ?? null,
      pointCategory: "regular_season_placement",
      achievement: `regular_season_place_${Number(regularSeasonPlacement)}`,
      placement: Number(regularSeasonPlacement),
      points: regularPoints,
      setsPlayed: setsPlayed == null ? null : Number(setsPlayed),
    });
  }

  const tournamentPoints = regionalSeasonalChampionshipPlacementPoints(seasonalChampionshipPlacement);
  if (tournamentPoints > 0) {
    awards.push({
      calendarYear: Number(calendarYear),
      teamId,
      seasonId,
      divisionId,
      sourceType: "seasonal_championship",
      sourceRecordId: sourceRecordIds.seasonalChampionship ?? null,
      pointCategory: "seasonal_championship_placement",
      achievement: `seasonal_championship_place_${Number(seasonalChampionshipPlacement)}`,
      placement: Number(seasonalChampionshipPlacement),
      points: tournamentPoints,
      setsPlayed: setsPlayed == null ? null : Number(setsPlayed),
    });
  }

  const playoffWins = Number(divisionChampionshipWins);
  if (!Number.isInteger(playoffWins) || playoffWins < 0) {
    throw new Error("divisionChampionshipWins must be a nonnegative integer");
  }
  for (let index = 0; index < playoffWins; index += 1) {
    awards.push({
      calendarYear: Number(calendarYear),
      teamId,
      seasonId,
      divisionId,
      sourceType: "division_championship",
      sourceRecordId: sourceRecordIds.divisionChampionshipWins?.[index] ?? null,
      pointCategory: "division_championship_win",
      achievement: "division_championship_playoff_win",
      placement: null,
      points: regionalDivisionChampionshipWinPoints(),
      setsPlayed: setsPlayed == null ? null : Number(setsPlayed),
    });
  }

  return awards;
}


/**
 * Build source-traceable Regional awards for one completed league season.
 * Only official regular-season standings and recorded Division Championship
 * playoff match wins are eligible here. Seasonal Championship placements
 * come from the separate tournament-results integration.
 */
export function buildRegionalDivisionRankingAwards({
  calendarYear, seasonId, divisionId, standings = [], standingsSourceRows = [], playoffMatches = [],
} = {}) {
  if (!Number.isInteger(Number(calendarYear))) throw new Error("calendarYear is required");
  if (!seasonId || !divisionId) throw new Error("seasonId and divisionId are required");
  const sourceByTeam = new Map((standingsSourceRows ?? [])
    .filter(row => row?.team_id && row?.id).map(row => [String(row.team_id), row]));
  const setsByTeam = new Map((standings ?? []).map(row => [String(row.teamId), row.setsPlayed]));
  const awards = [];
  const warnings = [];
  for (const standing of standings ?? []) {
    const position = Number(standing.position);
    if (!Number.isInteger(position) || position < 1 || position > 4) continue;
    const source = sourceByTeam.get(String(standing.teamId));
    if (!source) {
      warnings.push({ teamId: standing.teamId, reason: "missing-standings-source-record" });
      continue;
    }
    awards.push(...buildRegionalRankingAwards({
      calendarYear, teamId: standing.teamId, seasonId, divisionId,
      regularSeasonPlacement: position, setsPlayed: standing.setsPlayed,
      sourceRecordIds: { regularSeason: source.id },
    }));
  }
  const winsByTeam = new Map();
  for (const match of playoffMatches ?? []) {
    if (match?.bracket_type !== "championship" || !match?.winner_team_id || !match?.id) continue;
    if (match.is_bye === true || match.is_bye_home === true || match.is_bye_away === true) continue;
    const winnerId = String(match.winner_team_id);
    const homeId = match.team_home_id == null ? null : String(match.team_home_id);
    const awayId = match.team_away_id == null ? null : String(match.team_away_id);
    if (winnerId !== homeId && winnerId !== awayId) continue;
    const ids = winsByTeam.get(winnerId) ?? [];
    ids.push(match.id);
    winsByTeam.set(winnerId, ids);
  }
  for (const [teamId, sourceRecordIds] of winsByTeam) {
    awards.push(...buildRegionalRankingAwards({
      calendarYear, teamId, seasonId, divisionId,
      divisionChampionshipWins: sourceRecordIds.length,
      setsPlayed: setsByTeam.get(teamId) ?? null,
      sourceRecordIds: { divisionChampionshipWins: sourceRecordIds },
    }));
  }
  return {
    awards: awards.map(({ seasonId: sourceSeasonId, ...row }) => ({ ...row, sourceSeasonId })),
    warnings,
  };
}
