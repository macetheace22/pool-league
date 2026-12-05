-- Fix DNO progression ordering to use the Practice match timestamp column.
-- practice_games uses played_at; it does not have created_at.
create or replace function public.recalculate_dno_progression(p_progression_id uuid)
returns numeric(12,2)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_match record;
  v_caller_player_num text;
  v_amount numeric(12,2) := 0;
  v_before numeric(12,2);
  v_after numeric(12,2);
  v_wager numeric(12,2);
  v_outcome text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p where p.id = (select auth.uid());

  select * into v_progression
  from public.practice_dno_progressions p
  where p.id = p_progression_id
    and (p.created_by = (select auth.uid()) or p.opponent_player_num = v_caller_player_num)
  for update;

  if not found or (select auth.uid()) is null then
    raise exception 'DNO progression not found or access denied' using errcode = '42501';
  end if;

  for v_match in
    select g.id, g.winner, g.match_outcome, g.completed_at
    from public.practice_games g
    where g.dno_progression_id = v_progression.id
      and g.completed_at is not null
    order by g.completed_at, g.played_at, g.id
  loop
    v_before := v_amount;
    if v_match.match_outcome = 'draw' then
      v_after := v_before;
      v_wager := case when v_before <> 0 then abs(v_before) else v_progression.starting_amount end;
      v_outcome := 'draw';
    elsif v_match.winner = 'me' then
      v_wager := case when v_before > 0 then v_before else v_progression.starting_amount end;
      v_after := case when v_before > 0 then v_before * 2
                      when v_before < 0 then 0
                      else v_progression.starting_amount end;
      v_outcome := 'won';
    elsif v_match.winner = 'opponent' then
      v_wager := case when v_before < 0 then abs(v_before) else v_progression.starting_amount end;
      v_after := case when v_before < 0 then v_before * 2
                      when v_before > 0 then 0
                      else -v_progression.starting_amount end;
      v_outcome := 'lost';
    else
      v_after := v_before;
      v_wager := case when v_before <> 0 then abs(v_before) else v_progression.starting_amount end;
      v_outcome := 'interrupted';
    end if;

    v_amount := v_after;
    update public.practice_games
    set dno_wager_amount = v_wager,
        dno_earned_before = v_before,
        dno_earned_after = v_after,
        dno_match_outcome = v_outcome,
        my_dno_value = greatest(v_after, 0),
        opponent_dno_value = greatest(-v_after, 0),
        my_winnings = 0,
        opponent_winnings = 0,
        wager_settled = false,
        dno_progression_result = case when v_progression.status = 'ended' then v_amount else null end
    where id = v_match.id;
  end loop;

  update public.practice_dno_progressions
  set current_earned = v_amount,
      final_result = case when status = 'ended' then v_amount else null end,
      updated_at = now()
  where id = v_progression.id;

  update public.practice_games
  set dno_progression_result = case when v_progression.status = 'ended' then v_amount else null end
  where dno_progression_id = v_progression.id;

  return v_amount;
end;
$function$;

revoke all on function public.recalculate_dno_progression(uuid) from public, anon;
grant execute on function public.recalculate_dno_progression(uuid) to authenticated;
