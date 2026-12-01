import { describe, expect, it } from "vitest";
import { parseIbaGeneralTournamentCatalog } from "../src/ibaGeneralTournamentDiscovery";

describe("IBA general tournament catalogue discovery", () => {
  it("retains all published event types instead of filtering to team championships", () => {
    const html = `
      <div class="event-card"><h4>Advanced Hard Luck</h4><h5>2025 Midwest Championship</h5><p>March 7th, 2026</p><p>Eight Ball Team</p><p>16 Entries - Single Elimination</p><a href="/Event/Details?id=284!1">Details</a></div>
      <div class="event-card"><h4>Scotch Doubles</h4><h5>2026 Midwest Shootout</h5><p>December 2nd, 2026</p><p>Eight Ball Scotch Doubles</p><p>96 Entries - Double Elimination</p><span>Pending</span><a href="/Event/Details?id=284!2">Details</a></div>
      <div class="event-card"><h4>MVP Championship</h4><h5>2026 Midwest Shootout</h5><p>Eight Ball Singles</p><p>208 Entries</p><span>Pending</span><a href="/Event/Details?id=284!3">Details</a></div>
      <div class="event-card"><h4>Round Robin</h4><h5>2026 Midwest Shootout</h5><p>Eight Ball Team</p><a href="/Event/Details?id=284!4">Details</a></div>
      <div class="event-card"><h4>Advanced Championship</h4><h5>2026 Midwest Championship</h5><p>March 5th-14th, 2027</p><p>Eight Ball Team</p><p>0 Entries</p><span>Pending</span><a href="/Event/Details?id=284!5">Details</a></div>`;
    const events=parseIbaGeneralTournamentCatalog(html);
    expect(events).toHaveLength(5);
    expect(events.map(event=>event.eventType)).toEqual(["Hard Luck","Scotch Doubles","MVP","Round Robin","Team Championship"]);
    expect(events[0]).toMatchObject({programYear:2025,state:"completed",format:"Team"});
    expect(events[1]).toMatchObject({programYear:2026,state:"active",format:"Scotch Doubles"});
    expect(events[2]).toMatchObject({eventType:"MVP",format:"Singles"});
    expect(events[4].supportedTeamChampionship).toBe(false);
  });
  it("preserves program year separately from the actual event date", () => {
    const [event]=parseIbaGeneralTournamentCatalog(`<div class="event-card"><h4>Open Championship</h4><h5>2025 Midwest Championship</h5><p>March 13th-15th, 2026</p><p>Eight Ball Team</p><a href="/Event/Details?id=284!6">Details</a></div>`);
    expect(event.programYear).toBe(2025);
    expect(event.date).toContain("2026");
  });
});
