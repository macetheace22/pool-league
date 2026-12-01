/**
 * Derive team-level performance totals from the completed IBA match rows.
 * Byes and rows without two scores plus a recorded winner are not played
 * matches and therefore do not affect the W-L record or point totals.
 */
function finiteScore(value) {
  if (value === null || value === undefined || value === "") return null;
  const score = Number(value);
  return Number.isFinite(score) && score >= 0 ? score : null;
}

export function buildIbaTeamPerformance(entries = [], matches = []) {
  const stats = new Map((entries || []).map(entry => [entry.id, {
    entryId: entry.id,
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    pointsFor: 0,
    pointsAgainst: 0,
  }]));

  for (const match of matches || []) {
    if (match?.is_bye) continue;
    const homeId = match?.home_entry_id;
    const awayId = match?.away_entry_id;
    const winnerId = match?.winner_entry_id;
    const homeScore = finiteScore(match?.score?.home);
    const awayScore = finiteScore(match?.score?.away);
    if (!homeId || !awayId || homeId === awayId || homeScore === null || awayScore === null) continue;
    if (!stats.has(homeId) || !stats.has(awayId)) continue;
    if (winnerId !== homeId && winnerId !== awayId) continue;

    const home = stats.get(homeId);
    const away = stats.get(awayId);
    home.matchesPlayed += 1;
    away.matchesPlayed += 1;
    home.pointsFor += homeScore;
    home.pointsAgainst += awayScore;
    away.pointsFor += awayScore;
    away.pointsAgainst += homeScore;
    if (winnerId === homeId) {
      home.wins += 1;
      away.losses += 1;
    } else {
      away.wins += 1;
      home.losses += 1;
    }
  }

  return stats;
}
