// Build stable shortcuts from prior completed Practice history and saved manual opponents.
// League identities are keyed by IBA player number; guest identities by practice_opponents.id.
export function buildPracticeOpponentShortcuts(history = [], manualOpponents = [], viewer = {}) {
  const viewerId = String(viewer?.id ?? "");
  const viewerPlayerNum = String(viewer?.player_num ?? "").trim();
  const viewerName = [viewer?.first_name, viewer?.last_name].filter(Boolean).join(" ").trim() ||
    String(viewer?.username ?? "").trim();
  const normalizeName = value => String(value ?? "").trim().toLocaleLowerCase().replace(/\\s+/g, " ");
  const ownNameKey = normalizeName(viewerName);
  const isViewerIdentity = (name, playerNum, profileId) =>
    (!!viewerId && String(profileId ?? "") === viewerId) ||
    (!!viewerPlayerNum && String(playerNum ?? "").trim() === viewerPlayerNum) ||
    (!!ownNameKey && normalizeName(name) === ownNameKey);

  const playersByNum = new Map();
  for (const game of history) {
    if (!game || game.practice_type === "skills_drills") continue;
    const isLinkedViewer = game.viewer_perspective === "linked";
    const playerNum = isLinkedViewer ? (game.owner_player_num ?? game.player_num) : game.opponent_player_num;
    const name = isLinkedViewer
      ? (game.owner_display_name || game.display_name || game.opponent_name)
      : game.opponent_name;
    if (!playerNum || isViewerIdentity(name, playerNum, game.opponent_profile_id)) continue;
    if (isLinkedViewer && (!name || normalizeName(name) === "opponent")) continue;
    const key = String(playerNum);
    const playedAt = game.played_at ?? game.completed_at ?? game.created_at ?? null;
    const existing = playersByNum.get(key);
    if (!existing || new Date(playedAt ?? 0).getTime() > new Date(existing.playedAt ?? 0).getTime()) {
      playersByNum.set(key, {
        key: `player:${key}`, type: "player", num: key,
        name: name || `Player ${key}`,
        rating: isLinkedViewer ? (game.my_rating ?? null) : (game.opponent_rating ?? null),
        playedAt,
      });
    }
  }

  const manualById = new Map();
  for (const opponent of manualOpponents) {
    const name = opponent?.display_name || opponent?.name;
    if (!opponent?.id || manualById.has(opponent.id) ||
        isViewerIdentity(name, null, opponent.linked_profile_id)) continue;
    manualById.set(opponent.id, {
      key: `manual:${opponent.id}`, type: "manual", id: opponent.id,
      name, linked_profile_id: opponent.linked_profile_id ?? null,
    });
  }
  return [...playersByNum.values(), ...manualById.values()];
}


// Canonical practice money aggregation for an opponent shortcut. The history
// rows are already normalized to the current viewer's perspective, including
// linked-account rows, so every matching completed/in-progress practice row
// contributes my_winnings - opponent_winnings exactly once.
// Pure reference implementation of the signed DNO progression rules.
export function calculateDnoProgression(outcomes = [], startingAmount = 0) {
  const base = Number(startingAmount);
  if (!Number.isFinite(base) || base <= 0) throw new Error("A positive starting wager is required.");
  let amount = 0;
  return outcomes.map(outcome => {
    if (outcome === "draw" || outcome === "interrupted") return amount;
    if (outcome === "won") amount = amount > 0 ? amount * 2 : amount < 0 ? 0 : base;
    else if (outcome === "lost") amount = amount < 0 ? amount * 2 : amount > 0 ? 0 : -base;
    else throw new Error("Each DNO outcome must be won, lost, draw, or interrupted.");
    return amount;
  });
}

export function allocateDnoProgressionShares(history = []) {
  const groups = new Map();
  for (const game of history ?? []) {
    if (game?.bet_mode !== "double_or_nothing" || !game.dno_progression_id) continue;
    const id = String(game.dno_progression_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(game);
  }

  const shares = new Map();
  for (const [id, games] of groups) {
    const ordered = [...games].sort((a, b) => {
      const aTime = new Date(a.played_at ?? a.completed_at ?? a.created_at ?? 0).getTime();
      const bTime = new Date(b.played_at ?? b.completed_at ?? b.created_at ?? 0).getTime();
      return aTime - bTime || String(a.id ?? "").localeCompare(String(b.id ?? ""));
    });
    const finalGame = [...ordered].reverse().find(game => game.dno_progression_result != null);
    const finalResult = finalGame ? Number(finalGame.dno_progression_result) : null;
    if (finalResult == null || !Number.isFinite(finalResult)) continue;
    const cents = Math.round(Math.abs(finalResult) * 100);
    const baseCents = Math.floor(cents / ordered.length);
    const extraCents = cents % ordered.length;
    ordered.forEach((game, index) => {
      const amount = (baseCents + (index < extraCents ? 1 : 0)) / 100;
      const sign = Math.sign(finalResult) * dnoViewerPerspectiveSign(game);
      shares.set(game.id, sign * amount);
    });
  }
  return shares;
}

// Account-wide Practice financial total. Ordinary completed matches use their own
// recorded net (or their wager/outcome fallback); DNO uses only the progression's
// final settlement, allocated across its rows so the progression is counted once.
export function calculatePracticeNetWinnings(history = []) {
  const dnoShares = allocateDnoProgressionShares(history);
  return (history ?? []).reduce((total, game) => {
    if (!game || game.practice_type === "skills_drills") return total;
    if (game.bet_mode === "double_or_nothing") return total + Number(dnoShares.get(game.id) ?? 0);
    if (!["me", "opponent"].includes(game.winner)) return total;
    if (game.my_winnings != null || game.opponent_winnings != null) {
      return total + Number(game.my_winnings ?? 0) - Number(game.opponent_winnings ?? 0);
    }
    const wager = Number(game.bet_amount ?? 0);
    return total + (game.winner === "me" ? wager : -wager);
  }, 0);
}

// DNO balances are stored from the progression owner's perspective, not
// necessarily the creator's perspective for each individual match. A linked
// participant can create a later match, so viewer_perspective alone is not
// enough to decide which way the financial result should be displayed.
function dnoViewerPerspectiveSign(game) {
  const viewerId = game?.viewer_profile_id;
  const ownerId = game?.dno_progression_owner_profile_id;
  if (viewerId && ownerId) return String(viewerId) === String(ownerId) ? 1 : -1;
  // Backward-compatible fallback for isolated/legacy rows without owner metadata.
  return game?.viewer_perspective === "linked" ? -1 : 1;
}

// Display the running DNO position after an individual match. This is
// intentionally separate from allocateDnoProgressionShares(), which remains
// the canonical final-settlement allocation for overall financial totals.
export function dnoProgressionHistoryStatus(game) {
  if (game?.bet_mode !== "double_or_nothing") return null;
  if (game.dno_match_outcome === "interrupted" || game.dno_earned_after == null) return null;

  const earnedAfter = Number(game.dno_earned_after);
  const earnedBefore = Number(game.dno_earned_before ?? 0);
  const wager = Number(game.dno_wager_amount ?? 0);
  if (![earnedAfter, earnedBefore, wager].every(Number.isFinite)) return null;

  // A first loss is down the wager. If a player had already built up winnings,
  // losing the next match returns the progression to even (not a net loss).
  const creatorAmount = game.dno_match_outcome === "lost"
    ? earnedBefore > 0 ? 0 : -wager
    : earnedAfter;
  const amount = creatorAmount * dnoViewerPerspectiveSign(game);
  const label = amount > 0
    ? `Up $${Math.abs(amount).toFixed(2)}`
    : amount < 0
      ? `Down $${Math.abs(amount).toFixed(2)}`
      : "Even";
  const settled = game.dno_progression_result != null;
  return {
    label: settled ? label : `${label} · TBD`,
    color: amount > 0 ? "#5FCF9E" : amount < 0 ? "#F87171" : "#A3A3A3",
    settled,
    amount,
  };
}

export function practiceOpponentNet(history = [], opponent) {
  if (!opponent) return 0;
  const targetNum = opponent.type === "player" ? String(opponent.num ?? "") : "";
  // A guest Practice opponent may later be linked to a league profile. Older
  // matches still reference opponent_id, while newer matches use player_num.
  // Match either identity so the selector agrees with the canonical Opponents
  // history total; OR matching ensures a row is never counted twice.
  const targetId = String(opponent.id ?? "");
  const targetProfileId = String(opponent.linked_profile_id ?? "");
  const dnoShares = allocateDnoProgressionShares(history);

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

    // DNO settlement is divided across its individual matches, so every
    // history row contributes its allocated share exactly once.
    if (game.bet_mode === "double_or_nothing") {
      return total + Number(dnoShares.get(game.id) ?? 0);
    }

    return total + Number(game.my_winnings ?? 0) - Number(game.opponent_winnings ?? 0);
  }, 0);
}

// Convert individual practice rows into history entries. Matches sharing a
// DNO progression are represented once, with their individual games retained
// in chronological order for expansion.
export function groupPracticeHistoryEntries(games = [], dnoShares = new Map()) {
  const progressions = new Map();
  const entries = [];

  for (const game of games ?? []) {
    if (game?.bet_mode === "double_or_nothing" && game?.dno_progression_id) {
      const id = String(game.dno_progression_id);
      if (!progressions.has(id)) progressions.set(id, []);
      progressions.get(id).push(game);
    } else {
      const timestamp = new Date(game?.completed_at ?? game?.played_at ?? game?.created_at ?? 0).getTime();
      entries.push({ type: "game", key: `game:${game.id}`, game, timestamp });
    }
  }

  for (const [progressionId, progressionGames] of progressions) {
    const ordered = [...progressionGames].sort((a, b) => {
      const aTime = new Date(a.played_at ?? a.completed_at ?? a.created_at ?? 0).getTime();
      const bTime = new Date(b.played_at ?? b.completed_at ?? b.created_at ?? 0).getTime();
      return aTime - bTime || String(a.id ?? "").localeCompare(String(b.id ?? ""));
    });
    const latest = ordered[ordered.length - 1];
    const settled = ordered.some(game => game.dno_progression_result != null);
    const finalAmount = settled
      ? ordered.reduce((total, game) => total + Number(dnoShares.get(game.id) ?? 0), 0)
      : null;
    const latestStatus = dnoProgressionHistoryStatus(latest);
    const setsWon = ordered.filter(game => game.winner === "me").length;
    const setsLost = ordered.filter(game => game.winner === "opponent").length;
    const gamesWon = ordered.reduce((total, game) => total + Number(game.game_wins ?? 0), 0);
    const gamesLost = ordered.reduce((total, game) => total + Number(game.game_losses ?? 0), 0);
    const gameType = ordered.find(game => game.game_type)?.game_type ?? null;
    const timestamp = new Date(latest?.completed_at ?? latest?.played_at ?? latest?.created_at ?? 0).getTime();
    entries.push({
      type: "dno",
      key: `dno:${progressionId}`,
      progressionId,
      games: ordered,
      opponentName: latest?.opponent_name ?? ordered[0]?.opponent_name ?? "Opponent",
      gameType,
      setsWon,
      setsLost,
      gamesWon,
      gamesLost,
      settled,
      finalAmount,
      runningStatus: latestStatus,
      timestamp,
    });
  }

  return entries.sort((a, b) => b.timestamp - a.timestamp || a.key.localeCompare(b.key));
}
