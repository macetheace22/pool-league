// Practice-only game-type scoping shared by My Stats result totals, history, and shot events.
// Skills & Drills sessions are intentionally excluded from opponent game records.
export function filterPracticeGamesByType(games, gameTypes = null) {
  const selected = Array.isArray(gameTypes) ? gameTypes : gameTypes ? [gameTypes] : null;
  return (games ?? []).filter(game =>
    game.practice_type !== "skills_drills" && (!selected || selected.includes(game.game_type))
  );
}

export function matchesPracticeGameType(event, gameTypes = null) {
  if (event.context_type !== "practice_game" || !gameTypes) return true;
  const selected = Array.isArray(gameTypes) ? gameTypes : [gameTypes];
  return selected.includes(event.game_type);
}


// Overall opponent-based Practice records. Each saved match row counts once;
// game totals come from the individual games recorded within those matches.
// Skills & Drills are excluded because they do not produce opponent results.
export function calculatePracticeRecords(games = []) {
  const eligible = (games ?? []).filter(game => game && game.practice_type !== "skills_drills");
  return eligible.reduce((record, game) => {
    if (game.winner === "me") record.matchWins += 1;
    else if (game.winner === "opponent") record.matchLosses += 1;
    record.gameWins += Number(game.game_wins ?? 0);
    record.gameLosses += Number(game.game_losses ?? 0);
    return record;
  }, { matchWins: 0, matchLosses: 0, gameWins: 0, gameLosses: 0 });
}
