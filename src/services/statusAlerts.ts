import { EmbedBuilder, type Client, type Guild, type GuildMember } from 'discord.js';
import { join } from 'node:path';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { VICTUS_STAFF_ROLE_ID } from '../utils/staffAuth.js';
import { safeServiceText, serviceStatusFeed, STATUS_PAGE } from './serviceStatus.js';
import { dispatchStatusTick, FileAlertStore, type AlertNotice } from './statusAlertState.js';

const BASE_INTERVAL = 60_000;
let started = false;

export function statusAlertEmbed(notices: AlertNotice[]): EmbedBuilder {
    const down = notices.filter(n => n.kind === 'down');
    const recovered = notices.filter(n => n.kind === 'recovered');
    const section = (label: string, items: AlertNotice[]) => items.length
       ? '**' + label + '**\n' + items.map(n => '• **' + safeServiceText(n.name.slice(0, 70)) + '** — <t:' + Math.floor(n.at / 1000) + ':R>').join('\n')
       : '';
    return new EmbedBuilder()
        .setTitle(down.length ? '🚨 Victus Cloud • Service incident' : '✅ Victus Cloud • Service recovered')
        .setColor(down.length ? 0xed4245 : 0x2eb67d)
        .setDescription([section('New confirmed outages', down), section('Confirmed recoveries', recovered),
            '[View live status and details](' + STATUS_PAGE + ')'].filter(Boolean).join('\n\n'))
        .setFooter({ text: 'Official uptime monitoring • Staff incident notifications' })
        .setTimestamp();
}

export function hasStaffRole(member: GuildMember, guild: Guild, roles: Set<string>): boolean {
    return member.guild.id === guild.id && !member.user.bot && [...roles].some(id => member.roles.cache.has(id));
}

/** Disabled until an operator verifies the official guild, role mapping and
 * persistent storage; never guesses staff by role name or administrator flag. */
export function startStatusAlerts(client: Client<true>): void {
    if (started || process.env.STATUS_ALERTS_ENABLED !== 'true') return;
    const guildId = config.bot.supportGuildId;
    const configured = (process.env.STATUS_ALERT_STAFF_ROLE_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
    const roleIds = new Set([VICTUS_STAFF_ROLE_ID, ...config.antigravity.staffRoleIds, ...configured]);
    if (!/^\d{17,20}$/.test(guildId) || [...roleIds].some(id => !/^\d{17,20}$/.test(id) || id === guildId)) {
        logger.warn('Service alerts disabled: invalid official guild or explicit staff role configuration.');
        return;
    }
    const dataDir = process.env.STATUS_ALERT_STATE_DIR?.trim() || join(process.cwd(), 'data');
    const store = new FileAlertStore(join(dataDir, 'service-status-' + guildId + '.json'), guildId);
    started = true;
    let warned = false;
    const tick = async () => {
        try {
            const snapshot = await serviceStatusFeed.get();
            let guild: Guild | null = null;
            await dispatchStatusTick(snapshot, {
                store,
                staff: async () => {
                    guild = await client.guilds.fetch(guildId);
                    if (guild.id !== guildId) throw new Error('Official guild mismatch');
                    const roles = await guild.roles.fetch();
                    // A missing configured role is a configuration problem, not
                    // grounds to fall back to every member or only cached members.
                    if ([...roleIds].some(id => !roles.has(id))) throw new Error('Staff role unavailable');
                    const members = await guild.members.fetch({ time: 25_000 });
                    return [...members.values()].filter(member => hasStaffRole(member, guild!, roleIds)).map(member => member.id);
                },
                isStaff: async id => {
                    if (!guild) throw new Error('Staff guild unavailable');
                    try {
                        const member = await guild.members.fetch({ user: id, force: true });
                        return hasStaffRole(member, guild, roleIds);
                    } catch (err) {
                        // Unknown Member means revoked/left. Other errors are
                        // uncertainty; leave the unclaimed DM for a later poll.
                        if ((err as { code?: number }).code === 10007) return false;
                        throw err;
                    }
                },
                send: async (id, notices) => {
                    if (!guild) throw new Error('Staff guild unavailable');
                    const member = await guild.members.fetch({ user: id, force: true });
                    if (!hasStaffRole(member, guild, roleIds)) throw new Error('Staff role changed');
                    await member.send({ embeds: [statusAlertEmbed(notices)], allowedMentions: { parse: [] } });
                },
                pause: () => new Promise(resolve => setTimeout(resolve, 500)),
                log: message => logger.info(message),
            });
            warned = false;
        } catch {
            // No raw HTTP data, secrets, stack traces, or recipient IDs in logs.
            if (!warned) logger.warn('Service alerts paused: feed, staff verification, or durable state unavailable. Will retry; no unverified DMs.');
            warned = true;
        } finally {
            // Recursive scheduling prevents concurrent polls, even when Discord is slow.
            setTimeout(() => void tick(), BASE_INTERVAL + Math.floor(Math.random() * 10_000)).unref();
        }
    };
    setTimeout(() => void tick(), Math.floor(Math.random() * 10_000)).unref();
    logger.info('Service status alert worker started (staff-only, durable incident deduplication).');
}
