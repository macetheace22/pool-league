-- Store a per-shot pocketed-ball count alongside the optional ball-level rows.
alter table public.shot_events
  add column if not exists balls_pocketed_total integer
    check (balls_pocketed_total is null or balls_pocketed_total between 0 and 15);

comment on column public.shot_events.balls_pocketed_total is
  'Number of balls pocketed on this single shot event; optional ball-level identities live in track_a_rack_pocketed_balls.';
