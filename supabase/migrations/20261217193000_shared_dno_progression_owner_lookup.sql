-- Return DNO progression ownership to a participant only when the
-- account connection is active and every match in the progression has
-- explicit history-sharing consent from both participants.
-- SECURITY DEFINER is intentional: the function performs the consent checks
-- across both participant rows without those checks being hidden by RLS.
create or replace function public.list_shared_dno_progression_owners(p_progression_ids uuid[])
returns table (progression_id uuid, owner_profile_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.created_by
  from public.practice_dno_progressions d
  where auth.uid() is not null
    and d.id = any(coalesce(p_progression_ids, '{}'::uuid[]))
    and (
      d.created_by = auth.uid()
      or (
        auth.uid() in (d.participant_low_id, d.participant_high_id)
        and exists (
          select 1
          from public.account_connections c
          where c.status = 'connected'
            and c.profile_low_id = least(d.participant_low_id, d.participant_high_id)
            and c.profile_high_id = greatest(d.participant_low_id, d.participant_high_id)
        )
        and exists (
          select 1
          from public.practice_games pg
          where pg.dno_progression_id = d.id
        )
        and not exists (
          select 1
          from public.practice_games pg
          where pg.dno_progression_id = d.id
            and (
              not exists (
                select 1
                from public.practice_match_participants mp
                where mp.practice_game_id = pg.id
                  and mp.profile_id = d.participant_low_id
                  and mp.history_shared_at is not null
              )
              or not exists (
                select 1
                from public.practice_match_participants mp
                where mp.practice_game_id = pg.id
                  and mp.profile_id = d.participant_high_id
                  and mp.history_shared_at is not null
              )
            )
        )
      )
    );
$$;

revoke all on function public.list_shared_dno_progression_owners(uuid[]) from public, anon;
grant execute on function public.list_shared_dno_progression_owners(uuid[]) to authenticated;
