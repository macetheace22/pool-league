import { describe, expect, it } from "vitest";
import { parseIbaTeamChampionshipBracketEntriesHtml, parseIbaTeamChampionshipScheduleHtml, reconcileIbaScheduleWithBracketEntries } from "../src/ibaTournamentHtmlParser";

const row = ({ flight = "Flight 3", code = "A17", home = "Trou Humide", hs = "172", as = "516", away = "The Corporation", winner = "The Corporation", duration = "3 hrs 12 min", started = "9:58 AM", ended = "1:10 PM" } = {}) => `
<tr class="tr-complete"><td>${flight}</td><td>${code}</td><td>10:00 AM</td><td>${started}</td><td>${ended}</td>
<td><div>${home}</div><div><div class="form-control">${hs}</div></div><div><div class="form-control">${as}</div></div><div>${away}</div><div style="clear:both"></div></td>
<td>Table 1</td><td>${duration}</td><td>${winner}</td></tr>`;

describe("IBA Team Championship HTML parser", () => {
  it("parses completed schedule rows and identifies byes by opponent label", () => {
    const html = `<input id="id" value="284!7329639"><table><tbody>${row()}${row({ code: "A18", hs: "&nbsp;", as: "&nbsp;", away: "Bye", winner: "Trou Humide", duration: "0 hrs 0 min", started: "", ended: "12:57 AM" })}${row({ code: "A19", home: "The Corporation", hs: "1", as: "0", away: "Trou Humide", winner: "The Corporation", duration: "0 hrs 0 min" })}</tbody></table>`;
    const parsed = parseIbaTeamChampionshipScheduleHtml(html, { bracketIdByLabel: { "Flight 3": "188!8105785" } });
    expect(parsed.eventId).toBe("284!7329639");
    expect(parsed.matches).toHaveLength(3);
    expect(parsed.matches[0]).toMatchObject({ sourceId: "Flight 3::A17", bracketId: "188!8105785", homeScore: 172, awayScore: 516, durationMinutes: 192, isBye: false });
    expect(parsed.matches[1]).toMatchObject({ isBye: true, homeTeamName: "Trou Humide", awayTeamName: "Bye", homeScore: null, awayScore: null });
    expect(parsed.matches[2]).toMatchObject({ isBye: false, durationMinutes: 0 });
    expect(parsed.playedMatchCount).toBe(2);
    expect(parsed.byeCount).toBe(1);
  });
  it("extracts and deduplicates team-entry IDs and source team labels", () => {
    const html = `<div data-id="294!8106298"><span id="name" class="A17">15308 - Trou Humide</span></div><div data-id="294!8106298"><span id="name">15308 - Trou Humide</span></div><div data-id="294!8106300"><span id="name">76A01 - The Corporation</span></div>`;
    expect(parseIbaTeamChampionshipBracketEntriesHtml(html)).toEqual([
      { sourceId: "294!8106298", teamNumber: "15308", name: "Trou Humide", rawLabel: "15308 - Trou Humide" },
      { sourceId: "294!8106300", teamNumber: "76A01", name: "The Corporation", rawLabel: "76A01 - The Corporation" },
    ]);
  });
  it("reconciles names to IDs and rejects ambiguous names", () => {
    const matches = parseIbaTeamChampionshipScheduleHtml("<table>" + row() + "</table>").matches;
    const entries = [{ sourceId: "294!8106298", name: "Trou Humide" }, { sourceId: "294!8106300", name: "The Corporation" }];
    expect(reconcileIbaScheduleWithBracketEntries(matches, entries)[0]).toMatchObject({ homeTeamEntryId: "294!8106298", awayTeamEntryId: "294!8106300", winnerTeamEntryId: "294!8106300" });
    expect(() => reconcileIbaScheduleWithBracketEntries(matches, [...entries, { sourceId: "294!999", name: "Trou Humide" }])).toThrow(/ambiguous/i);
  });
  it("rejects missing played-match scores and duplicate keys", () => {
    expect(() => parseIbaTeamChampionshipScheduleHtml("<table>" + row({ hs: "" }) + "</table>")).toThrow(/missing a team name or score/i);
    expect(() => parseIbaTeamChampionshipScheduleHtml("<table>" + row() + row() + "</table>")).toThrow(/duplicate/i);
  });
});
