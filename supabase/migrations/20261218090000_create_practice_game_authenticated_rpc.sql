-- Create practice game rows using the authenticated JWT identity.
-- SECURITY DEFINER is narrowly scoped to this insert; auth.uid() is mandatory,
-- the client cannot choose created_by, and existing BEFORE triggers still run.
create or replace function public.create_practice_game(p_game jsonb)
returns public.practice_games
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_row public.practice_games%rowtype;
  v_defaults jsonb := jsonb_build_object(
    'id', gen_random_uuid(),
    'target_config', '{}'::jsonb,
    'my_score', 0,
    'opponent_score', 0,
    'played_at', now(),
    'practice_type', 'opponent',
    'my_winnings', 0,
    'opponent_winnings', 0,
    'my_dno_value', 0,
    'opponent_dno_value', 0,
    'wager_settled', false,
    'wager_model', 'match',
    'table_size_feet', 7
  );
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if coalesce(auth.jwt() ->> 'manager_impersonation_mode', '') = 'read_only' then
    raise exception 'This manager impersonation session is read-only' using errcode = '42501';
  end if;
  if p_game is null or jsonb_typeof(p_game) <> 'object' then
    raise exception 'A practice game payload is required';
  end if;

  -- Database defaults are supplied for required columns; client values may
  -- supply normal game data, but the authenticated creator is always forced.
  v_row := jsonb_populate_record(
    null::public.practice_games,
    v_defaults || (p_game - 'created_by') || jsonb_build_object('created_by', v_user_id)
  );

  insert into public.practice_games
  select (v_row).*
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.create_practice_game(jsonb) from public, anon;
grant execute on function public.create_practice_game(jsonb) to authenticated;
