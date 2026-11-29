-- Section 119: safely remove unused manual Practice opponent identities.
--
-- A practice-only opponent is removable only when it belongs to the caller,
-- has never been used by a practice game, and is not linked to another
-- account. Historical identities remain intact once any game exists.

create or replace function public.remove_my_practice_opponent(p_opponent_id uuid)
returns table(ok boolean, reason text)
language plpgsql
security invoker
set search_path = public
as $function$
begin
  if p_opponent_id is null then
    return query select false, 'INVALID_OPPONENT'::text;
    return;
  end if;

  if not exists (
    select 1
    from public.practice_opponents
    where id = p_opponent_id
      and created_by = (select auth.uid())
      and linked_profile_id is null
  ) then
    return query select false, 'NOT_FOUND_OR_LINKED'::text;
    return;
  end if;

  if exists (
    select 1
    from public.practice_games
    where opponent_id = p_opponent_id
  ) then
    return query select false, 'HAS_HISTORY'::text;
    return;
  end if;

  delete from public.practice_opponents
  where id = p_opponent_id
    and created_by = (select auth.uid())
    and linked_profile_id is null;

  return query select true, 'REMOVED'::text;
end;
$function$;

revoke all on function public.remove_my_practice_opponent(uuid) from public, anon, authenticated;
grant execute on function public.remove_my_practice_opponent(uuid) to authenticated;
