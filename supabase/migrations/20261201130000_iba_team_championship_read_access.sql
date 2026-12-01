-- Allow signed-in league users to view imported IBA Team Championship results.
-- Writes remain restricted to the manager-only server import endpoint.

drop policy if exists "Authenticated users can view IBA team championship events" on public.iba_team_championship_events;
drop policy if exists "Authenticated users can view IBA team championship entries" on public.iba_team_championship_entries;
drop policy if exists "Authenticated users can view IBA team championship matches" on public.iba_team_championship_matches;

create policy "Authenticated users can view IBA team championship events"
  on public.iba_team_championship_events
  for select
  to authenticated
  using (true);

create policy "Authenticated users can view IBA team championship entries"
  on public.iba_team_championship_entries
  for select
  to authenticated
  using (true);

create policy "Authenticated users can view IBA team championship matches"
  on public.iba_team_championship_matches
  for select
  to authenticated
  using (true);
