import { supabase } from "./supabaseClient";
import { normalizeTrackARackPreferences } from "./trackARackPreferences";
import { loadRegionalQualificationInputs } from "./regionalData";
import { buildRegionalDivisionRankingAwards, prepareRegionalRankingAwardPersistence } from "./regionalRanking";
import { getActiveTeamIds, getCaptainTeamIds } from "./teamMembership";
import { eligibilityByPlayerNum, latestPlayoffEligibilityRows } from "./playoffEligibility";
import { buildRosterSyncPlan } from "./rosterReconciliation";
import { toLinkedPracticeGame, toPracticeResultPerspective } from "./practiceHistory";
import { normalizeImportedPlayoffBracket } from "./ibaPlayoffBrackets";
import { buildSeasonalQualificationSnapshot, buildSeasonalSeedingInputs } from "./seasonalQualification";
import { buildAnnualMvpTournamentInvitations } from "./annualMvpInvitations";
import { buildSeasonalTournamentPlans, buildSeasonalTournamentBracket, serializeSeasonalTournamentBracket } from "./seasonalTournamentSeeding";
export { eligibilityByPlayerNum, latestPlayoffEligibilityRows } from "./playoffEligibility";

// Legacy compatibility helpers retained from the prior version.
export function normalizeUSDate(str) {
  if (!str) return str;
  const parts = String(str).trim().split("/");
  if (parts.length !== 3) return str; // not a recognizable M/D/YYYY shape -- leave as-is rather than guess
  const [m, d, y] = parts;
  const mNum = parseInt(m, 10), dNum = parseInt(d, 10);
  if (Number.isNaN(mNum) || Number.isNaN(dNum) || !/^\d+$/.test(y)) return str;
  return `${String(mNum).padStart(2, "0")}/${String(dNum).padStart(2, "0")}/${y}`;
}
function parseUSDate(str) {
  if (!str) return null;
  const parts = String(str).trim().split("/").map(Number);
  if (parts.length < 3 || parts.some(n => Number.isNaN(n))) return null;
  return new Date(parts[2], parts[0] - 1, parts[1]);
}
export function shortPlayerName(player) {
  if (!player) return "";
  if (!player.hasAccount || !player.firstName) return player.name ?? "";
  const lastInitial = player.lastName ? `${player.lastName.trim().charAt(0)}.` : "";
  return `${player.firstName}${lastInitial ? " " + lastInitial : ""}`.trim();
}


export async function isBootstrapNeeded() {
  const { data } = await supabase.rpc("is_bootstrap_needed");
  return !!data;
}

export async function signInWithGoogle(redirectTo) {
  const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  return !error;
}

export async function claimInviteCode(code) {
  const { data, error } = await supabase.rpc("claim_invite_code", { p_code: code });
  if (error?.message?.includes("PLAYER_ALREADY_CLAIMED")) {
    return { error: "This roster player number is already linked to another account. Ask your captain to verify that the roster entry is correct. If the existing account link is wrong, the league manager will need to resolve that exceptional conflict." };
  }
  if (error?.message?.includes("PLAYER_NUMBER_ALREADY_LINKED")) {
    return { error: "Your account is already linked to a different player number. Ask your captain for the player-specific invite code for your correct roster entry. If your existing player-number link is incorrect, the league manager will need to resolve that exceptional conflict." };
  }
  if (error?.message?.includes("PLAYER_NAME_MISMATCH")) {
    return { error: "The first and last name on your profile do not match the IBA player record for this invite code. Update your profile name or ask your captain/league manager to correct an inaccurate roster name." };
  }
  if (error?.message?.includes("PROFILE_FULL_NAME_REQUIRED")) {
    return { error: "Add your first and last name in Profile before redeeming a player invite code." };
  }
  if (error) return { error: error.message };
  return { role: data?.[0]?.role, team_id: data?.[0]?.team_id, player_num: data?.[0]?.player_num ?? null };
}

// ─── Auth / Profile ─────────────────────────────────────────────────────────
export async function getProfile(userId) {
  const { data } = await supabase.from("profiles").select("*").eq("id", userId).maybeSingle();
  if (!data) return data;
  // Account codes are permanent and generated server-side by the migration.
  // This call also backfills accounts created after the migration if needed.
  const { data: codeData, error: codeError } = await supabase.rpc("ensure_my_account_code");
  if (!codeError && codeData) data.account_code = codeData;
  const { data: memberships } = await supabase
    .from("profile_team_memberships")
    .select("id, team_id, joined_at, ended_at, teams(id, name, team_num, division_id, venue, is_bye, divisions(id, num, name, season_id, format, day, seasons(id, type, year, format, day, is_active)))")
    .eq("profile_id", userId)
    .is("ended_at", null)
    .order("joined_at", { ascending: true });
  const { data: captainTeams, error: captainTeamsError } = await supabase
    .from("teams").select("id").eq("captain_profile_id", userId);
  const activeMemberships = memberships ?? [];
  return {
    ...data,
    team_memberships: activeMemberships,
    team_ids: activeMemberships.map(m => m.team_id),
    captain_team_ids: captainTeamsError ? [] : (captainTeams ?? []).map(team => team.id),
  };
}
export async function updateOwnFullName(userId, firstName, lastName) {
  const { error } = await supabase.from("profiles").update({ first_name: firstName, last_name: lastName }).eq("id", userId);
  return error ? { ok: false, message: error.message } : { ok: true };
}
export async function updateOwnUsername(userId, username) {
  const { error } = await supabase.from("profiles").update({ username }).eq("id", userId);
  return !error;
}
export async function updateOwnPhone(userId, phoneNumber) {
  const { error } = await supabase.from("profiles").update({ phone_number: phoneNumber || null }).eq("id", userId);
  return !error;
}
// Returns { ok: true } or { ok: false, reason: "not_found" | "already_claimed" | "error" }
export async function setOwnPlayerNumber(playerNum) {
  const { error } = await supabase.rpc("set_own_player_number", { p_player_num: playerNum });
  if (!error) return { ok: true };
  if (error.message?.includes("PLAYER_NOT_FOUND")) return { ok: false, reason: "not_found" };
  if (error.message?.includes("PLAYER_ALREADY_CLAIMED")) return { ok: false, reason: "already_claimed" };
  if (error.message?.includes("PLAYER_NAME_MISMATCH")) return { ok: false, reason: "name_mismatch" };
  return { ok: false, reason: "error" };
}
// Manager-only self-service: sets or clears the manager's own team_id (the
// team they personally play on, separate from admin scope, which role
// alone governs). Captains/players get team_id through invite codes or
// setProfileRole instead -- this RPC is manager-only. See section 42.
export async function addOwnTeamMembership(teamId) {
  const { data, error } = await supabase.rpc("add_own_team_membership", { p_team_id: teamId });
  if (error) return { ok: false, reason: "ERROR" };
  const row = data?.[0];
  return row ?? { ok: false, reason: "ERROR" };
}

export async function removeOwnTeamMembership(teamId) {
  const { data, error } = await supabase.rpc("remove_own_team_membership", { p_team_id: teamId });
  if (error) return { ok: false, reason: error.message ?? "ERROR" };
  const row = data?.[0];
  return row ?? { ok: false, reason: "ERROR" };
}
export async function validateInviteCode(code) {
  const { data, error } = await supabase.rpc("validate_invite_code", { p_code: code });
  if (error || !data || data.length === 0) return null;
  return data[0]; // { role, team_id, team_name }
}
export async function isUsernameTaken(username) {
  const { data } = await supabase.rpc("is_username_taken", { p_username: username });
  return !!data;
}
export async function listMakeupPendingMatches(divisionId) {
  const { data } = await supabase.from("completed_matches").select("*")
    .eq("division_id", divisionId).eq("is_makeup_pending", true).order("created_at", { ascending: false });
  return data ?? [];
}

// Seeds live_match from an already-archived makeup-pending row so scoring
// can continue for whatever tables are still outstanding. Already-completed
// tables (and their original players/ratings) are left untouched -- that
// part of the scoresheet is done. Outstanding tables are cleared back to
// blank so the draft picks from CURRENT rosters/ratings (not whatever was
// current the night the makeup was first reported), matching how a real
// makeup date works: it's scored with the ratings in effect that week.
export async function resumeMakeupMatch(matchRow) {
  const pairingId = matchRow.state?.schedulePairingId;
  if (!pairingId) return false;
  const [homeRoster, awayRoster] = await Promise.all([
    listRosterForTeam(matchRow.team_home_id),
    listRosterForTeam(matchRow.team_away_id),
  ]);
  const state = matchRow.state ?? {};
  let eligByNum = {};
  if (state.isPlayoff && matchRow.division_id) {
    eligByNum = eligibilityByPlayerNum(await listPlayoffEligibility(matchRow.division_id));
  }
  const attachElig = (roster) => roster.filter(p => p.rating != null).map(p => ({ ...p, eligCode: eligByNum[p.num]?.code ?? null }));
  const seed = {
    ...state,
    teamHome: { ...state.teamHome, roster: attachElig(homeRoster) },
    teamAway: { ...state.teamAway, roster: attachElig(awayRoster) },
    sets: (state.sets ?? []).map(s => s.complete ? s : { setNum: s.setNum, playerHome: null, playerAway: null, complete: false, winnerSlot: null, racks: [] }),
    phase: "lineup",
    makeup: null,
    resumingMatchId: matchRow.id,
    archiving: false,
    confirmedHome: false, confirmedAway: false, disputedBy: null, disputeNote: null,
    // Fresh claim needed for the resumed session -- who's around tonight for
    // a makeup may not be who scored the original attempt.
    scorerHome: null, scorerAway: null, unavailableHome: false, unavailableAway: false,
  };
  return setLiveMatch(pairingId, seed);
}

// ─── Playoffs ───────────────────────────────────────────────────────────────
// Final playoff seeds come from the latest official IBA standings report.
// App-entered match results are deliberately not added: IBA publishes the
// authoritative cumulative totals and positions used for league standings.
export async function computeFinalStandings(divisionId) {
  const adjustments = await listStandingsAdjustments(divisionId);
  const prepared = prepareOfficialPlayoffSeeds(adjustments);
  if (prepared.error) return prepared;

  // Validate against the expected real-team roster for the report's own
  // effective date. BYE placeholders are never standings teams. A dropout
  // is removed only after both its manager resolution and schedule application
  // are recorded as applied and the report week is on/after its effective date.
  const weekKey = adjustments[0]?.week_key;
  const [
    { data: unmatchedRows, error: unmatchedError },
    { data: divisionTeams, error: teamsError },
    { data: replacementResolutions, error: resolutionsError },
    { data: scheduleApplications, error: applicationsError },
  ] = await Promise.all([
    supabase.from("standings_adjustments").select("team_num")
      .eq("division_id", divisionId).eq("week_key", weekKey).is("team_id", null),
    supabase.from("teams").select("id,team_num,is_bye").eq("division_id", divisionId),
    supabase.from("team_replacement_resolutions")
      .select("id,dropout_team_id,effective_date,status").eq("division_id", divisionId),
    supabase.from("team_replacement_schedule_applications")
      .select("replacement_resolution_id,status").eq("division_id", divisionId),
  ]);
  if (unmatchedError || teamsError || resolutionsError || applicationsError) {
    return { error: "Could not validate the complete expected team set for the official IBA standings report." };
  }

  // Older unmatched rows can remain after a manager fixes the team-number
  // mapping and re-imports the same week (NULL team_id does not conflict in
  // the import upsert). Treat them as resolved when that team number now maps
  // to a real team in this division.
  const knownTeamNums = new Set((divisionTeams ?? [])
    .filter(team => team.is_bye !== true)
    .map(team => String(team.team_num ?? "").trim()).filter(Boolean));
  const unresolvedRows = (unmatchedRows ?? []).filter(row =>
    !knownTeamNums.has(String(row.team_num ?? "").trim())
  );
  if (unresolvedRows.length) {
    return { error: "Resolve all unmatched teams in the official IBA standings import before generating playoff brackets." };
  }

  const expected = getExpectedOfficialStandingsTeams(
    divisionTeams ?? [],
    replacementResolutions ?? [],
    scheduleApplications ?? [],
    weekKey
  );
  if (expected.error) return expected;
  return prepareOfficialPlayoffSeeds(adjustments, false, expected.teams);
}

async function createPlayoffWeek(divisionId, label) {
  const { data, error } = await supabase.from("schedule_weeks")
    .insert({ division_id: divisionId, date: new Date().toLocaleDateString("en-US"), is_playoff: true, playoff_label: label })
    .select().single();
  return error ? null : data;
}
async function createPlayoffPairing(weekId, homeTeamId, awayTeamId) {
  const { data, error } = await supabase.from("schedule_pairings")
    .insert({ week_id: weekId, home_team_id: homeTeamId, away_team_id: awayTeamId }).select().single();
  return error ? null : data;
}

export async function generateChampionshipBracket(divisionId) {
  const existing = await listPlayoffBrackets(divisionId);
  if (existing.some(m => m.bracket_type === "championship")) return { error: "A championship bracket already exists for this division." };

  const seedResult = await computeFinalStandings(divisionId);
  if (seedResult.error) return seedResult;
  const standings = seedResult.standings;
  if (standings.length < 4) return { error: "Need at least 4 teams with official IBA standings to seed a championship bracket." };
  const [s1, s2, s3, s4] = standings;

  const week = await createPlayoffWeek(divisionId, "Championship Semifinals");
  if (!week) return { error: "Could not create the playoff week." };
  const [pairing1, pairing2] = await Promise.all([
    createPlayoffPairing(week.id, s1.teamId, s4.teamId),
    createPlayoffPairing(week.id, s2.teamId, s3.teamId),
  ]);
  if (!pairing1 || !pairing2) return { error: "Could not create the semifinal matchups." };

  const { data: finalMatch } = await supabase.from("playoff_matches").insert({
    division_id: divisionId, bracket_type: "championship", bracket_group: "championship",
    bracket_label: "Division Championship", round: "final", slot_num: 1,
  }).select().single();

  const { error } = await supabase.from("playoff_matches").insert([
    { division_id: divisionId, bracket_type: "championship", bracket_group: "championship", bracket_label: "Division Championship",
      round: "semifinal", slot_num: 1, seed_home: 1, seed_away: 4, team_home_id: s1.teamId, team_away_id: s4.teamId,
      schedule_pairing_id: pairing1.id, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "home" },
    { division_id: divisionId, bracket_type: "championship", bracket_group: "championship", bracket_label: "Division Championship",
      round: "semifinal", slot_num: 2, seed_home: 2, seed_away: 3, team_home_id: s2.teamId, team_away_id: s3.teamId,
      schedule_pairing_id: pairing2.id, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "away" },
  ]);
  return error ? { error: "Could not save the bracket." } : { ok: true };
}

// Suggests consolation groupings of 4 (5th-place-through-last within this
// division). If the count doesn't divide evenly by 4, pulls in the leftover
// teams from other divisions in the same season with the same format + day,
// so every division's consolation teams get a fair bracket instead of an
// awkward small one. Returned as a proposal for the manager to review/edit
// before committing -- nothing is written yet.
export async function previewConsolationBrackets(divisionId) {
  const { data: thisDivision } = await supabase.from("divisions")
    .select("id, season_id, format, day").eq("id", divisionId).single();
  if (!thisDivision) return { error: "Division not found.", brackets: [] };

  const { data: sisterDivisions } = await supabase.from("divisions")
    .select("id")
    .eq("season_id", thisDivision.season_id)
    .eq("format", thisDivision.format)
    .eq("day", thisDivision.day);
  // Only divisions sharing this season and IBA format/day context can share
  // consolation bracket slots.
  const divisionIds = (sisterDivisions ?? []).map(d => d.id);

  const pools = await Promise.all(divisionIds.map(async (divId) => {
    const result = await computeFinalStandings(divId);
    return result.error
      ? { divisionId: divId, error: result.error }
      : { divisionId: divId, consolationTeams: result.standings.slice(4) }; // 5th place onward
  }));
  const invalidPool = pools.find(pool => pool.error);
  if (invalidPool) return { error: invalidPool.error };

  let pool = pools.find(p => p.divisionId === divisionId)?.consolationTeams ?? [];
  const otherPools = pools.filter(p => p.divisionId !== divisionId && p.consolationTeams.length > 0);

  // If this division's own consolation count doesn't divide evenly by 4,
  // borrow leftover teams from other divisions (same season) to fill brackets.
  const remainder = pool.length % 4;
  if (remainder !== 0 && remainder !== pool.length) {
    let need = 4 - remainder;
    for (const other of otherPools) {
      while (need > 0 && other.consolationTeams.length > 0) {
        pool = [...pool, other.consolationTeams.shift()];
        need--;
      }
      if (need === 0) break;
    }
  }

  const letters = "ABCDEFGH";
  const brackets = [];
  for (let i = 0; i < pool.length; i += 4) {
    const group = pool.slice(i, i + 4);
    brackets.push({ label: `Consolation Bracket ${letters[brackets.length] ?? brackets.length + 1}`, teams: group });
  }
  return { brackets, unassigned: pool.length % 4 === pool.length ? pool : [] };
}

// Commits manager-reviewed consolation bracket groupings. Each bracket:
// { label, teams: [{teamId, name, ...}] } sorted best-seed-first.
// 4 teams -> normal semis+final. 3 -> top seed gets a bye into the final,
// other two play a semi. 2 -> straight to final, no semi. 1 -> declared
// winner immediately (no match at all).
export async function generateConsolationBrackets(divisionId, brackets) {
  for (const bracket of brackets) {
    const teams = bracket.teams;
    if (teams.length === 0) continue;
    const group = `consolation-${bracket.label.replace(/\s+/g, "-").toLowerCase()}`;

    if (teams.length === 1) {
      await supabase.from("playoff_matches").insert({
        division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
        round: "final", slot_num: 1, team_home_id: teams[0].teamId, winner_team_id: teams[0].teamId,
      });
      continue;
    }
    if (teams.length === 2) {
      const week = await createPlayoffWeek(divisionId, bracket.label);
      const pairing = week ? await createPlayoffPairing(week.id, teams[0].teamId, teams[1].teamId) : null;
      await supabase.from("playoff_matches").insert({
        division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
        round: "final", slot_num: 1, team_home_id: teams[0].teamId, team_away_id: teams[1].teamId,
        schedule_pairing_id: pairing?.id ?? null,
      });
      continue;
    }

    const { data: finalMatch } = await supabase.from("playoff_matches").insert({
      division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label, round: "final", slot_num: 1,
    }).select().single();

    if (teams.length === 3) {
      // Top seed byes straight into the final; the other two play a semi.
      const week = await createPlayoffWeek(divisionId, bracket.label);
      const pairing = week ? await createPlayoffPairing(week.id, teams[1].teamId, teams[2].teamId) : null;
      await supabase.from("playoff_matches").insert([
        { division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
          round: "semifinal", slot_num: 1, is_bye_home: true, team_home_id: teams[0].teamId,
          winner_team_id: teams[0].teamId, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "home" },
        { division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
          round: "semifinal", slot_num: 2, team_home_id: teams[1].teamId, team_away_id: teams[2].teamId,
          schedule_pairing_id: pairing?.id ?? null, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "away" },
      ]);
      // Bye winner is already known -- fill the final's home slot now.
      if (finalMatch) await supabase.from("playoff_matches").update({ team_home_id: teams[0].teamId }).eq("id", finalMatch.id);
      continue;
    }

    // 4 (or more, in case of an odd pooling edge case -- take the first 4 by seed)
    const week = await createPlayoffWeek(divisionId, bracket.label);
    const [pairing1, pairing2] = week ? await Promise.all([
      createPlayoffPairing(week.id, teams[0].teamId, teams[3].teamId),
      createPlayoffPairing(week.id, teams[1].teamId, teams[2].teamId),
    ]) : [null, null];
    await supabase.from("playoff_matches").insert([
      { division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
        round: "semifinal", slot_num: 1, team_home_id: teams[0].teamId, team_away_id: teams[3].teamId,
        schedule_pairing_id: pairing1?.id ?? null, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "home" },
      { division_id: divisionId, bracket_type: "consolation", bracket_group: group, bracket_label: bracket.label,
        round: "semifinal", slot_num: 2, team_home_id: teams[1].teamId, team_away_id: teams[2].teamId,
        schedule_pairing_id: pairing2?.id ?? null, feeds_into_match_id: finalMatch?.id ?? null, feeds_into_slot: "away" },
    ]);
  }
  return true;
}

export async function reconcileIbaPlayoffBrackets(divisionId, importedBrackets) {
  if (!divisionId || !Array.isArray(importedBrackets) || !importedBrackets.length) {
    return { status: "no_imported_brackets", updated: 0, unchanged: 0, conflicts: [] };
  }

  const { data: teams, error: teamsError } = await supabase
    .from("teams")
    .select("id, team_num, name")
    .eq("division_id", divisionId);
  if (teamsError) return { status: "blocked", updated: 0, unchanged: 0, conflicts: [{ reason: teamsError.message }] };

  const teamByNum = Object.fromEntries((teams ?? []).map(team => [String(team.team_num).trim(), team]));
  const existing = await listPlayoffBrackets(divisionId);
  const completed = new Set();
  const { data: completedRows } = await supabase
    .from("completed_matches")
    .select("id, state")
    .eq("division_id", divisionId);
  for (const row of completedRows ?? []) {
    const pairingId = row?.state?.schedulePairingId ?? row?.state?.schedule_pairing_id;
    if (pairingId) completed.add(String(pairingId));
  }

  const imported = importedBrackets.map(normalizeImportedPlayoffBracket);
  const importedChampionship = imported.find(b => b.bracketType === "championship");
  const importedConsolation = imported.filter(b => b.bracketType === "consolation");
  const existingChampionship = existing.filter(m => m.bracket_type === "championship" && m.round === "semifinal")
    .sort((a, b) => Number(a.slot_num) - Number(b.slot_num));
  const existingConsolation = existing.filter(m => m.bracket_type === "consolation" && m.round === "semifinal")
    .sort((a, b) => String(a.bracket_group).localeCompare(String(b.bracket_group)) || Number(a.slot_num) - Number(b.slot_num));

  const conflicts = [];
  let updated = 0;
  let unchanged = 0;

  const reconcileOne = async (label, importedBracket, matches) => {
    if (!importedBracket) return;
    if (importedBracket.firstRoundMatches.length !== matches.length) {
      conflicts.push({ bracket: label, reason: "IBA bracket has a different number of first-round matches than the provisional bracket.", importedCount: importedBracket.firstRoundMatches.length, generatedCount: matches.length });
      return;
    }
    for (let i = 0; i < matches.length; i++) {
      const source = importedBracket.firstRoundMatches[i];
      const target = matches[i];
      const home = teamByNum[String(source.teamNumHome).trim()];
      const away = teamByNum[String(source.teamNumAway).trim()];
      if (!home || !away) {
        conflicts.push({ bracket: label, slot: i + 1, reason: "IBA bracket references a team number that is not mapped to this division.", teamNumHome: source.teamNumHome, teamNumAway: source.teamNumAway });
        continue;
      }

      const same = String(target.team_home_id) === String(home.id) &&
        String(target.team_away_id) === String(away.id) &&
        Number(target.seed_home) === Number(source.seedHome) &&
        Number(target.seed_away) === Number(source.seedAway);
      if (same) {
        unchanged++;
        continue;
      }

      if (target.schedule_pairing_id && completed.has(String(target.schedule_pairing_id))) {
        conflicts.push({ bracket: label, slot: i + 1, reason: "The IBA bracket differs from a completed playoff matchup; the completed result was preserved.", matchId: target.id });
        continue;
      }

      const { error: matchError } = await supabase.from("playoff_matches").update({
        seed_home: source.seedHome,
        seed_away: source.seedAway,
        team_home_id: home.id,
        team_away_id: away.id,
      }).eq("id", target.id);
      if (matchError) {
        conflicts.push({ bracket: label, slot: i + 1, reason: matchError.message });
        continue;
      }

      if (target.schedule_pairing_id) {
        const { error: pairingError } = await supabase.from("schedule_pairings").update({
          home_team_id: home.id,
          away_team_id: away.id,
        }).eq("id", target.schedule_pairing_id);
        if (pairingError) {
          conflicts.push({ bracket: label, slot: i + 1, reason: pairingError.message });
          continue;
        }
      }
      updated++;
    }
  };

  await reconcileOne("championship", importedChampionship, existingChampionship);
  for (let i = 0; i < importedConsolation.length; i++) {
    await reconcileOne(`consolation-${i + 1}`, importedConsolation[i], existingConsolation.slice(i * 2, i * 2 + 2));
  }

  return {
    status: conflicts.length ? "review_required" : "reconciled",
    updated,
    unchanged,
    conflicts,
  };
}



/**
 * Derives seasonal Championship/Consolation qualification for a season from
 * each division's authoritative final standings and completed playoff results.
 * This is read-only: it never changes standings or playoff rows.
 */
export async function getSeasonalQualificationSnapshot(seasonId) {
  const { data: divisions, error: divisionsError } = await supabase
    .from("divisions")
    .select("id, num, name, format, day")
    .eq("season_id", seasonId)
    .order("num");
  if (divisionsError) return { error: divisionsError.message, divisions: [], tournaments: null };

  const results = await Promise.all((divisions ?? []).map(async division => {
    const [standings, playoffs] = await Promise.all([
      computeFinalStandings(division.id),
      listPlayoffBrackets(division.id),
    ]);
    if (standings?.error) return { division, error: standings.error };
    const snapshot = buildSeasonalQualificationSnapshot(standings.standings, playoffs);
    return {
      division,
      ...snapshot,
      playoffMatches: playoffs,
      seeding: buildSeasonalSeedingInputs(snapshot),
    };
  }));

  const error = results.find(row => row.error)?.error;
  return { error: error ?? null, divisions: results, tournaments: error ? null : buildSeasonalTournamentPlans(results) };
}
/**
 * Read-only Annual MVP Tournament invitation audit across every division in
 * the season. Each division contributes its latest official IBA MVP report;
 * prepareOfficialMvpStandings rejects mixed/missing report weeks and invalid
 * published positions before invitations are derived.
 */
export async function getAnnualMvpTournamentInvitations(seasonId) {
  const { data: divisions, error } = await supabase
    .from("divisions")
    .select("id, num, name, format, day")
    .eq("season_id", seasonId)
    .order("format")
    .order("day")
    .order("num");
  if (error) return { error: error.message, invitations: null };
  const results = await Promise.all((divisions ?? []).map(async division => {
    try {
      const rows = await listMvpAdjustments(division.id, { strict: true });
      const official = prepareOfficialMvpStandings(rows);
      if (official.error) return { division, error: official.error };
      return { division, standings: official.standings };
    } catch (e) {
      return { division, error: e?.message || "Official MVP standings could not be loaded." };
    }
  }));
  const invitations = buildAnnualMvpTournamentInvitations(results);
  return { error: null, ...invitations };
}

export async function listSeasonalTournaments(seasonId) {
  const { data, error } = await supabase.from("seasonal_tournaments")
    .select("*").eq("season_id", seasonId).order("tournament_type");
  if (error) throw error;
  return Promise.all((data ?? []).map(async tournament => {
    const [entriesResult, matchesResult] = await Promise.all([
      supabase.from("seasonal_tournament_entries").select("*, teams(name, team_num)").eq("tournament_id", tournament.id).order("seed_num"),
      supabase.from("seasonal_tournament_matches").select("*").eq("tournament_id", tournament.id).order("round_num").order("slot_num"),
    ]);
    if (entriesResult.error) throw entriesResult.error;
    if (matchesResult.error) throw matchesResult.error;
    return { ...tournament, entries: entriesResult.data ?? [], matches: matchesResult.data ?? [] };
  }));
}

export async function createSeasonalTournament(seasonId, tournamentType, orderedTeams) {
  const bracket = buildSeasonalTournamentBracket(tournamentType, orderedTeams);
  if (bracket.error) return { error: bracket.error, byePlan: bracket.byePlan ?? null };
  const payload = serializeSeasonalTournamentBracket(bracket);
  const { data, error } = await supabase.rpc("create_seasonal_tournament", {
    p_season_id: seasonId,
    p_tournament_type: tournamentType,
    p_entries: payload.entries,
    p_matches: payload.matches,
    p_champion_team_id: bracket.championTeamId,
  });
  if (error) return { error: error.message };
  return { ok: true, tournamentId: data, bracket };
}

export async function reconcileSeasonalTournament(tournamentId, tournamentType, orderedTeams) {
  const bracket = buildSeasonalTournamentBracket(tournamentType, orderedTeams);
  if (bracket.error) return { error: bracket.error, byePlan: bracket.byePlan ?? null };
  const payload = serializeSeasonalTournamentBracket(bracket);
  const { data, error } = await supabase.rpc("reconcile_seasonal_tournament", {
    p_tournament_id: tournamentId,
    p_entries: payload.entries,
    p_matches: payload.matches,
  });
  if (error) return { error: error.message };
  return { ...data, bracket };
}

export async function listPlayoffBrackets(divisionId) {
  const { data } = await supabase.from("playoff_matches").select("*, schedule_pairings(id)")
    .eq("division_id", divisionId).order("bracket_group").order("round").order("slot_num");
  return data ?? [];
}

// Called after a playoff semifinal (or 2-team consolation final) archives.
// Records the winner and, if this feeds a later round, fills in that round's
// team slot -- creating its schedule_pairing once both sides are known.
export async function advancePlayoffBracket(schedulePairingId, winnerTeamId) {
  const { data: match } = await supabase.from("playoff_matches").select("*").eq("schedule_pairing_id", schedulePairingId).maybeSingle();
  if (!match) return; // not a playoff match -- nothing to do

  const winnerSeed = winnerTeamId === match.team_home_id ? match.seed_home : match.seed_away;
  await supabase.from("playoff_matches").update({ winner_team_id: winnerTeamId, winner_seed: winnerSeed }).eq("id", match.id);

  if (!match.feeds_into_match_id) return;
  const field = match.feeds_into_slot === "home" ? "team_home_id" : "team_away_id";
  const seedField = match.feeds_into_slot === "home" ? "seed_home" : "seed_away";
  await supabase.from("playoff_matches").update({ [field]: winnerTeamId, [seedField]: winnerSeed }).eq("id", match.feeds_into_match_id);

  const { data: target } = await supabase.from("playoff_matches").select("*").eq("id", match.feeds_into_match_id).single();
  if (target && target.team_home_id && target.team_away_id && !target.schedule_pairing_id) {
    // Both sides known -- schedule the final. Home field goes to the better (lower-number) seed.
    const homeIsBetter = (target.seed_home ?? 999) <= (target.seed_away ?? 999);
    const week = await createPlayoffWeek(target.division_id, target.bracket_label + " Final");
    const pairing = week ? await createPlayoffPairing(week.id, homeIsBetter ? target.team_home_id : target.team_away_id, homeIsBetter ? target.team_away_id : target.team_home_id) : null;
    if (pairing) {
      await supabase.from("playoff_matches").update({
        schedule_pairing_id: pairing.id,
        team_home_id: homeIsBetter ? target.team_home_id : target.team_away_id,
        team_away_id: homeIsBetter ? target.team_away_id : target.team_home_id,
      }).eq("id", target.id);
    }
  }
}

export async function listProfiles() {
  const { data } = await supabase.from("profiles").select("*").order("created_at");
  return data ?? [];
}
export async function listTeamCaptains() {
  const { data, error } = await supabase.rpc("list_team_captains");
  if (error || !data) return {};
  const map = {};
  for (const row of data) map[row.team_id] = { profileId: row.profile_id, username: row.username, phone: row.phone_number };
  return map;
}
export async function setProfileActive(userId, isActive) {
  const { error } = await supabase.from("profiles").update({ is_active: isActive }).eq("id", userId);
  return !error;
}
export async function setProfileRole(userId, role, teamId) {
  const { error } = await supabase.rpc("set_profile_role", {
    p_profile_id: userId,
    p_role: role,
    p_team_id: role === "captain" ? (teamId || null) : null,
  });
  return !error;
}

export async function assignTeamCaptain(teamId, profileId) {
  const { data, error } = await supabase.rpc("assign_team_captain", {
    p_team_id: teamId,
    p_profile_id: profileId,
  });
  return !error && data === true;
}

export async function removeTeamCaptain(teamId, profileId) {
  const { data, error } = await supabase.rpc("remove_team_captain", {
    p_team_id: teamId,
    p_profile_id: profileId,
  });
  return !error && data === true;
}
export async function listUserLastSignIns() {
  const { data, error } = await supabase.rpc("list_user_last_sign_ins");
  if (error || !data) return {};
  const map = {};
  for (const row of data) map[row.id] = row.last_sign_in_at;
  return map;
}
export async function runStaleUserCleanup() {
  const { error } = await supabase.rpc("deactivate_stale_users");
  return !error;
}

// ─── Invite codes ───────────────────────────────────────────────────────────
export async function listInviteCodes() {
  const { data } = await supabase.from("invite_codes").select("*").order("created_at", { ascending: false });
  return data ?? [];
}
export async function createInviteCode(code) {
  const { error } = await supabase.from("invite_codes").insert(code);
  return !error;
}
// Captain flow: generate a player-role code for one of their own roster
// players, optionally capturing/updating that player's contact email first
// (ready for actual sending once that's built -- for now the code is just
// shared manually, same as every other invite code).
function generateCode() { return Math.random().toString(36).slice(2, 8).toUpperCase(); }

export async function createPracticePlayerInviteCode(playerNum) {
  const normalizedPlayerNum = String(playerNum ?? "").trim();
  if (!normalizedPlayerNum) return { error: "A league player number is required." };
  const { data, error } = await supabase.rpc("create_practice_player_invite_code", {
    p_player_num: normalizedPlayerNum,
  });
  if (error) {
    const message = error.message ?? "";
    // The invite RPC checks the authoritative profiles.player_num link.
    // An existing account means no invite is needed.
    if (message.includes("PLAYER_ALREADY_CLAIMED")) return { alreadyLinked: true };
    if (message.includes("PLAYER_NOT_FOUND")) return { error: "This league player number could not be found." };
    if (message.includes("NOT_AUTHORIZED")) return { error: "You are not authorized to issue this IBA player invite." };
    return { error: "The invite code could not be created. Please try again." };
  }
  return { code: data };
}

export async function listTeamInviteCodes(teamId) {
  const { data } = await supabase.from("invite_codes").select("*").eq("team_id", teamId).order("created_at", { ascending: false });
  return data ?? [];
}
export async function revokeInviteCode(code) {
  const { error } = await supabase.from("invite_codes").delete().eq("code", code);
  return !error;
}

// ─── Seasons ────────────────────────────────────────────────────────────────
export async function getRegionalQualificationInputs(options) {
  return loadRegionalQualificationInputs(supabase, options);
}


/**
 * Read-only preview of §5.11 awards from completed seasons. Active seasons
 * are deliberately excluded so weekly standings are never mistaken for
 * final annual ranking placements. This does not write the ledger.
 */
export async function getRegionalRankingAwardPreview(calendarYear) {
  const year = Number(calendarYear);
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error("A valid Regional calendar year is required.");
  const { data: seasons, error: seasonsError } = await supabase
    .from("seasons").select("id,type,year,is_active").eq("year", year);
  if (seasonsError) throw new Error(`Could not load seasons for ${year}: ${seasonsError.message}`);
  const activeSeasons = (seasons ?? []).filter(season => season.is_active === true);
  const completedSeasons = (seasons ?? []).filter(season => season.is_active !== true);
  const awards = [];
  const blockedDivisions = [];
  for (const season of completedSeasons) {
    const { data: divisions, error: divisionsError } = await supabase
      .from("divisions").select("id,num,name,season_id").eq("season_id", season.id).order("num");
    if (divisionsError) throw new Error(`Could not load divisions for season ${season.id}: ${divisionsError.message}`);
    for (const division of divisions ?? []) {
      try {
        const [standingsResult, sourceRows, playoffMatches] = await Promise.all([
          computeFinalStandings(division.id),
          listStandingsAdjustments(division.id, { strict: true }),
          listPlayoffBrackets(division.id),
        ]);
        if (standingsResult?.error) {
          blockedDivisions.push({ seasonId: season.id, divisionId: division.id, divisionNum: division.num, reason: standingsResult.error });
          continue;
        }
        const built = buildRegionalDivisionRankingAwards({
          calendarYear: year, seasonId: season.id, divisionId: division.id,
          standings: standingsResult.standings ?? [], standingsSourceRows: sourceRows, playoffMatches,
        });
        awards.push(...built.awards);
        for (const warning of built.warnings) {
          blockedDivisions.push({ seasonId: season.id, divisionId: division.id, divisionNum: division.num, ...warning });
        }
      } catch (error) {
        blockedDivisions.push({ seasonId: season.id, divisionId: division.id, divisionNum: division.num, reason: error?.message || "Could not load authoritative ranking sources." });
      }
    }
  }
  return {
    calendarYear: year, completedSeasonCount: completedSeasons.length,
    skippedActiveSeasonIds: activeSeasons.map(season => season.id),
    awards, blockedDivisions,
    ready: completedSeasons.length > 0 && blockedDivisions.length === 0,
  };
}

/**
 * Rebuild the generated Regional ranking awards for a calendar year from
 * validated official source records. The database RPC performs the replace
 * atomically; Seasonal Championship awards are preserved and remain deferred.
 */
export async function persistRegionalRankingAwards(calendarYear) {
  const preview = await getRegionalRankingAwardPreview(calendarYear);
  const payload = prepareRegionalRankingAwardPersistence(preview);
  const { data, error } = await supabase.rpc("replace_regional_ranking_awards", {
    p_calendar_year: payload.calendarYear,
    p_awards: payload.awards,
  });
  if (error) throw new Error(`Could not persist Regional ranking awards: ${error.message}`);
  return data;
}

export async function listSeasons() {
  const { data } = await supabase.from("seasons").select("*, divisions(*)").order("created_at");
  return data ?? [];
}
export async function getIbaScheduleImportStatus(seasonId) {
  if (!seasonId) return { divisions: [], totals: { divisions: 0, teams: 0, weeks: 0, pairings: 0 } };

  const { data: divisions, error: divisionError } = await supabase
    .from("divisions")
    .select("id, num, name, format, day, playoffs_start_date")
    .eq("season_id", seasonId)
    .order("format")
    .order("day")
    .order("num");

  if (divisionError) return { divisions: [], totals: { divisions: 0, teams: 0, weeks: 0, pairings: 0 }, error: divisionError.message };

  const divRows = divisions ?? [];
  const divisionIds = divRows.map(d => d.id);
  if (!divisionIds.length) return { divisions: [], totals: { divisions: 0, teams: 0, weeks: 0, pairings: 0 } };

  const [{ data: teams }, { data: weeks }] = await Promise.all([
    supabase.from("teams").select("id, division_id").in("division_id", divisionIds),
    supabase.from("schedule_weeks").select("id, division_id").in("division_id", divisionIds),
  ]);

  const weekRows = weeks ?? [];
  const weekIds = weekRows.map(w => w.id);
  const { data: pairings } = weekIds.length
    ? await supabase.from("schedule_pairings").select("id, week_id").in("week_id", weekIds)
    : { data: [] };

  const teamCounts = {};
  for (const row of teams ?? []) teamCounts[row.division_id] = (teamCounts[row.division_id] ?? 0) + 1;

  const weekCounts = {};
  for (const row of weekRows) weekCounts[row.division_id] = (weekCounts[row.division_id] ?? 0) + 1;

  const weekToDivision = Object.fromEntries(weekRows.map(w => [w.id, w.division_id]));
  const pairingCounts = {};
  for (const row of pairings ?? []) {
    const divisionId = weekToDivision[row.week_id];
    if (divisionId) pairingCounts[divisionId] = (pairingCounts[divisionId] ?? 0) + 1;
  }

  const importedDivisions = divRows
    .map(d => ({
      id: d.id,
      num: d.num,
      name: d.name,
      format: d.format,
      day: d.day,
      playoffs_start_date: d.playoffs_start_date || null,
      teamCount: teamCounts[d.id] ?? 0,
      weekCount: weekCounts[d.id] ?? 0,
      pairingCount: pairingCounts[d.id] ?? 0,
    }))
    .filter(d => d.teamCount > 0 || d.weekCount > 0);

  const totals = {
    divisions: importedDivisions.length,
    teams: importedDivisions.reduce((n, d) => n + d.teamCount, 0),
    weeks: importedDivisions.reduce((n, d) => n + d.weekCount, 0),
    pairings: importedDivisions.reduce((n, d) => n + d.pairingCount, 0),
  };

  return {
    divisions: importedDivisions,
    totals,
    hasSchedule: totals.weeks > 0 && totals.pairings > 0,
  };
}

export async function createSeason(season) {
  const { data, error } = await supabase.from("seasons").insert(season).select().single();
  return error ? null : data;
}
export async function deleteSeason(seasonId) {
  const { data, error } = await supabase.rpc("delete_season_safely", {
    p_season_id: seasonId,
  });
  return !error && data === true;
}
export async function setSeasonActive(seasonId, isActive) {
  const { error } = await supabase.from("seasons").update({ is_active: isActive }).eq("id", seasonId);
  return !error;
}
export async function setDivisionPlayoffsStartDate(divisionId, date) {
  const { error } = await supabase.from("divisions").update({ playoffs_start_date: date || null }).eq("id", divisionId);
  return !error;
}

export async function declareWeatherEmergency(seasonId, scheduledDate, note = "") {
  const { data, error } = await supabase.rpc("declare_weather_emergency", {
    p_season_id: seasonId,
    p_scheduled_date: scheduledDate,
    p_note: note || null,
  });
  if (error) throw error;
  return data;
}

export async function listWeatherEmergencies(seasonId) {
  if (!seasonId) return [];
  const { data, error } = await supabase
    .from("league_weather_emergencies")
    .select("id, season_id, scheduled_date, note, declared_by, declared_at, profiles(username)")
    .eq("season_id", seasonId)
    .order("scheduled_date", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// ─── Divisions ──────────────────────────────────────────────────────────────
export async function addDivision(seasonId, num, name, format, day) {
  if (!seasonId || !String(format || "").trim() || !String(day || "").trim()) return null;
  const { data, error } = await supabase.from("divisions").insert({ season_id: seasonId, num, name, format, day }).select().single();
  return error ? null : data;
}
export async function removeDivision(divisionId) {
  const { error } = await supabase.from("divisions").delete().eq("id", divisionId);
  return !error;
}
export async function updateDivision(divisionId, num, name, format, day) {
  const { error } = await supabase.from("divisions").update({ num, name, format, day }).eq("id", divisionId);
  return !error;
}
// Lightweight team counts per division -- used by the Seasons page to know
// which season(s) still need teams imported, without pulling full team rows.
export async function countTeamsByDivisions(divisionIds) {
  if (!divisionIds.length) return {};
  const { data, error } = await supabase.from("teams").select("division_id").in("division_id", divisionIds);
  if (error) throw error;
  const counts = {};
  (data ?? []).forEach(t => { counts[t.division_id] = (counts[t.division_id] ?? 0) + 1; });
  return counts;
}

export async function listAllTeamsWithContext() {
  const { data } = await supabase
    .from("teams")
    .select("id, name, team_num, is_bye, roster_submitted_at, roster_submitted_by, rosterSubmitter:profiles!teams_roster_submitted_by_fkey(username), divisions(num, name, seasons(type, year, format, day, is_active))")
    .order("team_num");
  return (data ?? []).map(t => ({
    id: t.id, name: t.name, teamNum: t.team_num, isBye: t.is_bye,
    context: t.divisions ? `Div ${t.divisions.num} · ${t.divisions.seasons?.type ?? ""} ${t.divisions.seasons?.year ?? ""}` : "",
    isActiveSeason: !!t.divisions?.seasons?.is_active,
    rosterSubmittedAt: t.roster_submitted_at, rosterSubmittedBy: t.rosterSubmitter?.username ?? null,
  }));
}

// Resolve IBA report team numbers to the currently-active league teams.
// Team numbers are only unique within a division, so the result intentionally
// keeps an array for each number; callers can treat a number with multiple
// active matches as ambiguous instead of guessing which division it belongs to.
export async function listActiveTeamsByNumbers(teamNums = []) {
  const nums = [...new Set((teamNums ?? []).map(n => String(n ?? '').trim()).filter(Boolean))];
  if (!nums.length) return { byNum: {} };

  const { data, error } = await supabase
    .from('teams')
    .select('id, name, team_num, division_id, divisions(num, name, format, day, seasons(is_active))')
    .in('team_num', nums);

  if (error) throw new Error(error.message);

  const byNum = {};
  for (const row of data ?? []) {
    if (!row.divisions?.seasons?.is_active) continue;
    const teamNum = String(row.team_num ?? '').trim();
    if (!teamNum) continue;
    (byNum[teamNum] ??= []).push({
      id: row.id,
      name: row.name,
      teamNum,
      divisionId: row.division_id,
      divisionNum: row.divisions?.num ?? null,
      divisionName: row.divisions?.name ?? null,
      format: row.divisions?.format ?? null,
      day: row.divisions?.day ?? null,
    });
  }

  return { byNum };
}

// ─── Teams ──────────────────────────────────────────────────────────────────
// Ordered by id (text): team ids are same-length numeric strings within a
// division (e.g. "15101".."15112"), so lexicographic order matches numeric
// order -- which is exactly the 1..N position scheme the schedule format
// uses ("1 vs 2"). This lets pairings resolve to real team ids without a
// separate sort-order column.
export async function listTeams(divisionId) {
  const { data } = await supabase.from("teams").select("*").eq("division_id", divisionId).order("team_num");
  return (data ?? []).map(t => ({ id: t.id, teamNum: t.team_num, name: t.name, venue: t.venue ?? "", isBye: t.is_bye, rosterSubmittedAt: t.roster_submitted_at }));
}
// Teams already saved (real uuid `id`) upsert-by-id, so an edit updates that
// exact row. Freshly parsed teams (no `id` yet) upsert against the
// (division_id, team_num) unique constraint instead -- this correctly
// updates the existing row in place if you re-paste the same division's
// list, and inserts a brand-new row (fresh uuid) for a genuinely new team.
// Team numbers are only unique WITHIN a division, never globally -- the same
// number can (and will) mean a completely different team in another
// division or a later season.
export async function saveTeams(divisionId, teams) {
  const withId = teams.filter(t => t.id)
    .map(t => ({ id: t.id, division_id: divisionId, team_num: t.teamNum, name: t.name, venue: t.venue ?? "", is_bye: !!t.isBye }));
  const withoutId = teams.filter(t => !t.id)
    .map(t => ({ division_id: divisionId, team_num: t.teamNum, name: t.name, venue: t.venue ?? "", is_bye: !!t.isBye }));
  let ok = true;
  if (withId.length) {
    const { error } = await supabase.from("teams").upsert(withId, { onConflict: "id" });
    if (error) ok = false;
  }
  if (withoutId.length) {
    const { error } = await supabase.from("teams").upsert(withoutId, { onConflict: "division_id,team_num" });
    if (error) ok = false;
  }
  return ok;
}
export async function deleteTeam(teamId) {
  const { error } = await supabase.from("teams").delete().eq("id", teamId);
  return !error;
}

// ─── Locations ──────────────────────────────────────────────────────────────
export async function listLocations() {
  const { data } = await supabase.from("locations").select("*").order("name");
  return data ?? [];
}
export async function createLocation(name, address = {}) {
  const { street = "", city = "", state = "", zip = "" } = address;
  const { data, error } = await supabase.from("locations")
    .insert({ name, street, city, state, zip }).select().single();
  return error ? null : data;
}
export async function updateLocation(id, name, address = {}) {
  const { street = "", city = "", state = "", zip = "" } = address;
  const { error } = await supabase.from("locations").update({ name, street, city, state, zip }).eq("id", id);
  return !error;
}
export async function deleteLocation(id) {
  const { error } = await supabase.from("locations").delete().eq("id", id);
  return !error;
}

// ─── IBA Schedule Import ───────────────────────────────────────────────────
// Imports one division discovered from IBA's GetDivisions/GetSchedule flow.
// IBA division values look like "287!8538257". The portion after "!" is the
// unique division number we store in divisions.num; the full compound value
// remains the value sent back to IBA by the API and is never reconstructed.
export async function importIbaScheduleDivision(seasonId, payload = {}) {
  const { num, name, teams: importedTeams = [], weeks: importedWeeks = [] } = payload;
  const divisionNum = String(num ?? "").trim();
  const divisionName = String(name ?? "").trim();

  if (!seasonId) return { ok: false, error: "A season is required." };
  const format = String(payload.format || "").trim();
  const day = String(payload.day || "").trim();
  if (!divisionNum) return { ok: false, error: "An IBA division number is required." };
  if (!divisionName) return { ok: false, error: "An IBA division name is required." };
  if (!["Masters", "Advanced", "Open"].includes(format)) return { ok: false, error: "A valid IBA format is required for this division." };
  if (!["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].includes(day)) return { ok: false, error: "A valid IBA day is required for this division." };
  if (!importedTeams.length) return { ok: false, error: "IBA returned no teams for this division." };
  if (!importedWeeks.length) return { ok: false, error: "IBA returned no schedule weeks for this division." };

  try {
    // The IBA division number is the stable identity within a season. Do not
    // include weekday or format in this lookup: an edited day must not cause a
    // second division row to be created for the same IBA division number.
    let { data: division, error: divisionLookupError } = await supabase
      .from("divisions")
      .select("id, num, name, season_id, format, day")
      .eq("season_id", seasonId)
      .eq("num", divisionNum)
      .maybeSingle();

    if (divisionLookupError) {
      return { ok: false, error: divisionLookupError.message };
    }

    let contextWarning = null;
    if (division) {
      const previousContextChanged = division.format !== format || division.day !== day;
      const previousContext = `${division.format || "Unknown format"} · ${division.day || "Unknown day"}`;
      const { data: updated, error } = await supabase
        .from("divisions")
        .update({ name: divisionName, format, day })
        .eq("id", division.id)
        .select()
        .single();
      if (error) return { ok: false, error: error.message };
      division = updated;
      if (previousContextChanged) {
        contextWarning = `Division ${divisionNum} already existed in this season as ${previousContext}. Updated that existing division to ${format} · ${day}; no duplicate division was created.`;
      }
    } else {
      const { data: created, error } = await supabase
        .from("divisions")
        .insert({ season_id: seasonId, num: divisionNum, name: divisionName, format, day })
        .select()
        .single();

      if (error || !created) {
        // If another import created the same division between lookup and
        // insert, re-read by season + IBA number regardless of day/format.
        const { data: existing, error: existingError } = await supabase
          .from("divisions")
          .select("id, num, name, season_id, format, day")
          .eq("season_id", seasonId)
          .eq("num", divisionNum)
          .maybeSingle();
        if (existingError || !existing) return { ok: false, error: error?.message || existingError?.message || "Could not create the division." };
        const previousContext = `${existing.format || "Unknown format"} · ${existing.day || "Unknown day"}`;
        const { data: updated, error: updateError } = await supabase
          .from("divisions")
          .update({ name: divisionName, format, day })
          .eq("id", existing.id)
          .select()
          .single();
        if (updateError || !updated) return { ok: false, error: updateError?.message || "Could not update the existing division." };
        division = updated;
        if (existing.format !== format || existing.day !== day) {
          contextWarning = `Division ${divisionNum} already existed in this season as ${previousContext}. Updated that existing division to ${format} · ${day}; no duplicate division was created.`;
        }
      } else {
        division = created;
      }
    }

    const normalizedTeams = importedTeams
      .map(team => ({
        teamNum: String(team.teamNum ?? "").trim(),
        name: String(team.name ?? "").trim(),
        venue: String(team.venue ?? "").trim(),
        isBye: !!team.isBye,
        isTbd: !!team.isTbd,
      }))
      .filter(team => !team.isTbd && /^(?=.*\d)[A-Z0-9]{3,8}$/i.test(team.teamNum) && team.name);

    if (!normalizedTeams.length) {
      return { ok: false, error: `${divisionName}: no valid teams were parsed.` };
    }

    // Upsert the current IBA team rows, preserving existing UUIDs, captains,
    // rosters and other app-owned data on a re-import.
    const { error: teamError } = await supabase
      .from("teams")
      .upsert(
        normalizedTeams.map(team => ({
          division_id: division.id,
          team_num: team.teamNum,
          name: team.name,
          venue: team.venue,
          is_bye: team.isBye,
        })),
        { onConflict: "division_id,team_num" }
      );

    if (teamError) return { ok: false, error: teamError.message };

    // Read the saved rows back so the schedule can resolve IBA's positional
    // pairings (1 vs 2, 3 vs 4, etc.) to real Supabase team UUIDs.
    const savedTeams = await listTeams(division.id);
    const teamByNum = new Map(savedTeams.map(team => [String(team.teamNum), team]));

    // IBA's schedule positions are 1-based and correspond to teams ordered by
    // team number. Keep that contract explicit here rather than assuming the
    // IBA team number itself is the pairing position.
    const orderedTeams = [...savedTeams].sort((a, b) => String(a.teamNum).localeCompare(String(b.teamNum), undefined, { numeric: true }));
    const positionToTeam = new Map(orderedTeams.map((team, index) => [index + 1, team]));

    const importedTeamByPosition = new Map(
      importedTeams
        .map((team, index) => [index + 1, {
          teamNum: String(team.teamNum ?? "").trim(),
          isTbd: !!team.isTbd,
        }])
    );
    const normalizedWeeks = importedWeeks.map(week => ({
      week: week.week == null ? null : Number(week.week),
      date: String(week.date ?? "").trim(),
      special: week.special ? String(week.special).trim() : null,
      pairings: (week.pairings ?? [])
        .map(pairing => {
          const homeParticipant = importedTeamByPosition.get(Number(pairing.home));
          const awayParticipant = pairing.away == null
            ? null
            : importedTeamByPosition.get(Number(pairing.away));
          return {
            home: Number(pairing.home),
            away: pairing.away == null ? null : Number(pairing.away),
            homeTeamNum: homeParticipant?.teamNum || null,
            awayTeamNum: awayParticipant?.teamNum || null,
            homeTbdCode: pairing.homeTbdCode || (pairing.home == null ? importedTeams.find(team => team.isTbd)?.teamNum ?? null : null),
            awayTbdCode: pairing.awayTbdCode || (awayParticipant?.isTbd ? awayParticipant.teamNum : null),
          };
        })
        .filter(pairing => (pairing.home == null || (Number.isInteger(pairing.home) && pairing.home > 0)) && (pairing.homeTeamNum || pairing.homeTbdCode) && (pairing.awayTeamNum || pairing.awayTbdCode)),
    }));

    // Replace only after teams and weeks have both parsed successfully. This
    // makes a re-import deterministic and avoids duplicate schedule rows.
    await replaceSchedule(division.id, normalizedWeeks, orderedTeams, {
      seasonId,
      source: weekTag?.source === "manual" ? "manual" : "automatic",
      reportWeek: Number.isInteger(Number(weekTag?.reportWeek)) ? Number(weekTag.reportWeek) : null,
      reportPrintedOnDate: weekTag?.reportPrintedOnDate ?? null,
    });

    const savedSchedule = await listSchedule(division.id, orderedTeams);
    const schedulePairingCount = savedSchedule.reduce((sum, week) => sum + (week.pairings?.length ?? 0), 0);

    // If IBA exposes a playoff week, keep this division's playoff date in sync.
    const playoffDates = normalizedWeeks
      .filter(week => /playoff/i.test(week.special || ""))
      .map(week => week.date)
      .filter(Boolean);
    if (playoffDates.length) {
      const parsed = playoffDates
        .map(date => {
          const m = String(date).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
          return m ? `${m[3]}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}` : null;
        })
        .filter(Boolean)
        .sort()[0];
      if (parsed) {
        await supabase.from("divisions").update({ playoffs_start_date: parsed }).eq("id", division.id);
      }
    }

    return {
      ok: true,
      divisionId: division.id,
      divisionNum: division.num,
      divisionName: division.name,
      teamCount: savedTeams.length,
      weekCount: savedSchedule.length,
      pairingCount: schedulePairingCount,
      warning: contextWarning,
    };
  } catch (error) {
    return {
      ok: false,
      error: error?.message || "IBA division import failed.",
    };
  }
}

// ─── Schedule ───────────────────────────────────────────────────────────────
// Parse the schedule's stored US dates (M/D/YYYY) and ISO dates into
// timestamps. Invalid/impossible dates return null so callers can fall back
// to the published week number instead of inventing a chronological position.
export function parseScheduleDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  let year, month, day;
  const us = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (us) {
    month = Number(us[1]); day = Number(us[2]); year = Number(us[3]);
    if (year < 100) year += 2000;
  } else if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date.getTime();
}
export function sortScheduleWeeks(weeks) {
  return [...(weeks ?? [])].sort((a, b) => {
    const dateA = parseScheduleDate(a.date);
    const dateB = parseScheduleDate(b.date);
    if (dateA != null && dateB != null && dateA !== dateB) return dateA - dateB;
    if (dateA != null && dateB == null) return -1;
    if (dateA == null && dateB != null) return 1;
    return (a.week_num ?? a.week ?? Number.MAX_SAFE_INTEGER) - (b.week_num ?? b.week ?? Number.MAX_SAFE_INTEGER);
  });
}


export async function recordIbaScheduleSnapshotCheck({ divisionId, retrievalId, fingerprint = null, isValid }) {
  const { data, error } = await supabase.rpc("record_iba_schedule_snapshot_check", {
    p_division_id: divisionId,
    p_retrieval_id: retrievalId,
    p_snapshot_fingerprint: isValid ? fingerprint : null,
    p_is_valid: Boolean(isValid),
  });
  if (error) return { ok: false, error: error.message };
  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: true,
    consecutiveValidMatches: Number(row?.consecutive_valid_matches ?? 0),
    confirmed: Boolean(row?.confirmed),
    duplicateRetrieval: Boolean(row?.duplicate_retrieval),
    lastCheckedAt: row?.last_checked_at ?? null,
  };
}

export async function getIbaScheduleSnapshotConfirmation(divisionId) {
  const { data, error } = await supabase
    .from("iba_schedule_snapshot_confirmation_state")
    .select("consecutive_valid_matches, snapshot_fingerprint, last_checked_at, confirmed_at")
    .eq("division_id", divisionId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data ?? null };
}

export async function getIbaScheduleComparisonSnapshot(seasonId, divisionNum) {
  const { data: division, error } = await supabase
    .from("divisions")
    .select("id, num")
    .eq("season_id", seasonId)
    .eq("num", String(divisionNum))
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!division) throw new Error("This IBA division has not been imported into the selected season yet.");
  const teams = await listTeams(division.id);
  const weeks = await listSchedule(division.id, teams);
  return { divisionId: division.id, teams, weeks };
}

export async function listSchedule(divisionId, teams) {
  const { data: weeks } = await supabase
    .from("schedule_weeks")
    .select("*, schedule_pairings(*)")
    .eq("division_id", divisionId);

  const sortedWeeks = sortScheduleWeeks(weeks);

  const idxOf = teamId => teams.findIndex(t => t.id === teamId) + 1;
  return sortedWeeks.map(w => ({
    id: w.id,
    week: w.week_num,
    date: w.date,
    special: w.special,
    isPlayoff: w.is_playoff,
    playoffLabel: w.playoff_label,
    pairings: (w.schedule_pairings ?? []).map(p => ({
      id: p.id,
      home: idxOf(p.home_team_id),
      away: idxOf(p.away_team_id),
      homeTeamId: p.home_team_id,
      awayTeamId: p.away_team_id,
      homeTbdCode: p.home_tbd_code ?? null,
      awayTbdCode: p.away_tbd_code ?? null,
    })),
  }));
}
// parsedWeeks: output of parseSchedule() (positional 1-based home/away indices).
// teams: the division's current team list, in the same order the schedule's
// numbering assumes -- positions are resolved to real team ids here, once,
// so nothing downstream needs to think about position again.
export async function replaceSchedule(divisionId, parsedWeeks, teams, snapshotContext = {}) {
  const context = {
    seasonId: snapshotContext.seasonId ?? null,
    importId: snapshotContext.importId ?? crypto.randomUUID(),
    source: snapshotContext.source === "manual" ? "manual" : "automatic",
    reportWeek: snapshotContext.reportWeek ?? null,
    reportPrintedOnDate: snapshotContext.reportPrintedOnDate ?? null,
  };
  await snapshotCurrentIbaSchedule(divisionId, context);
  // Replacement-team makeup fixtures are manager-created schedule records,
  // not IBA rows. Preserve their custom weeks and pairings across IBA imports;
  // the associated application table uses RESTRICT FKs so history stays linked.
  const { data: existingWeeks, error: existingWeeksError } = await supabase
    .from("schedule_weeks")
    .select("id, special")
    .eq("division_id", divisionId);
  if (existingWeeksError) throw new Error(existingWeeksError.message);
  const importedWeekIdsToDelete = (existingWeeks ?? [])
    .filter(week => {
      const special = String(week.special ?? "");
      return !special.startsWith("REPLACEMENT_MAKEUP:");
    })
    .map(week => week.id);
  if (importedWeekIdsToDelete.length) {
    const { error: deleteError } = await supabase
      .from("schedule_weeks")
      .delete()
      .in("id", importedWeekIdsToDelete);
    if (deleteError) throw new Error(deleteError.message);
  }

  for (const w of parsedWeeks) {
    const isPlayoff = /playoff/i.test(w.special ?? "");
    const { data: weekRow, error } = await supabase
      .from("schedule_weeks")
      .insert({
        division_id: divisionId,
        week_num: w.week,
        date: w.date,
        special: w.special ?? null,
        is_playoff: isPlayoff,
        playoff_label: isPlayoff ? (w.special ?? null) : null,
      })
      .select()
      .single();

    if (error || !weekRow) {
      if (error) throw new Error(error.message);
      throw new Error("Could not create an IBA schedule week.");
    }

    const teamByNum = new Map(teams.map(team => [String(team.teamNum), team]));
    const pairingRows = (w.pairings ?? [])
      .map(p => {
        const homeTeam = teamByNum.get(String(p.homeTeamNum ?? ""));
        const awayTeam = teamByNum.get(String(p.awayTeamNum ?? ""));
        return {
          week_id: weekRow.id,
          home_team_id: homeTeam?.id ?? null,
          away_team_id: awayTeam?.id ?? null,
          home_tbd_code: p.homeTbdCode ?? null,
          away_tbd_code: p.awayTbdCode ?? null,
        };
      })
      .filter(p => (p.home_team_id || p.home_tbd_code) && (p.away_team_id || p.away_tbd_code));

    if (pairingRows.length) {
      const { error: pairingError } = await supabase
        .from("schedule_pairings")
        .insert(pairingRows);
      if (pairingError) throw new Error(pairingError.message);
    }
  }

  await snapshotImportedIbaSchedule(divisionId, parsedWeeks, teams, context);
}

export function buildIbaScheduleSnapshotState(weeks, teams = []) {
  const teamByNum = new Map((teams ?? []).map(team => [String(team.teamNum ?? team.team_num ?? ""), team]));
  return {
    version: 1,
    weeks: (weeks ?? []).map(week => ({
      week: week.week == null ? null : Number(week.week),
      date: String(week.date ?? "").trim(),
      special: week.special ? String(week.special).trim() : null,
      isPlayoff: /playoff/i.test(week.special ?? "") || !!week.isPlayoff || !!week.is_playoff,
      pairings: (week.pairings ?? []).map(pairing => {
        const homeTeam = pairing.homeTeamId ? { id: pairing.homeTeamId } : teamByNum.get(String(pairing.homeTeamNum ?? pairing.homeTeam ?? ""));
        const awayTeam = pairing.awayTeamId ? { id: pairing.awayTeamId } : teamByNum.get(String(pairing.awayTeamNum ?? pairing.awayTeam ?? ""));
        return {
          homeTeamId: homeTeam?.id ?? null,
          awayTeamId: awayTeam?.id ?? null,
          homeTbdCode: pairing.homeTbdCode ?? pairing.home_tbd_code ?? null,
          awayTbdCode: pairing.awayTbdCode ?? pairing.away_tbd_code ?? null,
        };
      }),
    })),
  };
}

async function snapshotCurrentIbaSchedule(divisionId, context) {
  const { data, error } = await supabase
    .from("schedule_weeks")
    .select("week_num, date, special, is_playoff, schedule_pairings(home_team_id, away_team_id, home_tbd_code, away_tbd_code)")
    .eq("division_id", divisionId)
    .or("special.is.null,special.not.like.REPLACEMENT_MAKEUP:%");
  if (error) throw new Error(`Could not snapshot the existing IBA schedule: ${error.message}`);
  if (!(data ?? []).length) return null;
  const state = buildIbaScheduleSnapshotState((data ?? []).map(week => ({
    week: week.week_num, date: week.date, special: week.special, isPlayoff: week.is_playoff,
    pairings: (week.schedule_pairings ?? []).map(pairing => ({
      homeTeamId: pairing.home_team_id, awayTeamId: pairing.away_team_id,
      homeTbdCode: pairing.home_tbd_code, awayTbdCode: pairing.away_tbd_code,
    })),
  })));
  const { error: insertError } = await supabase.from("iba_schedule_import_snapshots").insert({
    season_id: context.seasonId, division_id: divisionId, import_id: context.importId,
    phase: "before", source: context.source, report_week: context.reportWeek,
    report_printed_on_date: context.reportPrintedOnDate, schedule_state: state,
  });
  if (insertError) throw new Error(`Could not save the pre-import IBA schedule snapshot: ${insertError.message}`);
  return state;
}

async function snapshotImportedIbaSchedule(divisionId, parsedWeeks, teams, context) {
  const state = buildIbaScheduleSnapshotState(parsedWeeks, teams);
  const { error } = await supabase.from("iba_schedule_import_snapshots").insert({
    season_id: context.seasonId, division_id: divisionId, import_id: context.importId,
    phase: "after", source: context.source, report_week: context.reportWeek,
    report_printed_on_date: context.reportPrintedOnDate, schedule_state: state,
  });
  if (error) throw new Error(`Could not save the post-import IBA schedule snapshot: ${error.message}`);
  return state;
}

// Manual pairing edits -- lets a manager fix or add a single matchup (BYE
// teams included as valid opponents) without re-pasting the whole schedule.
export async function addSchedulePairing(weekId, homeTeamId, awayTeamId) {
  const { error } = await supabase.from("schedule_pairings").insert({ week_id: weekId, home_team_id: homeTeamId, away_team_id: awayTeamId });
  return !error;
}
export async function updateSchedulePairing(pairingId, homeTeamId, awayTeamId) {
  const { error } = await supabase.from("schedule_pairings").update({ home_team_id: homeTeamId, away_team_id: awayTeamId }).eq("id", pairingId);
  return !error;
}
export async function deleteSchedulePairing(pairingId) {
  const { error } = await supabase.from("schedule_pairings").delete().eq("id", pairingId);
  return !error;
}

// ─── Players / ratings / rosters ────────────────────────────────────────────
export async function listRostersForTeams(teamIds) {
  if (teamIds.length === 0) return {};
  const { data: rosterRows } = await supabase
    .from("rosters")
    .select("team_id, player_num, players(num, name, nickname)")
    .in("team_id", teamIds);
  const nums = [...new Set((rosterRows ?? []).map(r => r.player_num))];
  let ratingByKey = {};
  let seasonByTeam = {};
  if (nums.length) {
    const { data: teamRows } = await supabase.from("teams").select("id, division_id, divisions(season_id)").in("id", teamIds);
    seasonByTeam = Object.fromEntries((teamRows ?? []).map(t => [t.id, t.divisions?.season_id]));
    const seasonIds = [...new Set(Object.values(seasonByTeam).filter(Boolean))];
    const { data: ratingRows } = await supabase.from("player_current_ratings").select("season_id, player_num, rating").in("season_id", seasonIds).in("player_num", nums);
    for (const r of ratingRows ?? []) ratingByKey[r.season_id + ":" + r.player_num] = r.rating;
  }
  const byTeam = {};
  for (const teamId of teamIds) byTeam[teamId] = [];
  for (const r of rosterRows ?? []) {
    byTeam[r.team_id] = byTeam[r.team_id] ?? [];
    byTeam[r.team_id].push({
      num: r.player_num,
      name: r.players?.name ?? "",
      nickname: r.players?.nickname ?? "",
      rating: ratingByKey[seasonByTeam[r.team_id] + ":" + r.player_num] ?? null,
    });
  }
  return byTeam; // { teamId: [{num,name,nickname,rating}, ...] }
}

export async function listRosterForTeam(teamId) {
  const { data: rosterRows } = await supabase
    .from("rosters")
    .select("player_num, players(num, name, nickname, email)")
    .eq("team_id", teamId);
  const nums = (rosterRows ?? []).map(r => r.player_num);
  if (nums.length === 0) return [];
  // player_current_ratings is a view, not a real FK-linked table, so it can't be
  // embedded in the query above via PostgREST's automatic relationship inference --
  // fetch it separately and merge client-side instead.
  const [{ data: teamRow }, { data: linkedRows }] = await Promise.all([
    supabase.from("teams").select("id, division_id, divisions(season_id)").eq("id", teamId).maybeSingle(),
    supabase.rpc("list_linked_player_nums", { p_nums: nums }),
  ]);
  const seasonId = teamRow?.divisions?.season_id;
  const { data: ratingRows } = seasonId
    ? await supabase.from("player_current_ratings").select("player_num, rating").eq("season_id", seasonId).in("player_num", nums)
    : { data: [] };
  const ratingByNum = Object.fromEntries((ratingRows ?? []).map(r => [r.player_num, r.rating]));
  const linkedSet = new Set((linkedRows ?? []).map(r => r.player_num));
  return rosterRows.map(r => ({
    num: r.player_num,
    name: r.players?.name ?? "",
    nickname: r.players?.nickname ?? "",
    email: r.players?.email ?? "",
    rating: ratingByNum[r.player_num] ?? null,
    hasAccount: linkedSet.has(r.player_num),
  }));
}
export async function listRosterHistory(playerNum) {
  const { data } = await supabase
    .from("player_ratings")
    .select("*")
    .eq("player_num", playerNum)
    .order("week_key", { ascending: false });
  return data ?? [];
}
async function resolveSeasonIdForWeek(weekKey) {
  if (!weekKey) return null;
  const { data } = await supabase
    .from("schedule_weeks")
    .select("divisions!inner(season_id)")
    .eq("date", weekKey)
    .limit(1)
    .maybeSingle();
  return data?.divisions?.season_id ?? null;
}

export async function setPlayerRating(playerNum, weekKey, label, rating, source) {
  const seasonId = await resolveSeasonIdForWeek(weekKey);
  if (!seasonId) return false;
  const { error } = await supabase
    .from("player_ratings")
    .upsert({
      season_id: seasonId, player_num: playerNum, week_key: weekKey, label,
      rating, source, updated_at: new Date().toISOString()
    }, { onConflict: "season_id,player_num,week_key" });
  return !error;
}
export async function moveRosterPlayer(playerNum, fromTeamId, toTeamId) {
  await supabase.from("rosters").delete().eq("team_id", fromTeamId).eq("player_num", playerNum);
  const { error } = await supabase.from("rosters").upsert({ team_id: toTeamId, player_num: playerNum });
  return !error;
}

// ── Captain-scoped team management (Manage My Team page) ──
// A captain may rename their own team and add/remove players on their own
// roster only -- enforced by RLS (see schema section 14), this is just the
// client-side plumbing. Newly-added players get a synthetic "C-" id since
// they won't have a real IBA player number yet; a manager can reconcile
// them with the real number on the next weekly ratings import.
export async function renameTeam(teamId, newName) {
  const { error } = await supabase.from("teams").update({ name: newName }).eq("id", teamId);
  return !error;
}
export async function addPlayerToTeam(teamId, { name, nickname }) {
  const num = `C-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const { data, error } = await supabase.rpc("add_new_player_to_team", {
    p_team_id: teamId,
    p_player_num: num,
    p_name: name,
    p_nickname: nickname || null,
  });
  if (error || data !== true) return null;
  return { num, name, nickname: nickname || "", rating: null };
}
export async function canChangeRoster(teamId) {
  const { data, error } = await supabase.rpc("can_captain_change_roster", { p_team_id: teamId });
  return !error && data === true;
}
// Adds an EXISTING player (already in the registry, from a search result or
// a past roster) to a team -- no new players row, just the roster link.
export async function addExistingPlayerToRoster(teamId, playerNum) {
  const { data: transfer, error: transferError } = await supabase.rpc("create_player_transfer_request", {
    p_player_num: playerNum,
    p_to_team_id: teamId,
  });
  if (transferError) return { ok: false, error: transferError.message };
  if (transfer?.status === "pending") return { ok: true, status: "pending", requestId: transfer.request_id };
  const { data, error } = await supabase.rpc("add_player_to_team", {
    p_team_id: teamId,
    p_player_num: playerNum,
  });
  return !error && data === true
    ? { ok: true, status: "added" }
    : { ok: false, error: error?.message ?? "Could not add player." };
}

export async function listPlayerTransferRequests() {
  const { data, error } = await supabase.from("player_transfer_requests")
    .select("*").order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const playerNums = [...new Set(rows.map(r => r.player_num))];
  const teamIds = [...new Set(rows.flatMap(r => [r.from_team_id, r.to_team_id]))];
  const divisionIds = [...new Set(rows.map(r => r.division_id))];
  const [{ data: players }, { data: teams }, { data: divisions }] = await Promise.all([
    playerNums.length ? supabase.from("players").select("num, name").in("num", playerNums) : Promise.resolve({ data: [] }),
    teamIds.length ? supabase.from("teams").select("id, name, team_num").in("id", teamIds) : Promise.resolve({ data: [] }),
    divisionIds.length ? supabase.from("divisions").select("id, num, name, format, day").in("id", divisionIds) : Promise.resolve({ data: [] }),
  ]);
  const byPlayer = Object.fromEntries((players ?? []).map(p => [p.num, p]));
  const byTeam = Object.fromEntries((teams ?? []).map(t => [t.id, t]));
  const byDivision = Object.fromEntries((divisions ?? []).map(d => [d.id, d]));
  return rows.map(r => ({ ...r, player: byPlayer[r.player_num] ?? null,
    fromTeam: byTeam[r.from_team_id] ?? null, toTeam: byTeam[r.to_team_id] ?? null,
    division: byDivision[r.division_id] ?? null }));
}

export async function decidePlayerTransferRequest(requestId, approve) {
  const { data, error } = await supabase.rpc("decide_player_transfer_request", {
    p_request_id: requestId,
    p_approve: !!approve,
  });
  return !error && data === true;
}
// League-wide player name search, for a captain looking up someone who
// isn't already on their roster (e.g. picked up from another team).
export async function searchPlayers(query) {
  if (!query || query.trim().length < 2) return [];
  const { data } = await supabase.from("players").select("num, name, nickname")
    .ilike("name", `%${query.trim()}%`).order("name").limit(20);
  if (!data?.length) return [];
  const nums = data.map(p => p.num);
  const { data: ratingRows } = await supabase.from("player_current_ratings").select("player_num, rating").in("player_num", nums);
  const ratingByNum = Object.fromEntries((ratingRows ?? []).map(r => [r.player_num, r.rating]));
  return data.map(p => ({ ...p, rating: ratingByNum[p.num] ?? null }));
}
// This account's past (closed) captaincies -- what "players from your last
// team" is built on. Most recent first.
export async function listPastCaptainedTeams(profileId) {
  const { data } = await supabase.from("captaincy_history")
    .select("team_id, started_at, ended_at, teams(name, division_id, divisions(num, seasons(type, year)))")
    .eq("profile_id", profileId).not("ended_at", "is", null).order("started_at", { ascending: false });
  return (data ?? []).map(r => ({
    teamId: r.team_id,
    teamName: r.teams?.name ?? "Unknown team",
    context: r.teams?.divisions ? `Div ${r.teams.divisions.num} · ${r.teams.divisions.seasons?.type ?? ""} ${r.teams.divisions.seasons?.year ?? ""}` : "",
    endedAt: r.ended_at,
  }));
}
export async function submitTeamRoster(teamId, profileId) {
  const { error } = await supabase.from("teams").update({ roster_submitted_at: new Date().toISOString(), roster_submitted_by: profileId }).eq("id", teamId);
  return !error;
}
export async function removePlayerFromTeam(teamId, playerNum) {
  const { data, error } = await supabase.rpc("remove_player_from_team", {
    p_team_id: teamId,
    p_player_num: playerNum,
  });
  return !error && data === true;
}

// Bulk import: parsed = output of parseLeagueRoster() -- { registry, rosters, teams, needsRating, ambiguousRoster }.
// The pasted report identifies teams by their printed number, but numbers
// are only unique within a division/season -- the same number can exist in
// more than one currently-active division. Matching is scoped to active
// seasons (you're only ever importing weekly data for a season that's
// currently running) and any number that still matches more than one team
// is reported back as ambiguous rather than guessed at.
// ─── IBA weekly report import history ────────────────────────────────────────
// History is recorded only after a report's data import succeeds. Callers must
// run classifyIbaReportImport() before writing, using this history to block
// exact duplicates and flag changed content for the same division/report/week.
export async function listIbaReportImportHistory(seasonId, divisionId) {
  if (!seasonId || !divisionId) {
    return { data: [], error: "A season and division are required to check IBA import history." };
  }
  const { data, error } = await supabase
    .from("iba_report_import_history")
    .select("id, season_id, division_id, report_type, report_week, content_sha256, source, metadata, imported_at")
    .eq("season_id", seasonId)
    .eq("division_id", divisionId)
    .order("imported_at", { ascending: false });
  return { data: data ?? [], error: error?.message ?? null };
}

export async function recordIbaReportImportHistory(entry) {
  const payload = {
    season_id: entry?.seasonId,
    division_id: entry?.divisionId,
    report_type: entry?.reportType,
    report_week: entry?.reportWeek,
    content_sha256: String(entry?.contentSha256 ?? "").toLowerCase(),
    source: entry?.source,
    metadata: entry?.metadata ?? {},
  };
  if (!payload.season_id || !payload.division_id || !payload.report_type || !payload.report_week || !/^[a-f0-9]{64}$/.test(payload.content_sha256)) {
    return { ok: false, error: "A season, division, report type, report week, and valid SHA-256 fingerprint are required." };
  }
  const { data, error } = await supabase
    .from("iba_report_import_history")
    .insert(payload)
    .select("id, season_id, division_id, report_type, report_week, content_sha256, source, metadata, imported_at")
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data };
}

export function buildIbaPlayerWeeklyCounterRows(parsed, teamRows, snapshotsByDivision = {}, snapshotDefaults = {}) {
  const teamByNum = Object.fromEntries((teamRows ?? []).map(team => [String(team.team_num), team]));
  const candidates = [];
  const divisionsWithCounters = new Set();

  for (const [teamNum, playerNums] of Object.entries(parsed?.rosters ?? {})) {
    const team = teamByNum[String(teamNum)];
    if (!team) continue;
    const divisionWeek = snapshotDefaults.reportWeeksByDivision?.[String(team.divisions?.num)]?.weekNumber;
    const metadata = snapshotsByDivision[String(team.division_id)] ?? (
      snapshotDefaults?.seasonId
        ? { ...snapshotDefaults, reportWeek: divisionWeek ?? snapshotDefaults.reportWeek }
        : null
    );
    if (!metadata?.seasonId || String(team.divisions?.seasons?.id ?? "") !== String(metadata.seasonId) || !Number.isInteger(Number(metadata.reportWeek)) || Number(metadata.reportWeek) < 1) continue;
    const validHash = String(metadata.contentSha256 ?? "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(validHash)) continue;

    for (const playerNum of playerNums) {
      const player = parsed?.registry?.[playerNum];
      if (!player) continue;
      const counters = player.teamCounters?.[teamNum] ?? {
        matchesPlayed: player.matchesPlayed ?? null,
        matchesWon: player.matchesWon ?? null,
      };
      const matchesPlayed = counters.matchesPlayed == null ? null : Number(counters.matchesPlayed);
      const matchesWon = counters.matchesWon == null ? null : Number(counters.matchesWon);
      if ((matchesPlayed != null && (!Number.isInteger(matchesPlayed) || matchesPlayed < 0)) ||
          (matchesWon != null && (!Number.isInteger(matchesWon) || matchesWon < 0)) ||
          (matchesPlayed != null && matchesWon != null && matchesWon > matchesPlayed)) {
        throw new Error(`Invalid IBA match counters for player ${playerNum} on team ${teamNum}.`);
      }
      if (matchesPlayed != null || matchesWon != null) divisionsWithCounters.add(String(team.division_id));
      candidates.push({
        season_id: metadata.seasonId,
        division_id: team.division_id,
        team_id: team.id,
        team_num: String(team.team_num),
        player_num: String(playerNum),
        report_week: Number(metadata.reportWeek),
        schedule_week_date: metadata.scheduleWeekDate || null,
        report_printed_on_date: metadata.reportPrintedOnDate || null,
        matches_played: matchesPlayed,
        matches_won: matchesWon,
        content_sha256: validHash,
        source: metadata.source === "manual" ? "manual" : "automatic",
      });
    }
  }

  // No Play/Win columns means this is not a match-counter snapshot (e.g. the
  // playoff-format roster, which includes ratings and eligibility but no counters). When any counters exist for a division,
  // retain other roster rows with nulls so missing OCR values are not zeroed.
  return candidates.filter(row => divisionsWithCounters.has(String(row.division_id)));
}

export async function bulkImportPlayers(parsed, weekTag) {
  const teamNums = Object.keys(parsed.rosters ?? {});
  const { data: teamRows, error: teamLookupError } = await supabase
    .from("teams")
    .select("id, division_id, team_num, divisions(num, format, day, seasons(id, is_active))")
    .in("team_num", teamNums);
  if (teamLookupError) throw new Error(`Could not resolve roster teams: ${teamLookupError.message}`);
  const allowedDivisionIds = Array.isArray(weekTag?.allowedDivisionIds)
    ? new Set(weekTag.allowedDivisionIds.map(String))
    : null;
  const activeRows = (teamRows ?? []).filter(r =>
    r.divisions?.seasons?.is_active &&
    (!allowedDivisionIds || allowedDivisionIds.has(String(r.division_id)))
  );

  const byNum = {};
  const ambiguousTeamIds = [...new Set((weekTag?.ambiguousTeamNums ?? []).map(String))];
  for (const row of activeRows) {
    if (byNum[row.team_num]) { if (!ambiguousTeamIds.includes(row.team_num)) ambiguousTeamIds.push(row.team_num); continue; }
    byNum[row.team_num] = row;
  }
  for (const num of ambiguousTeamIds) delete byNum[num];

  const knownActiveTeamNums = new Set((teamRows ?? [])
    .filter(row => row.divisions?.seasons?.is_active)
    .map(row => String(row.team_num)));
  const unmatchedTeamIds = [...new Set([
    ...teamNums.filter(n => !knownActiveTeamNums.has(String(n)) && !ambiguousTeamIds.includes(String(n))),
    ...(weekTag?.unmatchedTeamNums ?? []).map(String),
  ])];
  const reportDivisionIds = [...new Set(Object.values(byNum).map(row => String(row.division_id)))];
  let allDivisionTeams = [];
  if (reportDivisionIds.length) {
    const { data: divisionTeams, error: divisionTeamsError } = await supabase
      .from("teams")
      .select("id, division_id, team_num, is_bye, divisions(num, seasons(is_active))")
      .in("division_id", reportDivisionIds);
    if (divisionTeamsError) throw new Error(`Could not validate complete division rosters: ${divisionTeamsError.message}`);
    allDivisionTeams = (divisionTeams ?? []).filter(row => row.divisions?.seasons?.is_active);
  }
  const reconciliation = buildRosterSyncPlan({
    parsed,
    matchedTeams: Object.values(byNum),
    allDivisionTeams,
    unmatchedTeamNums: unmatchedTeamIds,
    ambiguousTeamNums: ambiguousTeamIds,
  });
  const byDivision = {};
  for (const row of Object.values(byNum)) byDivision[row.division_id] = (byDivision[row.division_id] ?? 0) + 1;

  // Resolve every rated player's division and report week before any writes.
  // The automatic path supplies a validated tag per division; never borrow a
  // week from another division or fall back to the current date in that path.
  const byReportDivision = weekTag?.byReportDivision;
  const fallbackWeekTag = weekTag?.fallback ?? weekTag;
  const divisionByPlayerNum = {};
  for (const [teamNum, playerNums] of Object.entries(parsed.rosters ?? {})) {
    const team = byNum[teamNum];
    if (!team) continue;
    for (const playerNum of playerNums) {
      const prior = divisionByPlayerNum[playerNum];
      // A player may legitimately belong to teams in different divisions.
      // Ratings are player-level, so use the first validated division's report
      // week for the single player_ratings row; each division still receives
      // its own roster reconciliation and weekly-counter rows.
      if (!prior) divisionByPlayerNum[playerNum] = team.division_id;
    }
  }
  const ratingRows = Object.values(parsed.registry ?? {}).filter(player => player.rating != null).map(player => {
    const divisionId = divisionByPlayerNum[player.num];
    const specificTag = divisionId && byReportDivision ? byReportDivision[`rost:${divisionId}`] : null;
    const tag = byReportDivision ? specificTag : fallbackWeekTag;
    if (!tag) throw new Error(`No validated roster report week is available for player ${player.num}; ratings import was blocked before saving.`);
    return { player_num: player.num, week_key: tag.weekKey, label: tag.label, rating: player.rating, source: "import", updated_at: new Date().toISOString() };
  });

  const playerRows = Object.values(parsed.registry ?? {}).map(p => ({ num: p.num, name: p.name, nickname: p.nickname ?? "" }));
  if (playerRows.length) {
    const { error } = await supabase.from("players").upsert(playerRows);
    if (error) throw new Error(`Could not save imported players: ${error.message}`);
  }
  const needsRatingRows = (parsed.needsRating ?? []).map(p => ({ num: p.num, name: p.name, nickname: p.nickname ?? "" }));
  if (needsRatingRows.length) {
    const { error } = await supabase.from("players").upsert(needsRatingRows);
    if (error) throw new Error(`Could not save players without ratings: ${error.message}`);
  }

  const rosterSyncWarnings = [];
  const updatedRosterDivisions = [];
  for (const division of reconciliation.completeDivisions ?? []) {
    const divisionTeamIds = new Set(
      allDivisionTeams
        .filter(team => String(team.division_id) === String(division.divisionId))
        .map(team => team.id),
    );
    const divisionPayload = reconciliation.rosterPayload.filter(row => divisionTeamIds.has(row.team_id));
    if (!divisionPayload.length) continue;

    const { data, error } = await supabase.rpc("sync_imported_team_rosters", {
      p_rosters: divisionPayload,
    });
    if (error) {
      const detail = error.message?.includes("PLAYER_TRANSFER_APPROVAL_REQUIRED")
        ? "A player who has already played is assigned to another team in this division. Complete the existing Section 4.5 transfer request and approval process, then re-import."
        : error.message;
      rosterSyncWarnings.push(`Division ${division.divisionId}: roster was left unchanged. ${detail}`);
      continue;
    }
    updatedRosterDivisions.push({
      ...division,
      teamCount: Number(data?.teamCount ?? division.teamCount),
      playerCount: Number(data?.playerCount ?? 0),
    });
    for (const team of data?.overSixTeams ?? []) {
      rosterSyncWarnings.push(
        `Team ${team.teamNum} has ${team.playerCount} players in the official IBA roster during the restricted period. The import was retained as the source of truth; League Manager review is required under Section 8.1.`
      );
    }
  }

  if (ratingRows.length) {
    const { error } = await supabase.from("player_ratings").upsert(ratingRows, { onConflict: "player_num,week_key" });
    if (error) throw new Error(`Could not save imported ratings: ${error.message}`);
  }

  const eligibilityImport = { imported: 0, unmatchedCount: 0, skipped: false };
  if ((parsed.eligibilityRows ?? []).length) {
    const asOfDate = parsed.eligibilityAsOfDate;
    if (!asOfDate) {
      eligibilityImport.skipped = true;
    } else {
      const rowsByDivision = {};
      for (const row of parsed.eligibilityRows) {
        const team = byNum[row.teamNum];
        if (!team) continue;
        (rowsByDivision[team.division_id] ??= []).push(row);
      }
      for (const [divisionId, rows] of Object.entries(rowsByDivision)) {
        const reportWeekTag = weekTag?.byReportDivision?.[`rost:${divisionId}`];
        const weekLabel = parsed.eligibilityWeek != null ? `Week ${parsed.eligibilityWeek}` : (reportWeekTag?.label ?? "Playoffs");
        const imported = await importPlayoffEligibilityForWeek(divisionId, rows, {
          weekKey: asOfDate,
          label: `${weekLabel} · Eligibility as of ${asOfDate}`,
        });
        if (!imported?.ok) throw new Error(`Could not save playoff eligibility for division ${divisionId}.`);
        eligibilityImport.imported += rows.length;
        eligibilityImport.unmatchedCount += imported.unmatchedCount ?? 0;
      }
    }
  }

  const weeklyCounterRows = buildIbaPlayerWeeklyCounterRows(
    parsed,
    Object.values(byNum),
    weekTag?.weeklyCounterSnapshotsByDivision ?? {},
    weekTag?.weeklyCounterSnapshotDefaults ?? {},
  );
  if (weeklyCounterRows.length) {
    const { error } = await supabase.from("iba_player_weekly_counters").upsert(
      weeklyCounterRows,
      {
        onConflict: "season_id,division_id,team_id,player_num,report_week,content_sha256",
        ignoreDuplicates: true,
      },
    );
    if (error) throw new Error(`Could not save imported IBA weekly match counters: ${error.message}`);
  }

  const updatedDivisions = updatedRosterDivisions;
  const unmatchedTeams = unmatchedTeamIds.map(num => ({
    teamNum: num,
    teamName: parsed.teams?.[num]?.name ?? null,
    playerNums: parsed.rosters[num] ?? [],
  }));
  return {
    updatedDivisions,
    unmatchedTeamIds,
    unmatchedTeams,
    ambiguousTeamIds,
    rosterSyncWarnings: [...(reconciliation.warnings ?? []), ...rosterSyncWarnings],
    skippedRosterDivisions: [
      ...(reconciliation.skippedDivisions ?? []),
      ...rosterSyncWarnings.map(reason => ({ reason })),
    ],
    weekTag,
    eligibilityImport,
  };
}

// Reconciliation, path 1: the unmatched team number was actually a typo (or
// the team was set up under a slightly different number) -- route its
// already-imported roster to a real, existing team instead. Only touches
// the roster linkage; players/ratings were already saved by the original
// bulkImportPlayers call regardless of team match.
export async function reconcileUnmatchedTeamToExisting(teamId, playerNums) {
  if (!playerNums || playerNums.length === 0) return true;
  const rows = playerNums.map(num => ({ team_id: teamId, player_num: num }));
  const { error } = await supabase.from("rosters").upsert(rows, { onConflict: "team_id,player_num" });
  return !error;
}

// Reconciliation, path 2: the team genuinely doesn't exist yet -- create it
// under the given division (using the report's own parsed name, if it had
// one) and route the already-imported roster straight to it.
export async function reconcileUnmatchedTeamAsNew(divisionId, teamNum, teamName, playerNums) {
  const { data: team, error } = await supabase.from("teams")
    .insert({ division_id: divisionId, team_num: teamNum, name: teamName || `Team ${teamNum}`, is_bye: false })
    .select().single();
  if (error || !team) return false;
  if (playerNums && playerNums.length > 0) {
    const rows = playerNums.map(num => ({ team_id: team.id, player_num: num }));
    await supabase.from("rosters").upsert(rows, { onConflict: "team_id,player_num" });
  }
  return true;
}

// ─── Match history (archive) ────────────────────────────────────────────────
// Pure transformation used by archiveMatch. Keeping this separate makes the
// highest-risk completion rules testable without writing anything to Supabase.
export function buildCompletedMatchRow(state, divisionId) {
  const isMakeup = !!(state.makeup?.confirmedHome && state.makeup?.confirmedAway);
  const completedCount = (state.sets ?? []).filter(s => s.complete).length;
  const homeTotal = isMakeup && completedCount === 0 ? null : matchSideTotal(state, "home");
  const awayTotal = isMakeup && completedCount === 0 ? null : matchSideTotal(state, "away");
  const { homePoints, awayPoints } = computeMatchPoints(state);
  return {
    division_id: divisionId ?? null, season_id: state.seasonId ?? null,
    season_label: state.seasonLabel ?? null, week_num: state.weekNum ?? null,
    week_date: state.weekDate ?? null, venue: state.venue ?? null,
    format: state.format ?? "masters", team_home_id: state.teamHome?.id ?? null,
    team_away_id: state.teamAway?.id ?? null, team_home_name: state.teamHome?.name ?? "",
    team_away_name: state.teamAway?.name ?? "", team_home_total: homeTotal,
    team_away_total: awayTotal,
    team_home_points: isMakeup && completedCount === 0 ? null : homePoints,
    team_away_points: isMakeup && completedCount === 0 ? null : awayPoints,
    state, source: "live", is_makeup_pending: isMakeup,
  };
}

export function shouldAdvanceBracketOnArchive({ outcome, priorPending = false, isPending = false } = {}) {
  if (outcome === "created") return !isPending;
  if (outcome === "updated") return priorPending && !isPending;
  return false;
}

export async function archiveMatch(state, divisionId) {
  const row = buildCompletedMatchRow(state, divisionId);
  if (state.resumingMatchId) {
    const { data: prior } = await supabase.from("completed_matches").select("is_makeup_pending")
      .eq("id", state.resumingMatchId).maybeSingle();
    const { data, error } = await supabase.from("completed_matches")
      .update({ ...row, reopened_at: null, reopened_by: null })
      .eq("id", state.resumingMatchId).select().single();
    if (error || !data) return null;
    return { ...data, _archiveOutcome: "updated",
      _shouldAdvanceBracket: shouldAdvanceBracketOnArchive({
        outcome: "updated", priorPending: !!prior?.is_makeup_pending, isPending: data.is_makeup_pending,
      }) };
  }
  const { data, error } = await supabase.from("completed_matches").insert(row).select().single();
  if (!error && data) return { ...data, _archiveOutcome: "created",
    _shouldAdvanceBracket: shouldAdvanceBracketOnArchive({ outcome: "created", isPending: data.is_makeup_pending }) };
  if (error?.code === "23505" && state.schedulePairingId) {
    const { data: existing } = await supabase.from("completed_matches").select("*").eq("source", "live")
      .filter("state->>schedulePairingId", "eq", String(state.schedulePairingId)).maybeSingle();
    if (existing) return { ...existing, _archiveOutcome: "existing",
      _shouldAdvanceBracket: shouldAdvanceBracketOnArchive({ outcome: "existing" }) };
  }
  return null;
}


export async function completeLiveMatchArchive(state, divisionId, winnerTeamId = null) {
  if (!state?.schedulePairingId) return null;
  const row = buildCompletedMatchRow(state, divisionId);
  const { data, error } = await supabase.rpc("complete_live_match_archive", {
    p_archive_row: row,
    p_resuming_match_id: state.resumingMatchId ?? null,
    p_schedule_pairing_id: state.schedulePairingId,
    p_winner_team_id: winnerTeamId ?? null,
  });
  if (error || !data?.archive) return null;
  return { ...data.archive, _archiveOutcome: data.outcome, _shouldAdvanceBracket: !!data.should_advance_bracket };
}

// Sets won per side -- the simplest, format-agnostic "who won the match" total.
// (Full point-value scoring with margin/add-on/win-bonus/rating-bonus lives in
// the scoresheet view itself, computed from the same state at render time.)
// ─── Forfeit points ─────────────────────────────────────────────────────────
// Same lookup used live in LiveEntryApp.jsx -- kept here too since the
// deadline-passed forfeit flow runs from the admin side, not live scoring.
export const FORFEIT_POINTS = {
  masters:  { regular: 100, playoff: 200 },
  advanced: { regular: 150, playoff: 250 },
  open:     { regular: 125, playoff: (rating) => 100 + (rating ?? 0) },
};
export function isPlayoffMatch(matchLike) {
  if (!matchLike.playoffsStartDate || !matchLike.weekDate) return false;
  return new Date(matchLike.weekDate) >= new Date(matchLike.playoffsStartDate);
}
export function computeForfeitPoints(matchLike, receivingPlayerRating) {
  const format = (matchLike.format || "masters").toLowerCase();
  const tier = FORFEIT_POINTS[format] ?? FORFEIT_POINTS.masters;
  const val = isPlayoffMatch(matchLike) ? tier.playoff : tier.regular;
  return typeof val === "function" ? val(receivingPlayerRating) : val;
}

// Converts every still-empty table on a deadline-passed makeup-pending match
// into a forfeit: the short team's named player gets 0, the other team's
// named player gets the forfeit-point value for this match's format/tier.
// Already-completed tables (played for real, or already forfeited earlier)
// are left untouched. Once every table has a result, is_makeup_pending clears
// and the match is a normal final record from here on.
export function buildFullMatchForfeitSets(match, forfeitingSide, forfeitingPlayers, receivingPlayers) {
  const receivingSide = forfeitingSide === "home" ? "away" : "home";
  return Array.from({ length: 5 }, (_, i) => {
    const forfeitingPlayer = forfeitingPlayers[i];
    const receivingPlayer = receivingPlayers[i];
    const points = computeForfeitPoints(match, receivingPlayer.rating);
    return {
      setNum: i + 1,
      playerHome: forfeitingSide === "home" ? forfeitingPlayer : receivingPlayer,
      playerAway: forfeitingSide === "away" ? forfeitingPlayer : receivingPlayer,
      racks: [],
      complete: true,
      winnerSlot: receivingSide,
      forfeited: true,
      forfeitedBy: forfeitingSide,
      forfeitPoints: points,
    };
  });
}

export async function applyForfeitToRemainingTables(matchRow, assignments) {
  const shortTeam = matchRow.state?.makeup?.shortTeam;
  if (!shortTeam) return false;
  const receivingSide = shortTeam === "home" ? "away" : "home";
  const bySetNum = Object.fromEntries(assignments.map(a => [a.setNum, a]));
  const matchLike = { format: matchRow.state?.format, weekDate: matchRow.week_date, playoffsStartDate: matchRow.state?.playoffsStartDate };
  const newSets = (matchRow.state?.sets ?? []).map(s => {
    if (s.complete) return s;
    const a = bySetNum[s.setNum];
    if (!a) return s;
    const points = computeForfeitPoints(matchLike, a.receivingPlayer.rating);
    const forfeiting = { num: a.forfeitingPlayer.num, name: a.forfeitingPlayer.name, nickname: a.forfeitingPlayer.nickname, rating: a.forfeitingPlayer.rating };
    const receiving = { num: a.receivingPlayer.num, name: a.receivingPlayer.name, nickname: a.receivingPlayer.nickname, rating: a.receivingPlayer.rating };
    return {
      ...s,
      playerHome: shortTeam === "home" ? forfeiting : receiving,
      playerAway: shortTeam === "away" ? forfeiting : receiving,
      racks: [], complete: true, winnerSlot: receivingSide,
      forfeited: true, forfeitedBy: shortTeam, forfeitPoints: points,
    };
  });
  const newState = { ...matchRow.state, sets: newSets };
  const homeTotal = newSets.filter(s => s.winnerSlot === "home").length;
  const awayTotal = newSets.filter(s => s.winnerSlot === "away").length;
  // The archived row is no longer pending once every remaining table has
  // been converted to an individual forfeit. Keep the makeup metadata for
  // the audit trail, but calculate the finalized result under Section 6.4.
  const { homePoints, awayPoints } = computeMatchPoints(newState, { makeupPending: false });
  const { error } = await supabase.from("completed_matches").update({
    state: newState, team_home_total: homeTotal, team_away_total: awayTotal,
    team_home_points: homePoints, team_away_points: awayPoints, is_makeup_pending: false,
  }).eq("id", matchRow.id);
  if (!error && matchRow.state?.schedulePairingId && homeTotal !== awayTotal) {
    const winnerId = homeTotal > awayTotal ? matchRow.team_home_id : matchRow.team_away_id;
    await advancePlayoffBracket(matchRow.state.schedulePairingId, winnerId);
  }
  return !error;
}

function matchSideTotal(state, side) {
  return (state.sets ?? []).filter(s => s.winnerSlot === side).length;
}

function isUnratedRatingDb(rating) { return rating != null && rating <= 2; }

// Real accumulated scoring points per side -- same margin/add-on/win-bonus
// formula the scoresheet displays, computed here so it can be stored on the
// match row and summed into standings, putting live-scored matches on the
// same points basis as an imported week's "Total Points" column.
const TEAM_RATING_LIMIT = 325;
function ratingForTeamTotal(rating, format) {
  if (isUnratedRatingDb(rating)) return format === "open" ? 45 : 50;
  return rating ?? 0;
}
function teamRatingBonusPenalty(state, side, makeupPending) {
  const format = (state.format || "masters").toLowerCase();
  if (format === "masters") return 0;

  // Rule 6.5: when the entire team match is forfeited, the forfeiting team
  // receives exactly zero points. Do not apply its 325-limit penalty.
  // Individual set forfeits (Rule 6.4), including a lone shooter's remaining
  // sets, do not carry this match-level override.
  if (state.fullMatchForfeit?.forfeitingSide === side) return 0;
  const total = (state.sets ?? []).filter(s => s.complete).reduce((sum, s) => {
    const player = side === "home" ? s.playerHome : s.playerAway;
    return player ? sum + ratingForTeamTotal(player.rating, format) : sum;
  }, 0);
  const diff = TEAM_RATING_LIMIT - total;
  const sets = state.sets ?? [];

  // Rule 6.9: while a makeup is pending, neither a rating bonus nor penalty
  // is calculated. The completed makeup is recalculated after the match resumes.
  if (makeupPending) return 0;

  // Rule 6.10: a match finalized with a set left unplayed removes both teams'
  // right to a positive rating bonus. The over-limit penalty remains.
  if (diff >= 0 && sets.some(s => !s.complete)) return 0;

  // Rule 6.4: both put-up players' ratings remain in the team totals, but a
  // team that forfeited an individual set cannot receive a positive bonus.
  // Its over-limit penalty, if any, is still calculated.
  const forfeitedBySide = sets.some(s => s.complete && s.forfeited && s.forfeitedBy === side);
  if (diff >= 0 && forfeitedBySide) return 0;

  return diff >= 0 ? diff : -(Math.abs(diff) * 5);
}

export function computeMatchPoints(state, { makeupPending = !!(state.makeup?.confirmedHome && state.makeup?.confirmedAway) } = {}) {
  const format = (state.format || "masters").toLowerCase();
  const isMasters = format === "masters";
  const fixedTarget = format === "open" ? 45 : 50;
  let homePoints = 0, awayPoints = 0;
  for (const s of state.sets ?? []) {
    if (!s.complete) continue;
    if (s.forfeited) {
      if (s.forfeitedBy === "home") awayPoints += s.forfeitPoints ?? 0;
      else if (s.forfeitedBy === "away") homePoints += s.forfeitPoints ?? 0;
      continue;
    }
    const home = s.playerHome, away = s.playerAway;
    if (!home || !away) continue;
    const eitherUnrated = isUnratedRatingDb(home.rating) || isUnratedRatingDb(away.rating);
    const targetHome = eitherUnrated ? fixedTarget : home.rating;
    const targetAway = eitherUnrated ? fixedTarget : away.rating;
    const runHome = (s.racks ?? []).reduce((t, r) => t + (r.home ?? 0), 0);
    const runAway = (s.racks ?? []).reduce((t, r) => t + (r.away ?? 0), 0);
    if (s.winnerSlot === "home") {
      const margin = Math.max(0, (targetAway ?? 0) - runAway);
      const addOn = format === "open" ? 0 : margin * 3;
      homePoints += isMasters ? (addOn + 100) : (runHome + addOn + 100);
      awayPoints += isMasters ? 0 : runAway;
    } else if (s.winnerSlot === "away") {
      const margin = Math.max(0, (targetHome ?? 0) - runHome);
      const addOn = format === "open" ? 0 : margin * 3;
      awayPoints += isMasters ? (addOn + 100) : (runAway + addOn + 100);
      homePoints += isMasters ? 0 : runHome;
    }
  }
  if (!isMasters) {
    homePoints += teamRatingBonusPenalty(state, "home", makeupPending);
    awayPoints += teamRatingBonusPenalty(state, "away", makeupPending);
  }
  return { homePoints, awayPoints };
}

export async function listCompletedMatches(divisionId) {
  const { data } = await supabase
    .from("completed_matches")
    .select("*")
    .eq("division_id", divisionId)
    .order("confirmed_at", { ascending: false });
  return data ?? [];
}

// One team's own slice of its division's schedule + completed matches --
// powers the Leagues dashboard's Next Match / Upcoming / Previous cards.
// "Previous" comes from real completed_matches rather than inferring from
// the schedule by date, so a makeup played on a different night than
// originally scheduled still shows up correctly.
export async function getTeamScheduleOverview(teamId) {
  const { data: teamRow } = await supabase.from("teams").select("id,name,venue,division_id").eq("id", teamId).maybeSingle();
  if (!teamRow) return null;
  const teams = await listTeams(teamRow.division_id);
  const [schedule, completed] = await Promise.all([
    listSchedule(teamRow.division_id, teams),
    listCompletedMatches(teamRow.division_id),
  ]);
  const myCompleted = completed.filter(m => m.team_home_id === teamId || m.team_away_id === teamId);
  const myWeeks = schedule
    .map(w => ({ ...w, pairings: w.pairings.filter(p => p.homeTeamId === teamId || p.awayTeamId === teamId) }))
    .filter(w => w.pairings.length > 0);
  return { team: teamRow, teams, myWeeks, myCompleted };
}

export async function listPlayerMatchHistory(playerNum, divisionIds = []) {
  const ids = [...new Set((divisionIds ?? []).filter(Boolean))];
  if (!playerNum || ids.length === 0) return [];
  const results = await Promise.all(ids.map(id => listCompletedMatches(id)));
  return results.flat().map(match => {
    const sets = (match.state?.sets ?? []).filter(s => s?.complete && (s.playerHome?.num === playerNum || s.playerAway?.num === playerNum));
    if (sets.length === 0) return null;
    const playerSide = sets[0].playerHome?.num === playerNum ? "home" : "away";
    return { ...match, playerSide, playerSets: sets, playerSetsWon: sets.filter(s => s.winnerSlot === playerSide).length, playerSetsLost: sets.filter(s => s.winnerSlot && s.winnerSlot !== playerSide).length, opponentTeamName: playerSide === "home" ? match.team_away_name : match.team_home_name };
  }).filter(Boolean).sort((a,b) => new Date(b.confirmed_at || b.created_at || 0) - new Date(a.confirmed_at || a.created_at || 0));
}
export async function getCompletedMatch(id) {
  const { data } = await supabase.from("completed_matches").select("*").eq("id", id).maybeSingle();
  return data;
}

// ─── Lineup planner (captain-only scheduling, team-scoped visibility) ─────
// Purely a communication/planning tool -- who's expected to shoot which
// week -- entirely optional and never required. Does NOT gate live-entry
// draft or roster eligibility in any way; a week with no plan on file
// behaves exactly as it always has. Visibility (via RLS's is_on_team()) is
// scoped to that team (captain, its own players, and managers), never
// leaguewide. See section 43 migration.

// Free-text schedule dates are M/D/YYYY (same convention as everywhere else
// in this app) -- used only for chronological sort, matching the same
// parse-then-sort pattern already used on the dashboards.
function parseSlashDate(str) {
  if (!str) return null;
  const parts = str.split("/").map(Number);
  if (parts.length < 3 || parts.some(n => Number.isNaN(n))) return null;
  const [m, d, y] = parts;
  return new Date(y, m - 1, d);
}

// One row per (team, schedule week) the captain has planned, each with its
// list of planned players (name/nickname/rating included for display) and
// optional note -- sorted chronologically by the real schedule week's date.
export async function listTeamLineupPlans(teamId) {
  const { data } = await supabase
    .from("lineup_plans")
    .select("id, schedule_week_id, note, updated_at, schedule_weeks(week_num, date), lineup_plan_players(player_num, players(name, nickname))")
    .eq("team_id", teamId);
  const plans = (data ?? []).map(p => ({
    id: p.id,
    scheduleWeekId: p.schedule_week_id,
    weekNum: p.schedule_weeks?.week_num ?? null,
    weekDate: p.schedule_weeks?.date ?? "",
    note: p.note ?? "",
    updatedAt: p.updated_at,
    players: (p.lineup_plan_players ?? []).map(pp => ({
      num: pp.player_num, name: pp.players?.name ?? "", nickname: pp.players?.nickname ?? "",
    })),
  }));
  return plans.sort((a, b) => (parseSlashDate(a.weekDate) ?? 0) - (parseSlashDate(b.weekDate) ?? 0));
}

// Creates or replaces the plan for one (team, schedule week) -- the full
// player list is always replaced wholesale (delete-then-insert, same
// pattern moveRosterPlayer already uses) rather than diffed, since the
// captain UI is a simple checkbox list + save, not incremental edits.
// Saving with an empty player list and no note is equivalent to having no
// plan at all for that week, so it's cleaned up rather than left as an
// empty row.
export async function upsertLineupPlan(teamId, scheduleWeekId, note, playerNums, profileId) {
  const trimmedNote = (note ?? "").trim();
  if (playerNums.length === 0 && !trimmedNote) {
    const { data: existing } = await supabase.from("lineup_plans").select("id")
      .eq("team_id", teamId).eq("schedule_week_id", scheduleWeekId).maybeSingle();
    if (existing) await supabase.from("lineup_plans").delete().eq("id", existing.id);
    return true;
  }
  const { data: plan, error: planErr } = await supabase.from("lineup_plans")
    .upsert({ team_id: teamId, schedule_week_id: scheduleWeekId, note: trimmedNote || null, created_by: profileId, updated_at: new Date().toISOString() },
      { onConflict: "team_id,schedule_week_id" })
    .select().single();
  if (planErr || !plan) return false;
  await supabase.from("lineup_plan_players").delete().eq("lineup_plan_id", plan.id);
  if (playerNums.length > 0) {
    const rows = playerNums.map(num => ({ lineup_plan_id: plan.id, team_id: teamId, player_num: num }));
    const { error: playersErr } = await supabase.from("lineup_plan_players").insert(rows);
    if (playersErr) return false;
  }
  return true;
}

// Clears an entire week's plan (captain deciding not to plan that week
// after all) -- lineup_plan_players cascades with it.
export async function deleteLineupPlan(planId) {
  const { error } = await supabase.from("lineup_plans").delete().eq("id", planId);
  return !error;
}

// Every unavailability row on file for a team (any week, any player) --
// the captain's Lineup Planner filters this down to the week it's showing;
// a player's own "My Availability" view filters it down to just their own
// player_num. See section 44.
export async function listTeamUnavailability(teamId) {
  const { data } = await supabase
    .from("lineup_unavailability")
    .select("id, schedule_week_id, player_num, reason, players(name, nickname)")
    .eq("team_id", teamId);
  return (data ?? []).map(u => ({
    id: u.id, scheduleWeekId: u.schedule_week_id, playerNum: u.player_num,
    playerName: u.players?.name ?? "", playerNickname: u.players?.nickname ?? "",
    reason: u.reason ?? "",
  }));
}

// Self-service: a player marking themselves unavailable for one of their
// team's weeks (or a captain/manager logging it on their behalf). Upserts
// on (schedule_week_id, player_num) -- re-marking the same week just
// updates the reason rather than creating a duplicate.
export async function setUnavailability(teamId, scheduleWeekId, playerNum, reason, profileId) {
  const { error } = await supabase.from("lineup_unavailability")
    .upsert({ team_id: teamId, schedule_week_id: scheduleWeekId, player_num: playerNum, reason: (reason ?? "").trim() || null, created_by: profileId, updated_at: new Date().toISOString() },
      { onConflict: "schedule_week_id,player_num" });
  return !error;
}

// Clears a previously-marked unavailability (the player is available again
// after all, or the captain/manager is correcting an entry).
export async function clearUnavailability(teamId, scheduleWeekId, playerNum) {
  const { error } = await supabase.from("lineup_unavailability")
    .delete().eq("team_id", teamId).eq("schedule_week_id", scheduleWeekId).eq("player_num", playerNum);
  return !error;
}

export async function saveManualMatch(row) {
  const { data, error } = await supabase.from("completed_matches").insert({ ...row, source: "manual" }).select().single();
  return error ? null : data;
}

export async function deleteCompletedMatch(id) {
  const { error } = await supabase.from("completed_matches").delete().eq("id", id);
  return !error;
}

// ─── Reopening a confirmed match for correction ────────────────────────────
// Single gated entry point (security-definer RPC) -- manager any time,
// captain only same-day. See section 29 migration for the exact rule.
export async function reopenMatchForEditing(matchId) {
  const { data, error } = await supabase.rpc("reopen_match_for_editing", { p_match_id: matchId });
  if (error) return { ok: false, reason: "ERROR" };
  const row = data?.[0];
  return row ?? { ok: false, reason: "ERROR" };
}

// Recomputes match-level totals from a full state (with the corrected set
// already merged in) -- shared by both the captain (propose/confirm) and
// manager (apply-direct) paths below so a one-set edit always rolls up the
// same way archiveMatch's first pass does, format-specific scoring included.
function recomputeMatchTotals(state) {
  const sets = state.sets ?? [];
  const homeTotal = sets.filter(s => s.winnerSlot === "home").length;
  const awayTotal = sets.filter(s => s.winnerSlot === "away").length;
  const { homePoints, awayPoints } = computeMatchPoints(state);
  return { homeTotal, awayTotal, homePoints, awayPoints };
}

// Captain path, step 1: propose a corrected version of ONE set (pre-filled
// with what was actually tracked, edited by the captain) -- NOT applied yet.
// Sits as pending_correction until the OTHER team's captain reviews it, so
// the fix carries the same two-sides-agree guarantee the original score
// did, without re-scoring the 4 sets that weren't wrong.
export async function proposeSetCorrection(matchId, updatedSet, proposedByProfileId, proposedByTeam) {
  const { error } = await supabase.from("completed_matches").update({
    pending_correction: {
      setNum: updatedSet.setNum, updatedSet, proposedBy: proposedByProfileId,
      proposedByTeam, proposedAt: new Date().toISOString(),
    },
  }).eq("id", matchId);
  return !error;
}

// Captain path, step 2: the OTHER captain accepts or rejects the pending
// proposal. Accepting merges the corrected set into state.sets, recomputes
// match totals from the full set list, and logs a before/after entry.
// Rejecting just clears the proposal -- nothing about the match changes.
export async function respondToSetCorrection(matchId, accept) {
  const { data: prior } = await supabase.from("completed_matches")
    .select("state,team_home_total,team_away_total,team_home_points,team_away_points,correction_history,pending_correction")
    .eq("id", matchId).maybeSingle();
  if (!prior || !prior.pending_correction) return false;

  if (!accept) {
    const { error } = await supabase.from("completed_matches")
      .update({ pending_correction: null, reopened_at: null, reopened_by: null }).eq("id", matchId);
    return !error;
  }

  const { setNum, updatedSet, proposedBy } = prior.pending_correction;
  const sets = (prior.state?.sets ?? []).map(s => s.setNum === setNum ? updatedSet : s);
  const mergedState = { ...prior.state, sets };
  const totals = recomputeMatchTotals(mergedState);
  const entry = {
    at: new Date().toISOString(), by: proposedBy, reason: `Set ${setNum} corrected`,
    before: { homeTotal: prior.team_home_total, awayTotal: prior.team_away_total, homePoints: prior.team_home_points, awayPoints: prior.team_away_points },
    after: { homeTotal: totals.homeTotal, awayTotal: totals.awayTotal, homePoints: totals.homePoints, awayPoints: totals.awayPoints },
  };
  const { error } = await supabase.from("completed_matches").update({
    state: mergedState,
    team_home_total: totals.homeTotal, team_away_total: totals.awayTotal,
    team_home_points: totals.homePoints, team_away_points: totals.awayPoints,
    correction_history: [...(prior.correction_history ?? []), entry],
    pending_correction: null, reopened_at: null, reopened_by: null,
  }).eq("id", matchId);
  return !error;
}

// Manager path: apply a corrected set immediately, no proposal/confirm step
// -- re-coordinating both captains days later isn't realistic, so the
// manager's authority stands in for it. Same recompute + audit log as above.
export async function applySetCorrectionDirect(matchId, updatedSet, reason) {
  const { data: prior } = await supabase.from("completed_matches")
    .select("state,team_home_total,team_away_total,team_home_points,team_away_points,correction_history,reopened_by")
    .eq("id", matchId).maybeSingle();
  if (!prior) return false;
  const sets = (prior.state?.sets ?? []).map(s => s.setNum === updatedSet.setNum ? updatedSet : s);
  const mergedState = { ...prior.state, sets };
  const totals = recomputeMatchTotals(mergedState);
  const entry = {
    at: new Date().toISOString(), by: prior.reopened_by ?? null, reason: reason || `Set ${updatedSet.setNum} corrected`,
    before: { homeTotal: prior.team_home_total, awayTotal: prior.team_away_total, homePoints: prior.team_home_points, awayPoints: prior.team_away_points },
    after: { homeTotal: totals.homeTotal, awayTotal: totals.awayTotal, homePoints: totals.homePoints, awayPoints: totals.awayPoints },
  };
  const { error } = await supabase.from("completed_matches").update({
    state: mergedState,
    team_home_total: totals.homeTotal, team_away_total: totals.awayTotal,
    team_home_points: totals.homePoints, team_away_points: totals.awayPoints,
    correction_history: [...(prior.correction_history ?? []), entry],
    pending_correction: null, reopened_at: null, reopened_by: null,
  }).eq("id", matchId);
  return !error;
}

// Lets a captain back out of a reopen without proposing anything (e.g. they
// meant a different set, or realized the number was actually right).
export async function cancelReopen(matchId) {
  const { error } = await supabase.from("completed_matches")
    .update({ reopened_at: null, reopened_by: null, pending_correction: null }).eq("id", matchId);
  return !error;
}

// ─── Standings & MVP (pure client-side aggregation over archived matches) ──
// Data volume for a weekly league is small (tens of matches per season), so
// this is computed in JS from already-fetched rows rather than a SQL view --
// simpler to read, and just as fast at this scale.
// ─── Standings & MVP (pure client-side aggregation over archived matches) ──
// Data volume for a weekly league is small (tens of matches per season), so
// this is computed in JS from already-fetched rows rather than a SQL view --
// simpler to read, and just as fast at this scale.
//
// Ranks by accumulated points (totalPoints), matching the real IBA Division
// Standings report -- not by win/loss record, which the real report doesn't
// even track. Wins/losses/sets are still tracked as secondary info.
export function computeStandings(matches, adjustments = []) {
  const byTeam = {}; // key -> { teamId, name, wins, losses, setsFor, setsAgainst, totalPoints, setsPlayed }
  const bump = (id, name) => { if (!byTeam[id]) byTeam[id] = { teamId: id, name, wins: 0, losses: 0, setsFor: 0, setsAgainst: 0, totalPoints: 0, setsPlayed: 0 }; };
  for (const m of matches) {
    if (!m.team_home_id || !m.team_away_id) continue;
    bump(m.team_home_id, m.team_home_name);
    bump(m.team_away_id, m.team_away_name);
    if (m.is_makeup_pending) continue; // not finished yet (even if some tables were played) -- doesn't count toward wins/losses/sets until the makeup is completed
    const h = byTeam[m.team_home_id], a = byTeam[m.team_away_id];
    h.setsFor += m.team_home_total ?? 0; h.setsAgainst += m.team_away_total ?? 0;
    a.setsFor += m.team_away_total ?? 0; a.setsAgainst += m.team_home_total ?? 0;
    h.totalPoints += m.team_home_points ?? 0; a.totalPoints += m.team_away_points ?? 0;
    const setsThisMatch = (m.team_home_total ?? 0) + (m.team_away_total ?? 0);
    h.setsPlayed += setsThisMatch; a.setsPlayed += setsThisMatch;
    if (m.team_home_total > m.team_away_total) { h.wins++; a.losses++; }
    else if (m.team_away_total > m.team_home_total) { a.wins++; h.losses++; }
  }
  // Imported weeks (real IBA report snapshots, one per team per week -- see
  // standings_adjustments_current) add their points/sets on top of anything
  // computed from real archived matches, same additive model as before.
  // Keyed by team_id when the imported team name matched a real team, else
  // by name so it still shows up rather than silently vanishing.
  for (const adj of adjustments) {
    const key = adj.team_id ?? `manual:${adj.team_name}`;
    bump(key, adj.team_name);
    byTeam[key].wins += adj.wins ?? 0;
    byTeam[key].losses += adj.losses ?? 0;
    byTeam[key].setsFor += adj.sets_for ?? 0;
    byTeam[key].setsAgainst += adj.sets_against ?? 0;
    byTeam[key].totalPoints += adj.total_points ?? 0;
    byTeam[key].setsPlayed += adj.sets_played ?? 0;
  }
  return Object.values(byTeam)
    .map(t => ({ ...t, pointsPerSet: t.setsPlayed ? Math.round((t.totalPoints / t.setsPlayed) * 10) / 10 : 0 }))
    .sort((x, y) => y.totalPoints - x.totalPoints);
}

// MVP ranking = points scored + 200 per set win (0 for a forfeit win) - 200
// per set loss -- verified exactly against real IBA MVP Standings report
// data. Real matches compute this themselves (forfeit status is known here);
// imported weeks use the report's own pre-computed ranking total instead of
// guessing, since an import doesn't reveal which of a player's wins were
// forfeits (which would change the bonus).
// Section 5.6 audit: IBA's imported MVP ranking and position remain
// authoritative. Infer the number of 125-point forfeit wins from the report
// totals, then independently validate the published ranking without rewriting it.
export function validateMvpImportRow(row = {}) {
  const pointsScored = Number(row.total_points ?? row.pointsScored);
  const wins = Number(row.wins);
  const losses = Number(row.losses);
  const publishedRankingPoints = Number(row.mvp_ranking_points ?? row.mvpRankingPoints);
  const inferredForfeitWins = (pointsScored + 200 * wins - 200 * losses - publishedRankingPoints) / 200;
  let issue = null;
  if (![pointsScored, wins, losses, publishedRankingPoints].every(Number.isSafeInteger) ||
      pointsScored < 0 || wins < 0 || losses < 0) {
    issue = "Missing or invalid whole-number MVP totals.";
  } else if (!Number.isSafeInteger(inferredForfeitWins) || inferredForfeitWins < 0 ||
      inferredForfeitWins > wins || pointsScored < 125 * inferredForfeitWins) {
    issue = "Published ranking does not reconcile with the Section 5.6 formula and 125-point forfeit credits.";
  }
  return {
    valid: !issue,
    issue,
    inferredForfeitWins: issue ? null : inferredForfeitWins,
    calculatedRankingPoints: issue ? null : pointsScored + 200 * (wins - inferredForfeitWins) - 200 * losses,
    publishedRankingPoints: Number.isFinite(publishedRankingPoints) ? publishedRankingPoints : null,
  };
}

export function validateMvpImportRows(rows = []) {
  const results = (rows ?? []).map(row => ({
    playerNum: row.player_num ?? row.playerNum ?? null,
    playerName: row.player_name ?? row.playerName ?? "Unknown player",
    position: row.position ?? null,
    ...validateMvpImportRow(row),
  }));
  return {
    total: results.length,
    validCount: results.filter(row => row.valid).length,
    invalidRows: results.filter(row => !row.valid),
    inferredForfeitWins: results.reduce((sum, row) => sum + (row.inferredForfeitWins ?? 0), 0),
    rows: results,
  };
}

export function computeMvp(matches, adjustments = []) {
  const byPlayer = {}; // key -> { num, name, sets, wins, losses, forfeitWins, pointsScored, mvpRanking }
  const bump = (num, name) => { if (!byPlayer[num]) byPlayer[num] = { num, name, sets: 0, wins: 0, losses: 0, forfeitWins: 0, pointsScored: 0, mvpRanking: 0 }; };
  for (const m of matches) {
    const format = (m.state?.format || m.format || "masters").toLowerCase();
    const isMasters = format === "masters";
    const fixedTarget = format === "open" ? 45 : 50;
    for (const s of m.state?.sets ?? []) {
      if (!s.complete) continue;
      const home = s.playerHome, away = s.playerAway;
      if (!home || !away) continue;
      bump(home.num, home.name); bump(away.num, away.name);
      byPlayer[home.num].sets++; byPlayer[away.num].sets++;

      if (s.forfeited) {
        const winner = s.forfeitedBy === "home" ? away : home;
        const loser = s.forfeitedBy === "home" ? home : away;
        byPlayer[winner.num].wins++; byPlayer[winner.num].forfeitWins++;
        // Rule 5.6 sets the MVP credit for a forfeit win at 125 points,
        // independent of the format-specific team-match forfeit score.
        byPlayer[winner.num].pointsScored += 125;
        byPlayer[winner.num].mvpRanking += 125; // no additional +200 win bonus
        byPlayer[loser.num].losses++;
        byPlayer[loser.num].mvpRanking -= 200;
        continue;
      }

      const runHome = (s.racks ?? []).reduce((t, r) => t + (r.home ?? 0), 0);
      const runAway = (s.racks ?? []).reduce((t, r) => t + (r.away ?? 0), 0);
      const eitherUnrated = isUnratedRatingDb(home.rating) || isUnratedRatingDb(away.rating);
      const targetHome = eitherUnrated ? fixedTarget : home.rating;
      const targetAway = eitherUnrated ? fixedTarget : away.rating;

      if (s.winnerSlot === "home") {
        const margin = Math.max(0, (targetAway ?? 0) - runAway);
        const marginPoints = format === "open" ? 0 : margin * 3;
        const homePoints = isMasters ? (marginPoints + 100) : (runHome + marginPoints + 100);
        byPlayer[home.num].pointsScored += homePoints;
        byPlayer[away.num].pointsScored += isMasters ? 0 : runAway;
        byPlayer[home.num].wins++; byPlayer[away.num].losses++;
        byPlayer[home.num].mvpRanking += homePoints + 200;
        byPlayer[away.num].mvpRanking += (isMasters ? 0 : runAway) - 200;
      } else if (s.winnerSlot === "away") {
        const margin = Math.max(0, (targetHome ?? 0) - runHome);
        const marginPoints = format === "open" ? 0 : margin * 3;
        const awayPoints = isMasters ? (marginPoints + 100) : (runAway + marginPoints + 100);
        byPlayer[away.num].pointsScored += awayPoints;
        byPlayer[home.num].pointsScored += isMasters ? 0 : runHome;
        byPlayer[away.num].wins++; byPlayer[home.num].losses++;
        byPlayer[away.num].mvpRanking += awayPoints + 200;
        byPlayer[home.num].mvpRanking += (isMasters ? 0 : runHome) - 200;
      }
    }
  }
  // Imported weeks: trust the report's own pre-computed ranking total.
  for (const adj of adjustments) {
    const key = adj.player_num ?? `manual:${adj.player_name}`;
    bump(key, adj.player_name);
    byPlayer[key].wins += adj.wins ?? 0;
    byPlayer[key].losses += adj.losses ?? 0;
    byPlayer[key].sets += (adj.wins ?? 0) + (adj.losses ?? 0);
    byPlayer[key].pointsScored += adj.total_points ?? 0;
    byPlayer[key].mvpRanking += adj.mvp_ranking_points ?? 0;
  }
  return Object.values(byPlayer).sort((x, y) => y.mvpRanking - x.mvpRanking);
}

// Official IBA snapshots are the source of truth for published standings.
// These helpers never combine imported cumulative totals with app-entered results.
// App calculations remain separate through computeStandings(matches, []) and computeMvp(matches, []).
export function computeOfficialStandings(adjustments = []) {
  return (adjustments ?? []).map(adj => ({
    teamId: adj.team_id ?? `manual:${adj.team_name}`, name: adj.team_name,
    wins: adj.wins ?? null, losses: adj.losses ?? null,
    setsFor: adj.sets_for ?? null, setsAgainst: adj.sets_against ?? null,
    totalPoints: adj.total_points ?? 0, pointsLastWeek: adj.points_last_wk ?? null,
    setsPlayed: adj.sets_played ?? null, position: adj.position ?? null,
    rank: adj.position ?? null, weekKey: adj.week_key ?? null,
    reportLabel: adj.label ?? null, source: "official_iba",
  })).sort((a,b) => a.position == null ? (b.position == null ? 0 : 1) : b.position == null ? -1 : a.position-b.position);
}
// Validate the imported report before using it for bracket generation.
// The current view selects the latest row per team, so a partial import can
// otherwise leave teams on different report weeks. Fail closed on mixed weeks,
// unmatched teams, or unusable/duplicate published positions.
export function getExpectedOfficialStandingsTeams(
  teams = [],
  replacementResolutions = [],
  scheduleApplications = [],
  reportWeekKey = ""
) {
  const expected = (teams ?? []).filter(team => team && team.is_bye !== true);
  const weekDate = String(reportWeekKey ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekDate)) {
    return { error: "The official standings report date is invalid, so replacement-team status cannot be verified." };
  }
  const appliedResolutionIds = new Set((scheduleApplications ?? [])
    .filter(application => application?.status === "applied")
    .map(application => application.replacement_resolution_id));
  const effectiveDropoutIds = new Set();
  for (const resolution of replacementResolutions ?? []) {
    if (resolution?.status !== "applied" || !appliedResolutionIds.has(resolution.id)) continue;
    const effectiveDate = String(resolution.effective_date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
      return { error: "An applied replacement has an invalid effective date. Correct the replacement record before generating playoff brackets." };
    }
    if (effectiveDate <= weekDate) effectiveDropoutIds.add(resolution.dropout_team_id);
  }
  const activeTeams = expected.filter(team => !effectiveDropoutIds.has(team.id));
  if (!activeTeams.length) {
    return { error: "Could not determine the division's expected real teams for official standings." };
  }
  return { teams: activeTeams };
}

// Validate the imported report before using it for bracket generation.
// The current view selects the latest row per team, so a partial import can
// otherwise leave teams on different report weeks. Validate the complete
// expected real-team set as well as report week, mappings, and positions.
export function prepareOfficialPlayoffSeeds(adjustments = [], hasUnmatchedRows = false, expectedTeams = null) {
  const rows = adjustments ?? [];
  if (!rows.length) return { error: "Import the official IBA standings report before generating playoff brackets." };
  if (hasUnmatchedRows || rows.some(row => !row.team_id)) {
    return { error: "Resolve all unmatched teams in the official IBA standings import before generating playoff brackets." };
  }
  const weekKeys = new Set(rows.map(row => row.week_key).filter(Boolean));
  if (rows.some(row => !row.week_key) || weekKeys.size !== 1) {
    return { error: "The imported standings contain mixed or missing report weeks. Re-import the complete division report before generating playoff brackets." };
  }
  const positions = rows.map(row => row.position);
  if (positions.some(position => !Number.isInteger(position) || position < 1) || new Set(positions).size !== positions.length) {
    return { error: "The official standings report has missing or duplicate positions. Correct the import before generating playoff brackets." };
  }
  if (expectedTeams !== null) {
    const expected = expectedTeams ?? [];
    if (!expected.length) return { error: "Could not determine the division's expected real teams for official standings." };
    const expectedById = new Map(expected.map(team => [team.id, team]));
    const actualIds = rows.map(row => row.team_id);
    const actualIdSet = new Set(actualIds);
    const duplicateTeamIds = actualIds.length !== actualIdSet.size;
    const missing = expected.filter(team => !actualIdSet.has(team.id));
    const unexpected = rows.filter(row => !expectedById.has(row.team_id));
    const teamNumberMismatches = rows.filter(row => {
      const team = expectedById.get(row.team_id);
      return team && String(row.team_num ?? "").trim() !== String(team.team_num ?? "").trim();
    });
    if (duplicateTeamIds || missing.length || unexpected.length || teamNumberMismatches.length) {
      const missingNums = missing.map(team => team.team_num).filter(Boolean);
      const unexpectedNums = unexpected.map(row => row.team_num).filter(Boolean);
      const details = [
        missingNums.length ? `missing team numbers: ${missingNums.join(", ")}` : "",
        unexpectedNums.length ? `unexpected team numbers: ${unexpectedNums.join(", ")}` : "",
        teamNumberMismatches.length ? "team-number mappings do not match the division roster" : "",
        duplicateTeamIds ? "duplicate team rows" : "",
      ].filter(Boolean).join("; ");
      return { error: `The official standings report is incomplete or does not match the division's expected teams (${details}). Import the complete, current division report and resolve any team-number mismatches before generating playoff brackets.` };
    }
    const sortedPositions = [...positions].sort((a, b) => a - b);
    if (sortedPositions.some((position, index) => position !== index + 1)) {
      return { error: "The official standings report has gaps in its published positions. Correct the import before generating playoff brackets." };
    }
  }
  return { standings: computeOfficialStandings(rows) };
}

export function computeOfficialMvp(adjustments = []) {
  return (adjustments ?? []).map(adj => ({
    num: adj.player_num ?? `manual:${adj.player_name}`, name: adj.player_name,
    teamNum: adj.team_num ?? null, wins: adj.wins ?? 0, losses: adj.losses ?? 0,
    sets: (adj.wins ?? 0)+(adj.losses ?? 0), pointsScored: adj.total_points ?? 0,
    mvpRanking: adj.mvp_ranking_points ?? 0, position: adj.position ?? null,
    rank: adj.position ?? null, weekKey: adj.week_key ?? null,
    reportLabel: adj.label ?? null, source: "official_iba",
  })).sort((a,b) => a.position == null ? (b.position == null ? 0 : 1) : b.position == null ? -1 : a.position-b.position);
}

// The MVP current-row view selects each player's latest import independently.
// Never present a division ranking assembled from different IBA report weeks,
// missing positions, or a broken published position sequence.
export function prepareOfficialMvpStandings(adjustments = []) {
  const rows = adjustments ?? [];
  if (!rows.length) return { standings: [] };
  const weekKeys = new Set(rows.map(row => String(row.week_key ?? "").trim()).filter(Boolean));
  if (rows.some(row => !String(row.week_key ?? "").trim()) || weekKeys.size !== 1) {
    return { error: "The imported MVP standings contain mixed or missing report weeks. Re-import the complete division MVP report before relying on these rankings." };
  }
  const positions = rows.map(row => row.position);
  if (positions.some(position => !Number.isInteger(position) || position < 1) ||
      new Set(positions).size !== positions.length) {
    return { error: "The official IBA MVP report has missing or duplicate published positions. Correct the import before relying on these rankings." };
  }
  const sortedPositions = [...positions].sort((a, b) => a - b);
  if (sortedPositions.some((position, index) => position !== index + 1)) {
    return { error: "The official IBA MVP report has gaps in its published positions. Re-import the complete division report before relying on these rankings." };
  }
  return { standings: computeOfficialMvp(rows) };
}

// One player's own slice of computeMvp's scan -- same trusted formula the
// real MVP standings use, just narrowed to a single player_num instead of
// ranking everyone. Scoped to the player's CURRENT team's division (v1
// simplification -- a player's full history across every division they've
// ever played in would need a broader query; noted as a natural next step,
// not built here).
export async function getMyStats(profile) {
  const teamId = getActiveTeamIds(profile)[0] ?? null;
  if (!teamId || !profile?.player_num) return null;
  const { data: teamRow } = await supabase.from("teams").select("division_id").eq("id", teamId).maybeSingle();
  if (!teamRow) return null;
  const [matches, adjustments] = await Promise.all([
    listCompletedMatches(teamRow.division_id),
    listMvpAdjustments(teamRow.division_id),
  ]);
  const ranked = computeMvp(matches, adjustments);
  return ranked.find(p => p.num === profile.player_num)
    ?? { num: profile.player_num, sets: 0, wins: 0, losses: 0, forfeitWins: 0, pointsScored: 0, mvpRanking: 0 };
}

// ─── Standings / MVP seed imports ───────────────────────────────────────────
export async function listStandingsAdjustments(divisionId, { strict = false } = {}) {
  const { data, error } = await supabase.from("standings_adjustments_current").select("*").eq("division_id", divisionId);
  if (error && strict) throw new Error(`Could not load official IBA standings: ${error.message}`);
  return data ?? [];
}

/**
 * Loads all source rows for the manager-only Rule 5.5 audit. Explicit paging
 * avoids Supabase's default row cap truncating a full season's player snapshots.
 */
async function loadAllDivisionRows(table, columns, divisionId) {
  const pageSize = 1000;
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from(table).select(columns)
      .eq("division_id", divisionId).range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

export async function getRule55TieBreakAuditData(divisionId, teams) {
  const [schedule, standingsHistory, counterSnapshots, matches] = await Promise.all([
    listSchedule(divisionId, teams),
    loadAllDivisionRows("standings_adjustments", "team_id, week_key, points_last_wk", divisionId),
    loadAllDivisionRows("iba_player_weekly_counters",
      "team_id, player_num, report_week, schedule_week_date, matches_played, matches_won, imported_at",
      divisionId),
    listCompletedMatches(divisionId),
  ]);
  return { schedule, standingsHistory, counterSnapshots, matches };
}

// Importing a new week always adds a new row per team (division_id, team_name,
// week_key) -- same accumulate-over-time behavior as player_ratings.
// Re-importing the SAME week updates just that week's row, not a duplicate.
// listStandingsAdjustments only ever sees each team's latest week (via the
// standings_adjustments_current view), so history accumulates underneath
// without inflating what standings computation actually uses.
// Matches by team NUMBER (the real report's "Team" column), not name -- far
// more reliable than fuzzy name matching, and it's what the report actually
// gives us.
export async function importStandingsForWeek(divisionId, rows, teams, weekTag) {
  const { data: division } = await supabase.from("divisions").select("season_id").eq("id", divisionId).maybeSingle();
  const seasonId = division?.season_id;
  if (!seasonId) return false;
  const teamByNum = new Map((teams ?? []).map(t => [t.teamNum, t.id]));
  const inserted = rows.map(r => ({
    division_id: divisionId,
    team_id: teamByNum.get(r.teamNum) ?? null,
    team_num: r.teamNum,
    team_name: r.teamName,
    season_id: seasonId,
    points_last_wk: r.pointsLastWk, total_points: r.totalPoints, sets_played: r.setsPlayed,
    position: r.position,
    week_key: weekTag.weekKey, label: weekTag.label,
  }));
  if (inserted.length === 0) return true;
  const { error } = await supabase.from("standings_adjustments").upsert(inserted, { onConflict: "season_id,division_id,team_id,week_key" });
  return !error;
}

export async function listMvpAdjustments(divisionId, { strict = false } = {}) {
  const { data, error } = await supabase.from("mvp_adjustments_current").select("*").eq("division_id", divisionId);
  if (error && strict) throw new Error(`Could not load official IBA MVP standings: ${error.message}`);
  return data ?? [];
}
// Player numbers are now validated against the real registry (players.num)
// rather than left unmatched -- the real MVP report includes a genuine
// player number, no guessing required. Unrecognized numbers still import
// (falls back to the name-keyed "manual:" row) rather than being dropped.
export async function importMvpForWeek(divisionId, rows, weekTag) {
  const { data: division } = await supabase.from("divisions").select("season_id").eq("id", divisionId).maybeSingle();
  const seasonId = division?.season_id;
  if (!seasonId) return false;
  const nums = rows.map(r => r.playerNum).filter(Boolean);
  const { data: knownPlayers } = nums.length ? await supabase.from("players").select("num").in("num", nums) : { data: [] };
  const knownNums = new Set((knownPlayers ?? []).map(p => p.num));
  const inserted = rows.map(r => ({
    division_id: divisionId,
    player_num: knownNums.has(r.playerNum) ? r.playerNum : null,
    player_name: r.playerName,
    team_num: r.teamNum,
    wins: r.wins, losses: r.losses, total_points: r.pointsScored, mvp_ranking_points: r.mvpRankingPoints,
    position: r.position,
    season_id: seasonId, week_key: weekTag.weekKey, label: weekTag.label,
  }));
  if (inserted.length === 0) return true;
  const { error } = await supabase.from("mvp_adjustments").upsert(inserted, { onConflict: "season_id,division_id,player_num,week_key" });
  return !error;
}

// ─── Playoff eligibility (Division Playoffs - Roster and Handicap Report) ──
// Only ever pasted during playoff weeks -- see parsePlayoffEligibility() in
// AdminApp.jsx for the report parser. Same append-a-week-snapshot model as
// ratings/standings/MVP: one row per (division, player, week), upserted so
// re-importing the same week updates it. Player numbers are validated
// against the real players registry the same way the MVP importer does --
// an unmatched number still imports under its player_name, but can't be
// tied back to a specific roster player for live-scoring gating (see
// eligibilityByPlayerNum below).
export const ELIGIBILITY_REASONS = {
  E: "Eligible for playoffs.",
  T: "Ineligible — less than 4 sets played with this team.",
  A: "Ineligible — no membership application on file.",
  S: "Ineligible — too few calculated scores in rating history.",
};

export async function importPlayoffEligibilityForWeek(divisionId, rows, weekTag) {
  const { data: division } = await supabase.from("divisions").select("season_id").eq("id", divisionId).maybeSingle();
  const seasonId = division?.season_id;
  if (!seasonId) return { ok: false, unmatchedCount: 0 };
  const nums = rows.map(r => r.num).filter(Boolean);
  const { data: knownPlayers } = nums.length ? await supabase.from("players").select("num").in("num", nums) : { data: [] };
  const knownNums = new Set((knownPlayers ?? []).map(p => p.num));
  const inserted = rows.map(r => ({
    division_id: divisionId,
    season_id: seasonId,
    player_num: knownNums.has(r.num) ? r.num : null,
    player_name: r.name,
    team_num: r.teamNum,
    elig_code: r.eligCode,
    week_key: weekTag.weekKey, label: weekTag.label,
  }));
  const linkedRows = inserted.filter(row => row.player_num);
  const unmatchedRows = inserted.filter(row => !row.player_num);
  const unmatchedCount = unmatchedRows.length;
  if (linkedRows.length) {
    const { error } = await supabase.from("player_playoff_eligibility").upsert(linkedRows, { onConflict: "season_id,division_id,player_num,week_key" });
    if (error) return { ok: false, unmatchedCount };
  }
  // PostgreSQL unique constraints treat NULL player_num values as distinct,
  // so an upsert cannot de-duplicate unlinked report rows. Replace the
  // unmatched portion of this exact dated snapshot on every re-import.
  const { error: deleteError } = await supabase.from("player_playoff_eligibility")
    .delete().eq("season_id", seasonId).eq("division_id", divisionId)
    .eq("week_key", weekTag.weekKey).is("player_num", null);
  if (deleteError) return { ok: false, unmatchedCount };
  if (unmatchedRows.length) {
    const { error: insertError } = await supabase.from("player_playoff_eligibility").insert(unmatchedRows);
    if (insertError) return { ok: false, unmatchedCount };
  }
  return { ok: true, unmatchedCount };
}

export async function listPlayoffEligibility(divisionId) {
  if (!divisionId) return [];
  // Read the source rows rather than the current-player view: the view omits
  // unmatched (player_num = null) report entries, which must remain visible
  // as Unverified on the manager status page. Consumers use the latest
  // division-wide dated snapshot before trusting any code.
  const { data, error } = await supabase.from("player_playoff_eligibility")
    .select("*").eq("division_id", divisionId).order("week_key", { ascending: false });
  if (error) throw error;
  return data ?? [];
}




// ─── Live match ─────────────────────────────────────────────────────────────
// One row per scheduled pairing (id = schedule_pairings.id) -- lets multiple
// matches be scored concurrently instead of sharing one global slot.
export async function getLiveMatch(pairingId) {
  if (!pairingId) return null;
  const { data } = await supabase.from("live_match").select("state, revision").eq("id", pairingId).maybeSingle();
  if (!data?.state) return null;
  return { ...data.state, _revision: data.revision ?? 0 };
}
// Writes go through a security-definer RPC, not a direct table write -- it's
// the single real enforcement point for "can this person touch this match
// right now" (manager, holds either side's claim, or the row doesn't exist
// yet). See section 33 migration.
export async function setLiveMatch(pairingId, state) {
  if (!pairingId) return { ok: false, conflict: false };
  const expectedRevision = Number.isInteger(state?._revision) ? state._revision : null;
  const { data, error } = await supabase.rpc("write_live_match_state", {
    p_pairing_id: pairingId,
    p_state: state,
    p_expected_revision: expectedRevision,
  });
  return { ok: !error && data === true, conflict: !error && data === false };
}

// Which side (if any) a profile is eligible to score for on this match --
// either a direct account-to-team link, or a roster-number link (covers
// both ways someone ends up connected to a team in this app). Managers are
// eligible for either side (full authority), never blocked by the claim
// system.
export function eligibleSide(match, profile) {
  if (!profile) return null;
  const teamIds = getActiveTeamIds(profile);
  if (teamIds.includes(match.teamHome?.id)) return "home";
  if (teamIds.includes(match.teamAway?.id)) return "away";
  if (profile.player_num) {
    if (match.teamHome?.roster?.some(p => p.num === profile.player_num)) return "home";
    if (match.teamAway?.roster?.some(p => p.num === profile.player_num)) return "away";
  }
  return null;
}

// Claim (or take over) a side -- unconditional, no approval step. Whoever
// taps this most recently owns it; the same person can reclaim it later if
// someone else took over in the meantime. Eligibility (team_id or roster
// number match) is checked server-side in the RPC, not trusted from the
// client -- see section 33 migration.
export async function claimScoringSide(pairingId, side) {
  const { data, error } = await supabase.rpc("claim_scoring_side", { p_pairing_id: pairingId, p_side: side });
  return !error && data === true;
}

// Marks the OTHER side as having no one available to score -- lets the one
// active side's confirmation alone finalize the match instead of waiting on
// a confirmation that's never coming. No validation against the other
// team's roster itself, by design -- but the RPC does require the caller to
// currently hold the opposing side's claim (or be a manager), so a stranger
// can't lock an actively-scored side out this way.
export async function markSideUnavailable(pairingId, side) {
  const { data, error } = await supabase.rpc("mark_side_unavailable", { p_pairing_id: pairingId, p_side: side });
  return !error && data === true;
}

// ─── Practice mode ──────────────────────────────────────────────────────────
// A real league player's latest rating -- used to auto-fill Match mode for a
// picked-from-search opponent, and for the signed-in player's own rating.
export async function getPlayerRating(playerNum) {
  if (!playerNum) return null;
  const { data: activeSeason } = await supabase.from("seasons").select("id").eq("is_active", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!activeSeason?.id) return null;
  const { data } = await supabase.from("player_current_ratings").select("rating").eq("season_id", activeSeason.id).eq("player_num", playerNum).maybeSingle();
  return data?.rating ?? null;
}

// Resolve a Practice participant profile to their app and IBA identity.
export async function getPracticeProfileIdentity(profileId) {
  if (!profileId) return null;
  const { data, error } = await supabase.from("profiles")
    .select("id,player_num,first_name,last_name").eq("id", profileId).maybeSingle();
  if (error || !data) return null;
  return { profileId: data.id, playerNum: data.player_num ?? null, name: [data.first_name, data.last_name].filter(Boolean).join(" ") };
}

// Resolve a saved Practice opponent to their linked app identity, when one exists.
export async function getPracticeOpponentIdentity(opponentId) {
  if (!opponentId) return null;
  const { data: opponent, error } = await supabase.from("practice_opponents")
    .select("linked_profile_id,first_name,last_name,name").eq("id", opponentId).maybeSingle();
  if (error || !opponent) return null;
  if (!opponent.linked_profile_id) return { profileId: null, playerNum: null, name: [opponent.first_name, opponent.last_name].filter(Boolean).join(" ") || opponent.name || "" };
  const { data: linked } = await supabase.from("profiles")
    .select("id,player_num,first_name,last_name").eq("id", opponent.linked_profile_id).maybeSingle();
  return {
    profileId: linked?.id ?? opponent.linked_profile_id,
    playerNum: linked?.player_num ?? null,
    name: [linked?.first_name, linked?.last_name].filter(Boolean).join(" ") || [opponent.first_name, opponent.last_name].filter(Boolean).join(" ") || opponent.name || "",
  };
}

// Previously-typed-in (no-login) opponents, most recently created first --
// so a name doesn't have to be retyped every session.
export async function listMyConnectedAccounts() {
  const { data, error } = await supabase.rpc("list_my_connected_accounts");
  if (error) throw error;
  return data ?? [];
}
export async function getOrCreateConnectedPracticeOpponent(profileId) {
  const { data, error } = await supabase.rpc("get_or_create_connected_practice_opponent", {
    p_profile_id: profileId,
  });
  if (error) throw error;
  return data;
}
export async function listMyPracticeOpponents(profileId) {
  const { data, error } = await supabase.rpc("list_my_practice_opponents_with_names");
  if (error) throw error;
  return (data ?? []).map(opponent => ({
    ...opponent,
    name: opponent.display_name || opponent.name,
  }));
}
// Reuses an existing opponent with the same name (case-insensitive) instead
// of creating a duplicate every time the same person is typed in again.
export async function findOrCreatePracticeOpponent(profileId, firstName, lastName) {
  const trimmedFirstName = (firstName ?? "").trim();
  const trimmedLastName = (lastName ?? "").trim();
  const fullName = [trimmedFirstName, trimmedLastName].filter(Boolean).join(" ");
  if (!trimmedFirstName || !trimmedLastName) return null;
  const { data: existing } = await supabase.from("practice_opponents").select("*")
    .eq("created_by", profileId).ilike("name", fullName).maybeSingle();
  if (existing) return existing;
  const { data, error } = await supabase.from("practice_opponents").insert({ created_by: profileId, name: fullName }).select().single();
  return error ? null : data;
}

export async function updatePracticeOpponentName(opponentId, firstName, lastName) {
  const trimmedFirstName = (firstName ?? "").trim();
  const trimmedLastName = (lastName ?? "").trim();
  if (!opponentId || !trimmedFirstName || !trimmedLastName) return false;
  const { data, error } = await supabase.rpc("update_my_practice_opponent_name", {
    p_opponent_id: opponentId,
    p_first_name: trimmedFirstName,
    p_last_name: trimmedLastName,
  });
  return !error && data === true;
}
export async function removeMyPracticeOpponent(opponentId) {
  if (!opponentId) return { ok: false, reason: "invalid" };
  const { data, error } = await supabase.rpc("remove_my_practice_opponent", {
    p_opponent_id: opponentId,
  });
  if (error) return { ok: false, reason: error.message || "error" };
  const row = data?.[0];
  return row ?? { ok: false, reason: "error" };
}

// Narrow practice-link identity search: full name and username only, never contact details.
export async function searchProfilesByUsername(query) {
  if (!query || query.trim().length < 2) return [];
  const { data, error } = await supabase.rpc("search_profiles_for_practice_link", { p_query: query.trim() });
  return error ? [] : (data ?? []);
}
// Practice opponent identity links require confirmation by the account holder.
// Keep the guest row so historical practice_games retain their opponent_id.
export async function requestPracticeOpponentLink(opponentId, targetProfileId) {
  const { data, error } = await supabase.rpc("request_practice_opponent_link", {
    p_opponent_id: opponentId, p_target_profile_id: targetProfileId,
  });
  if (error) return { ok: false, status: "ERROR" };
  const row = data?.[0];
  return row ? { ok: row.result_status === "PENDING", ...row } : { ok: false, status: "ERROR" };
}
export async function requestAccountConnection(accountCode, hasExistingHistory = false) {
  const { data, error } = await supabase.rpc("request_account_connection", {
    p_account_code: String(accountCode ?? "").trim().toUpperCase(),
    p_has_existing_history: !!hasExistingHistory,
  });
  if (error) return { error: error.message };
  return data?.[0] ?? { error: "The connection request could not be created." };
}
export async function listAccountConnectionTasks() {
  const { data, error } = await supabase.rpc("list_account_connection_tasks");
  if (error) throw error;
  return data ?? [];
}
export async function respondAccountConnection(connectionId, accept) {
  const { data, error } = await supabase.rpc("respond_account_connection", {
    p_connection_id: connectionId, p_accept: !!accept,
  });
  return error ? { error: error.message } : { status: data };
}
export async function respondPracticeHistoryConfirmation(confirmationId, accept) {
  const { data, error } = await supabase.rpc("respond_practice_history_link_confirmation", {
    p_confirmation_id: confirmationId, p_accept: !!accept,
  });
  return error ? { error: error.message } : { status: data };
}
export async function listPracticeOpponentLinkRequests() {
  const { data, error } = await supabase.rpc("list_practice_opponent_link_requests_with_names");
  return error ? [] : (data ?? []);
}
export async function createPracticeOpponentClaimCode(opponentId) {
  const { data, error } = await supabase.rpc("create_practice_opponent_claim_code", {
    p_opponent_id: opponentId,
  });
  return error ? null : data;
}
export async function redeemPracticeOpponentClaimCode(code) {
  const { data, error } = await supabase.rpc("redeem_practice_opponent_claim_code", {
    p_code: code.trim(),
  });
  if (error) return { ok: false, status: error.message || "ERROR" };
  const row = data?.[0];
  return row ? { ok: row.result_status === "PENDING", ...row } : { ok: false, status: "ERROR" };
}

// One Profile redemption entry point for both official IBA player invites and
// manual Practice-opponent claim codes. Each code still uses its existing
// server-side verification and confirmation workflow.
export async function redeemAccountLinkCode(code) {
  const normalized = String(code ?? "").trim();
  if (!normalized) return { error: "Enter a linking code." };

  const leagueResult = await claimInviteCode(normalized);
  if (!leagueResult.error) return { type: "league", ...leagueResult };

  const leagueIdentityError =
    leagueResult.error.includes("already linked to another account") ||
    leagueResult.error.includes("already linked to a different player number") ||
    leagueResult.error.includes("do not match the IBA player record") ||
    leagueResult.error.includes("Add your first and last name in Profile");
  if (leagueIdentityError) return { error: leagueResult.error };

  const practiceResult = await redeemPracticeOpponentClaimCode(normalized);
  if (practiceResult.ok) return { type: "practice", ...practiceResult };

  const status = String(practiceResult.status ?? "");
  const messages = {
    INVALID_CODE: "That linking code wasn't recognized.",
    CODE_USED: "That linking code has already been used or revoked.",
    CODE_EXPIRED: "That linking code has expired.",
    OWN_CODE: "You can't redeem a code you created.",
    PENDING_EXISTS: "There is already a pending identity request for this Practice opponent.",
    OPPONENT_UNAVAILABLE: "That Practice opponent is no longer available to link.",
  };
  return { error: messages[status] || "That linking code wasn't recognized. Check the code and try again." };
}
export async function respondPracticeOpponentLink(requestId, accept) {
  const { data, error } = await supabase.rpc("respond_practice_opponent_link", { p_request_id: requestId, p_accept: accept });
  if (error?.message?.includes("PRACTICE_LINK_FULL_NAME_REQUIRED")) return "FULL_NAME_REQUIRED";
  if (error?.message?.includes("PRACTICE_LINK_CONFIRMATION_REQUIRED")) return "CONFIRMATION_REQUIRED";
  return error ? "ERROR" : data;
}
export async function cancelPracticeOpponentLinkRequest(requestId) {
  const { data, error } = await supabase.rpc("cancel_practice_opponent_link_request", { p_request_id: requestId });
  return !error && data === true;
}

// Practice creates its parent row before shot logging begins. Its UUID is
// shared with shot_events.context_id and survives active-session restoration.
export async function createPracticeGame(row) {
  const { data, error } = await supabase.from("practice_games").insert(row).select().single();
  if (!error) return data;

  // The database's partial unique index permits only one unfinished DNO
  // match per progression. If another tab/player wins the insert race,
  // recover that existing row and let PlayStep adopt its durable UUID.
  if (error.code === "23505" && error.message?.includes("practice_games_one_open_dno_match_per_progression") && row?.dno_progression_id) {
    const { data: existingRows, error: lookupError } = await supabase.from("practice_games")
      .select("*")
      .eq("dno_progression_id", row.dno_progression_id)
      .is("completed_at", null)
      .is("winner", null)
      .order("played_at", { ascending: false })
      .limit(1);
    if (!lookupError && existingRows?.[0]) return existingRows[0];
  }
  throw error;
}
export async function getActiveDnoProgression({
  profileId,
  profilePlayerNum = null,
  opponentPlayerNum = null,
  opponentId = null,
}) {
  if (!profileId || (!opponentPlayerNum && !opponentId)) return null;

  let ownQuery = supabase.from("practice_dno_progressions").select("*")
    .eq("created_by", profileId).eq("status", "active");
  if (opponentId) ownQuery = ownQuery.eq("opponent_id", opponentId);
  else ownQuery = ownQuery.eq("opponent_player_num", opponentPlayerNum);
  const { data: ownData, error: ownError } = await ownQuery.order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!ownError && ownData) return ownData;

  // If the opponent won the prior DNO match, the active progression belongs
  // to that opponent. Read it through the protected RPC rather than bypassing
  // the progression RLS policy from the browser.
  if (!profilePlayerNum) return null;
  const { data, error } = await supabase.rpc("get_active_dno_progression", {
    p_opponent_player_num: profilePlayerNum,
  });
  return error ? null : data;
}
export async function listMyActiveDnoProgressions(profileId) {
  if (!profileId) return [];
  const { data: ownRows, error: ownError } = await supabase.from("practice_dno_progressions")
    .select("*").eq("created_by", profileId).eq("status", "active")
    .order("created_at", { ascending: false });
  if (ownError) throw ownError;

  const { data: sharedRows, error: sharedError } = await supabase.rpc("list_shared_active_dno_progressions");
  if (sharedError) throw sharedError;

  const own = (ownRows ?? []).map(progression => ({
    progression,
    perspective: "creator",
    opponentPlayerNum: progression.opponent_player_num ?? null,
    opponentName: progression.opponent_name ?? "Opponent",
  }));
  const shared = (sharedRows ?? []).map(row => ({
    progression: row.progression,
    perspective: "shared",
    opponentPlayerNum: row.resume_opponent_player_num ?? null,
    opponentName: row.resume_opponent_name ?? row.progression?.opponent_name ?? "Opponent",
  }));
  const byId = new Map();
  [...own, ...shared].forEach(item => {
    if (item.progression?.id && !byId.has(String(item.progression.id))) byId.set(String(item.progression.id), item);
  });
  return [...byId.values()].sort((a, b) =>
    new Date(b.progression.created_at ?? 0).getTime() - new Date(a.progression.created_at ?? 0).getTime()
  );
}

export async function getOrCreateDnoProgression({
  profileId,
  opponentPlayerNum = null,
  opponentId = null,
  opponentName = null,
  startingAmount,
}) {
  if (!profileId || (!opponentPlayerNum && !opponentId)) {
    throw new Error("A DNO opponent is required.");
  }
  const { data, error } = await supabase.rpc("get_or_create_dno_progression", {
    p_opponent_player_num: opponentPlayerNum ? String(opponentPlayerNum) : null,
    p_opponent_id: opponentId || null,
    p_opponent_name: opponentName || null,
    p_starting_amount: Number(startingAmount),
  });
  if (error) throw error;
  return data;
}

export async function createDnoProgression(row) {
  const { data, error } = await supabase.from("practice_dno_progressions").insert(row).select().single();
  if (error) throw error;
  return data;
}
export async function endDnoProgression(progressionId) {
  if (!progressionId) return null;
  const { data, error } = await supabase.rpc("end_dno_progression", {
    p_progression_id: progressionId,
  });
  if (error) throw error;
  return data;
}
export async function getPracticeGame(id, profileId) {
  if (!id || !profileId) return null;
  const { data, error } = await supabase.from("practice_games").select("*")
    .eq("id", id).maybeSingle();
  return error ? null : data;
}
export async function updatePracticeGameWagerConfig({ practiceGameId, betMode, betAmount, dnoProgressionId = null }) {
  if (!practiceGameId || !betMode || !Number.isFinite(Number(betAmount))) return null;
  const { data, error } = await supabase.rpc("update_practice_game_wager_config", {
    p_practice_game_id: practiceGameId,
    p_bet_mode: betMode,
    p_bet_amount: Number(betAmount),
    p_dno_progression_id: dnoProgressionId,
  });
  if (error) throw error;
  return data;
}

export async function updatePracticeGame(id, profileId, row) {
  if (!id || !profileId) return null;
  const { data, error } = await supabase.from("practice_games").update(row)
    .eq("id", id).eq("created_by", profileId).select().single();
  return error ? null : data;
}

 // Durable game/rack ledger. RPCs lock the parent and update totals atomically.
export function subscribeToPracticeGame(practiceGameId, onChange) {
  if (!practiceGameId || typeof onChange !== "function") return () => {};
  const channel = supabase
    .channel(`practice-game:${practiceGameId}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "practice_games",
      filter: `id=eq.${practiceGameId}`,
    }, onChange)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "practice_game_results",
      filter: `practice_game_id=eq.${practiceGameId}`,
    }, onChange)
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}

export async function listPracticeGameResults(practiceGameId, viewerIsSharedParticipant = false) {
  if (!practiceGameId) return [];
  const { data, error } = await supabase.from("practice_game_results").select("*")
    .eq("practice_game_id", practiceGameId).order("game_number", { ascending: true });
  if (error) throw error;
  const rows = data ?? [];
  return viewerIsSharedParticipant ? rows.map(row => ({
    ...row,
    my_points: row.opponent_points,
    opponent_points: row.my_points,
    winner: row.winner === "me" ? "opponent" : row.winner === "opponent" ? "me" : row.winner,
  })) : rows;
}
export async function updatePracticeGameResult({ practiceGameId, resultId, myPoints = null, opponentPoints = null, winner }) {
  if (!practiceGameId || !resultId || !winner) throw new Error("A practice match, game, and winner are required.");
  const { data, error } = await supabase.rpc("update_practice_game_result", {
    p_practice_game_id: practiceGameId,
    p_result_id: resultId,
    p_my_points: myPoints,
    p_opponent_points: opponentPoints,
    p_winner: winner,
  });
  if (error) throw error;
  return data;
}
export async function recordUnscoredPracticeGameResult(practiceGameId) {
  if (!practiceGameId) throw new Error("A practice match is required.");
  const { data, error } = await supabase.rpc("record_unscored_practice_game_result", {
    p_practice_game_id: practiceGameId,
  });
  if (error) throw error;
  return data;
}
export async function finishPracticeMatch(practiceGameId, decision) {
  if (!practiceGameId || !["draw", "current_score"].includes(decision)) {
    throw new Error("A practice match and a valid match-ending decision are required.");
  }
  const { data, error } = await supabase.rpc("finish_practice_match", {
    p_practice_game_id: practiceGameId,
    p_decision: decision,
  });
  if (error) throw error;
  return data;
}
export async function recordPracticeGameResult({ practiceGameId, myPoints = null, opponentPoints = null, winner }) {
  if (!practiceGameId || !winner) throw new Error("A practice game and winner are required.");
  const { data, error } = await supabase.rpc("record_practice_game_result", {
    p_practice_game_id: practiceGameId, p_my_points: myPoints,
    p_opponent_points: opponentPoints, p_winner: winner,
  });
  if (error) throw error;
  return data;
}
export async function updateCompletedPracticeWagers(practiceGameId, wager) {
  if (!practiceGameId || !wager || typeof wager !== "object") throw new Error("A practice game and match wager are required.");
  const { data, error } = await supabase.rpc("update_completed_practice_wagers", {
    p_practice_game_id: practiceGameId, p_bet_mode: wager.betMode, p_bet_amount: wager.betAmount,
  });
  if (error) throw error;
  return data;
}
export async function undoLastPracticeGameResult(practiceGameId) {
  if (!practiceGameId) throw new Error("A practice game is required.");
  const { data, error } = await supabase.rpc("undo_last_practice_game_result", {
    p_practice_game_id: practiceGameId,
  });
  if (error) throw error;
  return data;
}
export async function deleteDnoProgression(progressionId) {
  if (!progressionId) throw new Error("A Double or Nothing progression is required.");
  const { error } = await supabase.rpc("delete_dno_progression", {
    p_progression_id: progressionId,
  });
  if (error) throw error;
}

export async function discardPracticeGame(practiceGameId) {
  if (!practiceGameId) throw new Error("A practice game is required.");
  const { error } = await supabase.rpc("discard_practice_game", {
    p_practice_game_id: practiceGameId,
  });
  if (error) throw error;
}

export async function finishPracticeGame(practiceGameId) {
  if (!practiceGameId) return null;
  const { data, error } = await supabase.rpc("finish_practice_game", {
    p_practice_game_id: practiceGameId,
  });
  if (error) throw error;
  return data ?? { ok: true };
}
// Retained for compatibility with any older callers.
export async function savePracticeGame(row) {
  const { data, error } = await supabase.from("practice_games").insert(row).select().single();
  return error ? null : data;
}
export async function listMyUnfinishedPracticeGames(profileId) {
  if (!profileId) return [];
  const { data: participantRows, error: participantError } = await supabase
    .from("practice_match_participants").select("practice_game_id")
    .eq("profile_id", profileId);
  if (participantError) throw participantError;
  const participantIds = [...new Set((participantRows ?? []).map(row => row.practice_game_id))];
  const { data, error } = await supabase.from("practice_games").select("*")
    .or(`created_by.eq.${profileId},shared_with_profile_id.eq.${profileId}`)
    .is("winner", null)
    .is("completed_at", null)
    .order("played_at", { ascending: false });
  if (error) throw error;
  const byId = new Map((data ?? []).map(game => [game.id, game]));
  if (participantIds.length > 0) {
    const { data: participantGames, error: participantGamesError } = await supabase
      .from("practice_games").select("*").in("id", participantIds)
      .is("winner", null).is("completed_at", null)
      .order("played_at", { ascending: false });
    if (participantGamesError) throw participantGamesError;
    (participantGames ?? []).forEach(game => byId.set(game.id, game));
  }
  const rows = [...byId.values()];
  const sharedGames = rows.filter(game => game.created_by !== profileId);
  let ownerByGameId = new Map();
  if (sharedGames.length > 0) {
    const { data: owners, error: ownerError } = await supabase.rpc(
      "list_linked_practice_game_owners",
      { p_practice_game_ids: sharedGames.map(game => game.id) },
    );
    if (ownerError) throw ownerError;
    ownerByGameId = new Map((owners ?? []).map(owner => [owner.practice_game_id, owner]));
  }
  return rows.map(game => game.created_by !== profileId
    ? toLinkedPracticeGame(game, ownerByGameId.get(game.id) ?? {})
    : { ...game, viewer_perspective: "creator" });
}

export async function listMyPracticeGames(profileId) {
  const { data: linkedOpponents, error: opponentError } = await supabase.from("practice_opponents").select("id,linked_profile_id")
    .eq("linked_profile_id", profileId);
  if (opponentError) throw opponentError;

  const linkedOpponentIds = (linkedOpponents ?? []).map(o => o.id);
  const linkedProfileIds = [...new Set((linkedOpponents ?? []).map(o => o.linked_profile_id).filter(Boolean))];
  let linkedProfileById = new Map();
  if (linkedProfileIds.length > 0) {
    const { data: linkedProfiles, error: linkedProfileError } = await supabase.from("profiles")
      .select("id,player_num,first_name,last_name").in("id", linkedProfileIds);
    if (linkedProfileError) throw linkedProfileError;
    linkedProfileById = new Map((linkedProfiles ?? []).map(row => [row.id, row]));
  }
  const linkedOpponentById = new Map((linkedOpponents ?? []).map(row => [row.id, row]));
  let query = supabase.from("practice_games").select("*")
    .or("winner.not.is.null,completed_at.not.is.null");

  const { data: ownGames, error: ownError } = await query.eq("created_by", profileId);
  if (ownError) throw ownError;

  let linkedGames = [];
  if (linkedOpponentIds.length > 0) {
    const { data, error } = await supabase.from("practice_games").select("*")
      .in("opponent_id", linkedOpponentIds)
      .or("winner.not.is.null,completed_at.not.is.null");
    if (error) throw error;
    linkedGames = data ?? [];
  }

  let linkedGamesWithOwners = linkedGames;
  if (linkedGames.length > 0) {
    const { data: owners, error: ownerError } = await supabase.rpc(
      "list_linked_practice_game_owners",
      { p_practice_game_ids: linkedGames.map(game => game.id) },
    );
    if (ownerError) throw ownerError;
    const ownerByGameId = new Map((owners ?? []).map(owner => [owner.practice_game_id, owner]));
    linkedGamesWithOwners = linkedGames.map(game =>
      toLinkedPracticeGame(game, ownerByGameId.get(game.id) ?? {}),
    );
  }

  let ownGamesWithLinkedNames = ownGames ?? [];
  if (ownGamesWithLinkedNames.length > 0) {
    const { data: names, error: nameError } = await supabase.rpc("list_linked_practice_opponent_names", {
      p_practice_game_ids: ownGamesWithLinkedNames.map(game => game.id),
    });
    if (nameError) throw nameError;
    const nameByGameId = new Map((names ?? []).map(row => [row.practice_game_id, row.display_name]));
    ownGamesWithLinkedNames = ownGamesWithLinkedNames.map(game => {
      const linkedName = nameByGameId.get(game.id);
      const linkedOpponent = linkedOpponentById.get(game.opponent_id);
      const linkedProfile = linkedOpponent?.linked_profile_id
        ? linkedProfileById.get(linkedOpponent.linked_profile_id)
        : null;
      const profileName = [linkedProfile?.first_name, linkedProfile?.last_name].filter(Boolean).join(" ");
      return {
        ...game,
        ...(linkedName || profileName ? { linked_opponent_display_name: linkedName || profileName, opponent_name: linkedName || profileName } : {}),
        ...(linkedProfile ? {
          opponent_profile_id: linkedProfile.id,
          opponent_player_num: linkedProfile.player_num ?? game.opponent_player_num ?? null,
        } : {}),
      };
    });
  }

  // Canonical participant membership is the source of truth for the new
  // account-link model. This also includes matches entered by the opponent.
  const { data: participantRows, error: participantError } = await supabase
    .from("practice_match_participants").select("practice_game_id,side")
    .eq("profile_id", profileId);
  if (participantError) throw participantError;
  const participantGameIds = [...new Set((participantRows ?? []).map(row => row.practice_game_id))];
  let participantGames = [];
  if (participantGameIds.length > 0) {
    const { data, error } = await supabase.from("practice_games").select("*")
      .in("id", participantGameIds)
      .or("winner.not.is.null,completed_at.not.is.null");
    if (error) throw error;
    participantGames = (data ?? []).map(game => ({
      ...game,
      viewer_perspective: game.created_by === profileId ? "creator" : "shared",
    }));
  }

  const { data: sharedGames, error: sharedError } = await supabase.from("practice_games").select("*")
    .eq("shared_with_profile_id", profileId)
    .or("winner.not.is.null,completed_at.not.is.null");
  if (sharedError) throw sharedError;
  let sharedGamesWithOwners = sharedGames ?? [];
  if (sharedGamesWithOwners.length > 0) {
    const { data: owners, error: ownerError } = await supabase.rpc(
      "list_linked_practice_game_owners",
      { p_practice_game_ids: sharedGamesWithOwners.map(game => game.id) },
    );
    if (ownerError) throw ownerError;
    const ownerByGameId = new Map((owners ?? []).map(owner => [owner.practice_game_id, owner]));
    sharedGamesWithOwners = sharedGamesWithOwners.map(game =>
      toLinkedPracticeGame(game, ownerByGameId.get(game.id) ?? {}),
    );
  }

  const byId = new Map();
  ownGamesWithLinkedNames.forEach(game => byId.set(game.id, { ...game, viewer_perspective: "creator" }));
  linkedGamesWithOwners.forEach(game => byId.set(game.id, game));
  sharedGamesWithOwners.forEach(game => byId.set(game.id, game));
  participantGames.forEach(game => { if (!byId.has(game.id)) byId.set(game.id, game); });
  const allGames = [...byId.values()];
  const practiceGameIds = allGames.map(game => game.id).filter(Boolean);
  const dnoProgressionOwnerById = new Map();
  const orderedDnoGames = [...allGames]
    .filter(game => game.bet_mode === "double_or_nothing" && game.dno_progression_id)
    .sort((a, b) => new Date(a.played_at ?? a.completed_at ?? a.created_at ?? 0).getTime()
      - new Date(b.played_at ?? b.completed_at ?? b.created_at ?? 0).getTime());
  for (const game of orderedDnoGames) {
    const id = String(game.dno_progression_id);
    if (!dnoProgressionOwnerById.has(id)) dnoProgressionOwnerById.set(id, game.created_by ?? null);
  }
  const gameRecordById = new Map();

  if (practiceGameIds.length > 0) {
    const { data: resultRows, error: resultError } = await supabase
      .from("practice_game_results")
      .select("practice_game_id,winner")
      .in("practice_game_id", practiceGameIds)
      .order("game_number", { ascending: true });
    if (resultError) throw resultError;

    for (const rawResult of resultRows ?? []) {
      const game = byId.get(rawResult.practice_game_id);
      if (!game) continue;
      const isLinkedViewer = game.viewer_perspective === "linked";
      const result = toPracticeResultPerspective(rawResult, isLinkedViewer);
      const record = gameRecordById.get(game.id) ?? { wins: 0, losses: 0 };
      if (result.winner === "me") record.wins++;
      else if (result.winner === "opponent") record.losses++;
      gameRecordById.set(game.id, record);
    }
  }

  return allGames.map(game => ({
    ...game,
    viewer_profile_id: profileId,
    dno_progression_owner_profile_id: dnoProgressionOwnerById.get(game.dno_progression_id) ?? null,
    game_wins: gameRecordById.get(game.id)?.wins ?? 0,
    game_losses: gameRecordById.get(game.id)?.losses ?? 0,
  })).sort((a, b) =>
    new Date(b.played_at ?? b.completed_at ?? 0).getTime() -
    new Date(a.played_at ?? a.completed_at ?? 0).getTime()
  );
}

// Return the current viewer's complete practice dataset for a spreadsheet export.
export async function getPracticeExportData(profileId) {
  const games = await listMyPracticeGames(profileId);
  const ids = games.map(game => game.id).filter(Boolean);
  if (!ids.length) return { games, results: [], racks: [], shots: [], balls: [] };

  const [{ data: rawResults, error: resultsError }, { data: racks, error: racksError }, { data: shots, error: shotsError }] = await Promise.all([
    supabase.from("practice_game_results").select("*").in("practice_game_id", ids).order("game_number", { ascending: true }),
    supabase.from("track_a_rack_racks").select("*").eq("context_type", "practice_game").in("context_id", ids).eq("owner_profile_id", profileId).order("started_at", { ascending: true }),
    supabase.from("shot_events").select("*").eq("context_type", "practice_game").in("context_id", ids).order("created_at", { ascending: true }),
  ]);
  if (resultsError) throw resultsError;
  if (racksError) throw racksError;
  if (shotsError) throw shotsError;

  const gameById = new Map(games.map(game => [game.id, game]));
  const results = (rawResults ?? []).map(result => {
    const game = gameById.get(result.practice_game_id);
    return game ? toPracticeResultPerspective(result, game.viewer_perspective === "linked") : result;
  });
  const rackIds = (racks ?? []).map(rack => rack.id).filter(Boolean);
  let balls = [];
  if (rackIds.length) {
    const { data, error } = await supabase.from("track_a_rack_pocketed_balls").select("*")
      .in("rack_id", rackIds).order("recorded_at", { ascending: true });
    if (error) throw error;
    balls = data ?? [];
  }
  return { games, results, racks: racks ?? [], shots: shots ?? [], balls };
}

// ─── Shot tracking ("Track a Rack") ─────────────────────────────────────────
// Optional, granular shot-level detail -- entirely separate from the actual
// confirmed score/result. context_type + context_id is a loose (no-FK)
// polymorphic pointer into whichever table the play is happening in
// (live_match, completed_matches for a manual entry, or practice_games) --
// see section 45 for the reasoning. Never required, never blocks anything,
// never seen by the other team as part of dual-confirm.
export async function logShotEvent(event) {
  const { data, error } = await supabase.from("shot_events").insert(event).select().single();
  return error ? null : data;
}
export async function logTrackRackPocketedBalls(rackId, shotEventId, balls) {
  if (!Array.isArray(balls) || balls.length === 0) return [];
  const rows = balls.map(ball => ({
    rack_id: rackId,
    shot_event_id: shotEventId,
    ball_number: Number(ball.ball_number),
    ball_group: ball.ball_group ?? "unknown",
    is_winning_ball: !!ball.is_winning_ball,
  }));
  const { data, error } = await supabase.from("track_a_rack_pocketed_balls").insert(rows).select("*");
  if (error) throw error;
  return data ?? [];
}

export async function listShotEvents(contextType, contextId, setNum) {
  let q = supabase.from("shot_events").select("*").eq("context_type", contextType).eq("context_id", contextId);
  if (setNum != null) q = q.eq("set_num", setNum);
  const { data } = await q.order("created_at");
  return data ?? [];
}
export async function deleteShotEvent(id) {
  const { error } = await supabase.from("shot_events").delete().eq("id", id);
  return !error;
}
// Every event this player has ever been tracked for, across league
// (live + manual) and practice alike -- what My Stats' Advanced Stats card
// (and any future team/tournament breakdown) aggregates over.
export async function listMyShotEvents(playerNum, profileId = null) {
  if (!playerNum && !profileId) return [];
  let query = supabase.from("shot_events").select("*");
  if (playerNum && profileId) query = query.or(`player_num.eq.${playerNum},profile_id.eq.${profileId}`);
  else if (playerNum) query = query.eq("player_num", playerNum);
  else query = query.eq("profile_id", profileId);
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) throw error;
  const events = data ?? [];
  const rackIds = [...new Set(events.map(event => event.rack_id).filter(Boolean))];
  if (rackIds.length === 0) return events;
  // The pocketed-ball table is separately protected by RLS. Its result is
  // therefore limited to the same shot/rack rows this viewer may read.
  const { data: ballRows, error: ballError } = await supabase
    .from("track_a_rack_pocketed_balls")
    .select("id,rack_id,shot_event_id,ball_number,ball_group,is_winning_ball,recorded_at")
    .in("rack_id", rackIds)
    .order("recorded_at", { ascending: true });
  if (ballError) throw ballError;
  const ballsByShot = new Map();
  for (const ball of ballRows ?? []) {
    const rows = ballsByShot.get(ball.shot_event_id) ?? [];
    rows.push(ball);
    ballsByShot.set(ball.shot_event_id, rows);
  }
  return events.map(event => ({
    ...event,
    pocketed_balls: ballsByShot.get(event.id) ?? [],
  }));
}

// Pure aggregation over a list of shot_events rows -- shared by My Stats and
// any future stats section so the breakdown math never drifts between them.
export function computeShotStats(events) {
  const shots = events.filter(e => e.category === "shot");
  const breaks = events.filter(e => e.category === "break");
  const safeties = events.filter(e => e.category === "safety");
  const runouts = events.filter(e => e.category === "runout");
  const breakAndRuns = events.filter(e => e.category === "break_and_run");
  const makes = shots.filter(e => e.outcome === "make").length;
  const dimensionStat = (field, key, legacyTag = null) => {
    const list = shots.filter(e => e[field] === key || (!e[field] && legacyTag && (e.tags ?? []).includes(legacyTag)));
    const made = list.filter(e => e.outcome === "make").length;
    return { attempts: list.length, makes: made, pct: list.length ? Math.round((made / list.length) * 100) : 0 };
  };
  const tagStat = (tag) => {
    const list = shots.filter(e => (e.tags ?? []).includes(tag));
    const made = list.filter(e => e.outcome === "make").length;
    return { attempts: list.length, makes: made, pct: list.length ? Math.round((made / list.length) * 100) : 0 };
  };
  const safeMade = safeties.filter(e => e.outcome === "successful").length;
  const countBy = (rows, field, values) => Object.fromEntries(values.map(value => [value, rows.filter(e => e[field] === value).length]));
  const foulTypes = {};
  for (const event of events) {
    if (!event.is_foul || !event.foul_subtype) continue;
    foulTypes[event.foul_subtype] = (foulTypes[event.foul_subtype] ?? 0) + 1;
  }
  const pocketedBallCount = events.reduce((sum, event) => sum + Math.max(0, Number(event.balls_pocketed_total) || 0), 0);
  const identifiedBallCount = events.reduce((sum, event) => sum + (Array.isArray(event.pocketed_balls) ? event.pocketed_balls.length : 0), 0);
  const winningBallCount = events.filter(event => event.winning_ball_pocketed || (event.pocketed_balls ?? []).some(ball => ball.is_winning_ball)).length;
  return {
    totalShots: shots.length,
    makes, misses: shots.filter(e => e.outcome === "miss").length,
    makePct: shots.length ? Math.round((makes / shots.length) * 100) : 0,
    scratches: events.filter(e => e.is_scratch).length,
    fouls: events.filter(e => e.is_foul).length,
    miscues: events.filter(e => e.is_miscue).length,
    byDistance: {
      short: dimensionStat("distance", "short", "short"),
      medium: dimensionStat("distance", "medium", "medium"),
      long: dimensionStat("distance", "long", "long"),
    },
    byCut: {
      left: dimensionStat("cut_direction", "left", "cut_left"),
      straight: dimensionStat("cut_direction", "straight", "cut_straight"),
      right: dimensionStat("cut_direction", "right", "cut_right"),
    },
    byTechnique: {
      standard: dimensionStat("execution_type", "standard"),
      jump: dimensionStat("execution_type", "jump", "jump"),
      kick: dimensionStat("execution_type", "kick", "kick"),
      bank: dimensionStat("execution_type", "bank", "bank"),
      combo: dimensionStat("execution_type", "combo"),
      masse: dimensionStat("execution_type", "masse"),
      breakout: dimensionStat("execution_type", "breakout"),
    },
    byIntent: countBy(shots, "shot_intent", ["offensive", "defensive", "two_way"]),
    byTurnResult: countBy(events, "turn_result", ["retained", "passed", "rack_won"]),
    foulTypes,
    ballsPocketed: pocketedBallCount,
    identifiedBalls: identifiedBallCount,
    winningBalls: winningBallCount,
    breakBallsPocketed: breaks.reduce((sum, event) => sum + Math.max(0, Number(event.balls_pocketed_total) || Number(event.balls_made_on_break) || 0), 0),
    safeties: { attempts: safeties.length, successful: safeMade, pct: safeties.length ? Math.round((safeMade / safeties.length) * 100) : 0 },
    breaks: {
      attempts: breaks.length,
      made: breaks.filter(e => e.outcome === "make").length,
      scratches: breaks.filter(e => e.is_scratch).length,
      eightBall: {
        attempts: breaks.filter(e => e.is_eight_ball_break).length,
        madeOnBreak: breaks.filter(e => e.is_eight_ball_break).reduce((sum, e) => sum + (Number(e.balls_made_on_break) || 0), 0),
      },
    },
    runouts: runouts.length,
    breakAndRuns: breakAndRuns.length,
  };
}

// Resolves player_num -> {name, nickname} for a batch of nums. Fetched
// separately and merged client-side (not embedded via PostgREST) because
// shot_events has TWO foreign keys into players (player_num and
// opponent_player_num), which is exactly the kind of ambiguous-relationship
// case this app already avoids elsewhere -- e.g. player_current_ratings --
// by fetching separately rather than trying to embed.
export async function getPlayerNameMap(nums) {
  const clean = [...new Set(nums.filter(Boolean))];
  if (clean.length === 0) return {};
  const { data } = await supabase.from("players").select("num, name, nickname").in("num", clean);
  return Object.fromEntries((data ?? []).map(p => [p.num, { name: p.name, nickname: p.nickname ?? "" }]));
}

// Narrows a list of shot_events down to one game type and/or one play type
// (context_type) -- shared filter used by every stats view below so "8-ball
// only" / "league only" behaves identically everywhere.
export function filterShotEvents(events, { gameType, playType } = {}) {
  return events.filter(e =>
    (!gameType || e.game_type === gameType) &&
    (!playType || e.context_type === playType)
  );
}

// One player's own events, grouped by opponent -- the head-to-head
// breakdown in My Stats. Events with no resolvable opponent (e.g. a
// practice game against a manually-typed, no-account opponent) land in an
// explicit "Unknown / Manual Opponent" bucket rather than being dropped.
export async function computeHeadToHead(events) {
  // Practice opponents entered manually do not have an IBA player number.
  // Resolve their saved name from the practice session so they appear as
  // identifiable opponents rather than being merged into "Unknown".
  const practiceIds = [...new Set(events
    .filter(e => e.context_type === "practice_game" && !e.opponent_player_num)
    .map(e => e.context_id).filter(Boolean))];
  let practiceNames = {};
  if (practiceIds.length) {
    const { data, error } = await supabase.from("practice_games")
      .select("id, opponent_name").in("id", practiceIds);
    if (error) throw error;
    practiceNames = Object.fromEntries((data ?? [])
      .filter(row => row.opponent_name?.trim())
      .map(row => [row.id, row.opponent_name.trim()]));
  }

  const byOpp = {};
  for (const e of events) {
    const manualName = !e.opponent_player_num && e.context_type === "practice_game"
      ? practiceNames[e.context_id] : null;
    const normalizedName = manualName?.toLocaleLowerCase();
    const key = e.opponent_player_num || (normalizedName ? `manual:${normalizedName}` : "unknown");
    const group = byOpp[key] ??= { events: [], manualName: manualName ?? null };
    group.events.push(e);
  }
  const playerNums = Object.keys(byOpp).filter(key => !key.startsWith("manual:") && key !== "unknown");
  const names = await getPlayerNameMap(playerNums);
  return Object.entries(byOpp)
    .map(([key, group]) => ({
      opponentNum: playerNums.includes(key) ? key : null,
      opponentKey: key,
      name: key.startsWith("manual:") ? group.manualName : key === "unknown" ? "Unknown / Manual Opponent" : (names[key]?.name ?? key),
      nickname: names[key]?.nickname ?? "",
      stats: computeShotStats(group.events),
    }))
    .sort((a, b) => b.stats.totalShots - a.stats.totalShots);
}

// Every shot event tracked anywhere, leaguewide, across every play type and
// game type -- powers the leaderboard. No season/division scoping yet
// (all-time) -- a natural next refinement once this has real volume behind
// it; noted here rather than silently guessed at.
export async function listAllShotEvents() {
  const { data } = await supabase.from("shot_events").select("*").order("created_at", { ascending: false });
  return data ?? [];
}

// Groups a list of shot_events by player_num and computes each player's
// stats + display name -- the leaderboard's core aggregation, but general
// enough for any future "rank players by X" view.
export async function computeLeaderboard(events) {
  const byPlayer = {};
  for (const e of events) (byPlayer[e.player_num] ??= []).push(e);
  const names = await getPlayerNameMap(Object.keys(byPlayer));
  return Object.entries(byPlayer).map(([num, evs]) => ({
    playerNum: num, name: names[num]?.name ?? num, nickname: names[num]?.nickname ?? "",
    stats: computeShotStats(evs),
  }));
}

// Every shot event tied to a team's roster (via the denormalized team_id
// column on shot_events) -- powers the captain-facing Team Stats view.
export async function listTeamShotEvents(teamId) {
  const { data } = await supabase.from("shot_events").select("*").eq("team_id", teamId).order("created_at", { ascending: false });
  return data ?? [];
}

// Team-wide rollup plus a per-player breakdown, sorted by who has the most
// tracked shots -- companion to listTeamShotEvents.
export async function computeTeamShotBreakdown(events) {
  const byPlayer = {};
  for (const e of events) (byPlayer[e.player_num] ??= []).push(e);
  const names = await getPlayerNameMap(Object.keys(byPlayer));
  const perPlayer = Object.entries(byPlayer)
    .map(([num, evs]) => ({ playerNum: num, name: names[num]?.name ?? num, stats: computeShotStats(evs) }))
    .sort((a, b) => b.stats.totalShots - a.stats.totalShots);
  return { team: computeShotStats(events), perPlayer };
}

// Every division across every season, flattened with a human-readable
// season label attached -- powers the leaderboard's division picker.
// Reuses listSeasons() (already fetches seasons with nested divisions)
// rather than a second query.
export async function listAllDivisionsFlat() {
  const seasons = await listSeasons();
  const divs = [];
  for (const s of seasons) {
    for (const d of (s.divisions ?? [])) {
      divs.push({ id: d.id, num: d.num, name: d.name, isActive: s.is_active,
        seasonLabel: `${s.type} ${s.year}` });
    }
  }
  return divs;
}

// Plain CSV of raw shot_events rows, names resolved via nameMap (from
// getPlayerNameMap) where available, falling back to the bare player_num.
// Pure and synchronous -- callers resolve names first, once, and pass the
// map in, rather than this function doing its own round trip per call.
export function shotEventsToCSV(events, nameMap = {}) {
  const header = ["Date", "Player", "Opponent", "Play Type", "Game Type", "Category", "Outcome", "Shot Intent", "Execution", "Distance", "Cut Direction", "Foul Subtype", "Turn Result", "Balls Pocketed", "Identified Balls", "Winning Ball", "Scratch", "Foul", "Miscue", "Tags"];
  const nameFor = (num) => num ? (nameMap[num]?.name ?? num) : "";
  const rows = events.map(e => [
    new Date(e.created_at).toLocaleString(),
    nameFor(e.player_num), nameFor(e.opponent_player_num),
    e.context_type === "practice_game" ? "Practice" : "League",
    e.game_type ?? "", e.category, e.outcome ?? "",
    e.shot_intent ?? "", e.execution_type ?? "", e.distance ?? "", e.cut_direction ?? "",
    e.foul_subtype ?? "", e.turn_result ?? "", e.balls_pocketed_total ?? "",
    (e.pocketed_balls ?? []).map(ball => ball.ball_number).join("/"),
    e.winning_ball_pocketed ? "Y" : "",
    e.is_scratch ? "Y" : "", e.is_foul ? "Y" : "", e.is_miscue ? "Y" : "",
    (e.tags ?? []).join("/"),
  ]);
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  return [header, ...rows].map(r => r.map(esc).join(",")).join("\n");
}

// Triggers a browser download of a CSV string -- no server round trip, no
// new dependency, works the same on desktop and mobile browsers.
export function downloadCSV(filename, csvContent) {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ─── Player profile (season/career scoping, team history) ─────────────────
// Every team a player has ever been rostered on, with its division/season
// context -- generic over ANY player_num, not just the signed-in user, so
// it powers both My Stats (yourself) and Player Lookup (anyone). Reuses the
// same "rosters never get deleted across seasons" fact already relied on
// elsewhere. One row per team, not merged/deduped by season -- a rare
// mid-season team change shows as two distinct rows, which is correct
// (they really were on two different rosters), and the UI groups rows by
// season_id itself where a single "which season" selection is needed.
export async function listPlayerTeamHistory(playerNum) {
  // Read the durable roster-history ledger so removed players retain their
  // former team associations after authoritative imports.
  const { data: historyRows, error: historyError } = await supabase
    .from("player_team_roster_history")
    .select("team_id")
    .eq("player_num", playerNum);
  if (historyError) return [];
  const teamIds = [...new Set((historyRows ?? []).map(r => r.team_id))];
  if (teamIds.length === 0) return [];
  const { data: teamRows } = await supabase.from("teams")
    .select("id, name, team_num, division_id, divisions(id, num, name, season_id, format, day, seasons(id, type, year, format, day, is_active))")
    .in("id", teamIds);
  return (teamRows ?? []).map(t => {
    const d = t.divisions, s = d?.seasons;
    return {
      teamId: t.id, teamName: t.name, teamNum: t.team_num,
      divisionId: d?.id ?? null, divisionNum: d?.num ?? null, divisionName: d?.name ?? "",
      seasonId: s?.id ?? null, seasonType: s?.type ?? "", seasonYear: s?.year ?? null,
      seasonFormat: d?.format ?? "", seasonDay: d?.day ?? "", isActive: !!s?.is_active,
    };
  }).sort((a, b) => (b.isActive - a.isActive) || ((b.seasonYear ?? 0) - (a.seasonYear ?? 0)));
}

// Win/loss/points/MVP-ranking record aggregated across one or more
// divisions -- pass a single division's id for "this season only," or
// every division a player has ever played in (from listPlayerTeamHistory)
// for a true career record. Generalizes what getMyStats() used to do
// single-division-only; getMyStats() is left as-is since nothing else
// calls it, but My Stats and Player Lookup both use this instead now.
// Tournament participation is based on the event-time participant links saved
// from IBA rosters. Team entry W/L remain team results; callers must not
// present them as an individual's personal match record.
export async function listPlayerTournamentHistory(playerNum) {
  const number = String(playerNum ?? "").trim();
  if (!number) return [];
  const { data, error } = await supabase
    .from("iba_tournament_entry_participants")
    .select(`
      id, position, participant:iba_tournament_participants!inner(league_player_num),
      entry:iba_tournament_entries!inner(
        id, entry_type, display_name, placement, finish_position, wins, losses, forfeits, league_team_id,
        event:iba_tournament_events!inner(
          id, event_name, event_type, event_format, event_state, starts_on, ends_on, event_url
        )
      )
    `)
    .eq("participant.league_player_num", number);
  if (error) throw error;
  return (data ?? [])
    .filter(row => row.entry?.event)
    .map(row => ({
      id: row.id,
      position: row.position,
      entry: row.entry,
      event: row.entry.event,
    }))
    .sort((a, b) => String(b.event.starts_on ?? b.event.ends_on ?? "").localeCompare(String(a.event.starts_on ?? a.event.ends_on ?? "")) ||
      String(a.event.event_name ?? "").localeCompare(String(b.event.event_name ?? "")));
}

export async function getStatsForDivisions(playerNum, divisionIds) {
  const zero = { num: playerNum, sets: 0, wins: 0, losses: 0, forfeitWins: 0, pointsScored: 0, mvpRanking: 0 };
  if (!divisionIds || divisionIds.length === 0) return zero;
  const results = await Promise.all(divisionIds.map(id => Promise.all([listCompletedMatches(id), listMvpAdjustments(id)])));
  const allMatches = results.flatMap(r => r[0]);
  const allAdjustments = results.flatMap(r => r[1]);
  const ranked = computeMvp(allMatches, allAdjustments);
  return ranked.find(p => p.num === playerNum) ?? zero;
}

// One team's official IBA wins/losses/points/sets-for/sets-against and
// published position within its division. This deliberately uses the same
// imported snapshot as the Standings screen, not app-recomputed match totals.
// Powers Team Lookup's record card.
export async function getTeamStandingsRow(teamId, divisionId) {
  const adjustments = await listStandingsAdjustments(divisionId);
  const standings = computeOfficialStandings(adjustments);
  const row = standings.find(s => s.teamId === teamId);
  return row ? { ...row, totalTeams: standings.length } : null;
}

// One player's MVP rank within a single division's real MVP standings --
// same pattern as getTeamStandingsRow above, just individuals instead of
// teams, and reusing computeMvp() (the exact formula the real MVP tab
// ranks by) rather than a separate calculation.
export async function getPlayerMvpRankRow(playerNum, divisionId) {
  const adjustments = await listMvpAdjustments(divisionId);
  const ranked = computeOfficialMvp(adjustments);
  const row = ranked.find(p => p.num === playerNum);
  return row ? { ...row, totalPlayers: ranked.length } : null;
}

// ─── Playoff eligibility (section 41 — Division Playoffs Roster & Handicap
// Report import) ─────────────────────────────────────────────────────────
// One player's most recent imported eligibility row for a division (E/T/A/S
// code) -- null if that report has never been imported for this division or
// this player never resolved to a real player_num in it.
export async function getPlayerPlayoffEligibility(playerNum, divisionId) {
  const rows = await listPlayoffEligibility(divisionId);
  const current = eligibilityByPlayerNum(rows)[playerNum];
  if (!current) return null;
  return {
    player_num: playerNum,
    elig_code: current.code,
    week_key: current.weekKey,
    label: current.label,
  };
}
// ─── Team-vs-team head-to-head ─────────────────────────────────────────────
// Pure aggregation over a list of completed_matches rows (typically a
// team's own getTeamScheduleOverview().myCompleted, already fetched) --
// groups by opponent and tallies wins/losses/points. Teams are never reused
// across seasons in this schema (a fresh uuid every season), so a team's own
// match history is already scoped to exactly one season/division -- this
// never needs a season/division parameter of its own.
export function computeTeamHeadToHead(matches, teamId) {
  const byOpp = {};
  for (const m of matches) {
    if (m.team_home_id !== teamId && m.team_away_id !== teamId) continue;
    if (m.is_makeup_pending) continue; // not finished -- doesn't count toward the record yet
    const isHome = m.team_home_id === teamId;
    const oppId = isHome ? m.team_away_id : m.team_home_id;
    if (!oppId) continue;
    const oppName = isHome ? m.team_away_name : m.team_home_name;
    const myTotal = isHome ? m.team_home_total : m.team_away_total;
    const oppTotal = isHome ? m.team_away_total : m.team_home_total;
    const myPts = isHome ? m.team_home_points : m.team_away_points;
    const oppPts = isHome ? m.team_away_points : m.team_home_points;
    if (!byOpp[oppId]) byOpp[oppId] = { teamId: oppId, name: oppName, wins: 0, losses: 0, matchesPlayed: 0, myPoints: 0, oppPoints: 0 };
    const row = byOpp[oppId];
    row.matchesPlayed++;
    row.myPoints += myPts ?? 0;
    row.oppPoints += oppPts ?? 0;
    if ((myTotal ?? 0) > (oppTotal ?? 0)) row.wins++;
    else if ((oppTotal ?? 0) > (myTotal ?? 0)) row.losses++;
  }
  return Object.values(byOpp).sort((a, b) => b.matchesPlayed - a.matchesPlayed);
}

// ─── Home dashboard: player- and captain-team aggregation ────────────────────
// Include active player memberships and independently assigned captain teams.
export async function getMyTeamsOverview(profile) {
  const teamIds = [...new Set([...getActiveTeamIds(profile), ...getCaptainTeamIds(profile)])];
  if (teamIds.length === 0) return [];
  const overviews = await Promise.all(teamIds.map(id => getTeamScheduleOverview(id)));
  return overviews.filter(Boolean);
}

// Pure -- the single most recent completed match across every team from
// getMyTeamsOverview(), tagged with which team it belongs to (a multi-team
// player's matches are otherwise indistinguishable once flattened together).
export function mostRecentCompletedMatch(teamOverviews) {
  const all = (teamOverviews ?? []).flatMap(o => (o.myCompleted ?? []).map(m => ({ ...m, _teamId: o.team.id, _teamName: o.team.name })));
  if (!all.length) return null;
  return all.slice().sort((a, b) => new Date(b.confirmed_at || 0) - new Date(a.confirmed_at || 0))[0];
}

 // ─── League news ───────────────────────────────────────────────────────────
export async function listPublishedLeagueNews() {
  const { data, error } = await supabase.from("league_news")
    .select("id, title, body, published_at")
    .eq("is_published", true)
    .order("published_at", { ascending: false })
    .limit(10);
  if (error) throw error;
  return data ?? [];
}

export async function listLeagueNewsForManager() {
  const { data, error } = await supabase.from("league_news")
    .select("id, title, body, is_published, published_at, created_at, updated_at")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function saveLeagueNews(post, userId) {
  const title = String(post?.title ?? "").trim();
  const body = String(post?.body ?? "").trim();
  if (!title || !body) throw new Error("Enter both a headline and announcement.");
  const isPublished = !!post.is_published;
  const values = {
    title,
    body,
    is_published: isPublished,
    published_at: isPublished ? (post.published_at || new Date().toISOString()) : null,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  };
  let query;
  if (post.id) {
    query = supabase.from("league_news").update(values).eq("id", post.id);
  } else {
    query = supabase.from("league_news").insert({ ...values, created_by: userId });
  }
  const { data, error } = await query.select("id, title, body, is_published, published_at, created_at, updated_at").single();
  if (error) throw error;
  return data;
}

export async function deleteLeagueNews(id) {
  const { error } = await supabase.from("league_news").delete().eq("id", id);
  if (error) throw error;
  return true;
}


/**
 * Record a manager decision for an alleged Section 8.3 illegal substitution.
 * The app does not adjudicate identity or disciplinary consequences.
 */
export async function applyIllegalSubstitutionDecision(matchId, offendingSide, outcome, reason = "") {
  if (!["home", "away"].includes(offendingSide)) return { ok: false, reason: "INVALID_SIDE" };
  if (!["accept_result", "five_set_forfeit"].includes(outcome)) return { ok: false, reason: "INVALID_OUTCOME" };

  const { data: prior, error: readError } = await supabase.from("completed_matches")
    .select("id,state,team_home_total,team_away_total,team_home_points,team_away_points,correction_history,reopened_at,reopened_by,is_makeup_pending")
    .eq("id", matchId).maybeSingle();
  if (readError || !prior) return { ok: false, reason: "NOT_FOUND" };
  if (prior.is_makeup_pending) return { ok: false, reason: "MAKEUP_PENDING" };
  if (prior.state?.illegalSubstitution?.decision) return { ok: false, reason: "ALREADY_DECIDED" };

  const now = new Date().toISOString();
  const history = prior.correction_history ?? [];
  const entryBase = {
    type: "section_8_3_illegal_substitution",
    offendingSide,
    outcome,
    reason: String(reason ?? "").trim() || null,
    decidedAt: now,
  };

  if (outcome === "accept_result") {
    const { error } = await supabase.from("completed_matches").update({
      correction_history: [...history, entryBase],
      reopened_at: null,
      reopened_by: null,
    }).eq("id", matchId);
    return error ? { ok: false, reason: "SAVE_FAILED" } : { ok: true };
  }

  const sets = prior.state?.sets ?? [];
  if (sets.length !== 5) return { ok: false, reason: "MATCH_REQUIRES_FIVE_SETS" };

  const forfeitingPlayers = sets.map(s => offendingSide === "home" ? s.playerHome : s.playerAway);
  const receivingPlayers = sets.map(s => offendingSide === "home" ? s.playerAway : s.playerHome);
  if (forfeitingPlayers.some(p => !p) || receivingPlayers.some(p => !p)) {
    return { ok: false, reason: "PLAYER_DATA_INCOMPLETE" };
  }

  const forfeitedSets = buildFullMatchForfeitSets(
    { state: prior.state },
    offendingSide,
    forfeitingPlayers,
    receivingPlayers,
  );
  const nextState = {
    ...prior.state,
    sets: forfeitedSets,
    fullMatchForfeit: { forfeitingSide },
    phase: "confirm",
    illegalSubstitution: {
      section: "8.3",
      offendingSide,
      outcome,
      decidedAt: now,
    },
  };
  const { homePoints, awayPoints } = computeMatchPoints(nextState);
  const entry = {
    ...entryBase,
    priorTeamHomeTotal: prior.team_home_total,
    priorTeamAwayTotal: prior.team_away_total,
    priorTeamHomePoints: prior.team_home_points,
    priorTeamAwayPoints: prior.team_away_points,
    newTeamHomeTotal: offendingSide === "home" ? 0 : 5,
    newTeamAwayTotal: offendingSide === "away" ? 0 : 5,
  };
  const { error } = await supabase.from("completed_matches").update({
    state: nextState,
    team_home_total: entry.newTeamHomeTotal,
    team_away_total: entry.newTeamAwayTotal,
    team_home_points: homePoints,
    team_away_points: awayPoints,
    correction_history: [...history, entry],
    reopened_at: null,
    reopened_by: null,
    pending_correction: null,
  }).eq("id", matchId);
  return error ? { ok: false, reason: "SAVE_FAILED" } : { ok: true };
}

export async function getOrCreateTrackRack({ contextType, contextId, setNum = null, rackNumber = 1, gameType = "8ball", ownerProfileId, teamId = null, sharedPracticeMode = false }) {
  if (sharedPracticeMode) {
    const { data, error } = await supabase.rpc("get_or_create_shared_practice_track_rack", {
      p_context_id: contextId,
      p_set_num: setNum,
      p_rack_number: rackNumber,
      p_game_type: gameType,
    });
    if (error) throw error;
    return data;
  }

  let query = supabase.from("track_a_rack_racks").select("*")
    .eq("context_type", contextType).eq("context_id", contextId)
    .eq("rack_number", rackNumber).eq("owner_profile_id", ownerProfileId);
  if (setNum == null) query = query.is("set_num", null);
  else query = query.eq("set_num", setNum);
  const { data: existing, error: readError } = await query.maybeSingle();
  if (readError) throw readError;
  if (existing) return existing;
  const { data: preferenceRow, error: preferenceError } = await supabase.from("track_a_rack_preferences")
    .select("tracking_profile,settings,ball_identification_enabled")
    .eq("profile_id", ownerProfileId).maybeSingle();
  if (preferenceError) throw preferenceError;
  const preferences = normalizeTrackARackPreferences(preferenceRow);
  const { data, error } = await supabase.from("track_a_rack_racks").insert({
    context_type: contextType, context_id: contextId, set_num: setNum,
    rack_number: rackNumber, game_type: gameType, owner_profile_id: ownerProfileId,
    team_id: teamId,
    tracking_profile: preferences.trackingProfile,
    settings_snapshot: preferences.settings,
    ball_identification_enabled: !!preferences.settings.ballIdentification,
  }).select("*").single();
  if (error) throw error;
  return data;
}

export async function getTrackARackPreferences(profileId) {
  if (!profileId) throw new Error("A profile is required to load Track-a-Rack preferences.");
  const { data, error } = await supabase.from("track_a_rack_preferences")
    .select("profile_id,tracking_profile,settings,ball_identification_enabled,updated_at")
    .eq("profile_id", profileId).maybeSingle();
  if (error) throw error;
  return data;
}
export async function saveTrackARackPreferences(profileId, preferences) {
  if (!profileId) throw new Error("A profile is required to save Track-a-Rack preferences.");
  const { data, error } = await supabase.from("track_a_rack_preferences").upsert({
    profile_id: profileId, tracking_profile: preferences.trackingProfile,
    settings: preferences.settings, ball_identification_enabled: !!preferences.settings.ballIdentification,
    updated_at: new Date().toISOString(),
  }, { onConflict: "profile_id" }).select("profile_id,tracking_profile,settings,ball_identification_enabled,updated_at").single();
  if (error) throw error;
  return data;
}
export async function updateTrackRack(rackId, updates) {
  const { data, error } = await supabase.from("track_a_rack_racks")
    .update(updates).eq("id", rackId).select("*").single();
  if (error) throw error;
  return data;
}
