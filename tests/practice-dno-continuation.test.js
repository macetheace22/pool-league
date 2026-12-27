import { describe, expect, it } from "vitest";
import { nextDnoWagerAmount, prepareNextDnoMatchSession } from "../src/practiceDnoContinuation.js";

describe("DNO continuation session reset", () => {
  it("clears prior match results while preserving progression and opponent setup", () => {
    const previous = { practiceType: "opponent", opponentName: "Jason Phad", opponentPlayerNum: "12345", gameType: "8ball", betMode: "double_or_nothing", betAmount: "80", dnoStartingAmount: 20, dnoProgressionAmount: 40, dnoProgressionId: "progression-1", gameId: "old", myScore: 81, opponentScore: 34, winner: "me", gameLog: [{ gameNumber: 1 }], completedAt: "2026-12-05T05:28:41.662Z", alreadyCompleted: true, closedWinner: "me", matchOutcome: "current_score", dnoProgressionEnded: false, myPts: "15", oppPts: "5", viewerPerspective: "shared", practiceCreatorProfileId: "old-creator" };
    const next = prepareNextDnoMatchSession(previous, "next-match-id");
    expect(next).toMatchObject({ opponentName: "Jason Phad", opponentPlayerNum: "12345", gameType: "8ball", betMode: "double_or_nothing", betAmount: "80", dnoStartingAmount: 20, dnoProgressionAmount: 40, dnoProgressionId: "progression-1", gameId: "next-match-id", myScore: 0, opponentScore: 0, winner: null, gameLog: [], completedAt: null, alreadyCompleted: false, closedWinner: null, matchOutcome: null, dnoProgressionEnded: false, myPts: "", oppPts: "", viewerPerspective: "creator", practiceCreatorProfileId: null });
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

describe("DNO next wager", () => {
  it("doubles the absolute progression amount after a win or loss", () => {
    expect(nextDnoWagerAmount({ progressionAmount: 20, startingAmount: 20 })).toBe(40);
    expect(nextDnoWagerAmount({ progressionAmount: -20, startingAmount: 20 })).toBe(40);
    expect(nextDnoWagerAmount({ progressionAmount: 40, startingAmount: 20 })).toBe(80);
    expect(nextDnoWagerAmount({ progressionAmount: 0, startingAmount: 20 })).toBe(20);
  });

  it("uses the refreshed progression balance instead of a stale completed-session balance", () => {
    const staleSession = {
      betAmount: "40", effectiveBetAmount: 40,
      dnoStartingAmount: 20, dnoProgressionAmount: -20,
      dnoProgressionId: "progression-1", gameId: "completed-match",
    };
    const next = prepareNextDnoMatchSession(staleSession, "next-match-id", {
      id: "progression-1", starting_amount: 20, current_earned: 0,
    });
    expect(next.dnoProgressionAmount).toBe(0);
    expect(next.betAmount).toBe("20");
    expect(next.effectiveBetAmount).toBe(20);
    expect(next.gameId).toBe("next-match-id");
  });

  it("does not use a stale individual-match wager as the progression starting amount", () => {
    const resumedThirdMatch = prepareNextDnoMatchSession({
      betAmount: "40",
      dnoStartingAmount: 20,
      dnoProgressionAmount: -20,
      dnoProgressionId: "progression-1",
      gameId: "third-match",
    }, "fourth-match", {
      id: "progression-1",
      starting_amount: 20,
      current_earned: 0,
    });
    expect(resumedThirdMatch.dnoProgressionAmount).toBe(0);
    expect(resumedThirdMatch.betAmount).toBe("20");
    expect(resumedThirdMatch.effectiveBetAmount).toBe(20);
  });

  it("resets to the initial wager after a win followed by a loss", () => {
    const startingAmount = 20;
    const balancesAfterMatches = [20, 0];
    const nextWagers = balancesAfterMatches.map(progressionAmount =>
      nextDnoWagerAmount({ progressionAmount, startingAmount })
    );
    expect(nextWagers).toEqual([40, 20]);

    const thirdMatch = prepareNextDnoMatchSession({
      betAmount: "40", dnoStartingAmount: startingAmount, dnoProgressionAmount: -20,
      dnoProgressionId: "progression-1", gameId: "second-match",
    }, "third-match", {
      id: "progression-1", starting_amount: startingAmount, current_earned: 0,
    });
    expect(thirdMatch.dnoProgressionAmount).toBe(0);
    expect(thirdMatch.betAmount).toBe("20");
    expect(thirdMatch.effectiveBetAmount).toBe(20);
    expect(thirdMatch.dnoProgressionId).toBe("progression-1");
    expect(thirdMatch.gameId).toBe("third-match");
  });

  it("sets the next session wager from the persisted nonzero progression amount", () => {
    const next = prepareNextDnoMatchSession({
      betAmount: "20", dnoStartingAmount: 20, dnoProgressionAmount: 20,
      dnoProgressionId: "progression-1", gameId: "completed-match",
    }, null, { id: "progression-1", starting_amount: 20, current_earned: 20 });
    expect(next.betAmount).toBe("40");
    expect(next.effectiveBetAmount).toBe(40);
    expect(next.dnoProgressionAmount).toBe(20);
    expect(next.dnoProgressionId).toBe("progression-1");
    expect(next.gameId).toBeNull();
  });
});

describe("DNO continuation resume identity", () => {
  it("assigns the newly persisted match ID to the next session", () => {
    const next = prepareNextDnoMatchSession({
      practiceType: "opponent",
      opponentName: "Jason Phad",
      betMode: "double_or_nothing",
      betAmount: "20",
      dnoStartingAmount: 20,
      dnoProgressionAmount: 20,
      dnoProgressionId: "progression-1",
      gameId: "completed-match",
    }, "next-match-id");

    expect(next.gameId).toBe("next-match-id");
    expect(next.betAmount).toBe("40");
    expect(next.dnoProgressionId).toBe("progression-1");
    expect(next.myScore).toBe(0);
    expect(next.opponentScore).toBe(0);
  });
});
