function decodeHtml(value = "") {
  return String(value)
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function textFromCell(html) {
  return decodeHtml(String(html ?? "")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function headerKey(value) {
  return String(value ?? "").replace(/\s+/g, "").toLowerCase();
}

function requiredCell(cells, index, label, rowNumber) {
  const value = textFromCell(cells[index] ?? "");
  if (!value) throw new Error(`IBA roster row ${rowNumber} is missing ${label}.`);
  return value;
}

/**
 * Parse the JSON response returned by /Event/GetRoster.
 * The endpoint wraps its roster table in { name, html }; player numbers are
 * retained as strings and are the only identity key used downstream.
 */
export function parseIbaTeamRosterResponse(response) {
  let payload = response;
  if (typeof response === "string") {
    try { payload = JSON.parse(response); }
    catch { throw new Error("IBA roster response is not valid JSON."); }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("IBA roster response must be a JSON object.");
  }
  const teamName = String(payload.name ?? "").trim();
  const html = String(payload.html ?? "");
  if (!teamName) throw new Error("IBA roster response is missing the team name.");
  if (!html.trim()) throw new Error("IBA roster response is missing roster HTML.");

  const table = html.match(/<table\b[^>]*>[\s\S]*?<\/table\s*>/i)?.[0];
  if (!table) throw new Error(`IBA roster for "${teamName}" does not contain a roster table.`);
  const headerRow = table.match(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/i)?.[0];
  if (!headerRow) throw new Error(`IBA roster for "${teamName}" does not contain a header row.`);
  const headers = [...headerRow.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th\s*>/gi)]
    .map(match => headerKey(textFromCell(match[1])));
  const indexes = {
    playerNumber: headers.findIndex(value => ["p#", "player#", "playernumber"].includes(value)),
    eligibility: headers.findIndex(value => ["elig", "eligibility"].includes(value)),
    rating: headers.findIndex(value => ["rate", "rating"].includes(value)),
    name: headers.findIndex(value => value === "name" || value === "playername"),
  };
  for (const [field, index] of Object.entries(indexes)) {
    if (index < 0) throw new Error(`IBA roster for "${teamName}" is missing the ${field} column.`);
  }

  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].slice(1);
  const players = [];
  const seenNumbers = new Set();
  for (const [rowIndex, rowMatch] of rows.entries()) {
    const cells = [...rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)].map(match => match[1]);
    if (!cells.length) continue;
    const rowNumber = rowIndex + 1;
    const playerNumber = requiredCell(cells, indexes.playerNumber, "player number", rowNumber);
    const eligibility = requiredCell(cells, indexes.eligibility, "eligibility", rowNumber);
    const ratingText = requiredCell(cells, indexes.rating, "rating", rowNumber);
    const name = requiredCell(cells, indexes.name, "player name", rowNumber);
    if (!/^[A-Za-z0-9-]+$/.test(playerNumber)) {
      throw new Error(`IBA roster row ${rowNumber} has an invalid player number "${playerNumber}".`);
    }
    if (!/^\d+$/.test(ratingText)) {
      throw new Error(`IBA roster row ${rowNumber} has an invalid rating "${ratingText}".`);
    }
    if (seenNumbers.has(playerNumber)) {
      throw new Error(`IBA roster for "${teamName}" contains duplicate player number ${playerNumber}.`);
    }
    seenNumbers.add(playerNumber);
    players.push({
      playerNumber,
      eligibility,
      rating: Number(ratingText),
      name,
      position: players.length + 1,
      raw: { playerNumber, eligibility, rating: ratingText, name },
    });
  }
  if (!players.length) throw new Error(`IBA roster for "${teamName}" contains no players.`);
  return { teamName, players, playerCount: players.length };
}
