-- Section 122: Allow players to invite IBA opponents to link their own player identity.
--
-- Any authenticated Practice participant may issue a one-time, expiring invite
-- for an unclaimed canonical IBA player number they selected as an opponent.
-- This does not grant the issuer access to the target account or permit them
-- to claim the identity. Redemption still runs through claim_invite_code(),
-- whose profile-name validation must match the canonical IBA player record.

create or replace function public.create_practice_player_invite_code(p_player_num text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_player_num text := nullif(trim(p_player_num), '');
  v_code text;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  if v_player_num is null or not exists (
    select 1 from public.players p where p.num = v_player_num
  ) then
    raise exception 'PLAYER_NOT_FOUND';
  end if;

  if exists (
    select 1 from public.profiles p where p.player_num = v_player_num
  ) then
    raise exception 'PLAYER_ALREADY_CLAIMED';
  end if;

  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.invite_codes (code, role, team_id, player_num, expires_at)
  values (v_code, 'player', null, v_player_num, now() + interval '30 days');

  return v_code;
end;
$function$;

revoke all on function public.create_practice_player_invite_code(text) from public, anon, authenticated;
grant execute on function public.create_practice_player_invite_code(text) to authenticated;
