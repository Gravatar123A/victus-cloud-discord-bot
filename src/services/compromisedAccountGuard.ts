import { PermissionFlagsBits, type Message } from 'discord.js';
import { supabase } from './supabase.js';
import { logger } from '../utils/logger.js';

interface GuardSettings {
    channelId: string | null;
}

const SETTINGS_KEY = '_compromised_account_guard';
const LOOKBACK_SECONDS = 24 * 60 * 60;

/**
 * A deliberately narrow, administrator-configured quarantine channel.
 * A message in that channel triggers a Discord softban (ban + immediate unban),
 * using Discord's native 24-hour message-deletion window.
 */
export class CompromisedAccountGuard {
    private cache = new Map<string, GuardSettings>();

    async get(guildId: string): Promise<GuardSettings> {
        const cached = this.cache.get(guildId);
        if (cached) return { ...cached };
        try {
            const row = await supabase.getCustomEmbed(guildId, SETTINGS_KEY);
            const parsed = row?.description ? JSON.parse(row.description) : {};
            const settings = { channelId: typeof parsed.channelId === 'string' ? parsed.channelId : null };
            this.cache.set(guildId, settings);
            return { ...settings };
        } catch (error) {
            logger.error(`[CompromisedGuard] Could not load settings for guild ${guildId}:`, error);
            return { channelId: null };
        }
    }

    async setChannel(guildId: string, channelId: string | null): Promise<void> {
        const settings = { channelId };
        await supabase.saveCustomEmbed(guildId, SETTINGS_KEY, { description: JSON.stringify(settings) });
        this.cache.set(guildId, settings);
    }

    async inspect(message: Message): Promise<boolean> {
        if (!message.inGuild() || message.author.bot || message.webhookId) return false;
        const settings = await this.get(message.guildId);
        if (!settings.channelId || message.channelId !== settings.channelId) return false;

        // Do not allow this trigger channel to be used to punish the server owner,
        // administrators, or the bot itself. These cases need human review.
        const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
        if (!member || message.author.id === message.guild.ownerId ||
            member.permissions.has(PermissionFlagsBits.Administrator) ||
            message.author.id === message.client.user?.id) {
            await message.delete().catch(() => undefined);
            logger.warn(`[CompromisedGuard] Ignored protected account ${message.author.id} in trigger channel ${message.channelId}`);
            return true;
        }

        const me = message.guild.members.me;
        if (!me?.permissions.has(PermissionFlagsBits.BanMembers)) {
            logger.error(`[CompromisedGuard] Missing Ban Members permission in guild ${message.guildId}`);
            return false;
        }

        try {
            // Discord performs the 24-hour message purge as part of the ban.
            await message.guild.members.ban(message.author.id, {
                deleteMessageSeconds: LOOKBACK_SECONDS,
                reason: 'Automated compromised-account quarantine: message posted in the configured alert channel.',
            });
            // A softban is a ban immediately followed by an unban.
            await message.guild.members.unban(message.author.id, 'Softban completed; 24-hour message cleanup retained.');
            logger.warn(`[CompromisedGuard] Softbanned ${message.author.tag} (${message.author.id}) in guild ${message.guildId}; requested 24h message deletion.`);
        } catch (error) {
            logger.error(`[CompromisedGuard] Softban failed for ${message.author.id} in guild ${message.guildId}:`, error);
            // Remove the triggering post even if the moderation action fails.
            await message.delete().catch(() => undefined);
        }
        return true;
    }
}

export const compromisedAccountGuard = new CompromisedAccountGuard();
