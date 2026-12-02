create or replace function public.update_practice_game_wager_config(
  p_practice_game_id uuid,
  p_bet_mode text,
  p_bet_amount numeric,
  p_dno_progression_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_game public.practice_games%rowtype;
  v_progression public.practice_dno_progressions%rowtype;
  v_caller uuid := (select auth.uid());
  v_creator_player_num text;
  v_shared_player_num text;
begin
  if v_caller is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_game
  from public.practice_games
  where id = p_practice_game_id
    and (created_by = v_caller or shared_with_profile_id = v_caller)
  for update;

  if not found then
    raise exception 'Practice session not found or access denied' using errcode = '42501';
  end if;

  if v_game.completed_at is not null then
    raise exception 'A completed practice session cannot be changed';
  end if;
  if v_game.practice_type <> 'opponent' or v_game.wager_model <> 'match' then
    raise exception 'Only opponent match wagers can be changed';
  end if;
  if p_bet_mode not in ('single', 'double_or_nothing')
     or p_bet_amount is null or p_bet_amount <= 0 then
    raise exception 'A valid wager mode and amount are required';
  end if;
  if v_game.scoring_method = 'single_game' and p_bet_mode <> 'single' then
    raise exception 'Single Game supports Single Wager only';
  end if;

  if p_bet_mode = 'double_or_nothing' then
    if p_dno_progression_id is null then
      raise exception 'A DNO progression is required';
    end if;

    select * into v_progression
    from public.practice_dno_progressions
    where id = p_dno_progression_id
      and status = 'active'
    for update;

    if not found then
      raise exception 'The DNO progression is not active';
    end if;

    select player_num into v_creator_player_num
    from public.profiles where id = v_game.created_by;
    select player_num into v_shared_player_num
    from public.profiles where id = v_game.shared_with_profile_id;

    if not (
      (v_progression.created_by = v_game.created_by
       and (
         (v_game.opponent_player_num is not null
          and v_progression.opponent_player_num = v_game.opponent_player_num)
         or (v_game.opponent_id is not null
             and v_progression.opponent_id = v_game.opponent_id)
       ))
      or
      (v_game.shared_with_profile_id is not null
       and v_progression.created_by = v_game.shared_with_profile_id
       and v_progression.opponent_player_num = v_creator_player_num)
    ) then
      raise exception 'The DNO progression does not belong to these match participants'
        using errcode = '42501';
    end if;
  elsif p_dno_progression_id is not null then
    raise exception 'A single wager cannot reference a DNO progression';
  end if;

  update public.practice_games
  set bet_mode = p_bet_mode,
      bet_amount = p_bet_amount,
      dno_progression_id = p_dno_progression_id,
      wager_settled = false,
      my_winnings = 0,
      opponent_winnings = 0,
      my_dno_value = 0,
      opponent_dno_value = 0,
      dno_wager_amount = null,
      dno_earned_before = null,
      dno_earned_after = null,
      dno_match_outcome = null,
      dno_progression_result = null
  where id = p_practice_game_id;

  update public.practice_game_results
  set bet_mode = p_bet_mode,
      bet_amount = p_bet_amount
  where practice_game_id = p_practice_game_id;

  return jsonb_build_object(
    'id', p_practice_game_id,
    'bet_mode', p_bet_mode,
    'bet_amount', p_bet_amount,
    'dno_progression_id', p_dno_progression_id
  );
end;
$function$;

revoke execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) from public, anon;
grant execute on function public.update_practice_game_wager_config(uuid, text, numeric, uuid) to authenticated;
