-- ============================================================================
-- Repair discord_invite_credits after a schema drift
--
-- The live table had lost the UNIQUE(invitee_discord_id) constraint, the id
-- default and several NOT NULL/default clauses. The bot's createInviteCredit()
-- does an upsert with ON CONFLICT (invitee_discord_id), so every new join failed
-- with "there is no unique or exclusion constraint matching the ON CONFLICT
-- specification" and no invite credit was ever recorded.
--
-- This migration is idempotent and safe to re-run.
-- ============================================================================

-- Remove any duplicate invitee rows before adding the uniqueness guarantee.
-- Keep the earliest row per invitee (the original attribution).
delete from public.discord_invite_credits c
using public.discord_invite_credits keep
where c.invitee_discord_id = keep.invitee_discord_id
  and (c.created_at, c.id) > (keep.created_at, keep.id);

alter table public.discord_invite_credits
    alter column id set default gen_random_uuid(),
    alter column guild_id set not null,
    alter column invitee_discord_id set not null,
    alter column coins set default 20,
    alter column coins set not null,
    alter column status set default 'pending',
    alter column status set not null,
    alter column joined_at set default now(),
    alter column joined_at set not null,
    alter column qualify_at set not null,
    alter column created_at set default now(),
    alter column created_at set not null,
    alter column updated_at set default now(),
    alter column updated_at set not null;

do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'discord_invite_credits_invitee_unique') then
        alter table public.discord_invite_credits
            add constraint discord_invite_credits_invitee_unique unique (invitee_discord_id);
    end if;

    if not exists (select 1 from pg_constraint where conname = 'discord_invite_credits_status_check') then
        alter table public.discord_invite_credits
            add constraint discord_invite_credits_status_check
            check (status in ('pending', 'confirmed', 'voided', 'clawed_back', 'unattributed'));
    end if;
end $$;

create index if not exists discord_invite_credits_due_idx
    on public.discord_invite_credits (status, qualify_at);

create index if not exists discord_invite_credits_inviter_idx
    on public.discord_invite_credits (inviter_discord_id, joined_at);
