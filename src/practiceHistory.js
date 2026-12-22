// Viewer-specific presentation helpers for shared practice history.
// Source rows remain stored from the original creator's perspective.
// The practice_games insert policy requires created_by = auth.uid().
export function withAuthenticatedPracticeCreator(row, authenticatedUserId) {
  if (!authenticatedUserId) {
    throw new Error("Your sign-in session could not be verified. Please sign in again.");
  }
  return { ...row, created_by: authenticatedUserId };
}

export function reversePracticeWinner(winner) {
  if (winner === "me") return "opponent";
  if (winner === "opponent") return "me";
  return winner ?? null;
}

export function toLinkedPracticeGame(game, owner = {}) {
  return {
    ...game,
    viewer_perspective: "linked",
    owner_profile_id: game.created_by ?? null,
    owner_display_name: owner.display_name ?? null,
    owner_player_num: owner.player_num ?? null,
    opponent_name: owner.display_name || game.opponent_name,
    opponent_player_num: owner.player_num ?? null,
    my_score: game.opponent_score ?? 0,
    opponent_score: game.my_score ?? 0,
    my_rating: game.opponent_rating ?? null,
    opponent_rating: game.my_rating ?? null,
    my_target: game.opponent_target ?? null,
    opponent_target: game.my_target ?? null,
    winner: reversePracticeWinner(game.winner),
    my_winnings: game.opponent_winnings ?? 0,
    opponent_winnings: game.my_winnings ?? 0,
  };
}

export function toPracticeResultPerspective(result, isLinkedViewer) {
  if (!isLinkedViewer) return result;
  return {
    ...result,
    my_points: result.opponent_points,
    opponent_points: result.my_points,
    winner: reversePracticeWinner(result.winner),
  };
}


/**
 * Normalize a saved match to the signed-in participant's identity.
 * my_* values are stored from the creator (created_by) perspective; side
 * labels are not authoritative and must never determine score orientation.
 */
export function toViewerPracticeGame(game, viewerProfileId, participants = []) {
  const viewer = participants.find(row => row.profile_id === viewerProfileId);
  const other = participants.find(row => row.profile_id !== viewerProfileId);
  const viewerIsSourceSide = !game.created_by || game.created_by === viewerProfileId;
  const isLinkedViewer = !viewerIsSourceSide;
  const source = isLinkedViewer
    ? toLinkedPracticeGame(game, {
        display_name: other?.display_name ?? null,
        player_num: other?.player_num ?? null,
      })
    : { ...game };

  const ownName = String(viewer?.display_name ?? "").trim().toLocaleLowerCase();
  const storedOpponentName = String(game.opponent_name ?? "").trim();
  const safeStoredOpponentName = storedOpponentName &&
    storedOpponentName.toLocaleLowerCase() !== ownName
      ? storedOpponentName
      : null;

  return {
    ...source,
    viewer_perspective: isLinkedViewer ? "linked" : "creator",
    owner_profile_id: game.created_by ?? null,
    opponent_profile_id: other?.profile_id ?? null,
    opponent_name: other?.display_name ?? safeStoredOpponentName ?? "Opponent",
    opponent_player_num: other?.player_num ?? (other ? source.opponent_player_num ?? null : null),
  };
}

// Compact date for the single-line practice history subtitle (e.g. 12/15/26).
export function formatPracticeHistoryDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const year = String(date.getFullYear()).slice(-2);
  return `${month}/${day}/${year}`;
}

// Race to Games already displays the set score as the games-won record;
// showing game_wins/game_losses again would duplicate the same 2–1 result.
export function shouldShowSeparateGameRecord(scoringMethod) {
  return scoringMethod !== "race_to_games";
}
