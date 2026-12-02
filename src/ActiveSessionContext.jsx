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

  // Older versions persisted setup wizard steps as active sessions. Only actual
  // play (or the result-saving screen) should survive navigation/reload.
  useEffect(() => {
    if (activeSession?.type === "practice" && !isResumablePracticeSession(activeSession)) clearActiveSession();
  }, [activeSession?.type, activeSession?.data?.phase, clearActiveSession]);

  const value = useMemo(() => ({ activeSession, setActiveSession, clearActiveSession }), [activeSession, setActiveSession, clearActiveSession]);
  const isViewingSession = activeSession?.route?.split("?")[0] === location.pathname;
  return (
    <ActiveSessionContext.Provider value={value}>
      {children}
      {activeSession && profileId && activeSession.ownerId === profileId && !isViewingSession && (
        <div style={{position:"fixed",zIndex:1000,left:12,right:12,bottom:"calc(76px + env(safe-area-inset-bottom, 0px))",maxWidth:620,margin:"0 auto",background:"#173A2B",border:"1px solid #3D8A67",borderRadius:14,boxShadow:"0 8px 28px rgba(0,0,0,.38)",padding:"14px 14px 13px",color:"#fff"}}>
          <div style={{fontSize:10,fontWeight:800,letterSpacing:".06em",textTransform:"uppercase",color:"#9FC4B4",marginBottom:4}}>
            Practice Session in Progress
          </div>
          <div style={{fontSize:14,fontWeight:800,lineHeight:1.3,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
            {activeSession.title || "Practice session"}
          </div>
          <div style={{fontSize:11,color:"#C5E3D3",marginTop:3,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
            {activeSession.subtitle ? "Resume · " + activeSession.subtitle : "Resume your saved practice session"}
          </div>
          <div style={{display:"flex",alignItems:"center",gap:8,marginTop:10}}>
            <button type="button" onClick={() => navigate(activeSession.type === "practice" ? "/practice?resume=1" : activeSession.route)} style={{border:0,borderRadius:9,padding:"9px 14px",background:"#5FCF9E",color:"#082719",fontWeight:800,fontSize:12,cursor:"pointer"}}>Resume</button>
            {activeSession.type === "practice" && <button type="button" aria-label="End practice session" title="End practice session" onClick={async () => { if (!window.confirm("End this practice session? Any recorded games and scores will be saved.")) return; const gameId = activeSession?.data?.session?.gameId; const ok = gameId ? await db.finishPracticeGame(gameId) : true; if (ok) clearActiveSession(); else window.alert("The practice session could not be finished. Your recorded results are still saved; tap Resume to try again."); }} style={{border:0,background:"transparent",color:"#D5E9DF",padding:5,cursor:"pointer"}}><X size={17}/></button>}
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
