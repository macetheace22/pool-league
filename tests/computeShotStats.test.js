import { describe, it, expect } from "vitest";
import { computeShotStats } from "../src/db.js";

const shot = (outcome, extra = {}) => ({ category: "shot", outcome, tags: [], is_scratch: false, is_foul: false, is_miscue: false, ...extra });

describe("computeShotStats", () => {
  it("counts makes/misses and computes make percentage, rounded", () => {
    const events = [shot("make"), shot("miss"), shot("make")];
    const stats = computeShotStats(events);
    expect(stats.totalShots).toBe(3);
    expect(stats.makes).toBe(2);
    expect(stats.misses).toBe(1);
    expect(stats.makePct).toBe(67); // 2/3 = 66.67% -> rounds to 67
  });

  it("scratches/fouls/miscues are counted across ALL categories, not just shots", () => {
    const events = [
      shot("miss", { is_scratch: true }),
      { category: "break", outcome: "make", tags: [], is_scratch: false, is_foul: true, is_miscue: false },
      { category: "safety", outcome: "successful", tags: [], is_scratch: false, is_foul: false, is_miscue: true },
    ];
    const stats = computeShotStats(events);
    expect(stats.scratches).toBe(1);
    expect(stats.fouls).toBe(1);
    expect(stats.miscues).toBe(1);
  });

  it("breaks down by distance/cut/technique tags, including multi-tag shots counting toward each tag", () => {
    const events = [
      shot("make", { tags: ["short"] }),
      shot("miss", { tags: ["short"] }),
      shot("make", { tags: ["long", "bank"] }),
    ];
    const stats = computeShotStats(events);
    expect(stats.byDistance.short).toEqual({ attempts: 2, makes: 1, pct: 50 });
    expect(stats.byDistance.long).toEqual({ attempts: 1, makes: 1, pct: 100 });
    expect(stats.byDistance.medium).toEqual({ attempts: 0, makes: 0, pct: 0 });
    expect(stats.byTechnique.bank).toEqual({ attempts: 1, makes: 1, pct: 100 });
    expect(stats.byTechnique.jump).toEqual({ attempts: 0, makes: 0, pct: 0 });
  });

  it("byCut reads the cut_left/cut_right tag keys specifically", () => {
    const events = [shot("make", { tags: ["cut_left"] }), shot("miss", { tags: ["cut_right"] })];
    const stats = computeShotStats(events);
    expect(stats.byCut.left).toEqual({ attempts: 1, makes: 1, pct: 100 });
    expect(stats.byCut.right).toEqual({ attempts: 1, makes: 0, pct: 0 });
  });

  it("safeties, breaks, and runouts are tracked separately from shot make/miss", () => {
    const events = [
      { category: "safety", outcome: "successful", tags: [], is_scratch: false, is_foul: false, is_miscue: false },
      { category: "safety", outcome: "unsuccessful", tags: [], is_scratch: false, is_foul: false, is_miscue: false },
      { category: "break", outcome: "make", tags: [], is_scratch: true, is_foul: false, is_miscue: false, is_eight_ball_break: true, balls_made_on_break: 3 },
      { category: "runout" },
      { category: "runout" },
    ];
    const stats = computeShotStats(events);
    expect(stats.safeties).toEqual({ attempts: 2, successful: 1, pct: 50 });
    expect(stats.breaks).toEqual({ attempts: 1, made: 1, scratches: 1, eightBall: { attempts: 1, madeOnBreak: 3 } });
    expect(stats.runouts).toBe(2);
    expect(stats.breakAndRuns).toBe(0);
    expect(stats.totalShots).toBe(0); // none of the above are category "shot"
  });

  it("counts Break & Run as a distinct completed-rack event", () => {
    const events = [
      { category: "break_and_run", outcome: null },
      { category: "break_and_run", outcome: null },
      { category: "runout" },
    ];
    const stats = computeShotStats(events);
    expect(stats.breakAndRuns).toBe(2);
    expect(stats.runouts).toBe(1);
  });

  it("empty input returns all zeros with no division-by-zero (NaN/Infinity) anywhere", () => {
    const stats = computeShotStats([]);
    expect(stats.totalShots).toBe(0);
    expect(stats.makePct).toBe(0);
    expect(stats.byDistance.short).toEqual({ attempts: 0, makes: 0, pct: 0 });
    expect(stats.safeties).toEqual({ attempts: 0, successful: 0, pct: 0 });
    expect(stats.breaks).toEqual({ attempts: 0, made: 0, scratches: 0, eightBall: { attempts: 0, madeOnBreak: 0 } });
    expect(stats.runouts).toBe(0);
    expect(stats.breakAndRuns).toBe(0);
  });


  it("uses structured shot fields for analysis while preserving legacy tag fallback", () => {
    const events = [
      shot("make", { execution_type:"jump", distance:"long", cut_direction:"left", shot_intent:"offensive", turn_result:"retained", balls_pocketed_total:2 }),
      shot("miss", { execution_type:"bank", distance:"short", cut_direction:"straight", shot_intent:"two_way", turn_result:"passed", balls_pocketed_total:0 }),
      shot("make", { tags:["kick","medium","cut_right"] }),
      { category:"shot", outcome:"make", is_foul:true, foul_subtype:"wrong_first_contact", balls_pocketed_total:1, pocketed_balls:[{ball_number:8,is_winning_ball:true}] },
    ];
    const stats = computeShotStats(events);
    expect(stats.byDistance.long).toEqual({attempts:1,makes:1,pct:100});
    expect(stats.byDistance.medium).toEqual({attempts:1,makes:1,pct:100});
    expect(stats.byCut.left.attempts).toBe(1);
    expect(stats.byCut.straight.attempts).toBe(1);
    expect(stats.byCut.right.attempts).toBe(1);
    expect(stats.byTechnique.jump.attempts).toBe(1);
    expect(stats.byTechnique.bank.attempts).toBe(1);
    expect(stats.byTechnique.kick.attempts).toBe(1);
    expect(stats.byIntent).toEqual({offensive:1,defensive:0,two_way:1});
    expect(stats.byTurnResult).toEqual({retained:1,passed:1,rack_won:0});
    expect(stats.foulTypes).toEqual({wrong_first_contact:1});
    expect(stats.ballsPocketed).toBe(3);
    expect(stats.identifiedBalls).toBe(1);
    expect(stats.winningBalls).toBe(1);
  });

  it("a shot event with no tags array (undefined) doesn't crash the tag breakdown", () => {
    const events = [{ category: "shot", outcome: "make", is_scratch: false, is_foul: false, is_miscue: false }];
    expect(() => computeShotStats(events)).not.toThrow();
    const stats = computeShotStats(events);
    expect(stats.totalShots).toBe(1);
    expect(stats.byDistance.short.attempts).toBe(0);
  });
});


  it("tracks 8-ball breaks and balls made on the break separately", () => {
    const events = [
      { category: "break", outcome: "make", tags: [], is_scratch: false, is_foul: false, is_miscue: false, is_eight_ball_break: true, balls_made_on_break: 2 },
      { category: "break", outcome: "miss", tags: [], is_scratch: false, is_foul: false, is_miscue: false, is_eight_ball_break: true, balls_made_on_break: 0 },
      { category: "break", outcome: "make", tags: [], is_scratch: false, is_foul: false, is_miscue: false, is_eight_ball_break: false, balls_made_on_break: null },
    ];
    const stats = computeShotStats(events);
    expect(stats.breaks.attempts).toBe(3);
    expect(stats.breaks.eightBall).toEqual({ attempts: 2, madeOnBreak: 2 });
  });
