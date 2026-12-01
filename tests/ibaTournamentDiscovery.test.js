import { describe, expect, it } from "vitest";
import { parseIbaTeamChampionshipCatalog } from "../src/ibaTournamentDiscovery";

describe("IBA Team Championship catalogue parser", () => {
  it("discovers supported Team Championship events and excludes unrelated formats", () => {
    const html = `
      <div class="event-card">
        <h4>Advanced Championship</h4><h5>2026 Midwest Championship</h5>
        <p>March 5th-14th, 2027</p><p>Image Eight Ball Team</p><p>0 Entries - Double Elimination</p>
        <span>Pending</span><a href="/Event/Details?id=284!7001">Details</a>
      </div>
      <div class="event-card">
        <h4>Master Championship</h4><h5>2026 Midwest Championship</h5>
        <p>Image Eight Ball Team</p><p>76 Entries</p><a href="/Event/Details?id=284!7002">Details</a>
      </div>
      <div class="event-card">
        <h4>Round Robin</h4><h5>2026 Midwest Shootout</h5>
        <p>Image Eight Ball Team</p><a href="/Event/Details?id=284!7003">Details</a>
      </div>
      <div class="event-card">
        <h4>Singles Championship</h4><h5>2026 Midwest Championship</h5>
        <p>Image Eight Ball Singles</p><a href="/Event/Details?id=284!7004">Details</a>
      </div>
      <div class="event-card">
        <h4>Open Championship</h4><h5>2026 Midwest Championship</h5>
        <p>Image Eight Ball Team</p><a href="/Event/Details?id=284!7005">Details</a>
      </div>`;
    const events = parseIbaTeamChampionshipCatalog(html);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ eventId: "284!7001", eventName: "Advanced Championship", programName: "2026 Midwest Championship", format: "Advanced", state: "active" });
    expect(events[1]).toMatchObject({ eventId: "284!7002", format: "Masters", state: "completed" });
    expect(events[2]).toMatchObject({ eventId: "284!7005", format: "Open" });
  });
});
