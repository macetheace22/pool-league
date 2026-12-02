const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();

function decode(value = "") {
  return String(value)
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function stripTags(value = "") {
  return decode(
    String(value)
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
      .replace(/<[^>]+>/g, " "),
  );
}

function parseTables(html = "") {
  return [...String(html).matchAll(/<table\b[\s\S]*?<\/table\s*>/gi)].map(match => match[0]);
}

function parseRows(tableHtml) {
  return [...tableHtml.matchAll(/<tr\b[\s\S]*?<\/tr\s*>/gi)]
    .map(match =>
      [...match[0].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)\s*>/gi)]
        .map(cell => stripTags(cell[1])),
    )
    .filter(row => row.length);
}

function placementNumber(value) {
  const match = clean(value).match(/^(\d+)/);
  return match ? Number(match[1]) : null;
}

function countRecord(record) {
  const values = clean(record).match(/[WLF]/gi) || [];
  return {
    wins: values.filter(value => value.toUpperCase() === "W").length,
    losses: values.filter(value => value.toUpperCase() === "L").length,
    forfeits: values.filter(value => value.toUpperCase() === "F").length,
  };
}

function classifyEntryType(eventType, playType) {
  const value = clean(playType).toLowerCase();
  if (eventType === "Scotch Doubles" || value.includes("scotch")) return "Pair";
  if (eventType === "Singles" || eventType === "MVP" || value.includes("singles")) return "Player";
  if (eventType === "Team Championship" || eventType === "Round Robin" || value.includes("team")) return "Team";
  return "Other";
}

function findResultTable(tables) {
  return (
    tables
      .map(parseRows)
      .find(rows => {
        const header = rows[0]?.map(clean).join(" ").toLowerCase() || "";
        return header.includes("place") && header.includes("name") && header.includes("match record");
      }) || null
  );
}

export function parseIbaGeneralTournamentResults({ html = "", event = {} } = {}) {
  const rawText = stripTags(html);
  const resultRows = findResultTable(parseTables(html));
  if (!resultRows || resultRows.length < 2) {
    throw new Error("IBA event details did not expose a recognizable Results table.");
  }

  const header = resultRows[0].map(clean).map(value => value.toLowerCase());
  const placeIndex = header.findIndex(value => value === "place" || value.includes("place"));
  const nameIndex = header.findIndex(value => value === "name");
  const recordIndex = header.findIndex(value => value.includes("match record"));
  const earningsIndex = header.findIndex(value => value.includes("earning"));

  if (placeIndex < 0 || nameIndex < 0 || recordIndex < 0) {
    throw new Error("IBA Results table is missing required Place, Name, or Match Record columns.");
  }

  const eventType = clean(event.eventType) || "Other";
  const entryType = classifyEntryType(eventType, event.playType);
  const entries = resultRows
    .slice(1)
    .map((row, index) => {
      const displayName = clean(row[nameIndex]);
      const placement = clean(row[placeIndex]);
      const matchRecord = clean(row[recordIndex])
        .split(/\s+/)
        .filter(value => /^[WLF]$/i.test(value));
      const counts = countRecord(matchRecord.join(" "));

      return {
        sourceEntryId: `result-${index + 1}-${displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
        entryType,
        displayName,
        placement: placement || null,
        finishPosition: placementNumber(placement),
        wins: counts.wins,
        losses: counts.losses,
        forfeits: counts.forfeits,
        prizeAmount: clean(row[earningsIndex]).replace(/[$,]/g, "") || null,
        matchRecord,
        sourcePayload: { row },
      };
    })
    .filter(entry => entry.displayName);

  if (!entries.length) throw new Error("IBA Results table contained no usable entries.");

  return {
    event: {
      sourceId: clean(event.eventId),
      name: clean(event.eventName),
      eventType,
      format: clean(event.format) || clean(event.playType) || "Other",
      state: "Complete",
      url: clean(event.sourceUrl),
      startsOn: clean(event.date),
      raw: { sourceHtml: html, sourceText: rawText.slice(0, 20000) },
    },
    entries,
  };
}
