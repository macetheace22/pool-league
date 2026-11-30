/**
 * Rulebook §5.11 Regional Team Championship qualification helpers.
 * Pure calculation layer; callers supply authoritative Fall roster/history,
 * Fall match counts, and Regional ranking-ledger awards.
 */
function playerNumOf(row) { return row?.playerNum ?? row?.player_num ?? null; }
function teamIdOf(row) { return row?.teamId ?? row?.team_id ?? null; }
function pointsOf(row) { const n=Number(row?.points ?? 0); return Number.isFinite(n)?n:0; }
function normalizedPlayers(players=[]) { return [...new Set(players.map(p=>String(p??"").trim()).filter(Boolean))]; }

export function countCommonPlayers(fallPlayerNums=[], priorTeamPlayerNums=[]) {
  const prior=new Set(normalizedPlayers(priorTeamPlayerNums));
  return normalizedPlayers(fallPlayerNums).filter(p=>prior.has(p)).length;
}

export function buildRegionalTeamContinuity(fallTeams=[], rosterHistory=[], minimumCommonPlayers=4) {
  const historyByTeam=new Map();
  for (const row of rosterHistory??[]) {
    const teamId=teamIdOf(row), playerNum=playerNumOf(row);
    if (!teamId || !playerNum) continue;
    const players=historyByTeam.get(teamId)??new Set();
    players.add(String(playerNum).trim()); historyByTeam.set(teamId,players);
  }
  return (fallTeams??[]).map(team=>{
    const fallPlayers=normalizedPlayers(team?.playerNums??team?.player_nums??[]);
    const priorTeams=[...historyByTeam.entries()].map(([priorTeamId,players])=>{
      const commonPlayers=fallPlayers.filter(p=>players.has(p));
      return {priorTeamId,commonPlayers,commonPlayerCount:commonPlayers.length,continuityMet:commonPlayers.length>=minimumCommonPlayers};
    }).filter(r=>r.continuityMet).sort((a,b)=>b.commonPlayerCount-a.commonPlayerCount||String(a.priorTeamId).localeCompare(String(b.priorTeamId)));
    return {teamId:teamIdOf(team),teamNum:team?.teamNum??team?.team_num??null,playerNums:fallPlayers,priorTeams,continuityMet:priorTeams.length>0};
  });
}

export function buildRegionalQualificationSnapshot({fallTeams=[],rosterHistory=[],fallPlayerMatchCounts=[],rankingPoints=[],minimumCommonPlayers=4,minimumMatches=4}={}) {
  const continuity=buildRegionalTeamContinuity(fallTeams,rosterHistory,minimumCommonPlayers);
  const matchCounts=new Map();
  for (const row of fallPlayerMatchCounts??[]) {
    const playerNum=playerNumOf(row); if (!playerNum) continue;
    const n=Number(row.matchCount??row.match_count??row.matches??0);
    matchCounts.set(String(playerNum).trim(),Number.isFinite(n)?n:0);
  }
  const pointsByTeam=new Map();
  for (const row of rankingPoints??[]) {
    const teamId=teamIdOf(row); if (!teamId) continue;
    pointsByTeam.set(teamId,(pointsByTeam.get(teamId)??0)+pointsOf(row));
  }
  const candidates=continuity.map(team=>{
    const eligiblePlayers=team.playerNums.filter(p=>(matchCounts.get(p)??0)>=minimumMatches);
    const carriedPriorTeams=team.priorTeams.map(prior=>({...prior,rankingPoints:pointsByTeam.get(prior.priorTeamId)??0}));
    const directRankingPoints=pointsByTeam.get(team.teamId)??0;
    const carriedRankingPoints=carriedPriorTeams.reduce((sum,row)=>sum+row.rankingPoints,0);
    return {...team,eligiblePlayers,ineligiblePlayers:team.playerNums.filter(p=>!eligiblePlayers.includes(p)),
      directRankingPoints,carriedRankingPoints,regionalRankingPoints:directRankingPoints+carriedRankingPoints,
      eligible:team.continuityMet,carriedPriorTeams};
  }).sort((a,b)=>b.regionalRankingPoints-a.regionalRankingPoints||String(a.teamId).localeCompare(String(b.teamId)));
  return {complete:candidates.length>0,candidates,qualifyingTeam:candidates.find(t=>t.eligible)??null,minimumCommonPlayers,minimumMatches};
}
