import { useState, useEffect, useRef } from "react";
import { useLocation, Link, useNavigate } from "react-router-dom";
import { Search, Check, ChevronRight, Trophy, Plus, Pencil, X, Trash2, FileSpreadsheet } from "lucide-react";
import { useAuth } from "./AuthContext";
import { useAppDialog } from "./AppDialog";
import { PageHeader, TabBar, shellCss } from "./Shell";
import { css, Loader } from "./AdminApp";
import { dashboardCss } from "./Dashboard";
import * as db from "./db";
import { useActiveSession } from "./ActiveSessionContext";
import { isResumablePracticeSession } from "./activeSessionUtils";
import SharedRackTracker, { sharedRackTrackerCss } from "./SharedRackTracker";
import Scoresheet from "./Scoresheet";
import { allocateDnoProgressionShares, calculatePracticeNetWinnings, buildPracticeOpponentShortcuts, dnoProgressionHistoryStatus, groupPracticeHistoryEntries, practiceOpponentNet } from "./practiceOpponentShortcuts";
import { formatPracticeHistoryDate, shouldShowSeparateGameRecord } from "./practiceHistory";
import { calculatePracticeRecords } from "./practiceStats";
import { nextDnoWagerAmount, prepareNextDnoMatchSession } from "./practiceDnoContinuation.js";

const PRACTICE_TYPES = [
  { key: "skills_drills", label: "Practice Skills & Drills", desc: "Work on your own game with Track a Rack and focused practice drills — no opponent or match result." },
  { key: "opponent", label: "Practice vs. Opponent", desc: "Play a practice set against another player and track the result using an IBA-style scoring method." },
];
const PRACTICE_LOSS_COLOR = "#F87171";

const GAME_TYPES = [
  { key: "8ball", label: "8-Ball", desc: "Practice the game used in IBA league play." },
  { key: "9ball", label: "9-Ball", desc: "Practice 9-ball with its own rack and scoring style." },
  { key: "10ball", label: "10-Ball", desc: "Practice 10-ball with its own rack and scoring style." },
  { key: "ultimate", label: "Ultimate Pool", desc: "Practice Ultimate Pool without affecting league scoring." },
];
const SCORING_METHODS = [
  { key: "single_game", label: "Single Game", desc: "Play one game; the winner takes the match." },
  { key: "race_to_points", label: "Race to Points", desc: "Track points earned in each game toward the player's rating target." },
  { key: "race_to_games", label: "Race to Games", desc: "Track games won toward a selected number of game wins." },
  { key: "best_of_games", label: "Best of X Games", desc: "Choose an odd number of games; first to win more than half wins the session." },
];

function scoringMethodLabel(key) { return SCORING_METHODS.find(f => f.key === key)?.label ?? key; }
function formatPracticeCurrency(value, signed = false) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "$0.00";
  const formatted = "$" + Math.abs(amount).toFixed(2);
  if (signed && amount > 0) return `+${formatted}`;
  if (signed && amount < 0) return `−${formatted}`;
  return formatted;
}

function formatNetWinnings(value) {
  const net = Number(value ?? 0);
  return net > 0 ? `+$${net.toFixed(2)}` : net < 0 ? `−$${Math.abs(net).toFixed(2)}` : "$0.00";
}

function gameTypeLabel(key) { return GAME_TYPES.find(g => g.key === key)?.label ?? key; }
function practiceGameScoreLimit(gameType) {
  return ({ "8ball": 15, "9ball": 9, "10ball": 10 })[gameType] ?? null;
}

function practiceScoreOptions(gameType, opposingScore) {
  const limit = practiceGameScoreLimit(gameType);
  if (limit === null) return [];
  const max = gameType === "8ball" && Number(opposingScore) > 7 ? 7 : limit;
  return Array.from({ length: max + 1 }, (_, index) => max - index);
}

function resolveRecoveredPracticeWinner({ storedWinner, viewerIsSharedParticipant, myScore, opponentScore, myTarget, opponentTarget, gameLog, matchOutcome }) {
  if (matchOutcome === "draw") return null;
  const viewerStoredWinner = viewerIsSharedParticipant && storedWinner
    ? (storedWinner === "me" ? "opponent" : "me")
    : storedWinner;
  if (viewerStoredWinner) return viewerStoredWinner;

  const myReached = Number(myScore) >= Number(myTarget);
  const opponentReached = Number(opponentScore) >= Number(opponentTarget);
  if (myReached && opponentReached) {
    const lastScoredGame = [...(gameLog ?? [])]
      .filter(game => game?.resultStatus !== "unscored" && ["me", "opponent"].includes(game?.winner))
      .sort((a, b) => Number(b.gameNumber ?? 0) - Number(a.gameNumber ?? 0))[0];
    return lastScoredGame?.winner ?? null;
  }
  if (myReached) return "me";
  if (opponentReached) return "opponent";
  return null;
}

function practiceSessionSnapshot(session) {
  const {
    gameLog, myScore, opponentScore, myPts, oppPts, winner, completedAt,
    ...setupAndIdentity
  } = session ?? {};
  return setupAndIdentity;
}

function practiceGameRow(profile, session) {
  return {
    created_by: profile.id,
    practice_type: session.practiceType ?? "opponent",
    scoring_method: session.practiceType === "opponent" ? (session.scoringMethod ?? null) : null,
    completed_at: session.completedAt ?? null,
    // Persist whichever canonical opponent identity is present. Do not make
    // the database identity depend on a UI discriminator that can be stale
    // in a restored/shared setup snapshot.
    opponent_player_num: session.opponentPlayerNum != null && String(session.opponentPlayerNum).trim() !== ""
      ? String(session.opponentPlayerNum).trim() : null,
    opponent_id: session.opponentId || null,
    opponent_name: session.practiceType === "skills_drills" ? null : session.opponentName,
    game_type: session.gameType ?? null,
    format: session.practiceType === "opponent" ? session.format : null,
    my_target: session.scoringMethod === "race_to_points" ? session.myRating : null,
    opponent_target: session.scoringMethod === "race_to_points" ? session.opponentRating : null,
    target_games: session.scoringMethod && session.scoringMethod !== "race_to_points" ? session.x : null,
    table_size_feet: session.tableSizeFeet ?? 7,
    my_rating: session.scoringMethod === "race_to_points" ? session.myRating : null,
    opponent_rating: session.scoringMethod === "race_to_points" ? session.opponentRating : null,
    bet_mode: session.practiceType === "opponent" ? (session.betMode ?? "single") : null,
    bet_amount: session.practiceType === "opponent" && session.betAmount !== "" ? Number(session.betAmount) : null,
    dno_progression_id: session.practiceType === "opponent" && session.betMode === "double_or_nothing" ? (session.dnoProgressionId ?? null) : null,
    wager_model: session.practiceType === "opponent" ? "match" : "rack",
    my_score: session.myScore ?? 0,
    opponent_score: session.opponentScore ?? 0,
    winner: session.winner ?? null,
  };
}

function PracticeScorePicker({ value, options, onChange, ariaLabel }) {
  const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  if (!isAndroid) {
    return (
      <select className="input practice-select-control practice-score-entry__input"
        value={value} onChange={event => onChange(event.target.value)} aria-label={ariaLabel}>
        {options.map(option => <option key={String(option.value)} value={option.value}>{option.label}</option>)}
      </select>
    );
  }
  const [open, setOpen] = useState(false);
  const selected = options.find(option => String(option.value) === String(value));
  return (
    <div className="practice-score-picker">
      <button type="button" className="input practice-score-entry__input practice-score-picker__trigger"
        aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen(current => !current)}>
        <span>{selected?.label ?? "Select score"}</span>
        <span className="practice-score-picker__chevron" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="practice-score-picker__menu" role="listbox" aria-label={ariaLabel}>
          {options.map(option => (
            <button type="button" role="option" aria-selected={String(option.value) === String(value)}
              className={`practice-score-picker__option${String(option.value) === String(value) ? " is-selected" : ""}`}
              key={String(option.value)} onClick={() => { onChange(option.value); setOpen(false); }}>
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Practice() {
  const { showAlert, showConfirm } = useAppDialog();
  const { profile } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedGameId = new URLSearchParams(location.search).get("game");
  const { activeSession, setActiveSession, clearActiveSession } = useActiveSession();
  const searchParams = new URLSearchParams(location.search);
  const resumeRequested = searchParams.get("resume") === "1";
  const resumeGameId = searchParams.get("game");
  const resumeDnoId = searchParams.get("resume-dno");
  const [activeDnoResumes, setActiveDnoResumes] = useState(undefined);
  const restoredPractice = resumeRequested && isResumablePracticeSession(activeSession) ? activeSession.data : null;
  const needsResumeHydration = resumeRequested && !!(resumeGameId || restoredPractice?.session?.gameId);
  useEffect(() => {
    if (activeSession?.type === "practice" && activeSession.data?.phase === "done") clearActiveSession();
  }, [activeSession?.type, activeSession?.data?.phase, clearActiveSession]);
  // Never render the live play screen directly from localStorage. The persisted
  // snapshot intentionally omits mutable game state, so Resume first rehydrates
  // the parent practice_game row and its saved game results. This also keeps a
  // stale/incomplete browser snapshot from crashing the Practice screen.
  const requestedStep = new URLSearchParams(location.search).get("step");
  const validSetupSteps = ["landing", "type", "opponent", "config"];
  const initialStep = validSetupSteps.includes(requestedStep) ? requestedStep : (restoredPractice?.phase ?? "landing");
  const [phase, setPhase] = useState(needsResumeHydration ? "resume" : initialStep); // landing | type | opponent | gametype | scoring | config | play | skillsplay | done | resume
  const [session, setSessionState] = useState(needsResumeHydration ? null : (restoredPractice?.session ?? null));
  const [resumeError, setResumeError] = useState("");
  const setSession = (next) => setSessionState((current) =>
    typeof next === "function" ? next(current) : next
  );

  useEffect(() => {
    if (phase !== "resume" || !profile?.id || !resumeRequested) return undefined;
    let cancelled = false;
    const hydrateResume = async () => {
      const gameId = resumeGameId || restoredPractice?.session?.gameId;
      try {
        if (!gameId) throw new Error("The saved Practice session is missing its game ID.");

        // First try an open match. If every match in this DNO is complete,
        // restore the latest completed match's result panel so the DNO controls
        // (Edit Last Game / Continue / End) remain available.
        const unfinished = await db.listMyUnfinishedPracticeGames(profile.id);
        // Keep the switcher in sync with the same authoritative list used to
        // hydrate this match. This preserves every other unfinished match when
        // switching between saved sessions (for example, Jason and Chuck).
        if (!cancelled) setUnfinishedGames(unfinished ?? []);
        let game = (unfinished ?? []).find(item => String(item.id) === String(gameId));
        let activeProgression = null;
        let progressionStatus = null;
        const activeProgressions = await db.listMyActiveDnoProgressions(profile.id);
        if (!game) {
          const completedGames = await db.listMyPracticeGames(profile.id);
          game = (completedGames ?? []).find(item =>
            String(item.id) === String(gameId) &&
            item.completed_at &&
            item.bet_mode === "double_or_nothing" &&
            item.dno_progression_id
          );
        }
        if (game?.dno_progression_id && game.bet_mode === "double_or_nothing") {
          activeProgression = (activeProgressions ?? []).find(item =>
            String(item.progression?.id) === String(game.dno_progression_id)
          )?.progression ?? null;
          if (!activeProgression) {
            progressionStatus = await db.getDnoProgressionStatus(game.dno_progression_id).catch(() => null);
          }
        }
        if (!game) throw new Error("The saved Practice game could not be found or is no longer available to this account.");

        // A completed DNO whose progression is no longer active was ended by
        // either participant. Do not make this device end it a second time.
        if (game.bet_mode === "double_or_nothing" && game.completed_at &&
            game.dno_progression_id && !activeProgression) {
          const [nextHistory, nextUnfinished, nextDno] = await Promise.all([
            db.listMyPracticeGames(profile.id).catch(() => []),
            db.listMyUnfinishedPracticeGames(profile.id).catch(() => []),
            db.listMyActiveDnoProgressions(profile.id).catch(() => []),
          ]);
          if (cancelled) return;
          setHistory(nextHistory);
          setUnfinishedGames(nextUnfinished);
          setActiveDnoResumes(nextDno);
          clearActiveSession();
          setSessionState(null);
          setPhase("landing");
          navigate("/practice?home=1", { replace: true });
          return;
        }

        const linkedViewer = game.viewer_perspective === "linked";
        const results = game.practice_type === "opponent"
          ? await db.listPracticeGameResults(gameId, linkedViewer)
          : [];
        const stored = restoredPractice?.session ?? {};
        const hydratedSession = {
          ...stored,
          practiceType: game.practice_type ?? stored.practiceType ?? "opponent",
          scoringMethod: game.scoring_method ?? stored.scoringMethod ?? null,
          opponentType: game.practice_type === "opponent" ? (game.opponent_player_num ? "player" : (game.opponent_id ? "manual" : stored.opponentType)) : null,
          opponentPlayerNum: game.opponent_player_num ?? stored.opponentPlayerNum ?? null,
          opponentId: game.opponent_id ?? stored.opponentId ?? null,
          opponentName: game.opponent_name ?? stored.opponentName ?? "",
          opponentRating: game.opponent_rating ?? stored.opponentRating ?? null,
          gameType: game.game_type ?? stored.gameType ?? null,
          format: game.format ?? stored.format ?? null,
          tableSizeFeet: game.table_size_feet ?? stored.tableSizeFeet ?? 7,
          x: game.target_games ?? stored.x ?? 5,
          myRating: game.my_rating ?? stored.myRating ?? null,
          betMode: game.bet_mode ?? stored.betMode ?? "single",
          betAmount: game.bet_amount ?? stored.betAmount ?? "",
          dnoProgressionId: game.dno_progression_id ?? stored.dnoProgressionId ?? null,
          // The DNO progression row is authoritative. A match's bet_amount is
          // the wager for that individual match, never the progression's
          // original starting amount.
          dnoStartingAmount: Number(activeProgression?.starting_amount ?? progressionStatus?.starting_amount ?? stored.dnoStartingAmount ?? 0),
          dnoProgressionAmount: Number(activeProgression?.current_earned ?? progressionStatus?.current_earned ?? progressionStatus?.final_result ?? stored.dnoProgressionAmount ?? 0),
          dnoProgressionOwnerProfileId: activeProgression?.created_by ?? progressionStatus?.created_by ?? stored.dnoProgressionOwnerProfileId ?? null,
          gameId: game.id,
          myScore: game.my_score ?? 0,
          opponentScore: game.opponent_score ?? 0,
          viewerPerspective: linkedViewer ? "shared" : "creator",
          closedWinner: game.completed_at && game.bet_mode === "double_or_nothing" ? (game.winner ?? null) : null,
          matchOutcome: game.completed_at && game.bet_mode === "double_or_nothing" ? (game.match_outcome ?? "current_score") : null,
          dnoProgressionEnded: false,
          practiceCreatorProfileId: game.owner_profile_id ?? game.created_by,
          gameLog: results.map(result => ({
            id: result.id,
            gameNumber: result.game_number,
            myPoints: result.my_points,
            oppPoints: result.opponent_points,
            winner: result.winner,
            resultStatus: result.result_status ?? "scored",
            betMode: result.bet_mode ?? null,
            betAmount: result.bet_amount ?? null,
            myWinnings: result.my_winnings ?? 0,
            opponentWinnings: result.opponent_winnings ?? 0,
            myDnoValueAfter: result.my_dno_value_after ?? 0,
            opponentDnoValueAfter: result.opponent_dno_value_after ?? 0,
          })),
          winner: null,
          myPts: "",
          oppPts: "",
        };

        if (cancelled) return;
        setResumeError("");
        setSessionState(hydratedSession);
        const nextPhase = game.practice_type === "skills_drills" ? "skillsplay" : "play";
        setActiveSession(current => current?.type === "practice"
          ? { ...current, data: { ...current.data, phase: nextPhase, session: practiceSessionSnapshot(hydratedSession) } }
          : current);
        setPhase(nextPhase);
      } catch (error) {
        if (cancelled) return;
        const message = error?.message || "The saved Practice session could not be recovered.";
        setResumeError(message);
        // A local snapshot can outlive its database row after a failed initial
        // insert. Clear that ghost session instead of reopening its setup.
        if (message.includes("could not be found or is no longer available")) {
          clearActiveSession();
          setSessionState(null);
          navigate("/practice?home=1", { replace: true });
        }
        setPhase("landing");
      }
    };
    void hydrateResume();
    return () => { cancelled = true; };
  }, [phase, profile?.id, resumeRequested, resumeGameId, restoredPractice?.session?.gameId]);

  const changePhase = (nextPhase) => {
    setPhase(nextPhase);
    // Keep setup navigation in browser history so Back returns through Practice
    // setup steps instead of leaving the Practice route for the previous page.
    if (["landing", "type", "opponent", "config"].includes(nextPhase)) {
      navigate(nextPhase === "landing" ? "/practice?step=landing" : `/practice?step=${nextPhase}`);
    }
  };

  useEffect(() => {
    const step = new URLSearchParams(location.search).get("step");
    if (["landing", "type", "opponent", "config"].includes(step) && step !== phase) {
      setPhase(step);
    }
  }, [location.search]);

  useEffect(() => {
    if (session && activeSession?.type === "practice" && phase !== "landing" && phase !== "done") {
      const gameType = session.gameType ? gameTypeLabel(session.gameType) : "Practice setup";
      const score = session.gameType ? `${session.myScore ?? 0}–${session.opponentScore ?? 0}` : "";
      setActiveSession((current) => current?.type === "practice"
        ? { ...current, title: session.opponentName ? `vs ${session.opponentName}` : "Practice session", subtitle: [gameType, score].filter(Boolean).join(" · "), data: { phase, startedByUser: true, session: practiceSessionSnapshot(session) } }
        : current);
    }
  }, [phase, session]);
  const [dnoCompletion, setDnoCompletion] = useState(null);
  const [showDnoNextMatches, setShowDnoNextMatches] = useState(false);
  const [history, setHistory] = useState(undefined);
  const [unfinishedGames, setUnfinishedGames] = useState(undefined);
  const [opponents, setOpponents] = useState(undefined);

  // A completed game can still be the resumable match for an active DNO
  // progression. Include the latest completed match for each active DNO in
  // the switcher, while preferring an unfinished match from that progression.
  const switchablePracticeMatches = (() => {
    const matchesById = new Map((unfinishedGames ?? []).map(game => [String(game.id), game]));
    const activeProgressionIds = new Set((activeDnoResumes ?? [])
      .map(item => String(item.progression?.id ?? ""))
      .filter(Boolean));
    const unfinishedProgressionIds = new Set((unfinishedGames ?? [])
      .map(game => String(game.dno_progression_id ?? ""))
      .filter(Boolean));
    const latestCompletedDnoByProgression = new Map();

    for (const game of history ?? []) {
      const progressionId = String(game.dno_progression_id ?? "");
      if (!progressionId || !activeProgressionIds.has(progressionId) ||
          game.practice_type !== "opponent" ||
          game.bet_mode !== "double_or_nothing" || !game.completed_at ||
          unfinishedProgressionIds.has(progressionId)) continue;
      const current = latestCompletedDnoByProgression.get(progressionId);
      const gameTime = new Date(game.completed_at ?? game.played_at ?? 0).getTime();
      const currentTime = current
        ? new Date(current.completed_at ?? current.played_at ?? 0).getTime()
        : -Infinity;
      if (!current || gameTime > currentTime) latestCompletedDnoByProgression.set(progressionId, game);
    }

    for (const game of latestCompletedDnoByProgression.values()) {
      matchesById.set(String(game.id), game);
    }
    return [...matchesById.values()];
  })();

  const refreshHistory = () => {
    if (!profile) { setHistory([]); return; }
    // Preserve the current list during background/realtime refreshes. The
    // initial undefined state still displays the first-load placeholder.
    db.listMyPracticeGamesWithResults(profile.id)
      .then(setHistory)
      .catch(() => setHistory(current => current ?? []));
  };
  const refreshUnfinishedGames = ({ silent = false } = {}) => {
    if (!profile) { setUnfinishedGames([]); return; }
    // Keep the existing list on screen during background polling. Only the
    // initial/manual load should switch to the loading state.
    if (!silent) setUnfinishedGames(undefined);
    db.listMyUnfinishedPracticeGames(profile.id)
      .then(setUnfinishedGames)
      .catch(() => {
        setUnfinishedGames(current => current ?? []);
      });
  };
  const refreshOpponents = () => {
    if (!profile) { setOpponents([]); return; }
    // Keep existing opponent rows visible while links are refreshed.
    db.listMyPracticeOpponents(profile.id)
      .then(setOpponents)
      .catch(() => setOpponents(current => current ?? []));
  };
  useEffect(() => {
    refreshHistory();
    refreshUnfinishedGames();
    refreshOpponents();
    if (!profile?.id) { setActiveDnoResumes([]); return; }
    setActiveDnoResumes(undefined);
    db.listMyActiveDnoProgressions(profile.id)
      .then(setActiveDnoResumes)
      .catch(() => setActiveDnoResumes([]));
  }, [profile?.id]);

  // Keep Practice history and the active-match switcher current when a
  // connected participant creates a match on another device.
  useEffect(() => {
    if (!profile?.id) return undefined;
    let cancelled = false;
    const refreshSharedPracticeLists = () => {
      if (document.visibilityState !== "visible") return;
      Promise.all([
        db.listMyPracticeGamesWithResults(profile.id),
        db.listMyUnfinishedPracticeGames(profile.id),
        db.listMyActiveDnoProgressions(profile.id),
      ]).then(([nextHistory, nextUnfinished, nextDno]) => {
        if (cancelled) return;
        setHistory(nextHistory ?? []);
        setUnfinishedGames(nextUnfinished ?? []);
        setActiveDnoResumes(nextDno ?? []);
      }).catch(() => {
        // Preserve the last known good state on transient read failures.
      });
    };
    const unsubscribe = db.subscribeToPracticeMatchDiscovery(profile.id, refreshSharedPracticeLists);
    const intervalId = window.setInterval(refreshSharedPracticeLists, 15000);
    refreshSharedPracticeLists();
    window.addEventListener("focus", refreshSharedPracticeLists);
    document.addEventListener("visibilitychange", refreshSharedPracticeLists);
    return () => {
      cancelled = true;
      unsubscribe();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshSharedPracticeLists);
      document.removeEventListener("visibilitychange", refreshSharedPracticeLists);
    };
  }, [profile?.id]);

  // Resume an active DNO progression directly into its unfinished match, or
  // into the normal setup for the next match. There is no separate DNO page.
  useEffect(() => {
    if (!resumeDnoId || !profile?.id) return undefined;
    let cancelled = false;
    const resumeProgression = async () => {
      try {
        const [progressions, unfinishedRows, historyRows] = await Promise.all([
          db.listMyActiveDnoProgressions(profile.id),
          db.listMyUnfinishedPracticeGames(profile.id),
          history === undefined ? db.listMyPracticeGames(profile.id) : Promise.resolve(history),
        ]);
        if (cancelled) return;
        setActiveDnoResumes(progressions ?? []);
        const item = (progressions ?? []).find(row => String(row.progression?.id) === String(resumeDnoId));
        if (!item) throw new Error("This Double or Nothing progression is no longer active or is not available to this account.");
        const unfinished = (unfinishedRows ?? []).find(game => String(game.dno_progression_id) === String(resumeDnoId));
        if (unfinished) {
          setUnfinishedGames(unfinishedRows ?? []);
          // This DNO resume URL is a command, not a page to return to.
          // Replace it with the score-entry resume route so both browser Back
          // and the in-app Back chevron return to the Practice landing page.
          resumeUnfinishedGame(unfinished, { replace: true });
          return;
        }
        const { progression, perspective, opponentName } = item;
        const progressionMatches = (historyRows ?? [])
          .filter(game => String(game.dno_progression_id) === String(progression.id))
          .sort((a, b) => new Date(b.completed_at ?? b.played_at ?? 0).getTime() - new Date(a.completed_at ?? a.played_at ?? 0).getTime());
        const previousMatch = progressionMatches[0] ?? null;
        if (previousMatch?.completed_at) {
          // A completed match does not complete its parent DNO progression.
          // Reopen its result panel; this is where Edit/Continue/End are located.
          navigate(`/practice?resume=1&game=${encodeURIComponent(previousMatch.id)}`, { replace: true });
          return;
        }
        const shared = perspective === "shared";
        const opponentPlayerNum = item.opponentPlayerNum ?? (shared ? null : progression.opponent_player_num);
        const nextSession = {
          practiceType: "opponent",
          scoringMethod: previousMatch?.scoring_method ?? "race_to_games",
          opponentType: opponentPlayerNum ? "player" : (progression.opponent_id ? "manual" : null),
          opponentPlayerNum,
          opponentId: progression.opponent_id ?? null,
          opponentName: opponentName || progression.opponent_name || "Opponent",
          opponentRating: shared ? (previousMatch?.my_rating ?? "") : (previousMatch?.opponent_rating ?? ""),
          gameType: previousMatch?.game_type ?? "8ball",
          format: previousMatch?.format ?? "race",
          tableSizeFeet: previousMatch?.table_size_feet ?? null,
          x: previousMatch?.target_games ?? 5,
          myRating: shared ? (previousMatch?.opponent_rating ?? "") : (previousMatch?.my_rating ?? ""),
          betMode: "double_or_nothing",
          betAmount: String(nextDnoWagerAmount({ progressionAmount: progression.current_earned, startingAmount: progression.starting_amount })),
          dnoStartingAmount: Number(progression.starting_amount ?? 0),
          dnoProgressionAmount: Number(progression.current_earned ?? 0),
          dnoProgressionOwnerProfileId: progression.created_by ?? null,
          dnoProgressionId: progression.id,
          // This continues an existing DNO relationship; it is not a new opponent invite.
          isResumingDno: true,
        };
        setSessionState(nextSession);
        setPhase("config");
        navigate("/practice", { replace: true });
      } catch (error) {
        if (!cancelled) {
          setResumeError(error?.message || "The Double or Nothing progression could not be resumed.");
          navigate("/practice", { replace: true });
        }
      }
    };
    void resumeProgression();
    return () => { cancelled = true; };
  }, [resumeDnoId, profile?.id, navigate]);

  // A practice session can be shared to this profile while the Practice page
  // is already open on another device. Refresh the landing data when the page
  // becomes active again so history reflects the current database state too.
  useEffect(() => {
    if (!profile?.id || phase !== "landing") return undefined;

    const refreshSharedSessions = () => {
      if (document.visibilityState === "visible") {
        refreshHistory();
        refreshUnfinishedGames({ silent: true });
      }
    };
    const intervalId = window.setInterval(refreshSharedSessions, 10000);
    window.addEventListener("focus", refreshSharedSessions);
    document.addEventListener("visibilitychange", refreshSharedSessions);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshSharedSessions);
      document.removeEventListener("visibilitychange", refreshSharedSessions);
    };
  }, [profile?.id, phase]);

  const resumeUnfinishedGame = (game, { replace = false } = {}) => {
    const practiceType = game.practice_type ?? "opponent";
    const sessionToResume = {
      practiceType,
      scoringMethod: game.scoring_method ?? null,
      opponentType: practiceType === "opponent"
        ? (game.viewer_perspective === "linked" ? "player" : game.opponent_player_num ? "player" : "manual")
        : null,
      opponentPlayerNum: game.viewer_perspective === "linked" ? (game.owner_player_num ?? null) : (game.opponent_player_num ?? null),
      opponentId: game.opponent_id ?? null,
      opponentName: game.opponent_name ?? "",
      opponentRating: game.opponent_rating ?? null,
      gameType: game.game_type ?? null,
      format: game.format ?? null,
      tableSizeFeet: game.table_size_feet ?? null,
      x: game.target_games ?? 5,
      myRating: game.my_rating ?? null,
      betMode: game.bet_mode ?? "single",
      betAmount: game.bet_amount ?? "",
      viewerPerspective: game.viewer_perspective === "linked" ? "shared" : "creator",
      gameId: game.id,
      myScore: game.my_score ?? 0,
      opponentScore: game.opponent_score ?? 0,
      myPts: "",
      oppPts: "",
      winner: null,
    };
    const nextPhase = practiceType === "skills_drills" ? "skillsplay" : "play";
    setSessionState(sessionToResume);
    setActiveSession({
      type: "practice",
      ownerId: profile?.id,
      route: "/practice",
      title: sessionToResume.opponentName ? `vs ${sessionToResume.opponentName}` : "Practice session",
      subtitle: [gameTypeLabel(sessionToResume.gameType), `${sessionToResume.myScore}–${sessionToResume.opponentScore}`].filter(Boolean).join(" · "),
      data: { phase: nextPhase, startedByUser: true, session: practiceSessionSnapshot(sessionToResume) },
    });
    // Use the same DB rehydration path as the Home/global Resume button.
    // This prevents the Practice landing-page Resume action from entering
    // PlayStep with only the lightweight unfinished-list snapshot.
    navigate(`/practice?resume=1&game=${encodeURIComponent(game.id)}`, { replace });
  };

  const deleteDnoProgression = async (progression) => {
    const confirmed = await showConfirm("Permanently delete this entire Double or Nothing history for both players? Every completed and unfinished match, score, result, and related shot detail in this progression will be deleted. This cannot be undone.", { title: "Delete Double or Nothing History", confirmLabel: "Delete History", destructive: true });
    if (!confirmed) return;
    try {
      await db.deleteDnoProgression(progression.id);
      if (activeSession?.data?.session?.dnoProgressionId === progression.id) clearActiveSession();
      refreshHistory();
      refreshUnfinishedGames();
      db.listMyActiveDnoProgressions(profile.id).then(setActiveDnoResumes).catch(() => {});
      clearActiveSession();
      setSessionState(null);
      setPhase("landing");
      navigate("/practice?home=1", { replace: true });
    } catch (error) {
      showAlert(error?.message || "The Double or Nothing history could not be deleted. Please try again.", { title: "Could Not Delete History" });
    }
  };

  const startSession = () => {
    const initial = {
      practiceType: null, scoringMethod: "race_to_points",
      opponentType: null, opponentPlayerNum: null, opponentId: null, opponentName: "", opponentRating: null,
      gameType: "8ball", format: "match", tableSizeFeet: 7, x: 5, myRating: null,
      betMode: "double_or_nothing", betAmount: "20",
    };
    setSessionState({ ...initial, practiceType: "opponent" });
    setPhase("config");

  };
  useEffect(() => {
    const params = new URLSearchParams(location.search);

    // A Resume navigation can arrive through /practice?home=1. That query
    // means "show Practice home" for a normal visit, but it must not override
    // the resumable active session while its hydration is in progress.
    if (params.get("home") === "1") {
      setPhase("landing");
      return;
    }

    if (params.get("dno-complete") === "1" && !dnoCompletion) {
      setPhase("landing");
      return;
    }

    if (params.get("resume") === "1") {
      // Practice may already be mounted when Resume is clicked from its own
      // unfinished-session card. In that case useState's initial phase does
      // not run again, so explicitly start the same hydration path as a
      // Resume navigation from Home.
      setPhase("resume");
      return;
    }

    if (params.get("start") === "1" && phase === "landing") startSession();

    // When Back returns from a resumed match to the prior Practice landing
    // entry, the URL has no resume query. Restore the landing phase as well.
    if (!params.has("resume") && !params.has("resume-dno") && !params.has("home") &&
        (phase === "play" || phase === "resume")) {
      setPhase("landing");
    }
    // The query string represents navigation intent. Do not rerun this effect
    // for ordinary phase changes: the resume query remains the active match URL.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);
  const activatePracticeSession = (nextPhase) => {
    setActiveSession({
      type: "practice", ownerId: profile?.id, route: "/practice",
      title: session?.opponentName ? `vs ${session.opponentName}` : "Practice session",
      subtitle: session?.gameType ? gameTypeLabel(session.gameType) : "Practice in progress",
      data: { phase: nextPhase, startedByUser: true, session: practiceSessionSnapshot(session) },
    });
  };
  const cancelSession = async () => {
    if (session?.gameId) {
      const confirmed = await showConfirm(
        "Leave Practice setup? Your unfinished session and all saved results will be kept. You can resume it from Practice > Practice Session in Progress. To permanently delete it, choose Discard Practice instead.",
        { title: "Leave Practice Setup", confirmLabel: "Leave Setup" }
      );
      if (!confirmed) return;
    }
    clearActiveSession();
    setSessionState(null);
    setPhase("landing");
    refreshUnfinishedGames();
  };
  const returnToSetup = () => changePhase("config");
  const returnToPracticeHome = () => {
    refreshHistory();
    refreshUnfinishedGames();
    setPhase("landing");
    // Replace the active resume URL directly. Pushing an intermediate setup
    // URL first would leave the resume URL underneath, so browser Back would
    // reopen the same DNO score entry.
    navigate("/practice?home=1", { replace: true });
  };
  const discardSession = async () => {
    if (!session?.gameId || !profile?.id) return;
    const confirmed = await showConfirm("Discard this practice session? All saved game results and Track a Rack shot details for this unfinished session will be permanently deleted.", { title: "Discard Practice Session", confirmLabel: "Discard Session", destructive: true });
    if (!confirmed) return;
    try {
      await db.discardPracticeGame(session.gameId);
      clearActiveSession();
      setSessionState(null);
      // Wait for the server-backed lists to reload before showing the landing
      // page, so a deleted unfinished match cannot linger until manual refresh.
      const [nextHistory, nextUnfinished, nextDno] = await Promise.all([
        db.listMyPracticeGames(profile.id).catch(() => []),
        db.listMyUnfinishedPracticeGames(profile.id).catch(() => []),
        db.listMyActiveDnoProgressions(profile.id).catch(() => []),
      ]);
      setHistory(nextHistory);
      setUnfinishedGames(nextUnfinished);
      setActiveDnoResumes(nextDno);
      // A same-page transition after discarding an unfinished match can leave
      // the Practice screen blank even though the database delete and refresh
      // succeeded. Reinitialize the route and its component state from a clean
      // document after the authoritative lists have finished loading.
      window.location.replace("/practice");
    } catch (error) {
      showAlert(error?.message || "The practice session could not be discarded. Please try again.", { title: "Could Not Discard Session" });
    }
  };

  const wrap = (children) => (
    <div className="app practice-app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style><style>{practiceCss}</style><style>{sharedRackTrackerCss}</style>
      {children}
      <TabBar />
    </div>
  );

  if (phase === "resume") {
    return wrap(<><PageHeader title="Practice" hideBack /><div className="tab-content"><div className="card"><Loader /><div className="card__title">Recovering your practice session…</div><div style={{fontSize:11,color:"#8A8A8A",marginTop:6}}>Loading the saved score and game state before reopening the match.</div></div></div></>);
  }

  if (phase === "landing" && profile && (history === undefined || unfinishedGames === undefined || opponents === undefined)) {
    return wrap(<><PageHeader title="Practice" /><div className="tab-content">{resumeError && <div className="error-msg" style={{marginBottom:10}}>{resumeError}</div>}<Loader /></div></>);
  }

  if (phase === "type" || phase === "opponent" || phase === "gametype" || phase === "tablesize" || phase === "scoring" || phase === "config") {
    return wrap(<PracticeSetupStep profile={profile} session={session} history={history ?? []}
      unfinishedGames={unfinishedGames ?? []} activeDnoResumes={activeDnoResumes ?? []}
      setSession={setSession}
      onStart={(nextPhase) => { activatePracticeSession(nextPhase); changePhase(nextPhase); }}
      onBack={() => changePhase("landing")} onCancel={cancelSession} />);
  }
  if (phase === "skillsplay") {
    return wrap(<SkillsDrillsStep profile={profile} session={session} setSession={setSession}
      onDone={(finalSession) => { setSessionState(finalSession); setPhase("done"); setActiveSession({ type: "practice", route: "/practice", title: "Saving practice result", subtitle: "Skills & Drills", data: { phase: "done", startedByUser: true, session: practiceSessionSnapshot(finalSession) } }); }}
      onBack={() => changePhase("gametype")} onDiscard={discardSession} />);
  }
  if (phase === "play") {
    return wrap(<PlayStep profile={profile} session={session} setSession={setSession}
      availablePracticeMatches={switchablePracticeMatches}
      onSwitchMatch={(gameId) => {
        setPhase("resume");
        navigate(`/practice?resume=1&game=${encodeURIComponent(gameId)}`, { replace: true });
      }}
      onDone={(finalSession) => { setSessionState(finalSession); setPhase("done"); setActiveSession({ type: "practice", route: "/practice", title: "Saving practice result", subtitle: finalSession.opponentName, data: { phase: "done", session: practiceSessionSnapshot(finalSession) } }); }}
      onDnoEnded={async (completion = null) => {
        // The progression RPC is authoritative about who ended it. Keep the
        // completed session available for the non-ender's result screen.
        const [nextHistory, nextUnfinished, nextDno] = await Promise.all([
          db.listMyPracticeGamesWithResults(profile.id).catch(() => []),
          db.listMyUnfinishedPracticeGames(profile.id).catch(() => []),
          db.listMyActiveDnoProgressions(profile.id).catch(() => []),
        ]);
        let status = completion;
        if (!status?.ended_by_profile_id && session?.dnoProgressionId) {
          status = await db.getDnoProgressionStatus(session.dnoProgressionId).catch(() => status);
        }
        if (!status?.ended_by_profile_id) {
          throw new Error("The completed progression could not be identified. Refresh Practice and try again.");
        }
        const endedByMe = status.ended_by_profile_id === profile.id;
        setHistory(nextHistory);
        setUnfinishedGames(nextUnfinished);
        setActiveDnoResumes(nextDno);
        setDnoCompletion({
          endedByMe,
          progressionId: session?.dnoProgressionId ?? status?.id ?? null,
          finalResult: status?.final_result ?? session?.dnoProgressionAmount ?? 0,
          progressionOwnerProfileId: status?.created_by ?? session?.dnoProgressionOwnerProfileId ?? null,
        });
        setShowDnoNextMatches(false);
        clearActiveSession();
        setPhase("dno-complete");
        navigate("/practice?dno-complete=1", { replace: true });
      }}
      onContinueDno={async (finalSession) => {
        // Create the next match before leaving the completed match's resume URL.
        // The URL and active-session snapshot must both point at this new row so
        // a refresh rehydrates the live match instead of the prior result panel.
        try {
          // finishPracticeGame may already have finalized this match. Its
          // idempotent response then has no progression total, so always read
          // the authoritative progression balance before creating the next row.
          const activeProgressions = await db.listMyActiveDnoProgressions(profile.id);
          const activeItem = (activeProgressions ?? []).find(item =>
            String(item.progression?.id ?? "") === String(finalSession.dnoProgressionId ?? "")
          );
          if (!activeItem?.progression) {
            throw new Error("The current DNO balance could not be refreshed. Return to Practice and resume the progression again.");
          }
          const nextMatchSession = prepareNextDnoMatchSession(
            finalSession,
            crypto.randomUUID(),
            activeItem.progression,
          );
          const created = await db.createPracticeGame({
            id: nextMatchSession.gameId,
            ...practiceGameRow(profile, nextMatchSession),
          });
          const persistedSession = { ...nextMatchSession, gameId: created?.id ?? nextMatchSession.gameId };
          setSessionState(persistedSession);
          setPhase("play");
          setActiveSession({
            type: "practice",
            ownerId: profile?.id,
            route: "/practice",
            title: persistedSession.opponentName ? `vs ${persistedSession.opponentName}` : "Practice session",
            subtitle: "Double or Nothing",
            data: { phase: "play", startedByUser: true, session: practiceSessionSnapshot(persistedSession) },
          });
          navigate(`/practice?resume=1&game=${encodeURIComponent(persistedSession.gameId)}`, { replace: true });
        } catch (error) {
          showAlert(error?.message || "The next Double or Nothing match could not be started. Your completed match is still saved.", { title: "Could Not Continue" });
        }
      }}
      onDeleteDnoProgression={deleteDnoProgression}
      onBack={returnToSetup} onReturnToPracticeHome={returnToPracticeHome} onDiscard={discardSession} />);
  }
  if (phase === "dno-complete") {
    const nextMatches = switchablePracticeMatches.filter(game =>
      String(game.dno_progression_id ?? "") === String(dnoCompletion?.progressionId ?? "") &&
      game.practice_type === "opponent" &&
      game.bet_mode === "double_or_nothing" &&
      !game.completed_at
    );
    const startAnother = () => {
      setDnoCompletion(null);
      setShowDnoNextMatches(false);
      startSession();
    };
    const returnToPractice = () => {
      setDnoCompletion(null);
      setShowDnoNextMatches(false);
      setSessionState(null);
      setPhase("landing");
      navigate("/practice?home=1", { replace: true });
    };
    const goToMatch = gameId => {
      setDnoCompletion(null);
      setShowDnoNextMatches(false);
      setPhase("resume");
      navigate(`/practice?resume=1&game=${encodeURIComponent(gameId)}`, { replace: true });
    };
    return wrap(<>
      <PageHeader title="Practice" subtitle="Double or Nothing completed" />
      <div className="tab-content">
        <div className="card" style={{textAlign:"center"}}>
          <div className="card__title">Double or Nothing completed</div>
          <div style={{fontSize:13,color:"#BDBDBD",marginTop:8}}>
            Final net result: {formatPracticeCurrency(
              dnoCompletion?.progressionOwnerProfileId &&
              String(dnoCompletion.progressionOwnerProfileId) !== String(profile?.id ?? "")
                ? -Number(dnoCompletion?.finalResult ?? 0)
                : Number(dnoCompletion?.finalResult ?? 0),
              true
            )}
          </div>
          {dnoCompletion?.endedByMe ? (
            <button className="btn-primary" style={{marginTop:14,width:"100%"}} onClick={startAnother}>Start Another Match</button>
          ) : nextMatches.length > 0 ? (
            <>
              <button className="btn-primary" style={{marginTop:14,width:"100%"}} onClick={() => {
                if (nextMatches.length === 1) goToMatch(nextMatches[0].id);
                else setShowDnoNextMatches(true);
              }}>Go to Next Match</button>
              {showDnoNextMatches && <div style={{marginTop:12,textAlign:"left"}}>
                {nextMatches.map(game => <button key={game.id} className="btn-secondary" style={{width:"100%",marginTop:8}} onClick={() => goToMatch(game.id)}>
                  Continue vs {game.opponent_name || "Opponent"} · Double or Nothing
                </button>)}
              </div>}
            </>
          ) : (
            <button className="btn-primary" style={{marginTop:14,width:"100%"}} onClick={startAnother}>Start Another Match</button>
          )}
          <button className="btn-secondary" style={{marginTop:8,width:"100%"}} onClick={returnToPractice}>Return to Practice</button>
        </div>
      </div>
    </>);
  }
  if (phase === "done") {
    return wrap(<DoneStep profile={profile} session={session}
      onSaved={() => { refreshHistory(); refreshUnfinishedGames(); clearActiveSession(); setPhase("landing"); setSessionState(null); }} />);
  }

  return wrap(<>{resumeError && phase === "landing" && <div className="error-msg" role="status" style={{margin:"0 12px 10px"}}>{resumeError}</div>}<LandingStep
    profile={profile}
    requestedGameId={requestedGameId}
    history={history}
    unfinishedGames={unfinishedGames}
    rawOpponents={opponents}
    onStart={startSession}
    onResume={resumeUnfinishedGame}
    onResumeDno={(item) => navigate(`/practice?resume-dno=${encodeURIComponent(item.progression.id)}`)}
    activeDnoResumes={activeDnoResumes ?? []}
    onDeleteDnoProgression={(progression) => deleteDnoProgression(progression)}
    onLinked={() => { refreshOpponents(); refreshHistory(); refreshUnfinishedGames(); }}
    onWagersUpdated={refreshHistory}
  /></>);
}

function PracticeHistoryEntries({ entries, expandedProgressionId, setExpandedProgressionId, selectedGameId, setSelectedGameId, profile, onWagersUpdated }) {
  const money = value => {
    const amount = Number(value ?? 0);
    return amount > 0 ? `+$${amount.toFixed(2)}` : amount < 0 ? `−$${Math.abs(amount).toFixed(2)}` : "$0.00";
  };
  const gameOutcome = game => game.dno_match_outcome === "interrupted"
    ? "Interrupted"
    : game.match_outcome === "draw" ? "Draw"
    : game.winner === "me" ? "Won"
    : game.winner === "opponent" ? "Lost"
    : "In progress";
  const renderGame = (game, index, inProgression = false) => {
    const outcome = gameOutcome(game);
    const net = Number(game.my_winnings ?? 0) - Number(game.opponent_winnings ?? 0);
    const hasWager = game.bet_mode !== "double_or_nothing" && Number(game.bet_amount ?? 0) > 0;
    const amount = net !== 0 ? net : (outcome === "Won" ? Number(game.bet_amount ?? 0) : outcome === "Lost" ? -Number(game.bet_amount ?? 0) : 0);
    const status = game.bet_mode === "double_or_nothing" ? dnoProgressionHistoryStatus(game) : null;
    const dnoStatusLabel = status
      ? status.label.replace(" · TBD", "").replace(/(Up|Down|Even)\s*\$?(\d+(?:\.\d{2})?)/, (_, direction, value) => `${direction} $${value}`)
      : null;
    const rightLabel = status
      ? `${outcome} · ${/^Even$/i.test(dnoStatusLabel) ? "Even $0.00" : dnoStatusLabel}`
      : game.practice_type === "skills_drills" ? null
      : game.winner == null ? `${outcome} · ${hasWager ? `Wager $${Number(game.bet_amount).toFixed(2)}` : "$0.00"}`
      : `${outcome} · ${amount === 0 && !hasWager
        ? outcome === "Won" ? "+$0.00" : outcome === "Lost" ? "−$0.00" : "$0.00"
        : money(hasWager ? amount : 0)}`;
    const rightColor = status
      ? outcome === "Won" ? "#5FCF9E" : outcome === "Lost" ? PRACTICE_LOSS_COLOR : status.color
      : outcome === "Won" ? "#5FCF9E" : outcome === "Lost" ? PRACTICE_LOSS_COLOR : "#A3A3A3";
    return (
    <div key={game.id} style={{borderBottom:"1px solid #242424",minHeight:68,boxSizing:"border-box",padding:0,display:"flex",flexDirection:"column",justifyContent:"center"}}>
      <button type="button" className="match-row practice-history-button" aria-expanded={selectedGameId === game.id}
        onClick={() => setSelectedGameId(current => current === game.id ? null : game.id)}
        style={{display:"flex",alignItems:"center",alignSelf:"stretch",gap:10,flex:1,minWidth:0,width:"100%",textAlign:"left",padding:"10px 8px",minHeight:68,boxSizing:"border-box"}}>
        <span style={{flex:1,minWidth:0,textAlign:"left"}}>
          <span className="match-row__opponent" style={{display:"block"}}>
            {inProgression ? `Match ${index + 1}` : game.practice_type === "skills_drills" ? "Skills & Drills" : `${game.scoring_method ? `${scoringMethodLabel(game.scoring_method)} ` : ""}vs ${game.opponent_name}`}
          </span>
          <span className="match-row__meta" style={{display:"block",marginTop:3,minWidth:0,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
            {formatPracticeHistoryDate(game.completed_at || game.played_at || game.created_at)}
            {game.practice_type !== "skills_drills" ? ` · ${game.my_score}–${game.opponent_score}` : ""}
            {game.practice_type !== "skills_drills" && shouldShowSeparateGameRecord(game.scoring_method) ? ` · Games ${game.game_wins ?? 0}–${game.game_losses ?? 0}` : ""}
            {` · ${gameTypeLabel(game.game_type)}`}
          </span>
        </span>
        <span style={{display:"flex",alignItems:"center",alignSelf:"flex-start",marginTop:6,justifyContent:"flex-end",flexShrink:0,minWidth:86,textAlign:"right",whiteSpace:"nowrap",fontSize:12,lineHeight:1.25,fontWeight:800,color:rightColor}}>{rightLabel}</span>
        <ChevronRight size={16} style={{transform:selectedGameId === game.id ? "rotate(90deg)" : "none",flexShrink:0}} color="#6A6A6A"/>
      </button>
      {selectedGameId === game.id && <Scoresheet key={game.id} practiceGame={game} profile={profile}
        canEditWagers={game.wager_model === "match" && game.bet_mode !== "double_or_nothing" && game.winner != null}
        canEditGameResults={game.wager_model === "match" && game.bet_mode !== "double_or_nothing"}
        onWagersUpdated={onWagersUpdated} closeLabel="Close" onClose={() => setSelectedGameId(null)}/>}
    </div>
    );
  };

  return entries.map(entry => {
    if (entry.type !== "dno") return renderGame(entry.game, 0, false);
    const expanded = expandedProgressionId === entry.progressionId;
    const resultLabel = entry.settled ? money(entry.finalAmount) : (entry.runningStatus?.label ?? "In progress");
    const resultColor = entry.settled
      ? entry.finalAmount > 0 ? "#5FCF9E" : entry.finalAmount < 0 ? "#F87171" : "#A3A3A3"
      : (entry.runningStatus?.color ?? "#A3A3A3");
    const progressionOutcome = entry.settled
      ? entry.finalAmount > 0 ? "Won" : entry.finalAmount < 0 ? "Lost" : "Even"
      : null;
    return (
      <section key={entry.key} style={{borderBottom:"1px solid #292929",margin:0,minHeight:62,boxSizing:"border-box",padding:0,display:"flex",flexDirection:"column",justifyContent:"center"}}>
        <button type="button" className="match-row practice-history-button" aria-expanded={expanded}
          onClick={() => setExpandedProgressionId(current => current === entry.progressionId ? null : entry.progressionId)}
          style={{width:"100%",display:"flex",alignItems:"center",minHeight:62,boxSizing:"border-box",gap:10,textAlign:"left",padding:"10px 8px"}}>
          <span style={{flex:1,minWidth:0}}>
            <span className="match-row__opponent" style={{display:"block"}}>
              Double or Nothing vs {entry.opponentName}
            </span>
            <span className="match-row__meta" style={{display:"block",minWidth:0,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
              {formatPracticeHistoryDate(entry.timestamp)}
              {` · Sets ${entry.setsWon}–${entry.setsLost} · Games ${entry.gamesWon}–${entry.gamesLost}`}
              {entry.settled ? "" : " · In progress"}
              {` · ${entry.gameType ? gameTypeLabel(entry.gameType) : "Practice"}`}
            </span>
          </span>
          <span style={{display:"flex",alignItems:"center",alignSelf:"flex-start",marginTop:6,justifyContent:"flex-end",flexShrink:0,minWidth:86,textAlign:"right",fontSize:12,lineHeight:1.25,fontWeight:800,color:resultColor,whiteSpace:"nowrap"}}>{progressionOutcome ? `${progressionOutcome} · ${resultLabel}` : resultLabel}</span>
          <ChevronRight size={16} style={{transform:expanded ? "rotate(90deg)" : "none",flexShrink:0}} color="#6A6A6A"/>
        </button>
        {expanded && (
          <div style={{margin:"0 0 10px 10px",padding:"8px 0 8px 10px",background:"#151515",borderRadius:"10px"}}>
            {entry.games.map((game,index) => renderGame(game,index,true))}
            <div style={{display:"flex",alignItems:"center",gap:10,minHeight:62,boxSizing:"border-box",padding:"0 8px",borderTop:"1px solid #242424",fontSize:12,fontWeight:800}}>
              <span style={{flex:1,minWidth:0}}>Net result</span>
              <span style={{display:"flex",alignItems:"center",justifyContent:"flex-end",flexShrink:0,minWidth:86,textAlign:"right",whiteSpace:"nowrap",color:resultColor}}>
                {entry.settled ? `${progressionOutcome} · ${resultLabel}` : "Not yet settled"}
              </span>
              <span aria-hidden="true" style={{width:16,flex:"0 0 16px"}} />
            </div>
          </div>
        )}
      </section>
    );
  });
}

// ─── Landing ────────────────────────────────────────────────────────────────
function LandingStep({ profile, requestedGameId, history, unfinishedGames, rawOpponents, activeDnoResumes, onStart, onResume, onResumeDno, onLinked, onWagersUpdated }) {
  const [exportingPractice, setExportingPractice] = useState(false);
  const [exportError, setExportError] = useState("");
  const exportPracticeHistory = async () => {
    if (!profile?.id || exportingPractice) return;
    setExportingPractice(true); setExportError("");
    try {
      const data = await db.getPracticeExportData(profile.id);
      const columns = ["Record Type","Progression ID","Practice Game ID","Opponent","Practice Type","Game Type","Scoring Method","Format","Set Outcome","My Score","Opponent Score","Game Wins","Game Losses","Wager Amount","DNO Wager","DNO Earned Before","DNO Earned After","DNO Outcome","Progression Result","My Winnings","Opponent Winnings","Played At","Completed At","Game Number","Game Winner","My Points","Opponent Points","Rack ID","Set Number","Rack Number","Rack Winner","Runout","Break and Run","Winning Ball Pocketed","Balls Pocketed","Shot ID","Shot Category","Shot Outcome","Shot Intent","Execution Type","Foul","Scratch","Carom","Pocketed Ball Number","Pocketed Ball Group","Winning Ball"];
      const rows = [columns];
      const base = game => ({progressionId:game.dno_progression_id??"",gameId:game.id??"",opponent:game.opponent_name??"",practiceType:game.practice_type??"",gameType:game.game_type??"",scoring:game.scoring_method??"",format:game.format??"",outcome:game.winner??"",myScore:game.my_score??"",opponentScore:game.opponent_score??"",gameWins:game.game_wins??"",gameLosses:game.game_losses??"",wager:game.bet_amount??"",dnoWager:game.dno_wager_amount??"",earnedBefore:game.dno_earned_before??"",earnedAfter:game.dno_earned_after??"",dnoOutcome:game.dno_match_outcome??"",progressionResult:game.dno_progression_result??"",myWinnings:game.my_winnings??"",opponentWinnings:game.opponent_winnings??"",played:game.played_at??"",completed:game.completed_at??""});
      const push=(type,v={})=>rows.push([type,v.progressionId,v.gameId,v.opponent,v.practiceType,v.gameType,v.scoring,v.format,v.outcome,v.myScore,v.opponentScore,v.gameWins,v.gameLosses,v.wager,v.dnoWager,v.earnedBefore,v.earnedAfter,v.dnoOutcome,v.progressionResult,v.myWinnings,v.opponentWinnings,v.played,v.completed,v.gameNumber,v.gameWinner,v.myPoints,v.opponentPoints,v.rackId,v.setNum,v.rackNumber,v.rackWinner,v.runout,v.breakAndRun,v.winningBallPocketed,v.ballsPocketed,v.shotId,v.shotCategory,v.shotOutcome,v.shotIntent,v.executionType,v.foul,v.scratch,v.carom,v.ballNumber,v.ballGroup,v.winningBall].map(value=>value??""));
      data.games.forEach(game=>push("Practice session",base(game)));
      data.results.forEach(result=>{const game=data.games.find(g=>g.id===result.practice_game_id)??{};push("Set/game result",{...base(game),gameNumber:result.game_number,gameWinner:result.winner,myPoints:result.my_points,opponentPoints:result.opponent_points});});
      const racksById=new Map(data.racks.map(r=>[r.id,r]));
      data.racks.forEach(r=>push("Track-a-Rack rack",{...base(data.games.find(g=>g.id===r.context_id)??{}),rackId:r.id,setNum:r.set_num,rackNumber:r.rack_number,rackWinner:r.winner_profile_id??r.winner_player_num,runout:r.runout,breakAndRun:r.break_and_run,winningBallPocketed:r.winning_ball_pocketed,ballsPocketed:r.balls_pocketed_total}));
      data.shots.forEach(s=>push("Track-a-Rack shot",{...base(data.games.find(g=>g.id===s.context_id)??{}),rackId:s.rack_id,setNum:s.set_num,shotId:s.id,shotCategory:s.category,shotOutcome:s.outcome,shotIntent:s.shot_intent,executionType:s.execution_type,foul:s.is_foul,scratch:s.is_scratch,carom:s.carom}));
      const shotsById=new Map(data.shots.map(s=>[s.id,s]));
      data.balls.forEach(ball=>{const shot=shotsById.get(ball.shot_event_id),rack=racksById.get(ball.rack_id);push("Track-a-Rack pocketed ball",{...base(data.games.find(g=>g.id===shot?.context_id)??{}),rackId:ball.rack_id,setNum:rack?.set_num,shotId:ball.shot_event_id,ballNumber:ball.ball_number,ballGroup:ball.ball_group,winningBall:ball.is_winning_ball});});
      const csv=rows.map(row=>row.map(value=>`"${String(value??"").replace(/"/g,'""')}"`).join(",")).join("\r\n");
      const blob=new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8;"});
      const url=URL.createObjectURL(blob),link=document.createElement("a");
      link.href=url;link.download=`practice-history-${new Date().toISOString().slice(0,10)}.csv`;
      document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    } catch(error) { setExportError(error?.message||"Could not export practice history."); }
    finally { setExportingPractice(false); }
  };
  // DNO unfinished matches are resumed from the single progression entry,
  // which opens the saved match automatically when one exists. Do not show
  // the same match again in the generic unfinished-practice card.
  const visibleUnfinishedGames = (unfinishedGames ?? []).filter(game => !game.dno_progression_id);
  const sessionsRef = useRef(null);
  const [filterOpponent, setFilterOpponent] = useState(null);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [selectedGameId, setSelectedGameId] = useState(null);
  const [expandedProgressionId, setExpandedProgressionId] = useState(null);
  const requestedGameOpenedRef = useRef(false);


  // Fold legacy manual opponent records into the linked account identity.
  // Prefer durable opponent/profile IDs; use a conservative name alias only
  // for older history rows that predate account linking.
  const normalizeOpponentName = (value) => String(value ?? "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
  const opponentNameAlias = (value) => {
    const parts = normalizeOpponentName(value).split(" ").filter(Boolean);
    return parts.length >= 2 ? `${parts[0][0]}:${parts[parts.length - 1]}` : "";
  };
  const linkedProfileByOpponentId = new Map(
    (rawOpponents ?? []).filter(o => o.linked_profile_id).map(o => [o.id, `profile:${o.linked_profile_id}`])
  );
  const linkedAccountNames = new Set(
    (rawOpponents ?? []).filter(o => o.linked_profile_id).map(o => normalizeOpponentName(o.display_name || o.name)).filter(Boolean)
  );
  const linkedAccountAliases = new Set(
    (rawOpponents ?? []).filter(o => o.linked_profile_id).map(o => opponentNameAlias(o.display_name || o.name)).filter(Boolean)
  );
  const linkedKeysByAlias = new Map();
  const ambiguousAliases = new Set();
  (history ?? []).filter(g => g.opponent_player_num).forEach(g => {
    const key = `p:${g.opponent_player_num}`;
    const alias = opponentNameAlias(g.opponent_name);
    if (!alias) return;
    const existing = linkedKeysByAlias.get(alias);
    if (existing && existing !== key) ambiguousAliases.add(alias);
    else linkedKeysByAlias.set(alias, key);
  });
  (rawOpponents ?? []).filter(o => o.linked_profile_id).forEach(o => {
    const alias = opponentNameAlias(o.display_name || o.name);
    const key = `profile:${o.linked_profile_id}`;
    if (!alias) return;
    const existing = linkedKeysByAlias.get(alias);
    if (existing && existing !== key && existing !== `p:${o.player_num}`) ambiguousAliases.add(alias);
    else if (!ambiguousAliases.has(alias)) linkedKeysByAlias.set(alias, key);
  });
  const opponentKey = (g) => {
    if (g.opponent_player_num) return `p:${g.opponent_player_num}`;
    const linkedProfileKey = linkedProfileByOpponentId.get(g.opponent_id);
    if (linkedProfileKey) return linkedProfileKey;
    const name = normalizeOpponentName(g.opponent_name);
    const alias = opponentNameAlias(g.opponent_name);
    return linkedKeysByAlias.get(name) || (!ambiguousAliases.has(alias) && linkedKeysByAlias.get(alias)) || `o:${g.opponent_id}`;
  };
  const allDnoShares = allocateDnoProgressionShares(history ?? []);
  const byOpponent = {};
  (history ?? []).filter(g => g.practice_type !== "skills_drills").forEach(g => {
    const key = opponentKey(g);
    if (!byOpponent[key]) byOpponent[key] = { key, name: g.opponent_name, wins: 0, losses: 0, gameWins: 0, gameLosses: 0, opponentId: g.opponent_id ?? null, playerNum: g.opponent_player_num ?? (key.startsWith("p:") ? key.slice(2) : null) };
    if (g.winner === "me") byOpponent[key].wins++; else if (g.winner === "opponent") byOpponent[key].losses++;
    byOpponent[key].gameWins += Number(g.game_wins ?? 0);
    byOpponent[key].gameLosses += Number(g.game_losses ?? 0);
    byOpponent[key].netWinnings = (byOpponent[key].netWinnings ?? 0)
      + (g.bet_mode === "double_or_nothing"
        ? Number(allDnoShares.get(g.id) ?? 0)
        : Number(g.my_winnings ?? 0) - Number(g.opponent_winnings ?? 0));
  });
  const opponents = Object.values(byOpponent).sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses));
  const filteredHistory = filterOpponent ? (history ?? []).filter(g => opponentKey(g) === filterOpponent) : (history ?? []);
  const dnoShares = allocateDnoProgressionShares(filteredHistory);
  const practiceNetWinnings = calculatePracticeNetWinnings(filteredHistory);
  const practiceRecords = calculatePracticeRecords(filteredHistory);
  const allHistoryEntries = groupPracticeHistoryEntries(filteredHistory, dnoShares);
  // Apply the display limit after grouping so DNO progressions are never split.
  // Show complete history in both filtered and unfiltered views; filtering must not be required to reveal older sessions.
  // Count each DNO progression as one history row, keeping every match in the group together.
  const visibleEntries = allHistoryEntries.slice(0, 10);
  useEffect(() => {
    if (requestedGameOpenedRef.current || !requestedGameId || !history) return;
    if (history.some(g => String(g.id) === String(requestedGameId))) {
      setShowAllSessions(true);
      setSelectedGameId(requestedGameId);
      requestedGameOpenedRef.current = true;
    }
  }, [requestedGameId, history]);
  const rawById = Object.fromEntries((rawOpponents ?? []).map(o => [o.id, o]));
  const activeDnoDetails = (activeDnoResumes ?? []).map(item => {
    const progression = item.progression;
    const progressionGames = (history ?? [])
      .filter(game => String(game.dno_progression_id) === String(progression?.id))
      .sort((a, b) => new Date(b.played_at ?? b.completed_at ?? b.created_at ?? 0).getTime() - new Date(a.played_at ?? a.completed_at ?? a.created_at ?? 0).getTime());
    const latestGame = (unfinishedGames ?? []).find(game => String(game.dno_progression_id) === String(progression?.id)) ?? progressionGames[0] ?? null;
    return { ...item, latestGame };
  });
  const openSessionCount = visibleUnfinishedGames.length + activeDnoDetails.length;
  const formatLastPlayed = (value) => value
    ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : null;
  const formatWager = (amount) => Number(amount) > 0 ? `Wager $${Number(amount).toFixed(2)}` : null;

  return (
    <>
      <PageHeader title="Practice" />
      <div className="tab-content practice-home-content">
        {openSessionCount > 0 && (
          <div className="card" style={{borderColor:"#1F6B4A",background:"#0F2D1F",marginBottom:14}}>
            <div className="card__title" style={{color:"#5FCF9E"}}>Practice Session{openSessionCount === 1 ? "" : "s"} in Progress</div>
            <div style={{fontSize:10.5,color:"#B7D2C6",marginTop:4}}>
              Your saved practice sessions are ready to resume.
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:10}}>
              {visibleUnfinishedGames.map(game => {
                const wager = game.bet_mode === "double_or_nothing"
                  ? null
                  : formatWager(game.bet_amount);
                const details = [
                  gameTypeLabel(game.game_type),
                  game.practice_type === "opponent" ? `${game.my_score ?? 0}–${game.opponent_score ?? 0}` : null,
                  wager,
                  formatLastPlayed(game.played_at ?? game.created_at),
                ].filter(Boolean).join(" · ");
                return (
                  <div key={game.id} className="readonly-bar" style={{display:"flex",flexDirection:"column",gap:7,background:"#1C1C1C",border:"1px solid #2E2E2E",borderRadius:10,padding:12}}>
                    <div style={{fontSize:12,fontWeight:800}}>
                      {game.practice_type === "skills_drills" ? "Skills & Drills" : `vs ${game.opponent_name || "Opponent"}`}
                    </div>
                    <div style={{fontSize:10.5,color:"#9FC4B4",display:"flex",flexWrap:"wrap",columnGap:6,rowGap:2}}>
                      {details}
                    </div>
                    <button type="button" className="btn-primary" onClick={() => onResume(game)}>Resume Practice</button>
                  </div>
                );
              })}
              {activeDnoDetails.map(item => {
                const progression = item.progression;
                const latestGame = item.latestGame;
                const earned = Number(progression?.current_earned ?? 0);
                const currentWager = nextDnoWagerAmount({
                  progressionAmount: earned,
                  startingAmount: progression?.starting_amount,
                });
                const details = [
                  latestGame ? gameTypeLabel(latestGame.game_type) : null,
                  latestGame ? `${latestGame.my_score ?? 0}–${latestGame.opponent_score ?? 0}` : null,
                  currentWager > 0 ? `Double or Nothing $${currentWager.toFixed(2)}` : null,
                  formatLastPlayed(latestGame?.played_at ?? latestGame?.completed_at ?? latestGame?.created_at ?? progression?.created_at),
                ].filter(Boolean).join(" · ");
                return (
                  <div key={progression.id} className="readonly-bar" style={{display:"flex",flexDirection:"column",gap:7,background:"#1C1C1C",border:"1px solid #2E2E2E",borderRadius:10,padding:12}}>
                    <div style={{fontSize:12,fontWeight:800}}>vs {item.opponentName || progression?.opponent_name || "Opponent"}</div>
                    <div style={{fontSize:10.5,color:"#9FC4B4",display:"flex",flexWrap:"wrap",columnGap:6,rowGap:2}}>{details}</div>
                    <button type="button" className="btn-primary" onClick={() => onResumeDno(item)}>Resume Practice</button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:18}}>
          <button type="button" onClick={onStart} className="office-list-item">
            <Plus size={16} /><span>New Practice Session</span>
            <ChevronRight size={14} style={{marginLeft:"auto"}} color="#6A6A6A" />
          </button>
          <button type="button" onClick={() => { setSelectedGameId(null); setExpandedProgressionId(null); setShowAllSessions(true); }} className="office-list-item" aria-controls="practice-sessions">
            <Trophy size={16} /><span>My Practice Sessions</span>
            <ChevronRight size={14} style={{marginLeft:"auto"}} color="#6A6A6A" />
          </button>
        </div>
        {opponents.length > 0 && (
          <div className="card" style={{marginBottom:14}}>
            <div className="card__title">Your Opponents</div>
            <div style={{display:"flex",flexDirection:"column",gap:6,marginTop:6}}>
              {opponents.map(o => {
                const isManual = o.key.startsWith("o:");
                const linked = isManual ? rawById[o.opponentId]?.linked_profile_id : null;
                return (
                  <div key={o.key}>
                    <div className="list-row" style={{cursor:"pointer"}}
                      onClick={() => setFilterOpponent(filterOpponent === o.key ? null : o.key)}>
                      <div className="list-row__body">
                        <div style={{flex:1}}>
                          <div className="list-row__name">{o.name}</div>
                          <div className="list-row__sub">
                            Sets {o.wins}W – {o.losses}L · Games {o.gameWins}W – {o.gameLosses}L · <span style={{color:Number(o.netWinnings ?? 0) > 0 ? "#5FCF9E" : Number(o.netWinnings ?? 0) < 0 ? "#F87171" : "#8A8A8A",fontWeight:700}}>{formatNetWinnings(o.netWinnings)}</span>
                
                          </div>
                        </div>
                        {filterOpponent === o.key ? <span style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:10,fontWeight:800,color:"#5FCF9E",whiteSpace:"nowrap"}}><Check size={14}/>Selected</span> : <ChevronRight size={14} color="#6A6A6A" />}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="card" style={{marginBottom:14}}>
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,1.35fr) repeat(2,minmax(0,1fr))",gap:8,alignItems:"center"}}>
            <div style={{textAlign:"center",minWidth:0}}>
              <div style={{fontSize:10,fontWeight:700,lineHeight:1.2,color:"#8A8A8A",minHeight:24,display:"flex",alignItems:"center",justifyContent:"center"}}>Net Practice Winnings</div>
              <div style={{fontSize:15,fontWeight:800,lineHeight:"20px",color:practiceNetWinnings > 0 ? "#5FCF9E" : practiceNetWinnings < 0 ? "#F87171" : "#8A8A8A",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"}}>{practiceNetWinnings > 0 ? "+" : practiceNetWinnings < 0 ? "−" : ""}${Math.abs(practiceNetWinnings).toFixed(2)}</div>
            </div>
            <div style={{textAlign:"center",minWidth:0}}>
              <div style={{fontSize:10,fontWeight:700,lineHeight:1.2,color:"#8A8A8A",minHeight:24,display:"flex",alignItems:"center",justifyContent:"center"}}>Match Record</div>
              <div style={{fontSize:15,fontWeight:800,lineHeight:"20px",color:practiceRecords.matchWins > practiceRecords.matchLosses ? "#5FCF9E" : practiceRecords.matchWins < practiceRecords.matchLosses ? "#F87171" : "#8A8A8A",fontVariantNumeric:"tabular-nums"}}>{practiceRecords.matchWins}–{practiceRecords.matchLosses}</div>
            </div>
            <div style={{textAlign:"center",minWidth:0}}>
              <div style={{fontSize:10,fontWeight:700,lineHeight:1.2,color:"#8A8A8A",minHeight:24,display:"flex",alignItems:"center",justifyContent:"center"}}>Game Record</div>
              <div style={{fontSize:15,fontWeight:800,lineHeight:"20px",color:practiceRecords.gameWins > practiceRecords.gameLosses ? "#5FCF9E" : practiceRecords.gameWins < practiceRecords.gameLosses ? "#F87171" : "#8A8A8A",fontVariantNumeric:"tabular-nums"}}>{practiceRecords.gameWins}–{practiceRecords.gameLosses}</div>
            </div>
          </div>
        </div>

        <div className="card" id="practice-sessions" ref={sessionsRef} style={{ scrollMarginTop: 16 }}>
          <div className="card__title">{filterOpponent ? "Games vs This Opponent" : "My Practice Sessions"}</div>
          <div style={{fontSize:10.5,color:"#777",marginBottom:8}}>Select any session to view its saved game results and Track a Rack history. For Double or Nothing (DNO) sessions, financial amounts reflect the outcome of the DNO progression, not cumulative individual match winnings.</div>
          {history === undefined && <Loader />}
          {history && visibleEntries.length === 0 && <div className="dash-empty">No practice games yet.</div>}
          {history && <PracticeHistoryEntries entries={visibleEntries} expandedProgressionId={expandedProgressionId}
            setExpandedProgressionId={setExpandedProgressionId} selectedGameId={selectedGameId}
            setSelectedGameId={setSelectedGameId} profile={profile} onWagersUpdated={onWagersUpdated} />}
          {filterOpponent && <div style={{display:"flex",gap:12,marginTop:8,flexWrap:"wrap"}}><button className="link-btn" onClick={() => { setSelectedGameId(null); setExpandedProgressionId(null); setShowAllSessions(true); }}>Show All</button><button className="link-btn" onClick={() => { setFilterOpponent(null); setSelectedGameId(null); setExpandedProgressionId(null); }}>Clear Filter</button></div>}
        </div>
      </div>
      {showAllSessions && (
        <div role="dialog" aria-modal="true" aria-label="My Practice Sessions"
          style={{position:"fixed",inset:0,zIndex:2000,background:"#0B0B0B",overflowY:"auto",paddingBottom:"calc(24px + env(safe-area-inset-bottom))"}}>
          <div style={{position:"sticky",top:0,zIndex:2,background:"#101010",borderBottom:"1px solid #292929",padding:"max(12px, env(safe-area-inset-top)) 16px 10px",display:"flex",alignItems:"center",gap:12}}>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:18,fontWeight:800,letterSpacing:"-0.02em",color:"#F5F5F5"}}>My Practice Sessions</div>
              <div style={{fontSize:11,color:"#929292",marginTop:3}}>{history === undefined ? "Loading your history…" : `${history.length} saved ${history.length === 1 ? "session" : "sessions"}`}</div>
            </div>
            <button type="button" className="btn-icon" onClick={exportPracticeHistory} disabled={exportingPractice || !history?.length} aria-label="Export practice data as an Excel-compatible CSV" title="Export practice data as an Excel-compatible CSV" style={{width:40,height:40,display:"flex",alignItems:"center",justifyContent:"center",opacity:exportingPractice ? 0.5 : 1}}><FileSpreadsheet size={18}/></button>
            <button type="button" className="btn-icon" aria-label="Close practice session history" onClick={() => { setShowAllSessions(false); setSelectedGameId(null); }} style={{width:40,height:40,display:"flex",alignItems:"center",justifyContent:"center"}}><X size={19}/></button>
          </div>
          <div style={{maxWidth:760,margin:"0 auto",padding:"12px 16px 24px"}}>
            <div style={{fontSize:10.5,lineHeight:1.45,color:"#A0A0A0",marginBottom:12,padding:"9px 11px",background:"#141414",border:"1px solid #292929",borderRadius:10}}>Open a session to view its results and Track a Rack history. Double or Nothing amounts show the overall progression result.</div>
            {opponents.length > 0 && (
              <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12}}>
                <label htmlFor="practice-history-opponent-filter" style={{fontSize:11,fontWeight:800,color:"#A3A3A3",whiteSpace:"nowrap"}}>OPPONENT</label>
                <select id="practice-history-opponent-filter" className="input practice-select-control" value={filterOpponent ?? ""}
                  style={{flex:1,minWidth:0,minHeight:42,borderRadius:10,background:"#151515",border:"1px solid #333",fontSize:13}}
                  onChange={event => { setFilterOpponent(event.target.value || null); setSelectedGameId(null); setExpandedProgressionId(null); }}>
                  <option value="">All Opponents</option>
                  {opponents.map(opponent => <option key={opponent.key} value={opponent.key}>{opponent.name}</option>)}
                </select>
                {filterOpponent && <button type="button" className="link-btn" style={{marginTop:6}} onClick={() => { setFilterOpponent(null); setSelectedGameId(null); setExpandedProgressionId(null); }}>Clear opponent filter</button>}
              </div>
            )}
            {history === undefined && <Loader />}
            {history && allHistoryEntries.length === 0 && <div className="card" style={{textAlign:"center",padding:"28px 18px",borderRadius:14,background:"#141414",borderColor:"#292929"}}>
              <div style={{fontSize:14,fontWeight:700,marginBottom:6}}>{filterOpponent ? "No practice sessions with this opponent" : "No practice sessions yet"}</div>
              <div style={{fontSize:11,color:"#929292",lineHeight:1.5}}>Completed practice sessions will appear here. Start a new practice session whenever you're ready.</div>
            </div>}
            {history && allHistoryEntries.length > 0 && <div style={{border:"1px solid #292929",borderRadius:14,background:"#121212",overflow:"hidden",padding:"0 10px"}}>
              <PracticeHistoryEntries entries={allHistoryEntries} expandedProgressionId={expandedProgressionId}
                setExpandedProgressionId={setExpandedProgressionId} selectedGameId={selectedGameId}
                setSelectedGameId={setSelectedGameId} profile={profile} onWagersUpdated={onWagersUpdated} />
            </div>}
          </div>
        </div>
      )}
    </>
  );
}
// ─── Step 1: practice type ─────────────────────────────────────────────────
function PracticeTypeStep({ session, setSession, onNext, onBack, onCancel }) {
  return (
    <>
      <PageHeader title="Practice" hideBack />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Practice Type</div>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
            {PRACTICE_TYPES.map(type => (
              <button key={type.key} className="practice-control-button seg-btn practice-choice-btn"
                style={{textAlign:"center",justifyContent:"center"}}
                onClick={() => {
                  setSession(s => ({ ...s, practiceType: type.key, scoringMethod: type.key === "skills_drills" ? null : s.scoringMethod }));
                  onNext(type.key);
                }}>
                <div className="practice-choice-btn__label" style={{textAlign:"center"}}>
                  {type.key === "skills_drills" ? "Practice Solo / Drills" : "Practice vs Opponent"}
                </div>
              </button>
            ))}
          </div>
        </div>
        <div style={{display:"flex",gap:8}}>
          <button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button>
          <button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </>
  );
}

function OpponentStep({ profile, session, setSession, history, unfinishedGames, activeDnoResumes, onNext, onBack, onCancel, embedded = false }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [myOpponents, setMyOpponents] = useState([]);
  const [showAddPlayer, setShowAddPlayer] = useState(false);
  const [manualFirstName, setManualFirstName] = useState("");
  const [manualLastName, setManualLastName] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingOpponentId, setEditingOpponentId] = useState(null);
  const [editFirstName, setEditFirstName] = useState("");
  const [editLastName, setEditLastName] = useState("");
  const [editMessage, setEditMessage] = useState("");
  const [removeMessage, setRemoveMessage] = useState("");
  const [createMessage, setCreateMessage] = useState("");
  const previousOpponents = buildPracticeOpponentShortcuts(history, myOpponents, profile);

  useEffect(() => {
    if (!profile?.id) { setMyOpponents([]); return; }
    let cancelled = false;
    const loadOpponents = async () => {
      try {
        const existing = await db.listMyPracticeOpponents(profile.id);
        const connected = await db.listMyConnectedAccounts();
        const connectedRows = await Promise.all((connected ?? []).map(account =>
          db.getOrCreateConnectedPracticeOpponent(account.profile_id).catch(() => null)
        ));
        const byId = new Map((existing ?? []).map(row => [String(row.id), row]));
        (connectedRows ?? []).filter(Boolean).forEach(row => byId.set(String(row.id), row));
        if (!cancelled) setMyOpponents([...byId.values()]);
      } catch {
        if (!cancelled) setMyOpponents(current => current ?? []);
      }
    };
    void loadOpponents();
    return () => { cancelled = true; };
  }, [profile?.id]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (query.trim().length >= 2) {
        db.searchPlayers(query).then(setResults).catch(() => setResults([]));
      } else {
        setResults([]);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const normalizeName = (value) => String(value ?? "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
  const nameParts = (name) => {
    const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
    return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
  };
  const matchesQuery = (name) => !query.trim() || normalizeName(name).includes(normalizeName(query));
  const comparePeople = (a, b) => {
    const ap = nameParts(a.name), bp = nameParts(b.name);
    return ap.first.localeCompare(bp.first, undefined, { sensitivity: "base" }) ||
      ap.last.localeCompare(bp.last, undefined, { sensitivity: "base" }) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  };

  // Never offer the signed-in player as their own opponent.
  const ownPlayerNum = String(profile?.player_num ?? "").trim();
  const ownName = normalizeName([profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || profile?.username);
  // Combine duplicate display names so a person who exists as both a league
  // player and a legacy/manual practice opponent appears once with both sources.
  const grouped = new Map();
  for (const p of results) {
    if ((ownPlayerNum && String(p.num ?? "").trim() === ownPlayerNum) ||
        (ownName && normalizeName(p.name) === ownName)) continue;
    const key = normalizeName(p.name);
    if (!key) continue;
    const existing = grouped.get(key);
    grouped.set(key, existing
      ? { ...existing, leaguePlayer: existing.leaguePlayer ?? p }
      : { key, name: p.name, leaguePlayer: p, practiceOpponent: null });
  }
  for (const o of previousOpponents) {
    if (o.linked_profile_id && String(o.linked_profile_id) === String(profile?.id)) continue;
    if (ownPlayerNum && String(o.num ?? "").trim() === ownPlayerNum) continue;
    if (ownName && normalizeName(o.name) === ownName) continue;
    if (!matchesQuery(o.name)) continue;
    const key = normalizeName(o.name);
    const existing = grouped.get(key);
    grouped.set(key, existing
      ? { ...existing, practiceOpponent: existing.practiceOpponent ?? o }
      : { key, name: o.name, leaguePlayer: null, practiceOpponent: o });
  }
  const people = [...grouped.values()]
    .map(person => ({
      ...person,
      // A person can exist in both sources (for example, a legacy manual
      // opponent was later linked to a league account). Prefer the league
      // identity's aggregate so the same practice history is never counted twice.
      net: person.leaguePlayer
        ? practiceOpponentNet(history, { type: "player", num: person.leaguePlayer.num, id: person.practiceOpponent?.id, linked_profile_id: person.practiceOpponent?.linked_profile_id })
        : practiceOpponentNet(history, person.practiceOpponent),
    }))
    .sort(comparePeople);

  const isSelectedPerson = (person) => {
    if (person.leaguePlayer) {
      const selectedPlayerNum = String(session.opponentPlayerNum ?? "").trim();
      const personPlayerNum = String(person.leaguePlayer.num ?? "").trim();
      return session.opponentType === "player" && !!selectedPlayerNum && !!personPlayerNum && selectedPlayerNum === personPlayerNum;
    }
    if (person.practiceOpponent) {
      const selectedOpponentId = String(session.opponentId ?? "").trim();
      const personOpponentId = String(person.practiceOpponent.id ?? "").trim();
      return session.opponentType === "manual" && !!selectedOpponentId && !!personOpponentId && selectedOpponentId === personOpponentId;
    }
    return false;
  };
  const getOpenMatchForPerson = (person) => (unfinishedGames ?? []).find(game => {
    const gamePlayerNum = String(game.opponent_player_num ?? "").trim();
    const personPlayerNum = String(person.leaguePlayer?.num ?? "").trim();
    const gameOpponentId = String(game.opponent_id ?? "").trim();
    const personOpponentId = String(person.practiceOpponent?.id ?? "").trim();
    const linkedProfileId = String(person.practiceOpponent?.linked_profile_id ?? "").trim();
    const gameOpponentProfileId = String(game.opponent_profile_id ?? "").trim();
    const gameOpponentName = normalizeName(game.opponent_name);
    const personName = normalizeName(person.name);
    if (linkedProfileId && gameOpponentProfileId && linkedProfileId === gameOpponentProfileId) return true;
    if (person.leaguePlayer && gamePlayerNum && personPlayerNum && gamePlayerNum === personPlayerNum) return true;
    if (person.practiceOpponent && gameOpponentId && personOpponentId && gameOpponentId === personOpponentId) return true;
    // Older/shared rows may not carry a canonical opponent ID. The participant
    // list still supplies the viewer-relative opponent name; use it as a
    // compatibility fallback so an active match cannot be started twice.
    if (gameOpponentName && personName && gameOpponentName === personName) return true;
    return false;
  });

  // An active DNO progression can outlive its latest individual match row.
  const getActiveDnoForPerson = (person) => (activeDnoResumes ?? []).find(item => {
    const progression = item.progression ?? item;
    const progressionPlayerNum = String(item.opponentPlayerNum ?? progression.opponent_player_num ?? "").trim();
    const personPlayerNum = String(person.leaguePlayer?.num ?? "").trim();
    const progressionOpponentId = String(progression.opponent_id ?? "").trim();
    const personOpponentId = String(person.practiceOpponent?.id ?? "").trim();
    if (person.leaguePlayer && progressionPlayerNum && personPlayerNum && progressionPlayerNum === personPlayerNum) return true;
    if (person.practiceOpponent && progressionOpponentId && personOpponentId && progressionOpponentId === personOpponentId) return true;
    return false;
  });

  // Do not allow a second match to be started during the initial async
  // load, before the authoritative participant/match list is available.
  const activeMatchDataLoading = unfinishedGames == null || activeDnoResumes == null;
  const hasActiveMatchForPerson = (person) => !!getOpenMatchForPerson(person) || !!getActiveDnoForPerson(person);
  const isUnavailablePerson = (person) => activeMatchDataLoading || hasActiveMatchForPerson(person);
  const selectedPerson = people.find(isSelectedPerson) ?? null;
  const selectedPersonUnavailable = !!selectedPerson && isUnavailablePerson(selectedPerson);


  const clearSelectedPerson = () => {
    setSession(s => ({
      ...s,
      opponentType: null,
      opponentPlayerNum: null,
      opponentId: null,
      opponentName: "",
      opponentRating: null,
      opponentLinkedProfileId: null,
      opponentPlayerAccountLinked: false,
      opponentPlayerInviteCode: "",
      opponentClaimCode: "",
    }));
    setQuery("");
    setResults([]);
    setCreateMessage("");
  };

  // If a selected opponent is found to have an active match once the
  // authoritative lists load, clear the selection as well as disabling the row.
  useEffect(() => {
    if (activeMatchDataLoading || !selectedPerson || !hasActiveMatchForPerson(selectedPerson)) return;
    clearSelectedPerson();
  }, [activeMatchDataLoading, unfinishedGames, activeDnoResumes, session.opponentType, session.opponentPlayerNum, session.opponentId]);

  const pickPerson = (person) => {
    if (isSelectedPerson(person)) {
      clearSelectedPerson();
      return;
    }
    const openMatch = getOpenMatchForPerson(person);
    const activeDno = getActiveDnoForPerson(person);
    if (openMatch || activeDno) {
      setCreateMessage(`You already have an open Practice match against ${person.name}. Resume that match before starting another one against this opponent.`);
      return;
    }

    setCreateMessage("");
    if (person.leaguePlayer) {
      const p = person.leaguePlayer;
      setSession(s => ({
        ...s,
        opponentType: "player",
        opponentPlayerNum: p.num,
        opponentId: null,
        opponentName: p.name,
        opponentRating: p.rating,
        // If this league player already has a linked Practice identity, carry
        // that link into setup so we don't offer a redundant IBA invite.
        opponentLinkedProfileId: person.practiceOpponent?.linked_profile_id ?? null,
        opponentPlayerAccountLinked: false,
                opponentPlayerInviteCode: "",
      }));
    } else if (person.practiceOpponent) {
      const o = person.practiceOpponent;
      setSession(s => ({
        ...s,
        opponentType: "manual",
        opponentPlayerNum: null,
        opponentId: o.id,
        opponentName: o.display_name || o.name,
        opponentRating: null,
        opponentLinkedProfileId: o.linked_profile_id ?? null,
        opponentClaimCode: "",
      }));
    }
    setQuery("");
    setResults([]);
    onNext();
  };

  const beginEditOpponent = (opponent) => {
    const parts = nameParts(opponent.display_name || opponent.name);
    setEditFirstName(parts.first);
    setEditLastName(parts.last);
    setEditMessage("");
    setEditingOpponentId(opponent.id);
  };

  const removeOpponent = async (opponent) => {
    if (!opponent?.id || opponent.linked_profile_id) return;
    const confirmed = await showConfirm(
      `Remove ${opponent.display_name || opponent.name} from your Practice opponents? This can only be done because they have no Practice match history.`,
      { title: "Remove Practice Opponent", confirmLabel: "Remove", destructive: true }
    );
    if (!confirmed) return;
    setSaving(true);
    setEditMessage("");
    setRemoveMessage("");
    try {
      const result = await db.removeMyPracticeOpponent(opponent.id);
      if (!result.ok) {
        if (result.reason === "HAS_HISTORY") setRemoveMessage("This opponent has Practice history and cannot be removed.");
        else if (result.reason === "NOT_FOUND_OR_LINKED") setRemoveMessage("This opponent can no longer be removed.");
        else setRemoveMessage("The opponent was not deleted. The database removal function may not be installed yet. Please try again after the Practice opponent SQL is applied.");
        return;
      }
      setMyOpponents(current => current.filter(item => String(item.id) !== String(opponent.id)));
      setRemoveMessage("");
      setEditingOpponentId(current => String(current) === String(opponent.id) ? null : current);
    } catch (error) {
      setRemoveMessage(error?.message || "The opponent was not deleted. Please try again.");
    } finally {
      setSaving(false);
    }
  };
  const saveEditedOpponent = async () => {
    if (!editFirstName.trim() || !editLastName.trim()) {
      setEditMessage("Enter both a first and last name.");
      return;
    }
    setSaving(true);
    const updated = await db.updatePracticeOpponentName(editingOpponentId, editFirstName, editLastName);
    setSaving(false);
    if (!updated) {
      setEditMessage("Couldn't update that opponent name. Please try again.");
      return;
    }
    const refreshed = await db.listMyPracticeOpponents(profile.id);
    setMyOpponents(refreshed);
    setEditingOpponentId(null);
    setEditMessage("");
  };

  const createManual = async () => {
    const first = manualFirstName.trim();
    const last = manualLastName.trim();
    if (!first || !last) {
      setCreateMessage("Enter both a first and last name.");
      return;
    }

    // Do not create a practice-only identity when the same person already
    // exists in the league roster. This is a guard in addition to the search UI.
    const exactLeagueMatches = await db.searchPlayers(`${first} ${last}`);
    const exactLeague = (exactLeagueMatches ?? []).find(p => normalizeName(p.name) === normalizeName(`${first} ${last}`));
    if (exactLeague) {
      setQuery(exactLeague.name);
      setCreateMessage("That person is already a league player. Select them from the list above instead.");
      setShowAddPlayer(false);
      return;
    }

    setSaving(true);
    setCreateMessage("");
    const o = await db.findOrCreatePracticeOpponent(profile.id, first, last);
    setSaving(false);
    if (!o) {
      setCreateMessage("The new practice opponent could not be saved. Please try again.");
      return;
    }
    setMyOpponents(current => {
      const exists = current.some(item => String(item.id) === String(o.id));
      return exists ? current : [o, ...current];
    });
    setSession(s => ({
      ...s,
      opponentType: "manual",
      opponentPlayerNum: null,
      opponentId: o.id,
      opponentName: o.name,
      opponentRating: null,
      opponentLinkedProfileId: null,
      opponentClaimCode: "",
    }));
    onNext();
  };

  const editTarget = previousOpponents.find(o => String(o.id) === String(editingOpponentId));

  return (
    <>
      {!embedded && <PageHeader title="Practice" onBack={onBack} />}
      <div className={embedded ? "" : "tab-content"}>
        <div className={embedded ? "practice-setup-subsection" : "card"} style={embedded ? {marginTop:12,paddingTop:12,borderTop:"1px solid #292929"} : undefined}>
          <div className="form-label" style={{marginBottom:12}}>Who are you playing against?</div>
          
          <div className="field" style={{marginTop:0,marginBottom:8}}>
            <input
              className="input"
              style={{borderRadius:999,paddingLeft:12}}
              value={query}
              onChange={e => { setQuery(e.target.value); setCreateMessage(""); }}
              placeholder="Start typing a name…"
            />
          </div>

          {!activeMatchDataLoading && !selectedPersonUnavailable && (session.opponentType === "player" || session.opponentType === "manual") && session.opponentName && (
            <div role="status" aria-live="polite" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,margin:"8px 0 10px",padding:"10px 12px",border:"1px solid #286348",borderRadius:9,background:"#10251B"}}>
              <div style={{minWidth:0}}>
                <div style={{fontSize:9.5,fontWeight:800,letterSpacing:".06em",textTransform:"uppercase",color:"#8FC9AA",marginBottom:3}}>Selected Opponent</div>
                <div style={{fontSize:13,fontWeight:700,color:"#F2F2F2",overflowWrap:"anywhere"}}>{session.opponentName}</div>
              </div>
              <button type="button" className="btn-icon" aria-label="Deselect opponent"
                onClick={clearSelectedPerson} style={{flexShrink:0}}>
                <X size={15}/>
              </button>
            </div>
          )}

          {people.length > 0 && (
            <div className="list practice-opponent-list" style={{marginBottom:0}}>
              {people.map(person => (
                <div key={person.key} className="list-row practice-opponent-row" role="button" tabIndex={isUnavailablePerson(person) ? -1 : 0} aria-pressed={isSelectedPerson(person)} aria-disabled={isUnavailablePerson(person)} title={activeMatchDataLoading ? "Checking your active Practice matches…" : hasActiveMatchForPerson(person) ? "You already have an active Practice match against this opponent. Resume it before starting another." : undefined} style={{cursor:isUnavailablePerson(person)?"not-allowed":"pointer",opacity:isUnavailablePerson(person)?0.48:1,background:isSelectedPerson(person)?"#14251C":undefined,borderLeft:isSelectedPerson(person)?"3px solid #5FCF9E":undefined}} onClick={() => { if (!isUnavailablePerson(person)) pickPerson(person); }} onKeyDown={event => { if (!isUnavailablePerson(person) && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); pickPerson(person); } }}>
                  <div className="list-row__body">
                    <div className="list-row__name" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                      <span>{person.name}</span>
                      {hasActiveMatchForPerson(person)
                        ? <span style={{fontSize:10,fontWeight:800,letterSpacing:".03em",color:"#F0C674",background:"#332B19",border:"1px solid #6B5428",borderRadius:999,padding:"2px 7px",whiteSpace:"nowrap"}}>Active Match</span>
                        : activeMatchDataLoading
                          ? <span style={{fontSize:10,fontWeight:700,color:"#A0A0A0",whiteSpace:"nowrap"}}>Checking matches…</span>
                          : null}
                    </div>
                    <div className="list-row__sub">
                      <span style={{color:Number(person.net) > 0 ? "#5FCF9E" : Number(person.net) < 0 ? "#F87171" : "#8A8A8A",fontWeight:700}}>
                        {formatNetWinnings(person.net)}
                      </span>
                    </div>
                  </div>
                  {person.practiceOpponent?.type === "manual" && !person.practiceOpponent.linked_profile_id && (
                    <>
                      <button
                        type="button"
                        className="btn-icon"
                        aria-label={`Edit ${person.name}`}
                        onClick={event => { event.stopPropagation(); beginEditOpponent(person.practiceOpponent); }}
                      >
                        <Pencil size={12}/>
                      </button>
                      {!history.some(game => String(game?.opponent_id ?? "") === String(person.practiceOpponent.id)) &&
                        !history.some(game => String(game?.opponent_player_num ?? "") === String(person.practiceOpponent.num ?? "")) && (
                        <button
                          type="button"
                          className="btn-icon"
                          aria-label={`Remove ${person.name}`}
                          onClick={event => { event.stopPropagation(); void removeOpponent(person.practiceOpponent); }}
                          disabled={saving}
                        >
                          <X size={12}/>
                        </button>
                      )}
                    </>
                  )}                  <ChevronRight size={14} color="#6A6A6A" />
                </div>
              ))}
            </div>
          )}

          {removeMessage && (
            <div className="error-msg" role="alert" style={{marginTop:8}}>{removeMessage}</div>
          )}
          {createMessage && (
            <div className="error-msg" role="alert" style={{marginTop:8}}>{createMessage}</div>
          )}

          {query.trim().length >= 2 && people.length === 0 && (
            <div className="dash-empty" style={{margin:"8px 0 12px"}}>
              No existing person matches that search.
            </div>
          )}

          {editingOpponentId && editTarget && (
            <div role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !saving) setEditingOpponentId(null); }}
              style={{position:"fixed",inset:0,zIndex:1200,display:"flex",alignItems:"center",justifyContent:"center",padding:20,background:"rgba(0,0,0,.72)"}}>
              <div role="dialog" aria-modal="true" aria-labelledby="practice-opponent-edit-title"
                style={{width:"100%",maxWidth:420,padding:18,border:"1px solid #3B5146",borderRadius:14,background:"#171A18",boxShadow:"0 18px 60px rgba(0,0,0,.55)"}}>
                <div id="practice-opponent-edit-title" className="form-label">Edit practice opponent</div>
                <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:8,marginTop:10}}>
                  <input className="input" value={editFirstName} onChange={e=>setEditFirstName(e.target.value)} placeholder="First name"/>
                  <input className="input" value={editLastName} onChange={e=>setEditLastName(e.target.value)} placeholder="Last name"/>
                </div>
                {editMessage && <div className="error-msg" style={{marginTop:8}}>{editMessage}</div>}
                <div style={{display:"flex",gap:8,marginTop:12}}>
                  <button type="button" className="btn-primary" style={{flex:"1 1 0",minWidth:0}} onClick={saveEditedOpponent} disabled={saving || !editFirstName.trim() || !editLastName.trim()}>
                    {saving ? "Saving…" : "Save"}
                  </button>
                  <button type="button" className="btn-secondary" style={{flex:"1 1 0",minWidth:0}} onClick={() => setEditingOpponentId(null)} disabled={saving}>Cancel</button>
                </div>
              </div>
            </div>
          )}

          <div className="practice-opponent-add-trigger" style={{borderTop:"1px solid #292929"}}>
            <button
              type="button"
              className="btn-secondary"
              style={{width:"100%"}}
              onClick={() => { setShowAddPlayer(current => !current); setCreateMessage(""); }}
            >
              {showAddPlayer ? "Cancel Add New Player" : "+ Add New Player"}
            </button>
            {showAddPlayer && (
              <div className="practice-opponent-add">
                <div className="form-label">Add a new practice opponent</div>
                <div style={{fontSize:10.5,color:"#929292",lineHeight:1.45,marginTop:4}}>
                  Use this only when the person isn't already listed above.
                </div>
                <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:6,marginTop:8}}>
                  <input className="input" value={manualFirstName} onChange={e=>setManualFirstName(e.target.value)} placeholder="First name"/>
                  <input className="input" value={manualLastName} onChange={e=>setManualLastName(e.target.value)} placeholder="Last name"/>
                </div>
                {createMessage && <div className="error-msg" style={{marginTop:6}}>{createMessage}</div>}
                <button type="button" className="btn-primary" style={{width:"100%",marginTop:8}} onClick={createManual} disabled={saving || !manualFirstName.trim() || !manualLastName.trim()}>
                  {saving ? "Saving…" : "Add Player"}
                </button>
              </div>
            )}
          </div>
        </div>

        {!embedded && <button className="btn-secondary" onClick={onCancel}>Cancel</button>}
      </div>
    </>
  );
}

// ─── Combined practice setup ────────────────────────────────────────────────
function PracticeSetupStep({ profile, session, history, unfinishedGames, activeDnoResumes, setSession, onStart, onBack, onCancel }) {
  const [gameType, setGameType] = useState(session.gameType ?? "");
  const [tableSize, setTableSize] = useState(session.tableSizeFeet ?? "");
  const [scoringMethod, setScoringMethod] = useState(session.scoringMethod ?? "race_to_points");
  const [x, setX] = useState(session.x ?? 5);
  const [myRating, setMyRating] = useState(session.myRating ?? "");
  const [oppRating, setOppRating] = useState(session.opponentRating ?? "");
  const [betMode, setBetMode] = useState(session.betMode ?? "double_or_nothing");
  const [betAmount, setBetAmount] = useState(session.betAmount ?? "");
  const startPracticeButtonRef = useRef(null);
  const scrollStartPracticeIntoView = () => {
    const scrollButtonAboveKeyboard = () => {
      const button = startPracticeButtonRef.current;
      if (!button) return;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      // Leave room for the fixed bottom tab bar and a little breathing space above it.
      const visibleBottom = viewportHeight - 115;
      const buttonBottom = button.getBoundingClientRect().bottom;
      if (buttonBottom > visibleBottom) {
        window.scrollBy({ top: buttonBottom - visibleBottom, behavior: "smooth" });
      }
    };

    // iOS Safari finishes resizing its visual viewport after the input receives focus.
    // Recheck after the keyboard animation so the button is moved above the keyboard,
    // even when it is technically still inside the larger layout viewport.
    [350, 650, 950].forEach(delay => window.setTimeout(scrollButtonAboveKeyboard, delay));
  };
  const [activeDnoProgression, setActiveDnoProgression] = useState(null);
  const [loadingDnoProgression, setLoadingDnoProgression] = useState(false);
  const [loadingMyRating, setLoadingMyRating] = useState(session.format === "match");
  const [err, setErr] = useState("");
  const [startingPractice, setStartingPractice] = useState(false);
  useEffect(() => {
    if (session.practiceType !== "opponent" || betMode !== "double_or_nothing"
        || (session.opponentType !== "manual" && !session.opponentPlayerNum)
        || (session.opponentType === "manual" && !session.opponentId)) {
      setActiveDnoProgression(null);
      setLoadingDnoProgression(false);
      return;
    }
    let cancelled = false;
    setLoadingDnoProgression(true);
    db.getActiveDnoProgression({
      profileId: profile?.id,
      profilePlayerNum: profile?.player_num ?? null,
      opponentPlayerNum: session.opponentType === "player" ? session.opponentPlayerNum : null,
      opponentId: session.opponentType === "manual" ? session.opponentId : null,
    }).then(value => {
      if (!cancelled) setActiveDnoProgression(value);
    }).catch(() => {
      if (!cancelled) setActiveDnoProgression(null);
    }).finally(() => {
      if (!cancelled) setLoadingDnoProgression(false);
    });
    return () => { cancelled = true; };
  }, [profile?.id, session.practiceType, session.opponentType, session.opponentPlayerNum, session.opponentId, betMode]);

  const effectiveDnoAmount = scoringMethod !== "single_game" && betMode === "double_or_nothing"
    ? (Number(activeDnoProgression?.current_earned ?? 0) > 0
      ? Number(activeDnoProgression.current_earned)
      : Number(betAmount || 0))
    : Number(betAmount || 0);
  useEffect(() => {
    if (betMode !== "double_or_nothing" || !activeDnoProgression || String(betAmount ?? "").trim() !== "") return;
    setBetAmount(String(activeDnoProgression.starting_amount ?? ""));
  }, [activeDnoProgression, betMode]);

  useEffect(() => {
    if (session.practiceType !== "opponent" || scoringMethod !== "race_to_points") {
      setLoadingMyRating(false);
      return;
    }
    if (session.myRating != null && session.myRating !== "") {
      setMyRating(session.myRating);
      setLoadingMyRating(false);
      return;
    }
    if (!profile?.player_num) {
      setLoadingMyRating(false);
      return;
    }
    let cancelled = false;
    db.getPlayerRating(profile.player_num).then(r => {
      if (cancelled) return;
      const rating = r ?? "";
      setMyRating(rating);
      if (rating !== "") setSession(current => current?.myRating != null && current.myRating !== ""
        ? current : { ...current, myRating: rating });
      setLoadingMyRating(false);
    });
    return () => { cancelled = true; };
  }, [session.practiceType, scoringMethod, session.myRating, profile?.player_num, setSession]);

  const start = async () => {
    if (startingPractice) return;
    setStartingPractice(true);
    setErr("");
    try {
    if (!gameType) { setErr("Choose a game type."); return; }
    const table = Number(tableSize);
    if (!Number.isFinite(table) || table <= 0) { setErr("Choose a table size."); return; }

    if (session.practiceType === "opponent") {
      // Recover the canonical IBA player identity if the selected opponent's
      // display name survived a setup-state transition but its ID did not.
      // Exact-name matching avoids silently choosing a similarly named player.
      let resolvedSession = session;
      const hasInitialPlayerIdentity = String(session.opponentPlayerNum ?? "").trim() !== "";
      const hasInitialManualIdentity = !!session.opponentId;
      if (!hasInitialPlayerIdentity && !hasInitialManualIdentity && session.opponentName?.trim()) {
        try {
          const normalize = value => String(value ?? "").trim().toLocaleLowerCase().replace(/\\s+/g, " ");
          const matches = await db.searchPlayers(session.opponentName);
          const exactPlayer = (matches ?? []).find(player => normalize(player.name) === normalize(session.opponentName));
          if (exactPlayer?.num != null) {
            resolvedSession = {
              ...session,
              opponentType: "player",
              opponentPlayerNum: String(exactPlayer.num),
              opponentId: null,
              opponentName: exactPlayer.name,
              opponentRating: exactPlayer.rating ?? session.opponentRating ?? null,
            };
            setSession(resolvedSession);
          }
        } catch {
          // Preserve the normal validation message if identity recovery fails.
        }
      }
      const hasPlayerIdentity = String(resolvedSession.opponentPlayerNum ?? "").trim() !== "";
      const hasManualIdentity = !!resolvedSession.opponentId;
      const hasSelectedPlayer = resolvedSession.opponentType === "player" && hasPlayerIdentity;
      const hasSelectedManualOpponent = resolvedSession.opponentType === "manual" && hasManualIdentity;
      if (!hasSelectedPlayer && !hasSelectedManualOpponent) {
        setErr("Select an opponent before starting the practice match.");
        return;
      }
      if (!scoringMethod) { setErr("Choose a scoring method."); return; }
      const format = scoringMethod === "race_to_points" ? "match"
        : scoringMethod === "best_of_games" ? "bestof" : "race";
      const selectedBetMode = scoringMethod === "single_game" ? "single" : betMode;
      const next = { ...resolvedSession, gameType, tableSizeFeet: table, scoringMethod, format,
        betMode: selectedBetMode };
      if (scoringMethod === "single_game") {
        next.x = 1;
      } else if (scoringMethod === "race_to_games" || scoringMethod === "best_of_games") {
        const games = Number(x);
        if (!Number.isInteger(games) || games < 1 || games > (scoringMethod === "best_of_games" ? 49 : 50) || (scoringMethod === "best_of_games" && games % 2 === 0)) {
          setErr(scoringMethod === "best_of_games" ? "Enter an odd number of games from 1 to 49." : "Enter a whole number of games from 1 to 50.");
          return;
        }
        next.x = games;
      } else {
        const my = Number(myRating), opp = Number(oppRating);
        if (!my || !opp) { setErr("Enter a rating for both players."); return; }
        next.myRating = my;
        next.opponentRating = opp;
      }
      const wager = Number(betAmount);
      if (String(betAmount).trim() === "" || !Number.isFinite(wager) || wager < 0) { setErr("Enter a wager amount of $0 or more."); return; }
      if (selectedBetMode === "double_or_nothing" && wager <= 0) {
        setErr("Double or Nothing requires a starting wager greater than $0.");
        return;
      }
      if (selectedBetMode === "double_or_nothing" && loadingDnoProgression) {
        setErr("Your DNO progression is still loading. Please try again in a moment.");
        return;
      }
      if (selectedBetMode === "double_or_nothing") {
        try {
          let progression = activeDnoProgression;
          if (!progression) {
            progression = await db.getOrCreateDnoProgression({
              profileId: profile.id,
              opponentPlayerNum: hasPlayerIdentity ? String(resolvedSession.opponentPlayerNum).trim() : null,
              opponentId: !hasPlayerIdentity && hasManualIdentity ? resolvedSession.opponentId : null,
              opponentName: resolvedSession.opponentName,
              startingAmount: wager,
            });
          }
          next.dnoProgressionId = progression.id;
          next.dnoStartingAmount = Number(progression.starting_amount);
          next.dnoProgressionAmount = Number(progression.current_earned ?? 0);
          next.dnoProgressionOwnerProfileId = progression.created_by ?? profile.id;
          next.betAmount = Number(progression.starting_amount);
          next.effectiveBetAmount = nextDnoWagerAmount({
            progressionAmount: progression.current_earned,
            startingAmount: progression.starting_amount,
          });
        } catch (error) {
          setErr(error?.message || "The DNO progression could not be started. Please try again.");
          return;
        }
      } else {
        next.dnoProgressionId = null;
        next.betAmount = wager;
        next.effectiveBetAmount = wager;
      }
      if (session.gameId) {
        try {
          await db.updatePracticeGameWagerConfig({
            practiceGameId: session.gameId,
            betMode: selectedBetMode,
            betAmount: next.effectiveBetAmount,
            dnoProgressionId: selectedBetMode === "double_or_nothing" ? next.dnoProgressionId : null,
          });
        } catch (error) {
          setErr(error?.message || "The shared match wager could not be updated. Please try again.");
          return;
        }
      }
      // Persist the unfinished opponent match as soon as Start Practice is tapped.
      // This makes zero-score matches resumable and discardable, including single-game sessions.
      const gameId = next.gameId || crypto.randomUUID();
      const persistedSession = { ...next, gameId };
      let savedMatch = null;
      if (session.gameId) {
        savedMatch = await db.getPracticeGame(gameId, profile.id);
      }
      if (!savedMatch) {
        try {
          savedMatch = await db.createPracticeGame({ id: gameId, ...practiceGameRow(profile, persistedSession) });
        } catch (createError) {
          savedMatch = await db.getPracticeGame(gameId, profile.id);
          if (!savedMatch) throw createError;
        }
      }
      if (!savedMatch?.id) throw new Error("The unfinished practice match could not be saved. Please try again.");
      const readySession = { ...persistedSession, gameId: savedMatch.id };
      setSession(readySession);
      onStart("play");
      return;
    }

    setSession(s => ({ ...s, gameType, tableSizeFeet: table }));
    onStart("skillsplay");
    } catch (error) {
      setErr(error?.message || "Practice could not be started. Please try again.");
    } finally {
      setStartingPractice(false);
    }
  };

  const selectButton = (active, label, desc, onClick) => (
    <button type="button" className={`practice-control-button seg-btn practice-choice-btn ${active ? "seg-btn--active" : ""}`} onClick={onClick}>
      <div className="practice-choice-btn__label">{label}</div>
      {desc && <div className="practice-choice-btn__desc">{desc}</div>}
    </button>
  );

  return (
    <>
      <PageHeader title="Practice" subtitle={session.practiceType === "skills_drills" ? "Skills & Drills" : session.opponentName} onBack={onBack} />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Practice Setup</div>

          <div className="form-label" style={{marginTop:8}}>Practice Type</div>
          <div style={{display:"flex",gap:8,marginTop:12}}>
            <button type="button" className={`practice-control-button seg-btn ${session.practiceType === "opponent" ? "seg-btn--active" : ""}`} style={{flex:1,textAlign:"center"}} onClick={() => {
              setErr("");
              setSession(current => ({ ...current, practiceType:"opponent", scoringMethod: current.scoringMethod || "race_to_points" }));
            }}>Practice vs Opponent</button>
            <button type="button" className={`practice-control-button seg-btn ${session.practiceType === "skills_drills" ? "seg-btn--active" : ""}`} style={{flex:1,textAlign:"center"}} onClick={() => {
              setErr("");
              setSession(current => ({ ...current, practiceType:"skills_drills", opponentType:null, opponentPlayerNum:null, opponentId:null, opponentName:"", opponentRating:null, scoringMethod:null, betMode:"single" }));
            }}>Practice Solo / Drills</button>
          </div>

          {session.practiceType === "opponent" && (
            <OpponentStep profile={profile} session={session} setSession={setSession}
              history={history} unfinishedGames={unfinishedGames} activeDnoResumes={activeDnoResumes}
              onNext={() => {}} onBack={() => {}} onCancel={onCancel} embedded />
          )}

          <div className="form-label" style={{marginTop:14,paddingTop:12,borderTop:"1px solid #292929"}}>Game Type</div>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
            {GAME_TYPES.map(g => selectButton(gameType === g.key, g.label, null, () => setGameType(g.key)))}
          </div>

          <div className="form-label" style={{marginTop:14,paddingTop:12,borderTop:"1px solid #292929"}}>Table Size</div>
          <select className="input practice-select-control practice-table-size-select" style={{marginTop:6,borderRadius:999}} value={tableSize} onChange={e=>{setTableSize(e.target.value);setErr("");}}>
            <option value="">Select table size</option>
            <option value="7">7 feet</option>
            <option value="8">8 feet</option>
            <option value="9">9 feet</option>
          </select>

          {session.practiceType === "opponent" && (
            <>
              <div className="form-label" style={{marginTop:14,paddingTop:12,borderTop:"1px solid #292929"}}>Scoring Method</div>
              <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
                {SCORING_METHODS.map(method => selectButton(scoringMethod === method.key, method.label, method.desc, () => {
                  setScoringMethod(method.key);
                  if (method.key === "single_game") setBetMode("single");
                  setErr("");
                }))}
              </div>

              {scoringMethod && (
                <div style={{marginTop:12,paddingTop:12,borderTop:"1px solid #292929"}}>
                  {scoringMethod === "single_game" ? (
                    <div style={{fontSize:11,color:"#9A9A9A"}}>The match is decided by this one game.</div>
                  ) : (scoringMethod === "race_to_games" || scoringMethod === "best_of_games") ? (
                    <>
                      <div className="form-label">{scoringMethod === "best_of_games" ? "Number of Games" : "Games Needed to Win"}</div>
                      <select className="input practice-select-control practice-game-count-select" style={{marginTop:12,borderRadius:999}} value={x} onChange={e=>setX(e.target.value)}>
                        {(scoringMethod === "best_of_games" ? Array.from({length:25},(_,i)=>(i*2)+1) : Array.from({length:50},(_,i)=>i+1)).map(n=><option key={n} value={n}>{n}</option>)}
                      </select>
                      <div style={{fontSize:10.5,color:"#888",marginTop:4}}>
                        {scoringMethod === "best_of_games" ? "Use an odd number such as 3, 5, or 7." : "Set the number of games needed to win the practice set."}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="practice-rating-section">
                        <div className="form-label">Ratings</div>
                         {loadingMyRating ? <div style={{marginTop:6}}><Loader/></div> : (
                          <div className="practice-rating-fields" style={{marginTop:6,gap:18}}> 
                            <div className="field practice-rating-input-field"><div className="form-label practice-input-label">Your Rating</div>
                              <input className="input" style={{borderRadius:999}} type="text" inputMode="numeric" value={myRating} onChange={e=>setMyRating(e.target.value)} placeholder="Enter your rating" />
                            </div>
                            <div className="field practice-rating-input-field"><div className="form-label practice-input-label">Opponent's Rating</div>
                              <input className="input" style={{borderRadius:999}} type="text" inputMode="numeric" value={oppRating} onChange={e=>setOppRating(e.target.value)} placeholder="Enter their rating" />
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              <div style={{marginTop:14,paddingTop:12,borderTop:"1px solid #292929"}}>
                <div className="form-label" style={{marginBottom:14}}>Wager</div>
                 <div style={{display:"flex",gap:8,marginTop:0}}> 
                  <button type="button" className={`practice-control-button seg-btn ${betMode==="single" && String(betAmount).trim()==="0"?"seg-btn--active":""}`} style={{flex:1}} onClick={()=>{setBetMode("single");setBetAmount("0");}}>No Wager</button>
                  <button type="button" className={`practice-control-button seg-btn ${betMode==="single" && Number(betAmount || 0) > 0?"seg-btn--active":""}`} style={{flex:1}} onClick={()=>{setBetMode("single");setBetAmount("20");}}>Single Wager</button>
                  {scoringMethod !== "single_game" && <button type="button" className={`practice-control-button seg-btn ${betMode==="double_or_nothing"?"seg-btn--active":""}`} style={{flex:1}} onClick={()=>{setBetMode("double_or_nothing");setBetAmount("20");}}>Double or Nothing</button>}
                </div>
                {!(betMode === "single" && String(betAmount).trim() === "0") && <div className="field practice-wager-input-field" style={{marginTop:22,marginBottom:28}}>
                  <div className="form-label practice-input-label">{betMode === "double_or_nothing" ? "Starting Wager" : "Wager"}</div>
                  <div className="practice-currency-input"><span className="practice-currency-input__symbol" aria-hidden="true">$</span><input className="input" style={{borderRadius:999}} type="text" inputMode="decimal" pattern="[0-9]*[.]?[0-9]*" value={betAmount} onChange={e=>setBetAmount(e.target.value)} onFocus={scrollStartPracticeIntoView} placeholder="Enter wager amount" /></div>
                </div>}
                {scoringMethod === "single_game" && <div style={{fontSize:10.5,color:"#888",marginTop:4}}>Single Game supports a Single Wager only.</div>}
              </div>
            </>
          )}

          {err && <div className="error-msg" style={{marginTop:10}}>{err}</div>}
          <button ref={startPracticeButtonRef} className="btn-primary" style={{marginTop:12,scrollMarginBottom:24}} onClick={start} disabled={startingPractice} aria-busy={startingPractice || loadingDnoProgression}>
            {loadingDnoProgression
              ? "Checking Double or Nothing…"
              : session.practiceType === "skills_drills"
                ? "Start Playing"
                : activeDnoProgression && betMode === "double_or_nothing"
                  ? "Continue Double or Nothing"
                  : "Start Practice"}
          </button>
        </div>
        <div style={{display:"flex",gap:8}}>
          <button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button>
          <button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </>
  );
}

// ─── Step 2: game type ──────────────────────────────────────────────────────
function GameTypeStep({ session, setSession, onNext, onBack, onCancel }) {
  const isSkills = session.practiceType === "skills_drills";
  return (
    <>
      <PageHeader title="Practice" subtitle={isSkills ? "Skills & Drills" : `vs ${session.opponentName}`} onBack={onBack} />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Game Type</div>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
            {GAME_TYPES.map(g => (
              <button key={g.key} className={`practice-control-button seg-btn practice-choice-btn ${session.gameType===g.key?"seg-btn--active":""}`}
                onClick={() => { setSession(s => ({ ...s, gameType: g.key })); onNext(); }}>
                <div className="practice-choice-btn__label">{g.label}</div>
                <div className="practice-choice-btn__desc">{g.desc}</div>
              </button>
            ))}
          </div>
        </div>
        <div style={{display:"flex",gap:8}}><button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button><button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button></div>
      </div>
    </>
  );
}

// ─── Step 3: table size ───────────────────────────────────────────────────
function TableSizeStep({ session, setSession, onNext, onBack, onCancel }) {
  const [value, setValue] = useState(session.tableSizeFeet ?? "");
  const [err, setErr] = useState("");
  const [betMode, setBetMode] = useState(session.betMode ?? "single");
  const [betAmount, setBetAmount] = useState(session.betAmount ?? "");

  const next = () => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
      setErr("Enter the table size in feet (for example, 7, 8, or 9).");
      return;
    }
    setSession(s => ({ ...s, tableSizeFeet: n }));
    onNext();
  };

  return (
    <>
      <PageHeader title="Practice" subtitle={session.practiceType === "skills_drills" ? "Skills & Drills" : "vs " + session.opponentName} onBack={onBack} />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Table Size</div>
          <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>
            Select the table size in feet used for this practice session.
          </div>
          <div className="field">
            <div className="form-label">Size (feet)</div>
            <select className="input practice-select-control" value={value} onChange={e => { setValue(e.target.value); setErr(""); }}>
              <option value="">Select table size</option>
              <option value="7">7 feet</option>
              <option value="8">8 feet</option>
              <option value="9">9 feet</option>
            </select>
          </div>
          <div className="card" style={{marginTop:10}}>
            <div className="card__title">Practice Betting</div>
            <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>Choose how the wager works for this match. You can change the option and wager before any later game.</div>
            <div style={{display:"flex",gap:8}}>
              <button type="button" className={`practice-control-button seg-btn ${betMode==="single"?"seg-btn--active":""}`} style={{flex:1}} onClick={() => setBetMode("single")}>Single Wager</button>
              <button type="button" className={`practice-control-button seg-btn ${betMode==="double_or_nothing"?"seg-btn--active":""}`} style={{flex:1}} onClick={() => setBetMode("double_or_nothing")}>Double or Nothing</button>
            </div>
            <div className="field" style={{marginTop:10}}><div className="form-label">{betMode === "double_or_nothing" ? "Starting Wager" : "Wager"}</div>
              <div style={{fontSize:11,color:"#888",marginBottom:5}}>{betMode === "double_or_nothing" ? "A win doubles the DNO value for the next game; a loss resets the DNO value to $0." : "The winner earns this amount for the game."}</div>
              <input className="input" type="text" inputMode="decimal" pattern="[0-9]*[.]?[0-9]*" value={betAmount} onChange={e=>setBetAmount(e.target.value)} placeholder="$5" />
            </div>
          </div>
          {err && <div className="error-msg" style={{marginTop:8}}>{err}</div>}
          <button className="btn-primary" style={{marginTop:10}} onClick={next}>{session.practiceType === "skills_drills" ? "Start Playing" : "Continue"}</button>
        </div>
        <div style={{display:"flex",gap:8}}><button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button><button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button></div>
      </div>
    </>
  );
}

// ─── Step 3: scoring method ────────────────────────────────────────────────
function ScoringMethodStep({ session, setSession, onNext, onBack, onCancel }) {
  return (
    <>
      <PageHeader title="Practice" subtitle={`vs ${session.opponentName}`} onBack={onBack} />
      <div className="tab-content">
        <div className="card">
          <div className="card__title">Scoring Method</div>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:6}}>
            {SCORING_METHODS.map(method => (
              <button key={method.key} className={`practice-control-button seg-btn practice-choice-btn ${session.scoringMethod===method.key?"seg-btn--active":""}`}
                onClick={() => {
                  const format = method.key === "race_to_points" ? "match"
                    : method.key === "best_of_games" ? "bestof"
                    : "race";
                  setSession(s => ({ ...s, scoringMethod: method.key, format }));
                  onNext();
                }}>
                <div className="practice-choice-btn__label">{method.label}</div>
                <div className="practice-choice-btn__desc">{method.desc}</div>
              </button>
            ))}
          </div>
        </div>
        <div style={{display:"flex",gap:8}}><button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button><button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button></div>
      </div>
    </>
  );
}

// ─── Step 4: config (target X, or ratings for Match) ───────────────────────
function ConfigStep({ profile, session, setSession, onNext, onBack, onCancel }) {
  const [x, setX] = useState(session.x ?? 5);
  const [myRating, setMyRating] = useState(session.myRating ?? "");
  const [oppRating, setOppRating] = useState(session.opponentRating ?? "");
  const [loadingMyRating, setLoadingMyRating] = useState(session.format === "match");
  const [err, setErr] = useState("");
  const [betMode, setBetMode] = useState(session.betMode ?? "single");
  const [betAmount, setBetAmount] = useState(session.betAmount ?? "");
  useEffect(() => {
    if (session.format !== "match") { setLoadingMyRating(false); return; }
    // A rating entered in an earlier setup pass is authoritative for this
    // session. Only fetch the league default when no session value exists.
    if (session.myRating != null && session.myRating !== "") {
      setMyRating(session.myRating);
      setLoadingMyRating(false);
      return;
    }
    if (!profile?.player_num) { setLoadingMyRating(false); return; }
    let cancelled = false;
    db.getPlayerRating(profile.player_num).then(r => {
      if (cancelled) return;
      const rating = r ?? "";
      setMyRating(rating);
      if (rating !== "") setSession(current => current?.myRating != null && current.myRating !== ""
        ? current : { ...current, myRating: rating });
      setLoadingMyRating(false);
    });
    return () => { cancelled = true; };
  }, [session.format, session.myRating, profile?.player_num]);

  const isRaceToPoints = session.scoringMethod === "race_to_points";
  const isRaceToGames = session.scoringMethod === "race_to_games";
  const isBestOfGames = session.scoringMethod === "best_of_games";

  const next = () => {
    setErr("");
    if (isRaceToGames || isBestOfGames) {
      const n = Number(x);
      if (!Number.isInteger(n) || n < 1 || n > (isBestOfGames ? 49 : 50)) {
        setErr(isBestOfGames ? "Enter an odd number of games from 1 to 49." : "Enter a whole number of games from 1 to 50.");
        return;
      }
      if (isBestOfGames && n % 2 === 0) { setErr("Enter an odd number of games from 1 to 49."); return; }
      setSession(s => ({ ...s, x: n }));
    } else if (isRaceToPoints) {
      const my = Number(myRating), opp = Number(oppRating);
      if (!my || !opp) { setErr("Enter a rating for both players."); return; }
      setSession(s => ({ ...s, myRating: my, opponentRating: opp }));
    } else {
      setErr("Choose a scoring method.");
      return;
    }
    const wager = Number(betAmount);
    if (!Number.isFinite(wager) || wager <= 0) {
      setErr("Enter a wager amount greater than $0.");
      return;
    }
    setSession(s => ({ ...s, betMode, betAmount: wager }));
    onNext();
  };

  return (
    <>
      <PageHeader title="Practice" subtitle={`${gameTypeLabel(session.gameType)} vs ${session.opponentName}`} onBack={onBack} />
      <div className="tab-content">
        <div className="card">
          {(isRaceToGames || isBestOfGames) ? (
            <>
              <div className="card__title">{isBestOfGames ? "Best of How Many Games?" : "Race to How Many Games?"}</div>
              <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>
                {isBestOfGames
                  ? "Pick an odd number — first to win more than half takes it."
                  : "Set the number of games needed to win the practice set."}
              </div>
              <select className="input practice-select-control practice-game-count-select" style={{marginTop:12,borderRadius:999}} value={x} onChange={e=>setX(e.target.value)}>
                {(isBestOfGames ? Array.from({length:25},(_,i)=>(i*2)+1) : Array.from({length:50},(_,i)=>i+1)).map(n=><option key={n} value={n}>{n}</option>)}
              </select>
            </>
          ) : (
            <>
              <div className="card__title">Ratings</div>
              <div style={{fontSize:11.5,color:"#9A9A9A",marginBottom:8}}>
                Each player races to their own rating — you can edit either number.
              </div>
              {loadingMyRating ? <Loader/> : (
                <>
                  <div className="field"><div className="form-label">Your Rating</div>
                    <input className="input" type="text" inputMode="numeric" pattern="[0-9]*" value={myRating} onChange={e=>setMyRating(e.target.value)} placeholder="Enter your rating"/>
                  </div>
                  <div className="field"><div className="form-label">{session.opponentName}'s Rating</div>
                    <input className="input" type="text" inputMode="numeric" pattern="[0-9]*" value={oppRating} onChange={e=>setOppRating(e.target.value)} placeholder="Enter their rating"/>
                  </div>
                </>
              )}
            </>
          )}
          {err && <div className="error-msg" style={{marginTop:8}}>{err}</div>}
          <button className="btn-primary" style={{marginTop:10}} onClick={next}>Start Playing</button>
        </div>
        <div style={{display:"flex",gap:8}}><button className="btn-secondary" style={{flex:1}} onClick={onBack}>← Back</button><button className="btn-secondary" style={{flex:1}} onClick={onCancel}>Cancel</button></div>
      </div>
    </>
  );
}

// ─── Skills & Drills play ─────────────────────────────────────────────────
function SkillsDrillsStep({ profile, session, setSession, onDone, onBack, onDiscard }) {
  const [recordStatus, setRecordStatus] = useState("checking");
  const [recordError, setRecordError] = useState("");
  const [recordAttempt, setRecordAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const ensureRecord = async () => {
      if (!profile?.id) { setRecordError("Your account could not be identified. Sign in again before logging practice."); setRecordStatus("error"); return; }
      if (!session.gameId) { setSession(current => current?.gameId ? current : { ...current, gameId: crypto.randomUUID() }); return; }
      try {
        let existing = await db.getPracticeGame(session.gameId, profile.id);
        if (!existing) {
          try {
            existing = await db.createPracticeGame({ id: session.gameId, ...practiceGameRow(profile, session) });
          } catch (createError) {
            // A second mount can race the first insert on the same UUID.
            // Re-read before surfacing the database error.
            existing = await db.getPracticeGame(session.gameId, profile.id);
            if (!existing) throw createError;
          }
        }
        if (!existing) throw new Error("The practice session could not be created or recovered.");
        if (!cancelled) setRecordStatus("ready");
      } catch (error) {
        if (!cancelled) { setRecordError(error?.message || "Unable to prepare this practice session."); setRecordStatus("error"); }
      }
    };
    ensureRecord();
    return () => { cancelled = true; };
  }, [session.gameId, profile?.id, recordAttempt]);

  const finish = () => onDone({ ...session, completedAt: new Date().toISOString(), winner: null, myScore: 0, opponentScore: 0 });
  return (
    <>
      <PageHeader title="Practice" subtitle="Skills & Drills" backFallback="/practice" />
      <div className="tab-content">
        <div style={{fontSize:12,color:"#9FC4B4",marginBottom:10}}>Practice on your own — use Track a Rack for shot-by-shot detail, or work through drills without an opponent.</div>
        {recordStatus === "checking" && <div className="card"><Loader /><div className="card__title">Preparing your practice session…</div></div>}
        {recordStatus === "error" && <div className="card"><div className="error-msg">{recordError}</div><button className="btn-secondary" style={{marginTop:10}} onClick={() => { setRecordStatus("checking"); setRecordAttempt(n => n + 1); }}>Retry</button></div>}
        {recordStatus === "ready" && <div className="card">
          <div className="card__title">Track a Rack</div>
          <SharedRackTracker contextType="practice_game" contextId={session.gameId} gameType={session.gameType} players={[{ num: profile?.player_num ?? null, profileId: profile?.id ?? null, name: [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "You" }]} />
          <button className="btn-primary" style={{marginTop:12}} onClick={finish}>Finish Practice</button>
          <button className="btn-secondary" style={{marginTop:8,background:"#F87171",color:"#171717",borderColor:"#F87171"}} onClick={onDiscard} disabled={recordStatus !== "ready"}>Discard Practice</button>
        </div>}
        <button className="btn-secondary" onClick={onBack}>← Back to Game Type</button>
      </div>
    </>
  );
}

// ─── Step 5: play (running tally) ───────────────────────────────────────────
function PlayStep({ profile, session, setSession, availablePracticeMatches = [], onSwitchMatch, onDone, onDnoEnded, onContinueDno, onDeleteDnoProgression, onBack, onReturnToPracticeHome, onDiscard }) {
  const [recordStatus, setRecordStatus] = useState("checking");
  const [recordError, setRecordError] = useState("");
  const [recordAttempt, setRecordAttempt] = useState(0);

  // The parent row must exist before shot logging is enabled. Persist the UUID
  // into the active session first so a resumed session reuses the same row.
  useEffect(() => {
    let cancelled = false;
    const ensureRecord = async () => {
      if (!profile?.id) {
        setRecordError("Your account could not be identified. Sign in again before logging shots.");
        setRecordStatus("error");
        return;
      }
      if (!session.gameId) {
        setSession(current => current?.gameId ? current : { ...current, gameId: crypto.randomUUID() });
        return;
      }
      setRecordStatus("checking");
      setRecordError("");
      try {
        let existing = await db.getPracticeGame(session.gameId, profile.id);
        if (!existing) {
          // Validate the durable opponent identity immediately before insert.
          // A display name alone is not sufficient: the database requires a
          // player number or manual-opponent row for every opponent match.
          if (session.practiceType === "opponent" &&
              !String(session.opponentPlayerNum ?? "").trim() && !session.opponentId) {
            throw new Error("The selected opponent could not be identified when saving this match. Go back, select the opponent again, and restart.");
          }
          // A second mount (for example React StrictMode) may race the first
          // insert on the same UUID. Re-read after an insert conflict rather
          // than creating a second parent row or failing a valid resume.
          try {
            existing = await db.createPracticeGame({ id: session.gameId, ...practiceGameRow(profile, session) });
          } catch (createError) {
            existing = await db.getPracticeGame(session.gameId, profile.id);
            if (!existing) throw createError;
          }
          if (!existing) existing = await db.getPracticeGame(session.gameId, profile.id);
        }
        if (!existing) throw new Error("The practice game could not be created or recovered.");
        const viewerIsSharedParticipant = existing.created_by !== profile.id;
        const activeGameId = existing.id ?? session.gameId;
        const results = await db.listPracticeGameResults(activeGameId, viewerIsSharedParticipant);
        if (!cancelled) {
          setSession(current => ({
            ...current,
            gameId: activeGameId,
            myScore: viewerIsSharedParticipant ? (existing.opponent_score ?? 0) : (existing.my_score ?? 0),
            opponentScore: viewerIsSharedParticipant ? (existing.my_score ?? 0) : (existing.opponent_score ?? 0),
            viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
            practiceCreatorProfileId: existing.created_by,
            sharedWithProfileId: existing.shared_with_profile_id ?? null,
            sharedPracticeMode: existing.practice_type === "opponent" && !!existing.shared_with_profile_id
              && (existing.created_by === profile.id || existing.shared_with_profile_id === profile.id),
            opponentType: !viewerIsSharedParticipant && existing.shared_with_profile_id && existing.opponent_player_num ? "player" : current.opponentType,
            opponentPlayerNum: current.viewerPerspective === "shared" ? current.opponentPlayerNum : (existing.opponent_player_num ?? current.opponentPlayerNum),
            gameLog: results.map(result => ({
              id: result.id, gameNumber: result.game_number,
              myPoints: result.my_points, oppPoints: result.opponent_points, winner: result.winner,
              betMode: result.bet_mode ?? null, betAmount: result.bet_amount ?? null,
              myWinnings: result.my_winnings ?? 0, opponentWinnings: result.opponent_winnings ?? 0,
              myDnoValueAfter: result.my_dno_value_after ?? 0, opponentDnoValueAfter: result.opponent_dno_value_after ?? 0,
            })),
          }));
          setRecordStatus("ready");
        }
      } catch (error) {
        if (!cancelled) {
          setRecordError(error?.message || "The practice game could not be created or recovered.");
          setRecordStatus("error");
        }
      }
    };
    ensureRecord();
    return () => { cancelled = true; };
  }, [session.gameId, profile?.id, recordAttempt]);

  const myScore = session.myScore ?? 0;
  const oppScore = session.opponentScore ?? 0;
  const gameLog = session.gameLog ?? [];
  const myPts = session.myPts ?? "";
  const oppPts = session.oppPts ?? "";
  const [err, setErr] = useState("");
  const [showScoresheet, setShowScoresheet] = useState(false);
  const [expandedGameResultId, setExpandedGameResultId] = useState(null);
  const [dnoMatchHistory, setDnoMatchHistory] = useState([]);
  const [dnoMatchHistoryLoading, setDnoMatchHistoryLoading] = useState(false);
  const [expandedDnoMatchId, setExpandedDnoMatchId] = useState(null);
  const gameHistoryRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const loadDnoMatchHistory = async () => {
      if (session.betMode !== "double_or_nothing" || !session.dnoProgressionId || !profile?.id) {
        setDnoMatchHistory([]);
        setExpandedDnoMatchId(null);
        return;
      }
      setDnoMatchHistoryLoading(true);
      try {
        const completedGames = await db.listMyPracticeGames(profile.id);
        const priorMatches = (completedGames ?? [])
          .filter(game =>
            String(game.dno_progression_id) === String(session.dnoProgressionId) &&
            String(game.id) !== String(session.gameId) &&
            !!game.completed_at
          )
          .sort((a, b) => new Date(a.played_at ?? a.completed_at ?? 0).getTime() - new Date(b.played_at ?? b.completed_at ?? 0).getTime());
        const matchesWithResults = await Promise.all(priorMatches.map(async game => ({
          ...game,
          results: await db.listPracticeGameResults(game.id, game.viewer_perspective === "linked"),
        })));
        if (!cancelled) setDnoMatchHistory(matchesWithResults);
      } catch {
        if (!cancelled) setDnoMatchHistory([]);
      } finally {
        if (!cancelled) setDnoMatchHistoryLoading(false);
      }
    };
    void loadDnoMatchHistory();
    return () => { cancelled = true; };
  }, [profile?.id, session.betMode, session.dnoProgressionId, session.gameId]);
  const [editingGameResultId, setEditingGameResultId] = useState(null);
  const [editingGameMyPoints, setEditingGameMyPoints] = useState("");
  const [editingGameOpponentPoints, setEditingGameOpponentPoints] = useState("");
  const [editingGameWinner, setEditingGameWinner] = useState("me");
  const [pendingEditGame, setPendingEditGame] = useState(null);
  const [showActiveRackTracker, setShowActiveRackTracker] = useState(false);
  const [endFlowStep, setEndFlowStep] = useState(null);
  const [showReturnToSetupConfirm, setShowReturnToSetupConfirm] = useState(false);
  const [endGameWinner, setEndGameWinner] = useState("me");
  const [betMode, setBetMode] = useState(session.betMode ?? "single");
  const [betAmount, setBetAmount] = useState(session.betAmount ?? "");
  const [betError, setBetError] = useState("");

  useEffect(() => {
    setBetMode(session.betMode ?? "single");
    setBetAmount(String(session.betAmount ?? ""));
  }, [session.betMode, session.betAmount]);

  const isEightBall = session.gameType === "8ball";
  const scoreLimit = practiceGameScoreLimit(session.gameType);
  const updateCurrentScore = (side, value) => {
    setSession(current => {
      const next = { ...current, [side]: value };
      const otherSide = side === "myPts" ? "oppPts" : "myPts";
      if (isEightBall && value !== "" && Number(value) > 7 && Number(next[otherSide]) > 7) next[otherSide] = "";
      return next;
    });
  };
  const updateEditedScore = (side, value) => {
    const setter = side === "me" ? setEditingGameMyPoints : setEditingGameOpponentPoints;
    const otherValue = side === "me" ? editingGameOpponentPoints : editingGameMyPoints;
    if (value !== "" && isEightBall && Number(value) > 7 && Number(otherValue) > 7) {
      (side === "me" ? setEditingGameOpponentPoints : setEditingGameMyPoints)("");
    }
    setter(value);
  };
  const scoreOptions = (opposingScore) => practiceScoreOptions(session.gameType, opposingScore);
  const renderScoreOptions = (opposingScore) => (
    <>
      <option value="">Select score</option>
      {scoreOptions(opposingScore).map(score => <option key={score} value={score}>{score}</option>)}
    </>
  );
  const myDisplayName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "You";
  const myPlayer = profile?.id ? { num: profile.player_num ?? null, profileId: profile.id, name: myDisplayName } : null;
  const [linkedOpponentIdentity, setLinkedOpponentIdentity] = useState(null);
  const [creatorIdentity, setCreatorIdentity] = useState(null);
  const [sharedOpponentIdentity, setSharedOpponentIdentity] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (session.opponentId) db.getPracticeOpponentIdentity(session.opponentId).then(value => { if (!cancelled) setLinkedOpponentIdentity(value); });
    else setLinkedOpponentIdentity(null);
    return () => { cancelled = true; };
  }, [session.opponentId]);
  useEffect(() => {
    let cancelled = false;
    if (session.viewerPerspective === "shared" && session.practiceCreatorProfileId) {
      db.getPracticeProfileIdentity(session.practiceCreatorProfileId).then(value => { if (!cancelled) setCreatorIdentity(value); });
    } else setCreatorIdentity(null);
    return () => { cancelled = true; };
  }, [session.viewerPerspective, session.practiceCreatorProfileId]);
  useEffect(() => {
    let cancelled = false;
    if (session.sharedPracticeMode && session.viewerPerspective !== "shared" && session.sharedWithProfileId) {
      db.getPracticeProfileIdentity(session.sharedWithProfileId).then(value => { if (!cancelled) setSharedOpponentIdentity(value); });
    } else setSharedOpponentIdentity(null);
    return () => { cancelled = true; };
  }, [session.sharedPracticeMode, session.viewerPerspective, session.sharedWithProfileId]);
  const opponentPlayer = session.viewerPerspective === "shared"
    ? (creatorIdentity ? { num: creatorIdentity.playerNum, profileId: creatorIdentity.profileId, name: creatorIdentity.name || "Opponent" } : null)
    : session.sharedPracticeMode && sharedOpponentIdentity
      ? { num: sharedOpponentIdentity.playerNum, profileId: sharedOpponentIdentity.profileId, name: sharedOpponentIdentity.name || session.opponentName }
      : session.opponentType === "player" && session.opponentPlayerNum
        ? { num: session.opponentPlayerNum, name: session.opponentName }
        : linkedOpponentIdentity?.profileId
          ? { num: linkedOpponentIdentity.playerNum, profileId: linkedOpponentIdentity.profileId, name: linkedOpponentIdentity.name || session.opponentName }
          : null;

  const gameWinTarget = session.scoringMethod === "best_of_games" ? Math.floor(session.x / 2) + 1 : session.x;
  const oppTarget = session.scoringMethod === "race_to_points" ? session.opponentRating : gameWinTarget;
  const myTargetDisplay = session.scoringMethod === "race_to_points" ? session.myRating : gameWinTarget;

  const winner = session.matchOutcome === "draw" ? null : (session.closedWinner ?? null);

  const [savingResult, setSavingResult] = useState(false);
  const scrollScoreInputIntoView = (event) => {
    const input = event.currentTarget;
    const scrollToInput = () => {
      const rect = input.getBoundingClientRect();
      const desiredTop = 72;
      const offset = rect.top - desiredTop;
      if (Math.abs(offset) > 8) window.scrollBy({ top: offset, behavior: "smooth" });
    };
    window.setTimeout(scrollToInput, 250);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", scrollToInput, { once: true });
    }
  };

  const savingResultRef = useRef(false);
  const pendingFinalizationRef = useRef(null);
  const [pendingFinalization, setPendingFinalization] = useState(false);
  const endingDnoRef = useRef(false);
  const onDnoEndedRef = useRef(onDnoEnded);
  useEffect(() => {
    onDnoEndedRef.current = onDnoEnded;
  }, [onDnoEnded]);

  // Keep both players' live scoreboards synchronized. The database RPCs are
  // already atomic; this subscription only tells the other browser to re-read
  // the authoritative game state after either player records or undoes a game.
  useEffect(() => {
    if (!session.gameId || recordStatus !== "ready") return undefined;
    let cancelled = false;
    let refreshTimer = null;
    let refreshInFlight = false;
    let refreshQueued = false;
    const performDatabaseRefresh = async () => {
      if (cancelled) return;
      try {
        const existing = await db.getPracticeGame(session.gameId, profile.id);
        if (!existing || cancelled) return;
        const viewerIsSharedParticipant = existing.created_by !== profile.id;
        const results = await db.listPracticeGameResults(session.gameId, viewerIsSharedParticipant);
        if (cancelled) return;
        const myScore = viewerIsSharedParticipant ? (existing.opponent_score ?? 0) : (existing.my_score ?? 0);
        const opponentScore = viewerIsSharedParticipant ? (existing.my_score ?? 0) : (existing.opponent_score ?? 0);
        const gameLog = results.map(result => ({
          id: result.id,
          gameNumber: result.game_number,
          myPoints: result.my_points,
          oppPoints: result.opponent_points,
          winner: result.winner,
          betMode: result.bet_mode ?? null, betAmount: result.bet_amount ?? null,
          myWinnings: result.my_winnings ?? 0, opponentWinnings: result.opponent_winnings ?? 0,
          myDnoValueAfter: result.my_dno_value_after ?? 0, opponentDnoValueAfter: result.opponent_dno_value_after ?? 0,
        }));
        const progressionId = existing.dno_progression_id ?? session.dnoProgressionId ?? null;
        const activeProgressions = existing.bet_mode === "double_or_nothing" && progressionId
          ? await db.listMyActiveDnoProgressions(profile.id)
          : [];
        const activeProgression = (activeProgressions ?? []).find(item =>
          String(item.progression?.id) === String(progressionId)
        )?.progression ?? null;
        const progressionStillActive = !!progressionId;
        const nextProgressionMatch = existing.completed_at && progressionStillActive
          ? (await db.listMyUnfinishedPracticeGames(profile.id)).find(game =>
              String(game.dno_progression_id ?? "") === String(progressionId) &&
              String(game.id) !== String(session.gameId)
            ) ?? null
          : null;
        if (existing.completed_at) {
          // Ending Double or Nothing intentionally closes this match as part
          // of the progression RPC. Do not race that action into DoneStep.
          if (endingDnoRef.current) return;
          if (existing.bet_mode === "double_or_nothing" && progressionId && !progressionStillActive) {
            const completion = await db.getDnoProgressionStatus(progressionId).catch(() => null);
            await onDnoEndedRef.current?.(completion);
            return;
          }
          const target = existing.scoring_method === "best_of_games"
            ? Math.floor(Number(existing.target_games) / 2) + 1
            : existing.scoring_method === "single_game" ? 1 : Number(existing.target_games);
          const myTarget = existing.scoring_method === "race_to_points"
            ? Number(viewerIsSharedParticipant ? existing.opponent_target : existing.my_target)
            : target;
          const opponentTarget = existing.scoring_method === "race_to_points"
            ? Number(viewerIsSharedParticipant ? existing.my_target : existing.opponent_target)
            : target;
          const storedWinner = existing.winner;
          const viewerWinner = resolveRecoveredPracticeWinner({
            storedWinner, viewerIsSharedParticipant, myScore, opponentScore,
            myTarget, opponentTarget, gameLog, matchOutcome: existing.match_outcome,
          });
          const reachedByScore = existing.scoring_method === "race_to_points"
            ? myScore >= myTarget || opponentScore >= opponentTarget
            : myScore >= target || opponentScore >= target;
          if (viewerWinner && reachedByScore) {
            setSession(current => ({
              ...current, myScore, opponentScore, gameLog,
              closedWinner: viewerWinner,
              matchOutcome: "current_score",
              dnoProgressionEnded: false,
              nextDnoMatchId: nextProgressionMatch?.id ?? null,
              dnoProgressionAmount: activeProgression?.current_earned ?? existing.dno_progression_result ?? current.dnoProgressionAmount ?? null,
              dnoProgressionOwnerProfileId: activeProgression?.created_by ?? current.dnoProgressionOwnerProfileId ?? null,
              viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
            }));
            return;
          }
          onDone({
            ...session, myScore, opponentScore, gameLog, winner: viewerWinner,
            completedAt: existing.completed_at, alreadyCompleted: true,
            viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
          });
          return;
        }
        // A score may have reached a target before this client received the
        // auto-completion update (for example, the result was saved before the
        // completion release). Reconcile the authoritative row here so an
        // already-open match cannot remain stranded after a reload/reconnect.
        const target = existing.scoring_method === "best_of_games"
          ? Math.floor(Number(existing.target_games) / 2) + 1
          : existing.scoring_method === "single_game" ? 1 : Number(existing.target_games);
        const myTarget = existing.scoring_method === "race_to_points"
          ? Number(viewerIsSharedParticipant ? existing.opponent_target : existing.my_target)
          : target;
        const opponentTarget = existing.scoring_method === "race_to_points"
          ? Number(viewerIsSharedParticipant ? existing.my_target : existing.opponent_target)
          : target;
        const reachedByScore = existing.scoring_method === "race_to_points"
          ? myScore >= myTarget || opponentScore >= opponentTarget
          : myScore >= target || opponentScore >= target;
        if (reachedByScore) {
          const completion = await db.finishPracticeGame(session.gameId);
          if (completion?.completed_at) {
            const storedWinner = completion.winner;
            const viewerWinner = resolveRecoveredPracticeWinner({
              storedWinner, viewerIsSharedParticipant, myScore, opponentScore,
              myTarget, opponentTarget, gameLog, matchOutcome: existing.match_outcome,
            });
            if (viewerWinner) {
              setSession(current => ({
                ...current, myScore, opponentScore, gameLog,
                closedWinner: viewerWinner,
                matchOutcome: "current_score",
                dnoProgressionEnded: current.betMode === "double_or_nothing" && completion.dno_progression_ended === true,
                dnoProgressionAmount: completion.dno_progression_result ?? current.dnoProgressionAmount ?? null,
                viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
              }));
            } else {
              onDone({
                ...session, myScore, opponentScore, gameLog, winner: null,
                completedAt: completion.completed_at, alreadyCompleted: true,
                viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
              });
            }
            return;
          }
        }
        const nextBetMode = existing.bet_mode ?? "single";
        const nextBetAmount = String(existing.bet_amount ?? "");
        setBetMode(current => current === nextBetMode ? current : nextBetMode);
        setBetAmount(current => current === nextBetAmount ? current : nextBetAmount);
        setSession(current => {
          const unchanged = current.myScore === myScore &&
            current.opponentScore === opponentScore &&
            current.betMode === nextBetMode &&
            String(current.betAmount ?? "") === nextBetAmount &&
            Number(current.effectiveBetAmount ?? 0) === Number(existing.bet_amount ?? 0) &&
            (current.dnoProgressionId ?? null) === (existing.dno_progression_id ?? null) &&
            current.viewerPerspective === (viewerIsSharedParticipant ? "shared" : "creator") &&
            JSON.stringify(current.gameLog ?? []) === JSON.stringify(gameLog);
          if (unchanged) return current;
          return {
            ...current, myScore, opponentScore,
            betMode: nextBetMode,
            betAmount: nextBetAmount,
            effectiveBetAmount: Number(existing.bet_amount ?? 0),
            dnoProgressionId: existing.dno_progression_id ?? null,
            dnoProgressionAmount: activeProgression?.current_earned ?? current.dnoProgressionAmount ?? null,
            dnoStartingAmount: activeProgression?.starting_amount ?? current.dnoStartingAmount ?? null,
            dnoProgressionOwnerProfileId: activeProgression?.created_by ?? current.dnoProgressionOwnerProfileId ?? null,
            viewerPerspective: viewerIsSharedParticipant ? "shared" : "creator",
            gameLog,
          };
        });
      } catch {
        // The local score remains usable if a transient realtime refresh fails.
      }
    };
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(async () => {
        refreshTimer = null;
        if (refreshInFlight) {
          refreshQueued = true;
          return;
        }
        refreshInFlight = true;
        try {
          await performDatabaseRefresh();
        } finally {
          refreshInFlight = false;
          if (refreshQueued && !cancelled) {
            refreshQueued = false;
            scheduleRefresh();
          }
        }
      }, 120);
    };
    const refreshFromDatabase = () => scheduleRefresh();
    const unsubscribe = db.subscribeToPracticeGame(session.gameId, refreshFromDatabase);
    // Reconcile periodically and when the app returns to the foreground so a
    // dropped Realtime connection cannot strand the other participant.
    const pollId = window.setInterval(refreshFromDatabase, 10000);
    window.addEventListener("focus", refreshFromDatabase);
    document.addEventListener("visibilitychange", refreshFromDatabase);
    // Read immediately on mount, then coalesce bursts of row notifications
    // into one authoritative read without remounting the live scoreboard.
    void refreshFromDatabase();
    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      window.clearInterval(pollId);
      window.removeEventListener("focus", refreshFromDatabase);
      document.removeEventListener("visibilitychange", refreshFromDatabase);
      unsubscribe();
    };
  }, [session.gameId, profile?.id, recordStatus]);

  if (showScoresheet) {
    return <Scoresheet
      practiceGame={{
        id: session.gameId,
        practice_type: session.practiceType ?? "opponent",
        scoring_method: session.scoringMethod,
        game_type: session.gameType,
        opponent_player_num: session.opponentPlayerNum ?? null,
        opponent_name: session.opponentName,
        opponent_player_num: session.opponentPlayerNum ?? null,
        viewer_perspective: session.viewerPerspective === "shared" ? "linked" : "creator",
        owner_player_num: session.viewerPerspective === "shared" ? session.opponentPlayerNum ?? null : null,
        my_score: myScore,
        opponent_score: oppScore,
        played_at: new Date().toISOString(),
      }}
      profile={profile}
      closeLabel="Back to Practice"
      onClose={() => setShowScoresheet(false)}
    />;
  }

  const saveGameResult = async ({ myPoints = null, oppPoints = null, gameWinner } = {}) => {
    if (savingResultRef.current) return null;
    savingResultRef.current = true;
    setErr("");
    setSavingResult(true);
    try {
      // If the result row was committed but finalization failed, reuse that
      // exact submission and skip the insert. The database key is a second
      // line of defense against a repeated request or a lost response.
      let pending = pendingFinalizationRef.current;
      pending = pending?.gameId === session.gameId ? pending : null;
      let saved = pending?.saved ?? null;
      if (pending && !saved) {
        myPoints = pending.myPoints;
        oppPoints = pending.opponentPoints;
        gameWinner = pending.gameWinner;
      }
      if (!saved) {
        // Persist the key locally before sending the RPC. If the server commits
        // but the response is lost, the next tap repeats the same key and gets
        // the original result row back instead of adding another rack.
        const submissionKey = pending?.submissionKey ?? crypto.randomUUID();
        pending = {
          gameId: session.gameId, submissionKey,
          myPoints, opponentPoints: oppPoints, gameWinner,
          saved: null,
        };
        pendingFinalizationRef.current = pending;
        setPendingFinalization(true);
        saved = await db.recordPracticeGameResult({
          practiceGameId: session.gameId, myPoints, opponentPoints: oppPoints,
          winner: gameWinner, submissionKey,
        });
        if (!saved) throw new Error("The game result could not be saved. Please retry.");
        pending = { ...pending, saved };
        pendingFinalizationRef.current = pending;
      }

      const myScoreAfter = Number(saved.my_score ?? 0);
      const opponentScoreAfter = Number(saved.opponent_score ?? 0);
      const target = session.scoringMethod === "best_of_games"
        ? Math.floor(Number(session.x) / 2) + 1
        : session.scoringMethod === "single_game" ? 1 : Number(session.x);
      const myTarget = session.scoringMethod === "race_to_points" ? Number(session.myRating) : target;
      const opponentTarget = session.scoringMethod === "race_to_points" ? Number(session.opponentRating) : target;
      const matchTargetReached = myScoreAfter >= myTarget || opponentScoreAfter >= opponentTarget;
      let completed = null;
      let completedWinner = null;
      if (matchTargetReached) {
        pendingFinalizationRef.current = { gameId: session.gameId, saved };
        setPendingFinalization(true);
        completed = await db.finishPracticeGame(session.gameId);
        if (!completed?.completed_at) {
          throw new Error("The game score was saved. Retry match completion; the game will not be recorded again.");
        }
        pendingFinalizationRef.current = null;
        setPendingFinalization(false);
        completedWinner = session.viewerPerspective === "shared" && completed.winner
          ? (completed.winner === "me" ? "opponent" : "me")
          : completed.winner;
      } else {
        pendingFinalizationRef.current = null;
        setPendingFinalization(false);
      }

      setSession(s => ({
        ...s, myScore: myScoreAfter, opponentScore: opponentScoreAfter,
        ...(completed ? {
          closedWinner: completedWinner,
          matchOutcome: "current_score",
          dnoProgressionAmount: completed.dno_progression_result ?? s.dnoProgressionAmount ?? null,
          dnoProgressionEnded: s.betMode === "double_or_nothing" && completed.dno_progression_ended === true,
        } : {}),
        gameLog: [...(s.gameLog ?? []), {
          id: saved.result.id, gameNumber: saved.result.game_number,
          myPoints: saved.result.my_points, oppPoints: saved.result.opponent_points,
          winner: saved.result.winner, resultStatus: "scored",
          myWinnings: 0, opponentWinnings: 0,
        }],
        myPts: "", oppPts: "",
      }));
      return saved;
    } catch (error) {
      setErr(error?.message || "The game result could not be saved. Please retry.");
      return null;
    } finally {
      savingResultRef.current = false;
      setSavingResult(false);
    }
  };

  const recordGame = () => {
    setErr("");
    setBetError("");
    const myText = myPts.trim(), oppText = oppPts.trim();
    if (!/^\d+$/.test(myText) || !/^\d+$/.test(oppText)) {
      setErr("Enter a nonnegative whole-number score for both players."); return;
    }
    const my = Number(myText), opp = Number(oppText);
    if (!Number.isInteger(my) || !Number.isInteger(opp) || my < 0 || opp < 0) {
      setErr("Enter nonnegative whole-number scores for both players."); return;
    }
    if (isEightBall && my > 7 && opp > 7) { setErr("In 8-ball, only one player can score more than 7."); return; }
    if (my === opp) { setErr("Scores can't be tied — one side has to win the game."); return; }
    void saveGameResult({ myPoints: my, oppPoints: opp, gameWinner: my > opp ? "me" : "opponent" });
  };

  const recordRackWin = (who) => { setBetError(""); void saveGameResult({ gameWinner: who }); };

  const openGameEditor = (game) => {
    if (!game?.id) return;
    setEditingGameResultId(game.id);
    setEditingGameMyPoints(game.myPoints == null ? "" : String(game.myPoints));
    setEditingGameOpponentPoints(game.oppPoints == null ? "" : String(game.oppPoints));
    setEditingGameWinner(game.winner === "opponent" ? "opponent" : "me");
    setErr("");
  };

  const requestGameEditor = (game) => {
    if (!game?.id) return;
    if (editingGameResultId && editingGameResultId !== game.id) {
      const currentGame = gameLog.find(item => item.id === editingGameResultId);
      if (currentGame) {
        const hasUnsavedChanges = scoreLimit !== null
          ? editingGameMyPoints !== (currentGame.myPoints == null ? "" : String(currentGame.myPoints))
            || editingGameOpponentPoints !== (currentGame.oppPoints == null ? "" : String(currentGame.oppPoints))
          : editingGameWinner !== (currentGame.winner === "opponent" ? "opponent" : "me");
        if (hasUnsavedChanges) {
          setPendingEditGame({ action: "edit", game });
          return;
        }
      }
    }
    openGameEditor(game);
  };

  const applyPendingGameNavigation = (pending) => {
    if (!pending) return;
    setPendingEditGame(null);
    if (pending.action === "edit") {
      openGameEditor(pending.game);
      return;
    }
    setEditingGameResultId(null);
    setExpandedGameResultId(pending.expandedGameKey);
  };

  const saveAndContinueGameNavigation = async () => {
    const currentGame = gameLog.find(item => item.id === editingGameResultId);
    if (!currentGame || !pendingEditGame) return;
    const pending = pendingEditGame;
    const saved = await saveEditedGameResult(currentGame);
    if (saved) applyPendingGameNavigation(pending);
    else setPendingEditGame(null);
  };

  const requestGameRowNavigation = (game, gameKey) => {
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const nextExpandedKey = expandedGameResultId === gameKey ? null : gameKey;
    if (editingGameResultId) {
      const currentGame = gameLog.find(item => item.id === editingGameResultId);
      if (currentGame) {
        const hasUnsavedChanges = scoreLimit !== null
          ? editingGameMyPoints !== (currentGame.myPoints == null ? "" : String(currentGame.myPoints))
            || editingGameOpponentPoints !== (currentGame.oppPoints == null ? "" : String(currentGame.oppPoints))
          : editingGameWinner !== (currentGame.winner === "opponent" ? "opponent" : "me");
        if (hasUnsavedChanges) {
          setPendingEditGame({ action: "row", game, expandedGameKey: nextExpandedKey });
          return;
        }
      }
    }
    setExpandedGameResultId(nextExpandedKey);
    if (editingGameResultId) setEditingGameResultId(null);
  };

  const saveEditedGameResult = async (game) => {
    if (savingResultRef.current || !game?.id) return;
    let myPoints = null;
    let opponentPoints = null;
    let gameWinner = editingGameWinner;
    if (scoreLimit !== null) {
      const myText = editingGameMyPoints.trim();
      const opponentText = editingGameOpponentPoints.trim();
      if (!/^\d+$/.test(myText) || !/^\d+$/.test(opponentText)) {
        setErr("Enter a nonnegative whole-number score for both players.");
        return false;
      }
      myPoints = Number(myText);
      opponentPoints = Number(opponentText);
      if (!Number.isInteger(myPoints) || !Number.isInteger(opponentPoints) || myPoints < 0 || opponentPoints < 0 || myPoints > scoreLimit || opponentPoints > scoreLimit || myPoints === opponentPoints) {
        setErr(`Scores must be whole numbers from 0 to ${scoreLimit}, and cannot be tied.`);
        return false;
      }
      if (isEightBall && myPoints > 7 && opponentPoints > 7) {
        setErr("In 8-ball, only one player can score more than 7.");
        return false;
      }
      gameWinner = myPoints > opponentPoints ? "me" : "opponent";
    }
    if (!["me", "opponent"].includes(gameWinner)) {
      setErr("Choose the winner of this game.");
      return false;
    }
    savingResultRef.current = true;
    setSavingResult(true);
    setErr("");
    try {
      const updated = await db.updatePracticeGameResult({
        practiceGameId: session.gameId,
        resultId: game.id,
        myPoints,
        opponentPoints,
        winner: gameWinner,
      });
      if (!updated?.result) throw new Error("The game result could not be updated. Please retry.");
      const correctedGameLog = (session.gameLog ?? []).map(item => item.id === game.id ? {
        ...item,
        myPoints: updated.result.my_points,
        oppPoints: updated.result.opponent_points,
        winner: updated.result.winner,
        resultStatus: updated.result.result_status ?? "scored",
      } : item);
      const correctedTarget = session.scoringMethod === "race_to_points"
        ? null
        : session.scoringMethod === "best_of_games" ? Math.floor(Number(session.x) / 2) + 1
          : session.scoringMethod === "single_game" ? 1 : Number(session.x);
      const myReached = session.scoringMethod === "race_to_points"
        ? Number(updated.my_score) >= Number(session.myRating)
        : Number(updated.my_score) >= correctedTarget;
      const opponentReached = session.scoringMethod === "race_to_points"
        ? Number(updated.opponent_score) >= Number(session.opponentRating)
        : Number(updated.opponent_score) >= correctedTarget;
      const lastGameWinner = correctedGameLog.filter(item => item.resultStatus !== "unscored").slice(-1)[0]?.winner ?? null;
      let correctedWinner = myReached && opponentReached ? lastGameWinner
        : myReached ? "me" : opponentReached ? "opponent" : null;
      let completion = null;
      if (myReached || opponentReached) {
        // Editing after Undo can bring an open match back to its target.
        // Re-run the same authoritative completion path used when recording a game.
        completion = await db.finishPracticeGame(session.gameId);
        if (!completion?.completed_at) {
          throw new Error("The corrected score was saved, but the match could not be finalized. Refresh Practice and try again.");
        }
        if (completion.winner) {
          correctedWinner = session.viewerPerspective === "shared"
            ? (completion.winner === "me" ? "opponent" : "me")
            : completion.winner;
        }
      }
      setSession(current => ({
        ...current,
        myScore: updated.my_score,
        opponentScore: updated.opponent_score,
        closedWinner: correctedWinner,
        matchOutcome: correctedWinner ? "current_score" : null,
        dnoProgressionEnded: current.betMode === "double_or_nothing" && completion?.dno_progression_ended === true,
        dnoProgressionAmount: completion?.dno_progression_result ?? current.dnoProgressionAmount ?? null,
        gameLog: correctedGameLog,
      }));
      setEditingGameResultId(null);
      return true;
    } catch (error) {
      setErr(error?.message || "The game result could not be updated. Please retry.");
      return false;
    } finally {
      savingResultRef.current = false;
      setSavingResult(false);
    }
  };

  const undoLastGame = async () => {
    if (gameLog.length === 0 || savingResultRef.current) return;
    savingResultRef.current = true;
    setErr(""); setSavingResult(true);
    try {
      const undone = await db.undoLastPracticeGameResult(session.gameId);
      if (!undone) throw new Error("The last game could not be undone. Please retry.");
      setSession(s => ({
        ...s,
        myScore: undone.my_score,
        opponentScore: undone.opponent_score,
        closedWinner: null,
        matchOutcome: null,
        dnoProgressionEnded: false,
        gameLog: (s.gameLog ?? []).slice(0, -1),
      }));
    } catch (error) {
      setErr(error?.message || "The last game could not be undone. Please retry.");
    } finally {
      savingResultRef.current = false;
      setSavingResult(false);
    }
  };

  const beginEndMatch = () => {
    setErr("");
    // A naturally completed non-DNO match already has an authoritative winner
    // and completion record. Return to the completed-match flow directly;
    // the early-ending decision screen is only for matches whose completion
    // condition has not yet been reached. DNO keeps its separate progression
    // decision flow even after an individual match is complete.
    if (winner && session.betMode !== "double_or_nothing") {
      onDone({
        ...session,
        myScore,
        opponentScore: oppScore,
        winner,
        matchOutcome: session.matchOutcome ?? "current_score",
        alreadyCompleted: true,
        completedAt: session.completedAt ?? new Date().toISOString(),
        gameLog,
      });
      return;
    }
    setEndFlowStep(winner ? "match" : "game");
  };

  const endCurrentGame = async (withScore) => {
    if (savingResult || recordStatus !== "ready" || !session.gameId) return;
    if (withScore) {
      let gameWinner = endGameWinner;
      let myPoints = null;
      let opponentPoints = null;
      if (isEightBall) {
        const myText = myPts.trim();
        const opponentText = oppPts.trim();
        if (!/^\d+$/.test(myText) || !/^\d+$/.test(opponentText)) {
          setErr("Enter both players' scores to end this game with scoring.");
          return;
        }
        myPoints = Number(myText);
        opponentPoints = Number(opponentText);
        if (!Number.isInteger(myPoints) || !Number.isInteger(opponentPoints) || myPoints < 0 || opponentPoints < 0 || myPoints === opponentPoints) {
          setErr("Enter two different nonnegative whole-number scores.");
          return;
        }
        if (myPoints > 15 || opponentPoints > 15 || (myPoints > 7 && opponentPoints > 7)) {
          setErr("In 8-ball, scores must be 0–15 and only one player can score more than 7.");
          return;
        }
        gameWinner = myPoints > opponentPoints ? "me" : "opponent";
      }
      const saved = await saveGameResult({ myPoints, oppPoints: opponentPoints, gameWinner });
      if (!saved) return;
    } else {
      savingResultRef.current = true;
      setSavingResult(true);
      setErr("");
      try {
        const saved = await db.recordUnscoredPracticeGameResult(session.gameId);
        if (!saved?.result) throw new Error("The unscored game could not be saved. Please try again.");
        setSession(current => ({
          ...current,
          gameLog: [...(current.gameLog ?? []), {
            id: saved.result.id, gameNumber: saved.result.game_number,
            myPoints: null, oppPoints: null, winner: null, resultStatus: "unscored",
          }],
          myPts: "", oppPts: "",
        }));
      } catch (error) {
        setErr(error?.message || "The unscored game could not be saved. Please try again.");
        return;
      } finally {
        savingResultRef.current = false;
        setSavingResult(false);
      }
    }
    setEndFlowStep("match");
  };

  const closeMatchWithDecision = async (decision) => {
    if (savingResult || recordStatus !== "ready" || !session.gameId) return;
    if (decision === "current_score" && myScore === oppScore) {
      setErr("The score is tied. Choose End as a Draw instead.");
      return;
    }
    savingResultRef.current = true;
    setSavingResult(true);
    setErr("");
    try {
      const result = await db.finishPracticeMatch(session.gameId, decision);
      if (!result?.completed_at) throw new Error("The match could not be closed. Your saved games and shot history remain intact.");
      setEndFlowStep(null);
      const matchWinner = result.winner ?? null;
      const completedAt = result.completed_at || new Date().toISOString();
      if (session.betMode === "double_or_nothing" && session.dnoProgressionId) {
        // Closing a single match is not the same as ending the shared DNO
        // progression. Keep the progression active until a participant uses
        // the explicit End Double or Nothing action.
        if (decision === "draw") {
          setSession(current => ({ ...current, matchOutcome: "draw", closedWinner: null, alreadyCompleted: true, completedAt }));
        } else {
          setSession(current => ({ ...current, matchOutcome: decision, closedWinner: matchWinner, dnoProgressionAmount: result.dno_progression_result ?? null, alreadyCompleted: true, completedAt }));
        }
        return;
      }
      onDone({ ...session, myScore, opponentScore: oppScore, winner: matchWinner,
        matchOutcome: decision, alreadyCompleted: true, completedAt, gameLog });
    } catch (error) {
      setErr(error?.message || "The match could not be closed. Please try again.");
    } finally {
      savingResultRef.current = false;
      setSavingResult(false);
    }
  };

  const finish = beginEndMatch;

  const endDno = async () => {
    if (savingResult || !session.dnoProgressionId) return;
    setSavingResult(true);
    setErr("");
    endingDnoRef.current = true;
    try {
      const ended = await db.endDnoProgression(session.dnoProgressionId);
      if (!ended || ended.status !== "ended") {
        throw new Error("The DNO progression did not confirm that it ended. Please try again.");
      }
      // The database operation closes all matches in this progression and
      // preserves their results. The parent returns directly to Practice.
      await onDnoEnded?.(ended);
    } catch (error) {
      endingDnoRef.current = false;
      setErr(error?.message || "The Double or Nothing progression could not be ended. Please try again.");
    } finally {
      setSavingResult(false);
    }
  };

  const continueDno = async () => {
    if (savingResult || !session.dnoProgressionId || !["me", "opponent", null].includes(winner)) return;
    setSavingResult(true);
    setErr("");
    try {
      const saved = await db.finishPracticeGame(session.gameId);
      if (!saved) throw new Error("The completed DNO match could not be saved. Please try again.");
      const progressionAmount = saved?.dno_progression_result ?? session.dnoProgressionAmount ?? null;
      onContinueDno?.({
        ...session,
        betAmount: String(progressionAmount != null && Number(progressionAmount) !== 0
          ? Math.abs(Number(progressionAmount))
          : Number(session.dnoStartingAmount ?? session.betAmount ?? 0)),
        dnoProgressionAmount: progressionAmount,
        myScore,
        opponentScore: oppScore,
        winner,
        gameLog,
        completedAt: new Date().toISOString(),
        alreadyCompleted: true,
        gameId: null,
      });
    } catch (error) {
      setErr(error?.message || "The DNO match could not be completed. Please try again.");
    } finally {
      setSavingResult(false);
    }
  };

  const endMatchAsIs = async () => {
    if (savingResult || recordStatus !== "ready" || !session.gameId) return;
    setSavingResult(true);
    setErr("");
    try {
      const saved = await db.finishPracticeGame(session.gameId);
      if (!saved) throw new Error("The match could not be ended. Your scores and shot history are still saved; please try again.");
      setShowEndMatchOptions(false);
      if (session.betMode === "double_or_nothing" && session.dnoProgressionId) {
        onDnoEnded?.();
        return;
      }
      onDone({ ...session, myScore, opponentScore: oppScore, winner: null, gameLog, completedAt: new Date().toISOString() });
    } catch (error) {
      setErr(error?.message || "The match could not be ended. Please try again.");
    } finally {
      setSavingResult(false);
    }
  };

  return (
    <>
      <PageHeader title="Practice" subtitle={`${gameTypeLabel(session.gameType)} · ${scoringMethodLabel(session.scoringMethod)}`} />
      <div className="tab-content">

        {recordStatus === "checking" && <div className="card"><Loader /><div className="card__title">Preparing your practice game…</div></div>}
        {recordStatus === "error" && (
          <div className="card">
            <div className="error-msg">{recordError}</div>
            <button className="btn-secondary" style={{marginTop:10}} onClick={() => { setRecordStatus("checking"); setRecordAttempt(n => n + 1); }}>Retry</button>
          </div>
        )}
        {recordStatus === "ready" && session.practiceType === "opponent" && session.opponentType === "manual" && session.opponentId && (
          <div className="card" style={{marginBottom:10}}>
            <div className="card__title">Opponent Account</div>
            <div style={{fontSize:11,color:"#999",marginTop:4}}>
              To share this match and prior history with the other account, connect using your Account Code in My Profile.
            </div>
          </div>
        )}

        <div className="play-tally">
          <div className="play-tally__side">
            <div className="play-tally__name">You</div>
            <button type="button" className="play-tally__score play-tally__score-button" aria-label="View practice scoresheet" disabled={recordStatus !== "ready"} onClick={() => setShowScoresheet(true)}>{myScore}</button>
            <div className="play-tally__target">{session.scoringMethod === "race_to_points"
              ? (Math.max(0, myTargetDisplay - myScore) === 0 ? "Rating reached" : `${Math.max(0, myTargetDisplay - myScore)} balls to rating`)
              : `of ${myTargetDisplay}`}</div>
            {!isEightBall && !winner && <button className="btn-primary" style={{marginTop:8,padding:"8px 10px",fontSize:11}} disabled={savingResult || recordStatus !== "ready"} onClick={() => recordRackWin("me")}>Record Rack Win</button>}
          </div>
          <div className="play-tally__vs">vs</div>
          <div className="play-tally__side">
            <div className="play-tally__name">{session.opponentName}</div>
            <button type="button" className="play-tally__score play-tally__score-button" aria-label="View practice scoresheet" onClick={() => setShowScoresheet(true)}>{oppScore}</button>
            <div className="play-tally__target">{session.scoringMethod === "race_to_points"
              ? (Math.max(0, oppTarget - oppScore) === 0 ? "Rating reached" : `${Math.max(0, oppTarget - oppScore)} balls to rating`)
              : `of ${oppTarget}`}</div>
            {!isEightBall && !winner && <button className="btn-primary" style={{marginTop:8,padding:"8px 10px",fontSize:11}} disabled={savingResult || recordStatus !== "ready"} onClick={() => recordRackWin("opponent")}>Record Rack Win</button>}
          </div>
          {recordStatus === "ready" && session.practiceType === "opponent" && (
            <div className="play-tally__wager">
              <div className="play-tally__wager-heading">
                {betMode === "double_or_nothing" ? (
                  <div className="play-tally__dno-amounts">
                    {(() => {
                      const viewerProgression = session.dnoProgressionOwnerProfileId &&
                        String(session.dnoProgressionOwnerProfileId) !== String(profile?.id ?? "")
                          ? -Number(session.dnoProgressionAmount ?? 0)
                          : Number(session.dnoProgressionAmount ?? 0);
                      const status = viewerProgression > 0 ? "up" : viewerProgression < 0 ? "down" : "even";
                      const statusLabel = status === "up" ? "Up" : status === "down" ? "Down" : "Even";
                      const nextAmount = nextDnoWagerAmount({
                        progressionAmount: session.dnoProgressionAmount,
                        startingAmount: session.dnoStartingAmount,
                        fallbackAmount: session.betAmount ?? betAmount ?? 0,
                      });
                      const viewerAmount = viewerProgression > 0 ? nextAmount : viewerProgression < 0 ? -nextAmount : 0;
                      const amountText = viewerAmount > 0
                        ? formatPracticeCurrency(viewerAmount, true) + " or $0.00"
                        : "$0.00 or " + formatPracticeCurrency(viewerAmount, true);
                      const statusColor = status === "up" ? "#5FCF9E" : status === "down" ? PRACTICE_LOSS_COLOR : "#A3A3A3";
                      const dnoTextStyle = { color: statusColor, fontFamily: "Arial, sans-serif", fontSize: 12, lineHeight: 1.25, fontWeight: 800 };
                      return (
                        <>
                          <span style={dnoTextStyle}>
                            {statusLabel}: {formatPracticeCurrency(viewerProgression, true)}
                          </span>
                          <span style={dnoTextStyle}>Double or Nothing for: {amountText}</span>
                        </>
                      );
                    })()}
                  </div>
                ) : (
                  <strong>Single Wager · Current amount: {formatPracticeCurrency(session.effectiveBetAmount ?? betAmount ?? 0)}</strong>
                )}
              </div>
              {betError && <div className="error-msg">{betError}</div>}
            </div>
          )}
          {recordStatus === "ready" && !isEightBall && !winner && (
            <div style={{marginTop:10,width:"100%"}}>
              <button type="button" className="btn-secondary" style={{width:"100%"}} aria-expanded={showActiveRackTracker}
                onClick={() => setShowActiveRackTracker(value => !value)}>
                {showActiveRackTracker ? "Hide Track a Rack" : "Track a Rack"}
              </button>
              {showActiveRackTracker && (
                <div className="practice-game-history__details" style={{marginTop:8}}>
                  {myPlayer ? (
                    <SharedRackTracker contextType="practice_game" contextId={session.gameId} setNum={gameLog.length + 1}
                      players={[{ ...myPlayer, teamId: null }, ...(opponentPlayer ? [{ ...opponentPlayer, teamId: null }] : [])]}
                      gameType={session.gameType} sharedPracticeMode={session.sharedPracticeMode === true} />
                  ) : (
                    <div className="dash-empty">You can track your own practice shots without linking a league player profile.</div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>


        {isEightBall && !winner && (
          <div className="card">
            <div className="card__title">Record This Game's Score</div>
            <div className="practice-score-entry">
              <label className="field practice-score-entry__field"><span className="form-label">You</span>
                <PracticeScorePicker value={myPts} options={[{ value: "", label: "Select score" }, ...scoreOptions(oppPts).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateCurrentScore("myPts", value)} ariaLabel="Your score" />
              </label>
              <div className="practice-score-entry__separator">–</div>
              <label className="field practice-score-entry__field"><span className="form-label">{session.opponentName}</span>
                <PracticeScorePicker value={oppPts} options={[{ value: "", label: "Select score" }, ...scoreOptions(myPts).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateCurrentScore("oppPts", value)} ariaLabel={`${session.opponentName} score`} />
              </label>
            </div>
            {err && <div className="error-msg" style={{marginTop:8}}>{err}</div>}
            <button type="button" className="btn-secondary" style={{marginTop:10,width:"100%"}} aria-expanded={showActiveRackTracker}
              onClick={() => setShowActiveRackTracker(value => !value)}>
              {showActiveRackTracker ? "Hide Track a Rack" : "Track a Rack"}
            </button>
            {showActiveRackTracker && (
              <div className="practice-game-history__details" style={{marginTop:8}}>
                {myPlayer ? (
                  <SharedRackTracker contextType="practice_game" contextId={session.gameId} setNum={gameLog.length + 1}
                    players={[{ ...myPlayer, teamId: null }, ...(opponentPlayer ? [{ ...opponentPlayer, teamId: null }] : [])]}
                    gameType={session.gameType} sharedPracticeMode={session.sharedPracticeMode === true} />
                ) : (
                  <div className="dash-empty">You can track your own practice shots without linking a league player profile.</div>
                )}
                {session.opponentType === "manual" && !opponentPlayer && (
                  <div className="dash-empty" style={{marginTop:6}}>Opponent shot tracking is available when the opponent has linked their app account.</div>
                )}
              </div>
            )}
            <button className="btn-primary" style={{marginTop:10}} onClick={() => pendingFinalization ? void saveGameResult() : recordGame()} disabled={savingResult || recordStatus !== "ready"}>{savingResult ? "Saving…" : pendingFinalization ? "Retry Match Completion" : "Submit Game Score"}</button>
            {gameLog.length > 0 && <button className="btn-secondary" style={{marginTop:8,background:"#404040",color:"#F2F2F2",borderColor:"#555555"}} onClick={undoLastGame} disabled={savingResult}>{savingResult ? "Saving…" : "Undo Last Game"}</button>}
          </div>
        )}

        {err && winner && (
          <div className="error-msg" role="alert" style={{marginTop:10}}>{err}</div>
        )}
        {winner && (
          <div className="card" style={{textAlign:"center",borderColor:"#1F6B4A",background:"#0F2D1F"}}>
            <Trophy size={22} color="#5FCF9E" style={{margin:"0 auto 8px"}}/>
            <div className="card__title" style={{color:"#5FCF9E"}}>
              {session.betMode === "double_or_nothing" && session.dnoProgressionId
                ? (winner === "me" ? "You won the last match for Double or Nothing" : `${session.opponentName} won the last match for Double or Nothing`)
                : (winner === "me" ? "You win!" : `${session.opponentName} wins!`)}
            </div>
            {session.betMode === "double_or_nothing" && session.dnoProgressionId && session.matchOutcome === "current_score" ? (
              session.nextDnoMatchId ? (
                <>
                  <div style={{fontSize:12,color:"#BDBDBD",marginTop:10}}>The other player has already started the next match in this Double or Nothing progression.</div>
                  <button className="btn-primary" style={{marginTop:12,width:"100%"}} onClick={() => onSwitchMatch?.(session.nextDnoMatchId)}>Go to Next Match</button>
                  <button className="btn-secondary" style={{marginTop:8,width:"100%"}} onClick={onReturnToPracticeHome}>Return to Practice</button>
                </>
              ) : session.dnoProgressionEnded ? (
                <div style={{fontSize:12,color:"#BDBDBD",marginTop:10}}>The Double or Nothing progression has ended.</div>
              ) : (
                <>
                  {gameLog.length > 0 && (
                    <button className="btn-secondary" style={{marginTop:10,width:"100%",background:"#404040",color:"#F2F2F2",borderColor:"#555555"}} disabled={savingResult}
                      onClick={() => {
                        const latestGame = gameLog[gameLog.length - 1];
                        if (!latestGame) return;
                        setExpandedGameResultId(latestGame.id);
                        requestGameEditor(latestGame);
                        gameHistoryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}>
                      Edit Last Game
                    </button>
                  )}
                  <button className="btn-primary" style={{marginTop:10}} onClick={continueDno} disabled={recordStatus !== "ready" || savingResult}>
                    {savingResult ? "Saving…" : "Continue Double or Nothing"}
                  </button>
                  <button className="btn-secondary" style={{marginTop:8,background:"#F87171",color:"#171717",borderColor:"#F87171"}} onClick={endDno} disabled={recordStatus !== "ready" || savingResult}>
                    {savingResult ? "Saving…" : "End Double or Nothing"}
                  </button>
                </>
              )
            ) : (
              <button className="btn-primary" style={{marginTop:10}} onClick={beginEndMatch} disabled={recordStatus !== "ready" || savingResult}>End Match</button>
            )}
          </div>
        )}

        {session.matchOutcome === "draw" && session.betMode === "double_or_nothing" && session.dnoProgressionId && (
          <div className="card" style={{textAlign:"center",borderColor:"#8A8A8A"}}>
            <div className="card__title">Match ended in a draw</div>
            <div style={{fontSize:12,color:"#BDBDBD",marginTop:6}}>The progression amount is unchanged. Continue the same progression or end it and lock in the final amount.</div>
            <button className="btn-primary" style={{marginTop:12}} onClick={continueDno} disabled={savingResult}>Continue Double or Nothing</button>
            <button className="btn-secondary" style={{marginTop:8,background:"#F87171",color:"#171717",borderColor:"#F87171"}} onClick={endDno} disabled={savingResult}>End Double or Nothing</button>
          </div>
        )}

        {gameLog.length > 0 && (
          <div className="card practice-game-history" ref={gameHistoryRef} style={{scrollMarginTop:16}}>
            <div className="card__title">Games Played - Current Match</div>
            <div className="practice-game-history__list">
              {gameLog.map((game, index) => {
                const gameKey = game.id ?? `game-${game.gameNumber ?? index + 1}`;
                const gameNumber = game.gameNumber ?? index + 1;
                const expanded = expandedGameResultId === gameKey;
                const hasScore = game.myPoints != null || game.oppPoints != null;
                const resultLabel = game.resultStatus === "unscored" ? "Unscored" : game.winner === "me" ? "Won" : game.winner === "opponent" ? "Lost" : "—";
                return (
                  <div className="practice-game-history__item" key={gameKey}>
                    <button type="button" className="practice-game-history__trigger practice-match-history__trigger"
                      aria-expanded={expanded}
                      onClick={() => requestGameRowNavigation(game, gameKey)}>
                      <span className="practice-game-history__game">Game {gameNumber}</span>
                      <span className="practice-game-history__score">
                        {game.resultStatus === "unscored" ? "No score recorded" : hasScore ? `${game.myPoints ?? 0} – ${game.oppPoints ?? 0}` : "Rack win"}
                      </span>
                      <span className={`practice-game-history__outcome${resultLabel === "Won" ? " is-won" : resultLabel === "Lost" ? " is-lost" : ""}`}>{resultLabel}</span>
                      <span className={`practice-game-history__chevron${resultLabel === "Won" ? " is-won" : resultLabel === "Lost" ? " is-lost" : ""}`}>{expanded ? "Hide details −" : "View details +"}</span>
                    </button>
                    {expanded && (
                      <div className="practice-game-history__details">
                        {editingGameResultId === game.id ? (
                          <div className="practice-game-history__editor" role="group" aria-label={`Edit game ${gameNumber} result`}>
                            <div className="card__title">Edit Game {gameNumber} Result</div>
                            {scoreLimit !== null ? (
                              <><div className="practice-score-entry">
                                <label className="field practice-score-entry__field">
                                  <span className="form-label">You</span>
                                  <PracticeScorePicker value={editingGameMyPoints} options={[{ value: "", label: "Select score" }, ...scoreOptions(editingGameOpponentPoints).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateEditedScore("me", value)} ariaLabel={`Your corrected score for game ${gameNumber}`} />
                                </label>
                                <div className="practice-score-entry__separator">–</div>
                                <label className="field practice-score-entry__field">
                                  <span className="form-label">{session.opponentName}</span>
                                  <PracticeScorePicker value={editingGameOpponentPoints} options={[{ value: "", label: "Select score" }, ...scoreOptions(editingGameMyPoints).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateEditedScore("opponent", value)} ariaLabel={`Opponent corrected score for game ${gameNumber}`} />
                                </label>
                              </div>
</>                            ) : (
                              <label className="field">
                                <span className="form-label">Game winner</span>
                                <select className="input practice-select-control" value={editingGameWinner} onChange={event => setEditingGameWinner(event.target.value)}>
                                  <option value="me">You</option>
                                  <option value="opponent">{session.opponentName}</option>
                                </select>
                              </label>
                            )}
                            <div className="practice-game-history__editor-actions">
                              <button type="button" className="btn-primary" onClick={() => saveEditedGameResult(game)} disabled={savingResult}>
                                {savingResult ? "Saving…" : "Save Changes"}
                              </button>
                              <button type="button" className="btn-secondary" onClick={() => setEditingGameResultId(null)} disabled={savingResult}>Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <button type="button" className="btn-secondary" style={{marginBottom:10,background:"#404040",color:"#F2F2F2",borderColor:"#555555"}} disabled={savingResult}
                            onClick={() => requestGameEditor(game)}>
                            Edit Game Result
                          </button>
                        )}
                        <div className="card__title">Track a Rack</div>
                        {myPlayer ? (
                          <SharedRackTracker contextType="practice_game" contextId={session.gameId} setNum={gameNumber}
                            players={[{ ...myPlayer, teamId: null }, ...(opponentPlayer ? [{ ...opponentPlayer, teamId: null }] : [])]}
                            gameType={session.gameType} sharedPracticeMode={session.sharedPracticeMode === true} />
                        ) : (
                          <div className="dash-empty">Shot tracking is unavailable until your player profile is linked.</div>
                        )}
                        {session.opponentType === "manual" && !opponentPlayer && (
                          <div className="dash-empty" style={{marginTop:6}}>Opponent shot tracking is available when the opponent has linked their app account.</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {session.betMode === "double_or_nothing" && session.dnoProgressionId && (
          <div className="card practice-game-history">
            <div className="card__title">Matches Played</div>
            {dnoMatchHistoryLoading ? (
              <div className="practice-game-history__empty">Loading previous matches…</div>
            ) : dnoMatchHistory.length === 0 ? (
              <div className="practice-game-history__empty">Completed matches in this Double or Nothing progression will appear here.</div>
            ) : (
              <div className="practice-game-history__list">
                {dnoMatchHistory.map((match, index) => {
                  const matchId = String(match.id);
                  const expanded = expandedDnoMatchId === matchId;
                  const matchWinner = match.winner === "me" ? "Won" : match.winner === "opponent" ? "Lost" : "Draw";
                  const before = Number(match.dno_earned_before ?? 0);
                  const after = match.dno_earned_after == null
                    ? (match.dno_match_outcome === "interrupted" ? Number(match.dno_progression_result ?? before) : before)
                    : Number(match.dno_earned_after);
                  // DNO progression amounts are stored from the progression creator's
                  // perspective. Use this viewer's match outcome to determine the sign.
                  const netChange = after - before;
                  const matchAmount = Math.abs(netChange);
                  const viewerNetChange = matchWinner === "Won"
                    ? matchAmount
                    : matchWinner === "Lost"
                      ? -matchAmount
                      : 0;
                  const financial = viewerNetChange > 0
                    ? `+$${viewerNetChange.toFixed(2)}`
                    : viewerNetChange < 0
                      ? `-$${Math.abs(viewerNetChange).toFixed(2)}`
                      : "$0.00";
                  return (
                    <div className="practice-game-history__item" key={matchId}>
                      <button type="button" className="practice-game-history__trigger practice-match-history__trigger"
                        aria-expanded={expanded}
                        onClick={() => setExpandedDnoMatchId(current => current === matchId ? null : matchId)}>
                        <span className="practice-game-history__game">Match {index + 1}</span>
                        <span className="practice-game-history__score">{match.my_score ?? 0} – {match.opponent_score ?? 0}</span>
                        <span className={`practice-match-history__result${matchWinner === "Won" ? " is-won" : matchWinner === "Lost" ? " is-lost" : ""}`}>{matchWinner} {financial}</span>
                        <span className={`practice-game-history__chevron${matchWinner === "Won" ? " is-won" : matchWinner === "Lost" ? " is-lost" : ""}`}>{expanded ? "Hide games −" : "View games +"}</span>
                      </button>
                      {expanded && (
                        <div className="practice-game-history__details">
                          <div className="practice-match-history__games-title">Games in this match</div>
                          {match.results?.length ? match.results.map((game, gameIndex) => {
                            const scored = game.my_points != null || game.opponent_points != null;
                            const outcome = game.winner === "me" ? "Won" : game.winner === "opponent" ? "Lost" : "—";
                            return (
                              <div className="practice-match-history__game-row" key={game.id ?? game.game_number ?? gameIndex}>
                                <span>Game {game.game_number ?? gameIndex + 1}</span>
                                <strong>{scored ? `${game.my_points ?? 0} – ${game.opponent_points ?? 0}` : "Rack win"}</strong>
                                <span className={outcome === "Won" ? "is-won" : outcome === "Lost" ? "is-lost" : ""}>{outcome}</span>
                              </div>
                            );
                          }) : <div className="practice-game-history__empty">No individual game scores were saved for this match.</div>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}


        {showReturnToSetupConfirm && (
          <div style={{position:"fixed",inset:0,zIndex:1200,background:"rgba(0,0,0,.78)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
            <div className="card" role="dialog" aria-modal="true" aria-labelledby="practice-return-setup-title"
              style={{width:"100%",maxWidth:420,border:"1px solid #555",boxShadow:"0 18px 60px rgba(0,0,0,.55)"}}>
              <div className="card__title" id="practice-return-setup-title">Return to Setup?</div>
              <div style={{fontSize:13,lineHeight:1.5,color:"#BDBDBD",margin:"8px 0 16px"}}>
                Your unfinished match and saved game results will be kept. You can resume the match later from Practice. Nothing will be deleted.
              </div>
              <div style={{display:"grid",gap:8}}>
                <button type="button" className="btn-primary" style={{width:"100%",minHeight:44}}
                  onClick={() => { setShowReturnToSetupConfirm(false); onBack(); }} disabled={savingResult}>
                  Return to Setup
                </button>
                <button type="button" className="btn-secondary" style={{width:"100%",minHeight:44}}
                  onClick={() => setShowReturnToSetupConfirm(false)} disabled={savingResult}>
                  Stay in Match
                </button>
              </div>
            </div>
          </div>
        )}

        {pendingEditGame && (
          <div style={{position:"fixed",inset:0,zIndex:1100,background:"rgba(0,0,0,.78)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
            <div className="card" role="dialog" aria-modal="true" aria-labelledby="practice-edit-switch-title" style={{width:"100%",maxWidth:420,border:"1px solid #555",boxShadow:"0 18px 60px rgba(0,0,0,.55)"}}>
              <div className="card__title" id="practice-edit-switch-title">Unsaved Game Changes</div>
              <div style={{fontSize:13,lineHeight:1.5,color:"#BDBDBD",margin:"8px 0 16px"}}>
                Game {gameLog.find(item => item.id === editingGameResultId)?.gameNumber ?? ""} has unsaved changes. {pendingEditGame.action === "edit" ? `Save or discard them before editing Game ${pendingEditGame.game.gameNumber}.` : "Save or discard them before leaving this game."}
              </div>
              <div style={{display:"grid",gap:8}}>
                <button type="button" className="btn-primary" style={{width:"100%",minHeight:44}} onClick={saveAndContinueGameNavigation} disabled={savingResult}>
                  Save Changes
                </button>
                <button type="button" className="btn-secondary" style={{width:"100%",minHeight:44}} onClick={() => applyPendingGameNavigation(pendingEditGame)} disabled={savingResult}>
                  Discard Changes
                </button>
                <button type="button" className="btn-secondary" style={{width:"100%",minHeight:44}} onClick={() => setPendingEditGame(null)} disabled={savingResult}>
                  Stay Here
                </button>
              </div>
            </div>
          </div>
        )}

        {session.practiceType === "opponent" && recordStatus === "ready" && !winner && (
          <div className="card practice-session-actions">
            <div className="card__title">Match actions</div>
            <button type="button" className="btn-secondary" onClick={beginEndMatch} disabled={savingResult}>End Match</button>
          </div>
        )}
                <div className="card practice-session-actions practice-session-actions--navigation">
          <div className="card__title">Navigation</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
            <button className="btn-secondary" onClick={() => setShowReturnToSetupConfirm(true)} disabled={savingResult}>Back to Setup</button>
            <button className="btn-secondary" onClick={onReturnToPracticeHome} disabled={savingResult}>Back to Practice</button>
          </div>
        </div>
        {endFlowStep && (
          <div style={{position:"fixed",inset:0,zIndex:1000,background:"rgba(0,0,0,.78)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
            <div role="dialog" aria-modal="true" aria-label={endFlowStep === "game" ? "End current game" : "Choose match outcome"}
              className="card" style={{width:"100%",maxWidth:460,maxHeight:"90vh",overflowY:"auto",border:"1px solid #555",boxShadow:"0 18px 60px rgba(0,0,0,.55)"}}>
              {endFlowStep === "game" ? (
                <>
                  <div className="card__title">What should happen to the current game?</div>
                  <div style={{fontSize:12,color:"#BDBDBD",margin:"8px 0 14px"}}>This game will be closed now and cannot be resumed. Its Track a Rack details will stay attached to it.</div>
                  {isEightBall ? (
                    <div className="practice-score-entry">
                      <label className="field practice-score-entry__field"><span className="form-label">You</span>
                        <PracticeScorePicker value={myPts} options={[{ value: "", label: "Select score" }, ...scoreOptions(oppPts).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateCurrentScore("myPts", value)} ariaLabel="Your score" />
                      </label>
                      <div className="practice-score-entry__separator">–</div>
                      <label className="field practice-score-entry__field"><span className="form-label">{session.opponentName}</span>
                        <PracticeScorePicker value={oppPts} options={[{ value: "", label: "Select score" }, ...scoreOptions(myPts).map(score => ({ value: String(score), label: String(score) }))]} onChange={value => updateCurrentScore("oppPts", value)} ariaLabel={`${session.opponentName} score`} />
                      </label>
                    </div>
                  ) : (
                    <label className="field" style={{marginTop:8}}>
                      <span className="form-label">Who won this game?</span>
                      <select className="input practice-select-control" value={endGameWinner} onChange={event => setEndGameWinner(event.target.value)}>
                        <option value="me">You</option>
                        <option value="opponent">{session.opponentName}</option>
                      </select>
                    </label>
                  )}
                  {err && <div className="error-msg" style={{marginTop:10}}>{err}</div>}
                  <button className="btn-primary" style={{marginTop:14}} onClick={() => endCurrentGame(true)} disabled={savingResult}>{savingResult ? "Saving…" : "End Game With Score"}</button>
                  <button className="btn-secondary" style={{marginTop:8}} onClick={() => endCurrentGame(false)} disabled={savingResult}>{savingResult ? "Saving…" : "End Game Without Scoring"}</button>
                  <button className="btn-secondary" style={{marginTop:8}} onClick={() => {setEndFlowStep("match");setErr("");}} disabled={savingResult}>No Additional Game in Progress</button>
                  <button className="btn-secondary" style={{marginTop:8}} onClick={() => {setEndFlowStep(null);setErr("");}} disabled={savingResult}>Cancel</button>
                </>
              ) : (
                <>
                  <div className="card__title">What should happen to the match?</div>
                  <div style={{fontSize:12,color:"#BDBDBD",margin:"8px 0 14px"}}>Current score: <strong>{myScore} – {oppScore}</strong>. This decision applies to the match, not to an individual game.</div>
                  {session.betMode === "double_or_nothing" && <div style={{fontSize:11,color:"#9FC4B4",marginBottom:12}}>A draw keeps the earned DNO amount unchanged. You can then choose whether to continue the progression or end it.</div>}
                  <button className="btn-secondary" style={{width:"100%"}} onClick={() => setEndFlowStep(null)} disabled={savingResult}>Keep Match Open</button>
                  <button className="btn-secondary" style={{width:"100%",marginTop:8}} onClick={() => closeMatchWithDecision("draw")} disabled={savingResult}>End Match as a Draw</button>
                  <button className="btn-primary" style={{width:"100%",marginTop:8}} onClick={() => closeMatchWithDecision("current_score")} disabled={savingResult || myScore === oppScore}>
                    {savingResult ? "Saving…" : "End Match Based on Current Score"}
                  </button>
                  {myScore === oppScore && <div style={{fontSize:11,color:"#999",marginTop:8}}>The score is tied. Choose a draw or keep the match open.</div>}
                  {err && <div className="error-msg" style={{marginTop:10}}>{err}</div>}
                  <button className="btn-secondary" style={{marginTop:8}} onClick={() => {setEndFlowStep(null);setErr("");}} disabled={savingResult}>Cancel</button>
                </>
              )}
            </div>
          </div>
        )}
        <div className="card practice-session-actions practice-session-actions--destructive">
          <div className="card__title">Delete Options</div>
          {session.betMode === "double_or_nothing" && session.dnoProgressionId && (
            <>
              <button className="btn-secondary" style={{background:"#F87171",color:"#171717",borderColor:"#F87171"}} onClick={() => onDeleteDnoProgression?.({ id: session.dnoProgressionId })} disabled={savingResult}>
                Delete Entire Double or Nothing History
              </button>
              <div className="practice-session-actions__hint">Permanently deletes the entire Double or Nothing progression and its attached match history.</div>
            </>
          )}
          <button className="btn-secondary" style={{marginTop:8,background:"#F87171",color:"#171717",borderColor:"#F87171"}} onClick={onDiscard} disabled={savingResult || recordStatus !== "ready"}>Discard Unfinished Match</button>
          <div className="practice-session-actions__hint">Permanently deletes this unfinished match, its saved game results, and Track a Rack shot details.</div>
        </div>
      </div>
    </>
  );
}

// ─── Step 6: done (save) ────────────────────────────────────────────────────
function DoneStep({ profile, session, onSaved }) {
  const [saving, setSaving] = useState(true);
  const [error, setError] = useState("");
  const saveResult = async () => {
    setSaving(true);
    setError("");
    try {
      if (session.alreadyCompleted) {
        onSaved();
        return;
      }
      const saved = session.gameId
        ? (session.practiceType === "opponent"
          ? await db.finishPracticeGame(session.gameId)
          : await db.updatePracticeGame(session.gameId, profile.id, practiceGameRow(profile, session)))
        : null;
      if (saved) {
        onSaved();
        return;
      }
      setError("The practice result could not be saved. Your shot log is still attached to this practice game; retry the result save.");
    } catch (saveError) {
      setError(saveError?.message || "The practice result could not be saved. Please retry.");
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => { saveResult(); }, []);
  return (
    <>
      <PageHeader title="Practice" hideBack />
      <div className="tab-content">
        {saving ? <Loader /> : (
          <div className="card">
            <div className="error-msg">{error}</div>
            <button className="btn-primary" style={{marginTop:10}} onClick={saveResult}>Retry Save</button>
          </div>
        )}
      </div>
    </>
  );
}

export const practiceCss = `
.practice-home-content{row-gap:8px!important;}.practice-home-content>.card{margin-bottom:0!important;}.practice-home-content>div[style*="margin-bottom"]{margin-bottom:0!important;}
.practice-app .tab-content{gap:8px;}.practice-app .tab-content:has(.play-tally){row-gap:8px;}.practice-app .tab-content:has(.play-tally)>.card{margin-block:0!important;}
.practice-choice-btn{width:100%;min-width:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;text-align:left;white-space:normal;gap:3px;padding:14px 18px;box-sizing:border-box;}\n.practice-choice-btn__label{font-size:13px;font-weight:700;line-height:1.25;color:#E0E0E0;}\n.practice-choice-btn__desc{font-size:10.5px;color:#9A9A9A;font-weight:500;line-height:1.35;overflow-wrap:anywhere;}\n.practice-identity-profile-link{font-size:11px;color:#8A8A8A;margin:0 0 14px;padding:9px 11px;border:1px solid #292929;border-radius:8px;background:#171717;}.practice-identity-profile-link a{color:#9FC4B4;text-decoration:underline;text-underline-offset:2px;}
.practice-opponent-edit,.practice-opponent-add{margin-top:10px;padding:10px;border:1px solid #343B37;border-radius:9px;background:#151A17;}
.practice-link-panel{width:100%;min-width:0;box-sizing:border-box;margin:8px 0 6px;padding:12px;border:1px solid #343B37;border-radius:10px;background:#151A17;display:flex;flex-direction:column;gap:8px;overflow:hidden;}
.practice-link-panel__title{margin:0;line-height:1.35;}
.practice-link-panel__help{font-size:11px;line-height:1.5;color:#A7B1AB;overflow-wrap:anywhere;}
.practice-claim-code-entry__help{font-size:11.5px;color:#9A9A9A;line-height:1.5;margin-top:4px;overflow-wrap:anywhere;}
.practice-claim-code-entry__help a{color:#9FC4B4;text-decoration:underline;text-decoration-color:#6F9F89;text-underline-offset:2px;}
.practice-claim-code-entry__help a:hover{color:#B7D2C6;}
.practice-claim-code-entry__help a:focus-visible{outline:2px solid #5FCF9E;outline-offset:2px;border-radius:2px;}
.practice-claim-code-entry__row{display:flex;align-items:stretch;gap:8px;margin-top:10px;min-width:0;}
.practice-claim-code-entry__input{flex:1 1 0;width:0;min-width:0;min-height:44px;padding:10px 12px;}
.practice-claim-code-entry__button{flex:0 0 auto;width:auto;min-width:104px;min-height:44px;padding:10px 16px;white-space:nowrap;}
.practice-link-panel__input{display:block;width:100%;max-width:100%;min-width:0;box-sizing:border-box;}
.practice-link-panel__results{width:100%;min-width:0;max-width:100%;box-sizing:border-box;margin:0;overflow:hidden;border:1px solid #343B37;border-radius:8px;}
.practice-link-panel__result{display:flex;width:100%;min-width:0;max-width:100%;box-sizing:border-box;align-items:center;gap:8px;padding:10px 12px;text-align:left;white-space:normal;}
.practice-link-panel__result .list-row__body{flex:1;min-width:0;overflow:hidden;}
.practice-link-panel__result .list-row__name,.practice-link-panel__result .list-row__sub{overflow-wrap:anywhere;word-break:break-word;}
.practice-link-panel__message{margin:0;line-height:1.45;overflow-wrap:anywhere;}
.practice-link-panel__actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;width:100%;min-width:0;margin-top:2px;}
.practice-link-panel__actions button{width:100%;min-width:0;box-sizing:border-box;padding:10px 8px;white-space:normal;line-height:1.25;}
@media(max-width:360px){.practice-link-panel{padding:10px;}.practice-link-panel__actions{gap:6px;}.practice-link-panel__actions button{font-size:11px;padding:9px 5px;}}
\n.practice-score-picker{position:relative;width:100%;}\n.practice-score-picker__trigger{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;text-align:left;cursor:pointer;font:inherit;color:inherit;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:10px;padding:10px 12px;box-sizing:border-box;}\n.practice-score-picker__chevron{color:#9FC4B4;font-size:13px;}\n.practice-score-picker__menu{position:absolute;z-index:30;left:0;right:0;top:calc(100% + 4px);max-height:220px;overflow-y:auto;background:#202020;border:1px solid #4A4A4A;border-radius:9px;box-shadow:0 8px 24px rgba(0,0,0,.45);padding:4px;}\n.practice-score-picker__option{display:block;width:100%;min-height:38px;padding:8px 12px;border:0;border-radius:6px;background:transparent;color:#E0E0E0;text-align:left;font:600 14px 'Archivo',sans-serif;cursor:pointer;}\n.practice-score-picker__option.is-selected{background:#254536;color:#B7D2C6;}\n.practice-score-picker__option:active{background:#315A46;}\n.practice-score-entry{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:10px;align-items:end;margin-top:6px;}
.practice-score-entry__field{min-width:0;}
.practice-score-entry__input{min-height:44px;font-size:16px;}
.practice-score-entry__separator{font-size:13px;color:#6A6A6A;padding-bottom:12px;}
@media (max-width:360px){.practice-score-entry{gap:6px;}.practice-score-entry__input{padding-left:9px;padding-right:9px;}}
.practice-history-button{width:100%;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;display:flex;align-items:center;gap:10px;padding:10px 0;text-align:left;}
.practice-scoresheet{margin:8px 0 12px;padding:12px;background:#141414;border:1px solid #333;border-radius:10px;display:flex;flex-direction:column;gap:12px;}
.practice-scoresheet__header{background:#0B3D2E;border-radius:8px;padding:12px;}
.practice-scoresheet__eyebrow,.practice-scoresheet__section-title{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:#9FC4B4;}
.practice-scoresheet__players{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:10px 0;}
.practice-scoresheet__players div{flex:1;display:flex;flex-direction:column;gap:4px;min-width:0;}
.practice-scoresheet__players div:last-child{text-align:right;}
.practice-scoresheet__players strong{font-size:11px;overflow-wrap:anywhere;color:#fff;}
.practice-scoresheet__players b{font-family:'JetBrains Mono',monospace;font-size:25px;color:#fff;}
.practice-scoresheet__players>span{font-size:10px;color:#9FC4B4;}
.practice-scoresheet__meta{font-size:10px;color:#B7D2C6;}
.practice-scoresheet__section{display:flex;flex-direction:column;gap:7px;}
.practice-scoresheet__section-title{color:#9A9A9A;}
.practice-scoresheet__empty{font-size:11px;color:#777;padding:10px;background:#1C1C1C;border-radius:7px;}
.practice-scoresheet__table-wrap{overflow-x:auto;border:1px solid #333;border-radius:7px;}
.practice-scoresheet__table{width:100%;border-collapse:collapse;font-size:10.5px;white-space:nowrap;}
.practice-scoresheet__table th{background:#252525;color:#B7D2C6;text-align:left;font-size:9px;text-transform:uppercase;padding:8px 6px;}
.practice-scoresheet__table td{padding:8px 6px;border-top:1px solid #303030;color:#E0E0E0;}
.practice-scoresheet__events{display:flex;flex-direction:column;gap:5px;}
.practice-scoresheet__event{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;padding:8px;background:#1C1C1C;border-radius:6px;font-size:10.5px;color:#E0E0E0;}
.practice-scoresheet__event>span:nth-child(2){color:#9FC4B4;text-align:right;}
.practice-scoresheet__event time{grid-column:1/-1;font-size:9px;color:#777;}

.chip{background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:20px;padding:8px 14px;color:#E0E0E0;font-size:12px;font-weight:600;cursor:pointer;}
.practice-session-actions{display:flex;flex-direction:column;gap:8px;}.practice-session-actions .card__title{margin-bottom:2px;}.practice-session-actions__detail{margin-top:4px;padding:12px;background:#191919;border:1px solid #303030;border-radius:10px;}.practice-session-actions__hint{font-size:11px;line-height:1.45;color:#858585;}.practice-session-actions--navigation{border-color:#303030;}.practice-session-actions--destructive{border-color:#5A3030;}.practice-game-history__item{border:1px solid #303030;border-radius:10px;overflow:hidden;margin-top:7px;}.practice-game-history__trigger{width:100%;min-height:54px;display:grid;grid-template-columns:68px minmax(0,1fr) 42px auto;align-items:center;gap:8px;padding:10px 12px;text-align:left;cursor:pointer;background:transparent;border:0;color:#E0E0E0;}.practice-game-history__game{font-size:13px;font-weight:700;white-space:nowrap;}.practice-game-history__score{text-align:center;font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;}.practice-game-history__outcome{font-size:11px;font-weight:700;text-align:center;color:#929292;}.practice-game-history__outcome.is-won{color:#9FC4B4;}.practice-game-history__outcome.is-lost{color:#D59A9A;}.practice-game-history__chevron{color:#9FC4B4;font-size:11px;font-weight:700;white-space:nowrap;text-align:right;}.practice-game-history__chevron.is-won{color:#9FC4B4;}.practice-game-history__chevron.is-lost{color:#D59A9A;}.practice-game-history__details{padding:12px;border-top:1px solid #303030;background:#191919;}.practice-match-history__trigger{grid-template-columns:repeat(4,minmax(0,1fr));}.practice-match-history__trigger>*{min-width:0;text-align:center;}.practice-match-history__trigger .practice-game-history__game{white-space:nowrap;}.practice-match-history__trigger .practice-game-history__chevron{white-space:nowrap;text-align:center;}.practice-match-history__result{font-size:11px;font-weight:700;text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums;color:#9FC4B4;}.practice-match-history__result.is-won{color:#9FC4B4;}.practice-match-history__result.is-lost{color:#D59A9A;}.practice-match-history__games-title{font-size:11px;font-weight:700;color:#9FC4B4;margin-bottom:8px;}.practice-match-history__game-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:10px;align-items:center;padding:8px 0;border-top:1px solid #303030;font-size:12px;color:#BDBDBD;}.practice-match-history__game-row strong{color:#F2F2F2;font-variant-numeric:tabular-nums;}.practice-match-history__game-row .is-won{color:#9FC4B4;}.practice-match-history__game-row .is-lost{color:#D59A9A;}.practice-game-history__empty{font-size:11px;color:#888;padding:10px 0;}.practice-game-history__details .card__title{margin-bottom:8px;}.practice-game-history__editor{margin-bottom:18px;}.practice-game-history__editor-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px;margin-bottom:18px;}.practice-game-history__editor-actions button{width:100%;min-width:0;box-sizing:border-box;}@media(max-width:380px){.practice-game-history__trigger{grid-template-columns:56px minmax(0,1fr) 36px auto;gap:5px;padding:10px 8px;}.practice-match-history__trigger{grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;padding:10px 8px;}.practice-game-history__game{font-size:12px;}.practice-game-history__score{font-size:14px;}.practice-game-history__chevron{font-size:10px;}.practice-match-history__result{font-size:10px;}}
.play-tally{display:flex;align-items:center;gap:10px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:16px;padding:20px 10px;flex-wrap:wrap;}.play-tally__wager{flex:0 0 100%;min-width:0;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:12px 8px 0;border-top:1px solid #303030;font-size:12px;color:#929292;text-align:center;}.play-tally__wager-heading{display:flex;flex-wrap:wrap;justify-content:center;align-items:baseline;gap:5px 12px;}.play-tally__wager-heading>span{color:#A7A7A7;font-size:12px;}.play-tally__wager-heading strong{color:#F2F2F2;font-size:14px;}.play-tally__dno-amounts{display:flex;flex-direction:row;align-items:baseline;justify-content:center;flex-wrap:wrap;gap:5px 14px;}.play-tally__dno-amounts>span{color:#A7A7A7;font-size:12px;white-space:nowrap;}.play-tally__dno-amounts strong{color:#F2F2F2;font-size:14px;font-variant-numeric:tabular-nums;}.play-tally__wager .error-msg{margin:0;text-align:center;}.practice-game-history__row span:last-child{text-align:right;color:#9FC4B4;}
.play-tally__side{flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;}
.play-tally__vs{font-size:11px;color:#6A6A6A;font-weight:700;}
.play-tally__name{font-size:12px;font-weight:700;color:#9FC4B4;text-align:center;}
.play-tally__score{font-family:'JetBrains Mono',monospace;font-size:40px;font-weight:700;color:#FFF;line-height:1;}
.play-tally__score-button{border:0;background:transparent;padding:0;cursor:pointer;line-height:1;}.play-tally__score-button:focus-visible{outline:2px solid #5FCF9E;outline-offset:5px;border-radius:4px;}.play-tally__target{font-size:10.5px;color:#6A6A6A;}
.play-tally__btns{display:flex;gap:8px;margin-top:4px;}
/* Keep opponent controls on the same compact row on narrow mobile screens. */
.practice-opponent-list{display:flex;flex-direction:column;gap:0!important;margin:0!important;padding:0!important;}
.practice-opponent-list .practice-opponent-row{display:flex;flex-wrap:nowrap;align-items:center;gap:7px;min-width:0;padding:10px 12px;}
.practice-opponent-list .practice-opponent-row .list-row__body{flex:1 1 auto;min-width:0;overflow:hidden;}
.practice-opponent-list .practice-opponent-row .list-row__name,.practice-opponent-list .practice-opponent-row .list-row__sub{overflow-wrap:anywhere;}
.practice-opponent-list .practice-opponent-row .btn-icon{display:flex;flex:0 0 36px;align-items:center;justify-content:center;width:36px;height:36px;min-width:36px;min-height:36px;padding:0;box-sizing:border-box;}
.practice-opponent-list .practice-opponent-row>svg{flex:0 0 14px;}
.practice-opponent-add-trigger{margin-top:0!important;padding-top:12px!important;}
.practice-rating-section{display:flex;flex-direction:column;gap:6px;}
.practice-rating-section__hint{font-size:10.5px;color:#888;line-height:1.4;}
.practice-rating-fields{display:flex;flex-direction:column;gap:10px;margin-top:2px;}
.practice-rating-fields .field{margin:0;}
.practice-rating-input-field .practice-input-label,.practice-wager-input-field .practice-input-label{display:block!important;margin:0 0 12px!important;padding:0!important;line-height:1.4!important;}
.practice-rating-input-field .input,.practice-wager-input-field .input{margin-top:0!important;}
/* Match Table Size and plain-text selection buttons to the Game Type button labels. */
.practice-select-control.practice-table-size-select:not(.practice-score-entry__input){font-family:'Archivo',sans-serif!important;font-size:13px!important;font-weight:700!important;color:#E0E0E0!important;padding-left:14px!important;}
.practice-control-button{font-family:'Archivo',sans-serif!important;font-size:12px!important;font-weight:600!important;color:#E0E0E0!important;}
.practice-select-control:not(.practice-score-entry__input){font-family:'Archivo',sans-serif!important;font-size:12px!important;font-weight:600!important;}
.practice-select-control.practice-game-count-select{font-family:'Archivo',sans-serif!important;font-size:13px!important;font-weight:700!important;color:#E0E0E0!important;padding-left:14px!important;}
.practice-rating-input-field .input,.practice-wager-input-field .input{font-size:16px!important;}
.practice-currency-input{position:relative;width:100%;}
.practice-currency-input__symbol{position:absolute;left:14px;top:50%;transform:translateY(-50%);z-index:1;color:#9A9A9A;font-family:'Archivo',sans-serif;font-size:16px;font-weight:600;pointer-events:none;user-select:none;}
.practice-currency-input .input{padding-left:30px!important;}

`;