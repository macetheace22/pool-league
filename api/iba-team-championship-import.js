import { createClient } from "@supabase/supabase-js";
import { createIbaTournamentSourceClient, IBA_SCHEDULE_STATES } from "../src/ibaTournamentSource";
import { persistCompletedIbaTeamChampionship } from "../src/ibaTournamentPersistence";
import { buildIbaCompletedTeamChampionshipImport } from "../src/ibaTeamChampionshipImport";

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

export function validateCompletedImportCapture(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("A completed IBA source capture is required.");
  }
  const eventId = validSourceId(body.eventId, "event ID");
  const bracketIds = uniqueIds(body.bracketIds ?? [], "bracket IDs", MAX_BRACKETS);
  if (!bracketIds.length) throw new Error("At least one confirmed bracket ID is required.");
  const capture = body.capture;
  if (!capture || capture.eventId !== eventId ||
      capture.scheduleState !== IBA_SCHEDULE_STATES.complete ||
      !capture.eventDetails || typeof capture.eventDetails.text !== "string" ||
      !capture.schedule || typeof capture.schedule.text !== "string" ||
      !Array.isArray(capture.brackets) || capture.brackets.length !== bracketIds.length) {
    throw new Error("A matching completed-event source capture is required before persistence.");
  }
  const capturedBracketIds = capture.brackets.map(item => validSourceId(item?.bracketId, "bracket ID"));
  if (new Set(capturedBracketIds).size !== capturedBracketIds.length ||
      bracketIds.some(id => !capturedBracketIds.includes(id)) ||
      capturedBracketIds.some(id => !bracketIds.includes(id))) {
    throw new Error("The captured IBA brackets do not match the selected bracket IDs.");
  }
  for (const item of capture.brackets) {
    if (!item.response || typeof item.response.text !== "string") {
      throw new Error("Every selected IBA bracket must include its fetched HTML response.");
    }
  }
  return { eventId, bracketIds, capture };
}

function response(status, body) {
  return { status, body };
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
      const payload = validateCompletedImportCapture(body);
      const normalized = buildIbaCompletedTeamChampionshipImport({
        eventId: payload.eventId,
        eventDetails: payload.capture.eventDetails,
        brackets: payload.capture.brackets,
        schedule: payload.capture.schedule,
        importedAt: new Date().toISOString(),
      });
      if (normalized.entries.length > MAX_ENTRIES || normalized.matches.length > MAX_MATCHES) {
        throw new Error("The IBA source response exceeds the supported import limits.");
      }
      normalized.event.raw = {
        ...(normalized.event.raw || {}),
        sourceCapture: payload.capture,
      };
      const result = await persistCompletedIbaTeamChampionship({
        client: admin,
        event: normalized.event,
        entries: normalized.entries,
        matches: normalized.matches,
        importedAt: new Date().toISOString(),
      });
      return res.status(200).json({ ok: true, ...result, summary: normalized.summary });
    }

    return res.status(400).json({ error: "Choose a supported import action." });
  } catch (error) {
    const message = error?.message || "IBA Team Championship import failed.";
    const clientError = /required|valid|duplicate|no more than|Only completed|matching completed|At least one|Unsupported/.test(message);
    return res.status(clientError ? 400 : 502).json({ error: message });
  }
}
