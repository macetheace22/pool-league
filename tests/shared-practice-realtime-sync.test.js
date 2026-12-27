import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("shared Practice realtime synchronization", () => {
  it("discovers newly inserted participant-visible practice matches", () => {
    const db = read("src/db.js");
    const discovery = db.slice(
      db.indexOf("export function subscribeToPracticeMatchDiscovery"),
      db.indexOf("export async function listPracticeGameResults")
    );
    expect(discovery).toContain('event: "INSERT"');
    expect(discovery).toContain('table: "practice_games"');
    expect(discovery).toContain("supabase.removeChannel(channel)");
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("db.subscribeToPracticeMatchDiscovery(profile.id, refreshSharedPracticeLists)");
    expect(practice).toContain("db.listMyUnfinishedPracticeGames(profile.id)");
    expect(practice).toContain("setUnfinishedGames(nextUnfinished ?? [])");
  });

  it("uses active progression membership rather than the financial result to detect DNO completion", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("const progressionStillActive = !!progressionId");
    expect(practice).toContain("!progressionStillActive");
    expect(practice).toContain("await onDnoEndedRef.current?.(completion)");
    expect(practice).not.toContain("Number(existing.dno_progression_result ?? NaN) === 0");
    expect(practice).not.toContain("Number(completion?.dno_progression_result ?? NaN) === 0");
    expect(practice).not.toContain("!!game.dno_progression_result");
  });

  it("returns to Practice when a completed DNO is resumed after the other player ended it", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("game.dno_progression_id && !activeProgression");
    expect(practice).toContain('navigate("/practice?home=1", { replace: true })');
  });
});
