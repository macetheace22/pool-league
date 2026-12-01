import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const db = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const admin = readFileSync(new URL("../src/AdminApp.jsx", import.meta.url), "utf8");
const schema = readFileSync(new URL("../supabase/migrations/20261201160000_iba_general_tournament_model.sql", import.meta.url), "utf8");

describe("tournament participation in My Stats", () => {
  it("loads only event entries linked through the exact league player number", () => {
    const start = db.indexOf("export async function listPlayerTournamentHistory");
    const end = db.indexOf("export async function getStatsForDivisions", start);
    const query = db.slice(start, end);
    expect(query).toContain('from("iba_tournament_entry_participants")');
    expect(query).toContain("participant:iba_tournament_participants!inner(league_player_num)");
    expect(query).toContain('.eq("participant.league_player_num", number)');
    expect(query).toContain("entry:iba_tournament_entries!inner(");
    expect(query).toContain("event:iba_tournament_events!inner(");
  });

  it("labels team W/L as team results and does not add them to the player's personal record", () => {
    expect(admin).toContain("Tournament Participation");
    expect(admin).toContain("Team results are shown as team results, not individual match statistics.");
    expect(admin).toContain("` · Team record: ${entry.wins ?? \"—\"}–${entry.losses ?? \"—\"}`");
    expect(admin).toContain("No linked IBA tournament participation has been imported");
    expect(schema).toContain("unique (entry_id, participant_id)");
  });

  it("keeps tournament history behind the existing Tournaments source filter", () => {
    expect(admin).toContain('const includeTournaments = selectedSources.includes("tournaments")');
    expect(admin).toContain("db.listPlayerTournamentHistory(playerNum)");
    expect(admin).toContain("{includeTournaments && (");
    expect(admin).toContain('Connect your IBA player number in My Profile');
  });
});
