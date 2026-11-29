-- Allow owners to correct wager mode and amount rack by rack on completed practice matches.
-- The existing per-rack bet_mode/bet_amount fields remain the default wager setup.
-- bet_amount_override is optional and records a one-rack exception to the normal
-- Single Wager amount or DNO doubling progression.

alter table public.practice_game_results
  add column if not exists bet_amount_override numeric(12,2);

alter table public.practice_game_results
  drop constraint if exists practice_game_results_bet_amount_override_positive;

alter table public.practice_game_results
  add constraint practice_game_results_bet_amount_override_positive
    check (bet_amount_override is null or bet_amount_override > 0);

create or replace function public.update_completed_practice_wagers(
  p_practice_game_id uuid,
  p_wagers jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_row public.practice_game_results%rowtype;
  v_item jsonb;
  v_count integer;
  v_index integer := 0;
  v_mode text;
  v_base_amount numeric(12,2);
  v_override numeric(12,2);
  v_actual_amount numeric(12,2);
  v_my_dno numeric(12,2) := 0;
  v_opponent_dno numeric(12,2) := 0;
  v_my_settled numeric(12,2) := 0;
  v_opponent_settled numeric(12,2) := 0;
  v_my_after numeric(12,2) := 0;
  v_opponent_after numeric(12,2) := 0;
  v_my_dno_after numeric(12,2) := 0;
  v_opponent_dno_after numeric(12,2) := 0;
  v_last_mode text;
  v_last_base_amount numeric(12,2);
begin
  if jsonb_typeof(p_wagers) <> 'array' then
    raise exception 'Wager edits must be supplied as an array';
  end if;

  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and created_by = (select auth.uid())
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  if v_parent.practice_type <> 'opponent' or v_parent.completed_at is null then
    raise exception 'Only completed opponent practice matches can have wager history edited';
  end if;

  select count(*)::integer into v_count
  from public.practice_game_results
  where practice_game_id = p_practice_game_id;

  if jsonb_array_length(p_wagers) <> v_count then
    raise exception 'Wager edits must include every rack in the match';
  end if;

  for v_row in
    select * from public.practice_game_results
    where practice_game_id = p_practice_game_id
    order by game_number
    for update
  loop
    v_item := p_wagers -> v_index;

    if (v_item->>'game_number')::integer is distinct from v_row.game_number then
      raise exception 'Wager edits must match the saved rack order';
    end if;

    v_mode := v_item->>'bet_mode';
    v_base_amount := nullif(v_item->>'bet_amount', '')::numeric(12,2);
    v_override := nullif(v_item->>'bet_amount_override', '')::numeric(12,2);

    if v_mode is null or v_mode not in ('single', 'double_or_nothing') then
      raise exception 'Each rack requires a valid wager mode';
    end if;
    if v_base_amount is null or v_base_amount <= 0 then
      raise exception 'Each rack requires a wager amount greater than $0';
    end if;
    if v_override is not null and v_override <= 0 then
      raise exception 'Rack wager overrides must be greater than $0';
    end if;

    v_my_settled := greatest(0, coalesce(v_my_after, 0) - coalesce(v_my_dno, 0));
    v_opponent_settled := greatest(0, coalesce(v_opponent_after, 0) - coalesce(v_opponent_dno, 0));
    v_my_dno_after := 0;
    v_opponent_dno_after := 0;
    v_my_after := v_my_settled;
    v_opponent_after := v_opponent_settled;

    if v_mode = 'double_or_nothing' then
      v_actual_amount := coalesce(v_override,
        case when v_row.winner = 'me'
          then case when v_my_dno > 0 then v_my_dno * 2 else v_base_amount end
          else case when v_opponent_dno > 0 then v_opponent_dno * 2 else v_base_amount end
        end);
    else
      v_actual_amount := coalesce(v_override, v_base_amount);
    end if;

    if v_mode = 'double_or_nothing' then
      if v_row.winner = 'me' then
        v_my_dno_after := v_actual_amount;
        v_my_after := v_my_settled + v_actual_amount;
      else
        v_opponent_dno_after := v_actual_amount;
        v_opponent_after := v_opponent_settled + v_actual_amount;
      end if;
    else
      if v_row.winner = 'me' then
        v_my_after := v_my_settled + v_actual_amount;
      else
        v_opponent_after := v_opponent_settled + v_actual_amount;
      end if;
    end if;

    update public.practice_game_results
    set bet_mode = v_mode,
        bet_amount = v_base_amount,
        bet_amount_override = v_override,
        my_winnings = v_my_after,
        opponent_winnings = v_opponent_after,
        my_dno_value_after = v_my_dno_after,
        opponent_dno_value_after = v_opponent_dno_after
    where id = v_row.id;

    v_my_dno := v_my_dno_after;
    v_opponent_dno := v_opponent_dno_after;
    v_last_mode := v_mode;
    v_last_base_amount := v_base_amount;
    v_index := v_index + 1;
  end loop;

  update public.practice_games
  set bet_mode = v_last_mode,
      bet_amount = v_last_base_amount,
      my_winnings = coalesce(v_my_after, 0),
      opponent_winnings = coalesce(v_opponent_after, 0),
      my_dno_value = coalesce(v_my_dno, 0),
      opponent_dno_value = coalesce(v_opponent_dno, 0)
  where id = p_practice_game_id;

  return jsonb_build_object(
    'practice_game_id', p_practice_game_id,
    'my_winnings', coalesce(v_my_after, 0),
    'opponent_winnings', coalesce(v_opponent_after, 0),
    'my_dno_value', coalesce(v_my_dno, 0),
    'opponent_dno_value', coalesce(v_opponent_dno, 0)
  );
end;
$function$;

revoke all on function public.update_completed_practice_wagers(uuid, jsonb) from public, anon;
grant execute on function public.update_completed_practice_wagers(uuid, jsonb) to authenticated;
