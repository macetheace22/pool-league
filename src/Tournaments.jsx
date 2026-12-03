import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAuth } from "./AuthContext";
import { PageHeader, TabBar, shellCss, AccessDenied } from "./Shell";
import { css } from "./AdminApp";
import { supabase } from "./supabaseClient";
import { buildIbaTeamPerformance } from "./ibaTeamPerformance";
import { parseIbaGeneralTournamentCatalog } from "./ibaGeneralTournamentDiscovery";

function ImportPage() {
  const [events, setEvents] = useState([]);
  const [statusFilter, setStatusFilter] = useState("active");
  const [programFilter, setProgramFilter] = useState("");
  const [selectedEventId, setSelectedEventId] = useState("");
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scannedAt, setScannedAt] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const request = async (body) => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const token = data?.session?.access_token;
    if (!token) throw new Error("Your session has expired. Sign in again.");
    const response = await fetch("/api/iba-team-championship-import", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "IBA request failed.");
    return result;
  };

  const scan = async () => {
    setScanning(true); setError(""); setMessage("");
    try {
      const result = await request({ action: "discover" });
      const discovered = parseIbaGeneralTournamentCatalog(result.eventsHtml || "");
      if (!discovered.length) throw new Error("IBA's Events page did not return any recognizable event records. No data was imported.");
      setEvents(discovered);
      setScannedAt(result.capturedAt || new Date().toISOString());
      const reconciliation = result.reconciliation;
      if (reconciliation) {
        const removalNote = reconciliation.catalogueComplete
          ? ` ${reconciliation.eventsMarkedUnlisted} previously listed event(s) are no longer on IBA's catalogue; imported history remains stored.`
          : " IBA pagination was detected, so missing events were not marked as removed.";
        setMessage(`Catalogue saved: ${reconciliation.eventsSeen} events found, ${reconciliation.eventsAdded} new, ${reconciliation.eventsUpdated} refreshed.${removalNote}`);
      }
      const programs = [...new Set(discovered.map(event => event.programName).filter(Boolean))];
      setProgramFilter(current => programs.includes(current) ? current : "");
      setSelectedEventId(current => discovered.some(event => event.eventId === current) ? current : "");
    } catch (cause) {
      setError(cause?.message || "Unable to scan IBA events.");
    } finally { setScanning(false); }
  };

  const visibleEvents = events.filter(event =>
    event.state === statusFilter && (!programFilter || event.programName === programFilter)
  );
  const programs = [...new Set(events.filter(event => event.state === statusFilter).map(event => event.programName).filter(Boolean))];
  const selectedEvent = visibleEvents.find(event => event.eventId === selectedEventId) || null;

  const importSelected = async () => {
    if (!selectedEvent || selectedEvent.state !== "completed" || !selectedEvent.supportedTeamChampionship) return;
    setImporting(true); setError(""); setMessage("");
    try {
      const result = await request({ action: "import", eventId: selectedEvent.eventId });
      setMessage(`Import complete: ${result.entriesUpserted} teams, ${result.matchesUpserted} match rows, and ${result.rosterImport?.rosterSnapshotsSaved ?? 0} roster snapshots saved. ${result.rosterImport?.matchedPlayers ?? 0} players matched by IBA number; ${result.rosterImport?.unmatchedPlayers ?? 0} remain unmatched. Re-scan and import again any time to refresh this event.`);
    } catch (cause) {
      setError(cause?.message || "IBA import failed.");
    } finally { setImporting(false); }
  };

  const importGeneralEvent = async () => {
    if (!selectedEvent || selectedEvent.state !== "completed" || selectedEvent.supportedTeamChampionship) return;
    setImporting(true); setError(""); setMessage("");
    try {
      const result = await request({
        action: "import-general-event",
        eventId: selectedEvent.eventId,
        eventName: selectedEvent.eventName,
        eventType: selectedEvent.eventType,
        format: selectedEvent.format,
        playType: selectedEvent.playType,
        sourceUrl: selectedEvent.sourceUrl,
        date: selectedEvent.date,
      });
      setMessage(`Import complete: ${result.entriesUpserted} ${result.summary?.entryType || "event"} result entries saved. Re-scan and import again any time to refresh this event.`);
    } catch (cause) {
      setError(cause?.message || "IBA event import failed.");
    } finally {
      setImporting(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  return <section className="tour-import">
    <p className="tour-muted">Scan IBA's Events page to discover and save the current event catalogue. Events that disappear from a complete IBA scan are removed from the import picker, but previously imported results and player links are retained.</p>
    <div className="tour-import__toolbar">
      <button type="button" className="tour-primary" onClick={scan} disabled={scanning || importing}>{scanning ? "Scanning IBA events…" : "Scan IBA events"}</button>
      {scannedAt && <span className="tour-muted">Scanned {new Date(scannedAt).toLocaleString()}</span>}
    </div>
    {error && <p className="tour-error" role="alert">{error}</p>}
    {events.length > 0 && <>
      <div className="tour-import__filters">
        <label>Status<select value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setProgramFilter(""); setSelectedEventId(""); setMessage(""); }}><option value="active">Active / upcoming</option><option value="completed">Completed</option></select></label>
        <label>Program<select value={programFilter} onChange={event => { setProgramFilter(event.target.value); setSelectedEventId(""); setMessage(""); }}><option value="">All programs</option>{programs.map(program => <option key={program} value={program}>{program}</option>)}</select></label>
      </div>
      <div className="tour-import__event-list">
        {visibleEvents.length ? visibleEvents.map(event => <button type="button" key={event.eventId} className={`tour-import__event${selectedEventId === event.eventId ? " is-selected" : ""}`} onClick={() => { setSelectedEventId(event.eventId); setMessage(""); }}>
          <span className="tour-import__event-title">{event.eventName}</span>
          <span className="tour-import__event-meta">{event.programName || "IBA program"} · {event.eventType} · {event.playType || "Format not listed"} · {event.date || "Date not listed"}</span>
          <span className="tour-import__event-meta">{event.entries ? `${event.entries} entries` : "Entries not listed"} · {event.state === "active" ? "Active / upcoming" : "Completed"}</span>
        </button>) : <p className="tour-muted">No matching IBA events were found in this category.</p>}
      </div>
      {selectedEvent && <div className="tour-import__selected">
        <div><strong>{selectedEvent.eventName}</strong><div className="tour-muted">{selectedEvent.programName} · {selectedEvent.format} · {selectedEvent.date || "Date not listed"}</div></div>
        {selectedEvent.state !== "completed"
          ? <p className="tour-muted">Pending or active event. Partial import support is the next implementation stage.</p>
          : selectedEvent.supportedTeamChampionship
            ? <button type="button" className="tour-primary" onClick={importSelected} disabled={importing}>{importing ? "Importing results…" : "Import results"}</button>
            : <button type="button" className="tour-primary" onClick={importGeneralEvent} disabled={importing}>{importing ? "Importing results…" : "Import event results"}</button>}
      </div>}
    </>}
    {message && <p className="tour-success" role="status">{message}</p>}
  </section>;
}

export function TournamentImportPage() {
  const { profile } = useAuth();
  return <div className="app"><style>{css}</style><style>{shellCss}</style><style>{tournamentCss}</style>
    <PageHeader title="IBA Tournament Results Import" />
    <div className="tab-content">{profile?.role === "manager" ? <ImportPage /> : <AccessDenied />}</div>
    <TabBar />
  </div>;
}

export function TournamentsPage() {
  const [events, setEvents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [entries, setEntries] = useState([]);
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedMatchId, setSelectedMatchId] = useState(null);
  const [generalEvents, setGeneralEvents] = useState([]);
  const [selectedGeneralId, setSelectedGeneralId] = useState(null);
  const [generalEntries, setGeneralEntries] = useState([]);
  const [generalDetailLoading, setGeneralDetailLoading] = useState(false);

  const refresh = useCallback(async () => {
    setError("");
    const [teamResult, generalResult] = await Promise.all([
      supabase.from("iba_team_championship_events").select("*")
        .order("last_imported_at", { ascending: false, nullsFirst: false }).order("event_name"),
      supabase.from("iba_tournament_events").select("id,event_name,event_type,event_format,event_state,starts_on,ends_on,event_url,last_imported_at")
        .neq("event_type", "Team Championship")
        .eq("event_state", "Complete")
        .order("starts_on", { ascending: false, nullsFirst: false }).order("event_name"),
    ]);
    if (teamResult.error) throw teamResult.error;
    if (generalResult.error) throw generalResult.error;
    const rows = teamResult.data || [];
    const generalRows = generalResult.data || [];
    setEvents(rows);
    setGeneralEvents(generalRows);
    setSelectedId(current => current && rows.some(row => row.id === current) ? current : (rows[0]?.id || null));
    setSelectedGeneralId(current => current && generalRows.some(row => row.id === current) ? current : (generalRows[0]?.id || null));
  }, []);
  useEffect(() => { let active = true; setLoading(true); refresh().catch(err => { if (active) setError(err.message || "Unable to load tournaments."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [refresh]);
  useEffect(() => {
    let active = true;
    if (!selectedId) { setEntries([]); setMatches([]); return () => { active = false; }; }
    setDetailLoading(true);
    Promise.all([
      supabase.from("iba_team_championship_entries").select("*").eq("event_id", selectedId).order("placement", { nullsFirst: true }).order("team_name"),
      supabase.from("iba_team_championship_matches").select("*").eq("event_id", selectedId).order("bracket_id").order("match_code"),
    ]).then(([entryResult, matchResult]) => {
      if (entryResult.error) throw entryResult.error;
      if (matchResult.error) throw matchResult.error;
      if (active) { setEntries(entryResult.data || []); setMatches(matchResult.data || []); setError(""); }
    }).catch(err => { if (active) setError(err.message || "Unable to load tournament details."); }).finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedId]);
  useEffect(() => {
    let active = true;
    if (!selectedGeneralId) { setGeneralEntries([]); return () => { active = false; }; }
    setGeneralDetailLoading(true);
    supabase.from("iba_tournament_entries").select(`
      id, entry_type, display_name, placement, finish_position, wins, losses, forfeits, prize_amount, league_team_id,
      league_team:teams(id, name, team_num),
      entry_participants:iba_tournament_entry_participants(
        position,
        participant:iba_tournament_participants(display_name, league_player_num)
      )
    `).eq("event_id", selectedGeneralId).order("finish_position", { ascending: true, nullsFirst: false }).order("display_name")
      .then(result => {
        if (result.error) throw result.error;
        if (active) { setGeneralEntries(result.data || []); setError(""); }
      })
      .catch(err => { if (active) setError(err.message || "Unable to load imported event results."); })
      .finally(() => { if (active) setGeneralDetailLoading(false); });
    return () => { active = false; };
  }, [selectedGeneralId]);

  const teamPerformance = buildIbaTeamPerformance(entries, matches);
  const entryById = new Map(entries.map(entry => [entry.id, entry]));
  const rankedEntries = [...entries].sort((a, b) => {
    const left = teamPerformance.get(a.id), right = teamPerformance.get(b.id);
    return (right.wins - left.wins) || (right.pointsFor - left.pointsFor) || (right.pointsAgainst - left.pointsAgainst) || String(a.team_name || "").localeCompare(String(b.team_name || ""));
  });
  const flightLabel = match => match.source_payload?.flight || match.bracket_id || "Unassigned bracket";
  const flights = [...new Set(matches.map(flightLabel))];
  const selected = events.find(event => event.id === selectedId);
  return <div className="app"><style>{css}</style><style>{shellCss}</style><style>{tournamentCss}</style>
    <PageHeader title="Tournaments" />
    <div className="tab-content">
      <div className="tour-toolbar"><span className="tour-muted">IBA Team Championship results</span><button type="button" className="tour-refresh" onClick={() => refresh().catch(err => setError(err.message))} aria-label="Refresh tournament list"><RefreshCw size={15} /></button></div>
      {loading ? <div className="empty-state">Loading tournaments…</div> : error && !events.length ? <div className="empty-state">{error}</div> : !events.length ? <div className="empty-state">No tournament results have been imported yet.</div> : <>
        <label className="tour-label" htmlFor="tour-event">Tournament</label>
        <select id="tour-event" className="tour-select" value={selectedId || ""} onChange={event => setSelectedId(event.target.value)}>
          {events.map(event => <option key={event.id} value={event.id}>{event.event_name} · {event.event_format}</option>)}
        </select>
        {selected && <div className="tour-event-meta"><span>{selected.event_format} Team Championship</span><span>Imported {selected.last_imported_at ? new Date(selected.last_imported_at).toLocaleDateString() : "date unavailable"}</span></div>}
        {detailLoading ? <div className="empty-state">Loading event results…</div> : <>
          <section className="tour-section"><h3>Team performance</h3>
            <p className="tour-muted">Record and points are calculated from completed, scored matches. Byes and incomplete rows are excluded. This is not an official placement ranking.</p>
            {rankedEntries.length ? <div className="tour-entry-list">
              <div className="tour-performance tour-performance--header"><span>Team</span><span>W–L</span><span>PF</span><span>PA</span><span>DIFF</span></div>
              {rankedEntries.map(entry => {
                const stats = teamPerformance.get(entry.id);
                return <div className="tour-entry tour-performance" key={entry.id}>
                  <span>{[entry.source_team_number, entry.team_name].filter(Boolean).join(" · ") || "Team"}</span>
                  <strong>{stats.wins}–{stats.losses}</strong>
                  <span>{stats.pointsFor}</span><span>{stats.pointsAgainst}</span><span>{stats.pointsFor - stats.pointsAgainst > 0 ? "+" : ""}{stats.pointsFor - stats.pointsAgainst}</span>
                </div>;
              })}
            </div> : <p className="tour-muted">No team entries were saved for this event.</p>}
          </section>
          <section className="tour-section"><h3>Official team placements</h3>
            {entries.length ? <div className="tour-entry-list">{entries.map(entry => <div className="tour-entry" key={entry.id}><span>{[entry.source_team_number, entry.team_name].filter(Boolean).join(" · ") || "Team"}</span><strong>{entry.placement || "Not provided by current import"}{entry.source_payload?.officialResult?.matchRecord?.length ? ` · ${entry.source_payload.officialResult.matchRecord.join(" ")}` : ""}</strong></div>)}</div> : <p className="tour-muted">No team entries were saved for this event.</p>}
          </section>
          <section className="tour-section"><h3>Bracket and match results</h3>
            <p className="tour-muted">Select any match to see its score and source details. Flights are kept separate as published by IBA. Round-to-round connector paths will be shown when the source bracket positions are captured and stored; they are not inferred from match codes.</p>
            {!matches.length ? <p className="tour-muted">No match rows were saved for this event.</p> : <div className="tour-bracket-scroll">
              <div className="tour-bracket-lanes">{flights.map(flight => {
                const rows = matches.filter(match => flightLabel(match) === flight);
                return <section className="tour-bracket-lane" key={flight} aria-label={flight}>
                  <div className="tour-bracket-lane__heading"><strong>{flight}</strong><span>{rows.filter(row => !row.is_bye).length} played matches</span></div>
                  <div className="tour-bracket-lane__matches">{rows.map(match => {
                    const home = entryById.get(match.home_entry_id), away = entryById.get(match.away_entry_id), winner = entryById.get(match.winner_entry_id);
                    const active = selectedMatchId === match.id;
                    return <button type="button" className={`tour-bracket-match${active ? " is-selected" : ""}`} key={match.id} onClick={() => setSelectedMatchId(active ? null : match.id)} aria-pressed={active}>
                      <span className="tour-bracket-match__top"><span>{match.match_code || "Match"}</span><span>{match.is_bye ? "BYE" : "VIEW MATCH"}</span></span>
                      {match.is_bye ? <span className="tour-bracket-match__bye">{winner ? displayEntry(winner) : "Team"} advances</span> : <>
                        <span className={`tour-bracket-match__team${winner?.id === home?.id ? " is-winner" : ""}`}><span>{displayEntry(home)}</span><strong>{match.score?.home ?? "—"}</strong></span>
                        <span className={`tour-bracket-match__team${winner?.id === away?.id ? " is-winner" : ""}`}><span>{displayEntry(away)}</span><strong>{match.score?.away ?? "—"}</strong></span>
                      </>}
                    </button>;
                  })}</div>
                </section>;
              })}</div>
            </div>}
            {matches.some(match => match.id === selectedMatchId) && (() => {
              const match = matches.find(row => row.id === selectedMatchId);
              const home = entryById.get(match.home_entry_id), away = entryById.get(match.away_entry_id), winner = entryById.get(match.winner_entry_id);
              return <div className="tour-match-detail" aria-live="polite">
                <div className="tour-match-detail__heading"><strong>{flightLabel(match)} · {match.match_code || "Match"}</strong><button type="button" onClick={() => setSelectedMatchId(null)} aria-label="Close match details">×</button></div>
                {match.is_bye ? <p>{winner ? displayEntry(winner) : "The advancing team"} received a bye; no match score is recorded.</p> : <>
                  <div className="tour-match-detail__score"><span>{displayEntry(home)}</span><strong>{match.score?.home ?? "—"} – {match.score?.away ?? "—"}</strong><span>{displayEntry(away)}</span></div>
                  <p>Winner: <strong>{displayEntry(winner)}</strong></p>
                </>}
                <div className="tour-match-detail__meta">
                  {match.source_payload?.scheduled && <span>Scheduled: {match.source_payload.scheduled}</span>}
                  {match.source_payload?.started && <span>Started: {match.source_payload.started}</span>}
                  {match.source_payload?.ended && <span>Ended: {match.source_payload.ended}</span>}
                  {match.tables && <span>Table: {Array.isArray(match.tables) ? match.tables.join(", ") : match.tables}</span>}
                  {match.duration_minutes != null && <span>Duration: {match.duration_minutes} min</span>}
                </div>
              </div>;
            })()}
          </section>
        </>}
      </>}
      <section className="tour-section tour-general-results">
        <div className="tour-toolbar">
          <div>
            <h3>Other IBA event results</h3>
            <p className="tour-muted">Imported results for Singles, MVP, Scotch Doubles, and other non-Team Championship events.</p>
          </div>
        </div>
        {!generalEvents.length ? <p className="tour-muted">No general IBA event results have been imported yet.</p> : <>
          <label className="tour-label" htmlFor="tour-general-event">Event</label>
          <select id="tour-general-event" className="tour-select" value={selectedGeneralId || ""} onChange={event => setSelectedGeneralId(event.target.value)}>
            {generalEvents.map(event => <option key={event.id} value={event.id}>{event.event_name} · {event.event_format}</option>)}
          </select>
          {generalEvents.find(event => event.id === selectedGeneralId) && (() => {
            const event = generalEvents.find(row => row.id === selectedGeneralId);
            return <div className="tour-event-meta">
              <span>{event.event_type} · {event.event_format}</span>
              <span>{event.starts_on || event.ends_on || "Date unavailable"}</span>
            </div>;
          })()}
          {generalDetailLoading ? <div className="empty-state">Loading event results…</div> : generalEntries.length ? <div className="tour-entry-list">
            <div className="tour-general-entry tour-general-entry--header">
              <span>Entry</span><span>Place</span><span>W–L–F</span>
            </div>
            {generalEntries.map(entry => {
              const participants = [...(entry.entry_participants || [])].sort((a, b) => (a.position || 0) - (b.position || 0))
                .map(link => link.participant?.display_name).filter(Boolean);
              const participantLabel = participants.length ? participants.join(" & ") : null;
              const entryLabel = entry.display_name || participantLabel || "Entry";
              const record = [entry.wins, entry.losses, entry.forfeits].every(value => value == null) ? "—" : `${entry.wins ?? 0}–${entry.losses ?? 0}–${entry.forfeits ?? 0}`;
              return <div className="tour-entry tour-general-entry" key={entry.id}>
                <span>
                  <strong className="tour-general-entry__name">{entryLabel}</strong>
                  {participantLabel && participantLabel !== entryLabel && <small>{participantLabel}</small>}
                  {entry.league_team?.name && <small>{entry.league_team.team_num ? `${entry.league_team.team_num} · ` : ""}{entry.league_team.name}</small>}
                </span>
                <strong>{entry.placement || entry.finish_position || "—"}</strong>
                <span>{record}</span>
              </div>;
            })}
          </div> : <p className="tour-muted">No result entries were saved for this event.</p>}
        </>}
      </section>
    </div><TabBar />
  </div>;
}

function displayEntry(entry) {
  return entry ? [entry.source_team_number, entry.team_name].filter(Boolean).join(" · ") : "Team unavailable";
}

const tournamentCss = `
.tour-toolbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}.tour-muted{color:#999;font-size:12px;line-height:1.5}.tour-refresh{border:1px solid #333;background:#202020;color:#ddd;border-radius:8px;padding:8px;display:flex;align-items:center}.tour-label,.tour-import__form label{display:block;color:#aaa;font-size:11px;font-weight:700;margin:12px 0 6px}.tour-select,.tour-import__form select,.tour-import__form input,.tour-import__form textarea{box-sizing:border-box;width:100%;background:#202020;color:#fff;border:1px solid #383838;border-radius:8px;padding:11px;font:inherit}.tour-event-meta{display:flex;justify-content:space-between;gap:8px;color:#888;font-size:10px;margin:10px 0 18px}.tour-section{margin-top:20px}.tour-section h3{font-size:13px;color:#eee;margin:0 0 10px}.tour-entry-list{border-top:1px solid #303030}.tour-entry{padding:10px 2px;border-bottom:1px solid #292929;display:flex;justify-content:space-between;gap:12px;font-size:12px;color:#eee}.tour-entry strong{font-size:11px;color:#9fc4b4;text-align:right}.tour-general-entry{display:grid;grid-template-columns:minmax(0,2fr) minmax(48px,.6fr) minmax(55px,.7fr);align-items:center}.tour-general-entry>span:not(:first-child),.tour-general-entry>strong{text-align:right}.tour-general-entry--header{padding:7px 2px;color:#888;font-size:9px;text-transform:uppercase;letter-spacing:.04em}.tour-general-entry--header span:not(:first-child){text-align:right}.tour-general-entry__name{display:block;text-align:left}.tour-general-entry small{display:block;color:#888;font-size:9px;margin-top:2px}.tour-performance{display:grid;grid-template-columns:minmax(0,2fr) repeat(4,minmax(32px,.55fr));gap:6px;align-items:center}.tour-performance>span:not(:first-child),.tour-performance>strong{text-align:right;font-variant-numeric:tabular-nums}.tour-performance--header{padding:7px 2px;color:#888;font-size:9px;text-transform:uppercase;letter-spacing:.04em}.tour-performance--header span:not(:first-child){text-align:right}.tour-bracket-scroll{overflow-x:auto;padding:2px 0 12px}.tour-bracket-lanes{display:flex;align-items:stretch;gap:14px;min-width:max-content}.tour-bracket-lane{width:280px;max-width:80vw;position:relative}.tour-bracket-lane__heading{display:flex;justify-content:space-between;align-items:center;padding:9px 10px;margin-bottom:10px;border-bottom:1px solid #3a3a3a;color:#eee;font-size:12px}.tour-bracket-lane__heading span{color:#888;font-size:10px}.tour-bracket-lane__matches{display:flex;flex-direction:column;gap:14px;padding:3px 12px 3px 0}.tour-bracket-match{position:relative;width:100%;display:flex;flex-direction:column;gap:0;padding:0;border:1px solid #3b3b3b;border-radius:9px;background:#202020;color:#eee;text-align:left;overflow:visible}.tour-bracket-match::after{content:"";position:absolute;left:100%;top:50%;width:13px;border-top:1px solid #454545}.tour-bracket-match.is-selected{border-color:#64a88b;box-shadow:0 0 0 1px #64a88b}.tour-bracket-match__top{display:flex;justify-content:space-between;padding:7px 9px;border-bottom:1px solid #353535;color:#8fbaaa;font-size:9px;letter-spacing:.04em}.tour-bracket-match__top span:last-child{color:#777}.tour-bracket-match__team{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 9px;font-size:11px}.tour-bracket-match__team+.tour-bracket-match__team{border-top:1px solid #353535}.tour-bracket-match__team span{overflow-wrap:anywhere}.tour-bracket-match__team strong{font-variant-numeric:tabular-nums}.tour-bracket-match__team.is-winner{color:#a8dfc3;font-weight:700}.tour-bracket-match__bye{padding:12px 9px;font-size:11px;color:#ddd}.tour-match-detail{margin-top:14px;padding:13px;border:1px solid #3c604f;border-radius:10px;background:#1b2822;color:#ddd;font-size:12px}.tour-match-detail__heading{display:flex;justify-content:space-between;align-items:center;color:#a8dfc3}.tour-match-detail__heading button{border:0;background:transparent;color:#ddd;font-size:22px;line-height:1}.tour-match-detail__score{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:10px;align-items:center;margin:14px 0}.tour-match-detail__score span:last-child{text-align:right}.tour-match-detail__score strong{white-space:nowrap;font-size:15px}.tour-match-detail__meta{display:flex;flex-wrap:wrap;gap:7px 14px;color:#aaa;font-size:10px}.tour-import{max-width:760px}.tour-import__toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:14px 0}.tour-import__filters{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}.tour-import__filters label{display:grid;gap:5px;color:#aaa;font-size:11px;font-weight:700}.tour-import__filters select{width:100%;box-sizing:border-box;background:#202020;color:#fff;border:1px solid #383838;border-radius:8px;padding:10px;font:inherit}.tour-import__event-list{display:grid;gap:7px}.tour-import__event{display:grid;gap:4px;width:100%;padding:12px;text-align:left;border:1px solid #353535;border-radius:8px;background:#202020;color:#eee}.tour-import__event.is-selected{border-color:#64a88b;box-shadow:0 0 0 1px #64a88b}.tour-import__event-title{font-size:13px;font-weight:700}.tour-import__event-meta{font-size:10px;color:#999}.tour-import__selected{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:14px;padding:13px;border:1px solid #3a604e;border-radius:9px;background:#1b2822;color:#eee;font-size:12px}.tour-import__selected .tour-primary{margin:0}.tour-primary{margin-top:10px;background:#16734c;color:#fff;border:0;border-radius:8px;padding:12px;font-weight:700;cursor:pointer}.tour-primary:disabled{opacity:.6}.tour-error,.tour-success{font-size:12px;padding:10px;border-radius:7px;background:#2a2020;color:#ffaaaa}.tour-success{background:#172b22;color:#9fe0bb}
`;
