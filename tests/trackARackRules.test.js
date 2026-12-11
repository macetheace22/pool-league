import { describe, expect, it } from "vitest";
import { resolveTrackARackActiveIndex, resolveTrackARackTurn } from "../src/trackARackRules";

describe("Track-a-Rack turn rules", () => {
  it("retains the turn after a clean made shot", () => {
    const turn = resolveTrackARackTurn({ category: "shot", outcome: "make", opponentTrackingEnabled: true });
    expect(turn).toMatchObject({ turnPassed: false, shouldAutoSwitch: false, turnResult: "retained" });
  });
  it("passes the turn after a miss only when opponent tracking is enabled", () => {
    const off = resolveTrackARackTurn({ category: "shot", outcome: "miss" });
    const on = resolveTrackARackTurn({ category: "shot", outcome: "miss", opponentTrackingEnabled: true });
    expect(off).toMatchObject({ turnPassed: true, shouldAutoSwitch: false, turnResult: "passed" });
    expect(on.shouldAutoSwitch).toBe(true);
  });
  it("treats scratch as a foul and passes the turn", () => {
    expect(resolveTrackARackTurn({ category: "shot", outcome: "make", isScratch: true, opponentTrackingEnabled: true }))
      .toMatchObject({ turnPassed: true, shouldAutoSwitch: true, turnResult: "passed" });
  });
  it("passes the turn on a safety regardless of its result", () => {
    expect(resolveTrackARackTurn({ category: "safety", outcome: "successful", opponentTrackingEnabled: true }).shouldAutoSwitch).toBe(true);
    expect(resolveTrackARackTurn({ category: "safety", outcome: "unsuccessful" }).turnResult).toBe("passed");
  });
  it("does not switch after rack win", () => {
    const turn = resolveTrackARackTurn({ category: "runout", opponentTrackingEnabled: true });
    expect(turn).toMatchObject({ rackWon: true, shouldAutoSwitch: false, turnResult: "rack_won" });
  });
  it("completes a rack when the explicitly confirmed winning ball is made cleanly", () => {
    expect(resolveTrackARackTurn({ category: "shot", outcome: "make", winningBallPocketed: true }))
      .toMatchObject({ rackWon: true, turnResult: "rack_won", shouldAutoSwitch: false });
  });
  it("does not complete a rack when winning-ball confirmation conflicts with a miss or foul", () => {
    expect(resolveTrackARackTurn({ category: "shot", outcome: "miss", winningBallPocketed: true }).rackWon).toBe(false);
    expect(resolveTrackARackTurn({ category: "shot", outcome: "make", winningBallPocketed: true, isFoul: true }).rackWon).toBe(false);
  });
  it("keeps manual player selection when auto-switch is disabled", () => {
    expect(resolveTrackARackActiveIndex(0, 2, { turnPassed: true }, false)).toBe(0);
    expect(resolveTrackARackActiveIndex(0, 2, { turnPassed: true }, true)).toBe(1);
    expect(resolveTrackARackActiveIndex(1, 2, { turnPassed: true }, true)).toBe(0);
  });
});
