-- Regional Team Championship ranking foundation (Rulebook §5.11).
-- Ranking points accumulate by calendar year across Winter, Summer, and Fall.
-- This ledger stores each underlying award rather than an unexplained total.

create table public.regional_ranking_points (
  id uuid primary key default gen_random_uuid(),
  calendar_year integer not null,
  team_id uuid not null references public.teams(id),
  source_season_id uuid references public.seasons(id),
  source_record_id uuid,
  source_type text not null check (
    source_type in (
      'regular_season',
      'seasonal_championship',
      'division_championship'
    )
  ),
  point_category text not null check (
    point_category in (
      'regular_season_placement',
      'seasonal_championship_placement',
      'division_championship_win'
    )
  ),
  achievement text not null,
  placement integer,
  points integer not null check (points > 0),
  sets_played integer check (sets_played is null or sets_played >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint regional_ranking_points_year_check
    check (calendar_year between 2000 and 2200),
  constraint regional_ranking_points_placement_check
    check (placement is null or placement > 0)
);

create index regional_ranking_points_team_year_idx
  on public.regional_ranking_points(team_id, calendar_year);

create index regional_ranking_points_season_idx
  on public.regional_ranking_points(source_season_id);

create index regional_ranking_points_source_idx
  on public.regional_ranking_points(source_type, source_record_id);

alter table public.regional_ranking_points enable row level security;

-- Do not rely on Supabase's default PUBLIC table privileges for a new public table.
revoke all on table public.regional_ranking_points from public;
revoke all on table public.regional_ranking_points from anon;
revoke all on table public.regional_ranking_points from authenticated;

grant select on public.regional_ranking_points to authenticated;

create policy "Authenticated users can read Regional ranking points"
  on public.regional_ranking_points
  for select
  to authenticated
  using (true);

grant insert, update, delete on public.regional_ranking_points to authenticated;

create policy "Managers can manage Regional ranking points"
  on public.regional_ranking_points
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'manager'
        and p.is_active = true
    )
  )
  with check (
    exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'manager'
        and p.is_active = true
    )
  );

comment on table public.regional_ranking_points is
  'Rulebook §5.11 Regional Team Championship ranking ledger. One row represents one underlying ranking-point award; totals are derived, not manually stored.';
comment on column public.regional_ranking_points.calendar_year is
  'Regional ranking year. Points accumulate across Winter, Summer, and Fall in the same calendar year.';
comment on column public.regional_ranking_points.source_record_id is
  'Authoritative source record UUID when available (standings/tournament/playoff record).';
comment on column public.regional_ranking_points.sets_played is
  'Historical denominator associated with the season/event in which this award was earned, for the Regional bye tie-break.';
