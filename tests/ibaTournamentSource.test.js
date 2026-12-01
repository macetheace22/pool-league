import { describe, expect, it, vi } from "vitest";
import {
  IBA_SCHEDULE_STATES,
  buildIbaTeamChampionshipRefreshPlan,
  createIbaEventImportPlan,
  createIbaTournamentSourceClient,
  normalizeIbaPlacement,
  normalizeIbaScheduleRow,
  normalizeIbaTeamEntry,
} from "../src/ibaTournamentSource";

describe("IBA Team Championship source adapter", () => {
  it("builds an event-scoped bounded completed refresh plan", () => {
    const plan = buildIbaTeamChampionshipRefreshPlan({
      eventId: "284!7329640",
      bracketIds: ["188!8107287", "188!8107287"],
      teamEntryIds: ["294!1", "294!1"],
      active: false,
    });

    expect(plan).toMatchObject({
      eventId: "284!7329640",
      bracketIds: ["188!8107287"],
      teamEntryIds: ["294!1"],
      scheduleStates: ["Complete"],
      refreshMode: "bounded-complete",
    });
  });

  it("adds all schedule states only for an active refresh", () => {
    expect(buildIbaTeamChampionshipRefreshPlan({
      eventId: "284!7329640",
      active: true,
    }).scheduleStates).toEqual([
      "Scheduled",
      "In Progress",
      "Complete",
    ]);
  });

  it("deduplicates plan identifiers and rejects an unscoped event", () => {
    expect(createIbaEventImportPlan({
      eventId: "284!7329640",
      bracketIds: ["a", "a", "", null],
    }).bracketIds).toEqual(["a"]);
    expect(() => createIbaEventImportPlan({ eventId: "" })).toThrow(/event ID is required/i);
  });

  it("creates only the validated event-scoped request families", async () => {
    const calls = [];
    const fetchImpl = vi.fn(async url => {
      calls.push(url);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = createIbaTournamentSourceClient({ fetchImpl });

    await client.getBracket("284!7329640", "188!8107287");
    await client.getSchedule("284!7329640", IBA_SCHEDULE_STATES.complete);
    await client.getRoster("294!team-1");
    await client.getMatchHistory("284!7329640", "294!team-1");

    expect(calls).toHaveLength(4);
    expect(calls[0]).toContain("view=Brackets");
    expect(calls[0]).toContain("bracketId=188%2181057287");
    expect(calls[1]).toContain("view=Schedule");
    expect(calls[1]).toContain("schdView=Complete");
    expect(calls[2]).toContain("/Event/GetRoster?id=294%21team-1");
    expect(calls[3]).toContain("/Event/MatchHistory?id=284%217329640&teamId=294%21team-1");
  });

  it("normalizes completed schedule bye rows without treating them as played wins", () => {
    const row = normalizeIbaScheduleRow({
      matchCode: "B1",
      winnerId: "294!winner",
      duration: 0,
      startTime: "",
      endTime: "",
    });
    expect(row.isBye).toBe(true);
    expect(row.winnerTeamEntryId).toBe("294!winner");
  });

  it("normalizes team entries and published placement ranges without inventing positions", () => {
    expect(normalizeIbaTeamEntry({
      id: "294!team-1",
      teamNum: "76A01",
      teamName: "Example Team",
    })).toMatchObject({
      sourceId: "294!team-1",
      teamNumber: "76A01",
      name: "Example Team",
    });

    expect(normalizeIbaPlacement({
      teamId: "294!team-1",
      placement: "5th/6th",
    })).toMatchObject({
      teamEntryId: "294!team-1",
      placement: "5th/6th",
    });
  });
});
