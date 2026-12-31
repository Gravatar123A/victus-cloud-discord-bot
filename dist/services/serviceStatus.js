import { EmbedBuilder, escapeMarkdown } from 'discord.js';
export const STATUS_PAGE = 'https://status.victuscloud.com/status/victus';
const API_BASE = 'https://status.victuscloud.com/api/status-page';
const DEFAULT_MAX_AGE = 12 * 60_000; // The status page includes 5-minute monitors.
const CLOCK_SKEW = 60_000;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
function cleanName(v, fallback) {
    return typeof v === 'string' && v.trim() ? v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 100) : fallback;
}
// The dashboard and incident worker intentionally use the same public-facing
// inventory. These retired/diagnostic names are excluded from both; the source
// Kuma monitors and their history are not changed. Match names, not bare IDs,
// so an ID re-used for a new service does not suppress a real outage.
function isPublicBotMonitor(name) {
    const normalized = name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    return !(/^test panel(?:\b|$)/.test(normalized) || /\bsupabase\b/.test(normalized) ||
        /\bnext[ -]?cloud\b/.test(normalized) || normalized === 'victus drive');
}
function publicMonitorName(id, name) {
    return id === '3' && name.trim().toLowerCase() === 'game control panel' ? 'Victus Panel' : name;
}
function heartbeatTime(v) {
    if (typeof v !== 'string')
        return null;
    // Kuma's public API serializes UTC as "YYYY-MM-DD HH:mm:ss.SSS" without a zone.
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(v)
        ? v.replace(' ', 'T') + 'Z'
        : v;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(iso))
        return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
}
function healthFor(status) {
    switch (status) {
        case 0: return 'down';
        case 1: return 'up';
        case 2: return 'pending'; // Kuma retry/pending, not a confirmed outage.
        case 3: return 'maintenance';
        default: return 'unknown';
    }
}
export function parseServiceStatus(groupsPayload, heartbeatPayload, now = Date.now()) {
    if (!isObject(groupsPayload) || !Array.isArray(groupsPayload.publicGroupList) ||
        !isObject(heartbeatPayload) || !isObject(heartbeatPayload.heartbeatList)) {
        throw new Error('Invalid public status feed');
    }
    const monitors = [];
    const seen = new Set();
    for (const group of groupsPayload.publicGroupList) {
        if (!isObject(group) || !Array.isArray(group.monitorList))
            throw new Error('Invalid public monitor group');
        const groupName = cleanName(group.name, 'Other services');
        for (const monitor of group.monitorList) {
            if (!isObject(monitor) || !/^\d+$/.test(String(monitor.id)))
                throw new Error('Invalid public monitor');
            const id = String(monitor.id);
            const name = cleanName(monitor.name, 'Service ' + id);
            if (!isPublicBotMonitor(name) || seen.has(id))
                continue;
            seen.add(id);
            const raw = heartbeatPayload.heartbeatList[id];
            const history = Array.isArray(raw) ? raw : [];
            const malformed = history.some(point => !isObject(point) || heartbeatTime(point.time) === null);
            const points = history
                .filter(isObject)
                .map(point => ({ time: heartbeatTime(point.time), health: healthFor(point.status) }))
                .filter((point) => point.time !== null)
                .sort((a, b) => b.time - a.time);
            const latest = points[0];
            const previous = latest && points.find(p => p.time < latest.time);
            const fresh = (point) => Boolean(point && point.time <= now + CLOCK_SKEW && point.time >= now - DEFAULT_MAX_AGE);
            // Conflicting samples at an identical timestamp are ambiguous rather than a DOWN.
            const conflict = latest && points.some(p => p.time === latest.time && p.health !== latest.health);
            const prevConflict = previous && points.some(p => p.time === previous.time && p.health !== previous.health);
            const health = fresh(latest) && !conflict && !malformed ? latest.health : 'unknown';
            monitors.push({
                id,
                name: publicMonitorName(id, name),
                group: groupName,
                health,
                checkedAt: latest?.time ?? null,
                confirmed: (health === 'up' || health === 'down') && Boolean(previous && fresh(previous) && !prevConflict && previous.health === health),
            });
        }
    }
    if (!monitors.length || monitors.length > 200)
        throw new Error('Unexpected public monitor inventory');
    return { fetchedAt: now, monitors };
}
export class ServiceStatusFeed {
    fetcher;
    now;
    cached = null;
    pending = null;
    constructor(fetcher = fetch, now = Date.now) {
        this.fetcher = fetcher;
        this.now = now;
    }
    async get() {
        if (this.cached && this.now() - this.cached.fetchedAt < 15_000)
            return this.cached;
        if (this.pending)
            return this.pending;
        this.pending = this.load();
        try {
            const snapshot = await this.pending;
            this.cached = snapshot;
            return snapshot;
        }
        finally {
            this.pending = null;
        }
    }
    async load() {
        const fetchJson = async (url) => {
            const res = await this.fetcher(url, {
                signal: AbortSignal.timeout(8_000),
                redirect: 'error',
                headers: { Accept: 'application/json' },
            });
            if (!res.ok)
                throw new Error('Status feed HTTP ' + res.status);
            return res.json();
        };
        const [groups, heartbeat] = await Promise.all([
            fetchJson(API_BASE + '/victus'),
            fetchJson(API_BASE + '/heartbeat/victus'),
        ]);
        return parseServiceStatus(groups, heartbeat, this.now());
    }
}
export const serviceStatusFeed = new ServiceStatusFeed();
const HEALTH_LABEL = {
    up: '🟢 Operational', down: '🔴 Down', pending: '🟡 Checking / degraded',
    maintenance: '🛠️ Maintenance', unknown: '⚪ Unknown / stale',
};
export function safeServiceText(name) {
    return escapeMarkdown(name).replace(/@/g, '@\u200b');
}
const EMBED_TITLE = '◈  VICTUS CLOUD  •  LIVE STATUS';
const COVERAGE_FOOTER = 'Official Uptime Kuma • Filtered public coverage • Drive feature and unlisted individual nodes not separately verified.';
const GROUP_ICON = {
    website: '🌐', panels: '🎛️', 'api & infra': '⚙️', bots: '🤖',
};
function groupHeading(group, total) {
    const icon = GROUP_ICON[group.trim().toLowerCase()] || '◈';
    return icon + '  ' + safeServiceText(group) + '  ·  ' + total + (total === 1 ? ' check' : ' checks');
}
export function statusEmbeds(snapshot) {
    if (!snapshot)
        return [new EmbedBuilder()
                .setTitle(EMBED_TITLE)
                .setColor(0x737b8c)
                .setDescription('╭─ ⚪ **STATUS UNKNOWN**\n' +
                '╰─ Monitoring feed unavailable. Current service health cannot be verified; this is not evidence of a service outage.\n\n' +
                '[↗ Open live status page](' + STATUS_PAGE + ')')
                .setFooter({ text: COVERAGE_FOOTER })
                .setTimestamp()];
    const counts = Object.fromEntries(Object.keys(HEALTH_LABEL).map(health => [health, snapshot.monitors.filter(m => m.health === health).length]));
    const total = snapshot.monitors.length;
    const allUp = total > 0 && counts.up === total;
    const state = allUp ? '🟢 ALL MONITORED SERVICES OPERATIONAL' :
        counts.down ? '🔴 SERVICE DISRUPTION DETECTED' :
            counts.unknown === total ? '⚪ STATUS UNKNOWN' : '🟡 MONITORING ATTENTION';
    const filled = total ? Math.floor(counts.up / total * 10) : 0;
    const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
    const summary = ['🟢 **' + counts.up + '** Operational', '🔴 **' + counts.down + '** Down'];
    if (counts.pending)
        summary.push('🟡 **' + counts.pending + '** Checking / degraded');
    if (counts.maintenance)
        summary.push('🛠️ **' + counts.maintenance + '** Maintenance');
    if (counts.unknown)
        summary.push('⚪ **' + counts.unknown + '** Unknown / stale');
    const description = '╭─ **' + state + '**\n' +
        '│ ' + bar + '  **' + counts.up + '/' + total + '** reporting operational\n' +
        '╰─ ' + summary.join('  ·  ') + '\n\n' +
        '◷  Snapshot <t:' + Math.floor(snapshot.fetchedAt / 1000) + ':R>  ·  **' + total + '** visible checks\n' +
        '[↗ Open live status page](' + STATUS_PAGE + ')\n' +
        'Drive is accessed through Victus Panel; this is not a separate Drive feature check.';
    const fields = [];
    const grouped = new Map();
    for (const monitor of snapshot.monitors) {
        const group = grouped.get(monitor.group) || [];
        group.push(monitor);
        grouped.set(monitor.group, group);
    }
    for (const [group, monitors] of grouped) {
        let lines = [];
        const heading = groupHeading(group, monitors.length);
        for (const [index, monitor] of monitors.entries()) {
            const checked = monitor.checkedAt === null ? 'no check' : '<t:' + Math.floor(monitor.checkedAt / 1000) + ':R>';
            const connector = index === monitors.length - 1 ? '╰─' : '├─';
            const line = connector + ' **' + safeServiceText(monitor.name) + '** · ' + HEALTH_LABEL[monitor.health] + ' · ' + checked;
            if ([...lines, line].join('\n').length > 960) {
                fields.push({ name: heading, value: lines.join('\n') });
                lines = [];
            }
            lines.push(line);
        }
        if (lines.length)
            fields.push({ name: heading, value: lines.join('\n') });
    }
    const pages = [];
    // Victus brand violet for a healthy snapshot, red/amber/gray for outages,
    // degraded conditions and unknown health. The text always states the status.
    const color = counts.down ? 0xed4245 : allUp ? 0x8b5cf6 : counts.unknown === total ? 0x737b8c : 0xf0b232;
    // Discord limits combined embed text per message to 6,000 characters.
    // The command sends a separate follow-up per additional page.
    let current = new EmbedBuilder().setTitle(EMBED_TITLE).setColor(color)
        .setDescription(description).setFooter({ text: COVERAGE_FOOTER })
        .setTimestamp(snapshot.fetchedAt);
    let size = description.length + EMBED_TITLE.length + COVERAGE_FOOTER.length + 80;
    let count = 0;
    for (const field of fields) {
        if (count === 25 || size + field.name.length + field.value.length > 5200) {
            pages.push(current);
            current = new EmbedBuilder().setTitle(EMBED_TITLE + '  (continued)').setColor(color)
                .setFooter({ text: COVERAGE_FOOTER }).setTimestamp(snapshot.fetchedAt);
            size = EMBED_TITLE.length + COVERAGE_FOOTER.length + 100;
            count = 0;
        }
        current.addFields(field);
        count++;
        size += field.name.length + field.value.length;
    }
    pages.push(current);
    return pages;
}
