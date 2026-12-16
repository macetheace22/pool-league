-- Allow authenticated players to securely claim their own IBA identity by Player ID.
-- Automatic approval requires a canonical imported player record, an exact
-- normalized full-name match, and an unclaimed player number.

create or replace function public.claim_own_iba_player_number(p_player_num text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_num text := nullif(trim(p_player_num), '');
  v_player_name text;
  v_account_first text;
  v_account_last text;
  v_existing_num text;
  v_account_name_normalized text;
  v_player_name_normalized text;
begin
  if auth.uid() is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if v_num is null then
    raise exception 'PLAYER_NUMBER_REQUIRED';
  end if;

  -- Lock the canonical player row to serialize concurrent claims for this ID.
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
  where profile.id = auth.uid()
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
  if v_account_name_normalized is distinct from v_player_name_normalized then
    raise exception 'PLAYER_NAME_MISMATCH';
  end if;

  if exists (
    select 1 from public.profiles profile
    where profile.player_num = v_num and profile.id <> auth.uid()
  ) then raise exception 'PLAYER_ALREADY_CLAIMED'; end if;

  -- Bypass only the privilege-column guard for this server-verified update.
  perform set_config('app.bypass_privilege_check', 'true', true);
  update public.profiles set player_num = v_num where id = auth.uid();
  perform set_config('app.bypass_privilege_check', 'false', true);

  -- Add current team memberships when a player links after a roster import.
  insert into public.profile_team_memberships (profile_id, team_id)
  select auth.uid(), roster.team_id
  from public.rosters roster
  where roster.player_num = v_num
  on conflict (profile_id, team_id) where ended_at is null do nothing;

  return true;
end;
$function$;

revoke all on function public.claim_own_iba_player_number(text) from public, anon;
grant execute on function public.claim_own_iba_player_number(text) to authenticated;

comment on function public.claim_own_iba_player_number(text) is
  'Allows an authenticated player to claim an unclaimed IBA Player ID only when the canonical imported name matches their account name; restores current roster memberships.';
