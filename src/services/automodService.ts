import {
    Guild,
    GuildMember,
    Message,
    PermissionFlagsBits,
    TextChannel,
} from 'discord.js';
import {
    automodSettings,
    AutomodActionType,
    AutomodConfig,
    FilterKey,
    FILTER_LABELS,
} from './automodSettings.js';
import { warnSettings, WarningRecord } from './warnSettings.js';
import { whitelistSettings } from './whitelistSettings.js';
import { supabase } from './supabase.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { containsProfanity } from '../data/badWords.js';

// ---------------------------------------------------------------------------
// In-memory runtime state (per bot process)
// ---------------------------------------------------------------------------

/** Rolling message timestamps per `guild:channel:user`, for spam detection. */
const spamWindows = new Map<string, number[]>();
/** Rolling content-hash timestamps per `guild:channel:user`, for duplicate detection. */
const duplicateWindows = new Map<string, { hash: number; at: number }[]>();
/** Join timestamps per guild, for raid detection. */
const joinWindows = new Map<string, number[]>();
/** Active raids: guild -> expiry / lockdown bookkeeping. */
const activeRaids = new Map<string, { expiresAt: number; guild: Guild; priorSlowmode: Map<string, number>; timer?: NodeJS.Timeout }>();
/** Guard against double-processing the same message. */
const activeChecks = new Set<string>();

const ACTION_RANK: Record<AutomodActionType, number> = {
    log: 0,
    delete: 1,
    warn: 2,
    timeout: 3,
    kick: 4,
    ban: 5,
};

const URL_REGEX = /(https?:\/\/[^\s<>()]+|discord(?:\.gg|(?:app)?\.com\/invite)\/[a-z0-9-]+)/gi;
const INVITE_REGEX = /discord(?:\.gg|(?:app)?\.com\/invite)\/[a-z0-9-]+/i;
const CUSTOM_EMOJI_REGEX = /<a?:[a-z0-9_]+:\d+>/gi;
const UNICODE_EMOJI_REGEX = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}]/gu;
const ZALGO_REGEX = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g;

interface FilterHit {
    key: FilterKey;
    reason: string;
}

function pruneWindow(timestamps: number[], windowMs: number): number[] {
    const cutoff = Date.now() - windowMs;
    return timestamps.filter((t) => t >= cutoff);
}

function extractHosts(text: string): string[] {
    const hosts: string[] = [];
    const matches = text.match(URL_REGEX) || [];
    for (const raw of matches) {
        try {
            const url = raw.startsWith('http') ? raw : `https://${raw}`;
            hosts.push(new URL(url).hostname.toLowerCase());
        } catch {
            hosts.push(raw.toLowerCase());
        }
    }
    return hosts;
}

function countEmojis(text: string): number {
    const custom = text.match(CUSTOM_EMOJI_REGEX)?.length ?? 0;
    const unicode = text.match(UNICODE_EMOJI_REGEX)?.length ?? 0;
    return custom + unicode;
}

function capsRatio(text: string): { ratio: number; letters: number } {
    const letters = text.replace(/[^a-zA-Z]/g, '');
    if (letters.length === 0) return { ratio: 0, letters: 0 };
    const upper = letters.replace(/[^A-Z]/g, '').length;
    return { ratio: upper / letters.length, letters: letters.length };
}

// ---------------------------------------------------------------------------
// Filter evaluation
// ---------------------------------------------------------------------------

function filterEnabled(config: AutomodConfig, channelId: string, key: FilterKey): boolean {
    const override = config.channelOverrides?.[channelId];
    if (override?.disabled) return false;
    if (override?.disabledFilters?.includes(key)) return false;
    return Boolean(config.filters[key]?.enabled);
}

export function evaluateFilters(message: Message, config: AutomodConfig, channelId: string): FilterHit[] {
    const content = message.content ?? '';
    const hits: FilterHit[] = [];
    const f = config.filters;

    // Profanity (multilingual DB + custom words) with allow-list override.
    if (filterEnabled(config, channelId, 'profanity') && content.trim()) {
        const lowered = content.toLowerCase();
        const allowed = f.profanity.allowWords.some((w) => w && lowered.includes(w.toLowerCase()));
        if (!allowed) {
            const extra = f.profanity.extraWords.find((w) => w && lowered.includes(w.toLowerCase()));
            const detected = containsProfanity(content);
            if (extra) hits.push({ key: 'profanity', reason: `blocked word \`${extra}\`` });
            else if (detected.matched) hits.push({ key: 'profanity', reason: detected.reason || 'profanity detected' });
        }
    }

    // Custom blocked words.
    if (filterEnabled(config, channelId, 'words') && f.words.list.length) {
        const lowered = content.toLowerCase();
        const word = f.words.list.find((w) => w && lowered.includes(w.toLowerCase()));
        if (word) hits.push({ key: 'words', reason: `blocked term \`${word}\`` });
    }

    // Regex patterns.
    if (filterEnabled(config, channelId, 'regex')) {
        for (const pattern of f.regex.patterns) {
            if (!pattern) continue;
            try {
                if (new RegExp(pattern, 'i').test(content)) {
                    hits.push({ key: 'regex', reason: `matched pattern \`${pattern.slice(0, 40)}\`` });
                    break;
                }
            } catch {
                // Ignore invalid patterns rather than failing the whole check.
            }
        }
    }

    // Links & invites.
    if (filterEnabled(config, channelId, 'links')) {
        if (f.links.blockInvites && INVITE_REGEX.test(content)) {
            hits.push({ key: 'links', reason: 'Discord invite link' });
        } else if (f.links.blockAll) {
            const hosts = extractHosts(content);
            const blocked = hosts.find((h) => !f.links.allowDomains.some((d) => d && h.endsWith(d.toLowerCase())));
            if (blocked) hits.push({ key: 'links', reason: `link to \`${blocked}\`` });
        }
    }

    // Mention spam.
    if (filterEnabled(config, channelId, 'mentions')) {
        const count = message.mentions.users.size + message.mentions.roles.size;
        if (count > f.mentions.max) hits.push({ key: 'mentions', reason: `${count} mentions (max ${f.mentions.max})` });
    }

    // Message spam (rate).
    if (filterEnabled(config, channelId, 'spam')) {
        const key = `${message.guildId}:${channelId}:${message.author.id}`;
        const window = pruneWindow(spamWindows.get(key) || [], f.spam.seconds * 1000);
        window.push(Date.now());
        spamWindows.set(key, window);
        if (window.length >= f.spam.messages) {
            hits.push({ key: 'spam', reason: `${window.length} messages in ${f.spam.seconds}s` });
        }
    }

    // Duplicate messages.
    if (filterEnabled(config, channelId, 'duplicates') && content.trim()) {
        const key = `${message.guildId}:${channelId}:${message.author.id}`;
        const hash = hashString(content.trim().toLowerCase());
        const entries = (duplicateWindows.get(key) || []).filter((e) => e.hash !== hash || Date.now() - e.at < f.duplicates.seconds * 1000);
        const sameCount = entries.filter((e) => e.hash === hash).length + 1;
        entries.push({ hash, at: Date.now() });
        duplicateWindows.set(key, entries.slice(-25));
        if (sameCount >= f.duplicates.count) {
            hits.push({ key: 'duplicates', reason: `same message ${sameCount}× in ${f.duplicates.seconds}s` });
        }
    }

    // Excessive caps.
    if (filterEnabled(config, channelId, 'caps')) {
        const { ratio, letters } = capsRatio(content);
        if (letters >= f.caps.minLength && ratio * 100 >= f.caps.percent) {
            hits.push({ key: 'caps', reason: `${Math.round(ratio * 100)}% caps` });
        }
    }

    // Emoji spam.
    if (filterEnabled(config, channelId, 'emojis')) {
        const count = countEmojis(content);
        if (count > f.emojis.max) hits.push({ key: 'emojis', reason: `${count} emojis (max ${f.emojis.max})` });
    }

    // Zalgo / glitch text.
    if (filterEnabled(config, channelId, 'zalgo')) {
        const marks = content.match(ZALGO_REGEX)?.length ?? 0;
        if (marks >= 12) hits.push({ key: 'zalgo', reason: 'zalgo / combining-character spam' });
    }

    // Line spam.
    if (filterEnabled(config, channelId, 'newlines')) {
        const newlines = (content.match(/\n/g) || []).length;
        if (newlines > f.newlines.max) hits.push({ key: 'newlines', reason: `${newlines} line breaks` });
    }

    // Attachment spam.
    if (filterEnabled(config, channelId, 'attachments')) {
        const count = message.attachments.size;
        if (count > f.attachments.max) hits.push({ key: 'attachments', reason: `${count} attachments (max ${f.attachments.max})` });
    }

    return hits;
}

function hashString(value: string): number {
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
        hash = (hash << 5) - hash + value.charCodeAt(i);
        hash |= 0;
    }
    return hash;
}

// ---------------------------------------------------------------------------
// Exemptions
// ---------------------------------------------------------------------------

async function isExempt(message: Message, config: AutomodConfig): Promise<boolean> {
    const channelId = message.channelId;
    if (config.exemptChannels.includes(channelId)) return true;
    const member = message.member;
    if (!member) return true;
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    if (config.exemptUsers.includes(member.id)) return true;
    if (member.roles.cache.some((role) => config.exemptRoles.includes(role.id))) return true;

    const immune = await whitelistSettings
        .isImmune(message.guildId!, member.id, 'warn')
        .catch(() => false);
    return immune;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function sendLog(guild: Guild | null, config: AutomodConfig, lines: string, accent: number): Promise<void> {
    if (!guild) return;
    const channelId = config.logChannelId;
    if (!channelId) return;
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isTextBased() || !('send' in channel)) return;
    const container = ComponentsV2.baseContainer(accent)
        .addTextDisplayComponents(ComponentsV2.text(lines))
        .addTextDisplayComponents(ComponentsV2.footerNote('Victus Cloud Auto Moderation'));
    await (channel as any).send({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => undefined);
}

async function dmUser(member: GuildMember | null, title: string, body: string, accent: number): Promise<void> {
    if (!member) return;
    const container = ComponentsV2.baseContainer(accent)
        .addTextDisplayComponents(ComponentsV2.text(`# ${title}\n\n${body}`))
        .addTextDisplayComponents(ComponentsV2.footerNote('Victus Cloud Auto Moderation'));
    await member.send({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => undefined);
}

async function getMisfireCount(guildId: string, userId: string): Promise<number> {
    const record = await supabase.getCustomEmbed(guildId, `_automod_suspensions_${userId}`).catch(() => null);
    if (!record?.description) return 0;
    try {
        return Math.max(0, Number(JSON.parse(record.description).count || 0));
    } catch {
        return 0;
    }
}

async function bumpMisfireCount(guildId: string, userId: string, next: number): Promise<void> {
    await supabase.saveCustomEmbed(guildId, `_automod_suspensions_${userId}`, {
        description: JSON.stringify({ count: next, updatedAt: new Date().toISOString() }),
    }).catch(() => undefined);
}

/** Apply the escalation ladder after a warning: N warnings → suspension → N suspensions → ban. */
async function escalate(member: GuildMember, config: AutomodConfig, reason: string): Promise<'none' | 'suspended' | 'banned'> {
    const warnings = await warnSettings.getWarnings(member.guild.id, member.id).catch(() => []);
    const cutoff = Date.now() - config.escalation.windowMs;
    const recent = warnings.filter((w) => {
        const at = new Date(w.timestamp).getTime();
        return (w.source === 'automod' || w.source === 'ai_moderation') && at >= cutoff;
    });
    if (recent.length < config.escalation.warnThreshold) return 'none';

    const next = (await getMisfireCount(member.guild.id, member.id)) + 1;
    await bumpMisfireCount(member.guild.id, member.id, next);

    if (next >= config.escalation.suspensionThreshold) {
        await member.ban({ reason: `Victus AutoMod escalation: ${next} suspensions (${reason.slice(0, 200)})` }).catch(() => undefined);
        await warnSettings.resetWarnings(member.guild.id, member.id);
        return 'banned';
    }

    await member.timeout(config.escalation.defaultTimeoutMs, `Victus AutoMod escalation: suspension ${next}`).catch(() => undefined);
    await warnSettings.resetWarnings(member.guild.id, member.id);
    return 'suspended';
}

/** Highest-severity configured action across the matched filters. */
function resolveAction(config: AutomodConfig, hits: FilterHit[]): AutomodActionType {
    let best: AutomodActionType = 'delete';
    for (const hit of hits) {
        const action = config.filters[hit.key].action;
        if (ACTION_RANK[action] > ACTION_RANK[best]) best = action;
    }
    return best;
}

function resolveTimeoutMs(config: AutomodConfig, hits: FilterHit[]): number {
    for (const hit of hits) {
        const filterCfg: any = config.filters[hit.key];
        if (filterCfg.action === 'timeout' && typeof filterCfg.timeoutMs === 'number') return filterCfg.timeoutMs;
    }
    return config.escalation.defaultTimeoutMs;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Inspect a guild message and apply the configured auto-moderation. Returns
 * true when the message was actioned (deleted / warned).
 */
export async function inspectAutomodMessage(message: Message): Promise<boolean> {
    if (!message.inGuild() || message.author.bot || !message.content?.trim()) return false;

    const guildId = message.guildId!;
    const config = await automodSettings.get(guildId).catch(() => null);
    if (!config?.enabled) return false;

    const key = `${guildId}:${message.id}`;
    if (activeChecks.has(key)) return false;
    activeChecks.add(key);
    try {
        if (await isExempt(message, config)) return false;

        // Raid quarantine: drop/act on messages from members caught in an active raid.
        const raid = activeRaids.get(guildId);
        if (raid && raid.expiresAt > Date.now()) {
            await message.delete().catch(() => undefined);
            return true;
        }

        const hits = evaluateFilters(message, config, message.channelId);
        if (hits.length === 0) return false;

        const action = resolveAction(config, hits);
        const categories = hits.map((h) => FILTER_LABELS[h.key]).join(', ');
        const reasons = hits.map((h) => h.reason).join('; ');

        if (action !== 'log') {
            await message.delete().catch(() => undefined);
        }

        const guild = message.guild;
        const member = message.member;
        let escalationNote = '';
        let warningCount = 0;

        if (action === 'warn' || action === 'timeout' || action === 'kick' || action === 'ban') {
            const record: WarningRecord = {
                id: `automod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                userId: message.author.id,
                userName: message.author.username,
                moderatorId: message.client.user?.id || 'victus-automod',
                moderatorName: 'Victus Auto Moderation',
                reason: reasons,
                timestamp: new Date().toISOString(),
                source: 'automod',
                category: hits[0].key,
            };
            const warnings = await warnSettings.addWarning(guildId, message.author.id, record);
            warningCount = warnings.length;
        }

        if (member) {
            if (action === 'timeout') {
                await member.timeout(resolveTimeoutMs(config, hits), `Victus AutoMod: ${reasons.slice(0, 200)}`).catch(() => undefined);
            } else if (action === 'kick') {
                await member.kick(`Victus AutoMod: ${reasons.slice(0, 200)}`).catch(() => undefined);
            } else if (action === 'ban') {
                await member.ban({ reason: `Victus AutoMod: ${reasons.slice(0, 200)}` }).catch(() => undefined);
            }

            const escalation = await escalate(member, config, reasons);
            if (escalation !== 'none') escalationNote = `\n> Escalation: **${escalation}** (threshold reached)`;
        }

        const accent = action === 'ban' || action === 'kick' ? 0xef4444 : action === 'timeout' ? 0xf59e0b : 0x2b2d31;
        await sendLog(
            guild,
            config,
            `# 🛡️ Auto Moderation\n\n` +
                `> **User:** <@${message.author.id}> (\`${message.author.username}\`)\n` +
                `> **Channel:** <#${message.channelId}>\n` +
                `> **Filters:** ${categories}\n` +
                `> **Action:** \`${action.toUpperCase()}\`\n` +
                `> **Detail:** ${reasons}\n` +
                `> **Warnings:** ${warningCount}${escalationNote}`,
            accent,
        );

        if (config.dmOnAction) {
            await dmUser(
                member,
                '⚠️ Message actioned by Auto Moderation',
                `Your message in **${guild?.name ?? 'the server'}** was actioned.\n\n` +
                    `> **Filters:** ${categories}\n> **Detail:** ${reasons}\n> **Action:** \`${action.toUpperCase()}\`\n\n` +
                    `-# Repeated violations escalate to suspensions and bans.`,
                accent,
            );
        }

        return true;
    } catch (error) {
        logger.warn('[AutoMod] Failed to inspect message:', error);
        return false;
    } finally {
        activeChecks.delete(key);
    }
}

/** Called from the guildMemberAdd event. Runs account-age gate + raid detection. */
export async function handleAutomodJoin(member: GuildMember): Promise<void> {
    try {
        const guildId = member.guild.id;
        const config = await automodSettings.get(guildId).catch(() => null);
        if (!config?.enabled) return;

        // Account-age gate: always reject very new accounts when configured.
        if (config.raid.minAccountAgeDays > 0) {
            const ageDays = (Date.now() - member.user.createdTimestamp) / (24 * 60 * 60 * 1000);
            if (ageDays < config.raid.minAccountAgeDays) {
                if (config.raid.action === 'ban') await member.ban({ reason: 'AutoMod raid gate: account too new' }).catch(() => undefined);
                else if (config.raid.action === 'kick') await member.kick('AutoMod raid gate: account too new').catch(() => undefined);
                else await member.timeout(config.escalation.defaultTimeoutMs, 'AutoMod raid gate: account too new').catch(() => undefined);
                await sendLog(member.guild, config, `# 🚨 AutoMod raid gate\n\n> **User:** <@${member.id}> (\`${member.user.username}\`)\n> **Reason:** account age < ${config.raid.minAccountAgeDays}d`, 0xef4444);
                return;
            }
        }

        if (!config.raid.enabled) return;

        const window = pruneWindow(joinWindows.get(guildId) || [], config.raid.joinWindowSeconds * 1000);
        window.push(Date.now());
        joinWindows.set(guildId, window);

        const alreadyActive = activeRaids.has(guildId) && (activeRaids.get(guildId)!.expiresAt > Date.now());
        if (!alreadyActive && window.length >= config.raid.joinThreshold) {
            await startRaid(member.guild, config);
        }
    } catch (error) {
        logger.warn('[AutoMod] Failed to handle join:', error);
    }
}

async function startRaid(guild: Guild, config: AutomodConfig): Promise<void> {
    const priorSlowmode = new Map<string, number>();
    const expiresAt = Date.now() + config.raid.lockdownMinutes * 60 * 1000;

    // Apply a lockdown slowmode so the raid cannot flood channels.
    for (const channel of guild.channels.cache.values()) {
        if (channel instanceof TextChannel) {
            try {
                priorSlowmode.set(channel.id, channel.rateLimitPerUser);
                await channel.setRateLimitPerUser(30, 'Victus AutoMod raid lockdown').catch(() => undefined);
            } catch {
                // Ignore channels the bot cannot manage.
            }
        }
    }

    const timer = setTimeout(() => { void endRaid(guild.id); }, config.raid.lockdownMinutes * 60 * 1000);
    (timer as any).unref?.();
    activeRaids.set(guild.id, { expiresAt, guild, priorSlowmode, timer });

    await sendLog(
        guild,
        config,
        `# 🚨 Raid mode engaged\n\n> **Trigger:** ${config.raid.joinThreshold} joins in ${config.raid.joinWindowSeconds}s\n> **Lockdown:** ${config.raid.lockdownMinutes} minutes\n> **New-join action:** \`${config.raid.action.toUpperCase()}\``,
        0xef4444,
    );
}

async function endRaid(guildId: string): Promise<void> {
    const entry = activeRaids.get(guildId);
    activeRaids.delete(guildId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    joinWindows.delete(guildId);

    const guild = entry.guild;
    for (const [channelId, slowmode] of entry.priorSlowmode.entries()) {
        const channel = guild.channels.cache.get(channelId);
        if (channel instanceof TextChannel) {
            await channel.setRateLimitPerUser(slowmode, 'Victus AutoMod raid lockdown lifted').catch(() => undefined);
        }
    }
    logger.info(`[AutoMod] Raid lockdown ended for guild ${guildId}`);
}

export function isRaidActive(guildId: string): boolean {
    const entry = activeRaids.get(guildId);
    return Boolean(entry && entry.expiresAt > Date.now());
}

export const automodService = {
    inspectMessage: inspectAutomodMessage,
    handleJoin: handleAutomodJoin,
    isRaidActive,
    evaluateFilters,
};
