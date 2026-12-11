-- Track-a-Rack: keep intent and execution as separate dimensions.
alter table public.shot_events
  drop constraint if exists shot_events_shot_intent_check,
  add constraint shot_events_shot_intent_check
    check (shot_intent is null or shot_intent in ('offensive','safety','two_way')),
  drop constraint if exists shot_events_execution_type_check,
  add constraint shot_events_execution_type_check
    check (execution_type is null or execution_type in ('standard','jump','kick','bank','combo','masse','breakout'));

comment on column public.shot_events.shot_intent is
  'Shot intent is independent of execution_type; two_way is intent, not an execution category.';
comment on column public.shot_events.execution_type is
  'Physical execution type; kick includes rail-first. Carom is a separate shot characteristic.';
comment on column public.shot_events.carom is
  'Whether a carom was involved; independent of execution_type.';
