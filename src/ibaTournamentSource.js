const DEFAULT_BASE_URL = "https://www.ibapool.com";

export const IBA_SCHEDULE_STATES = Object.freeze({
  scheduled: "Scheduled",
  inProgress: "In Progress",
  complete: "Complete",
});

function clean(value) {
  return String(value ?? "").trim();
}

function requireValue(value, label) {
  const result = clean(value);
  if (!result) throw new Error(`IBA ${label} is required.`);
  return result;
}

export function createIbaTournamentSourceClient({
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  headers = {},
  paths = {},
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required.");

  const resolvedBase = String(baseUrl).replace(/\/$/, "");
  const endpointPaths = {
    eventDetails: "/Event/Details",
    bracket: "/Event/Details",
    schedule: "/Event/Details",
    roster: "/Event/GetRoster",
    matchHistory: "/Event/MatchHistory",
    ...paths,
  };

  async function request(path, params = {}) {
    const url = new URL(path, resolvedBase);
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json, text/html;q=0.9", ...headers },
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`IBA request failed (${response.status}) for ${url.pathname}.`);
      return {
        url: url.toString(),
        status: response.status,
        contentType: response.headers?.get?.("content-type") || "",
        text,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async getEventsCatalog() {
      return request("/Events");
    },

    async getTournamentsCatalog() {
      return request("/Tournaments");
    },

    async getEventDetails(eventId) {
      return request(endpointPaths.eventDetails, { id: requireValue(eventId, "event ID") });
    },

    async getBracket(eventId, bracketId) {
      return request(endpointPaths.bracket, {
        id: requireValue(eventId, "event ID"),
        view: "Brackets",
        bracketId: requireValue(bracketId, "bracket ID"),
      });
    },

    async getSchedule(eventId, state = IBA_SCHEDULE_STATES.complete) {
      const normalized = String(state || "").trim();
      if (!Object.values(IBA_SCHEDULE_STATES).includes(normalized)) {
        throw new Error(`Unsupported IBA schedule state: ${normalized || "(empty)"}.`);
      }
      return request(endpointPaths.schedule, {
        id: requireValue(eventId, "event ID"),
        view: "Schedule",
        schdView: normalized,
      });
    },

    async getRoster(teamEntryId) {
      return request(endpointPaths.roster, { id: requireValue(teamEntryId, "team entry ID") });
    },

    async getMatchHistory(eventId, teamEntryId) {
      return request(endpointPaths.matchHistory, {
        id: requireValue(eventId, "event ID"),
        teamId: requireValue(teamEntryId, "team entry ID"),
      });
    },
  };
}

export function createIbaEventImportPlan({
  eventId,
  bracketIds = [],
  teamEntryIds = [],
  scheduleStates = [IBA_SCHEDULE_STATES.complete],
} = {}) {
  const id = requireValue(eventId, "event ID");
  const unique = values => [...new Set(values.map(clean).filter(Boolean))];

  return {
    eventId: id,
    bracketIds: unique(bracketIds),
    teamEntryIds: unique(teamEntryIds),
    scheduleStates: unique(scheduleStates),
  };
}

export function normalizeIbaTeamEntry(entry = {}) {
  return {
    sourceId: clean(entry.id ?? entry.teamId ?? entry.teamEntryId),
    teamNumber: clean(entry.teamNumber ?? entry.teamNum),
    name: clean(entry.name ?? entry.teamName),
    raw: entry,
  };
}

export function normalizeIbaPlacement(result = {}) {
  return {
    sourceId: clean(result.id ?? result.resultId ?? result.teamId),
    teamEntryId: clean(result.teamId ?? result.teamEntryId),
    placement: clean(result.placement ?? result.place ?? result.position),
    raw: result,
  };
}

export function normalizeIbaScheduleRow(row = {}) {
  const duration = Number(row.duration ?? row.durationMinutes ?? 0);
  const winnerId = clean(row.winnerId ?? row.winnerTeamId ?? row.winner);
  const hasPlayedTime = Boolean(clean(row.startedAt ?? row.startTime) || clean(row.endedAt ?? row.endTime));
  const isBye = duration === 0 && !hasPlayedTime && Boolean(winnerId);

  return {
    sourceId: clean(row.id ?? row.matchId ?? row.matchCode),
    bracketId: clean(row.bracketId ?? row.flightId),
    matchCode: clean(row.matchCode ?? row.code),
    scheduledAt: clean(row.scheduledAt ?? row.scheduled),
    startedAt: clean(row.startedAt ?? row.startTime),
    endedAt: clean(row.endedAt ?? row.endTime),
    homeTeamEntryId: clean(row.homeTeamId ?? row.homeTeamEntryId ?? row.team1Id),
    awayTeamEntryId: clean(row.awayTeamId ?? row.awayTeamEntryId ?? row.team2Id),
    winnerTeamEntryId: winnerId,
    score: row.score ?? null,
    tables: row.tables ?? row.table ?? null,
    durationMinutes: Number.isFinite(duration) ? duration : null,
    isBye,
    raw: row,
  };
}

export function buildIbaTeamChampionshipRefreshPlan({
  eventId,
  bracketIds = [],
  teamEntryIds = [],
  active = false,
} = {}) {
  const plan = createIbaEventImportPlan({
    eventId,
    bracketIds,
    teamEntryIds,
    scheduleStates: active
      ? [IBA_SCHEDULE_STATES.scheduled, IBA_SCHEDULE_STATES.inProgress, IBA_SCHEDULE_STATES.complete]
      : [IBA_SCHEDULE_STATES.complete],
  });

  return {
    ...plan,
    refreshMode: active ? "mutable-plus-current" : "bounded-complete",
    requestFamilies: [
      "event-details",
      "brackets",
      "schedule",
      "placements",
      "team-entries",
      "rosters",
      "match-history",
    ],
  };
}
