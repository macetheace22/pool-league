import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Play, X } from "lucide-react";
import { useAuth } from "./AuthContext";
import * as db from "./db";
import { isResumablePracticeSession } from "./activeSessionUtils";

const STORAGE_KEY = "iba-active-session-v1";
const ActiveSessionContext = createContext(null);

function readStoredSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function ActiveSessionProvider({ children }) {
  const [activeSession, setActiveSessionState] = useState(readStoredSession);
  const [activeDnoProgressions, setActiveDnoProgressions] = useState([]);
  const auth = useAuth();
  const profileId = auth?.profile?.id ?? null;
  const navigate = useNavigate();
  const location = useLocation();

  const setActiveSession = useCallback((next) => {
    setActiveSessionState((current) => {
      const value = typeof next === "function" ? next(current) : next;
      const saved = value ? { ...value, updatedAt: Date.now() } : null;
      try {
        if (saved) localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
        else localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Keep the in-memory session usable if browser storage is unavailable.
      }
      return saved;
    });
  }, []);
  const clearActiveSession = useCallback(() => setActiveSession(null), [setActiveSession]);

  useEffect(() => {
    if (activeSession && profileId && activeSession.ownerId !== profileId) clearActiveSession();
  }, [activeSession?.ownerId, profileId, clearActiveSession]);

  // Keep active DNO progressions in the same fixed bottom Resume surface as
  // an unfinished practice match. This avoids adding new cards to page content.
  useEffect(() => {
    if (!profileId) {
      setActiveDnoProgressions([]);
      return undefined;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const rows = await db.listMyActiveDnoProgressions(profileId);
        if (!cancelled) setActiveDnoProgressions(rows ?? []);
      } catch {
        // A transient lookup failure should not break navigation or Practice.
      }
    };
    void refresh();
    const intervalId = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refresh);
    };
  }, [profileId]);

  // Older versions persisted setup wizard steps as active sessions. Only actual
  // play (or the result-saving screen) should survive navigation/reload.
  useEffect(() => {
    if (activeSession?.type === "practice" && !isResumablePracticeSession(activeSession)) clearActiveSession();
  }, [activeSession?.type, activeSession?.data?.phase, clearActiveSession]);

  const isViewingSession = activeSession?.route?.split("?")[0] === location.pathname;
  const isOnPracticePage = location.pathname === "/practice";
  const isHomePage = location.pathname === "/";
  const activeDnoIds = new Set(activeDnoProgressions.map(item => String(item.progression?.id)));
  const activeSessionDnoId = activeSession?.type === "practice"
    ? activeSession.data?.session?.dnoProgressionId
    : null;
  const activeSessionIsDno = activeSessionDnoId && activeDnoIds.has(String(activeSessionDnoId));
  // The global Resume surface belongs on Home. Practice renders its own DNO
  // resume card, and other pages should never have a fixed card covering page
  // controls (especially League Office/admin screens).
  const showPracticeResume = isHomePage && activeSession && activeSession.ownerId === profileId
    && !isViewingSession && !activeSessionIsDno;
  const showDnoResume = isHomePage && activeDnoProgressions.length > 0;

  // A shared Practice match can be completed by the other player on a
  // different device. The local Resume card is only a cached snapshot, so
  // reconcile it against the authoritative unfinished-game list whenever
  // this browser is away from the Practice route and periodically thereafter.
  // A failed request is treated as transient and must not erase the snapshot.
  useEffect(() => {
    const gameId = activeSession?.type === "practice" ? activeSession.data?.session?.gameId : null;
    if (!profileId || !gameId || isViewingSession) return undefined;
    let cancelled = false;
    const reconcile = async () => {
      try {
        const unfinished = await db.listMyUnfinishedPracticeGames(profileId);
        if (cancelled) return;
        const stillUnfinished = (unfinished ?? []).some(game => String(game.id) === String(gameId));
        if (!stillUnfinished) {
          setActiveSessionState(current => {
            if (current?.type !== "practice" || String(current.data?.session?.gameId) !== String(gameId)) return current;
            try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage is optional */ }
            return null;
          });
        }
      } catch {
        // Keep the Resume card if the check failed; a transient network or
        // authorization error is not evidence that the match was completed.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void reconcile();
    };
    void reconcile();
    const intervalId = window.setInterval(onVisible, 15000);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [activeSession?.type, activeSession?.data?.session?.gameId, profileId, isViewingSession]);

  const value = useMemo(() => ({ activeSession, setActiveSession, clearActiveSession }), [activeSession, setActiveSession, clearActiveSession]);
  return (
    <ActiveSessionContext.Provider value={value}>
      {children}
      {profileId && (showPracticeResume || showDnoResume) && (
        <div className="next-match-card" style={{position:"fixed",zIndex:1000,left:12,right:12,bottom:"calc(76px + env(safe-area-inset-bottom, 0px))",maxWidth:620,margin:"0 auto"}}>
          {showPracticeResume && (
            <>
              <div className="next-match-card__eyebrow">Practice Session in Progress</div>
              <div className="next-match-card__opponent">{activeSession.subtitle ? "Resume - " + activeSession.subtitle.split(" · ").join(" - ") : "Resume your saved practice session"}</div>
              <div style={{marginTop:10,display:"flex",alignItems:"center",gap:8}}>
                <button type="button" className="btn-primary" onClick={() => navigate(activeSession.type === "practice" ? `/practice?resume=1&game=${encodeURIComponent(activeSession?.data?.session?.gameId || "")}` : activeSession.route)}>Resume</button>
                {activeSession.type === "practice" && <button type="button" aria-label="End practice session" title="End practice session" onClick={async () => { if (!window.confirm("End this practice session? Any recorded games and scores will be saved.")) return; const gameId = activeSession?.data?.session?.gameId; const ok = gameId ? await db.finishPracticeGame(gameId) : true; if (ok) clearActiveSession(); else window.alert("The practice session could not be finished. Your recorded results are still saved; tap Resume to try again."); }} style={{border:0,background:"transparent",color:"#D5E9DF",padding:5,cursor:"pointer"}}><X size={17}/></button>}
              </div>
            </>
          )}
          {(showDnoResume ? activeDnoProgressions : []).map((item, index) => {
            const progression = item.progression;
            const earned = Number(progression?.current_earned ?? 0);
            const nextWager = earned > 0 ? earned : Number(progression?.starting_amount ?? 0);
            return (
              <div key={progression.id} style={{marginTop:showPracticeResume || index > 0 ? 12 : 0,paddingTop:showPracticeResume || index > 0 ? 10 : 0,borderTop:showPracticeResume || index > 0 ? "1px solid rgba(255,255,255,.16)" : 0}}>
                <div className="card__title" style={{color:"#5FCF9E",fontFamily:"Archivo, sans-serif",fontSize:12,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.06em"}}>Double or Nothing Match in Progress</div>
                <div className="next-match-card__opponent" style={{fontSize:14}}>{item.opponentName || progression?.opponent_name || "Opponent"} · Next wager: ${nextWager.toFixed(2)}</div>
                <div style={{marginTop:8}}>
                  <button type="button" className="btn-primary" onClick={() => navigate(`/practice?resume-dno=${encodeURIComponent(progression.id)}`)}>Resume Practice</button>
                </div>
              </div>
            );
          })}
        </div>
      )}}
    </ActiveSessionContext.Provider>
  );
}

export function useActiveSession() {
  const value = useContext(ActiveSessionContext);
  if (!value) throw new Error("useActiveSession must be used inside ActiveSessionProvider");
  return value;
}
