import { createClient } from "@supabase/supabase-js";
import { createIbaTournamentSourceClient, IBA_SCHEDULE_STATES } from "../src/ibaTournamentSource";
import { persistCompletedIbaTeamChampionship } from "../src/ibaTournamentPersistence";
import { buildIbaCompletedTeamChampionshipImport } from "../src/ibaTeamChampionshipImport";
import { parseIbaTeamChampionshipScheduleHtml } from "../src/ibaTournamentHtmlParser";
import { parseIbaGeneralTournamentCatalog } from "../src/ibaGeneralTournamentDiscovery";
import { isIbaEventCatalogueComplete } from "../src/ibaEventCatalogueCompleteness";
import { persistIbaTournamentCatalogueScan } from "../src/ibaTournamentCataloguePersistence";
import { parseIbaTeamRosterResponse } from "../src/ibaTeamRosterParser";
import { persistIbaTournamentRosterImport } from "../src/ibaTournamentRosterPersistence";
import { parseIbaGeneralTournamentResults } from "../src/ibaGeneralTournamentResultsParser";
import { persistIbaGeneralTournamentResults } from "../src/ibaGeneralTournamentResultsPersistence";

const MAX_BRACKETS = 12;
const MAX_ENTRIES = 100;
const MAX_MATCHES = 500;
const SAFE_SOURCE_ID = /^[A-Za-z0-9_.!-]{1,100}$/;

function clean(value) {
  return String(value ?? "").trim();
}

function validSourceId(value, label) {
  const id = clean(value);
  if (!SAFE_SOURCE_ID.test(id)) throw new Error(`A valid IBA ${label} is required.`);
  return id;
}

function uniqueIds(values, label, maximum) {
  if (!Array.isArray(values) || values.length > maximum) {
    throw new Error(`Provide no more than ${maximum} IBA ${label}.`);
  }
  const ids = [...new Set(values.map(value => validSourceId(value, label)))];
  if (ids.length !== values.length) throw new Error(`Duplicate IBA ${label} were supplied.`);
  return ids;
}

export function validateSourceFetchRequest(body = {}) {
  const eventId = validSourceId(body.eventId, "event ID");
  const bracketIds = uniqueIds(body.bracketIds ?? [], "bracket IDs", MAX_BRACKETS);
  if (!bracketIds.length) throw new Error("At least one confirmed bracket ID is required.");
  return { eventId, bracketIds };
}

export function validateImportRequest(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("An IBA import request is required.");
  }
  const eventId = validSourceId(body.eventId, "event ID");
  const bracketIds = uniqueIds(body.bracketIds ?? [], "bracket IDs", MAX_BRACKETS);
  if (!bracketIds.length) throw new Error("At least one confirmed bracket ID is required.");
  return { eventId, bracketIds };
}

function response(status, body) {
  return { status, body };
}

async function fetchAndPersistTeamRosters({ source, admin, normalized, importedAt }) {
  const rosterResponses = [];
  const entries = normalized.entries;
  for (let offset = 0; offset < entries.length; offset += 6) {
    const batch = entries.slice(offset, offset + 6);
    const results = await Promise.all(batch.map(async entry => {
      const sourceTeamEntryId = clean(entry.sourceId ?? entry.sourceTeamEntryId);
      if (!sourceTeamEntryId) throw new Error("An imported IBA team is missing its source entry ID.");
      const raw = await source.getRoster(sourceTeamEntryId);
      return { sourceTeamEntryId, parsed: parseIbaTeamRosterResponse(raw.text), raw };
    }));
    rosterResponses.push(...results);
  }
  return persistIbaTournamentRosterImport({
    client: admin,
    event: normalized.event,
    entries: normalized.entries,
    rosterResponses,
    importedAt,
  });
}


export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "POST required" });
  }

  const authorization = String(req.headers?.authorization ?? "");
  if (!authorization.startsWith("Bearer ")) return res.status(401).json({ error: "Authentication required." });
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) return res.status(401).json({ error: "Authentication required." });

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return res.status(503).json({ error: "Server-side Supabase URL, anon key, and service-role key must be configured." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData?.user) return res.status(401).json({ error: "Invalid session." });

  const { data: manager, error: managerError } = await admin
    .from("profiles").select("id,role,is_active").eq("id", authData.user.id).maybeSingle();
  if (managerError) return res.status(500).json({ error: "Could not verify manager permissions." });
  if (!manager || manager.role !== "manager" || !manager.is_active) {
    return res.status(403).json({ error: "Only an active league manager may import IBA Team Championship results." });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    if (body.action === "discover") {
      const source = createIbaTournamentSourceClient({ timeoutMs: 15_000 });
      // Fetch only the two lightweight catalogues. Event details and match
      // surfaces are requested only after a manager selects an event.
      const [catalog, programs] = await Promise.all([
        source.getEventsCatalog(),
        source.getTournamentsCatalog(),
      ]);
      const capturedAt = new Date().toISOString();
      const discovered = parseIbaGeneralTournamentCatalog(catalog.text);
      if (!discovered.length) throw new Error("IBA Events catalogue returned no recognizable events; existing catalogue visibility was not changed.");
      const complete = isIbaEventCatalogueComplete(catalog.text);
      const reconciliation = await persistIbaTournamentCatalogueScan({
        client: admin,
        events: discovered,
        capturedAt,
        complete,
                programsSeen: (String(programs.text).match(/\/Tournament\/Details/gi) || []).length,
        sourceUrls: { events: catalog.url, tournaments: programs.url },
      });
      return res.status(200).json({
        capturedAt,
        sourceUrl: catalog.url,
        eventsHtml: catalog.text,
        tournamentsUrl: programs.url,
        tournamentsHtml: programs.text,
        discoveredCount: discovered.length,
        reconciliation,
      });
    }

    if (body.action === "import-general-event") {
      const eventId = validSourceId(body.eventId, "event ID");
      const source = createIbaTournamentSourceClient({ timeoutMs: 15_000 });
      const eventDetails = await source.getEventDetails(eventId);
      const normalized = parseIbaGeneralTournamentResults({ html: eventDetails.text, event: { eventId, eventName: body.eventName, eventType: body.eventType, format: body.format, sourceUrl: body.sourceUrl, date: body.date, playType: body.playType } });
      const importedAt = new Date().toISOString();
      const result = await persistIbaGeneralTournamentResults({ client: admin, event: normalized.event, entries: normalized.entries, importedAt });
      return res.status(200).json({ ok: true, ...result, summary: { eventType: normalized.event.eventType, entryType: normalized.entries[0]?.entryType, entries: normalized.entries.length } });
    }
    if (body.action === "import") {
      const eventId = validSourceId(body.eventId, "event ID");
      const source = createIbaTournamentSourceClient({ timeoutMs: 15_000 });
      const eventDetails = await source.getEventDetails(eventId);
      const schedule = await source.getSchedule(eventId, IBA_SCHEDULE_STATES.complete);
      const parsedSchedule = parseIbaTeamChampionshipScheduleHtml(schedule.text);
      const bracketIds = parsedSchedule.bracketIds || [...new Set(parsedSchedule.matches.map(match => match.bracketId).filter(Boolean))];
      if (!bracketIds.length || bracketIds.length > MAX_BRACKETS) {
        throw new Error("IBA did not expose a supported set of completed Team Championship brackets for this event.");
      }
      const brackets = [];
      for (const bracketId of bracketIds) {
        brackets.push({ bracketId, response: await source.getBracket(eventId, bracketId) });
      }
      const importedAt = new Date().toISOString();
      const normalized = buildIbaCompletedTeamChampionshipImport({
        eventId, eventDetails, brackets, schedule, importedAt,
      });
      if (normalized.entries.length > MAX_ENTRIES || normalized.matches.length > MAX_MATCHES) {
        throw new Error("The IBA source response exceeds the supported import limits.");
      }
      const result = await persistCompletedIbaTeamChampionship({
        client: admin, event: normalized.event, entries: normalized.entries,
        matches: normalized.matches, importedAt,
      });
      const rosterImport = await fetchAndPersistTeamRosters({ source, admin, normalized, importedAt });
      return res.status(200).json({
        ok: true, ...result, rosterImport, summary: normalized.summary, bracketCount: bracketIds.length,
      });
    }

    if (body.action === "fetch") {
      const { eventId, bracketIds } = validateSourceFetchRequest(body);
      const source = createIbaTournamentSourceClient({ timeoutMs: 15_000 });
      // Keep the source load bounded and sequential: one event page, each
      // explicitly selected bracket, and one completed schedule for this event.
      const eventDetails = await source.getEventDetails(eventId);
      const brackets = [];
      for (const bracketId of bracketIds) {
        brackets.push({ bracketId, response: await source.getBracket(eventId, bracketId) });
      }
      const schedule = await source.getSchedule(eventId, IBA_SCHEDULE_STATES.complete);
      return res.status(200).json({
        eventId,
        scheduleState: IBA_SCHEDULE_STATES.complete,
        capturedAt: new Date().toISOString(),
        requestCount: 2 + brackets.length,
        eventDetails,
        brackets,
        schedule,
      });
    }

    if (body.action === "persist") {
      const payload = validateImportRequest(body);
      const source = createIbaTournamentSourceClient({ timeoutMs: 15_000 });
      // Re-fetch every source surface on the server at commit time. The browser
      // supplies only the selected IDs; it cannot forge the rows being stored.
      const eventDetails = await source.getEventDetails(payload.eventId);
      const brackets = [];
      for (const bracketId of payload.bracketIds) {
        brackets.push({ bracketId, response: await source.getBracket(payload.eventId, bracketId) });
      }
      const schedule = await source.getSchedule(payload.eventId, IBA_SCHEDULE_STATES.complete);
      const importedAt = new Date().toISOString();
      const normalized = buildIbaCompletedTeamChampionshipImport({
        eventId: payload.eventId, eventDetails, brackets, schedule, importedAt,
      });
      if (normalized.entries.length > MAX_ENTRIES || normalized.matches.length > MAX_MATCHES) {
        throw new Error("The IBA source response exceeds the supported import limits.");
      }
      const result = await persistCompletedIbaTeamChampionship({
        client: admin, event: normalized.event, entries: normalized.entries,
        matches: normalized.matches, importedAt,
      });
      const rosterImport = await fetchAndPersistTeamRosters({ source, admin, normalized, importedAt });
      return res.status(200).json({ ok: true, ...result, rosterImport, summary: normalized.summary });
    }

    return res.status(400).json({ error: "Choose a supported import action." });
  } catch (error) {
    const message = error?.message || "IBA Team Championship import failed.";
    const clientError = /required|valid|duplicate|no more than|Only completed|matching completed|At least one|Unsupported|exceeds|could not be mapped|does not match|missing|ambiguous|not found/.test(message);
    return res.status(clientError ? 400 : 502).json({ error: message });
  }
}
