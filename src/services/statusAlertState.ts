import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ServiceSnapshot } from './serviceStatus.js';

type Delivery = { recipients: string[] | null; attempted: string[]; sent: string[] };
type Incident = Delivery & { id: string; name: string; startedAt: number; notBefore: number };
type Recovery = Delivery & { id: string; monitorId: string; name: string; startedAt: number; recoveredAt: number };
type MonitorState = { stable: 'up' | 'down'; observedAt: number; lastAlertAt: number; incident?: Incident };
export type AlertState = { version: 1; guildId: string; monitors: Record<string, MonitorState>; recoveries: Recovery[] };
export type AlertNotice = { kind: 'down' | 'recovered'; name: string; startedAt: number; at: number };
type Work = { monitorId: string; notice: AlertNotice; delivery: Delivery };

const COOLDOWN = 10 * 60_000;
const RECOVERY_TTL = 60 * 60_000;
const MAX_DMS_PER_TICK = 25;
const MAX_NOTICES_PER_DM = 20;
const idPattern = /^\d{17,20}$/;
export const emptyAlertState = (guildId: string): AlertState => ({ version: 1, guildId, monitors: {}, recoveries: [] });

function validDelivery(value: any): boolean {
    return value && (value.recipients === null || (Array.isArray(value.recipients) && value.recipients.every((id: unknown) => typeof id === 'string' && idPattern.test(id)))) &&
        Array.isArray(value.attempted) && value.attempted.every((id: unknown) => typeof id === 'string' && idPattern.test(id)) &&
        Array.isArray(value.sent) && value.sent.every((id: unknown) => typeof id === 'string' && idPattern.test(id) && value.attempted.includes(id));
}

function validTime(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }

function validateState(value: any, guildId: string): AlertState {
    if (!value || value.version !== 1 || value.guildId !== guildId ||
        !value.monitors || Array.isArray(value.monitors) || typeof value.monitors !== 'object' ||
        !Array.isArray(value.recoveries)) throw new Error('Invalid status-alert state');
    for (const [id, monitor] of Object.entries(value.monitors) as Array<[string, MonitorState]>) {
        if (!/^\d+$/.test(id) || !monitor || !['up', 'down'].includes(monitor.stable) ||
            !validTime(monitor.observedAt) || !validTime(monitor.lastAlertAt)) throw new Error('Invalid status-alert monitor state');
        const incident = monitor.incident;
        if (incident && (monitor.stable !== 'down' || !validDelivery(incident) || typeof incident.id !== 'string' ||
            typeof incident.name !== 'string' || !validTime(incident.startedAt) || !validTime(incident.notBefore))) throw new Error('Invalid status-alert incident');
    }
    for (const recovery of value.recoveries as Recovery[]) {
        if (!validDelivery(recovery) || typeof recovery.id !== 'string' || !/^\d+$/.test(recovery.monitorId) ||
            typeof recovery.name !== 'string' || !validTime(recovery.startedAt) || !validTime(recovery.recoveredAt)) throw new Error('Invalid recovery state');
    }
    return value as AlertState;
}

/** Single enabled bot worker on an explicitly persistent private volume. A
 * corrupt/unwritable state never falls back to memory (that could resend DMs). */
export class FileAlertStore {
    constructor(private readonly path: string, private readonly guildId: string) {}
    async load(): Promise<AlertState> {
        try {
            return validateState(JSON.parse(await readFile(this.path, 'utf8')), this.guildId);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyAlertState(this.guildId);
            throw error;
        }
    }
    async save(state: AlertState): Promise<void> {
        validateState(state, this.guildId);
        await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
        const temp = this.path + '.' + randomUUID() + '.tmp';
        const handle = await open(temp, 'wx', 0o600);
        try {
            try {
                await handle.writeFile(JSON.stringify(state), 'utf8');
                await handle.sync();
            } finally {
                await handle.close();
            }
            await rename(temp, this.path);
            // Make the atomic rename durable on POSIX before any DM attempt.
            if (process.platform !== 'win32') {
                const directory = await open(dirname(this.path), 'r');
                try { await directory.sync(); } finally { await directory.close(); }
            }
        } catch (error) {
            await unlink(temp).catch(() => {});
            throw error;
        }
    }
}

export function advanceStatus(state: AlertState, snapshot: ServiceSnapshot): void {
    const now = snapshot.fetchedAt;
    const ids = new Set(snapshot.monitors.map(m => m.id));
    // Removed monitors are neither DOWN nor recovered. Re-enrol if republished.
    for (const id of Object.keys(state.monitors)) if (!ids.has(id)) delete state.monitors[id];
    state.recoveries = state.recoveries.filter(r => ids.has(r.monitorId) && now - r.recoveredAt < RECOVERY_TTL && r.recipients?.some(id => !r.attempted.includes(id)));
    for (const monitor of snapshot.monitors) {
        if (!monitor.confirmed || monitor.checkedAt === null || (monitor.health !== 'up' && monitor.health !== 'down')) continue;
        const previous = state.monitors[monitor.id];
        if (!previous) {
            // Establish a baseline on enable/first publication. Do not send an
            // unsolicited burst for old incidents already DOWN at first sight.
            state.monitors[monitor.id] = { stable: monitor.health, observedAt: monitor.checkedAt, lastAlertAt: 0 };
            continue;
        }
        if (monitor.checkedAt <= previous.observedAt) continue;
        previous.observedAt = monitor.checkedAt;
        if (monitor.health === previous.stable) continue;
        previous.stable = monitor.health;
        if (monitor.health === 'down') {
            // Suppress stale recovery notices if the service has failed again.
            state.recoveries = state.recoveries.filter(r => r.monitorId !== monitor.id);
            previous.incident = {
                id: monitor.id + ':' + monitor.checkedAt, name: monitor.name,
                startedAt: monitor.checkedAt, notBefore: Math.max(now, previous.lastAlertAt + COOLDOWN),
                recipients: null, attempted: [], sent: [],
            };
        } else {
            const incident = previous.incident;
            if (incident?.sent.length) {
                state.recoveries.push({
                    id: incident.id, monitorId: monitor.id, name: monitor.name,
                    startedAt: incident.startedAt, recoveredAt: monitor.checkedAt,
                    recipients: [...incident.sent], attempted: [], sent: [],
                });
            }
            delete previous.incident;
        }
    }
}

function pendingWork(state: AlertState, snapshot: ServiceSnapshot): Work[] {
    const current = new Map(snapshot.monitors.map(m => [m.id, m]));
    const work: Work[] = [];
    for (const [id, monitor] of Object.entries(state.monitors)) {
        const incident = monitor.incident;
        const m = current.get(id);
        if (!incident || snapshot.fetchedAt < incident.notBefore || m?.health !== 'down' || !m.confirmed) continue;
        work.push({ monitorId: id, notice: { kind: 'down', name: m.name, startedAt: incident.startedAt, at: m.checkedAt! }, delivery: incident });
    }
    for (const recovery of state.recoveries) {
        const m = current.get(recovery.monitorId);
        if (m?.health !== 'up' || !m.confirmed) continue;
        work.push({ monitorId: recovery.monitorId, notice: { kind: 'recovered', name: recovery.name, startedAt: recovery.startedAt, at: recovery.recoveredAt }, delivery: recovery });
    }
    return work.filter(item => item.delivery.recipients === null || item.delivery.recipients.some(id => !item.delivery.attempted.includes(id)));
}

export interface AlertDispatch {
    store: Pick<FileAlertStore, 'load' | 'save'>;
    staff: () => Promise<string[]>; // Only explicit, currently verified staff-role members.
    isStaff: (id: string) => Promise<boolean>;
    send: (id: string, notices: AlertNotice[]) => Promise<void>;
    pause: () => Promise<void>;
    log: (message: string) => void;
}

/** Single-flight caller. Claim per recipient before attempting Discord delivery.
 * If delivery is uncertain (crash/network) do not retry: at-most-once DMs.
 * Recoveries are sent only to successful outage recipients still on staff. */
export async function dispatchStatusTick(snapshot: ServiceSnapshot, deps: AlertDispatch): Promise<void> {
    const state = await deps.store.load();
    advanceStatus(state, snapshot);
    await deps.store.save(state);
    const work = pendingWork(state, snapshot);
    if (!work.length) return;
    const eligible = new Set((await deps.staff()).filter(id => idPattern.test(id)));
    for (const item of work) {
        // Snapshot recipients on the first delivery pass; never broaden an
        // existing incident after first dispatch (recovery only follows actual DMs).
        if (item.delivery.recipients === null) item.delivery.recipients = [...eligible];
    }
    await deps.store.save(state);
    const targets = new Set(work.flatMap(item => item.delivery.recipients || []));
    let count = 0;
    let unavailable = 0;
    let failed = 0;
    for (const id of targets) {
        if (count >= MAX_DMS_PER_TICK) break;
        const items = work.filter(item =>
            item.delivery.recipients?.includes(id) && !item.delivery.attempted.includes(id)
        ).slice(0, MAX_NOTICES_PER_DM);
        if (!items.length) continue;
        if (!eligible.has(id) || !(await deps.isStaff(id))) {
            for (const item of items) item.delivery.attempted.push(id);
            await deps.store.save(state);
            unavailable++;
            continue;
        }
        for (const item of items) {
            item.delivery.attempted.push(id);
            if (item.notice.kind === 'down') state.monitors[item.monitorId].lastAlertAt = snapshot.fetchedAt;
        }
        await deps.store.save(state); // Durable pre-send claim, no DM if storage fails.
        count++;
        try {
            await deps.send(id, items.map(item => item.notice));
            for (const item of items) item.delivery.sent.push(id);
        } catch {
            failed++; // Closed DMs, network uncertainty: never spam retries.
        }
        await deps.store.save(state);
        await deps.pause();
    }
    if (count || unavailable) deps.log('Service alerts: attempted=' + count + ', failed=' + failed + ', no longer staff=' + unavailable);
}
