-- Repair the verified Jason/Bill DNO progression and prevent future duplicate
-- unfinished matches. This is scoped to the three blank duplicate rows found
-- in progression c540f5fe-e312-4b26-abaa-9331b7c80bf4.
delete from public.practice_games g
where g.id in (
  'f8f17aee-f4f2-4082-81cd-c98527e3050c'::uuid,
  'cdb6d1ea-a6a6-43e3-b6d9-96641df0f87d'::uuid,
  '1f8afd49-093c-49a6-ad4b-3126667d99ba'::uuid
)
  and g.dno_progression_id = 'c540f5fe-e312-4b26-abaa-9331b7c80bf4'::uuid
  and g.completed_at is null
  and g.winner is null
  and coalesce(g.my_score, 0) = 0
  and coalesce(g.opponent_score, 0) = 0
  and not exists (select 1 from public.practice_game_results r where r.practice_game_id = g.id)
  and not exists (select 1 from public.shot_events s where s.context_id = g.id)
  and not exists (select 1 from public.track_a_rack_racks t where t.context_id = g.id);

-- The one preserved active match has a 7-15 score and is a $40 continuation.
update public.practice_games
set bet_amount = 40
where id = 'ced9bf76-a79a-4607-b662-5ea5a9c0b86a'::uuid
  and dno_progression_id = 'c540f5fe-e312-4b26-abaa-9331b7c80bf4'::uuid
  and completed_at is null
  and winner is null
  and my_score = 7
  and opponent_score = 15
  and exists (select 1 from public.practice_game_results r where r.practice_game_id = public.practice_games.id);

create unique index if not exists practice_games_one_open_dno_match_per_progression
  on public.practice_games (dno_progression_id)
  where dno_progression_id is not null
    and completed_at is null
    and winner is null;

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
    -- The wager on this match is the next step in the progression.
    v_wager := case when v_before <> 0 then abs(v_before) * 2 else v_progression.starting_amount end;
    if v_match.match_outcome = 'draw' then
      v_after := v_before;
      v_outcome := 'draw';
    elsif v_match.winner = 'me' then
      v_after := case when v_before > 0 then v_before * 2
                      when v_before < 0 then 0
                      else v_progression.starting_amount end;
      v_outcome := 'won';
    elsif v_match.winner = 'opponent' then
      v_after := case when v_before < 0 then v_before * 2
                      when v_before > 0 then 0
                      else -v_progression.starting_amount end;
      v_outcome := 'lost';
    else
      v_after := v_before;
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
