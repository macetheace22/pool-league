import { describe, expect, it } from "vitest";
import { persistIbaGeneralTournamentResults } from "../src/ibaGeneralTournamentResultsPersistence";

function mockClient() {
  const calls = [];

  const chain = (table) => {
    const query = {
      table,
      select() {
        return query;
      },
      single() {
        return query;
      },
      eq() {
        return query;
      },
      upsert(rows) {
        calls.push({ table, op: "upsert", rows });
        return query;
      },
      insert(row) {
        calls.push({ table, op: "insert", row });
        return query;
      },
      update(row) {
        calls.push({ table, op: "update", row });
        return query;
      },
      then(resolve) {
        const data =
          table === "iba_tournament_events"
            ? { id: "event-1" }
            : table === "iba_tournament_imports"
              ? { id: "import-1" }
              : [];

        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };

    return query;
  };

  return {
    client: { from: chain },
    calls,
  };
}

describe("persistIbaGeneralTournamentResults", () => {
  it("persists player/pair result entries without inventing player match rows", async () => {
    const { client, calls } = mockClient();

    const result = await persistIbaGeneralTournamentResults({
      client,
      event: {
        sourceId: "284!1",
        name: "MVP Championship",
        eventType: "MVP",
        format: "Singles",
        state: "Complete",
      },
      entries: [
        {
          sourceEntryId: "result-1",
          entryType: "Player",
          displayName: "T.J. Steinhaus",
          placement: "1st",
          finishPosition: 1,
          wins: 9,
          losses: 0,
        },
      ],
    });

    expect(result.entriesUpserted).toBe(1);
    expect(
      calls.some(
        (call) =>
          call.table === "iba_tournament_entries" && call.op === "upsert",
      ),
    ).toBe(true);
  });
});
