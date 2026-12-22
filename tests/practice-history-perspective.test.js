import { describe, expect, it } from "vitest";
import { toPracticeGameRpcPayload } from "../src/practiceHistory";
import { formatPracticeHistoryDate, reversePracticeWinner, shouldShowSeparateGameRecord, toLinkedPracticeGame, toPracticeResultPerspective, toViewerPracticeGame } from "../src/practiceHistory";

describe("linked practice history perspective", () => {
  it("reverses the session result and identifies the original creator as the opponent", () => {
    const source = { id: "game-1", created_by: "owner-id", opponent_name: "Old guest label", my_score: 5, opponent_score: 3, winner: "me" };
    const linked = toLinkedPracticeGame(source, { display_name: "Owner Name", player_num: "12345" });
    expect(linked).toMatchObject({ viewer_perspective: "linked", owner_profile_id: "owner-id", owner_display_name: "Owner Name", owner_player_num: "12345", opponent_name: "Owner Name", my_score: 3, opponent_score: 5, winner: "opponent" });
    expect(source).toEqual({ id: "game-1", created_by: "owner-id", opponent_name: "Old guest label", my_score: 5, opponent_score: 3, winner: "me" });
  });
  it("reverses individual game points and winner only for the linked viewer", () => {
    const source = { my_points: 42, opponent_points: 58, winner: "opponent" };
    expect(toPracticeResultPerspective(source, true)).toEqual({ my_points: 58, opponent_points: 42, winner: "me" });
    expect(toPracticeResultPerspective(source, false)).toBe(source);
  });
  it("reverses winners without changing unknown or empty values", () => {
    expect(reversePracticeWinner("me")).toBe("opponent");
    expect(reversePracticeWinner("opponent")).toBe("me");
    expect(reversePracticeWinner(null)).toBe(null);
  });
  it("keeps source rows immutable when owner details are unavailable", () => {
    const source = { created_by: "owner-id", opponent_name: "Guest", my_score: 4, opponent_score: 2, winner: "me" };
    expect(toLinkedPracticeGame(source, {})).toMatchObject({ opponent_name: "Guest", my_score: 2, opponent_score: 4, winner: "opponent" });
    expect(source).toMatchObject({ my_score: 4, opponent_score: 2, winner: "me" });
  });
});



describe("viewer identity practice history perspective", () => {
  const game = {
    id: "game-2", created_by: "source-id", opponent_name: "Old guest label",
    my_score: 8, opponent_score: 5, my_rating: 6, opponent_rating: 4,
    my_target: 7, opponent_target: 6, winner: "me",
    my_winnings: 20, opponent_winnings: -20,
  };

  it("keeps creator values and identifies the other participant regardless of side labels", () => {
    const result = toViewerPracticeGame(game, "source-id", [
      { profile_id: "source-id", side: "opponent_side", display_name: "Bill" },
      { profile_id: "other-id", side: "creator_side", display_name: "Jason", player_num: "123" },
    ]);
    expect(result).toMatchObject({
      viewer_perspective: "creator", opponent_name: "Jason", opponent_player_num: "123",
      my_score: 8, opponent_score: 5, my_rating: 6, opponent_rating: 4,
      my_target: 7, opponent_target: 6, winner: "me",
      my_winnings: 20, opponent_winnings: -20,
    });
  });

  it("reverses every participant-specific value for the second participant", () => {
    const result = toViewerPracticeGame(game, "other-id", [
      { profile_id: "source-id", side: "opponent_side", display_name: "Bill", player_num: "456" },
      { profile_id: "other-id", side: "creator_side", display_name: "Jason" },
    ]);
    expect(result).toMatchObject({
      viewer_perspective: "linked", opponent_name: "Bill", opponent_player_num: "456",
      my_score: 5, opponent_score: 8, my_rating: 4, opponent_rating: 6,
      my_target: 6, opponent_target: 7, winner: "opponent",
      my_winnings: -20, opponent_winnings: 20,
    });
  });

  it("never displays the viewer as their own opponent when the other identity is unavailable", () => {
    const result = toViewerPracticeGame({ ...game, opponent_name: "Bill" }, "source-id", [
      { profile_id: "source-id", display_name: "Bill" },
    ]);
    expect(result.opponent_name).toBe("Opponent");
    expect(result.opponent_profile_id).toBeNull();
  });

  it("keeps a legitimate manual opponent label when no participant identity exists", () => {
    const result = toViewerPracticeGame({ ...game, opponent_name: "Guest player" }, "source-id", [
      { profile_id: "source-id", display_name: "Bill" },
    ]);
    expect(result.opponent_name).toBe("Guest player");
  });
});

describe("practice history compact metadata", () => {
  it("formats history dates with a two-digit year", () => {
    const formatted = formatPracticeHistoryDate("2026-12-15T12:00:00.000Z");
    expect(formatted).toBe("12/15/26");
  });

  it("does not repeat the game record for Race to Games", () => {
    expect(shouldShowSeparateGameRecord("race_to_games")).toBe(false);
    expect(shouldShowSeparateGameRecord("race_to_points")).toBe(true);
    expect(shouldShowSeparateGameRecord("best_of_games")).toBe(true);
    expect(shouldShowSeparateGameRecord(null)).toBe(true);
  });
});


describe("practice game RPC payload", () => {
  it("omits any client-supplied creator identity", () => {
    expect(toPracticeGameRpcPayload({
      created_by: "stale-profile",
      opponent_name: "Jason",
      practice_type: "opponent",
      table_size_feet: 7,
    })).toEqual({
      opponent_name: "Jason",
      practice_type: "opponent",
      table_size_feet: 7,
    });
  });

  it("preserves the saved match setup fields", () => {
    expect(toPracticeGameRpcPayload({ id: "match-1", created_by: "client", my_score: 0 }))
      .toEqual({ id: "match-1", my_score: 0 });
  });
});
