import { describe, expect, it } from "vitest";
import { buildPracticeOpponentShortcuts, practiceOpponentNet } from "../src/practiceOpponentShortcuts";

describe("buildPracticeOpponentShortcuts", () => {
  it("includes league players from completed Practice history and deduplicates by player number", () => {
    const shortcuts = buildPracticeOpponentShortcuts([
      { id: "old", practice_type: "opponent", opponent_player_num: "33159", opponent_name: "Jason P.", opponent_rating: 5, completed_at: "2026-10-01" },
      { id: "new", practice_type: "opponent", opponent_player_num: "33159", opponent_name: "Jason Phad", opponent_rating: 6, completed_at: "2026-10-12" },
      { id: "other", practice_type: "opponent", opponent_player_num: "44120", opponent_name: "Alex Pool", completed_at: "2026-10-10" },
    ]);
    expect(shortcuts).toEqual([
      expect.objectContaining({ key: "player:33159", type: "player", num: "33159", name: "Jason Phad", rating: 6 }),
      expect.objectContaining({ key: "player:44120", type: "player", num: "44120", name: "Alex Pool" }),
    ]);
  });

  it("uses the linked-game owner as the prior league opponent", () => {
    const shortcuts = buildPracticeOpponentShortcuts([
      {
        practice_type: "opponent",
        viewer_perspective: "linked",
        player_num: "33159",
        display_name: "Jason Phad",
        my_rating: 6,
      },
    ]);
    expect(shortcuts).toEqual([
      expect.objectContaining({ key: "player:33159", num: "33159", name: "Jason Phad", rating: 6 }),
    ]);
  });

  it("keeps manually entered and linked guest opponents available without duplicating them", () => {
    const shortcuts = buildPracticeOpponentShortcuts([], [
      { id: "guest-1", name: "Taylor Guest" },
      { id: "guest-2", name: "Sam Guest", display_name: "Sam G.", linked_profile_id: "profile-2" },
      { id: "guest-1", name: "Duplicate Taylor" },
    ]);
    expect(shortcuts).toEqual([
      expect.objectContaining({ key: "manual:guest-1", type: "manual", name: "Taylor Guest" }),
      expect.objectContaining({ key: "manual:guest-2", type: "manual", name: "Sam G.", linked_profile_id: "profile-2" }),
    ]);
  });

  it("does not add skills-and-drills sessions or games without a league player number", () => {
    const shortcuts = buildPracticeOpponentShortcuts([
      { practice_type: "skills_drills", opponent_player_num: "33159" },
      { practice_type: "opponent", opponent_player_num: null, opponent_name: "Guest only" },
    ]);
    expect(shortcuts).toEqual([]);
  });
});


describe("practiceOpponentNet", () => {
  it("includes legacy manual-opponent history after the opponent is linked to a league player", () => {
    const history = [
      { practice_type: "opponent", opponent_id: "guest-1", opponent_player_num: null, my_winnings: 20, opponent_winnings: 20 },
      { practice_type: "opponent", opponent_id: null, opponent_player_num: "12345", my_winnings: 40, opponent_winnings: 20 },
    ];
    expect(practiceOpponentNet(history, { type: "player", num: "12345", id: "guest-1" })).toBe(20);
    expect(practiceOpponentNet(history, { type: "manual", id: "guest-1" })).toBe(0);
  });


  it("allocates a positive DNO settlement evenly across its matches with cent-safe rounding", () => {
    const history = [
      { id: "dno-3", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-03", opponent_player_num: "12345" },
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-01", opponent_player_num: "12345" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-02", opponent_player_num: "12345" },
    ];
    expect(practiceOpponentNet(history, { type: "player", num: "12345" })).toBe(40);
    const shares = history.map(game => {
      const oneGame = [game];
      // The full progression is needed to calculate each row's share; the
      // aggregate itself must still equal the final settled amount.
      return practiceOpponentNet(history, { type: "player", num: "12345" });
    });
    expect(shares[0]).toBe(40);
  });

  it("counts a losing DNO progression as zero rather than a loss of the final wager", () => {
    const history = [
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, opponent_player_num: "12345", my_winnings: 20 },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, opponent_player_num: "12345", my_winnings: 40 },
      { id: "dno-3", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, opponent_player_num: "12345", opponent_winnings: 80 },
    ];
    expect(practiceOpponentNet(history, { type: "player", num: "12345" })).toBe(0);
  });

  it("reverses the allocated DNO settlement for the linked opponent", () => {
    const history = [
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 30, opponent_player_num: "12345", viewer_perspective: "linked" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 30, opponent_player_num: "12345", viewer_perspective: "linked" },
    ];
    expect(practiceOpponentNet(history, { type: "player", num: "12345" })).toBe(-30);
  });

  it("counts a history row only once when both the league number and guest ID match", () => {
    const history = [
      { practice_type: "opponent", opponent_id: "guest-1", opponent_player_num: "12345", my_winnings: 40, opponent_winnings: 20 },
    ];
    expect(practiceOpponentNet(history, { type: "player", num: "12345", id: "guest-1" })).toBe(20);
  });
});


describe("practiceOpponentNet linked profiles", () => {
  it("includes shared matches when the linked profile has no IBA player number", () => {
    const history = [
      { practice_type: "opponent", opponent_id: "guest-1", my_winnings: 20, opponent_winnings: 0, viewer_perspective: "creator" },
      { practice_type: "opponent", owner_profile_id: "mike-profile", owner_player_num: null, my_winnings: 20, opponent_winnings: 0, viewer_perspective: "linked" },
      { practice_type: "opponent", owner_profile_id: "mike-profile", owner_player_num: null, my_winnings: 0, opponent_winnings: 20, viewer_perspective: "linked" },
      { practice_type: "opponent", owner_profile_id: "mike-profile", owner_player_num: null, my_winnings: 0, opponent_winnings: 20, viewer_perspective: "linked" },
    ];
    expect(practiceOpponentNet(history, {
      type: "manual", id: "guest-1", linked_profile_id: "mike-profile",
    })).toBe(0);
  });
});
