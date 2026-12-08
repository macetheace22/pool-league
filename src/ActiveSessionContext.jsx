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
  const [unfinishedPracticeGames, setUnfinishedPracticeGames] = useState([]);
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

  // Home uses a generic indicator based on the authoritative unfinished
  // Practice list. Practice itself owns the detailed, opponent-specific cards.
  useEffect(() => {
    if (!profileId) {
      setActiveDnoProgressions([]);
      setUnfinishedPracticeGames([]);
      return undefined;
    }
    let cancelled = false;
    const refresh = async () => {
      const [progressions, unfinished] = await Promise.allSettled([
        db.listMyActiveDnoProgressions(profileId),
        db.listMyUnfinishedPracticeGames(profileId),
      ]);
      if (cancelled) return;
      if (progressions.status === "fulfilled") setActiveDnoProgressions(progressions.value ?? []);
      if (unfinished.status === "fulfilled") setUnfinishedPracticeGames(unfinished.value ?? []);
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
  const isHomePage = location.pathname === "/";
  const hasLocalOpenPractice = activeSession?.type === "practice"
    && activeSession.ownerId === profileId && !isViewingSession;
  // Include DNO progressions and server-backed unfinished matches, even when
  // the current browser has no local resume snapshot for that match.
  const showOpenPracticeIndicator = isHomePage && (
    unfinishedPracticeGames.length > 0 || activeDnoProgressions.length > 0 || hasLocalOpenPractice
  );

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

  const value = useMemo(() => ({ activeSession, setActiveSession, clearActiveSession, showOpenPracticeIndicator }), [activeSession, setActiveSession, clearActiveSession, showOpenPracticeIndicator]);
  return (
    <ActiveSessionContext.Provider value={value}>
      {children}
      {profileId && showOpenPracticeIndicator && (
        <div className="next-match-card" style={{position:"fixed",zIndex:1000,left:12,right:12,bottom:"calc(76px + env(safe-area-inset-bottom, 0px))",maxWidth:620,margin:"0 auto",fontFamily:"'Archivo',sans-serif"}}>
          <div className="card__title" style={{color:"#5FCF9E"}}>Open Practice Matches</div>
          <div style={{fontSize:10.5,color:"#B7D2C6",marginTop:4}}>You have one or more Practice matches in progress.</div>
          <div style={{marginTop:10,display:"flex",alignItems:"center",gap:8}}>
            <button type="button" className="btn-primary" onClick={() => navigate("/practice")}>Go to Practice</button>
          </div>
        </div>
      )}
    </ActiveSessionContext.Provider>
  );
}

export function useActiveSession() {
  const value = useContext(ActiveSessionContext);
  if (!value) throw new Error("useActiveSession must be used inside ActiveSessionProvider");
  return value;
}
