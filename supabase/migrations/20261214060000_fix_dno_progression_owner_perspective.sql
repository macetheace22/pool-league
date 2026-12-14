-- DNO outcomes must always be evaluated from the progression owner's perspective.
-- practice_games.winner is recorded from the creator's perspective, and the
-- creator can change between matches when the linked opponent starts a match.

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
  v_owner_won boolean;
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
    select g.id, g.created_by, g.winner, g.match_outcome, g.completed_at
    from public.practice_games g
    where g.dno_progression_id = v_progression.id
      and g.completed_at is not null
    order by g.completed_at, g.played_at, g.id
  loop
    v_before := v_amount;
    v_wager := case when v_before <> 0 then abs(v_before) * 2 else v_progression.starting_amount end;

    if v_match.match_outcome = 'draw' then
      v_after := v_before;
      v_outcome := 'draw';
    elsif v_match.winner in ('me', 'opponent') then
      -- "me" means the match creator won. "opponent" means the other
      -- participant won. Translate that to the progression owner's identity.
      v_owner_won := (v_match.created_by = v_progression.created_by and v_match.winner = 'me')
                  or (v_match.created_by <> v_progression.created_by and v_match.winner = 'opponent');
      if v_owner_won then
        v_after := case when v_before > 0 then v_before * 2
                        when v_before < 0 then 0
                        else v_progression.starting_amount end;
        v_outcome := 'won';
      else
        v_after := case when v_before < 0 then v_before * 2
                        when v_before > 0 then 0
                        else -v_progression.starting_amount end;
        v_outcome := 'lost';
      end if;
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
        my_dno_value = case when v_match.created_by = v_progression.created_by
          then greatest(v_after, 0) else greatest(-v_after, 0) end,
        opponent_dno_value = case when v_match.created_by = v_progression.created_by
          then greatest(-v_after, 0) else greatest(v_after, 0) end,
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

-- Repair the verified Jason-owned progression. Match 2 was won by Jason
-- (the match creator was Bill, so winner='opponent'). Match 3 is already open.
update public.practice_games
set dno_match_outcome = 'won',
    dno_earned_before = 20,
    dno_earned_after = 40,
    dno_wager_amount = 40,
    my_dno_value = 0,
    opponent_dno_value = 40,
    my_winnings = 0,
    opponent_winnings = 0,
    wager_settled = false
where id = 'ced9bf76-a79a-4607-b662-5ea5a9c0b86a'::uuid
  and dno_progression_id = 'c540f5fe-e312-4b26-abaa-9331b7c80bf4'::uuid
  and created_by = '8b5174ba-f298-4512-8017-05302923cff0'::uuid
  and winner = 'opponent'
  and completed_at is not null
  and dno_earned_before = 20
  and dno_earned_after = 0;

update public.practice_dno_progressions
set current_earned = 40,
    updated_at = now()
where id = 'c540f5fe-e312-4b26-abaa-9331b7c80bf4'::uuid
  and created_by = '62579738-b52c-45b5-b8a1-1fb4f5dffb95'::uuid
  and status = 'active'
  and current_earned = 0;

update public.practice_games
set bet_amount = 80,
    dno_wager_amount = 80,
    dno_earned_before = 40,
    dno_earned_after = 40,
    dno_match_outcome = null
where id = 'ed7e399c-561e-49dd-85fd-f4d0dbf7955b'::uuid
  and dno_progression_id = 'c540f5fe-e312-4b26-abaa-9331b7c80bf4'::uuid
  and created_by = '62579738-b52c-45b5-b8a1-1fb4f5dffb95'::uuid
  and completed_at is null
  and winner is null
  and bet_amount = 40;
