/**
 * Rulebook §5.11 Regional Team Championship qualification helpers.
 * Pure calculations; callers supply authoritative Fall roster/history,
 * completed Fall matches, and Regional ranking-ledger awards.
 */
function playerNumOf(row) { return row?.playerNum ?? row?.player_num ?? row?.num ?? null; }
function teamIdOf(row) { return row?.teamId ?? row?.team_id ?? null; }
function pointsOf(row) { const n=Number(row?.points ?? 0); return Number.isFinite(n)?n:0; }
function normalizedPlayers(players=[]) { return [...new Set(players.map(p=>String(p??"").trim()).filter(Boolean))]; }

/** Count distinct completed Fall matches with at least one recorded rack per player. */
export function buildRegionalFallMatchCounts(completedMatches=[], fallSeasonId=null) {
  if (!fallSeasonId) return [];
  const matchIdsByPlayer=new Map();
  for (const match of completedMatches??[]) {
    if (!match?.id || String(match.seasonId??match.season_id??"")!==String(fallSeasonId)) continue;
    const playersInMatch=new Set();
    for (const set of (Array.isArray(match.state?.sets)?match.state.sets:[])) {
      if (!Array.isArray(set?.racks) || set.racks.length===0) continue;
      for (const player of [set?.playerHome,set?.playerAway]) {
        const num=playerNumOf(player);
        if (num!=null && String(num).trim()) playersInMatch.add(String(num).trim());
      }
    }
    for (const playerNum of playersInMatch) {
      const ids=matchIdsByPlayer.get(playerNum)??new Set();
      ids.add(String(match.id)); matchIdsByPlayer.set(playerNum,ids);
    }
  }
  return [...matchIdsByPlayer.entries()]
    .map(([playerNum,ids])=>({playerNum,matchCount:ids.size,matchIds:[...ids].sort()}))
    .sort((a,b)=>a.playerNum.localeCompare(b.playerNum));
}

export function countCommonPlayers(fallPlayerNums=[], priorTeamPlayerNums=[]) {
  const prior=new Set(normalizedPlayers(priorTeamPlayerNums));
  return normalizedPlayers(fallPlayerNums).filter(p=>prior.has(p)).length;
}

export function buildRegionalTeamContinuity(fallTeams=[], rosterHistory=[], minimumCommonPlayers=4, eligiblePriorSeasonIds=null) {
  const allowedSeasonIds=eligiblePriorSeasonIds==null?null:new Set(eligiblePriorSeasonIds.map(String));
  const historyByTeam=new Map();
  for (const row of rosterHistory??[]) {
    const teamId=teamIdOf(row), playerNum=playerNumOf(row);
    if (!teamId || !playerNum) continue;
    const seasonId=row?.seasonId??row?.season_id??null;
    if (allowedSeasonIds && (!seasonId || !allowedSeasonIds.has(String(seasonId)))) continue;
    const entry=historyByTeam.get(teamId)??{players:new Set(),seasonId};
    if (entry.seasonId && seasonId && String(entry.seasonId)!==String(seasonId)) continue;
    entry.players.add(String(playerNum).trim()); historyByTeam.set(teamId,entry);
  }
  return (fallTeams??[]).map(team=>{
    const fallPlayers=normalizedPlayers(team?.playerNums??team?.player_nums??[]);
    const priorTeams=[...historyByTeam.entries()].map(([priorTeamId,entry])=>{
      const commonPlayers=fallPlayers.filter(p=>entry.players.has(p));
      return {priorTeamId,seasonId:entry.seasonId,commonPlayers,commonPlayerCount:commonPlayers.length,continuityMet:commonPlayers.length>=minimumCommonPlayers};
    }).filter(r=>r.continuityMet).sort((a,b)=>b.commonPlayerCount-a.commonPlayerCount||String(a.priorTeamId).localeCompare(String(b.priorTeamId)));
    return {teamId:teamIdOf(team),teamNum:team?.teamNum??team?.team_num??null,playerNums:fallPlayers,priorTeams,continuityMet:priorTeams.length>0};
  });
}

export function buildRegionalQualificationSnapshot({
  fallTeams=[],rosterHistory=[],fallPlayerMatchCounts=[],rankingPoints=[],
  minimumCommonPlayers=4,minimumMatches=4,calendarYear=null,eligiblePriorSeasonIds=null
}={}) {
  const continuity=buildRegionalTeamContinuity(fallTeams,rosterHistory,minimumCommonPlayers,eligiblePriorSeasonIds);
  const matchCounts=new Map();
  for (const row of fallPlayerMatchCounts??[]) {
    const playerNum=playerNumOf(row); if (!playerNum) continue;
    const n=Number(row.matchCount??row.match_count??row.matches??0);
    matchCounts.set(String(playerNum).trim(),Number.isFinite(n)?n:0);
  }
  const pointsByTeam=new Map();
  for (const row of rankingPoints??[]) {
    if (calendarYear!=null && Number(row.calendarYear??row.calendar_year)!==Number(calendarYear)) continue;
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
  return {complete:candidates.length>0,candidates,qualifyingTeam:candidates.find(t=>t.eligible)??null,minimumCommonPlayers,minimumMatches,calendarYear};
}
