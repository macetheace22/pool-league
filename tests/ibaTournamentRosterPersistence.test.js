import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const migration = fs.readFileSync(path.resolve("supabase/migrations/20261201200000_iba_tournament_roster_snapshots.sql"), "utf8");
const persistence = fs.readFileSync(path.resolve("src/ibaTournamentRosterPersistence.js"), "utf8");
const endpoint = fs.readFileSync(path.resolve("api/iba-team-championship-import.js"), "utf8");

describe("IBA tournament roster persistence", () => {
  it("stores append-only roster snapshots with authenticated read access only", () => {
    expect(migration).toContain("create table if not exists public.iba_tournament_roster_snapshots");
    expect(migration).toContain("import_id uuid not null references public.iba_tournament_imports(id)");
    expect(migration).toContain("entry_id uuid not null references public.iba_tournament_entries(id)");
    expect(migration).toContain("check (jsonb_typeof(roster) = 'array')");
    expect(migration).toContain("alter table public.iba_tournament_roster_snapshots enable row level security");
    expect(migration).toContain("revoke all on public.iba_tournament_roster_snapshots from public, anon");
    expect(migration).toContain("grant select on public.iba_tournament_roster_snapshots to authenticated");
    expect(migration).toContain("add column if not exists completed_at timestamptz");
  });

  it("uses a non-partial unique player-number key for Supabase upsert conflict inference", () => {
    expect(migration).toContain("drop index if exists public.idx_iba_tournament_participants_source_player_num");
    expect(migration).toMatch(/create unique index idx_iba_tournament_participants_source_player_num\s+on public\.iba_tournament_participants\(source_system, source_player_num\);/i);
    expect(persistence).toContain('onConflict: "source_system,source_player_num"');
    expect(persistence).toContain('.from("players").select("num").in("num", playerNumbers)');
    expect(persistence).not.toMatch(/\.eq\("display_name"|\.eq\("name"/);
  });

  it("persists team membership and an append-only snapshot for every fetched roster", () => {
    expect(persistence).toContain('from("iba_tournament_entries")');
    expect(persistence).toContain('from("iba_tournament_entry_participants")');
    expect(persistence).toContain('from("iba_tournament_roster_snapshots").insert(snapshots)');
    expect(persistence).toContain("league_team_id = candidates.length === 1");
    expect(endpoint).toContain('source.getRoster(sourceTeamEntryId)');
    expect(endpoint).toContain("parseIbaTeamRosterResponse(raw.text)");
    expect(endpoint).toContain("persistIbaTournamentRosterImport");
  });

  it("retains a failed import status and error when roster persistence fails", () => {
    expect(persistence).toContain('import_state: "Failed"');
    expect(persistence).toContain("warnings: [{ message: error.message }]");
  });
});
