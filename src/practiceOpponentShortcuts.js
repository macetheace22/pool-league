// Build stable shortcuts from prior completed Practice history and saved manual opponents.
// League identities are keyed by IBA player number; guest identities by practice_opponents.id.
export function buildPracticeOpponentShortcuts(history = [], manualOpponents = []) {
  const playersByNum = new Map();
  for (const game of history) {
    if (!game || game.practice_type === "skills_drills") continue;
    const isLinkedViewer = game.viewer_perspective === "linked";
    const playerNum = isLinkedViewer ? (game.owner_player_num ?? game.player_num) : game.opponent_player_num;
    if (!playerNum) continue;
    const key = String(playerNum);
    const playedAt = game.played_at ?? game.completed_at ?? game.created_at ?? null;
    const existing = playersByNum.get(key);
    if (!existing || new Date(playedAt ?? 0).getTime() > new Date(existing.playedAt ?? 0).getTime()) {
      playersByNum.set(key, {
        key: `player:${key}`,
        type: "player",
        num: key,
        name: isLinkedViewer
          ? (game.owner_display_name || game.display_name || game.opponent_name || `Player ${key}`)
          : (game.opponent_name || `Player ${key}`),
        rating: isLinkedViewer ? (game.my_rating ?? null) : (game.opponent_rating ?? null),
        playedAt,
      });
    }
  }

  const manualById = new Map();
  for (const opponent of manualOpponents) {
    if (!opponent?.id || manualById.has(opponent.id)) continue;
    manualById.set(opponent.id, {
      key: `manual:${opponent.id}`,
      type: "manual",
      id: opponent.id,
      name: opponent.display_name || opponent.name,
      linked_profile_id: opponent.linked_profile_id ?? null,
    });
  }

  return [...playersByNum.values(), ...manualById.values()];
}


// Canonical practice money aggregation for an opponent shortcut. The history
// rows are already normalized to the current viewer's perspective, including
// linked-account rows, so every matching completed/in-progress practice row
// contributes my_winnings - opponent_winnings exactly once.
export function practiceOpponentNet(history = [], opponent) {
  if (!opponent) return 0;
  const targetNum = opponent.type === "player" ? String(opponent.num ?? "") : "";
  // A guest Practice opponent may later be linked to a league profile. Older
  // matches still reference opponent_id, while newer matches use player_num.
  // Match either identity so the selector agrees with the canonical Opponents
  // history total; OR matching ensures a row is never counted twice.
  const targetId = String(opponent.id ?? "");
  const targetProfileId = String(opponent.linked_profile_id ?? "");
  const countedDnoProgressions = new Set();
  return (history ?? []).reduce((total, game) => {
    if (!game || game.practice_type === "skills_drills") return total;
    const matchesLinkedProfile = targetProfileId
      && game.viewer_perspective === "linked"
      && String(game.owner_profile_id ?? "") === targetProfileId;
    const matches = opponent.type === "player"
      ? ((game.viewer_perspective === "linked"
        ? String(game.owner_player_num ?? game.player_num ?? "") === targetNum
        : String(game.opponent_player_num ?? "") === targetNum)
        || (targetId && String(game.opponent_id ?? "") === targetId)
        || matchesLinkedProfile)
      : (String(game.opponent_id ?? "") === targetId || matchesLinkedProfile);
    if (!matches) return total;

    // DNO is a progression, not a series of independent payouts. Count the
    // progression's final result once, from the progression-bearing match.
    if (game.bet_mode === "double_or_nothing") {
      const progressionId = String(game.dno_progression_id ?? "");
      if (!progressionId || countedDnoProgressions.has(progressionId)) return total;
      countedDnoProgressions.add(progressionId);
      return total + Number(game.dno_progression_result ?? 0);
    }

    return total + Number(game.my_winnings ?? 0) - Number(game.opponent_winnings ?? 0);
  }, 0);
}
