import { useState, useEffect, useRef } from "react";
import {
  Users, ChevronDown, ChevronUp, Plus, Trash2,
  Check, AlertCircle, Edit2, X, Settings, LogOut,
  Key, Eye, EyeOff, Copy, ChevronRight, Star, ArrowLeftRight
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
    if (onProfileRefresh) await onProfileRefresh();
  };
  const savePassword = async () => {
    if (newPassword.length < 6) { setError("New password must be 6+ characters."); return; }
    if (newPassword !== newPassword2) { setError("Passwords don't match."); return; }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) { setError(error.message); return; }
    setNewPassword(""); setNewPassword2("");
    setError(""); setSuccess("Password updated."); setTimeout(()=>setSuccess(""),2500);
  };

  return (
    <>
      <div className="settings-who"><RolePill role={profile.role}/><span className="settings-username">{profile.username}</span></div>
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
        <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:9}}>
          Manage account connections, prior Practice history, and (if applicable) your official IBA player identity here. Account Code verifies the account-to-account connection; an IBA roster-issued code separately verifies the official league player number.
        </div>
        <div style={{fontSize:12,fontWeight:700,color:"#E0E0E0",marginBottom:6}}>Your Account Code</div>
        <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Enter the other player's Account Code. If you're also linking your IBA league identity, enter your official player number below. The number is verified against the IBA player record and your profile name; practice-only accounts can leave it blank.</div>
        <div className="list-row" style={{alignItems:"center"}}>
          <div className="list-row__name" style={{fontSize:16,letterSpacing:2}}>{profile.account_code || "Available after migration"}</div>
          {profile.account_code && <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(profile.account_code)}>Copy code</button>}
        </div>
        <div className="field" style={{marginTop:10}}>
          <Label>Other player's Account Code</Label>
          <input className="input input--code" value={accountCodeInput} onChange={e=>setAccountCodeInput(e.target.value.toUpperCase())} placeholder="Enter Account Code" autoCapitalize="characters" />
        </div>
        <div className="field" style={{marginTop:8}}>
          <Label>Your official IBA player number (optional)</Label>
          <input className="input input--code" value={ibaPlayerNumInput} onChange={e=>setIbaPlayerNumInput(e.target.value.trim())} placeholder="Enter IBA player number" inputMode="numeric" />
        </div>
        <button className="btn-secondary" style={{width:"100%",marginTop:8}} onClick={connectAccountByCode} disabled={(!accountCodeInput.trim()&&!ibaPlayerNumInput.trim())||accountCodeBusy}>
          {accountCodeBusy?"Submitting…":"Submit Account & Identity"}
        </button>
        <label style={{display:"flex",gap:8,alignItems:"flex-start",fontSize:11.5,color:"#B8B8B8",marginTop:8}}>
          <input type="checkbox" checked={accountCodeHasHistory} onChange={e=>setAccountCodeHasHistory(e.target.checked)} style={{marginTop:2}} />
          We have played Practice matches before. Include likely prior matches for grouped review. Names are only candidate clues; they do not automatically identify or share a match.
        </label>
        {accountCodeMessage && <div className="success-msg" role="status" style={{marginTop:8}}>{accountCodeMessage}</div>}
        {accountConnectionTasks.length > 0 && <div style={{marginTop:12}}>
          <div className="form-label">Pending Account Tasks</div>
          {accountConnectionTasks.map(task => <div key={task.task_id} className="list-row" style={{alignItems:"center",gap:8}}>
            <div className="list-row__body">
              <div className="list-row__name">Account connection · {task.other_name || "Player"}</div>
              <div className="list-row__sub">{task.direction === "incoming"
                ? (task.match_count > 0 ? `${task.match_count} possible prior match(es) found` : "This player wants to connect with you")
                : "Waiting for their approval"}</div>
              {task.direction === "incoming" && task.match_count > 0 && <>
                <div style={{marginTop:7,padding:"7px 8px",borderRadius:7,background:"#141414",border:"1px solid #2A2A2A"}}>
                  <div style={{fontSize:10.5,color:"#D0D0D0",fontWeight:700,marginBottom:5}}>Possible prior matches to review</div>
                  {(task.history_preview ?? []).slice(0,5).map(match => <div key={match.practice_game_id} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:10.5,color:"#999",padding:"3px 0"}}>
                    <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{match.opponent_name || "Practice opponent"} · {match.played_at ? new Date(match.played_at).toLocaleDateString() : "Date unavailable"}</span>
                    <span style={{flexShrink:0,color:"#C8C8C8",fontVariantNumeric:"tabular-nums"}}>{match.my_score ?? 0}–{match.opponent_score ?? 0}</span>
                  </div>)}
                  {task.match_count > 5 && <div style={{fontSize:10,color:"#777",marginTop:3}}>And {task.match_count - 5} more match(es)</div>}
                </div>
                <label style={{display:"flex",gap:7,alignItems:"center",fontSize:11,color:"#B8B8B8",marginTop:7}}>
                  <input type="checkbox" checked={!!shareHistoryChoices[task.connection_id]} onChange={e=>setShareHistoryChoices(current=>({...current,[task.connection_id]:e.target.checked}))} />
                  Also share these prior matches
                </label>
              </>}
            </div>
            {task.direction === "incoming" ? <div style={{display:"flex",gap:5}}>
              <button className="btn-icon btn-icon--confirm" onClick={() => respondToAccountTask(task)} aria-label="Approve account connection">Connect</button>
              <button className="btn-icon" onClick={() => declineAccountTask(task)}>Decline</button>
            </div> : <span className="list-row__sub">Pending</span>}
          </div>)}
        </div>}
        <div style={{borderTop:"1px solid #2A2A2A",margin:"14px 0"}} />
        <div style={{fontSize:12,fontWeight:700,color:"#E0E0E0",marginBottom:6}}>IBA league identity</div>
        {profile.player_num ? (
          <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5}}>
            <span style={{color:"#5FCF9E",fontWeight:700}}>Connected</span> · Official IBA player number <strong style={{color:"#E0E0E0"}}>{profile.player_num}</strong>. This is your league-wide player identity, including when you play on multiple teams.
            {profile.role !== "manager" && " If it is incorrect, ask your captain to verify the roster entry; a league manager can resolve an incorrect existing account link."}
          </div>
        ) : (
          <>
            <div style={{fontSize:11.5,color:"#9A9A9A",lineHeight:1.5,marginBottom:7}}>
              <span style={{color:"#D6A85C",fontWeight:700}}>Not connected</span> · Already on an IBA roster? Ask your team captain for a player linking code. Redeem it in the shared field above to connect your existing player number, roster membership, and league history. This links your existing player record; it does not create a new player record. Practice-only users can leave this blank.
            </div>
          </>
        )}
        {profile.role === "manager" && (
          <div style={{marginTop:10,paddingTop:10,borderTop:"1px solid #2A2A2A"}}>
            <div style={{fontSize:10.5,color:"#6A6A6A",marginBottom:6}}>Manager-only correction for your own player-number link.</div>
            <div className="field"><input className="input" value={playerNum} onChange={e=>setPlayerNum(e.target.value)} placeholder="Your league player number"/></div>
            <button className="btn-secondary" onClick={savePlayerNum} disabled={savingPlayerNum||playerNum.trim()===(profile.player_num ?? "")}>{savingPlayerNum?"Saving…":"Save Player Number"}</button>
          </div>
        )}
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
