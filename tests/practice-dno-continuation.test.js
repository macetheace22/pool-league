import { describe, expect, it } from "vitest";
import { prepareNextDnoMatchSession } from "../src/practiceDnoContinuation.js";

describe("DNO continuation session reset", () => {
  it("clears prior match results while preserving progression and opponent setup", () => {
    const previous = { practiceType: "opponent", opponentName: "Jeff Shaefer", opponentPlayerNum: "12345", gameType: "8ball", betMode: "double_or_nothing", betAmount: "40", dnoStartingAmount: 20, dnoProgressionAmount: 80, dnoProgressionId: "progression-1", gameId: "old", myScore: 81, opponentScore: 34, winner: "me", gameLog: [{ gameNumber: 1 }], completedAt: "2026-12-05T05:28:41.662Z", alreadyCompleted: true, closedWinner: "me", matchOutcome: "current_score", dnoProgressionEnded: false, myPts: "15", oppPts: "5", viewerPerspective: "shared", practiceCreatorProfileId: "old-creator" };
    const next = prepareNextDnoMatchSession(previous);
    expect(next).toMatchObject({ opponentName: "Jeff Shaefer", opponentPlayerNum: "12345", gameType: "8ball", betMode: "double_or_nothing", betAmount: "40", dnoStartingAmount: 20, dnoProgressionAmount: 80, dnoProgressionId: "progression-1", gameId: null, myScore: 0, opponentScore: 0, winner: null, gameLog: [], completedAt: null, alreadyCompleted: false, closedWinner: null, matchOutcome: null, dnoProgressionEnded: false, myPts: "", oppPts: "", viewerPerspective: "creator", practiceCreatorProfileId: null });
  });
  it("does not mutate the completed match", () => {
    const previous = { gameId: "old", myScore: 81, opponentScore: 34, gameLog: [{ gameNumber: 1 }] };
    const next = prepareNextDnoMatchSession(previous);
    expect(previous.myScore).toBe(81);
    expect(next.gameId).toBeNull();
    expect(next.myScore).toBe(0);
    expect(next.gameLog).toEqual([]);
  });
});
