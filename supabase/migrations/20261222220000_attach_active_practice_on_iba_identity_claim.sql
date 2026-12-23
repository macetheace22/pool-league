-- When a player securely claims their canonical IBA number, attach only
-- unfinished opponent games created by an already-connected account where
-- that exact official player number identifies the claimant.
-- Completed history remains governed by the existing mutual-consent flow.

create or replace function public.claim_own_iba_player_number(p_player_num text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_num text := nullif(trim(p_player_num), '');
  v_player_name text;
  v_account_first text;
  v_account_last text;
  v_existing_num text;
  v_account_name_normalized text;
  v_player_name_normalized text;
  v_account_first_normalized text;
  v_account_last_normalized text;
  v_player_first_normalized text;
  v_player_last_normalized text;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if v_num is null or v_num !~ '^[0-9]+$' then
    raise exception 'PLAYER_NUMBER_REQUIRED';
  end if;

  select player.name into v_player_name
  from public.players player
  where player.num = v_num
  for update;
  if not found or nullif(trim(v_player_name), '') is null then
    raise exception 'PLAYER_NOT_FOUND';
  end if;

  select profile.first_name, profile.last_name, profile.player_num
    into v_account_first, v_account_last, v_existing_num
  from public.profiles profile
  where profile.id = (select auth.uid())
  for update;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  if v_existing_num is not null and v_existing_num <> v_num then
    raise exception 'PLAYER_NUMBER_ALREADY_LINKED';
  end if;
  if nullif(trim(v_account_first), '') is null or nullif(trim(v_account_last), '') is null then
    raise exception 'PROFILE_FULL_NAME_REQUIRED';
  end if;

  v_account_name_normalized := regexp_replace(
    lower(concat_ws(' ', v_account_first, v_account_last)), '[^[:alnum:]]', '', 'g'
  );
  v_player_name_normalized := regexp_replace(
    lower(trim(v_player_name)), '[^[:alnum:]]', '', 'g'
  );
  v_account_first_normalized := regexp_replace(lower(trim(v_account_first)), '[^[:alnum:]]', '', 'g');
  v_account_last_normalized := regexp_replace(lower(trim(v_account_last)), '[^[:alnum:]]', '', 'g');
  v_player_first_normalized := regexp_replace(lower(split_part(trim(v_player_name), ' ', 1)), '[^[:alnum:]]', '', 'g');
  v_player_last_normalized := regexp_replace(lower(trim(regexp_replace(trim(v_player_name), '^[^[:space:]]+[[:space:]]*', ''))), '[^[:alnum:]]', '', 'g');

  -- Accept the well-established Mike/Michael nickname pair only when the
  -- surname also matches exactly. All other claims still require exact
  -- normalized full-name equality.
  if v_account_name_normalized is distinct from v_player_name_normalized
     and not (
       v_account_last_normalized = v_player_last_normalized
       and v_account_first_normalized in ('mike', 'michael')
       and v_player_first_normalized in ('mike', 'michael')
     ) then
    raise exception 'PLAYER_NAME_MISMATCH';
  end if;

  if exists (
    select 1 from public.profiles profile
    where profile.player_num = v_num and profile.id <> (select auth.uid())
  ) then raise exception 'PLAYER_ALREADY_CLAIMED'; end if;

  perform set_config('app.bypass_privilege_check', 'true', true);
  update public.profiles set player_num = v_num where id = (select auth.uid());
  perform set_config('app.bypass_privilege_check', 'false', true);

  insert into public.profile_team_memberships (profile_id, team_id)
  select (select auth.uid()), roster.team_id
  from public.rosters roster
  where roster.player_num = v_num
  on conflict do nothing;

  -- This is not blanket history sharing: the player has just claimed the
  -- official roster ID, the creator is already connected, and the game is
  -- still active. The existing trigger independently verifies the connection.
  perform set_config('app.account_history_share_authorized', 'true', true);
  update public.practice_games game
  set shared_with_profile_id = (select auth.uid())
  where game.practice_type = 'opponent'
    and game.opponent_player_num = v_num
    and game.created_by <> (select auth.uid())
    and game.shared_with_profile_id is null
    and game.completed_at is null
    and game.winner is null
    and exists (
      select 1
      from public.account_connections connection
      where connection.status = 'connected'
        and (select auth.uid()) in (connection.profile_low_id, connection.profile_high_id)
        and game.created_by in (connection.profile_low_id, connection.profile_high_id)
    );
  perform set_config('app.account_history_share_authorized', 'false', true);

  return true;
end;
$function$;

revoke all on function public.claim_own_iba_player_number(text) from public, anon;
grant execute on function public.claim_own_iba_player_number(text) to authenticated;

comment on function public.claim_own_iba_player_number(text) is
  'Claims an unclaimed IBA Player ID after canonical full-name verification, restores current roster memberships, and shares only exact-ID unfinished practice games from already-connected accounts.';


-- Keep the profile column guard consistent with the claim RPC: the only
-- permitted first-name alias is Mike/Michael, with an exact surname match.
create or replace function public.validate_profile_full_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_metadata jsonb;
  v_metadata_full_name text;
  v_iba_name text;
  v_account_name_normalized text;
  v_iba_name_normalized text;
  v_account_first_normalized text;
  v_account_last_normalized text;
  v_iba_first_normalized text;
  v_iba_last_normalized text;
begin
  if tg_op = 'INSERT' then
    select u.raw_user_meta_data into v_metadata
    from auth.users u where u.id = new.id;
    v_metadata_full_name := coalesce(
      nullif(trim(v_metadata->>'full_name'), ''),
      nullif(trim(v_metadata->>'name'), '')
    );
    new.first_name := coalesce(
      nullif(trim(new.first_name), ''),
      nullif(trim(v_metadata->>'first_name'), ''),
      nullif(trim(v_metadata->>'given_name'), ''),
      nullif(split_part(v_metadata_full_name, ' ', 1), '')
    );
    new.last_name := coalesce(
      nullif(trim(new.last_name), ''),
      nullif(trim(v_metadata->>'last_name'), ''),
      nullif(trim(v_metadata->>'family_name'), ''),
      nullif(regexp_replace(v_metadata_full_name, '^[^[:space:]]+[[:space:]]*', ''), '')
    );
  end if;

  new.first_name := nullif(trim(new.first_name), '');
  new.last_name := nullif(trim(new.last_name), '');
  if new.first_name is null or new.last_name is null then
    raise exception 'PROFILE_FULL_NAME_REQUIRED';
  end if;

  if new.player_num is not null
     and (tg_op = 'INSERT' or new.player_num is distinct from old.player_num) then
    select player.name into v_iba_name
    from public.players player where player.num = new.player_num;
    if v_iba_name is null then raise exception 'PLAYER_NOT_FOUND'; end if;

    v_account_name_normalized := regexp_replace(
      lower(concat_ws(' ', new.first_name, new.last_name)), '[^[:alnum:]]', '', 'g'
    );
    v_iba_name_normalized := regexp_replace(
      lower(trim(v_iba_name)), '[^[:alnum:]]', '', 'g'
    );
    v_account_first_normalized := regexp_replace(lower(trim(new.first_name)), '[^[:alnum:]]', '', 'g');
    v_account_last_normalized := regexp_replace(lower(trim(new.last_name)), '[^[:alnum:]]', '', 'g');
    v_iba_first_normalized := regexp_replace(lower(split_part(trim(v_iba_name), ' ', 1)), '[^[:alnum:]]', '', 'g');
    v_iba_last_normalized := regexp_replace(
      lower(trim(regexp_replace(trim(v_iba_name), '^[^[:space:]]+[[:space:]]*', ''))),
      '[^[:alnum:]]', '', 'g'
    );

    if v_account_name_normalized is distinct from v_iba_name_normalized
       and not (
         v_account_last_normalized = v_iba_last_normalized
         and v_account_first_normalized in ('mike', 'michael')
         and v_iba_first_normalized in ('mike', 'michael')
       ) then
      raise exception 'PLAYER_NAME_MISMATCH';
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function public.validate_profile_full_name() from public, anon, authenticated;
