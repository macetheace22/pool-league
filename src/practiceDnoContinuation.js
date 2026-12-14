export function nextDnoWagerAmount({ progressionAmount, startingAmount, fallbackAmount = 0 } = {}) {
  const earned = Number(progressionAmount ?? 0);
  const starting = Number(startingAmount ?? fallbackAmount ?? 0);
  return earned !== 0 ? Math.abs(earned) * 2 : starting;
}

export function prepareNextDnoMatchSession(session, nextGameId = null) {
  const {
    myScore, opponentScore, winner, gameLog, completedAt, alreadyCompleted,
    closedWinner, matchOutcome, dnoProgressionEnded, myPts, oppPts,
    ...progressionAndSetup
  } = session ?? {};
  return {
    ...progressionAndSetup,
    betAmount: String(nextDnoWagerAmount({
      progressionAmount: session?.dnoProgressionAmount,
      startingAmount: session?.dnoStartingAmount,
      fallbackAmount: session?.betAmount,
    })),
    effectiveBetAmount: nextDnoWagerAmount({
      progressionAmount: session?.dnoProgressionAmount,
      startingAmount: session?.dnoStartingAmount,
      fallbackAmount: session?.betAmount,
    }),
    gameId: nextGameId, myScore: 0, opponentScore: 0, winner: null, gameLog: [],
    completedAt: null, alreadyCompleted: false, closedWinner: null,
    matchOutcome: null, dnoProgressionEnded: false, myPts: "", oppPts: "",
    viewerPerspective: "creator", practiceCreatorProfileId: null,
  };
}
