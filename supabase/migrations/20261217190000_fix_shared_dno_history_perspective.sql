-- Shared participants may read progression ownership only when every match
-- in that progression has explicit history consent from both participants.
-- This lets history render owner-relative DNO balances without exposing
-- unshared progression metadata.
drop policy if exists practice_dno_progressions_select_participant on public.practice_dno_progressions;
create policy practice_dno_progressions_select_participant
  on public.practice_dno_progressions for select to authenticated
  using (
    created_by = (select auth.uid())
    or (
      participant_low_id is not null
      and participant_high_id is not null
      and (select auth.uid()) in (participant_low_id, participant_high_id)
      and exists (
        select 1 from public.account_connections c
        where c.status = 'connected'
          and c.profile_low_id = least(participant_low_id, participant_high_id)
          and c.profile_high_id = greatest(participant_low_id, participant_high_id)
      )
      and exists (
        select 1 from public.practice_games pg
        where pg.dno_progression_id = practice_dno_progressions.id
      )
      and not exists (
        select 1
        from public.practice_games pg
        where pg.dno_progression_id = practice_dno_progressions.id
          and (
            not exists (
              select 1 from public.practice_match_participants mp
              where mp.practice_game_id = pg.id
                and mp.profile_id = participant_low_id
                and mp.history_shared_at is not null
            )
            or not exists (
              select 1 from public.practice_match_participants mp
              where mp.practice_game_id = pg.id
                and mp.profile_id = participant_high_id
                and mp.history_shared_at is not null
            )
          )
      )
    )
  );
