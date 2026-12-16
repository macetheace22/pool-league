import { useState, useEffect, useRef } from "react";
import {
  Users, ChevronDown, ChevronUp, Plus, Trash2,
  Check, AlertCircle, Edit2, X, Settings, LogOut,
  Key, Eye, EyeOff, Copy, ChevronRight, Star, ArrowLeftRight, ArrowLeft
} from "lucide-react";
import { supabase } from "./supabaseClient";
import * as db from "./db";
import { buildRule55TieBreakAudit } from "./rule55TieBreak";
import { useAppDialog } from "./AppDialog";
import { buildDivisionMvpTieBreakAudit } from "./divisionMvpTieBreak";
import SearchableOptionSelect from "./SearchableOptionSelect";
import { getActiveTeamIds, getCaptainTeamIds, getCaptainMatchSlot } from "./teamMembership";
import TeamContextSelector from "./TeamContextSelector";
import Scoresheet from "./Scoresheet";
import { toPlayerMatchPerspective } from "./leagueMatchPerspective";
import { filterPracticeGamesByType, matchesPracticeGameType } from "./practiceStats";
import { TRACK_A_RACK_PRESETS, TRACK_A_RACK_CUSTOM_FIELDS, normalizeTrackARackPreferences, getTrackARackPresetSettings } from "./trackARackPreferences";
import { useAuth } from "./AuthContext";
import { PageHeader, SubTabBar, SubTabBtn, AccessDenied, shellCss, TabBar } from "./Shell";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { parseStandingsImport, parseMvpImport, parseLeagueRoster, parsePlayoffEligibilityRoster, extractIbaReportWeek, extractIbaReportPrintedOnDate, extractIbaReportWeeksByDivision } from "./ibaParsers";
import { makeupDeadlineFromPlayoffsStart } from "./forfeitRules";
import IbaAutoSyncPanel from "./IbaAutoSyncPanel";
import IbaScheduleImportPanel, { clearIbaSchedulePanelState } from "./IbaScheduleImportPanel";
// SetEntry is the exact same rack-by-rack (innings, safeties, timeouts)
// entry component live scoring uses -- reused here (not re-implemented) so
// manual match entry stays byte-for-byte consistent with live scoring math,
// and liveEntryCss brings its supporting classes (.set-entry, .player-bar,
// .rack-entry-form, .draft-roster-list, .coinflip-choices, etc).
import { SetEntry, css as liveEntryCss } from "./LiveEntryApp";

// ─── Season helpers ───────────────────────────────────────────────────────────
const SEASON_TYPES   = ["Spring", "Summer", "Fall", "Winter"];
const IBA_FORMATS = ["Masters", "Advanced", "Open"];
const IBA_DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
const CURRENT_YEAR   = new Date().getFullYear();
const YEARS = [CURRENT_YEAR - 1, CURRENT_YEAR, CURRENT_YEAR + 1];

// Retained from Old version for zero-loss preservation; used by legacy/team import forms.
const US_STATE_CODES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA",
  "KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM",
  "NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA",
  "WV","WI","WY",
];

function seasonLabel(s) {
  const type = s?.type ?? s?.seasonType ?? s?.season_type;
  const year = s?.year ?? s?.seasonYear ?? s?.season_year;
  const parts = [type, year].filter(value => value !== null && value !== undefined && String(value).trim() !== "");
  return parts.length ? parts.join(" · ") : "Unnamed season";
}

// ─── Roles ────────────────────────────────────────────────────────────────────
const ROLES = {
  manager:    { label: "League Manager", color: "#F59E0B", bg: "#2A1F00", border: "#92400E" },
  captain:    { label: "Team Captain",   color: "#5FCF9E", bg: "#16332A", border: "#1F6B4A" },
  player:     { label: "Player",         color: "#6FA8DC", bg: "#16273A", border: "#1E3A5F" },
};

function generateCode() { return Math.random().toString(36).slice(2, 8).toUpperCase(); }

// ─── Parsers ──────────────────────────────────────────────────────────────────
function parseTeams(raw) {
  const teams = [];
  for (const line of raw.split("\n")) {
    const parts = line.trim().split(/\t+/);
    if (parts.length >= 2) {
      const teamNum = parts[0].trim(), name = parts[1].trim(), venue = parts[2]?.trim() ?? "";
      if (teamNum && name) teams.push({ teamNum, name, venue, isBye: /\bBYE\b/i.test(name) });
    }
  }
  return teams;
}

// Highest numeric team number in the list, plus 1 -- used to auto-generate a
// BYE team's number when an import comes in with an odd number of teams
// (every real division needs an even count so pairings always have an
// opponent). Team numbers are only meaningful within a single division/
// season -- this never looks outside the list it's given.
function nextTeamNumber(teamsList) {
  const nums = teamsList.map(t => parseInt(t.teamNum, 10)).filter(n => !isNaN(n));
  const max = nums.length ? Math.max(...nums) : 0;
  return String(max + 1);
}

function parseSchedule(raw) {
  const weeks = []; let current = null;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const weekMatch = trimmed.match(/^(\d+)\s+([\d/]+)\s*(.*)/);
    if (weekMatch) {
      if (current) weeks.push(current);
      const note = weekMatch[3].trim();
      current = { week: parseInt(weekMatch[1]), date: weekMatch[2], pairings: [], note };
      if (note && !note.match(/^\d/)) current.special = note;
      continue;
    }
    const holidayMatch = trimmed.match(/^([\d/]+)\s+(.+)/);
    if (holidayMatch && !trimmed.match(/^(\d+)\s/)) {
      if (current) weeks.push(current);
      current = { week: null, date: holidayMatch[1], pairings: [], special: holidayMatch[2] };
      continue;
    }
    if (trimmed.includes("vs") && current) {
      const pairs = trimmed.split(/\s+/).filter(p => p.includes("vs"));
      for (const p of pairs) {
        const [home, away] = p.split("vs").map(Number);
        if (!isNaN(home) && !isNaN(away)) current.pairings.push({ home, away });
      }
    }
  }
  if (current) weeks.push(current);
  return weeks;
}

// Scans a parsed schedule for a week flagged as "Playoffs" in its label
// (e.g. a schedule row like "18  6/12/2025  Playoffs") and returns that
// week's date as YYYY-MM-DD, or null if no such week is present. If more
// than one week mentions "playoff" (e.g. separate rounds), the earliest
// date wins -- that's when playoffs start.
function detectPlayoffsStartDate(parsedWeeks) {
  const playoffWeeks = (parsedWeeks ?? []).filter(w => {
    const label = `${w.special ?? ""} ${w.note ?? ""}`.toLowerCase();
    return label.includes("playoff") && w.date;
  });
  if (!playoffWeeks.length) return null;
  const earliest = playoffWeeks.reduce((a, b) => parseDate(a.date) <= parseDate(b.date) ? a : b);
  try {
    const key = isoDateKey(earliest.date);
    return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

function parsePlayers(raw) {
  const players = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\t+|\s{2,}/);
    if (parts.length >= 2) {
      const name = parts[0].trim(), rating = parseInt(parts[parts.length - 1]);
      if (name && !isNaN(rating)) players.push({ name, rating });
    } else {
      const m = trimmed.match(/^(.+?)\s+(\d+)$/);
      if (m) players.push({ name: m[1].trim(), rating: parseInt(m[2]) });
    }
  }
  return players;
}

// ==================================================================
// Playoff eligibility report ("Division Playoffs - Roster and Handicap
// Report") -- a different report than the regular weekly ratings one,
// issued only during playoff weeks. Structurally close to the regular
// report's multi-column layout above (parseMultiColumnRateFirst) -- teams
// declared 3-across on a "Team NNNNN Name" header line, then data rows with
// one entry per team per line -- but each entry is "Rate Num Elig Name"
// instead of "Rate Num Play Win Name", and there's no Play/Win column at
// all. Only this one layout is handled for now, since it's the only
// version of this specific report seen so far -- if a shifted/single-
// column variant of THIS report ever shows up (the way the regular roster
// report has one), it needs a second strategy added here the same way
// parseSingleColumnTeams was added alongside parseMultiColumnRateFirst,
// not guessed at ahead of time.
//
function findCurrentWeek(schedule) {
  const today = new Date(); today.setHours(0,0,0,0);
  const real = db.sortScheduleWeeks((schedule ?? []).filter(w => w.week && (w.pairings?.length ?? 0) > 0));
  return real.find(w => {
    const timestamp = db.parseScheduleDate(w.date);
    return timestamp != null && timestamp >= today.getTime();
  }) ?? real[real.length - 1] ?? null;
}

// ─── Rating week helpers ────────────────────────────────────────────────────
function isoDateKey(value) {
  const timestamp = db.parseScheduleDate(value);
  if (timestamp == null) return null;
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function todayIsoKey() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}
function currentWeekTag(schedule) {
  const wk = findCurrentWeek(schedule ?? []);
  const weekKey = wk?.week ? isoDateKey(wk.date) : null;
  if (weekKey) return { weekKey, label: `Week ${wk.week} · ${wk.date}` };
  return { weekKey: todayIsoKey(), label: `As of ${new Date().toLocaleDateString()}` };
}
function scheduleWeekOptions(schedule) {
  return db.sortScheduleWeeks(schedule ?? [])
    .filter(w => w.week && (w.pairings?.length ?? 0) > 0 && isoDateKey(w.date))
    .map(w => ({ weekKey: isoDateKey(w.date), label: `Week ${w.week} · ${w.date}` }));
}

// ─── Root App ─────────────────────────────────────────────────────────────────
export default function AdminApp({ page }) {
  const { profile, logout, refreshProfile } = useAuth();
  return (
    <div className="app">
      <style>{css}</style>
      <style>{shellCss}</style>
      {!profile ? <Loader/> : <WorkspaceApp page={page} profile={profile} onLogout={logout} onProfileRefresh={refreshProfile} />}
      {profile && <TabBar />}
    </div>
  );
}

// ─── Workspace App (page router driven by main.jsx routes) ────────────────────
function WorkspaceApp({ page, profile, onLogout, onProfileRefresh }) {
  const isManager = profile.role === "manager";
  const isCaptain = profile.role === "captain";
  const activeTeamIds = getActiveTeamIds(profile);
  const captainTeamIds = getCaptainTeamIds(profile);
  const primaryTeamId = activeTeamIds[0] ?? null;
  const [selectedCaptainTeamId, setSelectedCaptainTeamId] = useState(captainTeamIds[0] ?? null);
  const [captainTeams, setCaptainTeams] = useState([]);
  const captainTeamId = captainTeamIds.includes(selectedCaptainTeamId) ? selectedCaptainTeamId : (captainTeamIds[0] ?? null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedSeasonId = searchParams.get("season");
  const requestedDivisionId = searchParams.get("division");

  useEffect(() => {
    let cancelled = false;
    if (captainTeamIds.length === 0) { setCaptainTeams([]); return () => { cancelled = true; }; }
    db.listAllTeamsWithContext().then(rows => { if (!cancelled) setCaptainTeams((rows ?? []).filter(team => captainTeamIds.includes(team.id))); })
      .catch(() => { if (!cancelled) setCaptainTeams([]); });
    return () => { cancelled = true; };
  }, [profile.id, captainTeamIds.join("|")]);

  const [seasons, setSeasons] = useState([]);
  const [divisionTeamCounts, setDivisionTeamCounts] = useState({});
  const [divisionTeamCountsLoadedFor, setDivisionTeamCountsLoadedFor] = useState(null);
  const [seasonsLoading, setSeasonsLoading] = useState(true);
  const [initialLoadError, setInitialLoadError] = useState("");
  const skipNextDivisionLoadRef = useRef(false);

  const [viewingSeason, setViewingSeason] = useState(null);
  const [viewingDiv, setViewingDiv]       = useState(null);

  const [viewTeams, setViewTeams]       = useState([]);
  const [viewSchedule, setViewSchedule] = useState([]);
  const [viewRosters, setViewRosters]   = useState({}); // { teamId: [{num,name,nickname,rating}] }
  const [playoffEligibility, setPlayoffEligibility] = useState({}); // { player_num: {code, weekKey, label} }
  const [playoffEligibilityRows, setPlayoffEligibilityRows] = useState([]);
  const [divisionLoading, setDivisionLoading] = useState(false);
  const [captainsByTeam, setCaptainsByTeam] = useState({}); // { teamId: {username, phone} }
  const [locations, setLocations] = useState([]);
  const refreshLocations = () => db.listLocations().then(setLocations);

  const [manageSubTab, setManageSubTab]   = useState(() => ["teams", "schedule", "players", "eligibility", "playoffs", "locations"].includes(searchParams.get("tab")) ? searchParams.get("tab") : "teams");
  const [weeklyCategory, setWeeklyCategory] = useState("all");
  const [weeklyMode, setWeeklyMode] = useState("auto");
  const [weeklyStage, setWeeklyStage] = useState("method");
  const [infoSubTab, setInfoSubTab]       = useState("teams");
  const [accessSubTab, setAccessSubTab]   = useState("users");
  const [accessCounts, setAccessCounts]   = useState({ users: 0, codes: 0 });
  const [seasonsSubTab, setSeasonsSubTab] = useState("create");
  const [myTeamSubTab, setMyTeamSubTab]   = useState("roster");

  const activeSeasons = seasons.filter(s => s.is_active);
  const divisionIdsKey = seasons.flatMap(season => (season.divisions ?? []).map(division => division.id)).join("|");
  const seasonIdsNeedingTeams = new Set(divisionTeamCountsLoadedFor === divisionIdsKey ? activeSeasons.filter(season => {
    const divisions = season.divisions ?? [];
    return divisions.length > 0 && divisions.reduce((total, division) => total + (divisionTeamCounts[division.id] ?? 0), 0) === 0;
  }).map(season => season.id) : []);
  useEffect(() => {
    let cancelled = false;
    const divisionIds = seasons.flatMap(season => (season.divisions ?? []).map(division => division.id));
    const requestKey = divisionIds.join("|");
    if (!divisionIds.length) {
      setDivisionTeamCounts({});
      setDivisionTeamCountsLoadedFor(requestKey);
      return () => { cancelled = true; };
    }
    db.countTeamsByDivisions(divisionIds).then(counts => {
      if (cancelled) return;
      setDivisionTeamCounts(counts ?? {});
      setDivisionTeamCountsLoadedFor(requestKey);
    }).catch(() => {
      if (cancelled) return;
      setDivisionTeamCounts({});
      setDivisionTeamCountsLoadedFor(null);
    });
    return () => { cancelled = true; };
  }, [seasons]);
  const refreshSeasons = async () => {
    const list = await db.listSeasons();
    setDivisionTeamCountsLoadedFor(null);
    setSeasons(list);
    return list;
  };

  const loadDivisionData = async (div) => {
    if (!div) {
      setViewTeams([]);
      setViewSchedule([]);
      setViewRosters({});
      setPlayoffEligibility({});
      setPlayoffEligibilityRows([]);
      setDivisionLoading(false);
      return;
    }
    setDivisionLoading(true);
    try {
      const teams = await db.listTeams(div.id);
      const [schedule, rostersByTeam, eligRows] = await Promise.all([
        db.listSchedule(div.id, teams),
        db.listRostersForTeams(teams.map(t => t.id)),
        db.listPlayoffEligibility(div.id),
      ]);
      setViewTeams(teams);
      setViewSchedule(schedule);
      setViewRosters(rostersByTeam);
      setPlayoffEligibility(db.eligibilityByPlayerNum(eligRows));
      setPlayoffEligibilityRows(eligRows ?? []);
    } finally {
      setDivisionLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const initializePage = async () => {
      setSeasonsLoading(true);
      setInitialLoadError("");
      try {
        const [list, captains, locations] = await Promise.all([
          db.listSeasons(),
          db.listTeamCaptains(),
          db.listLocations(),
        ]);
        if (cancelled) return;

        const requested = requestedSeasonId ? list.find(s => s.id === requestedSeasonId) : null;
        const target = requested ?? list.find(s => s.is_active);
        const targetDivision = target?.divisions?.find(d => d.id === requestedDivisionId) ?? target?.divisions?.[0] ?? null;

        if (targetDivision) {
          await loadDivisionData(targetDivision);
          if (cancelled) return;
        } else {
          setViewTeams([]);
          setViewSchedule([]);
          setViewRosters({});
          setPlayoffEligibility({});
        }
        if (cancelled) return;

        setSeasons(list);
        setCaptainsByTeam(captains);
        setLocations(locations);
        skipNextDivisionLoadRef.current = true;
        setViewingSeason(target ?? null);
        setViewingDiv(targetDivision);
      } catch (e) {
        if (!cancelled) setInitialLoadError(e?.message || "Unable to load the page data. Please try again.");
      } finally {
        if (!cancelled) setSeasonsLoading(false);
      }
    };

    initializePage();
    return () => {
      cancelled = true;
      clearIbaSchedulePanelState();
    };
  }, []);

  // Recent Activity links carry the exact division so Match Lookup can
  // immediately load that division and let HistoryTab open the requested scorecard.
  useEffect(() => {
    if (page !== "matchlkp" || !requestedDivisionId || !seasons.length) return;
    for (const season of seasons) {
      const targetDivision = (season.divisions ?? []).find(div => String(div.id) === String(requestedDivisionId));
      if (!targetDivision) continue;
      if (viewingSeason?.id !== season.id) setViewingSeason(season);
      if (viewingDiv?.id !== targetDivision.id) setViewingDiv(targetDivision);
      break;
    }
  }, [page, requestedDivisionId, seasons, viewingSeason?.id, viewingDiv?.id]);

  // Keep the manual-import season selection in sync when the URL changes
  // without relying on this route component being remounted.
  useEffect(() => {
    if (page !== "matchlkp" || !requestedDivisionId || !seasons.length) return;
    const target = seasons.flatMap(season => (season.divisions ?? []).map(division => ({ season, division })))
      .find(({ division }) => String(division.id) === String(requestedDivisionId));
    if (!target || viewingDiv?.id === target.division.id) return;
    setViewingSeason(target.season);
    setViewingDiv(target.division);
  }, [page, requestedDivisionId, seasons, viewingDiv?.id]);

  useEffect(() => {
    if (page !== "manual-import" || !requestedSeasonId || !seasons.length) return;
    const target = seasons.find(season => season.id === requestedSeasonId);
    if (!target || target.id === viewingSeason?.id) return;
    const targetDivision = target.divisions?.[0] ?? null;
    setViewingSeason(target);
    setViewingDiv(targetDivision);
  }, [page, requestedSeasonId, seasons, viewingSeason?.id]);

  useEffect(() => {
    if (skipNextDivisionLoadRef.current) {
      skipNextDivisionLoadRef.current = false;
      return;
    }
    loadDivisionData(viewingDiv);
  }, [viewingSeason?.id, viewingDiv?.id]);

  const isViewingActive = !!viewingSeason?.is_active;

  const handleSeasonView = (s, div) => {
    setViewingSeason(s);
    setViewingDiv(div ?? s.divisions?.[0] ?? null);
  };

  const refreshCurrentDivision = () => loadDivisionData(viewingDiv);

  // ── Season / division management ──
  const handleCreateSeason = async (season) => {
    const created = await db.createSeason(season);
    if (created) await refreshSeasons();
    return created;
  };
  const handleDeleteSeason = async (seasonId) => {
    const deleted = await db.deleteSeason(seasonId);
    if (deleted) await refreshSeasons();
    return deleted;
  };
  const handleToggleActive = async (season) => {
    await db.setSeasonActive(season.id, !season.is_active);
    const list = await refreshSeasons();
    if (!season.is_active) {
      const fresh = list.find(s => s.id === season.id);
      if (fresh) handleSeasonView(fresh, fresh.divisions?.[0] ?? null);
    }
  };
  const handleAddDivision = async (season, num, name, format, day) => {
    await db.addDivision(season.id, num, name, format, day);
    return await refreshSeasons();
  };
  const handleUpdateDivision = async (divisionId, num, name, format, day) => {
    const ok = await db.updateDivision(divisionId, num, name, format, day);
    await refreshSeasons();
    return ok;
  };
  const handleSetPlayoffsDate = async (divisionId, date) => {
    const ok = await db.setDivisionPlayoffsStartDate(divisionId, date);
    if (!ok) return false;
    const list = await refreshSeasons();
    const freshSeason = list.find(s => s.id === viewingSeason?.id);
    const freshDivision = freshSeason?.divisions?.find(d => d.id === divisionId);
    if (freshSeason) setViewingSeason(freshSeason);
    if (freshDivision && viewingDiv?.id === divisionId) setViewingDiv(freshDivision);
    return true;
  };
  const handleRemoveDivision = async (divisionId) => {
    await db.removeDivision(divisionId);
    const list = await refreshSeasons();
    if (viewingDiv?.id === divisionId) {
      const fresh = list.find(s => s.id === viewingSeason?.id);
      handleSeasonView(fresh ?? viewingSeason, fresh?.divisions?.[0] ?? null);
    }
  };

  // ── Teams ──
  const handleSaveTeams = async (teams) => {
    if (!viewingDiv) return false;
    const ok = await db.saveTeams(viewingDiv.id, teams);
    await refreshCurrentDivision();
    return ok;
  };
  const handleDeleteTeam = async (teamId) => {
    await db.deleteTeam(teamId);
    await refreshCurrentDivision();
  };

  // ── Captains (assigned from the Teams tab's edit row) ──
  const refreshCaptains = () => db.listTeamCaptains().then(setCaptainsByTeam);
  const handleAssignCaptain = async (teamId, newProfileId) => {
    // Captain handoff is atomic in the database. The RPC ends the prior
    // captaincy history and only demotes the outgoing captain if they captain
    // no other team.
    const ok = await db.assignTeamCaptain(teamId, newProfileId);
    if (ok) {
      await refreshCaptains();
      if (newProfileId === profile.id) await onProfileRefresh();
    }
    return ok;
  };
  const handleRemoveCaptain = async (profileId, teamId) => {
    const ok = await db.removeTeamCaptain(teamId, profileId);
    if (ok) {
      await refreshCaptains();
      if (profileId === profile.id) await onProfileRefresh();
    }
    return ok;
  };
  const handleGenerateCaptainInvite = async (teamId, labelName) => {
    const code = {
      code: generateCode(), role: "captain", team_id: teamId, label_name: labelName || null,
      expires_at: new Date(Date.now() + 7*24*60*60*1000).toISOString(),
    };
    const ok = await db.createInviteCode(code);
    return ok ? code : null;
  };

  // ── Schedule ──
  const handleSaveSchedule = async (parsedWeeks) => {
    if (!viewingDiv) return;
    await db.replaceSchedule(viewingDiv.id, parsedWeeks, viewTeams);
    await refreshCurrentDivision();
    // A real IBA schedule marks its playoff week(s) right in the pasted
    // text (e.g. "18  6/12/2025  Playoffs") -- pull the date straight from
    // there instead of asking the manager to enter it separately. Only
    // overwrites when this particular import actually contains a playoff
    // week, so re-importing a schedule that doesn't mention playoffs (a
    // partial/mid-season re-paste, say) won't blank out a date that was
    // already set from an earlier import.
    if (viewingSeason) {
      const detected = detectPlayoffsStartDate(parsedWeeks);
      if (detected && viewingDiv) await handleSetPlayoffsDate(viewingDiv.id, detected);
    }
  };
  const handleAddPairing = async (weekId, homeTeamId, awayTeamId) => {
    await db.addSchedulePairing(weekId, homeTeamId, awayTeamId);
    await refreshCurrentDivision();
  };
  const handleUpdatePairing = async (pairingId, homeTeamId, awayTeamId) => {
    await db.updateSchedulePairing(pairingId, homeTeamId, awayTeamId);
    await refreshCurrentDivision();
  };
  const handleDeletePairing = async (pairingId) => {
    await db.deleteSchedulePairing(pairingId);
    await refreshCurrentDivision();
  };

  // ── Players / rosters / ratings ──
  const handleBulkImport = async (parsed, rawReportText = "") => {
    const weekTag = currentWeekTag(viewSchedule);
    const seasonDivisionIds = (viewingSeason?.divisions ?? []).map(division => division.id);
    weekTag.allowedDivisionIds = seasonDivisionIds.length ? seasonDivisionIds : (viewingDiv?.id ? [viewingDiv.id] : []);
    if (rawReportText && viewingSeason?.id) {
      const reportWeek = extractIbaReportWeek(rawReportText);
      const reportWeeksByDivision = extractIbaReportWeeksByDivision(rawReportText).byDivision;
      let contentSha256 = null;
      if (globalThis.crypto?.subtle && globalThis.TextEncoder) {
        const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawReportText));
        contentSha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      }
      if (contentSha256) {
        weekTag.weeklyCounterSnapshotDefaults = {
          seasonId: viewingSeason.id,
          reportWeek: reportWeek.weekNumber,
          reportWeeksByDivision,
          reportPrintedOnDate: extractIbaReportPrintedOnDate(rawReportText),
          contentSha256,
          source: "manual",
        };
      }
    }
    const result = await db.bulkImportPlayers(parsed, weekTag);
    await refreshCurrentDivision();
    return result;
  };
  const handleManualRating = async (num, weekKey, weekLabel, rating) => {
    await db.setPlayerRating(num, weekKey, weekLabel, rating, "manual");
    await refreshCurrentDivision();
  };
  const handleMovePlayer = async (num, fromTeamId, toTeamId) => {
    await db.moveRosterPlayer(num, fromTeamId, toTeamId);
    await refreshCurrentDivision();
  };

  // Players with no rating yet (needsRating) are deliberately excluded here --
  // they shouldn't be draftable into a live match, since scoring races to a
  // player's rating. They still show up in the Players tab to be fixed by hand.
  const resolveRoster = (teamId) => (viewRosters[teamId] ?? []).filter(p => p.rating != null);

  if (seasonsLoading || divisionLoading) return <><PageHeader title="IBA Admin"/><div className="tab-content"><Loader/></div></>;
  if (initialLoadError) return <><PageHeader title="IBA Admin"/><div className="tab-content"><ErrorMsg>{initialLoadError}</ErrorMsg></div></>;

  // ── "me" — everyone, always allowed ──
  if (page === "me") {
    return (
      <>
        <PageHeader title="My Profile" />
        <div className="tab-content"><AccountSettings profile={profile} onProfileRefresh={onProfileRefresh} /></div>
      </>
    );
  }

  // ── Dedicated division maintenance page ──
  if (page === "divisions") {
    if (!isManager) return <><PageHeader title="Manage Divisions"/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title="Manage Divisions" />
        <div className="tab-content">
          <SeasonsTab seasons={seasons} subTab="divisions"
            onCreateSeason={handleCreateSeason} onDeleteSeason={handleDeleteSeason} onToggleActive={handleToggleActive}
            onAddDivision={handleAddDivision} onRemoveDivision={handleRemoveDivision} onUpdateDivision={handleUpdateDivision}
            onSetPlayoffsDate={handleSetPlayoffsDate}
            onSeasonCreated={(_, makeActive)=>setSeasonsSubTab(makeActive ? "active" : "inactive")}
            onSeasonTabChange={setSeasonsSubTab}
            onImportIbaSchedule={refreshSeasons} seasonIdsNeedingTeams={seasonIdsNeedingTeams}
            onImportTeams={seasonId => navigate(`/manual-season-import?season=${encodeURIComponent(seasonId)}`)} />
        </div>
      </>
    );
  }

  // ── Create or Update Seasons — manager only ──
  if (page === "seasons") {
    if (!isManager) return <><PageHeader title="Create or Update Seasons"/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title="Create or Update Seasons" />
        <SubTabBar>
          <SubTabBtn active={seasonsSubTab==="create"} onClick={()=>setSeasonsSubTab("create")}>Create a Season</SubTabBtn>
          <SubTabBtn active={seasonsSubTab==="active"} onClick={()=>setSeasonsSubTab("active")}>Active Seasons</SubTabBtn>
          <SubTabBtn active={seasonsSubTab==="inactive"} onClick={()=>setSeasonsSubTab("inactive")}>Inactive Seasons</SubTabBtn>
        </SubTabBar>
        <div className="tab-content">
          <SeasonsTab seasons={seasons} subTab={seasonsSubTab}
            onCreateSeason={handleCreateSeason} onDeleteSeason={handleDeleteSeason} onToggleActive={handleToggleActive}
            onAddDivision={handleAddDivision} onRemoveDivision={handleRemoveDivision} onUpdateDivision={handleUpdateDivision}
            onSetPlayoffsDate={handleSetPlayoffsDate}
            onSeasonCreated={(_, makeActive)=>setSeasonsSubTab(makeActive ? "active" : "inactive")}
            onSeasonTabChange={setSeasonsSubTab}
            onImportIbaSchedule={refreshSeasons} seasonIdsNeedingTeams={seasonIdsNeedingTeams}
            onImportTeams={seasonId => navigate(`/manual-season-import?season=${encodeURIComponent(seasonId)}`)} />
        </div>
      </>
    );
  }

  // ── Dedicated season-maintenance pages ──
  if (["playoff-eligibility", "playoffs", "locations"].includes(page)) {
    const titles = {
      "playoff-eligibility": "Playoff Eligibility Status",
      playoffs: "Playoffs",
      locations: "Locations",
    };
    if (!isManager) return <><PageHeader title={titles[page]}/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title={titles[page]} />
        <div className="tab-content">
          {page !== "locations" && (
            <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
              viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} readOnly={!isViewingActive} />
          )}
          {page === "playoff-eligibility" && viewingDiv && (
            <>
              <SeedPlayoffEligibilityImport divisionId={viewingDiv.id} onImported={refreshCurrentDivision} existingCount={playoffEligibilityRows.length} />
              <PlayoffEligibilityStatus rows={playoffEligibilityRows} teams={viewTeams} rosters={viewRosters} />
            </>
          )}
          {page === "playoff-eligibility" && !viewingDiv && (
            <div className="empty-state">Select a season and division to view imported playoff eligibility.</div>
          )}
          {page === "playoffs" && viewingSeason && (
            <>
              <AnnualMvpInvitationReview key={"annual-mvp-"+viewingSeason.id} seasonId={viewingSeason.id} />
              <SeasonalTournamentReview key={viewingSeason.id} seasonId={viewingSeason.id} />
            </>
          )}
          {page === "playoffs" && viewingDiv && (
            <PlayoffsTab key={viewingDiv.id} divisionId={viewingDiv.id} teams={viewTeams} />
          )}
          {page === "playoffs" && !viewingDiv && (
            <div className="empty-state">Select a season and division to manage playoffs.</div>
          )}
          {page === "locations" && (
            <LocationsTab locations={locations} onRefresh={refreshLocations} />
          )}
        </div>
      </>
    );
  }

  // ── Manual Team & Schedule Import — manager only ──
  if (page === "manual-import") {
    if (!isManager) return <><PageHeader title="Manual Team & Schedule Import"/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title="Manual Team & Schedule Import" />
        {viewingSeason && !isViewingActive && (
          <div className="card" style={{ margin: "0 12px 12px", padding: 12 }}>
            <div className="card__title">Activate this season to import manually</div>
            <div style={{ fontSize: 12, color: "#BDBDBD", lineHeight: 1.5, marginBottom: 10 }}>
              Inactive seasons are read-only. Activate this season to enable manual team and schedule setup.
            </div>
            <button className="btn-primary" onClick={() => handleToggleActive(viewingSeason)}>Set Season Active</button>
          </div>
        )}
        <SubTabBar>
          <SubTabBtn active={manageSubTab==="teams"} onClick={()=>setManageSubTab("teams")}>Teams</SubTabBtn>
          <SubTabBtn active={manageSubTab==="schedule"} onClick={()=>setManageSubTab("schedule")}>Schedule</SubTabBtn>
        </SubTabBar>
        <div className="tab-content">
          <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
            viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} readOnly={!isViewingActive} />
          {manageSubTab==="teams" && (
            <TeamsTab key={viewingDiv?.id ?? "none"} teams={viewTeams}
              onSave={isViewingActive && viewingDiv ? handleSaveTeams : null}
              onDeleteTeam={isViewingActive && viewingDiv ? handleDeleteTeam : null}
              readOnly={!isViewingActive} onNext={()=>setManageSubTab("schedule")} captainsByTeam={captainsByTeam} locations={locations}
              onAssignCaptain={isViewingActive ? handleAssignCaptain : null}
              onRemoveCaptain={isViewingActive ? handleRemoveCaptain : null}
              onGenerateCaptainInvite={isViewingActive ? handleGenerateCaptainInvite : null} />
          )}
          {manageSubTab==="schedule" && (
            <ScheduleTab key={viewingDiv?.id ?? "none"} schedule={viewSchedule} teams={viewTeams}
              onSave={isViewingActive && viewingDiv ? handleSaveSchedule : null}
              onAddPairing={isViewingActive && viewingDiv ? handleAddPairing : null}
              onUpdatePairing={isViewingActive && viewingDiv ? handleUpdatePairing : null}
              onDeletePairing={isViewingActive && viewingDiv ? handleDeletePairing : null}
              readOnly={!isViewingActive} onNext={null} />
          )}
        </div>
      </>
    );
  }

  // ── Weekly league data — manager only ──
  if (page === "weekly") {
    if (!isManager) return <><PageHeader title="Weekly Import Page"/><div className="tab-content"><AccessDenied/></div></>;
    const reportOptions = [
      { key: "ratings", title: "Roster & Ratings", description: "Player rosters and current ratings.", code: "rost" },
      { key: "standings", title: "Team Standings", description: "Team standings from IBA.", code: "div" },
      { key: "mvp", title: "MVP Standings", description: "MVP standings from IBA.", code: "mvp" },
    ];
    const chooseReport = (category) => {
      setWeeklyCategory(category);
      setWeeklyStage("workspace");
    };
    return (
      <>
        <PageHeader title="Weekly League Data" />
        <div className="tab-content">
          <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
            viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} readOnly={!isViewingActive} seasonOnly />

          {weeklyStage === "method" && (
            <section className="weekly-data-workspace" aria-labelledby="weekly-method-title">
              <div className="weekly-data-workspace__heading">
                <div>
                  <div className="weekly-data-workspace__title" id="weekly-method-title">How would you like to import this week's data?</div>
                  <div style={{fontSize:12,color:"#AAA",lineHeight:1.5,marginTop:5}}>Select how you want to bring in the data.</div>
                </div>
              </div>
              <div className="weekly-data-tiles">
                <button type="button" className="weekly-data-tile" onClick={() => { setWeeklyMode("auto"); setWeeklyCategory("all"); setWeeklyStage("scope"); }} style={{textAlign:"left",cursor:"pointer",color:"inherit",font:"inherit"}}>
                  <div className="weekly-data-tile__title">Automatic Import</div>
                  <div className="weekly-data-tile__desc">Find available reports and review them before importing.</div>
                  <div style={{fontSize:11,color:"#5FCF9E",fontWeight:700,marginTop:12}}>Continue →</div>
                </button>
                <button type="button" className="weekly-data-tile" onClick={() => { setWeeklyMode("manual"); setWeeklyCategory("ratings"); setWeeklyStage("scope"); }} style={{textAlign:"left",cursor:"pointer",color:"inherit",font:"inherit"}}>
                  <div className="weekly-data-tile__title">Manual PDF Import</div>
                  <div className="weekly-data-tile__desc">Choose a report type, format, and day.</div>
                  <div style={{fontSize:11,color:"#5FCF9E",fontWeight:700,marginTop:12}}>Continue →</div>
                </button>
              </div>
            </section>
          )}

          {weeklyStage === "scope" && (
            <section className="weekly-data-workspace" aria-labelledby="weekly-scope-title">
              <div className="weekly-data-workspace__heading">
                <div>
                  <div className="weekly-data-workspace__title" id="weekly-scope-title">{weeklyMode === "auto" ? "Choose what to scan" : "Choose the PDF report type"}</div>
                  <div style={{fontSize:12,color:"#AAA",lineHeight:1.5,marginTop:5}}>{weeklyMode === "auto" ? "Scan all report types or choose one." : "Choose which report to upload."}</div>
                </div>
                <button type="button" className="btn-sm" onClick={() => setWeeklyStage("method")}>← Change import method</button>
              </div>
              <div className="weekly-data-tiles weekly-data-tiles--reports">
                {weeklyMode === "auto" && (
                  <button type="button" className="weekly-data-tile" onClick={() => chooseReport("all")} style={{textAlign:"left",cursor:"pointer",color:"inherit",font:"inherit"}}>
                    <div className="weekly-data-tile__title">All Weekly Reports</div>
                    <div className="weekly-data-tile__desc">Roster & ratings, team standings, and MVP.</div>
                    <div style={{fontSize:11,color:"#5FCF9E",fontWeight:700,marginTop:12}}>Review all 3 categories →</div>
                  </button>
                )}
                {reportOptions.map(option => (
                  <button type="button" key={option.key} className="weekly-data-tile" onClick={() => chooseReport(option.key)} style={{textAlign:"left",cursor:"pointer",color:"inherit",font:"inherit"}}>
                    <div className="weekly-data-tile__title">{option.title}</div>
                    <div className="weekly-data-tile__desc">{option.description}</div>
                    <div style={{fontSize:11,color:"#5FCF9E",fontWeight:700,marginTop:12}}>{weeklyMode === "auto" ? "Select report →" : "Choose PDF →"}</div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {weeklyStage === "workspace" && (
            <div className="weekly-data-workspace">
              <div className="weekly-data-workspace__heading">
                <div>
                  <div className="weekly-data-workspace__title">
                    {weeklyCategory==="all" ? "All Weekly Reports" : reportOptions.find(option => option.key === weeklyCategory)?.title}
                  </div>
                  <div style={{fontSize:12,color:"#AAA",lineHeight:1.5,marginTop:4}}>
                    {weeklyMode === "auto"
                      ? "Review and validate the data before importing."
                      : "Review and validate the data before importing."}
                  </div>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                  <div className="weekly-data-workspace__mode">{weeklyMode==="auto" ? "AUTOMATIC IMPORT" : "MANUAL PDF IMPORT"}</div>
                  <button type="button" className="btn-sm" onClick={() => setWeeklyStage(weeklyStage === "workspace" ? "scope" : "method")}>← Back</button>
                </div>
              </div>
              {weeklyMode === "auto"
                ? isViewingActive && viewingSeason
                  ? <IbaAutoSyncPanel
                      key={`${viewingSeason.id}-${weeklyCategory}-automatic`}
                      season={viewingSeason}
                      schedule={viewSchedule}
                      reportType={weeklyCategory==="all" ? null : reportOptions.find(option => option.key === weeklyCategory)?.code}
                      onComplete={refreshCurrentDivision}
                    />
                  : <div className="empty-state">Select an active season above before scanning weekly reports.</div>
                : !isViewingActive || !viewingSeason
                  ? <div className="empty-state">Activate a season before importing weekly PDFs.</div>
                  : <IbaAutoSyncPanel
                      key={`${viewingSeason.id}-${weeklyCategory}-manual-pdf`}
                      season={viewingSeason}
                      schedule={viewSchedule}
                      reportType={reportOptions.find(option => option.key === weeklyCategory)?.code}
                      manualMode
                      onComplete={refreshCurrentDivision}
                    />
              }
            </div>
          )}
        </div>
      </>
    );
  }

  // ── Current League Matches — manager, captain, player ──
  if (page === "matches") {
    return (
      <>
        <PageHeader title="Current League Matches" />
        <div className="tab-content">
          <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
            viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} />
          {activeSeasons.length === 0
            ? <div className="empty-state">No active season yet.</div>
            : divisionLoading ? <Loader/> :
              <TonightTab teams={viewTeams} schedule={viewSchedule} resolveRoster={resolveRoster}
                activeSeason={viewingSeason} viewingDiv={viewingDiv} isViewingActive={isViewingActive}
                myProfile={profile} isManager={isManager} />
          }
        </div>
      </>
    );
  }

  // ── Team & Player Information — view-only, manager/captain/player ──
  if (page === "teaminfo") {
    return (
      <>
        <PageHeader title="Team & Player Information" />
        <SubTabBar>
          <SubTabBtn active={infoSubTab==="teams"} onClick={()=>setInfoSubTab("teams")}>Teams</SubTabBtn>
          <SubTabBtn active={infoSubTab==="schedule"} onClick={()=>setInfoSubTab("schedule")}>Schedule</SubTabBtn>
          <SubTabBtn active={infoSubTab==="players"} onClick={()=>setInfoSubTab("players")}>Players & Ratings</SubTabBtn>
        </SubTabBar>
        <div className="tab-content">
          {infoSubTab!=="players" && (
            <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
              viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} readOnly />
          )}
          {infoSubTab==="teams" && <TeamsTab teams={viewTeams} onSave={null} onDeleteTeam={null} readOnly onNext={null} hideReadOnlyBanner captainsByTeam={captainsByTeam} />}
          {infoSubTab==="schedule" && (
            <ScheduleTab schedule={viewSchedule} teams={viewTeams}
              onSave={null} onAddPairing={null} onUpdatePairing={null} onDeletePairing={null}
              readOnly onNext={null} hideReadOnlyBanner />
          )}
          {infoSubTab==="players" && (
            <PlayersTab teams={viewTeams} rosters={viewRosters} schedule={viewSchedule} eligByNum={playoffEligibility}
              onBulkImport={null} onManualRating={null} onMovePlayer={null}
              lockedTeamId={null} readOnly hideReadOnlyBanner />
          )}
        </div>
      </>
    );
  }

  // ── Manage My Team — captain only ──
  if (page === "myteam") {
    if ((!isCaptain && !isManager) || captainTeamIds.length === 0) return <><PageHeader title="Manage My Team"/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title="Manage My Team" />
        {captainTeamIds.length > 1 && captainTeams.length > 1 && <div className="tab-content" style={{paddingBottom:0}}><TeamContextSelector teams={captainTeams} value={captainTeamId} onChange={setSelectedCaptainTeamId} /></div>}
        <SubTabBar>
          <SubTabBtn active={myTeamSubTab==="roster"} onClick={()=>setMyTeamSubTab("roster")}>Roster</SubTabBtn>
          <SubTabBtn active={myTeamSubTab==="lineup"} onClick={()=>setMyTeamSubTab("lineup")}>Lineup Planner</SubTabBtn>
          <SubTabBtn active={myTeamSubTab==="stats"} onClick={()=>setMyTeamSubTab("stats")}>Team Stats</SubTabBtn>
        </SubTabBar>
        <div className="tab-content">
          {myTeamSubTab === "roster" && <ManageMyTeamPage key={captainTeamId} teamId={captainTeamId} profileId={profile.id} />}
          {myTeamSubTab === "lineup" && <LineupPlannerPanel key={captainTeamId} teamId={captainTeamId} profileId={profile.id} />}
          {myTeamSubTab === "stats" && <TeamStatsPanel key={captainTeamId} teamId={captainTeamId} />}
        </div>
      </>
    );
  }

  // ── Advanced Stats Leaderboard — leaguewide, every role ──
  if (page === "leaderboard") {
    return <LeaderboardPage />;
  }

  // ── Manage App Access — manager only ──
  if (page === "access") {
    if (!isManager) return <><PageHeader title="Manage App Access"/><div className="tab-content"><AccessDenied/></div></>;
    return (
      <>
        <PageHeader title="Manage App Access" />
        <SubTabBar>
          <SubTabBtn active={accessSubTab==="users"} onClick={()=>setAccessSubTab("users")}>Users ({accessCounts.users})</SubTabBtn>
          <SubTabBtn active={accessSubTab==="codes"} onClick={()=>setAccessSubTab("codes")}>Codes ({accessCounts.codes})</SubTabBtn>
          <SubTabBtn active={accessSubTab==="transfers"} onClick={()=>setAccessSubTab("transfers")}>Transfers</SubTabBtn>
        </SubTabBar>
        <div className="tab-content">
          {accessSubTab === "transfers"
            ? <PlayerTransferRequestsTab />
            : <AccountsTab currentUserId={profile.id} subTab={accessSubTab} onCounts={setAccessCounts} />}
        </div>
      </>
    );
  }

  // ── Coming-soon placeholders ──
  if (page === "players") return <PlayerLookupPage />;
  if (page === "teamlookup") return <TeamLookupPage />;
  if (page === "standings" || page === "mvp") {
    const isMvpPage = page === "mvp";
    return (
      <>
        <PageHeader title={isMvpPage ? "MVP Standings" : "Team Standings"} />
        <div className="tab-content">
          <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
            viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} />
          {!viewingDiv
            ? <div className="empty-state">Select a season and division to view {isMvpPage ? "MVP" : "team"} standings.</div>
            : <HistoryTab key={`${viewingDiv.id}-${page}`} divisionId={viewingDiv.id} teams={viewTeams} isManager={isManager} playoffsStartDate={viewingDiv?.playoffs_start_date} myProfile={profile}
                seasonFormat={(viewingDiv?.format || "").toLowerCase()} seasonLabelText={viewingSeason ? seasonLabel(viewingSeason) : null}
                initialView={page} showTabs={false} />
          }
        </div>
      </>
    );
  }
  if (page === "matchlkp") {
    return (
      <>
        <PageHeader title="Match Lookup / History" />
        <div className="tab-content">
          <SeasonDivBanner seasons={seasons} activeSeasons={activeSeasons}
            viewingSeason={viewingSeason} viewingDiv={viewingDiv} onView={handleSeasonView} />
          {!viewingDiv
            ? <div className="empty-state">Select a season and division to view completed matches and scores.</div>
            : <HistoryTab key={`${viewingDiv.id}-matches`} divisionId={viewingDiv.id} teams={viewTeams} isManager={isManager} playoffsStartDate={viewingDiv?.playoffs_start_date} myProfile={profile}
                seasonFormat={(viewingDiv?.format || "").toLowerCase()} seasonLabelText={viewingSeason ? seasonLabel(viewingSeason) : null}
                initialView="matches" showTabs={false} initialMatchId={requestedMatchId} />
          }
        </div>
      </>
    );
  }
  if (page === "stats") return <MyStatsPage profile={profile} />;

  return <><PageHeader title="IBA Pool App"/><div className="tab-content"><AccessDenied/></div></>;
}

function ComingSoonPage({ title }) {
  return (
    <>
      <PageHeader title={title} />
      <div className="tab-content">
        <div className="empty-state">Coming soon.</div>
      </div>
    </>
  );
}

// A simple personal win-loss record and basic stats, derived from real
// matches/sets the same way the real MVP standings are computed -- not a
// separate formula. Scoped to the player's current team's division; the
// advanced, all-time-across-every-type-of-play stats page is a later build.
const GAME_TYPE_FILTERS = [{ key: null, label: "All Games" }, { key: "8ball", label: "8-Ball" }, { key: "9ball", label: "9-Ball" }, { key: "10ball", label: "10-Ball" }, { key: "ultimate", label: "Ultimate" }];
const PLAY_TYPE_FILTERS = [{ key: "all", label: "All Play" }, { key: "league", label: "League" }, { key: "practice", label: "Practice" }];
const PRACTICE_GAME_TYPE_FILTERS = [{ key: "8ball", label: "8-Ball" }, { key: "9ball", label: "9-Ball" }, { key: "10ball", label: "10-Ball" }, { key: "ultimate", label: "Ultimate Pool" }];

function matchesPlayType(event, playType) {
  if (playType === "all") return true;
  if (playType === "league") return event.context_type === "live_match" || event.context_type === "manual_match";
  return event.context_type === "practice_game";
}

// Shared rendering for one computed shotStats object -- the stat-box grid
// plus distance/cut/technique breakdown. Used by My Stats, the leaderboard
// entry detail, and the Team Stats rollup, so the layout stays consistent
// everywhere this data shows up.
function ShotStatsBlock({ stats }) {
  const groups = [
    { label: "By Distance", data: stats.byDistance, keys: [["short","Short"],["medium","Medium"],["long","Long"]] },
    { label: "By Cut", data: stats.byCut, keys: [["left","Left"],["straight","Straight"],["right","Right"]] },
    { label: "By Execution", data: stats.byTechnique, keys: [["standard","Standard"],["jump","Jump"],["kick","Kick"],["bank","Bank"],["combo","Combo"],["masse","Masse"],["breakout","Breakout"]] },
  ];
  const hasFoulTypes = Object.keys(stats.foulTypes ?? {}).length > 0;
  const foulLabels = { wrong_first_contact:"Wrong first contact", no_rail_after_contact:"No rail after contact", cue_ball_scratch:"Cue ball scratch", cue_ball_off_table:"Cue ball off table", double_hit:"Double hit", push_shot:"Push shot", other:"Other / not specified" };
  return (
    <>
      <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:10,marginTop:6}}>
        {[
          {label:"Shots",value:stats.totalShots},{label:"Makes",value:stats.makes},{label:"Make %",value:`${stats.makePct}%`},
          {label:"Scratches",value:stats.scratches},{label:"Fouls",value:stats.fouls},{label:"Miscues",value:stats.miscues},
          {label:"Runouts",value:stats.runouts},{label:"Break & Runs",value:stats.breakAndRuns},{label:"Safety %",value:stats.safeties.attempts ? `${stats.safeties.pct}%` : "—"},
          {label:"Balls Pocketed",value:stats.ballsPocketed},{label:"Identified Balls",value:stats.identifiedBalls},{label:"Winning Balls",value:stats.winningBalls},
        ].map(b => (
          <div key={b.label} style={{textAlign:"center",background:"#141414",border:"1px solid #2A2A2A",borderRadius:10,padding:"12px 6px"}}>
            <div style={{fontFamily:"'JetBrains Mono',monospace",fontSize:18,fontWeight:700,color:"#5FCF9E"}}>{b.value}</div>
            <div style={{fontSize:9.5,color:"#8A8A8A",marginTop:3,textTransform:"uppercase",letterSpacing:"0.03em"}}>{b.label}</div>
          </div>
        ))}
      </div>
      <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:10}}>
        {groups.map(group => (
          <div key={group.label}>
            <div style={{fontSize:10,fontWeight:700,color:"#6A6A6A",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:4}}>{group.label}</div>
            <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
              {group.keys.map(([key,label]) => {
                const d=group.data[key];
                return d?.attempts > 0 ? <span key={key} className="player-rating-badge" style={{fontSize:11}}>{label}: {d.makes}/{d.attempts} ({d.pct}%)</span> : null;
              })}
              {group.keys.every(([key]) => !group.data[key]?.attempts) && <span style={{fontSize:11,color:"#5A5A5A"}}>No data yet</span>}
            </div>
          </div>
        ))}
        <div>
          <div style={{fontSize:10,fontWeight:700,color:"#6A6A6A",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:4}}>Shot Intent</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            {[[ "offensive","Offensive" ],[ "defensive","Defensive" ],[ "two_way","Two-way" ]].map(([key,label]) => <span key={key} className="player-rating-badge" style={{fontSize:11}}>{label}: {stats.byIntent[key] ?? 0}</span>)}
          </div>
        </div>
        {hasFoulTypes && <div>
          <div style={{fontSize:10,fontWeight:700,color:"#6A6A6A",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:4}}>Foul Classifications</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            {Object.entries(stats.foulTypes).map(([key,count]) => <span key={key} className="player-rating-badge" style={{fontSize:11}}>{foulLabels[key] ?? key.replaceAll("_"," ")}: {count}</span>)}
          </div>
        </div>}
      </div>
    </>
  );
}
function PracticeGameTypeFilter({ value, onChange }) {
  const selectedTypes = Array.isArray(value) ? value : PRACTICE_GAME_TYPE_FILTERS.map(option => option.key);
  return (
    <div className="seg-control" role="group" aria-label="Practice game type">
      {PRACTICE_GAME_TYPE_FILTERS.map(option => {
        const selected = selectedTypes.includes(option.key);
        return (
          <button
            key={option.key}
            type="button"
            className={`seg-btn ${selected ? "seg-btn--active" : ""}`}
            aria-pressed={selected}
            onClick={() => onChange(selected
              ? selectedTypes.filter(type => type !== option.key)
              : [...selectedTypes, option.key]
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function FilterChips({ options, value, onChange }) {
  return (
    <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
      {options.map(o => (
        <button key={String(o.key)} className={`chip ${value === o.key ? "chip--active" : ""}`} onClick={() => onChange(o.key)}>{o.label}</button>
      ))}
    </div>
  );
}

function seasonLabelFor(row) {
  return seasonLabel(row);
}

// ─── Player Stats Profile (shared) ─────────────────────────────────────────
// One player's full picture: bio header, season/career scope picker, win-
// loss/MVP record for that scope, team history (every roster they've ever
// been on), rating history, and Track a Rack advanced stats + head-to-head
// -- all respecting the same scope selection. Used by both My Stats
// (yourself) and Player Lookup (anyone, including side-by-side comparison)
// so the two never drift into showing different things for the same data.
//
// Scope is "By Season" (a specific year + season the player actually has
// team history in) or "Career (All-Time)". Practice games have no season
// concept at all, so they're included under Career but excluded whenever a
// specific season is selected -- called out inline rather than silently
// dropped.
function PlayerStatsProfile({ playerNum, currentTeamId = null, playCategory = "all", defaultCareer = false, hideNameHeader = false, includedSources = null, practiceGames = [], practiceGamesLoading = false, practiceGamesError = "", practiceProfile = null }) {
  const navigate = useNavigate();
  const [nameInfo, setNameInfo] = useState(null);
  const [currentRating, setCurrentRating] = useState(null);
  const [teamHistory, setTeamHistory] = useState(undefined); // undefined = loading
  const [ratingHistory, setRatingHistory] = useState([]);
  const [rawEvents, setRawEvents] = useState(undefined); // undefined = loading, null = none tracked
  const [rawEventsError, setRawEventsError] = useState("");
  const [coreProfileLoading, setCoreProfileLoading] = useState(true);
  const [loadedPlayerNum, setLoadedPlayerNum] = useState(null);

  const [scopeMode, setScopeMode] = useState(defaultCareer ? "career" : "season"); // "career" | "season"
  const [selectedYear, setSelectedYear] = useState(null);
  const [selectedSeasonId, setSelectedSeasonId] = useState(null);

  const [seasonRecord, setSeasonRecord] = useState(undefined);
  const [mvpRankRow, setMvpRankRow] = useState(undefined); // undefined = loading/n-a, null = no data for this scope
  const [playoffElig, setPlayoffElig] = useState(undefined); // undefined = loading/n-a, null = nothing imported for this scope
  const [gameTypeFilter, setGameTypeFilter] = useState(null);
  const [practiceGameTypeFilter, setPracticeGameTypeFilter] = useState(() => PRACTICE_GAME_TYPE_FILTERS.map(option => option.key));
  const [playTypeFilter, setPlayTypeFilter] = useState("all");
  const [headToHead, setHeadToHead] = useState([]);
  const [matchHistory, setMatchHistory] = useState(undefined);
  const [tournamentHistory, setTournamentHistory] = useState(undefined);
  const [tournamentHistoryError, setTournamentHistoryError] = useState("");
  const [expandedHistoryKey, setExpandedHistoryKey] = useState(null);

  useEffect(() => {
    let cancelled = false;
    if (!playerNum) {
      setCoreProfileLoading(true);
      setTeamHistory([]);
      setRawEvents(undefined);
      setRawEventsError("");
      setNameInfo({
        name: [practiceProfile?.first_name, practiceProfile?.last_name].filter(Boolean).join(" ") || practiceProfile?.username || "Practice Player",
        nickname: "",
      });
      setCurrentRating(null);
      setRatingHistory([]);
      db.listMyShotEvents(null, practiceProfile?.id).then(events => {
        if (cancelled) return;
        setRawEvents(events.length ? events : null);
      }).catch(error => {
        if (cancelled) return;
        setRawEvents(null);
        setRawEventsError(error?.message || "Unable to load tracked shots.");
      }).finally(() => {
        if (!cancelled) {
          setLoadedPlayerNum(null);
          setCoreProfileLoading(false);
        }
      });
      return () => { cancelled = true; };
    }

    setCoreProfileLoading(true);
    setTeamHistory(undefined);
    setRawEvents(undefined);
    setRawEventsError("");
    setSeasonRecord(undefined);
    setMvpRankRow(undefined);
    setPlayoffElig(undefined);
    setHeadToHead(undefined);

    Promise.all([
      db.getPlayerNameMap([playerNum]),
      db.getPlayerRating(playerNum),
      db.listRosterHistory(playerNum),
      db.listMyShotEvents(playerNum, practiceProfile?.id).then(events => ({ events })).catch(error => ({ error })),
      db.listPlayerTeamHistory(playerNum),
    ]).then(([nameMap, rating, ratings, eventsResult, history]) => {
      if (cancelled) return;
      setNameInfo(nameMap[playerNum] ?? { name: playerNum, nickname: "" });
      setCurrentRating(rating);
      setRatingHistory(ratings ?? []);
      if (eventsResult.error) {
        setRawEvents(null);
        setRawEventsError(eventsResult.error.message || "Unable to load tracked shots.");
      } else {
        const events = eventsResult.events ?? [];
        setRawEvents(events.length ? events : null);
        setRawEventsError("");
      }
      setTeamHistory(history ?? []);
      const current = (history ?? []).find(t => t.teamId === currentTeamId) ?? (history ?? [])[0];
      if (current) {
        setScopeMode("season");
        setSelectedYear(current.seasonYear);
        setSelectedSeasonId(current.seasonId);
      } else {
        setScopeMode("career");
      }
    }).catch(() => {
      if (cancelled) return;
      setNameInfo({ name: playerNum, nickname: "" });
      setCurrentRating(null);
      setRatingHistory([]);
      setRawEvents(null);
      setRawEventsError("Unable to load your player statistics.");
      setTeamHistory([]);
      setScopeMode("career");
    }).finally(() => {
      if (!cancelled) {
        setLoadedPlayerNum(playerNum);
        setCoreProfileLoading(false);
      }
    });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNum, practiceProfile?.id]);

  const years = [...new Set((teamHistory ?? []).map(t => t.seasonYear).filter(Boolean))].sort((a, b) => b - a);
  const seasonOptionsForYear = (year) => {
    const rows = (teamHistory ?? []).filter(t => t.seasonYear === year);
    const bySeasonId = new Map();
    for (const r of rows) {
      if (!bySeasonId.has(r.seasonId)) bySeasonId.set(r.seasonId, { seasonId: r.seasonId, label: seasonLabelFor(r), divisionIds: [] });
      bySeasonId.get(r.seasonId).divisionIds.push(r.divisionId);
    }
    return [...bySeasonId.values()];
  };

  const selectedSources = includedSources ?? (playCategory === "practice" ? ["practice"] : playCategory === "league" ? ["league"] : playCategory === "tournaments" ? ["tournaments"] : ["league", "practice"]);
  const includeLeague = selectedSources.includes("league");
  const includePractice = selectedSources.includes("practice");
  const includeTournaments = selectedSources.includes("tournaments");

  useEffect(() => {
    let cancelled = false;
    if (!includeTournaments || !playerNum) {
      setTournamentHistory([]);
      setTournamentHistoryError("");
      return () => { cancelled = true; };
    }
    setTournamentHistory(undefined);
    setTournamentHistoryError("");
    db.listPlayerTournamentHistory(playerNum).then(rows => {
      if (!cancelled) setTournamentHistory(rows ?? []);
    }).catch(error => {
      if (!cancelled) {
        setTournamentHistory([]);
        setTournamentHistoryError(error?.message || "Unable to load tournament history.");
      }
    });
    return () => { cancelled = true; };
  }, [playerNum, includeTournaments]);


  // My Stats All Play and Practice are career-wide. The season scope only
  // applies to League; Player Lookup keeps its existing season/career control.
  const showScope = includeLeague || includePractice || !defaultCareer;
  const effectiveScopeMode = defaultCareer && !includeLeague ? "career" : scopeMode;
  const activeDivisionIds = effectiveScopeMode === "career"
    ? [...new Set((teamHistory ?? []).map(t => t.divisionId).filter(Boolean))]
    : (seasonOptionsForYear(selectedYear).find(s => s.seasonId === selectedSeasonId)?.divisionIds ?? []);

  useEffect(() => {
    let cancelled = false;
    if (teamHistory === undefined) return () => { cancelled = true; };
    if (!includeLeague || !playerNum) {
      setMatchHistory([]);
      return () => { cancelled = true; };
    }
    // Keep the previous history visible while the new scope is loading; do not blank the render tree during a source toggle.
    db.listPlayerMatchHistory(playerNum, activeDivisionIds)
      .then(rows => { if (!cancelled) setMatchHistory(rows ?? []); })
      .catch(() => { if (!cancelled) setMatchHistory([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNum, teamHistory, effectiveScopeMode, selectedSeasonId, includeLeague]);

  useEffect(() => {
    let cancelled = false;
    if (teamHistory === undefined) return () => { cancelled = true; };
    if (!includeLeague || !playerNum) {
      setSeasonRecord(null);
      return () => { cancelled = true; };
    }
    db.getStatsForDivisions(playerNum, activeDivisionIds)
      .then(row => { if (!cancelled) setSeasonRecord(row); })
      .catch(() => { if (!cancelled) setSeasonRecord(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNum, scopeMode, selectedSeasonId, teamHistory, includeLeague]);

  // MVP rank and playoff eligibility are both scoped to a single division's
  // real standings/report -- meaningless across a career spanning multiple
  // divisions, so both stay null outside "by season" with exactly one
  // division in scope (the normal case; a mid-season team change would be
  // the rare exception, and this just omits the card rather than guessing).
  const singleScopedDivisionId = effectiveScopeMode === "season" && activeDivisionIds.length === 1 ? activeDivisionIds[0] : null;

  useEffect(() => {
    let cancelled = false;
    if (teamHistory === undefined) return () => { cancelled = true; };
    if (!playerNum || !singleScopedDivisionId) {
      setMvpRankRow(null);
      return () => { cancelled = true; };
    }
    setMvpRankRow(undefined);
    db.getPlayerMvpRankRow(playerNum, singleScopedDivisionId)
      .then(row => { if (!cancelled) setMvpRankRow(row ?? null); })
      .catch(() => { if (!cancelled) setMvpRankRow(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNum, singleScopedDivisionId, teamHistory]);

  useEffect(() => {
    let cancelled = false;
    if (teamHistory === undefined) return () => { cancelled = true; };
    if (!playerNum || !singleScopedDivisionId) {
      setPlayoffElig(null);
      return () => { cancelled = true; };
    }
    setPlayoffElig(undefined);
    db.getPlayerPlayoffEligibility(playerNum, singleScopedDivisionId)
      .then(row => { if (!cancelled) setPlayoffElig(row ?? null); })
      .catch(() => { if (!cancelled) setPlayoffElig(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNum, singleScopedDivisionId, teamHistory]);

  const scopedSeasonRow = singleScopedDivisionId ? (teamHistory ?? []).find(t => t.divisionId === singleScopedDivisionId) : null;
  const scopedSeasonLabel = scopedSeasonRow ? `Div ${scopedSeasonRow.divisionNum} · ${seasonLabelFor(scopedSeasonRow)} ${scopedSeasonRow.seasonYear}` : "";

  const scopedPracticeGames = filterPracticeGamesByType(practiceGames, practiceGameTypeFilter);
  const scopedEvents = rawEvents
    ? (effectiveScopeMode === "career"
        ? rawEvents
        : rawEvents.filter(e => matchesPlayType(e, "practice") || activeDivisionIds.includes(e.division_id)))
    : [];
  const sourceEvents = scopedEvents.filter(e =>
    (matchesPlayType(e, "league") && includeLeague) ||
    (matchesPlayType(e, "practice") && includePractice)
  );
  const filteredEvents = sourceEvents.filter(e =>
    (!gameTypeFilter || e.game_type === gameTypeFilter) &&
    matchesPracticeGameType(e, practiceGameTypeFilter) &&
    (playCategory === "all" ? matchesPlayType(e, playTypeFilter) : true)
  );
  // Shot-event rows can contain legacy/mixed data. A malformed row must not be able to
  // tear down the entire My Stats page when a source filter changes the event set.
  let shotStats = null;
  let shotStatsError = "";
  if (rawEvents) {
    try {
      shotStats = db.computeShotStats(Array.isArray(filteredEvents) ? filteredEvents : []);
    } catch (error) {
      console.error("My Stats shot-stat aggregation failed", error);
      shotStatsError = error?.message || "Unable to calculate tracked-shot statistics.";
    }
  }

  useEffect(() => {
    let cancelled = false;
    if (rawEvents === undefined) return () => { cancelled = true; };
    if (!rawEvents) {
      setHeadToHead([]);
      return () => { cancelled = true; };
    }
    // Keep the last completed result visible while this filter's calculation
    // runs. A stale request must never replace the result for newer filters.
    db.computeHeadToHead(filteredEvents)
      .then(rows => { if (!cancelled) setHeadToHead(rows ?? []); })
      .catch(() => { if (!cancelled) setHeadToHead([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawEvents, gameTypeFilter, practiceGameTypeFilter, playTypeFilter, effectiveScopeMode, selectedSeasonId, playCategory, includeLeague, includePractice]);

  const leagueWins = seasonRecord?.wins ?? 0;
  const leagueLosses = seasonRecord?.losses ?? 0;
  const leagueSets = seasonRecord?.sets ?? 0;
  const practiceWins = scopedPracticeGames.filter(g => g.winner === "me").length;
  const practiceLosses = scopedPracticeGames.filter(g => g.winner === "opponent").length;
  const practiceGameWins = scopedPracticeGames.reduce((total, game) => total + Number(game.game_wins ?? 0), 0);
  const practiceGameLosses = scopedPracticeGames.reduce((total, game) => total + Number(game.game_losses ?? 0), 0);
  const leagueWinPct = leagueWins + leagueLosses ? Math.round((leagueWins / (leagueWins + leagueLosses)) * 100) : null;
  const practiceSetWinPct = practiceWins + practiceLosses ? Math.round((practiceWins / (practiceWins + practiceLosses)) * 100) : null;
  const practiceGameWinPct = practiceGameWins + practiceGameLosses ? Math.round((practiceGameWins / (practiceGameWins + practiceGameLosses)) * 100) : null;
  const statBoxes = includeLeague && includePractice ? [
    { label: "League Sets W/L", value: leagueWins + "–" + leagueLosses },
    { label: "Practice Sets W/L", value: practiceWins + "–" + practiceLosses },
    { label: "Practice Games W/L", value: practiceGameWins + "–" + practiceGameLosses },
    { label: "League Set Win %", value: leagueWinPct != null ? leagueWinPct + "%" : "—" },
    { label: "Practice Set Win %", value: practiceSetWinPct != null ? practiceSetWinPct + "%" : "—" },
    { label: "Practice Game Win %", value: practiceGameWinPct != null ? practiceGameWinPct + "%" : "—" },
  ] : includeLeague ? [
    { label: "Sets Played", value: leagueSets },
    { label: "Wins", value: leagueWins },
    { label: "Losses", value: leagueLosses },
    { label: "Win %", value: leagueSets ? Math.round((leagueWins / leagueSets) * 100) + "%" : "—" },
    { label: "Points Scored", value: seasonRecord?.pointsScored ?? "—" },
    { label: "MVP Ranking Pts", value: seasonRecord?.mvpRanking ?? "—" },
  ] : includePractice ? [
    { label: "Sets", value: practiceWins + "–" + practiceLosses },
    { label: "Games", value: practiceGameWins + "–" + practiceGameLosses },
    { label: "Game Win %", value: practiceGameWins + practiceGameLosses ? Math.round((practiceGameWins / (practiceGameWins + practiceGameLosses)) * 100) + "%" : "—" },
  ] : [];

  const exportAll = () => {
    const safeHeadToHead = Array.isArray(headToHead) ? headToHead : [];
    const nameMap = { [playerNum]: nameInfo ?? { name: playerNum }, ...Object.fromEntries(safeHeadToHead.filter(h => h.opponentNum).map(h => [h.opponentNum, { name: h.name }])) };
    db.downloadCSV(`${nameInfo?.name ?? playerNum}-advanced-stats.csv`, db.shotEventsToCSV(filteredEvents, nameMap));
  };

  // Filter-dependent requests must not unmount the entire stats profile.
  // Only the core player data is allowed to block the page.
  if (loadedPlayerNum !== playerNum || coreProfileLoading || teamHistory === undefined || rawEvents === undefined) return <Loader />;

  return (
    <>
      {!hideNameHeader && <div className="card">
        <div style={{fontSize:16,fontWeight:700,color:"#E0E0E0"}}>
          {nameInfo?.name ?? playerNum}{nameInfo?.nickname ? <span style={{color:"#6A6A6A",fontWeight:500}}> "{nameInfo.nickname}"</span> : ""}
        </div>
        {currentRating != null && <div style={{fontSize:11,color:"#9A9A9A",marginTop:2}}>Current Rating: {currentRating}</div>}
      </div>}

      {showScope && <div className="card">
        <div className="card__title">Scope</div>
        {(!defaultCareer || includeLeague) && (
          <div className="seg-control" style={{marginBottom:8}}>
            <button className={`seg-btn ${scopeMode==="season"?"seg-btn--active":""}`} onClick={()=>setScopeMode("season")}>By Season</button>
            <button className={`seg-btn ${scopeMode==="career"?"seg-btn--active":""}`} onClick={()=>setScopeMode("career")}>Career (All-Time)</button>
          </div>
        )}
        {includedSources?.includes("practice") && includePractice && (
          <div style={{marginTop:10}}>
            <div style={{fontSize:10,fontWeight:800,letterSpacing:".05em",textTransform:"uppercase",color:"#8A8A8A",marginBottom:6}}>Practice Game Type</div>
            <PracticeGameTypeFilter value={practiceGameTypeFilter} onChange={setPracticeGameTypeFilter} />
          </div>
        )}
        {includeLeague && scopeMode === "season" && (
          years.length === 0 ? <div className="dash-empty">No season history on file.</div> : (
            <div style={{display:"flex",gap:8}}>
              <select className="input input--select" style={{flex:1}} value={selectedYear ?? ""} onChange={e => {
                const y = Number(e.target.value); setSelectedYear(y);
                setSelectedSeasonId(seasonOptionsForYear(y)[0]?.seasonId ?? null);
              }}>
                {years.map(y => <option key={y} value={y}>{y}</option>)}
              </select>
              <select className="input input--select" style={{flex:1}} value={selectedSeasonId ?? ""} onChange={e => setSelectedSeasonId(e.target.value)}>
                {seasonOptionsForYear(selectedYear).map(s => <option key={s.seasonId} value={s.seasonId}>{s.label}</option>)}
              </select>
            </div>
          )
        )}
      </div>}

      {includeLeague && seasonRecord === undefined && <Loader />}
      {(includeLeague || includePractice) && (
        <div className="card">
          <div className="card__title">{includeLeague && includePractice ? "Record Summary" : includePractice ? "Practice Record" : effectiveScopeMode === "career" ? "Career Record" : "Season Record"}</div>
          {(!includeLeague && practiceGamesLoading) ? <Loader /> : practiceGamesError && includePractice ? <div className="error-msg">Unable to load practice stats: {practiceGamesError}</div> : statBoxes.every(box => box.value === 0 || box.value === "—") ? <div className="dash-empty">No completed results are recorded for the selected play.</div>
            : (
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginTop:6}}>
                {statBoxes.map(b => (
                  <div key={b.label} style={{textAlign:"center",background:"#141414",border:"1px solid #2A2A2A",borderRadius:10,padding:"12px 6px"}}>
                    <div style={{fontFamily:"'JetBrains Mono',monospace",fontSize:18,fontWeight:700,color:"#5FCF9E"}}>{b.value}</div>
                    <div style={{fontSize:9.5,color:"#8A8A8A",marginTop:3,textTransform:"uppercase",letterSpacing:"0.03em"}}>{b.label}</div>
                  </div>
                ))}
              </div>
            )}
          {mvpRankRow && (
            <div style={{marginTop:10,textAlign:"center",fontSize:12,fontWeight:700,color:"#5FCF9E",background:"#141414",border:"1px solid #2A2A2A",borderRadius:10,padding:"8px 6px"}}>
              #{mvpRankRow.rank} of {mvpRankRow.totalPlayers} in MVP ranking{scopedSeasonLabel ? ` — ${scopedSeasonLabel}` : ""}
            </div>
          )}
        </div>
      )}

      {playoffElig && (
        <div className="card">
          <div className="card__title">Playoff Eligibility</div>
          <div style={{fontSize:13,fontWeight:700,color: playoffElig.elig_code==="E" ? "#5FCF9E" : "#F59E0B"}}>
            {db.ELIGIBILITY_REASONS[playoffElig.elig_code] ?? playoffElig.elig_code}
          </div>
          {(scopedSeasonLabel || playoffElig.label) && (
            <div style={{fontSize:10.5,color:"#6A6A6A",marginTop:2}}>
              {scopedSeasonLabel}{scopedSeasonLabel && playoffElig.label ? " — " : ""}{playoffElig.label ? `as of ${playoffElig.label}` : ""}
            </div>
          )}
        </div>
      )}

      {(includeLeague || includePractice) && (
        <div className="card">
          <div className="card__title">History</div>
          <div style={{fontSize:10.5,color:"#777",marginBottom:8}}>League and practice results are shown together based on your selected play filters. Select any result to view its saved scoresheet.</div>
          {(() => {
            const leagueRows = includeLeague ? (matchHistory ?? []).map(m => ({ ...m, _source: "league", _sortDate: m.confirmed_at || m.created_at })) : [];
            const practiceRows = includePractice ? scopedPracticeGames.map(g => ({ ...g, _source: "practice", _sortDate: g.completed_at || g.played_at })) : [];
            const rows = [...leagueRows, ...practiceRows].sort((a,b) => new Date(b._sortDate || 0) - new Date(a._sortDate || 0));
            if (rows.length === 0) return <div className="dash-empty">No completed results are recorded for the selected play.</div>;
            return <div className="list" style={{marginTop:6}}>
              {rows.map(row => {
                if (row._source === "league") {
                  const displayRow = toPlayerMatchPerspective(row);
                  const key = "league:" + row.id;
                  const expanded = expandedHistoryKey === key;
                  return (
                    <div key={key} className="my-stats-history-item">
                      <button type="button" className="list-row" style={{width:"100%",background:"none",border:"none",textAlign:"left",cursor:"pointer"}} aria-expanded={expanded} onClick={() => setExpandedHistoryKey(current => current === key ? null : key)}>
                        <div className="list-row__body">
                          <div style={{display:"flex",flexDirection:"column",gap:2,flex:1,minWidth:0}}>
                            <span className="list-row__name"><span style={{fontSize:9.5,fontWeight:800,color:"#8A8A8A",textTransform:"uppercase",marginRight:6}}>League</span>vs {displayRow.opponentTeamName}</span>
                            <span className="list-row__sub">{displayRow.week_num ? "Week " + displayRow.week_num + " · " : ""}{displayRow.week_date || new Date(displayRow.confirmed_at || displayRow.created_at).toLocaleDateString()} · {displayRow.playerSetsWon}–{displayRow.playerSetsLost} sets</span>
                          </div>
                          <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:3}}>
                            {(displayRow.team_home_total != null || displayRow.team_away_total != null) && <span className="player-rating-badge">{displayRow.team_home_total ?? 0}–{displayRow.team_away_total ?? 0}</span>}
                            <ChevronRight size={14} color="#6A6A6A" style={{transform:expanded ? "rotate(90deg)" : "none"}} />
                          </div>
                        </div>
                      </button>
                      {expanded && <div className="card" style={{padding:0,margin:"0 8px 8px"}}><Scoresheet match={displayRow} onClose={() => setExpandedHistoryKey(null)} closeLabel="" /></div>}
                    </div>
                  );
                }
                const key = "practice:" + row.id;
                const expanded = expandedHistoryKey === key;
                return (
                  <div key={key} className="my-stats-history-item">
                    <button type="button" className="list-row" style={{width:"100%",background:"none",border:"none",textAlign:"left",cursor:"pointer"}} aria-expanded={expanded} onClick={() => setExpandedHistoryKey(current => current === key ? null : key)}>
                      <div className="list-row__body">
                        <div style={{display:"flex",flexDirection:"column",gap:2,flex:1,minWidth:0}}>
                          <span className="list-row__name"><span style={{fontSize:9.5,fontWeight:800,color:"#8A8A8A",textTransform:"uppercase",marginRight:6}}>Practice</span>vs {row.opponent_name}</span>
                          <span className="list-row__sub">{({"8ball":"8-Ball","9ball":"9-Ball","10ball":"10-Ball",ultimate:"Ultimate Pool"})[row.game_type] ?? row.game_type ?? "Practice"}{row.scoring_method ? " · " + ({"race_to_points":"Race to Points","race_to_games":"Race to Games","best_of_games":"Best of X Games"})[row.scoring_method] : ""} · {row.my_score}–{row.opponent_score}{row.practice_type !== "skills_drills" ? ` · Games ${row.game_wins ?? 0}–${row.game_losses ?? 0}` : ""} · {new Date(row.completed_at || row.played_at).toLocaleDateString()}</span>
                        </div>
                        <div style={{display:"flex",alignItems:"center",gap:6}}>
                          <span style={{fontSize:11,fontWeight:800,color:row.winner === "me" ? "#5FCF9E" : "#F87171"}}>{row.winner === "me" ? "W" : row.winner === "opponent" ? "L" : "—"}</span>
                          <ChevronRight size={14} color="#6A6A6A" style={{transform:expanded ? "rotate(90deg)" : "none"}} />
                        </div>
                      </div>
                    </button>
                    {expanded && <div className="card" style={{padding:0,margin:"0 8px 8px"}}><Scoresheet practiceGame={row} profile={practiceProfile} onClose={() => setExpandedHistoryKey(null)} closeLabel="" /></div>}
                  </div>
                );
              })}
            </div>;
          })()}
        </div>
      )}
      {(includeLeague || includePractice) && (
        <div className="card">
          <div className="card__title">Match Head-to-Head</div>
          <div style={{fontSize:10.5,color:"#777",marginBottom:8}}>Your actual completed league sets and practice games against each opponent, based on the play sources selected above.</div>
          {(() => {
            const groups = {};
            if (includeLeague) {
              for (const match of matchHistory ?? []) {
                for (const set of match.playerSets ?? []) {
                  const opponent = set.playerHome?.num === playerNum ? set.playerAway : set.playerHome;
                  if (!opponent?.num) continue;
                  const name = String(opponent.name ?? opponent.num ?? "").trim() || String(opponent.num ?? "Unknown");
                  const key = `player:${opponent.num}`;
                  const row = groups[key] ??= { key, name, wins: 0, losses: 0, leagueSets: 0, practiceGames: 0 };
                  if (set.winnerSlot === match.playerSide) row.wins++;
                  else if (set.winnerSlot) row.losses++;
                  row.leagueSets++;
                }
              }
            }
            if (includePractice) {
              for (const game of practiceGames ?? []) {
                const name = String(game.opponent_name ?? "").trim();
                if (game.practice_type === "skills_drills" || !name) continue;
                const key = game.opponent_player_num
                  ? `player:${game.opponent_player_num}`
                  : game.opponent_profile_id
                    ? `profile:${game.opponent_profile_id}`
                    : `name:${name.toLocaleLowerCase()}`;
                const row = groups[key] ??= { key, name, wins: 0, losses: 0, leagueSets: 0, practiceGames: 0 };
                if (game.winner === "me") row.wins++;
                else if (game.winner === "opponent") row.losses++;
                row.practiceGames++;
              }
            }
            const rows = Object.values(groups).sort((a,b) => ((b.leagueSets + b.practiceGames) - (a.leagueSets + a.practiceGames)) || a.name.localeCompare(b.name));
            if (rows.length === 0) return <div className="dash-empty">No completed head-to-head results are available for the selected play.</div>;
            return <div className="list" style={{marginTop:6}}>
              {rows.map(row => (
                <div key={row.key} className="list-row">
                  <div className="list-row__body">
                    <div style={{display:"flex",flexDirection:"column",gap:2,flex:1,minWidth:0}}>
                      <span className="list-row__name">{row.name}</span>
                      <span className="list-row__sub">{row.leagueSets ? `${row.leagueSets} league ${row.leagueSets === 1 ? "set" : "sets"}` : ""}{row.leagueSets && row.practiceGames ? " · " : ""}{row.practiceGames ? `${row.practiceGames} practice ${row.practiceGames === 1 ? "game" : "games"}` : ""} · {row.wins} wins · {row.losses} losses · {row.wins + row.losses ? Math.round((row.wins / (row.wins + row.losses)) * 100) : 0}%</span>
                    </div>
                    <span style={{fontSize:11,fontWeight:800}}>{row.wins}–{row.losses}</span>
                  </div>
                </div>
              ))}
            </div>;
          })()}
        </div>
      )}
      {includeLeague && teamHistory.length > 0 && (
        <div className="card">
          <div className="card__title">Team History</div>
          <div className="list" style={{marginTop:6}}>
            {teamHistory.map(t => (
              <button key={t.teamId} className="list-row" style={{width:"100%",background:"none",border:"none",textAlign:"left",cursor:"pointer"}}
                onClick={() => navigate(`/team-lookup?team=${t.teamId}`)}>
                <div className="list-row__body">
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                    <span className="list-row__name">{t.teamName}</span>
                    <span className="list-row__sub">Div {t.divisionNum}{t.divisionName ? ` · ${t.divisionName}` : ""} — {seasonLabelFor(t)} {t.seasonYear}{t.isActive ? " · Active" : ""}</span>
                  </div>
                  <ChevronRight size={14} color="#6A6A6A" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {includeTournaments && (
        <div className="card">
          <div className="card__title">Tournament Participation</div>
          <div style={{fontSize:10.5,color:"#777",marginBottom:8}}>
            Team results are shown as team results, not individual match statistics. Participation is based on the IBA roster recorded for that event.
          </div>
          {tournamentHistory === undefined ? <Loader /> : tournamentHistoryError
            ? <div className="error-msg">{tournamentHistoryError}</div>
            : tournamentHistory.length === 0
              ? <div className="dash-empty">No linked IBA tournament participation has been imported for this player yet.</div>
              : <div className="list" style={{marginTop:6}}>
                  {tournamentHistory.map(row => {
                    const entry = row.entry;
                    const event = row.event;
                    const teamEntry = entry.entry_type === "Team";
                    return (
                      <div key={row.id} className="list-row">
                        <div className="list-row__body">
                          <div style={{display:"flex",flexDirection:"column",gap:3,flex:1,minWidth:0}}>
                            <span className="list-row__name">{event.event_name}</span>
                            <span className="list-row__sub">
                              {event.event_type || entry.entry_type}{event.event_format && event.event_format !== "Other" ? ` · ${event.event_format}` : ""}
                              {entry.display_name ? ` · ${entry.display_name}` : ""}
                            </span>
                            <span className="list-row__sub">
                              {entry.placement ? `Finish: ${entry.placement}` : "Placement not published"}
                              {teamEntry && (entry.wins != null || entry.losses != null)
                                ? ` · Team record: ${entry.wins ?? "—"}–${entry.losses ?? "—"}`
                                : ""}
                              {teamEntry && entry.forfeits ? ` · ${entry.forfeits} forfeits` : ""}
                            </span>
                            {entry.league_team_id && (
                              <Link to={`/team-lookup?team=${entry.league_team_id}`} className="list-row__sub" style={{color:"#5FCF9E",textDecoration:"none"}}>
                                View linked league team
                              </Link>
                            )}
                            {event.event_url && (
                              <a href={event.event_url} target="_blank" rel="noreferrer" className="list-row__sub" style={{color:"#8A8A8A",textDecoration:"none"}}>
                                IBA event details
                              </a>
                            )}
                          </div>
                          <span className="player-rating-badge">{teamEntry ? "Team" : entry.entry_type}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>}
        </div>
      )}

      {includeLeague && ratingHistory.length > 0 && (
        <div className="card">
          <div className="card__title">Rating History</div>
          <div className="list" style={{marginTop:6}}>
            {ratingHistory.map((h, i) => (
              <div key={i} className="list-row">
                <div className="list-row__body">
                  <span className="list-row__name" style={{flex:1}}>{h.label}</span>
                  <span className="player-rating-badge">{h.rating ?? "—"}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {rawEvents === undefined && <Loader />}
      {rawEventsError && (
        <div className="card">
          <div className="card__title">Advanced Stats</div>
          <div className="error-msg">Unable to load tracked shots: {rawEventsError}</div>
        </div>
      )}
      {rawEvents && (
        <>
          <div className="card">
            <div className="card__title">Track a Rack — Individual Stats</div>
            <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:4}}>
              <FilterChips options={PLAY_TYPE_FILTERS} value={playTypeFilter} onChange={setPlayTypeFilter} />
              <FilterChips options={GAME_TYPE_FILTERS} value={gameTypeFilter} onChange={setGameTypeFilter} />
            </div>
            
            {shotStatsError
              ? <div className="error-msg" style={{marginTop:8}}>Unable to calculate tracked-shot statistics for this selection. Saved data is unchanged.</div>
              : filteredEvents.length === 0
                ? <div className="dash-empty" style={{marginTop:8}}>No tracked shots match this filter.</div>
                : <>
                  <ShotStatsBlock stats={shotStats} />
                  <div style={{marginTop:14}}>
                    <div style={{fontSize:10,fontWeight:800,color:"#8A8A8A",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:6}}>Recent Tracked Shots</div>
                    <div className="list">
                      {filteredEvents.slice(0,25).map((event,index) => {
                        const balls=event.pocketed_balls ?? [];
                        const category=({shot:"Shot",break:"Break",safety:"Safety",runout:"Runout",break_and_run:"Break & Run"})[event.category] ?? event.category;
                        const details=[event.shot_intent?.replaceAll("_"," "),event.execution_type?.replaceAll("_"," "),event.distance,event.cut_direction ? `${event.cut_direction} cut` : "",event.foul_subtype?.replaceAll("_"," ")].filter(Boolean);
                        return <div key={event.id ?? `${event.created_at}-${index}`} className="list-row" style={{alignItems:"flex-start"}}>
                          <div className="list-row__body" style={{alignItems:"flex-start"}}>
                            <div style={{display:"flex",flexDirection:"column",gap:3,flex:1,minWidth:0}}>
                              <span className="list-row__name">{category}{event.outcome ? ` · ${event.outcome.replaceAll("_"," ")}` : ""}</span>
                              <span className="list-row__sub">{event.created_at ? new Date(event.created_at).toLocaleString() : "Date unavailable"}{details.length ? ` · ${details.join(" · ")}` : ""}</span>
                              {balls.length > 0 && <span className="list-row__sub">Pocketed: {balls.map(ball => ball.ball_number).join(", ")}{balls.some(ball => ball.is_winning_ball) ? " · Winning ball confirmed" : ""}</span>}
                              {!balls.length && event.balls_pocketed_total != null && <span className="list-row__sub">Balls pocketed: {event.balls_pocketed_total}{event.winning_ball_pocketed ? " · Winning ball confirmed" : ""}</span>}
                            </div>
                            <span style={{fontSize:10,color:event.is_foul ? "#F59E0B" : "#777"}}>{event.is_foul ? "Foul" : event.turn_result?.replaceAll("_"," ") ?? ""}</span>
                          </div>
                        </div>;
                      })}
                    </div>
                    {filteredEvents.length > 25 && <div style={{fontSize:10,color:"#777",marginTop:6}}>Showing the 25 most recent events of {filteredEvents.length}. Export CSV for the full filtered event list.</div>}
                  </div>
                  <div style={{display:"flex",gap:8,marginTop:10}} className="no-print">
                    <button className="btn-sm" onClick={() => window.print()}>Print / Save as PDF</button>
                    <button className="btn-sm" onClick={exportAll}>Export CSV</button>
                  </div>
                </>}
          </div>

      </>
      )}
    </>
  );
}

function MyStatsPage({ profile }) {
  const primaryTeamId = getActiveTeamIds(profile)[0] ?? null;
  const [includedSources, setIncludedSources] = useState(["league", "practice", "tournaments"]);
  const toggleSource = source => setIncludedSources(current =>
    current.includes(source)
      ? current.filter(item => item !== source)
      : [...current, source]
  );
  const includeLeague = includedSources.includes("league");
  const includePractice = includedSources.includes("practice");
  const includeTournaments = includedSources.includes("tournaments");
  const [playerHeading, setPlayerHeading] = useState(null);
  const [practiceGames, setPracticeGames] = useState(undefined);
  const [practiceGamesError, setPracticeGamesError] = useState("");


  useEffect(() => {
    let cancelled = false;
    if (!profile?.player_num) { setPlayerHeading(null); return () => { cancelled = true; }; }
    setPlayerHeading({ name: profile.player_num, nickname: "", rating: null });
    Promise.all([
      db.getPlayerNameMap([profile.player_num]),
      db.getPlayerRating(profile.player_num),
    ]).then(([nameMap, rating]) => {
      if (cancelled) return;
      const info = nameMap[profile.player_num] ?? { name: profile.player_num, nickname: "" };
      setPlayerHeading({ ...info, rating });
    }).catch(() => {
      if (!cancelled) setPlayerHeading({ name: profile.player_num, nickname: "", rating: null });
    });
    return () => { cancelled = true; };
  }, [profile?.player_num]);

  useEffect(() => {
    if (!profile?.id) { setPracticeGames([]); setPracticeGamesError(""); return; }
    setPracticeGames(undefined);
    setPracticeGamesError("");
    db.listMyPracticeGames(profile.id).then(setPracticeGames).catch(error => {
      setPracticeGames([]);
      setPracticeGamesError(error?.message || "Unable to load your practice sessions.");
    });
  }, [profile?.id]);

  const completedPractice = practiceGames ?? [];
  const practiceWins = completedPractice.filter(g => g.winner === "me").length;
  const practiceLosses = completedPractice.filter(g => g.winner === "opponent").length;
  const practiceDecided = practiceWins + practiceLosses;
  const practiceWinPct = practiceDecided ? Math.round((practiceWins / practiceDecided) * 100) : null;
  



  return (
    <>
      <PageHeader title="My Stats" />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Include in My Stats</div>
          <div style={{fontSize:11.5,color:"#8A8A8A",marginBottom:10}}>Choose which types of play are included throughout this page. The same selection drives your record, history, Track a Rack stats, and Match Head-to-Head.</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:8,alignItems:"stretch"}}>
            <button
              type="button"
              className={includeLeague ? "btn-primary" : "btn-secondary"}
              aria-pressed={includeLeague}
              onClick={() => toggleSource("league")}
              style={{minHeight:58,height:58,display:"flex",flexDirection:"column",justifyContent:"center",alignItems:"flex-start",textAlign:"left",padding:"8px 12px",overflow:"hidden"}}
            >
              <span style={{display:"block",fontWeight:800,fontSize:12,lineHeight:"16px"}}>League</span>
              <span style={{display:"block",fontSize:10,opacity:.78,fontWeight:500,marginTop:3,lineHeight:"12px",whiteSpace:"nowrap"}}>IBA league matches</span>
            </button>
            <button
              type="button"
              className={includePractice ? "btn-primary" : "btn-secondary"}
              aria-pressed={includePractice}
              onClick={() => toggleSource("practice")}
              style={{minHeight:58,height:58,display:"flex",flexDirection:"column",justifyContent:"center",alignItems:"flex-start",textAlign:"left",padding:"8px 12px",overflow:"hidden"}}
            >
              <span style={{display:"block",fontWeight:800,fontSize:12,lineHeight:"16px"}}>Practice</span>
              <span style={{display:"block",fontSize:10,opacity:.78,fontWeight:500,marginTop:3,lineHeight:"12px",whiteSpace:"nowrap"}}>Practice games and drills</span>
            </button>
            <button
              type="button"
              className={includeTournaments ? "btn-primary" : "btn-secondary"}
              aria-pressed={includeTournaments}
              onClick={() => toggleSource("tournaments")}
              style={{minHeight:58,height:58,display:"flex",flexDirection:"column",justifyContent:"center",alignItems:"flex-start",textAlign:"left",padding:"8px 12px",overflow:"hidden"}}
            >
              <span style={{display:"block",fontWeight:800,fontSize:12,lineHeight:"16px"}}>Tournaments</span>
              <span style={{display:"block",fontSize:10,opacity:.78,fontWeight:500,marginTop:3,lineHeight:"12px",whiteSpace:"nowrap"}}>Tournament results (when available)</span>
            </button>
          </div>
          {includedSources.length === 0 && <div className="dash-empty" style={{marginTop:10}}>Select at least one type of play.</div>}
        </div>

        {profile?.id && (
          <div className="card">
            <div style={{fontSize:16,fontWeight:700,color:"#E0E0E0"}}>
              {playerHeading?.name ?? ([profile.first_name, profile.last_name].filter(Boolean).join(" ") || profile.username || "My Stats")}
              {playerHeading?.nickname ? <span style={{color:"#6A6A6A",fontWeight:500}}> "{playerHeading.nickname}"</span> : ""}
            </div>
            {profile.player_num && <div style={{fontSize:10.5,color:"#8A8A8A",marginTop:2}}>IBA Player Number: {profile.player_num}</div>}
            {playerHeading?.rating != null && <div style={{fontSize:11,color:"#9A9A9A",marginTop:2}}>Current Rating: {playerHeading.rating}</div>}
          </div>
        )}

        {includedSources.length === 0 ? (
          <div className="card">
            <div className="card__title">No Play Types Selected</div>
            <div className="dash-empty">Select League, Practice, or Tournaments above to display your stats. Your filters and player information will remain available.</div>
          </div>
        ) : (
          <>
            {includeLeague && !profile?.player_num && (
              <div className="card">
                <div className="card__title">Link Your Player Number</div>
                <div style={{fontSize:12.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:10}}>
                  Need to link your IBA player profile? Redeem your player linking code in My Profile to connect your account to your league identity and see your league results and player statistics.
                </div>
                <Link to="/me" className="btn-primary" style={{textAlign:"center",textDecoration:"none",display:"block"}}>Go to My Profile</Link>
              </div>
            )}

            {(profile?.player_num || includePractice) && includedSources.length > 0 && (
              <PlayerStatsProfile playerNum={profile?.player_num ?? null} currentTeamId={primaryTeamId} playCategory="all" includedSources={profile?.player_num ? includedSources : includedSources.filter(source => source !== "league")} practiceGames={completedPractice} practiceGamesLoading={practiceGames === undefined} practiceGamesError={practiceGamesError} practiceProfile={profile} defaultCareer hideNameHeader />
            )}
            {includeTournaments && !profile?.player_num && (
              <div className="card">
                <div className="card__title">Tournament Participation</div>
                <div className="dash-empty">Connect your IBA player number in My Profile to view tournament participation linked by exact player number.</div>
                <Link to="/me" className="btn-primary" style={{textAlign:"center",textDecoration:"none",display:"block",marginTop:10}}>Go to My Profile</Link>
              </div>
            )}
          </>
        )}

      </div>
    </>
  );
}
function PlayerLookupPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareQuery, setCompareQuery] = useState("");
  const [compareResults, setCompareResults] = useState([]);
  const [compareSelected, setCompareSelected] = useState(null);

  // Incoming link from Team Lookup (a roster row) or anywhere else that
  // knows a player_num -- selects that player straight away instead of
  // requiring a fresh search. Also keeps the URL in sync when a player is
  // picked here, so the profile itself is a shareable/bookmarkable link.
  useEffect(() => {
    const num = searchParams.get("num");
    if (num && selected?.num !== num) setSelected({ num });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const t = setTimeout(() => { if (query.trim().length >= 2) db.searchPlayers(query).then(setResults); else setResults([]); }, 250);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => {
    const t = setTimeout(() => { if (compareQuery.trim().length >= 2) db.searchPlayers(compareQuery).then(setCompareResults); else setCompareResults([]); }, 250);
    return () => clearTimeout(t);
  }, [compareQuery]);

  const pickPlayer = (p) => { setSelected(p); setQuery(""); setSearchParams({ num: p.num }); };
  const reset = () => { setSelected(null); setCompareOpen(false); setCompareSelected(null); setCompareQuery(""); setSearchParams({}); };

  return (
    <>
      <PageHeader title="Player Lookup" />
      <div className="tab-content">
        {!selected ? (
          <div className="card">
            <div className="card__title">Search Players</div>
            <input className="input" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search by first or last name…" autoFocus />
            {results.length > 0 && (
              <div className="list" style={{marginTop:8}}>
                {results.map(p => (
                  <div key={p.num} className="list-row" style={{cursor:"pointer"}} onClick={() => pickPlayer(p)}>
                    <div className="list-row__body">
                      <div style={{flex:1}}>
                        <div className="list-row__name">{p.name}{p.nickname ? ` "${p.nickname}"` : ""}</div>
                        <div className="list-row__sub">{p.rating != null ? `Rating: ${p.rating}` : "No current rating"}</div>
                      </div>
                      <ChevronRight size={14} color="#6A6A6A" />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <button className="btn-secondary no-print" onClick={reset}>← New Search</button>
            <PlayerStatsProfile playerNum={selected.num} />

            <div className="card no-print">
              <div className="card__title">Compare</div>
              {!compareOpen && !compareSelected && (
                <button className="btn-secondary" onClick={() => setCompareOpen(true)}>Compare to Another Player</button>
              )}
              {compareOpen && !compareSelected && (
                <>
                  <input className="input" value={compareQuery} onChange={e => setCompareQuery(e.target.value)} placeholder="Search by first or last name…" autoFocus />
                  {compareResults.length > 0 && (
                    <div className="list" style={{marginTop:8}}>
                      {compareResults.filter(p => p.num !== selected.num).map(p => (
                        <div key={p.num} className="list-row" style={{cursor:"pointer"}} onClick={() => { setCompareSelected(p); setCompareQuery(""); }}>
                          <div className="list-row__body"><div className="list-row__name">{p.name}{p.nickname ? ` "${p.nickname}"` : ""}</div></div>
                        </div>
                      ))}
                    </div>
                  )}
                  <button className="btn-sm" style={{marginTop:8}} onClick={() => setCompareOpen(false)}>Cancel</button>
                </>
              )}
            </div>

            {compareSelected && (
              <>
                <div style={{textAlign:"center",fontSize:11,fontWeight:800,color:"#6A6A6A",letterSpacing:"0.05em",textTransform:"uppercase"}}>vs</div>
                <PlayerStatsProfile playerNum={compareSelected.num} />
                <button className="btn-secondary no-print" onClick={() => { setCompareSelected(null); setCompareOpen(false); }}>Remove Comparison</button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

// ─── Team Lookup (leaguewide, every role) ──────────────────────────────────
// Browse/search any team, see its advanced-stats rollup (TeamStatsPanel,
// the same component the captain's own Manage My Team uses -- unchanged,
// just given a team picker in front of it). Open to everyone, not
// manager-only: a team's advanced stats already carry no more sensitivity
// than league standings or MVP rankings, which are already leaguewide-
// visible throughout this app.
// Team record + roster + schedule, sitting above the existing TeamStatsPanel
// (advanced stats) -- everything derivable from data already in the app:
// wins/losses/points/rank via the same computeStandings() the real
// Standings tab uses, roster via listRosterForTeam, schedule/results via
// getTeamScheduleOverview (already fully generic over any teamId, not just
// the signed-in player's own team). Single-season by design, matching how
// team identity actually works in this schema -- teams.id is a fresh row
// every season, never reused, so there's no single "team" to show history
// across; this shows exactly the one season this team row belongs to.
function TeamDetailView({ team }) {
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setDetailLoading(true);
      setDetailError("");
      setDetail(null);
      try {
        const [overviewResult, rosterResult, captainMap, allTeams, shotEvents] = await Promise.all([
          db.getTeamScheduleOverview(team.id),
          db.listRosterForTeam(team.id),
          db.listTeamCaptains(),
          db.listAllTeamsWithContext(),
          db.listTeamShotEvents(team.id),
        ]);
        const overview = overviewResult ?? null;
        let standingsRow = null;
        let eligByPlayerNum = null;

        if (overview) {
          const [standingsResult, eligibilityRows] = await Promise.all([
            db.getTeamStandingsRow(team.id, overview.team.division_id),
            db.listPlayoffEligibility(overview.team.division_id),
          ]);
          standingsRow = standingsResult ?? null;
          eligByPlayerNum = eligibilityRows.length ? db.eligibilityByPlayerNum(eligibilityRows) : null;
        }

        const rawEvents = shotEvents.length ? shotEvents : null;
        const [breakdown] = await Promise.all([
          rawEvents ? db.computeTeamShotBreakdown(rawEvents) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setDetail({
          overview,
          roster: rosterResult ?? [],
          captain: captainMap[team.id] ?? null,
          standingsRow,
          eligByPlayerNum,
          rawEvents,
          teamContext: allTeams.find(t => t.id === team.id)?.context ?? "",
          breakdown,
        });
      } catch (e) {
        if (!cancelled) setDetailError(e?.message || "Unable to load this team's details.");
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [team.id]);

  if (detailLoading) return <Loader />;
  if (detailError) return <div className="empty-state">{detailError}</div>;
  if (!detail) return <div className="empty-state">Team details are unavailable.</div>;

  const { overview, roster, captain, standingsRow, eligByPlayerNum } = detail;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const upcoming = (overview?.myWeeks ?? [])
    .map(w => { const parts = (w.date||"").split("/").map(Number); return { ...w, _date: parts.length>=3 && !parts.some(isNaN) ? new Date(parts[2],parts[0]-1,parts[1]) : null }; })
    .filter(w => w._date && w._date >= today)
    .sort((a, b) => a._date - b._date);
  const previous = overview?.myCompleted ?? [];
  const headToHead = db.computeTeamHeadToHead(previous, team.id);

  return (
    <>
      {standingsRow === undefined && <Loader />}
      {standingsRow && (
        <div className="card">
          <div className="card__title">Team Record — {standingsRow.rank} of {standingsRow.totalTeams}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginTop:6}}>
            {[
              { label: "Wins", value: standingsRow.wins },
              { label: "Losses", value: standingsRow.losses },
              { label: "Points", value: standingsRow.totalPoints },
              { label: "Sets For", value: standingsRow.setsFor },
              { label: "Sets Against", value: standingsRow.setsAgainst },
              { label: "Pts / Set", value: standingsRow.pointsPerSet },
            ].map(b => (
              <div key={b.label} style={{textAlign:"center",background:"#141414",border:"1px solid #2A2A2A",borderRadius:10,padding:"12px 6px"}}>
                <div style={{fontFamily:"'JetBrains Mono',monospace",fontSize:18,fontWeight:700,color:"#5FCF9E"}}>{b.value}</div>
                <div style={{fontSize:9.5,color:"#8A8A8A",marginTop:3,textTransform:"uppercase",letterSpacing:"0.03em"}}>{b.label}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      {standingsRow === null && <div className="empty-state">No standings yet for this team's division.</div>}

      <div className="card">
        <div className="card__title">Roster ({roster.length}){captain ? ` — Captain ${captain.username}` : ""}</div>
        {roster.length === 0 ? <div className="dash-empty">No roster on file.</div> : (
          <div className="list" style={{marginTop:6}}>
            {roster.map(p => {
              const elig = eligByPlayerNum?.[p.num] ?? null;
              return (
                <div key={p.num} className="list-row">
                  <div className="list-row__body">
                    <div style={{flex:1}}>
                      <Link to={`/player-lookup?num=${p.num}`} className="list-row__name" style={{color:"inherit",textDecoration:"none"}}>
                        {p.name}{p.nickname ? ` "${p.nickname}"` : ""}
                      </Link>
                      {elig && (
                        <div style={{marginTop:3}}>
                          <span className="player-rating-badge" style={{
                            fontSize:9.5, fontWeight:700, padding:"2px 8px",
                            color: elig.code === "E" ? "#5FCF9E" : "#F59E0B",
                            background: elig.code === "E" ? "#16332A" : "#2A1F00",
                          }}>
                            {db.ELIGIBILITY_REASONS[elig.code] ?? "Eligibility status unavailable"}
                          </span>
                        </div>
                      )}
                    </div>
                    <span className="player-rating-badge">{p.rating ?? "—"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card__title">Upcoming ({upcoming.length})</div>
        {upcoming.length === 0 ? <div className="dash-empty">No upcoming matches.</div> : (
          <div className="list" style={{marginTop:6}}>
            {upcoming.slice(0, 5).map((w, i) => {
              const pairing = w.pairings[0];
              const oppId = pairing.homeTeamId === team.id ? pairing.awayTeamId : pairing.homeTeamId;
              const oppName = opponentNameFor(pairing, team.id, overview.teams);
              return (
                <div key={i} className="list-row">
                  <div className="list-row__body">
                    <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                      <span className="list-row__name">
                        vs {oppId ? <Link to={`/team-lookup?team=${oppId}`} style={{color:"inherit"}}>{oppName}</Link> : oppName}
                      </span>
                      <span className="list-row__sub">{w.date}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card__title">Recent Results ({previous.length})</div>
        {previous.length === 0 ? <div className="dash-empty">No matches played yet.</div> : (
          <div className="list" style={{marginTop:6}}>
            {previous.slice(0, 8).map((m, i) => {
              const isHome = m.team_home_id === team.id;
              const oppId = isHome ? m.team_away_id : m.team_home_id;
              const oppName = isHome ? m.team_away_name : m.team_home_name;
              const myPts = isHome ? m.team_home_points : m.team_away_points;
              const oppPts = isHome ? m.team_away_points : m.team_home_points;
              const result = m.is_makeup_pending ? "Makeup Pending" : (myPts != null && oppPts != null ? `${myPts}–${oppPts}` : "—");
              return (
                <div key={i} className="list-row">
                  <div className="list-row__body">
                    <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                      <span className="list-row__name">
                        vs {oppId ? <Link to={`/team-lookup?team=${oppId}`} style={{color:"inherit"}}>{oppName ?? "—"}</Link> : (oppName ?? "—")}
                      </span>
                      <span className="list-row__sub">{m.week_date || ""} · {result}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {headToHead.length > 0 && (
        <div className="card">
          <div className="card__title">Head-to-Head</div>
          <div style={{fontSize:10,color:"#6A6A6A",marginBottom:2}}>This season only — teams get a fresh roster/id each season, so history doesn't carry across.</div>
          <div className="list" style={{marginTop:6}}>
            {headToHead.map(h => (
              <div key={h.teamId} className="list-row">
                <div className="list-row__body">
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                    <span className="list-row__name"><Link to={`/team-lookup?team=${h.teamId}`} style={{color:"inherit"}}>{h.name}</Link></span>
                    <span className="list-row__sub">{h.matchesPlayed} match{h.matchesPlayed!==1?"es":""} · {h.myPoints}–{h.oppPoints} pts</span>
                  </div>
                  <span className="player-rating-badge">{h.wins}W–{h.losses}L</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <TeamStatsPanel key={team.id} teamId={team.id} initialData={{ rawEvents: detail.rawEvents, teamContext: detail.teamContext, breakdown: detail.breakdown }} />
    </>
  );
}

// Legacy Team Lookup placeholder retained from the Old version for zero-loss compatibility.
// The active `teamlookup` route uses TeamLookupPage; this component remains available
// for any legacy route/import that still references the original placeholder.
function TeamLookupPlaceholder() {
  const [searchParams] = useSearchParams();
  const teamId = searchParams.get("team");
  const [teamName, setTeamName] = useState(null);
  const [loading, setLoading] = useState(!!teamId);

  useEffect(() => {
    if (!teamId) return;
    db.listAllTeamsWithContext().then(all => {
      const t = all.find(x => x.id === teamId);
      setTeamName(t ? t.name : null);
      setLoading(false);
    });
  }, [teamId]);

  return (
    <>
      <PageHeader title="Team Lookup / History" />
      <div className="tab-content">
        <div className="empty-state">
          {!teamId
            ? "Coming soon."
            : loading
            ? "Loading…"
            : `Coming soon — this will show stats & history for ${teamName ?? "this team"}.`}
        </div>
      </div>
    </>
  );
}

function TeamLookupPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const teamId = searchParams.get("team");
  const [allTeams, setAllTeams] = useState(undefined);
  const [teamsLoadError, setTeamsLoadError] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    db.listAllTeamsWithContext()
      .then(rows => { if (!cancelled) setAllTeams(rows ?? []); })
      .catch(e => { if (!cancelled) setTeamsLoadError(e?.message || "Unable to load teams."); });
    return () => { cancelled = true; };
  }, []);

  const team = teamId && allTeams ? allTeams.find(t => t.id === teamId) : null;

  if (allTeams === undefined) {
    return <><PageHeader title="Team Lookup" /><div className="tab-content"><Loader /></div></>;
  }
  if (teamsLoadError) {
    return <><PageHeader title="Team Lookup" /><div className="tab-content"><div className="empty-state">{teamsLoadError}</div></div></>;
  }

  if (teamId) {
    return (
      <>
        <PageHeader title="Team Lookup" subtitle={team ? `${team.name} · ${team.context}` : undefined} />
        <div className="tab-content">
          <button className="btn-secondary no-print" onClick={() => setSearchParams({})}>← All Teams</button>
          {!team && <div className="empty-state">Team not found.</div>}
          {team && <TeamDetailView team={team} />}
        </div>
      </>
    );
  }

  const filtered = (allTeams ?? []).filter(t => !t.isBye && (!query.trim() || t.name.toLowerCase().includes(query.trim().toLowerCase())));

  return (
    <>
      <PageHeader title="Team Lookup" />
      <div className="tab-content">
        {allTeams && (
          <div className="card">
            <div className="card__title">Search Teams</div>
            <input className="input" value={query} onChange={e => setQuery(e.target.value)} placeholder="Start typing a team name…" autoFocus />
            <div className="list" style={{marginTop:8}}>
              {filtered.map(t => (
                <div key={t.id} className="list-row" style={{cursor:"pointer"}} onClick={() => setSearchParams({ team: t.id })}>
                  <div className="list-row__body">
                    <div style={{flex:1}}>
                      <div className="list-row__name">{t.name}</div>
                      <div className="list-row__sub">{t.context}{t.isActiveSeason ? " · Active" : ""}</div>
                    </div>
                    <ChevronRight size={14} color="#6A6A6A" />
                  </div>
                </div>
              ))}
              {filtered.length === 0 && <div className="empty-state" style={{border:"none"}}>No teams match.</div>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ─── Season + Division Banner ─────────────────────────────────────────────────
function SeasonDivBanner({ seasons, activeSeasons, viewingSeason, viewingDiv, onView, readOnly, seasonOnly = false }) {
  const [open, setOpen] = useState(false);
  const isActive = !!viewingSeason?.is_active;
  const divName = viewingDiv ? `Div ${viewingDiv.num}${viewingDiv.name ? " · " + viewingDiv.name : ""} · ${viewingDiv.format || "Format required"} · ${viewingDiv.day || "Day required"}` : "No division";

  return (
    <div className="season-banner">
      <div className="season-banner__row" onClick={() => setOpen(v => !v)}>
        <div>
          <div className="season-banner__label">{isActive ? "Active" : "Viewing (read-only)"}</div>
          <div className="season-banner__name">{viewingSeason ? seasonLabel(viewingSeason) : "No season selected"}</div>
          {!seasonOnly && viewingDiv && <div className="season-banner__div">{divName}</div>}
        </div>
        <ChevronDown size={14} color="#9A9A9A" style={{transform: open?"rotate(180deg)":"none", transition:"0.2s", flexShrink:0}} />
      </div>
      {open && (
        <div className="season-picker">
          {seasons.map((s) => {
            const divs = s.divisions ?? [];
            if (seasonOnly) {
              return (
                <button key={s.id} className={`season-picker__btn season-picker__btn--div ${viewingSeason?.id === s.id ? "season-picker__btn--active" : ""}`}
                  onClick={() => { onView(s, divs[0] ?? null); setOpen(false); }}>
                  {seasonLabelFor(s)}{s.is_active ? " · Active" : " · Inactive"}{divs.length === 0 ? " · No divisions" : ""}
                </button>
              );
            }
            return (
              <div key={s.id}>
                <div className={`season-picker__season-header ${s.is_active?"season-picker__season-header--active":""}`}>
                  <span>{seasonLabelFor(s)}</span>
                  {s.is_active && <span className="active-dot">● Active</span>}
                </div>
                {divs.length === 0 && (
                  <button className="season-picker__btn season-picker__btn--div"
                    onClick={() => { onView(s, null); setOpen(false); }}>
                    No divisions yet
                  </button>
                )}
                {divs.map((d) => {
                  const isThis = viewingSeason?.id === s.id && viewingDiv?.id === d.id;
                  return (
                    <button key={d.id} className={`season-picker__btn season-picker__btn--div ${isThis?"season-picker__btn--active":""}`}
                      onClick={() => { onView(s, d); setOpen(false); }}>
                      Div {d.num}{d.name ? ` · ${d.name}` : ""} · {d.format || "Format required"} · {d.day || "Day required"}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      {readOnly && !isActive && (
        <div className="readonly-bar">Read-only — switch to an active season to make changes</div>
      )}
      {!seasonOnly && isActive && !viewingDiv && (
        <div className="readonly-bar">No division selected — add a division in the Season tab to enable imports</div>
      )}
    </div>
  );
}

// ─── Seasons Tab ──────────────────────────────────────────────────────────────
function SeasonsTab({ seasons, subTab, onCreateSeason, onDeleteSeason, onToggleActive, onAddDivision, onRemoveDivision, onUpdateDivision, onSetPlayoffsDate, onSeasonCreated, onSeasonTabChange, onImportIbaSchedule, seasonIdsNeedingTeams = new Set(), onImportTeams }) {
  const { showConfirm } = useAppDialog();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [type, setType]     = useState("Summer");
  const [year, setYear]     = useState(CURRENT_YEAR);
   const [error, setError]   = useState("");
  const [saved, setSaved]   = useState(false);
  const [showCreatePrompt, setShowCreatePrompt] = useState(false);
  const [creatingSeason, setCreatingSeason] = useState(false);
  const [divNum, setDivNum] = useState("");
  const [divName, setDivName] = useState("");
  const [newDivisionFormat, setNewDivisionFormat] = useState("");
  const [newDivisionDay, setNewDivisionDay] = useState("");
  const [newDivisionPlayoffsDate, setNewDivisionPlayoffsDate] = useState("");
  const [addingDivision, setAddingDivision] = useState(false);
  const [divisionAddError, setDivisionAddError] = useState("");
  const [expandedSeason, setExpandedSeason] = useState(() => searchParams.get("season") || null);
  const [editingDivId, setEditingDivId] = useState(null);
  const [editDivNum, setEditDivNum] = useState("");
  const [editDivName, setEditDivName] = useState("");
  const [editDivFormat, setEditDivFormat] = useState("Masters");
  const [editDivDay, setEditDivDay] = useState("Wednesday");
  const [editDivPlayoffsDate, setEditDivPlayoffsDate] = useState("");
  const [editDivError, setEditDivError] = useState("");

  // Clear any leftover error banner when switching sub-tabs, so an error
  // from one context (e.g. deleting a season) doesn't linger into another
  // (e.g. the Create a Season form).
  useEffect(() => { setError(""); }, [subTab]);

  const createSeason = async (makeActive) => {
    const exists = seasons.find(x => x.type === type && Number(x.year) === Number(year));
    if (exists) { setError("That season already exists."); setShowCreatePrompt(false); return; }
    setCreatingSeason(true);
    try {
      const created = await onCreateSeason({ type, year: parseInt(year), is_active: makeActive });
      if (!created) { setError("Could not create season."); return; }
      setError(""); setShowCreatePrompt(false); setSaved(true); setTimeout(() => setSaved(false), 1800);
      onSeasonCreated?.(created, makeActive);
      setExpandedSeason(created.id);
    } finally {
      setCreatingSeason(false);
    }
  };

  const deleteSeason = async (s) => {
    if (s.is_active) { setError("Deactivate this season before deleting it."); return; }
    const label = `${s.type} ${s.year}`;
    if (!await showConfirm(`Delete ${label} and its season-specific data? This cannot be undone.`, { title: "Delete Season", confirmLabel: "Delete Season", destructive: true })) return;
    setError("");
    const deleted = await onDeleteSeason(s.id);
    if (!deleted) {
      setError("Season deletion failed. The season was not confirmed deleted; check the database and try again.");
      return;
    }
    if (expandedSeason === s.id) setExpandedSeason(null);
  };

  const resetNewDivision = () => {
    setDivNum(""); setDivName(""); setNewDivisionFormat(""); setNewDivisionDay(""); setNewDivisionPlayoffsDate("");
    setAddingDivision(false); setError(""); setDivisionAddError("");
  };
  const validateDivisionFields = ({ num, name, format, day }) => {
    const invalid = [];
    if (!String(num ?? "").trim()) invalid.push("Division Number");
    if (!String(name ?? "").trim()) invalid.push("Division Name");
    if (!String(format ?? "").trim()) invalid.push("Format");
    if (!String(day ?? "").trim()) invalid.push("Day");
    return invalid;
  };
  const showDivisionValidation = (invalidFields, setInlineError) => {
    setError("");
    setInlineError(invalidFields.length
      ? `Please complete the following required field${invalidFields.length === 1 ? "" : "s"}: ${invalidFields.join(", ")}.`
      : "");
  };
  const addDivision = async (s) => {
    setError("");
    const invalidFields = validateDivisionFields({ num: divNum, name: divName, format: newDivisionFormat, day: newDivisionDay });
    if (invalidFields.length) { showDivisionValidation(invalidFields, setDivisionAddError); return; }
    setDivisionAddError("");
    const divs = s.divisions ?? [];
    if (divs.find(d => String(d.num) === divNum.trim() && d.format === newDivisionFormat && d.day === newDivisionDay)) { setDivisionAddError("A division with this Division Number, Format, and Day already exists."); return; }
    try {
      const refreshed = await onAddDivision(s, divNum.trim(), divName.trim(), newDivisionFormat, newDivisionDay);
      const updatedSeason = (refreshed || []).find(item => item.id === s.id);
      const addedDivision = updatedSeason?.divisions?.find(item => String(item.num) === divNum.trim() && item.format === newDivisionFormat && item.day === newDivisionDay);
      if (!addedDivision) {
        setError("Could not confirm the division was saved. Check the division list and try again.");
        return;
      }
      if (newDivisionPlayoffsDate) {
        const dateSaved = await onSetPlayoffsDate?.(addedDivision.id, newDivisionPlayoffsDate);
        if (!dateSaved) {
          setError("Division was added, but its playoff date could not be saved. Edit the division to set the date.");
          return;
        }
      }
      resetNewDivision();
    } catch (e) {
      setError(e?.message || "Could not add the division. Check the details and try again.");
    }
  };

  const startEditDivision = (d) => {
    setEditingDivId(d.id);
    setEditDivNum(d.num ?? "");
    setEditDivName(d.name ?? "");
    setEditDivFormat(d.format || "");
    setEditDivDay(d.day || "");
    setEditDivPlayoffsDate(d.playoffs_start_date || "");
    setEditDivError("");
  };
  const cancelEditDivision = () => {
    setEditingDivId(null);
    setEditDivError("");
  };
  const saveEditDivision = async (s) => {
    setEditDivError("");
    setError("");
    const invalidFields = validateDivisionFields({ num: editDivNum, name: editDivName, format: editDivFormat, day: editDivDay });
    if (invalidFields.length) { showDivisionValidation(invalidFields, setEditDivError); return; }
    const divs = s.divisions ?? [];
    if (divs.find(d => d.id !== editingDivId && String(d.num) === editDivNum.trim() && d.format === editDivFormat && d.day === editDivDay)) {
      setEditDivError("A division with this Division Number, Format, and Day already exists."); return;
    }
    const currentDivision = divs.find(d => d.id === editingDivId);
    const ok = await onUpdateDivision(editingDivId, editDivNum.trim(), editDivName.trim(), editDivFormat, editDivDay);
    if (!ok) { setEditDivError("Could not save division changes."); return; }
    if ((currentDivision?.playoffs_start_date || "") !== editDivPlayoffsDate) {
      const dateSaved = await onSetPlayoffsDate?.(editingDivId, editDivPlayoffsDate);
      if (!dateSaved) {
        setEditDivError("Division details saved, but the playoff start date could not be saved. Reopen this division and try again.");
        return;
      }
    }
    setEditingDivId(null);
    setEditDivError("");
  };

  const list = subTab === "inactive" ? seasons.filter(s => !s.is_active) : seasons.filter(s => s.is_active);
  const divisionSeason = seasons.find(s => s.id === expandedSeason) || seasons.find(s => s.is_active) || seasons[0] || null;

  return (
    <>
      {error && <ErrorMsg>{error}</ErrorMsg>}

      {subTab === "divisions" && (
        <div className="card division-manager-card">
          <div className="card__title">Manage Season Divisions</div>
          <div style={{ color: "#AAA", fontSize: 12, lineHeight: 1.5, marginBottom: 12 }}>Set up the divisions that belong to each season. IBA schedule and team imports are managed separately.</div>
          <label className="field">
            <Label>Season</Label>
            <select className="input input--select" value={divisionSeason?.id || ""} onChange={e => { setExpandedSeason(e.target.value); resetNewDivision(); setEditingDivId(null); setEditDivError(""); }} style={{ width: "100%" }}>
              {seasons.map(s => <option key={s.id} value={s.id}>{s.type} {s.year} · {s.is_active ? "Active" : "Inactive"}</option>)}
            </select>
          </label>
          {!divisionSeason ? <div className="empty-state">Create a season before adding divisions.</div> : (
            <div className="division-manager-list">
              <SectionHeader title={String(divisionSeason.type) + " " + String(divisionSeason.year) + " · " + (divisionSeason.divisions || []).length + " divisions"} />
              {[...(divisionSeason.divisions || [])].sort((a, b) => String(a.num ?? "").localeCompare(String(b.num ?? ""), undefined, { numeric: true, sensitivity: "base" }) || String(a.id).localeCompare(String(b.id))).map(d => editingDivId === d.id ? (
                <div key={d.id} className="div-row div-row--edit division-fields-form">
                  <label className="division-field division-field--number"><span>Division Number</span><input className="edit-input" aria-label="Division number" value={editDivNum} onChange={e => { setEditDivNum(e.target.value); setEditDivError(""); }} onKeyDown={e => { if (e.key === "Enter") saveEditDivision(divisionSeason); }} /></label>
                  <label className="division-field division-field--name"><span>Division Name</span><input className="edit-input" aria-label="Division name" value={editDivName} onChange={e => { setEditDivName(e.target.value); setEditDivError(""); }} onKeyDown={e => { if (e.key === "Enter") saveEditDivision(divisionSeason); }} /></label>
                  <label className="division-field"><span>Format</span><select className="input input--select" value={editDivFormat} onChange={e => { setEditDivFormat(e.target.value); setEditDivError(""); }} aria-label="Division IBA format"><option value="">Select format…</option>{IBA_FORMATS.map(f => <option key={f} value={f}>{f}</option>)}</select></label>
                  <label className="division-field"><span>Day</span><select className="input input--select" value={editDivDay} onChange={e => { setEditDivDay(e.target.value); setEditDivError(""); }} aria-label="Division IBA day"><option value="">Select day…</option>{IBA_DAYS.map(d => <option key={d} value={d}>{d}</option>)}</select></label>
                  <label className="division-field"><span>Playoff Date</span><input type="date" className="input" aria-label={"Playoff date for division " + d.num} value={editDivPlayoffsDate} onChange={e => setEditDivPlayoffsDate(e.target.value)} /></label>
                  <div className="division-form-actions">
                    {editDivError && <div className="division-inline-error" role="alert">{editDivError}</div>}
                    <button className="btn-sm" onClick={cancelEditDivision}>Cancel</button>
                    <button className="btn-sm" onClick={() => saveEditDivision(divisionSeason)}>Save</button>
                  </div>
                </div>
              ) : <div key={d.id} className="div-row" style={{ flexWrap: "wrap" }}>
                <span className="div-row__num">Div {d.num}</span><span className="div-row__name">{d.name || "—"}</span>
                <span className="div-row__name" style={{ fontSize: 10, color: "#8A8A8A" }}>{d.format || "Format required"} · {d.day || "Day required"}</span>
                <span style={{ flex: "1 1 150px", minWidth: 130, fontSize: 10, color: d.playoffs_start_date ? "#BDBDBD" : "#6A6A6A" }}>Playoff: {d.playoffs_start_date || "Not set"}</span>
                <button className="btn-icon" onClick={() => startEditDivision(d)} aria-label={"Edit division " + d.num} title="Edit division"><Edit2 size={11}/></button>
                <button className="btn-icon btn-icon--danger" onClick={() => onRemoveDivision(d.id)} aria-label={"Remove division " + d.num} title="Remove division"><Trash2 size={11}/></button>
              </div>)}
              {!addingDivision ? (
                <button className="btn-secondary division-add-trigger" onClick={() => { setError(""); setAddingDivision(true); setNewDivisionFormat(""); setNewDivisionDay(""); }}><Plus size={13}/> Add Division</button>
              ) : (
                <div className="div-row div-row--edit division-fields-form division-add-form">
                  <label className="division-field division-field--number"><span>Division Number</span><input className="edit-input" aria-label="New division number" value={divNum} onChange={e => { setDivNum(e.target.value); setDivisionAddError(""); }} /></label>
                  <label className="division-field division-field--name"><span>Division Name</span><input className="edit-input" aria-label="New division name" value={divName} onChange={e => { setDivName(e.target.value); setDivisionAddError(""); }} /></label>
                  <label className="division-field"><span>Format</span><select className="input input--select" value={newDivisionFormat} onChange={e => { setNewDivisionFormat(e.target.value); setDivisionAddError(""); }} aria-label="New division IBA format"><option value="">Select format…</option>{IBA_FORMATS.map(f => <option key={f} value={f}>{f}</option>)}</select></label>
                  <label className="division-field"><span>Day</span><select className="input input--select" value={newDivisionDay} onChange={e => { setNewDivisionDay(e.target.value); setDivisionAddError(""); }} aria-label="New division IBA day"><option value="">Select day…</option>{IBA_DAYS.map(d => <option key={d} value={d}>{d}</option>)}</select></label>
                  <label className="division-field"><span>Playoff Date</span><input type="date" className="input" aria-label="New division playoff date" value={newDivisionPlayoffsDate} onChange={e => setNewDivisionPlayoffsDate(e.target.value)} /></label>
                  <div className="division-form-actions">
                    {divisionAddError && <div className="division-inline-error" role="alert">{divisionAddError}</div>}
                    <button className="btn-sm" onClick={resetNewDivision}>Cancel</button>
                    <button className="btn-sm" onClick={() => addDivision(divisionSeason)}>Save</button>
                  </div>
                </div>
              )}
              <button className="btn-primary" style={{ marginTop: 16, alignSelf: "flex-start" }} onClick={() => navigate(`/schedules?season=${encodeURIComponent(divisionSeason.id)}`)} disabled={!divisionSeason}>View Schedules</button>
            </div>
          )}
        </div>
      )}

      {subTab === "create" && (
        <div className="card">
          <div className="card__title">Create Season</div>
          <div className="field"><Label>Type</Label>
            <div className="seg-control">
              {SEASON_TYPES.map(t => <button key={t} className={`seg-btn ${type===t?"seg-btn--active":""}`} onClick={()=>setType(t)}>{t}</button>)}
            </div>
          </div>
          <div className="field"><Label>Year</Label>
            <div className="seg-control">
              {YEARS.map(y => <button key={y} className={`seg-btn ${year===y?"seg-btn--active":""}`} onClick={()=>setYear(y)}>{y}</button>)}
            </div>
          </div>
          <div className="season-preview">
            <Star size={11} color="#F59E0B" /> {type} · {year}
          </div>
          <button className="btn-primary" onClick={() => { setError(""); setShowCreatePrompt(true); }}>
            {saved ? <><Check size={13}/> Created!</> : "Create Season"}
          </button>
          {showCreatePrompt && (
            <div role="presentation" onClick={() => !creatingSeason && setShowCreatePrompt(false)} style={{position:"fixed",inset:0,zIndex:10000,background:"rgba(0,0,0,.72)",display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
              <div role="dialog" aria-modal="true" aria-labelledby="create-season-prompt-title" onClick={e => e.stopPropagation()} style={{width:"min(420px,100%)",background:"#1C1C1C",border:"1.5px solid #3A3A3A",borderRadius:14,padding:20,display:"flex",flexDirection:"column",gap:12,boxShadow:"0 20px 60px rgba(0,0,0,.55)"}}>
                <div id="create-season-prompt-title" style={{fontSize:16,fontWeight:800,color:"#FFF"}}>Make this season active now?</div>
                <div style={{fontSize:12.5,lineHeight:1.6,color:"#B0B0B0"}}>You're creating {type} {year}. Choose whether it should be active immediately or stay inactive while you finish setup.</div>
                <button className="btn-primary" style={{ fontSize: 14, fontWeight: 700 }} disabled={creatingSeason} onClick={() => createSeason(true)}>{creatingSeason ? "Creating…" : "Create and Make Active"}</button>
                <button className="btn-secondary" style={{ fontSize: 14, fontWeight: 700 }} disabled={creatingSeason} onClick={() => createSeason(false)}>Create as Inactive</button>
                <button className="btn-ghost" disabled={creatingSeason} onClick={() => setShowCreatePrompt(false)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab !== "create" && subTab !== "divisions" && (
        <>
          <SectionHeader title={`${subTab==="inactive"?"Inactive":"Active"} Seasons (${list.length})`} />
          {list.length === 0
            ? <div className="empty-state">No {subTab==="inactive"?"inactive":"active"} seasons{subTab==="inactive"?"":" yet"}.</div>
            : list.map((s) => {
                const isAct        = s.is_active;
                const isExpanded   = expandedSeason === s.id;
                const divs         = s.divisions ?? [];
                const needsTeams   = seasonIdsNeedingTeams.has(s.id);
                return (
                  <div key={s.id} className={`season-card ${isAct?"season-card--active":""}`}>
                    <div className="season-card__header" onClick={()=>{setExpandedSeason(isExpanded?null:s.id);if(!isExpanded){setNewDivisionFormat(divs[0]?.format || s.format || "");setNewDivisionDay(divs[0]?.day || s.day || "");}}}>
                      <div>
                        <div className="season-card__name">{seasonLabel(s)}</div>
                        <div className="season-card__meta">{divs.length} division{divs.length!==1?"s":""}{isAct?" · ● Active":""}</div>
                      </div>
                      <div style={{display:"flex",gap:6,alignItems:"center"}}>
                        {needsTeams && <button className="btn-sm btn-sm--accent" onClick={event => { event.stopPropagation(); onImportTeams?.(s.id); }}>Import Teams <ChevronRight size={11}/></button>}
                        <button className={`btn-sm ${isAct?"btn-sm--warn":"btn-sm--accent"}`}
                          onClick={async e=>{e.stopPropagation();await onToggleActive(s);onSeasonTabChange(!isAct ? "active" : "inactive");if(!isAct)setExpandedSeason(s.id);}}>
                          {isAct?"Deactivate":"Set Active"}
                        </button>
                        {!isAct && <button className="btn-icon btn-icon--danger" onClick={e=>{e.stopPropagation();deleteSeason(s);}}><Trash2 size={13}/></button>}
                        {isExpanded ? <ChevronUp size={14} color="#9A9A9A"/> : <ChevronDown size={14} color="#9A9A9A"/>}
                      </div>
                    </div>
                    {isExpanded && (
                      <div className="season-card__body">
                        <IbaScheduleImportPanel season={s} onImported={onImportIbaSchedule} />

                        {divs.length > 0 && (
                          <div className="field" style={{gap:6, marginTop:18}}>
                            <Label>Configured Divisions</Label>
                            {divs.map(d => (
                              <div key={d.id} className="div-row">
                                <span className="div-row__num">Div {d.num}</span>
                                <span className="div-row__name">{d.name || "—"}</span>
                                <span className="div-row__name" style={{fontSize:10,color:"#8A8A8A"}}>{d.format || "Format required"} · {d.day || "Day required"}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div style={{ marginTop: 10, fontSize: 11.5, color: "#9A9A9A", lineHeight: 1.5 }}>To add, edit, or remove division records, use the separate Manage Divisions page. Importing teams and schedules is handled here.</div>

                      </div>
                    )}
                  </div>
                );
              })
          }
        </>
      )}
    </>
  );
}

// ─── Tonight Tab ──────────────────────────────────────────────────────────────
function TonightTab({ teams, schedule, resolveRoster, activeSeason, viewingDiv, isViewingActive, myProfile, isManager }) {
  const { showAlert, showConfirm } = useAppDialog();
  const navigate = useNavigate();
  const [launching, setLaunching] = useState(null);
  const currentWeek = findCurrentWeek(schedule);
  const teamByIndex = (n) => teams[n - 1] ?? null;

  const matches = currentWeek?.pairings.map((p, i) => {
    const homeTeam   = teamByIndex(p.home);
    const awayTeam   = teamByIndex(p.away);
    const isBye      = !!(homeTeam?.isBye || awayTeam?.isBye);
    const homeRoster = homeTeam && !isBye ? resolveRoster(homeTeam.id) : [];
    const awayRoster = awayTeam && !isBye ? resolveRoster(awayTeam.id) : [];
    return { idx: i, homeTeam, awayTeam, homeRoster, awayRoster, pairing: p, isBye };
  }) ?? [];

  const buildSeed = (match, eligByNum = {}) => ({
    matchId: `match-w${currentWeek.week}-${match.pairing.home}v${match.pairing.away}-${Date.now()}`,
    schedulePairingId: match.pairing.id ?? null,
    seasonId: activeSeason?.id ?? null,
    format: String(viewingDiv?.format || "").toLowerCase(),
    venue: match.homeTeam.venue || "",
    seasonLabel: activeSeason ? seasonLabel(activeSeason) : null,
    divisionId: viewingDiv?.id ?? null,
    divNum: viewingDiv?.num ?? null,
    divName: viewingDiv?.name ?? null,
    weekNum: currentWeek.week,
    weekDate: currentWeek.date,
    // Drives playoff-eligibility gating in the draft screen -- ONLY set from
    // the schedule week's own is_playoff flag, not derived from
    // playoffsStartDate/weekDate (that pairing already separately powers
    // forfeit-point tiers and is left alone here).
    isPlayoff: !!currentWeek.isPlayoff,
    playoffsStartDate: viewingDiv?.playoffs_start_date ?? null,
    teamHome: { id: match.homeTeam.id, name: match.homeTeam.name, teamNum: match.homeTeam.teamNum ?? null, roster: match.homeRoster.map(p=>({num:p.num,name:p.name,nickname:p.nickname,rating:p.rating,eligCode:eligByNum[p.num]?.code ?? null})) },
    teamAway: { id: match.awayTeam.id, name: match.awayTeam.name, teamNum: match.awayTeam.teamNum ?? null, roster: match.awayRoster.map(p=>({num:p.num,name:p.name,nickname:p.nickname,rating:p.rating,eligCode:eligByNum[p.num]?.code ?? null})) },
    sets: Array(5).fill(null).map((_, si) => ({
      setNum: si + 1, playerHome: null, playerAway: null, racks: [], winnerSlot: null, complete: false,
    })),
    coinFlipLoser: null,
    phase: "lineup",
    confirmedHome: false,
    confirmedAway: false,
    disputedBy: null,
    disputeNote: null,
    scorerHome: null, scorerAway: null, unavailableHome: false, unavailableAway: false,
  });

  // Each scheduled pairing gets its own live session now (concurrent matches
  // are the normal case), so "scoring" a match just means opening/creating
  // that specific pairing's session and going there -- no separate admin
  // "seed" step first.
  const goScoreMatch = async (match) => {
    if (!match.homeTeam || !match.awayTeam || match.isBye || !match.pairing.id) return;
    if (!viewingDiv?.format || !viewingDiv?.day) {
      showAlert("This division is missing its IBA format or day. Update the division before starting live scoring.");
      return;
    }
    setLaunching(match.pairing.id);
    const existing = await db.getLiveMatch(match.pairing.id);
    if (!existing) {
      // Eligibility only matters (and is only fetched) for a genuine
      // playoff week -- no reason to query it every time a regular-season
      // match gets launched.
      let eligByNum = {};
      if (currentWeek.isPlayoff && viewingDiv) {
        eligByNum = db.eligibilityByPlayerNum(await db.listPlayoffEligibility(viewingDiv.id));
      }
      const result = await db.setLiveMatch(match.pairing.id, buildSeed(match, eligByNum));
      if (!result?.ok) { setLaunching(null); showAlert("Could not start this match — please try again."); return; }
    }
    setLaunching(null);
    navigate(`/live?pairing=${match.pairing.id}`);
  };

  // Which of tonight's matches (if any) belong to the signed-in captain or
  // player's own team -- either a direct account-to-team link, or a
  // roster-number link.
  const activeTeamId = getActiveTeamIds(myProfile)[0] ?? null;
  const myMatches = (!isManager && myProfile) ? matches.filter(m => !m.isBye && m.homeTeam && m.awayTeam && (
    activeTeamId === m.homeTeam.id || activeTeamId === m.awayTeam.id
    || (myProfile.player_num && (m.homeRoster.some(p=>p.num===myProfile.player_num) || m.awayRoster.some(p=>p.num===myProfile.player_num)))
  )) : [];

  if (!currentWeek) return <div className="empty-state">No schedule loaded. Import one in the Schedule tab.</div>;
  const playableMatches = matches.filter(m => !m.isBye);
  const readyCount = playableMatches.filter(m => m.homeRoster.length >= 5 && m.awayRoster.length >= 5).length;

  return (
    <>
      <div className="tonight-header">
        <div className="tonight-header__week">Week {currentWeek.week}</div>
        <div className="tonight-header__date">{currentWeek.date}</div>
        <div className="tonight-header__status">{readyCount}/{playableMatches.length} matches roster-ready</div>
      </div>
      {!isViewingActive && <div className="readonly-bar">Viewing past season — scoring disabled</div>}

      {!isManager && myProfile && (
        myMatches.length === 0 ? (
          <div className="empty-state">No match scheduled for your team tonight.</div>
        ) : (
          <div className="card" style={{marginBottom:4}}>
            <div className="card__title">Your Match Tonight</div>
            {myMatches.map(m => (
              <button key={m.idx} className="btn-primary" style={{marginTop:6}} disabled={!isViewingActive || launching===m.pairing.id}
                onClick={()=>goScoreMatch(m)}>
                {launching===m.pairing.id ? "Opening…" : `Score: ${m.homeTeam.name} vs ${m.awayTeam.name}`}
              </button>
            ))}
          </div>
        )
      )}

      {matches.map((match, i) => {
        const bothReady = match.homeRoster.length >= 5 && match.awayRoster.length >= 5;
        if (match.isBye) {
          const byeTeam = match.homeTeam?.isBye ? match.awayTeam : match.homeTeam;
          return (
            <div key={i} className="match-card match-card--bye">
              <div className="match-card__bye-label">BYE — No Match</div>
              <div className="match-card__team-name" style={{textAlign:"center"}}>{byeTeam?.name ?? "—"}</div>
            </div>
          );
        }
        const eligible = isManager || myMatches.some(m => m.idx === match.idx);
        return (
          <div key={i} className="match-card">
            <div className="match-card__venue">{match.homeTeam?.venue ?? "—"}</div>
            <div className="match-card__teams">
              <div className="match-card__team match-card__team--home">
                <span className="match-card__team-name">{match.homeTeam?.name ?? `Team ${match.pairing.home}`}</span>
                <RosterBadge count={match.homeRoster.length} />
              </div>
              <span className="match-card__vs">vs</span>
              <div className="match-card__team match-card__team--away">
                <RosterBadge count={match.awayRoster.length} />
                <span className="match-card__team-name">{match.awayTeam?.name ?? `Team ${match.pairing.away}`}</span>
              </div>
            </div>
            {(match.homeRoster.length > 0 || match.awayRoster.length > 0) && (
              <div className="match-card__rosters">
                <RosterColumn roster={match.homeRoster} side="home" />
                <RosterColumn roster={match.awayRoster} side="away" />
              </div>
            )}
            {isViewingActive && eligible && (
              <button className={`match-card__launch ${bothReady?"match-card__launch--ready":""}`}
                onClick={() => goScoreMatch(match)} disabled={!match.homeTeam||!match.awayTeam||launching===match.pairing.id}>
                {launching===match.pairing.id ? "Opening…" : bothReady ? "▶ Score This Match" : "⚠ Score Anyway (incomplete rosters)"}
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function RosterBadge({ count }) {
  return <span className={`roster-badge ${count>=5?"roster-badge--ready":"roster-badge--warn"}`}>{count}p</span>;
}
function RosterColumn({ roster, side }) {
  return (
    <div className={`roster-col roster-col--${side}`}>
      {Array(5).fill(null).map((_,i) => {
        const p = roster[i];
        return (
          <div key={i} className={`roster-slot ${p?"":"roster-slot--empty"}`}>
            {p ? <><span className="roster-slot__name">{p.name}</span><span className="roster-slot__rating">{p.rating}</span></>
               : <span className="roster-slot__tbd">TBD</span>}
          </div>
        );
      })}
    </div>
  );
}

// ─── History Tab (standings, MVP, match list -> scoresheet) ───────────────────
// ─── Apply Forfeit (deadline-passed makeup resolution) ────────────────────────
// The short team (from the original makeup report) forfeits every table that
// never got played. For each one, a manager picks that team's forfeiting
// player (any member, 0 points) and the other team's receiving player
// (forfeit points per the format/tier table) -- same attribution rule as a
// live in-match forfeit, just applied administratively once the two-week
// makeup deadline has passed.
function ApplyForfeitPanel({ matchRow, onCancel, onDone }) {
  const shortTeam = matchRow.state?.makeup?.shortTeam;
  const receivingSide = shortTeam === "home" ? "away" : "home";
  const shortTeamName = shortTeam === "home" ? matchRow.team_home_name : matchRow.team_away_name;
  const receivingTeamName = receivingSide === "home" ? matchRow.team_home_name : matchRow.team_away_name;
  const remainingSets = (matchRow.state?.sets ?? []).filter(s => !s.complete);

  const [shortRoster, setShortRoster] = useState([]);
  const [receivingRoster, setReceivingRoster] = useState([]);
  const [loading, setLoading] = useState(true);
  const [picks, setPicks] = useState({}); // { [setNum]: { forfeitingPlayer, receivingPlayer } }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const shortTeamId = shortTeam === "home" ? matchRow.team_home_id : matchRow.team_away_id;
    const receivingTeamId = receivingSide === "home" ? matchRow.team_home_id : matchRow.team_away_id;
    Promise.all([db.listRosterForTeam(shortTeamId), db.listRosterForTeam(receivingTeamId)])
      .then(([sr, rr]) => { setShortRoster(sr); setReceivingRoster(rr); setLoading(false); });
  }, [matchRow.id]);

  if (!shortTeam) {
    return (
      <div className="empty-state">
        This match doesn't have a recorded "short" team, so forfeits can't be auto-attributed. Resolve it manually via the Update Weekly League Data importers.
        <div style={{marginTop:10}}><button className="btn-secondary" onClick={onCancel}>← Back</button></div>
      </div>
    );
  }
  if (loading) return <Loader/>;

  const alreadyUsed = new Set([
    ...(matchRow.state?.sets ?? []).filter(s=>s.complete).flatMap(s => [s.playerHome?.num, s.playerAway?.num]),
    ...Object.values(picks).flatMap(p => [p.forfeitingPlayer?.num, p.receivingPlayer?.num]),
  ].filter(Boolean));

  const setPick = (setNum, field, player) => {
    setPicks(prev => ({ ...prev, [setNum]: { ...prev[setNum], [field]: player } }));
  };

  const allPicked = remainingSets.every(s => picks[s.setNum]?.forfeitingPlayer && picks[s.setNum]?.receivingPlayer);

  const submit = async () => {
    setSaving(true);
    const assignments = remainingSets.map(s => ({ setNum: s.setNum, forfeitingPlayer: picks[s.setNum].forfeitingPlayer, receivingPlayer: picks[s.setNum].receivingPlayer }));
    const ok = await db.applyForfeitToRemainingTables(matchRow, assignments);
    setSaving(false);
    if (!ok) { setError("Could not save forfeits. Try again."); return; }
    onDone();
  };

  return (
    <>
      <button className="btn-secondary" onClick={onCancel} style={{marginBottom:12}}>← Back</button>
      <div className="card" style={{borderColor:"#7F1D1D",background:"#2A1010"}}>
        <div className="card__title" style={{color:"#F87171"}}>Apply Forfeit — Deadline Passed</div>
        <div style={{fontSize:12.5,color:"#E0E0E0",lineHeight:1.5}}>
          <strong style={{color:"#F87171"}}>{shortTeamName}</strong> was short players & never completed the makeup. Assign a player from each team for every remaining table — {shortTeamName}'s player gets 0, {receivingTeamName}'s gets the forfeit point value.
        </div>
      </div>

      {remainingSets.map(s => {
        const pick = picks[s.setNum] ?? {};
        const shortAvailable = shortRoster.filter(p => !alreadyUsed.has(p.num) || pick.forfeitingPlayer?.num === p.num);
        const receivingAvailable = receivingRoster.filter(p => !alreadyUsed.has(p.num) || pick.receivingPlayer?.num === p.num);
        const points = pick.receivingPlayer ? db.computeForfeitPoints(
          { format: matchRow.state?.format, weekDate: matchRow.week_date, playoffsStartDate: matchRow.state?.playoffsStartDate },
          pick.receivingPlayer.rating
        ) : null;
        return (
          <div key={s.setNum} className="card">
            <div className="card__title">Table {s.setNum}</div>
            <div className="field">
              <Label>{shortTeamName} — forfeiting player (0 pts)</Label>
              <SearchableOptionSelect options={shortAvailable.map(p=>({value:p.num,label:`${p.name}${p.nickname ? ` "${p.nickname}"` : ""} (${p.rating})`,searchText:`${p.name} ${p.nickname ?? ""} ${p.num}`}))} value={pick.forfeitingPlayer?.num ?? ""} onChange={value=>setPick(s.setNum,"forfeitingPlayer",shortAvailable.find(p=>p.num===value) ?? null)} placeholder="Select forfeiting player…" ariaLabel="Search forfeiting player" />
            </div>
            <div className="field">
              <Label>{receivingTeamName} — receiving player</Label>
              <SearchableOptionSelect options={receivingAvailable.map(p=>({value:p.num,label:`${p.name}${p.nickname ? ` "${p.nickname}"` : ""} (${p.rating})`,searchText:`${p.name} ${p.nickname ?? ""} ${p.num}`}))} value={pick.receivingPlayer?.num ?? ""} onChange={value=>setPick(s.setNum,"receivingPlayer",receivingAvailable.find(p=>p.num===value) ?? null)} placeholder="Select receiving player…" ariaLabel="Search receiving player" />
            </div>
            {points != null && <div style={{fontSize:12,color:"#5FCF9E",fontWeight:700}}>{pick.receivingPlayer.name} credited {points} pts</div>}
          </div>
        );
      })}

      {error && <ErrorMsg>{error}</ErrorMsg>}
      <button className="btn-primary" onClick={submit} disabled={!allPicked || saving}>
        {saving ? "Saving…" : `Apply Forfeit${remainingSets.length!==1?"s":""} & Finalize Match`}
      </button>
    </>
  );
}

function HistoryTab({ divisionId, teams, isManager, playoffsStartDate, myProfile, seasonFormat, seasonLabelText, initialView = "standings", showTabs = true, initialMatchId = null }) {
  const { showAlert, showConfirm } = useAppDialog();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [subTab, setSubTab] = useState(initialView);
  const [matches, setMatches] = useState([]);
  const [standingsAdj, setStandingsAdj] = useState([]);
  const [mvpAdj, setMvpAdj] = useState([]);
  const [officialStandingsResult, setOfficialStandingsResult] = useState(null);
  const [officialMvpResult, setOfficialMvpResult] = useState(null);
  const [rule55AuditData, setRule55AuditData] = useState(null);
  const mvpTieBreakData = rule55AuditData;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedMatch, setSelectedMatch] = useState(null);
  const [resuming, setResuming] = useState(null);
  const [applyingForfeit, setApplyingForfeit] = useState(null);
  const [reopening, setReopening] = useState(null);
  const [showCorrectionLog, setShowCorrectionLog] = useState(false);
  // Manager-only: full rack-by-rack manual match entry (backfilling a paper
  // scoresheet, or any match that wasn't run through Live Entry). See
  // ManualMatchEntry below -- it reuses the exact same SetEntry component
  // Live Entry uses, so scoring math never drifts between the two paths.
  const [manualEntryOpen, setManualEntryOpen] = useState(false);
  // { mode: "pick" | "edit" | "respond", match, set? }
  const [correctionFlow, setCorrectionFlow] = useState(null);
  const [illegalSubstitutionMatch, setIllegalSubstitutionMatch] = useState(null);

  // Rule 8.5: no make-ups are allowed less than seven days before the
  // last scheduled regular-season date. The schedule's playoff start is the
  // next scheduled week, so subtracting 14 days from playoff start yields the
  // same seven-day cutoff from the final regular-season date.
  const makeupDeadline = makeupDeadlineFromPlayoffsStart(playoffsStartDate);
  const isPastDeadline = makeupDeadline ? Date.now() > makeupDeadline.getTime() : false;

  // Same-night check mirrors the server-side rule in reopen_match_for_editing()
  // -- this is just for deciding whether to show the button; the RPC is the
  // real enforcement either way. "Match night" is either the originally
  // scheduled date (week_date, free text, typically M/D/YYYY -- an
  // unparseable value just skips that check rather than guessing) OR the
  // actual calendar date it was confirmed, so a makeup played and confirmed
  // on some other night still counts as that captain's match night.
  const isSameCalendarDay = (d) => {
    const today = new Date();
    return d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  };
  const isMatchNight = (m) => {
    if (m.week_date) {
      const parts = m.week_date.split("/").map(Number);
      if (parts.length >= 3 && !parts.some(n => Number.isNaN(n))) {
        const [mo, d, y] = parts;
        if (isSameCalendarDay(new Date(y, mo - 1, d))) return true;
      }
    }
    if (m.confirmed_at && isSameCalendarDay(new Date(m.confirmed_at))) return true;
    return false;
  };
  const mySlotInMatch = (m) => getCaptainMatchSlot(myProfile, m);
  const isCaptainOfMatch = (m) => !!mySlotInMatch(m);
  const canReopen = (m) => !m.is_makeup_pending && !m.reopened_at && (m.team_home_total!=null || m.team_away_total!=null)
    && (isManager || (isCaptainOfMatch(m) && isMatchNight(m)));
  const canRespondToPending = (m) => !!m.pending_correction
    && (isManager || (isCaptainOfMatch(m) && mySlotInMatch(m) !== m.pending_correction.proposedByTeam));

  const handleReopen = async (m) => {
    setReopening(m.id);
    const { ok, reason } = await db.reopenMatchForEditing(m.id);
    setReopening(null);
    if (!ok) {
      showAlert(reason === "ALREADY_REOPENED"
        ? "This match is already reopened for editing."
        : "This can only be reopened by a captain on match night, or by a league manager afterward.");
      return;
    }
    setSelectedMatch(null);
    setCorrectionFlow({ mode: "pick", match: { ...m, reopened_at: new Date().toISOString() } });
  };
  const handleCancelReopen = async (m) => {
    await db.cancelReopen(m.id);
    setCorrectionFlow(null);
    refresh();
  };

  const resumeMakeup = async (m) => {
    setResuming(m.id);
    const result = await db.resumeMakeupMatch(m);
    setResuming(null);
    if (result?.ok) navigate(`/live?pairing=${m.state?.schedulePairingId}`);
    else showAlert("Could not resume this match — it may be missing its original schedule link.");
  };

  const refresh = () => {
    setLoading(true);
    setLoadError("");
    Promise.all([
      db.listCompletedMatches(divisionId),
      db.listStandingsAdjustments(divisionId, { strict: true }),
      db.listMvpAdjustments(divisionId, { strict: true }),
      db.computeFinalStandings(divisionId).catch(error => ({ error: error?.message || "Official IBA standings could not be validated. Try reloading the report." })),
      isManager ? db.getRule55TieBreakAuditData(divisionId, teams).catch(error => { console.error("Rule 5.5 audit data could not be loaded:", error); return null; }) : Promise.resolve(null),
    ]).then(([m, sa, ma, standingsResult, auditData]) => {
      setMatches(m ?? []);
      setStandingsAdj(sa ?? []);
      setMvpAdj(ma ?? []);
      setOfficialStandingsResult(standingsResult);
      setOfficialMvpResult(db.prepareOfficialMvpStandings(ma ?? []));
      setRule55AuditData(auditData);
    }).catch(e => {
      setLoadError(e?.message || "Unable to load match history.");
      setMatches([]);
      setStandingsAdj([]);
      setMvpAdj([]);
      setOfficialStandingsResult({ error: "Official IBA standings could not be validated. Try reloading the report." });
      setOfficialMvpResult({ error: "Official IBA MVP standings could not be validated. Try reloading the report." });
    }).finally(() => setLoading(false));
  };
  useEffect(refresh, [divisionId, isManager, teams]);

  // Recent Activity can deep-link directly to a saved completed match. Once
  // this division's history is loaded, select that exact row so the existing
  // read-only Scoresheet opens instead of sending the user to a generic list.
  const requestedMatchId = initialMatchId || searchParams.get("match");
  useEffect(() => {
    if (loading || !requestedMatchId || selectedMatch) return;
    const target = matches.find(match => String(match.id) === String(requestedMatchId));
    if (target) {
      setSelectedMatch(target);
      return;
    }

    // The activity link identifies the exact completed match. If the normal
    // division history query did not include it for any reason, fetch that
    // saved row directly rather than leaving the user on the history list.
    db.getCompletedMatch(requestedMatchId).then(match => {
      if (match && String(match.division_id) === String(divisionId)) {
        setSelectedMatch(match);
      }
    }).catch(() => {});
  }, [loading, requestedMatchId, matches, selectedMatch, divisionId]);

  const closeSelectedMatch = () => {
    setSelectedMatch(null);
    if (searchParams.get("match")) {
      const next = new URLSearchParams(searchParams);
      next.delete("match");
      setSearchParams(next);
    }
  };

  if (manualEntryOpen && !seasonFormat) {
    return (
      <div className="tab-content">
        <ErrorMsg>This division is missing its IBA format. Update the division before manually recording a match.</ErrorMsg>
        <button className="btn-secondary" onClick={() => setManualEntryOpen(false)}>Back</button>
      </div>
    );
  }

  if (manualEntryOpen) {
    return (
      <div className="tab-content">
        <style>{liveEntryCss}</style>
        <ManualMatchEntry divisionId={divisionId} teams={teams} format={seasonFormat}
          seasonLabelText={seasonLabelText} playoffsStartDate={playoffsStartDate}
          onCancel={()=>setManualEntryOpen(false)}
          onDone={()=>{ setManualEntryOpen(false); refresh(); }} />
      </div>
    );
  }

  if (illegalSubstitutionMatch) {
    return (
      <div className="tab-content">
        <IllegalSubstitutionPanel match={illegalSubstitutionMatch}
          onCancel={()=>setIllegalSubstitutionMatch(null)}
          onDone={()=>{ setIllegalSubstitutionMatch(null); refresh(); }} />
      </div>
    );
  }

  if (applyingForfeit) {
    return (
      <div className="tab-content">
        <ApplyForfeitPanel matchRow={applyingForfeit} onCancel={()=>setApplyingForfeit(null)}
          onDone={()=>{ setApplyingForfeit(null); refresh(); }} />
      </div>
    );
  }

  if (correctionFlow?.mode === "pick") {
    return (
      <div className="tab-content">
        <SetPicker match={correctionFlow.match}
          onPick={(set)=>setCorrectionFlow({ mode: "edit", match: correctionFlow.match, set })}
          onCancel={()=>handleCancelReopen(correctionFlow.match)} />
      </div>
    );
  }

  if (correctionFlow?.mode === "edit") {
    return (
      <div className="tab-content">
        <SetCorrectionForm match={correctionFlow.match} set={correctionFlow.set} isManager={isManager} myProfile={myProfile}
          onCancel={()=>setCorrectionFlow({ mode: "pick", match: correctionFlow.match })}
          onDone={()=>{ setCorrectionFlow(null); refresh(); }} />
      </div>
    );
  }

  if (correctionFlow?.mode === "respond") {
    return (
      <div className="tab-content">
        <RespondToCorrection match={correctionFlow.match} onDone={()=>{ setCorrectionFlow(null); refresh(); }} />
      </div>
    );
  }

  if (selectedMatch) {
    if (selectedMatch.is_makeup_pending && selectedMatch.team_home_total==null && selectedMatch.team_away_total==null) {
      return (
        <div className="tab-content">
          <button className="btn-secondary" onClick={()=>setSelectedMatch(null)} style={{marginBottom:12}}>← Back</button>
          <div className="card" style={{borderColor:"#92400E",background:"#2A1F00"}}>
            <div className="card__title" style={{color:"#F59E0B"}}>Makeup Pending</div>
            <div style={{fontSize:13,fontWeight:700,color:"#FFF",marginBottom:6}}>{selectedMatch.team_home_name} vs {selectedMatch.team_away_name}</div>
            <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:10}}>{selectedMatch.week_num?`Week ${selectedMatch.week_num} · `:""}{selectedMatch.week_date||""}</div>
            {(() => { const st = selectedMatch.state?.makeup?.shortTeam; const name = st==="home"?selectedMatch.team_home_name:st==="away"?selectedMatch.team_away_name:null;
              return name ? <div style={{fontSize:12.5,color:"#E0E0E0",marginBottom:4}}><strong style={{color:"#F59E0B"}}>{name}</strong> is short players.</div> : null; })()}
            <div style={{fontSize:12.5,color:"#E0E0E0",lineHeight:1.5}}>{selectedMatch.state?.makeup?.reason || "Neither team could field any shooters."}</div>
          </div>
          <div className="empty-state">No tables were played. This match needs to be rescheduled & played in full.</div>
        </div>
      );
    }
    const history = selectedMatch.correction_history ?? [];
    const pending = selectedMatch.pending_correction;
    return (
      <div className="tab-content" style={{padding:0}}>
        {(canReopen(selectedMatch) || selectedMatch.reopened_at || history.length>0) && (
          <div className="card" style={{margin:14,marginBottom:0}}>
            {pending && (
              <div style={{fontSize:12,color:"#F59E0B",fontWeight:700,marginBottom:8}}>
                Set {pending.setNum} correction proposed{pending.proposedByTeam ? ` by ${pending.proposedByTeam==="home" ? selectedMatch.team_home_name : selectedMatch.team_away_name}` : ""} — awaiting confirmation.
              </div>
            )}
            {!pending && selectedMatch.reopened_at && (
              <div style={{fontSize:12,color:"#F59E0B",fontWeight:700,marginBottom:8}}>
                Reopened {new Date(selectedMatch.reopened_at).toLocaleString()} — pick a set below to correct it.
              </div>
            )}
            {history.length>0 && (
              <div style={{fontSize:11,color:"#9A9A9A",marginBottom:8}}>
                {history.length} correction{history.length!==1?"s":""} on record.{" "}
                <button className="btn-icon" style={{display:"inline",width:"auto",padding:"0 4px",color:"#5FCF9E"}} onClick={()=>setShowCorrectionLog(v=>!v)}>
                  {showCorrectionLog?"Hide":"View"}
                </button>
                {showCorrectionLog && (
                  <div style={{display:"flex",flexDirection:"column",gap:4,marginTop:6}}>
                    {history.map((c,i)=>(
                      <div key={i}>{new Date(c.at).toLocaleDateString()} — {c.before?.homeTotal ?? "–"}–{c.before?.awayTotal ?? "–"} → {c.after?.homeTotal ?? "–"}–{c.after?.awayTotal ?? "–"}{c.reason?` (${c.reason})`:""}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div style={{display:"flex",gap:8}}>
              {canReopen(selectedMatch) && (
                <button className="btn-sm" onClick={()=>handleReopen(selectedMatch)} disabled={reopening===selectedMatch.id}>
                  {reopening===selectedMatch.id ? "Opening…" : "Reopen for Editing"}
                </button>
              )}
              {pending && canRespondToPending(selectedMatch) && (
                <button className="btn-sm btn-sm--accent" onClick={()=>{setCorrectionFlow({ mode: "respond", match: selectedMatch }); setSelectedMatch(null);}}>
                  Review Correction
                </button>
              )}
              {!pending && selectedMatch.reopened_at && (isManager || isCaptainOfMatch(selectedMatch)) && (
                <>
                  <button className="btn-sm btn-sm--accent" onClick={()=>{setCorrectionFlow({ mode: "pick", match: selectedMatch }); setSelectedMatch(null);}}>
                    Pick a Set to Correct
                  </button>
                  <button className="btn-sm" onClick={()=>handleCancelReopen(selectedMatch)}>Cancel Reopen</button>
                </>
              )}
            </div>
          </div>
        )}
        <Scoresheet match={selectedMatch} onClose={closeSelectedMatch} />
      </div>
    );
  }

  if (loading) return <Loader/>;
  if (loadError) return <div className="empty-state">{loadError}</div>;

  const standings = officialStandingsResult?.standings ?? [];
  const mvp = officialMvpResult?.standings ?? [];
  const appStandings = db.computeStandings(matches, []);
  const appMvp = db.computeMvp(matches, []);
  const rule55Audit = rule55AuditData ? buildRule55TieBreakAudit({ officialStandings: standings, schedule: rule55AuditData.schedule, standingsHistory: rule55AuditData.standingsHistory, counterSnapshots: rule55AuditData.counterSnapshots }) : [];
  const divisionMvpTieBreakAudit = isManager && rule55AuditData ? buildDivisionMvpTieBreakAudit({ officialMvp: mvp, matches: rule55AuditData.matches ?? matches, schedule: rule55AuditData.schedule ?? [] }) : [];
  return (
    <>
      {showTabs && <div className="sub-tab-bar">
        <button className={`sub-tab ${subTab==="standings"?"sub-tab--active":""}`} onClick={()=>setSubTab("standings")}>Standings</button>
        <button className={`sub-tab ${subTab==="mvp"?"sub-tab--active":""}`} onClick={()=>setSubTab("mvp")}>MVP</button>
        <button className={`sub-tab ${subTab==="matches"?"sub-tab--active":""}`} onClick={()=>setSubTab("matches")}>Matches ({matches.length})</button>
        <button className={`sub-tab ${subTab==="playoffs"?"sub-tab--active":""}`} onClick={()=>setSubTab("playoffs")}>Playoffs</button>
      </div>}

      {subTab==="playoffs" && <PlayoffsHistoryView divisionId={divisionId} teams={teams} />}

      {subTab==="standings" && (
        <>
          <div className="list">
            {officialStandingsResult?.error
              ? <div className="empty-state" style={{border:"none"}}>{officialStandingsResult.error}</div>
              : standings.length === 0 && <div className="empty-state" style={{border:"none"}}>No official IBA standings report has been imported for this division yet.</div>}
            {standings.length > 0 && <div className="list-row__sub" style={{padding:"8px 12px"}}>Official IBA standings{standings[0].reportLabel ? ` · ${standings[0].reportLabel}` : ""}</div>}
            {standings.map(t => (
              <div key={t.teamId} className="list-row"><div className="list-row__body">
                <span className="list-row__id">{t.position ?? "—"}</span>
                <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                  <span className="list-row__name">{t.name}</span>
                  <span className="list-row__sub">{t.setsPlayed == null ? "Sets played unavailable" : `${t.setsPlayed} sets played`}{t.pointsLastWeek == null ? "" : ` · ${t.pointsLastWeek} pts last week`}</span>
                </div><span className="player-rating-badge">{t.totalPoints} pts</span>
              </div></div>
            ))}
          </div>
          {isManager && (
            <div style={{marginTop:18}}>
              <div className="list-row__sub" style={{padding:"8px 12px",fontWeight:700}}>Rule 5.5 tie-break audit · comparison only</div>
              <div className="list-row__sub" style={{padding:"0 12px 8px"}}>Official IBA positions remain unchanged. Missing or incomplete imports are shown as unavailable, not zero.</div>
              {!rule55AuditData ? <div className="empty-state" style={{border:"none"}}>Tie-break audit data could not be loaded.</div> :
                rule55Audit.length === 0 ? <div className="empty-state" style={{border:"none"}}>No teams are currently tied on official IBA total points.</div> :
                <div className="list">{rule55Audit.map(t => {
                  const record = t.recordVsNext ? `${t.recordVsNext.wins}-${t.recordVsNext.losses}-${t.recordVsNext.draws}` : "Unavailable";
                  const value = (v) => v == null ? "Unavailable" : v;
                  return <div key={t.teamId} className="list-row"><div className="list-row__body" style={{alignItems:"flex-start"}}>
                    <span className="list-row__id">{t.position ?? "—"}</span>
                    <div style={{display:"flex",flexDirection:"column",gap:3,flex:1}}>
                      <span className="list-row__name">{t.teamName}</span>
                      <span className="list-row__sub">Tied with {t.tiedWith.join(", ")}</span>
                      <span className="list-row__sub">1. Head-to-head points: {t.headToHeadPoints == null ? (t.headToHeadStatus === "No regular-season head-to-head set found" ? "No head-to-head set found" : "Unavailable") : t.headToHeadPoints}</span>
                      <span className="list-row__sub">2. Regular-season sets won: {value(t.setsWon)}</span>
                      <span className="list-row__sub">3. Points lost to opponents: {value(t.pointsLost)}</span>
                      <span className="list-row__sub">4. Record vs. next team below: {record}</span>
                    </div>
                  </div></div>;
                })}</div>}
            </div>
          )}
          {isManager && (
            <div style={{marginTop:18}}>
              <div className="list-row__sub" style={{padding:"8px 12px",fontWeight:700}}>Rule 5.5 Division MVP tie-break · comparison only</div>
              <div className="list-row__sub" style={{padding:"0 12px 8px"}}>Official IBA MVP rankings and positions are unchanged. Head-to-head points use individual set scoring, excluding team bonuses and MVP ranking bonuses. Opponent averages use ratings recorded on historical scoresheets.</div>
              {!mvpTieBreakData
                ? <div className="empty-state" style={{border:"none"}}>Division MVP tie-break data could not be loaded.</div>
                : divisionMvpTieBreakAudit.length === 0
                  ? <div className="empty-state" style={{border:"none"}}>No tie at the highest official IBA MVP ranking.</div>
                  : divisionMvpTieBreakAudit.map((audit, index) => (
                    <div key={index} className="card" style={{margin:"8px 12px"}}>
                      <div style={{fontSize:12,fontWeight:700,marginBottom:8}}>{audit.explanation}</div>
                      {audit.winnerName && <div className="list-row__sub" style={{fontWeight:700}}>Tie-break winner: {audit.winnerName} · #{audit.winnerNum}</div>}
                      {audit.players.map(player => (
                        <div key={player.num} style={{padding:"7px 0",borderTop:"1px solid var(--border,#333)"}}>
                          <div style={{fontWeight:700,fontSize:13}}>{player.name} · #{player.num}</div>
                          <div className="list-row__sub">Official position: {player.officialPosition ?? "—"} · MVP ranking: {player.officialMvpRanking}</div>
                          <div className="list-row__sub">Head-to-head individual points: {player.headToHeadPoints == null ? player.headToHeadStatus : player.headToHeadPoints} ({player.headToHeadSets} set(s))</div>
                          <div className="list-row__sub">Average opponent rating: {player.averageOpponentRating == null ? player.opponentRatingStatus : player.averageOpponentRating.toFixed(1)} ({player.opponentSets} set(s))</div>
                        </div>
                      ))}
                      <div style={{fontSize:12,fontWeight:700,marginTop:8,color:["single-set-playoff-required","multi-player-review-required","insufficient-data"].includes(audit.outcome)?"#F59E0B":"#5FCF9E"}}>
                        {audit.outcome==="head-to-head-points" ? "Tie-break: head-to-head points" :
                         audit.outcome==="opponent-rating-average" ? "Tie-break: opponent rating average" :
                         audit.outcome==="insufficient-data" ? "Outcome: insufficient data — review the match records" :
                         audit.outcome==="multi-player-review-required" ? "Outcome: multi-player tie requires League Office review" :
                         "Outcome: single-set playoff required"}
                      </div>
                    </div>
                  ))}
            </div>
          )}
          <div style={{marginTop:18}}>
            <div className="list-row__sub" style={{padding:"8px 12px",fontWeight:700}}>App-entered match results · provisional comparison only</div>
            {appStandings.length === 0 ? <div className="empty-state" style={{border:"none"}}>No completed app-entered matches to compare.</div> :
              <div className="list">{appStandings.map((t,i)=><div key={t.teamId} className="list-row"><div className="list-row__body"><span className="list-row__id">{i+1}</span><div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}><span className="list-row__name">{t.name}</span><span className="list-row__sub">{t.wins}-{t.losses} · {t.setsFor}–{t.setsAgainst} sets</span></div><span className="player-rating-badge">{t.totalPoints} pts</span></div></div>)}</div>}
          </div>
        </>
      )}

      {subTab==="mvp" && (
        <>
          <div className="list">
            {officialMvpResult?.error
              ? <div className="empty-state" style={{border:"none"}}>{officialMvpResult.error}</div>
              : mvp.length === 0 && <div className="empty-state" style={{border:"none"}}>No official IBA MVP report has been imported for this division yet.</div>}
            {mvp.length > 0 && <div className="list-row__sub" style={{padding:"8px 12px"}}>Official IBA MVP standings{mvp[0].reportLabel ? ` · ${mvp[0].reportLabel}` : ""}</div>}
            {mvp.map(p => (<div key={p.num} className="list-row"><div className="list-row__body">
              <span className="list-row__id">{p.position ?? "—"}</span>
              <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}><span className="list-row__name">{p.name}</span><span className="list-row__sub">{p.wins}W–{p.losses}L · {p.pointsScored} pts scored</span></div>
              <span className="player-rating-badge">{p.mvpRanking}</span>
            </div></div>))}
          </div>
          <div style={{marginTop:18}}>
            <div className="list-row__sub" style={{padding:"8px 12px",fontWeight:700}}>App-entered match results · provisional comparison only</div>
            {appMvp.length === 0 ? <div className="empty-state" style={{border:"none"}}>No completed app-entered matches to compare.</div> :
              <div className="list">{appMvp.map((p,i)=><div key={p.num} className="list-row"><div className="list-row__body"><span className="list-row__id">{i+1}</span><div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}><span className="list-row__name">{p.name}</span><span className="list-row__sub">{p.wins}W–{p.losses}L · {p.pointsScored} pts scored</span></div><span className="player-rating-badge">{p.mvpRanking}</span></div></div>)}</div>}
          </div>
          {isManager && <SeedMvpImport divisionId={divisionId} onImported={refresh} existingCount={mvpAdj.length} />}
        </>
      )}

      {subTab==="matches" && (
        <>
          {isManager && (
            <button className="btn-sm" onClick={()=>setManualEntryOpen(true)}>
              <Plus size={12}/> Manually Record a Match
            </button>
          )}
        <div className="list">
          {matches.length === 0 && <div className="empty-state" style={{border:"none"}}>No completed matches recorded from Live Entry yet.</div>}
          {matches.map(m => {
            const pastDeadline = m.is_makeup_pending && isPastDeadline;
            return (
              <div key={m.id} className="list-row match-history-row">
                <button className="list-row__body" style={{background:"none",border:"none",textAlign:"left",cursor:"pointer",flex:1}} onClick={()=>setSelectedMatch(m)}>
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1,textAlign:"left"}}>
                    <span className="list-row__name">{m.team_home_name} vs {m.team_away_name}</span>
                    <span className="list-row__sub">{m.week_num?`Week ${m.week_num} · `:""}{m.week_date||""}</span>
                    {pastDeadline && <span className="list-row__sub" style={{color:"#F87171"}}>Past makeup deadline ({makeupDeadline.toLocaleDateString()})</span>}
                    {m.is_makeup_pending && !pastDeadline && makeupDeadline && <span className="list-row__sub" style={{color:"#9A9A9A"}}>Due by {makeupDeadline.toLocaleDateString()}</span>}
                  </div>
                  <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:3}}>
                    {(m.team_home_total!=null || m.team_away_total!=null) && (
                      <span className="player-rating-badge">{m.team_home_total ?? 0}–{m.team_away_total ?? 0}</span>
                    )}
                    {m.is_makeup_pending && <span className="makeup-pending-badge" style={pastDeadline?{color:"#F87171",background:"#2A1010"}:undefined}>{pastDeadline?"Deadline Passed":"Makeup Pending"}</span>}
                    {m.reopened_at && <span className="makeup-pending-badge">Reopened</span>}
                  </div>
                </button>
                {isManager && m.is_makeup_pending && !pastDeadline && (
                  <button className="btn-sm" onClick={()=>resumeMakeup(m)} disabled={resuming===m.id}>
                    {resuming===m.id ? "Loading…" : "Resume Makeup"}
                  </button>
                )}
                {isManager && !m.is_makeup_pending && !m.pending_correction && !m.state?.illegalSubstitution?.decision && (
                  <button className="btn-sm" style={{color:"#F59E0B",borderColor:"#92400E"}} onClick={()=>setIllegalSubstitutionMatch(m)}>
                    Illegal Substitution
                  </button>
                )}
                {isManager && m.is_makeup_pending && pastDeadline && (
                  <button className="btn-sm" style={{color:"#F87171",borderColor:"#7F1D1D"}} onClick={()=>setApplyingForfeit(m)}>
                    Apply Forfeit
                  </button>
                )}
              </div>
            );
          })}
        </div>
        </>
      )}
    </>
  );
}

// ─── Manual Match Entry (manager only) ─────────────────────────────────────
// Records a match with the same fidelity as Live Entry -- full rack-by-rack
// detail per set (innings, safeties, timeouts where the format uses them),
// not just a final score -- for backfilling a paper scoresheet or any match
// that wasn't run through Live Entry. Deliberately reuses SetEntry (the
// exact component Live Entry itself uses for rack entry) rather than a
// second implementation, so win detection/targets/NR handling can never
// drift between the two paths. No coin-flip/draft turn order or dual-phone
// confirm step -- the manager enters both sides directly and saves once.
// Not tied to a schedule_pairing, so this doesn't trigger playoff bracket
// advancement (same as any other manually-entered record).
function emptyManualSets() {
  return Array(5).fill(null).map((_, i) => ({
    setNum: i + 1, playerHome: null, playerAway: null, racks: [], winnerSlot: null, complete: false,
    forfeited: false, forfeitedBy: null, forfeitPoints: null,
  }));
}

function ManualMatchEntry({ divisionId, teams, format, seasonLabelText, playoffsStartDate, onCancel, onDone }) {
  // Generated once, up front -- lets Track a Rack log shot events against a
  // stable id from the very first table entered, even though the actual
  // completed_matches row doesn't exist until "Save Match" at the end. That
  // same id is supplied explicitly as the row's id on save (Postgres
  // accepts a client-supplied uuid for a gen_random_uuid()-default column),
  // so everything logged along the way lines back up with the real match.
  const [matchId] = useState(() => crypto.randomUUID());
  const [homeTeamId, setHomeTeamId] = useState("");
  const [awayTeamId, setAwayTeamId] = useState("");
  const [homeTeamSearch, setHomeTeamSearch] = useState("");
  const [awayTeamSearch, setAwayTeamSearch] = useState("");
  const [homeRoster, setHomeRoster] = useState([]); // full roster, rated + unrated -- filtering happens at render
  const [awayRoster, setAwayRoster] = useState([]);
  const [venue, setVenue] = useState("");
  const [weekDate, setWeekDate] = useState("");
  const [weekNum, setWeekNum] = useState("");
  const [sets, setSets] = useState(emptyManualSets());
  const [activeSet, setActiveSet] = useState(0);
  const [pickingForfeit, setPickingForfeit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Fallback for a roster player who exists but has no rating on file yet
  // (needsRating -- distinct from NR/unrated-but-rated-0-2). Lets the
  // manager enter a rating on the spot rather than being blocked, with the
  // option to also save it as that player's current rating going forward
  // (same manual-entry path the Players & Ratings tab already uses), so
  // this doesn't leave a permanent gap for a player who's clearly playing.
  const [ratingEntry, setRatingEntry] = useState(null); // { side, player }
  const [ratingEntryVal, setRatingEntryVal] = useState("");
  const [saveRatingForward, setSaveRatingForward] = useState(true);
  const [savingRating, setSavingRating] = useState(false);

  const homeTeam = teams.find(t => t.id === homeTeamId);
  const awayTeam = teams.find(t => t.id === awayTeamId);
  const bothTeamsPicked = !!(homeTeamId && awayTeamId && homeTeamId !== awayTeamId);

  useEffect(() => {
    if (!homeTeamId) { setHomeRoster([]); return; }
    db.listRosterForTeam(homeTeamId).then(r => {
      setHomeRoster(r);
      setVenue(v => v || (homeTeam?.venue ?? ""));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeTeamId]);
  useEffect(() => {
    if (!awayTeamId) { setAwayRoster([]); return; }
    db.listRosterForTeam(awayTeamId).then(r => setAwayRoster(r));
  }, [awayTeamId]);

  useEffect(() => { setPickingForfeit(false); setRatingEntry(null); setRatingEntryVal(""); }, [activeSet]);

  const set = sets[activeSet];
  const used = new Set(sets.flatMap(s => [s.playerHome?.num, s.playerAway?.num]).filter(Boolean));
  const availableHomeUnused = homeRoster.filter(p => !used.has(p.num));
  const availableAwayUnused = awayRoster.filter(p => !used.has(p.num));
  const availableHomeRated = availableHomeUnused.filter(p => p.rating != null).slice().sort((a, b) => b.rating - a.rating);
  const availableAwayRated = availableAwayUnused.filter(p => p.rating != null).slice().sort((a, b) => b.rating - a.rating);
  const availableHomeUnrated = availableHomeUnused.filter(p => p.rating == null);
  const availableAwayUnrated = availableAwayUnused.filter(p => p.rating == null);
  const completedCount = sets.filter(s => s.complete).length;

  const updateSet = (idx, updated) => setSets(prev => prev.map((s, i) => (i === idx ? updated : s)));

  const assignPlayer = (side, player) => {
    updateSet(activeSet, {
      ...set, [side === "home" ? "playerHome" : "playerAway"]: { num: player.num, name: player.name, nickname: player.nickname, rating: player.rating },
      racks: [], winnerSlot: null, complete: false, forfeited: false, forfeitedBy: null, forfeitPoints: null,
    });
  };
  const changePlayers = () => {
    updateSet(activeSet, { ...set, playerHome: null, playerAway: null, racks: [], winnerSlot: null, complete: false, forfeited: false, forfeitedBy: null, forfeitPoints: null });
    setPickingForfeit(false);
  };
  const clearForfeit = () => {
    updateSet(activeSet, { ...set, complete: false, winnerSlot: null, forfeited: false, forfeitedBy: null, forfeitPoints: null, racks: [] });
  };
  const applyForfeit = (side) => {
    const forfeitingPlayer = side === "home" ? set.playerHome : set.playerAway;
    const receivingPlayer = side === "home" ? set.playerAway : set.playerHome;
    const receivingSlot = side === "home" ? "away" : "home";
    const points = db.computeForfeitPoints({ format, weekDate, playoffsStartDate }, receivingPlayer.rating);
    updateSet(activeSet, { ...set, racks: [], complete: true, winnerSlot: receivingSlot, forfeited: true, forfeitedBy: side, forfeitPoints: points });
    setPickingForfeit(false);
  };

  // Confirms an inline rating for a roster player who has none on file yet,
  // then assigns them to this table using that rating. Optionally also
  // writes it as a real weekly rating entry (same manual path the Players &
  // Ratings tab uses) so the gap doesn't just get papered over for this one
  // match -- future live/manual entries will see them as rated too.
  const confirmRatingEntry = async () => {
    const val = Number(ratingEntryVal);
    if (!val || val <= 0) { setError("Enter a valid rating."); return; }
    setError("");
    setSavingRating(true);
    if (saveRatingForward) {
      const label = weekDate ? `Manual entry · ${weekDate}` : `Manual entry · ${new Date().toLocaleDateString()}`;
      await db.setPlayerRating(ratingEntry.player.num, todayIsoKey(), label, val, "manual");
      // Reflect it locally too, so the roster list shows them as rated from
      // here on in this session without needing a re-fetch.
      const setter = ratingEntry.side === "home" ? setHomeRoster : setAwayRoster;
      setter(prev => prev.map(p => p.num === ratingEntry.player.num ? { ...p, rating: val } : p));
    }
    setSavingRating(false);
    assignPlayer(ratingEntry.side, { ...ratingEntry.player, rating: val });
    setRatingEntry(null); setRatingEntryVal("");
  };

  const save = async () => {
    setError("");
    if (!bothTeamsPicked) { setError("Pick both teams (they must be different)."); return; }
    if (completedCount === 0) { setError("Enter at least one completed table before saving."); return; }
    setSaving(true);
    const state = {
      matchId: `manual-${Date.now()}`,
      format, venue: venue || "",
      seasonLabel: seasonLabelText || null,
      divisionId, weekNum: weekNum ? Number(weekNum) : null, weekDate: weekDate || null,
      playoffsStartDate: playoffsStartDate || null,
      teamHome: { id: homeTeamId, name: homeTeam?.name ?? "", roster: [] },
      teamAway: { id: awayTeamId, name: awayTeam?.name ?? "", roster: [] },
      sets, coinFlipLoser: null, phase: "archived",
      confirmedHome: true, confirmedAway: true, disputedBy: null, disputeNote: null,
      makeup: null, schedulePairingId: null,
    };
    const homeTotal = sets.filter(s => s.winnerSlot === "home").length;
    const awayTotal = sets.filter(s => s.winnerSlot === "away").length;
    const { homePoints, awayPoints } = db.computeMatchPoints(state);
    const row = {
      id: matchId,
      division_id: divisionId, season_label: seasonLabelText || null,
      week_num: weekNum ? Number(weekNum) : null, week_date: weekDate || null,
      venue: venue || null, format,
      team_home_id: homeTeamId, team_away_id: awayTeamId,
      team_home_name: homeTeam?.name ?? "", team_away_name: awayTeam?.name ?? "",
      team_home_total: homeTotal, team_away_total: awayTotal,
      team_home_points: homePoints, team_away_points: awayPoints,
      state, is_makeup_pending: false,
    };
    const result = await db.saveManualMatch(row);
    setSaving(false);
    if (!result) { setError("Could not save this match. Please try again."); return; }
    onDone();
  };

  // Fallback list for roster players with no rating on file (distinct from
  // NR players, who ARE rated -- just 0-2 -- and already appear in the
  // rated list above with the normal NR handling live scoring already
  // does). Each row expands inline into a one-time rating entry rather than
  // blocking the manager from recording the table at all.
  const renderUnratedSection = (side, list) => {
    if (list.length === 0) return null;
    return (
      <div className="card" style={{ marginTop: 8 }}>
        <div className="card__title">{list.length} player{list.length !== 1 ? "s" : ""} on this roster {list.length !== 1 ? "need" : "needs"} a rating</div>
        <div className="draft-roster-list">
          {list.map(p => (
            <div key={p.num}>
              <button className="draft-roster-row" onClick={() => { setRatingEntry({ side, player: p }); setRatingEntryVal(""); setError(""); }}>
                <span className="draft-roster-row__name">{p.name}{p.nickname ? <span className="player-nickname"> "{p.nickname}"</span> : ""}</span>
                <span className="draft-roster-row__rating" style={{ color: "#F59E0B", background: "#2A2410" }}>No rating</span>
              </button>
              {ratingEntry?.side === side && ratingEntry.player.num === p.num && (
                <div className="card" style={{ margin: "6px 0" }}>
                  <div className="field"><Label>Rating for {p.name}</Label>
                    <input className="input" type="number" value={ratingEntryVal} onChange={e => setRatingEntryVal(e.target.value)} placeholder="Enter rating" autoFocus />
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#9A9A9A", margin: "8px 0" }}>
                    <input type="checkbox" checked={saveRatingForward} onChange={e => setSaveRatingForward(e.target.checked)} />
                    Also save this as {p.name}'s current rating going forward
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn-primary" onClick={confirmRatingEntry} disabled={savingRating || !ratingEntryVal}>
                      {savingRating ? "Saving…" : "Confirm & Add to Table"}
                    </button>
                    <button className="btn-secondary" onClick={() => { setRatingEntry(null); setRatingEntryVal(""); }}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <>
      <button className="btn-secondary" onClick={onCancel} style={{ marginBottom: 12 }}>← Cancel</button>

      <div className="card">
        <div className="card__title">Match Details</div>
        <div className="field"><Label>Home Team</Label>
          <SearchableTeamSelect teams={teams.filter(t => !t.isBye)} value={homeTeamId} onChange={id => { setHomeTeamId(id); if (id && id === awayTeamId) setAwayTeamId(""); }} search={homeTeamSearch} onSearch={setHomeTeamSearch} placeholder="Select home team…" ariaLabel="Search home teams" />
        </div>
        <div className="field"><Label>Away Team</Label>
          <SearchableTeamSelect teams={teams.filter(t => !t.isBye && t.id !== homeTeamId)} value={awayTeamId} onChange={setAwayTeamId} search={awayTeamSearch} onSearch={setAwayTeamSearch} placeholder="Select away team…" ariaLabel="Search away teams" />
        </div>
        <div className="field"><Label>Venue</Label>
          <input className="input" value={venue} onChange={e => setVenue(e.target.value)} placeholder="Venue" />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <div className="field" style={{ flex: 1 }}><Label>Week Date</Label>
            <input className="input" value={weekDate} onChange={e => setWeekDate(e.target.value)} placeholder="M/D/YYYY" />
          </div>
          <div className="field" style={{ flex: 1 }}><Label>Week #</Label>
            <input className="input" type="number" value={weekNum} onChange={e => setWeekNum(e.target.value)} placeholder="Optional" />
          </div>
        </div>
        <div style={{ fontSize: 10.5, color: "#6A6A6A" }}>
          Format: <strong style={{ color: "#E0E0E0" }}>{format}</strong> (from the active season) · Not tied to a scheduled pairing, so this won't trigger playoff bracket advancement.
        </div>
      </div>

      {bothTeamsPicked && (
        <>
          <div className="set-tabs">
            {sets.map((s, i) => (
              <button key={i} className={`set-tab ${i === activeSet ? "set-tab--active" : ""} ${s.complete ? "set-tab--done" : ""}`}
                onClick={() => setActiveSet(i)}>
                {s.complete ? <Check size={10} /> : i + 1}
              </button>
            ))}
          </div>

          {(!set.playerHome || !set.playerAway) && (
            <div className="draft-step">
              {!set.playerHome ? (
                <>
                  <div className="draft-step__banner draft-step__banner--home">{homeTeam?.name} — who played Table {activeSet + 1}?</div>
                  <div className="draft-roster-list">
                    {availableHomeRated.length === 0 && availableHomeUnrated.length === 0 && <div className="empty-state">No available players left on this roster.</div>}
                    {availableHomeRated.map(p => (
                      <button key={p.num} className="draft-roster-row" onClick={() => assignPlayer("home", p)}>
                        <span className="draft-roster-row__name">{p.name}{p.nickname ? <span className="player-nickname"> "{p.nickname}"</span> : ""}</span>
                        <span className="draft-roster-row__rating">{p.rating}</span>
                      </button>
                    ))}
                  </div>
                  {renderUnratedSection("home", availableHomeUnrated)}
                </>
              ) : (
                <>
                  <div className="draft-step__banner draft-step__banner--away">{awayTeam?.name} — who played Table {activeSet + 1}?</div>
                  <div className="draft-roster-list">
                    {availableAwayRated.length === 0 && availableAwayUnrated.length === 0 && <div className="empty-state">No available players left on this roster.</div>}
                    {availableAwayRated.map(p => (
                      <button key={p.num} className="draft-roster-row" onClick={() => assignPlayer("away", p)}>
                        <span className="draft-roster-row__name">{p.name}{p.nickname ? <span className="player-nickname"> "{p.nickname}"</span> : ""}</span>
                        <span className="draft-roster-row__rating">{p.rating}</span>
                      </button>
                    ))}
                  </div>
                  {renderUnratedSection("away", availableAwayUnrated)}
                </>
              )}
            </div>
          )}

          {set.playerHome && set.playerAway && (
            <>
              <div className="card" style={{ textAlign: "center" }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#5FCF9E", marginBottom: 6 }}>Table {activeSet + 1} matchup</div>
                <div className="draft-matchup-display">
                  <span className="draft-matchup-display__home">{set.playerHome.name}</span>
                  <span className="draft-matchup-display__vs">vs</span>
                  <span className="draft-matchup-display__away">{set.playerAway.name}</span>
                </div>
                <button className="btn-sm" style={{ marginTop: 8 }} onClick={changePlayers}>Change Players</button>
              </div>

              <div className="seg-control">
                <button className={`seg-btn ${!set.forfeited ? "seg-btn--active" : ""}`}
                  onClick={() => { if (set.forfeited) clearForfeit(); setPickingForfeit(false); }}>
                  Racks Played
                </button>
                <button className={`seg-btn ${set.forfeited ? "seg-btn--active" : ""}`} onClick={() => setPickingForfeit(true)}>
                  Forfeit
                </button>
              </div>

              {set.forfeited ? (
                <div className="card" style={{ textAlign: "center" }}>
                  <div style={{ fontSize: 12, color: "#9A9A9A", marginBottom: 4 }}>
                    {set.forfeitedBy === "home" ? set.playerHome.name : set.playerAway.name} forfeited — {set.forfeitedBy === "home" ? set.playerAway.name : set.playerHome.name} credited
                  </div>
                  <div style={{ fontSize: 22, fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: "#5FCF9E" }}>{set.forfeitPoints} pts</div>
                </div>
              ) : pickingForfeit ? (
                <div className="card">
                  <div className="card__title">Which player forfeited?</div>
                  <div className="coinflip-choices">
                    <button className="coinflip-btn coinflip-btn--home" onClick={() => applyForfeit("home")}>{set.playerHome.name}</button>
                    <button className="coinflip-btn coinflip-btn--away" onClick={() => applyForfeit("away")}>{set.playerAway.name}</button>
                  </div>
                  <button className="btn-sm" style={{ marginTop: 8 }} onClick={() => setPickingForfeit(false)}>Cancel</button>
                </div>
              ) : (
                <SetEntry set={set} match={{ format, divisionId, teamHome: { id: homeTeamId }, teamAway: { id: awayTeamId } }}
                  contextType="manual_match" contextId={matchId}
                  onUpdateSet={(updated) => updateSet(activeSet, updated)} />
              )}
            </>
          )}

          <div style={{ fontSize: 11, color: "#9A9A9A", textAlign: "center" }}>{completedCount} of 5 tables entered</div>
        </>
      )}

      {error && <ErrorMsg>{error}</ErrorMsg>}
      <button className="btn-primary" onClick={save} disabled={saving || completedCount === 0}>
        {saving ? "Saving…" : `Save Match${completedCount ? ` (${completedCount} table${completedCount !== 1 ? "s" : ""})` : ""}`}
      </button>
    </>
  );
}

// Lets whoever reopened the match pick which of the 5 sets actually needs
// fixing, so only that one gets touched -- the other 4 stay exactly as
// they were scored.
function SetPicker({ match, onPick, onCancel }) {
  const sets = match.state?.sets ?? [];
  return (
    <div className="card">
      <div className="card__title">Which set needs a correction?</div>
      <div style={{fontSize:12.5,color:"#9A9A9A",marginBottom:10}}>{match.team_home_name} vs {match.team_away_name}</div>
      <div className="list">
        {sets.map(s => {
          const homeName = s.playerHome?.name ?? "—";
          const awayName = s.playerAway?.name ?? "—";
          const runHome = (s.racks ?? []).reduce((t,r)=>t+(r.home??0),0);
          const runAway = (s.racks ?? []).reduce((t,r)=>t+(r.away??0),0);
          const winnerName = s.winnerSlot==="home" ? homeName : s.winnerSlot==="away" ? awayName : null;
          const summary = s.forfeited ? `Forfeit — ${winnerName ?? "?"} awarded the set` : winnerName ? `${winnerName} won · ${runHome}–${runAway}` : "Not recorded";
          return (
            <div key={s.setNum} className="list-row" style={{cursor:"pointer"}} onClick={()=>onPick(s)}>
              <div className="list-row__body">
                <div style={{flex:1}}>
                  <div className="list-row__name">Set {s.setNum}: {homeName} vs {awayName}</div>
                  <div className="list-row__sub">{summary}</div>
                </div>
                <ChevronRight size={14} color="#9A9A9A"/>
              </div>
            </div>
          );
        })}
      </div>
      <button className="btn-secondary" onClick={onCancel} style={{marginTop:10}}>Cancel — Don't Reopen</button>
    </div>
  );
}

// The actual correction form for one set -- pre-filled with exactly what
// was tracked (winner, every rack's score), editable in place. A manager
// saves immediately; a captain submits it for the OTHER captain to confirm
// (see RespondToCorrection below), keeping the same both-sides-agree
// guarantee the original score required.
function SetCorrectionForm({ match, set, isManager, myProfile, onCancel, onDone }) {
  const [isForfeit, setIsForfeit] = useState(!!set.forfeited);
  const [winnerSlot, setWinnerSlot] = useState(set.winnerSlot ?? "home");
  const [forfeitedBy, setForfeitedBy] = useState(set.forfeitedBy ?? "away");
  const [forfeitPoints, setForfeitPoints] = useState(set.forfeitPoints ?? 0);
  const [racks, setRacks] = useState((set.racks?.length ? set.racks : [{home:0,away:0}]).map(r => ({ home: r.home ?? 0, away: r.away ?? 0 })));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const homeName = set.playerHome?.name ?? "Home";
  const awayName = set.playerAway?.name ?? "Away";
  const runHome = racks.reduce((t,r)=>t+(Number(r.home)||0),0);
  const runAway = racks.reduce((t,r)=>t+(Number(r.away)||0),0);

  const updateRack = (i, side, val) => setRacks(rs => rs.map((r,idx)=> idx===i ? {...r,[side]:val} : r));
  const addRack = () => setRacks(rs => [...rs, {home:0, away:0}]);
  const removeRack = (i) => setRacks(rs => rs.length>1 ? rs.filter((_,idx)=>idx!==i) : rs);

  const save = async () => {
    setSaving(true); setErr("");
    const updatedSet = isForfeit
      ? { ...set, forfeited: true, forfeitedBy, forfeitPoints: Number(forfeitPoints)||0, winnerSlot: forfeitedBy==="home"?"away":"home", complete: true }
      : { ...set, forfeited: false, forfeitedBy: null, forfeitPoints: null,
          racks: racks.map(r => ({ home: Number(r.home)||0, away: Number(r.away)||0 })), winnerSlot, complete: true };
    let ok;
    if (isManager) {
      ok = await db.applySetCorrectionDirect(match.id, updatedSet, "");
    } else {
      const myTeamIds = getActiveTeamIds(myProfile);
      const mySlot = myTeamIds.includes(match.team_home_id) ? "home" : myTeamIds.includes(match.team_away_id) ? "away" : null;
      ok = await db.proposeSetCorrection(match.id, updatedSet, myProfile.id, mySlot);
    }
    setSaving(false);
    if (!ok) { setErr("Could not save."); return; }
    onDone();
  };

  return (
    <div className="card">
      <div className="card__title">Set {set.setNum}: {homeName} vs {awayName}</div>
      <div className="seg-control" style={{marginBottom:4}}>
        <button className={`seg-btn ${!isForfeit?"seg-btn--active":""}`} onClick={()=>setIsForfeit(false)}>Racks Played</button>
        <button className={`seg-btn ${isForfeit?"seg-btn--active":""}`} onClick={()=>setIsForfeit(true)}>Forfeit</button>
      </div>

      {!isForfeit ? (
        <>
          <div className="field"><Label>Winner</Label>
            <div className="seg-control">
              <button className={`seg-btn ${winnerSlot==="home"?"seg-btn--active":""}`} onClick={()=>setWinnerSlot("home")}>{homeName}</button>
              <button className={`seg-btn ${winnerSlot==="away"?"seg-btn--active":""}`} onClick={()=>setWinnerSlot("away")}>{awayName}</button>
            </div>
          </div>
          <div className="field">
            <Label>Racks ({runHome}–{runAway} total)</Label>
            <div style={{display:"flex",flexDirection:"column",gap:6}}>
              <div style={{display:"flex",gap:6,fontSize:10.5,color:"#6A6A6A",padding:"0 4px"}}>
                <span style={{width:36}}>Rack</span><span style={{flex:1}}>{homeName}</span><span style={{flex:1}}>{awayName}</span>
              </div>
              {racks.map((r,i) => (
                <div key={i} style={{display:"flex",gap:6,alignItems:"center"}}>
                  <span style={{width:36,fontSize:11,color:"#9A9A9A"}}>#{i+1}</span>
                  <input className="edit-input" style={{flex:1}} type="number" value={r.home} onChange={e=>updateRack(i,"home",e.target.value)}/>
                  <input className="edit-input" style={{flex:1}} type="number" value={r.away} onChange={e=>updateRack(i,"away",e.target.value)}/>
                  <button className="btn-icon btn-icon--danger" onClick={()=>removeRack(i)}><Trash2 size={12}/></button>
                </div>
              ))}
              <button className="btn-icon" style={{alignSelf:"flex-start"}} onClick={addRack}><Plus size={12}/></button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="field"><Label>Which side forfeited?</Label>
            <div className="seg-control">
              <button className={`seg-btn ${forfeitedBy==="home"?"seg-btn--active":""}`} onClick={()=>setForfeitedBy("home")}>{homeName}</button>
              <button className={`seg-btn ${forfeitedBy==="away"?"seg-btn--active":""}`} onClick={()=>setForfeitedBy("away")}>{awayName}</button>
            </div>
          </div>
          <div className="field"><Label>Forfeit Points (to the other side)</Label>
            <input className="input" type="number" value={forfeitPoints} onChange={e=>setForfeitPoints(e.target.value)}/>
          </div>
        </>
      )}

      {err && <ErrorMsg>{err}</ErrorMsg>}
      <div style={{display:"flex",gap:8}}>
        <button className="btn-primary" onClick={save} disabled={saving} style={{flex:1}}>
          {saving ? "Saving…" : isManager ? "Save Correction" : "Submit for Other Captain to Confirm"}
        </button>
        <button className="btn-secondary" onClick={onCancel}>Back</button>
      </div>
    </div>
  );
}

// The OTHER captain's (or a manager's) review of a proposed set correction --
// shows what changes, nothing is applied until this is confirmed.
function RespondToCorrection({ match, onDone }) {
  const pc = match.pending_correction;
  const [saving, setSaving] = useState(false);
  const set = (match.state?.sets ?? []).find(s => s.setNum === pc.setNum);
  const homeName = set?.playerHome?.name ?? "Home";
  const awayName = set?.playerAway?.name ?? "Away";
  const oldRunHome = (set?.racks ?? []).reduce((t,r)=>t+(r.home??0),0);
  const oldRunAway = (set?.racks ?? []).reduce((t,r)=>t+(r.away??0),0);
  const newRacks = pc.updatedSet.racks ?? [];
  const newRunHome = newRacks.reduce((t,r)=>t+(r.home??0),0);
  const newRunAway = newRacks.reduce((t,r)=>t+(r.away??0),0);
  const oldWinner = set?.forfeited ? "Forfeit" : set?.winnerSlot==="home" ? homeName : set?.winnerSlot==="away" ? awayName : "—";
  const newWinner = pc.updatedSet.forfeited ? "Forfeit" : pc.updatedSet.winnerSlot==="home" ? homeName : awayName;

  const respond = async (accept) => {
    setSaving(true);
    await db.respondToSetCorrection(match.id, accept);
    setSaving(false);
    onDone();
  };

  return (
    <div className="card">
      <div className="card__title">Correction Proposed — Set {pc.setNum}</div>
      <div style={{fontSize:12.5,color:"#9A9A9A",marginBottom:12}}>{homeName} vs {awayName}</div>
      <div style={{display:"flex",gap:20,marginBottom:12}}>
        <div>
          <div style={{fontSize:10.5,color:"#6A6A6A",marginBottom:2}}>Currently recorded</div>
          <div style={{fontSize:15,fontWeight:700,color:"#E0E0E0"}}>{set?.forfeited ? "Forfeit" : `${oldRunHome}–${oldRunAway}`}</div>
          <div style={{fontSize:11,color:"#9A9A9A"}}>Winner: {oldWinner}</div>
        </div>
        <div>
          <div style={{fontSize:10.5,color:"#6A6A6A",marginBottom:2}}>Proposed</div>
          <div style={{fontSize:15,fontWeight:700,color:"#5FCF9E"}}>{pc.updatedSet.forfeited ? "Forfeit" : `${newRunHome}–${newRunAway}`}</div>
          <div style={{fontSize:11,color:"#9A9A9A"}}>Winner: {newWinner}</div>
        </div>
      </div>
      <div style={{display:"flex",gap:8}}>
        <button className="btn-primary" onClick={()=>respond(true)} disabled={saving} style={{flex:1}}>Confirm Correction</button>
        <button className="btn-secondary" onClick={()=>respond(false)} disabled={saving}>Reject</button>
      </div>
    </div>
  );
}

function IllegalSubstitutionPanel({ match, onCancel, onDone }) {
  const [offendingSide, setOffendingSide] = useState("home");
  const [outcome, setOutcome] = useState("five_set_forfeit");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setSaving(true); setError("");
    const result = await db.applyIllegalSubstitutionDecision(match.id, offendingSide, outcome, reason);
    setSaving(false);
    if (!result?.ok) {
      setError(result?.reason === "ALREADY_DECIDED"
        ? "A Section 8.3 decision has already been recorded for this match."
        : result?.reason === "PLAYER_DATA_INCOMPLETE"
          ? "The archived match is missing player identity/rating data for one or more sets, so the five-set forfeit cannot be applied safely."
          : "The Section 8.3 decision could not be saved.");
      return;
    }
    onDone();
  };

  return (
    <div className="tab-content">
      <button className="btn-secondary" onClick={onCancel} style={{marginBottom:12}}>← Back</button>
      <div className="card">
        <div className="card__title">Section 8.3 — Illegal Substitution</div>
        <div style={{fontSize:12.5,color:"#9A9A9A",marginBottom:12}}>
          {match.team_home_name} vs {match.team_away_name}
          {match.week_num ? " · Week " + match.week_num : ""}
        </div>
        <div className="field">
          <Label>Offending team</Label>
          <select className="input" value={offendingSide} onChange={e=>setOffendingSide(e.target.value)}>
            <option value="home">{match.team_home_name}</option>
            <option value="away">{match.team_away_name}</option>
          </select>
        </div>
        <div className="field">
          <Label>League Management decision</Label>
          <select className="input" value={outcome} onChange={e=>setOutcome(e.target.value)}>
            <option value="five_set_forfeit">Five-set forfeit</option>
            <option value="accept_result">Accept recorded match result</option>
          </select>
        </div>
        <div className="field">
          <Label>Decision notes (optional)</Label>
          <textarea className="input" rows={3} value={reason} onChange={e=>setReason(e.target.value)}
            placeholder="Record the manager's decision/evidence summary if useful." />
        </div>
        <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:12}}>
          This records the League Management decision; it does not determine whether an identity violation occurred.
          Investigation, proof-of-identity, suspension/expulsion, captain discipline, and postseason/prize decisions remain manual.
        </div>
        {error && <ErrorMsg>{error}</ErrorMsg>}
        <div style={{display:"flex",gap:8}}>
          <button className="btn-primary" onClick={submit} disabled={saving}>{saving ? "Saving…" : "Record Section 8.3 Decision"}</button>
          <button className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ─── Standings / MVP seed import (manager-only) ────────────────────────────────
function SeedStandingsImport({ divisionId, teams, onImported, existingCount }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [parsed, setParsed] = useState([]);
  const [parseErr, setParseErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [weekDate, setWeekDate] = useState(todayIsoKey());

  const handleParse = () => { const r = parseStandingsImport(raw); if (!r.length) { setParseErr("No valid rows."); return; } setParseErr(""); setParsed(r); };
  const handleImport = async () => {
    const weekTag = { weekKey: weekDate, label: `As of ${new Date(weekDate+"T00:00:00").toLocaleDateString()}` };
    await db.importStandingsForWeek(divisionId, parsed, teams, weekTag);
    setOpen(false); setRaw(""); setParsed([]); setSaved(true); setTimeout(()=>setSaved(false),1800);
    onImported();
  };

  if (!open) {
    return (
      <button className="btn-sm" onClick={()=>setOpen(true)}>
        <Plus size={12}/> {existingCount>0 ? `Edit imported standings (${existingCount})` : "Import Team Standings"}
      </button>
    );
  }
  return (
    <PasteImporter label="Import team standings" hint="Team# ⇥ Team Name ⇥ Points Last Wk ⇥ Total Points ⇥ Sets Played — paste straight from the Division Standings report"
      raw={raw} setRaw={setRaw} onParse={handleParse} parseErr={parseErr}
      onClear={()=>{setRaw("");setParsed([]);setParseErr("");}}
      preHint={
        <div className="field" style={{marginBottom:8}}>
          <Label>Standings as of</Label>
          <input className="input" type="date" value={weekDate} onChange={e=>setWeekDate(e.target.value)} />
          <div style={{fontSize:10.5,color:"#6A6A6A",marginTop:4}}>Each week's import is kept — re-importing the same date updates that week, a new date adds a new week's snapshot.</div>
        </div>
      }
      preview={parsed.length>0 && <PreviewList rows={parsed.map(r=>({id:r.teamNum, name:r.teamName, sub:`${r.totalPoints} pts · ${r.setsPlayed} sets`}))}/>}
      onImport={parsed.length?handleImport:null} importLabel={`Import ${parsed.length} teams for this week`} saved={saved}/>
  );
}

function SeedMvpImport({ divisionId, onImported, existingCount }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [parsed, setParsed] = useState([]);
  const [parseErr, setParseErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [weekDate, setWeekDate] = useState(todayIsoKey());

  const handleParse = () => { const r = parseMvpImport(raw); if (!r.length) { setParseErr("No valid rows."); return; } setParseErr(""); setParsed(r); };
  const handleImport = async () => {
    const weekTag = { weekKey: weekDate, label: `As of ${new Date(weekDate+"T00:00:00").toLocaleDateString()}` };
    await db.importMvpForWeek(divisionId, parsed, weekTag);
    setOpen(false); setRaw(""); setParsed([]); setSaved(true); setTimeout(()=>setSaved(false),1800);
    onImported();
  };

  if (!open) {
    return (
      <button className="btn-sm" onClick={()=>setOpen(true)}>
        <Plus size={12}/> {existingCount>0 ? `Edit imported MVP stats (${existingCount})` : "Import MVP Standings"}
      </button>
    );
  }
  return (
    <PasteImporter label="Import MVP Standings" hint="Plyr# ⇥ Player Name ⇥ Team# ⇥ Sets Won ⇥ Sets Lost ⇥ Points Scored ⇥ Total MVP Ranking Points — paste straight from the MVP Standings report"
      raw={raw} setRaw={setRaw} onParse={handleParse} parseErr={parseErr}
      onClear={()=>{setRaw("");setParsed([]);setParseErr("");}}
      preview={parsed.length>0 && <PreviewList rows={parsed.map(r=>{
        const audit = db.validateMvpImportRow(r);
        return {id:r.playerNum, name:r.playerName, sub:`${r.wins}W–${r.losses}L · ${r.pointsScored} pts · ${r.mvpRankingPoints} official ranking pts · ${audit.valid ? `${audit.inferredForfeitWins} formula-implied forfeit wins` : "FORMULA REVIEW"}`};
      })}/>}
      preHint={<>
        <div className="field" style={{marginBottom:8}}>
          <Label>MVP stats as of</Label>
          <input className="input" type="date" value={weekDate} onChange={e=>setWeekDate(e.target.value)} />
          <div style={{fontSize:10.5,color:"#6A6A6A",marginTop:4}}>Each week's import is kept — re-importing the same date updates that week, a new date adds a new week's snapshot. IBA's published ranking and position remain authoritative.</div>
        </div>
        {parsed.length > 0 && (() => {
          const audit = db.validateMvpImportRows(parsed);
          return <div style={{fontSize:11,lineHeight:1.5,color:audit.invalidRows.length?"#F59E0B":"#5FCF9E",marginBottom:8}}>
            <strong>Section 5.6 formula check:</strong> {audit.validCount}/{audit.total} rows reconcile; {audit.inferredForfeitWins} formula-implied forfeit wins.
            {audit.invalidRows.length > 0 && <div style={{color:"#F59E0B",marginTop:4}}>{audit.invalidRows.map(row=>`${row.playerName}: ${row.issue}`).join(" ")} Official values will be preserved for review.</div>}
          </div>;
        })()}
      </>}
      onImport={parsed.length?handleImport:null} importLabel={`Import ${parsed.length} players for this week`} saved={saved}/>
  );
}


function SeedPlayoffEligibilityImport({ divisionId, onImported, existingCount }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [parsed, setParsed] = useState(null);
  const [parseErr, setParseErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [asOfDate, setAsOfDate] = useState("");

  const handleParse = () => {
    const result = parsePlayoffEligibilityRoster(raw);
    if (!result?.eligibilityRows?.length) {
      setParseErr(result?.eligibilityParseError || "No eligibility rows found. Paste the IBA Division Playoffs - Roster and Handicap Report.");
      return;
    }
    setParseErr(""); setParsed(result);
    setAsOfDate(result.eligibilityAsOfDate || "");
  };
  const handleImport = async () => {
    if (!parsed?.eligibilityRows?.length || !asOfDate) {
      setParseErr("Confirm the report's Ratings current as of date before importing.");
      return;
    }
    const weekLabel = parsed.eligibilityWeek != null ? `Week ${parsed.eligibilityWeek}` : "Playoffs";
    const result = await db.importPlayoffEligibilityForWeek(divisionId,
      parsed.eligibilityRows.map(row => ({ num: row.num, name: row.name, teamNum: row.teamNum, eligCode: row.eligCode })),
      { weekKey: asOfDate, label: `${weekLabel} · Eligibility as of ${asOfDate}` }
    );
    if (!result?.ok) { setParseErr("The eligibility snapshot could not be saved. Please try again."); return; }
    setOpen(false); setRaw(""); setParsed(null); setParseErr(""); setSaved(true);
    setUnmatchedCount(result.unmatchedCount ?? 0);
    window.setTimeout(() => setSaved(false), 1800);
    await onImported?.();
  };

  if (!open) return (
    <div className="card" style={{marginBottom:12}}>
      <div className="card__title">Official Playoff Eligibility Import</div>
      <button className="btn-sm" onClick={() => setOpen(true)}><Plus size={12}/> {existingCount ? `Update eligibility report (${existingCount} records)` : "Import Playoff Eligibility"}</button>
      {saved && <div style={{fontSize:11,color:"#5FCF9E",marginTop:8}}>Eligibility snapshot saved.</div>}
      {unmatchedCount > 0 && <div style={{fontSize:10.5,color:"#F59E0B",marginTop:6}}>{unmatchedCount} player numbers did not match a known player and remain unverified.</div>}
    </div>
  );

  return (
    <div className="card" style={{marginBottom:12}}>
      <div className="card__title">Official Playoff Eligibility Import</div>
      <PasteImporter label="Import Playoff Eligibility" hint="Paste the IBA Division Playoffs - Roster and Handicap Report. This updates eligibility only; it does not change team rosters or ratings."
        raw={raw} setRaw={value => { setRaw(value); setParsed(null); setParseErr(""); }}
        onParse={handleParse} parseErr={parseErr}
        onClear={() => { setRaw(""); setParsed(null); setParseErr(""); }}
        preHint={<div className="field" style={{marginBottom:8}}>
          <Label>Eligibility as of</Label>
          <input className="input" type="date" value={asOfDate} onChange={event => setAsOfDate(event.target.value)} />
          <div style={{fontSize:10.5,color:"#6A6A6A",marginTop:4}}>The date is read from the report when available; confirm or correct it before saving.</div>
        </div>}
        preview={parsed && <><div style={{fontSize:11,fontWeight:700,color:"#5FCF9E",marginBottom:6}}>{parsed.eligibilityWeek != null ? `Week ${parsed.eligibilityWeek}` : "Playoffs"} · {parsed.eligibilityRows.length} players</div>
          <PreviewList rows={parsed.eligibilityRows.map(row => ({id:row.eligCode,name:row.name,sub:`Team ${row.teamNum} · ${row.teamName}`}))}/></>}
        onImport={parsed?.eligibilityRows?.length && asOfDate ? handleImport : null}
        importLabel={parsed ? `Import ${parsed.eligibilityRows.length} eligibility records` : ""} saved={saved}/>
      <button className="btn-ghost" style={{marginTop:8}} onClick={() => { setOpen(false); setRaw(""); setParsed(null); setParseErr(""); }}>Cancel</button>
    </div>
  );
}

// Read-only view of the latest official IBA eligibility import. Corrections are made
// by importing the official playoff roster through Weekly League Data → Ratings.
function PlayoffEligibilityStatus({ rows, teams = [], rosters = {} }) {
  const [search, setSearch] = useState("");
  const snapshot = db.latestPlayoffEligibilityRows(rows);
  const latest = snapshot[0]?.week_key ?? null;
  const latestLabel = snapshot.find(row => row.label)?.label ?? null;
  const byPlayerNum = Object.fromEntries(snapshot.filter(row => row.player_num).map(row => [row.player_num, row]));
  const reportWeek = latestLabel?.match(/Week\s+\d+/i)?.[0] ?? null;
  const rosterPlayers = teams.flatMap(team => (rosters[team.id] ?? []).map(player => {
    const official = byPlayerNum[player.num] ?? null;
    const code = official?.elig_code ?? null;
    const status = code === "E" ? "Eligible" : ["T", "A", "S"].includes(code) ? "Ineligible" : "Unverified";
    return { ...player, team, official, code, status };
  }));
  const normalizedSearch = search.trim().toLowerCase();
  const visiblePlayers = rosterPlayers.filter(player => !normalizedSearch || [
    player.num, player.name, player.nickname, player.team.teamNum, player.team.name,
    player.code, player.status,
  ].some(value => String(value ?? "").toLowerCase().includes(normalizedSearch)));
  const grouped = teams.map(team => ({
    team,
    players: visiblePlayers.filter(player => player.team.id === team.id),
  })).filter(group => group.players.length);
  const eligibleCount = rosterPlayers.filter(player => player.status === "Eligible").length;
  const ineligibleCount = rosterPlayers.filter(player => player.status === "Ineligible").length;
  const unverifiedCount = rosterPlayers.filter(player => player.status === "Unverified").length;
  const unmatched = snapshot.filter(row => !row.player_num);
  const hasSnapshot = !!latest;

  return (
    <div>
      <div className="card" style={{padding:12,marginBottom:12}}>
        <div className="card__title">Official IBA playoff eligibility</div>
        <div style={{fontSize:12,color:"#BDBDBD",marginTop:4}}>
          {hasSnapshot ? `${reportWeek ? `${reportWeek} · ` : ""}Ratings current as of ${latest}. ${snapshot.length} official player rows in the latest dated snapshot.` : "Eligibility data not yet available. Import the official playoff roster through Update Weekly League Data → Import Ratings."}
        </div>
        <div style={{display:"flex",gap:14,flexWrap:"wrap",fontSize:12,marginTop:9}}>
          <span>Eligible: <strong>{eligibleCount}</strong></span>
          <span>Ineligible: <strong>{ineligibleCount}</strong></span>
          <span>Unverified: <strong>{unverifiedCount}</strong></span>
        </div>
        <div style={{fontSize:11,color:"#AAA",marginTop:7}}>
          These are official IBA codes, not an app-calculated eligibility decision. Only players present in the latest dated report are verified; players missing from it or from the player registry remain Unverified.
        </div>
        {unmatched.length > 0 && <div style={{fontSize:11,color:"#F0C36D",marginTop:7}}>{unmatched.length} report row(s) could not be linked to a known player number. They remain visible below and do not gate player selection.</div>}
      </div>
      <input
        type="search"
        value={search}
        onChange={event => setSearch(event.target.value)}
        placeholder="Search player, number, team, or eligibility code"
        aria-label="Search playoff eligibility"
        style={{width:"100%",boxSizing:"border-box",marginBottom:12}}
      />
      {grouped.length === 0 && <div className="empty-state">{normalizedSearch ? "No roster players match this search." : "No roster players are available for this division yet."}</div>}
      {grouped.map(({ team, players }) => (
        <section key={team.id} style={{marginBottom:16}}>
          <div className="card__title" style={{marginBottom:6}}>Team {team.teamNum} · {team.name}</div>
          <div className="list">
            {players.map(player => (
              <div className="list-row" key={player.num}>
                <div className="list-row__body">
                  <span className="list-row__id">{player.num}</span>
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                    <span className="list-row__name">{player.name}{player.nickname ? ` "${player.nickname}"` : ""}</span>
                    <span className="list-row__sub">Rating {player.rating ?? "NR"} · {player.official?.label ?? (hasSnapshot ? "Not listed in latest report" : "No official report imported")}</span>
                  </div>
                  <span className="player-rating-badge">{player.code ? `${player.code} · ${player.status}` : "Unverified"}</span>
                </div>
                {player.code && <div style={{fontSize:10.5,color:"#AAA",padding:"0 10px 7px 52px"}}>{db.ELIGIBILITY_REASONS[player.code] ?? "Official IBA eligibility code"}</div>}
              </div>
            ))}
          </div>
        </section>
      ))}
      {unmatched.length > 0 && (
        <section style={{marginTop:16}}>
          <div className="card__title" style={{marginBottom:6}}>Unmatched report entries</div>
          <div className="list">
            {unmatched.filter(row => !normalizedSearch || [row.player_name,row.team_num,row.elig_code].some(value => String(value ?? "").toLowerCase().includes(normalizedSearch))).map((row,index) => (
              <div className="list-row" key={row.id ?? `unmatched-${index}`}>
                <div className="list-row__body">
                  <span className="list-row__id">—</span>
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                    <span className="list-row__name">{row.player_name ?? "Unknown player"}</span>
                    <span className="list-row__sub">Team {row.team_num} · {row.label ?? row.week_key}</span>
                  </div>
                  <span className="player-rating-badge">Unverified</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
// ─── Weekly import panel (standings / mvp) for Update Weekly League Data ──────
function WeeklyImportPanel({ divisionId, teams, mode }) {
  const [standingsAdj, setStandingsAdj] = useState([]);
  const [mvpAdj, setMvpAdj] = useState([]);
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);

  const refresh = () => {
    setLoading(true);
    Promise.all([
      db.listCompletedMatches(divisionId),
      db.listStandingsAdjustments(divisionId),
      db.listMvpAdjustments(divisionId),
    ]).then(([m, sa, ma]) => { setMatches(m); setStandingsAdj(sa); setMvpAdj(ma); setLoading(false); });
  };
  useEffect(refresh, [divisionId]);

  if (loading) return <Loader/>;

  if (mode === "standings") {
    const standings = db.computeStandings(matches, standingsAdj);
    return (
      <>
        <div className="list">
          {standings.length===0 && <div className="empty-state" style={{border:"none"}}>No standings yet.</div>}
          {standings.map((t, i) => (
            <div key={t.teamId} className="list-row">
              <div className="list-row__body">
                <span className="list-row__id">{i+1}</span>
                <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                  <span className="list-row__name">{t.name}</span>
                  <span className="list-row__sub">{t.wins}-{t.losses} · {t.setsFor}–{t.setsAgainst} sets</span>
                </div>
                <span className="player-rating-badge">{t.totalPoints} pts</span>
              </div>
            </div>
          ))}
        </div>
        <SeedStandingsImport divisionId={divisionId} teams={teams} onImported={refresh} existingCount={standingsAdj.length} />
      </>
    );
  }

  const mvp = db.computeMvp(matches, mvpAdj);
  return (
    <>
      <div className="list">
        {mvp.length===0 && <div className="empty-state" style={{border:"none"}}>No MVP stats yet.</div>}
        {mvp.map((p, i) => (
          <div key={p.num} className="list-row">
            <div className="list-row__body">
              <span className="list-row__id">{i+1}</span>
              <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                <span className="list-row__name">{p.name}</span>
                <span className="list-row__sub">{p.wins}W–{p.losses}L · {p.pointsScored} pts scored</span>
              </div>
              <span className="player-rating-badge">{p.mvpRanking}</span>
            </div>
          </div>
        ))}
      </div>
      <SeedMvpImport divisionId={divisionId} onImported={refresh} existingCount={mvpAdj.length} />
    </>
  );
}

// ─── Account Settings ─────────────────────────────────────────────────────────
function AccountSettings({ profile, onProfileRefresh }) {
  const { showConfirm } = useAppDialog();
  const [searchParams, setSearchParams] = useSearchParams();
  const identityConnectionsOpen = searchParams.get("identity") === "1";
  const [firstName, setFirstName] = useState(profile.first_name ?? "");
  const [lastName, setLastName] = useState(profile.last_name ?? "");
  const [username, setUsername] = useState(profile.username);
  const [phone, setPhone]       = useState(profile.phone_number ?? "");
  const [playerNum, setPlayerNum] = useState(profile.player_num ?? "");
  const [editingPlayerNum, setEditingPlayerNum] = useState(false);
  const [savingPlayerNum, setSavingPlayerNum] = useState(false);
  const [ibaPlayerNum, setIbaPlayerNum] = useState("");
  const [claimingIbaPlayerNum, setClaimingIbaPlayerNum] = useState(false);
  const [newPassword, setNewPassword]   = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  const [showPw, setShowPw]   = useState(false);
  const [showPw2, setShowPw2] = useState(false);
  const [error, setError]     = useState("");
  const [success, setSuccess] = useState("");
  const [linkCode, setLinkCode] = useState("");
  const [linkCodeBusy, setLinkCodeBusy] = useState(false);
  const [linkCodeMessage, setLinkCodeMessage] = useState("");
  const [accountCodeInput, setAccountCodeInput] = useState("");
  const [accountCodeCopied, setAccountCodeCopied] = useState(false);
  const [accountCodeHasHistory, setAccountCodeHasHistory] = useState(false);
  const [accountCodeBusy, setAccountCodeBusy] = useState(false);
  const [accountCodeMessage, setAccountCodeMessage] = useState("");
  const [accountHistoryPreview, setAccountHistoryPreview] = useState(null);
  const [accountConnectionTasks, setAccountConnectionTasks] = useState([]);
  const [shareHistoryChoices, setShareHistoryChoices] = useState({});
  const [requestHistoryGroupChoices, setRequestHistoryGroupChoices] = useState([]);
  const [linkingLeaguePlayers, setLinkingLeaguePlayers] = useState([]);
  const [generatedLinkCodes, setGeneratedLinkCodes] = useState({});
  const [generatingLinkCode, setGeneratingLinkCode] = useState("");

  const [trackRackPreferences, setTrackRackPreferences] = useState({ trackingProfile: "standard", settings: getTrackARackPresetSettings("standard") });
  const [trackRackPreferencesLoading, setTrackRackPreferencesLoading] = useState(true);
  const [trackRackPreferencesSaving, setTrackRackPreferencesSaving] = useState(false);
  const [trackRackPreferencesMessage, setTrackRackPreferencesMessage] = useState("");
  const [trackRackPreferencesError, setTrackRackPreferencesError] = useState("");
  useEffect(() => {
    let cancelled = false;
    db.getTrackARackPreferences(profile.id).then(row => {
      if (!cancelled && row) setTrackRackPreferences(normalizeTrackARackPreferences(row));
    }).catch(error => {
      if (!cancelled) setTrackRackPreferencesError(error?.message || "Could not load Track-a-Rack preferences.");
    }).finally(() => { if (!cancelled) setTrackRackPreferencesLoading(false); });
    return () => { cancelled = true; };
  }, [profile.id]);
  const chooseTrackRackPreset = preset => {
    setTrackRackPreferences(current => ({ trackingProfile:preset, settings:preset === "custom" ? { ...current.settings } : getTrackARackPresetSettings(preset) }));
    setTrackRackPreferencesMessage("");
  };
  const toggleTrackRackField = (field, checked) => {
    setTrackRackPreferences(current => ({ trackingProfile:"custom", settings:{ ...current.settings, [field]:checked } }));
    setTrackRackPreferencesMessage("");
  };
  const saveTrackRackProfilePreferences = async () => {
    setTrackRackPreferencesSaving(true); setTrackRackPreferencesError(""); setTrackRackPreferencesMessage("");
    try {
      const saved = await db.saveTrackARackPreferences(profile.id, trackRackPreferences);
      setTrackRackPreferences(normalizeTrackARackPreferences(saved));
      setTrackRackPreferencesMessage("Track-a-Rack defaults saved to your profile.");
    } catch (error) { setTrackRackPreferencesError(error?.message || "Could not save Track-a-Rack preferences."); }
    finally { setTrackRackPreferencesSaving(false); }
  };

  const refreshAccountConnectionTasks = async () => {
    try { setAccountConnectionTasks(await db.listAccountConnectionTasks()); }
    catch { setAccountConnectionTasks([]); }
  };
  useEffect(() => { refreshAccountConnectionTasks(); }, [profile.id]);

  const captainTeamIds = getCaptainTeamIds(profile);
  useEffect(() => {
    let cancelled = false;
    const loadEligibleLeaguePlayers = async () => {
      if (profile.role !== "manager" && profile.role !== "captain") {
        setLinkingLeaguePlayers([]);
        return;
      }
      const teams = await db.listAllTeamsWithContext().catch(() => []);
      const eligibleTeams = (teams ?? []).filter(team =>
        !team.isBye && team.isActiveSeason &&
        (profile.role === "manager" || captainTeamIds.includes(team.id))
      );
      const rosters = await Promise.all(eligibleTeams.map(async team => ({
        team,
        players: await db.listRosterForTeam(team.id).catch(() => []),
      })));
      const byNumber = new Map();
      rosters.forEach(({ team, players }) => players.filter(player => !player.hasAccount).forEach(player => {
        if (!byNumber.has(String(player.num))) byNumber.set(String(player.num), { ...player, teamName: team.name });
      }));
      if (!cancelled) setLinkingLeaguePlayers([...byNumber.values()]);
    };
    void loadEligibleLeaguePlayers();
    return () => { cancelled = true; };
  }, [profile.id, profile.role, captainTeamIds.join("|")]);

  const createIbaPlayerInvite = async player => {
    const key = String(player.num);
    setGeneratingLinkCode(key);
    setAccountCodeMessage("");
    const result = await db.createPracticePlayerInviteCode(player.num);
    setGeneratingLinkCode("");
    if (result.code) setGeneratedLinkCodes(current => ({ ...current, [key]: result.code }));
    else setAccountCodeMessage(result.error || "The IBA player invite could not be created.");
  };

  const connectAccountByCode = async () => {
    if (!accountCodeInput.trim()) return;
    setAccountCodeBusy(true);
    setAccountCodeMessage("");
    setAccountHistoryPreview(null);
    if (accountCodeHasHistory) {
      const preview = await db.previewAccountConnectionHistory(accountCodeInput);
      if (preview.error) {
        setAccountCodeBusy(false);
        setAccountCodeMessage(preview.error.includes("ACCOUNT_CODE_NOT_FOUND")
          ? "That Account Code wasn't found. Check the code and try again."
          : preview.error);
        return;
      }
      setAccountHistoryPreview(preview);
      setRequestHistoryGroupChoices([]);
      setAccountCodeBusy(false);
      return;
    }
    await submitAccountCodeConnection(false);
  };

  const submitAccountCodeConnection = async (includeHistory) => {
    setAccountCodeBusy(true);
    setAccountCodeMessage("");
    const result = await db.submitAccountConnection({
      accountCode: accountCodeInput,
      hasExistingHistory: includeHistory,
    });
    setAccountCodeBusy(false);
    if (result.error) {
      const message = result.error.includes("ACCOUNT_CODE_NOT_FOUND")
        ? "That Account Code wasn't found. Check the code and try again."
        : result.error.includes("CANNOT_CONNECT_SELF")
          ? "You can't connect your own account."
          : result.error;
      setAccountCodeMessage(message);
      return;
    }
    if (includeHistory && result.connection_id) {
      const consent = await db.approveAccountConnectionHistoryGroups(
        result.connection_id,
        requestHistoryGroupChoices
      );
      if (consent.error) {
        setAccountCodeBusy(false);
        setAccountCodeMessage("The account connection was created, but history-group consent could not be saved. Please retry from the pending connection task.");
        await refreshAccountConnectionTasks();
        return;
      }
    }
    setAccountCodeInput("");
    setAccountCodeHasHistory(false);
    setAccountHistoryPreview(null);
    setRequestHistoryGroupChoices([]);
    const connectionMessage = result.connection_status === "connected"
      ? (result.history_match_count > 0 ? "Accounts connected and prior Practice history shared." : "Accounts connected.")
      : result.connection_id
        ? (result.history_match_count > 0
          ? `Connection request sent with ${result.history_match_count} possible prior match(es) grouped for review.`
          : "Connection request sent. The other person must approve it.")
        : "";
    setAccountCodeMessage(connectionMessage);
    await refreshAccountConnectionTasks();
  };

  const redeemIbaInviteCode = async () => {
    if (!linkCode.trim()) return;
    setLinkCodeBusy(true);
    setLinkCodeMessage("");
    const result = await db.claimInviteCode(linkCode.trim());
    setLinkCodeBusy(false);
    if (result.error) {
      setLinkCodeMessage(result.error);
      return;
    }
    setLinkCode("");
    setLinkCodeMessage(result.player_num
      ? `Official IBA player identity ${result.player_num} verified.`
      : "IBA invite code redeemed.");
    if (onProfileRefresh) await onProfileRefresh();
  };

  const respondToAccountTask = async (task) => {
    const alreadyConnected = task.task_status === "history_consent";
    const connection = alreadyConnected
      ? { error: null }
      : await db.respondAccountConnection(task.connection_id, true, false);
    if (connection.error) {
      setAccountCodeMessage("That connection request could not be approved.");
    } else {
      const selectedKeys = shareHistoryChoices[task.connection_id] ?? [];
      const consent = await db.approveAccountConnectionHistoryGroups(task.connection_id, selectedKeys);
      setAccountCodeMessage(consent.error
        ? "Accounts connected, but history-group consent could not be saved. Please retry."
        : consent.shared_group_count > 0
          ? `${alreadyConnected ? "History updated." : "Accounts connected."} ${consent.shared_group_count} mutually approved identity group(s) shared.`
          : alreadyConnected
            ? "Your history choices were saved. No additional history was shared."
            : "Accounts connected. No prior history was shared yet.");
    }
    setShareHistoryChoices(current => {
      const next = { ...current };
      delete next[task.connection_id];
      return next;
    });
    await refreshAccountConnectionTasks();
  };
  const declineAccountTask = async (task) => {
    const result = await db.respondAccountConnection(task.connection_id, false);
    if (result.error) setAccountCodeMessage("That connection request could not be declined.");
    await refreshAccountConnectionTasks();
  };


  const [allTeamsForManager, setAllTeamsForManager] = useState(null);
  const [teamSearch, setTeamSearch] = useState("");
  const [savingTeam, setSavingTeam] = useState(false);
  const [savingMembershipId, setSavingMembershipId] = useState("");

  useEffect(() => {
    if (profile.role === "manager") db.listAllTeamsWithContext().then(setAllTeamsForManager);
  }, [profile.role]);

  const activeMemberships = profile.team_memberships ?? [];
  const pickableTeams = (allTeamsForManager ?? [])
    .filter(t => !t.isBye && t.isActiveSeason && !activeMemberships.some(m => m.team_id === t.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const visiblePickableTeams = pickableTeams.filter(t =>
    `${t.name} ${t.context ?? ""}`.toLowerCase().includes(teamSearch.trim().toLowerCase())
  );

  const saveOwnTeam = async (teamId) => {
    if (!teamId) return;
    setSavingTeam(true);
    const result = await db.addOwnTeamMembership(teamId);
    setSavingTeam(false);
    if (!result.ok) { setError("Could not add that team to your profile."); return; }
    setError(""); setSuccess("Team added to your profile."); setTimeout(() => setSuccess(""), 2500);
    if (onProfileRefresh) await onProfileRefresh();
  };

  const removeOwnTeam = async (membership) => {
    const teamName = membership.teams?.name ?? "this team";
    if (!await showConfirm(`Remove ${teamName} from your profile? This ends the active membership but does not delete roster or match history.`, { title: "Remove Team", confirmLabel: "Remove Team" })) return;
    setSavingMembershipId(membership.id);
    setError("");
    const result = await db.removeOwnTeamMembership(membership.team_id);
    setSavingMembershipId("");
    if (!result.ok) {
      setError(result.reason === "MEMBERSHIP_NOT_FOUND"
        ? "That team membership is no longer active. Refresh your profile and try again."
        : "Could not remove that team from your profile.");
      return;
    }
    setSuccess("Team removed from your profile.");
    setTimeout(() => setSuccess(""), 2500);
    if (onProfileRefresh) await onProfileRefresh();
  };

  const saveFullName = async () => {
    if (!firstName.trim() || !lastName.trim()) { setError("First and last name are required."); return; }
    const result = await db.updateOwnFullName(profile.id, firstName.trim(), lastName.trim());
    if (!result.ok) {
      setError(result.message?.includes("PLAYER_NAME_MISMATCH")
        ? "Your name must match the canonical IBA player name linked to this account. Ask your captain or league manager to correct an inaccurate roster name."
        : "Could not update your name. Check both fields and try again.");
      return;
    }
    setError(""); setSuccess("Full name updated."); setTimeout(() => setSuccess(""), 2500);
    if (onProfileRefresh) await onProfileRefresh();
  };
  const saveUsername = async () => {
    if (!username.trim()) { setError("Username required."); return; }
    if (username.trim() !== profile.username && await db.isUsernameTaken(username.trim())) { setError("Username taken."); return; }
    const ok = await db.updateOwnUsername(profile.id, username.trim());
    if (!ok) { setError("Could not update username."); return; }
    setError(""); setSuccess("Username updated."); setTimeout(()=>setSuccess(""),2500);
  };
  const savePhone = async () => {
    if (phone.trim() && phone.replace(/\D/g,"").length < 10) { setError("Enter a valid phone number."); return; }
    const ok = await db.updateOwnPhone(profile.id, phone.trim());
    if (!ok) { setError("Could not update phone number."); return; }
    setError(""); setSuccess("Phone number updated."); setTimeout(()=>setSuccess(""),2500);
    if (onProfileRefresh) await onProfileRefresh();
  };
  const savePlayerNum = async () => {
    setSavingPlayerNum(true);
    const result = await db.setOwnPlayerNumber(playerNum.trim());
    setSavingPlayerNum(false);
    if (!result.ok) {
      setError(result.reason === "not_found" ? "We don't recognize that player number yet."
        : result.reason === "already_claimed" ? "That player number is already linked to another account."
        : result.reason === "name_mismatch" ? "Your first and last name must match the IBA player record for this number."
        : "Could not update player number.");
      return;
    }
    setError(""); setSuccess("Player number updated."); setTimeout(()=>setSuccess(""),2500);
    setEditingPlayerNum(false);
    if (onProfileRefresh) await onProfileRefresh();
  };
  const claimIbaPlayerNumber = async () => {
    if (!ibaPlayerNum.trim()) return;
    setClaimingIbaPlayerNum(true);
    const result = await db.claimOwnIbaPlayerNumber(ibaPlayerNum.trim());
    setClaimingIbaPlayerNum(false);
    if (!result.ok) {
      setError(result.reason === "not_found" ? "We couldn't find that IBA Player ID in the league records."
        : result.reason === "already_claimed" ? "That IBA Player ID is already connected to another account. Contact the league manager if this is an error."
        : result.reason === "already_linked" ? "Your account is already connected to a different IBA Player ID."
        : result.reason === "name_mismatch" ? "Your profile first and last name don't match the imported IBA player record. Check your name or use the verification option below."
        : "We couldn't verify that IBA player identity.");
      return;
    }
    setIbaPlayerNum("");
    setError(""); setSuccess("Your IBA player identity is connected. Your current roster memberships have been added."); setTimeout(()=>setSuccess(""),3500);
    if (onProfileRefresh) await onProfileRefresh();
  };
  const copyAccountCode = async () => {
    if (!profile.account_code) return;
    try {
      await navigator.clipboard.writeText(profile.account_code);
      setAccountCodeCopied(true);
      window.setTimeout(() => setAccountCodeCopied(false), 2200);
    } catch {
      setAccountCodeMessage("Could not copy the Account Code. Please select and copy it manually.");
    }
  };
  const savePassword = async () => {
    if (newPassword.length < 6) { setError("New password must be 6+ characters."); return; }
    if (newPassword !== newPassword2) { setError("Passwords don't match."); return; }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) { setError(error.message); return; }
    setNewPassword(""); setNewPassword2("");
    setError(""); setSuccess("Password updated."); setTimeout(()=>setSuccess(""),2500);
  };

  if (identityConnectionsOpen) {
    return (
      <div className="settings-page">
        <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12}}>
          <button type="button" className="btn-icon" onClick={() => setSearchParams(prev => { const next = new URLSearchParams(prev); next.delete("identity"); return next; }, { replace: true })} aria-label="Back to Profile"><ArrowLeft size={17}/></button>
          <div style={{fontSize:18,fontWeight:800,color:"#F0F0F0"}}>Identity &amp; Connections</div>
        </div>
      <div className="card">
        <div style={{fontSize:12,fontWeight:700,color:"#E0E0E0",marginBottom:8}}>Account Connections</div>
        <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Connect another player's app account. IBA Player ID linking is separate and optional.</div>
        <div style={{border:"1px solid #3A3A3A",borderRadius:12,padding:"16px 12px",background:"#141414",textAlign:"center",marginBottom:12}}>
          <div style={{fontSize:10.5,fontWeight:700,letterSpacing:1.2,color:"#9A9A9A",marginBottom:8}}>YOUR ACCOUNT CODE</div>
          <div style={{fontSize:25,fontWeight:800,letterSpacing:3,color:"#F0F0F0",fontVariantNumeric:"tabular-nums",marginBottom:12}}>{profile.account_code || "Available after migration"}</div>
          {profile.account_code && <button type="button" className="btn-secondary" style={{width:"100%"}} onClick={copyAccountCode} aria-live="polite">{accountCodeCopied ? <><Check size={15}/> Copied!</> : <><Copy size={15}/> Copy Account Code</>}</button>}
        </div>
        <div style={{marginTop:10,padding:"14px 12px",border:"1px solid #3A3A3A",borderRadius:12,background:"#141414",textAlign:"center"}}>
          <div style={{fontSize:10.5,fontWeight:700,letterSpacing:1.2,color:"#9A9A9A",marginBottom:9}}>OTHER PLAYER'S ACCOUNT CODE</div>
          <div style={{padding:"12px",border:"1px solid #2E2E2E",borderRadius:10,background:"#121212",display:"flex",flexDirection:"column",alignItems:"center",gap:9}}>
            <input className="input" value={accountCodeInput} onChange={e=>setAccountCodeInput(e.target.value.toUpperCase())} placeholder="Enter Account Code" autoCapitalize="characters" style={{textAlign:"center",textTransform:"uppercase",maxWidth:"100%"}} />
            {accountCodeInput.trim() && <>
              <button className="btn-secondary" style={{width:"100%"}} onClick={connectAccountByCode} disabled={accountCodeBusy}>
                {accountCodeBusy?"Submitting…":"Connect Account"}
              </button>
              <label style={{display:"flex",flexDirection:"column",alignItems:"center",gap:7,maxWidth:300,fontSize:11.5,color:"#B8B8B8",lineHeight:1.45,textAlign:"center"}}>
                <input type="checkbox" checked={accountCodeHasHistory} onChange={e=>setAccountCodeHasHistory(e.target.checked)} />
                We have played Practice matches before. Look for likely prior matches and ask the other person to confirm the identity groups before sharing.
              </label>
            </>}
          </div>
        </div>
        {accountHistoryPreview && <div style={{marginTop:10,padding:9,border:"1px solid #3A3A3A",borderRadius:8,background:"#141414"}}>
          <div style={{fontSize:12,fontWeight:700,color:"#E0E0E0"}}>Review possible prior Practice history</div>
          <div style={{fontSize:11,color:"#9A9A9A",lineHeight:1.45,marginTop:4}}>These are candidate identity groups, not confirmed matches. No history is shared until both accounts confirm. Review the groups before continuing.</div>
          {(accountHistoryPreview.groups ?? []).length === 0
            ? <div style={{fontSize:11,color:"#9A9A9A",marginTop:7}}>No likely prior Practice history was found. You can still connect the accounts.</div>
            : (accountHistoryPreview.groups ?? []).map(group => <div key={group.identity_key} style={{padding:"7px 0",borderTop:"1px solid #292929",marginTop:6}}>
                <label style={{display:"flex",alignItems:"center",gap:7,fontSize:11,color:"#D0D0D0"}}><input type="checkbox" checked={requestHistoryGroupChoices.includes(group.identity_key)} onChange={e=>setRequestHistoryGroupChoices(current=>e.target.checked?[...current,group.identity_key]:current.filter(key=>key!==group.identity_key))} /><strong>{group.identity_name}</strong><span style={{marginLeft:"auto"}}>{group.match_count} {group.match_count === 1 ? "match" : "matches"}</span></label>
                {(group.examples ?? []).map(example => <div key={example.practice_game_id} style={{display:"flex",justifyContent:"space-between",fontSize:10,color:"#888",paddingTop:3}}>
                  <span>{example.played_at ? new Date(example.played_at).toLocaleDateString() : "Date unavailable"}</span><span>{example.my_score ?? 0}–{example.opponent_score ?? 0}</span>
                </div>)}
              </div>)}
          <div style={{fontSize:10.5,color:"#9A9A9A",marginTop:7}}>Select only the identity groups you approve sharing. The other account must independently approve each same group. You can continue without selecting any.</div>
          <div style={{display:"flex",gap:7,marginTop:9}}>
            <button className="btn-secondary" style={{flex:1}} onClick={() => { setAccountHistoryPreview(null); setAccountCodeHasHistory(false); }}>Back</button>
            <button className="btn-primary" style={{flex:1}} onClick={() => submitAccountCodeConnection(true)} disabled={accountCodeBusy}>Continue</button>
          </div>
        </div>}
        {accountCodeMessage && <div className="success-msg" role="status" style={{marginTop:8}}>{accountCodeMessage}</div>}
        {accountConnectionTasks.length > 0 && <div style={{marginTop:12}}>
          <div className="form-label">Pending Account Tasks</div>
          {accountConnectionTasks.map(task => <div key={task.task_id} className="list-row" style={{alignItems:"center",gap:8}}>
            <div className="list-row__body">
              <div className="list-row__name">Account connection · {task.other_name || "Player"}</div>
              <div className="list-row__sub">{task.direction === "incoming"
                ? (task.match_count > 0 ? `${task.match_count} possible prior match(es) found` : "This player wants to connect with you")
                : "Waiting for their approval"}</div>
              {(task.direction === "incoming" || task.task_status === "history_consent") && task.match_count > 0 && <>
                <div style={{marginTop:7,padding:"7px 8px",borderRadius:7,background:"#141414",border:"1px solid #2A2A2A"}}>
                  <div style={{fontSize:10.5,color:"#D0D0D0",fontWeight:700,marginBottom:5}}>Possible prior player identities</div>
                  <div style={{fontSize:10,color:"#888",lineHeight:1.4,marginBottom:6}}>Matches are grouped by the saved opponent identity. Review these groups rather than approving games one at a time.</div>
                  {(task.history_preview ?? []).map(group => <div key={group.identity_key} style={{padding:"6px 0",borderTop:"1px solid #292929"}}>
                    <label style={{display:"flex",alignItems:"center",gap:7,fontSize:11,color:"#D0D0D0"}}>
                      <input type="checkbox" checked={(shareHistoryChoices[task.connection_id] ?? []).includes(group.identity_key)} onChange={e=>setShareHistoryChoices(current=>({...current,[task.connection_id]:e.target.checked?[...(current[task.connection_id] ?? []),group.identity_key]:(current[task.connection_id] ?? []).filter(key=>key!==group.identity_key)}))} />
                      <strong>{group.identity_name || "Practice opponent"}</strong>
                      <span style={{marginLeft:"auto",flexShrink:0,color:"#A8A8A8"}}>{group.match_count} {group.match_count === 1 ? "match" : "matches"}</span>
                    </label>
                    {(group.examples ?? []).map(example => <div key={example.practice_game_id} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:10,color:"#888",padding:"3px 0"}}>
                      <span>{example.played_at ? new Date(example.played_at).toLocaleDateString() : "Date unavailable"}{example.game_type ? ` · ${example.game_type}` : ""}</span>
                      <span style={{flexShrink:0,color:"#B8B8B8",fontVariantNumeric:"tabular-nums"}}>{example.my_score ?? 0}–{example.opponent_score ?? 0}</span>
                    </div>)}
                  </div>)}
                </div>
                <div style={{fontSize:10.5,color:"#9A9A9A",marginTop:7}}>Only groups you select and the other account independently selects will be shared. You can connect without sharing prior history.</div>
              </>}
            </div>
            {task.direction === "incoming" || task.task_status === "history_consent" ? <div style={{display:"flex",gap:5}}>
              <button className="btn-icon btn-icon--confirm" onClick={() => respondToAccountTask(task)} aria-label={task.task_status === "history_consent" ? "Save history choices" : "Approve account connection"}>{task.task_status === "history_consent" ? "Save" : "Connect"}</button>
              {task.task_status !== "history_consent" && <button className="btn-icon" onClick={() => declineAccountTask(task)}>Decline</button>}
            </div> : <span className="list-row__sub">Pending</span>}
          </div>)}
        </div>}
        <div style={{borderTop:"1px solid #2A2A2A",margin:"14px 0"}} />
        <div style={{border:"1px solid #3A3A3A",borderRadius:12,padding:"14px 12px",background:"#141414",textAlign:"center"}}>
          <div style={{fontSize:10.5,fontWeight:700,letterSpacing:1.2,color:"#9A9A9A",marginBottom:9}}>YOUR IBA PLAYER ID</div>
          <div style={{padding:"12px",border:"1px solid #2E2E2E",borderRadius:10,background:"#121212",display:"flex",flexDirection:"column",alignItems:"center",gap:9}}>
            {profile.player_num ? (
              <>
                <div style={{fontSize:25,fontWeight:800,letterSpacing:3,color:"#F0F0F0",fontVariantNumeric:"tabular-nums"}}>{profile.player_num}</div>
                <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,textAlign:"center"}}>
                  <span style={{color:"#5FCF9E",fontWeight:700}}>Connected</span> · This is your league-wide player identity across all teams.
                </div>
              </>
            ) : (
              <>
                <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,textAlign:"center",marginBottom:2}}>
                  If you play in the IBA, enter the Player ID shown on your league roster or ratings. We'll compare it with the imported league record and your profile name. If both match and the ID is unclaimed, we'll connect it automatically. Practice-only players can leave this blank.
                </div>
                <div className="field" style={{width:"100%",alignItems:"center"}}>
                  <Label>IBA Player ID</Label>
                  <input className="input" value={ibaPlayerNum} onChange={e=>setIbaPlayerNum(e.target.value)} placeholder="Enter your IBA Player ID" style={{textAlign:"center",maxWidth:"100%"}} />
                  {ibaPlayerNum.trim() && <button className="btn-secondary" style={{width:"100%"}} onClick={claimIbaPlayerNumber} disabled={claimingIbaPlayerNum}>{claimingIbaPlayerNum?"Verifying…":"Connect"}</button>}
                </div>
                <div style={{fontSize:10.5,color:"#777",lineHeight:1.5,marginTop:2,textAlign:"center"}}>If the name doesn't match, the connection won't be automatic. You can use the verification option below or ask the league manager to correct an inaccurate league record.</div>
              </>
            )}
          </div>
        </div>
        {!profile.player_num && <details style={{marginTop:10}}>
          <summary style={{fontSize:11.5,color:"#B8B8B8",cursor:"pointer"}}>Need help verifying your IBA identity?</summary>
          <div className="field" style={{marginTop:8}}>
            <Label>Captain-issued verification code</Label>
            <div style={{display:"flex",gap:8}}>
              <input className="input input--code" value={linkCode} onChange={e=>setLinkCode(e.target.value.toUpperCase())} placeholder="Enter verification code" autoCapitalize="characters" />
              <button className="btn-secondary" onClick={redeemIbaInviteCode} disabled={!linkCode.trim()||linkCodeBusy}>{linkCodeBusy?"Checking…":"Verify"}</button>
            </div>
            {linkCodeMessage && <div className="success-msg" role="status" style={{marginTop:8}}>{linkCodeMessage}</div>}
          </div>
        </details>}
        {(profile.role === "manager" || profile.role === "captain") && linkingLeaguePlayers.length > 0 && (
          <div style={{marginTop:12,paddingTop:12,borderTop:"1px solid #2A2A2A"}}>
            <div style={{padding:"14px 12px",border:"1px solid #3A3A3A",borderRadius:12,background:"#141414",textAlign:"center"}}>
              <div style={{fontSize:12,fontWeight:700,color:"#E0E0E0",marginBottom:8}}>ISSUE AN IBA PLAYER LINKING CODE</div>
              <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,textAlign:"center",marginBottom:10}}>For a player already on an IBA roster who needs to connect their existing player identity to their own account. This does not connect two accounts or share Practice history by itself.</div>
              {linkingLeaguePlayers.map(player => {
                const key = String(player.num);
                return <div key={key} className="list-row">
                  <div className="list-row__body" style={{textAlign:"left"}}>
                    <span className="list-row__name">{player.name}</span>
                    <span className="list-row__sub">Player {player.num} · {player.teamName}</span>
                  </div>
                  {generatedLinkCodes[key]
                    ? <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(generatedLinkCodes[key])}>Copy {generatedLinkCodes[key]}</button>
                    : <button className="btn-icon" onClick={() => createIbaPlayerInvite(player)} disabled={generatingLinkCode === key}>{generatingLinkCode === key ? "…" : "Generate"}</button>}
                </div>;
              })}
            </div>
          </div>
        )}
        {profile.role === "manager" && (
          <div style={{marginTop:12,paddingTop:12,borderTop:"1px solid #2A2A2A"}}>
            <div style={{padding:"14px 12px",border:"1px solid #3A3A3A",borderRadius:12,background:"#141414",textAlign:"center"}}>
              <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:9}}>Manager-only correction for your own player-number link.</div>
              <div style={{display:"flex",flexDirection:"column",gap:9,alignItems:"stretch"}}>
                <input className="input" type="text" inputMode="numeric" pattern="[0-9]*" value={playerNum} onFocus={()=>setEditingPlayerNum(true)} onChange={e=>setPlayerNum(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Your league player number" style={{textAlign:"center"}}/>
                {editingPlayerNum && <div style={{display:"flex",gap:8}}>
                  <button className="btn-secondary" style={{flex:1}} onClick={()=>{setPlayerNum(profile.player_num ?? "");setEditingPlayerNum(false);}} disabled={savingPlayerNum}>Cancel</button>
                  <button className="btn-secondary" style={{flex:1}} onClick={savePlayerNum} disabled={savingPlayerNum||playerNum.trim()===(profile.player_num ?? "")}>{savingPlayerNum?"Saving…":"Save Player Number"}</button>
                </div>}
              </div>
            </div>
          </div>
        )}
      </div>
      </div>
    );
  }

  return (
    <>
      <div className="settings-who"><RolePill role={profile.role}/><span className="settings-username">{profile.username}</span></div>
      <div className="card">
        <div className="card__title">Full Name</div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
          <div className="field"><Label>First Name</Label><input className="input" value={firstName} onChange={e=>setFirstName(e.target.value)} autoComplete="given-name" /></div>
          <div className="field"><Label>Last Name</Label><input className="input" value={lastName} onChange={e=>setLastName(e.target.value)} autoComplete="family-name" /></div>
        </div>
        <button className="btn-secondary" onClick={saveFullName} disabled={!firstName.trim() || !lastName.trim() || (firstName.trim()===profile.first_name && lastName.trim()===profile.last_name)}>Save Full Name</button>
        <div style={{fontSize:10.5,color:"#777",marginTop:6}}>Your full name is used to verify your IBA player identity and identify participants in linked Practice history.</div>
      </div>
      <div className="card">
        <div className="card__title">Identity &amp; Connections</div>
        <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:10}}>Manage your Account Code, connected app accounts, Practice history sharing, and IBA player identity.</div>
        <button type="button" className="btn-secondary" style={{width:"100%"}} onClick={() => setSearchParams(prev => { const next = new URLSearchParams(prev); next.set("identity", "1"); return next; })}>
          Manage Identity &amp; Connections <ChevronRight size={15}/>
        </button>
      </div>
      <div className="card">
        <div className="card__title">Username</div>
        <div className="field"><input className="input" value={username} onChange={e=>setUsername(e.target.value)} autoCapitalize="none"/></div>
        <button className="btn-secondary" onClick={saveUsername} disabled={username.trim()===profile.username||!username.trim()}>Save Username</button>
      </div>
      <div className="card">
        <div className="card__title">Phone Number</div>
        <div className="field"><input className="input" type="tel" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="(555) 555-5555"/></div>
        <button className="btn-secondary" onClick={savePhone} disabled={phone.trim()===(profile.phone_number ?? "")}>Save Phone Number</button>
      </div>
      <div className="card">
        <div className="card__title">My Teams</div>
        <div style={{fontSize:10.5,color:"#6A6A6A",marginBottom:8}}>
          Your league access is no longer tied to one team. You can belong to multiple teams at the same time, including teams in different divisions or nights.
        </div>
        {activeMemberships.length === 0 ? (
          <div className="readonly-bar" style={{marginBottom:8}}>No active team memberships are linked to your profile.</div>
        ) : (
          <div style={{display:"flex",flexDirection:"column",gap:7,marginBottom:10}}>
            {activeMemberships.map(m => {
              const team = m.teams;
              const division = team?.divisions;
              const season = division?.seasons;
              return (
                <div key={m.id} style={{background:"#141414",border:"1px solid #2A2A2A",borderRadius:9,padding:"9px 10px",display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}>
                  <div style={{minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:12,color:"#E0E0E0"}}>{team?.name ?? "Team"}</div>
                    <div style={{fontSize:10.5,color:"#8A8A8A",marginTop:3}}>
                      {division?.name ? `${division.name} · ` : ""}{season ? `${division?.format || "Format unavailable"} · ${division?.day || "Day unavailable"} · ${season.year}` : "Season unavailable"}
                    </div>
                  </div>
                  {profile.role === "manager" && (
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{flexShrink:0,padding:"6px 9px",fontSize:10.5}}
                      onClick={() => removeOwnTeam(m)}
                      disabled={savingTeam || !!savingMembershipId}
                    >
                      {savingMembershipId === m.id ? "Removing…" : "Remove"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {profile.role === "manager" && pickableTeams.length > 0 && (
          <div className="field">
            <Label>Add Team Membership</Label>
            <SearchableTeamSelect
              teams={visiblePickableTeams}
              value=""
              onChange={teamId => { if (teamId) saveOwnTeam(teamId); }}
              search={teamSearch}
              onSearch={setTeamSearch}
              placeholder="Choose a team…"
              ariaLabel="Search active teams"
              disabled={savingTeam}
            />
            <div style={{fontSize:10.5,color:"#777",marginTop:4}}>
              {teamSearch.trim() ? `${visiblePickableTeams.length} matching team${visiblePickableTeams.length === 1 ? "" : "s"}` : `${pickableTeams.length} active teams available`}
            </div>
          </div>
        )}
      </div>
      <div className="card">
        <div className="card__title">Track-a-Rack Defaults</div>
        <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5}}>
          Choose how much shot detail Track-a-Rack should capture by default in League and Practice. League tracking remains limited to your own stats. Practice opponent tracking is still a separate, explicit session opt-in.
        </div>
        {trackRackPreferencesLoading ? <div className="dash-empty">Loading your tracking preferences…</div> : <>
          <div className="seg-control" role="group" aria-label="Track-a-Rack tracking profile">
            {Object.entries(TRACK_A_RACK_PRESETS).map(([key,preset]) => (
              <button type="button" key={key} className={`seg-btn ${trackRackPreferences.trackingProfile===key?"seg-btn--active":""}`} onClick={() => chooseTrackRackPreset(key)}>{preset.label}</button>
            ))}
            <button type="button" className={`seg-btn ${trackRackPreferences.trackingProfile==="custom"?"seg-btn--active":""}`} onClick={() => chooseTrackRackPreset("custom")}>Custom</button>
          </div>
          <div style={{fontSize:11,color:"#8A8A8A",lineHeight:1.45}}>
            {TRACK_A_RACK_PRESETS[trackRackPreferences.trackingProfile]?.description ?? "Choose exactly which optional details you want to record."}
          </div>
          {trackRackPreferences.trackingProfile === "custom" && <div style={{display:"grid",gridTemplateColumns:"1fr",gap:9,marginTop:4}}>
            {TRACK_A_RACK_CUSTOM_FIELDS.map(([field,label]) => (
              <label key={field} style={{display:"flex",alignItems:"center",gap:9,fontSize:12,color:"#D0D0D0"}}>
                <input type="checkbox" checked={!!trackRackPreferences.settings[field]} onChange={event => toggleTrackRackField(field,event.target.checked)} />
                {label}
              </label>
            ))}
          </div>}
          <button type="button" className="btn-primary" onClick={saveTrackRackProfilePreferences} disabled={trackRackPreferencesSaving}>{trackRackPreferencesSaving?"Saving…":"Save Track-a-Rack Defaults"}</button>
          {trackRackPreferencesMessage && <div className="success-msg" role="status">{trackRackPreferencesMessage}</div>}
          {trackRackPreferencesError && <ErrorMsg>{trackRackPreferencesError}</ErrorMsg>}
        </>}
        <div style={{fontSize:10.5,color:"#777",lineHeight:1.45}}>
          These are profile defaults. Applying them automatically to new racks and preserving each rack's effective settings snapshot is the next implementation step.
        </div>
      </div>
      <div className="card">
        <div className="card__title">Change Password</div>
        <div className="field"><Label>New Password</Label>
          <div className="input-wrap">
            <input className="input" type={showPw?"text":"password"} value={newPassword} onChange={e=>setNewPassword(e.target.value)} placeholder="New password (6+)"/>
            <button className="input-eye" onClick={()=>setShowPw(v=>!v)}>{showPw?<EyeOff size={14}/>:<Eye size={14}/>}</button>
          </div>
        </div>
        <div className="field"><Label>Confirm New Password</Label>
          <div className="input-wrap">
            <input className="input" type={showPw2?"text":"password"} value={newPassword2} onChange={e=>setNewPassword2(e.target.value)} placeholder="Repeat new password"/>
            <button className="input-eye" onClick={()=>setShowPw2(v=>!v)}>{showPw2?<EyeOff size={14}/>:<Eye size={14}/>}</button>
          </div>
        </div>
        <button className="btn-secondary" onClick={savePassword} disabled={!newPassword||!newPassword2}>Update Password</button>
      </div>
      {error   && <ErrorMsg>{error}</ErrorMsg>}
      {success && <div className="success-msg"><Check size={12}/> {success}</div>}
    </>
  );
}

// ─── Manage My Team (captain) ──────────────────────────────────────────────────
function ManageMyTeamPage({ teamId, profileId }) {
  const { showAlert, showConfirm } = useAppDialog();
  const searchRequestRef = useRef(0);
  const [team, setTeam] = useState(null);
  const [roster, setRoster] = useState([]);
  const [pastTeams, setPastTeams] = useState([]);
  const [pastRoster, setPastRoster] = useState(null); // {teamName, players} for the most recent past team
  const [loading, setLoading] = useState(true);
  const [rosterChangesAllowed, setRosterChangesAllowed] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [addMode, setAddMode] = useState(null); // null | "new" | "search" | "past"
  const [newName, setNewName] = useState("");
  const [newNickname, setNewNickname] = useState("");
  const [adding, setAdding] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const refresh = async () => {
    if (!teamId) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const [teams, players, past, canChangeRoster] = await Promise.all([db.listAllTeamsWithContext(), db.listRosterForTeam(teamId), db.listPastCaptainedTeams(profileId), db.canChangeRoster(teamId)]);
      setRosterChangesAllowed(canChangeRoster === true);
      const t = (teams ?? []).find(x => x.id === teamId);
      setTeam(t ?? null);
      setNameInput(t?.name ?? "");
      setRoster(players ?? []);
      setPastTeams(past ?? []);
    } catch (e) {
      setError(e?.message || "Unable to load your team data.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { searchRequestRef.current += 1; setSearchQuery(""); setSearchResults([]); setSearching(false); refresh(); }, [teamId]);

  const flash = (msg) => { setSuccess(msg); setTimeout(()=>setSuccess(""),2500); };
  const onRosterNums = new Set(roster.map(p => p.num));

  const saveName = async () => {
    if (!nameInput.trim() || nameInput.trim() === team?.name) return;
    setSavingName(true);
    const ok = await db.renameTeam(teamId, nameInput.trim());
    setSavingName(false);
    if (!ok) { setError("Could not update team name."); return; }
    setError(""); flash("Team name updated."); await refresh();
  };

  const addNewPlayer = async () => {
    if (!newName.trim()) return;
    setAdding(true);
    const result = await db.addPlayerToTeam(teamId, { name: newName.trim(), nickname: newNickname.trim() });
    setAdding(false);
    if (!result) { setError("Could not add player."); return; }
    setError(""); setNewName(""); setNewNickname(""); setAddMode(null);
    flash("Player added — needs a rating from the manager."); await refresh();
  };

  const addExisting = async (playerNum, label) => {
    setError("");
    const result = await db.addExistingPlayerToRoster(teamId, playerNum);
    if (!result?.ok) {
      const message = result?.error?.includes("PLAYER_TRANSFER_APPROVAL_REQUIRED")
        ? "This player has already played for another team in this division. A League Manager-approved transfer is required."
        : result?.error?.includes("TRANSFER_REQUEST_ALREADY_PENDING")
          ? "A transfer request for this player is already pending for another team in this division."
          : result?.error || "Could not add player.";
      setError(message); return;
    }
    if (result.status === "pending") {
      flash(`${label}: transfer request sent to the League Manager for approval.`);
    } else {
      flash(`${label} added.`);
    }
    await refresh();
  };

  const runSearch = async (q) => {
    setSearchQuery(q);
    const requestId = ++searchRequestRef.current;
    if (q.trim().length < 2) { setSearchResults([]); setSearching(false); return; }
    setSearching(true); setError("");
    try {
      const results = await db.searchPlayers(q);
      if (requestId !== searchRequestRef.current) return;
      setSearchResults(results ?? []);
    } catch (e) {
      if (requestId !== searchRequestRef.current) return;
      setSearchResults([]); setError(e?.message || "Player search failed. Please try again.");
    } finally { if (requestId === searchRequestRef.current) setSearching(false); }
  };

  const openPastRoster = async (pt) => {
    const players = await db.listRosterForTeam(pt.teamId);
    setPastRoster({ teamName: pt.teamName, context: pt.context, players });
  };

  const removePlayer = async (num) => {
    if (!(await showConfirm("Remove this player from your roster?", { destructive: true, confirmLabel: "Remove" }))) return;
    const ok = await db.removePlayerFromTeam(teamId, num);
    if (!ok) { setError("Could not remove player."); return; }
    setError(""); flash("Player removed."); await refresh();
  };

  const submitRoster = async () => {
    setSubmitting(true);
    const ok = await db.submitTeamRoster(teamId, profileId);
    setSubmitting(false);
    if (!ok) { setError("Could not submit roster."); return; }
    flash("Roster marked as submitted for manager review."); await refresh();
  };

  if (!teamId) return <div className="empty-state">Your account isn't linked to a team yet — ask your league manager to assign one.</div>;
  if (loading) return <Loader/>;
  if (error && !team) return <div className="empty-state">{error}</div>;
  if (!team) return <div className="empty-state">Team not found.</div>;

  return (
    <>
      <div className="card">
        <div className="card__title">Team Name</div>
        <div className="field"><input className="input" value={nameInput} onChange={e=>setNameInput(e.target.value)} /></div>
        <button className="btn-secondary" onClick={saveName} disabled={savingName||!nameInput.trim()||nameInput.trim()===team.name}>
          {savingName ? "Saving…" : "Save Team Name"}
        </button>
      </div>

      <div className="card">
        <div className="card__title">Roster ({roster.length})</div>
        <div style={{fontSize:10.5,color:"#777",lineHeight:1.5,marginBottom:8}}>
          Players who haven't linked an account yet can receive a player linking code generated from <Link to="/me">My Profile</Link>. The code connects their account to this existing player record; it does not add another roster player.
        </div>
        {!rosterChangesAllowed && <div className="readonly-bar">Starting Week 6, only league managers can add or remove players.</div>}
        {roster.length===0 && <div className="empty-state" style={{border:"none"}}>No players on this roster yet.</div>}
        <div className="team-select-list">
          {roster.map(p => (
            <div key={p.num} className="list-row">
              <div className="list-row__body">
                <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                  <span className="list-row__name">{p.name}{p.nickname?` "${p.nickname}"`:""}</span>
                  <span className="list-row__sub">{p.rating!=null ? `Rating ${p.rating}` : "Needs rating"}{p.hasAccount ? " · account linked" : " · account not linked"}</span>
                </div>
                {rosterChangesAllowed && <button className="btn-icon-sm" onClick={()=>removePlayer(p.num)} aria-label="Remove player"><Trash2 size={13}/></button>}
              </div>
            </div>
          ))}
        </div>

        {!rosterChangesAllowed ? null : !addMode ? (
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:8}}>
            <button className="btn-secondary" onClick={()=>setAddMode("past")}>From My Last Team</button>
            <button className="btn-secondary" onClick={()=>setAddMode("search")}>Look Up a Player</button>
            <button className="btn-primary" onClick={()=>setAddMode("new")}><Plus size={13}/> New Player</button>
          </div>
        ) : (
          <div style={{marginTop:10}}>
            {addMode === "new" && (
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                <div className="field"><Label>Player Name</Label>
                  <input className="input" value={newName} onChange={e=>setNewName(e.target.value)} placeholder="Full name"/>
                </div>
                <div className="field"><Label>Nickname (optional)</Label>
                  <input className="input" value={newNickname} onChange={e=>setNewNickname(e.target.value)} placeholder="Nickname"/>
                </div>
                <div style={{display:"flex",gap:6}}>
                  <button className="btn-primary" onClick={addNewPlayer} disabled={adding||!newName.trim()}>{adding?"Adding…":"Add Player"}</button>
                  <button className="btn-sm" onClick={()=>{setAddMode(null);setNewName("");setNewNickname("");}}>Cancel</button>
                </div>
              </div>
            )}

            {addMode === "search" && (
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                <input className="input" value={searchQuery} onChange={e=>runSearch(e.target.value)} placeholder="Search player name…" autoFocus/>
                {searching && <Loader/>}
                {!searching && searchQuery.trim().length >= 2 && searchResults.length === 0 && (
                  <div className="empty-state" style={{border:"none"}}>No players found.</div>
                )}
                <div className="team-select-list">
                  {searchResults.map(p => (
                    <div key={p.num} className="list-row">
                      <div className="list-row__body">
                        <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                          <span className="list-row__name">{p.name}{p.nickname?` "${p.nickname}"`:""}</span>
                          <span className="list-row__sub">{p.rating!=null ? `Rating ${p.rating}` : "Needs rating"}</span>
                        </div>
                        {onRosterNums.has(p.num)
                          ? <span className="you-badge">on roster</span>
                          : <button className="btn-icon-sm" onClick={()=>addExisting(p.num, p.name)} aria-label="Add player"><Plus size={13}/></button>}
                      </div>
                    </div>
                  ))}
                </div>
                <button className="btn-sm" onClick={()=>{setAddMode(null);setSearchQuery("");setSearchResults([]);}}>Done</button>
              </div>
            )}

            {addMode === "past" && (
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                {pastTeams.length === 0 && <div className="empty-state" style={{border:"none"}}>You haven't captained another team before.</div>}
                {!pastRoster && pastTeams.map(pt => (
                  <button key={pt.teamId} className="team-select-btn" onClick={()=>openPastRoster(pt)}>
                    <span className="team-select-name">{pt.teamName}{pt.context?` · ${pt.context}`:""}</span>
                  </button>
                ))}
                {pastRoster && (
                  <>
                    <div style={{fontSize:11.5,color:"#9A9A9A"}}>{pastRoster.teamName}{pastRoster.context?` · ${pastRoster.context}`:""}</div>
                    <div className="team-select-list">
                      {pastRoster.players.map(p => (
                        <div key={p.num} className="list-row">
                          <div className="list-row__body">
                            <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                              <span className="list-row__name">{p.name}{p.nickname?` "${p.nickname}"`:""}</span>
                              <span className="list-row__sub">{p.rating!=null ? `Rating ${p.rating}` : "Needs rating"}</span>
                            </div>
                            {onRosterNums.has(p.num)
                              ? <span className="you-badge">on roster</span>
                              : <button className="btn-icon-sm" onClick={()=>addExisting(p.num, p.name)} aria-label="Add player"><Plus size={13}/></button>}
                          </div>
                        </div>
                      ))}
                    </div>
                    <button className="btn-sm" onClick={()=>setPastRoster(null)}>← Other teams</button>
                  </>
                )}
                <button className="btn-sm" onClick={()=>{setAddMode(null);setPastRoster(null);}}>Done</button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card__title">Submit Roster</div>
        {team.rosterSubmittedAt
          ? <div style={{fontSize:12,color:"#5FCF9E",fontWeight:600,marginBottom:8}}>Marked submitted for manager review on {new Date(team.rosterSubmittedAt).toLocaleDateString()}.</div>
          : <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Mark this roster as ready for your league manager to review. This records the submission in the league app; it does not send a separate notification or lock the roster.</div>}
        {(!team.rosterSubmittedAt || rosterChangesAllowed) && <button className="btn-secondary" onClick={submitRoster} disabled={submitting || roster.length===0}>{submitting?"Submitting…":team.rosterSubmittedAt?"Resubmit Roster":"Submit Roster"}</button>}
        {team.rosterSubmittedAt && !rosterChangesAllowed && <div style={{fontSize:11,color:"#8A8A8A"}}>Roster changes are now manager-only, so contact your league manager if an update is needed.</div>}
      </div>

      {error && <ErrorMsg>{error}</ErrorMsg>}
      {success && <div className="success-msg"><Check size={12}/> {success}</div>}
    </>
  );
}

// ─── Lineup Planner (captain-only, team-scoped) ────────────────────────────
// Purely a scheduling/communication tool -- who's expected to shoot which
// week, plus an optional note -- entirely optional, never required, and
// completely separate from live-entry draft/scoring eligibility. A week
// with nothing planned behaves exactly as it always has; this never gates
// anything. Visibility of the saved plans themselves is enforced server-
// side by RLS (is_on_team(), section 43) -- this page is captain-only, but
// team members can read the same data read-only elsewhere (e.g. the
// Leagues dashboard's "Who's Shooting" card).
function opponentNameFor(pairing, teamId, teams) {
  const oppId = pairing.homeTeamId === teamId ? pairing.awayTeamId : pairing.homeTeamId;
  return teams.find(t => t.id === oppId)?.name ?? "TBD";
}

function LineupPlannerPanel({ teamId, profileId }) {
  const { showAlert, showConfirm } = useAppDialog();
  const [overview, setOverview] = useState(undefined); // undefined = loading, null = no schedule
  const [roster, setRoster] = useState([]);
  const [plans, setPlans] = useState([]);
  const [unavailability, setUnavailability] = useState([]); // every player-marked "can't shoot" row on file for this team
  const [selectedWeekId, setSelectedWeekId] = useState("");
  const [selectedNums, setSelectedNums] = useState(new Set());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const refresh = async (isCancelled = () => false) => {
    setOverview(undefined);
    setError("");
    try {
      const [ov, r, p, u] = await Promise.all([
        db.getTeamScheduleOverview(teamId),
        db.listRosterForTeam(teamId),
        db.listTeamLineupPlans(teamId),
        db.listTeamUnavailability(teamId),
      ]);
      if (isCancelled()) return;
      setOverview(ov ?? null);
      setRoster(r ?? []);
      setPlans(p ?? []);
      setUnavailability(u ?? []);
    } catch (e) {
      if (isCancelled()) return;
      setError(e?.message || "Unable to load lineup planning data.");
      setOverview(null);
      setRoster([]);
      setPlans([]);
      setUnavailability([]);
    }
  };
  useEffect(() => {
    let cancelled = false;
    refresh(() => cancelled);
    return () => { cancelled = true; };
  }, [teamId]);

  // Real schedule weeks only (a captain can only plan a week their team
  // actually has a pairing in) -- sorted chronologically, same parse-then-
  // sort convention used on the dashboards, since week_date is free text.
  if (overview === undefined) return <Loader />;
  if (error && overview === null) return <div className="empty-state">{error}</div>;

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const weekOptions = (overview?.myWeeks ?? [])
    .map(w => ({ ...w, _date: (() => { const parts = (w.date||"").split("/").map(Number); return parts.length>=3 && !parts.some(isNaN) ? new Date(parts[2], parts[0]-1, parts[1]) : null; })() }))
    .filter(w => w._date && w._date >= today).sort((a, b) => a._date - b._date);
  const upcomingWeekIds = new Set(weekOptions.map(w => w.id));
  const upcomingPlans = plans.filter(p => upcomingWeekIds.has(p.scheduleWeekId));

  const planForWeek = (weekId) => plans.find(p => p.scheduleWeekId === weekId) ?? null;
  // Players who've marked themselves unable to shoot the CURRENTLY SELECTED
  // week -- this is just a heads-up warning while building the lineup, not
  // a hard block, since plans sometimes change at the last minute.
  const unavailableThisWeek = new Map(
    unavailability.filter(u => u.scheduleWeekId === selectedWeekId).map(u => [u.playerNum, u])
  );

  const loadWeekIntoForm = (weekId) => {
    setSelectedWeekId(weekId);
    const existing = planForWeek(weekId);
    setSelectedNums(new Set((existing?.players ?? []).map(p => p.num)));
    setNote(existing?.note ?? "");
    setError(""); setSuccess("");
  };

  const togglePlayer = (num) => {
    setSelectedNums(prev => {
      const next = new Set(prev);
      if (next.has(num)) next.delete(num); else next.add(num);
      return next;
    });
  };

  const save = async () => {
    if (!selectedWeekId) { setError("Pick a week first."); return; }
    setSaving(true); setError("");
    const ok = await db.upsertLineupPlan(teamId, selectedWeekId, note, [...selectedNums], profileId);
    setSaving(false);
    if (!ok) { setError("Could not save this week's plan."); return; }
    setSuccess("Saved."); setTimeout(() => setSuccess(""), 2000);
    await refresh();
  };

  const clearWeek = async (planId, weekId) => {
    if (!(await showConfirm("Clear this week's planned lineup? This doesn't affect the schedule or match itself, just the note to your team.", { destructive: true, confirmLabel: "Clear lineup" }))) return;
    const ok = await db.deleteLineupPlan(planId);
    if (!ok) { setError("Could not clear this week's plan. Please try again."); return; }
    if (selectedWeekId === weekId) { setSelectedNums(new Set()); setNote(""); }
    setSuccess("Plan cleared."); await refresh();
  };

  if (overview === undefined) return <Loader />;
  if (!overview) return <div className="empty-state">No schedule loaded for your team's division yet — check back once one is imported.</div>;

  const selectedWeek = weekOptions.find(w => w.id === selectedWeekId);
  const selectedUnavailableCount = [...selectedNums].filter(num => unavailableThisWeek.has(num)).length;

  return (
    <>
      <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5}}>
        Note who you expect to shoot for any of your team's upcoming weeks — entirely optional, just a heads-up for your roster. It doesn't reserve tables or affect live scoring; whoever actually shows up still gets drafted normally on match night.
      </div>

      <div className="card">
        <div className="card__title">Plan a Week</div>
        {weekOptions.length === 0 && <div className="empty-state" style={{border:"none"}}>There are no upcoming scheduled weeks available to plan.</div>}
        <div className="field"><Label>Week</Label>
          <SearchableOptionSelect options={weekOptions.map(w=>({value:w.id,label:`${w.week ? `Week ${w.week} · ` : ""}${w.date} — vs ${opponentNameFor(w.pairings[0],teamId,overview.teams)}${planForWeek(w.id) ? " (planned)" : ""}`,searchText:`${w.week ?? ""} ${w.date} ${opponentNameFor(w.pairings[0],teamId,overview.teams)}`}))} value={selectedWeekId} onChange={loadWeekIntoForm} placeholder="Select a week…" ariaLabel="Search scheduled weeks" />
        </div>

        {selectedWeek && (
          <>
            <div className="field"><Label>Who's Shooting</Label>
              <div className="team-select-list">
                {roster.length === 0 && <div className="empty-state" style={{border:"none"}}>No players on your roster yet.</div>}
                {roster.map(p => {
                  const unavail = unavailableThisWeek.get(p.num);
                  return (
                    <div key={p.num}>
                      <button className={`draft-roster-row ${selectedNums.has(p.num) ? "draft-roster-row--selected" : ""}`} onClick={() => togglePlayer(p.num)}>
                        <span className="draft-roster-row__name">
                          {p.name}{p.nickname ? ` "${p.nickname}"` : ""}
                          {unavail && <span style={{marginLeft:6,fontSize:9.5,fontWeight:800,color:"#F87171",background:"#2A1010",padding:"2px 6px",borderRadius:10}}>CAN'T SHOOT</span>}
                        </span>
                        {selectedNums.has(p.num) && <Check size={14} color="#5FCF9E" />}
                      </button>
                      {unavail?.reason && <div style={{fontSize:10.5,color:"#8A8A8A",fontStyle:"italic",padding:"2px 4px 4px"}}>"{unavail.reason}"</div>}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="field"><Label>Note (optional)</Label>
              <textarea className="paste-area" rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Meet 15 min early, still need one more sub" />
            </div>
            {selectedUnavailableCount > 0 && (
              <div className="readonly-bar" style={{color:"#F87171"}}>
                {selectedUnavailableCount} selected player{selectedUnavailableCount !== 1 ? "s" : ""} marked themselves unable to shoot this week — double-check before saving.
              </div>
            )}
            {error && <ErrorMsg>{error}</ErrorMsg>}
            <button className="btn-primary" onClick={save} disabled={saving}>
              {saving ? "Saving…" : success ? <><Check size={13}/> Saved!</> : "Save This Week's Plan"}
            </button>
          </>
        )}
      </div>

      {upcomingPlans.length > 0 && (
        <div className="card">
          <div className="card__title">Upcoming Planned Weeks ({upcomingPlans.length})</div>
          <div className="list">
            {upcomingPlans.map(p => (
              <div key={p.id} className="list-row">
                <div className="list-row__body">
                  <div style={{display:"flex",flexDirection:"column",gap:2,flex:1}}>
                    <span className="list-row__name">{p.weekNum ? `Week ${p.weekNum} · ` : ""}{p.weekDate}</span>
                    <span className="list-row__sub">{p.players.length > 0 ? p.players.map(pl => pl.name).join(", ") : "No players noted"}{p.note ? ` · "${p.note}"` : ""}</span>
                  </div>
                </div>
                <div className="list-row__actions">
                  <button className="btn-icon" onClick={() => loadWeekIntoForm(p.scheduleWeekId)}><Edit2 size={13}/></button>
                  <button className="btn-icon btn-icon--danger" onClick={() => clearWeek(p.id, p.scheduleWeekId)}><Trash2 size={13}/></button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// ─── Team Stats (captain-only, team-scoped) ────────────────────────────────
// Advanced (Track a Rack) stats rolled up across the whole team, plus a
// per-player breakdown -- reads shot_events via the denormalized team_id
// column set at logging time. Same optional/supplemental nature as
// everywhere else this data shows up: a team with nobody tracking shots
// just shows an empty state, nothing else in the app depends on this.
function TeamStatsPanel({ teamId, initialData = null }) {
  const [rawEvents, setRawEvents] = useState(() => initialData ? initialData.rawEvents : undefined); // undefined = loading, null = nothing tracked
  const [teamContext, setTeamContext] = useState(() => initialData?.teamContext ?? ""); // e.g. "Div 1 · Summer 2026"
  const [gameTypeFilter, setGameTypeFilter] = useState(null);
  const [playTypeFilter, setPlayTypeFilter] = useState("all");
  const [breakdown, setBreakdown] = useState(() => initialData?.breakdown ?? null);
  const [breakdownLoading, setBreakdownLoading] = useState(!!initialData?.rawEvents);

  useEffect(() => {
    if (initialData) return;
    let cancelled = false;
    Promise.all([db.listTeamShotEvents(teamId), db.listAllTeamsWithContext()]).then(([events, all]) => {
      if (cancelled) return;
      setRawEvents(events.length ? events : null);
      setTeamContext(all.find(t => t.id === teamId)?.context ?? "");
    }).catch(() => {
      if (cancelled) return;
      setRawEvents(null);
      setTeamContext("");
    });
    return () => { cancelled = true; };
  }, [teamId, initialData]);

  const filteredEvents = (rawEvents ?? []).filter(e => (!gameTypeFilter || e.game_type === gameTypeFilter) && matchesPlayType(e, playTypeFilter));

  useEffect(() => {
    if (!rawEvents) { setBreakdown(null); setBreakdownLoading(false); return; }
    let cancelled = false;
    setBreakdownLoading(true);
    db.computeTeamShotBreakdown(filteredEvents).then(result => {
      if (!cancelled) setBreakdown(result);
    }).catch(() => {
      if (!cancelled) setBreakdown(null);
    }).finally(() => {
      if (!cancelled) setBreakdownLoading(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawEvents, gameTypeFilter, playTypeFilter]);

  if (rawEvents === undefined || breakdownLoading) return <Loader />;
  if (rawEvents === null) {
    return <div className="empty-state">No advanced stats tracked for this team yet — players can optionally use "Track a Rack" during a live match, manual entry, or practice.</div>;
  }

  const exportCSV = async () => {
    const names = await db.getPlayerNameMap(filteredEvents.flatMap(e => [e.player_num, e.opponent_player_num]));
    db.downloadCSV(`team-advanced-stats.csv`, db.shotEventsToCSV(filteredEvents, names));
  };

  return (
    <>
      <div className="card">
        <div className="card__title">Team Rollup{teamContext ? ` — ${teamContext}` : ""}</div>
        <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:4}}>
          <FilterChips options={PLAY_TYPE_FILTERS} value={playTypeFilter} onChange={setPlayTypeFilter} />
          <FilterChips options={GAME_TYPE_FILTERS} value={gameTypeFilter} onChange={setGameTypeFilter} />
        </div>
        {!breakdown || filteredEvents.length === 0
          ? <div className="dash-empty" style={{marginTop:8}}>No tracked shots match this filter.</div>
          : <>
              <ShotStatsBlock stats={breakdown.team} />
              <div style={{display:"flex",gap:8,marginTop:10}} className="no-print">
                <button className="btn-sm" onClick={() => window.print()}>Print / Save as PDF</button>
                <button className="btn-sm" onClick={exportCSV}>Export CSV</button>
              </div>
            </>}
      </div>
      {breakdown && breakdown.perPlayer.length > 0 && (
        <div className="card">
          <div className="card__title">By Player</div>
          <div className="list" style={{marginTop:6}}>
            {breakdown.perPlayer.map(p => (
              <div key={p.playerNum} className="list-row">
                <div className="list-row__body">
                  <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                    <span className="list-row__name">{p.name}</span>
                    <span className="list-row__sub">{p.stats.totalShots} shots · {p.stats.makePct}% makes · {p.stats.runouts} runouts · {p.stats.scratches} scratches</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// ─── Leaderboard (leaguewide, every role) ──────────────────────────────────
// Ranks every player with tracked advanced stats by a chosen metric.
// All-time, not season/division-scoped yet -- a natural next refinement
// once there's real volume behind this; noted rather than silently guessed.
// A minimum sample size applies to percentage-based metrics only (make %,
// safety %) so one lucky shot can't top the board -- count-based metrics
// (runouts, total shots) have no such floor.
const LEADERBOARD_METRICS = [
  { key: "makePct", label: "Make %", min: 10, get: s => s.makePct, fmt: v => `${v}%` },
  { key: "totalShots", label: "Total Shots", min: 0, get: s => s.totalShots, fmt: v => v },
  { key: "runouts", label: "Runouts", min: 0, get: s => s.runouts, fmt: v => v },
  { key: "safetyPct", label: "Safety %", min: 5, get: s => s.safeties.pct, fmt: v => `${v}%`, minField: s => s.safeties.attempts },
];

function LeaderboardPage() {
  const [rawEvents, setRawEvents] = useState(undefined);
  const [divisions, setDivisions] = useState([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [rankingLoading, setRankingLoading] = useState(false);
  const [divisionFilter, setDivisionFilter] = useState(""); // "" = All Divisions/Seasons
  const [gameTypeFilter, setGameTypeFilter] = useState(null);
  const [playTypeFilter, setPlayTypeFilter] = useState("all");
  const [metricKey, setMetricKey] = useState("makePct");
  const [ranked, setRanked] = useState([]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([db.listAllShotEvents(), db.listAllDivisionsFlat()])
      .then(([events, divisionRows]) => {
        if (cancelled) return;
        setRawEvents(events.length ? events : null);
        setDivisions(divisionRows ?? []);
      })
      .catch(e => {
        if (!cancelled) setLoadError(e?.message || "Unable to load advanced stats.");
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  // A division filter only makes sense for league play -- practice has no
  // division concept at all (division_id is always null there), so picking
  // a specific division implicitly narrows to league events, same way
  // picking "Practice" as play type would exclude anything division-scoped.
  const filteredEvents = (rawEvents ?? []).filter(e =>
    (!gameTypeFilter || e.game_type === gameTypeFilter) &&
    matchesPlayType(e, playTypeFilter) &&
    (!divisionFilter || e.division_id === divisionFilter)
  );
  const metric = LEADERBOARD_METRICS.find(m => m.key === metricKey);

  useEffect(() => {
    if (initialLoading || rawEvents === undefined) return;
    if (!rawEvents) { setRanked([]); setRankingLoading(false); return; }
    let cancelled = false;
    setRankingLoading(true);
    db.computeLeaderboard(filteredEvents).then(list => {
      if (cancelled) return;
      const eligible = list.filter(p => (metric.minField ? metric.minField(p.stats) : p.stats.totalShots) >= metric.min);
      setRanked(eligible.sort((a, b) => metric.get(b.stats) - metric.get(a.stats)));
    }).catch(e => {
      if (!cancelled) {
        setRanked([]);
        setLoadError(e?.message || "Unable to calculate the leaderboard.");
      }
    }).finally(() => {
      if (!cancelled) setRankingLoading(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLoading, rawEvents, gameTypeFilter, playTypeFilter, divisionFilter, metricKey]);

  const exportCSV = async () => {
    const names = await db.getPlayerNameMap(filteredEvents.flatMap(e => [e.player_num, e.opponent_player_num]));
    db.downloadCSV("leaderboard-advanced-stats.csv", db.shotEventsToCSV(filteredEvents, names));
  };

  return (
    <>
      <PageHeader title="Advanced Stats Leaderboard" />
      <div className="tab-content">
        {initialLoading || rankingLoading ? <Loader /> : loadError ? <ErrorMsg>{loadError}</ErrorMsg> : rawEvents === null && <div className="empty-state">No advanced stats tracked yet leaguewide — once players start using "Track a Rack," rankings will show up here.</div>}
        {!initialLoading && !rankingLoading && !loadError && rawEvents && (
          <>
            <div className="card">
              <div className="field"><Label>Rank By</Label>
                <select className="input input--select" value={metricKey} onChange={e => setMetricKey(e.target.value)}>
                  {LEADERBOARD_METRICS.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
              </div>
              <div className="field"><Label>Division / Season</Label>
                <SearchableOptionSelect options={divisions.map(d=>({value:d.id,label:`Div ${d.num}${d.name ? ` · ${d.name}` : ""} — ${d.seasonLabel}${d.isActive ? " · Active" : ""}`,searchText:`${d.num} ${d.name ?? ""} ${d.seasonLabel}`}))} value={divisionFilter} onChange={setDivisionFilter} placeholder="All Divisions / Seasons (all-time)" ariaLabel="Filter by division or season" />
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:4}}>
                <FilterChips options={PLAY_TYPE_FILTERS} value={playTypeFilter} onChange={setPlayTypeFilter} />
                <FilterChips options={GAME_TYPE_FILTERS} value={gameTypeFilter} onChange={setGameTypeFilter} />
              </div>
              {metric.min > 0 && <div style={{fontSize:10,color:"#6A6A6A",marginTop:8}}>Minimum {metric.min} {metric.minField ? "safety attempts" : "shots"} tracked to qualify for this ranking.</div>}
              <div style={{display:"flex",gap:8,marginTop:10}} className="no-print">
                <button className="btn-sm" onClick={() => window.print()}>Print / Save as PDF</button>
                <button className="btn-sm" onClick={exportCSV}>Export CSV</button>
              </div>
            </div>
            <div className="list">
              {ranked.length === 0 && <div className="empty-state" style={{border:"none"}}>No players qualify for this ranking yet.</div>}
              {ranked.map((p, i) => (
                <div key={p.playerNum} className="list-row">
                  <div className="list-row__body">
                    <span className="list-row__id">{i + 1}</span>
                    <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                      <span className="list-row__name">{p.name}{p.nickname ? ` "${p.nickname}"` : ""}</span>
                      <span className="list-row__sub">{p.stats.totalShots} shots tracked</span>
                    </div>
                    <span className="player-rating-badge">{metric.fmt(metric.get(p.stats))}</span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function formatLastSeen(iso) {
  if (!iso) return { text: "Never signed in", warn: false };
  const ms = Date.now() - new Date(iso).getTime();
  const days = Math.floor(ms / 86400000);
  const months = ms / (86400000 * 30.44);
  let text;
  if (days < 1) text = "Today";
  else if (days === 1) text = "Yesterday";
  else if (days < 30) text = `${days} days ago`;
  else if (months < 12) text = `${Math.round(months)} month${Math.round(months)!==1?"s":""} ago`;
  else text = `${(months/12).toFixed(1)} years ago`;
  return { text, warn: months >= 15 }; // approaching the 18-month auto-deactivation threshold
}

// ─── Accounts Tab ─────────────────────────────────────────────────────────────
function PlayerTransferRequestsTab() {
  const { showConfirm } = useAppDialog();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try { setRows(await db.listPlayerTransferRequests()); }
    catch (e) { setError(e?.message || "Could not load transfer requests."); }
    finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, []);

  const decide = async (row, approve) => {
    const action = approve ? "approve" : "decline";
    if (!await showConfirm(`${approve ? "Approve" : "Decline"} transfer of ${row.player?.name || row.player_num} from ${row.fromTeam?.name || "the current team"} to ${row.toTeam?.name || "the receiving team"}?`, { title: approve ? "Approve Player Transfer" : "Decline Player Transfer", confirmLabel: approve ? "Approve Transfer" : "Decline Transfer" })) return;
    setBusyId(row.id);
    const ok = await db.decidePlayerTransferRequest(row.id, approve);
    setBusyId(null);
    if (!ok) { setError(`Could not ${action} this transfer. It may have already been reviewed or the roster may have changed.`); return; }
    await refresh();
  };

  const pending = rows.filter(r => r.status === "pending");
  const history = rows.filter(r => r.status !== "pending");
  if (loading) return <Loader />;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <div className="card">
        <div className="card__title">Pending Player Transfers ({pending.length})</div>
        {pending.length === 0 && <div className="empty-state" style={{border:"none"}}>No transfer requests are waiting for approval.</div>}
        {pending.map(row => (
          <div key={row.id} className="list-row" style={{alignItems:"flex-start",padding:"12px 0"}}>
            <div className="list-row__body" style={{display:"flex",flexDirection:"column",alignItems:"stretch",gap:5}}>
              <strong>{row.player?.name || row.player_num}</strong>
              <span className="list-row__sub">{row.player_num} · Division {row.division?.num ?? "—"} · {row.division?.format ?? ""} {row.division?.day ?? ""}</span>
              <span style={{fontSize:12,color:"#AAA"}}>{row.fromTeam?.name || "Current team"} → {row.toTeam?.name || "Receiving team"}</span>
              <span style={{fontSize:10.5,color:"#777"}}>Requested {new Date(row.created_at).toLocaleString()}</span>
              <div style={{display:"flex",gap:8,marginTop:4}}>
                <button className="btn-primary" onClick={()=>decide(row,true)} disabled={busyId===row.id}>{busyId===row.id?"Saving…":"Accept"}</button>
                <button className="btn-secondary" onClick={()=>decide(row,false)} disabled={busyId===row.id}>Decline</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {history.length > 0 && <div className="card">
        <div className="card__title">Decision History ({history.length})</div>
        {history.map(row => (
          <div key={row.id} className="list-row" style={{padding:"9px 0"}}>
            <div className="list-row__body" style={{display:"flex",flexDirection:"column",alignItems:"stretch",gap:3}}>
              <strong>{row.player?.name || row.player_num}</strong>
              <span className="list-row__sub">{row.fromTeam?.name || "Current team"} → {row.toTeam?.name || "Receiving team"}</span>
              <span style={{fontSize:11,color:row.status==="approved"?"#5FCF9E":"#F87171",fontWeight:700}}>{row.status.toUpperCase()} · {row.reviewed_at ? new Date(row.reviewed_at).toLocaleString() : ""}</span>
            </div>
          </div>
        ))}
      </div>}
    </div>
  );
}

function AccountsTab({ currentUserId, subTab, onCounts }) {
  const { startMimic, isMimicking } = useAuth();
  const [users, setUsers]       = useState([]);
  const [codes, setCodes]       = useState([]);
  const [allTeams, setAllTeams] = useState([]);
  const [lastSignIns, setLastSignIns] = useState({});
  const [loading, setLoading]   = useState(true);
  const [loadError, setLoadError] = useState("");
  const [newRole, setNewRole]   = useState("captain");
  const [newTeamId, setNewTeamId] = useState("");
  const [inviteTeamSearch, setInviteTeamSearch] = useState("");

  const [generated, setGenerated] = useState(null);
  const [copied, setCopied]     = useState(false);
  const [editRoleId, setEditRoleId] = useState(null);
  const [editRole, setEditRole]     = useState("player");
  const [editTeamId, setEditTeamId] = useState("");
  const [editTeamSearch, setEditTeamSearch] = useState("");

  const [roleSaving, setRoleSaving] = useState(false);
  const [roleErr, setRoleErr]       = useState("");
  const [selectedProfileId, setSelectedProfileId] = useState(null);

  const refresh = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [u, c, t, l] = await Promise.all([db.listProfiles(), db.listInviteCodes(), db.listAllTeamsWithContext(), db.listUserLastSignIns()]);
      setUsers(u ?? []); setCodes(c ?? []); setAllTeams(t ?? []); setLastSignIns(l ?? {}); 
      const activeCount = (c ?? []).filter(x=>!x.used_at&&(!x.expires_at||new Date(x.expires_at)>new Date())).length;
      onCounts?.({ users: (u ?? []).length, codes: activeCount });
    } catch (e) {
      setLoadError(e?.message || "Unable to load account management data.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    // Best-effort fallback for the 18-month auto-deactivation sweep, in case
    // pg_cron isn't available on this Supabase plan -- runs quietly whenever
    // a manager opens this tab, then loads the (possibly just-updated) list.
    db.runStaleUserCleanup().finally(refresh);
  }, []);

  const generateInvite = async () => {
    const code = { code: generateCode(), role: newRole, team_id: newRole==="captain"?(newTeamId||null):null,
      expires_at: new Date(Date.now()+7*24*60*60*1000).toISOString() };
    const ok = await db.createInviteCode(code);
    if (ok) { setGenerated(code); setCopied(false); await refresh(); }
  };
  const revokeCode = async (code) => { await db.revokeInviteCode(code); if(generated?.code===code) setGenerated(null); await refresh(); };
  const deactivateUser = async (id) => { if(id===currentUserId) return; await db.setProfileActive(id, false); await refresh(); };
  const reactivateUser = async (id) => { await db.setProfileActive(id, true); await refresh(); };
  const copyCode = (code) => { navigator.clipboard?.writeText(code).catch(()=>{}); setCopied(true); setTimeout(()=>setCopied(false),2000); };

  const handleImpersonationClick = (targetProfile, mode) => {
    void startMimic(targetProfile, mode);
  };

  const startEditRole = (u) => {
    setEditRoleId(u.id); setEditRole(u.role); setRoleErr(""); setEditTeamSearch("");
    const team = u.team_id ? allTeams.find(t=>t.id===u.team_id) : null;
    setEditTeamId(u.team_id ?? "");
  };
  const cancelEditRole = () => { setEditRoleId(null); setRoleErr(""); setEditTeamSearch(""); };
  const saveEditRole = async (userId) => {
    if (editRole === "captain" && !editTeamId) { setRoleErr("Pick a team for this captain."); return; }
    setRoleSaving(true);
    const ok = await db.setProfileRole(userId, editRole, editRole==="captain" ? editTeamId : editTeamId || null);
    setRoleSaving(false);
    if (!ok) { setRoleErr("Could not update role."); return; }
    setEditRoleId(null);
    await refresh();
    if (userId === currentUserId) await onProfileRefresh();
  };

  if (loading) return <Loader/>;
  if (loadError) return <div className="empty-state">{loadError}</div>;

  const activeCodes = codes.filter(c=>!c.used_at&&(!c.expires_at||new Date(c.expires_at)>new Date()));
  const usedCodes   = codes.filter(c=> c.used_at);
  const pickableTeams = allTeams.filter(t=>!t.isBye).sort((a,b)=>a.name.localeCompare(b.name));
  const activePickableTeams = pickableTeams.filter(t=>t.isActiveSeason);
  const filteredInviteTeams = activePickableTeams.filter(t =>
    `${t.name} ${t.context ?? ""}`.toLowerCase().includes(inviteTeamSearch.trim().toLowerCase())
  );

  const selectedProfile = selectedProfileId ? users.find(x => x.id === selectedProfileId) : null;
  const selectedProfileTeam = selectedProfile?.team_id ? allTeams.find(t => t.id === selectedProfile.team_id) : null;

  return (
    <>
      {subTab==="users" && (
        <div style={{display:"flex",flexDirection:"column",gap:10,overflow: editRoleId ? "visible" : "visible", background:"transparent", border:"none"}}>
          {users.map(u => {
            const displayName = [u.first_name, u.last_name].map(value => (value ?? "").trim()).filter(Boolean).join(" ") || u.username || "Unnamed account";
            const team = u.team_id ? allTeams.find(t=>t.id===u.team_id) : null;
            const isMe = u.id===currentUserId;
            const editing = editRoleId===u.id;
            return (
              <div key={u.id} className={`list-row user-account-row${editing ? " user-account-row--editing" : ""}`}>
                {editing ? (
                  <div style={{display:"flex",flexDirection:"column",gap:8,width:"100%"}}>
                    <div style={{display:"flex",alignItems:"center",gap:7}}>
                      <span className="list-row__name">{displayName}</span>
                    </div>
                    <select
                      className="input input--select"
                      value={editRole}
                      aria-label="Edit user role"
                      onChange={event=>{setEditRole(event.target.value);setRoleErr("");}}
                    >
                      <option value="player">Player</option>
                      <option value="captain">Team Captain</option>
                      <option value="manager">League Manager</option>
                    </select>
                    {editRole==="captain" && (
                      <div className="field" style={{margin:0}}>
                        <SearchableTeamSelect teams={[...activePickableTeams, ...allTeams.filter(t=>t.id===editTeamId && !activePickableTeams.some(a=>a.id===t.id)).map(t=>({...t, context:`${t.context ? `${t.context} — ` : ""}current assignment`}))]} value={editTeamId} onChange={setEditTeamId} search={editTeamSearch} onSearch={setEditTeamSearch} placeholder="Select a team…" ariaLabel="Search teams for captain assignment" />
                      </div>
                    )}
                    {roleErr && <ErrorMsg>{roleErr}</ErrorMsg>}
                    <div style={{display:"flex",gap:6}}>
                      <button className="btn-primary" onClick={()=>saveEditRole(u.id)} disabled={roleSaving}>{roleSaving?"Saving…":editRole==="captain"?"Save Role & Team":"Save Role"}</button>
                      <button className="btn-sm" onClick={cancelEditRole}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button type="button" className="user-account-row__profile-hit" onClick={() => setSelectedProfileId(u.id)} aria-label={"Open profile for " + displayName}>
                      <div className="user-account-row__identity">
                        <div className="user-account-row__name-line">
                          <span className="list-row__name">{displayName}</span>
                          {!u.is_active && <span className="you-badge" style={{background:"#1A0E0E",color:"#F87171"}}>deactivated</span>}
                          {u.is_active && u.is_claimed===false && <span className="you-badge" style={{background:"#2A2410",color:"#F2C14E"}}>needs role</span>}
                        </div>
                      </div>
                      <div className="user-account-row__role-line">
                        <RolePill role={u.role} small neutralText/>
                        {team && <span className="user-team-label">{team.name}</span>}
                      </div>
                    </button>
                    <div className="list-row__actions user-account-row__actions">
                      {!isMe && <>
                        <button type="button" className="btn-sm user-account-row__mode-btn" onClick={(event) => { event.preventDefault(); event.stopPropagation(); void handleImpersonationClick(u, "read_only"); }} disabled={isMimicking} title={isMe ? "You are already signed in as yourself" : !u.is_active ? "Reactivate this account before previewing it" : `View ${displayName} without allowing data changes`} aria-label={`View ${displayName} in read-only mode`}><Eye size={13}/> View only</button>
                        <button type="button" className="btn-sm user-account-row__mode-btn" onClick={(event) => { event.preventDefault(); event.stopPropagation(); void handleImpersonationClick(u, "update"); }} disabled={isMimicking || isMe || !u.is_active} title={isMe ? "You are already signed in as yourself" : !u.is_active ? "Reactivate this account before previewing it" : `View and make changes as ${displayName}`} aria-label={`View and update as ${displayName}`}><Edit2 size={13}/> View & update</button>
                      </>}
                      <div className="user-account-row__management-actions">
                        <button type="button" className="btn-icon" onClick={()=>!isMe && startEditRole(u)} disabled={isMe} title={isMe ? "You can't change your own role" : "Change role"} aria-label={isMe ? "Change role unavailable for your own account" : `Change role for ${u.username}`}><Edit2 size={13}/></button>
                        {u.is_active ? (
                          <button type="button" className="btn-icon btn-icon--danger" onClick={()=>!isMe && deactivateUser(u.id)} disabled={isMe} title={isMe ? "You can't deactivate your own account" : "Deactivate account"} aria-label={isMe ? "Deactivation unavailable for your own account" : `Deactivate ${u.username}`}><Trash2 size={13}/></button>
                        ) : (
                          <button type="button" className="btn-icon btn-icon--confirm" onClick={()=>reactivateUser(u.id)} title="Reactivate account" aria-label={`Reactivate ${u.username}`}><Check size={13}/></button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
        )}
        {selectedProfile && (
          <div className="card" style={{marginTop:10}}>
            <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:10}}>
              <div>
                <div className="card__title" style={{marginBottom:3}}>{[selectedProfile.first_name, selectedProfile.last_name].filter(Boolean).join(" ") || selectedProfile.username}</div>
                <div className="list-row__sub">{selectedProfile.username || "No username"} · {selectedProfile.role === "manager" ? "League Manager" : selectedProfile.role === "captain" ? "Team Captain" : "Player"}</div>
              </div>
              <button type="button" className="btn-icon" onClick={() => setSelectedProfileId(null)} aria-label="Close profile">×</button>
            </div>
            <div style={{marginTop:10,display:"flex",flexDirection:"column",gap:5}}>
              {selectedProfileTeam && <div className="list-row__sub">Team: {selectedProfileTeam.name}</div>}
              {selectedProfile.phone_number && <div className="list-row__sub">Phone: {selectedProfile.phone_number}</div>}
              <div className="list-row__sub">Status: {selectedProfile.is_active ? "Active" : "Deactivated"}</div>
              {selectedProfile.is_claimed === false && <div className="list-row__sub">Account has not completed role setup.</div>}
            </div>
            <div style={{marginTop:12,paddingTop:10,borderTop:"1px solid #2A2A2A",display:"flex",flexDirection:"column",gap:7}}>
              <div className="card__title" style={{fontSize:13,marginBottom:0}}>Identity Connections</div>
              <div className="list-row__sub">Account identity: {selectedProfile.id}</div>
              <div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center"}}>
                <span className="list-row__sub">Practice identity</span>
                <span style={{fontSize:11,color:"#5FCF9E",fontWeight:700}}>Uses this account</span>
              </div>
              <div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center"}}>
                <span className="list-row__sub">IBA player identity</span>
                {selectedProfile.player_num
                  ? <span style={{fontSize:11,color:"#5FCF9E",fontWeight:700}}>Connected · {selectedProfile.player_num}</span>
                  : <span style={{fontSize:11,color:"#A3A3A3",fontWeight:600}}>Not connected</span>}
              </div>
              <div className="list-row__sub" style={{lineHeight:1.5}}>
                Identity connections are displayed for manager support. IBA player numbers and Practice opponent claims must still be connected through the existing verified account and invite-code flows; managers cannot manually link identities or bypass participant confirmation.
              </div>
            </div>
          </div>
        )}
      {subTab==="codes" && (
        <>
          <div className="card">
            <div className="card__title">Generate Invite Code</div>
            <div className="field"><Label>Role</Label>
              <SearchableOptionSelect
                options={[
                  {value:"captain",label:"Team Captain"},
                  {value:"player",label:"Player"},
                  {value:"manager",label:"League Manager"},
                ]}
                value={newRole}
                onChange={value=>{setNewRole(value);setNewTeamId("");setInviteTeamSearch("");}}
                placeholder="Select a role…" ariaLabel="Invite user role"
                className="input input--select"
              />
            </div>
            {newRole==="captain" && (
              <div className="field">
                <Label>Assign Team</Label>
                <SearchableOptionSelect options={activePickableTeams.map(t=>({value:t.id,label:`${t.name}${t.context ? ` — ${t.context}` : ""}`,searchText:`${t.name} ${t.context ?? ""} ${t.teamNum ?? ""}`}))} value={newTeamId} onChange={setNewTeamId} disabled={activePickableTeams.length===0} placeholder={activePickableTeams.length ? "Choose a team…" : "No matching teams"} ariaLabel="Search teams for invite code" />
                <div style={{fontSize:10.5,color:"#6A6A6A",marginTop:4}}>Captains are assigned a team here — they no longer pick one at registration.</div>
              </div>
            )}
            <button className="btn-primary" onClick={generateInvite} disabled={newRole==="captain" && !newTeamId}><Key size={13}/> Generate Code</button>
            {generated && (
              <div className="generated-code-block">
                <div className="generated-code-block__label">Share this — expires in 7 days</div>
                <div className="generated-code-block__row">
                  <span className="generated-code-block__code">{generated.code}</span>
                  <button className="btn-copy" onClick={()=>copyCode(generated.code)}>{copied?<Check size={13}/>:<Copy size={13}/>}{copied?"Copied":"Copy"}</button>
                </div>
                <div className="generated-code-block__meta">
                  <RolePill role={generated.role} small/>
                  {generated.team_id && <span className="user-team-label">{allTeams.find(t=>t.id===generated.team_id)?.name}</span>}
                </div>
              </div>
            )}
          </div>
          {activeCodes.length>0 && (<>
            <SectionHeader title={`Active (${activeCodes.length})`}/>
            <div className="list">
              {activeCodes.map(c=>{
                const team=c.team_id?allTeams.find(t=>t.id===c.team_id):null;
                const daysLeft=Math.ceil((new Date(c.expires_at)-Date.now())/86400000);
                return (
                  <div key={c.code} className="list-row">
                    <div className="list-row__body" style={{flexDirection:"column",alignItems:"flex-start",gap:4}}>
                      <span className="code-display">{c.code}</span>
                      <div style={{display:"flex",gap:6}}><RolePill role={c.role} small/>{team&&<span className="user-team-label">{team.name}</span>}<span className="code-expiry">{daysLeft}d left</span></div>
                      {c.label_name && <span className="list-row__sub">For {c.label_name}</span>}
                    </div>
                    <div className="list-row__actions">
                      <button className="btn-icon" onClick={()=>copyCode(c.code)}><Copy size={13}/></button>
                      <button className="btn-icon btn-icon--danger" onClick={()=>revokeCode(c.code)}><Trash2 size={13}/></button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>)}
          {usedCodes.length>0 && (<>
            <SectionHeader title={`Used (${usedCodes.length})`}/>
            <div className="list" style={{opacity:.5}}>
              {usedCodes.map(c=>{const usedBy=users.find(u=>u.id===c.used_by);return(
                <div key={c.code} className="list-row">
                  <div className="list-row__body"><span className="code-display">{c.code}</span><RolePill role={c.role} small/>{usedBy&&<span className="user-team-label">@{usedBy.username}</span>}</div>
                </div>
              );})}
            </div>
          </>)}
        </>
      )}
    </>
  );
}


function AnnualMvpInvitationReview({ seasonId }) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await db.getAnnualMvpTournamentInvitations(seasonId);
      if (data?.error) throw new Error(data.error);
      setResult(data);
    } catch (e) {
      setError(e?.message || "Unable to load Annual MVP Tournament invitations.");
      setResult(null);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { refresh(); }, [seasonId]);

  return (
    <div className="card">
      <div className="card__title">Annual MVP Tournament · Top 15 Invitations</div>
      <div style={{fontSize:12,color:"#9A9A9A",lineHeight:1.5,margin:"6px 0 12px"}}>
        Read-only invitation audit using each division's latest complete official IBA MVP report. A player qualifying in multiple formats is assigned to the highest format only: Masters, then Advanced, then Open.
      </div>
      {loading ? <div className="empty-state">Loading official MVP reports…</div> :
        error ? <ErrorMsg>{error}</ErrorMsg> : <>
          <div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:12,marginBottom:10}}>
            <span>Divisions checked: <strong>{result.divisionCount}</strong></span>
            <span>Invitations: <strong>{result.totalInvitations}</strong></span>
            <span>Identity review: <strong>{result.identityReview.length}</strong></span>
          </div>
          {!result.complete && <div style={{fontSize:12,color:"#F0B35A",lineHeight:1.5,marginBottom:10}}>
            The invitation snapshot is incomplete. Do not finalize invitations until every division has a valid official MVP report.
          </div>}
          {result.divisionIssues.map((issue,index) => <div key={issue.divisionId || index} style={{fontSize:11,color:"#F0B35A",padding:"5px 0",borderTop:"1px solid #333"}}>
            {issue.divisionLabel}: {issue.issue}
          </div>)}
          {["Masters","Advanced","Open"].map(format => {
            const rows = result.invitationsByFormat[format] ?? [];
            return <div key={format} style={{marginTop:14}}>
              <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>{format} · {rows.length} invitations</div>
              {!rows.length ? <div className="list-row__sub">No confirmed invitations in this format.</div> :
                rows.map(row => <div className="list-row" key={row.playerNum}>
                  <div className="list-row__body">
                    <span className="list-row__id">{row.position}</span>
                    <div style={{display:"flex",flexDirection:"column",gap:2,flex:1}}>
                      <span className="list-row__name">{row.playerName}</span>
                      <span className="list-row__sub">Player #{row.playerNum} · {row.qualifyingDivisions.map(item => item.divisionLabel).join(", ")}</span>
                      {row.alsoQualifiedIn.length > 0 && <span className="list-row__sub" style={{color:"#5FCF9E"}}>Also qualified in {row.alsoQualifiedIn.join(", ")}; assigned to {format}</span>}
                    </div>
                  </div>
                </div>)}
            </div>;
          })}
          {result.crossFormatResolutions.length > 0 && <div style={{marginTop:14}}>
            <div style={{fontSize:12,fontWeight:700,marginBottom:5}}>Higher-format resolutions</div>
            {result.crossFormatResolutions.map(row => <div key={row.playerNum} className="list-row__sub" style={{padding:"4px 0"}}>
              {row.playerName} (#{row.playerNum}) → {row.eligibleFormat}; lower-format invitation suppressed.
            </div>)}
          </div>}
          {result.identityReview.length > 0 && <div style={{marginTop:14}}>
            <div style={{fontSize:12,fontWeight:700,color:"#F0B35A",marginBottom:5}}>Unlinked identities · manager review</div>
            {result.identityReview.map((row,index) => <div key={row.divisionId+"-"+index} className="list-row__sub" style={{padding:"4px 0"}}>
              {row.playerName} · {row.format} · {row.divisionLabel}: {row.issue}
            </div>)}
          </div>}
          <button className="btn-secondary" style={{marginTop:12}} onClick={refresh}>Refresh official MVP reports</button>
        </>}
    </div>
  );
}

function SeasonalTournamentReview({ seasonId }) {
  const { showConfirm } = useAppDialog();
  const [snapshot, setSnapshot] = useState(null);
  const [existing, setExisting] = useState([]);
  const [drafts, setDrafts] = useState({ championship: [], consolation: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const [result, tournaments] = await Promise.all([
        db.getSeasonalQualificationSnapshot(seasonId),
        db.listSeasonalTournaments(seasonId),
      ]);
      if (result?.error) throw new Error(result.error);
      setSnapshot(result);
      setExisting(tournaments);
      const orderedByCategory = (teams, type) => {
        const priorities = type === "championship"
          ? ["first_place_and_division_champion","first_place_not_division_champion","below_first_division_champion"]
          : ["consolation_champion_back_to_back_wins","consolation_champion_after_bye","consolation_champion_history_unverified","consolation_champion_pending_bracket_history"];
        return (teams ?? []).map(team => ({ ...team })).sort((a,b) => priorities.indexOf(a.seedCategory) - priorities.indexOf(b.seedCategory));
      };
      setDrafts({
        championship: orderedByCategory(result.tournaments?.championship?.teams, "championship"),
        consolation: orderedByCategory(result.tournaments?.consolation?.teams, "consolation"),
      });
    } catch (e) {
      setError(e?.message || "Unable to load seasonal tournament qualification.");
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { refresh(); }, [seasonId]);

  const moveTeam = (type, teamId, direction) => {
    setDrafts(current => {
      const rows = [...(current[type] ?? [])];
      const index = rows.findIndex(team => team.teamId === teamId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= rows.length || rows[target].seedCategory !== rows[index].seedCategory) return current;
      [rows[index], rows[target]] = [rows[target], rows[index]];
      return { ...current, [type]: rows };
    });
  };

  const verifyConsolationHistory = (teamId, value) => {
    setDrafts(current => ({
      ...current,
      consolation: current.consolation.map(team => team.teamId !== teamId ? team : {
        ...team,
        receivedByeHistory: value === "bye" ? true : false,
        receivedBye: value === "bye",
        seedCategory: value === "bye" ? "consolation_champion_after_bye" : "consolation_champion_back_to_back_wins",
        seedCategorySource: "manager_verified",
      }),
    }));
  };

  const createTournament = async type => {
    setSaving(type);
    setError("");
    setNotice("");
    try {
      const result = await db.createSeasonalTournament(seasonId, type, drafts[type]);
      if (result?.error) throw new Error(result.error);
      setNotice(type === "championship" ? "Seasonal Championship bracket confirmed." : "Seasonal Consolation bracket confirmed.");
      await refresh();
    } catch (e) {
      setError(e?.message || "Unable to create the seasonal tournament bracket.");
    } finally {
      setSaving("");
    }
  };

  const reconcileTournament = async (type, saved) => {
    const teamCount = drafts[type]?.length ?? 0;
    const matchCount = saved.matches?.length ?? 0;
    const confirmed = await showConfirm(`Approve reconciliation of the Seasonal ${type === "championship" ? "Championship" : "Consolation"} bracket?\n\nThe current qualification snapshot proposes ${teamCount} teams and ${matchCount} bracket slots. Unplayed slots may be updated. Completed and in-progress matches and their results will be preserved. If the proposed bracket conflicts with recorded results or changes the bracket layout, the operation will be rejected without changing the saved bracket.`, { title: "Approve Bracket Reconciliation", confirmLabel: "Approve & Reconcile" });
    if (!confirmed) return;
    setSaving("reconcile-" + type);
    setError("");
    setNotice("");
    try {
      const result = await db.reconcileSeasonalTournament(saved.id, type, drafts[type]);
      if (result?.error) throw new Error(result.error);
      setNotice(
        `Seasonal ${type === "championship" ? "Championship" : "Consolation"} bracket reconciled. ` +
        `${result.updated_unplayed_matches ?? 0} unplayed slots updated; ` +
        `${result.preserved_recorded_matches ?? 0} recorded matches preserved.`
      );
      await refresh();
    } catch (e) {
      setError(e?.message || "Unable to reconcile the seasonal tournament bracket. The saved bracket remains unchanged.");
    } finally {
      setSaving("");
    }
  };

  const categoryLabels = {
    championship: [
      ["first_place_and_division_champion","Category 1 · First place and Division Champion"],
      ["first_place_not_division_champion","Category 2 · First place, not Division Champion"],
      ["below_first_division_champion","Category 3 · Below first, Division Champion"],
    ],
    consolation: [
      ["consolation_champion_back_to_back_wins","Category 1 · Won with back-to-back wins"],
      ["consolation_champion_after_bye","Category 2 · Won after receiving a bye"],
      ["consolation_champion_history_unverified","History unverified"],
      ["consolation_champion_pending_bracket_history","History pending"],
    ],
  };

  const renderTournament = (type, title) => {
    const current = snapshot?.tournaments?.[type];
    const plan = current?.byePlan;
    const teams = drafts[type] ?? [];
    const saved = existing.find(row => row.tournament_type === type);
    const unresolved = new Set([...(plan?.pendingTeamIds ?? []), ...(plan?.unclassifiedTeamIds ?? [])]);
    const unverified = teams.some(team => type === "consolation" && ![
      "consolation_champion_back_to_back_wins","consolation_champion_after_bye"
    ].includes(team.seedCategory));
    const categoryGroups = categoryLabels[type].map(([category, label]) => ({
      category, label, teams: teams.filter(team => team.seedCategory === category),
    })).filter(group => group.teams.length);
    const canCreate = !saved && teams.length > 0 && !unverified && !snapshot?.error && !snapshot?.divisions?.some(row => row.error);
    return (
      <div className="card" key={type}>
        <div className="card__title">{title}</div>
        {saved ? (
          <>
            <div style={{fontSize:12,color:saved.status==="needs_review"?"#F0B35A":"#5FCF9E",margin:"8px 0"}}>{saved.status==="needs_review"?"Manager review required":"Confirmed"} · {saved.status.replaceAll("_"," ")}</div>
            {saved.status==="needs_review" && (
              <div style={{fontSize:12,color:"#F0B35A",lineHeight:1.5,marginBottom:8}}>
                {saved.review_reason || "An authoritative IBA standings or division-playoff source changed after this bracket was confirmed."}
                {saved.review_required_at ? " Review flag recorded "+new Date(saved.review_required_at).toLocaleString()+"." : ""}
                {" "}The saved bracket and all recorded results remain unchanged. Reconciliation must be explicitly approved by the manager.
              </div>
            )}
            <div style={{fontSize:12,color:"#9A9A9A",marginBottom:8}}>The saved seed order and bracket are retained. This workflow does not overwrite confirmed brackets.</div>
            {saved.status==="needs_review" && (
              <div style={{margin:"12px 0",padding:10,border:"1px solid #8A6A35",borderRadius:8}}>
                <div style={{fontSize:12,fontWeight:700,marginBottom:6}}>Proposed authoritative qualification</div>
                <div style={{fontSize:12,color:"#B8B8B8",marginBottom:8}}>
                  {teams.length} proposed qualifiers · {plan?.bracketSize || "—"} bracket size · {plan?.byeCount ?? "—"} byes
                </div>
                {teams.map((team,index) => (
                  <div key={team.teamId} style={{fontSize:11,padding:"4px 0",borderTop:"1px solid #333"}}>
                    #{index+1} · {team.name || team.teamName || team.teamId} · {team.seedCategory.replaceAll("_"," ")}
                  </div>
                ))}
                <button className="btn-primary" style={{marginTop:12}} disabled={saving!=="" || teams.length===0 || unverified || plan?.requiresReview || !snapshot?.divisions?.every(row=>!row.error)} onClick={()=>reconcileTournament(type,saved)}>
                  {saving==="reconcile-"+type ? "Reconciling…" : "Approve & Reconcile Bracket"}
                </button>
                {(unverified || plan?.requiresReview || snapshot?.divisions?.some(row=>row.error)) && (
                  <div style={{fontSize:11,color:"#F0B35A",marginTop:8}}>Reconciliation is disabled until qualification and seeding inputs are complete and verified.</div>
                )}
              </div>
            )}
            {(saved.entries ?? []).map(entry => (
              <div className="list-row" key={entry.id}>
                <div className="list-row__body">
                  <div className="list-row__name">#{entry.seed_num} · {entry.teams?.name || entry.team_id}</div>
                  <div className="list-row__sub">{entry.seed_category.replaceAll("_"," ")}</div>
                </div>
              </div>
            ))}
            <div style={{fontSize:12,color:"#9A9A9A",marginTop:8}}>{saved.matches?.length ?? 0} bracket slots · {saved.matches?.filter(match => match.is_bye).length ?? 0} automatic byes</div>
          </>
        ) : (
          <>
            <div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:12,margin:"8px 0"}}>
              <span>Qualified: <strong>{plan?.qualifiedTeamCount ?? teams.length}</strong></span>
              <span>Bracket size: <strong>{plan?.bracketSize || "—"}</strong></span>
              <span>Byes: <strong>{plan?.byeCount ?? "—"}</strong></span>
            </div>
            <div style={{fontSize:12,color:"#9A9A9A",lineHeight:1.5,marginBottom:8}}>
              Review the order within each category. Earlier teams receive higher seeds and priority for any byes. This explicit manager ordering resolves ordering decisions that the rulebook does not specify.
            </div>
            {!teams.length ? <div className="empty-state">No teams currently qualify.</div> : categoryGroups.map(group => (
              <div key={group.category} style={{marginTop:12}}>
                <div style={{fontSize:11,fontWeight:700,color:"#9A9A9A",marginBottom:4}}>{group.label}</div>
                {group.teams.map(team => {
                  const index = teams.findIndex(row => row.teamId === team.teamId);
                  const needsReview = unresolved.has(team.teamId) || (type === "consolation" && ![
                    "consolation_champion_back_to_back_wins","consolation_champion_after_bye"
                  ].includes(team.seedCategory));
                  return (
                    <div className="list-row" key={team.teamId}>
                      <div className="list-row__body">
                        <div className="list-row__name">{team.name || team.teamName || team.teamId}</div>
                        <div className="list-row__sub">{team.divisionLabel || team.divisionId || "Division"} · Regular-season position {team.position ?? "—"}</div>
                        {type === "consolation" && team.seedCategory === "consolation_champion_history_unverified" && (
                          <div style={{marginTop:6}}>
                            <select aria-label={"Verify Consolation history for " + (team.name || team.teamId)} value="" onChange={event => verifyConsolationHistory(team.teamId,event.target.value)} style={{maxWidth:"100%",padding:7,borderRadius:6}}>
                              <option value="" disabled>Verify semifinal path…</option>
                              <option value="back_to_back">Won semifinal and final</option>
                              <option value="bye">Received bye, then won final</option>
                            </select>
                          </div>
                        )}
                      </div>
                      <div style={{display:"flex",alignItems:"center",gap:4}}>
                        <div style={{fontSize:10,fontWeight:700,color:needsReview?"#F0B35A":"#9A9A9A"}}>{needsReview?"Review":("Seed "+(index+1))}</div>
                        <button className="btn-secondary" style={{padding:"4px 7px",minWidth:28}} disabled={index===0 || teams[index-1]?.seedCategory!==team.seedCategory} onClick={()=>moveTeam(type,team.teamId,-1)} aria-label={"Move "+(team.name||team.teamId)+" up"}>↑</button>
                        <button className="btn-secondary" style={{padding:"4px 7px",minWidth:28}} disabled={index===teams.length-1 || teams[index+1]?.seedCategory!==team.seedCategory} onClick={()=>moveTeam(type,team.teamId,1)} aria-label={"Move "+(team.name||team.teamId)+" down"}>↓</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
            {plan?.requiresReview && (
              <div style={{fontSize:12,color:"#F0B35A",marginTop:10}}>
                Bye assignment needs review. Use the ordering controls above; unresolved Consolation history must also be verified before confirmation.
              </div>
            )}
            <button className="btn-primary" style={{marginTop:14}} disabled={!canCreate || saving!==""} onClick={()=>createTournament(type)}>
              {saving===type ? "Confirming…" : "Confirm & Create Bracket"}
            </button>
          </>
        )}
      </div>
    );
  };

  if (loading) return <div className="card"><Loader /></div>;
  if (error && !snapshot) return <div className="card"><SectionHeader title="Seasonal Tournament Review" /><ErrorMsg>{error}</ErrorMsg><button className="btn-secondary" onClick={refresh}>Retry</button></div>;
  if (!snapshot) return null;

  return (
    <div style={{marginBottom:16}}>
      <SectionHeader title="Seasonal Tournament Qualification & Brackets" />
      <div style={{fontSize:12,color:"#9A9A9A",lineHeight:1.5,marginBottom:10}}>
        Season-wide view across all divisions. Qualification uses official final IBA standings and recorded division playoff results. Confirmed seasonal brackets are separate from division playoffs and do not modify their results.
      </div>
      {error && <div className="card"><ErrorMsg>{error}</ErrorMsg></div>}
      {notice && <div className="card" style={{color:"#5FCF9E",fontSize:12}}>{notice}</div>}
      {(snapshot.divisions ?? []).some(row => row.error) && (
        <div className="card" style={{border:"1px solid #92400E"}}>
          <div className="card__title">Some divisions need attention</div>
          {(snapshot.divisions ?? []).filter(row => row.error).map(row => (
            <div key={row.division.id} className="list-row">
              <div className="list-row__body"><div className="list-row__name">Division {row.division.num ?? row.division.name}</div><div className="list-row__sub">{row.error}</div></div>
            </div>
          ))}
        </div>
      )}
      {renderTournament("championship","Seasonal Championship")}
      {renderTournament("consolation","Seasonal Consolation")}
      <button className="btn-secondary" onClick={refresh}>Refresh qualification</button>
    </div>
  );
}

// ─── Playoff Bracket View (shared: read-only display used by both the
// manager's Playoffs tab and Match Lookup / History) ───────────────────────
function PlayoffBracketView({ matches, teams }) {
  const nameOf = (id) => teams.find(t => t.id === id)?.name ?? (id ? "TBD" : "TBD");
  const groups = {};
  for (const m of matches) (groups[m.bracket_group] ??= []).push(m);

  const championship = Object.values(groups).filter(g => g[0].bracket_type === "championship");
  const consolation = Object.values(groups).filter(g => g[0].bracket_type === "consolation");

  const renderBracket = (group) => {
    const label = group[0].bracket_label;
    const semis = group.filter(m => m.round === "semifinal").sort((a,b) => a.slot_num - b.slot_num);
    const final = group.find(m => m.round === "final");
    return (
      <div key={label} className="card">
        <div className="card__title">{label}</div>
        {semis.map(s => (
          <div key={s.id} className="bracket-row">
            <div className={`bracket-row__team ${s.winner_team_id===s.team_home_id?"bracket-row__team--won":""}`}>
              {s.seed_home && <span className="bracket-row__seed">#{s.seed_home}</span>} {nameOf(s.team_home_id)}
            </div>
            <div className="bracket-row__vs">{s.is_bye_home || s.is_bye_away ? "bye" : "vs"}</div>
            <div className={`bracket-row__team ${s.winner_team_id===s.team_away_id?"bracket-row__team--won":""}`}>
              {s.seed_away && <span className="bracket-row__seed">#{s.seed_away}</span>} {nameOf(s.team_away_id)}
            </div>
          </div>
        ))}
        {final && (
          <>
            <div className="bracket-divider">Final</div>
            <div className="bracket-row">
              <div className={`bracket-row__team ${final.winner_team_id===final.team_home_id?"bracket-row__team--won":""}`}>{nameOf(final.team_home_id)}</div>
              <div className="bracket-row__vs">vs</div>
              <div className={`bracket-row__team ${final.winner_team_id===final.team_away_id?"bracket-row__team--won":""}`}>{nameOf(final.team_away_id)}</div>
            </div>
            {final.winner_team_id && (
              <div className="bracket-champion"><Trophy size={13}/> {nameOf(final.winner_team_id)} — {group[0].bracket_type==="championship"?"Division Champion":"Consolation Champion"}</div>
            )}
          </>
        )}
      </div>
    );
  };

  if (championship.length === 0 && consolation.length === 0) {
    return <div className="empty-state">No playoff bracket generated yet.</div>;
  }
  return (
    <>
      {championship.map(renderBracket)}
      {consolation.map(renderBracket)}
    </>
  );
}

// ─── Playoffs read-only view (Match Lookup / History) ──────────────────────
function PlayoffsHistoryView({ divisionId, teams }) {
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    db.listPlayoffBrackets(divisionId).then(m => {
      if (!cancelled) setMatches(m ?? []);
    }).catch(e => {
      if (!cancelled) setLoadError(e?.message || "Unable to load playoff history.");
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [divisionId]);
  if (loading) return <Loader/>;
  if (loadError) return <div className="empty-state">{loadError}</div>;
  return <PlayoffBracketView matches={matches} teams={teams} />;
}

// ─── Playoffs Tab (manager: generate + review brackets) ────────────────────
function PlayoffsTab({ divisionId, teams }) {
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState(null);

  const refresh = () => {
    setLoading(true);
    setError("");
    db.listPlayoffBrackets(divisionId).then(m => setMatches(m ?? []))
      .catch(e => setError(e?.message || "Unable to load playoff brackets."))
      .finally(() => setLoading(false));
  };
  useEffect(refresh, [divisionId]);

  const hasChampionship = matches.some(m => m.bracket_type === "championship");
  const hasConsolation = matches.some(m => m.bracket_type === "consolation");

  const genChampionship = async () => {
    setGenerating(true); setError("");
    const result = await db.generateChampionshipBracket(divisionId);
    setGenerating(false);
    if (result?.error) { setError(result.error); return; }
    refresh();
  };

  const previewConsolation = async () => {
    setGenerating(true); setError("");
    const result = await db.previewConsolationBrackets(divisionId);
    setGenerating(false);
    if (result?.error) { setError(result.error); return; }
    if (!result.brackets?.length) { setError("No consolation teams found (need standings for 5th place or lower)."); return; }
    setProposal(result.brackets);
  };

  const moveTeam = (teamId, fromLabel, toLabel) => {
    setProposal(prev => {
      const next = prev.map(b => ({ ...b, teams: b.teams.filter(t => t.teamId !== teamId) }));
      const moved = prev.find(b => b.label === fromLabel).teams.find(t => t.teamId === teamId);
      const target = next.find(b => b.label === toLabel);
      if (target) target.teams.push(moved);
      return next;
    });
  };

  const confirmConsolation = async () => {
    setGenerating(true); setError("");
    const ok = await db.generateConsolationBrackets(divisionId, proposal);
    setGenerating(false);
    if (!ok) { setError("Could not save consolation brackets."); return; }
    setProposal(null);
    refresh();
  };

  if (loading) return <Loader/>;

  if (proposal) {
    return (
      <>
        <SectionHeader title="Review Consolation Brackets"/>
        <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:8}}>
          Suggested groupings of 4, pulling in teams from other divisions in this season where needed to fill a bracket. Move a team between brackets if this doesn't look right, then confirm.
        </div>
        {proposal.map(b => (
          <div key={b.label} className="card">
            <div className="card__title">{b.label} ({b.teams.length})</div>
            {b.teams.map(t => (
              <div key={t.teamId} className="list-row">
                <div className="list-row__body"><span className="list-row__name">{t.name}</span></div>
                <select className="input input--select" style={{maxWidth:160}} value={b.label} onChange={e=>moveTeam(t.teamId, b.label, e.target.value)}>
                  {proposal.map(pb => <option key={pb.label} value={pb.label}>{pb.label}</option>)}
                </select>
              </div>
            ))}
          </div>
        ))}
        {error && <ErrorMsg>{error}</ErrorMsg>}
        <div style={{display:"flex",gap:8}}>
          <button className="btn-secondary" onClick={()=>setProposal(null)}>Cancel</button>
          <button className="btn-primary" onClick={confirmConsolation} disabled={generating}>{generating?"Saving…":"Confirm & Generate"}</button>
        </div>
      </>
    );
  }

  return (
    <>
      <SectionHeader title="Playoffs"/>
      {!hasChampionship && (
        <div className="card">
          <div className="card__title">Championship Bracket</div>
          <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Seeds the top 4 teams by regular-season standings: 1 vs 4, 2 vs 3.</div>
          <button className="btn-primary" onClick={genChampionship} disabled={generating}>{generating?"Generating…":"Generate Championship Bracket"}</button>
        </div>
      )}
      {!hasConsolation && (
        <div className="card">
          <div className="card__title">Consolation Bracket</div>
          <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Groups 5th place & below into brackets of 4, borrowing from other divisions in this season if needed.</div>
          <button className="btn-primary" onClick={previewConsolation} disabled={generating}>{generating?"Loading…":"Preview Consolation Brackets"}</button>
        </div>
      )}
      {error && <ErrorMsg>{error}</ErrorMsg>}
      <PlayoffBracketView matches={matches} teams={teams} />
    </>
  );
}

// ─── Locations Tab ────────────────────────────────────────────────────────────
function formatAddress(loc) {
  return [loc.street, loc.city, loc.state, loc.zip].filter(part => part && part.trim()).join(", ");
}

function LocationsTab({ locations, onRefresh }) {
  const { showAlert, showConfirm } = useAppDialog();
  const [newName, setNewName] = useState("");
  const [newStreet, setNewStreet] = useState("");
  const [newCity, setNewCity] = useState("");
  const [newState, setNewState] = useState("");
  const [newZip, setNewZip] = useState("");
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState(null);
  const [editName, setEditName] = useState("");
  const [editStreet, setEditStreet] = useState("");
  const [editCity, setEditCity] = useState("");
  const [editState, setEditState] = useState("");
  const [editZip, setEditZip] = useState("");
  const [error, setError] = useState("");

  const addLocation = async () => {
    if (!newName.trim()) return;
    setAdding(true);
    const result = await db.createLocation(newName.trim(), {
      street: newStreet.trim(), city: newCity.trim(), state: newState.trim(), zip: newZip.trim(),
    });
    setAdding(false);
    if (!result) { setError("Could not add — that location may already exist."); return; }
    setError(""); setNewName(""); setNewStreet(""); setNewCity(""); setNewState(""); setNewZip(""); onRefresh();
  };
  const startEdit = (loc) => {
    setEditId(loc.id); setEditName(loc.name);
    setEditStreet(loc.street ?? ""); setEditCity(loc.city ?? ""); setEditState(loc.state ?? ""); setEditZip(loc.zip ?? "");
    setError("");
  };
  const saveEdit = async () => {
    if (!editName.trim()) return;
    const ok = await db.updateLocation(editId, editName.trim(), {
      street: editStreet.trim(), city: editCity.trim(), state: editState.trim(), zip: editZip.trim(),
    });
    if (!ok) { setError("Could not save — that location may already exist."); return; }
    setError(""); setEditId(null); onRefresh();
  };
  const removeLocation = async (loc) => {
    if (!(await showConfirm(`Remove "${loc.name}" from the locations list? Teams already using it keep their venue text — this just removes it from the dropdown.`, { destructive: true, confirmLabel: "Remove" }))) return;
    const ok = await db.deleteLocation(loc.id);
    if (!ok) { setError("Could not remove location."); return; }
    setError(""); onRefresh();
  };

  return (
    <>
      <SectionHeader title={`Locations (${locations.length})`} />
      <div className="card">
        <div className="field"><Label>Location Name</Label>
          <input className="input" value={newName} onChange={e=>setNewName(e.target.value)} placeholder="e.g. Corner Pocket Billiards"
            onKeyDown={e=>{ if (e.key==="Enter") addLocation(); }} />
        </div>
        <div className="field"><Label>Street Address</Label>
          <input className="input" value={newStreet} onChange={e=>setNewStreet(e.target.value)} placeholder="e.g. 123 Main St"
            onKeyDown={e=>{ if (e.key==="Enter") addLocation(); }} />
        </div>
        <div style={{display:"flex",gap:8}}>
          <div className="field" style={{flex:2}}><Label>City</Label>
            <input className="input" value={newCity} onChange={e=>setNewCity(e.target.value)} placeholder="City"
              onKeyDown={e=>{ if (e.key==="Enter") addLocation(); }} />
          </div>
          <div className="field" style={{flex:1}}><Label>State</Label>
            <input className="input" value={newState} onChange={e=>setNewState(e.target.value)} placeholder="State"
              onKeyDown={e=>{ if (e.key==="Enter") addLocation(); }} />
          </div>
          <div className="field" style={{flex:1}}><Label>Zip</Label>
            <input className="input" value={newZip} onChange={e=>setNewZip(e.target.value)} placeholder="Zip"
              onKeyDown={e=>{ if (e.key==="Enter") addLocation(); }} />
          </div>
        </div>
        <button className="btn-primary" onClick={addLocation} disabled={!newName.trim()||adding}><Plus size={13}/> {adding?"Adding…":"Add Location"}</button>
        {error && <ErrorMsg>{error}</ErrorMsg>}
      </div>
      {locations.length===0
        ? <div className="empty-state">No locations yet. Add one above.</div>
        : (
          <div className="list">
            {locations.map(loc => (
              <div key={loc.id} className="list-row">
                {editId===loc.id ? (
                  <div className="list-row__edit" style={{flexDirection:"column",alignItems:"stretch",gap:8}}>
                    <input className="edit-input" value={editName} onChange={e=>setEditName(e.target.value)} placeholder="Location name"
                      onKeyDown={e=>{ if (e.key==="Enter") saveEdit(); }} />
                    <input className="edit-input" value={editStreet} onChange={e=>setEditStreet(e.target.value)} placeholder="Street address"
                      onKeyDown={e=>{ if (e.key==="Enter") saveEdit(); }} />
                    <div style={{display:"flex",gap:6}}>
                      <input className="edit-input" style={{flex:2}} value={editCity} onChange={e=>setEditCity(e.target.value)} placeholder="City"
                        onKeyDown={e=>{ if (e.key==="Enter") saveEdit(); }} />
                      <input className="edit-input" style={{flex:1}} value={editState} onChange={e=>setEditState(e.target.value)} placeholder="State"
                        onKeyDown={e=>{ if (e.key==="Enter") saveEdit(); }} />
                      <input className="edit-input" style={{flex:1}} value={editZip} onChange={e=>setEditZip(e.target.value)} placeholder="Zip"
                        onKeyDown={e=>{ if (e.key==="Enter") saveEdit(); }} />
                    </div>
                    <div className="list-row__edit-actions" style={{justifyContent:"flex-end"}}>
                      <button className="btn-icon btn-icon--confirm" onClick={saveEdit}><Check size={14}/></button>
                      <button className="btn-icon btn-icon--cancel" onClick={()=>setEditId(null)}><X size={14}/></button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="list-row__body">
                      <div style={{flex:1}}>
                        <div className="list-row__name">{loc.name}</div>
                        {formatAddress(loc) && <div className="list-row__sub">{formatAddress(loc)}</div>}
                      </div>
                    </div>
                    <div className="list-row__actions">
                      <button className="btn-icon" onClick={()=>startEdit(loc)}><Edit2 size={13}/></button>
                      <button className="btn-icon btn-icon--danger" onClick={()=>removeLocation(loc)}><Trash2 size={13}/></button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
    </>
  );
}


// ─── Teams Tab ────────────────────────────────────────────────────────────────
function TeamsTab({ teams, onSave, onDeleteTeam, readOnly, onNext, hideReadOnlyBanner, captainsByTeam, locations, onAssignCaptain, onRemoveCaptain, onGenerateCaptainInvite }) {
  const { showAlert, showConfirm } = useAppDialog();
  const [pasteMode, setPasteMode] = useState(!readOnly && teams.length===0);
  const [raw, setRaw]       = useState("");
  const [parsed, setParsed] = useState([]);
  const [parseErr, setParseErr] = useState("");
  const [editId, setEditId] = useState(null);
  const [editData, setEditData] = useState({});
  const [saved, setSaved]   = useState(false);
  const [byeAutoAdded, setByeAutoAdded] = useState(false);
  // Only ever fetched in the manager-editable context (never on the
  // read-only Team & Player Information view) -- keeps the full profile
  // list (names, phone numbers) from being pulled for roles that don't
  // need it.
  const [allProfiles, setAllProfiles] = useState(null);
  useEffect(() => { if (!readOnly && onAssignCaptain) db.listProfiles().then(setAllProfiles); }, [readOnly]);

  const handleParse  = () => {
    const r = parseTeams(raw);
    if (!r.length) { setParseErr("No valid rows."); return; }
    // Odd number of teams means someone would have no opponent -- auto-add a
    // BYE team so pairings always work out. The next number is scoped to THIS
    // division specifically -- combining its existing saved teams with the
    // freshly pasted ones (in case this paste doesn't represent every team
    // already on file), never numbers from any other division.
    const isOdd = r.length % 2 === 1;
    const finalTeams = isOdd
      ? [...r, { teamNum: nextTeamNumber([...teams, ...r]), name: "BYE - No Match", venue: "", isBye: true }]
      : r;
    setByeAutoAdded(isOdd);
    setParseErr(""); setParsed(finalTeams);
  };
  const handleImport = async () => {
    if (!onSave) { setParseErr("No division selected. Add a division to this season first (Season tab → expand season → add division)."); return; }
    const ok = await onSave(parsed);
    if (ok === false) { setParseErr("Could not save — check for duplicate team numbers within this division."); return; }
    setPasteMode(false); setSaved(true); setTimeout(()=>setSaved(false),2000);
  };
  const saveEdit = async () => {
    const ok = await onSave(teams.map(t=>t.id===editId?{...editData}:t));
    if (ok === false) { showAlert("Could not save — that team number may already be in use in this division."); return; }
    setEditId(null);
  };
  const deleteTeam = async (teamId) => { if (onDeleteTeam) await onDeleteTeam(teamId); };

  return (
    <>
      <SectionHeader title={`Teams (${teams.length})`} action={!readOnly&&teams.length>0?(pasteMode?"Cancel":"Re-import"):null} onAction={()=>setPasteMode(v=>!v)}/>
      {readOnly && !hideReadOnlyBanner && <div className="readonly-bar">Read-only</div>}
      {!readOnly && (pasteMode||!teams.length) && (
        <PasteImporter label="Paste team list" hint="ID ⇥ Team Name ⇥ Venue — one per line"
          raw={raw} setRaw={setRaw} onParse={handleParse} parseErr={parseErr}
          onClear={()=>{setRaw("");setParsed([]);setParseErr("");setByeAutoAdded(false);}}
          preview={parsed.length>0&&(<>
            {byeAutoAdded && <div className="import-warning-block__hint" style={{marginBottom:6}}>Odd number of teams — a BYE team (#{parsed[parsed.length-1].teamNum}) was added automatically.</div>}
            <PreviewList rows={parsed.map(t=>({id:t.teamNum,name:t.name+(t.isBye?" (BYE)":""),sub:t.venue}))}/>
          </>)}
          onImport={parsed.length?handleImport:null} importLabel={`Import ${parsed.length} teams`} saved={saved}/>
      )}
      {(!pasteMode||readOnly) && teams.length>0 && (        <div className="list">
          {teams.map(team=>(
            <div key={team.id} className="list-row">
              {!readOnly && editId===team.id ? (
                <div className="list-row__edit" style={{flexDirection:"column",alignItems:"stretch",gap:8}}>
                  <div style={{display:"flex",gap:6}}>
                    <input className="edit-input" style={{width:112,minWidth:112,flex:"0 0 112px"}} aria-label="Team number" value={editData.teamNum} onChange={e=>setEditData(d=>({...d,teamNum:e.target.value}))}/>
                    <input className="edit-input" style={{flex:"1 1 0",minWidth:0,maxWidth:320}} aria-label="Team name" value={editData.name} onChange={e=>setEditData(d=>({...d,name:e.target.value}))}/>
                  </div>
                  <SearchableOptionSelect options={[...(editData.venue && !locations?.some(l=>l.name===editData.venue) ? [{value:editData.venue,label:`${editData.venue} (not in list)`,searchText:editData.venue}] : []), ...(locations ?? []).map(l=>({value:l.name,label:l.name,searchText:l.name}))]} value={editData.venue} onChange={value=>setEditData(d=>({...d,venue:value}))} placeholder="Choose a venue…" ariaLabel="Search team venues" className="edit-input edit-input--sub" clearLabel="Clear venue" />
                  {!team.isBye && onAssignCaptain && (
                    <CaptainField team={team} allProfiles={allProfiles} captainsByTeam={captainsByTeam}
                      onAssign={(newId)=>onAssignCaptain(team.id, newId)}
                      onRemove={(profileId)=>onRemoveCaptain(profileId, team.id)}
                      onGenerateInvite={(name)=>onGenerateCaptainInvite(team.id, name)}
                      onRefreshProfiles={()=>db.listProfiles().then(setAllProfiles)} />
                  )}
                  <div className="list-row__edit-actions" style={{justifyContent:"flex-end"}}>
                    <button className="btn-icon btn-icon--confirm" onClick={saveEdit}><Check size={14}/></button>
                    <button className="btn-icon btn-icon--cancel"  onClick={()=>setEditId(null)}><X size={14}/></button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="list-row__body">
                    <span className="list-row__id">{team.teamNum}</span>
                    <div style={{display:"flex",flexDirection:"column",gap:1}}>
                      <div style={{display:"flex",alignItems:"center",gap:6}}>
                        <span className="list-row__name">{team.name}</span>
                        {team.isBye && <span className="week-special-badge">BYE</span>}
                      </div>
                      <span className="list-row__sub">{team.venue}</span>
                      {!team.isBye && (() => {
                        const cap = captainsByTeam?.[team.id];
                        return (
                          <span className="list-row__sub" style={{color: cap ? "#9A9A9A" : "#6A6A6A", fontStyle: cap ? "normal" : "italic"}}>
                            {cap ? `Captain: ${cap.username}${cap.phone ? ` · ${cap.phone}` : ""}` : "Captain TBD"}
                          </span>
                        );
                      })()}
                      {!team.isBye && team.rosterSubmittedAt && (
                        <span className="list-row__sub" style={{color:"#5FCF9E"}}>Roster submitted {new Date(team.rosterSubmittedAt).toLocaleDateString()}</span>
                      )}
                    </div>
                  </div>
                  {!readOnly && (
                    <div className="list-row__actions">
                      <button className="btn-icon" onClick={()=>{setEditId(team.id);setEditData({...team});}}><Edit2 size={13}/></button>
                      <button className="btn-icon btn-icon--danger" onClick={()=>deleteTeam(team.id)}><Trash2 size={13}/></button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {!readOnly && teams.length>0 && teams.length<2 && (
        <div className="readonly-bar">Import at least 2 teams to continue to Schedule</div>
      )}
      {!readOnly && teams.length>=2 && <button className="btn-next" onClick={onNext}>Next: Import Schedule <ChevronRight size={14}/></button>}
    </>
  );
}

// Lets a manager either assign an existing account as a team's captain, or
// generate an invite code for someone who doesn't have one yet. There's no
// separate "captains" table -- a captain IS just a profile with
// role='captain' with an active profile_team_memberships row for the team.
// Assigning a new captain over an existing one hands off in one
// action (demotes the outgoing captain) so a team never ends up with two
// captains because a manager forgot a manual cleanup step.
function SearchableTeamSelect({ teams, value, onChange, search = "", onSearch, placeholder = "Select a team…", ariaLabel = "Search teams", className = "input input--select", disabled = false }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointer = event => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
        onSearch("");
      }
    };
    const closeOnEscape = event => {
      if (event.key === "Escape") {
        setOpen(false);
        onSearch("");
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, onSearch]);
  const query = search.trim().toLowerCase();
  const selected = (teams ?? []).find(t => t.id === value);
  const visibleTeams = (teams ?? []).filter(t =>
    `${t.name ?? ""} ${t.context ?? ""} ${t.teamNum ?? ""}`.toLowerCase().includes(query)
  );
  const optionLabel = t => `${t.name ?? "Unnamed team"}${t.context ? ` — ${t.context}` : ""}${t.isBye ? " (BYE)" : ""}`;
  const clearSelection = () => {
    onChange("");
    onSearch("");
    setOpen(true);
  };
  return (
    <div ref={rootRef} style={{position:"relative",minWidth:0}}>
      <div style={{position:"relative",display:"flex",alignItems:"center"}}>
        <input
          className={className}
          style={{width:"100%",minWidth:0,boxSizing:"border-box",paddingRight:selected ? 38 : 12}}
          value={open ? search : (selected ? optionLabel(selected) : search)}
          onFocus={() => setOpen(true)}
          onClick={() => { if (!open) { onSearch(""); setOpen(true); } }}
          onChange={e => { onSearch(e.target.value); setOpen(true); }}
          onKeyDown={e => {
            if (e.key === "Escape") { setOpen(false); onSearch(""); }
            if (e.key === "Enter" && open && visibleTeams.length === 1) {
              e.preventDefault();
              onChange(visibleTeams[0].id);
              onSearch("");
              setOpen(false);
            }
          }}
          placeholder={placeholder.replace(/[.…]+$/, "") + " — type to search"}
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={open}
          disabled={disabled}
          autoComplete="off"
        />
        {selected && !disabled && (
          <button type="button" aria-label="Clear selected team" title="Clear selection"
            onMouseDown={e=>e.preventDefault()}
            onClick={clearSelection}
            style={{position:"absolute",right:6,width:28,height:28,border:0,borderRadius:6,background:"transparent",color:"#9A9A9A",fontSize:20,lineHeight:"20px",cursor:"pointer"}}>
            ×
          </button>
        )}
      </div>
      {open && !disabled && (
        <div role="listbox" aria-label={ariaLabel}
          style={{position:"absolute",zIndex:50,top:"calc(100% + 4px)",left:0,right:0,maxHeight:240,overflowY:"auto",background:"#1C1C1C",border:"1px solid #3A3A3A",borderRadius:9,boxShadow:"0 8px 24px rgba(0,0,0,.35)"}}>
          {visibleTeams.length ? visibleTeams.map(t => (
            <button type="button" role="option" aria-selected={t.id===value} key={t.id}
              onMouseDown={e=>e.preventDefault()}
              onClick={()=>{onChange(t.id);onSearch("");setOpen(false);}}
              style={{display:"block",width:"100%",textAlign:"left",padding:"11px 12px",border:0,borderBottom:"1px solid #2A2A2A",background:t.id===value?"#0B3D2E":"transparent",color:"#E0E0E0",fontSize:13,cursor:"pointer"}}>
              {optionLabel(t)}
            </button>
          )) : (
            <div style={{padding:"11px 12px",fontSize:12,color:"#8A8A8A"}}>No matching teams</div>
          )}
        </div>
      )}
      {open && query && <div style={{fontSize:11,color:"#8A8A8A",marginTop:3}}>{visibleTeams.length} matching team{visibleTeams.length===1?"":"s"}</div>}
    </div>
  );
}

function CaptainField({ team, allProfiles, captainsByTeam, onAssign, onRemove, onGenerateInvite, onRefreshProfiles }) {
  const { showAlert, showConfirm } = useAppDialog();
  const [mode, setMode] = useState("existing"); // "existing" | "invite"

  const [pickedId, setPickedId] = useState("");
  const [captainSearch, setCaptainSearch] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [generated, setGenerated] = useState(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  if (!allProfiles) return <div style={{fontSize:11,color:"#6A6A6A"}}>Loading captain options…</div>;

  const currentCaptainId = captainsByTeam?.[team.id]?.profileId ?? null;
  const currentCaptain = allProfiles.find(p => p.id === currentCaptainId) ?? null;
  const candidates = allProfiles
    .filter(p => p.is_active !== false && p.id !== currentCaptain?.id)
    .sort((a,b) => (a.username||"").localeCompare(b.username||""));
  const labelFor = (p) => `${p.username}${p.role==="captain" && p.team_id ? " (captain elsewhere)" : p.role==="manager" ? " (manager)" : ""}`;

  const assignExisting = async () => {
    const picked = candidates.find(p => p.id === pickedId);
    if (!picked) { setErr("Pick a valid account from the list."); return; }
    if (picked.role === "captain") {
      if (!(await showConfirm(`${picked.username} already has captain access. Assign them as captain of ${team.name} too?`))) return;
    }
    setSaving(true); setErr("");
    const ok = await onAssign(picked.id, currentCaptain?.id ?? null);
    setSaving(false);
    if (!ok) { setErr("Could not assign captain."); return; }
    setPickedId(""); onRefreshProfiles();
  };
  const removeCaptain = async () => {
    if (!currentCaptain) return;
    if (!(await showConfirm(`Remove ${currentCaptain.username} as captain of ${team.name}?`, { destructive: true, confirmLabel: "Remove captain" }))) return;
    setSaving(true); setErr("");
    const ok = await onRemove(currentCaptain.id);
    setSaving(false);
    if (!ok) { setErr("Could not remove captain."); return; }
    onRefreshProfiles();
  };
  const generateInvite = async () => {
    setSaving(true); setErr("");
    const code = await onGenerateInvite(inviteName.trim());
    setSaving(false);
    if (!code) { setErr("Could not generate code."); return; }
    setGenerated(code);
  };
  const copyCode = () => { navigator.clipboard?.writeText(generated.code).catch(()=>{}); setCopied(true); setTimeout(()=>setCopied(false),2000); };

  return (
    <div className="field" style={{margin:0}}>
      <Label>Captain</Label>
      {currentCaptain && (
        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
          <span className="user-team-label">@{currentCaptain.username}{currentCaptain.phone_number?` · ${currentCaptain.phone_number}`:""}</span>
          <button className="btn-icon btn-icon--danger" onClick={removeCaptain} title="Remove captain"><X size={12}/></button>
        </div>
      )}
      <div className="seg-control" style={{marginBottom:6}}>
        <button className={`seg-btn ${mode==="existing"?"seg-btn--active":""}`} onClick={()=>{setMode("existing");setErr("");}}>
          {currentCaptain?"Reassign":"Assign Existing"}
        </button>
        <button className={`seg-btn ${mode==="invite"?"seg-btn--active":""}`} onClick={()=>{setMode("invite");setErr("");}}>Invite New Captain</button>
      </div>
      {mode==="existing" ? (
        <div style={{display:"flex",flexDirection:"column",gap:6}}>
          <SearchableOptionSelect options={candidates.map(p=>({value:p.id,label:labelFor(p),searchText:`${labelFor(p)} ${p.phone_number ?? ""}`}))} value={pickedId} onChange={setPickedId} disabled={saving} placeholder="Select a captain…" ariaLabel="Search captain accounts" className="edit-input" />
          <button className="btn-icon btn-icon--confirm" onClick={assignExisting} disabled={!pickedId||saving}><Check size={13}/></button>
        </div>
      ) : (
        <div style={{display:"flex",flexDirection:"column",gap:6}}>
          <input className="edit-input" placeholder="Captain's name (for your reference)" value={inviteName} onChange={e=>setInviteName(e.target.value)} />
          <button className="btn-sm btn-sm--accent" onClick={generateInvite} disabled={saving} style={{alignSelf:"flex-start"}}>
            <Key size={12}/> Generate Invite Code
          </button>
          {generated && (
            <div className="generated-code-block">
              <div className="generated-code-block__label">Share this — expires in 7 days</div>
              <div className="generated-code-block__row">
                <span className="generated-code-block__code">{generated.code}</span>
                <button className="btn-copy" onClick={copyCode}>{copied?<Check size={13}/>:<Copy size={13}/>}{copied?"Copied":"Copy"}</button>
              </div>
            </div>
          )}
        </div>
      )}
      {err && <ErrorMsg>{err}</ErrorMsg>}
    </div>
  );
}

// ─── Schedule Tab ─────────────────────────────────────────────────────────────
function ScheduleTab({ schedule, teams, onSave, onAddPairing, onUpdatePairing, onDeletePairing, readOnly, onNext, hideReadOnlyBanner }) {
  const [pasteMode, setPasteMode] = useState(!readOnly&&schedule.length===0);
  const [raw, setRaw]     = useState("");
  const [parsed, setParsed]   = useState([]);
  const [parseErr, setParseErr] = useState("");
  const [saved, setSaved]   = useState(false);
  const [expanded, setExpanded] = useState(null);
  const teamByIndex = (n) => teams[n-1]??null;
  const sortedTeams = [...teams].sort((a,b)=>a.name.localeCompare(b.name));
  const sortedSchedule = db.sortScheduleWeeks(schedule);

  const handleParse  = () => { const r=parseSchedule(raw); if(!r.length){setParseErr("No weeks found.");return;} setParseErr("");setParsed(r); };
  const handleImport = async () => {
    if (!onSave) { setParseErr("No division selected. Add a division to this season first (Season tab → expand season → add division)."); return; }
    await onSave(parsed); setPasteMode(false); setSaved(true); setTimeout(()=>setSaved(false),2000);
  };

  return (
    <>
      <SectionHeader title={`Schedule (${schedule.length} weeks)`} action={!readOnly&&schedule.length>0?(pasteMode?"Cancel":"Re-import"):null} onAction={()=>setPasteMode(v=>!v)}/>
      {readOnly && !hideReadOnlyBanner && <div className="readonly-bar">Read-only</div>}
      {!readOnly && (pasteMode||!schedule.length) && (
        <PasteImporter label="Paste schedule" hint="Week# ⇥ Date, then pairing line: 1vs2  3vs4 …"
          raw={raw} setRaw={setRaw} onParse={handleParse} parseErr={parseErr}
          onClear={()=>{setRaw("");setParsed([]);setParseErr("");}}
          preview={parsed.length>0&&<PreviewList rows={parsed.map(w=>({id:w.week?`Wk ${w.week}`:"—",name:w.date,sub:w.special??`${w.pairings.length} matches`}))}/>}
          onImport={parsed.length?handleImport:null} importLabel={`Import ${parsed.length} weeks`} saved={saved}/>
      )}
      {(!pasteMode||readOnly) && schedule.length>0 && (
        <div className="list">
          {sortedSchedule.map((week,i)=>{
            const isExpanded=expanded===i, isSpecial=!!week.special&&!week.pairings.length;
            return (
              <div key={i} className={`list-row ${isSpecial?"list-row--special":""}`}>
                <div className="list-row__week-header" onClick={()=>!isSpecial&&setExpanded(isExpanded?null:i)}>
                  <div className="list-row__body">
                    <span className="list-row__id">{week.week?`Wk ${week.week}`:"—"}</span>
                    <span className="list-row__name">{week.date}</span>
                    {week.isPlayoff && week.playoffLabel && <span className="week-special-badge" style={{color:"#F59E0B"}}>{week.playoffLabel}</span>}
                    {!week.isPlayoff && week.special?<span className="week-special-badge">{week.special}</span>:null}
                    {!week.isPlayoff && !week.special && <span className="list-row__sub">{week.pairings.length} matches</span>}
                  </div>
                  {!isSpecial&&(isExpanded?<ChevronUp size={14} color="#9A9A9A"/>:<ChevronDown size={14} color="#9A9A9A"/>)}
                </div>
                {isExpanded&&(
                  <div className="week-pairings">
                    {week.pairings.map((p,j)=>(
                      <PairingRow key={p.id ?? j} pairing={p} teamByIndex={teamByIndex} sortedTeams={sortedTeams}
                        readOnly={readOnly} onUpdatePairing={onUpdatePairing} onDeletePairing={onDeletePairing}/>
                    ))}
                    {!readOnly && onAddPairing && (
                      <AddPairingRow weekId={week.id} sortedTeams={sortedTeams} onAddPairing={onAddPairing}/>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!readOnly && onNext && schedule.length>0 && <button className="btn-next" onClick={onNext}>Next: Import Players <ChevronRight size={14}/></button>}
    </>
  );
}

function PairingRow({ pairing: p, teamByIndex, sortedTeams, readOnly, onUpdatePairing, onDeletePairing }) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [homeId, setHomeId] = useState(p.homeTeamId ?? "");
  const [awayId, setAwayId] = useState(p.awayTeamId ?? "");
  const [homeSearch, setHomeSearch] = useState("");
  const [awaySearch, setAwaySearch] = useState("");
  const home = teamByIndex(p.home), away = teamByIndex(p.away);
  const isBye = !!(home?.isBye || away?.isBye);

  const startEdit = () => { setHomeId(p.homeTeamId ?? ""); setAwayId(p.awayTeamId ?? ""); setEditing(true); };
  const save = async () => {
    if (!homeId || !awayId || !p.id) { setEditing(false); return; }
    await onUpdatePairing(p.id, homeId, awayId);
    setEditing(false);
  };
  const remove = async () => { if (p.id) await onDeletePairing(p.id); };

  if (editing) {
    return (
      <div className="pairing-row pairing-row--edit">
        <SearchableTeamSelect teams={sortedTeams} value={homeId} onChange={setHomeId} search={homeSearch} onSearch={setHomeSearch} placeholder="Home team…" className="input input--select edit-input" ariaLabel="Search home teams" />
        <SearchableTeamSelect teams={sortedTeams.filter(t=>t.id!==homeId)} value={awayId} onChange={setAwayId} search={awaySearch} onSearch={setAwaySearch} placeholder="Away team…" className="input input--select edit-input" ariaLabel="Search away teams" />
        <div className="list-row__edit-actions">
          <button className="btn-icon btn-icon--confirm" onClick={save} disabled={!homeId||!awayId}><Check size={14}/></button>
          <button className="btn-icon btn-icon--cancel" onClick={()=>setEditing(false)}><X size={14}/></button>
        </div>
      </div>
    );
  }

  if (isBye) {
    const byeTeam = home?.isBye ? away : home;
    return (
      <div className="pairing-row" style={{gridTemplateColumns:"1fr auto auto"}}>
        <span className="pairing-name pairing-name--link" style={{color:"#9A9A9A"}} onClick={()=>byeTeam && navigate(`/team-lookup?team=${byeTeam.id}`)}>{byeTeam?.name ?? "—"}</span>
        <span className="week-special-badge">BYE</span>
        {!readOnly && onUpdatePairing && (
          <div className="list-row__edit-actions">
            <button className="btn-icon" onClick={startEdit}><Edit2 size={11}/></button>
            <button className="btn-icon btn-icon--danger" onClick={remove}><Trash2 size={11}/></button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="pairing-row" style={{gridTemplateColumns:"22px 1fr auto 1fr 22px auto"}}>
      <span className="pairing-idx">{p.home}</span>
      <span className="pairing-name pairing-name--home pairing-name--link" onClick={()=>home && navigate(`/team-lookup?team=${home.id}`)}>{home?.name??`Team ${p.home}`}</span>
      <span className="pairing-vs">vs</span>
      <span className="pairing-name pairing-name--away pairing-name--link" onClick={()=>away && navigate(`/team-lookup?team=${away.id}`)}>{away?.name??`Team ${p.away}`}</span>
      <span className="pairing-idx">{p.away}</span>
      {!readOnly && onUpdatePairing && (
        <div className="list-row__edit-actions">
          <button className="btn-icon" onClick={startEdit}><Edit2 size={11}/></button>
          <button className="btn-icon btn-icon--danger" onClick={remove}><Trash2 size={11}/></button>
        </div>
      )}
    </div>
  );
}

function AddPairingRow({ weekId, sortedTeams, onAddPairing }) {
  const [adding, setAdding] = useState(false);
  const [homeId, setHomeId] = useState("");
  const [awayId, setAwayId] = useState("");
  const [homeSearch, setHomeSearch] = useState("");
  const [awaySearch, setAwaySearch] = useState("");

  const confirm = async () => {
    if (!homeId || !awayId || !weekId) return;
    await onAddPairing(weekId, homeId, awayId);
    setHomeId(""); setAwayId(""); setAdding(false);
  };

  if (!adding) {
    return <button className="btn-sm" onClick={()=>setAdding(true)} style={{marginTop:4}}><Plus size={12}/> Add Pairing</button>;
  }
  return (
    <div className="pairing-row pairing-row--edit">
      <SearchableTeamSelect teams={sortedTeams} value={homeId} onChange={setHomeId} search={homeSearch} onSearch={setHomeSearch} placeholder="Home team…" className="input input--select edit-input" ariaLabel="Search home teams" />
      <SearchableTeamSelect teams={sortedTeams.filter(t=>t.id!==homeId)} value={awayId} onChange={setAwayId} search={awaySearch} onSearch={setAwaySearch} placeholder="Away team…" className="input input--select edit-input" ariaLabel="Search away teams" />
      <div className="list-row__edit-actions">
        <button className="btn-icon btn-icon--confirm" onClick={confirm} disabled={!homeId||!awayId}><Check size={14}/></button>
        <button className="btn-icon btn-icon--cancel" onClick={()=>{setAdding(false);setHomeId("");setAwayId("");}}><X size={14}/></button>
      </div>
    </div>
  );
}

// ─── Players Tab ──────────────────────────────────────────────────────────────
function PlayersTab({ teams, rosters, schedule, eligByNum, onBulkImport, onManualRating, onMovePlayer, lockedTeamId, readOnly, hideReadOnlyBanner, divisionId, onReconciled }) {
  const [pasteMode, setPasteMode] = useState(false);
  const [raw, setRaw]           = useState("");
  const [parsed, setParsed]     = useState(null);
  const [parseErr, setParseErr] = useState("");
  const [saved, setSaved]       = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [ambiguousOverrides, setAmbiguousOverrides] = useState({});
  const [crossDivisionView, setCrossDivisionView] = useState(null); // { teams, rosters } across every division touched by the last import

  const parseBulk = () => {
    const result = parseLeagueRoster(raw);
    if (Object.keys(result.rosters).length === 0) {
      setParseErr("No teams found. Try these steps: 1) Open the PDF directly in your browser (not a PDF app). 2) Select All (⌘A or Ctrl+A). 3) Copy & paste here. The text must include team headers and player rows from either the regular weekly roster or playoff-format roster report.");
      return;
    }
    if (Object.keys(result.registry).length === 0) {
      setParseErr("Teams were found but no player data could be extracted. The text may be incomplete — make sure you copied the full page including all player rows.");
      return;
    }
    setParseErr(""); setParsed(result);
    const defaults = {};
    (result.ambiguousRoster ?? []).forEach(a => { defaults[a.num] = a.guessedTeamId; });
    setAmbiguousOverrides(defaults);
  };

  const handleBulkImport = async () => {
    if (!parsed) return;
    if (!onBulkImport) { setParseErr("No division selected. Add a division to this season first (Season tab → expand season → add division)."); return; }

    const finalRosters = {};
    for (const [tid, nums] of Object.entries(parsed.rosters)) finalRosters[tid] = [...nums];
    for (const a of parsed.ambiguousRoster ?? []) {
      const chosen = ambiguousOverrides[a.num] ?? a.guessedTeamId;
      if (chosen === a.guessedTeamId) continue;
      finalRosters[a.guessedTeamId] = (finalRosters[a.guessedTeamId] ?? []).filter(n => n !== a.num);
      finalRosters[chosen] = finalRosters[chosen] ?? [];
      if (!finalRosters[chosen].includes(a.num)) finalRosters[chosen].push(a.num);
    }
    // The user has resolved each parser ambiguity in the preview. The
    // reconciler consumes these selected placements rather than treating the
    // original parser guesses as unresolved.
    const finalParsed = { ...parsed, rosters: finalRosters, ambiguousRoster: [] };

    const result = await onBulkImport(finalParsed, raw);
    setImportResult(result);
    setSaved(true); setTimeout(()=>setSaved(false),1800);
    setPasteMode(false); setRaw(""); setParsed(null); setAmbiguousOverrides({});

    // The import itself already writes to every division the pasted report
    // touched (see db.bulkImportPlayers) -- pull that same set of teams back
    // so the roster/ratings view below reflects all of it, not just whatever
    // single division happens to be selected above. touchedNums are the raw
    // team numbers from the pasted report -- resolve to real team ids first,
    // since numbers alone aren't unique across divisions/seasons.
    const touchedNums = Object.keys(finalRosters);
    const allTeams = await db.listAllTeamsWithContext();
    const crossTeams = allTeams.filter(t => touchedNums.includes(t.teamNum));
    const crossRosters = await db.listRostersForTeams(crossTeams.map(t => t.id));
    setCrossDivisionView({ teams: crossTeams, rosters: crossRosters });
  };

  const cancelImport = () => { setPasteMode(false); setRaw(""); setParsed(null); setParseErr(""); setAmbiguousOverrides({}); };

  const bulkTeamList = parsed
    ? Object.entries(parsed.rosters).map(([tid, nums]) => {
        const t = teams.find(x => x.teamNum === tid);
        const parsedTeam = parsed.teams?.[tid];
        const label = t?.name ?? parsedTeam?.name ?? `Team ${tid}`;
        const byeTag = parsedTeam?.isBye ? " (BYE)" : "";
        return { id: tid, name: `${label}${byeTag}`, sub: `${nums.length} players` };
      })
    : [];

  return (
    <>
      <SectionHeader title="Player Rosters"/>
      {readOnly && !hideReadOnlyBanner && <div className="readonly-bar">Read-only</div>}
      {teams.length===0
        ? <div className="empty-state">Import teams first.</div>
        : <>
          {!readOnly && !lockedTeamId && (
            <div className="card">
              <div className="card__title">Weekly Bulk Import</div>
              <div style={{fontSize:12,color:"#9A9A9A",lineHeight:1.5}}>
                Open the IBA roster PDF, select all the text (or copy it from the page), & paste it below each week to update every player's rating & roster at once. Teams belonging to other divisions in this season are automatically routed to their own division.
              </div>

              {!pasteMode && !importResult && (
                <button className="btn-primary" onClick={()=>{setPasteMode(true);setRaw("");setParsed(null);setParseErr("");setImportResult(null);setCrossDivisionView(null);}}>
                  Paste League Roster Report
                </button>
              )}

              {pasteMode && !parsed && (
                <>
                  <textarea className="paste-area" rows={6} value={raw} onChange={e=>setRaw(e.target.value)} placeholder="Paste the full IBA Division Roster Report text here…"/>
                  {parseErr && <ErrorMsg>{parseErr}</ErrorMsg>}
                  <div style={{display:"flex",gap:6}}>
                    <button className="btn-secondary" onClick={parseBulk} disabled={!raw.trim()}>Preview Import</button>
                    {raw.trim() && <button className="btn-secondary btn-secondary--clear" onClick={()=>{setRaw("");setParsed(null);setParseErr("");}}>Clear</button>}
                    <button className="btn-sm" onClick={cancelImport}>Cancel</button>
                  </div>
                </>
              )}

              {parseErr && !pasteMode && <ErrorMsg>{parseErr}</ErrorMsg>}

              {bulkTeamList.length > 0 && (
                <>
                  <div style={{fontSize:11,fontWeight:700,color:"#5FCF9E"}}>
                    Found {bulkTeamList.length} teams · {Object.keys(parsed.registry).length} players
                  </div>
                  <PreviewList rows={bulkTeamList}/>

                  {parsed.eligibilityRows?.length > 0 && (
                    <div style={{fontSize:11,color:"#5FCF9E",margin:"6px 0"}}>
                      Official playoff eligibility detected: {parsed.eligibilityRows.length} players · as of {parsed.eligibilityAsOfDate ?? "date unavailable"}.
                      {!parsed.eligibilityAsOfDate && " Ratings and rosters can still be imported, but eligibility will remain unchanged until a valid report date is available."}
                    </div>
                  )}
                  {parsed.eligibilityRows?.length > 0 && (
                    <div className="list" style={{marginTop:6,maxHeight:220,overflowY:"auto"}}>
                      {parsed.eligibilityRows.map((row,index) => (
                        <div className="list-row" key={`${row.num}-${index}`}>
                          <div className="list-row__body">
                            <span className="list-row__id">{row.num}</span>
                            <div style={{display:"flex",flexDirection:"column",gap:1,flex:1}}>
                              <span className="list-row__name">{row.name}</span>
                              <span className="list-row__sub">Team {row.teamNum} · Rating {parsed.registry?.[row.num]?.rating ?? "NR"}</span>
                            </div>
                            <span className="player-rating-badge">{row.eligCode}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {parsed.needsRating?.length > 0 && (
                    <div className="import-warning-block">
                      <div className="import-warning-block__title">
                        <AlertCircle size={12}/> {parsed.needsRating.length} player{parsed.needsRating.length!==1?"s":""} need a rating entered manually
                      </div>
                      <div className="import-warning-block__list">
                        {parsed.needsRating.map((p,i)=>(
                          <div key={i} className="import-warning-block__row">
                            <span>{p.name}{p.nickname?` "${p.nickname}"`:""}</span>
                            <span className="import-warning-block__meta">Team {p.teamId} · #{p.num}</span>
                          </div>
                        ))}
                      </div>
                      <div className="import-warning-block__hint">These players are included on their teams' rosters but have no numeric rating yet. Set their rating manually before they can be selected for a match.</div>
                    </div>
                  )}

                  {parsed.ambiguousRoster?.length > 0 && (
                    <div className="import-warning-block import-warning-block--amber">
                      <div className="import-warning-block__title">
                        <AlertCircle size={12}/> {parsed.ambiguousRoster.length} player{parsed.ambiguousRoster.length!==1?"s":""} have an uncertain team assignment
                      </div>
                      <div className="import-warning-block__list">
                        {parsed.ambiguousRoster.map((a,i)=>{
                          const playerName = parsed.registry[a.num] ? `${parsed.registry[a.num].name}${parsed.registry[a.num].nickname?` "${parsed.registry[a.num].nickname}"`:""}` : `Player #${a.num}`;
                          return (
                            <div key={i} className="import-warning-block__row" style={{flexDirection:"column",alignItems:"stretch",gap:4}}>
                              <span>{playerName} <span className="import-warning-block__meta">#{a.num}</span></span>
                              <select className="input input--select edit-input" style={{fontSize:12,padding:"6px 8px"}}
                                value={ambiguousOverrides[a.num] ?? a.guessedTeamId}
                                onChange={e=>setAmbiguousOverrides(o=>({...o, [a.num]: e.target.value}))}>
                                {a.candidateTeamIds.map(tid => (
                                  <option key={tid} value={tid}>
                                    Team {tid}{parsed.teams?.[tid]?.name ? ` · ${parsed.teams[tid].name}` : ""}{tid===a.guessedTeamId ? " (guessed)" : ""}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                      <div className="import-warning-block__hint">Ratings for these players are correct — confirm or change which team they're actually on before importing.</div>
                    </div>
                  )}

                  {parseErr && <ErrorMsg>{parseErr}</ErrorMsg>}
                  <div style={{display:"flex",gap:6}}>
                    <button className="btn-primary" onClick={handleBulkImport}>
                      {saved ? <><Check size={13}/> Saved!</> : `Import All ${bulkTeamList.length} Teams`}
                    </button>
                    <button className="btn-sm" onClick={cancelImport}>Cancel</button>
                  </div>
                </>
              )}

              {importResult && (
                <div className="import-warning-block" style={{background:"#0F2D1F",borderColor:"#1F6B4A"}}>
                  <div className="import-warning-block__title" style={{color:"#5FCF9E"}}>
                    <Check size={12}/> Tagged as {importResult.weekTag?.label}
                  </div>
                  {importResult.updatedDivisions.length > 0 && (
                    <div style={{fontSize:11,color:"#E0E0E0"}}>
                      Updated {importResult.updatedDivisions.length} division{importResult.updatedDivisions.length!==1?"s":""} ({importResult.updatedDivisions.reduce((s,d)=>s+d.teamCount,0)} teams total).
                    </div>
                  )}
                  {importResult.eligibilityImport?.imported > 0 && (
                    <div style={{fontSize:11,color:"#E0E0E0"}}>Imported official playoff eligibility for {importResult.eligibilityImport.imported} players.</div>
                  )}
                  {importResult.eligibilityImport?.skipped && (
                    <div style={{fontSize:11,color:"#F59E0B"}}>Eligibility was detected but not updated because the report's as-of date could not be validated. Ratings and rosters were imported normally.</div>
                  )}
                  {importResult.eligibilityImport?.unmatchedCount > 0 && (
                    <div style={{fontSize:11,color:"#F59E0B"}}>{importResult.eligibilityImport.unmatchedCount} eligibility player numbers did not match known players and will not gate draft eligibility.</div>
                  )}
                  {importResult.unmatchedTeams?.length > 0 && (
                    <div className="import-warning-block" style={{marginTop:0}}>
                      <div className="import-warning-block__title">
                        <AlertCircle size={12}/> {importResult.unmatchedTeams.length} team number{importResult.unmatchedTeams.length!==1?"s":""} from the report didn't match an existing team
                      </div>
                      <div className="import-warning-block__hint">Their players & ratings were already saved above — this just fixes which team's roster they belong to.</div>
                      <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
                        {importResult.unmatchedTeams.map(u => (
                          <UnmatchedTeamRow key={u.teamNum} unmatched={u} divisionId={divisionId} existingTeams={teams}
                            onResolved={() => {
                              setImportResult(r => ({ ...r, unmatchedTeams: r.unmatchedTeams.filter(x => x.teamNum !== u.teamNum) }));
                              onReconciled?.();
                            }} />
                        ))}
                      </div>
                    </div>
                  )}
                  {importResult.rosterSyncWarnings?.map((warning, index) => (
                    <div key={index} style={{fontSize:11,color:"#F59E0B"}}>{warning}</div>
                  ))}
                  {importResult.skippedRosterDivisions?.length > 0 && (
                    <div style={{fontSize:11,color:"#F59E0B"}}>
                      Current roster membership was left unchanged for {importResult.skippedRosterDivisions.length} division{importResult.skippedRosterDivisions.length!==1?"s":""}; correct the report/team mapping and re-import.
                    </div>
                  )}
                  {importResult.ambiguousTeamIds?.length > 0 && (
                    <div style={{fontSize:11,color:"#F87171"}}>
                      Team number{importResult.ambiguousTeamIds.length!==1?"s":""} {importResult.ambiguousTeamIds.join(", ")} matched more than one active team across divisions — skipped rather than guessed. Deactivate the season that no longer needs it, or re-import from within that specific division.
                    </div>
                  )}
                  <button className="btn-sm" onClick={()=>{setImportResult(null);setCrossDivisionView(null);}}>Dismiss</button>
                </div>
              )}

              {crossDivisionView && crossDivisionView.teams.length > 0 && (
                <RosterRatingsCard
                  title={`Imported Rosters & Ratings — ${crossDivisionView.teams.length} team${crossDivisionView.teams.length!==1?"s":""} across every division touched`}
                  teams={crossDivisionView.teams} rosters={crossDivisionView.rosters} schedule={schedule} eligByNum={eligByNum}
                  onManualRating={null} onMovePlayer={null} lockedTeamId={null} readOnly />
              )}
            </div>
          )}

          {!pasteMode && (
            <RosterRatingsCard teams={teams} rosters={rosters} schedule={schedule} eligByNum={eligByNum}
              onManualRating={onManualRating} onMovePlayer={onMovePlayer} lockedTeamId={lockedTeamId} readOnly={readOnly} />
          )}
        </>
      }
    </>
  );
}

// ─── Unmatched team reconciliation ─────────────────────────────────────────
// One row per team number from a bulk import that didn't match an existing
// team. Its players/ratings are already saved (bulkImportPlayers does that
// regardless of team match) -- this only fixes the roster LINKAGE, either
// by creating the missing team outright or by routing it to an existing
// team the manager picks (the typo/renumbering case). Either path succeeds
// without needing the report re-pasted.
function UnmatchedTeamRow({ unmatched, divisionId, existingTeams, onResolved }) {
  const [mode, setMode] = useState(null); // null | "existing"
  const [pickedTeamId, setPickedTeamId] = useState("");
  const [teamSearch, setTeamSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const createAsNew = async () => {
    if (!divisionId) { setErr("No division selected — pick a division above first."); return; }
    setSaving(true); setErr("");
    const ok = await db.reconcileUnmatchedTeamAsNew(divisionId, unmatched.teamNum, unmatched.teamName, unmatched.playerNums);
    setSaving(false);
    if (!ok) { setErr("Could not create this team — that number may already be in use in this division."); return; }
    onResolved();
  };
  const mapToExisting = async () => {
    if (!pickedTeamId) return;
    setSaving(true); setErr("");
    const ok = await db.reconcileUnmatchedTeamToExisting(pickedTeamId, unmatched.playerNums);
    setSaving(false);
    if (!ok) { setErr("Could not update that team's roster."); return; }
    onResolved();
  };

  return (
    <div className="import-warning-block__row" style={{flexDirection:"column",alignItems:"stretch",gap:6}}>
      <span>
        Team {unmatched.teamNum}{unmatched.teamName ? ` — "${unmatched.teamName}"` : ""}
        <span className="import-warning-block__meta"> · {unmatched.playerNums.length} player{unmatched.playerNums.length!==1?"s":""}</span>
      </span>
      {mode !== "existing" ? (
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          <button className="btn-sm btn-sm--accent" onClick={createAsNew} disabled={saving}>{saving?"Creating…":"Create as New Team"}</button>
          <button className="btn-sm" onClick={()=>setMode("existing")} disabled={saving}>Map to Existing Team…</button>
        </div>
      ) : (
        <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
          <div style={{flex:"1 1 220px",minWidth:0}}>
            <SearchableOptionSelect options={existingTeams.filter(t=>!t.isBye).map(t=>({value:t.id,label:`${t.name} (#${t.teamNum})`,searchText:`${t.name} ${t.teamNum ?? ""}`}))} value={pickedTeamId} onChange={setPickedTeamId} disabled={saving} placeholder="Select an existing team…" ariaLabel="Search existing teams to map" className="input input--select edit-input" style={{fontSize:12,padding:"6px 8px",width:"100%"}} />
          </div>
          <button className="btn-icon btn-icon--confirm" onClick={mapToExisting} disabled={!pickedTeamId||saving}><Check size={13}/></button>
          <button className="btn-icon btn-icon--cancel" onClick={()=>{setMode(null);setPickedTeamId("");}} disabled={saving}><X size={13}/></button>
        </div>
      )}
      {err && <ErrorMsg>{err}</ErrorMsg>}
    </div>
  );
}

// ─── Roster + rating editor ────────────────────────────────────────────────────
function RosterRatingsCard({ teams, rosters, schedule, eligByNum, onManualRating, onMovePlayer, lockedTeamId, readOnly, title }) {
  const [openTeamId, setOpenTeamId] = useState(null);
  const visibleTeams = lockedTeamId ? teams.filter(t => t.id === lockedTeamId) : teams;
  const weekOptions = scheduleWeekOptions(schedule);
  const defaultTag = currentWeekTag(schedule);

  if (visibleTeams.length === 0) return null;

  return (
    <div className="card">
      <div className="card__title">{title || "Rosters & Ratings"}</div>
      <div className="team-select-list">
        {visibleTeams.map(team => {
          const players = rosters[team.id] ?? [];
          const isOpen = openTeamId === team.id;
          return (
            <div key={team.id}>
              <button className={`team-select-btn ${isOpen?"team-select-btn--active":""}`} onClick={()=>setOpenTeamId(isOpen?null:team.id)}>
                <span className="team-select-name">{team.name}{team.context ? ` · ${team.context}` : ""}</span>
                <span className="team-select-count">{players.length}p</span>
              </button>
              {isOpen && (
                <div className="list" style={{marginTop:6, marginBottom:6}}>
                  {players.length === 0 && <div className="empty-state" style={{border:"none"}}>No players on this roster yet.</div>}
                  {players.map(player => (
                    <PlayerRatingRow key={player.num} player={player}
                      weekOptions={weekOptions} defaultTag={defaultTag}
                      onManualRating={onManualRating}
                      currentTeamId={team.id} allTeams={teams} onMovePlayer={onMovePlayer}
                      eligibility={eligByNum?.[player.num]} readOnly={readOnly}/>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PlayerRatingRow({ player, weekOptions, defaultTag, onManualRating, currentTeamId, allTeams, onMovePlayer, eligibility, readOnly }) {
  const [editing, setEditing] = useState(false);
  const [ratingInput, setRatingInput] = useState("");
  const [weekKey, setWeekKey] = useState(defaultTag.weekKey);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState(null);
  const [moving, setMoving] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");
  const [moveSearch, setMoveSearch] = useState("");

  if (!player) return null;
  const options = weekOptions.some(w=>w.weekKey===defaultTag.weekKey) ? weekOptions : [...weekOptions, defaultTag];
  const moveTargets = (allTeams ?? []).filter(t => t.id !== currentTeamId && !t.isBye);

  const startEdit = () => { setRatingInput(String(player.rating ?? "")); setWeekKey(defaultTag.weekKey); setEditing(true); };
  const save = async () => {
    const val = parseInt(ratingInput, 10);
    if (isNaN(val)) return;
    const opt = options.find(o=>o.weekKey===weekKey) ?? defaultTag;
    await onManualRating(player.num, opt.weekKey, opt.label, val);
    setEditing(false);
  };
  const startMove = () => { setMoveTarget(moveTargets[0]?.id ?? ""); setMoveSearch(""); setMoving(true); };
  const confirmMove = async () => {
    if (!moveTarget) return;
    await onMovePlayer(player.num, currentTeamId, moveTarget);
    setMoving(false);
  };
  const toggleHistory = async () => {
    if (!showHistory && history === null) {
      const rows = await db.listRosterHistory(player.num);
      setHistory(rows);
    }
    setShowHistory(v => !v);
  };

  return (
    <div className="list-row">
      {editing ? (
        <div className="list-row__edit" style={{flexWrap:"wrap"}}>
          <select className="input input--select edit-input" style={{flex:"1 1 140px"}} value={weekKey} onChange={e=>setWeekKey(e.target.value)}>
            {options.map(o=><option key={o.weekKey} value={o.weekKey}>{o.label}</option>)}
          </select>
          <input className="edit-input edit-input--rating" type="number" inputMode="numeric" value={ratingInput} onChange={e=>setRatingInput(e.target.value)} />
          <div className="list-row__edit-actions">
            <button className="btn-icon btn-icon--confirm" onClick={save}><Check size={14}/></button>
            <button className="btn-icon btn-icon--cancel" onClick={()=>setEditing(false)}><X size={14}/></button>
          </div>
        </div>
      ) : moving ? (
        <div className="list-row__edit" style={{flexWrap:"wrap"}}>
          <span style={{fontSize:11.5,color:"#9A9A9A",width:"100%"}}>Move {player.name} to:</span>
          <div style={{flex:"1 1 180px",minWidth:0}}>
            <SearchableOptionSelect options={moveTargets.map(t=>({value:t.id,label:t.name,searchText:t.name}))} value={moveTarget} onChange={setMoveTarget} disabled={moveTargets.length===0} placeholder={moveTargets.length ? "Search destination teams…" : "No other teams in this division"} ariaLabel="Search destination teams" className="input input--select edit-input" style={{width:"100%"}} />
          </div>
          <div className="list-row__edit-actions">
            <button className="btn-icon btn-icon--confirm" onClick={confirmMove} disabled={!moveTarget}><Check size={14}/></button>
            <button className="btn-icon btn-icon--cancel" onClick={()=>setMoving(false)}><X size={14}/></button>
          </div>
        </div>
      ) : (
        <>
          <div className="list-row__body" onClick={toggleHistory} style={{cursor:"pointer"}}>
            <div style={{display:"flex",flexDirection:"column",gap:1}}>
              <span className="list-row__name">{player.name}</span>
              {player.nickname && <span className="player-nickname">"{player.nickname}"</span>}
            </div>
          </div>
          <div className="list-row__actions">
            {eligibility && <span className={`elig-badge ${eligibility.code === "E" ? "elig-badge--eligible" : "elig-badge--ineligible"}`} title={db.ELIGIBILITY_REASONS[eligibility.code]}>{eligibility.code}</span>}
            <span className="player-rating-badge">{player.rating ?? "—"}</span>
            {!readOnly && onMovePlayer && <button className="btn-icon" onClick={startMove} title="Move to another team"><ArrowLeftRight size={13}/></button>}
            {!readOnly && onManualRating && <button className="btn-icon" onClick={startEdit}><Edit2 size={13}/></button>}
          </div>
        </>
      )}
      {showHistory && !editing && !moving && history?.length > 0 && (
        <div className="week-pairings" style={{gridColumn:"1 / -1"}}>
          {history.map((h,i) => (
            <div key={i} className="pairing-row" style={{gridTemplateColumns:"1fr auto auto"}}>
              <span className="pairing-name" style={{color:"#9A9A9A",fontWeight:600,fontSize:11}}>{h.label}</span>
              <span className="player-rating-badge" style={{fontSize:11,padding:"2px 8px"}}>{h.rating ?? "—"}</span>
              <span className="code-expiry" style={{color: h.source==="manual" ? "#F59E0B" : "#5FCF9E"}}>{h.source}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RolePill({ role, small, neutralText = false }) {
  const r = ROLES[role] ?? ROLES.player;
  return (
    <span className={`role-pill ${small ? "role-pill--sm" : ""}`} style={{ color: neutralText ? "#9A9A9A" : r.color, background: r.bg, borderColor: r.border }}>
      {r.label}
    </span>
  );
}
function SectionHeader({ title, action, onAction }) {
  return (
    <div className="section-header">
      <span className="section-header__title">{title}</span>
      {action && <button className="btn-ghost" onClick={onAction}>{action}</button>}
    </div>
  );
}
function PasteImporter({ label, hint, raw, setRaw, onParse, parseErr, preview, onImport, importLabel, saved, onClear, preHint }) {
  return (
    <div className="paste-importer">
      <div className="paste-importer__label">{label}</div>
      {preHint}
      <div className="paste-importer__hint">{hint}</div>
      <textarea className="paste-area" value={raw} onChange={e => setRaw(e.target.value)} placeholder="Paste here…" rows={5} />
      {parseErr && <ErrorMsg>{parseErr}</ErrorMsg>}
      <div style={{display:"flex",gap:6}}>
        <button className="btn-secondary" onClick={onParse} disabled={!raw.trim()}>Preview Import</button>
        {raw.trim() && <button className="btn-secondary btn-secondary--clear" onClick={()=>{setRaw(""); if(onClear) onClear();}}>Clear</button>}
      </div>
      {preview}
      {onImport && <button className="btn-primary" onClick={onImport}>{saved ? <><Check size={13} /> Saved!</> : importLabel}</button>}
    </div>
  );
}
function PreviewList({ rows }) {
  return (
    <div className="preview-list">
      {rows.map((r, i) => (
        <div key={i} className="preview-row">
          {r.id && <span className="preview-id">{r.id}</span>}
          <span className="preview-name">{r.name}</span>
          {r.sub && <span className="preview-sub">{r.sub}</span>}
        </div>
      ))}
    </div>
  );
}
function Label({ children }) { return <div className="form-label">{children}</div>; }
function ErrorMsg({ children }) { return <div className="error-msg"><AlertCircle size={11} /> {children}</div>; }
function TabBtn({ children, active, onClick }) {
  return <button className={`tab-btn ${active ? "tab-btn--active" : ""}`} onClick={onClick}>{children}</button>;
}
export function Loader() {
  return <div style={{ background: "#0E0E0E", minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", color: "#FFF", fontFamily: "system-ui" }}>Loading…</div>;
}
function UploadIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

export const css = `
.elig-badge{font-family:'JetBrains Mono',monospace;font-size:11px;font-weight:800;padding:3px 8px;border-radius:7px;min-width:22px;text-align:center;cursor:help;}
.elig-badge--eligible{background:#16332A;color:#5FCF9E;}
.elig-badge--ineligible{background:#2A1010;color:#F87171;}

@import url('https://fonts.googleapis.com/css2?family=Archivo+Black&family=Archivo:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
html{scrollbar-gutter:stable;}
html,body{width:100%;overflow-x:hidden;}
.app{font-family:'Archivo',sans-serif;background:#0E0E0E;min-height:100vh;width:100%;max-width:480px;margin:0 auto;color:#FFF;padding-bottom:78px;overflow-x:hidden;}
.header{background:#0B3D2E;background-image:radial-gradient(circle at 50% 0%,#0F4A37 0%,#0B3D2E 70%);padding:14px 16px;display:flex;align-items:center;justify-content:space-between;}
.header__left{display:flex;align-items:center;gap:10px;}
.header__title{font-family:'Archivo Black',sans-serif;font-size:16px;color:#FFF;}
.header__season{font-size:10px;font-weight:700;color:#9FC4B4;letter-spacing:0.05em;margin-top:1px;}
.header__right{display:flex;align-items:center;gap:8px;}
.btn-icon-sm{width:30px;height:30px;display:flex;align-items:center;justify-content:center;border-radius:8px;border:1.5px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.08);color:#FFF;cursor:pointer;}
.btn-icon-sm--active{background:#5FCF9E;border-color:#5FCF9E;color:#0B3D2E;}
.auth-screen{display:flex;flex-direction:column;gap:14px;padding:32px 20px 24px;}
.auth-screen__icon{display:flex;justify-content:center;margin-bottom:4px;}
.auth-screen__title{font-family:'Archivo Black',sans-serif;font-size:24px;text-align:center;}
.auth-screen__sub{font-size:13px;color:#9A9A9A;text-align:center;}
.auth-hint{font-size:11px;color:#5A5A5A;text-align:center;font-family:'JetBrains Mono',monospace;}
.auth-hint code{color:#9A9A9A;}
.code-verified-badge{display:flex;align-items:center;gap:7px;background:#16332A;border:1.5px solid #1F6B4A;color:#5FCF9E;font-size:12px;font-weight:600;padding:10px 12px;border-radius:10px;}
.tab-bar{display:flex;background:#141414;border-bottom:1.5px solid #2E2E2E;padding:6px 10px;gap:5px;overflow-x:auto;}
.tab-btn{flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:9px 6px;border-radius:8px;border:none;background:none;font-family:'Archivo',sans-serif;font-size:11px;font-weight:700;color:#6A6A6A;cursor:pointer;white-space:nowrap;min-width:0;}
.tab-btn--active{background:#0B3D2E;color:#5FCF9E;}
.weekly-data-global-action{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:14px 0 10px;padding:12px;background:#141414;border:1px solid #2E2E2E;border-radius:12px;}
.weekly-data-global-action__title{font-size:12px;font-weight:800;color:#E0E0E0;}
.weekly-data-global-action__desc{font-size:10.5px;color:#9A9A9A;line-height:1.4;margin-top:3px;}
.weekly-data-global-action button{flex:0 0 auto;max-width:48%;white-space:normal;line-height:1.2;}
.weekly-data-tiles{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:0 0 16px;}
 .weekly-data-tiles--reports{grid-template-columns:minmax(0,1fr);align-items:stretch;}
 .weekly-data-tiles--reports .weekly-data-tile{height:100%;text-align:left;}
.weekly-data-tile{display:flex;flex-direction:column;gap:8px;min-width:0;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:12px;padding:13px;}
.weekly-data-tile--active{border-color:#28634C;background:#17251F;}
.weekly-data-tile__title{font-size:13px;font-weight:800;color:#F4F4F4;}
.weekly-data-tile__desc{font-size:11px;line-height:1.45;color:#9A9A9A;flex:1;}
.weekly-data-tile__actions{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;margin-top:2px;}
.weekly-data-tile__actions button{width:100%;min-width:0;white-space:nowrap;line-height:1.15;min-height:36px;padding:8px 10px;font-size:11px;}
.weekly-data-global-action{align-items:center;}
.weekly-data-global-action button{min-height:38px;padding:9px 12px;white-space:normal;}
@media (max-width:420px){.weekly-data-global-action{align-items:stretch;flex-direction:column;}.weekly-data-global-action button{max-width:none;width:100%;}}
.weekly-data-workspace{border:1.5px solid #2E2E2E;border-radius:14px;padding:12px;background:#141414;}
.weekly-data-workspace__heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;}
.weekly-data-workspace__title{font-size:14px;font-weight:800;color:#F4F4F4;}
.weekly-data-workspace__mode{font-size:9px;font-weight:800;letter-spacing:.06em;color:#9FC4B4;text-align:right;}
@media (min-width:700px){.weekly-data-tiles{grid-template-columns:repeat(2,minmax(0,1fr));}.weekly-data-tiles--reports{grid-template-columns:repeat(2,minmax(0,1fr));}.weekly-data-tile{padding:14px;}}
 @media (min-width:1100px){.weekly-data-tiles{grid-template-columns:repeat(2,minmax(0,1fr));}.weekly-data-tiles--reports{grid-template-columns:repeat(4,minmax(0,1fr));}}
.sub-tab-bar{display:flex;gap:6px;margin-bottom:4px;}
.sub-tab{flex:1;padding:8px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:8px;font-family:'Archivo',sans-serif;font-size:11.5px;font-weight:700;color:#6A6A6A;cursor:pointer;}
.sub-tab--active{background:#0B3D2E;border-color:#0B3D2E;color:#5FCF9E;}
.tab-content{padding:14px;display:flex;flex-direction:column;gap:12px;}
.role-pill{font-size:10.5px;font-weight:700;letter-spacing:0.04em;padding:3px 9px;border-radius:20px;border:1px solid;white-space:nowrap;}
.role-pill--sm{font-size:9.5px;padding:2px 7px;}
.section-header{display:flex;align-items:center;justify-content:space-between;}
.section-header__title{font-size:13px;font-weight:700;color:#E0E0E0;}
.field{display:flex;flex-direction:column;gap:5px;}
.form-label{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9A9A9A;}
.input{width:100%;background:#121212;border:1.5px solid #3A3A3A;border-radius:9px;padding:10px 12px;font-family:'Archivo',sans-serif;font-size:16px;color:#FFF;outline:none;}
.input:focus{border-color:#5FCF9E;}
.input--pin{font-family:'JetBrains Mono',monospace;font-size:18px;letter-spacing:0.15em;text-align:center;}
.input--code{font-family:'JetBrains Mono',monospace;font-size:20px;letter-spacing:0.2em;text-align:center;text-transform:uppercase;}
.input--select{appearance:none;cursor:pointer;font-size:16px;}
.input-wrap{position:relative;}
.input-wrap .input{padding-right:40px;}
.input-eye{position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;color:#6A6A6A;cursor:pointer;display:flex;align-items:center;}
input[type=number]::-webkit-inner-spin-button,input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;}
.card{background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:12px;}
.card__title{font-size:12px;font-weight:700;color:#9A9A9A;text-transform:uppercase;letter-spacing:0.06em;}
.settings-who{display:flex;align-items:center;gap:10px;padding:4px 0;}
.settings-username{font-family:'JetBrains Mono',monospace;font-size:14px;color:#E0E0E0;font-weight:700;}
.btn-primary{width:100%;background:#5FCF9E;color:#0B1F16;font-family:'Archivo',sans-serif;font-size:14px;font-weight:700;padding:13px;border-radius:10px;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;}
.btn-primary:disabled{opacity:.35;cursor:not-allowed;}
.btn-secondary{width:100%;background:transparent;color:#E0E0E0;font-family:'Archivo',sans-serif;font-size:13px;font-weight:600;padding:11px;border-radius:10px;border:1.5px solid #3A3A3A;cursor:pointer;}
.btn-secondary:disabled{opacity:.3;cursor:not-allowed;}
/* Shared segmented filters: prevent iOS/browser default white button styling. */
.seg-control{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.seg-btn{-webkit-appearance:none;appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:7px 12px;background:#121212;border:1.5px solid #3A3A3A;border-radius:999px;color:#9A9A9A;font-family:'Archivo',sans-serif;font-size:12px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;}
.seg-btn--active{background:#16332A;border-color:#1F6B4A;color:#5FCF9E;}
.seg-btn:focus-visible{outline:2px solid #5FCF9E;outline-offset:2px;}
.seg-btn:disabled{opacity:.4;cursor:not-allowed;}

.btn-secondary--clear{color:#F87171;border-color:#3A1F1F;background:#1A0E0E;}
.btn-next{width:100%;display:flex;align-items:center;justify-content:center;gap:6px;background:#16332A;border:1.5px solid #1F6B4A;color:#5FCF9E;font-family:'Archivo',sans-serif;font-size:13px;font-weight:700;padding:12px;border-radius:10px;cursor:pointer;}
.btn-ghost{background:none;border:none;font-family:'Archivo',sans-serif;font-size:12px;font-weight:600;color:#5FCF9E;cursor:pointer;padding:4px 0;}
.btn-icon{width:30px;height:30px;display:flex;align-items:center;justify-content:center;border-radius:7px;border:1.5px solid #3A3A3A;background:#121212;color:#9A9A9A;cursor:pointer;flex-shrink:0;}
.btn-icon--confirm{border-color:#1F6B4A;background:#16332A;color:#5FCF9E;}
.btn-icon--cancel{border-color:#3A3A3A;color:#9A9A9A;}
.btn-icon--danger{border-color:#3A1F1F;background:#1A0E0E;color:#F87171;}
.btn-sm{display:flex;align-items:center;gap:4px;padding:6px 10px;background:#1C1C1C;border:1.5px solid #3A3A3A;border-radius:7px;font-family:'Archivo',sans-serif;font-size:11px;font-weight:700;color:#9A9A9A;cursor:pointer;white-space:nowrap;}
.btn-sm--accent{border-color:#1F6B4A;color:#5FCF9E;background:#16332A;}
.btn-sm--warn{border-color:#92400E;color:#F59E0B;background:#2A1F00;}
.btn-copy{display:flex;align-items:center;gap:5px;padding:7px 12px;background:#1C1C1C;border:1.5px solid #3A3A3A;border-radius:8px;font-family:'Archivo',sans-serif;font-size:12px;font-weight:700;color:#E0E0E0;cursor:pointer;}
.generated-code-block{background:#121212;border:1.5px solid #2E2E2E;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;}
.generated-code-block__label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:#5A5A5A;}
.generated-code-block__row{display:flex;align-items:center;gap:10px;}
.generated-code-block__code{font-family:'JetBrains Mono',monospace;font-size:26px;font-weight:700;color:#5FCF9E;letter-spacing:0.15em;}
.generated-code-block__meta{display:flex;align-items:center;gap:7px;}
.code-display{font-family:'JetBrains Mono',monospace;font-size:14px;font-weight:700;color:#E0E0E0;letter-spacing:0.1em;}
.code-expiry{font-size:10px;color:#F59E0B;font-weight:600;}
.list{background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:12px;overflow:hidden;}
.list-row{border-bottom:1px solid #2A2A2A;}
.match-history-row{width:100%;display:flex;align-items:center;gap:6px;padding:0 12px 0 0;font-family:inherit;}
.match-history-row:last-child{border-bottom:none;}
.list-row:last-child{border-bottom:none;}
.list-row--special{opacity:.6;}
.list-row--active-season{background:#0F2D1F;border-left:3px solid #5FCF9E;}
.list-row__week-header{display:flex;align-items:center;padding:11px 12px;cursor:pointer;gap:6px;}
.list-row__body{display:flex;align-items:center;gap:8px;flex:1;padding:11px 12px;}
.list-row__week-header .list-row__body{padding:0;}
.list-row__id{font-family:'JetBrains Mono',monospace;font-size:10px;color:#5A5A5A;min-width:44px;}
.list-row__name{font-size:13px;font-weight:600;color:#E0E0E0;flex:1;}
.list-row__sub{font-size:10.5px;color:#6A6A6A;}
.list-row__actions{display:flex;align-items:center;gap:6px;padding-right:10px;}
.list-row__edit{display:flex;align-items:center;gap:6px;padding:8px 10px;}
.list-row__edit-actions{display:flex;gap:4px;}
.week-special-badge{font-size:10px;font-weight:700;background:#2A1F00;color:#F59E0B;padding:2px 8px;border-radius:20px;white-space:nowrap;}
.week-pairings{background:#141414;border-top:1px solid #2A2A2A;padding:8px 12px;display:flex;flex-direction:column;gap:6px;}
.pairing-row{display:grid;grid-template-columns:22px 1fr auto 1fr 22px;align-items:center;gap:6px;font-size:11.5px;}
.pairing-row--edit{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 0;}
.pairing-row--edit .edit-input{flex:1 1 120px;}
.pairing-idx{font-family:'JetBrains Mono',monospace;font-size:9.5px;color:#5A5A5A;text-align:center;}
.pairing-name{font-weight:600;color:#E0E0E0;}
.pairing-name--home{color:#5FCF9E;}
.pairing-name--away{color:#6FA8DC;text-align:right;}
.pairing-name--link{cursor:pointer;}
.pairing-name--link:hover{text-decoration:underline;}
.pairing-vs{font-size:9.5px;color:#5A5A5A;text-align:center;font-weight:700;}
.edit-input{flex:1;background:#121212;border:1.5px solid #3A3A3A;border-radius:7px;padding:7px 9px;font-family:'Archivo',sans-serif;font-size:16px;color:#FFF;outline:none;}
.edit-input:focus{border-color:#5FCF9E;}
.edit-input--sub{font-size:16px;color:#9A9A9A;}
.edit-input--rating{font-family:'JetBrains Mono',monospace;width:64px;flex:none;text-align:center;font-size:16px;}
.add-player-row{display:flex;align-items:center;gap:6px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:10px;padding:8px 10px;}
.team-select-list{display:flex;flex-direction:column;gap:4px;}
.team-select-btn{display:flex;align-items:center;gap:8px;padding:9px 12px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:9px;cursor:pointer;color:#E0E0E0;font-family:'Archivo',sans-serif;text-align:left;}
.team-select-btn--active{border-color:#1F6B4A;background:#0F2D1F;}
.team-select-name{font-size:12.5px;font-weight:600;flex:1;}
.team-select-count{font-family:'JetBrains Mono',monospace;font-size:10px;color:#5A5A5A;}
.roster-header{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;}
.roster-team-name{font-size:14px;font-weight:700;color:#E0E0E0;}
.roster-meta{font-size:10.5px;color:#5A5A5A;margin-top:2px;}
.player-rating-badge{font-family:'JetBrains Mono',monospace;font-size:13px;font-weight:700;color:#FFF;background:#2E2E2E;padding:3px 10px;border-radius:7px;min-width:40px;text-align:center;}
.makeup-pending-badge{font-family:'Archivo',sans-serif;font-size:10.5px;font-weight:800;letter-spacing:0.02em;color:#F59E0B;background:#2A2410;padding:4px 9px;border-radius:7px;white-space:nowrap;}
.bracket-row{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #2A2A2A;}
.bracket-row:last-of-type{border-bottom:none;}
.bracket-row__team{flex:1;font-size:12.5px;font-weight:600;color:#9A9A9A;}
.bracket-row__team--won{color:#5FCF9E;font-weight:700;}
.bracket-row__vs{font-size:10px;color:#5A5A5A;font-weight:700;text-transform:uppercase;}
.bracket-row__seed{font-family:'JetBrains Mono',monospace;font-size:10px;color:#5A5A5A;margin-right:3px;}
.bracket-divider{font-size:10px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#5A5A5A;margin:8px 0 2px;}
.bracket-champion{display:flex;align-items:center;gap:6px;margin-top:8px;padding:8px 10px;background:#0F2D1F;border-radius:8px;font-size:12px;font-weight:700;color:#5FCF9E;}
.user-account-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:auto auto;align-items:center;column-gap:10px;row-gap:6px;width:100%;min-width:0;box-sizing:border-box;margin-bottom:8px;padding:9px 10px;border:1px solid #2E2E2E;border-radius:10px;background:#1C1C1C;}
.user-account-row--editing{display:flex;gap:8px;padding:10px;}
.user-account-row:not(.user-account-row--editing) .list-row__body{display:contents;}
.user-account-row__profile-hit{grid-column:1 / -1;grid-row:1;width:100%;padding:0;margin:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:10px;}
.user-account-row__profile-hit:hover{background:rgba(255,255,255,0.02);}
.user-account-row__profile-hit:focus-visible{outline:1px solid #5FCF9E;outline-offset:2px;}
.user-account-row__identity{grid-column:1;grid-row:1;min-width:0;display:flex;flex-direction:column;gap:3px;}
.user-account-row__name-line{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;}
.user-account-row__name-line .list-row__name{font-size:12.5px;line-height:1.2;}
.user-account-row__role-line{grid-column:2;grid-row:1;display:flex;flex-direction:column;align-items:flex-end;justify-content:center;gap:3px;min-width:76px;}
.user-account-row__actions{grid-column:1 / -1;grid-row:2;width:100%;display:flex;flex-direction:row;align-items:center;justify-content:flex-end;gap:6px;margin:0;padding:0;}
.user-account-row__mode-btn{flex:1 1 0;min-width:116px;min-height:32px;padding:6px 9px;display:inline-flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap;font-size:10.5px;}
.user-account-row__management-actions{display:flex;flex:0 0 auto;align-items:center;gap:5px;}
.user-account-row__management-actions .btn-icon{width:30px;height:29px;}
@media(max-width:520px){.user-account-row__actions{gap:5px}.user-account-row__mode-btn{min-width:0;padding:6px 7px;font-size:10px}.user-account-row__management-actions .btn-icon{width:28px;height:28px}}
@media(max-width:390px){.user-account-row{column-gap:6px;padding:8px}.user-account-row__role-line{min-width:68px}.user-account-row__mode-btn{padding:6px 6px;font-size:9.5px}.user-account-row__management-actions .btn-icon{width:27px;height:27px}}

`;
