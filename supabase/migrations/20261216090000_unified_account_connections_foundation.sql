-- Unified account identity and practice participant foundation.
-- This migration is intentionally additive: the application must be switched to
-- participant-based reads/writes before legacy columns/RPCs are removed.
-- IBA player_num remains an independent, verified league identity.

alter table public.profiles
  add column if not exists account_code text;

create or replace function public.generate_account_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_code text;
begin
  loop
    -- Human-readable alphabet excludes visually ambiguous characters.
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
        1 + floor(random() * 30)::integer, 1);
    end loop;
    exit when not exists (
      select 1 from public.profiles p where p.account_code = v_code
    );
  end loop;
  return v_code;
end;
$$;

update public.profiles
set account_code = public.generate_account_code()
where account_code is null;

alter table public.profiles
  alter column account_code set default public.generate_account_code(),
  alter column account_code set not null;

create unique index if not exists profiles_account_code_key
  on public.profiles(account_code);

create table if not exists public.account_connections (
  id uuid primary key default gen_random_uuid(),
  profile_low_id uuid not null references public.profiles(id) on delete cascade,
  profile_high_id uuid not null references public.profiles(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'connected')),
  created_at timestamptz not null default now(),
  connected_at timestamptz,
  constraint account_connections_distinct_profiles
    check (profile_low_id < profile_high_id),
  constraint account_connections_pair_key
    unique (profile_low_id, profile_high_id),
  constraint account_connections_status_timestamp
    check ((status = 'pending' and connected_at is null)
        or (status = 'connected' and connected_at is not null))
);

create table if not exists public.practice_history_link_confirmations (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.account_connections(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  legacy_opponent_id uuid references public.practice_opponents(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'declined')),
  match_count integer not null default 0 check (match_count >= 0),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (connection_id, legacy_opponent_id)
);

-- Canonical account participation for every practice session. Creator metadata
-- remains on the source row for audit only; it is not participant identity.
create table if not exists public.practice_match_participants (
  id uuid primary key default gen_random_uuid(),
  practice_game_id uuid not null references public.practice_games(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  side text not null check (side in ('creator_side', 'opponent_side')),
  added_at timestamptz not null default now(),
  unique (practice_game_id, profile_id),
  unique (practice_game_id, side)
);

create index if not exists practice_match_participants_profile_idx
  on public.practice_match_participants(profile_id, practice_game_id);

-- Backfill only relationships already proven by an existing account link:
-- (1) the existing shared-with account, or (2) a linked manual opponent owned
-- by the creator. Never infer identity from a display name or player number.
insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, g.created_by, 'creator_side'
from public.practice_games g
where g.practice_type = 'opponent'
  and g.shared_with_profile_id is not null
on conflict do nothing;

insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, g.shared_with_profile_id, 'opponent_side'
from public.practice_games g
where g.practice_type = 'opponent'
  and g.shared_with_profile_id is not null
  and g.shared_with_profile_id <> g.created_by
on conflict do nothing;

insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, g.created_by, 'creator_side'
from public.practice_games g
join public.practice_opponents o
  on o.id = g.opponent_id
 and o.created_by = g.created_by
where g.practice_type = 'opponent'
  and o.linked_profile_id is not null
  and o.linked_profile_id <> g.created_by
on conflict do nothing;

insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, o.linked_profile_id, 'opponent_side'
from public.practice_games g
join public.practice_opponents o
  on o.id = g.opponent_id
 and o.created_by = g.created_by
where g.practice_type = 'opponent'
  and o.linked_profile_id is not null
  and o.linked_profile_id <> g.created_by
on conflict do nothing;

alter table public.account_connections enable row level security;
alter table public.practice_history_link_confirmations enable row level security;
alter table public.practice_match_participants enable row level security;

revoke all on public.account_connections from public, anon;
revoke all on public.practice_history_link_confirmations from public, anon;
revoke all on public.practice_match_participants from public, anon;

grant select on public.account_connections to authenticated;
grant select on public.practice_history_link_confirmations to authenticated;
grant select on public.practice_match_participants to authenticated;

drop policy if exists account_connections_select_participant on public.account_connections;
create policy account_connections_select_participant
  on public.account_connections for select to authenticated
  using ((select auth.uid()) in (profile_low_id, profile_high_id));

drop policy if exists practice_history_confirmations_select_participant on public.practice_history_link_confirmations;
create policy practice_history_confirmations_select_participant
  on public.practice_history_link_confirmations for select to authenticated
  using (exists (
    select 1 from public.account_connections c
    where c.id = connection_id
      and (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
  ));

drop policy if exists practice_match_participants_select_self on public.practice_match_participants;
create policy practice_match_participants_select_self
  on public.practice_match_participants for select to authenticated
  using (profile_id = (select auth.uid()));

-- The RPC is the only write path for connection requests. Entering the
-- recipient's code creates a pending request; a reciprocal request confirms it.
create or replace function public.request_account_connection(p_account_code text)
returns table(connection_id uuid, connection_status text, other_profile_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_other uuid;
  v_low uuid;
  v_high uuid;
  v_existing public.account_connections%rowtype;
begin
  if v_me is null then raise exception 'Authentication required'; end if;

  select p.id into v_other
  from public.profiles p
  where upper(trim(p.account_code)) = upper(trim(p_account_code))
    and p.is_active = true;

  if v_other is null then raise exception 'ACCOUNT_CODE_NOT_FOUND'; end if;
  if v_other = v_me then raise exception 'CANNOT_CONNECT_SELF'; end if;

  v_low := least(v_me, v_other);
  v_high := greatest(v_me, v_other);

  select * into v_existing
  from public.account_connections c
  where c.profile_low_id = v_low and c.profile_high_id = v_high
  for update;

  if found then
    if v_existing.status = 'connected' then
      return query select v_existing.id, v_existing.status, v_other;
      return;
    end if;

    if v_existing.requested_by <> v_me then
      update public.account_connections c
      set status = 'connected', connected_at = now()
      where c.id = v_existing.id
      returning * into v_existing;
    end if;
  else
    insert into public.account_connections
      (profile_low_id, profile_high_id, requested_by, status)
    values (v_low, v_high, v_me, 'pending')
    returning * into v_existing;
  end if;

  return query select v_existing.id, v_existing.status, v_other;
end;
$$;

revoke all on function public.request_account_connection(text) from public, anon;
grant execute on function public.request_account_connection(text) to authenticated;

create or replace function public.respond_account_connection(
  p_connection_id uuid,
  p_accept boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_connection public.account_connections%rowtype;
begin
  if v_me is null then raise exception 'Authentication required'; end if;

  select * into v_connection
  from public.account_connections c
  where c.id = p_connection_id
    and c.status = 'pending'
    and c.requested_by <> v_me
    and v_me in (c.profile_low_id, c.profile_high_id)
  for update;

  if not found then raise exception 'CONNECTION_REQUEST_NOT_FOUND'; end if;

  if p_accept then
    update public.account_connections
    set status = 'connected', connected_at = now()
    where id = p_connection_id;
    return 'connected';
  else
    delete from public.account_connections where id = p_connection_id;
    return 'declined';
  end if;
end;
$$;

revoke all on function public.respond_account_connection(uuid, boolean) from public, anon;
grant execute on function public.respond_account_connection(uuid, boolean) to authenticated;
