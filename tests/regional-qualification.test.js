import { describe, expect, it } from "vitest";
import { buildRegionalFallMatchCounts, buildRegionalQualificationSnapshot, buildRegionalTeamContinuity, calculateRegionalPointsPerSetAverage, calculateRegionalTeamPrizeTier, countCommonPlayers, countRegionalPrizeSeasons, rankRegionalByeCandidates } from "../src/regionalQualification";

describe("Regional Team Championship qualification", () => {
  it("requires four common Fall-roster players for continuity", () => {
    expect(countCommonPlayers(["1","2","3","4","5"],["1","2","3","4","9"])).toBe(4);
    expect(countCommonPlayers(["1","2","3","5"],["1","2","3","4","9"])).toBe(3);
    const rows=buildRegionalTeamContinuity([{teamId:"fall-1",playerNums:["1","2","3","4","5"]}],
      [{teamId:"prior-1",playerNum:"1"},{teamId:"prior-1",playerNum:"2"},{teamId:"prior-1",playerNum:"3"},{teamId:"prior-1",playerNum:"4"},{teamId:"prior-2",playerNum:"1"},{teamId:"prior-2",playerNum:"2"},{teamId:"prior-2",playerNum:"3"}]);
    expect(rows[0].continuityMet).toBe(true); expect(rows[0].priorTeams.map(r=>r.priorTeamId)).toEqual(["prior-1"]);
  });
  it("counts qualifying prior seasons independently, allowing different four-player groups", () => {
    const seasons=countRegionalPrizeSeasons([
      {seasonId:"winter-2026",continuityMet:true,commonPlayers:["1","2","3","4"]},
      {seasonId:"summer-2026",continuityMet:true,commonPlayers:["5","6","7","8"]},
      {seasonId:"summer-2026",continuityMet:true,commonPlayers:["5","6","7","8"]}
    ],"fall-2026");
    expect(seasons).toEqual({seasonIds:["fall-2026","summer-2026","winter-2026"],seasonCount:3});
  });
  it("does not count a prior season without four-player continuity", () => {
    expect(countRegionalPrizeSeasons([
      {seasonId:"winter-2026",continuityMet:true},
      {seasonId:"summer-2026",continuityMet:false}
    ],"fall-2026")).toEqual({seasonIds:["fall-2026","winter-2026"],seasonCount:2});
  });
  it("calculates Open, Advanced, and Masters Regional prize tiers", () => {
    expect([1,2,3].map(seasonCount=>calculateRegionalTeamPrizeTier({divisionFormat:"Open",seasonCount}).prizeAmount))
      .toEqual([2000,3500,5000]);
    expect([1,2,3].map(seasonCount=>calculateRegionalTeamPrizeTier({divisionFormat:"Advanced",seasonCount}).prizeAmount))
      .toEqual([5000,7500,10000]);
    expect([1,2,3].map(seasonCount=>calculateRegionalTeamPrizeTier({divisionFormat:"Masters",seasonCount}).prizeAmount))
      .toEqual([5000,7500,15000]);
    expect(calculateRegionalTeamPrizeTier({divisionFormat:"Unknown",seasonCount:2}).eligible).toBe(false);
    expect(calculateRegionalTeamPrizeTier({divisionFormat:"Open",seasonCount:4}).eligible).toBe(false);
  });
  it("allows a single-season Fall team to qualify without prior-season continuity", () => {
    const s=buildRegionalQualificationSnapshot({
      fallTeams:[{teamId:"fall-open",seasonId:"fall-2026",divisionFormat:"Open",playerNums:["1","2","3","4"]}],
      fallPlayerMatchCounts:[{playerNum:"1",matchCount:4},{playerNum:"2",matchCount:4},{playerNum:"3",matchCount:4},{playerNum:"4",matchCount:4}]
    });
    expect(s.qualifyingTeam?.eligible).toBe(true);
    expect(s.qualifyingTeam?.continuityMet).toBe(false);
    expect(s.qualifyingTeam?.qualifyingSeasonCount).toBe(1);
    expect(s.qualifyingTeam?.teamPrizeTier.prizeAmount).toBe(2000);
  });
  it("uses player identity rather than team names or numbers", () => {
    const s=buildRegionalQualificationSnapshot({fallTeams:[{teamId:"new-team-id",teamNum:"999",playerNums:["1","2","3","4"]}],
      rosterHistory:[{teamId:"old-team-id",teamNum:"111",playerNum:"1"},{teamId:"old-team-id",teamNum:"111",playerNum:"2"},{teamId:"old-team-id",teamNum:"111",playerNum:"3"},{teamId:"old-team-id",teamNum:"111",playerNum:"4"}],
      rankingPoints:[{teamId:"old-team-id",points:20}]});
    expect(s.qualifyingTeam?.teamId).toBe("new-team-id"); expect(s.qualifyingTeam?.carriedRankingPoints).toBe(20);
  });
  it("keeps four-match player eligibility separate from team continuity", () => {
    const s=buildRegionalQualificationSnapshot({fallTeams:[{teamId:"fall-1",playerNums:["1","2","3","4"]}],
      rosterHistory:[{teamId:"prior-1",playerNum:"1"},{teamId:"prior-1",playerNum:"2"},{teamId:"prior-1",playerNum:"3"},{teamId:"prior-1",playerNum:"4"}],
      fallPlayerMatchCounts:[{playerNum:"1",matchCount:4},{playerNum:"2",matchCount:5},{playerNum:"3",matchCount:3},{playerNum:"4",matchCount:0}],
      rankingPoints:[{teamId:"prior-1",points:10}]});
    expect(s.qualifyingTeam?.eligible).toBe(true); expect(s.qualifyingTeam?.eligiblePlayers).toEqual(["1","2"]); expect(s.qualifyingTeam?.regionalRankingPoints).toBe(10);
  });
  it("ranks eligible Fall teams by carried/direct Regional points", () => {
    const s=buildRegionalQualificationSnapshot({fallTeams:[{teamId:"fall-a",teamNum:"A01",playerNums:["1","2","3","4"]},{teamId:"fall-b",teamNum:"B02",playerNums:["5","6","7","8"]}],
      rosterHistory:[{teamId:"prior-a",playerNum:"1"},{teamId:"prior-a",playerNum:"2"},{teamId:"prior-a",playerNum:"3"},{teamId:"prior-a",playerNum:"4"},{teamId:"prior-b",playerNum:"5"},{teamId:"prior-b",playerNum:"6"},{teamId:"prior-b",playerNum:"7"},{teamId:"prior-b",playerNum:"8"}],
      rankingPoints:[{teamId:"prior-a",points:12},{teamId:"prior-b",points:20}]});
    expect(s.qualifyingTeam?.teamId).toBe("fall-b"); expect(s.candidates.map(r=>r.regionalRankingPoints)).toEqual([20,12]);
  });
  it("does not carry points without four common players", () => {
    const s=buildRegionalQualificationSnapshot({fallTeams:[{teamId:"fall-1",playerNums:["1","2","3","4"]}],
      rosterHistory:[{teamId:"prior-1",playerNum:"1"},{teamId:"prior-1",playerNum:"2"},{teamId:"prior-1",playerNum:"3"}],
      fallPlayerMatchCounts:[{playerNum:"1",matchCount:4}],
      rankingPoints:[{teamId:"prior-1",points:100}]});
    expect(s.qualifyingTeam?.teamId).toBe("fall-1");
    expect(s.qualifyingTeam?.continuityMet).toBe(false);
    expect(s.candidates[0].regionalRankingPoints).toBe(0);
  });
  it("limits prior-team continuity to supplied Winter/Summer season IDs", () => {
    const rows=buildRegionalTeamContinuity([{teamId:"fall-1",playerNums:["1","2","3","4"]}],
      ["winter","summer","fall"].flatMap(seasonId=>["1","2","3","4"].map(playerNum=>({teamId:seasonId,seasonId,playerNum}))),4,["winter","summer"]);
    expect(rows[0].priorTeams.map(row=>row.priorTeamId)).toEqual(["summer","winter"]);
  });
  it("limits ranking totals to the requested calendar year", () => {
    const s=buildRegionalQualificationSnapshot({calendarYear:2026,fallTeams:[{teamId:"fall-1",playerNums:["1","2","3","4"]}],
      rosterHistory:["1","2","3","4"].map(playerNum=>({teamId:"winter-1",seasonId:"winter",playerNum})),eligiblePriorSeasonIds:["winter"],
      rankingPoints:[{teamId:"winter-1",calendarYear:2026,points:12},{teamId:"winter-1",calendarYear:2025,points:99}]});
    expect(s.qualifyingTeam?.regionalRankingPoints).toBe(12);
  });
  it("counts distinct completed Fall matches with actual rack participation once per player per match", () => {
    const counts=buildRegionalFallMatchCounts([
      {id:"fall-match-1",season_id:"fall-2026",state:{sets:[
        {playerHome:{num:"1"},playerAway:{num:"2"},racks:[{},{}]},
        {playerHome:{num:"1"},playerAway:{num:"3"},racks:[{}]},
        {playerHome:{num:"4"},playerAway:{num:"5"},racks:[]}
      ]}},
      {id:"fall-match-2",season_id:"fall-2026",state:{sets:[{playerHome:{num:"1"},playerAway:{num:"2"},racks:[{}]}]}},
      {id:"winter-match",season_id:"winter-2026",state:{sets:[{playerHome:{num:"1"},playerAway:{num:"2"},racks:[{}]}]}}
    ],"fall-2026");
    expect(counts).toEqual([
      {playerNum:"1",matchCount:2,matchIds:["fall-match-1","fall-match-2"]},
      {playerNum:"2",matchCount:2,matchIds:["fall-match-1","fall-match-2"]},
      {playerNum:"3",matchCount:1,matchIds:["fall-match-1"]}
    ]);
  });
  it("fails closed when no Fall season ID is supplied for match counting", () => {
    expect(buildRegionalFallMatchCounts([{id:"m1",season_id:"fall",state:{sets:[]}}])).toEqual([]);
  });
});


describe("Regional Team Championship bye tie-break", () => {
  const award=(teamId,seasonId,points,setsPlayed,calendarYear=2026)=>({teamId,sourceSeasonId:seasonId,points,setsPlayed,calendarYear});
  it("calculates total points divided by sets played once per team-season", () => {
    const result=calculateRegionalPointsPerSetAverage({teamIds:["team-a"],calendarYear:2026,rankingPoints:[
      award("team-a","winter",6,100),award("team-a","winter",3,100),award("team-a","summer",4,80)
    ]});
    expect(result.complete).toBe(true); expect(result.totalPoints).toBe(13); expect(result.totalSetsPlayed).toBe(180);
    expect(result.pointsPerSet).toBeCloseTo(13/180); expect(result.seasons).toHaveLength(2);
  });
  it("includes points and denominators from continuity-linked prior teams", () => {
    const result=calculateRegionalPointsPerSetAverage({teamIds:["fall-team","winter-team"],calendarYear:2026,rankingPoints:[
      award("winter-team","winter",12,120),award("fall-team","fall",8,80)
    ]});
    expect(result.complete).toBe(true); expect(result.totalPoints).toBe(20); expect(result.totalSetsPlayed).toBe(200);
    expect(result.pointsPerSet).toBeCloseTo(0.1);
  });
  it("ignores other calendar years", () => {
    const result=calculateRegionalPointsPerSetAverage({teamIds:["team-a"],calendarYear:2026,rankingPoints:[
      award("team-a","winter-2026",10,100,2026),award("team-a","winter-2025",99,10,2025)
    ]});
    expect(result.totalPoints).toBe(10); expect(result.totalSetsPlayed).toBe(100);
  });
  it("fails closed when season or positive sets-played evidence is missing", () => {
    expect(calculateRegionalPointsPerSetAverage({teamIds:["team-a"],rankingPoints:[{teamId:"team-a",points:5,setsPlayed:20,calendarYear:2026}]}).complete).toBe(false);
    expect(calculateRegionalPointsPerSetAverage({teamIds:["team-a"],rankingPoints:[award("team-a","winter",5,0)]}).complete).toBe(false);
    expect(calculateRegionalPointsPerSetAverage({teamIds:["team-a"],rankingPoints:[award("team-a","winter",5,null)]}).complete).toBe(false);
  });
  it("fails closed when award rows disagree on the same team-season denominator", () => {
    const result=calculateRegionalPointsPerSetAverage({teamIds:["team-a"],rankingPoints:[
      award("team-a","winter",5,100),award("team-a","winter",3,90)
    ]});
    expect(result.complete).toBe(false); expect(result.reason).toBe("inconsistent-season-denominator");
  });
  it("uses points per set only to break an exact annual-points tie", () => {
    const ranked=rankRegionalByeCandidates([
      {teamId:"team-a",regionalRankingPoints:20},{teamId:"team-b",regionalRankingPoints:20},{teamId:"team-c",regionalRankingPoints:18}
    ],[
      award("team-a","winter",10,100),award("team-a","fall",10,100),
      award("team-b","winter",10,50),award("team-b","fall",10,50),award("team-c","fall",18,90)
    ],2026);
    expect(ranked.rankedTeams.map(team=>team.teamId)).toEqual(["team-b","team-a","team-c"]);
    expect(ranked.rankedTeams[0].byeTieBreakStatus).toBe("resolved"); expect(ranked.unresolvedTies).toEqual([]);
  });
  it("does not invent an order when tied teams lack denominator evidence", () => {
    const ranked=rankRegionalByeCandidates([{teamId:"team-a",regionalRankingPoints:20},{teamId:"team-b",regionalRankingPoints:20}],
      [award("team-a","winter",20,100)],2026);
    expect(ranked.rankedTeams.map(team=>team.teamId)).toEqual(["team-a","team-b"]);
    expect(ranked.unresolvedTies).toHaveLength(1);
    expect(ranked.rankedTeams.every(team=>team.byeTieBreakStatus==="insufficient-data")).toBe(true);
  });
  it("preserves a tie when points-per-set averages are also equal", () => {
    const ranked=rankRegionalByeCandidates([{teamId:"team-a",regionalRankingPoints:20},{teamId:"team-b",regionalRankingPoints:20}],
      [award("team-a","winter",20,100),award("team-b","winter",20,100)],2026);
    expect(ranked.unresolvedTies[0].reason).toBe("points-per-set-also-tied");
  });
});


describe("Regional qualification Supabase data adapter", () => {
  function fakeClient(tables) {
    return {
      from(table) {
        let rows=[...(tables[table]??[])];
        const query={
          select(){return query;},
          eq(field,value){rows=rows.filter(row=>String(row[field])===String(value));return query;},
          in(field,values){const allowed=new Set(values.map(String));rows=rows.filter(row=>allowed.has(String(row[field])));return query;},
          then(resolve,reject){return Promise.resolve({data:rows,error:null}).then(resolve,reject);}
        };
        return query;
      }
    };
  }
  const tables={
    seasons:[
      {id:"winter-2026",type:"Winter",year:2026},
      {id:"summer-2026",type:"Summer",year:2026},
      {id:"fall-2026",type:"Fall",year:2026},
      {id:"fall-2025",type:"Fall",year:2025}
    ],
    divisions:[
      {id:"dw",season_id:"winter-2026",format:"Open"},{id:"ds",season_id:"summer-2026",format:"Open"},
      {id:"df",season_id:"fall-2026",format:"Open"},{id:"dold",season_id:"fall-2025",format:"Open"}
    ],
    teams:[
      {id:"tw",division_id:"dw",team_num:"W01",is_bye:false},
      {id:"ts",division_id:"ds",team_num:"S01",is_bye:false},
      {id:"tf",division_id:"df",team_num:"F01",is_bye:false},
      {id:"bye",division_id:"df",team_num:"F02",is_bye:true},
      {id:"old",division_id:"dold",team_num:"O01",is_bye:false}
    ],
    rosters:["1","2","3","4","5"].map(player_num=>({team_id:"tf",player_num})),
    player_team_roster_history:["1","2","3","4"].flatMap(player_num=>[
      {team_id:"tw",division_id:"dw",player_num},
      {team_id:"ts",division_id:"ds",player_num}
    ]),
    completed_matches:[
      {id:"m1",season_id:"fall-2026",is_makeup_pending:false,state:{sets:[{playerHome:{num:"1"},playerAway:{num:"2"},racks:[{}]}]}},
      {id:"m2",season_id:"fall-2026",is_makeup_pending:false,state:{sets:[{playerHome:{num:"1"},playerAway:{num:"2"},racks:[{}]}]}},
      {id:"pending",season_id:"fall-2026",is_makeup_pending:true,state:{sets:[{playerHome:{num:"1"},playerAway:{num:"2"},racks:[{}]}]}}
    ],
    regional_ranking_points:[
      {id:"p1",team_id:"tw",calendar_year:2026,source_season_id:"winter-2026",points:6,sets_played:100},
      {id:"p2",team_id:"ts",calendar_year:2026,source_season_id:"summer-2026",points:4,sets_played:80},
      {id:"old-p",team_id:"old",calendar_year:2025,source_season_id:"fall-2025",points:99,sets_played:10}
    ]
  };
  it("resolves season-scoped roster history and assembles Fall qualification inputs", async () => {
    const {loadRegionalQualificationInputs}=await import("../src/regionalData");
    const result=await loadRegionalQualificationInputs(fakeClient(tables),{calendarYear:2026,fallSeasonId:"fall-2026"});
    expect(result.eligiblePriorSeasonIds).toEqual(["winter-2026","summer-2026"]);
    expect(result.fallTeams).toEqual([{teamId:"tf",teamNum:"F01",seasonId:"fall-2026",divisionFormat:"Open",playerNums:["1","2","3","4","5"]}]);
    expect(result.rosterHistory).toHaveLength(8);
    expect(result.rosterHistory.every(row=>["winter-2026","summer-2026"].includes(row.seasonId))).toBe(true);
    expect(result.fallPlayerMatchCounts.find(row=>row.playerNum==="1").matchCount).toBe(2);
    expect(result.qualification.candidates[0].carriedRankingPoints).toBe(10);
    expect(result.qualification.candidates[0].priorTeams).toHaveLength(2);
    expect(result.qualification.candidates[0].qualifyingSeasonIds).toEqual(["fall-2026","summer-2026","winter-2026"]);
    expect(result.qualification.candidates[0].qualifyingSeasonCount).toBe(3);
    expect(result.qualification.candidates[0].teamPrizeTier).toEqual({
      eligible:true,reason:null,divisionFormat:"open",seasonCount:3,prizeAmount:5000
    });
    expect(result.rankingPoints).toHaveLength(2);
  });
  it("rejects a non-Fall or wrong-year selected season", async () => {
    const {loadRegionalQualificationInputs}=await import("../src/regionalData");
    await expect(loadRegionalQualificationInputs(fakeClient(tables),{calendarYear:2026,fallSeasonId:"fall-2025"}))
      .rejects.toThrow("not a Fall season");
    await expect(loadRegionalQualificationInputs(fakeClient(tables),{calendarYear:2026,fallSeasonId:"winter-2026"}))
      .rejects.toThrow("not a Fall season");
  });
  it("requires explicit year and Fall season", async () => {
    const {loadRegionalQualificationInputs}=await import("../src/regionalData");
    await expect(loadRegionalQualificationInputs(fakeClient(tables),{fallSeasonId:"fall-2026"})).rejects.toThrow("calendar year");
    await expect(loadRegionalQualificationInputs(fakeClient(tables),{calendarYear:2026})).rejects.toThrow("Fall season");
  });
});
