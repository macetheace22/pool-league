-- Allow either participant in a linked-player DNO to discover active progressions
-- from the Home and Practice landing pages without selecting an opponent first.
-- The function returns only progressions where the caller is the verified
-- opponent; owner-created progressions continue to be read under normal RLS.

create or replace function public.list_shared_active_dno_progressions()
returns table (
  progression jsonb,
  resume_opponent_player_num text,
  resume_opponent_name text
)
language sql
security definer
set search_path = ''
stable
as $function$
  select
    to_jsonb(p),
    owner_profile.player_num,
    coalesce(
      nullif(trim(concat_ws(' ', owner_profile.first_name, owner_profile.last_name)), ''),
      nullif(owner_profile.username, ''),
      p.opponent_name,
      'Opponent'
    )
  from public.practice_dno_progressions p
  join public.profiles caller
    on caller.id = (select auth.uid())
  join public.profiles owner_profile
    on owner_profile.id = p.created_by
  where (select auth.uid()) is not null
    and caller.player_num is not null
    and p.status = 'active'
    and p.opponent_player_num = caller.player_num
    and p.created_by <> (select auth.uid())
  order by p.created_at desc;
$function$;

revoke all on function public.list_shared_active_dno_progressions() from public, anon;
grant execute on function public.list_shared_active_dno_progressions() to authenticated;
