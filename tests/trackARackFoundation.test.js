import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(resolve(root, "supabase/migrations/20261211090000_track_a_rack_data_foundation.sql"), "utf8");
describe("Track-a-Rack data foundation", () => {
 it("adds nullable structured fields without deleting legacy events", () => {
  expect(sql).toContain("add column if not exists rack_id uuid");
  expect(sql).toContain("shot_intent text");
  expect(sql).toContain("execution_type text");
  expect(sql).toContain("cut_direction text");
  expect(sql).not.toMatch(/delete\\s+from\\s+public\\.shot_events/i);
 });
 it("normalizes scratch as a foul while retaining the scratch flag", () => {
  expect(sql).toContain("update public.shot_events set is_foul = true where is_scratch = true");
  expect(sql).toContain("check (not is_scratch or is_foul)");
 });
 it("persists profile defaults and snapshots session settings per rack", () => {
  expect(sql).toContain("public.track_a_rack_preferences");
  expect(sql).toContain("settings_snapshot jsonb");
  expect(sql).toContain("opponent_tracking_enabled boolean not null default false");
 });
 it("stores multiple balls per shot and records manual/automatic provenance", () => {
  expect(sql).toContain("public.track_a_rack_pocketed_balls");
  expect(sql).toContain("unique (shot_event_id,ball_number)");
  expect(sql).toContain("runout_source");
  expect(sql).toContain("'manual','automatic','unknown'");
 });
 it("secures new tables and explicitly grants authenticated Data API access", () => {
  for (const t of ["track_a_rack_preferences","track_a_rack_racks","track_a_rack_pocketed_balls"]) {
   expect(sql).toContain("alter table public." + t + " enable row level security");
  }
  expect(sql).toContain("grant select,insert,update,delete on public.track_a_rack_preferences to authenticated");
  expect(sql).toContain("grant select,insert,update,delete on public.track_a_rack_racks to authenticated");
  expect(sql).toContain("grant select,insert,update,delete on public.track_a_rack_pocketed_balls to authenticated");
  expect(sql).toContain("to authenticated");
 });
});
