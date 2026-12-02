-- Section 120: Practice-issued player-number invite codes and history sharing.
--
-- Practice can issue a secure player invite for a league-player opponent who
-- was entered by player number. Redeeming the invite links the recipient's
-- existing account to that canonical player number. The profile trigger then
-- shares matching historical Practice sessions with that account.

create or replace function public.create_practice_player_invite_code(p_player_num text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_player_num text := nullif(trim(p_player_num), '');
  v_role text;
  v_code text;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = (select auth.uid());

  if v_role is distinct from 'manager'
     and not exists (
       select 1
       from public.teams t
       join public.rosters r on r.team_id = t.id
       where t.captain_profile_id = (select auth.uid())
         and r.player_num = v_player_num
     ) then
    raise exception 'NOT_AUTHORIZED';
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

-- A confirmed player-number identity may receive both new and historical
-- sessions. The number can only be attached through the protected invite flow.
create or replace function public.protect_practice_game_shared_participant()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_linked_profile uuid;
begin
  if new.created_by is distinct from old.created_by then
    raise exception 'Practice session ownership and sharing cannot be changed after creation'
      using errcode = '42501';
  end if;

  if old.shared_with_profile_id is not null and (
    new.shared_with_profile_id is distinct from old.shared_with_profile_id
    or new.practice_type is distinct from old.practice_type
    or new.opponent_id is distinct from old.opponent_id
    or new.opponent_player_num is distinct from old.opponent_player_num
  ) then
    raise exception 'The participants in a shared practice session cannot be changed'
      using errcode = '42501';
  end if;

  if old.shared_with_profile_id is null and new.shared_with_profile_id is not null then
    -- Canonical league-player identity: allow history (including completed
    -- sessions) to be shared only with the account that owns this player num.
    if exists (
      select 1 from public.profiles p
      where p.id = new.shared_with_profile_id
        and p.player_num is not null
        and p.player_num = new.opponent_player_num
    ) then
      return new;
    end if;

    -- Preserve the pre-existing guest-opponent link flow for unfinished sets.
    if new.completed_at is not null or new.winner is not null or new.opponent_id is null then
      raise exception 'Only unfinished opponent sessions can become shared'
        using errcode = '42501';
    end if;

    select o.linked_profile_id
      into v_linked_profile
    from public.practice_opponents o
    where o.id = new.opponent_id
      and o.created_by = new.created_by;

    if v_linked_profile is distinct from new.shared_with_profile_id then
      raise exception 'Practice session can only be shared with its confirmed opponent identity'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.share_practice_history_after_player_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.player_num is null or old.player_num is not distinct from new.player_num then
    return new;
  end if;

  update public.practice_games g
  set shared_with_profile_id = new.id
  where g.opponent_player_num = new.player_num
    and g.created_by <> new.id
    and g.shared_with_profile_id is null;

  return new;
end;
$function$;

revoke all on function public.share_practice_history_after_player_link() from public, anon, authenticated;

drop trigger if exists share_practice_history_after_player_link on public.profiles;
create trigger share_practice_history_after_player_link
after update of player_num on public.profiles
for each row
execute function public.share_practice_history_after_player_link();

-- Existing sessions are shared by the profile trigger at the moment the
-- player number is claimed. New sessions are already shared by Section 108.
