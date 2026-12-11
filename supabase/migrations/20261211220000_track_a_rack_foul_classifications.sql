-- Expand Track-a-Rack foul classifications. Existing values and legacy rows remain valid.
alter table public.shot_events
  drop constraint if exists shot_events_foul_subtype_check,
  add constraint shot_events_foul_subtype_check
    check (foul_subtype is null or foul_subtype in (
      'scratch',
      'wrong_first_contact',
      'no_rail_after_contact',
      'cue_ball_off_table',
      'double_hit',
      'push_shot',
      'other'
    ));

comment on column public.shot_events.foul_subtype is
  'Track-a-Rack self-tracked foul classification. Scratch remains mirrored in is_scratch for legacy statistics; miscues are recorded independently.';
