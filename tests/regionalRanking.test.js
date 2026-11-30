import { describe, expect, it } from "vitest";
import {
  buildRegionalRankingAwards,
  regionalDivisionChampionshipWinPoints,
  regionalRegularSeasonPlacementPoints,
  regionalSeasonalChampionshipPlacementPoints,
} from "../src/regionalRanking";

describe("regional ranking point rules", () => {
  it("awards regular-season placement points only for places 1 through 4", () => {
    expect([1, 2, 3, 4, 5].map(regionalRegularSeasonPlacementPoints)).toEqual([6, 4, 2, 1, 0]);
  });

  it("awards seasonal championship placement points for places 1 through 6", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(regionalSeasonalChampionshipPlacementPoints)).toEqual([20, 14, 10, 7, 4, 2, 0]);
  });

  it("awards three points for each Division Championship playoff win", () => {
    expect(regionalDivisionChampionshipWinPoints()).toBe(3);
  });

  it("builds separately traceable award rows from authoritative source inputs", () => {
    const rows = buildRegionalRankingAwards({
      calendarYear: 2026,
      teamId: "team-1",
      seasonId: "season-fall",
      divisionId: "division-1",
      regularSeasonPlacement: 2,
      seasonalChampionshipPlacement: 5,
      divisionChampionshipWins: 2,
      setsPlayed: 42,
      sourceRecordIds: {
        regularSeason: "standings-1",
        seasonalChampionship: "tournament-1",
        divisionChampionshipWins: ["playoff-1", "playoff-2"],
      },
    });

    expect(rows).toEqual([
      expect.objectContaining({
        calendarYear: 2026,
        teamId: "team-1",
        sourceType: "regular_season",
        pointCategory: "regular_season_placement",
        placement: 2,
        points: 4,
        setsPlayed: 42,
        sourceRecordId: "standings-1",
      }),
      expect.objectContaining({
        sourceType: "seasonal_championship",
        pointCategory: "seasonal_championship_placement",
        placement: 5,
        points: 4,
        sourceRecordId: "tournament-1",
      }),
      expect.objectContaining({
        sourceType: "division_championship",
        pointCategory: "division_championship_win",
        points: 3,
        sourceRecordId: "playoff-1",
      }),
      expect.objectContaining({
        sourceType: "division_championship",
        pointCategory: "division_championship_win",
        points: 3,
        sourceRecordId: "playoff-2",
      }),
    ]);
  });

  it("does not create awards for placements that carry no Regional points", () => {
    expect(buildRegionalRankingAwards({
      calendarYear: 2026,
      teamId: "team-1",
      regularSeasonPlacement: 5,
      seasonalChampionshipPlacement: 7,
    })).toEqual([]);
  });
});
