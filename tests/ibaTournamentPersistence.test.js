import { describe, expect, it, vi } from "vitest";
import { persistCompletedIbaTeamChampionship } from "../src/ibaTournamentPersistence";

function createClient() {
  const calls = [];
  const savedEvent = { id: "event-uuid", source_event_id: "284!7329640" };
  const savedEntries = [
    { id: "entry-a", source_team_entry_id: "294!1" },
    { id: "entry-b", source_team_entry_id: "294!2" },
  ];
  const client = {
    from: vi.fn(table => {
      const query = {
        upsert: vi.fn((rows, options) => {
          calls.push({ table, rows, options });
          query.rows = rows;
          return query;
        }),
        select: vi.fn(() => query),
        single: vi.fn(async () => ({ data: savedEvent, error: null })),
      };
      if (table === "iba_team_championship_entries") {
        query.select = vi.fn(async () => ({ data: savedEntries, error: null }));
      }
      if (table === "iba_team_championship_matches") {
        query.upsert = vi.fn((rows, options) => {
          calls.push({ table, rows, options });
          return { then: resolve => resolve({ error: null }) };
        });
      }
      return query;
    }),
  };
  return { client, calls };
}

const event = {
  sourceId: "284!7329640",
  name: "2025 Midwest Championship — Open Championship",
  format: "Open",
  state: "Complete",
  programId: "284",
  programName: "2025 Midwest Championship",
  raw: { source: "fixture" },
};
const entries = [
  { sourceId: "294!1", teamNumber: "12A", name: "Team A", placement: "1st", raw: { id: "294!1" } },
  { sourceId: "294!2", teamNumber: "13", name: "Team B", placement: "2nd", raw: { id: "294!2" } },
];

describe("completed IBA Team Championship persistence", () => {
  it("upserts event, entries, and matches with stable source keys and resolved entry UUIDs", async () => {
    const { client, calls } = createClient();
    const result = await persistCompletedIbaTeamChampionship({
      client, event, entries,
      matches: [{
        sourceId: "A1", bracketId: "188!8107287", matchCode: "A1",
        homeTeamEntryId: "294!1", awayTeamEntryId: "294!2",
        winnerTeamEntryId: "294!1", durationMinutes: 42, isBye: false,
      }],
      importedAt: "2026-12-01T12:00:00.000Z",
    });
    expect(result).toMatchObject({ eventId: "event-uuid", sourceEventId: "284!7329640", entriesUpserted: 2, matchesUpserted: 1 });
    expect(calls.map(call => call.table)).toEqual([
      "iba_team_championship_events", "iba_team_championship_entries", "iba_team_championship_matches",
    ]);
    expect(calls[0].options).toEqual({ onConflict: "source_event_id" });
    expect(calls[2].rows[0]).toMatchObject({
      source_match_id: "188!8107287:A1", home_entry_id: "entry-a",
      away_entry_id: "entry-b", winner_entry_id: "entry-a",
    });
  });

  it("refuses active events before writing anything", async () => {
    const { client, calls } = createClient();
    await expect(persistCompletedIbaTeamChampionship({
      client, event: { ...event, state: "In Progress" }, entries,
    })).rejects.toThrow("Only completed IBA Team Championship events can be imported.");
    expect(calls).toHaveLength(0);
  });

  it("rejects unsupported formats and unresolved match-entry references", async () => {
    const { client } = createClient();
    await expect(persistCompletedIbaTeamChampionship({
      client, event: { ...event, format: "Singles" }, entries,
    })).rejects.toThrow("Unsupported IBA Team Championship format");
    await expect(persistCompletedIbaTeamChampionship({
      client, event, entries,
      matches: [{ sourceId: "A2", homeTeamEntryId: "missing" }],
    })).rejects.toThrow("references an unsaved home team entry");
  });

  it("does not issue empty entry or match upserts", async () => {
    const { client, calls } = createClient();
    const result = await persistCompletedIbaTeamChampionship({ client, event });
    expect(result).toMatchObject({ entriesUpserted: 0, matchesUpserted: 0 });
    expect(calls.map(call => call.table)).toEqual(["iba_team_championship_events"]);
  });
});
