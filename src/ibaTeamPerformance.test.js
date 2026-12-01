import { describe, expect, it } from "vitest";
import { buildIbaTeamPerformance } from "./ibaTeamPerformance";

const entries = [{ id: "a" }, { id: "b" }, { id: "c" }];

describe("buildIbaTeamPerformance", () => {
  it("totals wins, losses, matches, and points for each team", () => {
    const stats = buildIbaTeamPerformance(entries, [
      { home_entry_id: "a", away_entry_id: "b", winner_entry_id: "a", score: { home: 9, away: 4 } },
      { home_entry_id: "c", away_entry_id: "a", winner_entry_id: "c", score: { home: 7, away: 6 } },
      { home_entry_id: "b", away_entry_id: "c", winner_entry_id: "b", score: { home: 8, away: 5 } },
    ]);

    expect(stats.get("a")).toEqual({ entryId: "a", matchesPlayed: 2, wins: 1, losses: 1, pointsFor: 15, pointsAgainst: 11 });
    expect(stats.get("b")).toEqual({ entryId: "b", matchesPlayed: 2, wins: 1, losses: 1, pointsFor: 12, pointsAgainst: 14 });
    expect(stats.get("c")).toEqual({ entryId: "c", matchesPlayed: 2, wins: 1, losses: 1, pointsFor: 12, pointsAgainst: 14 });
  });

  it("excludes byes and incomplete or inconsistent match rows", () => {
    const stats = buildIbaTeamPerformance(entries, [
      { is_bye: true, home_entry_id: "a", away_entry_id: null, winner_entry_id: "a", score: null },
      { home_entry_id: "a", away_entry_id: "b", winner_entry_id: null, score: { home: 9, away: 4 } },
      { home_entry_id: "a", away_entry_id: "b", winner_entry_id: "c", score: { home: 9, away: 4 } },
      { home_entry_id: "a", away_entry_id: "b", winner_entry_id: "a", score: { home: null, away: 4 } },
    ]);

    expect(stats.get("a")).toEqual({ entryId: "a", matchesPlayed: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 });
    expect(stats.get("b")).toEqual({ entryId: "b", matchesPlayed: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 });
    expect(stats.get("c")).toEqual({ entryId: "c", matchesPlayed: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 });
  });

  it("supports numeric score strings and excludes teams missing from the entry list", () => {
    const stats = buildIbaTeamPerformance(entries, [
      { home_entry_id: "a", away_entry_id: "outside", winner_entry_id: "a", score: { home: "10", away: "2" } },
      { home_entry_id: "a", away_entry_id: "b", winner_entry_id: "b", score: { home: "3", away: "8" } },
    ]);

    expect(stats.get("a")).toEqual({ entryId: "a", matchesPlayed: 1, wins: 0, losses: 1, pointsFor: 3, pointsAgainst: 8 });
  });
});
