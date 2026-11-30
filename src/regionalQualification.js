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

/**
 * Regional Team Championship prize tiers are based on how many calendar-year
 * seasons the Fall team connects to. Each prior season is assessed separately:
 * at least four players from that season's team must also appear on the Fall
 * roster. The rulebook does not require the same four individuals in every
 * season. Fall is always the current qualifying season.
 */
export function countRegionalPrizeSeasons(priorTeams=[], fallSeasonId=null) {
  const priorSeasonIds=[...new Set((priorTeams??[])
    .filter(row=>row?.continuityMet !== false && row?.seasonId != null)
    .map(row=>String(row.seasonId)))].sort();
  const seasonIds=fallSeasonId == null
    ? priorSeasonIds
    : [String(fallSeasonId), ...priorSeasonIds.filter(id=>id!==String(fallSeasonId))];
  return { seasonIds, seasonCount: Math.min(seasonIds.length, 3) };
}

/** Return the rulebook §5.11 team prize for a division format and season count. */
export function calculateRegionalTeamPrizeTier({ divisionFormat, seasonCount }={}) {
  const format=String(divisionFormat??"").trim().toLowerCase();
  const count=Number(seasonCount);
  if (!Number.isInteger(count) || count<1 || count>3) {
    return {eligible:false,reason:"invalid-season-count",divisionFormat:divisionFormat??null,seasonCount:null,prizeAmount:null};
  }
  const prizes={
    open:[2000,3500,5000],
    advanced:[5000,7500,10000],
    masters:[5000,7500,15000],
  };
  if (!Object.prototype.hasOwnProperty.call(prizes,format)) {
    return {eligible:false,reason:"unsupported-division-format",divisionFormat:divisionFormat??null,seasonCount:count,prizeAmount:null};
  }
  return {eligible:true,reason:null,divisionFormat:format,seasonCount:count,prizeAmount:prizes[format][count-1]};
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
    return {teamId:teamIdOf(team),teamNum:team?.teamNum??team?.team_num??null,
      seasonId:team?.seasonId??team?.season_id??null,divisionFormat:team?.divisionFormat??team?.division_format??team?.format??null,
      playerNums:fallPlayers,priorTeams,continuityMet:priorTeams.length>0};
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
    const prizeSeasons=countRegionalPrizeSeasons(carriedPriorTeams, team.seasonId??null);
    const teamPrizeTier=team.divisionFormat
      ? calculateRegionalTeamPrizeTier({divisionFormat:team.divisionFormat,seasonCount:prizeSeasons.seasonCount})
      : null;
    const directRankingPoints=pointsByTeam.get(team.teamId)??0;
    const carriedRankingPoints=carriedPriorTeams.reduce((sum,row)=>sum+row.rankingPoints,0);
    return {...team,eligiblePlayers,ineligiblePlayers:team.playerNums.filter(p=>!eligiblePlayers.includes(p)),
      qualifyingSeasonIds:prizeSeasons.seasonIds,qualifyingSeasonCount:prizeSeasons.seasonCount,teamPrizeTier,
      directRankingPoints,carriedRankingPoints,regionalRankingPoints:directRankingPoints+carriedRankingPoints,
      // A Fall roster is the team's event entry. Prior-season continuity is
      // only required to carry that season's ranking credits / prize tier.
      eligible:eligiblePlayers.length>0,carriedPriorTeams};
  }).sort((a,b)=>b.regionalRankingPoints-a.regionalRankingPoints||String(a.teamId).localeCompare(String(b.teamId)));
  return {complete:candidates.length>0,candidates,qualifyingTeam:candidates.find(t=>t.eligible)??null,minimumCommonPlayers,minimumMatches,calendarYear};
}


/**
 * Calculate points per set across the candidate's own and continuity-linked
 * prior team IDs. Award rows may repeat the team-season sets-played total;
 * count that denominator once per team-season and fail closed on conflicts.
 */
export function calculateRegionalPointsPerSetAverage({teamIds=[],rankingPoints=[],calendarYear=null}={}) {
  const eligibleTeamIds=new Set((teamIds??[]).filter(Boolean).map(String));
  const groups=new Map();
  for (const row of rankingPoints??[]) {
    const teamId=teamIdOf(row);
    if (!teamId || !eligibleTeamIds.has(String(teamId))) continue;
    if (calendarYear!=null && Number(row.calendarYear??row.calendar_year)!==Number(calendarYear)) continue;
    const seasonId=row.sourceSeasonId??row.source_season_id??null;
    const rawSets=row.setsPlayed??row.sets_played;
    const setsPlayed=rawSets==null?null:Number(rawSets);
    const points=Number(row.points);
    if (!seasonId) return {complete:false,reason:"missing-source-season",pointsPerSet:null,totalPoints:null,totalSetsPlayed:null,seasons:[]};
    if (!Number.isFinite(points) || points<0) return {complete:false,reason:"invalid-points",pointsPerSet:null,totalPoints:null,totalSetsPlayed:null,seasons:[]};
    const key=`${teamId}::${seasonId}`;
    const group=groups.get(key)??{teamId:String(teamId),seasonId:String(seasonId),points:0,setsPlayed:null};
    if (setsPlayed==null || !Number.isFinite(setsPlayed) || setsPlayed<=0) group.invalidDenominator=true;
    else if (group.setsPlayed!=null && group.setsPlayed!==setsPlayed) group.inconsistentDenominator=true;
    else group.setsPlayed=setsPlayed;
    group.points+=points;
    groups.set(key,group);
  }
  if (!groups.size) return {complete:false,reason:"no-ranking-awards",pointsPerSet:null,totalPoints:0,totalSetsPlayed:0,seasons:[]};
  const seasons=[...groups.values()].sort((a,b)=>a.seasonId.localeCompare(b.seasonId)||a.teamId.localeCompare(b.teamId));
  const invalid=seasons.find(s=>s.invalidDenominator||s.inconsistentDenominator||s.setsPlayed==null);
  if (invalid) return {complete:false,reason:invalid.inconsistentDenominator?"inconsistent-season-denominator":"missing-or-invalid-season-denominator",
    pointsPerSet:null,totalPoints:seasons.reduce((sum,s)=>sum+s.points,0),totalSetsPlayed:null,seasons};
  const totalPoints=seasons.reduce((sum,s)=>sum+s.points,0);
  const totalSetsPlayed=seasons.reduce((sum,s)=>sum+s.setsPlayed,0);
  return {complete:true,reason:null,totalPoints,totalSetsPlayed,pointsPerSet:totalPoints/totalSetsPlayed,seasons};
}

/** Apply points-per-set only when annual Regional ranking points are tied. */
export function rankRegionalByeCandidates(candidates=[],rankingPoints=[],calendarYear=null) {
  const byPoints=new Map();
  for (const candidate of candidates??[]) {
    const points=Number(candidate.regionalRankingPoints??candidate.rankingPoints??0);
    const group=byPoints.get(points)??[];
    const teamIds=[candidate.teamId,...(candidate.priorTeams??[]).map(row=>row.priorTeamId)].filter(Boolean);
    const average=calculateRegionalPointsPerSetAverage({teamIds,rankingPoints,calendarYear});
    group.push({...candidate,regionalRankingPoints:points,pointsPerSet:average,byeTieBreakStatus:"not-needed"});
    byPoints.set(points,group);
  }
  const rankedTeams=[],unresolvedTies=[];
  for (const points of [...byPoints.keys()].sort((a,b)=>b-a)) {
    const group=byPoints.get(points);
    if (group.length===1) { rankedTeams.push(group[0]); continue; }
    if (!group.every(team=>team.pointsPerSet.complete)) {
      const unresolved=group.map(team=>({...team,byeTieBreakStatus:"insufficient-data"}));
      rankedTeams.push(...unresolved);
      unresolvedTies.push({rankingPoints:points,reason:"insufficient-points-per-set-data",teamIds:unresolved.map(team=>team.teamId)});
      continue;
    }
    group.sort((a,b)=>b.pointsPerSet.pointsPerSet-a.pointsPerSet.pointsPerSet);
    for (const team of group) {
      const tiedWith=group.filter(other=>other!==team && other.pointsPerSet.pointsPerSet===team.pointsPerSet.pointsPerSet);
      team.byeTieBreakStatus=tiedWith.length?"still-tied":"resolved";
      team.tiedWith=tiedWith.map(other=>other.teamId);
    }
    for (let i=0;i<group.length;) {
      let j=i+1;
      while(j<group.length && group[j].pointsPerSet.pointsPerSet===group[i].pointsPerSet.pointsPerSet) j++;
      if(j-i>1) unresolvedTies.push({rankingPoints:points,pointsPerSet:group[i].pointsPerSet.pointsPerSet,
        reason:"points-per-set-also-tied",teamIds:group.slice(i,j).map(team=>team.teamId)});
      i=j;
    }
    rankedTeams.push(...group);
  }
  return {rankedTeams,unresolvedTies,complete:unresolvedTies.length===0};
}
