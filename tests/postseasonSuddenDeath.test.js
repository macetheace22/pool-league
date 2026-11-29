import { describe, expect, it } from "vitest";
import { canOfferPostseasonSuddenDeath, createPostseasonSuddenDeathState } from "../src/postseasonSuddenDeath.js";
import { liveSetDisposition } from "../src/liveSetDisposition.js";

function playoffMatch(overrides = {}) {
  return {
    phase: "live",
    isPlayoff: true,
    schedulePairingId: "pairing-1",
    sets: [
      { setNum: 1, complete: true, winnerSlot: "home", racks: [{ home: 50, away: 20 }] },
      { setNum: 2, complete: false, winnerSlot: null, racks: [] },
      { setNum: 3, complete: false, winnerSlot: null, racks: [] },
      { setNum: 4, complete: false, winnerSlot: null, racks: [] },
      { setNum: 5, complete: false, winnerSlot: null, racks: [] },
    ],
    ...overrides,
  };
}

describe("postseason sudden death", () => {
  it("is offered only for a scheduled playoff match with completed sets and a clear winner", () => {
    expect(canOfferPostseasonSuddenDeath(playoffMatch(), "home")).toBe(true);
    expect(canOfferPostseasonSuddenDeath(playoffMatch(), null)).toBe(false);
    expect(canOfferPostseasonSuddenDeath(playoffMatch({ isPlayoff: false }), "home")).toBe(false);
    expect(canOfferPostseasonSuddenDeath(playoffMatch({ schedulePairingId: null }), "home")).toBe(false);
    expect(canOfferPostseasonSuddenDeath(playoffMatch({ makeup: {} }), "home")).toBe(false);
  });

  it("requires a completed set and does not offer early finish after all five sets", () => {
    const noSets = playoffMatch({ sets: playoffMatch().sets.map(set => ({ ...set, complete: false })) });
    const allSets = playoffMatch({ sets: playoffMatch().sets.map(set => ({ ...set, complete: true })) });
    expect(canOfferPostseasonSuddenDeath(noSets, "home")).toBe(false);
    expect(canOfferPostseasonSuddenDeath(allSets, "home")).toBe(false);
  });

  it("blocks sudden death when an incomplete set has players assigned even before the first rack", () => {
    const assigned = playoffMatch({
      sets: playoffMatch().sets.map((set, index) => index === 1 ? { ...set, playerHome: { num: "1" }, playerAway: { num: "2" } } : set),
    });
    expect(canOfferPostseasonSuddenDeath(assigned, "home")).toBe(false);
  });

  it("blocks sudden death when an incomplete set has players assigned even before the first rack", () => {
    const assigned = playoffMatch({
      sets: playoffMatch().sets.map((set, index) => index === 1 ? { ...set, playerHome: { num: "1" }, playerAway: { num: "2" } } : set),
    });
    expect(canOfferPostseasonSuddenDeath(assigned, "home")).toBe(false);
  });

  it("blocks sudden death while any set has racks in progress", () => {
    const active = playoffMatch({
      sets: playoffMatch().sets.map((set, index) => index === 1 ? { ...set, racks: [{ home: 10, away: 5 }] } : set),
    });
    expect(canOfferPostseasonSuddenDeath(active, "home")).toBe(false);
  });

  it("marks every remaining set unplayed and enters the existing confirmation phase", () => {
    const original = playoffMatch({ confirmedHome: true, confirmedAway: true, submissionReady: true });
    const result = createPostseasonSuddenDeathState(original, "home", "2026-11-29T18:00:00.000Z");
    expect(result.phase).toBe("confirm");
    expect(result.earlyFinish).toEqual({
      type: "postseason_sudden_death",
      initiatedBy: "home",
      initiatedAt: "2026-11-29T18:00:00.000Z",
    });
    expect(result.sets[0]).toBe(original.sets[0]);
    expect(result.sets.slice(1).every(set => !set.complete && set.unplayed)).toBe(true);
    expect(result.confirmedHome).toBe(false);
    expect(result.confirmedAway).toBe(false);
    expect(result.submissionReady).toBe(false);
    expect(result.disputedBy).toBeNull();
    expect(liveSetDisposition(result.sets[1])).toBe("UNPLAYED");
  });
});
