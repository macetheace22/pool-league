import { describe, expect, it } from "vitest";
import {
  validateImportRequest,
  validateSourceFetchRequest,
} from "../api/iba-team-championship-import";

describe("IBA Team Championship import endpoint contracts", () => {
  it("requires a selected event and bounded, unique bracket IDs", () => {
    const request = { eventId: "284!7329640", bracketIds: ["188!8107287"] };
    expect(validateSourceFetchRequest(request)).toEqual(request);
    expect(validateImportRequest(request)).toEqual(request);

    expect(() => validateSourceFetchRequest({ eventId: "284!7329640", bracketIds: [] }))
      .toThrow("At least one confirmed bracket ID");
    expect(() => validateImportRequest({ eventId: "284!7329640", bracketIds: [] }))
      .toThrow("At least one confirmed bracket ID");
    expect(() => validateSourceFetchRequest({
      eventId: "284!7329640", bracketIds: ["188!8107287", "188!8107287"],
    })).toThrow("Duplicate IBA bracket IDs");
    expect(() => validateSourceFetchRequest({
      eventId: "https://bad.example", bracketIds: ["188!8107287"],
    })).toThrow("valid IBA event ID");
    expect(() => validateImportRequest({
      eventId: "284!7329640", bracketIds: Array.from({ length: 13 }, (_, i) => "188!" + i),
    })).toThrow("no more than 12 IBA bracket IDs");
  });

  it("accepts only selected source identifiers, not browser-supplied normalized rows", () => {
    const request = {
      eventId: "284!7329640",
      bracketIds: ["188!8107287"],
      entries: [{ sourceId: "forged-entry" }],
      matches: [{ sourceId: "forged-match" }],
      capture: { eventId: "forged-event" },
    };
    expect(validateImportRequest(request)).toEqual({
      eventId: "284!7329640",
      bracketIds: ["188!8107287"],
    });
  });

  it("rejects missing event identity and malformed bracket identifiers", () => {
    expect(() => validateImportRequest({ bracketIds: ["188!8107287"] }))
      .toThrow("valid IBA event ID");
    expect(() => validateImportRequest({ eventId: "284!7329640", bracketIds: ["<bad>"] }))
      .toThrow("valid IBA bracket ID");
  });
});
