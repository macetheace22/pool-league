-- Section 122: automatically approve explicit practice-only registrations.
-- These accounts are ordinary app Players, not verified IBA roster identities.
-- The marker is set only by the intentional no-invite registration path.
-- It does not assign a team, player number, captain role, or manager role.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_code text := new.raw_user_meta_data->>'invite_code';
  v_username text := coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1));
  v_phone text := new.raw_user_meta_data->>'phone_number';
  -- This marker is set only by the explicit “Continue without an IBA code” path.
  -- It completes app-role setup without linking an official IBA player identity.
  v_practice_only boolean := coalesce(new.raw_user_meta_data->>'practice_only_signup', 'false') = 'true';
  v_is_first boolean;
  v_invite public.invite_codes%rowtype;
  v_profile_role text := 'player';
  v_previous_captain uuid;
  v_player_num_taken boolean;
begin
  -- Serialize the one-time bootstrap-manager decision so two simultaneous
  -- first registrations cannot both become managers.
  perform pg_advisory_xact_lock(118004, 1);
  select not exists(select 1 from public.profiles) into v_is_first;

  if v_is_first then
    insert into public.profiles (id, username, role, phone_number, is_claimed, player_num, email)
    values (new.id, v_username, 'manager', v_phone, true, null, new.email);
    return new;
  end if;

  -- Lock a valid invite row so simultaneous signup attempts cannot redeem the
  -- same one-time code for two different accounts.
  select * into v_invite
  from public.invite_codes
  where code = upper(coalesce(v_code, ''))
    and used_at is null
    and expires_at > now()
  for update;

  if v_invite.code is not null then
    v_profile_role := v_invite.role;
    if v_invite.player_num is not null then
      select exists (
        select 1 from public.profiles where player_num = v_invite.player_num
      ) into v_player_num_taken;
      if v_player_num_taken then
        raise exception 'PLAYER_ALREADY_CLAIMED';
      end if;
    end if;
  end if;

  insert into public.profiles (id, username, role, phone_number, is_claimed, player_num, email)
  values (
    new.id,
    v_username,
    v_profile_role,
    v_phone,
    (v_invite.code is not null or v_practice_only),
    v_invite.player_num,
    new.email
  );

  if v_invite.code is not null and v_invite.team_id is not null then
    insert into public.profile_team_memberships (profile_id, team_id)
    values (new.id, v_invite.team_id)
    on conflict (profile_id, team_id) where ended_at is null do nothing;

    if v_invite.role = 'captain' then
      select captain_profile_id into v_previous_captain
      from public.teams
      where id = v_invite.team_id
      for update;

      update public.teams
      set captain_profile_id = new.id
      where id = v_invite.team_id;

      update public.captaincy_history
      set ended_at = now()
      where team_id = v_invite.team_id
        and ended_at is null
        and profile_id is distinct from new.id;

      if v_previous_captain is not null
         and v_previous_captain is distinct from new.id
         and not exists (
           select 1 from public.teams
           where captain_profile_id = v_previous_captain
         ) then
        perform set_config('app.bypass_privilege_check', 'true', true);
        update public.profiles
        set role = 'player'
        where id = v_previous_captain
          and role = 'captain';
        perform set_config('app.bypass_privilege_check', 'false', true);
      end if;

      insert into public.captaincy_history (team_id, profile_id, started_at)
      select v_invite.team_id, new.id, now()
      where not exists (
        select 1 from public.captaincy_history
        where team_id = v_invite.team_id
          and profile_id = new.id
          and ended_at is null
      );
    end if;

  end if;

  -- Consume every valid invite, including manager/player invites that do not
  -- carry a team_id. Otherwise a team-less manager invite could be reused.
  if v_invite.code is not null then
    update public.invite_codes
    set used_at = now(),
        used_by = new.id
    where code = v_invite.code;
  end if;

  return new;
end;
$function$;
