import {
  parseIbaTeamChampionshipBracketEntriesHtml,
  parseIbaTeamChampionshipScheduleHtml,
  reconcileIbaScheduleWithBracketEntries,
} from "./ibaTournamentHtmlParser";

function textFromHtml(html) {
  return String(html ?? "")
    .replace(/<script\\b[\\s\\S]*?<\\/script\\s*>/gi, " ")
    .replace(/<style\\b[\\s\\S]*?<\\/style\\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\\s+/g, " ")
    .trim();
}

function titleFromHtml(html) {
  const source = String(html ?? "");
  const title = source.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title\\s*>/i)?.[1];
  if (title) return textFromHtml(title);
  const heading = source.match(/<h1\\b[^>]*>([\\s\\S]*?)<\\/h1\\s*>/i)?.[1]
    || source.match(/<h2\\b[^>]*>([\\s\\S]*?)<\\/h2\\s*>/i)?.[1];
  return heading ? textFromHtml(heading) : "";
}

export function parseIbaTeamChampionshipEventDetailsHtml(html, expectedEventId) {
  const source = String(html ?? "");
  const root = source.match(/<input\\b(?=[^>]*\\bid=["']id["'])[^>]*>/gi) || [];
  const values = root.map(tag => tag.match(/\\bvalue=["']([^"']*)["']/i)?.[1] || "");
  const sourceEventId = values[0] || "";
  const eventSlug = values[1] || "";
  if (sourceEventId && sourceEventId !== String(expectedEventId)) {
    throw new Error("IBA event details ID does not match the selected event.");
  }
  if (!eventSlug) throw new Error("IBA event details did not contain its source event slug.");
  const formatMatch = eventSlug.match(/(?:^|-)\\b(open|advanced|masters)\\b(?:-|$)/i);
  if (!formatMatch) throw new Error("IBA event details did not identify the Open, Advanced, or Masters format.");
  const format = formatMatch[1][0].toUpperCase() + formatMatch[1].slice(1).toLowerCase();
  const name = eventSlug.split("-").filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join(" ");
  return {
    sourceId: String(expectedEventId),
    name,
    format,
    state: "Complete",
    url: "",
    raw: { sourceEventId, eventSlug },
  };
}

/**
 * Convert the server-fetched IBA HTML responses into the exact normalized rows
 * expected by persistence. No browser-supplied normalized rows are accepted.
 */
export function buildIbaCompletedTeamChampionshipImport({
  eventId,
  eventDetails,
  brackets = [],
  schedule,
  importedAt = new Date().toISOString(),
} = {}) {
  const id = String(eventId ?? "").trim();
  if (!id) throw new Error("An IBA event ID is required.");
  if (!eventDetails?.text || !schedule?.text || !Array.isArray(brackets) || !brackets.length) {
    throw new Error("The completed event details, selected brackets, and schedule source responses are required.");
  }

  const event = parseIbaTeamChampionshipEventDetailsHtml(eventDetails.text, id);
  const bracketIdByLabel = {};
  const allEntries = new Map();
  for (const bracket of brackets) {
    const bracketId = String(bracket?.bracketId ?? "").trim();
    if (!bracketId || !bracket?.response?.text) throw new Error("Each selected IBA bracket must include its source ID and HTML response.");
    const entries = parseIbaTeamChampionshipBracketEntriesHtml(bracket.response.text);
    if (!entries.length) throw new Error("IBA bracket " + bracketId + " did not contain any team entries.");
    for (const entry of entries) {
      const existing = allEntries.get(entry.sourceId);
      if (existing && (existing.name.toLocaleLowerCase("en-US") !== entry.name.toLocaleLowerCase("en-US")
        || existing.teamNumber !== entry.teamNumber)) {
        throw new Error("IBA team entry " + entry.sourceId + " has conflicting data across bracket responses.");
      }
      allEntries.set(entry.sourceId, entry);
    }
  }

  const parsedSchedule = parseIbaTeamChampionshipScheduleHtml(schedule.text, { bracketIdByLabel });
  if (parsedSchedule.eventId && parsedSchedule.eventId !== id) {
    throw new Error("IBA schedule event ID does not match the selected event.");
  }
  if (!parsedSchedule.matches.length) throw new Error("IBA completed schedule did not contain any match rows.");
  const missingBracket = parsedSchedule.matches.find(match => !match.bracketId);
  if (missingBracket) throw new Error("IBA schedule flight " + missingBracket.flight + " could not be mapped to a selected bracket ID.");
  const selectedBracketIds = new Set(brackets.map(bracket => String(bracket.bracketId)));
  const unselected = parsedSchedule.matches.find(match => !selectedBracketIds.has(match.bracketId));
  if (unselected) throw new Error("IBA schedule contains a flight that was not included in the selected bracket responses.");

  const entries = [...allEntries.values()];
  const reconciled = reconcileIbaScheduleWithBracketEntries(parsedSchedule.matches, entries);
  const matches = reconciled.map(match => ({
    sourceId: match.sourceId,
    bracketId: match.bracketId,
    matchCode: match.matchCode,
    // IBA exposes clock times without dates in this schedule view. Keep them
    // in source_payload rather than fabricating timestamps for timestamptz.
    scheduledAt: null,
    startedAt: null,
    endedAt: null,
    homeTeamEntryId: match.homeTeamEntryId,
    awayTeamEntryId: match.awayTeamEntryId,
    winnerTeamEntryId: match.winnerTeamEntryId,
    score: match.isBye ? null : { home: match.homeScore, away: match.awayScore },
    tables: match.tables,
    durationMinutes: match.durationMinutes,
    isBye: match.isBye,
    raw: match.raw,
  }));

  event.raw = {
    ...event.raw,
    importedAt,
    source: {
      eventDetailsUrl: eventDetails.url || "",
      scheduleUrl: schedule.url || "",
      bracketUrls: brackets.map(item => ({ bracketId: item.bracketId, url: item.response.url || "" })),
      scheduleMatchCount: parsedSchedule.matches.length,
      playedMatchCount: parsedSchedule.playedMatchCount,
      byeCount: parsedSchedule.byeCount,
    },
  };

  return { event, entries, matches, summary: { entries: entries.length, matches: matches.length, playedMatches: parsedSchedule.playedMatchCount, byes: parsedSchedule.byeCount } };
}
