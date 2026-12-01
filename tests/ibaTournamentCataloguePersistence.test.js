import { describe, expect, it, vi } from "vitest";
import { persistIbaTournamentCatalogueScan } from "../src/ibaTournamentCataloguePersistence";

function mockClient(existingIds = []) {
  const calls = [];
  const client = { from(table) {
    const chain = {
      _table: table, _op: "select", _values: null, _filters: [],
      insert(values){this._op="insert";this._values=values;return this;},
      upsert(values,options){this._op="upsert";this._values=values;this._options=options;return this;},
      update(values){this._op="update";this._values=values;return this;},
      select(){this._select=true;return this;},
      eq(key,value){this._filters.push([key,value]);return this;},
      maybeSingle(){return Promise.resolve({data:existingIds.includes(this._values?.source_event_id)?{id:"existing"}:null,error:null});},
      single(){calls.push({table:this._table,op:this._op,values:this._values,filters:this._filters});return Promise.resolve({data:{id:"scan-1"},error:null});},
      then(resolve){calls.push({table:this._table,op:this._op,values:this._values,filters:this._filters});return Promise.resolve({data:[],error:null}).then(resolve);},
    };return chain;
  }};
  return {client,calls};
}

describe("IBA catalogue reconciliation", () => {
  it("upserts events and records a successful scan without deleting imported data", async () => {
    const {client,calls}=mockClient();
    const result=await persistIbaTournamentCatalogueScan({client,events:[{eventId:"284!1",eventName:"Open Championship",eventType:"Team Championship",programName:"2025 Midwest Championship",programYear:2025,format:"Team",state:"completed"}],complete:false});
    expect(result).toMatchObject({eventsSeen:1,eventsAdded:1,eventsMarkedUnlisted:0,catalogueComplete:false});
    expect(calls.some(call=>call.table==="iba_tournament_events"&&call.op==="upsert")).toBe(true);
    expect(calls.some(call=>call.op==="delete")).toBe(false);
  });

  it("does not reconcile missing events when the source catalogue is incomplete", async () => {
    const {client,calls}=mockClient();
    await persistIbaTournamentCatalogueScan({client,events:[{eventId:"284!1",eventName:"Open",eventType:"Team Championship"}],complete:false});
    expect(calls.some(call=>call.table==="iba_tournament_events"&&call.op==="update"&&call.values?.is_listed_on_iba===false)).toBe(false);
  });

  it("does not accept empty or duplicate catalogues", async () => {
    const {client}=mockClient();
    await expect(persistIbaTournamentCatalogueScan({client,events:[]})).rejects.toThrow(/non-empty/);
    await expect(persistIbaTournamentCatalogueScan({client,events:[{eventId:"1"},{eventId:"1"}]})).rejects.toThrow(/duplicate/);
  });
});
