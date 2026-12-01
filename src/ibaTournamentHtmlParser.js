const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
function decodeHtml(value = "") {
  return String(value).replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}
function parseHtml(html) {
  const root = { tag: "#root", attrs: {}, children: [], parent: null };
  const stack = [root];
  const safeHtml = String(html ?? "").replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");
  const tokens = safeHtml.match(/<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+|</g) || [];
  for (const token of tokens) {
    if (token.startsWith("<!--") || /^<!/.test(token)) continue;
    if (token.startsWith("</")) {
      const tag = token.match(/^<\/\s*([\w:-]+)/)?.[1]?.toLowerCase();
      if (!tag) continue;
      for (let i = stack.length - 1; i > 0; i -= 1) if (stack[i].tag === tag) { stack.length = i; break; }
      continue;
    }
    if (token.startsWith("<")) {
      const tag = token.match(/^<\s*([\w:-]+)/)?.[1]?.toLowerCase();
      if (!tag) continue;
      const attrs = {};
      const attrText = token.slice(token.indexOf(tag) + tag.length, token.lastIndexOf(">"));
      const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let match;
      while ((match = attrPattern.exec(attrText))) attrs[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
      const node = { tag, attrs, children: [], parent: stack[stack.length - 1] };
      node.parent.children.push(node);
      if (!VOID_TAGS.has(tag) && !/\/\s*>$/.test(token)) stack.push(node);
      continue;
    }
    stack[stack.length - 1].children.push(decodeHtml(token));
  }
  return root;
}
function descendants(node, predicate, output = []) {
  for (const child of node.children || []) { if (typeof child === "string") continue; if (predicate(child)) output.push(child); descendants(child, predicate, output); }
  return output;
}
function textContent(node) { return (node.children || []).map(child => typeof child === "string" ? child : textContent(child)).join("").replace(/\s+/g, " ").trim(); }
function hasClass(node, name) { return String(node.attrs?.class || "").split(/\s+/).includes(name); }
function cells(row) { return (row.children || []).filter(child => typeof child !== "string" && child.tag === "td"); }
function numericScore(value) { const cleaned = String(value || "").replace(/,/g, "").trim(); if (!cleaned) return null; const number = Number(cleaned); return Number.isFinite(number) ? number : null; }
function durationMinutes(value) {
  const match = String(value || "").match(/(?:(\d+)\s*hrs?)?\s*(?:(\d+)\s*min)?/i);
  if (!match || (!match[1] && !match[2])) return null;
  return Number(match[1] || 0) * 60 + Number(match[2] || 0);
}
function normalizedTeamName(value) { return String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US"); }
function splitTeamLabel(value) { const match = String(value || "").match(/^\s*(\S+)\s+-\s+(.+?)\s*$/); return match ? { teamNumber: match[1], name: match[2] } : { teamNumber: "", name: String(value || "").trim() }; }

/** Parse IBA Schedule -> Complete HTML. Match key is (flight, match code). */
export function parseIbaTeamChampionshipScheduleHtml(html, { bracketIdByLabel = {} } = {}) {
  const root = parseHtml(html);
  const eventId = descendants(root, node => node.tag === "input" && node.attrs.id === "id")[0]?.attrs.value || "";
  const sourceBracketIds = Object.fromEntries(descendants(root, node => node.tag === "a" && /^(Flight \d+|Finals)$/.test(textContent(node)) && node.attrs.id).map(node => [textContent(node), node.attrs.id]));
  const resolvedBracketIds = { ...sourceBracketIds, ...bracketIdByLabel };
  const rows = descendants(root, node => node.tag === "tr" && hasClass(node, "tr-complete"));
  const matches = [];
  const seen = new Set();
  for (const row of rows) {
    const td = cells(row);
    if (td.length < 9) continue;
    const flight = textContent(td[0]), matchCode = textContent(td[1]);
    if (!flight || !matchCode) continue;
    const key = flight + "::" + matchCode;
    if (seen.has(key)) throw new Error("Duplicate IBA schedule match key: " + key + ".");
    seen.add(key);
    const matchupParts = (td[5].children || []).filter(node => typeof node !== "string" && node.tag === "div").map(textContent).filter(Boolean);
    const homeTeamName = matchupParts[0] || "", awayTeamName = matchupParts[matchupParts.length - 1] || "";
    const scoreValues = matchupParts.slice(1, -1);
    const homeScore = numericScore(scoreValues[0]), awayScore = numericScore(scoreValues[1]), winnerName = textContent(td[8]);
    const isBye = normalizedTeamName(homeTeamName) === "bye" || normalizedTeamName(awayTeamName) === "bye";
    if (isBye && normalizedTeamName(homeTeamName) === normalizedTeamName(awayTeamName)) throw new Error("IBA schedule row " + key + " has Bye on both sides.");
    if (!isBye && (!homeTeamName || !awayTeamName || homeScore === null || awayScore === null)) throw new Error("IBA played match " + key + " is missing a team name or score.");
    if (isBye && !winnerName) throw new Error("IBA bye row " + key + " is missing its advancing team.");
    matches.push({
      sourceId: key, bracketId: resolvedBracketIds[flight] || "", flight, matchCode,
      scheduledAt: textContent(td[2]), startedAt: textContent(td[3]), endedAt: textContent(td[4]),
      homeTeamName, awayTeamName, homeScore, awayScore, winnerName, tables: textContent(td[6]),
      durationMinutes: durationMinutes(textContent(td[7])), isBye,
      raw: { flight, matchCode, scheduled: textContent(td[2]), started: textContent(td[3]), ended: textContent(td[4]), matchup: matchupParts, tables: textContent(td[6]), duration: textContent(td[7]), winner: winnerName },
    });
  }
  return { eventId, matches, playedMatchCount: matches.filter(match => !match.isBye).length, byeCount: matches.filter(match => match.isBye).length };
}

/** Parse team-entry IDs from Brackets HTML. data-id is a team ID, not a match ID. */
export function parseIbaTeamChampionshipBracketEntriesHtml(html) {
  const root = parseHtml(html), entries = new Map();
  for (const node of descendants(root, item => item.tag === "div" && Object.hasOwn(item.attrs, "data-id"))) {
    const sourceId = String(node.attrs["data-id"] || "").trim();
    if (!sourceId) continue;
    const nameNode = descendants(node, child => child.tag === "span" && child.attrs.id === "name")[0];
    if (!nameNode) continue;
    const label = textContent(nameNode), parsed = splitTeamLabel(label);
    if (!parsed.name) continue;
    const existing = entries.get(sourceId);
    if (existing && normalizedTeamName(existing.name) !== normalizedTeamName(parsed.name)) throw new Error("IBA team entry " + sourceId + " has conflicting names in bracket HTML.");
    entries.set(sourceId, { sourceId, teamNumber: parsed.teamNumber || existing?.teamNumber || "", name: parsed.name, rawLabel: existing?.teamNumber ? existing.rawLabel : label });
  }
  return [...entries.values()];
}

/** Resolve schedule names to bracket IDs; fail closed for missing/ambiguous teams. */
export function reconcileIbaScheduleWithBracketEntries(matches, entries) {
  const byName = new Map();
  for (const entry of entries || []) { const key = normalizedTeamName(entry.name); if (key) byName.set(key, [...(byName.get(key) || []), entry]); }
  const resolve = (name, matchKey, side) => {
    if (normalizedTeamName(name) === "bye") return "";
    const candidates = byName.get(normalizedTeamName(name)) || [];
    if (candidates.length !== 1) throw new Error("IBA " + side + " team \"" + name + "\" for " + matchKey + " was " + (candidates.length ? "ambiguous" : "not found") + " in the bracket entries.");
    return candidates[0].sourceId;
  };
  return (matches || []).map(match => {
    const homeTeamEntryId = resolve(match.homeTeamName, match.sourceId, "home");
    const awayTeamEntryId = resolve(match.awayTeamName, match.sourceId, "away");
    const winnerTeamEntryId = resolve(match.winnerName, match.sourceId, "winner");
    if (!match.isBye && winnerTeamEntryId !== homeTeamEntryId && winnerTeamEntryId !== awayTeamEntryId) throw new Error("IBA winner \"" + match.winnerName + "\" is not a participant in " + match.sourceId + ".");
    if (match.isBye && !winnerTeamEntryId) throw new Error("IBA bye " + match.sourceId + " has no advancing team.");
    return { ...match, homeTeamEntryId, awayTeamEntryId, winnerTeamEntryId };
  });
}


function directCells(row) {
  return (row.children || []).filter(child => typeof child !== "string" && (child.tag === "td" || child.tag === "th"));
}

function normalizeResultHeader(value) {
  return String(value || "").toLowerCase().replace(/[^a-z]/g, "");
}

function resultCell(row, id) {
  return directCells(row).find(cell => String(cell.attrs?.id || "").toLowerCase() === id.toLowerCase());
}

function resultNumber(row, id) {
  const value = textContent(resultCell(row, id) || "");
  const parsed = Number(value.replace(/[^0-9.-]/g, ""));
  return value && Number.isFinite(parsed) ? parsed : null;
}

function parseOfficialResultRow(row) {
  const place = textContent(resultCell(row, "Place") || "");
  const name = textContent(resultCell(row, "Name") || "");
  const recordCell = resultCell(row, "Record");
  if (!place || !name || !recordCell) return null;
  const recordNodes = descendants(recordCell, node => node.tag === "span");
  const matchRecord = recordNodes.map(node => textContent(node).toUpperCase()).filter(Boolean);
  if (matchRecord.some(token => !["W", "L", "F"].includes(token))) {
    throw new Error("IBA Results contains an unrecognized match-record token for " + name + ".");
  }
  const matches = resultNumber(row, "Matches");
  const winsTotal = resultNumber(row, "Wins");
  if (matches !== null && matches !== matchRecord.length) {
    throw new Error("IBA Results match count does not agree with the displayed record for " + name + ".");
  }
  if (winsTotal !== null && winsTotal !== matchRecord.filter(token => token === "W").length) {
    throw new Error("IBA Results win count does not agree with the displayed record for " + name + ".");
  }
  return {
    teamSourceId: String(row.attrs?.["data-team"] || "").trim(),
    place,
    name,
    matchRecord,
    wins: matchRecord.filter(token => token === "W").length,
    losses: matchRecord.filter(token => token === "L").length,
    forfeits: matchRecord.filter(token => token === "F").length,
    matches: matches ?? matchRecord.length,
    earnings: textContent(resultCell(row, "Prize") || ""),
    raw: directCells(row).map(textContent),
  };
}

/** Parse the official Results rows embedded in an IBA event Details page. */
export function parseIbaTeamChampionshipResultsHtml(html) {
  const root = parseHtml(html);
  const resultRows = descendants(root, node =>
    node.tag === "tr"
    && node.attrs?.["data-type"] === "Team"
    && Boolean(resultCell(node, "Place"))
    && Boolean(resultCell(node, "Name"))
    && Boolean(resultCell(node, "Record"))
  );
  if (resultRows.length) {
    return { available: true, results: resultRows.map(parseOfficialResultRow).filter(Boolean) };
  }

  // Retain support for the earlier header-based fixture/source variant.
  for (const table of descendants(root, node => node.tag === "table")) {
    const rows = descendants(table, node => node.tag === "tr");
    const headerIndex = rows.findIndex(row => {
      const headers = directCells(row).map(cell => normalizeResultHeader(textContent(cell)));
      return headers.includes("place")
        && (headers.includes("name") || headers.includes("team"))
        && headers.includes("matchrecord");
    });
    if (headerIndex < 0) continue;
    const headers = directCells(rows[headerIndex]).map(cell => normalizeResultHeader(textContent(cell)));
    const placeIndex = headers.indexOf("place");
    const nameIndex = Math.max(headers.indexOf("name"), headers.indexOf("team"));
    const recordIndex = headers.indexOf("matchrecord");
    const earningsIndex = headers.indexOf("earnings") >= 0 ? headers.indexOf("earnings") : headers.indexOf("prize");
    const results = [];
    for (const row of rows.slice(headerIndex + 1)) {
      const values = directCells(row).map(textContent);
      if (values.length <= Math.max(placeIndex, nameIndex, recordIndex)) continue;
      const place = values[placeIndex] || "", name = values[nameIndex] || "", record = values[recordIndex] || "";
      if (!place || !name) continue;
      const tokens = record.trim() ? record.trim().split(/\s+/) : [];
      if (tokens.some(token => !/^[WLF]$/i.test(token))) throw new Error("IBA Results contains an unrecognized match-record token for " + name + ".");
      results.push({
        teamSourceId: String(row.attrs?.["data-team"] || "").trim(),
        place, name, matchRecord: tokens.map(token => token.toUpperCase()),
        wins: tokens.filter(token => /^W$/i.test(token)).length,
        losses: tokens.filter(token => /^L$/i.test(token)).length,
        forfeits: tokens.filter(token => /^F$/i.test(token)).length,
        matches: tokens.length,
        earnings: earningsIndex >= 0 ? values[earningsIndex] || "" : "",
        raw: values,
      });
    }
    return { available: true, results };
  }
  return { available: false, results: [] };
}
