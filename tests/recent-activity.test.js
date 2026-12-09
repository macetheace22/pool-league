import { describe, expect, it } from "vitest";
import { buildRecentActivity, groupRecentActivity } from "../src/Dashboard";

describe("Recent Activity feed", () => {
  it("combines league matches and Practice sessions in newest-first order", () => {
    const items = buildRecentActivity([
      { team: { id: "team-a", name: "Team A" }, myCompleted: [
        { id: "match-1", division_id: "division-a", team_home_id: "team-a", team_home_points: 8, team_away_points: 4, team_away_name: "Team B", confirmed_at: "2026-10-02T20:00:00Z", week_date: "10/2/2026", state: { sets: [{ playerHome: { num: "12" }, playerAway: { num: "34" }, racks: [{ home: 1, away: 0 }, { home: 0, away: 1 }, { home: 1, away: 0 }] }] } },
      ] },
    ], [
      { id: "practice-1", opponent_name: "Jordan", played_at: "2026-10-03T20:00:00Z", winner: "me", practice_type: "opponent", my_score: 9, opponent_score: 6, game_wins: 3, game_losses: 2, my_winnings: 20, opponent_winnings: 0 },
    ], "12");
    expect(items.map(item => item.key)).toEqual(["practice:practice-1", "league:match-1:team-a"]);
    expect(items[0]).toMatchObject({ title: "Practice vs Jordan", resultLabel: "Won", dateLabel: "10/3/2026", scoreLabel: "9 – 6", gamesLabel: "3–2", wagerLabel: "+$20.00", wagerColor: "#5FCF9E", outcomeLabel: "Won" });
    expect(items[1]).toMatchObject({ title: "vs Team B", typeLabel: "League", divisionId: "division-a", resultLabel: "8 – 4", scoreLabel: "8 – 4", gamesLabel: "2–1", outcomeLabel: "Won" });
  });

  it("uses the signed-in player's team perspective for away matches", () => {
    const [item] = buildRecentActivity([
      { team: { id: "team-away", name: "Away Team" }, myCompleted: [
        { id: "match-2", team_home_id: "team-home", team_away_id: "team-away", team_home_points: 2, team_away_points: 7, team_home_name: "Home Team", team_away_name: "Away Team", confirmed_at: "2026-10-01T20:00:00Z" },
      ] },
    ], []);
    expect(item).toMatchObject({ title: "vs Home Team", resultLabel: "7 – 2" });
  });

  it("marks Practice activity with its play type", () => {
    const [item] = buildRecentActivity([], [
      { id: "practice-3", opponent_name: "Alex", played_at: "2026-10-04T20:00:00Z", winner: "opponent", practice_type: "opponent", my_winnings: 0, opponent_winnings: 15 },
    ]);
    expect(item).toMatchObject({ type: "practice", typeLabel: "Practice", title: "Practice vs Alex", outcomeLabel: "Lost", wagerLabel: "−$15.00", wagerColor: "#F87171" });
  });

  it("colors a zero-dollar DNO result by match outcome rather than amount", () => {
    const [won] = buildRecentActivity([], [
      { id: "dno-won", opponent_name: "Alex", played_at: "2026-10-05T20:00:00Z", winner: "me", practice_type: "opponent", bet_mode: "double_or_nothing", my_winnings: 0, opponent_winnings: 0, dno_match_outcome: "won", dno_earned_before: 0, dno_earned_after: 0, dno_wager_amount: 10, dno_progression_result: "settled" },
    ]);
    const [lost] = buildRecentActivity([], [
      { id: "dno-lost", opponent_name: "Alex", played_at: "2026-10-05T20:00:00Z", winner: "opponent", practice_type: "opponent", bet_mode: "double_or_nothing", my_winnings: 0, opponent_winnings: 0, dno_match_outcome: "lost", dno_earned_before: 20, dno_earned_after: 0, dno_wager_amount: 10, dno_progression_result: "settled" },
    ]);
    expect(won.wagerLabel).toBe("$0.00");
    expect(won.wagerColor).toBe("#5FCF9E");
    expect(lost.wagerLabel).toBe("$0.00");
    expect(lost.wagerColor).toBe("#F87171");
  });

  it("includes completed Skills & Drills sessions without an opponent name", () => {
    const [item] = buildRecentActivity([], [
      { id: "practice-2", practice_type: "skills_drills", played_at: "2026-10-01T20:00:00Z", winner: null },
    ]);
    expect(item).toMatchObject({ title: "Skills & Drills", resultLabel: "Completed" });
  });
  it("groups activity by play type, newest within each group, with groups ordered by latest activity", () => {
    const items = [
      { key: "league:old", type: "league", typeLabel: "League", timestamp: "2026-10-01T20:00:00Z" },
      { key: "practice:new", type: "practice", typeLabel: "Practice", timestamp: "2026-10-04T20:00:00Z" },
      { key: "league:new", type: "league", typeLabel: "League", timestamp: "2026-10-03T20:00:00Z" },
      { key: "practice:old", type: "practice", typeLabel: "Practice", timestamp: "2026-10-02T20:00:00Z" },
    ];

    const groups = groupRecentActivity(items, 4);
    expect(groups.map(group => group.type)).toEqual(["practice", "league"]);
    expect(groups[0].items.map(item => item.key)).toEqual(["practice:new", "practice:old"]);
    expect(groups[1].items.map(item => item.key)).toEqual(["league:new", "league:old"]);
  });

  it("keeps group order driven by the newest event in each type", () => {
    const groups = groupRecentActivity([
      { key: "league:new", type: "league", typeLabel: "League", timestamp: "2026-10-03T20:00:00Z" },
      { key: "practice:new", type: "practice", typeLabel: "Practice", timestamp: "2026-10-04T20:00:00Z" },
    ], 4);
    expect(groups.map(group => group.type)).toEqual(["practice", "league"]);
  });

  it("limits the grouped activity to the same 4/10 visible-item cap", () => {
    const items = [
      { key: "practice:4", type: "practice", typeLabel: "Practice", timestamp: "2026-10-04T20:00:00Z" },
      { key: "league:3", type: "league", typeLabel: "League", timestamp: "2026-10-03T20:00:00Z" },
      { key: "practice:2", type: "practice", typeLabel: "Practice", timestamp: "2026-10-02T20:00:00Z" },
      { key: "league:1", type: "league", typeLabel: "League", timestamp: "2026-10-01T20:00:00Z" },
      { key: "practice:0", type: "practice", typeLabel: "Practice", timestamp: "2026-09-30T20:00:00Z" },
    ];
    expect(groupRecentActivity(items, 4).flatMap(group => group.items)).toHaveLength(4);
  });

});
