import { describe, expect, it } from "vitest";
import { resolveIbaPlayerNumber, resolveIbaTeamNumber } from "../src/ibaTournamentNumberIdentity";

function mockClient(rows) {
  return { from(table) {
    const chain = {
      column: null, value: null,
      select(){return this;},
      eq(column,value){this.column=column;this.value=value;return this;},
      limit(){return Promise.resolve({data:(rows[table]||[]).filter(row=>String(row[this.column])===this.value).slice(0,2),error:null});},
      maybeSingle(){return Promise.resolve({data:(rows[table]||[]).find(row=>String(row[this.column])===this.value)||null,error:null});},
    };
    return chain;
  }};
}

describe("IBA number-based tournament identity", () => {
  it("matches players only by exact player number", async () => {
    const client=mockClient({players:[{num:"123456"}]});
    await expect(resolveIbaPlayerNumber(client,"123456")).resolves.toMatchObject({leaguePlayerNum:"123456",status:"matched"});
    await expect(resolveIbaPlayerNumber(client,"654321")).resolves.toMatchObject({leaguePlayerNum:null,status:"not-in-league"});
    await expect(resolveIbaPlayerNumber(client,"")).resolves.toMatchObject({status:"missing-number"});
  });

  it("matches teams by exact team number only when unique", async () => {
    const client=mockClient({teams:[{id:"team-1",team_num:"76A01"}]});
    await expect(resolveIbaTeamNumber(client,"76A01")).resolves.toMatchObject({leagueTeamId:"team-1",status:"matched"});
    const duplicate=mockClient({teams:[{id:"team-1",team_num:"10"},{id:"team-2",team_num:"10"}]});
    await expect(resolveIbaTeamNumber(duplicate,"10")).resolves.toMatchObject({leagueTeamId:null,status:"ambiguous-number"});
  });

  it("does not fall back to display names", async () => {
    const client=mockClient({players:[],teams:[]});
    await expect(resolveIbaPlayerNumber(client,"same-name")).resolves.toMatchObject({status:"not-in-league"});
    await expect(resolveIbaTeamNumber(client,"same-name")).resolves.toMatchObject({status:"not-in-league"});
  });
});
