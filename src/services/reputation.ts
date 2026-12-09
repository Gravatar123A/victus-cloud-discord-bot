// Reputation ("rep") service.
//
// Members earn reputation for helping one another. Two things are detected
// automatically on every eligible guild message:
//   1. Help — when someone replies to another member's message with a
//      thank-you / gratitude, the author of the message being replied to earns
//      +1 rep (only when the reply actually reads as gratitude).
//   2. Sustained conversation — a member who stays active in a channel (many
//      messages across a rolling window) earns +1 rep every so often.
//
// `/rep @user` also lets members hand out a rep explicitly.
//
// Every accepted rep pays the receiver: +COINS (canonical Paymenter rail) and
// +XP for the leveling system — but only when the receiver has linked their
// Victus Cloud account. Reps are always recorded so the leaderboard stays
// accurate; linking simply unlocks the wallet/XP rewards.

import type { Message } from 'discord.js';
import { config } from '../config.js';
import { supabase } from './supabase.js';
import { logger } from '../utils/logger.js';
import {
    containsGratitude,
    conversationWorthRep,
    pruneTimestamps,
    type ConversationState,
} from '../utils/reputationText.js';

export type RepSource = 'help' | 'conversation' | 'command';

export interface RepAwardResult {
    awarded: boolean;
    reason?:
        | 'ok'
        | 'disabled'
        | 'self'
        | 'cooldown'
        | 'daily_limit'
        | 'giver_not_linked'
        | 'duplicate'
        | 'storage'
        | 'invalid';
    /** New rep total for the receiver (linked accounts only). */
    total?: number;
    receiverLinked?: boolean;
}

interface AwardParams {
    giver: string;
    receiver: string;
    source: RepSource;
    guildId?: string | null;
    channelId?: string | null;
    messageId?: string | null;
    reason?: string | null;
}

interface ClientLike {
    from: (table: string) => any;
}

class ReputationService {
    // `${giverDiscordId}:${receiverDiscordId}` -> last award timestamp (in-memory
    // fast path; the DB ledger is the durable guard).
    private lastGiverTarget = new Map<string, number>();
    // `${guildId}:${channelId}:${authorId}` -> rolling conversation state.
    private conversations = new Map<string, ConversationState>();

    private get client(): ClientLike | null {
        return ((supabase as any).client as ClientLike) ?? null;
    }

    get enabled(): boolean {
        return config.reputation.enabled && supabase.isAvailable();
    }

    private announceText(receiverId: string, total: number | null | undefined, reason?: string | null): string {
        const reasonText = reason ? ` · ${reason}` : '';
        const totalText = total != null ? ` · Total: **${total} Rep**` : '';
        return `🔺 Gave **+1 Rep** to <@${receiverId}>${reasonText}${totalText}`;
    }

    /**
     * Core, idempotent rep award. Records the event and — for linked receivers —
     * delivers the COINS + XP rewards. Safe to call from any handler.
     */
    async deliverRep(params: AwardParams): Promise<RepAwardResult> {
        if (!this.enabled) return { awarded: false, reason: 'disabled' };
        const client = this.client;
        if (!client) return { awarded: false, reason: 'storage' };

        const { giver, receiver, source } = params;
        if (!receiver || !giver) return { awarded: false, reason: 'invalid' };
        // Self-rep is only legitimate for the conversation source (the member
        // earned it by staying active, not by giving it to themselves).
        if (source !== 'conversation' && giver === receiver) return { awarded: false, reason: 'self' };

        const now = Date.now();
        const cooldownMs = Math.max(0, config.reputation.sameTargetCooldownHours) * 3_600_000;

        if (source !== 'conversation' && cooldownMs > 0) {
            const last = this.lastGiverTarget.get(`${giver}:${receiver}`) || 0;
            if (now - last < cooldownMs) return { awarded: false, reason: 'cooldown' };
        }

        // Daily giver cap (durable count from the ledger).
        const dailyLimit = Math.max(0, config.reputation.giverDailyLimit);
        if (source !== 'conversation' && dailyLimit > 0) {
            try {
                const { count } = await client
                    .from('discord_reputations')
                    .select('id', { count: 'exact', head: true })
                    .eq('giver_discord_id', giver)
                    .gte('created_at', new Date(now - 86_400_000).toISOString());
                if ((count ?? 0) >= dailyLimit) return { awarded: false, reason: 'daily_limit' };
            } catch {
                // If the count check fails, fail open (cooldown still protects).
            }
        }

        // Anti-abuse: the giver must be linked (skipped for conversation reps).
        if (config.reputation.requireLinkedGiver && source !== 'conversation') {
            const linkedGiver = await supabase.getLinkedAccount(giver).catch(() => null);
            if (!linkedGiver?.user_id) return { awarded: false, reason: 'giver_not_linked' };
        }

        // Resolve the receiver's linked Victus account (rewards need it).
        const linked = await supabase.getLinkedAccount(receiver).catch(() => null);
        const receiverUserId: string | null = linked?.user_id ?? null;

        const coins = receiverUserId ? Math.max(0, config.reputation.coinsPerRep) : 0;
        const xp = receiverUserId ? Math.max(0, config.reputation.xpPerRep) : 0;
        const messageKey = params.messageId || `${now}`;

        const { error: insertError } = await client.from('discord_reputations').insert({
            guild_id: params.guildId ?? null,
            channel_id: params.channelId ?? null,
            giver_discord_id: giver,
            receiver_discord_id: receiver,
            receiver_user_id: receiverUserId,
            source,
            reason: params.reason ?? null,
            message_id: params.messageId ?? null,
            coins,
            xp,
        });

        if (insertError) {
            if (insertError.code === '23505') return { awarded: false, reason: 'duplicate' };
            logger.warn(`reputation ledger insert failed (${source}) for ${receiver}: ${insertError.message}`);
            return { awarded: false, reason: 'storage' };
        }

        if (source !== 'conversation' && cooldownMs > 0) {
            this.lastGiverTarget.set(`${giver}:${receiver}`, now);
        }

        if (!receiverUserId) {
            // Unlinked member: still report their running total from the ledger so
            // the confirmation can show the number.
            let total: number | undefined;
            try {
                const { count } = await client
                    .from('discord_reputations')
                    .select('id', { count: 'exact', head: true })
                    .eq('receiver_discord_id', receiver);
                total = count ?? undefined;
            } catch {
                // total is cosmetic; ignore failures
            }
            logger.info(`Rep recorded for unlinked member ${receiver} (${source}); rewards unlock on /link`);
            return { awarded: true, reason: 'ok', receiverLinked: false, total };
        }

        const reference = `rep:${source}:${giver}:${receiver}:${messageKey}`;

        let total: number | undefined;
        try {
            total = await supabase.incrementRep(receiverUserId, 1);
        } catch (error) {
            logger.warn(`incrementRep failed for ${receiverUserId}: ${(error as Error).message}`);
        }

        if (coins > 0) {
            await supabase
                .grantRepCoins(receiverUserId, coins, reference, `${source} reputation reward (${coins} COINS)`)
                .catch((error) => logger.warn(`grantRepCoins failed for ${receiverUserId}: ${(error as Error).message}`));
        }

        if (xp > 0) {
            await supabase
                .grantXp(receiverUserId, xp, 'discord_rep', {
                    source,
                    giver_discord_id: giver,
                    receiver_discord_id: receiver,
                    message_id: params.messageId ?? null,
                })
                .catch((error) => logger.warn(`grantXp(rep) failed for ${receiverUserId}: ${(error as Error).message}`));
        }

        logger.info(`Rep awarded to ${receiver} (${source}, giver ${giver}) → +${coins} COINS, +${xp} XP`);
        return { awarded: true, reason: 'ok', total, receiverLinked: true };
    }

    /** Explicit /rep path. */
    async awardViaCommand(
        giver: string,
        receiver: string,
        guildId?: string | null,
        channelId?: string | null,
        reason?: string | null,
    ): Promise<RepAwardResult> {
        return this.deliverRep({ giver, receiver, source: 'command', guildId, channelId, messageId: null, reason: reason ?? 'helped a member' });
    }

    /** MessageCreate hook: gratitude replies + sustained conversation. */
    async handleMessage(message: Message): Promise<void> {
        if (!this.enabled) return;
        if (!message.inGuild() || message.author.bot || message.system) return;

        const content = (message.content || '').trim();
        const guildId = message.guildId!;
        const channelId = message.channelId;
        const authorId = message.author.id;

        // 1) Gratitude reply → rep the person who was replied to.
        const refId = message.reference?.messageId;
        if (
            refId &&
            content.length >= Math.max(1, config.reputation.minReplyLength) &&
            containsGratitude(content) &&
            'messages' in message.channel
        ) {
            const referenced = await message.channel.messages
                .fetch(refId)
                .catch(() => null);
            if (referenced && !referenced.author.bot && referenced.author.id !== authorId) {
                const result = await this.deliverRep({
                    giver: authorId,
                    receiver: referenced.author.id,
                    source: 'help',
                    guildId,
                    channelId,
                    messageId: message.id,
                    reason: 'helped in chat',
                });
                if (result.awarded) {
                    await this.announce(message.channel, referenced.author.id, result.total, 'helped in chat');
                }
                return; // a thank-you reply is not also a conversation rep
            }
        }

        // 2) Sustained conversation → rep the active member.
        const conv = config.reputation.conversation;
        if (!conv.enabled) return;
        const windowMs = Math.max(1, conv.windowMinutes) * 60_000;
        const key = `${guildId}:${channelId}:${authorId}`;
        const state = this.conversations.get(key) || { timestamps: [], lastAwardAt: 0 };
        const now = Date.now();
        state.timestamps = pruneTimestamps([...state.timestamps, now], now, windowMs);
        this.conversations.set(key, state);

        if (
            conversationWorthRep(state, now, {
                messages: conv.messages,
                windowMs,
                cooldownMs: Math.max(0, conv.cooldownMinutes) * 60_000,
            })
        ) {
            const result = await this.deliverRep({
                giver: authorId,
                receiver: authorId,
                source: 'conversation',
                guildId,
                channelId,
                messageId: message.id,
                reason: 'stayed active in chat',
            });
            if (result.awarded) {
                state.lastAwardAt = now;
                // Keep the pruned list (drop the burst that earned the rep) so the
                // next award requires a fresh burst of activity.
                state.timestamps = [];
                await this.announce(message.channel, authorId, result.total, 'for staying active in chat');
            }
        }
    }

    private async announce(
        channel: Message['channel'],
        receiverId: string,
        total: number | undefined,
        reason: string,
    ): Promise<void> {
        if (!config.reputation.announce) return;
        if (!channel || !('send' in channel)) return;
        try {
            await (channel as { send: (payload: unknown) => Promise<unknown> }).send({
                content: this.announceText(receiverId, total, reason),
                allowedMentions: { parse: [], users: [receiverId] },
            });
        } catch (error) {
            logger.debug(`rep announce failed: ${(error as Error).message}`);
        }
    }

    /** Reputation + rank for a Discord member (linked or not). */
    async getReputation(discordId: string): Promise<{ rep: number; rank: number | null; linked: boolean }> {
        const linked = await supabase.getLinkedAccount(discordId).catch(() => null);
        if (linked?.user_id) {
            const profile = await supabase.getUserProfile(linked.user_id).catch(() => null);
            const rep = Number((profile as any)?.rep ?? 0);
            const rank = rep > 0 ? await supabase.getRepRank(rep).catch(() => null) : null;
            return { rep, rank, linked: true };
        }
        const client = this.client;
        if (!client) return { rep: 0, rank: null, linked: false };
        try {
            const { count } = await client
                .from('discord_reputations')
                .select('id', { count: 'exact', head: true })
                .eq('receiver_discord_id', discordId);
            return { rep: count ?? 0, rank: null, linked: false };
        } catch {
            return { rep: 0, rank: null, linked: false };
        }
    }
}

export const reputationService = new ReputationService();
