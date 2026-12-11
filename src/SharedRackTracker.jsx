import { useEffect, useMemo, useState } from "react";
import { useAuth } from "./AuthContext";
import * as db from "./db";
import { resolveTrackARackTurn, resolveTrackARackActiveIndex, isTrackARackSupported, supportsTrackARackBallIdentification } from "./trackARackRules";
import { TRACK_A_RACK_CUSTOM_FIELDS, normalizeTrackARackPreferences } from "./trackARackPreferences";
import { buildTrackARackPocketedBallRows, setWinningBallPocketedSelection, toggleIdentifiedTrackARackBall } from "./trackARackBallDetails";

export default function SharedRackTracker({ contextType, contextId, setNum = null, players = [], teamId = null, gameType = "8ball", divisionId = null, allowOpponentTracking = true, sharedPracticeMode = false }) {
  const { profile } = useAuth();
  const usablePlayers = useMemo(() => players.filter(player => player && (player.num || player.profileId)), [players]);
  const [rack, setRack] = useState(null);
  const [rackNumber, setRackNumber] = useState(1);
  const [events, setEvents] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [opponentTracking, setOpponentTracking] = useState(false);
  const [category, setCategory] = useState("shot");
  const [outcome, setOutcome] = useState("");
  const [shotIntent, setShotIntent] = useState("offensive");
  const [executionType, setExecutionType] = useState("standard");
  const [distance, setDistance] = useState("");
  const [cutDirection, setCutDirection] = useState("");
  const [carom, setCarom] = useState(false);
  const [foul, setFoul] = useState(false);
  const [scratch, setScratch] = useState(false);
  const [foulSubtype, setFoulSubtype] = useState("other");
  const [miscue, setMiscue] = useState(false);
  const [balls, setBalls] = useState("");
  const [identifiedBalls, setIdentifiedBalls] = useState([]);
  const [winningBallPocketed, setWinningBallPocketed] = useState(false);
  const [ballIdentificationEnabled, setBallIdentificationEnabled] = useState(false);
  const [rackSettings, setRackSettings] = useState({});
  const [runBalls, setRunBalls] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const active = usablePlayers[activeIndex] ?? usablePlayers[0];
  const opponentTrackingEnabled = allowOpponentTracking && opponentTracking && usablePlayers.length > 1;
  const canIdentifyBalls = supportsTrackARackBallIdentification(gameType);
  const maxBallCount = gameType === "8ball" ? 15 : gameType === "9ball" ? 9 : gameType === "10ball" ? 10 : 15;
  const other = opponentTrackingEnabled ? usablePlayers[activeIndex === 0 ? 1 : 0] : null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true); setError("");
      try {
        if (!isTrackARackSupported(gameType)) throw new Error("Track-a-Rack is not available for this game type.");
        if (!profile?.id || !contextId || !active) throw new Error("Player identity or game context is unavailable.");
        const currentRack = await db.getOrCreateTrackRack({
          contextType, contextId, setNum, rackNumber, gameType,
          ownerProfileId: profile.id, teamId: teamId ?? active.teamId ?? null, sharedPracticeMode,
        });
        const rows = await db.listShotEvents(contextType, contextId, setNum);
        if (!cancelled) {
          const snapshot = normalizeTrackARackPreferences({
            tracking_profile: currentRack.tracking_profile,
            settings: currentRack.settings_snapshot,
            ball_identification_enabled: currentRack.ball_identification_enabled,
          }).settings;
          setRack(currentRack); setRackSettings(snapshot);
          if (!allowOpponentTracking && currentRack.opponent_tracking_enabled) {
            const secured = await db.updateTrackRack(currentRack.id, { opponent_tracking_enabled: false });
            if (!secured) throw new Error("Could not disable opponent tracking for this League rack.");
            setRack(secured);
          }
          const shouldEnableSharedOpponentTracking = sharedPracticeMode && usablePlayers.length > 1;
          if (shouldEnableSharedOpponentTracking && !currentRack.opponent_tracking_enabled) {
            const enabledRack = await db.updateTrackRack(currentRack.id, { opponent_tracking_enabled: true });
            if (!enabledRack) throw new Error("Could not enable shared Practice participant tracking.");
            setRack(enabledRack);
          }
          setOpponentTracking(allowOpponentTracking && (shouldEnableSharedOpponentTracking || !!currentRack.opponent_tracking_enabled));
          setBallIdentificationEnabled(canIdentifyBalls && !!currentRack.ball_identification_enabled);
          setEvents((rows ?? []).filter(row => row.rack_id === currentRack.id));
        }
      } catch (e) { if (!cancelled) setError(e?.message || "Unable to load rack."); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [profile?.id, contextType, contextId, setNum, rackNumber, gameType, teamId, allowOpponentTracking, sharedPracticeMode, usablePlayers.length, canIdentifyBalls]);

  const saveRackSetting = async (field, value) => {
    if (!rack) return;
    const nextSettings = { ...rackSettings, [field]: value, manualRunout: true, manualBreakAndRun: true };
    setError("");
    try {
      const updates = { settings_snapshot: nextSettings };
      if (field === "ballIdentification") updates.ball_identification_enabled = !!value;
      const updated = await db.updateTrackRack(rack.id, updates);
      if (!updated) throw new Error("Could not save this rack's tracking options.");
      setRack(updated); setRackSettings(nextSettings);
      if (field === "ballIdentification") { setBallIdentificationEnabled(!!value); setIdentifiedBalls([]); }
    } catch (err) { setError(err?.message || "Could not save this rack's tracking options."); }
  };
  const reset = () => { setOutcome(""); setShotIntent("offensive"); setExecutionType("standard"); setDistance(""); setCutDirection(""); setCarom(false); setFoul(false); setScratch(false); setFoulSubtype("other"); setMiscue(false); setBalls(""); setIdentifiedBalls([]); setWinningBallPocketed(false); setRunBalls(""); };
  const log = async () => {
    if (!rack || !active || rack.completed_at || saving) return;
    if (["shot", "safety", "break"].includes(category) && !outcome) return;
    const ballCount = canIdentifyBalls && ballIdentificationEnabled ? identifiedBalls.length : (balls === "" ? null : Number(balls));
    const tracksPocketedBalls = ["shot", "safety", "break", "break_and_run"].includes(category);
    if ((category === "break" || category === "break_and_run") && !(canIdentifyBalls && ballIdentificationEnabled) && balls === "") return;
    if (balls !== "" && (!Number.isInteger(Number(balls)) || Number(balls) < 0 || Number(balls) > maxBallCount)) {
      setError(`Enter a ball count between 0 and ${maxBallCount}.`);
      return;
    }
    if ((category === "runout" || category === "break_and_run") && runBalls === "") return;
    const isFoul = foul || scratch;
    const turn = resolveTrackARackTurn({ category, outcome, isFoul, isScratch: scratch, winningBallPocketed, opponentTrackingEnabled });
    const identity = active.num
      ? { player_num: active.num, profile_id: null }
      : { player_num: null, profile_id: active.profileId };
    setSaving(true); setError("");
    try {
      const saved = await db.logShotEvent({
        context_type: contextType, context_id: contextId, set_num: setNum, rack_id: rack.id,
        ...identity, team_id: active.teamId ?? teamId, recorded_by: profile.id,
        opponent_player_num: opponentTrackingEnabled ? (other?.num ?? null) : null, game_type: gameType, division_id: divisionId,
        category, outcome: ["shot", "safety", "break"].includes(category) ? outcome : null,
        is_scratch: scratch, is_foul: isFoul, is_miscue: miscue,
        is_eight_ball_break: ["break", "break_and_run"].includes(category) && gameType === "8ball",
        // The legacy field is explicitly limited to 8-ball break statistics.
        balls_made_on_break: ["break", "break_and_run"].includes(category) && gameType === "8ball" ? ballCount : null,
        balls_pocketed_total: tracksPocketedBalls ? ballCount : null,
        winning_ball_pocketed: winningBallPocketed,
        shot_intent: category === "safety" ? (rackSettings.shotIntent ? "safety" : null) : category === "shot" && rackSettings.shotIntent ? shotIntent : null,
        execution_type: category === "shot" && rackSettings.executionType ? executionType : null,
        distance: (category === "shot" && rackSettings.distance) || (category === "safety" && rackSettings.safetyDetails) ? (distance || null) : null,
        cut_direction: category === "shot" && rackSettings.cutDirection ? (cutDirection || null) : null,
        carom: category === "shot" && rackSettings.carom ? carom : null,
        foul_subtype: isFoul ? (scratch ? "scratch" : foulSubtype) : null,
        turn_result: turn.turnResult,
      });
      if (!saved) throw new Error("Unable to save this event.");
      if (ballIdentificationEnabled && identifiedBalls.length) {
        try {
          await db.logTrackRackPocketedBalls(rack.id, saved.id, buildTrackARackPocketedBallRows(identifiedBalls, gameType, winningBallPocketed));
        } catch (ballError) {
          setError(`Shot saved, but ball identities could not be saved: ${ballError?.message || "unknown error"}`);
        }
      }
      setEvents(rows => [...rows, saved]);
      if (turn.rackWon) {
        const isManualRunout = category === "runout";
        const isBreakAndRun = category === "break_and_run";
        const updated = await db.updateTrackRack(rack.id, {
          winner_player_num: identity.player_num, winner_profile_id: identity.profile_id,
          runout: isManualRunout,
          break_and_run: isBreakAndRun,
          runout_source: isManualRunout ? "manual" : null,
          break_and_run_source: isBreakAndRun ? "manual" : null,
          balls_pocketed_total: isManualRunout || isBreakAndRun ? Number(runBalls) : ballCount,
          winning_ball_pocketed: true,
          completed_at: new Date().toISOString(),
        });
        if (!updated) throw new Error("Shot saved, but the rack could not be marked complete. Please retry rack completion.");
        setRack(updated);
      }
      if (turn.shouldAutoSwitch) setActiveIndex(index => resolveTrackARackActiveIndex(index, usablePlayers.length, turn, opponentTrackingEnabled));
      setCategory("shot"); reset();
    } catch (e) { setError(e?.message || "Unable to save event."); }
    finally { setSaving(false); }
  };

  if (loading) return <div className="shared-rack"><div>Preparing rack…</div></div>;
  if (!rack) return <div className="shared-rack"><div className="shared-rack__error">{error || "Rack unavailable."}</div></div>;
  return <section className="shared-rack" aria-label="Track a Rack">
    <header><strong>Rack {rackNumber} · Track a Rack</strong><span>{rack.completed_at ? "Rack complete" : `${events.length} events`}</span></header>
    {allowOpponentTracking && usablePlayers.length > 1 && <>
      <label className="shared-rack__toggle"><input type="checkbox" checked={opponentTracking} onChange={async e=>{const enabled=e.target.checked;setOpponentTracking(enabled);if(!enabled)setActiveIndex(0);try{const updated=await db.updateTrackRack(rack.id,{opponent_tracking_enabled:enabled});if(updated)setRack(updated);else throw new Error("Could not save opponent-tracking preference.");}catch(err){setOpponentTracking(!enabled);setError(err?.message||"Could not save opponent-tracking preference.");}}}/> Track opponent too (allows manual selection and automatic turn switching)</label>
      {opponentTracking && <><div className="shared-rack__label">Active player</div>
      <div className="shared-rack__buttons">{usablePlayers.map((player,index)=><button type="button" key={player.num ?? player.profileId} className={index===activeIndex?"active":""} onClick={()=>setActiveIndex(index)}>{player.name}</button>)}</div></>}
    </>}
    <details className="shared-rack__options">
      <summary>Customize this rack (overrides profile defaults for this rack only)</summary>
      <div className="shared-rack__option-list">
        {TRACK_A_RACK_CUSTOM_FIELDS.filter(([field]) => field !== "ballIdentification").map(([field,label]) => (
          <label key={field}><input type="checkbox" checked={!!rackSettings[field]} onChange={e=>saveRackSetting(field,e.target.checked)}/> {label}</label>
        ))}
      </div>
      <p>Manual runout and break-and-run entry always remain available.</p>
    </details>
    <div className="shared-rack__label">Record for {active?.name ?? "active player"}</div>
    <div className="shared-rack__buttons">{[["shot","Shot"],["safety","Safety"],["break","Break"],["runout","Runout"],["break_and_run","Break & Run"]].map(([key,label])=><button type="button" key={key} className={category===key?"active":""} onClick={()=>{setCategory(key);reset();}}>{label}</button>)}</div>
    {["shot","safety","break"].includes(category) && <div className="shared-rack__buttons">{(category==="safety"?[["successful","Successful"],["unsuccessful","Unsuccessful"]]:[["make","Made"],["miss","Missed"]]).map(([key,label])=><button type="button" key={key} className={outcome===key?"active":""} onClick={()=>setOutcome(key)}>{label}</button>)}</div>}
    {category === "shot" && <div className="shared-rack__details">
      {rackSettings.shotIntent && <label>Shot intent<select value={shotIntent} onChange={e=>setShotIntent(e.target.value)}><option value="offensive">Offensive</option><option value="two_way">Two-way</option></select></label>}
      {rackSettings.executionType && <label>Execution<select value={executionType} onChange={e=>setExecutionType(e.target.value)}><option value="standard">Standard</option><option value="jump">Jump</option><option value="kick">Kick / Rail-first</option><option value="bank">Bank</option><option value="combo">Combination</option><option value="masse">Masse</option><option value="breakout">Breakout</option></select></label>}
      {rackSettings.distance && <label>Distance<select value={distance} onChange={e=>setDistance(e.target.value)}><option value="">Not recorded</option><option value="short">Short</option><option value="medium">Medium</option><option value="long">Long</option></select></label>}
      {rackSettings.cutDirection && <label>Cut direction<select value={cutDirection} onChange={e=>setCutDirection(e.target.value)}><option value="">Not recorded</option><option value="left">Left</option><option value="straight">Straight</option><option value="right">Right</option></select></label>}
      {rackSettings.carom && <label className="shared-rack__toggle"><input type="checkbox" checked={carom} onChange={e=>setCarom(e.target.checked)}/> Carom involved</label>}
    </div>}
    {category === "safety" && rackSettings.safetyDetails && <label className="shared-rack__field">Safety distance<select value={distance} onChange={e=>setDistance(e.target.value)}><option value="">Not recorded</option><option value="short">Short</option><option value="medium">Medium</option><option value="long">Long</option></select></label>}
    {["shot","safety","break","break_and_run"].includes(category) && <>
      {canIdentifyBalls && <label className="shared-rack__toggle"><input type="checkbox" checked={ballIdentificationEnabled} onChange={e=>saveRackSetting("ballIdentification",e.target.checked)}/> Identify pocketed balls individually</label>}
      <label className="shared-rack__toggle"><input type="checkbox" checked={winningBallPocketed} onChange={e=>{const next=setWinningBallPocketedSelection(identifiedBalls,e.target.checked,gameType);setIdentifiedBalls(next.identifiedBalls);setWinningBallPocketed(next.winningBallPocketed);}}/> Winning ball pocketed on this shot</label>
      {canIdentifyBalls && ballIdentificationEnabled ? <div className="shared-rack__ball-picker"><div className="shared-rack__label">{category==="break"||category==="break_and_run"?"Balls pocketed on break":"Balls pocketed on this shot"}</div><div className="shared-rack__ball-grid">{Array.from({length:gameType==="8ball"?15:gameType==="9ball"?9:10},(_,i)=>i+1).map(number=><button type="button" key={number} className={`ball-${number} ${gameType==="8ball"&&number>=9?"stripe":""} ${identifiedBalls.includes(number)?"active":""}`} aria-pressed={identifiedBalls.includes(number)} onClick={()=>{const next=toggleIdentifiedTrackARackBall(identifiedBalls,number,winningBallPocketed,gameType);setIdentifiedBalls(next.identifiedBalls);setWinningBallPocketed(next.winningBallPocketed);}}><span>{number}</span></button>)}</div><div className="shared-rack__ball-count">{identifiedBalls.length} ball{identifiedBalls.length===1?"":"s"} selected</div></div> : <label className="shared-rack__field">{category==="break"||category==="break_and_run"?"Balls pocketed on break":"Balls pocketed on this shot"}<input type="number" min="0" max={maxBallCount} inputMode="numeric" value={balls} onChange={e=>setBalls(e.target.value)}/></label>}
    </>}
    {["shot","safety","break"].includes(category) && <div className="shared-rack__flags">
      <label><input type="checkbox" checked={scratch} onChange={e=>{const checked=e.target.checked;setScratch(checked);setFoul(checked);setFoulSubtype(checked?"scratch":"other");}}/> Scratch</label>
      <label><input type="checkbox" checked={foul} onChange={e=>{const checked=e.target.checked;setFoul(checked);if(!checked){setScratch(false);setFoulSubtype("other");}else if(!scratch){setFoulSubtype("other");}}}/> Foul</label>
      {foul && <label className="shared-rack__field">Foul classification<select value={scratch?"scratch":foulSubtype} onChange={e=>{const value=e.target.value;setFoulSubtype(value);setScratch(value==="scratch");setFoul(true);}}><option value="other">Other / not specified</option><option value="wrong_first_contact">Wrong first contact</option><option value="no_rail_after_contact">No rail after contact</option><option value="scratch">Cue ball scratch</option><option value="cue_ball_off_table">Cue ball off the table</option><option value="double_hit">Double hit</option><option value="push_shot">Push shot</option></select></label>}
      <label><input type="checkbox" checked={miscue} onChange={e=>setMiscue(e.target.checked)}/> Miscue</label>
    </div>}
    {(category==="runout"||category==="break_and_run")&&<><label className="shared-rack__field">Balls run, including winning ball<input type="number" min="1" max={gameType==="8ball"?8:gameType==="9ball"?9:10} inputMode="numeric" value={runBalls} onChange={e=>setRunBalls(e.target.value)}/></label><p>Manual rack result for {active?.name}; manual results take precedence over inferred results.</p></>}
    {rack.completed_at&&<><div className="shared-rack__note">This rack has been completed.</div><button type="button" className="shared-rack__save" onClick={()=>{setLoading(true);setError("");setRack(null);setEvents([]);setActiveIndex(0);setCategory("shot");reset();setRackNumber(n=>n+1);}}>Start Rack {rackNumber+1}</button></>}{error&&<div className="shared-rack__error">{error}</div>}
    <button type="button" className="shared-rack__save" disabled={saving||!!rack.completed_at||(["shot","safety","break"].includes(category)&&!outcome)||((category==="break"||category==="break_and_run")&&(!(canIdentifyBalls&&ballIdentificationEnabled)&&(balls===""||Number(balls)<0||Number(balls)>maxBallCount)))||(["runout","break_and_run"].includes(category)&&(runBalls===""||Number(runBalls)<1||Number(runBalls)>(gameType==="8ball"?8:gameType==="9ball"?9:gameType==="10ball"?10:15)))} onClick={log}>{saving?"Saving…":`Log ${category==="break_and_run"?"Break & Run":category==="runout"?"Runout":category}`}</button>
    <div className="shared-rack__history">{events.slice().reverse().map(event=><div key={event.id}>{usablePlayers.find(p=>(event.player_num&&p.num===event.player_num)||(event.profile_id&&p.profileId===event.profile_id))?.name ?? "Player"} · {event.category} {event.outcome??""}{event.is_scratch?" · Scratch":event.is_foul?" · Foul":""}</div>)}</div>
  </section>;
}

export const sharedRackTrackerCss = `
.shared-rack{display:flex;flex-direction:column;gap:9px;margin-top:8px;padding:12px;border:1.5px solid #303030;border-radius:12px;background:#171717;color:#ddd;font-family:Archivo,sans-serif}
.shared-rack header{display:flex;justify-content:space-between;color:#5fcf9e;font-size:13px}
.shared-rack header span{color:#999;font-size:11px}
.shared-rack__options{border-top:1px solid #303030;padding-top:8px;color:#aaa;font-size:11px}
.shared-rack__options summary{cursor:pointer;font-weight:700}
.shared-rack__option-list{display:grid;grid-template-columns:1fr;gap:8px;margin-top:9px}
.shared-rack__option-list label{display:flex;align-items:center;gap:8px}
.shared-rack__label{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:#888}
.shared-rack__buttons{display:flex;flex-wrap:wrap;gap:6px}
.shared-rack button{min-height:34px;padding:7px 10px;border:1.5px solid #3a3a3a;border-radius:9px;background:#111;color:#aaa;font:700 11px Archivo,sans-serif}
.shared-rack button.active{border-color:#1f6b4a;background:#0f2d1f;color:#5fcf9e}
.shared-rack__toggle,.shared-rack__flags label{display:flex;align-items:center;gap:7px;font-size:11px;color:#aaa}
.shared-rack input[type=checkbox]{accent-color:#5fcf9e}
.shared-rack__field{display:flex;flex-direction:column;gap:5px;font-size:11px;color:#aaa}
.shared-rack__field input,.shared-rack__field select,.shared-rack__details select{min-height:38px;border:1.5px solid #3a3a3a;border-radius:9px;background:#101010;color:#fff;padding:8px}
.shared-rack__details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.shared-rack__details label{display:flex;flex-direction:column;gap:4px;font-size:11px;color:#aaa}
.shared-rack__details select{width:100%;border:1.5px solid #3a3a3a;border-radius:9px;background:#101010;color:#fff;padding:8px}
.shared-rack__ball-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}
.shared-rack__ball-grid button{aspect-ratio:1;min-height:38px;width:38px;max-width:100%;border-radius:50%;font-size:13px;display:grid;place-items:center;padding:0;color:#111;border:2px solid #ddd;text-shadow:0 1px 2px #fff;background:#f5d328}
.shared-rack__ball-grid button span{display:grid;place-items:center;width:17px;height:17px;border-radius:50%;background:#fff;color:#111;font-size:10px;font-weight:900;text-shadow:none}
.shared-rack__ball-grid button.ball-1,.shared-rack__ball-grid button.ball-9{background:linear-gradient(#f5d328,#f5d328)}
.shared-rack__ball-grid button.ball-2,.shared-rack__ball-grid button.ball-10{background:#2366c7}
.shared-rack__ball-grid button.ball-3{background:#d82c2c}
.shared-rack__ball-grid button.ball-4,.shared-rack__ball-grid button.ball-12{background:#8736ad}
.shared-rack__ball-grid button.ball-5,.shared-rack__ball-grid button.ball-13{background:#ef8b20}
.shared-rack__ball-grid button.ball-6,.shared-rack__ball-grid button.ball-14{background:#27944b}
.shared-rack__ball-grid button.ball-7,.shared-rack__ball-grid button.ball-15{background:#7b2535}
.shared-rack__ball-grid button.ball-8{background:#111}
.shared-rack__ball-grid button.stripe{background-image:linear-gradient(to bottom,transparent 28%,#fff 28%,#fff 72%,transparent 72%)}
.shared-rack__ball-grid button.active{border:3px solid #5fcf9e;box-shadow:0 0 0 2px #fff;background-color:inherit;color:#111}

.shared-rack__ball-count{font-size:11px;color:#9fc4b4;margin-top:5px}
.shared-rack__flags{display:flex;gap:12px;flex-wrap:wrap}
.shared-rack__save{width:100%;background:#5fcf9e!important;color:#0b1f16!important;border-color:#5fcf9e!important}
.shared-rack__save:disabled{opacity:.4}
.shared-rack__error{color:#f87171;font-size:11px}\n.shared-rack__note{color:#9fc4b4;font-size:11px}
.shared-rack__history{display:flex;flex-direction:column;gap:4px;color:#999;font-size:10px;max-height:120px;overflow:auto}
.shared-rack p{font-size:11px;color:#aaa}
`;
