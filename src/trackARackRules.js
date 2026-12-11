// Turn resolution for Track-a-Rack. Keep this pure so league and practice use
// exactly the same rules and can be regression-tested without rendering React.
export function isTrackARackSupported(gameType) {
  return ["8ball", "9ball", "10ball", "ultimate"].includes(gameType);
}

export function supportsTrackARackBallIdentification(gameType) {
  // Ultimate Pool uses red/yellow groups rather than numbered solid/stripe balls.
  // Count-based tracking is supported, but the numbered-ball picker is not.
  return ["8ball", "9ball", "10ball"].includes(gameType);
}

export function resolveTrackARackTurn({ category, outcome, isFoul = false, isScratch = false, winningBallPocketed = false, opponentTrackingEnabled = false }) {
  const safety = category === "safety";
  const rackWon = category === "runout" || category === "break_and_run" || category === "rack_won"
    || (winningBallPocketed && outcome === "make" && !isFoul && !isScratch);
  const turnPassed = safety || outcome === "miss" || isFoul || isScratch;
  return {
    rackWon,
    turnPassed,
    shouldAutoSwitch: !rackWon && turnPassed && opponentTrackingEnabled,
    turnResult: rackWon ? "rack_won" : turnPassed ? "passed" : "retained",
  };
}

export function resolveTrackARackActiveIndex(currentIndex, playerCount, turn, opponentTrackingEnabled) {
  if (!opponentTrackingEnabled || !turn?.turnPassed || turn?.rackWon || playerCount < 2) return currentIndex;
  return currentIndex === 0 ? 1 : 0;
}
