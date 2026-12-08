-- ============================================================================
-- discord_reputation — the Victus Cloud "rep" system
--
-- Members earn reputation for helping others (detected from gratitude replies),
-- for sustained conversation, or explicitly via /rep. Every accepted rep pays
-- COINS (canonical Paymenter rail) + XP to the receiver's linked account.
--
-- This file is additive and idempotent: it is safe to run on a live database.
-- Apply with:  psql "$SUPABASE_DB_URL" -f sql/20261208_discord_reputation.sql
-- ============================================================================

-- ── Reputation ledger ───────────────────────────────────────────────────────
-- One row per accepted rep, for audit + idempotency. The UNIQUE index makes a
-- duplicate award (retry / double-click) a no-op via ON CONFLICT.
create table if not exists public.discord_reputations (
    id                  uuid primary key default gen_random_uuid(),
    guild_id            text,
    channel_id          text,
    giver_discord_id    text,
    receiver_discord_id text not null,
    receiver_user_id    uuid,
    source              text not null check (source in ('help','conversation','command')),
    reason              text,
    message_id          text,
    coins               integer not null default 0,
    xp                  integer not null default 0,
    created_at          timestamptz not null default now()
);

-- Idempotency: a given (source, giver, receiver, message) can only pay once.
-- coalesce() so NULL message_id still participates in the uniqueness.
create unique index if not exists discord_reputations_dedupe_idx
    on public.discord_reputations (source, giver_discord_id, receiver_discord_id, coalesce(message_id, ''));

-- Rate cap: "how many reps has this giver handed out in the last 24h?"
create index if not exists discord_reputations_giver_idx
    on public.discord_reputations (giver_discord_id, created_at);

-- Receiver lookups (leaderboard / counts for unlinked users).
create index if not exists discord_reputations_receiver_idx
    on public.discord_reputations (receiver_discord_id, created_at);

-- ── profiles.rep counter (linked users) ─────────────────────────────────────
alter table public.profiles add column if not exists rep integer not null default 0;

create index if not exists profiles_rep_idx on public.profiles (rep desc);

-- ── Atomic increment RPC (service-role only) ────────────────────────────────
create or replace function public.increment_rep(p_user_id uuid, p_amount integer default 1)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    new_value integer;
begin
    update public.profiles
       set rep = greatest(0, coalesce(rep, 0) + coalesce(p_amount, 1)),
           updated_at = now()
     where id = p_user_id
    returning rep into new_value;
    return coalesce(new_value, 0);
end;
$$;

revoke all on function public.increment_rep(uuid, integer) from public, anon, authenticated;

-- ── Row Level Security: service-role only ───────────────────────────────────
-- The bot connects with the service key (bypasses RLS); enabling RLS with only
-- a service_role policy means anon/authenticated clients get zero access.
alter table public.discord_reputations enable row level security;

drop policy if exists discord_reputations_service_role on public.discord_reputations;
create policy discord_reputations_service_role
    on public.discord_reputations
    for all
    to service_role
    using (true)
    with check (true);
