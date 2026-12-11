import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(resolve(root, "src/SharedRackTracker.jsx"), "utf8");
const migration = readFileSync(resolve(root, "supabase/migrations/20261211220000_track_a_rack_foul_classifications.sql"), "utf8");

describe("Track-a-Rack foul classifications", () => {
  it("offers the approved foul categories", () => {
    for (const subtype of ["scratch", "wrong_first_contact", "no_rail_after_contact", "cue_ball_off_table", "double_hit", "push_shot", "other"]) {
      expect(source).toContain(`value="${subtype}"`);
      expect(migration).toContain(`'${subtype}'`);
    }
  });

  it("keeps scratch as a foul subtype and retains the legacy scratch flag", () => {
    expect(source).toContain('foul_subtype: isFoul ? (scratch ? "scratch" : foulSubtype) : null');
    expect(source).toContain('setScratch(value==="scratch")');
    expect(source).toContain('is_scratch: scratch, is_foul: isFoul');
  });

  it("keeps miscues independent from foul classification", () => {
    expect(source).toContain('is_miscue: miscue');
    expect(source).toContain('Miscue</label>');
  });

  it("changes only the Track-a-Rack subtype constraint without changing permissions", () => {
    expect(migration).toContain("drop constraint if exists shot_events_foul_subtype_check");
    expect(migration).toContain("add constraint shot_events_foul_subtype_check");
    expect(migration).not.toMatch(/create policy|grant |revoke |delete from/i);
  });
});
