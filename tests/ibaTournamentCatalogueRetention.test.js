import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const sql = fs.readFileSync(path.resolve("supabase/migrations/20261201170000_iba_catalogue_retention.sql"), "utf8");

describe("IBA catalogue retention migration", () => {
  it("tracks catalogue scan outcomes and event visibility without deleting events", () => {
    expect(sql).toContain("create table if not exists public.iba_tournament_catalog_scans");
    expect(sql).toContain("scan_state in ('Started','Succeeded','Failed')");
    expect(sql).toContain("is_listed_on_iba boolean not null default false");
    expect(sql).toContain("last_seen_in_catalog_at");
    expect(sql).toContain("removed_from_catalog_at");
    expect(sql).toContain("last_catalog_scan_id");
    expect(sql).toContain("is_manually_hidden");
    expect(sql).not.toMatch(/delete\\s+from\\s+public\\.iba_tournament_events/i);
    expect(sql).not.toMatch(/truncate\\s+table\\s+public\\.iba_tournament_events/i);
  });

  it("secures the new scan history table", () => {
    expect(sql).toContain("alter table public.iba_tournament_catalog_scans enable row level security");
    expect(sql).toContain("revoke all on public.iba_tournament_catalog_scans from public, anon");
    expect(sql).toContain("grant select on public.iba_tournament_catalog_scans to authenticated");
  });
});
