-- DNO progression lifecycle and accounting.
-- A DNO progression is distinct from the individual practice matches that advance it.
-- A completed win advances the earned value (10 -> 20 -> 40).
-- A completed loss ends the progression at $0.
-- Ending an in-progress match without a winner ends the progression while preserving
-- the value already earned by prior completed wins.

create table if not exists public.practice_dno_progressions (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete cascade,
  opponent_player_num text,
  opponent_id uuid,
  opponent_name text,
  starting_amount numeric(12,2) not null,
  current_earned numeric(12,2) not null default 0,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  final_result numeric(12,2),
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starting_amount > 0),
  check (current_earned >= 0),
  check (final_result is null or final_result >= 0),
  check ((status = 'active' and ended_at is null and final_result is null)
      or (status = 'ended' and ended_at is not null and final_result is not null))
);

alter table public.practice_games
  add column if not exists dno_progression_id uuid,
  add column if not exists dno_wager_amount numeric(12,2),
  add column if not exists dno_earned_before numeric(12,2),
  add column if not exists dno_earned_after numeric(12,2),
  add column if not exists dno_match_outcome text,
  add column if not exists dno_progression_result numeric(12,2);

alter table public.practice_games
  drop constraint if exists practice_games_dno_match_outcome_valid;
alter table public.practice_games
  add constraint practice_games_dno_match_outcome_valid
    check (dno_match_outcome is null or dno_match_outcome in ('won', 'lost', 'interrupted'));

alter table public.practice_games
  drop constraint if exists practice_games_dno_progression_id_fkey;
alter table public.practice_games
  add constraint practice_games_dno_progression_id_fkey
    foreign key (dno_progression_id)
    references public.practice_dno_progressions(id)
    on delete set null;

create index if not exists practice_dno_progressions_created_by_status_idx
  on public.practice_dno_progressions(created_by, status, created_at desc);
create index if not exists practice_dno_progressions_opponent_player_idx
  on public.practice_dno_progressions(created_by, opponent_player_num, status);
create index if not exists practice_dno_progressions_opponent_id_idx
  on public.practice_dno_progressions(created_by, opponent_id, status);
create index if not exists practice_games_dno_progression_id_idx
  on public.practice_games(dno_progression_id);

alter table public.practice_dno_progressions enable row level security;

revoke all on public.practice_dno_progressions from public;
revoke all on public.practice_dno_progressions from anon;
grant select, insert, update, delete on public.practice_dno_progressions to authenticated;

drop policy if exists practice_dno_progressions_select_own on public.practice_dno_progressions;
create policy practice_dno_progressions_select_own
  on public.practice_dno_progressions
  for select
  to authenticated
  using ((select auth.uid()) = created_by);

drop policy if exists practice_dno_progressions_insert_own on public.practice_dno_progressions;
create policy practice_dno_progressions_insert_own
  on public.practice_dno_progressions
  for insert
  to authenticated
  with check ((select auth.uid()) = created_by);

drop policy if exists practice_dno_progressions_update_own on public.practice_dno_progressions;
create policy practice_dno_progressions_update_own
  on public.practice_dno_progressions
  for update
  to authenticated
  using ((select auth.uid()) = created_by)
  with check ((select auth.uid()) = created_by);

drop policy if exists practice_dno_progressions_delete_own on public.practice_dno_progressions;
create policy practice_dno_progressions_delete_own
  on public.practice_dno_progressions
  for delete
  to authenticated
  using ((select auth.uid()) = created_by);

-- Backfill legacy completed DNO matches into ended progressions. Legacy data did
-- not record explicit progression boundaries, so each inferred historical chain
-- is treated as ended at its last recorded DNO match. This prevents old DNO
-- matches from being summed as independent payouts while keeping their history.
do $$
declare
  v_game record;
  v_previous record;
  v_progression_id uuid;
  v_current numeric(12,2);
  v_wager numeric(12,2);
begin
  for v_game in
    select *
    from public.practice_games
    where practice_type = 'opponent'
      and wager_model = 'match'
      and bet_mode = 'double_or_nothing'
      and completed_at is not null
      and dno_progression_id is null
    order by created_by, coalesce(opponent_player_num, ''), coalesce(opponent_id::text, ''), completed_at, id
  loop
    v_previous := null;
    if v_progression_id is not null then
      select pg.*
      into v_previous
      from public.practice_games pg
      where pg.dno_progression_id = v_progression_id
        and pg.id <> v_game.id
      order by pg.completed_at desc, pg.id desc
      limit 1;
    end if;

    if v_progression_id is null
       or v_previous.winner <> 'me'
       or coalesce(v_previous.my_dno_value, 0) <= 0
       or coalesce(v_game.my_dno_value, 0) <> coalesce(v_previous.my_dno_value, 0) * 2 then
      v_progression_id := gen_random_uuid();
      v_current := case when v_game.winner = 'me' then coalesce(v_game.my_dno_value, 0) else 0 end;
      v_wager := coalesce(v_game.bet_amount, 0);
      insert into public.practice_dno_progressions
        (id, created_by, opponent_player_num, opponent_id, opponent_name,
         starting_amount, current_earned, status, final_result, ended_at)
      values
        (v_progression_id, v_game.created_by, v_game.opponent_player_num, v_game.opponent_id,
         v_game.opponent_name, v_wager, v_current, 'ended', v_current, v_game.completed_at);
    else
      v_current := case when v_game.winner = 'me' then coalesce(v_game.my_dno_value, 0) else 0 end;
      update public.practice_dno_progressions
      set current_earned = v_current,
          final_result = v_current,
          ended_at = v_game.completed_at,
          updated_at = now()
      where id = v_progression_id;
    end if;

    update public.practice_games
    set dno_progression_id = v_progression_id,
        dno_wager_amount = case
          when v_previous.winner = 'me' and coalesce(v_previous.my_dno_value, 0) > 0
            then coalesce(v_previous.my_dno_value, 0)
          else coalesce(v_game.bet_amount, 0)
        end,
        dno_earned_before = case
          when v_previous.winner = 'me' and coalesce(v_previous.my_dno_value, 0) > 0
            then coalesce(v_previous.my_dno_value, 0)
          else 0
        end,
        dno_earned_after = case when v_game.winner = 'me' then coalesce(v_game.my_dno_value, 0) else 0 end,
        dno_match_outcome = case when v_game.winner = 'me' then 'won' else 'lost' end,
        dno_progression_result = v_current,
        my_winnings = case when v_game.winner = 'me' then coalesce(v_game.my_winnings, 0) else 0 end,
        opponent_winnings = 0
    where id = v_game.id;
  end loop;

  update public.practice_games pg
  set dno_progression_result = p.final_result
  from public.practice_dno_progressions p
  where pg.dno_progression_id = p.id
    and p.status = 'ended';
end
$$;

drop function if exists public.end_dno_progression(uuid);
create or replace function public.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
begin
  select * into v_progression
  from public.practice_dno_progressions
  where id = p_progression_id
    and created_by = (select auth.uid())
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'DNO progression not found or access denied';
  end if;

  if v_progression.status = 'ended' then
    return jsonb_build_object(
      'id', v_progression.id,
      'status', v_progression.status,
      'final_result', v_progression.final_result
    );
  end if;

  update public.practice_dno_progressions
  set status = 'ended',
      final_result = current_earned,
      ended_at = now(),
      updated_at = now()
  where id = v_progression.id;

  update public.practice_games
  set dno_progression_result = v_progression.current_earned
  where dno_progression_id = v_progression.id;

  return jsonb_build_object(
    'id', v_progression.id,
    'status', 'ended',
    'final_result', v_progression.current_earned
  );
end;
$function$;

revoke all on function public.end_dno_progression(uuid) from public, anon;
grant execute on function public.end_dno_progression(uuid) to authenticated;

drop function if exists public.finish_practice_game(uuid);
create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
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
begin
  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and created_by = (select auth.uid())
  for update;

  if not found then
    raise exception 'Practice session not found or access denied';
  end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', v_parent.completed_at,
      'winner', v_parent.winner
    );
  end if;

  if v_parent.practice_type = 'opponent' then
    v_my_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.my_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games
    end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games
    end;

    if v_parent.my_score >= v_my_target then
      v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then
      v_winner := 'opponent';
    end if;
  end if;

  v_winner := coalesce(v_parent.winner, v_winner);

  if v_parent.practice_type = 'opponent'
     and v_parent.bet_mode = 'double_or_nothing'
     and v_parent.dno_progression_id is not null then

    select * into v_progression
    from public.practice_dno_progressions
    where id = v_parent.dno_progression_id
      and created_by = (select auth.uid())
    for update;

    if not found then
      raise exception 'DNO progression not found or access denied';
    end if;

    if v_progression.status <> 'active' then
      raise exception 'This DNO progression has already ended';
    end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_winner is null then
      -- The match is being ended without a winner. The unfinished match does
      -- not change the already-earned DNO value, but the progression ends.
      update public.practice_dno_progressions
      set status = 'ended',
          final_result = v_dno_before,
          ended_at = now(),
          updated_at = now()
      where id = v_progression.id;

      update public.practice_games
      set completed_at = coalesce(completed_at, now()),
          winner = null,
          wager_settled = false,
          my_winnings = 0,
          opponent_winnings = 0,
          my_dno_value = v_dno_before,
          opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before,
          dno_earned_after = null,
          dno_match_outcome = 'interrupted',
          dno_progression_result = v_dno_before
      where id = p_practice_game_id;

      update public.practice_games
      set dno_progression_result = v_dno_before
      where dno_progression_id = v_progression.id;

      return jsonb_build_object(
        'id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null,
        'dno_progression_result', v_dno_before
      );
    end if;

    v_actual_amount := case
      when v_dno_before > 0 then v_dno_before
      else v_progression.starting_amount
    end;

    if v_winner = 'me' then
      v_dno_after := v_actual_amount * 2;
      v_my_winnings := v_dno_after;
      v_my_dno := v_dno_after;
      v_dno_outcome := 'won';

      update public.practice_dno_progressions
      set current_earned = v_dno_after,
          updated_at = now()
      where id = v_progression.id;
    else
      -- A completed DNO loss pays $0. The player does not owe the opponent
      -- the current DNO amount, and the progression ends at $0.
      v_dno_after := 0;
      v_my_winnings := 0;
      v_opponent_winnings := 0;
      v_my_dno := 0;
      v_dno_outcome := 'lost';

      update public.practice_dno_progressions
      set current_earned = 0,
          status = 'ended',
          final_result = 0,
          ended_at = now(),
          updated_at = now()
      where id = v_progression.id;
    end if;

    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        winner = coalesce(winner, v_winner),
        my_winnings = v_my_winnings,
        opponent_winnings = v_opponent_winnings,
        my_dno_value = v_my_dno,
        opponent_dno_value = 0,
        wager_settled = true,
        dno_wager_amount = v_actual_amount,
        dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after,
        dno_match_outcome = v_dno_outcome,
        dno_progression_result = case
          when v_dno_outcome = 'lost' then 0
          else null
        end
    where id = p_practice_game_id;

    if v_dno_outcome = 'lost' then
      update public.practice_games
      set dno_progression_result = 0
      where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object(
      'id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', case when v_dno_outcome = 'lost' then 0 else v_dno_after end
    );
  end if;

  -- Non-DNO match-level wager behavior remains unchanged.
  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then
      raise exception 'A valid match wager is required before completion';
    end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then
      raise exception 'Single Game supports Single Wager only';
    end if;

    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then
      v_my_winnings := v_actual_amount;
    else
      v_opponent_winnings := v_actual_amount;
    end if;
  else
    v_my_winnings := coalesce(v_parent.my_winnings, 0);
    v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()),
      winner = coalesce(winner, v_winner),
      my_winnings = v_my_winnings,
      opponent_winnings = v_opponent_winnings,
      wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id)
  );
end;
$function$;

revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;
