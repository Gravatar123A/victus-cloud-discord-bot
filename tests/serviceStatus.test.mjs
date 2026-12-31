import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseServiceStatus, statusEmbeds, ServiceStatusFeed, serviceStatusFeed } from '../dist/services/serviceStatus.js';
import { advanceStatus, dispatchStatusTick, emptyAlertState, FileAlertStore } from '../dist/services/statusAlertState.js';

const t = Date.parse('2026-12-30T20:00:00Z');
const min = 60_000;
const A = '100000000000000001', B = '100000000000000002', C = '100000000000000003';
const guild = '100000000000000010';
const groups = { publicGroupList: [
    { name: 'Website', monitorList: [{ id: 1, name: 'Web' }] },
    { name: 'Infrastructure', monitorList: [{ id: 2, name: 'DB' }, { id: 3, name: 'Drive' }, { id: 4, name: 'API' }, { id: 5, name: 'Node' }, { id: 6, name: 'Unknown' }] },
] };
const point = (status, time) => ({ status, time: new Date(time).toISOString().replace('T', ' ').replace('Z', '') });
const data = (...statuses) => statuses.map((status, i) => point(status, t - (statuses.length - i) * min));

test('public Kuma groups, UTC timestamps, distinct status and stale/missing states', () => {
    const result = parseServiceStatus(groups, { heartbeatList: {
        '1': data(1, 1), '2': data(0, 0), '3': data(0, 2), '4': data(1, 3),
        '5': [point(1, t - 15 * min)], // stale
    } }, t);
    assert.deepEqual(result.monitors.map(m => [m.id,m.group,m.health,m.confirmed]), [
        ['1','Website','up',true], ['2','Infrastructure','down',true],
        ['3','Infrastructure','pending',false], ['4','Infrastructure','maintenance',false],
        ['5','Infrastructure','unknown',false], ['6','Infrastructure','unknown',false],
    ]);
    assert.equal(result.monitors[0].checkedAt,t-min);
    const embed = statusEmbeds(result)[0].toJSON();
    assert.match(embed.description,/\*\*1\*\* Operational/);
    assert.match(embed.fields[1].value,/Down/);
    assert.match(embed.fields[1].value,/Unknown \/ stale/);
    assert.match(embed.footer.text,/unlisted individual nodes not separately verified/);
});

test('no invented healthy status on invalid or unavailable feed', () => {
    assert.throws(() => parseServiceStatus({}, {}, t));
    assert.throws(() => parseServiceStatus({publicGroupList:[]}, {heartbeatList:{}}, t));
    const unknown = statusEmbeds(null)[0].toJSON();
    assert.match(unknown.description,/Monitoring feed unavailable/);
    assert.doesNotMatch(unknown.description,/operational/i);
});

test('duplicates, pending, malformed timestamps, future clock and conflicting heartbeat not confirmed', () => {
    const one = { publicGroupList: [{ name: 'X', monitorList: [{ id: 1, name: 'S' }, {id:1,name:'Duplicate'}] }] };
    const parse = points => parseServiceStatus(one,{heartbeatList:{1:points}},t).monitors[0];
    const same = point(0,t-min);
    assert.equal(parse([same,same]).confirmed,false);
    assert.equal(parse([point(0,t-2*min),same]).confirmed,true);
    assert.equal(parse([point(2,t-2*min),same]).confirmed,false);
    assert.equal(parse([point(0,t-2*min),same,point(1,t-min)]).health,'unknown');
    assert.equal(parse([{status:0,time:'invalid'}]).health,'unknown');
    assert.equal(parse([point(0,t+2*min)]).health,'unknown');
    assert.equal(parse([point(1,t-min),point(0,t-15*min)]).confirmed,false);
});

test('large inventory is paged without exceeding Discord embed limits', () => {
    const publicGroupList = Array.from({length:10},(_,i)=>({name:'Group '+i,monitorList:Array.from({length:20},(_,j)=>({id:i*20+j+1,name:'@everyone '+ '*'.repeat(85)}))}));
    const snapshot = parseServiceStatus({publicGroupList},{heartbeatList:{}},t);
    const pages = statusEmbeds(snapshot);
    assert.ok(pages.length > 1);
    let rows=0;
    for (const page of pages) {
        const item=page.toJSON();
        assert.ok(item.fields.length<=25);
        assert.ok(item.fields.every(f=>f.value.length<=1024));
        const charCount = item.fields.reduce((n,f)=>n+f.name.length+f.value.length,0)+(item.description?.length||0)+(item.footer?.text.length||0)+item.title.length;
        assert.ok(charCount<=6000);
        rows+=item.fields.flatMap(f=>f.value.split('\n')).length;
        assert.doesNotMatch(JSON.stringify(item),/@everyone/);
    }
    assert.equal(rows,200);
});

test('request coalescing, short cache, failed fetch not presented as stale success', async () => {
    let now=t, calls=0, fail=false;
    const fetcher=async url=>{
        calls++;
        return {ok:!fail,status:503,json:async()=>url.includes('heartbeat')?{heartbeatList:{}}:groups};
    };
    const feed=new ServiceStatusFeed(fetcher,()=>now);
    const [first,second]=await Promise.all([feed.get(),feed.get()]);
    assert.equal(first,second);
    assert.equal(calls,2);
    await feed.get();
    assert.equal(calls,2);
    now+=16_000; fail=true;
    await assert.rejects(feed.get(), /HTTP 503/);
    assert.equal(calls,4);
});

const monitor = (health, at, confirmed=true, id='1') => ({id,name:'Service '+id,group:'Infra',health,checkedAt:at,confirmed});
const snapshot = (health, at, confirmed=true) => ({fetchedAt:at,monitors:[monitor(health,at,confirmed)]});
const checked = (state) => ({
    load:async()=>structuredClone(state.value),
    save:async value=>{state.value=structuredClone(value);}
});

function fixture(options={}) {
    const state={value:emptyAlertState(guild)};
    const store=checked(state), attempts=[], delivered=[], logs=[];
    const deps={
        store,
        staff:async()=>options.staff || [A,B],
        isStaff:async id=>!(options.revoked||[]).includes(id),
        send:async(id,notices)=>{attempts.push({id,notices}); if ((options.closed||[]).includes(id)) throw Error('closed DM'); delivered.push({id,notices});},
        pause:async()=>{},
        log:msg=>logs.push(msg),
    };
    return {state,store,deps,attempts,delivered,logs,tick:s=>dispatchStatusTick(s,deps)};
}

test('already-down initial baseline is silent; later confirmed outage alerts once; recovery only successful recipients', async () => {
    const f=fixture({closed:[B]});
    await f.tick(snapshot('down',t));
    assert.equal(f.attempts.length,0);
    await f.tick(snapshot('up',t+min));
    assert.equal(f.attempts.length,0);
    await f.tick(snapshot('down',t+2*min,false));
    assert.equal(f.attempts.length,0);
    await f.tick(snapshot('down',t+3*min));
    assert.deepEqual(f.attempts.map(x=>x.id),[A,B]);
    await f.tick(snapshot('down',t+3*min)); // duplicate heartbeat
    await f.tick(snapshot('down',t+4*min));
    assert.equal(f.attempts.length,2);
    await f.tick(snapshot('unknown',t+5*min,false));
    await f.tick(snapshot('maintenance',t+6*min,false));
    await f.tick(snapshot('pending',t+7*min,false));
    assert.equal(f.attempts.length,2);
    await f.tick(snapshot('up',t+8*min,false));
    assert.equal(f.attempts.length,2);
    await f.tick(snapshot('up',t+9*min));
    assert.equal(f.attempts.length,3);
    assert.equal(f.attempts.at(-1).id,A);
    assert.equal(f.attempts.at(-1).notices[0].kind,'recovered');
    assert.equal(f.delivered.length,2);
    await f.tick(snapshot('up',t+10*min));
    assert.equal(f.attempts.length,3);
});

test('multiple simultaneous outages are batched; nonstaff recipients never receive a DM', async () => {
    const f=fixture({staff:[A,B,C],revoked:[C]});
    const s=(h,at)=>({fetchedAt:at,monitors:[monitor(h,at,true,'1'),monitor(h,at,true,'2')]});
    await f.tick(s('up',t));
    await f.tick(s('down',t+min));
    assert.deepEqual(f.attempts.map(x=>[x.id,x.notices.length]),[[A,2],[B,2]]);
});

test('an unverified staff list fails closed and a pending event survives later verified poll', async () => {
    const f=fixture();
    await f.tick(snapshot('up',t));
    const saved=f.deps.staff;
    f.deps.staff=async()=>{throw Error('guild unavailable')};
    await assert.rejects(f.tick(snapshot('down',t+min)));
    assert.equal(f.attempts.length,0);
    f.deps.staff=saved;
    await f.tick(snapshot('down',t+2*min));
    assert.equal(f.attempts.length,2);
});

test('a pre-send durable claim failure produces no Discord attempt', async () => {
    const f=fixture();
    await f.tick(snapshot('up',t));
    const save=f.deps.store.save;
    f.deps.store.save=async state=>{
        if (state.monitors['1']?.incident?.attempted.length) throw Error('disk failure');
        await save(state);
    };
    await assert.rejects(f.tick(snapshot('down',t+min)));
    assert.equal(f.attempts.length,0);
});

test('persisted claims survive worker restart, corrupt file fails closed, and recovery does not notify departed staff', async () => {
    const dir=await mkdtemp(join(tmpdir(),'victus-status-test-'));
    const path=join(dir,'state.json');
    try {
        const f=fixture();
        f.deps.store=new FileAlertStore(path,guild);
        await f.tick(snapshot('up',t));
        await f.tick(snapshot('down',t+min));
        assert.equal(f.attempts.length,2);
        const after=fixture({staff:[A],revoked:[B]});
        after.deps.store=new FileAlertStore(path,guild);
        await after.tick(snapshot('down',t+2*min));
        assert.equal(after.attempts.length,0);
        await after.tick(snapshot('up',t+3*min));
        assert.deepEqual(after.attempts.map(x=>x.id),[A]);
        await writeFile(path,'broken json');
        await assert.rejects(after.tick(snapshot('down',t+4*min)));
        assert.equal(after.attempts.length,1);
    } finally { await rm(dir,{recursive:true,force:true}); }
});

test('flapping has a cooldown, removed monitors are not false recoveries; old samples cannot regress health', async () => {
    const f=fixture({staff:[A]});
    await f.tick(snapshot('up',t));
    await f.tick(snapshot('down',t+min));
    await f.tick(snapshot('up',t+2*min));
    await f.tick(snapshot('down',t+3*min));
    assert.equal(f.attempts.length,2);
    await f.tick(snapshot('down',t+11*min));
    assert.equal(f.attempts.length,3);
    await f.tick({fetchedAt:t+12*min,monitors:[monitor('up',t,false,'2')]});
    assert.equal(f.attempts.length,3);
    const state=emptyAlertState(guild);
    advanceStatus(state,snapshot('up',t+min));
    advanceStatus(state,snapshot('down',t));
    assert.equal(state.monitors['1'].stable,'up');
});

test('25 DMs per poll, remaining verified staff are sent on a later down poll', async () => {
    const staff=Array.from({length:32},(_,i)=>String(100000000000000100n+BigInt(i)));
    const f=fixture({staff});
    await f.tick(snapshot('up',t));
    await f.tick(snapshot('down',t+min));
    assert.equal(f.attempts.length,25);
    await f.tick(snapshot('down',t+2*min));
    assert.equal(f.attempts.length,32);
    assert.equal(new Set(f.attempts.map(x=>x.id)).size,32);
});

test('actual command handler uses bare status embed and retains Minecraft server lookup', async () => {
    process.env.DISCORD_TOKEN='test-not-a-real-token';
    process.env.DISCORD_CLIENT_ID=guild;
    process.env.SUPABASE_URL='https://test.invalid';
    process.env.SUPABASE_SERVICE_KEY='test-not-a-real-key';
    const {statusCommand}=await import('../dist/commands/status.js');
    const {discoveryService}=await import('../dist/services/discoveryService.js');
    const command=statusCommand.data.toJSON();
    assert.equal(command.name,'status');
    assert.equal(command.options.find(o=>o.name==='server').required,false);
    assert.equal(command.options.find(o=>o.name==='server').autocomplete,true);
    let requested=null, lookup=null, edited=null;
    const oldGet=serviceStatusFeed.get, oldLookup=discoveryService.getServer;
    serviceStatusFeed.get=async()=>snapshot('down',t);
    discoveryService.getServer=async query=>{lookup=query; return {exact:null,matches:[]};};
    try {
        const interaction={
            options:{getString:()=>requested,getBoolean:()=>false},
            deferReply:async()=>{},
            editReply:async data=>{edited=data;},
            followUp:async()=>{throw Error('unexpected followup');},
        };
        await statusCommand.execute(interaction);
        assert.match(edited.embeds[0].toJSON().description,/Down/);
        assert.equal(lookup,null);
        requested='minecraft-server';
        await statusCommand.execute(interaction);
        assert.equal(lookup,requested);
        assert.ok(edited.components);
        const {hasStaffRole,statusAlertEmbed}=await import('../dist/services/statusAlerts.js');
        const member=(id,bot,role)=>({guild:{id},user:{bot},roles:{cache:new Set([role])}});
        const roles=new Set([A]);
        assert.equal(hasStaffRole(member(guild,false,A),{id:guild},roles),true);
        assert.equal(hasStaffRole(member(guild,true,A),{id:guild},roles),false);
        assert.equal(hasStaffRole(member(B,false,A),{id:guild},roles),false);
        assert.equal(hasStaffRole(member(guild,false,C),{id:guild},roles),false);
        const notices=Array.from({length:20},()=>({kind:'down',name:'@everyone '+'*'.repeat(100),startedAt:t,at:t}));
        assert.ok(statusAlertEmbed(notices).toJSON().description.length<4096);
    } finally {
        serviceStatusFeed.get=oldGet;
        discoveryService.getServer=oldLookup;
    }
});


test('public bot coverage excludes requested diagnostics and duplicate Drive while preserving the real panel check', () => {
    const names = ['Main Website','Billing Portal','Game Control Panel','Victus Drive','Test Panel','Supabase Auth','Supabase REST API','Nextcloud Container','MariaDB (host)','Redis (host)','Discord Bot Heartbeat'];
    const ids = [1,2,3,4,7,8,9,11,12,13,14];
    const publicGroupList = [{name:'Panels',monitorList:names.map((name,i)=>({id:ids[i],name}))}];
    const heartbeatList = Object.fromEntries(ids.map(id=>[id,data([4,7,8,9,11].includes(id)?0:1,[4,7,8,9,11].includes(id)?0:1)]));
    const view = parseServiceStatus({publicGroupList},{heartbeatList},t);
    assert.deepEqual(view.monitors.map(m=>m.id),['1','2','3','12','13','14']);
    assert.equal(view.monitors.find(m=>m.id==='3').name,'Victus Panel');
    assert.equal(view.monitors.find(m=>m.id==='3').health,'up');
    const embed=statusEmbeds(view)[0].toJSON();
    assert.equal(embed.color,0x8b5cf6);
    assert.match(embed.description,/ALL MONITORED SERVICES OPERATIONAL/);
    assert.match(embed.description,/\*\*6\/6\*\* reporting operational/);
    assert.match(embed.description,/not a separate Drive feature check/);
    assert.match(embed.description,/https:\/\/status.victuscloud.com\/status\/victus/);
    assert.match(embed.fields[0].value,/Victus Panel\*\* · 🟢 Operational/);
    assert.doesNotMatch(JSON.stringify(embed),/Test Panel|Supabase|Nextcloud Container|Game Control Panel|\*\*Victus Drive\*\*/);
    // A real panel outage remains red and is never hidden behind Drive's result.
    heartbeatList[3]=data(0,0);
    const down=statusEmbeds(parseServiceStatus({publicGroupList},{heartbeatList},t))[0].toJSON();
    assert.equal(down.color,0xed4245);
    assert.match(down.description,/SERVICE DISRUPTION DETECTED/);
    assert.match(down.fields[0].value,/Victus Panel\*\* · 🔴 Down/);
    // A monitor ID reused for an unrelated real service is not hidden.
    const reused = parseServiceStatus({publicGroupList:[{name:'Nodes',monitorList:[{id:4,name:'Singapore Node'}]}]},{heartbeatList:{4:data(0,0)}},t);
    assert.equal(reused.monitors[0].health,'down');
});

test('excluded public monitor is not a false outage or recovery in shared incident state', async () => {
    const f=fixture({staff:[A]});
    const g={publicGroupList:[{name:'Panels',monitorList:[{id:3,name:'Game Control Panel'},{id:4,name:'Victus Drive'},{id:8,name:'Supabase Auth'}]}]};
    const parsed=(at, panel, legacy, auth)=>parseServiceStatus(g,{heartbeatList:{3:[point(panel,at-2*min),point(panel,at-min)],4:[point(legacy,at-2*min),point(legacy,at-min)],8:[point(auth,at-2*min),point(auth,at-min)]}},at);
    // Older persisted state might have tracked these monitors before this release.
    f.state.value.monitors['4']={stable:'down',observedAt:t-min,lastAlertAt:t-min,incident:{id:'4:old',name:'Victus Drive',startedAt:t-min,notBefore:t-min,recipients:[A],attempted:[A],sent:[A]}};
    await f.tick(parsed(t,1,1,1));
    assert.equal(f.state.value.monitors['4'],undefined);
    assert.equal(f.attempts.length,0);
    await f.tick(parsed(t+min,1,0,0));
    assert.equal(f.attempts.length,0);
    await f.tick(parsed(t+2*min,0,0,0));
    assert.equal(f.attempts.length,1);
    assert.equal(f.attempts[0].notices[0].name,'Victus Panel');
    assert.equal(f.attempts[0].notices.length,1);
});
