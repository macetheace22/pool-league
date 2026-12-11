export function getTrackARackWinningBallNumber(gameType) {
  if (gameType === "8ball" || gameType === "ultimate") return 8;
  if (gameType === "9ball") return 9;
  if (gameType === "10ball") return 10;
  return null;
}

export function setWinningBallPocketedSelection(identifiedBalls, checked, gameType) {
  if (!checked) return { identifiedBalls: [...identifiedBalls], winningBallPocketed: false };
  const winningBall = getTrackARackWinningBallNumber(gameType);
  const nextBalls = winningBall && !identifiedBalls.includes(winningBall)
    ? [...identifiedBalls, winningBall]
    : [...identifiedBalls];
  return { identifiedBalls: nextBalls, winningBallPocketed: true };
}

export function toggleIdentifiedTrackARackBall(identifiedBalls, ballNumber, winningBallPocketed, gameType) {
  const alreadySelected = identifiedBalls.includes(ballNumber);
  const nextBalls = alreadySelected
    ? identifiedBalls.filter(number => number !== ballNumber)
    : [...identifiedBalls, ballNumber];
  const removedWinningBall = alreadySelected && ballNumber === getTrackARackWinningBallNumber(gameType);
  return {
    identifiedBalls: nextBalls,
    winningBallPocketed: removedWinningBall ? false : winningBallPocketed,
  };
}

export function buildTrackARackPocketedBallRows(identifiedBalls, gameType, winningBallPocketed) {
  const winningBall = getTrackARackWinningBallNumber(gameType);
  return identifiedBalls.map(number => ({
    ball_number: number,
    ball_group: gameType === "ultimate"
      ? "unknown"
      : gameType === "8ball"
        ? (number === 8 ? "eight" : number <= 7 ? "solid" : "stripe")
        : gameType === "9ball"
        ? (number === 9 ? "nine" : "unknown")
        : gameType === "10ball"
          ? (number === 10 ? "ten" : "unknown")
          : "unknown",
    is_winning_ball: !!winningBallPocketed && number === winningBall,
  }));
}
