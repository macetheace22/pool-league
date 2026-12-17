import { describe, expect, it } from "vitest";
import { allocateDnoProgressionShares, buildPracticeOpponentShortcuts, groupPracticeHistoryEntries, practiceOpponentNet } from "../src/practiceOpponentShortcuts";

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


  it("allocates a positive DNO settlement evenly across matches with cent-safe rounding", () => {
    const history = [
      { id: "dno-3", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-03" },
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-01" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 40, completed_at: "2026-11-02" },
    ];
    const shares = allocateDnoProgressionShares(history);
    expect(shares.get("dno-1")).toBe(13.34);
    expect(shares.get("dno-2")).toBe(13.33);
    expect(shares.get("dno-3")).toBe(13.33);
    expect([...shares.values()].reduce((sum, value) => sum + value, 0)).toBe(40);
    expect(practiceOpponentNet(history.map(game => ({ ...game, opponent_player_num: "12345" })), { type: "player", num: "12345" })).toBe(40);
  });

  it("allocates zero across every match after a losing DNO progression", () => {
    const history = [
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, completed_at: "2026-11-01" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, completed_at: "2026-11-02" },
      { id: "dno-3", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 0, completed_at: "2026-11-03" },
    ];
    expect([...allocateDnoProgressionShares(history).values()]).toEqual([0, 0, 0]);
  });

  it("signs DNO shares from the owner identity, even when the viewer created a later match", () => {
    const history = [
      { id: "jason-created", bet_mode: "double_or_nothing", dno_progression_id: "p-owner", dno_progression_result: 40, played_at: "2026-12-14T03:50:01Z", viewer_profile_id: "bill", dno_progression_owner_profile_id: "jason", viewer_perspective: "linked" },
      { id: "bill-created", bet_mode: "double_or_nothing", dno_progression_id: "p-owner", dno_progression_result: 40, played_at: "2026-12-14T04:19:16Z", viewer_profile_id: "bill", dno_progression_owner_profile_id: "jason", viewer_perspective: "creator" },
    ];
    expect([...allocateDnoProgressionShares(history).values()]).toEqual([-20, -20]);
    const jasonView = history.map(game => ({ ...game, viewer_profile_id: "jason" }));
    expect([...allocateDnoProgressionShares(jasonView).values()]).toEqual([20, 20]);
  });

  it("shows a linked match creator the progression owner's signed running result", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    const status = dnoProgressionHistoryStatus({
      bet_mode: "double_or_nothing",
      dno_match_outcome: "won",
      dno_earned_before: 20,
      dno_earned_after: 40,
      dno_wager_amount: 40,
      viewer_profile_id: "bill",
      dno_progression_owner_profile_id: "jason",
      viewer_perspective: "creator",
    });
    expect(status).toMatchObject({ label: "Down $40.00 · TBD", amount: -40 });
  });

  it("shows DNO running amounts correctly for both viewers regardless of who created each match", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    const cases = [
      { matchCreator: "jason", viewer: "jason", owner: "jason", perspective: "creator", expected: "Up $40.00 · TBD" },
      { matchCreator: "jason", viewer: "bill", owner: "jason", perspective: "linked", expected: "Down $40.00 · TBD" },
      { matchCreator: "bill", viewer: "bill", owner: "jason", perspective: "creator", expected: "Down $40.00 · TBD" },
      { matchCreator: "bill", viewer: "jason", owner: "jason", perspective: "linked", expected: "Up $40.00 · TBD" },
      { matchCreator: "bill", viewer: "bill", owner: "bill", perspective: "creator", expected: "Up $40.00 · TBD" },
      { matchCreator: "bill", viewer: "jason", owner: "bill", perspective: "linked", expected: "Down $40.00 · TBD" },
      { matchCreator: "jason", viewer: "jason", owner: "bill", perspective: "creator", expected: "Down $40.00 · TBD" },
      { matchCreator: "jason", viewer: "bill", owner: "bill", perspective: "linked", expected: "Up $40.00 · TBD" },
    ];
    for (const item of cases) {
      const status = dnoProgressionHistoryStatus({
        bet_mode: "double_or_nothing",
        dno_match_outcome: "won",
        dno_earned_before: 20,
        dno_earned_after: 40,
        dno_wager_amount: 40,
        viewer_profile_id: item.viewer,
        dno_progression_owner_profile_id: item.owner,
        viewer_perspective: item.perspective,
      });
      expect(status.label).toBe(item.expected);
    }
  });

  it("reverses allocated DNO shares for the linked opponent", () => {
    const history = [
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 30, completed_at: "2026-11-01", viewer_perspective: "linked" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: 30, completed_at: "2026-11-02", viewer_perspective: "linked" },
    ];
    expect([...allocateDnoProgressionShares(history).values()]).toEqual([-15, -15]);
    expect(practiceOpponentNet(history.map(game => ({ ...game, owner_player_num: "12345" })), { type: "player", num: "12345" })).toBe(-30);
  });

  it("does not allocate an active DNO progression before settlement", () => {
    const history = [
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: null },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", dno_progression_result: null },
    ];
    expect(allocateDnoProgressionShares(history).size).toBe(0);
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


describe("dnoProgressionHistoryStatus", () => {
  it("shows running wins, first losses, and a win-then-loss returning to even", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_wager_amount: 20, dno_earned_before: 0, dno_earned_after: 40, dno_match_outcome: "won", dno_progression_result: null })).toMatchObject({ label: "Up $40.00 · TBD", color: "#5FCF9E", settled: false, amount: 40 });
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_wager_amount: 20, dno_earned_before: 0, dno_earned_after: 0, dno_match_outcome: "lost", dno_progression_result: null })).toMatchObject({ label: "Down $20.00 · TBD", color: "#F87171", settled: false, amount: -20 });
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_wager_amount: 20, dno_earned_before: 40, dno_earned_after: 0, dno_match_outcome: "lost", dno_progression_result: null })).toMatchObject({ label: "Even · TBD", color: "#A3A3A3", settled: false, amount: 0 });
  });
  it("removes TBD after settlement and reverses the running position for linked viewers", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_wager_amount: 20, dno_earned_before: 0, dno_earned_after: 40, dno_match_outcome: "won", dno_progression_result: 0 })).toMatchObject({ label: "Up $40.00", color: "#5FCF9E", settled: true, amount: 40 });
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_wager_amount: 20, dno_earned_before: 0, dno_earned_after: 40, dno_match_outcome: "won", dno_progression_result: 0, viewer_perspective: "linked" })).toMatchObject({ label: "Down $40.00", color: "#F87171", settled: true, amount: -40 });
  });
  it("signs each running match from the progression owner's identity, even when the viewer created that match", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    const ownerPerspective = {
      bet_mode: "double_or_nothing",
      dno_wager_amount: 40,
      dno_earned_before: 20,
      dno_earned_after: 40,
      dno_match_outcome: "won",
      dno_progression_result: null,
      dno_progression_owner_profile_id: "jason",
    };
    expect(dnoProgressionHistoryStatus({
      ...ownerPerspective, viewer_profile_id: "bill", viewer_perspective: "creator",
    })).toMatchObject({ label: "Down $40.00 · TBD", amount: -40 });
    expect(dnoProgressionHistoryStatus({
      ...ownerPerspective, viewer_profile_id: "jason", viewer_perspective: "linked",
    })).toMatchObject({ label: "Up $40.00 · TBD", amount: 40 });
  });
  it("does not invent an amount for an interrupted final match", async () => {
    const { dnoProgressionHistoryStatus } = await import("../src/practiceOpponentShortcuts");
    expect(dnoProgressionHistoryStatus({ bet_mode: "double_or_nothing", dno_earned_before: 40, dno_earned_after: null, dno_match_outcome: "interrupted", dno_progression_result: 40 })).toBeNull();
  });
});


describe("groupPracticeHistoryEntries", () => {
  it("groups DNO matches into one chronological progression while retaining ordinary sessions", () => {
    const games = [
      { id: "ordinary", practice_type: "opponent", opponent_name: "Alex", played_at: "2026-11-04" },
      { id: "dno-2", bet_mode: "double_or_nothing", dno_progression_id: "p1", opponent_name: "Jason", played_at: "2026-11-03", dno_progression_result: 20 },
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "p1", opponent_name: "Jason", played_at: "2026-11-01", dno_progression_result: 20 },
      { id: "dno-other", bet_mode: "double_or_nothing", dno_progression_id: "p2", opponent_name: "Chuck", played_at: "2026-11-02", dno_progression_result: 0 },
    ];
    const entries = groupPracticeHistoryEntries(games, new Map([["dno-1", 10], ["dno-2", 10], ["dno-other", 0]]));
    expect(entries.map(entry => entry.key)).toEqual(["game:ordinary", "dno:p1", "dno:p2"]);
    expect(entries[1]).toMatchObject({
      type: "dno", opponentName: "Jason", settled: true, finalAmount: 20,
      gameType: null, setsWon: 0, setsLost: 0, gamesWon: 0, gamesLost: 0,
    });
    expect(entries[1].games.map(game => game.id)).toEqual(["dno-1", "dno-2"]);
    expect(entries[2]).toMatchObject({ type: "dno", opponentName: "Chuck", settled: true, finalAmount: 0 });
  });

  it("summarizes DNO progression game type, set wins/losses, and game wins/losses", () => {
    const entries = groupPracticeHistoryEntries([
      { id: "a", bet_mode: "double_or_nothing", dno_progression_id: "summary", opponent_name: "Jason", game_type: "8ball", winner: "me", game_wins: 3, game_losses: 1, played_at: "2026-12-01" },
      { id: "b", bet_mode: "double_or_nothing", dno_progression_id: "summary", opponent_name: "Jason", game_type: "8ball", winner: "opponent", game_wins: 2, game_losses: 3, played_at: "2026-12-02" },
      { id: "c", bet_mode: "double_or_nothing", dno_progression_id: "summary", opponent_name: "Jason", game_type: "8ball", winner: null, game_wins: 0, game_losses: 0, played_at: "2026-12-03" },
    ]);
    expect(entries[0]).toMatchObject({
      gameType: "8ball", setsWon: 1, setsLost: 1, gamesWon: 5, gamesLost: 4,
    });
  });

  it("keeps every DNO match when the display limit is applied after grouping", () => {
    const games = Array.from({ length: 12 }, (_, index) => ({
      id: `g${index + 1}`, bet_mode: "double_or_nothing", dno_progression_id: "full",
      opponent_name: "Jason", played_at: `2026-12-${String(index + 1).padStart(2,"0")}`,
      dno_progression_result: 20,
    }));
    const entries = groupPracticeHistoryEntries(games, new Map(games.map(game => [game.id, -20 / 12])));
    expect(entries).toHaveLength(1);
    expect(entries[0].games).toHaveLength(12);
    expect(entries[0].finalAmount).toBeCloseTo(-20);
  });

  it("keeps active progressions unsettled and uses their current running position", () => {
    const entries = groupPracticeHistoryEntries([
      { id: "dno-1", bet_mode: "double_or_nothing", dno_progression_id: "active", opponent_name: "Jason", played_at: "2026-11-01", dno_wager_amount: 20, dno_earned_before: 0, dno_earned_after: 40, dno_match_outcome: "won", dno_progression_result: null },
    ]);
    expect(entries[0]).toMatchObject({ type: "dno", settled: false, finalAmount: null, runningStatus: { amount: 40, label: "Up $40.00 · TBD" } });
  });
});
