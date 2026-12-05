import { useState, useEffect } from "react";
import { Plus, X, Target } from "lucide-react";
import { useAuth } from "./AuthContext";
import * as db from "./db";

const DISTANCE_TAGS = [{ key: "short", label: "Short" }, { key: "medium", label: "Medium" }, { key: "long", label: "Long" }];
const CUT_TAGS = [{ key: "cut_left", label: "Left Cut" }, { key: "cut_right", label: "Right Cut" }];
const TECHNIQUE_TAGS = [{ key: "jump", label: "Jump" }, { key: "kick", label: "Kick" }, { key: "bank", label: "Bank" }];
const CATEGORIES = [
  { key: "shot", label: "Shot", hint: "Made or missed" },
  { key: "safety", label: "Safety", hint: "Successful or not" },
  { key: "break", label: "Break", hint: "Record the break" },
  { key: "runout", label: "Runout", hint: "Finished the rack" },
  { key: "break_and_run", label: "Break & Run", hint: "Won the rack from the break" },
];

export default function ShotTracker({ contextType, contextId, setNum = null, player, teamId = null, opponentNum = null, gameType = null, divisionId = null }) {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [category, setCategory] = useState("shot");
  const [outcome, setOutcome] = useState(null);
  const [distance, setDistance] = useState(null);
  const [cut, setCut] = useState(null);
  const [techniques, setTechniques] = useState(new Set());
  const [isScratch, setIsScratch] = useState(false);
  const [isFoul, setIsFoul] = useState(false);
  const [isMiscue, setIsMiscue] = useState(false);
  const [isEightBallBreak, setIsEightBallBreak] = useState(false);
  const [ballsMadeOnBreak, setBallsMadeOnBreak] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    db.listShotEvents(contextType, contextId, setNum).then(all => {
      if (!cancelled) setEvents((all ?? []).filter(e => player.num ? e.player_num === player.num : e.profile_id === (player.profileId ?? profile?.id)));
    }).catch(e => {
      if (!cancelled) {
        setEvents([]);
        setLoadError(e?.message || "Unable to load shot history.");
      }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [open, contextType, contextId, setNum, player.num, player.profileId, profile?.id]);

  const resetForm = () => {
    setCategory("shot");
    setOutcome(null);
    setDistance(null);
    setCut(null);
    setTechniques(new Set());
    setIsScratch(false);
    setIsFoul(false);
    setIsMiscue(false);
    setIsEightBallBreak(false);
    setBallsMadeOnBreak("");
  };

  const selectCategory = (key) => {
    setCategory(key);
    setOutcome(null);
    if (key !== "shot") {
      setDistance(null);
      setCut(null);
      setTechniques(new Set());
    }
    if (key !== "break") {
      setIsEightBallBreak(false);
      setBallsMadeOnBreak("");
    }
  };

  const toggleTechnique = (key) => setTechniques(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const logEvent = async () => {
    if (["shot", "safety", "break"].includes(category) && !outcome) return;
    if (category === "break" && isEightBallBreak && ballsMadeOnBreak === "") return;

    setSaving(true);
    const tags = category === "shot" ? [distance, cut, ...techniques].filter(Boolean) : [];
    const saved = await db.logShotEvent({
      context_type: contextType,
      context_id: contextId,
      set_num: setNum,
      player_num: player.num ?? null,
      profile_id: player.num ? null : (player.profileId ?? profile?.id ?? null),
      team_id: teamId,
      recorded_by: profile?.id ?? null,
      opponent_player_num: opponentNum,
      game_type: gameType,
      division_id: divisionId,
      category,
      outcome: ["shot", "safety", "break"].includes(category) ? outcome : null,
      is_scratch: ["shot", "safety", "break"].includes(category) ? isScratch : false,
      is_foul: ["shot", "safety", "break"].includes(category) ? isFoul : false,
      is_miscue: ["shot", "safety", "break"].includes(category) ? isMiscue : false,
      is_eight_ball_break: category === "break" ? isEightBallBreak : false,
      balls_made_on_break: category === "break" && isEightBallBreak ? Number(ballsMadeOnBreak) : null,
      tags,
    });
    setSaving(false);
    if (saved) {
      setEvents(e => [...e, saved]);
      resetForm();
    }
  };

  const undo = async (id) => {
    await db.deleteShotEvent(id);
    setEvents(e => e.filter(ev => ev.id !== id));
  };

  const shots = events.filter(e => e.category === "shot");
  const makes = shots.filter(e => e.outcome === "make").length;

  const describeEvent = (e) => {
    const parts = [
      e.category === "shot" ? (e.outcome === "make" ? "Make" : "Miss") :
      e.category === "safety" ? (e.outcome === "successful" ? "Safety · Successful" : "Safety · Unsuccessful") :
      e.category === "break" ? `Break${e.outcome === "make" ? " · made" : ""}` :
      e.category === "break_and_run" ? "Break & Run" :
      "Runout"
    ];
    if (e.tags?.length) parts.push(e.tags.map(t => t.replace("cut_", "")).join(" · "));
    if (e.is_scratch) parts.push("scratch");
    if (e.is_foul) parts.push("foul");
    if (e.is_miscue) parts.push("miscue");
    if (e.category === "break" && e.is_eight_ball_break) parts.push(`${Number(e.balls_made_on_break) || 0} made`);
    return parts.join(" · ");
  };

  const needsOutcome = ["shot", "safety", "break"].includes(category);
  const canLog = !saving && (!needsOutcome || !!outcome) && !(category === "break" && isEightBallBreak && ballsMadeOnBreak === "");

  return (
    <div className="shot-tracker">
      <button className="shot-tracker__toggle" onClick={() => setOpen(v => !v)}>
        <Target size={12} /> Track {player.name}'s Shots{shots.length > 0 ? ` (${makes}/${shots.length})` : ""}
      </button>

      {open && (
        <div className="shot-tracker__panel">
          {loading ? (
            <div className="shot-tracker__message">Loading…</div>
          ) : loadError ? (
            <div className="shot-tracker__message shot-tracker__message--error">{loadError}</div>
          ) : (
            <>
              <div className="shot-tracker__section">
                <div className="shot-tracker__section-label">What happened?</div>
                <div className="shot-tracker__category-grid">
                  {CATEGORIES.map(c => (
                    <button
                      key={c.key}
                      type="button"
                      className={`shot-tracker__category ${category === c.key ? "shot-tracker__category--active" : ""}`}
                      onClick={() => selectCategory(c.key)}
                    >
                      <span>{c.label}</span>
                      <small>{c.hint}</small>
                    </button>
                  ))}
                </div>
              </div>

              {needsOutcome && (
                <div className="shot-tracker__section">
                  <div className="shot-tracker__section-label">{category === "safety" ? "Result" : "Outcome"}</div>
                  <div className="shot-tracker__outcome-row">
                    {(category === "safety"
                      ? [{ key: "successful", label: "Successful", good: true }, { key: "unsuccessful", label: "Unsuccessful", good: false }]
                      : [{ key: "make", label: "Made", good: true }, { key: "miss", label: "Missed", good: false }]
                    ).map(o => (
                      <button
                        key={o.key}
                        type="button"
                        className={`shot-tracker__outcome-btn ${outcome === o.key ? (o.good ? "shot-tracker__outcome-btn--good" : "shot-tracker__outcome-btn--bad") : ""}`}
                        onClick={() => setOutcome(o.key)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {category === "shot" && (
                <div className="shot-tracker__section">
                  <div className="shot-tracker__section-label">Shot details <span>optional</span></div>
                  <div className="shot-tracker__detail-group">
                    <div className="shot-tracker__detail-label">Distance</div>
                    <div className="shot-tracker__tag-row">
                      {DISTANCE_TAGS.map(t => (
                        <button key={t.key} type="button" className={`chip ${distance === t.key ? "chip--active" : ""}`} onClick={() => setDistance(d => d === t.key ? null : t.key)}>{t.label}</button>
                      ))}
                    </div>
                  </div>
                  <div className="shot-tracker__detail-group">
                    <div className="shot-tracker__detail-label">Cut</div>
                    <div className="shot-tracker__tag-row">
                      {CUT_TAGS.map(t => (
                        <button key={t.key} type="button" className={`chip ${cut === t.key ? "chip--active" : ""}`} onClick={() => setCut(c => c === t.key ? null : t.key)}>{t.label}</button>
                      ))}
                    </div>
                  </div>
                  <div className="shot-tracker__detail-group">
                    <div className="shot-tracker__detail-label">Technique</div>
                    <div className="shot-tracker__tag-row">
                      {TECHNIQUE_TAGS.map(t => (
                        <button key={t.key} type="button" className={`chip ${techniques.has(t.key) ? "chip--active" : ""}`} onClick={() => toggleTechnique(t.key)}>{t.label}</button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {category === "break" && (
                <div className="shot-tracker__section">
                  <div className="shot-tracker__section-label">Break details</div>
                  <div className="shot-tracker__tag-row">
                    <button type="button" className={`chip ${!isEightBallBreak ? "chip--active" : ""}`} onClick={() => { setIsEightBallBreak(false); setBallsMadeOnBreak(""); }}>Standard Break</button>
                    <button type="button" className={`chip ${isEightBallBreak ? "chip--active" : ""}`} onClick={() => setIsEightBallBreak(true)}>8-Ball Break</button>
                  </div>
                  {isEightBallBreak && (
                    <label className="shot-tracker__field">
                      <span>Balls made on break</span>
                      <select className="input shot-tracker__select" value={ballsMadeOnBreak} onChange={e => setBallsMadeOnBreak(e.target.value)}>
                        <option value="">Select number</option>
                        {Array.from({ length: 9 }, (_, i) => <option key={i} value={i}>{i}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              )}

              {needsOutcome && (
                <div className="shot-tracker__flags">
                  <div className="shot-tracker__section-label">Flags <span>optional</span></div>
                  <div className="shot-tracker__flag-row">
                    <button type="button" className={`toggle ${isScratch ? "toggle--active" : ""}`} aria-pressed={isScratch} onClick={() => setIsScratch(v => !v)}>Scratch</button>
                    <button type="button" className={`toggle ${isFoul ? "toggle--active" : ""}`} aria-pressed={isFoul} onClick={() => setIsFoul(v => !v)}>Foul</button>
                    <button type="button" className={`toggle ${isMiscue ? "toggle--active" : ""}`} aria-pressed={isMiscue} onClick={() => setIsMiscue(v => !v)}>Miscue</button>
                  </div>
                </div>
              )}

              <button className="btn-sm btn-sm--accent shot-tracker__log-btn" onClick={logEvent} disabled={!canLog}>
                <Plus size={12} /> {saving ? "Logging…" : `Log ${CATEGORIES.find(c => c.key === category)?.label}`}
              </button>

              {events.length > 0 && (
                <div className="shot-tracker__history">
                  <div className="shot-tracker__section-label">Logged events</div>
                  <div className="shot-tracker__log">
                    {events.slice().reverse().map(e => (
                      <div key={e.id} className="shot-tracker__log-row">
                        <span>{describeEvent(e)}</span>
                        <button type="button" className="btn-icon" aria-label="Delete logged event" onClick={() => undo(e.id)}><X size={11} /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export const shotTrackerCss = `
.shot-tracker{margin-top:8px;}
.shot-tracker__toggle{width:100%;display:flex;align-items:center;justify-content:center;gap:6px;background:transparent;border:1.5px solid #3A3A3A;border-radius:10px;padding:11px;font-family:'Archivo',sans-serif;font-size:13px;font-weight:600;color:#E0E0E0;cursor:pointer;}
.shot-tracker__panel{display:flex;flex-direction:column;gap:12px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:10px;padding:12px;margin-top:6px;}
.shot-tracker__section{display:flex;flex-direction:column;gap:7px;}
.shot-tracker__section-label{font-family:'Archivo',sans-serif;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#7F7F7F;}
.shot-tracker__section-label span{font-size:9px;font-weight:600;letter-spacing:0;text-transform:none;color:#5F5F5F;}
.shot-tracker__category-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;}
.shot-tracker__category{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:48px;padding:9px 10px;border:1.5px solid #333;border-radius:8px;background:#121212;color:#B0B0B0;font-family:'Archivo',sans-serif;text-align:left;cursor:pointer;}
.shot-tracker__category span{font-size:12px;font-weight:800;color:#B8B8B8;}
.shot-tracker__category small{font-size:9px;color:#676767;}
.shot-tracker__category--active{background:#10291D;border-color:#1F6B4A;}
.shot-tracker__category--active span{color:#5FCF9E;}
.shot-tracker__category--active small{color:#72A58D;}
.shot-tracker__category:last-child{grid-column:1 / -1;}
.shot-tracker__outcome-row{display:grid;grid-template-columns:1fr 1fr;gap:7px;}
.shot-tracker__outcome-btn{min-height:40px;padding:8px;border-radius:8px;border:1.5px solid #3A3A3A;background:#121212;color:#9A9A9A;font-family:'Archivo',sans-serif;font-size:12px;font-weight:800;cursor:pointer;}
.shot-tracker__outcome-btn--good{background:#16332A;border-color:#1F6B4A;color:#5FCF9E;}
.shot-tracker__outcome-btn--bad{background:#2A1010;border-color:#7F1D1D;color:#F87171;}
.shot-tracker__detail-group{display:flex;flex-direction:column;gap:5px;margin-top:3px;}
.shot-tracker__detail-label{font-size:9px;font-weight:700;color:#686868;text-transform:uppercase;letter-spacing:.04em;}
.shot-tracker__tag-row{display:flex;gap:6px;flex-wrap:wrap;}
.shot-tracker__tag-row .chip{min-height:32px;padding:7px 10px;font-size:11px;}
.shot-tracker__field{display:flex;flex-direction:column;gap:5px;margin-top:7px;font-size:10px;font-weight:700;color:#858585;}
.shot-tracker__select{appearance:auto;min-height:36px;}
.shot-tracker__flags{display:flex;flex-direction:column;gap:6px;border-top:1px solid #2A2A2A;padding-top:10px;}
.shot-tracker__flag-row{display:flex;gap:6px;flex-wrap:wrap;}
.toggle{padding:7px 11px;border:1.5px solid #3A3A3A;border-radius:999px;background:#121212;color:#9A9A9A;font-family:'Archivo',sans-serif;font-size:11px;font-weight:700;cursor:pointer;min-height:32px;}
.toggle--active{background:#0F2D1F;border-color:#1F6B4A;color:#5FCF9E;}
.shot-tracker__log-btn{width:100%;justify-content:center;min-height:38px;}
.shot-tracker__history{border-top:1px solid #2A2A2A;padding-top:10px;}
.shot-tracker__log{display:flex;flex-direction:column;gap:4px;max-height:150px;overflow-y:auto;margin-top:6px;}
.shot-tracker__log-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;color:#898989;padding:5px 2px;}
.shot-tracker__log-row span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.shot-tracker__message{font-size:11px;color:#6A6A6A;}
.shot-tracker__message--error{color:#F87171;}
.chip--active{background:#0F2D1F;border-color:#1F6B4A;color:#5FCF9E;}
`;
