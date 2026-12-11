import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = relative => fs.readFileSync(path.join(process.cwd(), relative), "utf8");

describe("shared Practice Track-a-Rack", () => {
  it("uses one creator-owned rack ledger for both participants", () => {
    const db = read("src/db.js");
    const tracker = read("src/SharedRackTracker.jsx");
    expect(db).toContain("get_or_create_shared_practice_track_rack");
    expect(tracker).toContain("sharedPracticeMode");
    expect(tracker).toContain("shouldEnableSharedOpponentTracking");
  });

  it("resolves the actual linked identities from both sides of a shared match", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("practiceCreatorProfileId: existing.created_by");
    expect(practice).toContain("sharedWithProfileId: existing.shared_with_profile_id");
    expect(practice).toContain("sharedOpponentIdentity");
    expect(practice).toContain("sharedPracticeMode={session.sharedPracticeMode === true}");
  });

  it("limits shared rack RPC and cross-participant reads/writes to the exact shared Practice game", () => {
    const sql = read("supabase/migrations/20261211230000_shared_practice_track_a_rack.sql");
    expect(sql).toContain("pg.created_by = v_caller or pg.shared_with_profile_id = v_caller");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("pg.created_by = (select auth.uid()) or pg.shared_with_profile_id = (select auth.uid())");
    expect(sql).toContain("public.can_write_practice_shot_event(context_id, player_num, profile_id)");
    expect(sql).not.toMatch(/context_type\s*=\s*'live_match'[\s\S]{0,300}shared_with_profile_id/);
  });
});
