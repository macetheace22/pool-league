-- Fix DNO finalization for a shared match when the DNO progression
-- belongs to the other connected participant.
--
-- Match history consent is recorded in practice_match_participants. The
-- progression's own history_shared_at may remain null for an older active
-- progression, so an invoker query is hidden by progression RLS. This RPC
-- bypasses that table RLS only after explicitly authorizing the caller against
-- the active match participant ledger and connected account relationship.
-- It does not broaden historical progression visibility or change consent.

create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_progression public.practice_dno_progressions%rowtype;
  v_winner text := null;
  v_my_target integer;
  v_opponent_target integer;
  v_actual_amount numeric(12,2) := 0;
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
  v_dno_before numeric(12,2) := 0;
  v_dno_after numeric(12,2);
  v_dno_outcome text;
  v_caller_id uuid := auth.uid();
begin
  if v_caller_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and exists (
      select 1 from public.practice_match_participants mp
      where mp.practice_game_id = practice_games.id
        and mp.profile_id = v_caller_id
        and (practice_games.created_by = v_caller_id or mp.history_shared_at is not null)
    )
  for update;

  if not found then raise exception 'Practice session not found or access denied'; end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object('id', p_practice_game_id, 'completed_at', v_parent.completed_at, 'winner', v_parent.winner);
  end if;

  if v_parent.practice_type = 'opponent' then
    v_my_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.my_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    if v_parent.my_score >= v_my_target then v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then v_winner := 'opponent';
    end if;
  end if;

  v_winner := coalesce(v_parent.winner, v_winner);

  if v_parent.practice_type = 'opponent' and v_parent.bet_mode = 'double_or_nothing' and v_parent.dno_progression_id is not null then
    -- This SECURITY DEFINER function bypasses progression-table RLS only
    -- after checking the active match's participant ledger and connected
    -- account relationship. history_shared_at on the progression itself is
    -- not required: the match participants carry the actual consent record.
    select d.* into v_progression
    from public.practice_dno_progressions d
    where d.id = v_parent.dno_progression_id
      and d.created_by = v_parent.created_by
      and d.status = 'active'
      and d.participant_low_id is not null
      and d.participant_high_id is not null
      and exists (
        select 1 from public.practice_match_participants mp
        where mp.practice_game_id = v_parent.id
          and mp.profile_id = d.participant_low_id
      )
      and exists (
        select 1 from public.practice_match_participants mp
        where mp.practice_game_id = v_parent.id
          and mp.profile_id = d.participant_high_id
      )
      and (
        d.created_by = v_caller_id
        or (
          v_caller_id in (d.participant_low_id, d.participant_high_id)
          and exists (
            select 1 from public.practice_match_participants mp
            where mp.practice_game_id = v_parent.id
              and mp.profile_id = v_caller_id
              and mp.history_shared_at is not null
          )
          and exists (
            select 1 from public.account_connections c
            where c.status = 'connected'
              and v_caller_id in (c.profile_low_id, c.profile_high_id)
              and (
                case
                  when d.participant_low_id = v_caller_id then d.participant_high_id
                  else d.participant_low_id
                end
              ) in (c.profile_low_id, c.profile_high_id)
          )
        )
      )
    for update;

    if not found then raise exception 'DNO progression not found or access denied'; end if;
    if v_progression.status <> 'active' then raise exception 'This DNO progression has already ended'; end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_winner is null then
      update public.practice_dno_progressions
      set status = 'ended', final_result = v_dno_before, ended_at = now(), updated_at = now()
      where id = v_progression.id;
      update public.practice_games
      set completed_at = coalesce(completed_at, now()), winner = null, wager_settled = false,
          my_winnings = 0, opponent_winnings = 0, my_dno_value = v_dno_before, opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before, dno_earned_after = null,
          dno_match_outcome = 'interrupted', dno_progression_result = v_dno_before
      where id = p_practice_game_id;
      update public.practice_games set dno_progression_result = v_dno_before where dno_progression_id = v_progression.id;
      return jsonb_build_object('id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null, 'dno_progression_result', v_dno_before);
    end if;

    v_actual_amount := case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end;

    if v_winner = 'me' then
      v_dno_after := v_actual_amount * 2;
      v_my_winnings := v_dno_after;
      v_my_dno := v_dno_after;
      v_dno_outcome := 'won';
      update public.practice_dno_progressions set current_earned = v_dno_after, updated_at = now() where id = v_progression.id;
    else
      v_dno_after := 0;
      v_my_winnings := 0;
      v_opponent_winnings := 0;
      v_my_dno := 0;
      v_dno_outcome := 'lost';
      update public.practice_dno_progressions
      set current_earned = 0, status = 'ended', final_result = 0, ended_at = now(), updated_at = now()
      where id = v_progression.id;
    end if;

    update public.practice_games
    set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
        my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings,
        my_dno_value = v_my_dno, opponent_dno_value = 0, wager_settled = true,
        dno_wager_amount = v_actual_amount, dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after, dno_match_outcome = v_dno_outcome,
        dno_progression_result = case when v_dno_outcome = 'lost' then 0 else null end
    where id = p_practice_game_id;

    if v_dno_outcome = 'lost' then
      update public.practice_games set dno_progression_result = 0 where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object('id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', case when v_dno_outcome = 'lost' then 0 else v_dno_after end);
  end if;

  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then raise exception 'A valid match wager is required before completion'; end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then raise exception 'Single Game supports Single Wager only'; end if;
    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then v_my_winnings := v_actual_amount; else v_opponent_winnings := v_actual_amount; end if;
  else
    v_my_winnings := coalesce(v_parent.my_winnings, 0);
    v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
      my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings, wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object('id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id));
end;
$function$;

revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;

comment on function public.finish_practice_game(uuid) is
  'Completes an authorized Practice match; shared DNO progression access is validated through match participants and connected accounts, independent of progression history_shared_at.';
