import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  BarChart3, Trophy, Dumbbell, Award, ChevronRight, MapPin, Calendar, Building2,
  Newspaper, Wrench, AlertCircle, Users, Check, TrendingUp, Settings2, Upload,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useActiveSession } from "./ActiveSessionContext";
import { PageHeader, TabBar, navItemsForRole, LEAGUE_NAV_ITEMS, shellCss, AccessDenied } from "./Shell";
import { css, Loader } from "./AdminApp";
import * as db from "./db";
import { getActiveTeamIds, getCaptainTeamIds, isCaptainOfTeam } from "./teamMembership";
import { listCaptainPendingMakeups } from "./captainMakeups";
import TeamContextSelector from "./TeamContextSelector";
import Scoresheet from "./Scoresheet";
import { dnoProgressionHistoryStatus, allocateDnoProgressionShares, groupPracticeHistoryEntries } from "./practiceOpponentShortcuts";

// Free-text schedule dates are typically M/D/YYYY (same format used
// throughout the rest of the app) -- an unparseable value is treated as
// "no date" rather than guessing.
function parseWeekDate(str) {
  const timestamp = db.parseScheduleDate(str);
  return timestamp == null ? null : new Date(timestamp);
}
function opponentName(pairing, teamId, teams) {
  const oppId = pairing.homeTeamId === teamId ? pairing.awayTeamId : pairing.homeTeamId;
  return teams.find(t => t.id === oppId)?.name ?? "TBD";
}
// Same win/loss/points-string logic MatchRow uses below, generalized to a
// match tagged with _teamId (see db.mostRecentCompletedMatch) instead of
// always reading it off a single overview.team.id.
function matchResultLabel(m) {
  const isHome = m.team_home_id === m._teamId;
  const myPts = isHome ? m.team_home_points : m.team_away_points;
  const oppPts = isHome ? m.team_away_points : m.team_home_points;
  return m.is_makeup_pending ? "Makeup Pending" : (myPts != null && oppPts != null ? `${myPts} – ${oppPts}` : "—");
}
function matchOpponentName(m) {
  const isHome = m.team_home_id === m._teamId;
  return isHome ? m.team_away_name : m.team_home_name;
}

export function groupRecentActivity(items, limit = 4) {
  const visibleItems = (items ?? []).slice(0, limit);
  const groups = new Map();

  visibleItems.forEach(item => {
    const existing = groups.get(item.type) ?? {
      type: item.type,
      typeLabel: item.typeLabel ?? item.type,
      latestTimestamp: item.timestamp ?? null,
      items: [],
    };
    existing.items.push(item);
    if (
      existing.latestTimestamp == null ||
      (item.timestamp != null && new Date(item.timestamp).getTime() > new Date(existing.latestTimestamp).getTime())
    ) {
      existing.latestTimestamp = item.timestamp;
    }
    groups.set(item.type, existing);
  });

  return [...groups.values()]
    .map(group => ({
      ...group,
      items: [...group.items].sort((a, b) =>
        (b.timestamp ? new Date(b.timestamp).getTime() : 0) -
        (a.timestamp ? new Date(a.timestamp).getTime() : 0)
      ),
    }))
    .sort((a, b) =>
      (b.latestTimestamp ? new Date(b.latestTimestamp).getTime() : 0) -
      (a.latestTimestamp ? new Date(a.latestTimestamp).getTime() : 0)
    );
}

export function buildRecentActivity(teamOverviews, practiceGames, playerNum = null) {
  const leagueItems = (teamOverviews ?? []).flatMap(overview =>
    (overview.myCompleted ?? []).map(match => {
      const isHome = match.team_home_id === overview.team.id;
      const myPoints = isHome ? match.team_home_points : match.team_away_points;
      const opponentPoints = isHome ? match.team_away_points : match.team_home_points;
      const opponent = isHome ? match.team_away_name : match.team_home_name;
      const sets = (match.state?.sets ?? []).filter(set => set?.playerHome && set?.playerAway && (String(set.playerHome.num) === String(playerNum) || String(set.playerAway.num) === String(playerNum)));
      const rackTotals = sets.reduce((totals, set) => {
        const playerIsHome = String(set.playerHome.num) === String(playerNum);
        for (const rack of set.racks ?? []) {
          const mine = Number(playerIsHome ? rack.home : rack.away);
          const theirs = Number(playerIsHome ? rack.away : rack.home);
          if (!Number.isFinite(mine) || !Number.isFinite(theirs) || mine === theirs) continue;
          if (mine > theirs) totals.wins++; else totals.losses++;
        }
        return totals;
      }, { wins: 0, losses: 0 });
      const timestamp = match.confirmed_at || match.created_at || null;
      return {
        key: `league:${match.id}:${overview.team.id}`, type: "league", timestamp,
        title: `${(teamOverviews ?? []).length > 1 ? `${overview.team.name} — ` : ""}vs ${opponent || "Opponent"}`,
        dateLabel: match.week_date || (timestamp ? new Date(timestamp).toLocaleDateString() : "Date unavailable"),
        divisionId: match.division_id ?? null, typeLabel: "League",
        scoreLabel: myPoints != null && opponentPoints != null ? `${myPoints} – ${opponentPoints}` : "—",
        gamesLabel: sets.length ? `${rackTotals.wins}–${rackTotals.losses}` : "—",
        outcomeLabel: match.is_makeup_pending ? "Makeup Pending" : myPoints != null && opponentPoints != null ? (myPoints > opponentPoints ? "Won" : myPoints < opponentPoints ? "Lost" : "Tied") : "Completed",
        resultLabel: match.is_makeup_pending ? "Makeup Pending" : myPoints != null && opponentPoints != null ? `${myPoints} – ${opponentPoints}` : "Result unavailable",
      };
    })
  );
  const dnoShares = allocateDnoProgressionShares(practiceGames ?? []);
  const groupedPractice = groupPracticeHistoryEntries(practiceGames ?? [], dnoShares);
  const practiceItems = groupedPractice.map(entry => {
    if (entry.type === "dno") {
      const amount = entry.finalAmount ?? entry.runningStatus?.amount ?? 0;
      const outcomeLabel = entry.settled ? amount > 0 ? "Won" : amount < 0 ? "Lost" : "Even" : "In progress";
      const wagerLabel = entry.settled
        ? `${amount > 0 ? "+" : amount < 0 ? "−" : ""}$${Math.abs(amount).toFixed(2)}`
        : (entry.runningStatus?.label ?? "In progress");
      return {
        key: `practice-dno:${entry.progressionId}`, type: "practice", timestamp: entry.timestamp, typeLabel: "Practice",
        title: `Double or Nothing vs ${entry.opponentName}`, dateLabel: new Date(entry.timestamp).toLocaleDateString(),
        scoreLabel: `Sets ${entry.setsWon}–${entry.setsLost}`, gamesLabel: `Games ${entry.gamesWon}–${entry.gamesLost}`,
        wagerLabel, wagerColor: amount > 0 ? "#5FCF9E" : amount < 0 ? "#F87171" : "#A3A3A3",
        outcomeLabel, isDnoProgression: true, progressionGames: entry.games,
      };
    }
    const game = entry.game;
    const timestamp = game.played_at || game.completed_at || game.created_at || null;
    const net = Number(game.my_winnings ?? 0) - Number(game.opponent_winnings ?? 0);
    const wagerAmount = game.winner != null ? net : null;
    const outcomeLabel = game.dno_match_outcome === "interrupted" ? "Interrupted" : game.winner === "me" ? "Won" : game.winner === "opponent" ? "Lost" : "In progress";
    const wagerColor = outcomeLabel === "Won" ? "#5FCF9E" : outcomeLabel === "Lost" ? "#F87171" : "#A3A3A3";
    return {
      key: `practice:${game.id}`, type: "practice", timestamp, typeLabel: "Practice",
      title: game.practice_type === "skills_drills" ? "Skills & Drills" : `Practice vs ${game.opponent_name || "Opponent"}`,
      dateLabel: timestamp ? new Date(timestamp).toLocaleDateString() : "Date unavailable",
      scoreLabel: game.practice_type !== "skills_drills" ? `${game.my_score ?? 0} – ${game.opponent_score ?? 0}` : null,
      gamesLabel: game.practice_type !== "skills_drills" ? `${game.game_wins ?? 0}–${game.game_losses ?? 0}` : null,
      wagerLabel: game.practice_type === "opponent" && wagerAmount != null ? `${wagerAmount > 0 ? "+" : wagerAmount < 0 ? "−" : ""}$${Math.abs(wagerAmount).toFixed(2)}` : null,
      wagerColor, outcomeLabel, resultLabel: game.winner === "me" ? "Won" : game.winner === "opponent" ? "Lost" : "Completed",
    };
  });
  return [...leagueItems, ...practiceItems].sort((a, b) => (b.timestamp ? new Date(b.timestamp).getTime() : 0) - (a.timestamp ? new Date(a.timestamp).getTime() : 0));
}

// ─── Home ───────────────────────────────────────────────────────────────────
export function Home() {
  const { profile } = useAuth();
  const { showOpenPracticeIndicator } = useActiveSession();
  const navigate = useNavigate();
  // undefined = loading, [] = not linked to any current team. One entry per
  // Teams the user currently plays on or captains. Captain assignments are
  // independent of player roster membership.
  const [teamOverviews, setTeamOverviews] = useState(undefined);
  const [snapshotStats, setSnapshotStats] = useState(undefined); // undefined = loading/n-a, null = no player_num linked
  const [recentPracticeGames, setRecentPracticeGames] = useState(undefined); // undefined = loading, [] = none
  const [recentActivityView, setRecentActivityView] = useState("preview");
  const [expandedRecentActivityKey, setExpandedRecentActivityKey] = useState(null);
  const [accountTasks, setAccountTasks] = useState([]);
  const [identitySetupDismissed, setIdentitySetupDismissed] = useState(false);

  // Show this one-time onboarding reminder only for accounts created after
  // the Identity & Connections experience is introduced. Keep acknowledgement
  // per account on this device so it does not reappear on subsequent visits.
  const identitySetupStorageKey = profile?.id ? `iba-identity-setup-reviewed:${profile.id}` : null;
  const identitySetupEligible = !!profile?.created_at &&
    new Date(profile.created_at).getTime() >= new Date("2026-12-16T00:00:00Z").getTime();

  useEffect(() => {
    if (!identitySetupStorageKey) return;
    setIdentitySetupDismissed(localStorage.getItem(identitySetupStorageKey) === "true");
  }, [identitySetupStorageKey]);

  useEffect(() => {
    if (!profile) return;
    setTeamOverviews(undefined);
    db.getMyTeamsOverview(profile).then(setTeamOverviews).catch(() => setTeamOverviews([]));
  }, [profile?.team_memberships, profile?.captain_team_ids, profile?.player_num]);

  const refreshAccountTasks = async () => {
    try { setAccountTasks(await db.listAccountConnectionTasks()); }
    catch { setAccountTasks([]); }
  };
  useEffect(() => {
    if (!profile?.id) return;
    void refreshAccountTasks();
  }, [profile?.id]);

  const resolveAccountTask = async (task, accept) => {
    if (task.task_type === "connection") {
      await db.respondAccountConnection(task.connection_id, accept);
    } else if (task.task_type === "history") {
      await db.respondPracticeHistoryConfirmation(task.task_id, accept);
    }
    await refreshAccountTasks();
    if (accept && task.task_type === "history") {
      db.listMyPracticeGames(profile.id).then(games => setRecentPracticeGames(games ?? [])).catch(() => {});
    }
  };

  useEffect(() => {
    if (!profile?.id) return;
    setRecentPracticeGames(undefined);
    db.listMyPracticeGames(profile.id).then(games => setRecentPracticeGames(games ?? [])).catch(() => setRecentPracticeGames([]));
  }, [profile?.id]);

  useEffect(() => {
    if (teamOverviews === undefined) return;
    if (!profile?.player_num || teamOverviews.length === 0) { setSnapshotStats(null); return; }
    setSnapshotStats(undefined);
    Promise.all(teamOverviews.map(async (o) => {
      const [teamRank, mvpRank] = await Promise.all([
        db.getTeamStandingsRow(o.team.id, o.team.division_id),
        db.getPlayerMvpRankRow(profile.player_num, o.team.division_id),
      ]);
      return { teamId: o.team.id, teamName: o.team.name, teamRank, mvpRank };
    })).then(setSnapshotStats).catch(() => setSnapshotStats([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamOverviews, profile?.player_num]);

  const today = new Date(); today.setHours(0, 0, 0, 0);
  // One nearest-upcoming-match entry per team, soonest first -- collapses to
  // the single card it always used to be when there's only one team.
  const nextMatches = (teamOverviews ?? []).map(o => {
    const upcoming = o.myWeeks
      .map(w => ({ ...w, _date: parseWeekDate(w.date) }))
      .filter(w => w._date && w._date >= today)
      .sort((a, b) => a._date - b._date);
    const nextWeek = upcoming[0];
    if (!nextWeek) return null;
    const p = nextWeek.pairings[0];
    return {
      teamId: o.team.id, teamName: o.team.name, _date: nextWeek._date,
      date: nextWeek.date, week: nextWeek.week, venue: o.team.venue,
      opponent: opponentName(p, o.team.id, o.teams),
    };
  }).filter(Boolean).sort((a, b) => a._date - b._date);
  const showTeamLabels = (teamOverviews ?? []).length > 1;

  const recentActivity = buildRecentActivity(teamOverviews ?? [], recentPracticeGames ?? [], profile?.player_num ?? null);
  const recentActivityGroups = groupRecentActivity(recentActivity, recentActivityView === "all" ? 10 : recentActivityView === "recent" ? 4 : 2);
  const captainMakeups = listCaptainPendingMakeups(teamOverviews ?? [], getCaptainTeamIds(profile));
  const homeLoading = !!profile && (teamOverviews === undefined || snapshotStats === undefined || recentPracticeGames === undefined);

  const areas = [
    { key: "stats", label: "My Stats", desc: "Your record & stats", icon: BarChart3, path: "/my-stats" },
    { key: "leagues", label: "Leagues", desc: "Matches, standings & more", icon: Trophy, path: "/leagues" },
    { key: "practice", label: "Practice", desc: "Play & track practice games", icon: Dumbbell, path: "/practice" },
    { key: "teamsplayers", label: "Teams and Players", desc: "Find league players and teams", icon: Users, path: "/teams-and-players" },
    { key: "tournaments", label: "Tournaments", desc: "Brackets & tournament play", icon: Award, path: "/tournaments" },
    ...(profile?.role === "manager"
      ? [{ key: "office", label: "League Office", desc: "Full league administration", icon: Wrench, path: "/league-office" }]
      : []),
  ];

  return (
    <div className="app">
      <style>{css}</style>
      <style>{shellCss}</style>
      <style>{dashboardCss}</style>
      <PageHeader title="Home" subtitle={profile ? `Welcome, ${[profile.first_name, profile.last_name].filter(Boolean).join(" ") || profile.username}` : undefined} hideBack />
      <div className="tab-content" style={showOpenPracticeIndicator ? { paddingBottom: "calc(210px + env(safe-area-inset-bottom, 0px))" } : undefined}>
        {homeLoading ? <Loader /> : <>
        {identitySetupEligible && !identitySetupDismissed && (
          <DashCard icon={Users} title="Finish Setting Up Your Account">
            <div className="match-row" style={{alignItems:"center",gap:10}}>
              <div style={{minWidth:0,flex:1}}>
                <div className="match-row__meta" style={{whiteSpace:"normal",lineHeight:1.5}}>
                  Review your Account Code and connection options. Connecting another player is optional, and an IBA Player ID is only needed if you play in the IBA league.
                </div>
              </div>
            </div>
            <button type="button" className="btn-primary" onClick={() => navigate("/me?identity=1")}>
              Review Identity &amp; Connections <ChevronRight size={15}/>
            </button>
            <button type="button" className="link-btn" onClick={() => {
              if (identitySetupStorageKey) localStorage.setItem(identitySetupStorageKey, "true");
              setIdentitySetupDismissed(true);
            }}>
              I’ve reviewed this
            </button>
          </DashCard>
        )}

        {accountTasks.length > 0 && (
          <DashCard icon={Users} title="Account Connections">
            {accountTasks.map(task => (
              <div key={task.task_id} className="match-row" style={{alignItems:"center",gap:10}}>
                <div style={{minWidth:0,flex:1}}>
                  <div className="match-row__opponent">{task.task_type === "connection" ? "Connection request" : "Practice history"} · {task.other_name || "Player"}</div>
                  <div className="match-row__meta">{task.task_type === "history" ? `${task.match_count} historical match(es) to confirm` : "Connect your accounts to share Practice matches"}</div>
                </div>
                {task.direction === "incoming" ? (
                  <div style={{display:"flex",gap:5,flexShrink:0}}>
                    <button className="btn-icon btn-icon--confirm" onClick={() => resolveAccountTask(task,true)} aria-label="Approve account task"><Check size={14}/></button>
                    <button className="btn-icon" onClick={() => resolveAccountTask(task,false)}>Decline</button>
                  </div>
                ) : <span className="match-row__meta">Waiting</span>}
              </div>
            ))}
          </DashCard>
        )}

        {captainMakeups.length > 0 && (
          <DashCard icon={AlertCircle} title="Pending Makeups">
            {captainMakeups.map(({ match, overview }) => (
              <MatchRow key={match.id} item={match} overview={overview} clickable={false} />
            ))}
          </DashCard>
        )}

        {nextMatches.map(nm => (
          <Link key={nm.teamId} to="/leagues" className="next-match-card">
            <div className="next-match-card__eyebrow">
              Next Match{nm.week ? ` · Week ${nm.week}` : ""}{showTeamLabels ? ` · ${nm.teamName}` : ""}
            </div>
            <div className="next-match-card__opponent">vs {nm.opponent}</div>
            <div className="next-match-card__meta">
              <Calendar size={11} /> {nm.date}
              {nm.venue && <><MapPin size={11} style={{marginLeft:8}} /> {nm.venue}</>}
            </div>
          </Link>
        ))}

        <div className="area-grid">
          {areas.map(a => {
            const Icon = a.icon;
            return (
              <Link key={a.key} to={a.path} className="area-card">
                <div className="area-card__icon"><Icon size={22} /></div>
                <div className="area-card__label">{a.label}</div>
                <div className="area-card__desc">{a.desc}</div>
              </Link>
            );
          })}
        </div>

        {(getActiveTeamIds(profile).length > 0 || profile?.player_num) && (
          <DashCard icon={TrendingUp} title="Your Standing">
            {snapshotStats === undefined && <Loader />}
            {snapshotStats === null && (
              <div className="dash-empty">Link your player number in My Profile to see your rank here.</div>
            )}
            {snapshotStats && snapshotStats.length === 0 && (
              <div className="dash-empty">No standings yet for your team's division.</div>
            )}
            {snapshotStats && snapshotStats.map(s => (
              <div key={s.teamId} className="match-row">
                <div className="match-row__opponent">{s.teamName}</div>
                <div className="match-row__meta">
                  {s.teamRank ? `Team: ${s.teamRank.rank} of ${s.teamRank.totalTeams}` : "Team: not yet ranked"}
                  {s.mvpRank ? ` · You: #${s.mvpRank.rank} of ${s.mvpRank.totalPlayers}` : ""}
                </div>
              </div>
            ))}
          </DashCard>
        )}

        <DashCard icon={Calendar} title="Recent Activity">
            {recentActivity.length === 0 ? (
              <div className="dash-empty">No recent league or practice activity yet.</div>
            ) : (
              <>
                {(
                  <div className="recent-activity-groups">
                    {recentActivityGroups.map(group => (
                      <section key={group.type} className="recent-activity-group">
                        <div className="recent-activity-group__header" aria-label={group.typeLabel}>
                          <span>{group.typeLabel}</span>
                          <span className="recent-activity-group__count">{group.items.length}</span>
                        </div>
                        <div className="recent-activity-group__items">
                          {group.items.map(item => (
                            <div key={item.key} className="recent-activity-item">
                              <button
                                type="button"
                                className="match-row recent-activity-row"
                                onClick={() => setExpandedRecentActivityKey(current => current === item.key ? null : item.key)}
                                aria-expanded={expandedRecentActivityKey === item.key}
                                aria-label={expandedRecentActivityKey === item.key ? "Collapse details: " + item.title : "Show details: " + item.title}
                              >
                                <span style={{minWidth:0,flex:1,textAlign:"left"}}>
                                  <span className="match-row__opponent" style={{display:"block"}}>{item.title}</span>
                                  <span className="match-row__meta" style={{display:"block",marginTop:3,whiteSpace:"normal"}}>
  <Calendar size={10} /> {item.dateLabel}
  {item.scoreLabel ? ` · Score ${item.scoreLabel}` : ""}
  {item.gamesLabel ? ` · Games ${item.gamesLabel}` : ""}
  {item.outcomeLabel ? <> · <span style={{color:item.outcomeLabel === "Won" ? "#5FCF9E" : item.outcomeLabel === "Lost" ? "#F87171" : "#A3A3A3",fontWeight:700}}>{item.outcomeLabel}</span></> : ""}
  {item.wagerLabel ? <> · <span style={{color:item.wagerColor ?? "#A3A3A3",fontWeight:700}}>{item.wagerLabel}</span></> : ""}
</span>
                                </span>
                                <ChevronRight size={14} color="#6A6A6A" style={{transform: expandedRecentActivityKey === item.key ? "rotate(90deg)" : "none"}} />
                              </button>
                              {expandedRecentActivityKey === item.key && (
                                <div className="recent-activity-detail" onClick={event => event.stopPropagation()}>
                                  {item.isDnoProgression ? (
                                    <div style={{padding:"8px 12px"}}>
                                      {item.progressionGames.map((game,index) => {
                                        const status = dnoProgressionHistoryStatus(game);
                                        const outcome = game.winner === "me" ? "Won" : game.winner === "opponent" ? "Lost" : "In progress";
                                        const color = outcome === "Won" ? "#5FCF9E" : outcome === "Lost" ? "#F87171" : "#A3A3A3";
                                        return <div key={game.id} style={{display:"flex",justifyContent:"space-between",gap:10,padding:"7px 0",borderBottom:"1px solid #292929"}}>
                                          <span style={{minWidth:0}}>
                                            <strong style={{color}}>{`Match ${index + 1} · ${outcome}`}</strong>
                                            <span className="match-row__meta" style={{display:"block"}}>{game.game_type === "8ball" ? "8-Ball" : game.game_type === "9ball" ? "9-Ball" : game.game_type === "10ball" ? "10-Ball" : game.game_type || "Practice"} · `${game.my_score ?? 0}–${game.opponent_score ?? 0}` · Games `${game.game_wins ?? 0}–${game.game_losses ?? 0}`</span>
                                          </span>
                                          {status && <strong style={{color:status.color,whiteSpace:"nowrap",fontSize:12}}>{status.label}</strong>}
                                        </div>;
                                      })}
                                    </div>
                                  ) : (
                                    <Scoresheet
                                      match={item.type === "league"
                                        ? (teamOverviews ?? []).flatMap(overview => overview.myCompleted ?? []).find(match => String(match.id) === String(item.key.split(":")[1]))
                                        : null}
                                      practiceGame={item.type === "practice"
                                        ? (recentPracticeGames ?? []).find(game => String(game.id) === String(item.key.split(":")[1]))
                                        : null}
                                      profile={profile}
                                      onClose={() => setExpandedRecentActivityKey(null)}
                                      closeLabel="Collapse details"
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
                <div style={{display:"flex",gap:16,flexWrap:"wrap",marginTop:8}}>
                  {recentActivityView === "preview" ? (
                    <button type="button" className="link-btn" onClick={() => {
                      setRecentActivityView("recent");
                      setExpandedRecentActivityKey(null);
                    }}>Expand</button>
                  ) : (
                    <>
                      {recentActivityView === "recent" && recentActivity.length > 4 && (
                        <button type="button" className="link-btn" onClick={() => {
                          setRecentActivityView("all");
                          setExpandedRecentActivityKey(null);
                        }}>View all activity ({Math.min(recentActivity.length, 10)})</button>
                      )}
                      {recentActivityView === "all" && (
                        <button type="button" className="link-btn" onClick={() => {
                          setRecentActivityView("recent");
                          setExpandedRecentActivityKey(null);
                        }}>Show less</button>
                      )}
                      <button type="button" className="link-btn" onClick={() => {
                        setRecentActivityView("preview");
                        setExpandedRecentActivityKey(null);
                      }}>Collapse</button>
                    </>
                  )}
                </div>
              </>
            )}
          </DashCard>
        </>}
      </div>
      <TabBar />
    </div>
  );
}

// ─── Leagues dashboard ──────────────────────────────────────────────────────
export function TeamsPlayersDashboard() {
  const navigate = useNavigate();
  return (
    <div className="app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
      <PageHeader title="Teams and Players" />
      <div className="tab-content">
        <Link to="/player-lookup" className="office-list-item">
          <Users size={16} /><span>Player Lookup</span>
          <ChevronRight size={14} style={{marginLeft:"auto"}} color="#6A6A6A" />
        </Link>
        <Link to="/team-lookup" className="office-list-item">
          <Building2 size={16} /><span>Team Lookup</span>
          <ChevronRight size={14} style={{marginLeft:"auto"}} color="#6A6A6A" />
        </Link>
      </div>
      <TabBar />
    </div>
  );
}

export function LeaguesDashboard() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const isManager = profile?.role === "manager";
  const [selectedTeamId, setSelectedTeamId] = useState(null);
  const selectedTeamIds = [...new Set([...getActiveTeamIds(profile), ...getCaptainTeamIds(profile)])];
  const effectiveTeamId = selectedTeamId && selectedTeamIds.includes(selectedTeamId)
    ? selectedTeamId
    : selectedTeamIds[0] ?? null;
  const isCaptainOfSelectedTeam = isCaptainOfTeam(profile, effectiveTeamId);
  const [overview, setOverview] = useState(undefined); // selected-team detail for captain tools
  const [allTeamOverviews, setAllTeamOverviews] = useState(undefined);
  const [myTeamStandings, setMyTeamStandings] = useState(undefined);
  const [lineupPlans, setLineupPlans] = useState(undefined); // undefined until initial team context has loaded
  const [unavailability, setUnavailability] = useState(undefined); // undefined until initial team context has loaded
  const [markingWeekId, setMarkingWeekId] = useState(null);
  const [reasonInput, setReasonInput] = useState("");
  const [view, setView] = useState("main"); // "main" | "upcoming" | "previous"
  const [leagueNews, setLeagueNews] = useState(undefined); // undefined until published announcements load

  const refreshUnavailability = () => { if (effectiveTeamId) db.listTeamUnavailability(effectiveTeamId).then(setUnavailability); };

  useEffect(() => {
    let cancelled = false;
    if (!effectiveTeamId) {
      setOverview(null);
      setLineupPlans([]);
      setUnavailability([]);
      return () => { cancelled = true; };
    }

    setOverview(undefined);
    setLineupPlans(undefined);
    setUnavailability(undefined);
    Promise.all([
      db.getTeamScheduleOverview(effectiveTeamId),
      db.listTeamLineupPlans(effectiveTeamId),
      db.listTeamUnavailability(effectiveTeamId),
    ]).then(([nextOverview, plans, unavailable]) => {
      if (cancelled) return;
      setOverview(nextOverview ?? null);
      setLineupPlans(plans ?? []);
      setUnavailability(unavailable ?? []);
    }).catch(() => {
      if (cancelled) return;
      setOverview(null);
      setLineupPlans([]);
      setUnavailability([]);
    });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveTeamId]);

  useEffect(() => {
    let cancelled = false;
    if (!profile || selectedTeamIds.length === 0) {
      setAllTeamOverviews([]);
      setMyTeamStandings([]);
      return () => { cancelled = true; };
    }
    setAllTeamOverviews(undefined);
    setMyTeamStandings(undefined);
    db.getMyTeamsOverview(profile).then(async overviews => {
      if (cancelled) return;
      const rows = await Promise.all((overviews ?? []).map(async o => ({
        teamId: o.team.id,
        teamName: o.team.name,
        standing: await db.getTeamStandingsRow(o.team.id, o.team.division_id).catch(() => null),
      })));
      if (cancelled) return;
      setAllTeamOverviews(overviews ?? []);
      setMyTeamStandings(rows);
    }).catch(() => {
      if (cancelled) return;
      setAllTeamOverviews([]);
      setMyTeamStandings([]);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.team_memberships, profile?.captain_team_ids, profile?.player_num]);

  useEffect(() => {
    let cancelled = false;
    setLeagueNews(undefined);
    if (!profile?.id) {
      setLeagueNews([]);
      return () => { cancelled = true; };
    }
    db.listPublishedLeagueNews()
      .then(posts => { if (!cancelled) setLeagueNews(posts ?? []); })
      .catch(() => { if (!cancelled) setLeagueNews([]); });
    return () => { cancelled = true; };
  }, [profile?.id]);

  const leaguesLoading = overview === undefined || lineupPlans === undefined || unavailability === undefined || allTeamOverviews === undefined || myTeamStandings === undefined || leagueNews === undefined;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const upcomingAll = overview && Array.isArray(overview.myWeeks) ? overview.myWeeks
    .map(w => ({ ...w, _date: parseWeekDate(w.date) }))
    .filter(w => w._date && w._date >= today)
    .sort((a, b) => a._date - b._date) : [];
  const previousAll = Array.isArray(overview?.myCompleted) ? overview.myCompleted : [];
  const captainMakeups = listCaptainPendingMakeups(allTeamOverviews ?? [], getCaptainTeamIds(profile));
  const upcomingWeekIds = new Set(upcomingAll.map(w => w.id));
  const safeLineupPlans = Array.isArray(lineupPlans) ? lineupPlans : [];
  const safeUnavailability = Array.isArray(unavailability) ? unavailability : [];
  const upcomingPlans = safeLineupPlans.filter(p => upcomingWeekIds.has(p.scheduleWeekId) && ((Array.isArray(p.players) && p.players.length > 0) || p.note));
  const myUnavailableByWeek = new Map(
    safeUnavailability.filter(u => u.playerNum === profile?.player_num).map(u => [u.scheduleWeekId, u])
  );
  const markUnavailable = async (weekId) => {
    await db.setUnavailability(effectiveTeamId, weekId, profile.player_num, reasonInput, profile.id);
    setReasonInput(""); setMarkingWeekId(null);
    refreshUnavailability();
  };
  const markAvailableAgain = async (weekId) => {
    await db.clearUnavailability(effectiveTeamId, weekId, profile.player_num);
    refreshUnavailability();
  };

  if (view === "upcoming" || view === "previous") {
    const isUpcoming = view === "upcoming";
    return (
      <div className="app">
        <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
        <PageHeader title={isUpcoming ? "Upcoming Matches" : "Previous Matches"} />
        <div className="tab-content">
          {(isUpcoming ? upcomingAll : previousAll).length === 0
            ? <div className="empty-state">No {isUpcoming ? "upcoming" : "previous"} matches.</div>
            : (isUpcoming ? upcomingAll : previousAll).map((item, i) => (
                <MatchRow key={i} isUpcoming={isUpcoming} item={item} overview={overview} />
              ))
          }
          <button className="btn-secondary" onClick={() => setView("main")} style={{marginTop:4}}>← Back to Leagues</button>
        </div>
        <TabBar />
      </div>
    );
  }

  return (
    <div className="app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
      <PageHeader title="Leagues" backFallback="/" />
      <div className="tab-content">
        {selectedTeamIds.length > 1 && allTeamOverviews?.length > 1 && <TeamContextSelector teams={allTeamOverviews.map(item => ({id:item.team.id,name:item.team.name,context:item.team.context ?? ""}))} value={effectiveTeamId} onChange={setSelectedTeamId} />}
        {leaguesLoading ? <Loader /> : <>
        {leagueNews.length > 0 && (
          <DashCard icon={Newspaper} title="League News">
            {leagueNews.map(post => (
              <div key={post.id} className="match-row" style={{paddingTop:9,paddingBottom:9}}>
                <div className="match-row__opponent">{post.title}</div>
                <div className="match-row__meta" style={{marginTop:3}}>
                  {post.published_at ? new Date(post.published_at).toLocaleDateString() : ""}
                </div>
                <div style={{fontSize:12,color:"#C8C8C8",lineHeight:1.55,whiteSpace:"pre-wrap",marginTop:6}}>{post.body}</div>
              </div>
            ))}
          </DashCard>
        )}

        {overview === undefined && <Loader />}

        {overview && (
          <>
            <DashCard icon={Calendar} title="Next Match">
              {upcomingAll.length === 0
                ? <div className="dash-empty">No upcoming match scheduled.</div>
                : <MatchRow item={upcomingAll[0]} overview={overview} isUpcoming clickable={false} />}
            </DashCard>

            {upcomingPlans.length > 0 && (
              <DashCard icon={Users} title="Who's Shooting">
                {upcomingPlans.map(p => (
                  <div key={p.id} className="match-row">
                    <div className="match-row__opponent">{p.weekNum ? `Week ${p.weekNum} · ` : ""}{p.weekDate}</div>
                    <div className="match-row__meta">
                      {p.players.length > 0 ? p.players.map(pl => pl.name).join(", ") : "No players noted yet"}
                      {p.note && <div style={{marginTop:2,fontStyle:"italic",color:"#8A8A8A"}}>"{p.note}"</div>}
                    </div>
                  </div>
                ))}
              </DashCard>
            )}

            {effectiveTeamId && upcomingAll.length > 0 && (
              <DashCard icon={AlertCircle} title="My Availability">
                {!profile.player_num ? (
                  <div className="dash-empty">Link your player number in My Profile to set your availability for upcoming weeks.</div>
                ) : (
                  <>
                    <div style={{fontSize:10.5,color:"#6A6A6A",marginBottom:6}}>Let your captain know if you can't shoot an upcoming week — optional, just a heads-up.</div>
                    {upcomingAll.map(w => {
                      const marked = myUnavailableByWeek.get(w.id);
                      return (
                        <div key={w.id} style={{padding:"8px 0",borderTop:"1px solid #2A2A2A"}}>
                          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
                            <span style={{fontSize:12,fontWeight:700,color:"#E0E0E0"}}>{w.week ? `Week ${w.week} · ` : ""}{w.date}</span>
                            {marked ? (
                              <button className="btn-sm" onClick={() => markAvailableAgain(w.id)}>Available After All</button>
                            ) : (
                              <button className="btn-sm btn-sm--warn" onClick={() => { setMarkingWeekId(markingWeekId === w.id ? null : w.id); setReasonInput(""); }}>
                                Can't Shoot
                              </button>
                            )}
                          </div>
                          {marked?.reason && <div style={{fontSize:10.5,color:"#8A8A8A",fontStyle:"italic",marginTop:2}}>"{marked.reason}"</div>}
                          {markingWeekId === w.id && !marked && (
                            <div style={{display:"flex",gap:6,marginTop:6}}>
                              <input className="input" style={{flex:1}} value={reasonInput} onChange={e => setReasonInput(e.target.value)} placeholder="Reason (optional)" />
                              <button className="btn-icon btn-icon--confirm" onClick={() => markUnavailable(w.id)}><Check size={13}/></button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </DashCard>
            )}

            <DashCard icon={Calendar} title="Upcoming Matches" onMore={upcomingAll.length > 3 ? () => setView("upcoming") : null}>
              {upcomingAll.length === 0
                ? <div className="dash-empty">Nothing scheduled yet.</div>
                : upcomingAll.slice(0, 3).map((w, i) => <MatchRow key={i} item={w} overview={overview} isUpcoming clickable={false} />)}
            </DashCard>

            <DashCard icon={Trophy} title="Previous Matches" onMore={previousAll.length > 3 ? () => setView("previous") : null}>
              {previousAll.length === 0
                ? <div className="dash-empty">No matches played yet.</div>
                : previousAll.slice(0, 3).map((m, i) => <MatchRow key={i} item={m} overview={overview} clickable={false} />)}
            </DashCard>

            {(getCaptainTeamIds(profile).length > 0 || isManager) && (
              <DashCard icon={AlertCircle} title="Makeups">
                {isManager ? (
                  <div className="dash-empty">Manager view — see all leaguewide makeups in Match Lookup / History.
                    <button className="link-btn" onClick={()=>navigate("/match-lookup")}>Open →</button>
                  </div>
                ) : captainMakeups.length === 0 ? (
                  <div className="dash-empty">No makeups pending for your teams.</div>
                ) : captainMakeups.map(({ match, overview: matchOverview }) => <MatchRow key={match.id} item={match} overview={matchOverview} clickable={false} />)}
              </DashCard>
            )}
          </>
        )}

        {!overview && overview !== undefined && selectedTeamIds.length === 0 && (
          <div className="empty-state">No team linked to your account yet — match cards will show once you're linked to a team.</div>
        )}

        <DashCard icon={Calendar} title="League Schedule">
          {(() => {
            const upcomingForMyTeams = (allTeamOverviews ?? []).flatMap(teamOverview =>
              (teamOverview.myWeeks ?? []).map(week => ({
                week, overview: teamOverview, _date: parseWeekDate(week.date),
              })).filter(item => item._date && item._date >= today)
            ).sort((a, b) => a._date - b._date);
            const showTeam = (allTeamOverviews ?? []).length > 1;
            return upcomingForMyTeams.length === 0
              ? <div className="dash-empty">No upcoming matches scheduled for your teams.</div>
              : upcomingForMyTeams.slice(0, 5).map((item, index) => (
                  <div key={`${item.overview.team.id}-${item.week.id ?? item.week.week ?? index}`} style={{marginBottom:6}}>
                    {showTeam && <div className="match-row__meta" style={{fontWeight:700,marginBottom:2}}>{item.overview.team.name}</div>}
                    <MatchRow item={item.week} overview={item.overview} isUpcoming clickable={false} />
                  </div>
                ));
          })()}
        </DashCard>

        <DashCard icon={BarChart3} title="League Standings">
          {(myTeamStandings ?? []).length === 0 ? (
            <div className="dash-empty">Current standings for your teams are not available yet.</div>
          ) : myTeamStandings.map(row => (
            <div key={row.teamId} className="match-row">
              <div className="match-row__opponent">{row.teamName}</div>
              <div className="match-row__meta">
                {row.standing
                  ? `Ranked ${row.standing.rank} of ${row.standing.totalTeams}${row.standing.wins != null ? ` · ${row.standing.wins}W–${row.standing.losses ?? 0}L` : ""}`
                  : "No standings recorded yet"}
              </div>
            </div>
          ))}
        </DashCard>


        </>}
        <div style={{display:"flex",flexDirection:"column",gap:10,marginBottom:18}}>
          {LEAGUE_NAV_ITEMS.filter(item => item.roles.includes(profile?.role)).map(item => {
            const Icon = item.icon;
            return (
              <Link key={item.key} to={item.path} className="office-card">
                <Icon size={20} color="#5FCF9E" />
                <div style={{flex:1,minWidth:0}}><div className="office-card__title">{item.label}</div></div>
                <ChevronRight size={16} color="#6A6A6A" />
              </Link>
            );
          })}
        </div>
      </div>
      <TabBar />
    </div>
  );
}

function DashCard({ icon: Icon, title, onMore, children }) {
  return (
    <div className="dash-card">
      <div className="dash-card__header">
        <div className="dash-card__title"><Icon size={14} /> {title}</div>
        {onMore && <button className="dash-card__more" onClick={onMore}>More <ChevronRight size={12} /></button>}
      </div>
      {children}
    </div>
  );
}

// A single schedule pairing (upcoming) or completed_matches row (previous) --
// same visual row either way. Clicking through to head-to-head history
// against the opponent is deferred (noted in the handoff), so rows are
// informational only for now.
function MatchRow({ item, overview, isUpcoming, clickable }) {
  if (isUpcoming) {
    const p = Array.isArray(item.pairings) ? item.pairings[0] : null;
    const opp = p ? opponentName(p, overview.team.id, overview.teams) : "TBD";
    return (
      <div className="match-row">
        <div className="match-row__opponent">vs {opp}</div>
        <div className="match-row__meta"><Calendar size={10} /> {item.date}{overview.team.venue && <><MapPin size={10} style={{marginLeft:6}}/> {overview.team.venue}</>}</div>
      </div>
    );
  }
  const isHome = item.team_home_id === overview.team.id;
  const oppName = isHome ? item.team_away_name : item.team_home_name;
  const myPts = isHome ? item.team_home_points : item.team_away_points;
  const oppPts = isHome ? item.team_away_points : item.team_home_points;
  const result = item.is_makeup_pending ? "Makeup Pending" : myPts != null && oppPts != null ? `${myPts} – ${oppPts}` : "—";
  return (
    <div className="match-row">
      <div className="match-row__opponent">vs {oppName ?? "—"}</div>
      <div className="match-row__meta"><Calendar size={10} /> {item.week_date || ""} · {result}</div>
    </div>
  );
}

// ─── League Office ──────────────────────────────────────────────────────────
export function LeagueOffice() {
  const { profile } = useAuth();
  if (!profile) return null;
  const items = navItemsForRole(profile.role);
  return (
    <div className="app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
      <PageHeader title="League Office" />
      <div className="tab-content">
        {items.map(item => {
          const Icon = item.icon;
          return (
            <Link key={item.key} to={item.path} className="office-list-item">
              <Icon size={16} />
              <span>{item.label}</span>
              <ChevronRight size={14} style={{marginLeft:"auto"}} color="#6A6A6A" />
            </Link>
          );
        })}
      </div>
      <TabBar />
    </div>
  );
}

// ─── Season setup and maintenance hub ────────────────────────────────────────
export function SeasonManagementHub() {
  const { profile } = useAuth();
  if (!profile) return null;

  return (
    <div className="app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
      <PageHeader title="Season Setup & Management" />
      <div className="tab-content">
        {profile.role !== "manager" ? <AccessDenied /> : (
          <>
            <p className="season-hub-intro">
              Use these focused pages to set up the season, update weekly reports, and manage playoff eligibility, playoffs, and locations.
            </p>
            <div className="season-hub-section">
              <div className="season-hub-section__title">1. Set up the season, teams & schedule</div>
              <Link to="/seasons" className="season-hub-card">
                <div className="season-hub-card__icon"><Calendar size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Create the season & import from IBA</div>
                  <div className="season-hub-card__desc">Create or activate the season, then expand its season card to automatically discover and import published divisions, teams, and schedules.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
              <Link to="/manage-divisions" className="season-hub-card">
                <div className="season-hub-card__icon"><Settings2 size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Manage Divisions</div>
                  <div className="season-hub-card__desc">Add, edit, or remove divisions for a selected season. Division setup is separate from importing teams and schedules.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
            </div>
            <div className="season-hub-section">
              <div className="season-hub-section__title">2. Review IBA schedule changes</div>
              <Link to="/iba-schedule-review" className="season-hub-card">
                <div className="season-hub-card__icon"><AlertCircle size={19} /></div>
                <div className="season-hub-card__body"><div className="season-hub-card__title">IBA Schedule Review</div><div className="season-hub-card__desc">Review changes detected during the IBA Week 1–5 monitoring window. Approval does not change the league schedule yet.</div></div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
            </div>
            <div className="season-hub-section">
              <div className="season-hub-section__title">3. Update weekly league data</div>
              <Link to="/weekly-data" className="season-hub-card">
                <div className="season-hub-card__icon"><Upload size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Roster & ratings, team standings, and MVP standings</div>
                  <div className="season-hub-card__desc">Choose automatic IBA sync or manual import independently for each weekly data category.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
            </div>
            <div className="season-hub-section">
              <div className="season-hub-section__title">3. Review playoff eligibility, playoffs & locations</div>
              <Link to="/playoff-eligibility" className="season-hub-card">
                <div className="season-hub-card__icon"><AlertCircle size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Playoff eligibility status</div>
                  <div className="season-hub-card__desc">Review the official eligibility codes from the playoff-format roster imported with weekly ratings. Import and corrections are handled under Weekly League Data.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
              <Link to="/playoffs" className="season-hub-card">
                <div className="season-hub-card__icon"><Trophy size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Playoffs</div>
                  <div className="season-hub-card__desc">Maintain playoff-related setup for the selected season and division.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
              <Link to="/locations" className="season-hub-card">
                <div className="season-hub-card__icon"><MapPin size={19} /></div>
                <div className="season-hub-card__body">
                  <div className="season-hub-card__title">Locations</div>
                  <div className="season-hub-card__desc">Maintain the locations used for league teams and venues.</div>
                </div>
                <ChevronRight size={17} className="season-hub-card__arrow" />
              </Link>
            </div>
          </>
        )}
      </div>
      <TabBar />
    </div>
  );
}

// ─── Tournaments placeholder ────────────────────────────────────────────────
export function TournamentsPlaceholder() {
  return (
    <div className="app">
      <style>{css}</style><style>{shellCss}</style><style>{dashboardCss}</style>
      <PageHeader title="Tournaments" />
      <div className="tab-content">
        <div className="empty-state">Tournament brackets — Scotch Doubles, Singles, and Team — are coming soon.</div>
      </div>
      <TabBar />
    </div>
  );
}

export const dashboardCss = `
.recent-activity-groups{display:flex;flex-direction:column;gap:10px;}
.recent-activity-group{display:flex;flex-direction:column;gap:2px;}
.recent-activity-group__header{width:100%;display:flex;align-items:center;gap:7px;border:0;background:transparent;color:#9A9A9A;font:inherit;font-size:10px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;padding:7px 0 5px;cursor:pointer;text-align:left;}.recent-activity-group__header:focus-visible{outline:2px solid #5FCF9E;outline-offset:2px;border-radius:5px;}.recent-activity-group__count{font-size:9px;font-weight:700;color:#666;letter-spacing:0;padding:2px 5px;border:1px solid #333;border-radius:999px;}
.recent-activity-group__items{display:flex;flex-direction:column;}
.recent-activity-row{width:100%;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left;display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid #252525;}.recent-activity-row:last-child{border-bottom:0;}.recent-activity-row:focus-visible{outline:2px solid #5FCF9E;outline-offset:2px;border-radius:5px;}
.recent-activity-type{font-size:8.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 5px;border-radius:5px;border:1px solid #333;white-space:nowrap;margin-right:2px;}
.recent-activity-type--league{color:#5FCF9E;background:#16332A;border-color:#1F6B4A;}
.recent-activity-type--practice{color:#9FC4B4;background:#18231F;border-color:#2E453B;}

.next-match-card{display:block;background:#0F2D1F;border:1.5px solid #1F6B4A;border-radius:14px;padding:16px;text-decoration:none;margin-bottom:4px;}
.next-match-card__eyebrow{font-size:10px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#5FCF9E;margin-bottom:4px;}
.next-match-card__opponent{font-family:'Archivo Black',sans-serif;font-size:18px;color:#FFF;margin-bottom:4px;}
.next-match-card__meta{font-size:11px;color:#9FC4B4;display:flex;align-items:center;}

.area-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
.area-card{display:flex;flex-direction:column;gap:6px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;padding:16px;text-decoration:none;color:#FFF;}
.area-card__icon{width:38px;height:38px;border-radius:10px;background:#0F2D1F;color:#5FCF9E;display:flex;align-items:center;justify-content:center;}
.area-card__label{font-family:'Archivo Black',sans-serif;font-size:14px;}
.area-card__desc{font-size:10.5px;color:#9A9A9A;line-height:1.3;}

.dash-card{background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:8px;}
.dash-card__header{display:flex;align-items:center;justify-content:space-between;}
.dash-card__title{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;letter-spacing:0.03em;text-transform:uppercase;color:#9FC4B4;}
.dash-card__more{background:none;border:none;color:#5FCF9E;font-size:11px;font-weight:700;display:flex;align-items:center;gap:2px;cursor:pointer;padding:0;}
.dash-empty{font-size:12px;color:#6A6A6A;}

.match-row{padding:8px 0;border-top:1px solid #2A2A2A;}
.match-row:first-child{border-top:none;padding-top:0;}
.match-row__opponent{font-size:13px;font-weight:700;color:#E0E0E0;}
.match-row__meta{font-size:10.5px;color:#8A8A8A;display:flex;align-items:center;margin-top:2px;}

.office-card{display:flex;align-items:center;gap:12px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;padding:14px;text-decoration:none;color:#FFF;}
.office-card__title{font-size:13.5px;font-weight:700;}
.office-card__desc{font-size:10.5px;color:#9A9A9A;}
.office-list-item{display:flex;align-items:center;gap:10px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:12px;padding:13px 14px;text-decoration:none;color:#E0E0E0;font-size:12.5px;font-weight:600;}

.season-hub-intro{font-size:12.5px;line-height:1.55;color:#B0B0B0;margin:0 0 18px;}
.season-hub-section{display:flex;flex-direction:column;gap:9px;margin-bottom:20px;}
.season-hub-section__title{font-size:10px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:#9FC4B4;}
.season-hub-card{display:flex;align-items:center;gap:12px;background:#1C1C1C;border:1.5px solid #2E2E2E;border-radius:14px;padding:14px;text-decoration:none;color:#FFF;min-width:0;}
.season-hub-card:hover{border-color:#3E6B58;}
.season-hub-card__icon{width:40px;height:40px;flex:0 0 40px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:#0F2D1F;color:#5FCF9E;}
.season-hub-card__body{flex:1;min-width:0;}
.season-hub-card__title{font-size:13px;font-weight:800;color:#F4F4F4;margin-bottom:5px;}
.season-hub-card__desc{font-size:11px;line-height:1.45;color:#9A9A9A;}
.season-hub-card__arrow{flex:0 0 auto;color:#6A6A6A;}

.team-selector-wrap{padding:0 0 8px;display:flex;flex-direction:column;gap:4px;}
.team-selector-label{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:#8A8A8A;}
.team-selector{width:100%;background:#1C1C1C;color:#E0E0E0;border:1.5px solid #2E2E2E;border-radius:10px;padding:10px 12px;font-size:12px;font-weight:700;}
.link-btn{background:none;border:none;color:#5FCF9E;font-size:11px;font-weight:700;text-decoration:underline;cursor:pointer;padding:0;margin-left:6px;}
`;
