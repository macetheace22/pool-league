import { describe, it, expect } from "vitest";
import {
  buildTrackARackPocketedBallRows,
  getTrackARackWinningBallNumber,
  setWinningBallPocketedSelection,
  toggleIdentifiedTrackARackBall,
} from "../src/trackARackBallDetails";

describe("Track-a-Rack winning-ball identification", () => {
  it.each([["8ball", 8], ["9ball", 9], ["10ball", 10]])("uses the correct winning ball for %s", (gameType, expected) => {
    expect(getTrackARackWinningBallNumber(gameType)).toBe(expected);
  });

  it.each([["8ball", 8], ["9ball", 9], ["10ball", 10]])("includes the explicitly confirmed winning ball in %s identification", (gameType, winningBall) => {
    const result = setWinningBallPocketedSelection([1, 2], true, gameType);
    expect(result.winningBallPocketed).toBe(true);
    expect(result.identifiedBalls).toContain(winningBall);
    const rows = buildTrackARackPocketedBallRows(result.identifiedBalls, gameType, result.winningBallPocketed);
    expect(rows.filter(row => row.is_winning_ball).map(row => row.ball_number)).toEqual([winningBall]);
  });

  it("clears the winning-ball flag if the identified winning ball is removed", () => {
    const result = toggleIdentifiedTrackARackBall([1, 8, 3], 8, true, "8ball");
    expect(result.identifiedBalls).toEqual([1, 3]);
    expect(result.winningBallPocketed).toBe(false);
  });

  it("does not infer a win merely because the winning ball is identified", () => {
    const rows = buildTrackARackPocketedBallRows([7, 8], "8ball", false);
    expect(rows.every(row => !row.is_winning_ball)).toBe(true);
  });

  it("keeps Ultimate Pool ball groups generic while recognizing the black 8 as its winning ball", () => {
    expect(getTrackARackWinningBallNumber("ultimate")).toBe(8);
    const rows = buildTrackARackPocketedBallRows([1, 8], "ultimate", true);
    expect(rows.map(row => row.ball_group)).toEqual(["unknown", "unknown"]);
    expect(rows.filter(row => row.is_winning_ball).map(row => row.ball_number)).toEqual([8]);
  });

  it("does not mark any ball as the winner when the game type has no known winning ball", () => {
    const rows = buildTrackARackPocketedBallRows([1, 2], "unknown", true);
    expect(rows.every(row => !row.is_winning_ball)).toBe(true);
  });
});
