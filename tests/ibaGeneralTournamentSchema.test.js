import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const migrationPath = path.resolve("supabase/migrations/20261201160000_iba_general_tournament_model.sql");
const sql = fs.readFileSync(migrationPath, "utf8");

describe("general IBA tournament persistence migration", () => {
  it("models all event entry shapes and participant identity reconciliation", () => {
    expect(sql).toContain("create table if not exists public.iba_tournament_events");
    expect(sql).toContain("create table if not exists public.iba_tournament_participants");
    expect(sql).toContain("league_player_num text references public.players(num)");
    expect(sql).toContain("identity_status in ('Unmatched','Needs Review','Confirmed')");
    expect(sql).toContain("entry_type in ('Team','Player','Pair','Other')");
    expect(sql).toContain("league_team_id uuid references public.teams(id)");
    expect(sql).toContain("create table if not exists public.iba_tournament_entry_participants");
  });

  it("supports partial imports and preserves bracket position metadata", () => {
    expect(sql).toContain("import_state in ('Started','Succeeded','Partial','Failed')");
    expect(sql).toContain("event_state in ('Pending','Scheduled','In Progress','Complete','Unknown')");
    expect(sql).toContain("round_number integer");
    expect(sql).toContain("bracket_position integer");
    expect(sql).toContain("source_payload jsonb");
  });

  it("locks down writes and explicitly grants authenticated read access", () => {
    for (const table of ["events","imports","participants","entries","entry_participants","matches"]) {
      expect(sql).toContain(`alter table public.iba_tournament_${table} enable row level security`);
      expect(sql).toContain(`revoke all on public.iba_tournament_${table} from public, anon`);
      expect(sql).toContain(`grant select on public.iba_tournament_${table} to authenticated`);
    }
  });
});
