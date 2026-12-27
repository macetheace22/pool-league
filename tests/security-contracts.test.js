describe("unfinished Practice session filtering", () => {
  it("keeps open DNO matches resumable until they have a winner or completion timestamp", () => {
    const db = read("src/db.js");
    const fn = db.slice(db.indexOf("async function listParticipantPracticeGames"), db.indexOf("export async function listMyUnfinishedPracticeGames"));
    expect(fn).toContain('.is("winner", null)');
    expect(fn).toContain('.is("completed_at", null)');
    expect(fn).not.toContain('.is("dno_progression_result", null)');
    expect(db).toContain("return listParticipantPracticeGames(profileId, false);");
  });
});

import { describe, it, expect } from "vitest";
import { calculateDnoProgression } from "../src/practiceOpponentShortcuts.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");

describe("security migration contracts", () => {
  it("limits own-team removal to the authenticated manager and only ends their active membership", () => {
    const sql = read("supabase-schema-section-56-remove-own-team-membership.sql");
    expect(sql).toContain("auth.uid() is null");
    expect(sql).toContain("public.current_role_name() is distinct from 'manager'");
    expect(sql).toContain("where profile_id = auth.uid()");
    expect(sql).toContain("and ended_at is null");
    expect(sql).toContain("set ended_at = now()");
    expect(sql).toContain("revoke execute on function public.remove_own_team_membership(uuid) from public, anon");
    expect(sql).toContain("grant execute on function public.remove_own_team_membership(uuid) to authenticated");
    expect(sql.toLowerCase()).not.toContain("delete from public.rosters");
    expect(sql.toLowerCase()).not.toContain("delete from public.profile_team_memberships");
    expect(sql.toLowerCase()).not.toContain("update public.teams");
    expect(sql.toLowerCase()).not.toContain("update public.profiles");
  });

  it("keeps non-signup security-definer RPCs off the anonymous role", () => {
    const sql = read("supabase-schema-section-55-restrict-anonymous-rpc-execution.sql");
    for (const signature of [
      "can_write_practice_shot_event(uuid, text)",
      "can_write_unavailability(uuid, text)",
      "current_role_name()",
      "is_on_team(uuid)",
      "is_team_captain(uuid)",
      "is_team_member(uuid)",
      "list_linked_player_nums(text[])",
      "list_user_last_sign_ins()",
      "reopen_match_for_editing(uuid)",
      "search_profiles_by_username(text)",
      "set_own_player_number(text)",
      "set_team_captain(uuid, uuid)",
    ]) {
      expect(sql).toContain(`revoke execute on function public.${signature} from public, anon`);
      expect(sql).toContain(`grant execute on function public.${signature} to authenticated`);
    }
    for (const publicFlow of ["is_bootstrap_needed()", "is_username_taken(text)", "validate_invite_code(text)"]) {
      expect(sql).toContain(publicFlow);
    }
  });
  it("wires profile team removal to the guarded RPC and hides it from non-managers", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(admin).toContain('profile.role === "manager" && (');
    expect(admin).toContain('onClick={() => removeOwnTeam(m)}');
    expect(admin).toContain('db.removeOwnTeamMembership(membership.team_id)');
    expect(admin).toContain('showConfirm(`Remove ${teamName} from your profile?');
    expect(db).toContain('supabase.rpc("remove_own_team_membership", { p_team_id: teamId })');
  });
});


describe("manager and captain role separation", () => {
  it("preserves manager authority when captain assignments are added or claimed", () => {
    const sql = read("supabase-schema-section-77-preserve-manager-role-during-captain-assignment.sql");
    expect(sql).toContain("set role = case when role = 'manager' then 'manager' else 'captain' end");
    expect(sql).toContain("set role = case when role = 'manager' then 'manager' else 'captain' end,");
    expect(sql).toContain("public.assign_team_captain(p_team_id, p_profile_id)");
    expect(sql).toContain("public.remove_team_captain(p_team_id, v_current_captain)");
    expect(sql).toContain("revoke all on function public.set_team_captain(uuid, uuid) from public, anon");
    expect(sql).toContain("public.teams");
    expect(sql).toContain("where captain_profile_id = p_profile_id");
    expect(sql).toContain("perform public.remove_team_captain(v_team_id, p_profile_id)");
    expect(sql).toContain("revoke all on function public.assign_team_captain(uuid, uuid) from public, anon");
    expect(sql).toContain("grant execute on function public.claim_invite_code(text) to authenticated");
    expect(sql).toContain("perform set_config('app.bypass_privilege_check', 'true', true)");
    expect(sql).toContain("for update");
  });
});


describe("captain navigation follows team assignments", () => {
  it("shows Manage My Team to a manager or player with an explicit captain assignment", () => {
    const shell = read("src/Shell.jsx");
    expect(shell).toContain('item.key === "myteam"');
    expect(shell).toContain("(profile.captain_team_ids ?? []).length > 0");
  });
});


describe("unified registration and protected IBA identity linking", () => {
  it("allows an optional player number at registration while retaining server-side identity verification", () => {
    const auth = read("src/AuthContext.jsx");
    const registration = auth.slice(auth.indexOf("function RegisterScreen"), auth.indexOf("function GoogleIcon"));
    expect(registration).toContain("IBA Player Number (optional)");
    expect(auth).toContain("db.claimOwnIbaPlayerNumber");
    expect(registration).toContain("practice_only_signup: true");
    expect(registration).not.toContain("invite_code: code.trim()");
  });
  it("keeps direct player-number corrections restricted to managers and trusted claims", () => {
    const migration = read("supabase-schema-section-78-protect-player-number-linking.sql");
    expect(migration).toContain("raw_user_meta_data->>'invite_code'");
    expect(migration).not.toContain("raw_user_meta_data->>'player_num'");
    expect(migration).toContain("pg_advisory_xact_lock(118004, 1)");
    expect(migration).toContain("for update");
    expect(migration).toContain("PLAYER_NUMBER_REQUIRES_MANAGER_OR_INVITE");
    expect(migration).toContain("new.player_num := old.player_num");
    expect(migration).toContain("set_config('app.bypass_privilege_check', 'true', true)");
    expect(migration).toContain("create or replace function public.remove_player_from_team");
    expect(migration).toContain("if v_invite.code is not null then");
    const admin = read("src/AdminApp.jsx");
    expect(admin.slice(admin.indexOf("function AccountSettings"), admin.indexOf("// ─── Manage My Team"))).toContain('profile.role === "manager" && (');
  });
});


describe("self-service IBA player identity claims", () => {
  it("automatically connects only an unclaimed canonical player record with a matching account name", () => {
    const sql = read("supabase/migrations/20261216150000_self_service_iba_player_identity_claim.sql");
    expect(sql).toContain("public.claim_own_iba_player_number(p_player_num text)");
    expect(sql).toContain("auth.uid() is null");
    expect(sql).toContain("from public.players player");
    expect(sql).toContain("for update");
    expect(sql).toContain("PLAYER_NAME_MISMATCH");
    expect(sql).toContain("PLAYER_ALREADY_CLAIMED");
    expect(sql).toContain("set_config('app.bypass_privilege_check', 'true', true)");
    expect(sql).toContain("insert into public.profile_team_memberships");
    expect(sql).toContain("grant execute on function public.claim_own_iba_player_number(text) to authenticated");
  });
  it("makes entering the player's own IBA Player ID the primary Profile flow", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("claimIbaPlayerNumber");
    expect(admin).toContain("db.claimOwnIbaPlayerNumber");
    expect(db).toContain('supabase.rpc("claim_own_iba_player_number"');
  });
});

describe("division trigger search path hardening", () => {
  it("pins the trigger function search_path without changing its validation", () => {
    const sql = read("supabase-schema-section-79-harden-division-context-trigger.sql");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("if new.format is null or new.day is null then");
    expect(sql).toContain("return new;");
  });
});

describe("RLS auth.uid initplan optimization", () => {
  it("uses scalar subqueries for auth.uid() in the affected policies", () => {
    const sql = read("supabase-schema-section-80-optimize-rls-auth-initplans.sql");
    expect((sql.match(/\(select auth\.uid\(\)\)/g) || []).length).toBeGreaterThanOrEqual(9);
    expect(sql).toContain('drop policy if exists "read own profile"');
    expect(sql).toContain('drop policy if exists "log or manage own shot events"');
    expect(sql).toContain("public.can_write_practice_shot_event(context_id, player_num)");
  });
});


describe("Section 4.5 player division transfers", () => {
  it("records durable division assignments and blocks unapproved same-division roster changes", () => {
    const sql = read("supabase-schema-section-84-player-transfer-approval.sql");
    expect(sql).toContain("player_division_team_assignments");
    expect(sql).toContain("primary key (player_num, division_id)");
    expect(sql).toContain("PLAYER_TRANSFER_APPROVAL_REQUIRED");
    expect(sql).toContain("before insert or update of team_id, player_num on public.rosters");
    expect(sql).toContain("public.rosters r");
    expect(sql).toContain("has_played boolean not null default false");
    expect(sql).toContain("track_live_match_player_participation");
    expect(sql).toContain("track_completed_match_player_participation");
    expect(sql).toContain("if v_has_played then");
    expect(sql).toContain("Before the player has participated in a set");
    expect(sql).toContain("jsonb_array_length(coalesce(v_set->'racks', '[]'::jsonb)) > 0");
  });

  it("allows only receiving-team captains to request and managers to decide transfers", () => {
    const sql = read("supabase-schema-section-84-player-transfer-approval.sql");
    expect(sql).toContain("public.is_team_captain(p_to_team_id)");
    expect(sql).toContain("public.current_role_name() <> 'manager'");
    expect(sql).toContain("status in ('pending', 'approved', 'declined')");
    expect(sql).toContain("revoke all on function public.decide_player_transfer_request(uuid, boolean) from public, anon");
    expect(sql).toContain("grant execute on function public.decide_player_transfer_request(uuid, boolean) to authenticated");
    expect(sql).toContain("update public.player_division_team_assignments");
    expect(sql).toContain("delete from public.rosters");
  });

  it("routes captain roster additions through transfer requests and exposes manager decisions", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain('supabase.rpc("create_player_transfer_request"');
    expect(db).toContain('supabase.rpc("decide_player_transfer_request"');
    expect(admin).toContain("PlayerTransferRequestsTab");
    expect(admin).toContain("receiving team");
    expect(admin).toContain("League Manager for approval");
  });
});

describe("manager and captain role separation", () => {
  it("preserves manager authority when captain assignments are added or claimed", () => {
    const sql = read("supabase-schema-section-77-preserve-manager-role-during-captain-assignment.sql");
    expect(sql).toContain("set role = case when role = 'manager' then 'manager' else 'captain' end");
    expect(sql).toContain("set role = case when role = 'manager' then 'manager' else 'captain' end,");
    expect(sql).toContain("public.assign_team_captain(p_team_id, p_profile_id)");
    expect(sql).toContain("public.remove_team_captain(p_team_id, v_current_captain)");
    expect(sql).toContain("revoke all on function public.set_team_captain(uuid, uuid) from public, anon");
    expect(sql).toContain("public.teams");
    expect(sql).toContain("where captain_profile_id = p_profile_id");
    expect(sql).toContain("perform public.remove_team_captain(v_team_id, p_profile_id)");
    expect(sql).toContain("revoke all on function public.assign_team_captain(uuid, uuid) from public, anon");
    expect(sql).toContain("grant execute on function public.claim_invite_code(text) to authenticated");
    expect(sql).toContain("perform set_config('app.bypass_privilege_check', 'true', true)");
    expect(sql).toContain("for update");
  });
});


describe("captain navigation follows team assignments", () => {
  it("shows Manage My Team to a manager or player with an explicit captain assignment", () => {
    const shell = read("src/Shell.jsx");
    expect(shell).toContain('item.key === "myteam"');
    expect(shell).toContain("(profile.captain_team_ids ?? []).length > 0");
  });
});


describe("player identity linking requires trusted invites", () => {
  it("accepts an optional IBA player number only through the secure claim RPC", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("playerNum.trim()");
    expect(auth).toContain("registration-supplied IBA Player Number must be claimed");
    expect(auth).toContain("db.claimOwnIbaPlayerNumber(playerNum)");
    expect(auth).not.toContain("invite_code: code.trim()");
  });
  it("limits direct player-number corrections to managers", () => {
    const migration = read("supabase-schema-section-78-protect-player-number-linking.sql");
    expect(migration).toContain("raw_user_meta_data->>'invite_code'");
    expect(migration).not.toContain("raw_user_meta_data->>'player_num'");
    expect(migration).toContain("pg_advisory_xact_lock(118004, 1)");
    expect(migration).toContain("for update");
    expect(migration).toContain("PLAYER_NUMBER_REQUIRES_MANAGER_OR_INVITE");
    expect(migration).toContain("new.player_num := old.player_num");
    expect(migration).toContain("set_config('app.bypass_privilege_check', 'true', true)");
    expect(migration).toContain("create or replace function public.remove_player_from_team");
    expect(migration).toContain("if v_invite.code is not null then");
    const admin = read("src/AdminApp.jsx");
    expect(admin.slice(admin.indexOf("function AccountSettings"), admin.indexOf("// ─── Manage My Team"))).toContain('profile.role === "manager" && (');
  });
});


describe("division trigger search path hardening", () => {
  it("pins the trigger function search_path without changing its validation", () => {
    const sql = read("supabase-schema-section-79-harden-division-context-trigger.sql");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("if new.format is null or new.day is null then");
    expect(sql).toContain("return new;");
  });
});

describe("RLS auth.uid initplan optimization", () => {
  it("uses scalar subqueries for auth.uid() in the affected policies", () => {
    const sql = read("supabase-schema-section-80-optimize-rls-auth-initplans.sql");
    expect((sql.match(/\(select auth\.uid\(\)\)/g) || []).length).toBeGreaterThanOrEqual(9);
    expect(sql).toContain('drop policy if exists "read own profile"');
    expect(sql).toContain('drop policy if exists "log or manage own shot events"');
    expect(sql).toContain("public.can_write_practice_shot_event(context_id, player_num)");
  });
});


describe("Section 4.5 player division transfers", () => {
  it("records durable division assignments and blocks unapproved same-division roster changes", () => {
    const sql = read("supabase-schema-section-84-player-transfer-approval.sql");
    expect(sql).toContain("player_division_team_assignments");
    expect(sql).toContain("primary key (player_num, division_id)");
    expect(sql).toContain("PLAYER_TRANSFER_APPROVAL_REQUIRED");
    expect(sql).toContain("before insert or update of team_id, player_num on public.rosters");
    expect(sql).toContain("public.rosters r");
    expect(sql).toContain("has_played boolean not null default false");
    expect(sql).toContain("track_live_match_player_participation");
    expect(sql).toContain("track_completed_match_player_participation");
    expect(sql).toContain("if v_has_played then");
    expect(sql).toContain("Before the player has participated in a set");
    expect(sql).toContain("jsonb_array_length(coalesce(v_set->'racks', '[]'::jsonb)) > 0");
  });

  it("allows only receiving-team captains to request and managers to decide transfers", () => {
    const sql = read("supabase-schema-section-84-player-transfer-approval.sql");
    expect(sql).toContain("public.is_team_captain(p_to_team_id)");
    expect(sql).toContain("public.current_role_name() <> 'manager'");
    expect(sql).toContain("status in ('pending', 'approved', 'declined')");
    expect(sql).toContain("revoke all on function public.decide_player_transfer_request(uuid, boolean) from public, anon");
    expect(sql).toContain("grant execute on function public.decide_player_transfer_request(uuid, boolean) to authenticated");
    expect(sql).toContain("update public.player_division_team_assignments");
    expect(sql).toContain("delete from public.rosters");
    expect(sql).toContain("insert into public.rosters");
  });

  it("routes captain roster additions through transfer requests and exposes manager decisions", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain('supabase.rpc("create_player_transfer_request"');
    expect(db).toContain('supabase.rpc("decide_player_transfer_request"');
    expect(admin).toContain("PlayerTransferRequestsTab");
    expect(admin).toContain("receiving team");
    expect(admin).toContain("League Manager for approval");
  });
});

describe("Section 8.1 roster history preservation", () => {
  it("includes durable 8-ball break tracking schema and explicit Data API grants", () => {
    const sql = read("supabase-schema-section-86-8ball-break-tracking.sql");
    expect(sql).toContain("is_eight_ball_break boolean not null default false");
    expect(sql).toContain("balls_made_on_break integer");
    expect(sql).toContain("balls_made_on_break >= 0 and balls_made_on_break <= 8");
    expect(sql).toContain("grant select, insert, update, delete on table public.shot_events to authenticated");
  });

  it("preserves former roster membership and reads player team history from its ledger", () => {
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    const db = read("src/db.js");
    expect(sql).toContain("create table if not exists public.player_team_roster_history");
    expect(sql).toContain("track_player_team_roster_history");
    expect(sql).toContain("first_added_at timestamptz not null default now()");
    expect(sql).toContain("last_seen_at timestamptz not null default now()");
    expect(sql).toContain("grant select on public.player_team_roster_history to authenticated");
    expect(db).toContain('.from("player_team_roster_history")');
  });
});

describe("Section 8.1 import retains official roster and player history", () => {  it("uses the shared reconciliation RPC and does not remove unchanged roster rows", () => {
    const db = read("src/db.js");
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    expect(db).toContain('supabase.rpc("sync_imported_team_rosters"');
    expect(sql).toContain("perform public.remove_player_from_team(v_removed.team_id, v_removed.player_num)");
    expect(sql).toContain("on conflict (team_id, player_num) do nothing");
    expect(sql).not.toContain("delete from public.rosters where team_id = any(v_team_ids)");
  });

  it("keeps historical roster membership readable and independent of current roster rows", () => {
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    const db = read("src/db.js");
    expect(sql).toContain("create table if not exists public.player_team_roster_history");
    expect(sql).toContain("track_player_team_roster_history");
    expect(sql).toContain("grant select on public.player_team_roster_history to authenticated");
    expect(sql).toContain("player_division_team_assignments");
    expect(sql).not.toContain("delete from public.completed_matches");
    expect(db).toContain('.from("player_team_roster_history")');
  });
});

describe("Section 8.1 roster window and import safeguards", () => {
  it("keeps Week 6 captain lock, final-four and postseason freezes, and the restricted six-player limit", () => {
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    expect(sql).toContain("ROSTER_CHANGES_MANAGER_ONLY");
    expect(sql).toContain("ROSTER_CHANGES_FROZEN");
    expect(sql).toContain("v_roster_limit := 6");
    expect(sql).toContain("v_roster_limit integer := 8;");
    expect(sql).toContain("v_last_regular_week - 3");
    expect(sql).toContain("sw.is_playoff = true");
    expect(sql).toContain("create or replace function public.can_captain_change_roster");
    expect(sql).toContain("return false;");
  });

  it("allows the official manager import to reconcile published rosters without disabling Section 84", () => {
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    const transfer = read("supabase-schema-section-84-player-transfer-approval.sql");
    expect(sql).toContain("public.current_role_name() is distinct from 'manager'");
    expect(sql).toContain("set_config('app.official_iba_roster_import', 'true', true)");
    expect(sql).toContain("ROSTER_IMPORT_INCOMPLETE_DIVISION");
    expect(sql).toContain("coalesce(expected.is_bye, false) = false");
    expect(sql).toContain("ROSTER_IMPORT_PLAYER_ON_MULTIPLE_TEAMS");
    expect(sql).toContain("ROSTER_LIMIT_EIGHT");
    expect(sql).toContain("'overSixTeams'");
    expect(transfer).toContain("PLAYER_TRANSFER_APPROVAL_REQUIRED");
    expect(transfer).toContain("if v_has_played then");
  });
});


describe("Section 8.1 automatic roster routing and history refresh", () => {
  it("fails closed when automatic reports contain unmatched or ambiguous team numbers", () => {
    const db = read("src/db.js");
    const auto = read("src/ibaAutoSync.js");
    expect(db).toContain("weekTag?.unmatchedTeamNums");
    expect(db).toContain("weekTag?.ambiguousTeamNums");
    expect(auto).toContain("const unmatchedTeamNums = Object.keys(parsed.rosters || {}).filter");
    expect(auto).toContain("unmatchedTeamNums,");
    expect(auto).toContain("ambiguousTeamNums,");
  });

  it("backfills former affiliations from completed-match participation and refreshes current imports", () => {
    const sql = read("supabase-schema-section-85-authoritative-roster-import.sql");
    expect(sql).toContain("Completed matches recover prior team associations");
    expect(sql).toContain("cm.team_home_id");
    expect(sql).toContain("cm.team_away_id");
    expect(sql).toContain("playerHome");
    expect(sql).toContain("playerAway");
    expect(sql).toContain("Refresh the last-seen timestamp for every player");
    expect(sql).toContain("last_seen_at = greatest");
  });
});


describe("Section 8.3 illegal substitution decision path", () => {
  it("records the manager decision and preserves the existing five-set forfeit model", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain("applyIllegalSubstitutionDecision");
    expect(db).toContain("section_8_3_illegal_substitution");
    expect(db).toContain("five_set_forfeit");
    expect(db).toContain("buildFullMatchForfeitSets");
    expect(db).toContain("computeMatchPoints(nextState)");
    expect(admin).toContain("Illegal Substitution");
    expect(admin).toContain("League Management decision");
    expect(admin).toContain("accept_result");
    expect(admin).toContain("five_set_forfeit");
  });
});


describe("Practice data persistence", () => {
  it("stores practice configuration in typed columns rather than target_config JSON", () => {
    const practice = read("src/Practice.jsx");
    const sql = read("supabase-schema-practice-data.sql");

    expect(practice).toContain("my_target:");
    expect(practice).toContain("opponent_target:");
    expect(practice).toContain("target_games:");
    expect(practice).toContain("table_size_feet:");
    expect(practice).not.toContain("target_config:");

    expect(sql).toContain("add column if not exists my_target integer");
    expect(sql).toContain("add column if not exists opponent_target integer");
    expect(sql).toContain("add column if not exists target_games integer");
    expect(sql).toContain("add column if not exists table_size_feet numeric(4,1)");
    expect(sql).toContain("update public.practice_games");
    expect(sql).toContain("set target_config = '{}'::jsonb");
  });

  it("uses the supported 7/8/9-foot practice table-size options", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('<option value="7">7 feet</option>');
    expect(practice).toContain('<option value="8">8 feet</option>');
    expect(practice).toContain('<option value="9">9 feet</option>');
    expect(practice).toContain("Select the table size");
    expect(practice).not.toContain('step="0.1"');
  });
});


describe("Practice game result persistence", () => {
  it("stores individual results relationally and synchronizes session totals", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const sql = read("supabase-schema-practice-game-results.sql");
    expect(practice).toContain("db.recordPracticeGameResult");
    expect(practice).toContain("db.undoLastPracticeGameResult");
    expect(practice).toContain("db.listPracticeGameResults");
    expect(practice).toContain("Record Rack Win");
    expect(practice).not.toContain("game_log:");
    expect(practice).toContain("function practiceSessionSnapshot(session)");
    expect(practice).toContain("gameLog, myScore, opponentScore, myPts, oppPts, winner, completedAt");
    expect(db).toContain('from("practice_game_results")');
    expect(db).toContain("record_practice_game_result");
    expect(db).toContain("undo_last_practice_game_result");
    expect(sql).toContain("create table if not exists public.practice_game_results");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("grant select, insert, update, delete on public.practice_game_results to authenticated");
    expect(sql).toContain("create or replace function public.record_practice_game_result");
    expect(sql).toContain("create or replace function public.undo_last_practice_game_result");
    expect(sql).toContain("drop column if exists game_log");
  });
  it("records point scores for 8-ball and one winner-only row per other rack", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("Number.isInteger(my)");
    expect(practice).toContain('saveGameResult({ myPoints: my, oppPoints: opp');
    expect(practice).toContain('saveGameResult({ gameWinner: who })');
  });
});


describe("Practice active-session finalization", () => {
  it("shows a generic Home notice for open Practice matches and keeps detailed resume cards in Practice", () => {
    const active = read("src/ActiveSessionContext.jsx");
    const practice = read("src/Practice.jsx");
    expect(active).toContain("Open Practice Matches");
    expect(active).toContain("You have one or more Practice matches in progress.");
    expect(active).toContain('navigate("/practice")');
    expect(active).not.toContain('aria-label="End practice session"');
    expect(active).not.toContain('db.finishPracticeGame(gameId)');
    expect(practice).toContain("Resume Practice");
  });

  it("guards result writes against same-render rapid repeats", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("const savingResultRef = useRef(false);");
    expect(practice).toContain("if (savingResultRef.current) return null;");
    expect(practice).toContain("savingResultRef.current = true;");
    expect(practice).toContain("savingResultRef.current = false;");
  });
});


describe("practice session rating retention and discard", () => {
  it("preserves the saved player rating when returning to practice setup", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('session.myRating != null && session.myRating !== ""');
    expect(practice).toContain("setSession(current => current?.myRating != null && current.myRating !== \"\"");
  });

  it("discards only unfinished practice games for an authorized participant and their dependent rows", () => {
    const sql = read("supabase/migrations/20261202170000_shared_unfinished_practice_discard.sql");
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    expect(sql).toContain("created_by = (select auth.uid())");
    expect(sql).toContain("or shared_with_profile_id = (select auth.uid())");
    expect(sql).toContain("A completed practice match cannot be discarded");
    expect(sql).toContain("not exists (");
    expect(sql).toContain("delete from public.shot_events");
    expect(sql).toContain("context_type = 'practice_game'");
    expect(sql).toContain("delete from public.practice_game_results");
    expect(sql).toContain("delete from public.practice_games");
    expect(sql).toContain("grant execute on function public.discard_practice_game(uuid) to authenticated");
    expect(db).toContain('supabase.rpc("discard_practice_game"');
    expect(practice).toContain('if (phase === "skillsplay")');
    expect(practice).toContain("Discard Practice");
    expect(practice).toContain("showConfirm(");
  });


  it("keeps destructive unfinished-match actions out of landing and history lists", () => {
    const practice = read("src/Practice.jsx");
    const migration = read("supabase/migrations/20261202170000_shared_unfinished_practice_discard.sql");
    const landing = practice.slice(practice.indexOf("function LandingStep"), practice.indexOf("// ─── Step 1: practice type"));
    const play = practice.slice(practice.indexOf("function PlayStep"), practice.indexOf("// ─── Step 6"));
    expect(migration).toContain("shared_with_profile_id = (select auth.uid())");
    expect(landing).not.toContain("onDeleteIncomplete");
    expect(landing).not.toContain("Discard unfinished match");
    expect(landing).not.toContain("Delete entire Double or Nothing history");
    expect(practice).toContain("Discard Practice");
    expect(practice).toContain("await db.discardPracticeGame(session.gameId)");
    expect(play).toContain("Delete Entire Double or Nothing History");
  });});


describe("IBA schedule TBD participant readback", () => {
  it("preserves both home-side and away-side TBD codes when loading saved schedules", () => {
    const db = read("src/db.js");
    const listSchedule = db.slice(db.indexOf("export async function listSchedule"), db.indexOf("// parsedWeeks:", db.indexOf("export async function listSchedule")));
    expect(listSchedule).toContain("homeTbdCode: p.home_tbd_code ?? null");
    expect(listSchedule).toContain("awayTbdCode: p.away_tbd_code ?? null");
  });
});


describe("unified account registration onboarding", () => {
  it("keeps Google sign-in first and makes email sign-in and registration clear", () => {
    const auth = read("src/AuthContext.jsx");
    const login = auth.slice(auth.indexOf("function LoginScreen"), auth.indexOf("function RegisterScreen"));
    expect(login.indexOf("Continue with Google")).toBeLessThan(login.indexOf("<Label>Email</Label>"));
    expect(login).toContain("Create a New Account");
    expect(login).toContain("New to the IBA Pool App?");
  });

  it("uses one registration form with optional IBA Player Number and no invite-code path", () => {
    const auth = read("src/AuthContext.jsx");
    const registration = auth.slice(auth.indexOf("function RegisterScreen"), auth.indexOf("function GoogleIcon"));
    expect(registration).toContain("Create Your Account");
    expect(registration).toContain("IBA Player Number (optional)");
    expect(registration).toContain("practice_only_signup: true");
    expect(auth).toContain("db.claimOwnIbaPlayerNumber");
    expect(registration).not.toContain("Invite Code");
    expect(registration).not.toContain("Continue without an IBA code");
    expect(registration).toContain("After email confirmation, finish your profile name");
  });

  it("retains the existing secure IBA identity claim and account connection controls", () => {
    const auth = read("src/AuthContext.jsx");
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(auth).toContain("pendingIbaClaimRef");
    expect(db).toContain('rpc("claim_own_iba_player_number"');
    expect(admin).toContain("This is your league-wide player identity");
    expect(admin).toContain("CONNECT WITH A PLAYER");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("Connect Account");
    expect(db).toContain("submitAccountConnection");
  });
});

describe("unified Account Code connection workflow", () => {
  it("uses one unified Profile area for account connection and optional IBA identity verification", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(db).toContain('rpc("submit_account_connection"');
    expect(admin).toContain("CONNECT WITH A PLAYER");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("Connect Account");
    expect(migration).toContain("public.submit_account_connection");
    expect(migration).toContain("public.preview_account_connection_history");
  });

  it("keeps Account Code connection controls in Identity & Connections, not Practice setup", () => {
    const practice = read("src/Practice.jsx");
    const admin = read("src/AdminApp.jsx");
    expect(practice).not.toContain("Connect another player");
    expect(practice).not.toContain("Your Account Code");
    expect(practice).not.toContain("Enter their Account Code");
    expect(admin).toContain("CONNECT WITH A PLAYER");
  });

  it("retires the split Practice identity and claim-code workflow", () => {
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    const admin = read("src/AdminApp.jsx");
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    for (const obsolete of [
      "requestPracticeOpponentLink", "listPracticeOpponentLinkRequests",
      "createPracticeOpponentClaimCode", "redeemPracticeOpponentClaimCode",
      "respondPracticeOpponentLink", "cancelPracticeOpponentLinkRequest",
      "redeemAccountLinkCode", "createPracticePlayerInviteCode",
    ]) {
      expect(db).not.toContain(obsolete);
      expect(practice).not.toContain(obsolete);
      expect(admin).not.toContain(obsolete);
    }
    expect(migration).toContain("drop table if exists public.practice_opponent_link_requests cascade");
    expect(migration).toContain("drop table if exists public.practice_opponent_claim_codes cascade");
    expect(migration).toContain("drop trigger if exists share_practice_history_after_player_link on public.profiles");
  });

  it("keeps the single grouped history decision inside the pending connection task", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(admin).toContain("Review older Practice history");
    expect(admin).toContain("task.history_preview ?? []");
    expect(admin).toContain("Select only the identity groups you approve sharing");
    expect(db).toContain("approveAccountConnectionHistoryGroups(connectionId, identityKeys = [])");
    expect(migration).toContain("p_share_history boolean default false");
    expect(migration).not.toContain("practice_history_link_confirmations");
    expect(migration).not.toContain("history_pending_for");
  });
});

describe("participant-ledger Practice history visibility", () => {
  it("uses participant identity and explicit history consent for shared Practice reads", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("create table if not exists public.practice_match_participants");
    expect(migration).toContain("history_shared_at is not null");
    expect(migration).toContain("practice_games_select_participant");
    expect(migration).toContain("practice_game_results_select_shared");
    expect(migration).toContain("public.can_write_practice_shot_event");
  });

  it("loads completed and unfinished games from the participant ledger", () => {
    const db = read("src/db.js");
    const start = db.indexOf("async function listParticipantPracticeGames");
    const end = db.indexOf("export async function getPracticeExportData", start);
    const fn = db.slice(start, end);
    expect(fn).toContain('from("practice_match_participants")');
    expect(fn).toContain('.eq("profile_id", profileId)');
    expect(fn).toContain('from("practice_games")');
    expect(fn).toContain('"list_practice_match_participants"');
    expect(fn).not.toContain('.eq("linked_profile_id", profileId)');
  });
});


describe("Section 105 account full names and identity validation", () => {
  it("requires first and last name at signup and validates optional IBA identity claims", () => {
    const auth = read("src/AuthContext.jsx");
    const db = read("src/db.js");
    const sql = read("supabase-schema-section-105-account-full-names-and-identity-validation.sql");
    expect(auth).toContain("First and last name are required.");
    expect(auth).toContain("first_name: firstName.trim()");
    expect(auth).toContain("last_name: lastName.trim()");
    expect(auth).toContain("pendingIbaClaimRef");
    expect(db).toContain('rpc("claim_own_iba_player_number"');
    expect(sql).toContain("v_account_name_normalized is distinct from v_iba_name_normalized");
    expect(sql).toContain("alter table public.profiles");
    expect(sql).toContain("add column if not exists first_name text");
    expect(sql).toContain("add column if not exists last_name text");
    expect(sql).toContain("PLAYER_NAME_MISMATCH");
    expect(sql).toContain("before insert or update of first_name, last_name, player_num");
  });

  it("enforces the canonical IBA name when a player number is attached to a profile", () => {
    const sql = read("supabase-schema-section-105-account-full-names-and-identity-validation.sql");
    expect(sql).toContain("before insert or update of first_name, last_name, player_num");
    expect(sql).toContain("from public.players player");
    expect(sql).toContain("v_account_name_normalized is distinct from v_iba_name_normalized");
    expect(sql).toContain("new.player_num is distinct from old.player_num");
    expect(sql).toContain("revoke all on function public.validate_profile_full_name() from public, anon, authenticated");
  });

  it("allows account-name edits after an IBA player number has been verified", () => {
    const migration = read("supabase/migrations/20261217100000_identity_claim_name_editability.sql");
    expect(migration).toContain("new.player_num is distinct from old.player_num");
    expect(migration).toContain("drop function if exists public.create_practice_player_invite_code(text)");
    expect(migration).not.toContain("delete from public.invite_codes");
  });

  it("removes legacy Practice identity triggers while retaining official IBA name validation", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const identitySql = read("supabase-schema-section-105-account-full-names-and-identity-validation.sql");
    expect(identitySql).toContain("PLAYER_NAME_MISMATCH");
    expect(migration).toContain("drop trigger if exists validate_practice_opponent_link_names on public.practice_opponents");
    expect(migration).toContain("drop function if exists public.validate_practice_opponent_link_names()");
    expect(migration).toContain("public.preview_account_connection_history");
    expect(migration).toContain("drop table if exists public.practice_opponent_link_requests cascade");
    expect(migration).toContain("drop function if exists public.validate_practice_opponent_link_names()");
  });

  it("uses participant names for shared history without rewriting saved match rows", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(migration).toContain("public.list_practice_match_participants");
    expect(migration).toContain("first_name");
    expect(db).toContain('"list_practice_match_participants"');
    expect(db).toContain("toViewerPracticeGame(game, profileId");
    expect(read("src/practiceHistory.js")).toContain('opponent_name: other?.display_name ?? safeStoredOpponentName ?? "Opponent"');
    expect(admin).not.toContain("respondToPracticeLinkRequest");
    expect(db).not.toContain(".update({ opponent_name:");
  });

  it("lets existing users complete their profile name and handles server-side name mismatch", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(admin).toContain("Save Full Name");
    expect(admin).toContain("db.updateOwnFullName(profile.id, firstName.trim(), lastName.trim())");
    expect(admin).toContain("PLAYER_NAME_MISMATCH");
    expect(db).toContain("first_name: firstName, last_name: lastName");
  });
});

describe("full-name player lookup and empty stats cards", () => {
  it("searches and displays players by their full canonical IBA name", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(db).toContain('.select("num, name, nickname")');
    expect(db).toContain('.ilike("name", `%${query.trim()}%`)');
    expect(admin).toContain("Search by first or last name…");
    expect(admin).toContain("{p.name}{p.nickname ? ` \"${p.nickname}\"` : \"\"}");
  });

  it("places account connection and optional IBA verification together in Profile", () => {
    const practice = read("src/Practice.jsx");
    const admin = read("src/AdminApp.jsx");
    expect(practice).not.toContain("Claim a Practice Identity");
    expect(practice).not.toContain("Practice Identity Requests");
    expect(practice).not.toContain("Claim a Practice Identity");
    expect(admin).toContain("Identity &amp; Connections");
    expect(admin).toContain("CONNECT WITH A PLAYER");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("Practice-only players can ignore this section.");
    expect(admin).not.toContain("Create Linking Codes");
    expect(admin).not.toContain("Redeem a Linking Code");
    expect(practice).not.toContain('> · Linked</span>');
  });

  it("uses the unified Practice opponent selector with shared history totals", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    expect(practice).not.toContain("Search your league players and previous Practice opponents together.");
    expect(practice).not.toContain("Search by first or last name");
    expect(practice).not.toContain("sortField");
    expect(practice).toContain("ap.first.localeCompare(bp.first");
    expect(practice).toContain("const pickPerson = (person) =>");
    expect(practice).not.toContain("sourceLabel: [");
    expect(practice).not.toContain("{person.sourceLabel}");
    expect(practice).toContain("practiceOpponentNet(history,");
    expect(practice).toContain("{formatNetWinnings(person.net)}");
    expect(db).toContain('supabase.rpc("list_my_practice_opponents_with_names")');
  });

  it("does not render empty Track a Rack or unavailable Tournament Statistics cards", () => {
    const admin = read("src/AdminApp.jsx");
    expect(admin).not.toContain("No Track a Rack shots have been recorded yet for this play type.");
    expect(admin).not.toContain("Tournament tracking is not available yet.");
    expect(admin).toContain("{rawEvents && (");
  });
});


describe("manual Practice opponent full names", () => {
  it("creates and validates a full-name manual Practice opponent", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    expect(practice).toContain("const first = manualFirstName.trim();");
    expect(practice).toContain("const last = manualLastName.trim();");
    expect(practice).toContain("if (!first || !last)");
    expect(practice).toContain("const exactLeagueMatches = await db.searchPlayers");
    expect(practice).toContain("That person is already a league player. Select them from the list above instead.");
    expect(practice).toContain("db.findOrCreatePracticeOpponent(profile.id, first, last)");
    expect(practice).toContain("opponentName: o.name");
    expect(db).toContain("export async function findOrCreatePracticeOpponent(profileId, firstName, lastName)");
    expect(db).toContain("const fullName = [trimmedFirstName, trimmedLastName].filter(Boolean).join(\" \")");
  });

  it("lets users correct older manual opponent names and historical Practice labels", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const sql = read("supabase-schema-section-107-edit-manual-practice-opponent-full-names.sql");
    expect(practice).toContain("beginEditOpponent");
    expect(practice).toContain("db.updatePracticeOpponentName(editingOpponentId, editFirstName, editLastName)");
    expect(db).toContain('supabase.rpc("update_my_practice_opponent_name"');
    expect(sql).toContain("security invoker");
    expect(sql).toContain("and created_by = (select auth.uid())");
    expect(sql).toContain("set opponent_name = v_full_name");
    expect(sql).toContain("grant execute on function public.update_my_practice_opponent_name(uuid, text, text) to authenticated");
  });
});

describe("Section 102 seasonal tournament bracket persistence", () => {
  it("creates separate season-wide tournament, entry, and match records with RLS and manager-only confirmation", () => {
    const sql = read("supabase-schema-section-102-seasonal-tournament-brackets.sql");
    expect(sql).toContain("create table if not exists public.seasonal_tournaments");
    expect(sql).toContain("create table if not exists public.seasonal_tournament_entries");
    expect(sql).toContain("create table if not exists public.seasonal_tournament_matches");
    expect(sql).toContain("alter table public.seasonal_tournaments enable row level security");
    expect(sql).toContain("alter table public.seasonal_tournament_entries enable row level security");
    expect(sql).toContain("alter table public.seasonal_tournament_matches enable row level security");
    expect(sql).toContain("revoke all on public.seasonal_tournaments from public, anon, authenticated");
    expect(sql).toContain("grant select on public.seasonal_tournaments to authenticated");
    expect(sql).toContain("public.current_role_name()) is distinct from 'manager'");
    expect(sql).toContain("grant execute on function public.create_seasonal_tournament(uuid, text, jsonb, jsonb, uuid)");
    expect(sql).toContain("to authenticated;");
    expect(sql).toContain("TOURNAMENT_ALREADY_EXISTS");
    expect(sql).toContain("FIRST_ROUND_ENTRIES_MUST_APPEAR_EXACTLY_ONCE");
  });

  it("uses the confirmed bracket builder and RPC rather than mutating division playoff records", () => {
    const db = read("src/db.js");
    const seeding = read("src/seasonalTournamentSeeding.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain("buildSeasonalTournamentBracket(tournamentType, orderedTeams)");
    expect(db).toContain('supabase.rpc("create_seasonal_tournament"');
    expect(db).toContain('supabase.from("seasonal_tournament_matches")');
    expect(admin).toContain("Confirm & Create Bracket");
    expect(admin).toContain("db.createSeasonalTournament(seasonId, type, drafts[type])");
    expect(seeding).toContain("export function buildSeasonalTournamentBracket");
    expect(admin).toContain("seedCategorySource: \"manager_verified\"");
  });
});


describe("seasonal tournament bracket security contracts", () => {
  it("uses invoker permissions and manager-only row policies for seasonal bracket writes", () => {
    const sql = read("supabase-schema-section-102-seasonal-tournament-brackets.sql");
    expect(sql).toContain("alter table public.seasonal_tournaments enable row level security");
    expect(sql).toContain("alter table public.seasonal_tournament_entries enable row level security");
    expect(sql).toContain("alter table public.seasonal_tournament_matches enable row level security");
    expect(sql).toContain("security invoker");
    expect(sql).not.toContain("security definer");
    expect(sql).toContain("revoke all on function public.create_seasonal_tournament");
    expect(sql).toContain("grant execute on function public.create_seasonal_tournament");
    expect(sql).toContain("seasonal_tournaments_manager_insert");
    expect(sql).toContain("seasonal_tournament_entries_manager_insert");
    expect(sql).toContain("seasonal_tournament_matches_manager_insert");
    expect(sql).toContain("confirmed_by = (select auth.uid())");
    expect(sql).toContain("CHAMPION_CANNOT_BE_PRESELECTED");
    expect(sql).toContain("TOURNAMENT_ALREADY_EXISTS");
    expect(sql).toContain("FIRST_ROUND_ENTRIES_MUST_APPEAR_EXACTLY_ONCE");
  });

  it("keeps seasonal bracket creation read/write operations behind the manager review workflow", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain('supabase.rpc("create_seasonal_tournament"');
    expect(db).toContain('supabase.from("seasonal_tournament_entries")');
    expect(db).toContain('supabase.from("seasonal_tournament_matches")');
    expect(admin).toContain("Confirm & Create Bracket");
    expect(admin).toContain("db.createSeasonalTournament(seasonId, type, drafts[type])");
    expect(admin).toContain("The saved seed order and bracket are retained");
  });
});


describe("Section 103 seasonal tournament source invalidation", () => {
  it("flags unfinished seasonal brackets for manager review when official standings or playoff records change", () => {
    const sql = read("supabase-schema-section-103-invalidate-seasonal-tournaments-on-source-change.sql");
    expect(sql).toContain("status in ('confirmed', 'in_progress', 'needs_review', 'completed', 'cancelled')");
    expect(sql).toContain("review_required_at");
    expect(sql).toContain("review_reason");
    expect(sql).toContain("after insert or update or delete on public.playoff_matches");
    expect(sql).toContain("after insert or update or delete on public.standings_adjustments");
    expect(sql).toContain("status in ('confirmed', 'in_progress')");
    expect(sql).toContain("security definer");
    expect(sql).toContain("create policy seasonal_tournaments_manager_update");
    expect(sql).toContain("grant update (status, review_required_at, review_reason)");
  });

  it("does not rewrite or delete saved seasonal tournament matches during invalidation", () => {
    const sql = read("supabase-schema-section-103-invalidate-seasonal-tournaments-on-source-change.sql");
    expect(sql).not.toMatch(/update public\\.seasonal_tournament_matches/i);
    expect(sql).not.toMatch(/delete from public\\.seasonal_tournament_matches/i);
    const admin = read("src/AdminApp.jsx");
    expect(admin).toContain("Manager review required");
    expect(admin).toContain("The saved bracket and all recorded results remain unchanged");
    expect(admin).toContain("Reconciliation must be explicitly approved by the manager");
  });

  it("uses the canonical playoff match records regardless of whether results were imported or live-scored", () => {
    const db = read("src/db.js");
    expect(db).toContain('supabase.from("playoff_matches").update({ winner_team_id: winnerTeamId, winner_seed: winnerSeed })');
    expect(db).toContain("advancePlayoffBracket(schedulePairingId, winnerTeamId)");
    expect(db).toContain('supabase.from("completed_matches").insert(row)');
  });
});


describe("Section 104 manager-approved seasonal tournament reconciliation", () => {
  it("requires a manager and a flagged tournament before reconciling", () => {
    const sql = read("supabase-schema-section-104-manager-approved-seasonal-tournament-reconciliation.sql");
    expect(sql).toContain("public.reconcile_seasonal_tournament");
    expect(sql).toContain("public.current_role_name()) is distinct from 'manager'");
    expect(sql).toContain("TOURNAMENT_DOES_NOT_REQUIRE_REVIEW");
    expect(sql).toContain("NO_QUALIFIED_TEAMS");
    expect(sql).toContain("grant execute on function public.reconcile_seasonal_tournament(uuid, jsonb, jsonb)");
  });

  it("preserves completed and in-progress matches and rejects incompatible historical changes", () => {
    const sql = read("supabase-schema-section-104-manager-approved-seasonal-tournament-reconciliation.sql");
    expect(sql).toContain("status in ('completed', 'in_progress')");
    expect(sql).toContain("RECORDED_MATCH_PARTICIPANTS_CHANGED");
    expect(sql).toContain("QUALIFIED_ENTRIES_CHANGED_AFTER_RESULTS_RECORDED");
    expect(sql).toContain("RECORDED_WINNER_CONFLICTS_WITH_PROPOSED_BRACKET");
    expect(sql).toContain("saved.status not in ('completed', 'in_progress')");    expect(sql).toContain("review_required_at = null");
  });

  it("uses a transactional RPC and an explicit manager approval in the admin review", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    expect(db).toContain('supabase.rpc("reconcile_seasonal_tournament"');
    expect(db).toContain("export async function reconcileSeasonalTournament");
    expect(admin).toContain("Approve & Reconcile Bracket");
    expect(admin).toContain("showConfirm(");
    expect(admin).toContain("db.reconcileSeasonalTournament(saved.id, type, drafts[type])");
    expect(admin).toContain("Completed and in-progress matches and their results will be preserved");
    expect(admin).toContain("plan?.requiresReview");
  });
});


describe("Practice opponent active-session guard", () => {
  it("blocks selecting an opponent with either an unfinished match or an active DNO progression", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("activeDnoResumes={activeDnoResumes ?? []}");
    expect(practice).toContain("const getActiveDnoForPerson = (person) => (activeDnoResumes ?? []).find(item => {");
    expect(practice).toContain("item.opponentPlayerNum ?? progression.opponent_player_num");
    expect(practice).toContain("String(progression.opponent_id ?? \"\")");
    expect(practice).toContain("if (openMatch || activeDno)");
    expect(practice).toContain("You already have an open Practice match against");
  });
});

describe("Practice landing navigation intent", () => {
  it("does not reapply the home query when the active Practice phase changes", () => {
    const practice = read("src/Practice.jsx");
    const start = practice.indexOf('const params = new URLSearchParams(location.search);');
    const end = practice.indexOf('const activatePracticeSession', start);
    const navigationEffect = practice.slice(start, end);
    expect(navigationEffect).toContain('if (params.get("home") === "1")');
    expect(navigationEffect).toContain('}, [location.search]);');
    expect(navigationEffect).not.toContain('}, [location.search, phase]);');
  });
});

describe("unfinished Practice session recovery query", () => {
  it("orders unfinished practice games by the existing played_at column", () => {
    const db = read("src/db.js");
    const start = db.indexOf("export async function listMyUnfinishedPracticeGames");
    const end = db.indexOf("\n}\n", start);
    const query = db.slice(start, end);
    expect(query).toContain("listParticipantPracticeGames(profileId, false)");
    expect(query).not.toContain('.order("created_at"');
  });
});




  it("refreshes unfinished practice sessions while the Practice landing page remains open", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("refreshSharedSessions");
    expect(practice).toContain("setInterval(refreshSharedSessions, 10000)");
    expect(practice).toContain('window.addEventListener("focus", refreshSharedSessions)');
    expect(practice).toContain('document.addEventListener("visibilitychange", refreshSharedSessions)');
  });describe("Section 108 shared Practice sessions", () => {
  it("shares only newly created opponent sessions with a confirmed linked account", () => {
    const sql = read("supabase-schema-section-108-shared-practice-sessions.sql");
    expect(sql).toContain("add column if not exists shared_with_profile_id");
    expect(sql).toContain("new.shared_with_profile_id := null");
    expect(sql).toContain("public.practice_opponents");
    expect(sql).toContain("join public.profiles profile on profile.id = opponent.linked_profile_id");
    expect(sql).toContain("profile.player_num = new.opponent_player_num");
    expect(sql).toContain("new.created_by is distinct from (select auth.uid())");
    expect(sql).toContain("create policy \"read shared practice games\"");
    expect(sql).toContain("create policy \"read shared practice game results\"");
  });

  it("allows both session participants to record and undo results without exposing creator-oriented scores", () => {
    const sql = read("supabase-schema-section-108-shared-practice-sessions.sql");
    expect(sql).toContain("shared_with_profile_id = (select auth.uid())");
    expect(sql).toContain("v_is_shared_viewer := v_parent.created_by <> (select auth.uid())");
    expect(sql).toContain("v_my_points := p_opponent_points");
    expect(sql).toContain("v_winner := case when v_winner = 'me' then 'opponent' else 'me' end");
    expect(sql).toContain("create or replace function public.undo_last_practice_game_result");
    expect(sql).toContain("create or replace function public.finish_practice_game");
    expect(sql).toContain("revoke all on function public.record_practice_game_result");
    expect(sql).toContain("grant execute on function public.record_practice_game_result");
  });

  it("keeps discard and existing private practice sessions creator-owned", () => {
    const sql = read("supabase-schema-section-108-shared-practice-sessions.sql");
    expect(sql).not.toContain("create policy \"delete shared practice games\"");
    expect(sql).toContain("new.shared_with_profile_id := null");
    expect(sql).toContain("protect_practice_game_shared_participant");
    expect(sql).toContain("Practice session ownership and sharing cannot be changed after creation");
    const db = read("src/db.js");
    expect(db).toContain('.eq("created_by", profileId).select().single()');
    expect(db).toContain('supabase.rpc("discard_practice_game"');
  });

  it("lists shared unfinished and completed sessions for the invited participant and reverses their perspective", () => {
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    const history = read("src/practiceHistory.js");
    const participantLoader = db.slice(db.indexOf("async function listParticipantPracticeGames"), db.indexOf("export async function getPracticeExportData"));
    expect(participantLoader).toContain('from("practice_match_participants")');
    expect(participantLoader).toContain('"list_practice_match_participants"');
    expect(participantLoader).toContain("toViewerPracticeGame(game, profileId");
    expect(history).toContain("my_score: game.opponent_score");
    expect(history).toContain("opponent_player_num: owner.player_num");
    expect(practice).toContain("viewerIsSharedParticipant");
    expect(practice).toContain('session.viewerPerspective === "shared" ? "linked" : "creator"');
    expect(practice).toContain("await db.finishPracticeGame(session.gameId)");
  });

  it("backfills only unfinished sessions with an already confirmed opponent identity", () => {
    const sql = read("supabase-schema-section-109-backfill-confirmed-unfinished-practice-sharing.sql");
    expect(sql).toContain("game.shared_with_profile_id is null");
    expect(sql).toContain("game.completed_at is null");
    expect(sql).toContain("game.winner is null");
    expect(sql).toContain("game.opponent_id = opponent.id");
    expect(sql).toContain("opponent.linked_profile_id is not null");
    expect(sql).toContain("game.created_by = opponent.created_by");
  });
  it("keeps manager impersonation server-authorized, mode-aware, and audited", () => {
    const auth = read("src/AuthContext.jsx");
    const client = read("src/supabaseClient.js");
    const admin = read("src/AdminApp.jsx");
    const fn = read("supabase/functions/manager-impersonate/index.ts");
    const sql = read("supabase-schema-section-110-manager-impersonation-audit.sql");
    expect(auth).toContain('supabase.auth.verifyOtp({');
    expect(auth).toContain('claims.manager_impersonation_mode !== mode');
    const activation = auth.slice(auth.indexOf('stage = "activating the impersonation preview"'));
    expect(activation.indexOf("setSession(targetSessionData.session)")).toBeLessThan(activation.indexOf("setProfile({ ...targetProfile })"));
    expect(activation.indexOf("setProfile({ ...targetProfile })")).toBeLessThan(activation.indexOf("setPreviewProfile({ ...targetProfile })"));
    expect(auth).toContain('body: { targetUserId: targetProfile.id, mode }');
    expect(auth).toContain('body: { targetUserId: targetProfile.id, mode }');
    expect(auth).toContain('supabase.auth.verifyOtp({');
    expect(auth).toContain('claims.manager_impersonation_mode !== mode');
    expect(auth).toContain('body: { action: "end" }');
    expect(client).toContain('export const supabase = createClient(supabaseUrl, supabaseAnonKey);');
    expect(client).not.toContain("managerAuthClient");
    expect(auth).toContain('const managerSessionStorageKey = "iba-manager-impersonation-session"');
    expect(auth).toContain("localStorage.setItem(managerSessionStorageKey, JSON.stringify(sessionData.session))");
    expect(auth).toContain("supabase.auth.setSession({");
    expect(admin).toContain('handleImpersonationClick(u, "read_only")');
    expect(admin).toContain('handleImpersonationClick(u, "update")');
    expect(admin).toContain('disabled={isMimicking || isMe || !u.is_active}');
    expect(fn).toContain('manager.role !== "manager"');
    expect(fn).toContain('target.is_active');
    expect(fn).toContain('admin.auth.admin.generateLink');
    expect(fn).toContain('manager_impersonation_pending_sessions');
    expect(fn).toContain('pendingError?.code === "23505"');
    expect(fn).toContain('manager_impersonation_sessions');
    expect(fn).toContain('getClaims(token)');
    expect(fn).toContain('if (req.method === "OPTIONS")');
    expect(fn).toContain('"Access-Control-Allow-Methods": "POST, OPTIONS"');
    expect(fn).not.toContain('if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin))');
    expect(fn).toContain('event_type: "ended"');
    expect(admin).toContain('user-account-row');
    expect(admin).toContain('user-account-row--editing');
    expect(fn).not.toContain('SUPABASE_SERVICE_ROLE_KEY", token');
    expect(sql).toContain("alter table public.manager_impersonation_events enable row level security");
    expect(sql).toContain("revoke all on public.manager_impersonation_events from public, anon, authenticated");
    expect(sql).toContain("manager_impersonation_access_token_hook");
    expect(sql).toContain("create unique index if not exists manager_impersonation_pending_target_idx");
    expect(sql).toContain("prevent_read_only_impersonation_writes");
    expect(sql).toContain("manager_impersonation_read_only_guard before insert or update or delete");
    expect(sql).toContain("create event trigger manager_impersonation_attach_guard");
    expect((sql.match(/\$\$/g) || []).length % 2).toBe(0);
    expect(sql).not.toContain("\n$;\n");
  });

});


describe("Section 112 live Practice session sharing", () => {
  it("backfills unfinished live sessions when a claimed guest identity is accepted", () => {
    const sql = read("supabase-schema-section-112-share-live-practice-after-claim.sql");
    expect(sql).toContain("update public.practice_games");
    expect(sql).toContain("shared_with_profile_id = v_request.link_profile_id");
    expect(sql).toContain("opponent_id = v_opponent_id");
    expect(sql).toContain("completed_at is null");
    expect(sql).toContain("winner is null");
  });

  it("allows only the confirmed opponent identity to receive the live session", () => {
    const sql = read("supabase-schema-section-112-share-live-practice-after-claim.sql");
    expect(sql).toContain("v_linked_profile is distinct from new.shared_with_profile_id");
    expect(sql).toContain("Only unfinished opponent sessions can become shared");
    expect(sql).toContain("grant execute on function public.respond_practice_opponent_link(uuid, boolean) to authenticated");
  });
});

describe("Section 111 manager impersonation OTP hook", () => {
  it("accepts Supabase OTP verification only when a matching one-time pending impersonation exists", () => {
    const sql = read("supabase-schema-section-111-manager-impersonation-otp-hook.sql");
    expect(sql).toContain("coalesce(event ->> 'authentication_method', '') not in ('magiclink', 'otp')");
    expect(sql).toContain("target_profile_id = v_user_id");
    expect(sql).toContain("consumed_at is null");
    expect(sql).toContain("expires_at > now()");
    expect(sql).toContain("for update skip locked");
    expect(sql).toContain("set consumed_at = now()");
    expect(sql).toContain("manager_impersonation_sessions");
    expect(sql).toContain("manager_impersonation_events");
  });

  it("uses the shared in-app dialog service for manager impersonation", () => {
    const auth = read("src/AuthContext.jsx");
    const dialog = read("src/AppDialog.jsx");
    expect(auth).toContain("showImpersonationConfirm");
    expect(auth).toContain("useAppDialog");
    expect(dialog).toContain('role={dialog.type==="alert"?"alertdialog":"dialog"}');
    expect(auth).not.toMatch(/(?:window\.)?(?:alert|confirm|prompt)\s*\(/);
  });
});


describe("manager impersonation session handoff and presentation", () => {
  it("ignores stale profile responses from earlier auth transitions", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("const authEventVersionRef = useRef(0);");
    expect(auth).toContain("const eventVersion = ++authEventVersionRef.current;");
    expect(auth).toContain("eventVersion !== authEventVersionRef.current");
    expect(auth).toContain("if (!isImpersonation) {");
    expect(auth).toContain("setPreviewProfile(null);");
    expect(auth).toContain("setManagerProfile(null);");
    expect(auth).toContain("setImpersonationMode(null);");
    expect(auth).not.toContain("onAuthStateChange(async");
  });


  it("serializes impersonation start and exit and recovers a missing manager session", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("const impersonationTransitionRef = useRef(false);");
    expect(auth).toContain("impersonationTransitionRef.current = true;");
    expect(auth).toContain("await supabase.auth.refreshSession()");
    expect(auth).toContain("restoredData.session?.user?.id !== backupSession.user.id");
    expect(auth).toContain("await clearManagerBackup();");
    expect(auth).toContain("if (impersonationTransitionRef.current) return false;");
  });

  it("does not replace the OTP-established target session before navigation", () => {
    const auth = read("src/AuthContext.jsx");
    const verifyStart = auth.indexOf("supabase.auth.verifyOtp({");
    const navigateIndex = auth.indexOf('navigate("/")', verifyStart);
    expect(verifyStart).toBeGreaterThan(-1);
    expect(navigateIndex).toBeGreaterThan(verifyStart);
    const verifyBlock = auth.slice(verifyStart, navigateIndex);
    expect(verifyBlock).not.toContain("supabase.auth.setSession");
    expect(verifyBlock).not.toContain("window.location.assign");
  });

  it("keeps auth profile updates ordered across rapid auth transitions", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("const authEventVersionRef = useRef(0);");
    expect(auth).toContain("const eventVersion = ++authEventVersionRef.current;");
    expect(auth).toContain("eventVersion !== authEventVersionRef.current");
    expect(auth).not.toContain("onAuthStateChange(async");
  });

  it("loads the impersonation exit-banner styles while previewing an account", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("const impersonationBannerCss = `");
    const bannerRender = auth.slice(auth.indexOf("const renderImpersonationBanner"), auth.indexOf("const refreshProfile"));
    expect(bannerRender).toContain("<style>{impersonationBannerCss}</style>");
    expect(bannerRender).toContain("onClick={stopMimic}");
    expect(auth).toContain("{renderImpersonationBanner()}");
    expect(auth).toContain(".impersonation-banner{position:fixed;z-index:2000;");
  });

  it("loads shared dialog styles and accessible modal markup from the app-wide provider", () => {
    const dialog = read("src/AppDialog.jsx");
    expect(dialog).toContain("const styles = `");
    expect(dialog).toContain(".app-dialog-backdrop");
    expect(dialog).toContain(".app-dialog{");
    expect(dialog).toContain('aria-modal="true"');
    expect(dialog).toContain('aria-labelledby="app-dialog-title"');
    expect(dialog).toContain('aria-describedby="app-dialog-message"');
  });

  it("uses app-styled dialogs and an app-consistent impersonation banner", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("impersonation-dialog");
    expect(auth).toContain("impersonation-banner");
    expect(auth).toContain("impersonation-banner--readonly");
    expect(auth).toContain("impersonation-banner--update");
    expect(auth).not.toContain('background:"#202522"');
  });

  it("keeps manager account cards compact without removing account actions", () => {
    const admin = read("src/AdminApp.jsx");
    expect(admin).toContain(".user-account-row{display:grid;grid-template-columns:minmax(0,1fr) auto;");
    expect(admin).toContain('handleImpersonationClick(u, "read_only")');
    expect(admin).toContain('handleImpersonationClick(u, "update")');
    expect(admin).toContain('deactivateUser(u.id)');
  });
});


describe("manager access account card layout and start feedback", () => {
  it("places the role beside the account name and separates preview from management actions", () => {
    const admin = read("src/AdminApp.jsx");
    expect(admin).toContain("user-account-row__name-line");
    expect(admin).toContain("user-account-row__role-line");
    expect(admin).not.toContain("user-account-row__impersonation-actions");
    expect(admin).toContain('className="list-row__actions user-account-row__actions"');
    expect(admin).toContain('onClick={(event) => { event.preventDefault(); event.stopPropagation(); void handleImpersonationClick(u, "read_only"); }}');
    expect(admin).toContain('onClick={(event) => { event.preventDefault(); event.stopPropagation(); void handleImpersonationClick(u, "update"); }}');
    expect(admin).not.toContain("Impersonation diagnostic: isMimicking=");
    expect(admin).not.toContain("preview buttons disabled=");
    expect(admin).toContain("const handleImpersonationClick = (targetProfile, mode) =>");
    expect(admin).toContain("user-account-row__management-actions");
    expect(admin).toContain("min-width:116px");
  });
  it("retains the original manager impersonation guard before starting a transition", () => {
    const auth = read("src/AuthContext.jsx");
    expect(auth).toContain("previewProfile || managerProfile || profile?.role !== \"manager\"");
    expect(auth).toContain("targetProfile.id === profile.id");
    expect(auth).toContain('!["read_only", "update"].includes(mode)');
  });
});

describe("shared practice identity and completion flow", () => {
  it("consolidates manual opponent history with a matching linked player identity", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("const linkedProfileByOpponentId = new Map(");
    expect(practice).toContain("const linkedKeysByAlias = new Map()");
    expect(practice).toContain("const ambiguousAliases = new Set()");
    expect(practice).toContain("linkedProfileByOpponentId.get(g.opponent_id)");
    expect(practice).toContain("const opponentKey = (g) =>");
  });

  it("checks saved completion immediately when a shared Practice screen opens", () => {
    const practice = read("src/Practice.jsx");
    const subscribe = practice.indexOf("const unsubscribe = db.subscribeToPracticeGame(session.gameId, refreshFromDatabase);");
    const initialRead = practice.indexOf("void refreshFromDatabase();", subscribe);
    expect(subscribe).toBeGreaterThan(-1);
    expect(initialRead).toBeGreaterThan(subscribe);
    expect(practice).toContain(">Finish Practice</button>");
    expect(practice).not.toContain(">Save Game</button>");
  });

  it("moves the other participant out of a shared match when it is completed", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("if (existing.completed_at)");
    expect(practice).toContain("alreadyCompleted: true");
    expect(practice).toContain("if (session.alreadyCompleted)");
    expect(practice).toContain("onSaved();");
  });

  it("lets an unfinished opponent match end without a winner or remain resumable", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('aria-label={endFlowStep === "game" ? "End current game" : "Choose match outcome"}');
    expect(practice).toContain('"End Game Without Scoring"}');
    expect(practice).toContain(">End Match as a Draw</button>");
    expect(practice).toContain("End Match Based on Current Score");
    expect(practice).toContain(">Back to Practice</button>");
    expect(practice).toContain("winner: null, gameLog");
    expect(practice).toContain("await db.finishPracticeGame(session.gameId)");
    expect(practice).toContain("onReturnToPracticeHome} disabled={savingResult}>Back to Practice</button>");
  });
});


describe("practice Track a Rack for app users without league player identities", () => {
  it("stores profile-owned practice shot events separately from league player numbers", () => {
    const tracker = read("src/ShotTracker.jsx");
    const practice = read("src/Practice.jsx");
    const sql = read("supabase-schema-section-114-practice-shot-tracking-without-league-player.sql");
    expect(tracker).toContain('player.num ? e.player_num === player.num : e.profile_id === (player.profileId ?? profile?.id)');
    expect(tracker).toContain('profile_id: player.num ? null : (player.profileId ?? profile?.id ?? null)');
    expect(practice).toContain('num: profile?.player_num ?? null, profileId: profile?.id');
    expect(practice).toContain('practiceCreatorProfileId: existing.created_by');
    expect(practice).toContain('db.getPracticeProfileIdentity(session.practiceCreatorProfileId)');
    expect(practice).toContain('db.getPracticeOpponentIdentity(session.opponentId)');
    expect(practice).not.toContain('shot tracking is unavailable for your account');
    expect(sql).toContain('alter column player_num drop not null');
    expect(sql).toContain('add column if not exists profile_id uuid references public.profiles(id)');
    expect(sql).toContain('pg.created_by = (select auth.uid())');
    expect(sql).toContain('pg.shared_with_profile_id = (select auth.uid())');
    expect(sql).toContain('public.can_write_practice_shot_event(context_id, player_num, profile_id)');
  });
});

describe("unified identity in My Stats and Track a Rack", () => {
  it("shows Practice stats for accounts without an IBA player number", () => {
    const admin = read("src/AdminApp.jsx");
    const start = admin.indexOf("function MyStatsPage");
    const end = admin.indexOf("function PlayerLookupPage", start);
    const page = admin.slice(start, end);
    expect(page).toContain("(profile?.player_num || includePractice)");
    expect(page).toContain("includedSources.filter(source => source !== \"league\")");
  });

  it("loads both profile-owned Practice shot events and IBA player-number events after identity linking", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(admin).toContain("db.listMyShotEvents(playerNum, practiceProfile?.id)");
    expect(db).toContain("export async function listMyShotEvents(playerNum, profileId = null)");
    expect(db).toContain("player_num.eq.${playerNum},profile_id.eq.${profileId}");
  });

  it("groups head-to-head records by verified player or profile identity before falling back to names", () => {
    const admin = read("src/AdminApp.jsx");
    expect(admin).toContain("`player:${opponent.num}`");
    expect(admin).toContain("`player:${game.opponent_player_num}`");
    expect(admin).toContain("`profile:${game.opponent_profile_id}`");
  });
});


describe("manager account identity connection details", () => {
  it("shows account, Practice, and IBA identity status without adding a manager bypass", () => {
    const admin = read("src/AdminApp.jsx");
    const accounts = admin.slice(admin.indexOf("function AccountsTab"));
    expect(accounts).toContain("Identity Connections");
    expect(accounts).toContain("Account identity: {selectedProfile.id}");
    expect(accounts).toContain("Practice identity");
    expect(accounts).toContain("Uses this account");
    expect(accounts).toContain("selectedProfile.player_num");
    expect(accounts).toContain("Not connected");
    expect(accounts).toContain("existing verified account and invite-code flows");
    expect(accounts).toContain("managers cannot manually link identities");
  });
});


describe("completed Practice match wager editing", () => {
  it("edits one wager for the completed match and settles it once", () => {
    const practice = read("src/Practice.jsx");
    const scoresheet = read("src/Scoresheet.jsx");
    const db = read("src/db.js");
    const sql = read("supabase-schema-section-117-practice-match-wagers.sql");
    expect(practice).toContain('key: "single_game"');
    expect(practice).not.toContain("One wager is settled when the match is completed, not after each game.");
    expect(practice).not.toContain("DNO carries forward only after a completed win.");
    expect(scoresheet).toContain("Edit match wager");
    expect(scoresheet).toContain("This wager applies once to the entire match");
    expect(scoresheet).not.toContain("Rack override ($) · optional");
    expect(db).toContain("p_bet_mode: wager.betMode");
    expect(db).toContain("p_bet_amount: wager.betAmount");
    expect(sql).toContain("add column if not exists wager_settled");
    expect(sql).toContain("add column if not exists wager_model text not null default 'match'");
    expect(sql).toContain("previous.wager_model = 'match'");
    expect(practice).toContain('game.wager_model === "match"');
    expect(practice).toContain('canEditWagers={game.wager_model === "match" && game.bet_mode !== "double_or_nothing" && game.winner != null}');
    expect(sql).toContain("A wager can only be edited when the completed match has a winner");
    expect(sql).toContain("v_parent.scoring_method = 'single_game'");
    expect(sql).toContain("previous.bet_mode = 'double_or_nothing'");
    expect(sql).toContain("previous.winner = 'me'");
    expect(sql).toContain("wager_settled = true");
    expect(sql).toContain("created_by = (select auth.uid())");
    expect(sql).toContain("revoke all on function public.record_practice_game_result(uuid, integer, integer, text) from public, anon");
    expect(sql).toContain("drop function if exists public.record_practice_game_result(uuid, integer, integer, text, text, numeric)");
    expect(sql).toContain("Compatibility overload for app tabs that were open before the frontend deploy");
    expect(sql).toMatch(/revoke all on function public\.update_completed_practice_wagers\(uuid,\s*text,\s*numeric\) from public,\s*anon/i);
    expect(sql).toContain("grant execute on function public.update_completed_practice_wagers(uuid, text, numeric) to authenticated");
    const sharedConfigSql = read("supabase/migrations/20261202150000_shared_practice_wager_configuration.sql");
    expect(db).toContain('supabase.rpc("update_practice_game_wager_config"');
    expect(db).toContain("p_bet_mode: betMode");
    expect(db).toContain("p_bet_amount: Number(betAmount)");
    expect(sharedConfigSql).toContain("created_by = v_caller or shared_with_profile_id = v_caller");
    expect(sharedConfigSql).toContain("grant execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) to authenticated");
    expect(sharedConfigSql).toContain("revoke execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) from public, anon");
  });
});
describe("Single Game practice scoring", () => {
  it("offers a one-game match and hides Double or Nothing", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('label: "Single Game"');
    expect(practice).toContain('next.x = 1');
    expect(practice).toContain('scoringMethod !== "single_game" && <button');
    expect(practice).toContain('Single Game supports a Single Wager only.');
  });
});

describe("dedicated Practice Sessions history view", () => {
  it("opens a full in-app history dialog with an explicit close action and empty state", () => {
    const practice = read("src/Practice.jsx");
    const landing = practice.slice(practice.indexOf("function LandingStep"), practice.indexOf("// ─── Step 1: practice type"));
    expect(landing).toContain('aria-label="My Practice Sessions"');
    expect(landing).toContain('role="dialog"');
    expect(landing).toContain('aria-modal="true"');
    expect(landing).toContain("setShowAllSessions(true)");
    expect(landing).toContain("Close practice session history");
    expect(landing).toContain("No practice sessions yet");
    expect(landing).toContain("PracticeHistoryEntries entries={allHistoryEntries}");
    expect(landing).toContain("setShowAllSessions(false)");
  });
});


describe("account type dropdown in Manage App Access", () => {
  it("uses a native role dropdown and retains captain team assignment", () => {
    const admin = read("src/AdminApp.jsx");
    const start = admin.indexOf("function AccountsTab");
    const end = admin.indexOf("function ", start + 10);
    const accounts = admin.slice(start, end > start ? end : undefined);
    expect(accounts).toContain('<select');
    expect(accounts).toContain('aria-label="Edit user role"');
    expect(accounts).toContain('<option value="player">Player</option>');
    expect(accounts).toContain('<option value="captain">Team Captain</option>');
    expect(accounts).toContain('<option value="manager">League Manager</option>');
    expect(accounts).toContain('editRole==="captain"');
    expect(accounts).toContain("SearchableTeamSelect");
    expect(accounts).toContain("setEditRole(event.target.value)");
  });
});


describe("shared and historical completed Practice wager editing", () => {
  it("exposes match wager editing to either participant in both history views", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('game.wager_model === "match" && game.bet_mode !== "double_or_nothing" && game.winner != null');
    expect(practice).not.toContain('g.viewer_perspective === "creator" && g.wager_model === "match"');
  });

  it("migrates only legacy completed matches without any rack-level wager history", () => {
    const sql = read("supabase-schema-section-118-practice-wager-history-editing.sql");
    expect(sql).toContain("g.wager_model = 'rack'");
    expect(sql).toContain("r.bet_amount_override is not null");
    expect(sql).toContain("r.bet_mode is not null");
    expect(sql).toContain("set wager_model = 'match'");
  });

  it("authorizes the creator, explicitly shared participant, or linked opponent and settles in that viewer's perspective", () => {
    const sql = read("supabase-schema-section-118-practice-wager-history-editing.sql");
    expect(sql).toContain("g.created_by=(select auth.uid())");
    expect(sql).toContain("g.shared_with_profile_id=(select auth.uid())");
    expect(sql).toContain("po.linked_profile_id=(select auth.uid())");
    expect(sql).toContain("v_is_creator");
    expect(sql).toContain("v_previous_dno");
    expect(sql).toContain("security definer");
    expect(sql.toLowerCase()).toContain("revoke all on function public.update_completed_practice_wagers(uuid,text,numeric) from public,anon");
  });
});


describe("unused Practice opponent removal", () => {
  it("exposes a caller-scoped removal RPC and only offers removal for history-free manual identities", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const sql = read("supabase-schema-section-119-remove-unused-practice-opponents.sql");
    expect(db).toContain('supabase.rpc("remove_my_practice_opponent"');
    expect(practice).toContain("!history.some(game => String(game?.opponent_id ?? \"\") === String(person.practiceOpponent.id))");
    expect(practice).toContain("removeOpponent(person.practiceOpponent)");
    expect(sql).toContain("created_by = (select auth.uid())");
    expect(sql).toContain("linked_profile_id is null");
    expect(sql).toContain("where opponent_id = p_opponent_id");
    expect(sql).toContain("HAS_HISTORY");
    expect(sql.toLowerCase()).toContain("revoke all on function public.remove_my_practice_opponent(uuid) from public, anon, authenticated");
  });
});

describe("IBA identity verification in Account Code flow", () => {
  it("verifies official player numbers through the Profile connection area", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(db).toContain('rpc("submit_account_connection"');
    expect(db).toContain("claimInviteCode");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(migration).toContain("public.preview_account_connection_history");
    expect(migration).toContain("public.preview_account_connection_history");
    expect(db).toContain("PLAYER_ALREADY_CLAIMED");
  });
});


describe("unified Account Code profile workflow", () => {
  it("keeps Account Code and IBA verification in the unified Profile area", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    expect(admin).toContain("CONNECT WITH A PLAYER");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("Connect Account");
    expect(db).toContain('rpc("submit_account_connection"');
  });
});

describe("shared DNO continuation after opponent win", () => {
  it("loads an opponent-owned active progression only through a protected RPC", () => {
    const db = read("src/db.js");
    const sql = read("supabase/migrations/20261223100000_scope_legacy_dno_lookup_to_selected_opponent.sql");
    const practice = read("src/Practice.jsx");
    expect(db).toContain('supabase.rpc("get_active_dno_progression"');
    expect(db).toContain("profilePlayerNum");
    expect(sql).toContain("create or replace function public.get_active_dno_progression(");
    expect(sql).toContain("caller.player_num = p_caller_player_num");
    expect(sql).toContain("caller.player_num = d.opponent_player_num");
    expect(sql).toContain("progression_owner.player_num = p_opponent_player_num");
    expect(db).toContain("p_caller_player_num: String(profilePlayerNum)");
    expect(db).toContain("p_opponent_player_num: String(opponentPlayerNum)");
    expect(db).toContain("if (!opponentPlayerNum) return null;");
    expect(sql).toContain("revoke all on function public.get_active_dno_progression(text, text) from public, anon");
    expect(sql).toContain("grant execute on function public.get_active_dno_progression(text, text) to authenticated");
    expect(practice).toContain("profilePlayerNum: profile?.player_num ?? null");
    expect(practice).toContain("db.getActiveDnoProgression");
    expect(practice).not.toContain("Active DNO with");
    expect(practice).not.toContain("continue this progression");
  });

  it("keeps the existing shared unfinished match attached to the same DNO progression", () => {
    const sql = read("supabase-schema-section-121-practice-dno-shared-continuation.sql");
    expect(sql).toContain("p_practice_game_id");
    expect(sql).toContain("p_progression_id");
    expect(sql).toContain("dno_progression_id = v_progression.id");
  });
});


describe("Double or Nothing progression deletion", () => {
  it("deletes the full progression only through the participant-authorized RPC", () => {
    const sql = read("supabase/migrations/20261202173000_delete_dno_progression.sql");
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    expect(sql).toContain("public.delete_dno_progression");
    expect(sql).toContain("progression.created_by = v_user_id");
    expect(sql).toContain("shared_game.shared_with_profile_id = v_user_id");
    expect(sql).toContain("delete from public.shot_events");
    expect(sql).toContain("delete from public.practice_games");
    expect(sql).toContain("delete from public.practice_dno_progressions");
    expect(sql).toContain("grant execute on function public.delete_dno_progression(uuid) to authenticated");
    expect(db).toContain('supabase.rpc("delete_dno_progression"');
    const play = practice.slice(practice.indexOf("function PlayStep"), practice.indexOf("// ─── Step 6"));
    expect(play).toContain("Delete Entire Double or Nothing History");
    expect(practice).toContain("Every completed and unfinished match");
  });
});


describe("shared Double or Nothing end authorization", () => {
  it("uses a private, narrowly authorized operation while keeping the public RPC invoker-only", () => {
    const sql = read("supabase-schema-section-123-practice-dno-shared-end-rls.sql");
    expect(sql).toContain("create schema if not exists private");
    expect(sql).toContain("create or replace function private.end_dno_progression(p_progression_id uuid)");
    expect(sql).toContain("security definer");
    expect(sql).toContain("v_caller_id uuid := auth.uid()");
    expect(sql).toContain("created_by = v_caller_id");
    expect(sql).toContain("opponent_player_num = v_caller_player_num");
    expect(sql).toContain("create or replace function public.end_dno_progression(p_progression_id uuid)");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("revoke all on function private.end_dno_progression(uuid) from public, anon");
    expect(sql).toContain("grant execute on function private.end_dno_progression(uuid) to authenticated");
    expect(sql).toContain("revoke all on function public.end_dno_progression(uuid) from public, anon");
    expect(sql).toContain("grant execute on function public.end_dno_progression(uuid) to authenticated");
  });
});


describe("Double or Nothing explicit end flow", () => {
  it("records who ended the progression and routes each participant to the correct next action", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261226190000_dno_completion_actor.sql");
    expect(practice).toContain("await db.endDnoProgression(session.dnoProgressionId)");
    expect(practice).toContain("await onDnoEnded?.(ended)");
    expect(practice).toContain("const endedByMe = status.ended_by_profile_id === profile.id;");
    expect(practice).toContain('if (phase === "dno-complete")');
    expect(practice).toContain("Start Another Match");
    expect(practice).toContain("Go to Next Match");
    expect(practice).toContain("Return to Practice");
    expect(practice).toContain("if (!status?.ended_by_profile_id)");
    expect(practice).not.toContain("Switch Active Practice Match");
    expect(practice).toContain("endingDnoRef.current = true;");
    expect(practice).toContain("if (endingDnoRef.current) return;");
    expect(db).toContain('supabase.rpc("get_dno_progression_status"');
    expect(migration).toContain("ended_by_profile_id = v_caller_id");
    expect(migration).toContain("'ended_by_profile_id', v_progression.ended_by_profile_id");
    expect(migration).toContain("create or replace function public.get_dno_progression_status");
  });

  it("keeps an ended DNO out of active-match choices and only offers next-match navigation to the other participant", () => {
    const practice = read("src/Practice.jsx");
    const start = practice.indexOf('if (phase === "dno-complete")');
    const end = practice.indexOf('if (phase === "done")', start);
    const completion = practice.slice(start, end);
    expect(completion).toContain("dnoCompletion?.endedByMe");
    expect(completion).toContain("nextMatches.length > 0");
    expect(completion).toContain("nextMatches.length === 1");
    expect(completion).toContain("setShowDnoNextMatches(true)");
    expect(completion).toContain("startSession()");
    expect(completion).toContain("navigate(`/practice?resume=1&game=${encodeURIComponent(gameId)}`");
  });
});


describe("resume-only Practice landing actions", () => {
  it("keeps landing cards resumable and moves destructive actions into live scoring", () => {
    const practice = read("src/Practice.jsx");
    const landing = practice.slice(practice.indexOf("function LandingStep"), practice.indexOf("// ─── Step 1: practice type"));
    const play = practice.slice(practice.indexOf("function PlayStep"), practice.indexOf("// ─── Step 6"));
    expect(landing).toContain("Resume Practice");
    expect(landing).toContain("Double or Nothing ");
    expect(landing).toContain("Wager ");
    expect(landing).not.toContain("Discard unfinished match");
    expect(landing).not.toContain("Delete entire Double or Nothing history");
    expect(landing).not.toContain("onDiscardUnfinished");
    expect(landing).not.toContain("onDeleteIncomplete");
    expect(play).toContain("Delete Entire Double or Nothing History");
  });
});


describe("editing an individual Practice game result", () => {
  it("updates one game independently and recalculates the parent match score", () => {
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    const migration = read("supabase/migrations/20261205100000_edit_practice_game_result.sql");
    const dnoMigration = read("supabase/migrations/20261205140000_recalculate_dno_progression_and_allow_corrections.sql");
    expect(db).toContain('supabase.rpc("update_practice_game_result"');
    expect(practice).toContain("db.updatePracticeGameResult");
    expect(practice).toContain("Edit Game Result");
    expect(practice).toContain("setNum={gameLog.length + 1}");
    expect(migration).toContain("public.update_practice_game_result");
    expect(migration).toContain("created_by = (select auth.uid())");
    expect(migration).toContain("shared_with_profile_id = (select auth.uid())");
    expect(migration).toContain("for update");
    expect(migration).toContain("set my_score = v_my_score");
    expect(migration).toContain("opponent_score = v_opponent_score");
    expect(migration).toContain("revoke all on function public.update_practice_game_result(uuid, uuid, integer, integer, text) from public, anon");
    expect(migration).toContain("grant execute on function public.update_practice_game_result(uuid, uuid, integer, integer, text) to authenticated");
    expect(practice).toContain("Edit Game Result");
    expect(practice).toContain("Back to Setup");
    expect(practice).toContain("Back to Practice");
    expect(practice).toContain("showActiveRackTracker");
    expect(dnoMigration).toContain("perform public.recalculate_dno_progression(v_parent.dno_progression_id)");
    expect(read("src/Scoresheet.jsx")).toContain("Save Game Changes");

  });
});


describe("Practice game and match ending decisions", () => {
  it("records an unscored game without deleting its shot history and separates match decisions", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261205120000_practice_game_match_decisions.sql");
    expect(practice).toContain("No Additional Game in Progress");
    expect(practice).toContain('session.viewerPerspective === "shared"');
    expect(migration).toContain("'won', 'lost', 'interrupted', 'draw'");
    expect(practice).toContain("End Game Without Scoring");
    expect(practice).toContain("End Game With Score");
    expect(practice).toContain("Keep Match Open");
    expect(practice).toContain("End Match as a Draw");
    expect(practice).toContain("End Match Based on Current Score");
    expect(practice).toContain("Continue Double or Nothing");
    expect(db).toContain('supabase.rpc("record_unscored_practice_game_result"');
    expect(db).toContain('supabase.rpc("finish_practice_match"');
    expect(migration).toContain("result_status = 'unscored'");
    expect(migration).toContain("match_outcome = 'draw'");
    expect(migration).toContain("dno_earned_after = v_dno_before");
    expect(migration).toContain("grant execute on function public.finish_practice_match(uuid, text) to authenticated");
  });
});


describe("signed Double or Nothing progression accounting", () => {
  it("restarts at zero when the streak changes direction and doubles consecutive results", () => {
    expect(calculateDnoProgression(["lost", "won", "won"], 20)).toEqual([-20, 0, 20]);
    expect(calculateDnoProgression(["lost", "lost", "won"], 20)).toEqual([-20, -40, 0]);
    expect(calculateDnoProgression(["won", "lost", "won"], 20)).toEqual([20, 0, 20]);
    expect(calculateDnoProgression(["won", "lost", "won", "won", "lost"], 20)).toEqual([20, 0, 20, 40, 0]);
    expect(calculateDnoProgression(["won", "won", "draw", "won"], 20)).toEqual([20, 40, 40, 80]);
  });

  it("recalculates completed DNO match edits and stores signed progression values", () => {
    const migration = read("supabase/migrations/20261205140000_recalculate_dno_progression_and_allow_corrections.sql");
    expect(migration).toContain("public.recalculate_dno_progression");
    expect(migration).toContain("v_before < 0 then 0");
    expect(migration).toContain("v_before > 0 then 0");
    expect(migration).toContain("perform public.recalculate_dno_progression(v_parent.dno_progression_id)");
    expect(migration).not.toContain("DNO game corrections in completed matches require progression-wide recalculation and are not available yet");
  });
});


describe("DNO progression match ordering", () => {
  it("orders Practice matches by played_at, not a nonexistent created_at column", () => {
    const migration = read("supabase/migrations/20261205180000_fix_dno_progression_order_column.sql");
    expect(migration).toContain("order by g.completed_at, g.played_at, g.id");
    expect(migration).not.toContain("g.created_at");
  });
});

describe("automatic Practice match completion at rating targets", () => {
  it("finalizes a match as soon as either player's target is reached and uses the final game winner for simultaneous targets", () => {
    const practice = read("src/Practice.jsx");
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261205150000_auto_finish_practice_match_on_rating.sql");
    expect(practice).toContain("const matchTargetReached = myScoreAfter >= myTarget || opponentScoreAfter >= opponentTarget");
    expect(practice).toContain("completed = await db.finishPracticeGame(session.gameId)");
    expect(practice).toContain("closedWinner: completedWinner");
    expect(practice).toContain("{isEightBall && !winner && (");
    expect(practice).toContain("{!isEightBall && !winner && <button");
    expect(practice).toContain("Continue Double or Nothing");
    expect(practice).toContain("End Double or Nothing");
    expect(db).toContain('supabase.rpc("finish_practice_game"');
    expect(db.slice(db.indexOf("export async function finishPracticeGame"), db.indexOf("\n}", db.indexOf("export async function finishPracticeGame")))).toContain("if (error) throw error");
    expect(migration).toContain("select r.winner into v_last_game_winner");
    expect(migration).toContain("v_parent.my_score >= v_my_target");
    expect(migration).toContain("v_parent.opponent_score >= v_opponent_target");
    expect(migration).toContain("completed_at = case when v_winner is null");
    expect(migration).toContain("perform public.recalculate_dno_progression(v_parent.dno_progression_id)");
    expect(practice).toContain("Edit Last Game");
    expect(practice).toContain("let correctedWinner = myReached && opponentReached ? lastGameWinner");
    expect(practice).toContain("completion = await db.finishPracticeGame(session.gameId)");
    expect(practice).toContain("The corrected score was saved, but the match could not be finalized.");
  });
});


describe("shared Practice resume and completion reconciliation", () => {
  it("does not swap already viewer-normalized rating targets a second time", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("opponentRating: game.opponent_rating ?? stored.opponentRating ?? null");
    expect(practice).toContain("myRating: game.my_rating ?? stored.myRating ?? null");
    expect(practice).not.toContain("linkedViewer ? (game.my_rating");
    expect(practice).not.toContain('game.viewer_perspective === "linked" ? (game.opponent_rating');
  });

  it("finalizes an already-open match when the authoritative totals have reached a target", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("if (reachedByScore)");
    expect(practice).toContain("const completion = await db.finishPracticeGame(session.gameId)");
    expect(practice).toContain("closedWinner: viewerWinner");
  });

  it("uses an in-app confirmation before returning from scoring to setup", () => {
    const practice = read("src/Practice.jsx");
    const play = practice.slice(practice.indexOf("function PlayStep"), practice.indexOf("// ─── Step 6"));
    expect(play).toContain("setShowReturnToSetupConfirm(true)");
    expect(play).toContain('role="dialog"');
    expect(play).toContain("Return to Setup?");
    expect(play).toContain("Stay in Match");
    expect(practice).not.toContain("const returnToSetup = () => {\n    const confirmed = window.confirm");
  });
});


describe("recovered completed Practice match winner state", () => {
  it("restores a missing stored winner from viewer-oriented scores and the last scored game", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain("function resolveRecoveredPracticeWinner");
    expect(practice).toContain("const lastScoredGame = [...(gameLog ?? [])]");
    expect(practice).toContain("return lastScoredGame?.winner ?? null");
    expect(practice).toContain("matchOutcome: existing.match_outcome");
    expect(practice).toContain("closedWinner: viewerWinner");
  });

  it("does not replace an explicitly recorded draw or a stored winner", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('if (matchOutcome === "draw") return null');
    expect(practice).toContain("if (viewerStoredWinner) return viewerStoredWinner");
  });
});


describe("app-wide in-app dialogs", () => {
  it("provides alert, confirmation, and text-entry dialogs from the application root", () => {
    const main = read("src/main.jsx");
    const dialog = read("src/AppDialog.jsx");
    expect(main).toContain("<AppDialogProvider>");
    expect(dialog).toContain("showAlert");
    expect(dialog).toContain("showConfirm");
    expect(dialog).toContain("showPrompt");
    expect(dialog).toContain('aria-modal="true"');
  });

  it("does not use native browser alert, confirm, or prompt APIs in application source", () => {
    const sourceFiles = [
      "src/AdminApp.jsx", "src/AuthContext.jsx", "src/DropoutResolutionReview.jsx",
      "src/IbaScheduleReview.jsx", "src/LeagueNews.jsx", "src/LiveEntryApp.jsx",
      "src/Practice.jsx", "src/ReplacementTeamResolution.jsx", "src/Shell.jsx",
      "src/WeatherEmergency.jsx",
    ];
    for (const path of sourceFiles) {
      const source = read(path);
      expect(source).not.toMatch(/(?:window\.)?(?:alert|confirm|prompt)\s*\(/);
    }
  });
});


describe("unified signup approval", () => {
  it("marks the single registration path as eligible for standard account setup", () => {
    const auth = read("src/AuthContext.jsx");
    const migration = read("supabase-schema-section-122-practice-only-account-auto-approval.sql");
    expect(auth).toContain("practice_only_signup: true");
    expect(auth).toContain("IBA Player Number (optional)");
    expect(migration).toContain("new.raw_user_meta_data->>'practice_only_signup'");
    expect(migration).toContain("(v_invite.code is not null or v_practice_only)");
    expect(migration).toContain("v_invite.player_num");
    expect(migration).not.toContain("v_profile_role := 'manager'");
    expect(migration).not.toContain("v_profile_role := 'captain'");
  });
});

describe("DNO game-result editing scope", () => {
  it("keeps DNO corrections in the active result workflow, not completed Practice history", () => {
    const practice = read("src/Practice.jsx");
    const scoresheet = read("src/Scoresheet.jsx");
    const migration = read("supabase/migrations/20261208190000_limit_dno_corrections_to_active_progression.sql");
    expect(practice).toContain('canEditGameResults={game.wager_model === "match" && game.bet_mode !== "double_or_nothing"}');
    expect(practice).toContain("Edit Last Game");
    expect(practice).toContain("requestGameEditor(latestGame)");
    expect(practice).not.toContain("hasLaterDnoMatch");
    expect(scoresheet).not.toContain("dnoEditBlocked");
    expect(migration).toContain("v_progression_status <> 'active'");
    expect(migration).toContain("later_game.completed_at is null");
    expect(migration).toContain("No changes were made.");
  });
});


describe("Home Recent Activity visibility", () => {
  it("shows the activity card for accounts without a team membership or IBA player number", () => {
    const dashboard = read("src/Dashboard.jsx");
    const home = dashboard.slice(dashboard.indexOf("export function Home()"), dashboard.indexOf("// ─── Leagues dashboard"));
    const activityCard = home.indexOf('<DashCard icon={Calendar} title="Recent Activity">');
    expect(activityCard).toBeGreaterThan(-1);
    const activityGuard = home.slice(Math.max(0, activityCard - 120), activityCard);
    expect(activityGuard).not.toContain('getActiveTeamIds(profile)');
    expect(activityGuard).not.toContain('profile?.player_num');
  });
});


describe("DNO resume back navigation", () => {
  it("replaces the DNO resume command when opening its unfinished score-entry match", () => {
    const practice = read("src/Practice.jsx");
    const dnoResume = practice.slice(
      practice.indexOf("const resumeProgression"),
      practice.indexOf("// A practice session can be shared")
    );
    const resumeHandler = practice.slice(
      practice.indexOf("const resumeUnfinishedGame"),
      practice.indexOf("const deleteDnoProgression")
    );
    expect(dnoResume).toContain("resumeUnfinishedGame(unfinished, { replace: true })");
    expect(resumeHandler).toContain("const resumeUnfinishedGame = (game, { replace = false } = {}) =>");
    expect(resumeHandler).toContain("navigate(`/practice?resume=1&game=${encodeURIComponent(game.id)}`, { replace })");
  });
});

describe("Live Practice active-match switching", () => {
  it("offers other unfinished opponent matches and switches through saved-session hydration", () => {
    const practice = read("src/Practice.jsx");
    expect(practice).toContain('availablePracticeMatches={switchablePracticeMatches}');
    expect(practice).toContain('onSwitchMatch={(gameId) => {');
    expect(practice).toContain('navigate(`/practice?resume=1&game=${encodeURIComponent(gameId)}`, { replace: true })');
    expect(practice).toContain('.filter(game => game.practice_type === "opponent"');
    expect(practice).toContain('game.bet_mode === "double_or_nothing" ? "Double or Nothing"');
    expect(practice).toContain('Switching loads the selected match\'s saved score and shot history.');
  });

  it("refreshes the available-match list from the authoritative list during every match hydration", () => {
    const practice = read("src/Practice.jsx");
    const hydration = practice.slice(practice.indexOf("const hydrateResume = async () =>"), practice.indexOf("const linkedViewer = game.viewer_perspective"));
    expect(hydration).toContain("const unfinished = await db.listMyUnfinishedPracticeGames(profile.id)");
    expect(hydration).toContain("setUnfinishedGames(unfinished ?? [])");
    expect(hydration.indexOf("setUnfinishedGames(unfinished ?? [])")).toBeLessThan(hydration.indexOf("let game = (unfinished ?? []).find"));
  });

  it("includes the latest completed match for every still-active DNO progression in the switcher", () => {
    const practice = read("src/Practice.jsx");
    const switcher = practice.slice(practice.indexOf("const switchablePracticeMatches"), practice.indexOf("const refreshHistory"));
    expect(switcher).toContain("activeDnoResumes");
    expect(switcher).toContain("history ?? []");
    expect(switcher).toContain('game.bet_mode !== "double_or_nothing"');
    expect(switcher).toContain("game.completed_at");
    expect(switcher).toContain("unfinishedProgressionIds.has(progressionId)");
    expect(practice).toContain("availablePracticeMatches={switchablePracticeMatches}");
  });
});


describe("New Practice Session defaults", () => {
  it("preselects 8-Ball, 7-foot table, Race to Points, and $20 Double or Nothing", () => {
    const practice = read("src/Practice.jsx");
    const start = practice.slice(practice.indexOf("const startSession = () =>"), practice.indexOf("useEffect(() => {", practice.indexOf("const startSession = () =>")));
    expect(start).toContain('scoringMethod: "race_to_points"');
    expect(start).toContain('gameType: "8ball"');
    expect(start).toContain('format: "match"');
    expect(start).toContain("tableSizeFeet: 7");
    expect(start).toContain('betMode: "double_or_nothing"');
    expect(start).toContain('betAmount: "20"');
  });
});


describe("League Track-a-Rack privacy boundary", () => {
  it("renders the new rack tracker only for the signed-in player's own active League identity", () => {
    const live = read("src/LiveEntryApp.jsx");
    const setEntry = live.slice(live.indexOf("export function SetEntry"), live.indexOf("function TimeoutToggle"));
    expect(setEntry).toContain('contextType === "live_match"');
    expect(setEntry).toContain("profile?.player_num");
    expect(setEntry).toContain("String(set.playerHome.num) === ownPlayerNum");
    expect(setEntry).toContain("String(set.playerAway.num) === ownPlayerNum");
    expect(setEntry).toContain("players={[{ num: self.num, name: self.name, teamId: self.teamId }]}");
    expect(setEntry).toContain("contextType !== \"manual_match\"");
    expect(setEntry).toContain("allowOpponentTracking={false}");
    expect(setEntry).toContain("contextType !== \"manual_match\"");
    const leagueTracker = setEntry.slice(
      setEntry.indexOf('{contextId && contextType === "live_match"'),
      setEntry.indexOf('{contextId && contextType !== "live_match"')
    );
    expect(leagueTracker).toContain("allowOpponentTracking={false}");
    expect(leagueTracker).not.toContain("opponentNum=");
  });

  it("uses owner-only policies for League shot events, rack records, and pocketed-ball detail", () => {
    const sql = read("supabase/migrations/20261211190000_track_a_rack_league_self_only.sql");
    expect(sql).toContain("context_type = 'live_match'");
    expect(sql).toContain("recorded_by = (select auth.uid())");
    expect(sql).toContain("player_num = (select p.player_num");
    expect(sql).toContain("r.owner_profile_id = (select auth.uid())");
    expect(sql).toContain("r.context_type <> 'live_match'");
    expect(sql).toContain("drop policy if exists \"log or manage own shot events\"");
    expect(sql).not.toMatch(/context_type\s*=\s*'live_match'[\\s\\S]{0,500}current_role_name\(\)\s*=\s*'manager'/);
  });
});


describe("unified account and practice participant contracts", () => {
  it("preserves existing shared and explicitly linked practice participants without name guessing", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("select g.id, g.created_by, 'creator_side'");
    expect(migration).toContain("select g.id, g.shared_with_profile_id, 'opponent_side'");
    expect(migration).toContain("o.linked_profile_id is not null");
    expect(migration).toContain("and o.linked_profile_id <> g.created_by");
    expect(migration).toContain("Never infer identity from a display name alone.");
    expect(migration).toContain("participant_low_id = least(d.created_by");
    expect(migration).toContain("participant_high_id = greatest(d.created_by");
  });


  it("uses stable account codes independently of IBA player identity", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("profiles_account_code_key");
    expect(migration).toContain("public.generate_account_code()");
    expect(migration).toContain("public.request_account_connection");
    expect(migration).toContain("public.respond_account_connection");
    expect(migration).toContain("public.ensure_my_account_code");
    expect(migration).not.toContain("drop column player_num");
  });

  it("requires a recipient approval or reciprocal code entry to connect accounts", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("v_existing.requested_by <> v_me");
    expect(migration).toContain("status = 'connected'");
    expect(migration).toContain("c.requested_by <> v_me");
    expect(migration).toContain("public.respond_account_connection");
  });

  it("authorizes shared-match edits by participant membership while retaining creator-only deletion", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("create policy practice_games_select_participant");
    const updateStart = migration.indexOf("create policy practice_games_update_participant");
    const deleteStart = migration.indexOf("create policy practice_games_delete_creator");
    const updatePolicy = migration.slice(updateStart, deleteStart);
    const deletePolicy = migration.slice(deleteStart, migration.indexOf("drop policy if exists", deleteStart));
    expect(updatePolicy).toContain("p.profile_id = (select auth.uid())");
    expect(updatePolicy).toContain("p.history_shared_at is not null");
    expect(deletePolicy).toContain("using (created_by = (select auth.uid()))");
  });

  it("backfills verified IBA opponents for matches between any two accounts, regardless of creator", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const backfillStart = migration.indexOf("-- Resolve legacy IBA opponents for every account pair");
    const backfillEnd = migration.indexOf("-- Maintain the participant ledger", backfillStart);
    const backfill = migration.slice(backfillStart, backfillEnd);
    expect(backfill).toContain("p.player_num = g.opponent_player_num");
    expect(backfill).toContain("p.id <> g.created_by");
    expect(backfill).toContain("p2.player_num = g.opponent_player_num");
    expect(backfill).toContain("count(*)");
    expect(backfill).not.toContain("auth.uid()");
    expect(backfill).not.toContain("g.created_by =");
  });

  it("keeps connection approval and grouped legacy-history sharing in one workflow", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("legacy_opponent_ids uuid[] not null default '{}'");
    expect(migration).toContain("legacy_practice_game_ids uuid[] not null default '{}'");
    expect(migration).toContain("history_match_count integer not null default 0");
    expect(migration).toContain("create or replace function private.share_account_connection_history");
    expect(migration).toContain("perform private.share_account_connection_history(v_connection.id)");
    expect(migration).toContain("create or replace function public.respond_account_connection");
    expect(migration).toContain("create or replace function public.list_account_connection_tasks");
    expect(migration).not.toContain("practice_history_link_confirmations");
    expect(migration).not.toContain("respond_practice_history_link_confirmation");
    expect(migration).toContain("p_share_history and history_opt_in_requested_by");
    expect(migration).toContain("g.opponent_player_num = (select p.player_num from public.profiles p where p.id = v_other)");
    expect(migration).toContain("g.opponent_player_num = (select p.player_num from public.profiles p where p.id = v_me)");
    expect(migration).toContain("count(distinct g.id)");
  });

  it("does not allow unshared identified participants to read, edit, or delete legacy matches", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const selectStart = migration.lastIndexOf("create policy practice_games_select_participant");
    const selectEnd = migration.indexOf(";", selectStart);
    const selectPolicy = migration.slice(selectStart, selectEnd);
    expect(selectPolicy).toContain("p.history_shared_at is not null");
    const updateStart = migration.indexOf("create policy practice_games_update_participant");
    const deleteStart = migration.indexOf("create policy practice_games_delete_participant");
    const writePolicies = migration.slice(updateStart, migration.indexOf("-- Creator-write compatibility", deleteStart));
    expect(writePolicies).toContain("p.history_shared_at is not null");
    expect(writePolicies).toContain("practice_games.created_by = (select auth.uid())");
  });

  it("stores match participants separately from creator audit metadata", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(migration).toContain("create table if not exists public.practice_match_participants");
    expect(migration).toContain("unique (practice_game_id, profile_id)");
    expect(migration).toContain("public.sync_practice_game_participants");
    expect(migration).toContain("public.list_practice_match_participants");
    expect(migration).toContain("where p.practice_game_id = practice_games.id");
    expect(migration).toContain("and p.profile_id = (select auth.uid())");
  });

  it("loads completed and unfinished practice history by participant membership", () => {
    const db = read("src/db.js");
    const start = db.indexOf("async function listParticipantPracticeGames");
    const end = db.indexOf("export async function getPracticeExportData", start);
    const fn = db.slice(start, end);
    expect(fn).toContain('from("practice_match_participants")');
    expect(fn).toContain('.eq("profile_id", profileId)');
    expect(fn).toContain('from("practice_games")');
    expect(fn).toContain('"list_practice_match_participants"');
    expect(fn).not.toContain('.eq("created_by", profileId)');
  });

  it("submits account connection and optional official IBA verification through one workflow", () => {
    const db = read("src/db.js");
    const admin = read("src/AdminApp.jsx");
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    expect(db).toContain('rpc("submit_account_connection"');
    expect(admin).toContain("YOUR CONNECTION CODE");
    expect(admin).toContain("IBA LEAGUE IDENTITY");
    expect(admin).toContain("Connect Account");
    expect(migration).toContain("public.submit_account_connection");
    expect(migration).toContain("public.preview_account_connection_history");
  });

  it("does not expose the signed-in account code while viewing another profile", () => {
    const db = read("src/db.js");
    const start = db.indexOf("export async function getProfile(userId)");
    const end = db.indexOf("\nexport ", start + 10);
    const fn = db.slice(start, end);
    expect(fn).toContain('supabase.auth.getUser()');
    expect(fn).toContain("authData?.user?.id === userId");
  });

});

describe("existing account full-name completion", () => {
  it("blocks incomplete profiles until both names are saved to the signed-in profile", () => {
    const auth = read("src/AuthContext.jsx");
    const db = read("src/db.js");
    expect(auth).toContain('if (!String(profile.first_name ?? "").trim() || !String(profile.last_name ?? "").trim())');
    expect(auth).toContain("<CompleteProfileName profile={profile} onSaved={setProfile} />");
    expect(auth).toContain('db.updateOwnFullName(profile.id, first, last)');
    expect(auth).toContain("Save and Continue");
    expect(db).toContain("export async function updateOwnFullName(userId, firstName, lastName)");
  });
});

describe("unified Account Code connection consent", () => {
  it("keeps grouped history consent on the connection request and exposes one pending task", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const taskStart = migration.indexOf("create or replace function public.list_account_connection_tasks()");
    const taskEnd = migration.indexOf("revoke all on function public.list_account_connection_tasks", taskStart);
    const tasks = migration.slice(taskStart, taskEnd);
    expect(migration).toContain("legacy_opponent_ids uuid[] not null default '{}'");
    expect(migration).toContain("legacy_practice_game_ids uuid[] not null default '{}'");
    expect(migration).toContain("history_opt_in_requested_by boolean not null default false");
    expect(migration).not.toContain("history_pending_for");
    expect(migration).not.toContain("history_requested_by");
    expect(migration).not.toContain("practice_history_link_confirmations");
    expect(tasks).toContain("and c.status = 'pending'");
    expect(tasks).not.toContain("history_pending_for");
  });

  it("separates account connection from per-identity legacy-history consent", () => {
    const migration = read("supabase/migrations/20261216120000_account_connection_group_consent.sql");
    const responseStart = migration.indexOf("create or replace function public.respond_account_connection(");
    const responseEnd = migration.indexOf("revoke all on function public.respond_account_connection", responseStart);
    const response = migration.slice(responseStart, responseEnd);
    expect(migration).toContain("create table if not exists public.account_connection_history_groups");
    expect(migration).toContain("requester_approved boolean not null default false");
    expect(migration).toContain("recipient_approved boolean not null default false");
    expect(migration).toContain("and g.requester_approved");
    expect(migration).toContain("and g.recipient_approved");
    expect(migration).toContain("g.shared_at is null");
    expect(response).toContain("set status = 'connected'");
    expect(response).not.toContain("perform private.share_account_connection_history");
    expect(migration).toContain("revoke all on function private.share_account_connection_history_legacy(uuid)");
    expect(migration).not.toContain("respond_practice_history_link_confirmation");
  });

  it("lets either account holder review and revise each history group after connecting", () => {
    const admin = read("src/AdminApp.jsx");
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261216120000_account_connection_group_consent.sql");
    expect(admin).toContain("db.approveAccountConnectionHistoryGroups(task.connection_id, selectedKeys)");
    expect(admin).toContain('task.task_status === "history_consent"');
    expect(admin).toContain('task.direction === "incoming" || task.task_status === "history_consent"');
    expect(db).toContain("approveAccountConnectionHistoryGroups(connectionId, identityKeys = [])");
    expect(db).toContain('rpc("approve_account_connection_history_groups"');
    expect(migration).toContain("not g.requester_reviewed");
    expect(migration).toContain("g.requester_approved <> g.recipient_approved");
  });

  it("requires mutual approval of the exact same server-derived identity group", () => {
    const migration = read("supabase/migrations/20261216120000_account_connection_group_consent.sql");
    const approvalStart = migration.indexOf("create or replace function public.approve_account_connection_history_groups(");
    const approvalEnd = migration.indexOf("revoke all on function public.approve_account_connection_history_groups", approvalStart);
    const approval = migration.slice(approvalStart, approvalEnd);
    expect(approval).toContain("v_me in (c.profile_low_id, c.profile_high_id)");
    expect(approval).toContain("identity_key = any(coalesce(p_identity_keys, '{}'))");
    expect(approval).toContain("requester_approved = identity_key");
    expect(approval).toContain("recipient_approved = identity_key");
    expect(approval).toContain("perform private.share_account_connection_history(p_connection_id)");
    expect(approval).not.toContain("p_match_ids");
  });

  it("does not auto-associate legacy manual opponents using names alone", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const requestStart = migration.indexOf("create or replace function public.request_account_connection(");
    const requestEnd = migration.indexOf("revoke all on function public.request_account_connection", requestStart);
    const request = migration.slice(requestStart, requestEnd);
    expect(request).toContain("g.opponent_player_num");
    expect(request).toContain("count(*)");
    expect(request).toContain("into v_new_opponent_ids");
    expect(request).toContain("regexp_replace(trim(o.name)");
    expect(request).not.toContain("set linked_profile_id");
    const shareStart = migration.indexOf("create or replace function private.share_account_connection_history(");
    const shareEnd = migration.indexOf("revoke all on function private.share_account_connection_history", shareStart);
    const share = migration.slice(shareStart, shareEnd);
    expect(share).toContain("set linked_profile_id = v_other");
    expect(share).toContain("c.status = 'connected'");
  });

  it("returns a bounded history preview and renders it in the single connection task", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const admin = read("src/AdminApp.jsx");
    expect(migration).toContain("history_preview jsonb");
    expect(migration).toContain("'practice_game_id', sample.id");
    expect(migration).toContain("'identity_key', grouped.identity_key");
    expect(migration).toContain("'name:' || lower(regexp_replace");
    expect(migration).toContain("g.opponent_player_num = (select p.player_num");
    expect(admin).toContain("task.history_preview ?? []");
    expect(admin).toContain("Possible older match groups");
    expect(admin).toContain("Review older Practice history");
  });

  it("requires a confirmed connection for shared DNO progression visibility", () => {
    const migration = read("supabase/migrations/20261216090000_unified_account_connections_foundation.sql");
    const start = migration.indexOf("create policy practice_dno_progressions_select_participant");
    const end = migration.indexOf(";", start);
    const policy = migration.slice(start, end);
    expect(policy).toContain("c.status = 'connected'");
    expect(policy).toContain("account_connections");
    expect(policy).toContain("created_by = (select auth.uid())");
  });

  it("does not retain obsolete practice identity-link client wrappers", () => {
    const db = read("src/db.js");
    for (const obsolete of [
      "requestPracticeOpponentLink",
      "listPracticeOpponentLinkRequests",
      "createPracticeOpponentClaimCode",
      "redeemPracticeOpponentClaimCode",
      "respondPracticeOpponentLink",
      "cancelPracticeOpponentLinkRequest",
      "searchProfilesByUsername",
    ]) expect(db).not.toContain(obsolete);
    expect(db).toContain('supabase.rpc("submit_account_connection"');
    expect(db).toContain('supabase.rpc("respond_account_connection"');
  });
});


describe("Practice scoring and idempotent finalization regression", () => {
  it("uses a stable submission key so a save retry returns the existing result row", () => {
    const migration = read("supabase/migrations/20261217150000_practice_scoring_idempotent_finalization.sql");
    const db = read("src/db.js");
    const practice = read("src/Practice.jsx");
    expect(migration).toContain("add column if not exists submission_key uuid");
    expect(migration).toContain("practice_game_results_submission_key");
    expect(migration).toContain("and submission_key = p_submission_key");
    expect(db).toContain("p_submission_key: submissionKey");
    expect(practice).toContain("pendingFinalizationRef.current = pending");
    expect(practice).toContain("pending?.submissionKey ?? crypto.randomUUID()");
    expect(practice).toContain("Retry Match Completion");
    expect(practice).toContain("pending?.saved ?? null");
  });

  it("allows overshoot and applies the IBA target and simultaneous-target winner rules", () => {
    const migration = read("supabase/migrations/20261217150000_practice_scoring_idempotent_finalization.sql");
    const finish = migration.slice(migration.indexOf("create or replace function public.finish_practice_game"));
    expect(finish).toContain("v_parent.my_score, 0) >= coalesce(v_my_target");
    expect(finish).toContain("v_parent.opponent_score, 0) >= coalesce(v_opponent_target");
    expect(finish).toContain("if v_my_reached and v_opponent_reached then");
    expect(finish).toContain("order by r.game_number desc");
    expect(finish).toContain("v_winner := v_last_game_winner");
    expect(finish).not.toMatch(/least\s*\(\s*v_parent\.(my_score|opponent_score)/i);
  });

  it("authorizes shared match finalization through the exact consented participant rows", () => {
    const migration = read("supabase/migrations/20261217150000_practice_scoring_idempotent_finalization.sql");
    const finish = migration.slice(migration.indexOf("create or replace function public.finish_practice_game"));
    expect(finish).toContain("security definer");
    expect(finish).toContain("mp.practice_game_id = g.id");
    expect(finish).toContain("mp.profile_id = auth.uid()");
    expect(finish).toContain("mp.history_shared_at is not null");
    expect(finish).toContain("grant execute on function public.finish_practice_game(uuid) to authenticated");
  });

  it("keeps DNO progression owner-relative and active after a loss until explicitly ended", () => {
    const migration = read("supabase/migrations/20261217150000_practice_scoring_idempotent_finalization.sql");
    const finish = migration.slice(migration.indexOf("create or replace function public.finish_practice_game"));
    expect(finish).toContain("v_parent.created_by = v_progression.created_by and v_winner = 'me'");
    expect(finish).toContain("v_parent.created_by <> v_progression.created_by and v_winner = 'opponent'");
    expect(finish).toContain("when v_dno_before < 0 then v_dno_before * 2");
    expect(finish).toContain("when v_dno_before > 0 then 0");
    expect(finish).not.toContain("v_progression_ended := true");
    expect(finish).toContain("set current_earned = v_dno_after,");
  });
});


describe("shared DNO progression owner lookup", () => {
  it("loads owner identity through an authenticated RPC that verifies both participants' consent across every match", () => {
    const db = read("src/db.js");
    const migration = read("supabase/migrations/20261217193000_shared_dno_progression_owner_lookup.sql");
    const start = db.indexOf("async function listParticipantPracticeGames");
    const end = db.indexOf("export async function listMyUnfinishedPracticeGames", start);
    const historyLoader = db.slice(start, end);
    expect(historyLoader).toContain('"list_shared_dno_progression_owners"');
    expect(historyLoader).toContain("progression.progression_id, progression.owner_profile_id");
    expect(historyLoader).not.toContain('.from("practice_dno_progressions")');
    expect(migration).toContain("security definer");
    expect(migration).toContain("auth.uid() in (d.participant_low_id, d.participant_high_id)");
    expect(migration).toContain("c.status = 'connected'");
    expect(migration).toContain("mp.profile_id = d.participant_low_id");
    expect(migration).toContain("mp.profile_id = d.participant_high_id");
    expect(migration).toContain("mp.history_shared_at is not null");
    expect(migration).toContain("grant execute on function public.list_shared_dno_progression_owners(uuid[]) to authenticated");
    expect(migration).toContain("revoke all on function public.list_shared_dno_progression_owners(uuid[]) from public, anon");
  });
});
