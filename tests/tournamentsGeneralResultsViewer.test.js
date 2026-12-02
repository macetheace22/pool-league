import { describe, expect, it } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../src/Tournaments.jsx", import.meta.url), "utf8");

describe("general IBA tournament results viewer", () => {
  it("loads completed non-Team Championship events from the general tournament model", () => {
    expect(source).toContain('from("iba_tournament_events")');
    expect(source).toContain('.neq("event_type", "Team Championship")');
    expect(source).toContain('.eq("event_state", "Complete")');
  });

  it("loads participant links with general event entries", () => {
    expect(source).toContain('from("iba_tournament_entries")');
    expect(source).toContain("entry_participants:iba_tournament_entry_participants");
    expect(source).toContain("participant:iba_tournament_participants");
  });

  it("keeps official placement and entry W-L-F visible without treating it as league statistics", () => {
    expect(source).toContain("entry.placement || entry.finish_position");
    expect(source).toContain("entry.wins ?? 0");
    expect(source).toContain("entry.losses ?? 0");
    expect(source).toContain("entry.forfeits ?? 0");
    expect(source).toContain("Other IBA event results");
  });
});
