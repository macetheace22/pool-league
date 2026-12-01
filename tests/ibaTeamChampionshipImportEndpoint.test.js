import { describe, expect, it } from "vitest";
import {
  validateCompletedImportPayload,
  validateSourceFetchRequest,
} from "../api/iba-team-championship-import";

describe("IBA Team Championship import endpoint contracts", () => {
  it("requires a selected event and bounded, unique bracket IDs", () => {
    expect(validateSourceFetchRequest({
      eventId: "284!7329640",
      bracketIds: ["188!8107287"],
    })).toEqual({ eventId: "284!7329640", bracketIds: ["188!8107287"] });

    expect(() => validateSourceFetchRequest({ eventId: "284!7329640", bracketIds: [] }))
      .toThrow("At least one confirmed bracket ID");
    expect(() => validateSourceFetchRequest({
      eventId: "284!7329640", bracketIds: ["188!8107287", "188!8107287"],
    })).toThrow("Duplicate IBA bracket IDs");
    expect(() => validateSourceFetchRequest({
      eventId: "https://bad.example", bracketIds: ["188!8107287"],
    })).toThrow("valid IBA event ID");
  });

  it("requires a matching completed source capture before accepting normalized rows", () => {
    const payload = {
      event: { sourceId: "284!7329640", name: "Open Championship", format: "Open", state: "Complete" },
      entries: [{ sourceId: "294!1" }],
      matches: [],
      capture: {
        eventId: "284!7329640",
        scheduleState: "Complete",
        bracketIds: ["188!8107287"],
        eventDetails: { text: "<html>event</html>" },
        brackets: [{ bracketId: "188!8107287", response: { text: "<html>bracket</html>" } }],
        schedule: { text: "<html>schedule</html>" },
      },
    };
    expect(validateCompletedImportPayload(payload)).toMatchObject({
      event: payload.event, entries: payload.entries, matches: payload.matches,
    });
    expect(() => validateCompletedImportPayload({
      ...payload, event: { ...payload.event, state: "In Progress" },
    })).toThrow("Only completed IBA Team Championship events");
    expect(() => validateCompletedImportPayload({
      ...payload, capture: { ...payload.capture, eventId: "wrong-event" },
    })).toThrow("matching completed-event source capture");
    expect(() => validateCompletedImportPayload({
      ...payload, capture: { ...payload.capture, brackets: [] },
    })).toThrow("matching completed-event source capture");
  });

  it("rejects oversized child collections and invalid entry identities", () => {
    expect(() => validateCompletedImportPayload({
      event: { sourceId: "284!7329640", state: "Complete" },
      entries: Array.from({ length: 101 }, (_, i) => ({ sourceId: String(i) })),
      matches: [],
      capture: {},
    })).toThrow("no more than 100 team entries");
  });
});
