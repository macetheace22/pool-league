-- Keep one live Practice-opponent linking code per guest identity.
-- This makes the code stable across setup/re-entry instead of invalidating
-- the code every time the owner asks to display it again.

create or replace function public.create_practice_opponent_claim_code(p_opponent_id uuid)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_linked_profile uuid;
  v_code uuid;
  v_existing uuid;
begin
  if (select auth.uid()) is null then
    return null;
  end if;

  select o.created_by, o.linked_profile_id
    into v_owner, v_linked_profile
  from public.practice_opponents o
  where o.id = p_opponent_id
  for update;

  if not found or v_owner <> (select auth.uid()) or v_linked_profile is not null then
    return null;
  end if;

  select c.code
    into v_existing
  from public.practice_opponent_claim_codes c
  where c.opponent_id = p_opponent_id
    and c.redeemed_at is null
    and c.revoked_at is null
    and c.expires_at > now()
  order by c.created_at desc
  limit 1;

  if v_existing is not null then
    return v_existing::text;
  end if;

  -- Expired/revoked codes are no longer usable. Create a replacement only
  -- when no live code exists.
  update public.practice_opponent_claim_codes
  set revoked_at = now()
  where opponent_id = p_opponent_id
    and redeemed_at is null
    and revoked_at is null;

  insert into public.practice_opponent_claim_codes (opponent_id, created_by)
  values (p_opponent_id, (select auth.uid()))
  returning code into v_code;

  return v_code::text;
end;
$function$;

revoke execute on function public.create_practice_opponent_claim_code(uuid) from public;
grant execute on function public.create_practice_opponent_claim_code(uuid) to authenticated;
