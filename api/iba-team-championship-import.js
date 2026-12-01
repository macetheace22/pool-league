import { createClient } from "@supabase/supabase-js";
import { createIbaTournamentSourceClient, IBA_SCHEDULE_STATES } from "../src/ibaTournamentSource";
import { persistCompletedIbaTeamChampionship } from "../src/ibaTournamentPersistence";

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

export function validateCompletedImportPayload(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("A completed IBA import payload is required.");
  }
  const event = body.event;
  if (!event || typeof event !== "object") throw new Error("An IBA event is required.");
  const sourceEventId = validSourceId(event.sourceId ?? event.sourceEventId, "event ID");
  if (clean(event.state ?? event.eventState) !== IBA_SCHEDULE_STATES.complete) {
    throw new Error("Only completed IBA Team Championship events can be imported.");
  }
  if (!Array.isArray(body.entries) || body.entries.length > MAX_ENTRIES) {
    throw new Error(`Provide no more than ${MAX_ENTRIES} team entries.`);
  }
  if (!Array.isArray(body.matches) || body.matches.length > MAX_MATCHES) {
    throw new Error(`Provide no more than ${MAX_MATCHES} completed match rows.`);
  }
  const capture = body.capture;
  if (!capture || capture.eventId !== sourceEventId ||
      capture.scheduleState !== IBA_SCHEDULE_STATES.complete ||
      !Array.isArray(capture.bracketIds) || !capture.bracketIds.length ||
      !capture.eventDetails || !capture.schedule || !Array.isArray(capture.brackets) ||
      capture.brackets.length !== capture.bracketIds.length) {
    throw new Error("A matching completed-event source capture is required before persistence.");
  }
  uniqueIds(capture.bracketIds, "bracket IDs", MAX_BRACKETS);
  for (const entry of body.entries) {
    validSourceId(entry?.sourceId ?? entry?.sourceTeamEntryId, "team-entry ID");
  }
  return { event, entries: body.entries, matches: body.matches, capture };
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
      const payload = validateCompletedImportPayload(body);
      const result = await persistCompletedIbaTeamChampionship({
        client: admin,
        event: {
          ...payload.event,
          raw: {
            ...(payload.event.raw && typeof payload.event.raw === "object" ? payload.event.raw : {}),
            sourceCapture: payload.capture,
          },
        },
        entries: payload.entries,
        matches: payload.matches,
        importedAt: new Date().toISOString(),
      });
      return res.status(200).json({ ok: true, ...result });
    }

    return res.status(400).json({ error: "Choose a supported import action." });
  } catch (error) {
    const message = error?.message || "IBA Team Championship import failed.";
    const clientError = /required|valid|duplicate|no more than|Only completed|matching completed|At least one|Unsupported/.test(message);
    return res.status(clientError ? 400 : 502).json({ error: message });
  }
}
