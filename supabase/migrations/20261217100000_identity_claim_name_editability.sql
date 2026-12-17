-- Allow verified IBA players to edit their account/display name.
--
-- The canonical IBA full-name check remains mandatory when a player number is
-- first attached or changed. Once attached, the player number is the stable
-- identity key; later first/last-name edits do not invalidate that identity.
-- Mike can update Michael -> Mike before claiming #33163 to satisfy the current
-- exact claim-time check, then may continue editing his display name afterward.
--
-- Remove the redundant Practice-specific invite issuer. The unified Profile
-- flow remains the only place to claim an official IBA identity. Existing
-- invite_codes rows are intentionally preserved.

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
begin
  if tg_op = 'INSERT' then
    select u.raw_user_meta_data
      into v_metadata
    from auth.users u
    where u.id = new.id;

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

  -- Name equality is a claim-time identity check, not a permanent constraint
  -- on an account's editable display name.
  if new.player_num is not null
     and (tg_op = 'INSERT' or new.player_num is distinct from old.player_num) then
    select player.name
      into v_iba_name
    from public.players player
    where player.num = new.player_num;

    if v_iba_name is null then
      raise exception 'PLAYER_NOT_FOUND';
    end if;

    v_account_name_normalized := regexp_replace(
      lower(concat_ws(' ', new.first_name, new.last_name)),
      '[^[:alnum:]]',
      '',
      'g'
    );
    v_iba_name_normalized := regexp_replace(
      lower(trim(v_iba_name)),
      '[^[:alnum:]]',
      '',
      'g'
    );

    if v_account_name_normalized is distinct from v_iba_name_normalized then
      raise exception 'PLAYER_NAME_MISMATCH';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.validate_profile_full_name() from public, anon, authenticated;

drop trigger if exists validate_profile_full_name on public.profiles;
create trigger validate_profile_full_name
  before insert or update of first_name, last_name, player_num
  on public.profiles
  for each row
  execute function public.validate_profile_full_name();

revoke all on function public.create_practice_player_invite_code(text) from public, anon, authenticated;
drop function if exists public.create_practice_player_invite_code(text);

comment on function public.validate_profile_full_name() is
  'Requires first and last names and validates canonical IBA name when player_num is first attached or changed; later account-name edits are allowed.';
