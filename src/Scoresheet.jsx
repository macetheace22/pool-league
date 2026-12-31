import { useState, useEffect, useRef } from "react";
import * as db from "./db";
import { toPracticeResultPerspective } from "./practiceHistory";
import { ChevronLeft, ChevronRight, FileText, Table as TableIcon, X } from "lucide-react";

const TEAM_RATING_LIMIT = 325; // only used in open/advanced

// Converts a completed_matches row's state.sets (live-entry shape) into the
// shape this component's rendering logic was originally built around.
// playerA = home, playerB = away (arbitrary but consistent -- the original
// prototype's "top row / bottom row" convention mattered for matching a
// physical scanned scoresheet; for a computed view it doesn't).
export function toDisplaySets(match) {
  const venue = match.venue || "—";
  return (match.state?.sets ?? [])
    .map(s => {
      const status = s.forfeited ? "forfeited"
        : s.complete || (match.is_live && (s.racks ?? []).length > 0) ? "played"
        : match.is_makeup_pending ? "makeup-pending"
        : "unplayed";
      if (status === "unplayed" || status === "makeup-pending") {
        return {
          setNum: s.setNum, venue, status,
          playerA: { name: s.playerHome?.name ?? "Home player not assigned", num: s.playerHome?.num ?? null, rating: s.playerHome?.rating ?? null, team: "home" },
          playerB: { name: s.playerAway?.name ?? "Away player not assigned", num: s.playerAway?.num ?? null, rating: s.playerAway?.rating ?? null, team: "away" },
          racks: [], finalA: 0, finalB: 0, winnerSide: null, source: match.source,
          totalInnings: 0, safetiesA: 0, safetiesB: 0,
          forfeited: false,
        };
      }
      if (status === "forfeited") {
        return {
          setNum: s.setNum, venue,
          playerA: { name: s.playerHome.name, num: s.playerHome.num ?? null, rating: s.playerHome.rating ?? 0, team: "home" },
          playerB: { name: s.playerAway.name, num: s.playerAway.num ?? null, rating: s.playerAway.rating ?? 0, team: "away" },
          racks: [], finalA: 0, finalB: 0,
          winnerSide: s.winnerSlot === "home" ? "a" : s.winnerSlot === "away" ? "b" : null,
          source: match.source,
          totalInnings: 0, safetiesA: 0, safetiesB: 0,
          status, forfeited: true, forfeitedBy: s.forfeitedBy, forfeitPoints: s.forfeitPoints ?? 0,
        };
      }
      if (!s.playerHome || !s.playerAway) {
        return {
          setNum: s.setNum, venue, status: "unplayed",
          playerA: { name: s.playerHome?.name ?? "Home player not assigned", num: s.playerHome?.num ?? null, rating: s.playerHome?.rating ?? null, team: "home" },
          playerB: { name: s.playerAway?.name ?? "Away player not assigned", num: s.playerAway?.num ?? null, rating: s.playerAway?.rating ?? null, team: "away" },
          racks: [], finalA: 0, finalB: 0, winnerSide: null, source: match.source,
          totalInnings: 0, safetiesA: 0, safetiesB: 0, forfeited: false,
        };
      }
      let runA = 0, runB = 0;
      const racks = (s.racks ?? []).map((r, i) => {
        runA += r.home ?? 0;
        runB += r.away ?? 0;
        const timeoutA = Number.isFinite(r.timeoutHomeCount) ? Math.max(0, r.timeoutHomeCount) : (r.timeoutHome ? 1 : 0);
        const timeoutB = Number.isFinite(r.timeoutAwayCount) ? Math.max(0, r.timeoutAwayCount) : (r.timeoutAway ? 1 : 0);
        return { n: i + 1, a: r.home ?? 0, b: r.away ?? 0, innings: r.innings ?? 0, timeoutA, timeoutB, runA, runB };
      });
      const safetiesA = (s.racks ?? []).reduce((t, r) => t + (r.safetyHome ?? 0), 0);
      const safetiesB = (s.racks ?? []).reduce((t, r) => t + (r.safetyAway ?? 0), 0);
      return {
        setNum: s.setNum,
        venue,
        status,
        playerA: { name: s.playerHome.name, num: s.playerHome.num ?? null, rating: s.playerHome.rating ?? 0, team: "home" },
        playerB: { name: s.playerAway.name, num: s.playerAway.num ?? null, rating: s.playerAway.rating ?? 0, team: "away" },
        racks,
        finalA: runA,
        finalB: runB,
        winnerSide: s.winnerSlot === "home" ? "a" : s.winnerSlot === "away" ? "b" : null,
        source: match.source,
        totalInnings: (s.racks ?? []).reduce((t, r) => t + (r.innings || 0), 0),
        safetiesA, safetiesB,
      };
    });
}

function ratingBonPen(used) {
  const diff = TEAM_RATING_LIMIT - used;
  if (diff >= 0) return { amount: diff, mult: 1, sign: "+", label: "Under" };
  return { amount: Math.abs(diff), mult: 5, sign: "-", label: "Over" };
}

function computeSetRollup(set, format) {
  const isMasters = (format || "masters").toLowerCase() === "masters";
  const homeSlot = set.playerA.team === "home" ? "a" : "b";
  const awaySlot = homeSlot === "a" ? "b" : "a";
  if (set.status === "unplayed" || set.status === "makeup-pending") {
    return { marginHome: 0, marginAway: 0, addOnHome: 0, addOnAway: 0, winBonusHome: 0, winBonusAway: 0, totalHome: 0, totalAway: 0, homeSlot, awaySlot };
  }
  if (set.forfeited) {
    const totalHome = set.forfeitedBy === "home" ? 0 : set.forfeitPoints;
    const totalAway = set.forfeitedBy === "home" ? set.forfeitPoints : 0;
    return { marginHome: 0, marginAway: 0, addOnHome: 0, addOnAway: 0, winBonusHome: 0, winBonusAway: 0, totalHome, totalAway, homeSlot, awaySlot };
  }
  const winnerSide = set.winnerSide;
  // Margin is measured against what the loser actually raced to -- their
  // true rating normally, or the fixed 45/50 target if either player in the
  // set was unrated (NR), not the loser's raw (and possibly 0/1/2) rating.
  const eitherUnrated = isUnratedRating(set.playerA.rating) || isUnratedRating(set.playerB.rating);
  const fixedTarget = (format || "masters").toLowerCase() === "open" ? 45 : 50;
  const targetA = eitherUnrated ? fixedTarget : set.playerA.rating;
  const targetB = eitherUnrated ? fixedTarget : set.playerB.rating;
  let marginForA = 0, marginForB = 0, addOnA = 0, addOnB = 0, winBonusA = 0, winBonusB = 0;
  if (winnerSide === "a") {
    marginForA = Math.max(0, targetB - set.finalB);
    addOnA = marginForA * 3;
    winBonusA = 100;
  } else if (winnerSide === "b") {
    marginForB = Math.max(0, targetA - set.finalA);
    addOnB = marginForB * 3;
    winBonusB = 100;
  }
  const marginHome = homeSlot === "a" ? marginForA : marginForB;
  const marginAway = homeSlot === "a" ? marginForB : marginForA;
  const addOnHome  = homeSlot === "a" ? addOnA  : addOnB;
  const addOnAway  = homeSlot === "a" ? addOnB  : addOnA;
  const winBonusHome = homeSlot === "a" ? winBonusA : winBonusB;
  const winBonusAway = homeSlot === "a" ? winBonusB : winBonusA;
  const finalHome  = homeSlot === "a" ? set.finalA : set.finalB;
  const finalAway  = homeSlot === "a" ? set.finalB : set.finalA;
  const totalHome = isMasters
    ? (set.winnerSide === homeSlot ? addOnHome + winBonusHome : 0)
    : finalHome + addOnHome + winBonusHome;
  const totalAway = isMasters
    ? (set.winnerSide === awaySlot ? addOnAway + winBonusAway : 0)
    : finalAway + addOnAway + winBonusAway;
  return { marginHome, marginAway, addOnHome, addOnAway, winBonusHome, winBonusAway, totalHome, totalAway, homeSlot, awaySlot };
}

function FrontSheetSet({ set, showInnings }) {
  const gameCount = set.racks.length;
  const totalInnings = set.totalInnings ?? set.racks.reduce((s, r) => s + (r.innings || 0), 0);
  const containerRef = useRef(null);

  const ROWLABEL_W = 108;
  const SAFETIES_W = 40;
  const RACK_W = 34;
  const TOTAL_W = 60;
  const BASELINE_RACKS = 5;

  const baselineColumnCount = BASELINE_RACKS + 3;
  const containerWidthPx =
    ROWLABEL_W + SAFETIES_W + BASELINE_RACKS * RACK_W + TOTAL_W + baselineColumnCount + 1;

  const actualColumnCount = gameCount + 3;
  const tableWidthPx =
    ROWLABEL_W + SAFETIES_W + gameCount * RACK_W + TOTAL_W + actualColumnCount + 1;

  const fillerWidthPx = Math.max(0, containerWidthPx - tableWidthPx);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const scrollers = Array.from(root.querySelectorAll(`[data-scroll-group="set-${set.setNum}"]`));
    if (scrollers.length < 2) return;
    let syncing = false;
    const handlers = scrollers.map((el) => {
      const onScroll = () => {
        if (syncing) return;
        syncing = true;
        scrollers.forEach((other) => { if (other !== el) other.scrollLeft = el.scrollLeft; });
        syncing = false;
      };
      el.addEventListener("scroll", onScroll);
      return { el, onScroll };
    });
    return () => { handlers.forEach(({ el, onScroll }) => el.removeEventListener("scroll", onScroll)); };
  }, [set.setNum]);

  const renderTable = (side) => {
    const isA = side === "a";
    const player = isA ? set.playerA : set.playerB;
    const isHome = player.team === "home";
    const headerClass = `rack-grid__player-header${isHome ? " rack-grid__player-header--home" : " rack-grid__player-header--away"}`;
    const rowClass = isHome ? "rack-grid__row-home" : "rack-grid__row-away";
    const totalRowClass = isHome ? "rack-grid__row-home-total" : "rack-grid__row-away-total";
    const safeties = isA ? (set.safetiesA ?? 0) : (set.safetiesB ?? 0);
    const finalScore = isA ? set.finalA : set.finalB;
    const chipClass = isHome ? "timeout-chip--home" : "timeout-chip--away";
    const timeoutKey = isA ? "timeoutA" : "timeoutB";

    return (
      <div className="rack-grid__group" style={{ width: `${containerWidthPx}px` }}>
        <div className={headerClass}>
          <div className="rack-grid__player-header-inner">
            <span className="rack-grid__player-name">{player.name}</span>
            <span className="rack-grid__player-number">#{player.num ?? "—"}</span>
            <span className="rack-grid__player-rating">Rated {player.rating}</span>
          </div>
        </div>

        <div className="rack-grid__scroll" data-scroll-group={`set-${set.setNum}`}>
          <table style={{ width: `${tableWidthPx + fillerWidthPx}px`, tableLayout: "fixed" }}>
            <colgroup>
              <col style={{ width: `${ROWLABEL_W}px` }} />
              <col style={{ width: `${SAFETIES_W}px` }} />
              {set.racks.map((r) => <col key={r.n} style={{ width: `${RACK_W}px` }} />)}
              <col style={{ width: `${TOTAL_W}px` }} />
              {fillerWidthPx > 0 && <col style={{ width: `${fillerWidthPx}px` }} />}
            </colgroup>
            <thead>
              <tr>
                <th className="rack-grid__rowlabel rack-grid__rowlabel--th"></th>
                <th className="rack-grid__safeties-col">Saf.</th>
                {set.racks.map((r) => <th key={r.n}>{r.n}</th>)}
                <th className="rack-grid__total-col">Total</th>
                {fillerWidthPx > 0 && <th className="rack-grid__filler-col" style={{ width: `${fillerWidthPx}px` }}></th>}
              </tr>
            </thead>
            <tbody>
              <tr className={rowClass}>
                <td className="rack-grid__rowlabel">Game</td>
                <td className="rack-grid__safeties-col">{safeties}</td>
                {set.racks.map((r) => <td key={r.n}>{isA ? r.a : r.b}</td>)}
                <td className="rack-grid__total-col"></td>
                {fillerWidthPx > 0 && <td className="rack-grid__filler-col"></td>}
              </tr>
              {showInnings && (
                <tr className="rack-grid__row-innings">
                  <td className="rack-grid__rowlabel">Innings</td>
                  <td className="rack-grid__safeties-col"></td>
                  {set.racks.map((r) => <td key={r.n}>{r.innings ?? 0}</td>)}
                  <td className="rack-grid__total-col"></td>
                  {fillerWidthPx > 0 && <td className="rack-grid__filler-col"></td>}
                </tr>
              )}
              <tr className={totalRowClass}>
                <td className="rack-grid__rowlabel">Total</td>
                <td className="rack-grid__safeties-col"></td>
                {set.racks.map((r) => <td key={r.n}>{isA ? r.runA : r.runB}</td>)}
                <td className="rack-grid__total-col rack-grid__total-col--strong">{finalScore}</td>
                {fillerWidthPx > 0 && <td className="rack-grid__filler-col"></td>}
              </tr>
              <tr className="rack-grid__row-timeout">
                <td className="rack-grid__rowlabel rack-grid__rowlabel--timeout">Timeout</td>
                <td className="rack-grid__safeties-col"></td>
                {set.racks.map((r) => (
                  <td key={r.n} className="rack-grid__timeout-cell">
                    {r[timeoutKey] > 0 && <span className={`timeout-chip ${chipClass}`}>{r[timeoutKey] > 1 ? `${r[timeoutKey]} TO` : "TO"}</span>}
                  </td>
                ))}
                <td className="rack-grid__total-col"></td>
                {fillerWidthPx > 0 && <td className="rack-grid__filler-col"></td>}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  if (set.status === "unplayed" || set.status === "makeup-pending") {
    const disposition = set.status === "makeup-pending" ? "AWAITING MAKEUP" : "UNPLAYED";
    return (
      <div className="set-sheet" ref={containerRef}>
        <div className="set-sheet__header">
          <span className="set-sheet__num">Set #{set.setNum}</span>
          <span className="set-sheet__venue">{set.venue}</span>
        </div>
        <div className={`set-disposition set-disposition--${set.status}`}>
          <strong>{disposition}</strong>
          <span>{set.status === "makeup-pending"
            ? "This set is not final and is awaiting completion."
            : "No result was recorded for this set."}</span>
        </div>
        {(set.playerA || set.playerB) && (
          <div className="set-disposition__players">
            <span>{set.playerA?.name ?? "Home player not assigned"}</span>
            <span>vs</span>
            <span>{set.playerB?.name ?? "Away player not assigned"}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="set-sheet" ref={containerRef}>
      <div className="set-sheet__header">
        <span className="set-sheet__num">Set #{set.setNum}</span>
        <span className="set-sheet__venue">{set.venue}</span>
      </div>
      <div className={`data-source-tag ${set.source === "live" || set.source === "manual" ? "data-source-tag--verified" : "data-source-tag--illustrative"}`}>
        {set.source === "live" ? "✓ Rack-by-rack data from Live Entry"
          : set.source === "manual" ? "✓ Rack-by-rack data (entered manually)"
          : "Imported record — summary only"}
      </div>
      {set.forfeited && (
        <div className="set-disposition set-disposition--forfeited">
          <strong>FORFEIT</strong>
          <span>{set.forfeitedBy === "home" ? set.playerA.name : set.playerB.name} forfeited; {set.forfeitedBy === "home" ? set.playerB.name : set.playerA.name} received the forfeit.</span>
        </div>
      )}
      <div className="rack-grid">
        {renderTable("a")}
        {renderTable("b")}
      </div>
      <div className="set-sheet__footer">
        <span>{gameCount} games · {totalInnings} innings</span>
      </div>
      {set.winnerSide && (() => {
        const winner = set.winnerSide === "a" ? set.playerA : set.playerB;
        const winScore = set.winnerSide === "a" ? set.finalA : set.finalB;
        const loseScore = set.winnerSide === "a" ? set.finalB : set.finalA;
        return (
          <div className={`set-winner-badge set-winner-badge--${winner.team}`}>
            {winner.name} won the set {winScore} to {loseScore}
          </div>
        );
      })()}
    </div>
  );
}

// Ratings of 0, 1, or 2 signal a new/unrated (NR) player -- for team rating
// total purposes they count as the format's fixed race target (45 Open, 50
// Advanced/Masters), same number an NR player actually races to on the
// table. A rated player always counts as their true rating here, even in a
// set where they raced to the fixed number because their opponent was NR.
const UNRATED_MAX = 2;
function isUnratedRating(rating) {
  return rating != null && rating <= UNRATED_MAX;
}
function ratingForTeamTotal(rating, format) {
  if (isUnratedRating(rating)) return (format || "masters").toLowerCase() === "open" ? 45 : 50;
  return rating;
}

function BackSheet({ match, sets }) {
  const isMasters = match.format === "masters";
  const ratedSets = sets.filter(set => set.status !== "unplayed" && set.status !== "makeup-pending");
  const teamHomeRatingTotal = ratedSets.reduce((s, set) => s + ratingForTeamTotal(set.playerA.team === "home" ? set.playerA.rating : set.playerB.rating, match.format), 0);
  const teamAwayRatingTotal = ratedSets.reduce((s, set) => s + ratingForTeamTotal(set.playerA.team === "away" ? set.playerA.rating : set.playerB.rating, match.format), 0);
  const rollups = sets.map((set) => ({ set, rollup: computeSetRollup(set, match.format) }));
  const subTotalHome = rollups.reduce((s, r) => s + r.rollup.totalHome, 0);
  const subTotalAway = rollups.reduce((s, r) => s + r.rollup.totalAway, 0);
  const bonPenHome = ratingBonPen(teamHomeRatingTotal);
  const bonPenAway = ratingBonPen(teamAwayRatingTotal);
  const teamPointTotalHome = isMasters
    ? subTotalHome
    : subTotalHome + (bonPenHome.sign === "+" ? bonPenHome.amount * bonPenHome.mult : -bonPenHome.amount * bonPenHome.mult);
  const teamPointTotalAway = isMasters
    ? subTotalAway
    : subTotalAway + (bonPenAway.sign === "+" ? bonPenAway.amount * bonPenAway.mult : -bonPenAway.amount * bonPenAway.mult);

  const matchWinner = teamPointTotalHome > teamPointTotalAway ? "home" : teamPointTotalAway > teamPointTotalHome ? "away" : null;

  return (
    <div className="back-sheet">
      <div className="back-sheet__columns">
        <TeamColumn teamName={match.team_home_name} rollups={rollups} team="home" isMasters={isMasters} format={match.format} ratingTotal={teamHomeRatingTotal} bonPen={bonPenHome} teamPointTotal={teamPointTotalHome} />
        <TeamColumn teamName={match.team_away_name} rollups={rollups} team="away" isMasters={isMasters} format={match.format} ratingTotal={teamAwayRatingTotal} bonPen={bonPenAway} teamPointTotal={teamPointTotalAway} />
      </div>
      <div className={`back-sheet__final${matchWinner ? ` back-sheet__final--${matchWinner}` : ""}`}>
        <div className="back-sheet__final-team">
          <div className="back-sheet__final-name">{match.team_home_name}</div>
          <div className="back-sheet__final-score">{teamPointTotalHome}</div>
        </div>
        <div className="back-sheet__final-divider">FINAL</div>
        <div className="back-sheet__final-team back-sheet__final-team--right">
          <div className="back-sheet__final-name">{match.team_away_name}</div>
          <div className="back-sheet__final-score">{teamPointTotalAway}</div>
        </div>
      </div>
    </div>
  );
}

function TeamColumn({ teamName, rollups, team, isMasters, format, ratingTotal, bonPen, teamPointTotal }) {
  const isHome = team === "home";
  return (
    <div className={`team-col ${isHome ? "team-col--home" : "team-col--away"}`}>
      <div className="team-col__name">{teamName}</div>
      <div className="team-col__table-wrap">
        <table className="team-col__table">
          <thead>
            <tr>
              <th>Opp Rate</th>
              <th>Opp Score</th>
              <th>Margin</th>
              <th>Add-On</th>
              <th>Win Bonus</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {rollups.map(({ set, rollup }) => {
              const oppPlayer = set.playerA.team === team ? set.playerB : set.playerA;
              const mySlot    = set.playerA.team === team ? "a" : "b";
              const oppScore  = mySlot === "a" ? set.finalB : set.finalA;
              const margin    = team === "home" ? rollup.marginHome : rollup.marginAway;
              const addOn     = team === "home" ? rollup.addOnHome  : rollup.addOnAway;
              const winBonus  = team === "home" ? rollup.winBonusHome : rollup.winBonusAway;
              const total     = team === "home" ? rollup.totalHome  : rollup.totalAway;
              const won       = set.winnerSide === mySlot;
              if (set.status === "unplayed" || set.status === "makeup-pending") {
                return (
                  <tr key={set.setNum}>
                    <td colSpan={5} style={{color:"#6B7280",fontWeight:700,fontSize:10.5}}>
                      {set.status === "makeup-pending" ? "AWAITING MAKEUP" : "UNPLAYED"}
                    </td>
                    <td className="team-col__total-cell">—</td>
                  </tr>
                );
              }
              if (set.forfeited) {
                const iForfeited = set.forfeitedBy === team;
                return (
                  <tr key={set.setNum} className={won ? `team-col__row--won team-col__row--won-${team}` : ""}>
                    <td>{oppPlayer.rating}</td>
                    <td colSpan={4} style={{color:"#B45309",fontWeight:700,fontSize:10.5}}>{iForfeited ? "FORFEITED" : "FORFEIT RECEIVED"}</td>
                    <td className="team-col__total-cell">{total}</td>
                  </tr>
                );
              }
              const eitherUnrated = isUnratedRating(set.playerA.rating) || isUnratedRating(set.playerB.rating);
              const oppRateDisplay = eitherUnrated
                ? `${(format||"masters").toLowerCase()==="open"?45:50} (NR)`
                : oppPlayer.rating;
              return (
                <tr key={set.setNum} className={won ? `team-col__row--won team-col__row--won-${team}` : ""}>
                  <td>{oppRateDisplay}</td>
                  <td>{oppScore}</td>
                  <td>{won ? `${margin}×3` : "—"}</td>
                  <td>{won && addOn > 0 ? addOn : "—"}</td>
                  <td>{won ? winBonus : "—"}</td>
                  <td className="team-col__total-cell">{total}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!isMasters && (
        <div className="team-col__rating-box">
          <div className="team-col__rating-row"><span>Team Rating Total</span><strong>{ratingTotal}</strong></div>
          <div className="team-col__rating-row"><span>Limit</span><strong>{TEAM_RATING_LIMIT}</strong></div>
          <div className={`team-col__rating-row team-col__rating-row--${bonPen.sign === "+" ? "bonus" : "penalty"}`}>
            <span>{bonPen.label} by {bonPen.amount} × {bonPen.mult}</span>
            <strong>{bonPen.sign}{bonPen.amount * bonPen.mult}</strong>
          </div>
        </div>
      )}
      <div className="team-col__final"><span>Team Total Points</span><strong>{teamPointTotal}</strong></div>
    </div>
  );
}

export default function Scoresheet({ match, practiceGame = null, profile = null, onClose, closeLabel = "Back to History", canEditWagers = false, canEditGameResults = false, onWagersUpdated }) {
  return practiceGame
    ? <PracticeScoresheetView game={practiceGame} profile={profile} onClose={onClose} closeLabel={closeLabel} canEditWagers={canEditWagers} canEditGameResults={canEditGameResults} onWagersUpdated={onWagersUpdated} />
    : <LeagueScoresheet match={match} onClose={onClose} closeLabel={closeLabel} />;
}

function LeagueSetPracticeDetail({ set, showInnings }) {
  const totalInnings = set.totalInnings ?? set.racks.reduce((sum, rack) => sum + (rack.innings || 0), 0);
  const totalSafeties = (set.safetiesA ?? 0) + (set.safetiesB ?? 0);
  const totalTimeouts = set.racks.reduce((sum, rack) => sum + (rack.timeoutA || 0) + (rack.timeoutB || 0), 0);
  const pending = set.status === "unplayed" || set.status === "makeup-pending";
  return (
    <div className="practice-scoresheet__section league-set-detail">
      <div className="practice-scoresheet__section-title">Set {set.setNum} · {set.venue || "Venue not recorded"}</div>
      <div className="league-set-detail__players"><span>{set.playerA.name}</span><span>vs</span><span>{set.playerB.name}</span></div>
      {set.source && <div className={`data-source-tag ${set.source === "live" || set.source === "manual" ? "data-source-tag--verified" : "data-source-tag--illustrative"}`}>
        {set.source === "live" ? "✓ Rack-by-rack data from Live Entry" : set.source === "manual" ? "✓ Rack-by-rack data (entered manually)" : "Imported record — summary only"}
      </div>}
      {pending ? (
        <div className="practice-scoresheet__empty">{set.status === "makeup-pending" ? "Awaiting makeup — this set is not final." : "No result was recorded for this set."}</div>
      ) : set.forfeited ? (
        <div className="practice-scoresheet__empty league-set-detail__forfeit">
          Forfeit recorded. {set.forfeitedBy === "home" ? set.playerA.name : set.playerB.name} forfeited; the opposing player received the forfeit.
        </div>
      ) : (
        <>
          <div className="practice-scoresheet__table-wrap">
            <table className="practice-scoresheet__table league-set-detail__table">
              <thead><tr><th>Rack</th><th>{set.playerA.name}</th><th>{set.playerB.name}</th>{showInnings && <th>Innings</th>}<th>Timeouts</th></tr></thead>
              <tbody>
                {set.racks.map(rack => <tr key={rack.n}>
                  <td>{rack.n}</td><td>{rack.a}</td><td>{rack.b}</td>
                  {showInnings && <td>{rack.innings ?? 0}</td>}
                  <td>{(rack.timeoutA || 0) + (rack.timeoutB || 0)}</td>
                </tr>)}
                <tr className="league-set-detail__total"><td>Total</td><td>{set.finalA}</td><td>{set.finalB}</td>{showInnings && <td>{totalInnings}</td>}<td>{totalTimeouts}</td></tr>
              </tbody>
            </table>
          </div>
          <div className="league-set-detail__summary">
            <span>{set.racks.length} racks · {totalInnings} innings · {totalSafeties} safeties ({set.safetiesA ?? 0} / {set.safetiesB ?? 0})</span>
            {set.winnerSide && <strong>{(set.winnerSide === "a" ? set.playerA : set.playerB).name} won {set.winnerSide === "a" ? set.finalA : set.finalB}–{set.winnerSide === "a" ? set.finalB : set.finalA}</strong>}
          </div>
        </>
      )}
    </div>
  );
}

function LeagueScoresheet({ match, onClose, closeLabel }) {
  const [view, setView] = useState("front");
  const [setIndex, setSetIndex] = useState(0);
  const [showInnings, setShowInnings] = useState(false);
  const sets = toDisplaySets(match);
  const isMasters = match.format === "masters";
  const shortTeamName = match.state?.makeup?.shortTeam === "home" ? match.team_home_name
    : match.state?.makeup?.shortTeam === "away" ? match.team_away_name : null;
  const makeupBanner = match.is_makeup_pending ? (
    <div className="makeup-pending-banner">
      <strong>Makeup Pending</strong> — {sets.length} of 5 tables played. The rest need to be rescheduled to complete this match.
      {shortTeamName && <div className="makeup-pending-banner__reason"><strong style={{color:"#F59E0B"}}>{shortTeamName}</strong> is short players.{match.state?.makeup?.reason ? ` ${match.state.makeup.reason}` : ""}</div>}
    </div>
  ) : null;

  if (sets.length === 0) {
    return (
      <div className="scoresheet-app">
        <style>{css}</style>
        <button className="scoresheet-close" onClick={onClose} aria-label="Close scoresheet" title="Close scoresheet"><X size={14}/>{closeLabel && <> {closeLabel}</>}</button>
        <div className="empty-state-ss">No rack-by-rack detail was recorded for this match.</div>
      </div>
    );
  }

  const homeScore = match.team_home_total ?? "—";
  const awayScore = match.team_away_total ?? "—";
  const formatLabel = isMasters ? "IBA Masters Format" : match.format === "open" ? "IBA Open Format" : "IBA Advanced Format";

  return (
    <div className="scoresheet-app">
      <style>{css}</style>
      <button className="scoresheet-close" onClick={onClose} aria-label="Close scoresheet" title="Close scoresheet"><X size={14}/>{closeLabel && <> {closeLabel}</>}</button>
      {makeupBanner}
      <section className="practice-scoresheet league-scoresheet" aria-label="League match scoresheet">
        <div className="practice-scoresheet__header">
          <div className="practice-scoresheet__eyebrow">League scoresheet · Read only</div>
          <div className="practice-scoresheet__players">
            <div><strong>{match.team_home_name}</strong><b>{homeScore}</b></div>
            <span>vs</span>
            <div><strong>{match.team_away_name}</strong><b>{awayScore}</b></div>
          </div>
          <div className="practice-scoresheet__meta">
            {match.venue || "—"} · {match.week_num ? `Week ${match.week_num}` : match.week_date || ""} · {formatLabel}
          </div>
          <div className="league-scoresheet__team-numbers">
            {match.state?.teamHome?.teamNum ? `Team ${match.state.teamHome.teamNum}` : "Team number unavailable"}
            <span>vs</span>
            {match.state?.teamAway?.teamNum ? `Team ${match.state.teamAway.teamNum}` : "Team number unavailable"}
          </div>
        </div>
        <div className="practice-scoresheet__section league-match-controls">
          <div className="practice-scoresheet__section-title">Match details</div>
          <div className="view-toggle">
            <button className={`view-toggle__btn ${view === "front" ? "view-toggle__btn--active" : ""}`} onClick={() => setView("front")}><TableIcon size={14} /> Game Detail</button>
            <button className={`view-toggle__btn ${view === "back" ? "view-toggle__btn--active" : ""}`} onClick={() => setView("back")}><FileText size={14} /> Team Scoresheet</button>
          </div>
        </div>
        {view === "front" ? (
          <>
            <div className="practice-scoresheet__section league-match-controls">
              <div className="set-nav">
                <button className="set-nav__btn" disabled={setIndex === 0} onClick={() => setSetIndex(i => Math.max(0, i - 1))}><ChevronLeft size={16} /></button>
                <span className="set-nav__label">Set {setIndex + 1} of {sets.length}</span>
                <button className="set-nav__btn" disabled={setIndex === sets.length - 1} onClick={() => setSetIndex(i => Math.min(sets.length - 1, i + 1))}><ChevronRight size={16} /></button>
              </div>
              <div className="scoresheet-detail-options">
                <button type="button" className="scoresheet-detail-options__toggle" aria-pressed={showInnings} onClick={() => setShowInnings(shown => !shown)}>{showInnings ? "Hide innings" : "Show innings"}</button>
              </div>
            </div>
            <LeagueSetPracticeDetail set={sets[setIndex]} showInnings={showInnings} />
          </>
        ) : (
          <div className="practice-scoresheet__section league-team-scoresheet">
            <div className="practice-scoresheet__section-title">Team scoresheet and point totals</div>
            <BackSheet match={match} sets={sets} />
          </div>
        )}
      </section>
    </div>
  );
}

function practiceGameTypeLabel(key) {
  return ({ "8ball": "8-Ball", "9ball": "9-Ball", "10ball": "10-Ball", ultimate: "Ultimate Pool" })[key] ?? key ?? "Practice";
}
function practiceScoringMethodLabel(key) {
  return ({ race_to_points: "Race to Points", race_to_games: "Race to Games", best_of_games: "Best of X Games" })[key] ?? "Practice";
}

function PracticeScoresheetView({ game, profile, onClose, closeLabel, canEditWagers = false, canEditGameResults = false, onWagersUpdated }) {
  const [results, setResults] = useState(undefined);
  const [events, setEvents] = useState(undefined);
  const [error, setError] = useState("");
  const [editingWagers, setEditingWagers] = useState(false);
  const [wagerDraft, setWagerDraft] = useState([]);
  const [savingWagers, setSavingWagers] = useState(false);
  const [wagerError, setWagerError] = useState("");
  const [editingResultId, setEditingResultId] = useState(null);
  const [resultDraft, setResultDraft] = useState({ myPoints: "", opponentPoints: "", winner: "me" });
  const [savingResult, setSavingResult] = useState(false);
  const [resultError, setResultError] = useState("");
  const [scoreSummary, setScoreSummary] = useState({ myScore: game.my_score ?? 0, opponentScore: game.opponent_score ?? 0 });

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      db.listPracticeGameResults(game.id),
      db.listShotEvents("practice_game", game.id),
    ]).then(([gameResults, shotEvents]) => {
      if (cancelled) return;
      setResults(gameResults ?? []);
      setEvents(shotEvents ?? []);
    }).catch(e => {
      if (!cancelled) setError(e?.message || "Unable to load this practice scoresheet.");
    });
    return () => { cancelled = true; };
  }, [game.id]);

  const isLinkedViewer = game.viewer_perspective === "linked";
  const displayResults = results?.map(result => toPracticeResultPerspective(result, isLinkedViewer));
  const playerLabel = (num) => {
    if (!num) return "Unlinked player";
    if (String(num) === String(profile?.player_num)) return "You";
    if (isLinkedViewer && String(num) === String(game.owner_player_num)) {
      return game.owner_username || "Practice opponent";
    }
    if (String(num) === String(game.opponent_player_num)) return game.opponent_name || `Player #${num}`;
    return `Player #${num}`;
  };
  const beginResultEdit = (result) => {
    setResultDraft({
      myPoints: result.my_points == null ? "" : String(result.my_points),
      opponentPoints: result.opponent_points == null ? "" : String(result.opponent_points),
      winner: result.winner === "opponent" ? "opponent" : "me",
    });
    setResultError("");
    setEditingResultId(result.id);
  };
  const saveResultEdit = async (result) => {
    let myPoints = null;
    let opponentPoints = null;
    let winner = resultDraft.winner;
    if (game.game_type === "8ball") {
      const myText = resultDraft.myPoints.trim();
      const opponentText = resultDraft.opponentPoints.trim();
      if (!/^\d+$/.test(myText) || !/^\d+$/.test(opponentText)) {
        setResultError("Enter a nonnegative whole-number score for both players.");
        return;
      }
      myPoints = Number(myText);
      opponentPoints = Number(opponentText);
      if (!Number.isInteger(myPoints) || !Number.isInteger(opponentPoints) || myPoints < 0 || opponentPoints < 0 || myPoints === opponentPoints) {
        setResultError("Enter two different nonnegative whole-number scores.");
        return;
      }
      winner = myPoints > opponentPoints ? "me" : "opponent";
    }
    setSavingResult(true);
    setResultError("");
    try {
      const updated = await db.updatePracticeGameResult({
        practiceGameId: game.id,
        resultId: result.id,
        myPoints,
        opponentPoints,
        winner,
      });
      if (!updated?.result) throw new Error("The game result could not be updated.");
      setResults(current => (current ?? []).map(row => row.id === result.id ? {
        ...row,
        my_points: isLinkedViewer ? updated.result.opponent_points : updated.result.my_points,
        opponent_points: isLinkedViewer ? updated.result.my_points : updated.result.opponent_points,
        winner: isLinkedViewer
          ? (updated.result.winner === "me" ? "opponent" : "me")
          : updated.result.winner,
      } : row));
      setScoreSummary({ myScore: updated.my_score, opponentScore: updated.opponent_score });
      setEditingResultId(null);
      onWagersUpdated?.();
    } catch (e) {
      setResultError(e?.message || "Unable to update this game result.");
    } finally {
      setSavingResult(false);
    }
  };

  const beginWagerEdit = () => {
    setWagerDraft({ betMode: game.scoring_method === "single_game" ? "single" : (game.bet_mode || "single"), betAmount: game.bet_amount == null ? "" : String(game.bet_amount) });
    setWagerError("");
    setEditingWagers(true);
  };
  const saveWagerEdit = async () => {
    const amount = Number(wagerDraft.betAmount);
    if (String(wagerDraft.betAmount).trim() === "" || !Number.isFinite(amount) || amount < 0) { setWagerError("Enter a match wager of $0 or more."); return; }
    if (wagerDraft.betMode === "double_or_nothing" && amount <= 0) { setWagerError("Double or Nothing requires a starting wager greater than $0."); return; }
    setSavingWagers(true); setWagerError("");
    try {
      await db.updateCompletedPracticeWagers(game.id, { betMode: wagerDraft.betMode, betAmount: amount });
      onWagersUpdated?.(); setEditingWagers(false);
    } catch (e) { setWagerError(e?.message || "Unable to save wager changes."); }
    finally { setSavingWagers(false); }
  };
  const describeEvent = (event) => {
    const label = event.category === "shot"
      ? (event.outcome === "make" ? "Shot made" : "Shot missed")
      : event.category === "safety"
        ? (event.outcome === "successful" ? "Successful safety" : "Unsuccessful safety")
        : event.category === "break"
          ? (event.is_eight_ball_break ? `8-ball break · ${event.balls_made_on_break ?? 0} made` : "Break")
          : "Runout";
    return [label, event.is_scratch && "Scratch", event.is_foul && "Foul", event.is_miscue && "Miscue",
      ...(event.tags ?? []).map(tag => tag.replace("cut_", "").replaceAll("_", " "))].filter(Boolean).join(" · ");
  };

  return (
    <div className="scoresheet-app">
      <style>{css}</style>
      <button className="scoresheet-close" onClick={onClose} aria-label="Close scoresheet" title="Close scoresheet"><X size={14}/></button>
      <section className={`practice-scoresheet${game.bet_mode === "double_or_nothing" ? " practice-scoresheet--dno" : ""}`} aria-label="Practice scoresheet">
      <div className="practice-scoresheet__header">
        <div className="practice-scoresheet__eyebrow">Practice scoresheet</div>
        <div className="practice-scoresheet__players">
          <div><strong>You</strong><b>{scoreSummary.myScore}</b></div>
          <span>vs</span>
          <div><strong>{game.opponent_name || "Practice"}</strong><b>{scoreSummary.opponentScore}</b></div>
        </div>
        <div className="practice-scoresheet__meta">
          {practiceGameTypeLabel(game.game_type)} · {game.practice_type === "skills_drills" ? "Skills & Drills" : practiceScoringMethodLabel(game.scoring_method)}{game.bet_mode ? " · " + (game.bet_mode === "double_or_nothing" ? "Double or Nothing" : "Single Wager") + " $" + Number(game.bet_mode === "double_or_nothing" ? (game.dno_wager_amount ?? game.bet_amount ?? 0) : Math.max(Number(game.bet_amount ?? 0), Number(game.my_winnings ?? 0), Number(game.opponent_winnings ?? 0))).toFixed(2) : ""}
          {game.table_size_feet ? ` · ${game.table_size_feet}-ft table` : ""}
        </div>
      </div>

      {error && <div className="error-msg">{error}</div>}
      {(results === undefined || events === undefined) && !error && <div className="empty-state-ss">Loading practice detail…</div>}
      {results && (
        <div className="practice-scoresheet__section">
          <div className="practice-scoresheet__results-heading" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
            <div className="practice-scoresheet__section-title">Game-by-game results</div>
            {canEditWagers && results.length > 0 && !editingWagers && <button type="button" className="scoresheet-detail-options__toggle" onClick={beginWagerEdit}>Edit Wagers</button>}
          </div>
          {results.length === 0 ? <div className="practice-scoresheet__empty">No individual game results were saved.</div> : (
            <div className="practice-scoresheet__table-wrap">
              <table className="practice-scoresheet__table">
                <thead><tr><th>Game</th><th>You</th><th>{game.opponent_name || "Opponent"}</th><th>Winner</th>{canEditGameResults && <th>Action</th>}</tr></thead>
                <tbody>{displayResults.map(result => (
                  <tr key={result.id}>
                    <td>{result.game_number}</td>
                    <td>{result.my_points ?? (result.winner === "me" ? "Win" : "—")}</td>
                    <td>{result.opponent_points ?? (result.winner === "opponent" ? "Win" : "—")}</td>
                    <td>{result.result_status === "unscored" ? "Unscored" : result.winner === "me" ? "You" : game.opponent_name || "Opponent"}</td>
                    {canEditGameResults && <td><button type="button" className="scoresheet-detail-options__toggle" onClick={() => beginResultEdit(result)}>Edit</button></td>}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {editingResultId && (() => {
            const result = displayResults.find(row => row.id === editingResultId);
            if (!result) return null;
            return (
              <div className="practice-wager-editor" role="group" aria-label={`Edit game ${result.game_number} result`}>
                <div className="practice-scoresheet__section-title">Edit Game {result.game_number}</div>
                {game.game_type === "8ball" ? (
                  <div className="practice-wager-editor__row">
                    <label>You's score
                      <input type="number" min="0" step="1" inputMode="numeric" value={resultDraft.myPoints}
                        onChange={event => setResultDraft(current => ({...current,myPoints:event.target.value}))}/>
                    </label>
                    <label>{game.opponent_name || "Opponent"}'s score
                      <input type="number" min="0" step="1" inputMode="numeric" value={resultDraft.opponentPoints}
                        onChange={event => setResultDraft(current => ({...current,opponentPoints:event.target.value}))}/>
                    </label>
                  </div>
                ) : (
                  <label>Game winner
                    <select value={resultDraft.winner} onChange={event => setResultDraft(current => ({...current,winner:event.target.value}))}>
                      <option value="me">You</option>
                      <option value="opponent">{game.opponent_name || "Opponent"}</option>
                    </select>
                  </label>
                )}
                {resultError && <div className="error-msg">{resultError}</div>}
                <div style={{display:"flex",gap:8}}>
                  <button type="button" className="btn-primary" disabled={savingResult} onClick={() => saveResultEdit(result)}>
                    {savingResult ? "Saving…" : "Save Game Changes"}
                  </button>
                  <button type="button" className="btn-secondary" disabled={savingResult} onClick={() => {setEditingResultId(null);setResultError("");}}>Cancel</button>
                </div>
                <div className="practice-wager-editor__hint">Only this game's result will change. Other games and Track a Rack details stay attached to their original games.</div>
              </div>
            );
          })()}
          {editingWagers && (
            <div className="practice-wager-editor">
              <div className="practice-scoresheet__section-title">Edit match wager</div>
              <div className="practice-wager-editor__hint">This wager applies once to the entire match. Individual games remain recorded separately for scoring and history.</div>
              <div className="practice-wager-editor__row" style={{display:"flex",gap:8}}>
                <button type="button" className={`practice-control-button seg-btn ${wagerDraft.betMode === "single" && String(wagerDraft.betAmount).trim() === "0" ? "seg-btn--active" : ""}`} style={{flex:1}} onClick={() => setWagerDraft(current => ({...current,betMode:"single",betAmount:"0"}))}>No Wager</button>
                <button type="button" className={`practice-control-button seg-btn ${wagerDraft.betMode === "single" && Number(wagerDraft.betAmount || 0) > 0 ? "seg-btn--active" : ""}`} style={{flex:1}} onClick={() => setWagerDraft(current => ({...current,betMode:"single",betAmount:Number(current.betAmount || 0) > 0 ? current.betAmount : ""}))}>Single Wager</button>
                {game.scoring_method !== "single_game" && <button type="button" className={`practice-control-button seg-btn ${wagerDraft.betMode === "double_or_nothing" ? "seg-btn--active" : ""}`} style={{flex:1}} onClick={() => setWagerDraft(current => ({...current,betMode:"double_or_nothing"}))}>Double or Nothing</button>}
              </div>
              {!(wagerDraft.betMode === "single" && String(wagerDraft.betAmount).trim() === "0") && <label style={{display:"block",marginTop:10}}>{wagerDraft.betMode === "double_or_nothing" ? "Starting wager ($)" : "Wager ($)"}
                <input type="number" min={wagerDraft.betMode === "double_or_nothing" ? "0.01" : "0"} step="0.01" inputMode="decimal" value={wagerDraft.betAmount} onChange={e => setWagerDraft(current => ({ ...current, betAmount: e.target.value }))} placeholder="Enter wager amount"/>
              </label>}
              {wagerError && <div className="error-msg">{wagerError}</div>}
              <div style={{display:"flex",gap:8}}>
                <button type="button" className="btn-primary" disabled={savingWagers} onClick={saveWagerEdit}>{savingWagers ? "Saving…" : "Save Wager Changes"}</button>
                <button type="button" className="btn-secondary" disabled={savingWagers} onClick={() => {setEditingWagers(false);setWagerError("");}}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}

      {events?.length > 0 && (
        <div className="practice-scoresheet__section">
          <div className="practice-scoresheet__section-title">Track a Rack details</div>
          {events.length === 0 ? <div className="practice-scoresheet__empty">No shot-level details were recorded for this session.</div> : (
            <div className="practice-scoresheet__events">
              {events.map(event => (
                <div className="practice-scoresheet__event" key={event.id}>
                  <span>{describeEvent(event)}</span>
                  <span>{playerLabel(event.player_num)}</span>
                  <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </section>
    </div>
  );
}

const css = `
.scoresheet-app { font-family: 'Archivo', sans-serif; background: #0E0E0E; padding: 14px; color: #FFFFFF; display: flex; flex-direction: column; gap: 12px; }
.scoresheet-close { display: flex; align-items: center; gap: 6px; background: none; border: none; color: #5FCF9E; font-family: 'Archivo', sans-serif; font-size: 13px; font-weight: 700; cursor: pointer; padding: 0; align-self: flex-start; }
/* Shared Practice scoresheet styles are loaded here because My Stats
   renders PracticeScoresheetView without mounting the Practice page. */
.practice-scoresheet{display:flex;flex-direction:column;gap:12px;background:#141414;border:1px solid #2A2A2A;border-radius:10px;padding:12px;min-width:0;}
.practice-scoresheet--dno{border-color:transparent;}
.practice-scoresheet--dno .practice-scoresheet__table-wrap{border-color:transparent;}
.practice-scoresheet__results-heading{padding:8px 0;}
.practice-scoresheet__header{background:#0B3D2E;border-radius:8px;padding:12px;}
.practice-scoresheet__eyebrow,.practice-scoresheet__section-title{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:#9FC4B4;}
.practice-scoresheet__players{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:10px 0;}
.practice-scoresheet__players div{flex:1;display:flex;flex-direction:column;gap:4px;min-width:0;}
.practice-scoresheet__players div:last-child{text-align:right;}
.practice-scoresheet__players strong{font-size:11px;overflow-wrap:anywhere;color:#fff;}
.practice-scoresheet__players b{font-family:'JetBrains Mono',monospace;font-size:25px;color:#fff;}
.practice-scoresheet__players>span{font-size:10px;color:#9FC4B4;}
.practice-scoresheet__meta{font-size:10px;color:#9FC4B4;line-height:1.5;}
.practice-scoresheet__section{display:flex;flex-direction:column;gap:7px;min-width:0;}
.practice-wager-editor{display:flex;flex-direction:column;gap:9px;padding:11px;background:#1A1A1A;border:1px solid #333;border-radius:8px;}
.practice-wager-editor__hint{font-size:10px;line-height:1.5;color:#999;}
.practice-wager-editor__row{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:9px;background:#202020;border:1px solid #333;border-radius:7px;}
.practice-wager-editor__row>strong{grid-column:1/-1;font-size:11px;color:#9FC4B4;}
.practice-wager-editor__row label{display:flex;flex-direction:column;gap:4px;font-size:9px;color:#aaa;min-width:0;}
.practice-wager-editor__row select,.practice-wager-editor__row input{width:100%;min-width:0;box-sizing:border-box;background:#111;color:#eee;border:1px solid #444;border-radius:6px;padding:8px;font:inherit;font-size:12px;}
.practice-wager-editor__row label:last-child{grid-column:1/-1;}
.practice-wager-editor button{flex:1;min-height:38px;}

.practice-scoresheet__section-title{color:#9A9A9A;}
.practice-scoresheet__empty{font-size:11px;color:#777;padding:10px;background:#1C1C1C;border-radius:7px;}
.practice-scoresheet__table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid #333;border-radius:7px;}
.practice-scoresheet__table{width:100%;border-collapse:collapse;font-size:10.5px;white-space:nowrap;color:#E0E0E0;}
.practice-scoresheet__table th{background:#252525;color:#B7D2C6;text-align:left;font-size:9px;text-transform:uppercase;padding:8px 6px;white-space:nowrap;}
.practice-scoresheet__table td{padding:8px 6px;border-top:1px solid #303030;color:#E0E0E0;white-space:nowrap;}
.practice-scoresheet__events{display:flex;flex-direction:column;gap:5px;}
.practice-scoresheet__event{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;padding:8px;background:#1C1C1C;border-radius:6px;font-size:10.5px;color:#E0E0E0;}
.practice-scoresheet__event>span:nth-child(2){color:#9FC4B4;text-align:right;}
.practice-scoresheet__event time{grid-column:1/-1;font-size:9px;color:#777;}
.league-scoresheet__team-numbers{display:flex;gap:8px;align-items:center;justify-content:center;color:#C4D8CE;font-size:10px;margin-top:8px;}
.league-scoresheet__team-numbers span{color:#7FA593;}
.league-scoresheet .view-toggle{margin-bottom:2px;}
.league-scoresheet .set-sheet{width:100%;box-sizing:border-box;}
.league-set-detail__players{display:flex;justify-content:center;align-items:center;gap:8px;color:#E5E7EB;font-size:11px;font-weight:700;}
.league-set-detail__players span:nth-child(2){color:#9FC4B4;font-weight:400;}
.league-set-detail .data-source-tag{margin:0;text-align:left;background:#202020;color:#9FC4B4;}
.league-set-detail .data-source-tag--verified{background:#16332A;color:#5FCF9E;}
.league-set-detail .data-source-tag--illustrative{background:#252525;color:#B0B0B0;}
.league-set-detail__total{font-weight:800;background:#16332A!important;color:#fff;}
.league-set-detail__summary{display:flex;flex-direction:column;gap:6px;color:#9A9A9A;font-size:10px;}
.league-set-detail__summary strong{color:#5FCF9E;font-size:11px;}
.league-set-detail__forfeit{background:#2A1F00;border:1px solid #92400E;color:#FCD34D;}
.league-team-scoresheet .back-sheet{gap:10px;}
.league-team-scoresheet .team-col{background:#1C1C1C;border:1px solid #333;border-radius:8px;padding:10px;}
.league-team-scoresheet .team-col__name{color:#9FC4B4;}
.league-team-scoresheet .team-col--away .team-col__name{color:#8CB7E0;}
.league-team-scoresheet .team-col__table-wrap{border-color:#333;}
.league-team-scoresheet .team-col__table td{background:#202020;color:#E5E7EB;border-color:#333;}
.league-team-scoresheet .team-col__rating-box{background:#202020;border-color:#333;}
.league-team-scoresheet .team-col__rating-row{color:#B0B0B0;}
.league-team-scoresheet .team-col__rating-row strong{color:#fff;}
.league-team-scoresheet .back-sheet__final{background:#1C1C1C;border-color:#333;}
.league-team-scoresheet .back-sheet__final-name,.league-team-scoresheet .back-sheet__final-score{color:#fff;}
.league-team-scoresheet .back-sheet__final-divider{color:#9FC4B4;}

.empty-state-ss { font-size: 12.5px; color: #5A5A5A; text-align: center; padding: 24px; background: #1C1C1C; border: 1.5px solid #2E2E2E; border-radius: 10px; }

.app__header { background: #0B3D2E; background-image: radial-gradient(circle at 50% 0%, #0F4A37 0%, #0B3D2E 70%); border-radius: 14px; padding: 16px 18px; color: #FFFFFF; }
.makeup-pending-banner { background: #2A1F00; border: 1.5px solid #92400E; border-radius: 12px; padding: 10px 14px; margin-bottom: 12px; font-size: 12px; color: #E0E0E0; line-height: 1.5; }
.makeup-pending-banner strong { color: #F59E0B; }
.makeup-pending-banner__reason { font-size: 11.5px; color: #9A9A9A; margin-top: 4px; }
.app__header-meta { font-size: 10.5px; letter-spacing: 0.06em; text-transform: uppercase; color: #9FC4B4; font-weight: 700; margin-bottom: 6px; }
.app__header-title { font-family: 'Archivo Black', sans-serif; font-size: 17px; color: #FFFFFF; }
.vs-sm { font-family: 'Archivo', sans-serif; font-weight: 400; color: #7FA593; font-size: 13px; margin: 0 4px; }

.view-toggle { display: flex; background: #1C1C1C; border: 1.5px solid #333333; border-radius: 11px; padding: 4px; gap: 4px; }
.view-toggle__btn { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 9px; border-radius: 8px; border: none; background: none; font-family: inherit; font-size: 12.5px; font-weight: 700; color: #9A9A9A; cursor: pointer; }
.view-toggle__btn--active { background: #0B3D2E; color: #FFFFFF; }

.set-nav { display: flex; align-items: center; justify-content: center; gap: 14px; }
.set-nav__btn { width: 32px; height: 32px; border-radius: 50%; border: 1.5px solid #3A3A3A; background: #1C1C1C; display: flex; align-items: center; justify-content: center; cursor: pointer; color: #E0E0E0; }
.set-nav__btn:disabled { opacity: 0.3; cursor: not-allowed; }
.set-nav__label { font-size: 12.5px; font-weight: 700; color: #E0E0E0; min-width: 80px; text-align: center; }
.scoresheet-detail-options { display: flex; justify-content: flex-end; margin-top: -5px; }
.scoresheet-detail-options__toggle { border: 1px solid #3A3A3A; border-radius: 7px; background: #1C1C1C; color: #9FC4B4; padding: 5px 9px; font: inherit; font-size: 10.5px; font-weight: 700; cursor: pointer; }
.rack-grid__row-innings td { background: #F7F7F7; color: #4A4A4A; font-size: 10.5px; }

.set-sheet { background: #FFFFFF; border: 1.5px solid #333333; border-radius: 14px; padding: 14px; }
.data-source-tag { font-size: 10px; font-weight: 600; padding: 6px 10px; border-radius: 7px; margin-bottom: 12px; text-align: center; }
.data-source-tag--verified { background: #16332A; color: #5FCF9E; }
.data-source-tag--illustrative { background: #2A2A2A; color: #9A9A9A; }
.set-sheet__header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.set-disposition { display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 18px 12px; margin: 10px 0; border: 1.5px solid #D1D5DB; border-radius: 10px; text-align: center; color: #374151; background: #F3F4F6; }
.set-disposition strong { font-size: 13px; letter-spacing: .06em; }
.set-disposition span { font-size: 11px; }
.set-disposition--forfeited { color: #92400E; background: #FFFBEB; border-color: #F59E0B; }
.set-disposition--makeup-pending { color: #92400E; background: #FFFBEB; border-color: #F59E0B; }
.set-disposition--unplayed { color: #4B5563; background: #F3F4F6; border-color: #9CA3AF; }
.set-disposition__players { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; color: #4B5563; font-size: 11px; margin-top: 8px; }
.set-sheet__num { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #5A5A5A; }
.set-sheet__venue { font-size: 11px; font-weight: 700; color: #FFFFFF; background: #3A3A3A; padding: 3px 9px; border-radius: 20px; }

.rack-grid__player-header { display: block; color: #FFFFFF; font-size: 12.5px; }
.rack-grid__player-header--home { background: #0B3D2E; }
.rack-grid__player-header--away { background: #1E3A5F; }
.rack-grid__player-header-inner { display: flex; align-items: center; gap: 8px; padding: 8px 10px; width: 100%; box-sizing: border-box; }
.rack-grid__rowlabel--th { text-align: left !important; background: #F2F2F2 !important; }
.rack-grid__player-name { font-size: 12.5px; font-weight: 700; color: #FFFFFF; white-space: nowrap; }
.rack-grid__player-rating { font-size: 10.5px; font-weight: 700; color: #FFFFFF; background: rgba(255,255,255,0.15); padding: 2px 8px; border-radius: 20px; white-space: nowrap; }

.rack-grid { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.rack-grid__group { border: 1px solid #333333; border-radius: 8px; overflow: hidden; max-width: 100%; min-width: 0; }
.rack-grid__scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; min-width: 0; }
.rack-grid table { border-collapse: collapse; table-layout: fixed; font-family: 'JetBrains Mono', monospace; font-size: 11px; color: #1A1A1A; }
.rack-grid th, .rack-grid td { padding: 7px 6px; text-align: center; border-bottom: 1px solid #E5E5E5; border-right: 1px solid #E5E5E5; width: 34px; min-width: 34px; max-width: 34px; }
.rack-grid th { background: #F2F2F2; font-weight: 700; color: #6A6A6A; font-family: 'Archivo', sans-serif; font-size: 10px; text-transform: uppercase; }
.rack-grid__rowlabel { text-align: left !important; font-family: 'Archivo', sans-serif !important; font-weight: 600; font-size: 10px !important; color: #4A4A4A; width: 108px !important; min-width: 108px !important; max-width: 108px !important; padding-left: 6px !important; padding-right: 8px !important; white-space: nowrap; position: sticky; left: 0; background: #FFFFFF; }
.rack-grid__rowlabel--timeout { vertical-align: middle; }
.rack-grid__safeties-col { background: #F7F7F7; font-weight: 700; color: #4A4A4A; font-size: 10.5px; width: 40px !important; min-width: 40px !important; max-width: 40px !important; }
.rack-grid__total-col { background: #F2F2F2; font-weight: 700; width: 60px !important; min-width: 60px !important; max-width: 60px !important; }
.rack-grid__total-col--strong { color: #1A1A1A; font-size: 12px; font-weight: 700; }
.rack-grid__filler-col { background: transparent; border-right: none !important; padding: 0 !important; }
.rack-grid__row-timeout td { background: #FAFAFA; height: 26px; padding-top: 0; padding-bottom: 0; }
.rack-grid__timeout-cell { text-align: center; vertical-align: middle; padding-left: 0; padding-right: 0; }
.timeout-chip { display: inline-block; font-family: 'Archivo', sans-serif; font-size: 8px; font-weight: 700; line-height: 1; padding: 4px 5px; border-radius: 5px; white-space: nowrap; }
.timeout-chip--home { background: #DCEAE2; color: #1F6B4A; }
.timeout-chip--away { background: #DCE6F0; color: #1E3A5F; }
.rack-grid__row-home-total td, .rack-grid__row-away-total td { background: #EFEFEF; font-weight: 700; }
.rack-grid__row-home-total .rack-grid__rowlabel, .rack-grid__row-away-total .rack-grid__rowlabel { background: #EFEFEF; }

.set-sheet__footer { display: flex; justify-content: center; align-items: center; font-size: 11px; color: #5A5A5A; margin-top: 10px; margin-bottom: 10px; }
.set-winner-badge { width: 100%; box-sizing: border-box; text-align: center; font-size: 13px; font-weight: 700; padding: 10px 12px; border-radius: 10px; }
.set-winner-badge--home { color: #5FCF9E; background: #16332A; border: 1.5px solid #1F6B4A; }
.set-winner-badge--away { color: #6FA8DC; background: #16273A; border: 1.5px solid #1E3A5F; }

.back-sheet { display: flex; flex-direction: column; gap: 14px; }
.back-sheet__columns { display: flex; flex-direction: column; gap: 14px; }
.team-col { background: #FFFFFF; border: 1.5px solid #D0D0D0; border-radius: 14px; padding: 14px; }
.team-col__name { font-size: 13px; font-weight: 700; color: #1F6B4A; margin-bottom: 10px; }
.team-col--away .team-col__name { color: #1E3A5F; }
.team-col__table-wrap { border: 1px solid #333333; border-radius: 8px; overflow: hidden; margin-bottom: 10px; }
.team-col__table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
.team-col__table th { text-align: center; padding: 5px 3px; font-size: 9px; font-weight: 700; text-transform: uppercase; color: #FFFFFF; background: #0B3D2E; border-bottom: none; }
.team-col--away .team-col__table th { background: #1E3A5F; }
.team-col__table td { text-align: center; padding: 6px 3px; border-bottom: 1px solid #E5E5E5; font-family: 'JetBrains Mono', monospace; color: #1A1A1A; }
.team-col__row--won-home { background: #DCEAE2; }
.team-col__row--won-away { background: #DCE6F0; }
.team-col__total-cell { font-weight: 700; color: #1A1A1A; }
.team-col__rating-box { background: #F7F7F7; border: 1px solid #D0D0D0; border-radius: 8px; padding: 9px 10px; margin-bottom: 8px; }
.team-col__rating-row { display: flex; justify-content: space-between; font-size: 11px; color: #5A5A5A; padding: 3px 0; }
.team-col__rating-row strong { font-family: 'JetBrains Mono', monospace; color: #1A1A1A; }
.team-col__rating-row--bonus strong { color: #1F6B4A; }
.team-col__rating-row--penalty strong { color: #C05A10; }
.team-col__final { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background: #0B3D2E; border-radius: 9px; color: #FFFFFF; font-size: 12.5px; font-weight: 700; }
.team-col--away .team-col__final { background: #1E3A5F; }
.team-col__final strong { font-family: 'Archivo Black', sans-serif; font-size: 18px; color: #FFFFFF; }

.back-sheet__final { display: flex; align-items: center; justify-content: space-between; background: #FFFFFF; border: 1.5px solid #D0D0D0; border-radius: 14px; padding: 16px 18px; }
.back-sheet__final--home { background: #0B3D2E; border-color: #0B3D2E; }
.back-sheet__final--away { background: #1E3A5F; border-color: #1E3A5F; }
.back-sheet__final-team { flex: 1; }
.back-sheet__final-team--right { text-align: right; }
.back-sheet__final-name { font-size: 11px; font-weight: 600; color: #6A6A6A; margin-bottom: 2px; }
.back-sheet__final--home .back-sheet__final-name, .back-sheet__final--away .back-sheet__final-name { color: rgba(255,255,255,0.65); }
.back-sheet__final-score { font-family: 'Archivo Black', sans-serif; font-size: 32px; color: #1A1A1A; }
.back-sheet__final--home .back-sheet__final-score, .back-sheet__final--away .back-sheet__final-score { color: #FFFFFF; }
.back-sheet__final-divider { font-size: 9px; letter-spacing: 0.12em; font-weight: 700; color: #AAAAAA; padding: 0 14px; }
.back-sheet__final--home .back-sheet__final-divider, .back-sheet__final--away .back-sheet__final-divider { color: rgba(255,255,255,0.45); }
`;
