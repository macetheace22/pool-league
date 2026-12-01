import { describe, expect, it } from "vitest";
import { buildIbaCompletedTeamChampionshipImport, parseIbaTeamChampionshipEventDetailsHtml } from "../src/ibaTeamChampionshipImport";
import { parseIbaTeamChampionshipResultsHtml } from "../src/ibaTournamentHtmlParser";

const actualResultsHtml = `
<table>
  <tbody>
    <tr class="tr-primary clickable" data-type="Team" data-event="284!7329639">
      <td id="Place"> 33rd/48th</td>
      <td id="Name">Shots Fired</td>
      <td id="Record"><span class="win">W</span><span class="loss">L</span><span class="win">W</span><span class="win">W</span><span class="loss">L</span></td>
      <td id="Prize">$175.00</td>
      <td id="Matches" style="display:none;">4</td>
      <td id="Wins" style="display:none;">2</td>
    </tr>
    <tr class="tr-primary clickable" data-type="Team" data-event="284!7329639" data-team="294!8106374">
      <td id="Place"> 33rd/48th</td><td id="Name">Two of Clubs</td>
      <td id="Record"><span class="win">W</span><span class="win">W</span><span class="loss">L</span><span class="loss">L</span></td>
      <td id="Prize">$175.00</td><td id="Matches" style="display:none;">3</td><td id="Wins" style="display:none;">1</td>
    </tr>
  </tbody>
</table>`;

const scheduleRow = (code, home, homeScore, away, awayScore, winner, duration = "0 hrs 0 min") => `
<tr class="tr-complete"><td>Flight 1</td><td>${code}</td><td>10:00 AM</td><td>10:00 AM</td><td>10:30 AM</td>
<td><div>${home}</div><div><div>${homeScore}</div></div><div><div>${awayScore}</div></div><div>${away}</div></td>
<td>Table 1</td><td>${duration}</td><td>${winner}</td></tr>`;
const eventDetails = { url: "https://www.ibapool.com/Event/Details?id=284!7329639", text: '<input id="id" value="284!7329639"><input id="id" value="2025-masters-championship"><table><tr><th>Place</th><th>Name</th><th>Match Record</th><th>Earnings</th></tr><tr><td>1st</td><td>Oddballs</td><td>W W L</td><td>$750.00</td></tr><tr><td>2nd</td><td>Bustin Balls</td><td>W L L</td><td>$400.00</td></tr></table>' };
const bracket = { bracketId: "188!8105745", response: { url: "https://www.ibapool.com/Event/Details?id=284!7329639&view=Brackets&bracketId=188!8105745", text: `
<div data-id="294!8106298"><span id="name">15308 - Oddballs</span></div>
<div data-id="294!8106300"><span id="name">76A01 - Bustin Balls</span></div>
` } };
const schedule = { url: "https://www.ibapool.com/Event/Details?id=284!7329639&view=Schedule&schdView=Complete", text: `
<input id="id" value="284!7329639"><a id="188!8105745">Flight 1</a><table>
${scheduleRow("A1", "Oddballs", "255", "Bustin Balls", "495", "Bustin Balls", "1 hrs 5 min")}
${scheduleRow("A2", "Oddballs", "", "Bye", "", "Oddballs")}
</table>` };

describe("IBA completed Team Championship import builder", () => {
  it("derives normalized entries and results only from fetched HTML", () => {
    const result = buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule });
    expect(result.event).toMatchObject({ sourceId: "284!7329639", format: "Masters", state: "Complete" });
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({ placement: "1st", officialResult: { wins: 2, losses: 1, earnings: "$750.00" } });
    expect(result.entries[1]).toMatchObject({ placement: "2nd", officialResult: { wins: 1, losses: 2 } });
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]).toMatchObject({
      sourceId: "Flight 1::A1", bracketId: "188!8105745",
      homeTeamEntryId: "294!8106298", awayTeamEntryId: "294!8106300",
      winnerTeamEntryId: "294!8106300", score: { home: 255, away: 495 }, isBye: false,
      scheduledAt: null,
    });
    expect(result.matches[1]).toMatchObject({ isBye: true, homeTeamEntryId: "294!8106298", awayTeamEntryId: "", winnerTeamEntryId: "294!8106298", score: null });
    expect(result.summary).toEqual({ entries: 2, matches: 2, playedMatches: 1, byes: 1, officialResults: 2 });
  });
  it("rejects mismatched schedule event IDs and missing bracket mappings", () => {
    expect(() => buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule: { ...schedule, text: schedule.text.replace("284!7329639", "284!999") } })).toThrow(/does not match/i);
    expect(() => buildIbaCompletedTeamChampionshipImport({ eventId: "284!7329639", eventDetails, brackets: [bracket], schedule: { ...schedule, text: schedule.text.replace("Flight 1", "Finals") } })).toThrow(/could not be mapped/i);
  });
  it("requires a source-identifiable event format", () => {
    expect(() => parseIbaTeamChampionshipEventDetailsHtml("<title>Midwest event</title>", "123")).toThrow(/did not contain|did not identify/i);
  });
});


describe("IBA official Team Championship Results parser", () => {
  it("extracts placements, W-L-F records, and earnings by header", () => {
    expect(parseIbaTeamChampionshipResultsHtml('<table><tr><th>Place</th><th>Name</th><th>Match Record</th><th>Earnings</th></tr><tr><td>5th/6th</td><td>Example Team</td><td>W L F</td><td>$75.00</td></tr></table>')).toMatchObject({
      available: true,
      results: [{ place: "5th/6th", name: "Example Team", matchRecord: ["W", "L", "F"], wins: 1, losses: 1, forfeits: 1, earnings: "$75.00" }],
    });
  });
  it("parses the actual IBA Details Results row markup and hidden totals", () => {
    const parsed = parseIbaTeamChampionshipResultsHtml(actualResultsHtml);
    expect(parsed.available).toBe(true);
    expect(parsed.results[0]).toMatchObject({
      place: "33rd/48th", name: "Shots Fired",
      matchRecord: ["W", "L", "W", "W", "L"], wins: 3, losses: 2,
      matches: 4, earnings: "$175.00",
    });
    expect(parsed.results[0].reportedWins).toBe(2);
    expect(parsed.results[1].teamSourceId).toBe("294!8106374");
  });
  it("reports unavailable when no Results table exists", () => {
    expect(parseIbaTeamChampionshipResultsHtml("<h2>Schedule</h2><table><tr><th>Flight</th></tr></table>")).toEqual({ available: false, results: [] });
  });

  it("excludes a first-round bye win from the played-match W-L totals", () => {
    const details = {
      url: "https://www.ibapool.com/Event/Details?id=284!7329639",
      text: '<input id="id" value="284!7329639"><input id="id" value="2025-masters-championship">' + actualResultsHtml.replace('<td id="Matches" style="display:none;">3</td><td id="Wins" style="display:none;">1</td>', '<td id="Matches" style="display:none;">4</td><td id="Wins" style="display:none;">2</td>'),
    };
    const brackets = [{
      bracketId: "188!8105745",
      response: { url: "", text: '<div data-id="294!8106373"><span id="name">15320 - Shots Fired</span></div><div data-id="294!8106374"><span id="name">15321 - Two of Clubs</span></div>' },
    }];
    const rows = [
      scheduleRow("A1", "Shots Fired", "", "Bye", "", "Shots Fired"),
      scheduleRow("A2", "Shots Fired", "495", "Two of Clubs", "255", "Shots Fired"),
      scheduleRow("A3", "Two of Clubs", "495", "Shots Fired", "255", "Two of Clubs"),
      scheduleRow("A4", "Shots Fired", "495", "Two of Clubs", "255", "Shots Fired"),
      scheduleRow("A5", "Two of Clubs", "495", "Shots Fired", "255", "Two of Clubs"),
    ].join("");
    const result = buildIbaCompletedTeamChampionshipImport({
      eventId: "284!7329639",
      eventDetails: details,
      brackets,
      schedule: { url: "", text: '<input id="id" value="284!7329639"><a id="188!8105745">Flight 1</a><table>' + rows + "</table>" },
    });
    const shotsFired = result.entries.find(entry => entry.name === "Shots Fired");
    expect(shotsFired.officialResult).toMatchObject({
      wins: 2, losses: 2, matches: 4, byeWins: 1, rawRecordWins: 3, rawRecordLosses: 2,
    });
  });

});
