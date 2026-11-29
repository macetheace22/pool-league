-- Safely migrate completed legacy matches with no wager ledger and permit either participant to edit.
update public.practice_games g
set wager_model = 'match', wager_settled = false
where g.practice_type = 'opponent' and g.completed_at is not null
  and g.wager_model = 'rack' and g.bet_mode is null and g.bet_amount is null
  and coalesce(g.my_winnings,0)=0 and coalesce(g.opponent_winnings,0)=0
  and not exists (
    select 1 from public.practice_game_results r
    where r.practice_game_id=g.id
      and (r.bet_mode is not null or r.bet_amount is not null
        or r.bet_amount_override is not null
        or coalesce(r.my_winnings,0)<>0 or coalesce(r.opponent_winnings,0)<>0)
  );

create or replace function public.update_completed_practice_wagers(
  p_practice_game_id uuid, p_bet_mode text, p_bet_amount numeric
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_is_creator boolean;
  v_winner text;
  v_previous_winner text;
  v_previous_dno numeric(12,2);
  v_other_profile_id uuid;
  v_amount numeric(12,2);
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
  v_opponent_dno numeric(12,2) := 0;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;

  select g.* into v_parent from public.practice_games g
  where g.id=p_practice_game_id and (
    g.created_by=(select auth.uid())
    or g.shared_with_profile_id=(select auth.uid())
    or exists (
      select 1 from public.practice_opponents po
      where po.id=g.opponent_id and po.created_by=g.created_by
        and po.linked_profile_id=(select auth.uid())
    )
  ) for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode='42501';
  end if;
  v_is_creator := v_parent.created_by=(select auth.uid());

  if v_parent.practice_type<>'opponent' or v_parent.wager_model<>'match'
     or v_parent.completed_at is null then
    raise exception 'Only completed match-level opponent sessions can have wager history edited';
  end if;
  if v_parent.winner is null or v_parent.winner not in ('me','opponent') then
    raise exception 'A wager can only be edited when the completed match has a winner';
  end if;
  if p_bet_mode is null or p_bet_mode not in ('single','double_or_nothing') or p_bet_amount is null or p_bet_amount<=0 then
    raise exception 'Enter a valid match wager greater than $0';
  end if;
  if v_parent.scoring_method='single_game' and p_bet_mode<>'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;

  v_winner := case when v_is_creator then v_parent.winner
    when v_parent.winner='me' then 'opponent' else 'me' end;
  if v_is_creator then
    select po.linked_profile_id into v_other_profile_id
    from public.practice_opponents po
    where po.id=v_parent.opponent_id and po.created_by=v_parent.created_by;
  else
    v_other_profile_id := v_parent.created_by;
  end if;
  v_amount := p_bet_amount;

  if p_bet_mode='double_or_nothing' then
    select
      case when previous.created_by=(select auth.uid()) then previous.winner
        when previous.winner='me' then 'opponent'
        when previous.winner='opponent' then 'me' else null end,
      case when previous.created_by=(select auth.uid())
        then coalesce(previous.my_dno_value,0)
        else coalesce(previous.opponent_dno_value,0) end
    into v_previous_winner,v_previous_dno
    from public.practice_games previous
    where previous.practice_type='opponent' and previous.wager_model='match'
      and previous.completed_at is not null and previous.completed_at<v_parent.completed_at
      and (
        (previous.created_by=(select auth.uid()) and (
          (v_other_profile_id is not null and exists (
            select 1 from public.practice_opponents po
            where po.id=previous.opponent_id and po.created_by=previous.created_by
              and po.linked_profile_id=v_other_profile_id
          ))
          or (v_other_profile_id is null and previous.opponent_id=v_parent.opponent_id)
        ))
        or
        (v_other_profile_id is not null and previous.created_by=v_other_profile_id and exists (
          select 1 from public.practice_opponents po
          where po.id=previous.opponent_id and po.created_by=previous.created_by
            and po.linked_profile_id=(select auth.uid())
        ))
      )
    order by previous.completed_at desc limit 1;

    if found and v_previous_winner='me' and coalesce(v_previous_dno,0)>0 then
      v_amount:=v_previous_dno*2;
    end if;
  end if;

  if v_winner='me' then
    v_my_winnings:=v_amount;
    if p_bet_mode='double_or_nothing' then v_my_dno:=v_amount; end if;
  else
    v_opponent_winnings:=v_amount;
  end if;

  update public.practice_games set
    bet_mode=p_bet_mode, bet_amount=p_bet_amount,
    my_winnings=case when v_is_creator then v_my_winnings else v_opponent_winnings end,
    opponent_winnings=case when v_is_creator then v_opponent_winnings else v_my_winnings end,
    my_dno_value=case when v_is_creator then v_my_dno else 0 end,
    opponent_dno_value=case when v_is_creator then 0 else v_my_dno end,
    wager_settled=true
  where id=p_practice_game_id;

  return jsonb_build_object('practice_game_id',p_practice_game_id,
    'bet_mode',p_bet_mode,'bet_amount',p_bet_amount,
    'my_winnings',case when v_is_creator then v_my_winnings else v_opponent_winnings end,
    'opponent_winnings',case when v_is_creator then v_opponent_winnings else v_my_winnings end,
    'my_dno_value',case when v_is_creator then v_my_dno else 0 end,
    'opponent_dno_value',case when v_is_creator then 0 else v_my_dno end);
end;
$function$;

revoke all on function public.update_completed_practice_wagers(uuid,text,numeric) from public,anon;
grant execute on function public.update_completed_practice_wagers(uuid,text,numeric) to authenticated;
