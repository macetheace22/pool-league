-- Atomic, repeatable persistence for generated Regional ranking awards (§5.11).
-- Rebuilds only regular-season placement and Division Championship match-win rows.
-- Seasonal Championship placement rows are preserved until authoritative placements exist.

create or replace function public.replace_regional_ranking_awards(
  p_calendar_year integer,
  p_awards jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  award jsonb;
  v_team_id uuid;
  v_season_id uuid;
  v_division_id uuid;
  v_source_id uuid;
  v_source_type text;
  v_category text;
  v_points integer;
  v_placement integer;
  v_sets integer;
  v_seen text[] := array[]::text[];
  v_key text;
  v_count integer := 0;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'manager' and p.is_active = true
  ) then
    raise exception 'Only an active manager can rebuild Regional ranking awards.';
  end if;

  if p_calendar_year is null or p_calendar_year not between 2000 and 2200
    or p_awards is null or jsonb_typeof(p_awards) is distinct from 'array' then
    raise exception 'A valid calendar year and award array are required.';
  end if;

  -- Validate the entire replacement before deleting any existing generated rows.
  for award in select value from jsonb_array_elements(p_awards)
  loop
    v_team_id := nullif(award->>'teamId', '')::uuid;
    v_season_id := nullif(award->>'sourceSeasonId', '')::uuid;
    v_division_id := nullif(award->>'divisionId', '')::uuid;
    v_source_id := nullif(award->>'sourceRecordId', '')::uuid;
    v_source_type := award->>'sourceType';
    v_category := award->>'pointCategory';
    v_points := (award->>'points')::integer;
    v_placement := nullif(award->>'placement', '')::integer;
    v_sets := nullif(award->>'setsPlayed', '')::integer;

    if v_team_id is null or v_season_id is null or v_division_id is null or v_source_id is null
      or v_points is null or v_points < 1 or (v_sets is not null and v_sets < 0) then
      raise exception 'Every award requires valid team, season, division, source, points, and sets data.';
    end if;

    if not exists (
      select 1 from public.divisions d
      join public.seasons s on s.id = d.season_id
      where d.id = v_division_id and d.season_id = v_season_id
        and s.year = p_calendar_year and s.is_active is not true
    ) or not exists (
      select 1 from public.teams t where t.id = v_team_id and t.division_id = v_division_id
    ) then
      raise exception 'Award team, division, and source season do not match.';
    end if;

    if v_source_type = 'regular_season' and v_category = 'regular_season_placement' then
      if v_placement not between 1 and 4
        or not (
          (v_placement = 1 and v_points = 6) or
          (v_placement = 2 and v_points = 4) or
          (v_placement = 3 and v_points = 2) or
          (v_placement = 4 and v_points = 1)
        )
        or not exists (
          select 1 from public.standings_adjustments s
          where s.id = v_source_id and s.team_id = v_team_id
            and s.division_id = v_division_id and s.season_id = v_season_id
            and s.position = v_placement and s.sets_played is not distinct from v_sets
        ) then
        raise exception 'Regular-season award does not match its authoritative IBA standings source.';
      end if;
    elsif v_source_type = 'division_championship' and v_category = 'division_championship_win' then
      if v_placement is not null or v_points <> 3
        or not exists (
          select 1 from public.playoff_matches m
          where m.id = v_source_id and m.division_id = v_division_id
            and m.bracket_type = 'championship' and m.winner_team_id = v_team_id
            and m.team_home_id is not null and m.team_away_id is not null
            and v_team_id in (m.team_home_id, m.team_away_id)
            and coalesce(m.is_bye_home, false) = false
            and coalesce(m.is_bye_away, false) = false
        ) then
        raise exception 'Division Championship award does not match an individual recorded Championship match win.';
      end if;
    else
      raise exception 'Only regular-season placements and Division Championship match wins are accepted.';
    end if;

    v_key := v_source_type || ':' || v_source_id::text;
    if v_key = any(v_seen) then
      raise exception 'Duplicate source record in Regional ranking award payload.';
    end if;
    v_seen := array_append(v_seen, v_key);
  end loop;

  delete from public.regional_ranking_points
  where calendar_year = p_calendar_year
    and point_category in ('regular_season_placement', 'division_championship_win');

  for award in select value from jsonb_array_elements(p_awards)
  loop
    insert into public.regional_ranking_points (
      calendar_year, team_id, source_season_id, source_record_id, source_type,
      point_category, achievement, placement, points, sets_played, metadata
    ) values (
      p_calendar_year,
      (award->>'teamId')::uuid,
      (award->>'sourceSeasonId')::uuid,
      (award->>'sourceRecordId')::uuid,
      award->>'sourceType',
      award->>'pointCategory',
      award->>'achievement',
      nullif(award->>'placement', '')::integer,
      (award->>'points')::integer,
      nullif(award->>'setsPlayed', '')::integer,
      jsonb_build_object('division_id', award->>'divisionId')
    );
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('calendarYear', p_calendar_year, 'persistedAwardCount', v_count);
end;
$$;

revoke all on function public.replace_regional_ranking_awards(integer, jsonb) from public;
revoke all on function public.replace_regional_ranking_awards(integer, jsonb) from anon;
revoke all on function public.replace_regional_ranking_awards(integer, jsonb) from authenticated;
grant execute on function public.replace_regional_ranking_awards(integer, jsonb) to authenticated;

comment on function public.replace_regional_ranking_awards(integer, jsonb) is
  'Atomically replaces generated regular-season and Division Championship Regional awards for one calendar year after validating each award against its authoritative source. Preserves Seasonal Championship placement awards.';
