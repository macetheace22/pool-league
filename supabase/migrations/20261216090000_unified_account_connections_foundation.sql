-- Unified account identity and practice participant foundation.
-- Introduces the unified Account Code connection workflow, participant ledger,
-- explicit legacy-history consent, and connection-gated future sharing.
-- Legacy match columns remain as compatibility/audit fields until all app paths
-- are migrated; obsolete split identity-link tables and RPCs are retired here.
-- IBA player_num remains a separate, verified league identity.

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
  v_bytes bytea;
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
begin
  loop
    -- Cryptographically random, human-readable code; modulo bias is negligible.
    v_bytes := uuid_send(gen_random_uuid());
    v_code := '';
    for i in 0..7 loop
      v_code := v_code || substr(v_alphabet, 1 + (get_byte(v_bytes, i) % length(v_alphabet)), 1);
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

create or replace function public.ensure_my_account_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_code text;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  loop
    select p.account_code into v_code from public.profiles p where p.id = v_me for update;
    if v_code is not null then return v_code; end if;
    begin
      v_code := public.generate_account_code();
      update public.profiles set account_code = v_code where id = v_me;
      return v_code;
    exception when unique_violation then
      v_code := null;
    end;
  end loop;
end;
$$;

revoke all on function public.ensure_my_account_code() from public, anon;
grant execute on function public.ensure_my_account_code() to authenticated;

create table if not exists public.account_connections (
  id uuid primary key default gen_random_uuid(),
  profile_low_id uuid not null references public.profiles(id) on delete cascade,
  profile_high_id uuid not null references public.profiles(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'connected')),
  created_at timestamptz not null default now(),
  connected_at timestamptz,
  legacy_opponent_ids uuid[] not null default '{}',
  legacy_practice_game_ids uuid[] not null default '{}',
  history_match_count integer not null default 0 check (history_match_count >= 0),
  history_opt_in_requested_by boolean not null default false,
  constraint account_connections_distinct_profiles
    check (profile_low_id < profile_high_id),
  constraint account_connections_pair_key
    unique (profile_low_id, profile_high_id),
  constraint account_connections_status_timestamp
    check ((status = 'pending' and connected_at is null)
        or (status = 'connected' and connected_at is not null))
);

-- Canonical account participation for every practice session. Creator metadata
-- remains on the source row for audit only; it is not participant identity.
create table if not exists public.practice_match_participants (
  id uuid primary key default gen_random_uuid(),
  practice_game_id uuid not null references public.practice_games(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  side text not null check (side in ('creator_side', 'opponent_side')),
  history_shared_at timestamptz,
  added_at timestamptz not null default now(),
  unique (practice_game_id, profile_id),
  unique (practice_game_id, side)
);

alter table public.practice_match_participants add column if not exists history_shared_at timestamptz;

create index if not exists practice_match_participants_profile_idx
  on public.practice_match_participants(profile_id, practice_game_id);

-- Preserve every already-established account relationship as connected.
-- Existing shared sessions and explicit linked-opponent records are trusted
-- account links; creator is retained only as audit metadata on each game.
insert into public.account_connections
  (profile_low_id, profile_high_id, requested_by, status, connected_at)
select distinct
  least(g.created_by, g.shared_with_profile_id),
  greatest(g.created_by, g.shared_with_profile_id),
  least(g.created_by, g.shared_with_profile_id),
  'connected',
  now()
from public.practice_games g
where g.practice_type = 'opponent'
  and g.shared_with_profile_id is not null
  and g.shared_with_profile_id <> g.created_by
on conflict (profile_low_id, profile_high_id) do update
set status = 'connected',
    connected_at = coalesce(public.account_connections.connected_at, excluded.connected_at);

insert into public.account_connections
  (profile_low_id, profile_high_id, requested_by, status, connected_at)
select distinct
  least(o.created_by, o.linked_profile_id),
  greatest(o.created_by, o.linked_profile_id),
  least(o.created_by, o.linked_profile_id),
  'connected',
  now()
from public.practice_opponents o
where o.linked_profile_id is not null
  and o.linked_profile_id <> o.created_by
on conflict (profile_low_id, profile_high_id) do update
set status = 'connected',
    connected_at = coalesce(public.account_connections.connected_at, excluded.connected_at);

-- Every existing practice session has a creator-side participant, including
-- solo/drill sessions. The second participant is added only from verified links.
insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, g.created_by, 'creator_side'
from public.practice_games g
on conflict do nothing;

-- Backfill only relationships already proven by an existing account link:
-- (1) the existing shared-with account, or (2) a linked manual opponent owned
-- by the creator. Never infer identity from a display name alone. A unique
-- official IBA player number may establish participant identity, but never
-- grants history visibility without the account connection approval.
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

-- Resolve legacy IBA opponents for every account pair, not just matches
-- involving the account running this migration. An official player number is
-- an authoritative identity key; ambiguous or unclaimed numbers are left
-- unlinked for the grouped history-confirmation workflow.
insert into public.practice_match_participants(practice_game_id, profile_id, side)
select g.id, p.id, 'opponent_side'
from public.practice_games g
join public.profiles p
  on p.player_num = g.opponent_player_num
 and p.is_active is true
where g.practice_type = 'opponent'
  and g.opponent_player_num is not null
  and p.id <> g.created_by
  and (
    select count(*)
    from public.profiles p2
    where p2.player_num = g.opponent_player_num
      and p2.is_active is true
  ) = 1
on conflict do nothing;

-- Preserve visibility only for history already explicitly shared in the legacy model.
update public.practice_match_participants mp
set history_shared_at = coalesce(mp.history_shared_at, now())
from public.practice_games g
where g.id = mp.practice_game_id
  and g.practice_type = 'opponent'
  and (
    g.shared_with_profile_id is not null
    or exists (
      select 1
      from public.practice_opponents o
      where o.id = g.opponent_id
        and o.created_by = g.created_by
        and o.linked_profile_id is not null
    )
  );

-- Maintain the participant ledger for all newly-created sessions and for
-- existing sessions when an explicit legacy opponent link is approved.
-- When a connected account is selected in Practice, translate its profile
-- identity into the legacy opponent reference expected by current scoring and
-- DNO flows, while making both accounts canonical participants.
create or replace function public.attach_connected_practice_opponent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linked_profile_id uuid;
  v_player_profile_id uuid;
  v_player_match_count integer := 0;
begin
  if new.practice_type <> 'opponent' then
    return new;
  end if;

  -- A saved manual opponent may already point at a connected app account.
  if new.opponent_id is not null then
    select o.linked_profile_id into v_linked_profile_id
    from public.practice_opponents o
    where o.id = new.opponent_id and o.created_by = new.created_by;
  end if;

  -- An IBA roster selection may not have a practice_opponents row at all.
  -- Resolve its official player number to an account only when that number
  -- identifies exactly one active profile; never infer from a display name.
  if nullif(trim(new.opponent_player_num), '') is not null then
    select count(*)::integer, (array_agg(p.id))[1]
      into v_player_match_count, v_player_profile_id
    from public.profiles p
    where p.player_num = trim(new.opponent_player_num)
      and p.is_active is true
      and p.id <> new.created_by;
    if v_player_match_count <> 1 then
      v_player_profile_id := null;
    end if;
  end if;

  if v_linked_profile_id is not null
     and v_player_profile_id is not null
     and v_linked_profile_id <> v_player_profile_id then
    raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
  end if;

  v_linked_profile_id := coalesce(v_linked_profile_id, v_player_profile_id);

  if v_linked_profile_id is not null
     and exists (
       select 1 from public.account_connections c
       where c.status = 'connected'
         and new.created_by in (c.profile_low_id, c.profile_high_id)
         and v_linked_profile_id in (c.profile_low_id, c.profile_high_id)
     ) then
    if new.shared_with_profile_id is null then
      new.shared_with_profile_id := v_linked_profile_id;
    elsif new.shared_with_profile_id <> v_linked_profile_id then
      raise exception 'PRACTICE_OPPONENT_PARTICIPANT_MISMATCH';
    end if;
  else
    new.shared_with_profile_id := null;
  end if;

  return new;
end;
$$;

drop trigger if exists practice_game_attach_connected_opponent on public.practice_games;
create trigger practice_game_attach_connected_opponent
before insert on public.practice_games
for each row execute function public.attach_connected_practice_opponent();

-- Legacy sharing columns remain for current app readers, but they are no
-- longer a user-controlled permission switch. New matches are shared only
-- when the opponent is already connected; backfilled history is shared only
-- by the private consent RPC below.
create or replace function private.guard_practice_game_connection_share()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.shared_with_profile_id is null then return new; end if;

  if tg_op = 'UPDATE'
     and new.shared_with_profile_id is distinct from old.shared_with_profile_id
     and coalesce(current_setting('app.account_history_share_authorized', true), 'false') <> 'true' then
    raise exception 'PRACTICE_HISTORY_SHARE_REQUIRES_ACCOUNT_CONSENT'
      using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and new.created_by in (c.profile_low_id, c.profile_high_id)
      and new.shared_with_profile_id in (c.profile_low_id, c.profile_high_id)
  ) then
    raise exception 'PRACTICE_PARTICIPANTS_MUST_BE_CONNECTED'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_practice_game_connection_share() from public, anon, authenticated;
drop trigger if exists practice_game_guard_connection_share on public.practice_games;
create trigger practice_game_guard_connection_share
before insert or update of shared_with_profile_id on public.practice_games
for each row execute function private.guard_practice_game_connection_share();

create or replace function private.guard_practice_opponent_connection()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.linked_profile_id is not null and new.linked_profile_id <> new.created_by
     and not exists (
       select 1 from public.account_connections c
       where c.status = 'connected'
         and new.created_by in (c.profile_low_id, c.profile_high_id)
         and new.linked_profile_id in (c.profile_low_id, c.profile_high_id)
     ) then
    raise exception 'PRACTICE_OPPONENT_MUST_BE_CONNECTED'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_practice_opponent_connection() from public, anon, authenticated;
drop trigger if exists practice_opponent_guard_connection on public.practice_opponents;
create trigger practice_opponent_guard_connection
before insert or update of linked_profile_id on public.practice_opponents
for each row execute function private.guard_practice_opponent_connection();

create or replace function public.sync_practice_game_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
  values (new.id, new.created_by, 'creator_side',
    case when new.practice_type = 'opponent' and new.shared_with_profile_id is not null then now() else null end)
  on conflict (practice_game_id, profile_id) do update
    set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);

  if new.practice_type = 'opponent' and new.shared_with_profile_id is not null
     and new.shared_with_profile_id <> new.created_by then
    insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
    values (new.id, new.shared_with_profile_id, 'opponent_side', now())
    on conflict (practice_game_id, profile_id) do update
      set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);
  end if;

  return new;
end;
$$;

drop trigger if exists practice_game_sync_participants on public.practice_games;
create trigger practice_game_sync_participants
after insert or update of shared_with_profile_id on public.practice_games
for each row execute function public.sync_practice_game_participants();

create or replace function public.sync_linked_opponent_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.linked_profile_id is not null
     and new.linked_profile_id <> new.created_by then
    insert into public.practice_match_participants(practice_game_id, profile_id, side)
    select g.id, g.created_by, 'creator_side'
    from public.practice_games g
    where g.opponent_id = new.id and g.created_by = new.created_by
    on conflict do nothing;

    insert into public.practice_match_participants(practice_game_id, profile_id, side)
    select g.id, new.linked_profile_id, 'opponent_side'
    from public.practice_games g
    where g.opponent_id = new.id and g.created_by = new.created_by
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists practice_opponent_sync_participants on public.practice_opponents;
create trigger practice_opponent_sync_participants
after update of linked_profile_id on public.practice_opponents
for each row
when (old.linked_profile_id is distinct from new.linked_profile_id)
execute function public.sync_linked_opponent_participants();

alter table public.account_connections enable row level security;
alter table public.practice_match_participants enable row level security;

revoke all on public.account_connections from public, anon;
revoke all on public.practice_match_participants from public, anon;

grant select on public.account_connections to authenticated;
grant select on public.practice_match_participants to authenticated;

drop policy if exists account_connections_select_participant on public.account_connections;
create policy account_connections_select_participant
  on public.account_connections for select to authenticated
  using ((select auth.uid()) in (profile_low_id, profile_high_id));

drop policy if exists practice_match_participants_select_self on public.practice_match_participants;
create policy practice_match_participants_select_self
  on public.practice_match_participants for select to authenticated
  using (profile_id = (select auth.uid()));

-- Add canonical DNO pair columns before participant-based RLS policies reference them.
alter table public.practice_dno_progressions
  add column if not exists participant_low_id uuid references public.profiles(id) on delete cascade,
  add column if not exists participant_high_id uuid references public.profiles(id) on delete cascade;

-- Track explicit historical-sharing consent for DNO progressions, matching
-- the participant-level history_shared_at marker used for practice matches.
alter table public.practice_dno_progressions
  add column if not exists history_shared_at timestamptz;

-- Backfill DNO pairs only where the old opponent identity is already tied to
-- a real account (linked practice opponent or verified IBA player number).
update public.practice_dno_progressions d
set participant_low_id = least(d.created_by, coalesce(
      o.linked_profile_id,
      (select p.id from public.profiles p
       where p.player_num = d.opponent_player_num and p.is_active is true
         and (select count(*) from public.profiles p2
              where p2.player_num = d.opponent_player_num and p2.is_active is true) = 1 limit 1)
    )),
    participant_high_id = greatest(d.created_by, coalesce(
      o.linked_profile_id,
      (select p.id from public.profiles p
       where p.player_num = d.opponent_player_num and p.is_active is true
         and (select count(*) from public.profiles p2
              where p2.player_num = d.opponent_player_num and p2.is_active is true) = 1 limit 1)
    ))
from public.practice_opponents o
where d.opponent_id = o.id
  and o.created_by = d.created_by
  and coalesce(o.linked_profile_id,
      (select p.id from public.profiles p
       where p.player_num = d.opponent_player_num and p.is_active is true limit 1)) is not null
  and coalesce(o.linked_profile_id,
      (select p.id from public.profiles p
       where p.player_num = d.opponent_player_num and p.is_active is true limit 1)) <> d.created_by
  and (d.participant_low_id is null or d.participant_high_id is null);

update public.practice_dno_progressions d
set participant_low_id = least(d.created_by, p.id),
    participant_high_id = greatest(d.created_by, p.id)
from public.profiles p
where d.opponent_id is null
  and p.player_num = d.opponent_player_num
  and p.is_active is true
  and p.id <> d.created_by
  and (select count(*) from public.profiles p2
       where p2.player_num = d.opponent_player_num and p2.is_active is true) = 1
  and (d.participant_low_id is null or d.participant_high_id is null);

-- Preserve DNO history that was explicitly linked in the legacy opponent model.
update public.practice_dno_progressions d
set history_shared_at = coalesce(d.history_shared_at, now())
from public.practice_opponents o
where d.opponent_id = o.id
  and o.created_by = d.created_by
  and o.linked_profile_id is not null
  and o.linked_profile_id in (d.participant_low_id, d.participant_high_id);

-- Canonical participants can read their match regardless of who entered it.
-- Creator ALL policy remains for writes until validated edit/result RPCs are migrated.
drop policy if exists practice_games_select_participant on public.practice_games;
create policy practice_games_select_participant
  on public.practice_games for select to authenticated
  using (exists (
    select 1 from public.practice_match_participants mp
    where mp.practice_game_id = practice_games.id
      and mp.profile_id = (select auth.uid())
      and (practice_games.created_by = (select auth.uid()) or mp.history_shared_at is not null)
  ));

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

-- The RPC is the only write path for connection requests. Entering the
-- recipient's code creates a pending request; a reciprocal request confirms it.
-- Internal schema for narrowly scoped security-definer helpers.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.share_account_connection_history(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_connection public.account_connections%rowtype;
  v_opponent_id uuid;
  v_game_id uuid;
  v_creator uuid;
  v_other uuid;
begin
  select * into v_connection
  from public.account_connections c
  where c.id = p_connection_id and c.status = 'connected';
  if not found then raise exception 'ACCOUNT_NOT_CONNECTED'; end if;

  perform set_config('app.account_history_share_authorized', 'true', true);

  foreach v_opponent_id in array coalesce(v_connection.legacy_opponent_ids, '{}'::uuid[]) loop
    select o.created_by,
      case when o.created_by = v_connection.profile_low_id then v_connection.profile_high_id
           else v_connection.profile_low_id end
      into v_creator, v_other
    from public.practice_opponents o
    where o.id = v_opponent_id
      and o.created_by in (v_connection.profile_low_id, v_connection.profile_high_id)
      and (o.linked_profile_id is null or o.linked_profile_id =
        case when o.created_by = v_connection.profile_low_id then v_connection.profile_high_id
             else v_connection.profile_low_id end);

    if found then
      update public.practice_opponents
      set linked_profile_id = v_other
      where id = v_opponent_id and created_by = v_creator
        and linked_profile_id is null;

      update public.practice_games g
      set shared_with_profile_id = v_other
      where g.opponent_id = v_opponent_id
        and g.created_by = v_creator
        and g.practice_type = 'opponent'
        and (g.shared_with_profile_id is null or g.shared_with_profile_id = v_other)
        and (g.shared_with_profile_id is null or g.shared_with_profile_id = v_other);

      insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
      select g.id, g.created_by, 'creator_side', now()
      from public.practice_games g
      where g.opponent_id = v_opponent_id and g.created_by = v_creator
        and g.practice_type = 'opponent'
        and (g.shared_with_profile_id is null or g.shared_with_profile_id = v_other)
      on conflict (practice_game_id, profile_id) do update
        set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);

      insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
      select g.id, v_other, 'opponent_side', now()
      from public.practice_games g
      where g.opponent_id = v_opponent_id and g.created_by = v_creator
        and g.practice_type = 'opponent'
        and (g.shared_with_profile_id is null or g.shared_with_profile_id = v_other)
      on conflict (practice_game_id, profile_id) do update
        set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);
    end if;
  end loop;

  -- DNO history is shared only for progressions represented by the
  -- approved legacy match/opponent candidates. Future DNO matches between
  -- connected accounts are marked by the participant-sync trigger.
  update public.practice_dno_progressions d
  set history_shared_at = coalesce(d.history_shared_at, now())
  where d.created_by in (v_connection.profile_low_id, v_connection.profile_high_id)
    and (
      (d.opponent_id = any(coalesce(v_connection.legacy_opponent_ids, '{}'::uuid[])))
      or exists (
        select 1 from public.practice_games g
        where g.dno_progression_id = d.id
          and g.id = any(coalesce(v_connection.legacy_practice_game_ids, '{}'::uuid[]))
      )
    )
    and d.participant_low_id in (v_connection.profile_low_id, v_connection.profile_high_id)
    and d.participant_high_id in (v_connection.profile_low_id, v_connection.profile_high_id);

  update public.practice_dno_progressions d
  set history_shared_at = coalesce(d.history_shared_at, now())
  where d.created_by in (v_connection.profile_low_id, v_connection.profile_high_id)
    and d.opponent_id is null
    and d.opponent_player_num = (
      select p.player_num from public.profiles p
      where p.id = case when d.created_by = v_connection.profile_low_id
        then v_connection.profile_high_id else v_connection.profile_low_id end
    )
    and d.participant_low_id in (v_connection.profile_low_id, v_connection.profile_high_id)
    and d.participant_high_id in (v_connection.profile_low_id, v_connection.profile_high_id);

  foreach v_game_id in array coalesce(v_connection.legacy_practice_game_ids, '{}'::uuid[]) loop
    select g.created_by,
      case when g.created_by = v_connection.profile_low_id then v_connection.profile_high_id
           else v_connection.profile_low_id end
      into v_creator, v_other
    from public.practice_games g
    where g.id = v_game_id
      and g.practice_type = 'opponent'
      and g.created_by in (v_connection.profile_low_id, v_connection.profile_high_id);

    if found then
      update public.practice_games
      set shared_with_profile_id = v_other
      where id = v_game_id
        and (shared_with_profile_id is null or shared_with_profile_id = v_other);

      insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
      values (v_game_id, v_creator, 'creator_side', now())
      on conflict (practice_game_id, profile_id) do update
        set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);

      insert into public.practice_match_participants(practice_game_id, profile_id, side, history_shared_at)
      values (v_game_id, v_other, 'opponent_side', now())
      on conflict (practice_game_id, profile_id) do update
        set history_shared_at = coalesce(public.practice_match_participants.history_shared_at, excluded.history_shared_at);
    end if;
  end loop;
  perform set_config('app.account_history_share_authorized', 'false', true);
end;
$$;

revoke all on function private.share_account_connection_history(uuid) from public, anon, authenticated;

create or replace function public.request_account_connection(
  p_account_code text,
  p_has_existing_history boolean default false
)
returns table(connection_id uuid, connection_status text, other_profile_id uuid, match_count integer)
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
  v_new_opponent_ids uuid[] := '{}';
  v_new_game_ids uuid[] := '{}';
  v_new_match_count integer := 0;
  v_me_name text;
  v_other_name text;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  if nullif(trim(p_account_code), '') is null then raise exception 'ACCOUNT_CODE_REQUIRED'; end if;

  select p.id into v_other
  from public.profiles p
  where upper(trim(p.account_code)) = upper(trim(p_account_code))
    and p.is_active = true;

  if v_other is null then raise exception 'ACCOUNT_CODE_NOT_FOUND'; end if;
  if v_other = v_me then raise exception 'CANNOT_CONNECT_SELF'; end if;

  v_low := least(v_me, v_other);
  v_high := greatest(v_me, v_other);

  if p_has_existing_history then
    select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '')
      into v_me_name from public.profiles p where p.id = v_me;
    select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '')
      into v_other_name from public.profiles p where p.id = v_other;

    -- Exact normalized names discover candidate legacy opponent rows only.
    -- They do NOT establish participant identity or grant access. Both account
    -- holders must opt into history sharing in this same connection flow.
    -- A row already linked to a different account is never considered.
    select coalesce(array_agg(distinct o.id order by o.id), '{}')
      into v_new_opponent_ids
    from public.practice_opponents o
    where (
      (o.created_by = v_me and
        lower(regexp_replace(trim(o.name), '\s+', ' ', 'g')) =
        lower(regexp_replace(trim(v_other_name), '\s+', ' ', 'g')))
      or
      (o.created_by = v_other and
        lower(regexp_replace(trim(o.name), '\s+', ' ', 'g')) =
        lower(regexp_replace(trim(v_me_name), '\s+', ' ', 'g')))
    )
      and (o.linked_profile_id is null or o.linked_profile_id in (v_me, v_other));

    -- A unique active IBA player number can identify a historical opponent
    -- from either creator direction. It does not independently grant access.
    select coalesce(array_agg(g.id order by g.played_at, g.id), '{}')
      into v_new_game_ids
    from public.practice_games g
    where g.practice_type = 'opponent'
      and g.created_by in (v_me, v_other)
      and (
        (g.created_by = v_me and g.opponent_player_num = (select p.player_num from public.profiles p where p.id = v_other))
        or
        (g.created_by = v_other and g.opponent_player_num = (select p.player_num from public.profiles p where p.id = v_me))
      )
      and g.opponent_player_num is not null
      and (select count(*) from public.profiles p2
           where p2.player_num = g.opponent_player_num and p2.is_active is true) = 1
      and (g.shared_with_profile_id is null or g.shared_with_profile_id =
        case when g.created_by = v_me then v_other else v_me end)
      and not exists (
        select 1 from public.practice_opponents o
        where o.id = g.opponent_id
          and o.linked_profile_id is not null
          and o.linked_profile_id <> case when g.created_by = v_me then v_other else v_me end
      );

    select count(distinct g.id)::integer into v_new_match_count
    from public.practice_games g
    where g.practice_type = 'opponent'
      and g.created_by in (v_me, v_other)
      and (g.opponent_id = any(v_new_opponent_ids) or g.id = any(v_new_game_ids));
  end if;

  insert into public.account_connections
    (profile_low_id, profile_high_id, requested_by, status,
     legacy_opponent_ids, legacy_practice_game_ids, history_match_count, history_opt_in_requested_by)
  values (v_low, v_high, v_me, 'pending',
          v_new_opponent_ids, v_new_game_ids, v_new_match_count, p_has_existing_history)
  on conflict (profile_low_id, profile_high_id) do nothing;

  select * into v_existing
  from public.account_connections c
  where c.profile_low_id = v_low and c.profile_high_id = v_high
  for update;

  if v_existing.status = 'pending' and v_existing.requested_by <> v_me then
    -- Reciprocal code entry confirms the account connection immediately.
    -- Legacy history is shared only when both people opted in during this
    -- same Account Code exchange; either person's "no" means connect only.
    if p_has_existing_history and v_existing.history_opt_in_requested_by then
      update public.account_connections c
      set status = 'connected',
          connected_at = now(),
          legacy_opponent_ids = (
            select coalesce(array_agg(distinct x), '{}')
            from unnest(coalesce(c.legacy_opponent_ids, '{}') || v_new_opponent_ids) x
          ),
          legacy_practice_game_ids = (
            select coalesce(array_agg(distinct x), '{}')
            from unnest(coalesce(c.legacy_practice_game_ids, '{}') || v_new_game_ids) x
          ),
          history_match_count = (
            select count(distinct g.id)::integer
            from public.practice_games g
            where g.practice_type = 'opponent'
              and g.created_by in (c.profile_low_id, c.profile_high_id)
              and (g.opponent_id = any(coalesce(c.legacy_opponent_ids, '{}') || v_new_opponent_ids)
                or g.id = any(coalesce(c.legacy_practice_game_ids, '{}') || v_new_game_ids))
          )
      where c.id = v_existing.id
      returning * into v_existing;
      perform private.share_account_connection_history(v_existing.id);
    else
      update public.account_connections
      set status = 'connected',
          connected_at = now(),
          legacy_opponent_ids = '{}',
          legacy_practice_game_ids = '{}',
          history_match_count = 0,
          history_opt_in_requested_by = false
      where id = v_existing.id
      returning * into v_existing;
    end if;
  elsif v_existing.status = 'pending' and v_existing.requested_by = v_me then
    -- The original requester may revise their history choice before the
    -- recipient responds. No second task or post-connection history request.
    if p_has_existing_history then
      update public.account_connections c
      set history_opt_in_requested_by = true,
          legacy_opponent_ids = (
            select coalesce(array_agg(distinct x), '{}')
            from unnest(coalesce(c.legacy_opponent_ids, '{}') || v_new_opponent_ids) x
          ),
          legacy_practice_game_ids = (
            select coalesce(array_agg(distinct x), '{}')
            from unnest(coalesce(c.legacy_practice_game_ids, '{}') || v_new_game_ids) x
          ),
          history_match_count = (
            select count(distinct g.id)::integer
            from public.practice_games g
            where g.practice_type = 'opponent'
              and g.created_by in (c.profile_low_id, c.profile_high_id)
              and (g.opponent_id = any(coalesce(c.legacy_opponent_ids, '{}') || v_new_opponent_ids)
                or g.id = any(coalesce(c.legacy_practice_game_ids, '{}') || v_new_game_ids))
          )
      where c.id = v_existing.id
      returning * into v_existing;
    else
      update public.account_connections
      set legacy_opponent_ids = '{}',
          legacy_practice_game_ids = '{}',
          history_match_count = 0,
          history_opt_in_requested_by = false
      where id = v_existing.id
      returning * into v_existing;
    end if;
  end if;

  return query select v_existing.id, v_existing.status, v_other, v_existing.history_match_count;
end;
$$;

revoke all on function public.request_account_connection(text, boolean) from public, anon;
grant execute on function public.request_account_connection(text, boolean) to authenticated;

create or replace function public.respond_account_connection(
  p_connection_id uuid,
  p_accept boolean,
  p_share_history boolean default false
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
    and v_me in (c.profile_low_id, c.profile_high_id)
    and c.status = 'pending'
    and c.requested_by <> v_me
  for update;

  if not found then raise exception 'CONNECTION_REQUEST_NOT_FOUND'; end if;

  if not p_accept then
    delete from public.account_connections where id = p_connection_id;
    return 'declined';
  end if;

  update public.account_connections
  set status = 'connected',
      connected_at = now(),
      legacy_opponent_ids = case
        when p_share_history and history_opt_in_requested_by then legacy_opponent_ids else '{}'::uuid[] end,
      legacy_practice_game_ids = case
        when p_share_history and history_opt_in_requested_by then legacy_practice_game_ids else '{}'::uuid[] end,
      history_match_count = case
        when p_share_history and history_opt_in_requested_by then history_match_count else 0 end,
      history_opt_in_requested_by = (p_share_history and history_opt_in_requested_by)
  where id = p_connection_id
  returning * into v_connection;

  if v_connection.history_opt_in_requested_by and v_connection.history_match_count > 0 then
    perform private.share_account_connection_history(v_connection.id);
    return 'connected_and_shared';
  end if;

  return 'connected';
end;
$$;

revoke all on function public.respond_account_connection(uuid, boolean, boolean) from public, anon;
grant execute on function public.respond_account_connection(uuid, boolean, boolean) to authenticated;

create or replace function public.list_account_connection_tasks()
returns table(
  task_id uuid,
  task_type text,
  task_status text,
  connection_id uuid,
  requested_by uuid,
  other_profile_id uuid,
  other_name text,
  other_username text,
  match_count integer,
  history_preview jsonb,
  direction text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, 'connection'::text, c.status, c.id, c.requested_by,
    case when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end,
    coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username),
    p.username, c.history_match_count,
    coalesce((
      with candidates as (
        select
          g.id, g.created_by, g.opponent_id, g.opponent_player_num,
          g.completed_at, g.played_at, g.game_type, g.my_score, g.opponent_score,
          coalesce(
            nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
            nullif(trim(o.name), ''),
            nullif(trim(o.name), ''),
            case when g.opponent_player_num is not null
              then 'IBA player #' || g.opponent_player_num
              else 'Practice opponent' end
          ) as identity_name,
          coalesce(
            case
              when g.opponent_player_num is not null
                then 'player:' || trim(g.opponent_player_num)
            end,
            case
              when coalesce(
                nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
                nullif(trim(o.name), ''),
                nullif(trim(o.name), '')
              ) is not null
                then 'name:' || lower(regexp_replace(
                  trim(coalesce(
                    nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
                    nullif(trim(o.name), ''),
                    nullif(trim(o.name), '')
                  )),
                  E'\\\\s+', ' ', 'g'
                ))
            end,
            'game:' || g.id::text
          ) as identity_key
        from public.practice_games g
        left join public.practice_opponents o
          on o.id = g.opponent_id and o.created_by = g.created_by
        where g.practice_type = 'opponent'
          and g.created_by in (c.profile_low_id, c.profile_high_id)
          and (
            g.id = any(coalesce(c.legacy_practice_game_ids, '{}'::uuid[]))
            or g.opponent_id = any(coalesce(c.legacy_opponent_ids, '{}'::uuid[]))
          )
      ),
      grouped as (
        select
          candidate.identity_key,
          min(candidate.identity_name) as identity_name,
          count(distinct candidate.id)::integer as match_count,
          max(coalesce(candidate.completed_at, candidate.played_at)) as latest_played_at
        from candidates candidate
        group by candidate.identity_key
      )
      select jsonb_agg(jsonb_build_object(
        'identity_key', grouped.identity_key,
        'identity_name', grouped.identity_name,
        'match_count', grouped.match_count,
        'latest_played_at', grouped.latest_played_at,
        'examples', (
          select jsonb_agg(jsonb_build_object(
            'practice_game_id', sample.id,
            'played_at', coalesce(sample.completed_at, sample.played_at),
            'game_type', sample.game_type,
            'my_score', sample.my_score,
            'opponent_score', sample.opponent_score
          ) order by coalesce(sample.completed_at, sample.played_at) desc, sample.id)
          from (
            select candidate.id, candidate.completed_at, candidate.played_at,
              candidate.game_type, candidate.my_score, candidate.opponent_score
            from candidates candidate
            where candidate.identity_key = grouped.identity_key
            order by coalesce(candidate.completed_at, candidate.played_at) desc, candidate.id
            limit 3
          ) sample
        )
      ) order by grouped.latest_played_at desc, grouped.identity_name)
      from grouped
    ), '[]'::jsonb),
    case when c.requested_by = (select auth.uid()) then 'outgoing' else 'incoming' end,
    c.created_at
  from public.account_connections c
  join public.profiles p on p.id = case
    when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end
  where (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
    and c.status = 'pending'
  order by c.created_at desc;
$$;

revoke all on function public.list_account_connection_tasks() from public, anon;
grant execute on function public.list_account_connection_tasks() to authenticated;

-- Preview the exact legacy identity groups before an Account Code exchange.
-- This is read-only: names and IBA numbers discover candidates, never grant access.
create or replace function public.preview_account_connection_history(p_account_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $preview$
declare
  v_me uuid := auth.uid();
  v_other uuid;
  v_me_name text;
  v_other_name text;
  v_me_num text;
  v_other_num text;
  v_result jsonb;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  select p.id, nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.player_num
    into v_other, v_other_name, v_other_num
  from public.profiles p
  where upper(trim(p.account_code)) = upper(trim(p_account_code))
    and p.is_active is true;
  if v_other is null then raise exception 'ACCOUNT_CODE_NOT_FOUND'; end if;
  if v_other = v_me then raise exception 'CANNOT_CONNECT_SELF'; end if;
  select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.player_num
    into v_me_name, v_me_num
  from public.profiles p where p.id = v_me;

  with opponent_candidates as (
    select o.id
    from public.practice_opponents o
    where (
      (o.created_by = v_me and lower(regexp_replace(trim(coalesce(
        nullif(trim(o.name), ''),
        nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
        nullif(trim(o.name), '')
      )), '\s+', ' ', 'g')) = lower(regexp_replace(trim(v_other_name), '\s+', ' ', 'g')))
      or
      (o.created_by = v_other and lower(regexp_replace(trim(coalesce(
        nullif(trim(o.name), ''),
        nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
        nullif(trim(o.name), '')
      )), '\s+', ' ', 'g')) = lower(regexp_replace(trim(v_me_name), '\s+', ' ', 'g')))
    )
      and (o.linked_profile_id is null or o.linked_profile_id in (v_me, v_other))
  ),
  candidates as (
    select
      g.id, g.completed_at, g.played_at, g.game_type, g.my_score, g.opponent_score,
      coalesce(
        nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
        nullif(trim(o.name), ''),
        nullif(trim(o.name), ''),
        nullif(trim(concat_ws(' ', player_profile.first_name, player_profile.last_name)), ''),
        case when g.opponent_player_num is not null then 'IBA player #' || g.opponent_player_num
             else 'Practice opponent' end
      ) as identity_name,
      case
        when coalesce(
          nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
          nullif(trim(o.name), ''),
          nullif(trim(o.name), ''),
          nullif(trim(concat_ws(' ', player_profile.first_name, player_profile.last_name)), '')
        ) is not null
        then 'name:' || lower(regexp_replace(trim(coalesce(
          nullif(trim(concat_ws(' ', o.first_name, o.last_name)), ''),
          nullif(trim(o.name), ''),
          nullif(trim(o.name), ''),
          nullif(trim(concat_ws(' ', player_profile.first_name, player_profile.last_name)), '')
        )), '\s+', ' ', 'g'))
        when g.opponent_player_num is not null then 'player:' || trim(g.opponent_player_num)
        else 'game:' || g.id::text
      end as identity_key
    from public.practice_games g
    left join public.practice_opponents o
      on o.id = g.opponent_id and o.created_by = g.created_by
    left join public.profiles player_profile
      on player_profile.player_num = g.opponent_player_num
      and player_profile.is_active is true
      and (select count(*) from public.profiles p2
           where p2.player_num = g.opponent_player_num and p2.is_active is true) = 1
    where g.practice_type = 'opponent'
      and g.created_by in (v_me, v_other)
      and (
        g.opponent_id in (select id from opponent_candidates)
        or (
          g.opponent_player_num is not null
          and (
            (g.created_by = v_me and v_other_num is not null and g.opponent_player_num = v_other_num)
            or (g.created_by = v_other and v_me_num is not null and g.opponent_player_num = v_me_num)
          )
          and (select count(*) from public.profiles p2
               where p2.player_num = g.opponent_player_num and p2.is_active is true) = 1
        )
      )
      and (g.shared_with_profile_id is null or g.shared_with_profile_id =
        case when g.created_by = v_me then v_other else v_me end)
  ),
  grouped as (
    select identity_key, min(identity_name) as identity_name,
      count(distinct id)::integer as match_count,
      max(coalesce(completed_at, created_at)) as latest_played_at
    from candidates
    group by identity_key
  )
  select jsonb_build_object(
    'other_profile_id', v_other,
    'match_count', coalesce((select sum(match_count)::integer from grouped), 0),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'identity_key', grouped.identity_key,
        'identity_name', grouped.identity_name,
        'match_count', grouped.match_count,
        'latest_played_at', grouped.latest_played_at,
        'examples', (
          select jsonb_agg(jsonb_build_object(
            'practice_game_id', sample.id,
            'played_at', coalesce(sample.completed_at, sample.played_at),
            'game_type', sample.game_type,
            'my_score', sample.my_score,
            'opponent_score', sample.opponent_score
          ) order by coalesce(sample.completed_at, sample.played_at) desc, sample.id)
          from (
            select candidates.id, candidates.completed_at, candidates.played_at,
              candidates.game_type, candidates.my_score, candidates.opponent_score
            from candidates
            where candidates.identity_key = grouped.identity_key
            order by coalesce(candidates.completed_at, candidates.played_at) desc, candidates.id
            limit 3
          ) sample
        )
      ) order by grouped.latest_played_at desc, grouped.identity_name)
      from grouped
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$preview$;
revoke all on function public.preview_account_connection_history(text) from public, anon;
grant execute on function public.preview_account_connection_history(text) to authenticated;

create or replace function public.list_my_connected_accounts()
returns table(profile_id uuid, display_name text, username text, player_num text)
language sql
stable
security definer
set search_path = ''
as $$
  select case when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end,
    coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username),
    p.username, p.player_num
  from public.account_connections c
  join public.profiles p on p.id = case
    when c.profile_low_id = (select auth.uid()) then c.profile_high_id else c.profile_low_id end
  where c.status = 'connected'
    and (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
  order by lower(coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username));
$$;

revoke all on function public.list_my_connected_accounts() from public, anon;
grant execute on function public.list_my_connected_accounts() to authenticated;

-- Bridge connected accounts into the existing opponent selector while the
-- rest of Practice/DNO is migrated. The link is allowed only for confirmed
-- account connections; it does not create or change IBA player verification.
create or replace function public.get_or_create_connected_practice_opponent(p_profile_id uuid)
returns public.practice_opponents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_name text;
  v_row public.practice_opponents%rowtype;
begin
  if v_me is null or p_profile_id is null or p_profile_id = v_me then
    raise exception 'INVALID_CONNECTED_ACCOUNT';
  end if;

  if not exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and v_me in (c.profile_low_id, c.profile_high_id)
      and p_profile_id in (c.profile_low_id, c.profile_high_id)
  ) then
    raise exception 'ACCOUNT_NOT_CONNECTED';
  end if;

  select coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username)
    into v_name from public.profiles p where p.id = p_profile_id and p.is_active = true;
  if v_name is null then raise exception 'CONNECTED_ACCOUNT_NOT_FOUND'; end if;

  select * into v_row from public.practice_opponents o
  where o.created_by = v_me and o.linked_profile_id = p_profile_id
  order by o.created_at asc limit 1;

  if not found then
    insert into public.practice_opponents(created_by, name, linked_profile_id)
    values (v_me, v_name, p_profile_id)
    returning * into v_row;
  end if;
  return v_row;
end;
$$;

revoke all on function public.get_or_create_connected_practice_opponent(uuid) from public, anon;
grant execute on function public.get_or_create_connected_practice_opponent(uuid) to authenticated;

-- Safely expose the other participant's display identity only for matches
-- the caller already participates in. This avoids broad profile directory access.
create or replace function public.list_practice_match_participants(p_practice_game_ids uuid[])
returns table(
  practice_game_id uuid,
  profile_id uuid,
  side text,
  display_name text,
  player_num text
)
language sql
stable
security definer
set search_path = ''
as $$
  select mp.practice_game_id, mp.profile_id, mp.side,
    coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.username),
    p.player_num
  from public.practice_match_participants mp
  join public.profiles p on p.id = mp.profile_id
  where mp.practice_game_id = any(coalesce(p_practice_game_ids, '{}'::uuid[]))
    and exists (
      select 1 from public.practice_match_participants mine
      where mine.practice_game_id = mp.practice_game_id
        and mine.profile_id = (select auth.uid())
    )
    -- Do not disclose the other participant's identity until history is shared.
    and (
      mp.profile_id = (select auth.uid())
      or mp.history_shared_at is not null
    );
$$;

revoke all on function public.list_practice_match_participants(uuid[]) from public, anon;
grant execute on function public.list_practice_match_participants(uuid[]) to authenticated;

-- DNO progressions also carry the normalized participant pair. The old
-- creator/opponent columns remain as historical snapshots during this
-- compatibility phase, but no longer define who the two people are.
alter table public.practice_dno_progressions
  add column if not exists participant_low_id uuid references public.profiles(id) on delete cascade,
  add column if not exists participant_high_id uuid references public.profiles(id) on delete cascade;

-- Do not impose a new unique constraint on historical active progressions.
-- Existing duplicate/overlapping records must remain intact; the RPC's advisory
-- lock serializes future progression creation.

create or replace function public.sync_dno_progression_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_opponent_profile uuid;
  v_is_connected boolean := false;
begin
  if new.opponent_id is not null then
    select o.linked_profile_id into v_opponent_profile
    from public.practice_opponents o
    where o.id = new.opponent_id and o.created_by = new.created_by;
  end if;

  if v_opponent_profile is null and new.opponent_player_num is not null then
    select p.id into v_opponent_profile
    from public.profiles p
    where p.player_num = new.opponent_player_num and p.id <> new.created_by
      and p.is_active is true
      and (select count(*) from public.profiles p2
           where p2.player_num = new.opponent_player_num and p2.is_active is true) = 1
      and exists (
        select 1 from public.account_connections c
        where c.status = 'connected'
          and new.created_by in (c.profile_low_id, c.profile_high_id)
          and p.id in (c.profile_low_id, c.profile_high_id)
      )
    limit 1;
  end if;

  if v_opponent_profile is not null and not exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and new.created_by in (c.profile_low_id, c.profile_high_id)
      and v_opponent_profile in (c.profile_low_id, c.profile_high_id)
  ) then
    v_opponent_profile := null;
  end if;

  if v_opponent_profile is not null and v_opponent_profile <> new.created_by then
    select exists (
      select 1 from public.account_connections c
      where c.status = 'connected'
        and new.created_by in (c.profile_low_id, c.profile_high_id)
        and v_opponent_profile in (c.profile_low_id, c.profile_high_id)
    ) into v_is_connected;
    new.participant_low_id := least(new.created_by, v_opponent_profile);
    new.participant_high_id := greatest(new.created_by, v_opponent_profile);
    new.history_shared_at := case when v_is_connected then coalesce(new.history_shared_at, now()) else null end;
  elsif new.participant_low_id is null or new.participant_high_id is null then
    new.participant_low_id := null;
    new.participant_high_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists practice_dno_sync_participants on public.practice_dno_progressions;
create trigger practice_dno_sync_participants
before insert or update of created_by, opponent_id, opponent_player_num
on public.practice_dno_progressions
for each row execute function public.sync_dno_progression_participants();

-- Backfill only where the opponent identity is already explicitly linked.
update public.practice_dno_progressions d
set participant_low_id = least(d.created_by, o.linked_profile_id),
    participant_high_id = greatest(d.created_by, o.linked_profile_id)
from public.practice_opponents o
where d.opponent_id = o.id
  and o.created_by = d.created_by
  and o.linked_profile_id is not null
  and o.linked_profile_id <> d.created_by
  and d.participant_low_id is null;

update public.practice_dno_progressions d
set participant_low_id = least(d.created_by, p.id),
    participant_high_id = greatest(d.created_by, p.id)
from public.profiles p
where d.opponent_player_num = p.player_num
  and p.id <> d.created_by
  and exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and d.created_by in (c.profile_low_id, c.profile_high_id)
      and p.id in (c.profile_low_id, c.profile_high_id)
  )
  and d.participant_low_id is null;

-- Writes and deletes continue through the existing owner policy or the
-- participant-validating security-definer RPCs; do not grant broad row writes
-- to the second participant merely because they can see the progression.

create or replace function public.get_active_dno_progression_for_account(p_opponent_id uuid default null)
returns public.practice_dno_progressions
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_other uuid;
  v_result public.practice_dno_progressions%rowtype;
begin
  if v_me is null or p_opponent_id is null then return null; end if;

  select o.linked_profile_id into v_other
  from public.practice_opponents o
  where o.id = p_opponent_id and o.created_by = v_me;

  if v_other is null or v_other = v_me then return null; end if;
  if not exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and v_me in (c.profile_low_id, c.profile_high_id)
      and v_other in (c.profile_low_id, c.profile_high_id)
  ) then return null; end if;

  select d.* into v_result
  from public.practice_dno_progressions d
  where d.status = 'active'
    and d.participant_low_id = least(v_me, v_other)
    and d.participant_high_id = greatest(v_me, v_other)
  order by d.created_at desc
  limit 1;

  return v_result;
end;
$$;

revoke all on function public.get_active_dno_progression_for_account(uuid) from public, anon;
grant execute on function public.get_active_dno_progression_for_account(uuid) to authenticated;

create or replace function public.list_shared_active_dno_progressions()
returns table (
  progression jsonb,
  resume_opponent_player_num text,
  resume_opponent_name text
)
language sql
security definer
set search_path = ''
stable
as $$
  select to_jsonb(d),
    owner_profile.player_num,
    coalesce(
      nullif(trim(concat_ws(' ', owner_profile.first_name, owner_profile.last_name)), ''),
      nullif(owner_profile.username, ''),
      d.opponent_name,
      'Opponent'
    )
  from public.practice_dno_progressions d
  join public.profiles owner_profile
    on owner_profile.id = case
      when d.participant_low_id = (select auth.uid()) then d.participant_high_id
      else d.participant_low_id
    end
  where (select auth.uid()) is not null
    and d.status = 'active'
    and (
      d.participant_low_id = (select auth.uid())
      or d.participant_high_id = (select auth.uid())
    )
    and d.created_by <> (select auth.uid())
    and exists (
      select 1 from public.account_connections c
      where c.status = 'connected'
        and (select auth.uid()) in (c.profile_low_id, c.profile_high_id)
        and owner_profile.id in (c.profile_low_id, c.profile_high_id)
    )
  order by d.created_at desc;
$$;

revoke all on function public.list_shared_active_dno_progressions() from public, anon;
grant execute on function public.list_shared_active_dno_progressions() to authenticated;

-- DNO continuation resolves the same progression from either account,
-- including practice-only accounts with no IBA player number.
create or replace function public.get_or_create_dno_progression(
  p_opponent_player_num text default null,
  p_opponent_id uuid default null,
  p_opponent_name text default null,
  p_starting_amount numeric default null
)
returns public.practice_dno_progressions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_opponent_profile uuid;
  v_low uuid;
  v_high uuid;
  v_lock_key text;
  v_progression public.practice_dno_progressions%rowtype;
begin
  if v_caller is null then raise exception 'Not authenticated'; end if;
  if p_starting_amount is null or p_starting_amount <= 0 then
    raise exception 'A valid DNO starting amount is required';
  end if;

  if p_opponent_id is not null then
    select o.linked_profile_id into v_opponent_profile
    from public.practice_opponents o
    where o.id = p_opponent_id and o.created_by = v_caller;
  end if;

  if v_opponent_profile is null and p_opponent_player_num is not null then
    select p.id into v_opponent_profile
    from public.profiles p
    where p.player_num = p_opponent_player_num
      and p.id <> v_caller and p.is_active is true
      and (select count(*) from public.profiles p2
           where p2.player_num = p_opponent_player_num and p2.is_active is true) = 1
      and exists (
        select 1 from public.account_connections c
        where c.status = 'connected'
          and v_caller in (c.profile_low_id, c.profile_high_id)
          and p.id in (c.profile_low_id, c.profile_high_id)
      )
    limit 1;
  end if;

  if v_opponent_profile is not null and not exists (
    select 1 from public.account_connections c
    where c.status = 'connected'
      and v_caller in (c.profile_low_id, c.profile_high_id)
      and v_opponent_profile in (c.profile_low_id, c.profile_high_id)
  ) then
    v_opponent_profile := null;
  end if;

  if v_opponent_profile is not null and v_opponent_profile <> v_caller then
    v_low := least(v_caller, v_opponent_profile);
    v_high := greatest(v_caller, v_opponent_profile);
    v_lock_key := v_low::text || ':' || v_high::text;
    perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));

    select d.* into v_progression
    from public.practice_dno_progressions d
    where d.status = 'active'
      and d.participant_low_id = v_low
      and d.participant_high_id = v_high
    order by d.created_at desc
    limit 1
    for update;

    if found then return v_progression; end if;
  else
    v_lock_key := v_caller::text || ':' ||
      coalesce(p_opponent_id::text, 'player:' || coalesce(p_opponent_player_num, ''));
    perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));

    select d.* into v_progression
    from public.practice_dno_progressions d
    where d.status = 'active' and d.created_by = v_caller
      and ((p_opponent_id is not null and d.opponent_id = p_opponent_id)
        or (p_opponent_player_num is not null and d.opponent_player_num = p_opponent_player_num))
    order by d.created_at desc limit 1 for update;
    if found then return v_progression; end if;
  end if;

  insert into public.practice_dno_progressions
    (created_by, opponent_player_num, opponent_id, opponent_name,
     participant_low_id, participant_high_id,
     starting_amount, current_earned, status)
  values
    (v_caller, p_opponent_player_num, p_opponent_id, p_opponent_name,
     v_low, v_high,
     p_starting_amount, 0, 'active')
  returning * into v_progression;

  return v_progression;
end;
$$;

revoke all on function public.get_or_create_dno_progression(text, uuid, text, numeric) from public, anon;
grant execute on function public.get_or_create_dno_progression(text, uuid, text, numeric) to authenticated;

create or replace function public.delete_dno_progression(p_progression_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select d.* into v_progression
  from public.practice_dno_progressions d
  where d.id = p_progression_id
    and d.created_by = v_user_id
  for update;

  if not found then
    raise exception 'Double or Nothing progression not found or access denied'
      using errcode = '42501';
  end if;

  delete from public.shot_events s
  where s.context_type = 'practice_game'
    and s.context_id in (
      select g.id from public.practice_games g
      where g.dno_progression_id = p_progression_id
    );

  delete from public.practice_games
  where dno_progression_id = p_progression_id;

  delete from public.practice_dno_progressions
  where id = p_progression_id;
end;
$$;

revoke all on function public.delete_dno_progression(uuid) from public, anon;
grant execute on function public.delete_dno_progression(uuid) to authenticated;

-- DNO ending and match completion authorize through canonical participants,
-- not the creator or an IBA player number.
create or replace function private.end_dno_progression(p_progression_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_progression public.practice_dno_progressions%rowtype;
  v_caller_id uuid := auth.uid();
begin
  if v_caller_id is null then
    raise exception 'DNO progression not found or access denied';
  end if;

  select d.* into v_progression
  from public.practice_dno_progressions d
  where d.id = p_progression_id
    and (
      d.created_by = v_caller_id
      or (
        d.history_shared_at is not null
        and (d.participant_low_id = v_caller_id or d.participant_high_id = v_caller_id)
        and exists (
          select 1 from public.account_connections c
          where c.status = 'connected'
            and v_caller_id in (c.profile_low_id, c.profile_high_id)
            and (case when d.participant_low_id = v_caller_id
              then d.participant_high_id else d.participant_low_id end)
              in (c.profile_low_id, c.profile_high_id)
        )
      )
    )
  for update;

  if not found then
    raise exception 'DNO progression not found or access denied';
  end if;

  if v_progression.status = 'ended' then
    update public.practice_games
    set completed_at = coalesce(completed_at, now()),
        dno_progression_result = coalesce(dno_progression_result, v_progression.final_result)
    where dno_progression_id = v_progression.id;
    return jsonb_build_object('id',v_progression.id,'status',v_progression.status,'final_result',v_progression.final_result);
  end if;

  update public.practice_dno_progressions
  set status='ended', final_result=current_earned, ended_at=now(), updated_at=now()
  where id=v_progression.id;

  update public.practice_games
  set completed_at=coalesce(completed_at,now()),
      dno_progression_result=v_progression.current_earned
  where dno_progression_id=v_progression.id;

  return jsonb_build_object('id',v_progression.id,'status','ended','final_result',v_progression.current_earned);
end;
$function$;

revoke all on function private.end_dno_progression(uuid) from public, anon;
grant execute on function private.end_dno_progression(uuid) to authenticated;

create or replace function public.end_dno_progression(p_progression_id uuid)
returns jsonb
language sql
security invoker
set search_path = pg_catalog, public, private
as $function$
  select private.end_dno_progression(p_progression_id);
$function$;

revoke all on function public.end_dno_progression(uuid) from public, anon;
grant execute on function public.end_dno_progression(uuid) to authenticated;

drop function if exists public.finish_practice_game(uuid);
create or replace function public.finish_practice_game(p_practice_game_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_parent public.practice_games%rowtype;
  v_progression public.practice_dno_progressions%rowtype;
  v_winner text := null;
  v_my_target integer;
  v_opponent_target integer;
  v_actual_amount numeric(12,2) := 0;
  v_my_winnings numeric(12,2) := 0;
  v_opponent_winnings numeric(12,2) := 0;
  v_my_dno numeric(12,2) := 0;
  v_dno_before numeric(12,2) := 0;
  v_dno_after numeric(12,2);
  v_dno_outcome text;
  v_caller_player_num text;
begin
  select p.player_num into v_caller_player_num
  from public.profiles p
  where p.id = (select auth.uid());

  select * into v_parent
  from public.practice_games
  where id = p_practice_game_id
    and exists (
      select 1 from public.practice_match_participants mp
      where mp.practice_game_id = practice_games.id
        and mp.profile_id = (select auth.uid())
        and (practice_games.created_by = (select auth.uid()) or mp.history_shared_at is not null)
    )
  for update;

  if not found then raise exception 'Practice session not found or access denied'; end if;

  if v_parent.completed_at is not null then
    return jsonb_build_object('id', p_practice_game_id, 'completed_at', v_parent.completed_at, 'winner', v_parent.winner);
  end if;

  if v_parent.practice_type = 'opponent' then
    v_my_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.my_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    v_opponent_target := case
      when v_parent.scoring_method = 'race_to_points' then v_parent.opponent_target
      when v_parent.scoring_method = 'best_of_games' then floor(v_parent.target_games / 2.0)::integer + 1
      when v_parent.scoring_method = 'single_game' then 1
      else v_parent.target_games end;
    if v_parent.my_score >= v_my_target then v_winner := 'me';
    elsif v_parent.opponent_score >= v_opponent_target then v_winner := 'opponent';
    end if;
  end if;

  v_winner := coalesce(v_parent.winner, v_winner);

  if v_parent.practice_type = 'opponent' and v_parent.bet_mode = 'double_or_nothing' and v_parent.dno_progression_id is not null then
    select * into v_progression
    from public.practice_dno_progressions
    where id = v_parent.dno_progression_id
      and (
        created_by = (select auth.uid())
        or participant_low_id = (select auth.uid())
        or participant_high_id = (select auth.uid())
      )
    for update;

    if not found then raise exception 'DNO progression not found or access denied'; end if;
    if v_progression.status <> 'active' then raise exception 'This DNO progression has already ended'; end if;

    v_dno_before := coalesce(v_progression.current_earned, 0);

    if v_winner is null then
      update public.practice_dno_progressions
      set status = 'ended', final_result = v_dno_before, ended_at = now(), updated_at = now()
      where id = v_progression.id;
      update public.practice_games
      set completed_at = coalesce(completed_at, now()), winner = null, wager_settled = false,
          my_winnings = 0, opponent_winnings = 0, my_dno_value = v_dno_before, opponent_dno_value = 0,
          dno_wager_amount = case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end,
          dno_earned_before = v_dno_before, dno_earned_after = null,
          dno_match_outcome = 'interrupted', dno_progression_result = v_dno_before
      where id = p_practice_game_id;
      update public.practice_games set dno_progression_result = v_dno_before where dno_progression_id = v_progression.id;
      return jsonb_build_object('id', p_practice_game_id,
        'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
        'winner', null, 'dno_progression_result', v_dno_before);
    end if;

    v_actual_amount := case when v_dno_before > 0 then v_dno_before else v_progression.starting_amount end;

    if v_winner = 'me' then
      v_dno_after := v_actual_amount * 2;
      v_my_winnings := v_dno_after;
      v_my_dno := v_dno_after;
      v_dno_outcome := 'won';
      update public.practice_dno_progressions set current_earned = v_dno_after, updated_at = now() where id = v_progression.id;
    else
      v_dno_after := 0;
      v_my_winnings := 0;
      v_opponent_winnings := 0;
      v_my_dno := 0;
      v_dno_outcome := 'lost';
      update public.practice_dno_progressions
      set current_earned = 0, status = 'ended', final_result = 0, ended_at = now(), updated_at = now()
      where id = v_progression.id;
    end if;

    update public.practice_games
    set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
        my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings,
        my_dno_value = v_my_dno, opponent_dno_value = 0, wager_settled = true,
        dno_wager_amount = v_actual_amount, dno_earned_before = v_dno_before,
        dno_earned_after = v_dno_after, dno_match_outcome = v_dno_outcome,
        dno_progression_result = case when v_dno_outcome = 'lost' then 0 else null end
    where id = p_practice_game_id;

    if v_dno_outcome = 'lost' then
      update public.practice_games set dno_progression_result = 0 where dno_progression_id = v_progression.id;
    end if;

    return jsonb_build_object('id', p_practice_game_id,
      'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
      'winner', (select winner from public.practice_games where id = p_practice_game_id),
      'dno_progression_result', case when v_dno_outcome = 'lost' then 0 else v_dno_after end);
  end if;

  if v_winner is not null and v_parent.practice_type = 'opponent' then
    if v_parent.bet_mode is null or v_parent.bet_amount is null or v_parent.bet_amount <= 0 then raise exception 'A valid match wager is required before completion'; end if;
    if v_parent.scoring_method = 'single_game' and v_parent.bet_mode <> 'single' then raise exception 'Single Game supports Single Wager only'; end if;
    v_actual_amount := v_parent.bet_amount;
    if v_winner = 'me' then v_my_winnings := v_actual_amount; else v_opponent_winnings := v_actual_amount; end if;
  else
    v_my_winnings := coalesce(v_parent.my_winnings, 0);
    v_opponent_winnings := coalesce(v_parent.opponent_winnings, 0);
  end if;

  update public.practice_games
  set completed_at = coalesce(completed_at, now()), winner = coalesce(winner, v_winner),
      my_winnings = v_my_winnings, opponent_winnings = v_opponent_winnings, wager_settled = (v_winner is not null)
  where id = p_practice_game_id;

  return jsonb_build_object('id', p_practice_game_id,
    'completed_at', (select completed_at from public.practice_games where id = p_practice_game_id),
    'winner', (select winner from public.practice_games where id = p_practice_game_id));
end;
$function$;

revoke all on function public.finish_practice_game(uuid) from public, anon;
grant execute on function public.finish_practice_game(uuid) to authenticated;

-- Track-a-Rack shared-match creation validates the participant ledger.
create or replace function public.get_or_create_shared_practice_track_rack(
  p_context_id uuid,
  p_set_num integer,
  p_rack_number integer,
  p_game_type text
)
returns public.track_a_rack_racks
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_game public.practice_games%rowtype;
  v_rack public.track_a_rack_racks%rowtype;
  v_preferences public.track_a_rack_preferences%rowtype;
begin
  if v_caller is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  select * into v_game
  from public.practice_games pg
  where pg.id = p_context_id
    and pg.practice_type = 'opponent'
    and exists (
      select 1 from public.practice_match_participants mp
      where mp.practice_game_id = pg.id
        and mp.profile_id = v_caller
        and (pg.created_by = v_caller or mp.history_shared_at is not null)
    );

  if not found then
    raise exception 'NOT_A_SHARED_PRACTICE_PARTICIPANT' using errcode = '42501';
  end if;

  if p_rack_number < 1 or p_game_type not in ('8ball', '9ball', '10ball') then
    raise exception 'INVALID_TRACK_A_RACK_INPUT' using errcode = '22023';
  end if;

  -- Serialize first-open races for this exact match/set/rack.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_context_id::text || ':' || coalesce(p_set_num::text, 'null') || ':' || p_rack_number::text,
      0
    )
  );

  select * into v_rack
  from public.track_a_rack_racks r
  where r.context_type = 'practice_game'
    and r.context_id = p_context_id
    and r.set_num is not distinct from p_set_num
    and r.rack_number = p_rack_number
  order by (r.owner_profile_id = v_game.created_by) desc, r.created_at
  limit 1
  for update;

  if found then
    return v_rack;
  end if;

  select * into v_preferences
  from public.track_a_rack_preferences pref
  where pref.profile_id = v_game.created_by;

  insert into public.track_a_rack_racks (
    context_type, context_id, set_num, rack_number, game_type,
    owner_profile_id, team_id, opponent_tracking_enabled,
    tracking_profile, settings_snapshot, ball_identification_enabled
  ) values (
    'practice_game', p_context_id, p_set_num, p_rack_number, p_game_type,
    v_game.created_by, null, true,
    coalesce(v_preferences.tracking_profile, 'standard'),
    coalesce(v_preferences.settings, '{}'::jsonb),
    coalesce(v_preferences.ball_identification_enabled, false)
  )
  returning * into v_rack;

  return v_rack;
end;
$function$;



-- Final consent-aware policies for normalized results and shot details.
-- A participant identity row alone never grants visibility or write access.
create policy practice_game_results_select_shared
  on public.practice_game_results for select to authenticated
  using (exists (
    select 1
    from public.practice_match_participants mp
    where mp.practice_game_id = practice_game_results.practice_game_id
      and mp.profile_id = (select auth.uid())
      and mp.history_shared_at is not null
  ));

drop policy if exists "read shared practice game results" on public.practice_game_results;
drop policy if exists "read linked practice game results" on public.practice_game_results;

create or replace function public.can_write_practice_shot_event(
  p_context_id uuid,
  p_player_num text,
  p_profile_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.practice_games pg
    join public.practice_match_participants mine
      on mine.practice_game_id = pg.id
     and mine.profile_id = (select auth.uid())
    where pg.id = p_context_id
      and (pg.created_by = (select auth.uid()) or mine.history_shared_at is not null)
      and (
        (p_player_num is not null and p_player_num in (
          (select creator.player_num from public.profiles creator where creator.id = pg.created_by),
          pg.opponent_player_num
        ))
        or
        (p_profile_id is not null and p_profile_id in (
          select mp.profile_id from public.practice_match_participants mp
          where mp.practice_game_id = pg.id
        ))
      )
  );
$$;

revoke all on function public.can_write_practice_shot_event(uuid, text, uuid) from public, anon;
grant execute on function public.can_write_practice_shot_event(uuid, text, uuid) to authenticated;

drop policy if exists "read linked practice shot events" on public.shot_events;
drop policy if exists "read shared Practice Track a Rack events" on public.shot_events;
create policy "read shared Practice Track a Rack events"
  on public.shot_events for select to authenticated
  using (
    context_type = 'practice_game'
    and public.can_write_practice_shot_event(context_id, player_num, profile_id)
  );


-- Track-a-Rack permissions follow the same explicit history-sharing marker.
-- The rack remains creator-owned; the connected participant can collaborate
-- only on the exact Practice match whose history was shared.
drop policy if exists "update Track a Rack racks" on public.track_a_rack_racks;
create policy "update Track a Rack racks" on public.track_a_rack_racks
for update to authenticated
using (
  owner_profile_id = (select auth.uid())
  or (
    context_type = 'practice_game'
    and owner_profile_id = (select created_by from public.practice_games where id = context_id)
    and exists (
      select 1 from public.practice_match_participants mp
      where mp.practice_game_id = context_id
        and mp.profile_id = (select auth.uid())
        and mp.history_shared_at is not null
    )
  )
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
)
with check (
  owner_profile_id = (select auth.uid())
  or (
    context_type = 'practice_game'
    and owner_profile_id = (select created_by from public.practice_games where id = context_id)
    and exists (
      select 1 from public.practice_match_participants mp
      where mp.practice_game_id = context_id
        and mp.profile_id = (select auth.uid())
        and mp.history_shared_at is not null
    )
  )
  or (context_type <> 'live_match' and public.current_role_name() = 'manager')
);

drop policy if exists "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls;
create policy "manage Track a Rack pocketed balls" on public.track_a_rack_pocketed_balls
for all to authenticated
using (
  exists (
    select 1 from public.track_a_rack_racks r
    where r.id = rack_id and (
      r.owner_profile_id = (select auth.uid())
      or (
        r.context_type = 'practice_game'
        and exists (
          select 1 from public.practice_match_participants mp
          where mp.practice_game_id = r.context_id
            and mp.profile_id = (select auth.uid())
            and mp.history_shared_at is not null
        )
      )
    )
  )
)
with check (
  exists (
    select 1 from public.track_a_rack_racks r
    where r.id = rack_id and (
      r.owner_profile_id = (select auth.uid())
      or (
        r.context_type = 'practice_game'
        and exists (
          select 1 from public.practice_match_participants mp
          where mp.practice_game_id = r.context_id
            and mp.profile_id = (select auth.uid())
            and mp.history_shared_at is not null
        )
      )
    )
  )
);

-- Remove all legacy linked-profile read policies. They predate the explicit
-- history_shared_at consent marker and would otherwise bypass the new policy.
drop policy if exists "read linked practice opponents" on public.practice_opponents;
drop policy if exists "read linked practice games" on public.practice_games;
drop policy if exists "read shared practice games" on public.practice_games;
drop policy if exists "read linked practice game results" on public.practice_game_results;
drop policy if exists "read shared practice game results" on public.practice_game_results;
drop policy if exists "read linked practice shot events" on public.shot_events;
drop policy if exists "read shared Practice Track a Rack events" on public.shot_events;

-- Participant records are the source of truth for match visibility and
-- existing-match write access. The creator check is retained only for INSERT:
-- a newly inserted session is immediately assigned its creator-side participant
-- by the participant-sync trigger. Creator metadata does not authorize later
-- edits or deletion.
drop policy if exists "manage own practice games" on public.practice_games;
drop policy if exists practice_games_insert_creator_compat on public.practice_games;
drop policy if exists practice_games_update_creator_compat on public.practice_games;
drop policy if exists practice_games_delete_creator_compat on public.practice_games;

create policy practice_games_insert_creator
  on public.practice_games for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy practice_games_update_participant
  on public.practice_games for update to authenticated
  using (exists (
    select 1 from public.practice_match_participants p
    where p.practice_game_id = practice_games.id
      and p.profile_id = (select auth.uid())
      and (practice_games.created_by = (select auth.uid()) or p.history_shared_at is not null)
  ))
  with check (exists (
    select 1 from public.practice_match_participants p
    where p.practice_game_id = practice_games.id
      and p.profile_id = (select auth.uid())
      and (practice_games.created_by = (select auth.uid()) or p.history_shared_at is not null)
  ));
create policy practice_games_delete_creator
  on public.practice_games for delete to authenticated
  using (created_by = (select auth.uid()));

drop policy if exists "read linked practice games" on public.practice_games;
drop policy if exists "read shared practice games" on public.practice_games;
drop policy if exists practice_games_select_participant on public.practice_games;
create policy practice_games_select_participant
  on public.practice_games for select to authenticated
  using (exists (
    select 1 from public.practice_match_participants p
    where p.practice_game_id = practice_games.id
      and p.profile_id = (select auth.uid())
      and (practice_games.created_by = (select auth.uid()) or p.history_shared_at is not null)
  ));

-- Creator-write compatibility is temporary; scoring, editing, wager, and delete
-- RPCs must be migrated before the legacy write policy and columns are removed.



-- Retire the legacy, split Practice identity-link workflow. Account Code
-- connections are now the only way to attach two app profiles and authorize
-- sharing. These triggers would otherwise block the unified history RPC or
-- silently share history as a side effect of an IBA player-number claim.
drop trigger if exists validate_practice_opponent_link_names on public.practice_opponents;
drop function if exists public.validate_practice_opponent_link_names();

drop trigger if exists protect_practice_game_shared_participant on public.practice_games;
drop function if exists public.protect_practice_game_shared_participant();

drop trigger if exists share_practice_history_after_player_link on public.profiles;
drop function if exists public.share_practice_history_after_player_link();

drop trigger if exists set_practice_game_shared_participant on public.practice_games;
drop function if exists public.set_practice_game_shared_participant();

drop function if exists public.request_practice_opponent_link(uuid, uuid);
drop function if exists public.list_practice_opponent_link_requests();
drop function if exists public.list_practice_opponent_link_requests_with_names();
drop function if exists public.respond_practice_opponent_link(uuid, boolean);
drop function if exists public.cancel_practice_opponent_link_request(uuid);
drop function if exists public.create_practice_opponent_claim_code(uuid);
drop function if exists public.redeem_practice_opponent_claim_code(text);
drop function if exists public.search_profiles_for_practice_link(text);

drop table if exists public.practice_opponent_claim_codes cascade;
drop table if exists public.practice_opponent_link_requests cascade;

-- Account Code connects app accounts only. It never claims or changes an IBA player identity.
-- IBA player verification remains on the existing captain-issued invite-code path.
create or replace function public.submit_account_connection(
  p_account_code text,
  p_has_existing_history boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_connection record;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if nullif(trim(p_account_code), '') is null then
    raise exception 'ACCOUNT_CODE_REQUIRED';
  end if;

  select * into v_connection
  from public.request_account_connection(
    p_account_code,
    coalesce(p_has_existing_history, false)
  );

  return jsonb_build_object(
    'connection_id', v_connection.connection_id,
    'connection_status', v_connection.connection_status,
    'history_match_count', v_connection.match_count
  );
end;
$$;

revoke all on function public.submit_account_connection(text, boolean) from public, anon;
grant execute on function public.submit_account_connection(text, boolean) to authenticated;
