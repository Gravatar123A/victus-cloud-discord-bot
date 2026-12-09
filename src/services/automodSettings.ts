import { supabase } from './supabase.js';
import { logger } from '../utils/logger.js';

/**
 * Victus Cloud Auto Moderation — configuration store.
 *
 * Maximally customisable: every filter has an on/off switch, its own action and
 * its own tuning, plus server-wide exemptions, per-channel overrides, an
 * escalation ladder and raid mode. The whole document is persisted as JSON in a
 * Supabase custom embed (key `_automod_settings`), mirroring the anti-nuke
 * settings pattern so it needs no schema migration.
 */

export type AutomodActionType = 'delete' | 'warn' | 'timeout' | 'kick' | 'ban' | 'log';

export interface AutomodFilterConfig {
    enabled: boolean;
    action: AutomodActionType;
    /** Timeout length in ms when action === 'timeout'. */
    timeoutMs?: number;
}

export interface AutomodConfig {
    enabled: boolean;
    logChannelId: string | null;
    dmOnAction: boolean;

    /** Channels / roles / users that are never auto-moderated. */
    exemptChannels: string[];
    exemptRoles: string[];
    exemptUsers: string[];

    /** Per-channel overrides: disable auto mod entirely or specific filters. */
    channelOverrides: Record<string, { disabled?: boolean; disabledFilters?: string[] }>;

    escalation: {
        /** Warnings within the window before a suspension fires. */
        warnThreshold: number;
        /** Suspensions before a ban fires. */
        suspensionThreshold: number;
        defaultTimeoutMs: number;
        /** Rolling window for counting repeated warnings (ms). */
        windowMs: number;
    };

    filters: {
        profanity: AutomodFilterConfig & { extraWords: string[]; allowWords: string[] };
        words: AutomodFilterConfig & { list: string[] };
        regex: AutomodFilterConfig & { patterns: string[] };
        links: AutomodFilterConfig & { blockAll: boolean; blockInvites: boolean; allowDomains: string[] };
        mentions: AutomodFilterConfig & { max: number };
        spam: AutomodFilterConfig & { messages: number; seconds: number };
        duplicates: AutomodFilterConfig & { count: number; seconds: number };
        caps: AutomodFilterConfig & { percent: number; minLength: number };
        emojis: AutomodFilterConfig & { max: number };
        zalgo: AutomodFilterConfig;
        newlines: AutomodFilterConfig & { max: number };
        attachments: AutomodFilterConfig & { max: number };
    };

    raid: {
        enabled: boolean;
        joinThreshold: number;
        joinWindowSeconds: number;
        lockdownMinutes: number;
        minAccountAgeDays: number;
        action: 'timeout' | 'kick' | 'ban';
    };
}

export const FILTER_KEYS = [
    'profanity',
    'words',
    'regex',
    'links',
    'mentions',
    'spam',
    'duplicates',
    'caps',
    'emojis',
    'zalgo',
    'newlines',
    'attachments',
] as const;

export type FilterKey = (typeof FILTER_KEYS)[number];

export const FILTER_LABELS: Record<FilterKey, string> = {
    profanity: 'Profanity (multilingual)',
    words: 'Custom blocked words',
    regex: 'Regex patterns',
    links: 'Links & invites',
    mentions: 'Mention spam',
    spam: 'Message spam',
    duplicates: 'Duplicate messages',
    caps: 'Excessive caps',
    emojis: 'Emoji spam',
    zalgo: 'Zalgo / glitch text',
    newlines: 'Line spam',
    attachments: 'Attachment spam',
};

export const FILTER_EMOJIS: Record<FilterKey, string> = {
    profanity: '🤬',
    words: '🚫',
    regex: '🧩',
    links: '🔗',
    mentions: '📣',
    spam: '🌊',
    duplicates: '♊',
    caps: '🔠',
    emojis: '😀',
    zalgo: '🌀',
    newlines: '↩️',
    attachments: '📎',
};

const filter = (action: AutomodActionType = 'delete', enabled = false, timeoutMs?: number): AutomodFilterConfig =>
    timeoutMs === undefined ? { enabled, action } : { enabled, action, timeoutMs };

export const DEFAULT_AUTOMOD_CONFIG: AutomodConfig = {
    enabled: false,
    logChannelId: null,
    dmOnAction: true,
    exemptChannels: [],
    exemptRoles: [],
    exemptUsers: [],
    channelOverrides: {},
    escalation: {
        warnThreshold: 3,
        suspensionThreshold: 3,
        defaultTimeoutMs: 24 * 60 * 60 * 1000,
        windowMs: 7 * 24 * 60 * 60 * 1000,
    },
    filters: {
        profanity: { ...filter('warn', true), extraWords: [], allowWords: [] },
        words: { ...filter('warn', true), list: [] },
        regex: { ...filter('delete', false), patterns: [] },
        links: { ...filter('delete', false), blockAll: false, blockInvites: true, allowDomains: [] },
        mentions: { ...filter('delete', true), max: 5 },
        spam: { ...filter('timeout', true, 10 * 60 * 1000), messages: 6, seconds: 5 },
        duplicates: { ...filter('delete', true), count: 3, seconds: 30 },
        caps: { ...filter('delete', false), percent: 70, minLength: 12 },
        emojis: { ...filter('delete', false), max: 12 },
        zalgo: filter('delete', false),
        newlines: { ...filter('delete', true), max: 12 },
        attachments: { ...filter('delete', false), max: 8 },
    },
    raid: {
        enabled: false,
        joinThreshold: 10,
        joinWindowSeconds: 20,
        lockdownMinutes: 15,
        minAccountAgeDays: 0,
        action: 'timeout',
    },
};

/** Deep-ish merge so stored configs survive schema growth without losing data. */
function mergeConfig(raw: any): AutomodConfig {
    const base = structuredClone(DEFAULT_AUTOMOD_CONFIG);
    if (!raw || typeof raw !== 'object') return base;

    base.enabled = raw.enabled ?? base.enabled;
    base.logChannelId = raw.logChannelId ?? base.logChannelId;
    base.dmOnAction = raw.dmOnAction ?? base.dmOnAction;
    base.exemptChannels = Array.isArray(raw.exemptChannels) ? raw.exemptChannels : base.exemptChannels;
    base.exemptRoles = Array.isArray(raw.exemptRoles) ? raw.exemptRoles : base.exemptRoles;
    base.exemptUsers = Array.isArray(raw.exemptUsers) ? raw.exemptUsers : base.exemptUsers;
    base.channelOverrides = raw.channelOverrides && typeof raw.channelOverrides === 'object' ? raw.channelOverrides : base.channelOverrides;
    base.escalation = { ...base.escalation, ...(raw.escalation || {}) };

    if (raw.filters && typeof raw.filters === 'object') {
        for (const key of FILTER_KEYS) {
            const incoming = raw.filters[key];
            if (incoming && typeof incoming === 'object') {
                base.filters[key] = { ...base.filters[key], ...incoming };
            }
        }
    }
    base.raid = { ...base.raid, ...(raw.raid || {}) };
    return base;
}

export class AutomodSettingsService {
    private cache = new Map<string, { config: AutomodConfig; expiresAt: number }>();
    private ttlMs = 20_000;

    async get(guildId: string): Promise<AutomodConfig> {
        const cached = this.cache.get(guildId);
        if (cached && cached.expiresAt > Date.now()) return cached.config;
        try {
            const embed = await supabase.getCustomEmbed(guildId, '_automod_settings');
            const raw = embed?.description ? JSON.parse(embed.description) : {};
            const config = mergeConfig(raw);
            this.cache.set(guildId, { config, expiresAt: Date.now() + this.ttlMs });
            return config;
        } catch (error) {
            logger.error(`Failed to get automod settings for guild ${guildId}:`, error);
            return structuredClone(DEFAULT_AUTOMOD_CONFIG);
        }
    }

    /** Shallow-set then re-merge and persist. Accepts a full or partial config. */
    async set(guildId: string, updates: Partial<AutomodConfig>): Promise<AutomodConfig> {
        const current = await this.get(guildId);
        const updated = mergeConfig({ ...current, ...updates });
        try {
            await supabase.saveCustomEmbed(guildId, '_automod_settings', {
                description: JSON.stringify(updated),
            });
            this.cache.set(guildId, { config: updated, expiresAt: Date.now() + this.ttlMs });
        } catch (error) {
            logger.error(`Failed to save automod settings for guild ${guildId}:`, error);
        }
        return updated;
    }

    /** Patch one filter's config (enabled/action/tuning). */
    async setFilter(guildId: string, key: FilterKey, patch: Record<string, unknown>): Promise<AutomodConfig> {
        const current = await this.get(guildId);
        const filters = { ...current.filters, [key]: { ...current.filters[key], ...patch } };
        return this.set(guildId, { filters });
    }

    async reset(guildId: string): Promise<AutomodConfig> {
        this.cache.delete(guildId);
        try {
            await supabase.saveCustomEmbed(guildId, '_automod_settings', {
                description: JSON.stringify(DEFAULT_AUTOMOD_CONFIG),
            });
        } catch (error) {
            logger.error(`Failed to reset automod settings for guild ${guildId}:`, error);
        }
        return structuredClone(DEFAULT_AUTOMOD_CONFIG);
    }

    invalidate(guildId: string): void {
        this.cache.delete(guildId);
    }
}

export const automodSettings = new AutomodSettingsService();
