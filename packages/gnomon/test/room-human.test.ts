/**
 * #repo-room, the human's surface (spec §3.10 "Client API and GUI", RM3; 8.3:linked-sessions slice 12): `status.rooms`
 * and the two lease requests, through the REAL dispatcher over a real RoomService and a real KernelLog (the
 * room-service rig). The authenticator is a stand-in that stamps the caller class, credential and hello features a
 * test names, as test/config-prefs.test.ts does.
 * Falsifiers: G-ROOM-07 (the request half), the status shape, views, bounds and text rule, and the real request against
 * the service's gate: enforce, the gate's deny with no card, release, the gate passes. No supervisor or daemon runs here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ROOM_CAPS, ROOM_TEXT_MAX, validateStatusRooms, type StatusRoom } from '@a-company/gnomon-contracts';
import { LEASE_REQUESTS_PER_MINUTE, RoomRequests, hsidTail, roomDisplayText, roomLabelOf, statusRoomOf } from '../src/kernel/room/index.js';
import { createKernelDispatcher, SERVER_FEATURES } from '../src/kernel/socket/index.js';
import { HUMAN_REQUEST_KINDS } from '../src/kernel/socket/log-append.js';
import { HAVE_GIT, KERNEL, MIN, gitWorld, serviceRig, type GitWorld, type ServiceRig } from './room-service-rig.js';

const HUMAN = 'p:abcdefgh/founder';
const H = `sha256:${'1'.repeat(64)}`;
type Json = Record<string, unknown>;
type Who = { kind: 'human' | 'agent' | 'session' | 'mod' | 'voice' | 'peer'; credential?: 'device' | 'gui'; features?: string[] } | { kind: 'readToken' };
const conn = (n: number): string => `conn:01JZ00000000000000000000${String(n).padStart(2, '0')}`;

let g: GitWorld;
const rigs: ServiceRig[] = [];
beforeAll(() => {
  if (HAVE_GIT) g = gitWorld();
});
afterAll(() => g?.cleanup());
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
});

function rig() {
  const r = serviceRig();
  rigs.push(r);
  /** the sessions THIS human hid (#session-names `hiddenFor`), read at each status */
  const hiddenNow = new Set<string>();
  const requests = new RoomRequests({ room: r.service, hiddenFor: () => [...hiddenNow], now: () => r.now() });
  const status = { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial' as const, source: 'test' }), root: () => ({ state: 'dev-test' as const, rootKeyId: null }) };
  const d = createKernelDispatcher({
    authenticator: {
      now: () => Date.now(),
      checkToken: () => ({ ok: true }),
      authenticate: (s: Record<string, unknown>, p: { who: Who }) => {
        s.phase = 'authenticated';
        s.principal = HUMAN;
        if (p.who.kind === 'readToken') {
          Object.assign(s, { credential: 'read-token', tokenId: 'rtk:T', tokenExpiresAtMs: Date.now() + 60_000, features: ['rooms'] });
          return { ok: true, credential: 'read-token', principal: HUMAN, tokenId: 'rtk:T', expiresAt: new Date(Date.now() + 60_000).toISOString() };
        }
        Object.assign(s, { principalKind: p.who.kind, credential: p.who.credential ?? 'device', features: p.who.features ?? ['rooms'], deviceId: 'dev:01JZ0000000000000000000001' });
        if (p.who.credential === 'gui') Object.assign(s, { openedByApp: false }); // a page the person opened
        if (p.who.credential === 'gui') return { ok: true, credential: 'gui', principal: HUMAN, deviceId: 'dev:01JZ0000000000000000000001', via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
        return { ok: true, credential: 'device', principal: HUMAN, principalKind: p.who.kind, deviceId: 'dev:01JZ0000000000000000000001', keyId: 'k' };
      },
    } as never,
    status,
    log: async () => undefined,
    requests: { modeSet: async () => ({}), status: () => ({}), rooms: { request: (a, kind, payload) => requests.request(a, kind, payload), status: (principal) => requests.status(principal) } },
  });
  let n = 0;
  const connect = async (who: Who) => {
    const ctx = { connId: conn(++n), closed: false, close() {}, authenticated() {}, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
    d.onConnect(ctx as never);
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who } }, ctx as never);
    const call = (method: string, params: unknown = {}) => d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method, params }, ctx as never) as Promise<Json>;
    const ask = (kind: string, payload: unknown) => call('log.append', { kind, payload });
    const rooms = async (): Promise<StatusRoom[] | undefined> => ((await call('status')) as { rooms?: StatusRoom[] }).rooms;
    return { call, ask, rooms, connId: ctx.connId };
  };
  return { r, connect, hiddenNow, requests };
}
const refusal = async (p: Promise<unknown>): Promise<{ code?: string; reason?: unknown }> => {
  try {
    await p;
    return {};
  } catch (e) {
    const x = (e as { refusal?: { code: string; data?: { reason?: unknown } } }).refusal;
    return { code: x?.code, reason: x?.data?.reason };
  }
};
const granted = (c: { fence: { json: Json } | null }): Array<{ leaseId: string; state: string; gen: number; expiresAt: string }> => (c.fence!.json.granted ?? []) as never;
const write = (hsid: string, file: string) => ({ hsid, tool: 'Write', input: { file_path: file, content: 'x' }, paths: [file] });

describe.skipIf(!HAVE_GIT)('#repo-room G-ROOM-07, the request half: only the human enforces a path lease', () => {
  it('through the real dispatcher, room service and log (a stand-in authenticator, and the gate asked directly): a GUI human enforces A\'s path lease, the gate denies B\'s edit inside it with the kernel line and raises no card, the human releases it, and the gate passes B\'s edit', async () => {
    const { r, connect } = rig();
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }], ttlMin: 30 }))[0]!;
    // every agent-taken path lease is advisory until the human's request
    expect(lease.state).toBe('advisory');
    const file = path.join(g.main, 'src', 'a', 'x.ts');
    expect(r.service.gate(write(b, file))?.deny).toBeUndefined();
    const gui = await connect({ kind: 'human', credential: 'gui' });
    expect(await gui.ask('request.lease.enforce', { leaseId: lease.leaseId })).toEqual({ leaseId: lease.leaseId, gen: lease.gen, state: 'enforced', changed: true });
    // the gate's answer is the kernel's deny line and nothing else: no card is asked for, and none is in the log
    const until = `${new Date(Date.parse(lease.expiresAt)).toISOString().slice(11, 16)} UTC`;
    expect(r.service.gate(write(b, file))).toEqual({ deny: `Leased by session ${hsidTail(a)} until ${until}; the human enforced it.` });
    expect(r.rows().filter((e) => e.kind.startsWith('approval.') || e.kind.startsWith('card.'))).toEqual([]);
    // the holder's own edit still passes
    expect(r.service.gate(write(a, file))?.deny).toBeUndefined();
    // the rows: the request row, then the lease row, both the kernel's, both stamped with the asking connection
    const rows = r.rows(['request.lease.enforce', 'lease.enforced']);
    expect(rows.map((e) => [e.kind, e.principal, e.connId, e.session, e.payload])).toEqual([
      ['request.lease.enforce', KERNEL, gui.connId, a, { leaseId: lease.leaseId }],
      ['lease.enforced', KERNEL, gui.connId, a, { leaseId: lease.leaseId, gen: lease.gen, connId: gui.connId }],
    ]);
    // a second enforce changes nothing and writes nothing
    expect(await gui.ask('request.lease.enforce', { leaseId: lease.leaseId })).toEqual({ leaseId: lease.leaseId, gen: lease.gen, state: 'enforced', changed: false });
    expect(r.rows(['request.lease.enforce', 'lease.enforced'])).toHaveLength(2);
    expect((await gui.rooms())![0]!.leases[0]).toMatchObject({ leaseId: lease.leaseId, state: 'enforced', holder: a });

    // the human's own device (the CLI's credential) releases it
    const dev = await connect({ kind: 'human' });
    expect(await dev.ask('request.lease.release', { leaseId: lease.leaseId })).toEqual({ leaseId: lease.leaseId, released: true });
    expect(r.service.gate(write(b, file))?.deny).toBeUndefined();
    expect(r.rows(['request.lease.release', 'lease.released']).map((e) => [e.kind, e.principal, e.connId, e.session, e.payload])).toEqual([
      ['request.lease.release', KERNEL, dev.connId, a, { leaseId: lease.leaseId }],
      ['lease.released', KERNEL, dev.connId, a, { leaseId: lease.leaseId, gen: lease.gen, reason: 'human' }],
    ]);
    expect((await gui.rooms())![0]!.leases).toEqual([]);
    // released already: NOT_FOUND for both requests, and no further row
    const before = r.rows().length;
    expect(await refusal(dev.ask('request.lease.release', { leaseId: lease.leaseId }))).toEqual({ code: 'NOT_FOUND', reason: 'not-found' });
    expect(await refusal(gui.ask('request.lease.enforce', { leaseId: lease.leaseId }))).toEqual({ code: 'NOT_FOUND', reason: 'not-found' });
    expect(await refusal(gui.ask('request.lease.enforce', { leaseId: 'lease:01JZ0000000000000000000000' }))).toEqual({ code: 'NOT_FOUND', reason: 'not-found' });
    expect(r.rows().length).toBe(before);
  });

  it('a holder cannot extend a lease the human enforced: a renew, a retake of the same target and a wider retake leave its gen and expiry, write no lease.renewed, and the deny ends at the expiry the human saw; an un-enforced lease and a kernel-enforced resource lease renew as before', async () => {
    const { r, connect } = rig();
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    const gui = await connect({ kind: 'human', credential: 'gui' });
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }], ttlMin: 10 }))[0]!;
    const free = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'docs/' }], ttlMin: 5 }))[0]!;
    const build = granted(await r.call(a, 'gnomon_lease', { targets: [{ resource: 'build' }], ttlMin: 5 }))[0]!;
    await gui.ask('request.lease.enforce', { leaseId: lease.leaseId });
    const file = path.join(g.main, 'src', 'a', 'x.ts');
    r.advance(3 * MIN);
    const before = r.rows(['lease.renewed']).length;
    // the same target, with the longest ttl: answered as it is
    expect(granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }], ttlMin: 240 }))[0]).toMatchObject({ leaseId: lease.leaseId, gen: lease.gen, expiresAt: lease.expiresAt, state: 'enforced' });
    expect(r.rows(['lease.renewed']).length).toBe(before);
    // the engine's renew of every lease to 15 minutes from now: the enforced one stays, the other two move
    const out = r.service.engine.renew({ hsid: a, ttlMin: 15 });
    expect(out.answer.renewed.find((x) => x.leaseId === lease.leaseId)).toMatchObject({ gen: lease.gen, expiresAt: lease.expiresAt });
    expect(out.rows.map((x) => [x.kind, x.payload.leaseId]).sort()).toEqual([['lease.renewed', build.leaseId], ['lease.renewed', free.leaseId]].sort());
    // an un-enforced lease still renews through the tool
    const again = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'docs/' }], ttlMin: 240 }))[0]!;
    expect(again).toMatchObject({ leaseId: free.leaseId, gen: free.gen + 1 });
    expect(Date.parse(again.expiresAt)).toBeGreaterThan(Date.parse(free.expiresAt));
    // a kernel-enforced resource lease renews within its own rules
    const b2 = granted(await r.call(a, 'gnomon_lease', { targets: [{ resource: 'build' }], ttlMin: 15 }))[0]!;
    expect(b2).toMatchObject({ leaseId: build.leaseId, gen: build.gen + 1, state: 'enforced' });
    // a wider retake is a new advisory lease; the enforced one is not merged into it and keeps its expiry
    const wide = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/' }], ttlMin: 240 }))[0]!;
    expect(wide.leaseId).not.toBe(lease.leaseId);
    expect(wide.state).toBe('advisory');
    const held = (await gui.rooms())![0]!.leases.find((l) => l.leaseId === lease.leaseId)!;
    expect(held).toMatchObject({ gen: lease.gen, expiresAt: lease.expiresAt, state: 'enforced' });
    // one minute before the expiry the human saw the gate still denies; at it, the lease is gone and the gate passes
    r.advance(Date.parse(lease.expiresAt) - r.now() - MIN);
    expect(r.service.gate(write(b, file))?.deny).toMatch(/the human enforced it\.$/);
    r.advance(MIN + 1);
    await r.service.tick();
    expect(r.service.engine.state.rooms.values().next().value!.leases.has(lease.leaseId)).toBe(false);
    expect(r.service.gate(write(b, file))?.deny).toBeUndefined();
  });

  it('enforce on an unknown resource refuses bad-target; a known resource lease is never enforced by a request: enforced at grant answers changed false, a tainted holder\'s git lease stays advisory; the human may enforce a tainted holder\'s path lease', async () => {
    const { r, connect } = rig();
    const a = await r.session(g.main);
    const t = await r.session(g.main, { tainted: true });
    const gui = await connect({ kind: 'human', credential: 'gui' });
    const unknown = granted(await r.call(a, 'gnomon_lease', { targets: [{ resource: 'coffee-machine' }] }))[0]!;
    expect(unknown.state).toBe('advisory');
    expect(await refusal(gui.ask('request.lease.enforce', { leaseId: unknown.leaseId }))).toEqual({ code: 'BAD_REQUEST', reason: 'bad-target' });
    expect(r.rows(['request.lease.enforce', 'lease.enforced'])).toEqual([]);
    // the refusal row carries the asking connection, and it is not charged to the holder: A's own refusal budget is whole
    expect(r.rows(['lease.refused']).map((e) => [(e.payload as Json).why, e.connId, e.session])).toEqual([['bad-target', gui.connId, a]]);
    const w = await r.session(g.main);
    await r.call(w, 'gnomon_lease', { targets: [{ path: 'held/' }] });
    for (let i = 0; i < 10; i++) await r.call(a, 'gnomon_lease', { targets: [{ path: `held/f${i}.ts` }] });
    expect(r.rows(['lease.refused']).filter((e) => e.connId === undefined || e.connId === null)).toHaveLength(10);

    const build = granted(await r.call(a, 'gnomon_lease', { targets: [{ resource: 'build' }] }))[0]!;
    expect(build.state).toBe('enforced');
    expect(await gui.ask('request.lease.enforce', { leaseId: build.leaseId })).toEqual({ leaseId: build.leaseId, gen: build.gen, state: 'enforced', changed: false });

    const git = granted(await r.call(t, 'gnomon_lease', { targets: [{ resource: 'git' }] }))[0]!;
    expect(git.state).toBe('advisory');
    expect(await gui.ask('request.lease.enforce', { leaseId: git.leaseId })).toEqual({ leaseId: git.leaseId, gen: git.gen, state: 'advisory', changed: false });
    expect(r.service.gitGate(a)).toBeNull();
    expect(r.rows(['request.lease.enforce', 'lease.enforced'])).toEqual([]);

    const p = granted(await r.call(t, 'gnomon_lease', { targets: [{ path: 'docs/' }] }))[0]!;
    expect(p.state).toBe('advisory');
    expect(await gui.ask('request.lease.enforce', { leaseId: p.leaseId })).toMatchObject({ state: 'enforced', changed: true });
    expect(r.service.gate(write(a, path.join(g.main, 'docs', 'n.md')))?.deny).toMatch(/the human enforced it\.$/);
  });

  it('the caller matrix: a session is FORBIDDEN{matrix}; agent, mod and voice are FORBIDDEN{kernel-owned}; a read token is refused; a human whose connection is neither gui nor device is refused; a bad payload is BAD_REQUEST; nothing is written', async () => {
    const { r, connect, requests } = rig();
    const a = await r.session(g.main);
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/' }] }))[0]!;
    const before = r.rows().length;
    expect([...HUMAN_REQUEST_KINDS]).toEqual(expect.arrayContaining(['request.lease.release', 'request.lease.enforce']));
    for (const kind of ['request.lease.release', 'request.lease.enforce'] as const) {
      const payload = { leaseId: lease.leaseId };
      expect(await refusal((await connect({ kind: 'session' })).ask(kind, payload)), `session ${kind}`).toEqual({ code: 'FORBIDDEN', reason: 'matrix' });
      for (const cls of ['agent', 'mod', 'voice'] as const) expect(await refusal((await connect({ kind: cls })).ask(kind, payload)), `${cls} ${kind}`).toEqual({ code: 'FORBIDDEN', reason: 'kernel-owned' });
      expect((await refusal((await connect({ kind: 'readToken' })).ask(kind, payload))).code, `read token ${kind}`).toBe('FORBIDDEN');
      // a peer (a linked kernel) is refused by the dispatcher too
      expect((await refusal((await connect({ kind: 'peer' })).ask(kind, payload))).code, `peer ${kind}`).toBe('FORBIDDEN');
      // the handler's own check (the dispatcher routes only gui and device human connections to it)
      for (const asker of [
        { connId: conn(90), principal: HUMAN, principalClass: 'human', credential: 'read-token' },
        { connId: conn(90), principal: HUMAN, principalClass: 'human', credential: undefined },
        { connId: conn(90), principal: undefined, principalClass: 'human', credential: 'gui' },
        { connId: conn(90), principal: HUMAN, principalClass: 'agent', credential: 'device' },
        { connId: conn(90), principal: HUMAN, principalClass: 'peer', credential: 'device' },
      ]) expect(await refusal(requests.request(asker, kind, payload))).toEqual({ code: 'FORBIDDEN', reason: 'matrix' });
      const gui = await connect({ kind: 'human', credential: 'gui' });
      for (const bad of [null, 'x', {}, { leaseId: 'lease:1' }, { leaseId: lease.leaseId, gen: 1 }, { leaseId: 7 }]) expect(await refusal(gui.ask(kind, bad))).toEqual({ code: 'BAD_REQUEST', reason: 'bad-params' });
      expect(await refusal(gui.call('log.append', { kind, payload, extra: 1 }))).toEqual({ code: 'BAD_REQUEST', reason: 'bad-params' });
    }
    expect(r.rows().length).toBe(before);
    expect(r.service.engine.state.rooms.values().next().value!.leases.get(lease.leaseId)!.state).toBe('advisory');
  });

  it('the two requests are bounded per connection: one more than LEASE_REQUESTS_PER_MINUTE in a minute is BAD_REQUEST{rate-limited}, and the next minute serves again', async () => {
    const { r, connect } = rig();
    await r.session(g.main);
    const gui = await connect({ kind: 'human', credential: 'gui' });
    const ghost = { leaseId: 'lease:01JZ0000000000000000000000' };
    for (let i = 0; i < LEASE_REQUESTS_PER_MINUTE; i++) expect((await refusal(gui.ask('request.lease.release', ghost))).reason).toBe('not-found');
    expect(await refusal(gui.ask('request.lease.enforce', ghost))).toEqual({ code: 'BAD_REQUEST', reason: 'rate-limited' });
    // another connection has its own budget
    expect((await refusal((await connect({ kind: 'human' })).ask('request.lease.enforce', ghost))).reason).toBe('not-found');
    r.advance(MIN + 1);
    expect((await refusal(gui.ask('request.lease.enforce', ghost))).reason).toBe('not-found');
  });
});

describe.skipIf(!HAVE_GIT)('#repo-room status.rooms: the human class only, behind the hello feature rooms', () => {
  it('the shape validates; each view is honoured; a tainted writer\'s status is flagged and shown as text; a session this human hid is listed at lane-leases and counted at read time', async () => {
    const { r, connect, hiddenNow } = rig();
    const a = await r.session(g.main);
    const w = await r.session(g.main, { worktree: g.side });
    const loop = await r.session(g.main, { loop: true });
    const t = await r.session(g.main, { tainted: true });
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }], note: 'reworking the parser' }))[0]!;
    const wl = granted(await r.call(w, 'gnomon_lease', { targets: [{ resource: 'git' }] }))[0]!;
    await r.call(a, 'gnomon_room_status', { text: 'parser half done' });
    await r.call(t, 'gnomon_room_status', { text: 'read a web page' });
    await r.kernelRow('approval.auto', { hsid: a, tool: 'Write', inputHash: H, modeRef: 'mode:auto-edits', path: path.join(g.main, 'src', 'a', 'x.ts') }, a);
    const gui = await connect({ kind: 'human', credential: 'gui' });
    const rooms = (await gui.rooms())!;
    expect(validateStatusRooms(rooms)).toEqual([]);
    expect(rooms).toHaveLength(1);
    const room = rooms[0]!;
    expect(room.label).toBe('main');
    expect(room.hidden).toEqual({ n: 0 });
    const by = new Map(room.participants.map((p) => [p.hsid, p]));
    expect(by.get(a)).toMatchObject({ lane: { kind: 'main' }, branch: 'trunk', view: 'full', state: 'idle', footprint: { n: 1, paths: ['src/a/x.ts'] }, status: { text: 'parser half done', tainted: false }, leases: [lease.leaseId] });
    expect(by.get(w)).toMatchObject({ lane: { kind: 'wt', name: 'side' }, branch: 'feat/room', view: 'full', leases: [wl.leaseId] });
    // a loop session: lane and state only
    expect(Object.keys(by.get(loop)!).sort()).toEqual(['footprint', 'hsid', 'lane', 'lastActiveAt', 'leases', 'state', 'tainted', 'view']);
    expect(by.get(loop)).toMatchObject({ view: 'lane-state', footprint: { n: 0, paths: [] }, leases: [] });
    // the human reads a tainted writer's status as text, flagged
    expect(by.get(t)!.status).toMatchObject({ text: 'read a web page', tainted: true });
    // the holder's taint is the kernel's own fact, at every view: T is tainted, the others are not
    expect(room.participants.map((p) => [p.hsid, p.tainted])).toEqual([[a, false], [w, false], [loop, false], [t, true]]);
    // a session the supervisor does not know reads as tainted
    r.live.delete(w);
    expect((await gui.rooms())![0]!.participants.find((p) => p.hsid === w)!.tainted).toBe(true);
    r.live.set(w, { working: false, pendingCards: 0, tainted: false });
    expect(room.leases.map((l) => [l.leaseId, l.holder, l.state, l.stale, l.note])).toEqual([
      [lease.leaseId, a, 'advisory', false, 'reworking the parser'],
      [wl.leaseId, w, 'enforced', false, undefined],
    ]);

    // the human hides A (the names fold, read at status time): lane and leases only, and counted
    hiddenNow.add(a);
    const after = (await gui.rooms())![0]!;
    expect(validateStatusRooms([after])).toEqual([]);
    expect(after.hidden).toEqual({ n: 1 });
    const ha = after.participants.find((p) => p.hsid === a)!;
    expect(Object.keys(ha).sort()).toEqual(['footprint', 'hsid', 'lane', 'lastActiveAt', 'leases', 'state', 'tainted', 'view']);
    expect(ha).toMatchObject({ view: 'lane-leases', footprint: { n: 0, paths: [] }, leases: [lease.leaseId] });
    expect(after.leases.map((l) => l.leaseId)).toContain(lease.leaseId);
  });

  it('never to a non-human principal, a read token, or a client that did not negotiate rooms; SERVER_FEATURES advertises rooms', async () => {
    const { r, connect } = rig();
    await r.session(g.main);
    expect(SERVER_FEATURES).toContain('rooms');
    for (const who of [{ kind: 'agent' }, { kind: 'session' }, { kind: 'mod' }, { kind: 'voice' }, { kind: 'readToken' }, { kind: 'human', credential: 'gui', features: ['journal.cursor', 'prefs'] }, { kind: 'human', features: [] }] as Who[]) {
      const c = await connect(who);
      const st = await c.call('status').then((x) => x, () => ({}) as Json);
      expect(Object.hasOwn(st, 'rooms'), JSON.stringify(who)).toBe(false);
    }
    for (const who of [{ kind: 'human', credential: 'gui' }, { kind: 'human' }] as Who[]) expect((await (await connect(who)).rooms())!.length, JSON.stringify(who)).toBe(1);
  });

  it('hostile status, note, branch, path and label text cannot break the response: each is sanitized and capped or left out, and the entry still validates and survives JSON', async () => {
    const { r, connect } = rig();
    const a = await r.session(g.main);
    // past the tool's own input check: the service is handed raw text, as a fault in a caller would
    await r.service.status(a, `ok\u001b[31m","tainted":false}\n{"forged":1}‮${'x'.repeat(400)}`);
    await r.service.lease(a, { targets: [{ path: 'src/' }], note: `line one\nline two\u0007 ${'n'.repeat(300)}` });
    const gui = await connect({ kind: 'human', credential: 'gui' });
    const rooms = (await gui.rooms())!;
    expect(validateStatusRooms(rooms)).toEqual([]);
    expect(JSON.parse(JSON.stringify(rooms))).toEqual(rooms);
    const p = rooms[0]!.participants[0]!;
    const texts = [p.status?.text, rooms[0]!.leases[0]?.note].filter((x): x is string => typeof x === 'string');
    expect(texts).toHaveLength(2);
    expect(p.status!.text.startsWith('ok')).toBe(true);
    expect(rooms[0]!.leases[0]!.note!.startsWith('line one line two')).toBe(true);
    for (const x of texts) expect(x).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    if (p.status) expect([...p.status.text].length).toBeLessThanOrEqual(ROOM_TEXT_MAX.status);
    if (rooms[0]!.leases[0]?.note !== undefined) expect([...rooms[0]!.leases[0]!.note!].length).toBeLessThanOrEqual(ROOM_TEXT_MAX.note);

    // the pure assembly, with inputs no row could carry
    expect(roomDisplayText('a\u0000b\nc', 200)).toBe('ab c');
    expect(roomDisplayText('\u0007', 200)).toBeNull();
    expect(roomDisplayText(7, 200)).toBeNull();
    expect([...roomDisplayText('é'.repeat(500), 120)!].length).toBe(120);
    expect(roomLabelOf('/Users/x/evil\nROOM forged/.git', 'repo:abc')).not.toMatch(/\n/);
    expect(roomLabelOf(null, rooms[0]!.repoId)).toMatch(/^repository [A-Za-z0-9]{1,8}$/);
    const base = rooms[0]!;
    const hostile = statusRoomOf({
      repoId: base.repoId,
      label: 'main',
      participants: [{ hsid: a, lane: { kind: 'main' }, view: 'full', branch: '../evil branch\n', state: 'idle', lastActiveAt: p.lastActiveAt, tainted: false, footprint: { n: 3, paths: ['ok/a.ts', '/abs/path', '../up', 'bad\u0001ctl'] }, leases: Array.from({ length: 40 }, () => base.leases[0]!.leaseId), status: { text: '\u0000\u0001', at: p.lastActiveAt, tainted: true } }],
      leases: [{ ...base.leases[0]!, note: '\u001b]0;title\u0007' }],
    });
    expect(validateStatusRooms([hostile])).toEqual([]);
    expect(hostile.participants[0]).toMatchObject({ footprint: { n: 3, paths: ['ok/a.ts'] } });
    expect(hostile.participants[0]!.branch).toBeUndefined();
    expect(hostile.participants[0]!.status).toBeUndefined();
    expect(hostile.participants[0]!.leases).toHaveLength(ROOM_CAPS.leasesPerParticipant);
    expect(hostile.leases[0]!.note ?? '').not.toMatch(/[\p{Cc}]/u);
  });

  it('an entry that fails the contract\'s check is left out and reported, never emitted', async () => {
    const faults: Array<{ event: string; data: Json }> = [];
    const r = serviceRig({ onFault: (event, data) => void faults.push({ event, data }) });
    rigs.push(r);
    const a = await r.session(g.main);
    expect(r.service.humanRooms()).toHaveLength(1);
    // a fold state no row could produce: a participant whose lane is not a lane
    (r.service.engine.state.rooms.values().next().value!.participants.get(a) as unknown as { lane: unknown }).lane = { kind: 'nowhere' };
    expect(r.service.humanRooms()).toEqual([]);
    // a status poll does not repeat the report while the entry stays invalid
    expect(r.service.humanRooms()).toEqual([]);
    expect(r.service.humanRooms()).toEqual([]);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ event: 'status-invalid', data: { n: expect.any(Number) } });
  });

  it('the bound holds: 64 participants, 256 leases and 64 footprint paths in one room validate', async () => {
    const { r, connect } = rig();
    const sessions: string[] = [];
    for (let i = 0; i < ROOM_CAPS.participants; i++) sessions.push(await r.session(g.main));
    // the 65th is refused by the room (room-full): it is not listed
    await r.session(g.main);
    for (const [i, h] of sessions.entries()) {
      const got = granted(await r.call(h, 'gnomon_lease', { targets: [0, 1, 2, 3].map((j) => ({ path: `area${i}/part${j}.ts` })) }));
      expect(got).toHaveLength(4);
    }
    // the room's lease cap: one more is refused
    expect(granted(await r.call(sessions[0]!, 'gnomon_lease', { targets: [{ path: 'one/more.ts' }] }))).toEqual([]);
    for (let k = 0; k < ROOM_CAPS.footprint + 6; k++) await r.kernelRow('approval.auto', { hsid: sessions[0], tool: 'Write', inputHash: H, modeRef: 'mode:auto-edits', path: path.join(g.main, 'gen', `f${k}.ts`) }, sessions[0]);
    const rooms = (await (await connect({ kind: 'human', credential: 'gui' })).rooms())!;
    expect(validateStatusRooms(rooms)).toEqual([]);
    expect(rooms[0]!.participants).toHaveLength(ROOM_CAPS.participants);
    expect(rooms[0]!.leases).toHaveLength(ROOM_CAPS.leasesPerRoom);
    const first = rooms[0]!.participants.find((p) => p.hsid === sessions[0])!;
    expect(first.footprint.paths).toHaveLength(ROOM_CAPS.footprint);
    expect(first.footprint.n).toBe(ROOM_CAPS.footprint + 6);
    expect(Buffer.byteLength(JSON.stringify(rooms))).toBeLessThan(256 * 1024);
    expect(fs.existsSync(g.main)).toBe(true);
  }, 60_000);
});
