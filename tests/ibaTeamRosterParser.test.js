import { describe, expect, it } from "vitest";
import { parseIbaTeamRosterResponse } from "../src/ibaTeamRosterParser";

const fixture = {
  name: "Two of Clubs",
  html: `
    <table class="table iba-table mb-0 p-0">
      <thead><tr>
        <th>P#</th><th>Elig</th><th>Rate</th><th>Name</th>
      </tr></thead>
      <tbody>
        <tr><td>33201</td><td>E</td><td>99</td><td>Travis Francis</td></tr>
        <tr><td>9172</td><td>E</td><td>95</td><td>Chris Swanson</td></tr>
        <tr><td>33832</td><td>E</td><td>89</td><td>Darin Holmes</td></tr>
        <tr><td>36040</td><td>E</td><td>117</td><td>Nick Lahr</td></tr>
        <tr><td>37323</td><td>E</td><td>72</td><td>Greg Page</td></tr>
        <tr><td>37696</td><td>E</td><td>139</td><td>Jon Condra</td></tr>
        <tr><td>38272</td><td>E</td><td>71</td><td>Rick Krosko</td></tr>
        <tr><td>39044</td><td>E</td><td>62</td><td>Ben Metz</td></tr>
      </tbody>
    </table>`,
};

describe("IBA team roster response parser", () => {
  it("parses the supplied GetRoster JSON response and preserves exact player numbers", () => {
    const result = parseIbaTeamRosterResponse(fixture);
    expect(result.teamName).toBe("Two of Clubs");
    expect(result.playerCount).toBe(8);
    expect(result.players[0]).toEqual({
      playerNumber: "33201",
      eligibility: "E",
      rating: 99,
      name: "Travis Francis",
      position: 1,
      raw: { playerNumber: "33201", eligibility: "E", rating: "99", name: "Travis Francis" },
    });
    expect(result.players[7].playerNumber).toBe("39044");
  });

  it("accepts the JSON body as text", () => {
    expect(parseIbaTeamRosterResponse(JSON.stringify(fixture)).playerCount).toBe(8);
  });

  it("does not use names as identity and rejects duplicate player numbers", () => {
    const duplicate = { ...fixture, html: fixture.html.replace(
      "<td>39044</td>", "<td>33201</td>",
    ) };
    expect(() => parseIbaTeamRosterResponse(duplicate)).toThrow(/duplicate player number 33201/i);
  });

  it("rejects missing headers and malformed player rows", () => {
    expect(() => parseIbaTeamRosterResponse({ name: "Bad", html: "<table><tr><th>Name</th></tr></table>" }))
      .toThrow(/missing the playerNumber column/i);
    const malformed = { ...fixture, html: fixture.html.replace("<td>33201</td>", "<td></td>") };
    expect(() => parseIbaTeamRosterResponse(malformed)).toThrow(/missing player number/i);
  });
});
