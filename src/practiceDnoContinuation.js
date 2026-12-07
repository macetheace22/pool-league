export function prepareNextDnoMatchSession(session) {
  const {
    myScore, opponentScore, winner, gameLog, completedAt, alreadyCompleted,
    closedWinner, matchOutcome, dnoProgressionEnded, myPts, oppPts,
    viewerPerspective, practiceCreatorProfileId, ...progressionAndSetup
  } = session ?? {};
  return {
    ...progressionAndSetup,
    gameId: null, myScore: 0, opponentScore: 0, winner: null, gameLog: [],
    completedAt: null, alreadyCompleted: false, closedWinner: null,
    matchOutcome: null, dnoProgressionEnded: false, myPts: "", oppPts: "",
    viewerPerspective: "creator", practiceCreatorProfileId: null,
  };
}
