-- Section 112: share an already-live Practice session when the guest
-- opponent identity is confirmed after the session was created.
--
-- Section 108 only resolves shared_with_profile_id on INSERT. This migration
-- closes the gap for an existing unfinished session: once the opponent claim
-- is accepted, that opponent's active practice game becomes visible to the
-- newly linked account immediately.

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

  -- A session that is already shared is immutable with respect to its
  -- participants. This preserves the Section 108 protection.
  if old.shared_with_profile_id is not null and (
    new.shared_with_profile_id is distinct from old.shared_with_profile_id
    or new.practice_type is distinct from old.practice_type
    or new.opponent_id is distinct from old.opponent_id
    or new.opponent_player_num is distinct from old.opponent_player_num
  ) then
    raise exception 'The participants in a shared practice session cannot be changed'
      using errcode = '42501';
  end if;

  -- The one permitted transition is null -> the profile already confirmed as
  -- the identity behind this exact guest opponent. It is only valid for an
  -- unfinished session.
  if old.shared_with_profile_id is null and new.shared_with_profile_id is not null then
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

create or replace function public.respond_practice_opponent_link(
  p_request_id uuid,
  p_accept boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_opponent_id uuid;
  v_request public.practice_opponent_link_requests%rowtype;
  v_linked_profile uuid;
  v_opponent_found boolean := false;
begin
  if (select auth.uid()) is null then
    return 'NOT_AUTHENTICATED';
  end if;

  select r.opponent_id
    into v_opponent_id
  from public.practice_opponent_link_requests r
  where r.id = p_request_id;

  if not found then
    return 'NOT_FOUND';
  end if;

  select o.linked_profile_id
    into v_linked_profile
  from public.practice_opponents o
  where o.id = v_opponent_id
  for update;

  v_opponent_found := found;

  select r.*
    into v_request
  from public.practice_opponent_link_requests r
  where r.id = p_request_id
  for update;

  if not found then
    return 'NOT_FOUND';
  end if;

  if v_request.target_profile_id <> (select auth.uid()) then
    return 'NOT_AUTHORIZED';
  end if;

  if v_request.status <> 'pending' then
    return upper(v_request.status);
  end if;

  if v_request.expires_at <= now() then
    update public.practice_opponent_link_requests
    set status = 'expired', responded_at = now()
    where id = p_request_id;
    return 'EXPIRED';
  end if;

  if not v_opponent_found or v_linked_profile is not null then
    update public.practice_opponent_link_requests
    set status = 'cancelled', responded_at = now()
    where id = p_request_id;
    return 'OPPONENT_UNAVAILABLE';
  end if;

  if p_accept is true then
    update public.practice_opponents
    set linked_profile_id = v_request.link_profile_id
    where id = v_opponent_id and linked_profile_id is null;

    if not found then
      update public.practice_opponent_link_requests
      set status = 'cancelled', responded_at = now()
      where id = p_request_id;
      return 'OPPONENT_UNAVAILABLE';
    end if;

    -- Section 108 handles sessions created after the identity was confirmed.
    -- This update handles a session that was already live when the claim was
    -- accepted, so the newly linked player can resume it immediately.
    update public.practice_games
    set
      shared_with_profile_id = v_request.link_profile_id,
      opponent_player_num = coalesce(
        opponent_player_num,
        (select p.player_num from public.profiles p where p.id = v_request.link_profile_id)
      )
    where opponent_id = v_opponent_id
      and created_by = v_request.requested_by
      and shared_with_profile_id is null
      and completed_at is null
      and winner is null;

    update public.practice_opponent_link_requests
    set status = 'accepted', responded_at = now()
    where id = p_request_id;
    return 'ACCEPTED';
  end if;

  update public.practice_opponent_link_requests
  set status = 'declined', responded_at = now()
  where id = p_request_id;
  return 'DECLINED';
end;
$function$;

revoke all on function public.respond_practice_opponent_link(uuid, boolean) from public, anon, authenticated;
grant execute on function public.respond_practice_opponent_link(uuid, boolean) to authenticated;
