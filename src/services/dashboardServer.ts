import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ActivityType, ChannelType, type Client, type PresenceStatusData, type TextBasedChannel } from 'discord.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from '../config.js';
import { logger, getRecentLogs, subscribeLogs } from '../utils/logger.js';
import { createEmbed } from '../embeds/theme.js';
import { registerApplicationCommands } from '../utils/registerCommands.js';
import { localSettings } from './localSettings.js';
import { supabase } from './supabase.js';
import { pterodactyl, type PowerSignal } from './pterodactyl.js';
import { groqAi } from './groqAi.js';
import { victusAiConfigured } from './victusAiCompletion.js';
import { getRandomFunGif, type FunGifAction } from '../utils/funGifs.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { worldBossService } from './worldBossService.js';
import { automodSettings } from './automodSettings.js';
import { antiNukeSettings } from './antiNukeSettings.js';
import { welcomeSettings } from './welcomeSettings.js';
import { auditLogSettings } from './auditLogSettings.js';
import { warnSettings } from './warnSettings.js';
import { levelSettings } from './levelSettings.js';
import { memberStatsService } from './memberStatsService.js';
import { gtnService } from './gtnService.js';
import { inviteService } from './inviteService.js';
import { getLevelProgress } from '../utils/vccrs.js';
import { createTicketPanel } from '../commands/ticket.js';

const TOKEN_FILE = join(process.cwd(), 'data', 'dashboard-token.json');
let cachedDiscoverShelves: { expiresAt: number; shelves: any[] } | null = null;

let resolvedToken = '';
let serverInstance: http.Server | null = null;
let wssInstance: WebSocketServer | null = null;

async function ensureDashboardToken(): Promise<string> {
    if (config.dashboard.token) {
        resolvedToken = config.dashboard.token;
        return resolvedToken;
    }

    try {
        const raw = await readFile(TOKEN_FILE, 'utf8');
        const parsed = JSON.parse(raw) as { token?: string };
        if (parsed.token && parsed.token.length >= 16) {
            resolvedToken = parsed.token;
            return resolvedToken;
        }
    } catch {
        // generate a new token below
    }

    const generated = `vct_dash_${crypto.randomBytes(24).toString('hex')}`;
    await mkdir(dirname(TOKEN_FILE), { recursive: true });
    await writeFile(
        TOKEN_FILE,
        JSON.stringify({ token: generated, createdAt: new Date().toISOString() }, null, 2) + '\n',
        'utf8'
    );
    resolvedToken = generated;
    return resolvedToken;
}

function safeTokenMatch(provided: string, expected: string): boolean {
    if (!provided || !expected) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function extractBearer(req: IncomingMessage, url: URL): string {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
        return auth.slice(7).trim();
    }
    return (url.searchParams.get('token') || '').trim();
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
    });
    res.end(body);
}

async function readJsonBody<T = Record<string, any>>(req: IncomingMessage): Promise<T> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > 1_048_576) {
            throw new Error('Request payload too large');
        }
        chunks.push(buf);
    }
    if (chunks.length === 0) return {} as T;
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

function serializePlayers(client: Client<true>) {
    return [...(client.lavalink?.players?.values() ?? [])].map((p) => {
        const guild = client.guilds.cache.get(p.guildId);
        const voiceCh = p.voiceChannelId ? guild?.channels.cache.get(p.voiceChannelId) : null;
        return {
            guildId: p.guildId,
            guildName: guild?.name || p.guildId,
            voiceChannelId: p.voiceChannelId || '',
            voiceChannelName: voiceCh?.name || 'Voice Channel',
            playing: p.playing,
            paused: p.paused,
            volume: p.volume,
            repeatMode: p.repeatMode || 'off',
            position: p.position || 0,
            track: p.queue.current
                ? {
                    title: p.queue.current.info.title,
                    author: p.queue.current.info.author,
                    duration: p.queue.current.info.duration,
                    uri: p.queue.current.info.uri,
                    artworkUrl: p.queue.current.info.artworkUrl || null,
                    position: p.position || 0,
                }
                : null,
            queue: p.queue.tracks.slice(0, 25).map((t, idx) => ({
                index: idx,
                title: t.info.title,
                author: t.info.author,
                duration: t.info.duration,
                uri: t.info.uri,
                artworkUrl: t.info.artworkUrl || null,
            })),
            queueLength: p.queue.tracks.length,
        };
    });
}

function buildOverview(client: Client<true>) {
    let totalMembers = 0;
    for (const g of client.guilds.cache.values()) {
        totalMembers += g.memberCount || 0;
    }

    const lavalinkNodes = [...(client.lavalink?.nodeManager?.nodes?.values() ?? [])].map((n) => ({
        id: n.id,
        connected: Boolean((n as any).connected),
        host: n.options?.host,
        port: n.options?.port,
        calls: (n as any).calls ?? 0,
    }));

    return {
        bot: {
            id: client.user.id,
            tag: client.user.tag,
            username: client.user.username,
            avatarUrl: client.user.displayAvatarURL({ size: 128 }),
        },
        gateway: {
            pingMs: Math.max(0, Math.round(client.ws.ping)),
            uptimeMs: client.uptime ?? 0,
            guildsCount: client.guilds.cache.size,
            membersCount: totalMembers,
            commandsCount: client.commands.size,
        },
        integrations: {
            aiEnabled: victusAiConfigured(),
            aiModel: config.ai.model,
            aiProvider: config.ai.primaryProvider?.name || 'none',
            pterodactylConfigured: Boolean(config.pterodactyl.url && (config.pterodactyl.apiKey || config.pterodactyl.clientApiKey)),
            pterodactylPowerConfigured: pterodactyl.isPowerConfigured(),
            pterodactylUrl: config.pterodactyl.url || '',
            supabaseAvailable: supabase.isAvailable(),
            uptimeHeartbeatConfigured: Boolean(config.bot.uptimePushUrl),
            lavalinkNodes,
            activePlayers: serializePlayers(client),
        },
        economy: {
            xpPerMessage: config.economy.xpPerMessage,
            xpPerVoiceMinute: config.economy.xpPerVoiceMinute,
            coinsPerLevel: config.economy.coinsPerLevel,
            inviteCoinsEnabled: config.economy.invite.enabled,
            reputationEnabled: config.reputation.enabled,
        },
    };
}

async function ensurePlayerForGuild(client: Client<true>, guildId: string, voiceChannelId?: string, textChannelId?: string) {
    const lavalink = client.lavalink;
    if (!lavalink) throw new Error('Lavalink manager is not initialized.');
    const activeNodes = [...(lavalink.nodeManager?.nodes?.values() ?? [])].filter((n) => Boolean((n as any).connected));
    if (activeNodes.length === 0) {
        throw new Error('No Lavalink audio nodes are currently connected.');
    }

    let player = lavalink.getPlayer(guildId);
    if (!player) {
        if (!voiceChannelId) {
            throw new Error('Select a Voice Channel to start playing audio.');
        }
        player = lavalink.createPlayer({
            guildId,
            voiceChannelId,
            textChannelId: textChannelId || voiceChannelId,
            selfDeaf: true,
            selfMute: false,
            volume: config.lavalink.defaultVolume,
        });
    } else if (voiceChannelId && player.voiceChannelId !== voiceChannelId) {
        player.voiceChannelId = voiceChannelId;
        await player.connect();
    }

    if (!player.connected) {
        await player.connect();
    }
    return player;
}

async function listPterodactylServers(): Promise<any[]> {
    if (!config.pterodactyl.url) return [];
    const base = config.pterodactyl.url.replace(/\/+$/, '');
    const clientKey = config.pterodactyl.clientApiKey;
    const appKey = config.pterodactyl.apiKey;

    if (clientKey && clientKey !== 'your_pterodactyl_client_api_key_for_power_actions') {
        const res = await fetch(`${base}/api/client`, {
            headers: { Authorization: `Bearer ${clientKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(7000),
        });
        if (res.ok) {
            const data = (await res.json()) as { data?: any[] };
            return (data.data || []).map((item) => ({
                identifier: item.attributes?.identifier,
                uuid: item.attributes?.uuid,
                name: item.attributes?.name,
                node: item.attributes?.node,
                status: item.attributes?.status || 'unknown',
                isSuspended: Boolean(item.attributes?.is_suspended),
                limits: item.attributes?.limits || {},
                canControlPower: true,
            }));
        }
    }

    if (appKey) {
        const res = await fetch(`${base}/api/application/servers?per_page=25`, {
            headers: { Authorization: `Bearer ${appKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(7000),
        });
        if (res.ok) {
            const data = (await res.json()) as { data?: any[] };
            return (data.data || []).map((item) => ({
                identifier: item.attributes?.identifier,
                uuid: item.attributes?.uuid,
                name: item.attributes?.name,
                node: String(item.attributes?.node ?? ''),
                status: item.attributes?.suspended ? 'suspended' : 'active',
                isSuspended: Boolean(item.attributes?.suspended),
                limits: item.attributes?.limits || {},
                canControlPower: pterodactyl.isPowerConfigured(),
            }));
        }
    }

    return [];
}

export async function startDashboardServer(client: Client<true>): Promise<void> {
    if (!config.dashboard.enabled) {
        logger.info('🖥️ Dashboard Bridge disabled via DASHBOARD_ENABLED=false.');
        return;
    }
    if (serverInstance) return;

    const token = await ensureDashboardToken();
    const { host, port } = config.dashboard;

    const server = http.createServer(async (req, res) => {
        if (req.method === 'OPTIONS') {
            sendJson(res, 204, {});
            return;
        }

        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        const pathname = url.pathname;

        // Serve mobile-responsive Dashboard Web UI & PWA assets
        if (req.method === 'GET' && !pathname.startsWith('/api/') && pathname !== '/ws') {
            const staticMap: Record<string, { file: string; type: string }> = {
                '/': { file: join(process.cwd(), 'dashboard', 'renderer', 'index.html'), type: 'text/html; charset=utf-8' },
                '/index.html': { file: join(process.cwd(), 'dashboard', 'renderer', 'index.html'), type: 'text/html; charset=utf-8' },
                '/styles.css': { file: join(process.cwd(), 'dashboard', 'renderer', 'styles.css'), type: 'text/css; charset=utf-8' },
                '/app.js': { file: join(process.cwd(), 'dashboard', 'renderer', 'app.js'), type: 'application/javascript; charset=utf-8' },
                '/manifest.json': { file: join(process.cwd(), 'dashboard', 'renderer', 'manifest.json'), type: 'application/manifest+json; charset=utf-8' },
                '/assets/victus-logo.png': { file: join(process.cwd(), 'dashboard', 'assets', 'victus-logo.png'), type: 'image/png' },
                '/assets/icon.png': { file: join(process.cwd(), 'dashboard', 'assets', 'icon.png'), type: 'image/png' },
            };
            const target = staticMap[pathname];
            if (target) {
                try {
                    const content = await readFile(target.file);
                    res.writeHead(200, {
                        'Content-Type': target.type,
                        'Cache-Control': 'no-cache',
                    });
                    res.end(content);
                    return;
                } catch {
                    // fall through to 404
                }
            }
        }

        if (pathname === '/api/health' && req.method === 'GET') {
            sendJson(res, 200, {
                ok: true,
                service: 'victus-bot-dashboard-bridge',
                botTag: client.user.tag,
                guilds: client.guilds.cache.size,
                pingMs: Math.max(0, Math.round(client.ws.ping)),
            });
            return;
        }

        const provided = extractBearer(req, url);
        if (!safeTokenMatch(provided, token)) {
            sendJson(res, 401, { error: 'Unauthorized: invalid or missing Dashboard Bearer token.' });
            return;
        }

        try {
            if (pathname === '/api/overview' && req.method === 'GET') {
                sendJson(res, 200, buildOverview(client));
                return;
            }

            if (pathname === '/api/guilds' && req.method === 'GET') {
                const guilds = client.guilds.cache.map((g) => ({
                    id: g.id,
                    name: g.name,
                    iconUrl: g.iconURL({ size: 64 }),
                    memberCount: g.memberCount,
                    channels: g.channels.cache
                        .filter((c) =>
                            c.type === ChannelType.GuildText ||
                            c.type === ChannelType.GuildAnnouncement ||
                            c.type === ChannelType.GuildVoice ||
                            c.type === ChannelType.GuildStageVoice
                        )
                        .map((c) => ({ id: c.id, name: c.name, type: c.type }))
                        .slice(0, 150),
                    categories: g.channels.cache
                        .filter((c) => c.type === ChannelType.GuildCategory)
                        .map((c) => ({ id: c.id, name: c.name }))
                        .slice(0, 60),
                    roles: g.roles.cache
                        .filter((r) => r.id !== g.id && !r.managed)
                        .sort((a, b) => b.position - a.position)
                        .map((r) => ({ id: r.id, name: r.name }))
                        .slice(0, 100),
                }));
                sendJson(res, 200, { guilds });
                return;
            }

            const membersMatch = pathname.match(/^\/api\/guilds\/(\d+)\/members$/);
            if (membersMatch && req.method === 'GET') {
                const guild = client.guilds.cache.get(membersMatch[1]);
                if (!guild) {
                    sendJson(res, 404, { error: 'Guild not found.' });
                    return;
                }
                const query = (url.searchParams.get('q') || '').trim().toLowerCase();
                if (guild.members.cache.size < 25) {
                    await guild.members.fetch({ limit: 50 }).catch(() => undefined);
                }
                const members = [...guild.members.cache.values()]
                    .filter((m) => !query || m.user.username.toLowerCase().includes(query) || m.displayName.toLowerCase().includes(query) || m.id.includes(query))
                    .slice(0, 50)
                    .map((m) => ({
                        id: m.id,
                        username: m.user.username,
                        displayName: m.displayName,
                        bot: m.user.bot,
                        avatarUrl: m.displayAvatarURL({ size: 64 }),
                        roles: m.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.name).slice(0, 5),
                    }));
                sendJson(res, 200, { members });
                return;
            }

            if (pathname === '/api/commands' && req.method === 'GET') {
                const commands = [...client.commands.values()].map((cmd) => ({
                    name: cmd.data.name,
                    description: cmd.data.description,
                    cooldown: cmd.cooldown ?? 0,
                }));
                sendJson(res, 200, { commands });
                return;
            }

            if (pathname === '/api/commands/sync' && req.method === 'POST') {
                await registerApplicationCommands('dashboard');
                sendJson(res, 200, { ok: true, count: client.commands.size });
                return;
            }

            if (pathname === '/api/bot/presence' && req.method === 'POST') {
                const body = await readJsonBody<{
                    status?: PresenceStatusData;
                    activityType?: 'playing' | 'watching' | 'listening' | 'competing';
                    activityText?: string;
                }>(req);
                const typeMap: Record<string, ActivityType> = {
                    playing: ActivityType.Playing,
                    watching: ActivityType.Watching,
                    listening: ActivityType.Listening,
                    competing: ActivityType.Competing,
                };
                client.user.setPresence({
                    status: body.status || 'online',
                    activities: body.activityText?.trim()
                        ? [{ name: body.activityText.trim().slice(0, 128), type: typeMap[body.activityType || 'watching'] ?? ActivityType.Watching }]
                        : [],
                });
                logger.info(`✨ Presence updated via Dashboard (${body.status || 'online'}: ${body.activityText || 'none'})`);
                sendJson(res, 200, { ok: true });
                return;
            }

            if (pathname === '/api/announce' && req.method === 'POST') {
                const body = await readJsonBody<{
                    channelId?: string;
                    title?: string;
                    message?: string;
                    type?: 'info' | 'success' | 'warning' | 'error';
                    plainText?: boolean;
                }>(req);

                if (!body.channelId || !body.message) {
                    sendJson(res, 400, { error: 'channelId and message are required.' });
                    return;
                }

                const channel = await client.channels.fetch(body.channelId).catch(() => null);
                if (!channel || !channel.isTextBased()) {
                    sendJson(res, 404, { error: 'Target channel not found or not text-based.' });
                    return;
                }

                if (body.plainText) {
                    const sent = await (channel as TextBasedChannel & { send: Function }).send({ content: body.message });
                    logger.info(`💬 Dashboard message sent to channel ${body.channelId}`);
                    sendJson(res, 200, { ok: true, messageId: sent.id });
                    return;
                }

                const colorMap: Record<string, 'info' | 'success' | 'warning' | 'error'> = {
                    info: 'info',
                    success: 'success',
                    warning: 'warning',
                    error: 'error',
                };
                const embed = createEmbed({
                    title: body.title || 'Victus Cloud Announcement',
                    description: body.message,
                    color: colorMap[body.type || 'info'] || 'info',
                    banner: false,
                    thumbnail: true,
                });

                const sent = await (channel as TextBasedChannel & { send: Function }).send({ embeds: [embed] });
                logger.info(`📢 Dashboard announcement sent to channel ${body.channelId}`);
                sendJson(res, 200, { ok: true, messageId: sent.id });
                return;
            }

            if (pathname === '/api/dm' && req.method === 'POST') {
                const body = await readJsonBody<{ userId?: string; guildId?: string; message?: string }>(req);
                if (!body.userId || !body.message?.trim()) {
                    sendJson(res, 400, { error: 'userId and message are required.' });
                    return;
                }
                const targetUser = await client.users.fetch(body.userId).catch(() => null);
                if (!targetUser || targetUser.bot) {
                    sendJson(res, 404, { error: 'User not found or is a bot.' });
                    return;
                }
                const guildName = (body.guildId ? client.guilds.cache.get(body.guildId)?.name : null) || 'Victus Cloud';
                const embed = createEmbed({
                    title: 'Official Server Message',
                    description: `Message from **${guildName}**:\n\n${body.message.trim()}`,
                    color: 'info',
                    banner: false,
                });
                await targetUser.send({ embeds: [embed] });
                logger.info(`📬 Dashboard DM sent to ${targetUser.tag}`);
                sendJson(res, 200, { ok: true, recipient: targetUser.tag });
                return;
            }

            if (pathname === '/api/fun/action' && req.method === 'POST') {
                const body = await readJsonBody<{
                    channelId?: string;
                    action?: FunGifAction;
                    actorTag?: string;
                    targetId?: string;
                }>(req);
                if (!body.channelId || !body.action || !body.targetId) {
                    sendJson(res, 400, { error: 'channelId, action, and targetId are required.' });
                    return;
                }
                const channel = await client.channels.fetch(body.channelId).catch(() => null);
                if (!channel || !channel.isTextBased()) {
                    sendJson(res, 404, { error: 'Target channel not found.' });
                    return;
                }
                const gifUrl = await getRandomFunGif(body.action);
                const verbMap: Record<FunGifAction, string> = {
                    slap: `**<@${body.targetId}>** was slapped!`,
                    punch: `**<@${body.targetId}>** took a punch!`,
                    murder: `**<@${body.targetId}>** was dramatically eliminated!`,
                    kiss: `**<@${body.targetId}>** received a kiss!`,
                    marry: `**<@${body.targetId}>** just got a marriage ceremony!`,
                };
                const container = ComponentsV2.baseContainer(
                    body.action === 'murder' ? ComponentsV2.Accents.danger : body.action === 'marry' ? ComponentsV2.Accents.success : ComponentsV2.Accents.info
                )
                    .addTextDisplayComponents(ComponentsV2.text(verbMap[body.action]))
                    .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl));
                await (channel as TextBasedChannel & { send: Function }).send({
                    components: [container],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                logger.info(`🎉 Fun action "${body.action}" dispatched via Dashboard`);
                sendJson(res, 200, { ok: true, gifUrl });
                return;
            }

            if (pathname === '/api/moderation/action' && req.method === 'POST') {
                const body = await readJsonBody<{
                    guildId?: string;
                    userId?: string;
                    action?: 'timeout' | 'untimeout' | 'kick' | 'ban';
                    minutes?: number;
                    reason?: string;
                }>(req);
                if (!body.guildId || !body.userId || !body.action) {
                    sendJson(res, 400, { error: 'guildId, userId, and action are required.' });
                    return;
                }
                const guild = client.guilds.cache.get(body.guildId);
                if (!guild) {
                    sendJson(res, 404, { error: 'Guild not found.' });
                    return;
                }
                const reason = body.reason?.trim() || 'Action performed via Victus Bot Dashboard';
                if (body.action === 'ban') {
                    await guild.members.ban(body.userId, { reason });
                } else {
                    const member = await guild.members.fetch(body.userId).catch(() => null);
                    if (!member) {
                        sendJson(res, 404, { error: 'Member not found in guild.' });
                        return;
                    }
                    if (body.action === 'kick') await member.kick(reason);
                    else if (body.action === 'timeout') await member.timeout(Math.max(1, body.minutes || 10) * 60_000, reason);
                    else if (body.action === 'untimeout') await member.timeout(null, reason);
                }
                logger.info(`🛡️ Moderation "${body.action}" applied to ${body.userId} in ${guild.name}`);
                sendJson(res, 200, { ok: true });
                return;
            }

            const automodMatch = pathname.match(/^\/api\/guilds\/(\d+)\/automod$/);
            if (automodMatch) {
                const guildId = automodMatch[1];
                if (req.method === 'GET') {
                    const cfg = await automodSettings.get(guildId);
                    sendJson(res, 200, { config: cfg });
                    return;
                }
                if (req.method === 'POST') {
                    const body = await readJsonBody<{ updates?: any; reset?: boolean }>(req);
                    const cfg = body.reset
                        ? await automodSettings.reset(guildId)
                        : await automodSettings.set(guildId, body.updates || {});
                    logger.info(`🛡️ Updated AutoMod config for guild ${guildId} via Dashboard`);
                    sendJson(res, 200, { ok: true, config: cfg });
                    return;
                }
            }

            const antinukeMatch = pathname.match(/^\/api\/guilds\/(\d+)\/antinuke$/);
            if (antinukeMatch) {
                const guildId = antinukeMatch[1];
                if (req.method === 'GET') {
                    const cfg = await antiNukeSettings.get(guildId);
                    sendJson(res, 200, { config: cfg });
                    return;
                }
                if (req.method === 'POST') {
                    const body = await readJsonBody<{ updates?: any }>(req);
                    const cfg = await antiNukeSettings.set(guildId, body.updates || {});
                    logger.info(`🔒 Updated Anti-Nuke config for guild ${guildId} via Dashboard`);
                    sendJson(res, 200, { ok: true, config: cfg });
                    return;
                }
            }

            const ticketsMatch = pathname.match(/^\/api\/guilds\/(\d+)\/tickets$/);
            if (ticketsMatch) {
                const guildId = ticketsMatch[1];
                if (req.method === 'GET') {
                    const [dbSettings, categories] = await Promise.all([
                        supabase.isAvailable() ? supabase.getBotSettings(guildId).catch(() => null) : Promise.resolve(null),
                        supabase.isAvailable() ? supabase.getAllTicketCategories(guildId).catch(() => []) : Promise.resolve([]),
                    ]);
                    sendJson(res, 200, {
                        settings: {
                            ticket_panel_channel_id: dbSettings?.ticket_panel_channel_id || '',
                            ticket_parent_category_id: dbSettings?.ticket_parent_category_id || '',
                            ticket_archive_channel_id: dbSettings?.ticket_archive_channel_id || '',
                            log_channel_id: dbSettings?.log_channel_id || '',
                            ticket_staff_role_ids: dbSettings?.ticket_staff_role_ids || [],
                            ticket_admin_role_ids: dbSettings?.ticket_admin_role_ids || [],
                            ticket_allow_user_close: dbSettings?.ticket_allow_user_close ?? true,
                            ticket_allow_user_reopen: dbSettings?.ticket_allow_user_reopen ?? true,
                        },
                        categories: categories || [],
                    });
                    return;
                }
                if (req.method === 'POST') {
                    if (!supabase.isAvailable()) {
                        sendJson(res, 503, { error: 'Supabase is required for ticket settings.' });
                        return;
                    }
                    const body = await readJsonBody<Record<string, any>>(req);
                    await supabase.updateBotSettings(guildId, {
                        ticket_panel_channel_id: body.ticket_panel_channel_id || null,
                        ticket_parent_category_id: body.ticket_parent_category_id || null,
                        ticket_archive_channel_id: body.ticket_archive_channel_id || null,
                        log_channel_id: body.log_channel_id || null,
                        ticket_staff_role_ids: Array.isArray(body.ticket_staff_role_ids) ? body.ticket_staff_role_ids : undefined,
                        ticket_admin_role_ids: Array.isArray(body.ticket_admin_role_ids) ? body.ticket_admin_role_ids : undefined,
                        ticket_allow_user_close: typeof body.ticket_allow_user_close === 'boolean' ? body.ticket_allow_user_close : undefined,
                        ticket_allow_user_reopen: typeof body.ticket_allow_user_reopen === 'boolean' ? body.ticket_allow_user_reopen : undefined,
                    });
                    logger.info(`🎫 Updated Ticket settings for guild ${guildId} via Dashboard`);
                    sendJson(res, 200, { ok: true });
                    return;
                }
            }

            const ticketCatMatch = pathname.match(/^\/api\/guilds\/(\d+)\/tickets\/categories$/);
            if (ticketCatMatch && req.method === 'POST') {
                const guildId = ticketCatMatch[1];
                if (!supabase.isAvailable()) {
                    sendJson(res, 503, { error: 'Supabase is required for ticket categories.' });
                    return;
                }
                const body = await readJsonBody<{
                    action?: 'create' | 'toggle' | 'delete';
                    id?: string;
                    name?: string;
                    emoji?: string;
                    description?: string;
                    is_enabled?: boolean;
                }>(req);
                if (body.action === 'create' && body.name?.trim()) {
                    await supabase.createTicketCategory({
                        guild_id: guildId,
                        name: body.name.trim(),
                        emoji: body.emoji?.trim() || '🎫',
                        description: body.description?.trim() || 'Support ticket category',
                    });
                } else if (body.action === 'toggle' && body.id) {
                    await supabase.updateTicketCategory(body.id, { enabled: Boolean(body.is_enabled) });
                } else if (body.action === 'delete' && body.id) {
                    await supabase.deleteTicketCategory(body.id);
                }
                const categories = await supabase.getAllTicketCategories(guildId).catch(() => []);
                sendJson(res, 200, { ok: true, categories });
                return;
            }

            const ticketPanelPostMatch = pathname.match(/^\/api\/guilds\/(\d+)\/tickets\/panel$/);
            if (ticketPanelPostMatch && req.method === 'POST') {
                const guildId = ticketPanelPostMatch[1];
                const body = await readJsonBody<{ channelId?: string }>(req);
                const dbSettings = supabase.isAvailable() ? await supabase.getBotSettings(guildId).catch(() => null) : null;
                const targetId = body.channelId || dbSettings?.ticket_panel_channel_id;
                if (!targetId) {
                    sendJson(res, 400, { error: 'Select a Ticket Panel channel first.' });
                    return;
                }
                const channel = await client.channels.fetch(targetId).catch(() => null);
                if (!channel || !channel.isTextBased()) {
                    sendJson(res, 404, { error: 'Ticket panel channel not found.' });
                    return;
                }
                const categories = await supabase.getTicketCategories(guildId).catch(() => []);
                if (!categories.length) {
                    sendJson(res, 400, { error: 'Create & enable at least one ticket category first.' });
                    return;
                }
                const panel = createTicketPanel(categories);
                await (channel as any).send({
                    components: [panel],
                    flags: (ComponentsV2 as any).IS_COMPONENTS_V2,
                });
                logger.info(`🎫 Posted Ticket Panel in channel ${targetId} via Dashboard`);
                sendJson(res, 200, { ok: true });
                return;
            }

            const extrasMatch = pathname.match(/^\/api\/guilds\/(\d+)\/extras$/);
            if (extrasMatch) {
                const guildId = extrasMatch[1];
                if (req.method === 'GET') {
                    const [welcome, audit, warn, levelChannelId] = await Promise.all([
                        welcomeSettings.get(guildId),
                        auditLogSettings.get(guildId),
                        warnSettings.get(guildId),
                        levelSettings.getChannelId(guildId),
                    ]);
                    sendJson(res, 200, { welcome, audit, warn, levelChannelId });
                    return;
                }
                if (req.method === 'POST') {
                    const body = await readJsonBody<{ welcome?: any; audit?: any; warn?: any; levelChannelId?: string }>(req);
                    if (body.welcome) await welcomeSettings.set(guildId, body.welcome);
                    if (body.audit) await auditLogSettings.set(guildId, body.audit);
                    if (body.warn) await warnSettings.set(guildId, body.warn);
                    if (typeof body.levelChannelId === 'string' && body.levelChannelId.trim()) {
                        await levelSettings.setChannelId(guildId, body.levelChannelId.trim());
                    }
                    logger.info(`⚙️ Updated Welcome/Audit/Warn/Level configs for guild ${guildId} via Dashboard`);
                    sendJson(res, 200, { ok: true });
                    return;
                }
            }

            const guildSettingsMatch = pathname.match(/^\/api\/guilds\/(\d+)\/settings$/);
            if (guildSettingsMatch) {
                const guildId = guildSettingsMatch[1];
                if (req.method === 'GET') {
                    const [prefix, aiChannelId, suggestionChannelId, dbSettings] = await Promise.all([
                        localSettings.getPrefix(guildId),
                        localSettings.getAiChannelId(guildId),
                        localSettings.getSuggestionChannelId(guildId),
                        supabase.isAvailable() ? supabase.getBotSettings(guildId).catch(() => null) : Promise.resolve(null),
                    ]);
                    sendJson(res, 200, {
                        guildId,
                        prefix: prefix || '!',
                        aiChannelId: aiChannelId || dbSettings?.ai_channel_id || '',
                        suggestionChannelId: suggestionChannelId || dbSettings?.suggestion_channel_id || '',
                        moderationEnabled: Boolean(dbSettings?.moderation_enabled),
                    });
                    return;
                }
                if (req.method === 'POST') {
                    const body = await readJsonBody<{
                        prefix?: string;
                        aiChannelId?: string | null;
                        suggestionChannelId?: string | null;
                    }>(req);
                    if (typeof body.prefix === 'string') {
                        await localSettings.setPrefix(guildId, body.prefix.trim() || '!');
                    }
                    if (body.aiChannelId !== undefined) {
                        await localSettings.setAiChannelId(guildId, body.aiChannelId || null);
                    }
                    if (body.suggestionChannelId !== undefined) {
                        await localSettings.setSuggestionChannelId(guildId, body.suggestionChannelId || null);
                    }
                    logger.info(`⚙️ Updated settings for guild ${guildId} via Dashboard`);
                    sendJson(res, 200, { ok: true });
                    return;
                }
            }

            if (pathname === '/api/servers' && req.method === 'GET') {
                const servers = await listPterodactylServers();
                sendJson(res, 200, {
                    configured: Boolean(config.pterodactyl.url),
                    powerConfigured: pterodactyl.isPowerConfigured(),
                    servers,
                });
                return;
            }

            const resourcesMatch = pathname.match(/^\/api\/servers\/([^/]+)\/resources$/);
            if (resourcesMatch && req.method === 'GET') {
                const serverId = decodeURIComponent(resourcesMatch[1]);
                const resources = await pterodactyl.getServerResources(serverId);
                sendJson(res, 200, resources);
                return;
            }

            const powerMatch = pathname.match(/^\/api\/servers\/([^/]+)\/power$/);
            if (powerMatch && req.method === 'POST') {
                const serverId = decodeURIComponent(powerMatch[1]);
                const body = await readJsonBody<{ signal?: PowerSignal }>(req);
                const signal = body.signal;
                if (!signal || !['start', 'stop', 'restart', 'kill'].includes(signal)) {
                    sendJson(res, 400, { error: 'Invalid power signal.' });
                    return;
                }
                await pterodactyl.sendPowerSignal(serverId, signal);
                logger.info(`🖥️ Sent power signal "${signal}" to server ${serverId} via Dashboard`);
                sendJson(res, 200, { ok: true });
                return;
            }

            const cmdMatch = pathname.match(/^\/api\/servers\/([^/]+)\/command$/);
            if (cmdMatch && req.method === 'POST') {
                const serverId = decodeURIComponent(cmdMatch[1]);
                const body = await readJsonBody<{ command?: string }>(req);
                if (!body.command?.trim()) {
                    sendJson(res, 400, { error: 'command is required.' });
                    return;
                }
                await pterodactyl.sendCommand(serverId, body.command.trim());
                logger.info(`⌨️ Sent console command to server ${serverId} via Dashboard`);
                sendJson(res, 200, { ok: true });
                return;
            }

            if (pathname === '/api/music' && req.method === 'GET') {
                sendJson(res, 200, {
                    nodes: buildOverview(client).integrations.lavalinkNodes,
                    players: serializePlayers(client),
                });
                return;
            }

            if (pathname === '/api/music/discover' && req.method === 'GET') {
                if (cachedDiscoverShelves && Date.now() < cachedDiscoverShelves.expiresAt) {
                    sendJson(res, 200, { shelves: cachedDiscoverShelves.shelves });
                    return;
                }
                const node = [...(client.lavalink?.nodeManager?.nodes?.values() ?? [])].find((n) => Boolean((n as any).connected));
                if (!node) {
                    sendJson(res, 200, { shelves: [] });
                    return;
                }
                const queries = [
                    { title: 'Cosy & Focus Mixes', q: 'lofi chill study beats' },
                    { title: 'Popular in Discord Voice', q: 'top hits acoustic chill' },
                ];
                const shelves = await Promise.all(
                    queries.map(async (item) => {
                        try {
                            const r = await node.search({ query: `${config.lavalink.defaultSource || 'ytsearch'}:${item.q}` }, client.user);
                            const tracks = (r?.tracks || []).slice(0, 8).map((t) => ({
                                title: t.info.title,
                                author: t.info.author,
                                duration: t.info.duration,
                                uri: t.info.uri,
                                artworkUrl: t.info.artworkUrl || null,
                            }));
                            return { title: item.title, tracks };
                        } catch {
                            return { title: item.title, tracks: [] };
                        }
                    })
                );
                cachedDiscoverShelves = { expiresAt: Date.now() + 10 * 60_000, shelves };
                sendJson(res, 200, { shelves });
                return;
            }

            if (pathname === '/api/music/lyrics' && req.method === 'GET') {
                const rawTitle = (url.searchParams.get('title') || '').trim();
                const rawArtist = (url.searchParams.get('artist') || '').trim();
                const durationMs = Number(url.searchParams.get('duration') || '0');
                if (!rawTitle) {
                    sendJson(res, 400, { error: 'title is required.' });
                    return;
                }

                const cleanLyricsParts = (titleIn: string, artistIn: string) => {
                    let t = titleIn
                        .replace(/\[[^\]]*(official|lyrics?|audio|video|mv|hd|4k|hq|visualizer|live|remaster|sped up|slowed)[^\]]*\]/gi, '')
                        .replace(/\([^)]*(official|lyrics?|audio|video|mv|hd|4k|hq|visualizer|live|remaster|sped up|slowed)[^)]*\)/gi, '')
                        .replace(/\s*\|\s*.*$/, '')
                        .replace(/\s+/g, ' ')
                        .trim();
                    let a = artistIn
                        .replace(/\s*-\s*Topic$/i, '')
                        .replace(/VEVO$/i, '')
                        .replace(/\s+Official$/i, '')
                        .replace(/\s+/g, ' ')
                        .trim();

                    // If YouTube title is "Artist - Song Name", split cleanly
                    const dashIdx = t.indexOf(' - ');
                    if (dashIdx > 1 && dashIdx < t.length - 3) {
                        const left = t.slice(0, dashIdx).trim();
                        const right = t.slice(dashIdx + 3).trim();
                        if (!a || a.toLowerCase().includes('various') || left.toLowerCase() === a.toLowerCase() || !t.toLowerCase().includes(a.toLowerCase())) {
                            if (!a || left.toLowerCase().includes(a.toLowerCase()) || a.toLowerCase().includes(left.toLowerCase()) || right.length >= 2) {
                                if (!a) a = left;
                                t = right;
                            }
                        }
                    }

                    // Remove trailing feat./ft. for cleaner title matching
                    const noFeatTitle = t
                        .replace(/\s*[\(\[]?(?:feat\.?|ft\.?|featuring)\s+[^)\]]+[\)\]]?/gi, '')
                        .replace(/\s+/g, ' ')
                        .trim();

                    return { title: noFeatTitle || t || titleIn, fullTitle: t || titleIn, artist: a };
                };

                const cleaned = cleanLyricsParts(rawTitle, rawArtist);
                const cacheKey = `${cleaned.title.toLowerCase()}::${cleaned.artist.toLowerCase()}`;
                const gCache = (globalThis as any).__victusLyricsCache as Map<string, { syncedLyrics: string; plainLyrics: string; source: string; expiresAt: number }> | undefined;
                const lyricsCache = gCache || ((globalThis as any).__victusLyricsCache = new Map());
                const hit = lyricsCache.get(cacheKey);
                if (hit && Date.now() < hit.expiresAt) {
                    sendJson(res, 200, { syncedLyrics: hit.syncedLyrics, plainLyrics: hit.plainLyrics, source: hit.source });
                    return;
                }

                const headers = { 'User-Agent': 'VictusBotDashboard/1.1 (https://victuscloud.xyz)' };
                let syncedLyrics = '';
                let plainLyrics = '';
                let source = 'none';

                const tryLrclibSearch = async (qs: string) => {
                    try {
                        const r = await fetch(`https://lrclib.net/api/search?${qs}`, {
                            headers,
                            signal: AbortSignal.timeout(4500),
                        });
                        if (!r.ok) return null;
                        const items = (await r.json()) as Array<{ syncedLyrics?: string; plainLyrics?: string }>;
                        if (!Array.isArray(items) || !items.length) return null;
                        return items.find((x) => Boolean(x.syncedLyrics)) || items.find((x) => Boolean(x.plainLyrics)) || null;
                    } catch {
                        return null;
                    }
                };

                try {
                    // 1) Exact /api/get when artist + title exist
                    if (cleaned.title && cleaned.artist) {
                        const params = new URLSearchParams({
                            track_name: cleaned.title,
                            artist_name: cleaned.artist,
                        });
                        if (durationMs > 1000) params.set('duration', String(Math.round(durationMs / 1000)));
                        const exact = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
                            headers,
                            signal: AbortSignal.timeout(3500),
                        }).catch(() => null);
                        if (exact?.ok) {
                            const item = (await exact.json()) as { syncedLyrics?: string; plainLyrics?: string };
                            syncedLyrics = item.syncedLyrics || '';
                            plainLyrics = item.plainLyrics || '';
                            if (syncedLyrics || plainLyrics) source = 'lrclib-exact';
                        }
                    }

                    // 2) Structured search (track_name + artist_name)
                    if (!syncedLyrics && !plainLyrics && cleaned.artist) {
                        const m = await tryLrclibSearch(new URLSearchParams({ track_name: cleaned.title, artist_name: cleaned.artist }).toString());
                        if (m) {
                            syncedLyrics = m.syncedLyrics || '';
                            plainLyrics = m.plainLyrics || '';
                            source = 'lrclib-structured';
                        }
                    }

                    // 3) Free-text search (title + artist, then title-only)
                    if (!syncedLyrics && !plainLyrics) {
                        const m =
                            (await tryLrclibSearch(`q=${encodeURIComponent(`${cleaned.title} ${cleaned.artist}`.trim())}`)) ||
                            (await tryLrclibSearch(`q=${encodeURIComponent(cleaned.title)}`));
                        if (m) {
                            syncedLyrics = m.syncedLyrics || '';
                            plainLyrics = m.plainLyrics || '';
                            source = 'lrclib-search';
                        }
                    }

                    // 4) Fallback to lyrics.ovh for plain lyrics
                    if (!syncedLyrics && !plainLyrics && cleaned.artist) {
                        const ovh = await fetch(
                            `https://api.lyrics.ovh/v1/${encodeURIComponent(cleaned.artist)}/${encodeURIComponent(cleaned.title)}`,
                            { signal: AbortSignal.timeout(4000) }
                        ).catch(() => null);
                        if (ovh?.ok) {
                            const data = (await ovh.json()) as { lyrics?: string };
                            if (data?.lyrics?.trim()) {
                                plainLyrics = data.lyrics.trim();
                                source = 'lyrics.ovh';
                            }
                        }
                    }
                } catch {
                    // handled below with empty result
                }

                lyricsCache.set(cacheKey, {
                    syncedLyrics,
                    plainLyrics,
                    source,
                    expiresAt: Date.now() + (syncedLyrics || plainLyrics ? 30 * 60_000 : 2 * 60_000),
                });
                sendJson(res, 200, { syncedLyrics, plainLyrics, source });
                return;
            }

            if (pathname === '/api/poll/create' && req.method === 'POST') {
                const body = await readJsonBody<{ channelId?: string; question?: string; options?: string[]; hours?: number }>(req);
                const opts = (body.options || []).map((o) => o.trim()).filter(Boolean).slice(0, 10);
                if (!body.channelId || !body.question?.trim() || opts.length < 2) {
                    sendJson(res, 400, { error: 'channelId, question, and at least 2 options are required.' });
                    return;
                }
                const channel = await client.channels.fetch(body.channelId).catch(() => null);
                if (!channel || !channel.isTextBased()) {
                    sendJson(res, 404, { error: 'Target channel not found.' });
                    return;
                }
                const sent = await (channel as TextBasedChannel & { send: Function }).send({
                    poll: {
                        question: { text: body.question.trim().slice(0, 300) },
                        answers: opts.map((text) => ({ text: text.slice(0, 55) })),
                        duration: Math.min(168, Math.max(1, body.hours || 24)),
                        allowMultiselect: false,
                    },
                });
                logger.info(`📊 Dashboard created Discord poll in channel ${body.channelId}`);
                sendJson(res, 200, { ok: true, messageId: sent.id });
                return;
            }

            if (pathname === '/api/giveaway/create' && req.method === 'POST') {
                const body = await readJsonBody<{ channelId?: string; prize?: string; winners?: number; durationMinutes?: number; note?: string }>(req);
                if (!body.channelId || !body.prize?.trim()) {
                    sendJson(res, 400, { error: 'channelId and prize are required.' });
                    return;
                }
                const channel = await client.channels.fetch(body.channelId).catch(() => null);
                if (!channel || !channel.isTextBased()) {
                    sendJson(res, 404, { error: 'Target channel not found.' });
                    return;
                }
                const mins = Math.max(1, body.durationMinutes || 60);
                const endsUnix = Math.floor((Date.now() + mins * 60_000) / 1000);
                const winners = Math.max(1, Math.min(20, body.winners || 1));
                const embed = createEmbed({
                    title: `🎉 Giveaway: ${body.prize.trim()}`,
                    description: `${body.note?.trim() ? body.note.trim() + '\n\n' : ''}React with 🎉 to enter!\n**Winners:** ${winners}\n**Ends:** <t:${endsUnix}:R>`,
                    color: 'primary',
                    banner: false,
                });
                const sent = await (channel as TextBasedChannel & { send: Function }).send({ embeds: [embed] });
                await sent.react('🎉').catch(() => undefined);
                logger.info(`🎁 Dashboard launched giveaway "${body.prize}" in ${body.channelId}`);
                sendJson(res, 200, { ok: true, messageId: sent.id });
                return;
            }

            if (pathname === '/api/leaderboard' && req.method === 'GET') {
                const guildId = url.searchParams.get('guildId') || client.guilds.cache.first()?.id || '';
                const guild = guildId ? client.guilds.cache.get(guildId) : null;

                const resolveName = (p: any) =>
                    p?.display_name || p?.username || [p?.first_name, p?.last_name].filter(Boolean).join(' ') || 'Member';

                const [coinsRes, xpRes, messagesRaw, voiceRaw, gtnRaw, invitesRes, bossState] = await Promise.all([
                    supabase.isAvailable()
                        ? supabase.client
                            .from('profiles')
                            .select('id, username, display_name, first_name, last_name, total_cp')
                            .order('total_cp', { ascending: false })
                            .limit(25)
                            .then((r) => r.data || [], () => [])
                        : Promise.resolve([]),
                    supabase.isAvailable()
                        ? supabase.client
                            .from('profiles')
                            .select('id, username, display_name, first_name, last_name, total_xp')
                            .order('total_xp', { ascending: false })
                            .limit(25)
                            .then((r) => r.data || [], () => [])
                        : Promise.resolve([]),
                    guildId ? memberStatsService.getTopMessages(guildId, 25).catch(() => []) : Promise.resolve([]),
                    guildId ? memberStatsService.getTopVoice(guildId, 25).catch(() => []) : Promise.resolve([]),
                    guildId ? gtnService.getTopWinners(guildId, 25).catch(() => []) : Promise.resolve([]),
                    guild ? inviteService.getLeaderboardPage(guild, 1, 25).catch(() => null) : Promise.resolve(null),
                    worldBossService.getState().catch(() => null),
                ]);

                const memberTag = (userId: string) => {
                    const m = guild?.members.cache.get(userId);
                    return m ? m.displayName : `User ${userId.slice(-4)}`;
                };

                sendJson(res, 200, {
                    coins: (coinsRes || []).map((row: any, idx: number) => ({
                        rank: idx + 1,
                        username: resolveName(row),
                        value: `${Number(row.total_cp || 0).toLocaleString()} Coins`,
                    })),
                    xp: (xpRes || []).map((row: any, idx: number) => {
                        const xp = Number(row.total_xp || 0);
                        const lp = getLevelProgress(xp);
                        return {
                            rank: idx + 1,
                            username: resolveName(row),
                            value: `${xp.toLocaleString()} XP · Lv.${lp.level} (${lp.tier.name})`,
                        };
                    }),
                    messages: (messagesRaw || []).map((row: any, idx: number) => ({
                        rank: idx + 1,
                        username: memberTag(row.userId),
                        value: `${Number(row.count ?? row.messageCount ?? 0).toLocaleString()} msgs`,
                    })),
                    voice: (voiceRaw || []).map((row: any, idx: number) => {
                        const mins = Number(row.minutes ?? row.voiceMinutes ?? 0);
                        const h = Math.floor(mins / 60);
                        const m = mins % 60;
                        return {
                            rank: idx + 1,
                            username: memberTag(row.userId),
                            value: h > 0 ? `${h}h ${m}m` : `${m}m`,
                        };
                    }),
                    gtn: (gtnRaw || []).map((row: any, idx: number) => ({
                        rank: idx + 1,
                        username: memberTag(row.userId),
                        value: `${Number(row.wins || 0)} wins`,
                    })),
                    invites: (invitesRes?.entries || []).map((row: any, idx: number) => ({
                        rank: row.rank || idx + 1,
                        username: memberTag(row.userId),
                        value: `${row.regular ?? row.total ?? 0} invites (${row.coins ?? 0} coins)`,
                    })),
                    boss: bossState?.boss
                        ? {
                            type: bossState.boss.boss_type,
                            hp: bossState.boss.current_hp,
                            maxHp: bossState.boss.max_hp,
                            poolCoins: bossState.boss.pool_coins,
                            status: bossState.boss.status,
                            participants: Object.keys(bossState.boss.participants_json || {}).length,
                        }
                        : null,
                });
                return;
            }

            if (pathname === '/api/music/search' && req.method === 'POST') {
                const body = await readJsonBody<{ guildId?: string; query?: string; source?: string }>(req);
                const query = (body.query || '').trim();
                const guildId = body.guildId || client.guilds.cache.first()?.id;
                if (!query || !guildId) {
                    sendJson(res, 400, { error: 'guildId and query are required.' });
                    return;
                }
                const lavalink = client.lavalink;
                const node = [...(lavalink?.nodeManager?.nodes?.values() ?? [])].find((n) => Boolean((n as any).connected));
                if (!node) {
                    sendJson(res, 503, { error: 'No Lavalink audio node connected.' });
                    return;
                }
                const isUrl = /^https?:\/\//i.test(query);
                const searchStr = isUrl ? query : `${body.source || config.lavalink.defaultSource || 'ytsearch'}:${query}`;
                const result = await node.search({ query: searchStr }, client.user);
                const tracks = (result?.tracks || []).slice(0, 10).map((t) => ({
                    title: t.info.title,
                    author: t.info.author,
                    duration: t.info.duration,
                    uri: t.info.uri,
                    artworkUrl: t.info.artworkUrl || null,
                    identifier: t.info.identifier,
                    sourceName: t.info.sourceName,
                }));
                sendJson(res, 200, { loadType: result?.loadType || 'empty', tracks });
                return;
            }

            if (pathname === '/api/music/play' && req.method === 'POST') {
                const body = await readJsonBody<{
                    guildId?: string;
                    voiceChannelId?: string;
                    textChannelId?: string;
                    query?: string;
                    fallbackQuery?: string;
                    source?: string;
                }>(req);
                if (!body.guildId || !body.query?.trim()) {
                    sendJson(res, 400, { error: 'guildId and query are required.' });
                    return;
                }
                const player = await ensurePlayerForGuild(client, body.guildId, body.voiceChannelId, body.textChannelId);
                const query = body.query.trim();
                const isUrl = /^https?:\/\//i.test(query);
                let resSearch = await player.search(
                    isUrl ? { query } : { query, source: (body.source || config.lavalink.defaultSource) as any },
                    client.user
                ).catch(() => null);

                // Automatic fallback if direct YouTube URL load fails or returns empty
                if (!resSearch?.tracks?.length || resSearch.loadType === 'empty' || resSearch.loadType === 'error') {
                    let fb = (body.fallbackQuery || '').trim();
                    if (!fb && isUrl && /youtube\.com|youtu\.be/i.test(query)) {
                        try {
                            const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(query)}&format=json`, {
                                signal: AbortSignal.timeout(3000),
                            });
                            if (oe.ok) {
                                const meta = (await oe.json()) as { title?: string; author_name?: string };
                                fb = `${meta.title || ''} ${meta.author_name || ''}`.trim();
                            }
                        } catch {}
                    }
                    const searchTerm = fb || (!isUrl ? query : '');
                    if (searchTerm) {
                        for (const src of ['ytsearch', 'scsearch', 'ytmsearch'] as const) {
                            const attempt = await player.search({ query: searchTerm, source: src as any }, client.user).catch(() => null);
                            if (attempt?.tracks?.length && attempt.loadType !== 'empty' && attempt.loadType !== 'error') {
                                resSearch = attempt;
                                break;
                            }
                        }
                    }
                }

                if (!resSearch?.tracks?.length || resSearch.loadType === 'empty' || resSearch.loadType === 'error') {
                    const reason = (resSearch as any)?.exception?.message;
                    sendJson(res, 404, { error: reason ? `Lavalink error: ${reason}` : `No tracks found for "${query}".` });
                    return;
                }
                const toAdd = resSearch.loadType === 'playlist' ? resSearch.tracks : [resSearch.tracks[0]];
                await player.queue.add(toAdd);
                if (!player.playing && !player.paused) {
                    await player.play();
                }
                logger.info(`🎵 Dashboard queued "${toAdd[0].info.title}" in guild ${body.guildId}`);
                sendJson(res, 200, {
                    ok: true,
                    addedCount: toAdd.length,
                    track: {
                        title: toAdd[0].info.title,
                        author: toAdd[0].info.author,
                        duration: toAdd[0].info.duration,
                        uri: toAdd[0].info.uri,
                        artworkUrl: toAdd[0].info.artworkUrl || null,
                    },
                    players: serializePlayers(client),
                });
                return;
            }

            if (pathname === '/api/music/control' && req.method === 'POST') {
                const body = await readJsonBody<{
                    guildId?: string;
                    action?: 'pause' | 'resume' | 'skip' | 'previous' | 'stop' | 'volume' | 'shuffle' | 'loop' | 'seek' | 'remove' | 'clear';
                    volume?: number;
                    repeatMode?: 'off' | 'track' | 'queue';
                    positionMs?: number;
                    index?: number;
                }>(req);
                if (!body.guildId || !body.action) {
                    sendJson(res, 400, { error: 'guildId and action are required.' });
                    return;
                }
                const player = client.lavalink?.players?.get(body.guildId);
                if (!player) {
                    sendJson(res, 404, { error: 'No active music player in that guild.' });
                    return;
                }
                if (body.action === 'pause') await player.pause();
                else if (body.action === 'resume') await player.resume();
                else if (body.action === 'skip') await player.skip();
                else if (body.action === 'previous') await player.play({ clientTrack: await player.queue.shiftPrevious() } as any).catch(() => undefined);
                else if (body.action === 'stop') await player.destroy();
                else if (body.action === 'shuffle') await player.queue.shuffle();
                else if (body.action === 'clear') player.queue.tracks.splice(0, player.queue.tracks.length);
                else if (body.action === 'remove' && typeof body.index === 'number') {
                    await player.queue.remove(body.index);
                } else if (body.action === 'loop' && body.repeatMode) {
                    await player.setRepeatMode(body.repeatMode);
                } else if (body.action === 'seek' && typeof body.positionMs === 'number') {
                    await player.seek(Math.max(0, body.positionMs));
                } else if (body.action === 'volume' && typeof body.volume === 'number') {
                    await player.setVolume(Math.min(100, Math.max(0, Math.round(body.volume))));
                }
                sendJson(res, 200, { ok: true, players: serializePlayers(client) });
                return;
            }

            if (pathname === '/api/ai/ask' && req.method === 'POST') {
                const body = await readJsonBody<{ question?: string }>(req);
                const question = (body.question || '').trim();
                if (!question) {
                    sendJson(res, 400, { error: 'question is required.' });
                    return;
                }
                if (!victusAiConfigured()) {
                    sendJson(res, 400, { error: 'AI is not configured (set OPENROUTER_API_KEY in bot .env).' });
                    return;
                }
                const answer = await groqAi.askVictus(question, {
                    discordTag: 'Dashboard#0000',
                    discordId: 'dashboard',
                    linked: true,
                    publicReply: false,
                });
                sendJson(res, 200, { answer });
                return;
            }

            if (pathname === '/api/logs' && req.method === 'GET') {
                sendJson(res, 200, { logs: getRecentLogs() });
                return;
            }

            sendJson(res, 404, { error: 'Endpoint not found' });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            logger.error(`Dashboard API error (${pathname}): ${msg}`);
            sendJson(res, 500, { error: msg });
        }
    });

    const wss = new WebSocketServer({ noServer: true });
    const clients = new Set<WebSocket>();

    server.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        if (url.pathname !== '/ws') {
            socket.destroy();
            return;
        }
        const provided = extractBearer(req, url);
        if (!safeTokenMatch(provided, token)) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit('connection', ws, req);
        });
    });

    wss.on('connection', (ws) => {
        clients.add(ws);
        ws.send(JSON.stringify({ type: 'init', logs: getRecentLogs(), overview: buildOverview(client) }));
        ws.on('close', () => clients.delete(ws));
    });

    subscribeLogs((entry) => {
        if (clients.size === 0) return;
        const payload = JSON.stringify({ type: 'log', entry });
        for (const ws of clients) {
            if (ws.readyState === ws.OPEN) ws.send(payload);
        }
    });

    const telemetryInterval = setInterval(() => {
        if (clients.size === 0) return;
        const payload = JSON.stringify({ type: 'telemetry', overview: buildOverview(client) });
        for (const ws of clients) {
            if (ws.readyState === ws.OPEN) ws.send(payload);
        }
    }, 3000);
    telemetryInterval.unref?.();

    await new Promise<void>((resolve) => {
        server.listen(port, host, () => {
            logger.info(`🖥️ Dashboard Bridge listening on http://${host}:${port} (Token file: data/dashboard-token.json)`);
            resolve();
        });
        server.on('error', (err) => {
            logger.error(`Failed to start Dashboard Bridge on ${host}:${port}:`, err);
            resolve();
        });
    });

    serverInstance = server;
    wssInstance = wss;
}
