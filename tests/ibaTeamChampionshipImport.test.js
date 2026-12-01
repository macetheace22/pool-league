import { describe, expect, it } from "vitest";
import { buildIbaCompletedTeamChampionshipImport, parseIbaTeamChampionshipEventDetailsHtml } from "../src/ibaTeamChampionshipImport";

const scheduleRow = (code, home, homeScore, away, awayScore, winner, duration = "0 hrs 0 min") => `
<tr class="tr-complete"><td>Flight 1</td><td>${code}</td><td>10:00 AM</td><td>10:00 AM</td><td>10:30 AM</td>
<td><div>${home}</div><div><div>${homeScore}</div></div><div><div>${awayScore}</div></div><div>${away}</div></td>
<td>Table 1</td><td>${duration}</td><td>${winner}</td></tr>`;
const eventDetails = { url: "https://www.ibapool.com/Event/Details?id=284!7329639", text: '<input id="id" value="284!7329639"><input id="id" value="2025-masters-championship">' };
const bracket = { bracketId: "188!8105745", response: { url: "https://www.ibapool.com/Event/Details?id=284!7329639&view=Brackets&bracketId=188!8105745", text: `
<div data-id="294!8106298"><span id="name">15308 - Trou Humide</span></div>
<div data-id="294!8106300"><span id="name">76A01 - The Corporation</span></div>
` } };
const schedule = { url: "https://www.ibapool.com/Event/Details?id=284!7329639&view=Schedule&schdView=Complete", text: `
<input id="id" value="284!7329639"><a id="188!8105745">Flight 1</a><table>
${scheduleRow("A1", "Trou Humide", "2", "The Corporation", "5", "The Corporation", "1 hrs 5 min")}
${scheduleRow("A2", "Trou Humide", "", "Bye", "", "Trou Humide")}
</table>` };

describe("IBA completed Team Championship import builder", () => {
  it("derives normalized entries and results only from fetched HTML", () => {
    const result = buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule });
    expect(result.event).toMatchObject({ sourceId: "284!7329639", format: "Masters", state: "Complete" });
    expect(result.entries).toHaveLength(2);
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]).toMatchObject({
      sourceId: "Flight 1::A1", bracketId: "188!8105745",
      homeTeamEntryId: "294!8106298", awayTeamEntryId: "294!8106300",
      winnerTeamEntryId: "294!8106300", score: { home: 2, away: 5 }, isBye: false,
      scheduledAt: null,
    });
    expect(result.matches[1]).toMatchObject({ isBye: true, homeTeamEntryId: "294!8106298", awayTeamEntryId: "", winnerTeamEntryId: "294!8106298", score: null });
    expect(result.summary).toEqual({ entries: 2, matches: 2, playedMatches: 1, byes: 1 });
  });
  it("rejects mismatched schedule event IDs and missing bracket mappings", () => {
    expect(() => buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule: { ...schedule, text: schedule.text.replace("284!7329639", "284!999") } })).toThrow(/does not match/i);
    expect(() => buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule: { ...schedule, text: schedule.text.replace("Flight 1", "Finals") } })).toThrow(/could not be mapped/i);
  });
  it("requires a source-identifiable event format", () => {
    expect(() => parseIbaTeamChampionshipEventDetailsHtml("<title>Midwest event</title>", "123")).toThrow(/did not contain|did not identify/i);
  });
});
