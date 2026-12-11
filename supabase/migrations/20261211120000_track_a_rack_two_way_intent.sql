-- Track-a-Rack: support two-way intent as a distinct intent value.
-- Carom remains a separate shot characteristic, not an execution type.
alter table public.shot_events
  drop constraint if exists shot_events_shot_intent_check,
  add constraint shot_events_shot_intent_check
    check (shot_intent is null or shot_intent in ('offensive','safety','two_way'));

comment on column public.shot_events.shot_intent is
  'Shot intent is independent of execution_type; two_way is intent, not an execution category.';
comment on column public.shot_events.carom is
  'Whether a carom was involved; independent of execution_type.';
