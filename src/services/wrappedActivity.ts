import { ChannelType, PermissionFlagsBits, type Message, type VoiceState } from 'discord.js';
import { supabase } from './supabase.js';
import { logger } from '../utils/logger.js';

export const wrappedLive = process.env.VICTUS_WRAPPED_ENABLED === 'true';
const readIds = (value?: string) => new Set(value?.split(',').map(id => id.trim()).filter(id => /^\d{15,22}$/.test(id)) ?? []);
const guilds = readIds(process.env.VICTUS_WRAPPED_DISCORD_GUILDS);
const textChannels = readIds(process.env.VICTUS_WRAPPED_DISCORD_TEXT_CHANNELS);
const voiceChannels = readIds(process.env.VICTUS_WRAPPED_DISCORD_VOICE_CHANNELS);
const limit = 12000;
const seasonEnd = Date.parse('2027-01-01T00:00:00+04:00');

type Activity = {
    event_key: string;
    discord_id: string;
    guild_id: string;
    channel_id?: string;
    channel_name?: string;
    kind: 'message' | 'voice';
    happened_at: string;
};

const pending = new Map<string, Activity>();
let flushing = false;
let lastWarning = 0;
let lastPrune = 0;

function queue(event: Activity) {
    if (Date.parse(event.happened_at) >= seasonEnd) return;
    if (!pending.has(event.event_key) && pending.size >= limit) {
        if (Date.now() - lastWarning > 60_000) {
            lastWarning = Date.now();
            logger.warn('Wrapped activity buffer is full. Activity coverage may be partial.');
        }
        return;
    }
    pending.set(event.event_key, event);
}

export function recordWrappedMessage(message: Message<true>) {
    if (!wrappedLive || !guilds.has(message.guildId) || !textChannels.has(message.channelId)
        || message.author.bot || message.webhookId || message.system || message.channel.type !== ChannelType.GuildText) return;
    if (!message.channel.permissionsFor(message.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) return;
    queue({
        event_key: 'm:' + message.id, discord_id: message.author.id, guild_id: message.guildId,
        channel_id: message.channelId, channel_name: message.channel.name,
        kind: 'message', happened_at: new Date(message.createdTimestamp).toISOString(),
    });
}

export function recordWrappedVoice(state: VoiceState) {
    const { guild, channel, member } = state;
    if (!wrappedLive || !channel || !member || member.user.bot || !guilds.has(guild.id)
        || !voiceChannels.has(channel.id) || channel.type !== ChannelType.GuildVoice || guild.afkChannelId === channel.id
        || !channel.permissionsFor(guild.roles.everyone)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) return;
    const minute = Math.floor(Date.now() / 60000);
    queue({
        event_key: `v:${guild.id}:${member.id}:${minute}`,
        discord_id: member.id, guild_id: guild.id,
        kind: 'voice', happened_at: new Date(minute * 60000).toISOString(),
    });
}

async function flush() {
    if (flushing || !supabase.isAvailable()) return;
    flushing = true;
    try {
        for (let i = 0; i < 6 && pending.size > 0; i++) {
            const batch = [...pending.values()].slice(0, 200);
            const { error } = await supabase.client.rpc('wrapped_record_discord', { p_events: batch });
            if (error) throw error;
            for (const event of batch) pending.delete(event.event_key);
        }
        if (Date.now() - lastPrune > 3600_000) {
            const { error } = await supabase.client.rpc('wrapped_prune_transient');
            if (!error) lastPrune = Date.now();
        }
    } catch {
        if (Date.now() - lastWarning > 60_000) {
            lastWarning = Date.now();
            logger.warn('Wrapped activity sync is delayed. The next batch will retry.');
        }
    } finally {
        flushing = false;
    }
}

if (wrappedLive && guilds.size) {
    const timer = setInterval(() => { void flush(); }, 5000);
    timer.unref();
}
