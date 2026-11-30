import { describe, expect, it } from "vitest";
import { buildRegionalFallMatchCounts, buildRegionalQualificationSnapshot, buildRegionalTeamContinuity, countCommonPlayers } from "../src/regionalQualification";

describe("Regional Team Championship qualification", () => {
  it("requires four common Fall-roster players for continuity", () => {
    expect(countCommonPlayers(["1","2","3","4","5"],["1","2","3","4","9"])).toBe(4);
    expect(countCommonPlayers(["1","2","3","5"],["1","2","3","4","9"])).toBe(3);
    const rows=buildRegionalTeamContinuity([{teamId:"fall-1",playerNums:["1","2","3","4","5"]}],
      [{teamId:"prior-1",playerNum:"1"},{teamId:"prior-1",playerNum:"2"},{teamId:"prior-1",playerNum:"3"},{teamId:"prior-1",playerNum:"4"},{teamId:"prior-2",playerNum:"1"},{teamId:"prior-2",playerNum:"2"},{teamId:"prior-2",playerNum:"3"}]);
    expect(rows[0].continuityMet).toBe(true); expect(rows[0].priorTeams.map(r=>r.priorTeamId)).toEqual(["prior-1"]);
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
      rankingPoints:[{teamId:"prior-1",points:100}]});
    expect(s.qualifyingTeam).toBeNull(); expect(s.candidates[0].regionalRankingPoints).toBe(0);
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
