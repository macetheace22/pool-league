export function nextDnoWagerAmount({ progressionAmount, startingAmount, fallbackAmount = 0 } = {}) {
  const earned = Number(progressionAmount ?? 0);
  const starting = Number(startingAmount ?? fallbackAmount ?? 0);
  return Math.abs(earned) >= 0.005 ? Math.abs(earned) * 2 : starting;
}

export function prepareNextDnoMatchSession(session, nextGameId = null, authoritativeProgression = null) {
  const {
    myScore, opponentScore, winner, gameLog, completedAt, alreadyCompleted,
    closedWinner, matchOutcome, dnoProgressionEnded, myPts, oppPts,
    ...progressionAndSetup
  } = session ?? {};
  // The persisted progression is authoritative. The completed-game RPC can
  // be idempotent and return a null per-game result, while the local session
  // still contains the prior wager's balance.
  const progressionAmount = authoritativeProgression
    ? Number(authoritativeProgression.current_earned ?? 0)
    : Number(session?.dnoProgressionAmount ?? 0);
  const startingAmount = Number(authoritativeProgression?.starting_amount ?? session?.dnoStartingAmount ?? session?.betAmount ?? 0);
  const nextWager = nextDnoWagerAmount({
    progressionAmount,
    startingAmount,
    fallbackAmount: session?.betAmount,
  });
  return {
    ...progressionAndSetup,
    dnoProgressionAmount: progressionAmount,
    dnoStartingAmount: startingAmount,
    betAmount: String(nextWager),
    effectiveBetAmount: nextWager,
    gameId: nextGameId, myScore: 0, opponentScore: 0, winner: null, gameLog: [],
    completedAt: null, alreadyCompleted: false, closedWinner: null,
    matchOutcome: null, dnoProgressionEnded: false, myPts: "", oppPts: "",
    viewerPerspective: "creator", practiceCreatorProfileId: null,
  };
}
