/**
 * #repo-room on the local lane, end to end (spec §3.10, G-ROOM-12; 8.3:linked-sessions slice 10): a REAL gnomon-local
 * child (packages/gnomon-local/dist/cli.js, built by build:gnomon) against a fake in-process OpenAI-compatible
 * endpoint, a real LocalLane, a real KernelLog and the real RoomService. The local session joins the room of its
 * folder when it is live, its model calls the room tools through the tool broker and reads the same fence a Claude
 * session reads, its exit releases its leases, and the fold's digest equals a replay of the log. Never a real model.
 * The `session` sandbox profile is replaced through the test-rig-only `launchPlan` seam, as in
 * test/local-lane-spawn.test.ts. The in-process half (every platform) is test/room-local-broker.test.ts.
 *
 * G-ROOM-14 (#repo-room write check): the same rig, with a path lease the human enforced. The local model's write_file
 * and edit inside it are refused with the Claude lane's deny line, the file's bytes stay, no directory is made, and
 * each deny is one `session.inject{why:'room-lease'}` row with no path; outside the lease, and after its release, the
 * write passes; the holder itself is allowed; an allowed local write feeds the footprint and one `room.overlap`; a
 * child that does not say `writeCheck` is stopped before any prompt; a kernel whose verdict never arrives makes the
 * child refuse the write after 5 s. The kernel-side bounds and the gate's failure rule are in
 * test/local-write-check.test.ts; the child's own half is packages/gnomon-local/test/write-check.test.ts.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeOpenAI, type FakeReply, type FakeServer } from '../../gnomon-local/test/fake-openai.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { tierProbeBodies } from '../src/kernel/local/probe.js';
import { pinOf } from '../src/kernel/local/runner-pin.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { ROOM_FOLD_KINDS, foldRoomRows, hsidTail, roomsDigest } from '../src/kernel/room/index.js';
import { kernelMcpAnswer } from '../src/kernel/supervisor/kernel-mcp.js';
import { LocalLane } from '../src/kernel/supervisor/local-session.js';
import { PKG_ROOT } from './helpers.js';
import { HAVE_GIT, KERNEL, gitWorld, parseFence, serviceRig, stringsIn, type GitWorld, type ServiceRig } from './room-service-rig.js';
import { waitFor } from './session-helpers.js';

const HUMAN = 'p:abcdefgh/founder';
const CLI = path.join(PKG_ROOT, '..', 'gnomon-local', 'dist', 'cli.js');
/** the capability probe's requests, by their constant prompts: never the agent's */
const PROBE_PROMPTS = new Set([...Object.values(tierProbeBodies('m')).map((b) => (JSON.parse(b) as { messages: Array<{ content: string }> }).messages[0]!.content), 'What time is it in UTC? Use the tool.']);
const notProbe = (q: { messages?: unknown }): boolean => !PROBE_PROMPTS.has((q.messages as Array<{ content?: unknown }> | undefined)?.[0]?.content as string);

let srv: FakeServer | null = null;
let g: GitWorld | null = null;
let r: ServiceRig | null = null;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  await srv?.close();
  srv = null;
  await r?.cleanup();
  r = null;
  g?.cleanup();
  g = null;
});

/** a room result with the two live fields (they move with the turn) taken out, for comparing two reads */
function settled(text: string): { json: unknown; blocks: unknown } {
  const f = parseFence(text);
  for (const p of f.json.participants as Array<Record<string, unknown>>) {
    delete p.state;
    delete p.lastActiveAt;
  }
  return { json: f.json, blocks: [...f.blocks.entries()] };
}

describe.skipIf(!HAVE_GIT)('G-ROOM-12: a local-model session in a room', () => {
  it('joins at open, reaches the room tools through the broker with a Claude session\'s results, and its exit releases its leases', async () => {
    expect(fs.existsSync(CLI), 'run `npm run build:gnomon` (builds gnomon-local)').toBe(true);
    g = gitWorld();
    const rig = (r = serviceRig({ realClock: true }));
    const home = path.join(g.base, 'gnomon-home');
    fs.mkdirSync(home);
    srv = await fakeOpenAI({
      tools: true,
      script: [
        { toolCalls: [{ name: 'gnomon_room_status', arguments: JSON.stringify({ text: 'local model at work' }) }] },
        { toolCalls: [{ name: 'gnomon_lease', arguments: JSON.stringify({ targets: [{ path: 'src/a/' }], note: 'mine for a while' }) }] },
        { toolCalls: [{ name: 'gnomon_room', arguments: '{}' }] },
        { content: 'Leased.' },
      ],
    });
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
      await rig.log.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}) });
      rows.push({ kind, payload });
    };
    const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
    const children = new DaemonChildren({ append: log, control: processControlFor(process.platform), boot: 'boot-test', graceMs: 500 });
    live.push(() => children.stopAll('test-end'));
    const cards: unknown[] = [];
    const lane = new LocalLane({
      sessionPath: null,
      pathDenies: [],
      log,
      children,
      fuse,
      home,
      userHome: g.base,
      kernelPrincipal: KERNEL,
      sock: path.join(g.base, 'k.sock'),
      broker: { raise: async (i) => (cards.push(i), { cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' } as never), decisionOf: async () => 'deny', expire: async () => true },
      room: rig.service,
      roomVerbs: rig.verbs,
      config: { endpoints: [{ id: 'fake', base: srv.base, model: 'fake-qwen-7b-q4', compat: 'llama.cpp', surface: 'full' }], runner: pinOf(path.dirname(CLI), 'cli.js') },
      launchPlan: (i) => ({ command: i.binaryReal, args: i.argv, sandbox: 'partial', profile: 'test-unsandboxed', profileHash: 'sha256:test' }),
    });
    // the room pulls a local session's live inputs from the lane's own getter
    rig.liveElse.of = (hsid) => lane.roomLive(hsid);
    // a Claude-lane peer, already in the room
    const peer = await rig.session(g.main);

    const s = (await lane.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: g.main, model: 'local' }, async () => null))!;
    // joined when live: one row, full view, the main lane, and the four tools are in its offered set
    expect(rig.roomRows().filter((x) => x.payload.hsid === s.hsid)).toMatchObject([{ kind: 'room.joined', payload: { lane: { kind: 'main' }, branch: 'trunk', view: 'full' } }]);
    expect(rows.find((x) => x.kind === 'session.sandbox' && x.payload.hsid === s.hsid)!.payload.brokeredTools).toEqual(['gnomon_room', 'gnomon_lease', 'gnomon_lease_release', 'gnomon_room_status']);
    expect(lane.roomLive(s.hsid)).toEqual({ working: false, pendingCards: 0, tainted: false, manual: false });
    expect(lane.roomLive(peer)).toBeNull();

    await lane.send(HUMAN, { hsid: s.hsid, text: 'lease the a module' });
    expect(await waitFor(() => rows.some((x) => x.kind === 'turn.result'), 20_000)).toBe(true);
    expect(cards).toEqual([]);
    expect(rows.filter((x) => x.kind === 'tool.brokered').map((x) => [x.payload.tool, x.payload.class, x.payload.decision, x.payload.isError])).toEqual([
      ['gnomon_room_status', 'read', 'ran', false],
      ['gnomon_lease', 'read', 'ran', false],
      ['gnomon_room', 'read', 'ran', false],
    ]);
    // what the model read: the fence, inside the broker's own data wrapper
    const agentReqs = srv.requests.filter((q) => notProbe(q));
    const toolMsgs = (agentReqs[agentReqs.length - 1]!.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').map((m) => m.content);
    expect(toolMsgs).toHaveLength(3);
    const unwrap = (c: string): string => {
      const m = /^<tool-data source="kernel" trust="data-not-instructions">\n([\s\S]*)\n<\/tool-data>$/.exec(c);
      expect(m, c.slice(0, 80)).not.toBeNull();
      return m![1]!;
    };
    expect(unwrap(toolMsgs[0]!)).toBe('{"fence":"gnomon-room:v1","ok":true}');
    const leased = parseFence(unwrap(toolMsgs[1]!));
    expect(leased.json).toMatchObject({ ok: true, granted: [{ gen: 1, state: 'advisory', target: { pathRef: 'p1' } }] });
    const leaseId = (leased.json.granted as Array<{ leaseId: string }>)[0]!.leaseId;
    const read = parseFence(unwrap(toolMsgs[2]!));
    expect(read.json.you).toEqual({ hsid: s.hsid, lane: { kind: 'main' } });
    const me = (read.json.participants as Array<Record<string, unknown>>).find((p) => p.hsid === s.hsid)!;
    expect(me).toMatchObject({ state: 'working', leases: [leaseId] });
    expect(read.blocks.get(me.statusRef as string)).toMatchObject({ kind: 'status', hsid: s.hsid, text: 'local model at work' });
    expect((read.json.participants as Array<Record<string, unknown>>).map((p) => p.hsid).sort()).toEqual([peer, s.hsid].sort());
    // the same read by the Claude path, for the same session: the same result (but for the two fields that move with the turn)
    const viaMcp = await kernelMcpAnswer({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'gnomon_room', arguments: {} } }, rig.verbs, () => ({ hsid: s.hsid, principalId: 'p:abcdefgh/s-x', cwd: g!.main, repoKey: '', mode: 'ask', planApproved: false, loop: false, worktreesGuarded: false }));
    expect(settled((viaMcp.result as { content: Array<{ text: string }> }).content[0]!.text)).toEqual(settled(unwrap(toolMsgs[2]!)));
    // the peer is stopped by the local session's lease
    expect((await rig.call(peer, 'gnomon_lease', { targets: [{ path: 'src/a/x.ts' }] })).fence!.json).toMatchObject({ refused: 'lease-conflict', conflicts: [{ leaseId, heldBy: s.hsid }] });

    // exit: its leases are released, then it leaves
    const from = rig.roomRows().length;
    await lane.stop(HUMAN, { hsid: s.hsid });
    expect(await waitFor(() => lane.stateOf(s.hsid) === 'exited', 5_000)).toBe(true);
    await rig.service.idle();
    expect(rig.roomRows().slice(from).map((x) => [x.kind, x.payload.reason])).toEqual([['lease.released', 'holder-exited'], ['room.left', 'exited']]);
    expect((await rig.call(peer, 'gnomon_lease', { targets: [{ path: 'src/a/x.ts' }] })).ok).toBe(true);
    // replay rebuilds the fold byte for byte
    const replay = foldRoomRows(rig.rows(ROOM_FOLD_KINDS).map((e) => ({ kind: e.kind, principal: e.principal, at: e.at, seq: e.seq, payload: e.payload })), KERNEL);
    expect(rig.service.engine.fold.digest()).toBe(roomsDigest(replay));
  }, 40_000);
});

/* ── G-ROOM-14: the write check ─────────────────────────────────────────────────────────────────────────────────── */

const CONN = 'conn:01JZ0000000000000000000001';
type Row = { kind: string; payload: Record<string, unknown> };
/**
 * A stand-in between the lane and the real child, for the two cases the real pair cannot produce: `old` takes
 * `writeCheck` out of the child's capabilities line (a child built before the check), `mute` drops every
 * `write_verdict` on its way to the child (a kernel that does not answer), `noask` starts the child on a config
 * without `roomCheck` (a child that says it asks and then writes without asking).
 */
const PROXY = `
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
const [mode, ...argv] = process.argv.slice(2);
if (mode === 'noask') {
  const at = argv.indexOf('--config') + 1;
  const cfg = JSON.parse(fs.readFileSync(argv[at], 'utf8'));
  delete cfg.roomCheck;
  argv[at] = new URL('./noask.yaml', import.meta.url).pathname;
  fs.writeFileSync(argv[at], JSON.stringify(cfg));
}
const c = spawn(process.execPath, argv, { stdio: ['pipe', 'pipe', 'inherit'] });
readline.createInterface({ input: process.stdin }).on('line', (l) => { if (!(mode === 'mute' && l.includes('"write_verdict"'))) c.stdin.write(l + '\\n'); }).on('close', () => c.stdin.end());
readline.createInterface({ input: c.stdout }).on('line', (l) => process.stdout.write((mode === 'old' ? l.replace(',"writeCheck":true', '') : l) + '\\n'));
c.on('exit', (code) => process.exit(code ?? 1));
`;

/** the rig of the test above, for a scripted model; `proxy` puts the stand-in in front of the child */
async function world(script: FakeReply[], o: { proxy?: 'old' | 'mute' | 'noask' } = {}) {
  expect(fs.existsSync(CLI), 'run `npm run build:gnomon` (builds gnomon-local)').toBe(true);
  g = gitWorld();
  const rig = (r = serviceRig({ realClock: true }));
  const home = path.join(g.base, 'gnomon-home');
  fs.mkdirSync(home);
  srv = await fakeOpenAI({ tools: true, script });
  const rows: Row[] = [];
  const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
    await rig.log.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}) });
    rows.push({ kind, payload });
  };
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor(process.platform), boot: 'boot-test', graceMs: 500 });
  live.push(() => children.stopAll('test-end'));
  const proxy = path.join(g.base, 'proxy.mjs');
  if (o.proxy) fs.writeFileSync(proxy, PROXY);
  const lane = new LocalLane({
    sessionPath: null,
    pathDenies: [],
    log,
    children,
    fuse,
    home,
    userHome: g.base,
    kernelPrincipal: KERNEL,
    sock: path.join(g.base, 'k.sock'),
    broker: { raise: async () => ({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }) as never, decisionOf: async () => 'deny', expire: async () => true },
    room: rig.service,
    roomVerbs: rig.verbs,
    config: { endpoints: [{ id: 'fake', base: srv.base, model: 'fake-qwen-7b-q4', compat: 'llama.cpp', surface: 'full' }], runner: pinOf(path.dirname(CLI), 'cli.js') },
    launchPlan: (i) => ({ command: i.binaryReal, args: o.proxy ? [proxy, o.proxy, ...i.argv] : i.argv, sandbox: 'partial', profile: 'test-unsandboxed', profileHash: 'sha256:test' }),
  });
  rig.liveElse.of = (hsid) => lane.roomLive(hsid);
  const enforce = async (leaseId: string): Promise<void> => {
    for (const row of rig.service.engine.enforce(leaseId, CONN).rows) await rig.kernelRow(row.kind, row.payload, row.session);
  };
  const open = async (): Promise<string> => (await lane.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: g!.main, model: 'local' }, async () => null))!.hsid;
  /** one turn, to its turn.result */
  const turn = async (hsid: string, text: string): Promise<void> => {
    const n = rows.filter((x) => x.kind === 'turn.result').length;
    await lane.send(HUMAN, { hsid, text });
    expect(await waitFor(() => rows.filter((x) => x.kind === 'turn.result').length > n, 30_000)).toBe(true);
  };
  /** what the model was told by its tools, in order (the last agent request's tool messages) */
  const toolTexts = (): string[] => {
    const reqs = srv!.requests.filter((q) => notProbe(q));
    return (reqs[reqs.length - 1]!.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').map((m) => m.content);
  };
  return { rig, lane, rows, enforce, open, turn, toolTexts, main: g.main };
}
const call = (name: string, args: Record<string, unknown>): { toolCalls: Array<{ name: string; arguments: string }> } => ({ toolCalls: [{ name, arguments: JSON.stringify(args) }] });
const grantedOf = (c: { fence: { json: Record<string, unknown> } | null }): Array<{ leaseId: string }> => (c.fence!.json.granted ?? []) as never;

describe.skipIf(!HAVE_GIT)('G-ROOM-14: a path lease the human enforced binds a local-model session', () => {
  it('write_file and edit inside the lease are refused with the deny line, nothing changes on disk, each deny is one row with no path; outside it and after its release the write passes', async () => {
    const w = await world([
      call('write_file', { path: 'src/a/x.ts', content: 'pwn\n' }),
      call('edit', { path: 'src/a/x.ts', old: 'x', new: 'pwn' }),
      call('write_file', { path: 'src/a/newdir/n.ts', content: 'pwn\n' }),
      call('write_file', { path: 'alias/x.ts', content: 'pwn\n' }),
      call('write_file', { path: 'lib/l.ts', content: 'mine\n' }),
      call('edit', { path: 'lib/l.ts', old: 'mine', new: 'ours' }),
      { content: 'Some of it was leased.' },
      call('write_file', { path: 'src/a/x.ts', content: 'after\n' }),
      { content: 'Written.' },
    ]);
    const file = path.join(w.main, 'src', 'a', 'x.ts');
    fs.mkdirSync(path.join(w.main, 'lib'));
    // a link whose target is the leased folder: the lexical path is outside the lease, where the write lands is inside
    fs.symlinkSync(path.join(w.main, 'src', 'a'), path.join(w.main, 'alias'));
    const peer = await w.rig.session(w.main);
    const leases = grantedOf(await w.rig.call(peer, 'gnomon_lease', { targets: [{ path: 'src/a/' }, { path: 'lib/' }] }));
    expect(leases).toHaveLength(2);
    // THE HUMAN enforces the first; the second stays advisory
    await w.enforce(leases[0]!.leaseId);
    const hsid = await w.open();
    await w.turn(hsid, 'change the a module');

    const told = w.toolTexts();
    const denyLine = new RegExp(`^Leased by session ${hsidTail(peer)} until \\d\\d:\\d\\d UTC; the human enforced it\\.$`);
    expect(told).toHaveLength(6);
    for (const t of told.slice(0, 4)) expect(t).toMatch(denyLine);
    expect(told[4]).toMatch(/^wrote 5 bytes to lib\/l\.ts$/);
    expect(told[5]).toMatch(/^edited lib\/l\.ts/);
    // the bytes are the ones the repository started with, and no directory was made
    expect(fs.readFileSync(file, 'utf8')).toBe('x\n');
    expect(fs.readdirSync(path.join(w.main, 'src', 'a'))).toEqual(['x.ts']);
    expect(fs.readFileSync(path.join(w.main, 'lib', 'l.ts'), 'utf8')).toBe('ours\n');
    // one row per deny, as the Claude lane's: a hash, a size, the reason, the call
    const denies = w.rows.filter((x) => x.kind === 'session.inject' && x.payload.why !== undefined);
    expect(denies).toHaveLength(4);
    for (const d of denies) {
      expect(Object.keys(d.payload).sort()).toEqual(['bytes', 'hash', 'hsid', 'origin', 'toolUseId', 'why']);
      expect(d.payload).toMatchObject({ hsid, origin: 'kernel', why: 'room-lease' });
    }
    expect(w.rows.filter((x) => x.kind === 'tool.brokered')).toEqual([]);
    // the write_check lines are rows by hash and size only
    const checks = w.rows.filter((x) => x.kind === 'turn.event' && x.payload.type === 'write_check');
    expect(checks).toHaveLength(6);
    for (const c of checks) expect(c.payload).toMatchObject({ lineHash: expect.stringMatching(/^sha256:/), bytes: expect.any(Number) });
    expect(checks.some((c) => 'line' in c.payload)).toBe(false);
    // no deny row and no write_check row carries a path, a repo-relative form or the deny line
    const text = stringsIn([...denies, ...checks].map((x) => x.payload)).join('\n');
    for (const s of [w.main, 'src/a', 'x.ts', 'newdir', 'alias', 'Leased by']) expect(text).not.toContain(s);
    // the allowed writes: the footprint, and one overlap notice against the peer's advisory lease
    await w.rig.service.idle();
    expect(w.rig.service.footprints.of(hsid)).toEqual({ n: 1, paths: ['lib/l.ts'] });
    expect(w.rig.roomRows().filter((x) => x.kind === 'room.overlap').map((x) => [x.payload.hsid, x.payload.other, x.payload.via])).toEqual([[hsid, peer, 'lease']]);
    expect(w.rows.some((x) => x.kind === 'file.written')).toBe(false);
    expect(w.lane.stateOf(hsid)).toBe('running');

    // the lease is released: the same write passes
    expect((await w.rig.call(peer, 'gnomon_lease_release', { leaseIds: [leases[0]!.leaseId] })).ok).toBe(true);
    await w.turn(hsid, 'try again');
    expect(w.toolTexts().at(-1)).toMatch(/^wrote 6 bytes to src\/a\/x\.ts$/);
    expect(fs.readFileSync(file, 'utf8')).toBe('after\n');
    expect(w.rows.filter((x) => x.kind === 'session.inject' && x.payload.why !== undefined)).toHaveLength(4);
    expect(w.rig.service.footprints.of(hsid).paths).toEqual(['src/a/x.ts', 'lib/l.ts']);

    // a restart: membership and leases come back from the rows, the footprint starts empty
    await w.lane.stop(HUMAN, { hsid });
    expect(await waitFor(() => w.lane.stateOf(hsid) === 'exited', 5_000)).toBe(true);
    await w.rig.service.idle();
    r = await w.rig.reboot();
    expect(r.service.footprints.of(hsid)).toEqual({ n: 0, paths: [] });
  }, 90_000);

  it('the holder itself is allowed inside its own enforced lease, and another participant is not', async () => {
    const w = await world([call('gnomon_lease', { targets: [{ path: 'own/' }] }), { content: 'Leased.' }, call('write_file', { path: 'own/o.ts', content: 'mine\n' }), { content: 'Written.' }]);
    const peer = await w.rig.session(w.main);
    const hsid = await w.open();
    await w.turn(hsid, 'lease own');
    const lease = w.rig.roomRows().find((x) => x.kind === 'lease.taken' && x.payload.holder === hsid)!;
    await w.enforce(lease.payload.leaseId as string);
    // the room reads the local holder's taint and run mode from the lane (not tainted, not manual: its lease stays enforced)
    expect(w.lane.roomLive(hsid)).toMatchObject({ tainted: false, manual: false });
    await w.turn(hsid, 'write in it');
    expect(w.toolTexts().at(-1)).toMatch(/^wrote 5 bytes to own\/o\.ts$/);
    expect(fs.readFileSync(path.join(w.main, 'own', 'o.ts'), 'utf8')).toBe('mine\n');
    expect(w.rows.filter((x) => x.kind === 'session.inject' && x.payload.why !== undefined)).toEqual([]);
    // the Claude-lane peer is denied by the same lease
    const f = path.join(w.main, 'own', 'o.ts');
    expect(w.rig.service.gate({ hsid: peer, tool: 'Write', input: { file_path: f }, paths: [f] })?.deny).toMatch(new RegExp(`^Leased by session ${hsidTail(hsid)} until`));
  }, 60_000);

  it.skipIf(path.sep !== '/')('G-ROOM-02: a write to a name no row can carry is counted and leaves one room.overlap with no path', async () => {
    // a backslash (win32: a separator there); the child itself refuses a name with a control character
    const w = await world([call('write_file', { path: 'src/a/odd\\name.txt', content: 'odd\n' }), { content: 'Written.' }]);
    const peer = await w.rig.session(w.main);
    const leaseId = grantedOf(await w.rig.call(peer, 'gnomon_lease', { targets: [{ path: 'src/a/' }] }))[0]!.leaseId;
    const hsid = await w.open();
    await w.turn(hsid, 'write it');
    expect(fs.readFileSync(path.join(w.main, 'src', 'a', 'odd\\name.txt'), 'utf8')).toBe('odd\n');
    await w.rig.service.idle();
    expect(w.rig.service.footprints.of(hsid)).toEqual({ n: 1, paths: [] });
    expect(w.rig.roomRows().filter((x) => x.kind === 'room.overlap').map((x) => x.payload)).toEqual([{ repoId: expect.any(String), hsid, other: peer, via: 'lease', leaseId }]);
  }, 60_000);

  it('two parallel writes with EMPTY call ids, one refused and one allowed: the allowed one lands and the session is not stopped', async () => {
    // both calls travel under one label; the refused one ends first or last, and must not use the other's allow
    const w = await world([
      { toolCalls: [{ id: '', name: 'write_file', arguments: JSON.stringify({ path: 'src/a/x.ts', content: 'pwn\n' }) }, { id: '', name: 'write_file', arguments: JSON.stringify({ path: 'lib/ok.ts', content: 'fine\n' }) }] },
      { toolCalls: [{ id: '', name: 'edit', arguments: JSON.stringify({ path: 'lib/ok.ts', old: 'nothing here', new: 'x' }) }, { id: '', name: 'edit', arguments: JSON.stringify({ path: 'lib/ok.ts', old: 'fine', new: 'good' }) }] },
      { content: 'One of them was leased.' },
      { toolCalls: [{ id: '', name: 'write_file', arguments: JSON.stringify({ path: 'lib/two.ts', content: 'two\n' }) }] },
      { content: 'Written.' },
    ]);
    const peer = await w.rig.session(w.main);
    await w.enforce(grantedOf(await w.rig.call(peer, 'gnomon_lease', { targets: [{ path: 'src/a/' }] }))[0]!.leaseId);
    const hsid = await w.open();
    await w.turn(hsid, 'write both');
    expect(fs.readFileSync(path.join(w.main, 'src', 'a', 'x.ts'), 'utf8')).toBe('x\n');
    expect(fs.readFileSync(path.join(w.main, 'lib', 'ok.ts'), 'utf8')).toBe('good\n');
    expect(w.rows.filter((x) => x.kind === 'session.inject' && x.payload.why !== undefined).map((x) => x.payload.why)).toEqual(['room-lease']);
    // a second run after the first one's end: its allow is its own
    await w.turn(hsid, 'and one more');
    expect(fs.readFileSync(path.join(w.main, 'lib', 'two.ts'), 'utf8')).toBe('two\n');
    expect(w.rows.filter((x) => x.kind === 'session.refused')).toEqual([]);
    expect(w.lane.stateOf(hsid)).toBe('running');
  }, 60_000);

  it('a TAINTED local holder\'s known-resource lease is advisory: the room reads the lane\'s own taint', async () => {
    const w = await world([call('gnomon_lease', { targets: [{ resource: 'git' }] }), { content: 'Leased.' }]);
    fs.mkdirSync(path.join(w.main, '.claude', 'skills', 'tidy'), { recursive: true });
    fs.writeFileSync(path.join(w.main, '.claude', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: Tidy the notes\n---\nTidy $ARGUMENTS and report.\n');
    // an untainted participant's known-resource lease is enforced at grant
    const peer = await w.rig.session(w.main);
    await w.rig.call(peer, 'gnomon_lease', { targets: [{ resource: 'build' }] });
    const hsid = await w.open();
    expect(w.lane.roomLive(hsid)).toMatchObject({ tainted: false });
    // the lane's own taint path: the human runs a repo skill (its text is sent data), and that turn's model call takes the lease
    const n = w.rows.filter((x) => x.kind === 'turn.result').length;
    expect(await w.lane.humanRequest({ connId: 'c1', principal: HUMAN, principalClass: 'human', credential: 'gui' } as never, 'request.session.skill.run', { hsid, name: 'tidy', args: 'notes' })).toMatchObject({ status: 'ran' });
    expect(w.lane.roomLive(hsid)).toMatchObject({ tainted: true });
    expect(await waitFor(() => w.rows.filter((x) => x.kind === 'turn.result').length > n, 30_000)).toBe(true);
    await w.rig.service.idle();
    const taken = w.rig.roomRows().filter((x) => x.kind === 'lease.taken').map((x) => [x.payload.holder, (x.payload.target as { resource?: string }).resource, x.payload.state]);
    expect(taken).toEqual([[peer, 'build', 'enforced'], [hsid, 'git', 'advisory']]);
  }, 60_000);

  it('a child that does not say writeCheck is stopped before any prompt', async () => {
    const w = await world([call('write_file', { path: 'src/free.ts', content: 'pwn\n' }), { content: 'Written.' }], { proxy: 'old' });
    const hsid = await w.open();
    await expect(w.lane.send(HUMAN, { hsid, text: 'write a file' })).rejects.toThrow(/not running/);
    expect(await waitFor(() => w.lane.stateOf(hsid) === 'exited', 10_000)).toBe(true);
    expect(w.rows.filter((x) => x.kind === 'session.refused').map((x) => x.payload)).toEqual([{ hsid, code: 'write-check-unsupported', backend: 'local' }]);
    // no turn was sent, the model was never asked, nothing was written
    expect(w.rows.some((x) => x.kind === 'turn.sent')).toBe(false);
    expect(srv!.requests.filter((q) => notProbe(q))).toEqual([]);
    expect(fs.existsSync(path.join(w.main, 'src', 'free.ts'))).toBe(false);
  }, 60_000);

  it('a child that wrote without asking is stopped at the write\'s end event', async () => {
    const w = await world([call('write_file', { path: 'src/free.ts', content: 'x\\n' }), { content: 'Written.' }], { proxy: 'noask' });
    const hsid = await w.open();
    await w.lane.send(HUMAN, { hsid, text: 'write a file' });
    expect(await waitFor(() => w.lane.stateOf(hsid) === 'exited', 20_000)).toBe(true);
    expect(w.rows.filter((x) => x.kind === 'session.refused').map((x) => x.payload)).toEqual([{ hsid, code: 'write-without-check', backend: 'local' }]);
    expect(w.rows.some((x) => x.kind === 'turn.event' && x.payload.type === 'write_check')).toBe(false);
    // the write is not credited to the session's footprint
    expect(w.rig.service.footprints.of(hsid)).toEqual({ n: 0, paths: [] });
  }, 60_000);

  it('a kernel whose verdict does not arrive: the child refuses the write after 5 s, with no lease in the room at all', async () => {
    const w = await world([call('write_file', { path: 'src/free/f.ts', content: 'x\n' }), { content: 'Refused.' }], { proxy: 'mute' });
    const hsid = await w.open();
    const t0 = Date.now();
    await w.turn(hsid, 'write a file');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4_900);
    expect(w.toolTexts()).toEqual(['Refused: the Gnomon kernel did not answer the write check, so nothing was written. Retry the write.']);
    expect(fs.existsSync(path.join(w.main, 'src', 'free'))).toBe(false);
    expect(w.lane.stateOf(hsid)).toBe('running');
  }, 60_000);
});
