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

  it("awards Seasonal Championship placement points by the full rulebook bands through 16th place", () => {
    expect(Array.from({ length: 17 }, (_, index) => index + 1).map(regionalSeasonalChampionshipPlacementPoints))
      .toEqual([20, 14, 10, 7, 4, 4, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2, 0]);
    expect([0, 1.5, "not-a-place"].map(regionalSeasonalChampionshipPlacementPoints)).toEqual([0, 0, 0]);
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
      seasonalChampionshipPlacement: 17,
    })).toEqual([]);
  });
});


describe("Regional division ranking award sources", () => {
  it("creates traceable regular-season placement awards from validated standings rows", async () => {
    const { buildRegionalDivisionRankingAwards } = await import("../src/regionalRanking");
    const result = buildRegionalDivisionRankingAwards({
      calendarYear: 2026, seasonId: "season-fall", divisionId: "division-1",
      standings: [
        { teamId: "team-1", position: 1, setsPlayed: 40 },
        { teamId: "team-2", position: 2, setsPlayed: 39 },
        { teamId: "team-3", position: 5, setsPlayed: 38 },
      ],
      standingsSourceRows: [
        { id: "standing-1", team_id: "team-1" },
        { id: "standing-2", team_id: "team-2" },
        { id: "standing-3", team_id: "team-3" },
      ],
    });
    expect(result.warnings).toEqual([]);
    expect(result.awards).toEqual([
      expect.objectContaining({ teamId: "team-1", sourceSeasonId: "season-fall", sourceRecordId: "standing-1", points: 6, setsPlayed: 40 }),
      expect.objectContaining({ teamId: "team-2", sourceSeasonId: "season-fall", sourceRecordId: "standing-2", points: 4, setsPlayed: 39 }),
    ]);
  });

  it("awards three points per recorded Championship playoff match win, excluding byes and Consolation", async () => {
    const { buildRegionalDivisionRankingAwards } = await import("../src/regionalRanking");
    const result = buildRegionalDivisionRankingAwards({
      calendarYear: 2026, seasonId: "season-winter", divisionId: "division-2",
      standings: [{ teamId: "team-a", position: 1, setsPlayed: 30 }],
      playoffMatches: [
        { id: "semi-1", bracket_type: "championship", team_home_id: "team-a", team_away_id: "team-b", winner_team_id: "team-a" },
        { id: "semi-2", bracket_type: "championship", team_home_id: "team-c", team_away_id: "team-a", winner_team_id: "team-a" },
        { id: "bye-1", bracket_type: "championship", team_home_id: "team-a", team_away_id: null, winner_team_id: "team-a", is_bye_home: true },
        { id: "cons-1", bracket_type: "consolation", team_home_id: "team-a", team_away_id: "team-d", winner_team_id: "team-a" },
        { id: "invalid-1", bracket_type: "championship", team_home_id: "team-c", team_away_id: "team-d", winner_team_id: "team-a" },
      ],
    });
    expect(result.awards).toHaveLength(2);
    expect(result.awards).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceRecordId: "semi-1", sourceType: "division_championship", points: 3, setsPlayed: 30 }),
      expect.objectContaining({ sourceRecordId: "semi-2", sourceType: "division_championship", points: 3, setsPlayed: 30 }),
    ]));
  });

  it("does not invent a placement award when its authoritative standings row is missing", async () => {
    const { buildRegionalDivisionRankingAwards } = await import("../src/regionalRanking");
    const result = buildRegionalDivisionRankingAwards({
      calendarYear: 2026, seasonId: "season-fall", divisionId: "division-1",
      standings: [{ teamId: "team-1", position: 1, setsPlayed: 40 }],
      standingsSourceRows: [],
    });
    expect(result.awards).toEqual([]);
    expect(result.warnings).toEqual([{ teamId: "team-1", reason: "missing-standings-source-record" }]);
  });
});


describe("Regional award persistence payload", () => {
  const validPreview = {
    calendarYear: 2026, completedSeasonCount: 1, blockedDivisions: [], ready: true,
    awards: [{
      calendarYear: 2026, teamId: "team-1", sourceSeasonId: "season-1", divisionId: "division-1",
      sourceRecordId: "standing-1", sourceType: "regular_season",
      pointCategory: "regular_season_placement", achievement: "regular_season_place_1",
      placement: 1, points: 6, setsPlayed: 40,
    }, {
      calendarYear: 2026, teamId: "team-1", sourceSeasonId: "season-1", divisionId: "division-1",
      sourceRecordId: "playoff-1", sourceType: "division_championship",
      pointCategory: "division_championship_win", achievement: "division_championship_playoff_win",
      placement: null, points: 3, setsPlayed: 40,
    }],
  };

  it("serializes only validated regular-season and individual playoff-win awards", async () => {
    const { prepareRegionalRankingAwardPersistence } = await import("../src/regionalRanking");
    const result = prepareRegionalRankingAwardPersistence(validPreview);
    expect(result.calendarYear).toBe(2026);
    expect(result.awards).toHaveLength(2);
    expect(result.awards[1]).toMatchObject({
      sourceType: "division_championship", sourceRecordId: "playoff-1",
      pointCategory: "division_championship_win", points: 3,
    });
  });

  it("fails closed when any division source is blocked or the preview is not ready", async () => {
    const { prepareRegionalRankingAwardPersistence } = await import("../src/regionalRanking");
    expect(() => prepareRegionalRankingAwardPersistence({
      ...validPreview, ready: false, blockedDivisions: [{ reason: "missing-source" }],
    })).toThrow(/cannot be persisted/i);
  });

  it("rejects unsupported categories and awards without source identity", async () => {
    const { prepareRegionalRankingAwardPersistence } = await import("../src/regionalRanking");
    expect(() => prepareRegionalRankingAwardPersistence({
      ...validPreview,
      awards: [{ ...validPreview.awards[0], sourceType: "seasonal_championship", pointCategory: "seasonal_championship_placement" }],
    })).toThrow(/only regular-season and Division Championship/i);
    expect(() => prepareRegionalRankingAwardPersistence({
      ...validPreview, awards: [{ ...validPreview.awards[0], sourceRecordId: null }],
    })).toThrow(/identify its team, season, division, and source/i);
  });

  it("enforces the agreed three-point value for each Division Championship match win", async () => {
    const { prepareRegionalRankingAwardPersistence } = await import("../src/regionalRanking");
    expect(() => prepareRegionalRankingAwardPersistence({
      ...validPreview,
      awards: [{ ...validPreview.awards[1], points: 6 }],
    })).toThrow(/individual match win worth three points/i);
  });
});
