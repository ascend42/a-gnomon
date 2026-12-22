// @gnomon-platform: darwin
/**
 * #repo-room, where a lease acts, through the #supervisor and the FAKE claude (never the real one), under the real
 * session profile (spec §3.10; 8.3:linked-sessions slice 11). A real #approval-broker, a real #budget-fuse and the
 * real RoomService fed every row the kernel writes.
 *   - G-ROOM-06: under auto-edits an edit into another session's ADVISORY lease passes exactly as with no lease
 *     (approval.auto, no card) and writes one `room.overlap`; into a lease the HUMAN enforced it is denied with the
 *     kernel line and NO card is raised, through every allow route: auto-edits, a standing Always rule, and the
 *     card of `ask` mode (which is never raised); the holder itself is not denied; a card that exists anyway
 *     carries the room's one line;
 *   - G-ROOM-06, odd names: a file whose name no room row can carry is denied the same way in auto-edits, ask and
 *     manual, with no card, and again by the next kernel once the session is resumed; under an ADVISORY lease its write,
 *     allowed by a card, an Always rule or auto-edits, is counted in the footprint and leaves one `room.overlap` with no
 *     `path` (G-ROOM-02), though no `file.written` row carries it;
 *   - G-ROOM-13: session B runs a fixed series of edits, Bash commands and one kernel git verb; session A runs every
 *     lease tool call it can. B's raised cards and the outcome of every one of its file-tool and Bash permission
 *     requests are IDENTICAL to the run where A does nothing. The one boundary: B's kernel git verb is refused
 *     `leased` under A's enforced `git` lease (G-ROOM-08), with no card. Only when the human enforces one of A's
 *     leases does B get one more deny, and still no extra card.
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mintId, validateKindPayload } from '@a-company/gnomon-contracts';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { approveMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { GitVerbs } from '../src/kernel/git/kernel-verbs.js';
import { ROOM_FOLD_KINDS, ROOM_GATE_FAILED_LINE, RoomService, RoomVerbs, hsidTail } from '../src/kernel/room/index.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { claudeMemoryDirs } from '../src/kernel/supervisor/mark-watch.js';
import { RESOLVE_STEPS_MAX, ResolveSteps } from '../src/kernel/manifest/policy.js';
import { deniedWrite, PATH_TOO_LONG_LINE, PATH_UNRESOLVED_LINE } from '../src/kernel/supervisor/permission.js';
import { planResume, resumeAfterUpgrade } from '../src/kernel/supervisor/resume.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { chainWorld } from './link-chain.js';
import { git, parseFence } from './room-service-rig.js';
import { sessionWorld, setMode, trace, waitFor, type SessionWorld } from './session-helpers.js';

const SANDBOX_OK = darwinFloor().ok && spawnSync('git', ['--version']).status === 0;
const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
const GUI = { connId: 'conn:gui', principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' } as const;
const CONN = 'conn:01JZ0000000000000000000001';

let w: SessionWorld;
const live: Array<() => Promise<unknown>> = [];
const worlds: SessionWorld[] = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  for (const x of worlds.splice(0)) x.cleanup();
});

type Row = { id: string; seq: number; kind: string; principal: string; keyId: string; at: string; payload: Record<string, unknown>; session?: string };

function repoAt(dir: string): void {
  fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'src', 'a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'a', 'x.ts'), 'x\n');
  git(dir, 'init', '-q');
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  git(dir, 'add', 'src');
  git(dir, 'commit', '-q', '-m', 'init');
}

/** One kernel: supervisor, broker, fuse, children and the room, writing into `rows`. */
function kernel(rows: Row[], withRoom = true) {
  let service!: RoomService;
  const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
    // as the real log (kernel-log.ts): a file.written row its closed check refuses is not appended
    if (kind === 'file.written' && validateKindPayload(kind, payload).length) throw new Error(`refused: ${kind}`);
    const row: Row = { id: mintId('ev'), seq: rows.length, kind, principal: KERNEL, keyId: 'key:kernel', at: new Date().toISOString(), payload, ...(ids.session ? { session: ids.session } : {}) };
    rows.push(row);
    service?.observe(row as never);
  };
  const names = new Map<string, string>();
  const modes = new Map<string, string>();
  const rule = { on: false, asked: 0 };
  let sup!: SessionSupervisor;
  service = new RoomService({ kernelPrincipal: KERNEL, append: (kind, payload, ids) => log(kind, payload, ids), live: (hsid) => sup.roomLive(hsid), nameOf: (h) => names.get(h) ?? null });
  // boot: seeded from the rows of the kernel before it, if there was one
  service.seed(rows.filter((x) => (ROOM_FOLD_KINDS as readonly string[]).includes(x.kind)) as never);
  live.push(() => service.close());
  const verbs = new RoomVerbs({ room: service, nameOf: (h) => names.get(h) ?? null });
  const signer = SoftwareEd25519Signer.generate('kernel');
  const fuse = new BudgetFuse({ kernel: signer, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ring = new KeyRing();
  const keyId = ring.addP256(publicKey);
  const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
  const broker = new ApprovalBroker({ kernel: signer, kernelPrincipal: KERNEL, log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
  // every card the supervisor raises, as it raised it
  const raised: Array<{ hsid?: string; tool?: string; lines: string[] }> = [];
  const raise0 = broker.raise.bind(broker);
  (broker as { raise: unknown }).raise = async (inp: Parameters<typeof raise0>[0]) => {
    raised.push({ hsid: (inp as { hsid?: string }).hsid, tool: (inp as { tool?: string }).tool, lines: [...((inp as { lines?: string[] }).lines ?? [])] });
    return raise0(inp);
  };
  sup = new SessionSupervisor({
    log, children, fuse, broker, home: w.home, userHome: w.userHome, kernelPrincipal: KERNEL, sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ HOME: w.userHome, PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 10_000, allowScripts: true,
    runMode: (hsid: string) => ({ effective: (modes.get(hsid) ?? 'auto-edits') as never, ceiling: 'auto-edits' as never }),
    // a standing Always rule for Write, when the test turns it on
    alwaysRule: (_keys: unknown, tool: string) => {
      if (tool !== 'Write') return null;
      rule.asked += 1;
      return rule.on ? { ruleId: 'rule:01HZZZZZZZZZZZZZZZZZZZZZZZ' } : null;
    },
    ...(withRoom ? { room: service, roomVerbs: verbs } : {}),
    // the kernel git verbs, asking the room as the daemon wires them
    gitVerbs: new GitVerbs({ log, broker, gnomonHome: w.home, userHome: () => w.userHome, leased: (h) => service.gitGate(h) }),
  } as never);
  live.push(() => children.stopAll('test-end'));
  const sig = (cardId: string, decision: string) => cryptoSign('sha256', signaturePreimage('approve', approveMessage({ cardId, decision, cardContentHash: broker.card(cardId)!.contentHash, approverPrincipalId: HUMAN })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const approve = (cardId: string, decision: string) => broker.approve(GUI as never, { cardId, decision, decisionSig: sig(cardId, decision) });
  /** the human enforces a lease (slice 12 serves the request; here the engine's rows are written as the kernel's) */
  const enforce = async (leaseId: string): Promise<void> => {
    for (const r of service.engine.enforce(leaseId, CONN).rows) await log(r.kind, r.payload, r.session !== undefined ? { session: r.session } : {});
  };
  return { sup, broker, service, names, modes, rule, raised, approve, enforce, log };
}
type K = ReturnType<typeof kernel>;

const of = (rows: Row[], kind: string, hsid: string): Row[] => rows.filter((x) => x.kind === kind && (x.payload.hsid === hsid || x.session === hsid));
const roomKind = (rows: Row[], kind: string): Row[] => rows.filter((x) => x.kind === kind && (ROOM_FOLD_KINDS as readonly string[]).includes(x.kind));
let stepN = 0;
function callSteps(id: string, tool: string, args: Record<string, unknown>): unknown[] {
  return [
    { request: { id: `perm-${id}`, toolUseId: `toolu_${id}`, tool: `mcp__gnomon__${tool}`, input: args } },
    { line: { type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'gnomon', message: { jsonrpc: '2.0', id: ++stepN, method: 'tools/call', params: { name: tool, arguments: args } } } } },
  ];
}
const writeStep = (id: string, file: string): unknown => ({ request: { id, toolUseId: `toolu_${id.replace(/[^a-z0-9]/gi, '')}`, tool: 'Write', input: { file_path: file, content: id } } });
const bashStep = (id: string, command: string): unknown => ({ request: { id, toolUseId: `toolu_${id.replace(/[^a-z0-9]/gi, '')}`, tool: 'Bash', input: { command } } });
/** Start one turn of a session with these steps; resolves when its result row is written. */
async function turn(k: K, rows: Row[], hsid: string, steps: unknown[], mid?: () => Promise<void>): Promise<void> {
  const before = of(rows, 'turn.result', hsid).length;
  setMode(w, { reloadPerTurn: true, permissionAsk: { steps, awaitMcp: true, serial: true } });
  await k.sup.send(HUMAN, { hsid, text: 'go' });
  if (mid) await mid();
  expect(await waitFor(() => of(rows, 'turn.result', hsid).length > before, 30_000), `the turn of ${hsid} ended`).toBe(true);
}
const perm = (id: string): Record<string, unknown> | undefined => trace(w).filter((t) => t.t === 'perm-answer' && t.id === id).pop();
function mcpJson(id: string): Record<string, unknown> {
  const t = trace(w).filter((x) => x.t === 'mcp-answer' && x.id === id).pop();
  expect(t, `an answer to ${id}`).toBeDefined();
  const text = ((t!.mcp as { result?: { content?: Array<{ text: string }> } } | null)?.result?.content?.[0]?.text) ?? '';
  return parseFence(text).json;
}
/** While a turn runs: decide every pending card of the session with `decision`, until `n` were decided. */
function decideCards(k: K, hsid: string, decision: string, n: number): () => Promise<void> {
  return async () => {
    const seen = new Set<string>();
    const end = Date.now() + 25_000;
    // one at a time: the broker takes one presence prompt per connection
    while (seen.size < n && Date.now() < end) {
      const c = k.broker.cards().find((x) => x.state === 'pending' && (x as { hsid?: string }).hsid === hsid && !seen.has(x.cardId));
      if (!c) {
        await new Promise((r) => setTimeout(r, 30));
        continue;
      }
      seen.add(c.cardId);
      await k.approve(c.cardId, decision);
    }
    expect(seen.size, `${n} cards of ${hsid} were raised`).toBe(n);
  };
}

describe.skipIf(!SANDBOX_OK)('#repo-room where a lease acts, through sessions (the fake claude)', () => {
  it('G-ROOM-06: an advisory lease changes no pass and writes one room.overlap; a human-enforced lease denies with no card through every allow route', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const f = (...p: string[]): string => path.join(w.cwd, ...p);

    // the baseline: B writes under auto-edits with nothing leased
    await turn(k, rows, b.hsid, [writeStep('b-0', f('src', 'b', 'zero.ts'))]);
    expect(perm('b-0')).toMatchObject({ behavior: 'allow' });
    const base = { autos: of(rows, 'approval.auto', b.hsid).filter((x) => x.payload.tool === 'Write').length, cards: k.raised.length };
    expect(base).toEqual({ autos: 1, cards: 0 });

    // A leases src/a/ (advisory): B's edit into it passes exactly as before
    await turn(k, rows, a.hsid, callSteps('a-lease', 'gnomon_lease', { targets: [{ path: 'src/a/' }], ttlMin: 60 }));
    const lease = (mcpJson('a-lease').granted as Array<{ leaseId: string; state: string }>)[0]!;
    expect(lease.state).toBe('advisory');
    await turn(k, rows, b.hsid, [writeStep('b-1', f('src', 'a', 'one.ts'))]);
    expect(perm('b-1')).toMatchObject({ behavior: 'allow' });
    expect(k.raised).toHaveLength(0);
    const auto = of(rows, 'approval.auto', b.hsid).filter((x) => x.payload.tool === 'Write');
    expect(auto).toHaveLength(2);
    expect(auto[1]!.payload).toMatchObject({ modeRef: 'mode:auto-edits' });
    expect(fs.readFileSync(f('src', 'a', 'one.ts'), 'utf8')).toBe('b-1');
    await k.service.idle();
    expect(await waitFor(() => roomKind(rows, 'room.overlap').length === 1)).toBe(true);
    expect(roomKind(rows, 'room.overlap')[0]!.payload).toMatchObject({ hsid: b.hsid, other: a.hsid, path: 'src/a/one.ts', via: 'lease', leaseId: lease.leaseId });
    // its file.written row a moment later adds no second row
    expect(await waitFor(() => of(rows, 'file.written', b.hsid).some((x) => x.payload.path === 'src/a/one.ts'))).toBe(true);
    await k.service.idle();
    expect(roomKind(rows, 'room.overlap')).toHaveLength(1);

    // a card that exists anyway (ask mode) carries the room's one line, and its allow still works
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('b-2', f('src', 'a', 'two.ts'))], decideCards(k, b.hsid, 'allow', 1));
    expect(perm('b-2')).toMatchObject({ behavior: 'allow' });
    expect(k.raised).toHaveLength(1);
    expect(k.raised[0]!.lines).toContain(`Room: session ${hsidTail(a.hsid)} holds an advisory lease on this file in the main checkout.`);
    k.modes.set(b.hsid, 'auto-edits');
    // an edit a card allowed is an allowed write too: its file.written row leaves the overlap row of that path
    expect(await waitFor(() => roomKind(rows, 'room.overlap').length === 2)).toBe(true);
    expect(roomKind(rows, 'room.overlap')[1]!.payload).toMatchObject({ hsid: b.hsid, other: a.hsid, path: 'src/a/two.ts', via: 'lease' });

    // THE HUMAN enforces A's lease
    await k.enforce(lease.leaseId);
    const denyLine = new RegExp(`^Leased by session ${hsidTail(a.hsid)} until \\d\\d:\\d\\d UTC; the human enforced it\\.$`);
    const injects = (): Row[] => of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'room-lease');
    // route 1: auto-edits
    await turn(k, rows, b.hsid, [writeStep('b-3', f('src', 'a', 'three.ts'))]);
    expect(perm('b-3')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b-3')!.message)).toMatch(denyLine);
    expect(fs.existsSync(f('src', 'a', 'three.ts'))).toBe(false);
    expect(injects()).toHaveLength(1);
    expect(injects()[0]!.payload).toMatchObject({ answer: 'deny', channel: 'permission' });
    // route 2: a standing Always rule for the tool
    k.rule.on = true;
    const asked = k.rule.asked;
    await turn(k, rows, b.hsid, [writeStep('b-4', f('src', 'a', 'four.ts'))]);
    expect(perm('b-4')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b-4')!.message)).toMatch(denyLine);
    expect(k.rule.asked).toBe(asked); // the rule was never consulted
    // the rule does pass an edit outside the lease in ask mode (so it is a real allow route)
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('b-5', f('docs', 'ruled.md'))]);
    expect(perm('b-5')).toMatchObject({ behavior: 'allow' });
    expect(of(rows, 'approval.auto', b.hsid).at(-1)!.payload).toMatchObject({ modeRef: 'rule:rule:01HZZZZZZZZZZZZZZZZZZZZZZZ' });
    k.rule.on = false;
    // route 3: the card of ask mode is never raised, so its allow cannot be reached
    const cards = k.raised.length;
    await turn(k, rows, b.hsid, [writeStep('b-6', f('src', 'a', 'six.ts'))]);
    expect(perm('b-6')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b-6')!.message)).toMatch(denyLine);
    expect(k.raised).toHaveLength(cards);
    expect(k.broker.cards().filter((c) => c.state === 'pending')).toEqual([]);
    // manual mode with an approved plan has no auto-edits pass at all: the tool's own path is judged
    expect(k.service.gate({ hsid: b.hsid, tool: 'Write', input: { file_path: f('src', 'a', 'x.ts') }, paths: null })!.deny).toMatch(denyLine);
    k.modes.set(b.hsid, 'auto-edits');
    for (const n of ['three', 'four', 'six']) expect(fs.existsSync(f('src', 'a', `${n}.ts`))).toBe(false);
    expect(injects()).toHaveLength(3);
    // no approval.auto row was written for a denied edit, and no overlap row either
    expect(of(rows, 'approval.auto', b.hsid).filter((x) => String(x.payload.path ?? '').includes(`${path.sep}src${path.sep}a${path.sep}`)).map((x) => path.basename(String(x.payload.path)))).toEqual(['one.ts']);
    await k.service.idle();
    expect(roomKind(rows, 'room.overlap').map((x) => x.payload.path)).toEqual(['src/a/one.ts', 'src/a/two.ts']);
    // every form of the path, through the real permission path: a relative path, a link to the leased folder, and
    // the other file tools
    fs.symlinkSync(f('src', 'a'), f('alias'));
    const cardsNow = k.raised.length;
    await turn(k, rows, b.hsid, [
      { request: { id: 'b-rel', toolUseId: 'toolu_brel', tool: 'Write', input: { file_path: 'src/a/rel.ts', content: 'x' } } },
      writeStep('b-link', f('alias', 'link.ts')),
      { request: { id: 'b-multi', toolUseId: 'toolu_bmulti', tool: 'MultiEdit', input: { file_path: f('src', 'a', 'x.ts'), edits: [{ old_string: 'x', new_string: 'y' }] } } },
      { request: { id: 'b-nb', toolUseId: 'toolu_bnb', tool: 'NotebookEdit', input: { notebook_path: f('src', 'a', 'n.ipynb'), new_source: '1' } } },
    ]);
    for (const id of ['b-rel', 'b-link', 'b-multi', 'b-nb']) {
      expect(perm(id), id).toMatchObject({ behavior: 'deny' });
      expect(String(perm(id)!.message), id).toMatch(denyLine);
    }
    expect(k.raised).toHaveLength(cardsNow);
    expect(fs.existsSync(f('src', 'a', 'link.ts'))).toBe(false);
    expect(injects()).toHaveLength(7);
    // manual mode with an approved plan (no auto-edits pass exists there): the write would be a card; it is denied
    // with no card, and a write outside the lease still gets its card
    k.modes.set(b.hsid, 'manual');
    await turn(k, rows, b.hsid, [{ request: { id: 'b-plan', toolUseId: 'toolu_bplan', tool: 'ExitPlanMode', input: { plan: 'edit src/a' } } }], decideCards(k, b.hsid, 'approve-plan', 1));
    expect(perm('b-plan')).toMatchObject({ behavior: 'allow' });
    const cardsManual = k.raised.length;
    await turn(k, rows, b.hsid, [writeStep('b-man', f('src', 'a', 'man.ts')), writeStep('b-man-ok', f('docs', 'man.md'))], decideCards(k, b.hsid, 'allow', 1));
    expect(perm('b-man')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b-man')!.message)).toMatch(denyLine);
    expect(perm('b-man-ok')).toMatchObject({ behavior: 'allow' });
    expect(k.raised).toHaveLength(cardsManual + 1);
    expect(k.raised.at(-1)!.tool).toBe('Write');
    k.modes.set(b.hsid, 'auto-edits');
    // a check that fails under a human-enforced lease: denied with its own line and its own `why`, no card
    const checkWrite = k.service.engine.checkWrite.bind(k.service.engine);
    (k.service.engine as { checkWrite: unknown }).checkWrite = (): never => {
      throw new Error('fault injection');
    };
    await turn(k, rows, b.hsid, [writeStep('b-fail', f('src', 'b', 'fail.ts'))]);
    (k.service.engine as { checkWrite: unknown }).checkWrite = checkWrite;
    expect(perm('b-fail')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b-fail')!.message)).toBe(ROOM_GATE_FAILED_LINE);
    expect(of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'room-lease-check-failed')).toHaveLength(1);
    expect(injects()).toHaveLength(8);
    expect(k.raised).toHaveLength(cardsManual + 1);
    // the holder itself is not denied, and B outside the lease is not denied
    await turn(k, rows, a.hsid, [writeStep('a-own', f('src', 'a', 'mine.ts'))]);
    expect(perm('a-own')).toMatchObject({ behavior: 'allow' });
    await turn(k, rows, b.hsid, [writeStep('b-7', f('src', 'b', 'seven.ts'))]);
    expect(perm('b-7')).toMatchObject({ behavior: 'allow' });
  }, 120_000);

  it('G-ROOM-06: a relative and a padded write a card allowed reach the footprint and leave one room.overlap each; under an enforced lease a padded one gets the lease line and a path too long to open its own', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const pad = './'.repeat(2100);
    await turn(k, rows, a.hsid, callSteps('pad-lease', 'gnomon_lease', { targets: [{ path: 'src/a/' }], ttlMin: 60 }));
    const lease = (mcpJson('pad-lease').granted as Array<{ leaseId: string }>)[0]!;
    // ask mode: a card allows them, so the file.written row is the only one that names the file
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('pad-1', 'src/a/rel.ts'), writeStep('pad-2', `${pad}src/a/pad.ts`)], decideCards(k, b.hsid, 'allow', 2));
    await waitFor(() => roomKind(rows, 'room.overlap').length >= 2);
    await k.service.idle();
    expect(of(rows, 'file.written', b.hsid).map((x) => x.payload.path)).toEqual(['src/a/rel.ts', 'src/a/pad.ts']);
    expect(roomKind(rows, 'room.overlap').map((x) => [x.payload.hsid, x.payload.path])).toEqual([[b.hsid, 'src/a/rel.ts'], [b.hsid, 'src/a/pad.ts']]);
    await turn(k, rows, a.hsid, callSteps('pad-room', 'gnomon_room', {}));
    expect((mcpJson('pad-room').participants as Array<{ hsid: string; footprint: { n: number } }>).find((x) => x.hsid === b.hsid)!.footprint.n).toBe(2);

    // the human enforces the lease: the padded path is the plain file; an endless one inside it is refused first
    await k.enforce(lease.leaseId);
    const cards = k.raised.length;
    for (const mode of ['ask', 'auto-edits']) {
      k.modes.set(b.hsid, mode);
      await turn(k, rows, b.hsid, [writeStep(`pad-3-${mode}`, `${pad}src/a/no.ts`), writeStep(`pad-4-${mode}`, `src/a/${'zq/'.repeat(20_000)}x`)]);
      expect(String(perm(`pad-3-${mode}`)!.message)).toMatch(/^Leased by session /);
      expect(perm(`pad-4-${mode}`)).toMatchObject({ behavior: 'deny', message: PATH_TOO_LONG_LINE });
    }
    expect(of(rows, 'session.inject', b.hsid).filter((x) => x.payload.answer === 'deny').map((x) => x.payload.why)).toEqual(['room-lease', 'path-too-long', 'room-lease', 'path-too-long']);
    expect(k.raised).toHaveLength(cards);
    expect(fs.readdirSync(path.join(w.cwd, 'src', 'a')).sort()).toEqual(['pad.ts', 'rel.ts', 'x.ts']);
  }, 120_000);

  it('G-ROOM-06: a file name no room row can carry is denied with no card in auto-edits, ask and manual, and after a kernel restart and resume', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const old = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await old.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const b = await old.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const f = (...p: string[]): string => path.join(w.cwd, ...p);
    fs.mkdirSync(f('shared'));
    await turn(old, rows, a.hsid, callSteps('odd-lease', 'gnomon_lease', { targets: [{ path: 'shared/' }], ttlMin: 60 }));
    await old.enforce((mcpJson('odd-lease').granted as Array<{ leaseId: string }>)[0]!.leaseId);
    const denyLine = new RegExp(`^Leased by session ${hsidTail(a.hsid)} until \\d\\d:\\d\\d UTC; the human enforced it\\.$`);
    // (the last: a letter whose lower case is longer, below a root with upper-case letters)
    const names = ['plain.txt', 'back\\slash.txt', 'a\tb.txt', 'a\nb.txt', 'a\u001bb.txt', 'a\u007fb.txt', '\u0130.txt'];
    /** B writes every name into the leased folder: each is denied with the kernel line, and no card is raised. */
    const allDenied = async (k: K, tag: string): Promise<void> => {
      const cards = k.raised.length;
      const injects = of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'room-lease').length;
      const autos = of(rows, 'approval.auto', b.hsid).length;
      await turn(k, rows, b.hsid, names.map((n, i) => writeStep(`${tag}-${i}`, f('shared', n))));
      names.forEach((n, i) => {
        expect(perm(`${tag}-${i}`), `${tag} ${JSON.stringify(n)}`).toMatchObject({ behavior: 'deny' });
        expect(String(perm(`${tag}-${i}`)!.message), `${tag} ${JSON.stringify(n)}`).toMatch(denyLine);
      });
      expect(k.raised, tag).toHaveLength(cards);
      expect(of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'room-lease').length - injects, tag).toBe(names.length);
      expect(of(rows, 'approval.auto', b.hsid), tag).toHaveLength(autos);
      expect(fs.readdirSync(f('shared')), tag).toEqual([]);
    };
    await allDenied(old, 'odd-auto');
    // the same names outside the lease are not the room's business
    await turn(old, rows, b.hsid, [writeStep('odd-out', f('shared2', 'back\\slash.txt'))]);
    expect(perm('odd-out')).toMatchObject({ behavior: 'allow' });
    old.modes.set(b.hsid, 'ask');
    await allDenied(old, 'odd-ask');
    old.modes.set(b.hsid, 'manual');
    await turn(old, rows, b.hsid, [{ request: { id: 'odd-plan', toolUseId: 'toolu_oddplan', tool: 'ExitPlanMode', input: { plan: 'edit shared' } } }], decideCards(old, b.hsid, 'approve-plan', 1));
    await allDenied(old, 'odd-manual');
    await old.service.idle();
    expect(roomKind(rows, 'room.overlap')).toEqual([]);

    // the kernel is replaced: both sessions drain, the next kernel is seeded from the log and resumes them
    await old.sup.drain({ deadlineMs: 400 });
    await old.service.idle();
    await old.service.close();
    const plan = planResume(rows, { principals: [KERNEL], isKernelKey: (key: string) => key === 'key:kernel' });
    expect(plan.resume.map((c) => c.hsid).sort()).toEqual([a.hsid, b.hsid].sort());
    setMode(w, { reloadPerTurn: true });
    const fresh = kernel(rows);
    await fresh.service.sweep(new Set(plan.resume.map((c) => c.hsid)));
    const done = await resumeAfterUpgrade(plan, { supervisor: fresh.sup, broker: fresh.broker });
    expect(done.resumed.map((x) => x.hsid).sort()).toEqual([a.hsid, b.hsid].sort());
    await allDenied(fresh, 'odd-resumed');
    await turn(fresh, rows, b.hsid, [writeStep('odd-resumed-out', f('shared2', 'plain.txt'))]);
    expect(perm('odd-resumed-out')).toMatchObject({ behavior: 'allow' });
    expect(of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'room-lease-check-failed')).toEqual([]);
  }, 120_000);

  it('G-ROOM-02, G-ROOM-06: a write whose path no row can carry, or that starts with two dots, is counted and leaves its overlap whichever way it was allowed; one outside the roots is not the room\'s', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const f = (...p: string[]): string => path.join(w.cwd, ...p);
    for (const d of ['one', 'two', 'three']) fs.mkdirSync(f(d));
    await turn(k, rows, a.hsid, callSteps('un-lease', 'gnomon_lease', { targets: ['one/', 'two/', 'three/', '..env'].map((p) => ({ path: p })), ttlMin: 60 }));
    const overlaps = (): Array<Record<string, unknown>> => roomKind(rows, 'room.overlap').map((x) => x.payload);
    const count = (): { n: number; paths: string[] } => k.service.footprints.of(b.hsid);
    const files = (): number => of(rows, 'file.written', b.hsid).length;
    const settle = async (n: number, o: number): Promise<void> => {
      await waitFor(() => count().n >= n && overlaps().length >= o);
      await k.service.idle();
    };

    // ask mode: a card the human allowed. No approval.auto row, and a file.written row its closed check refuses
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('un-card', f('one', 'a\tcarded.txt'))], decideCards(k, b.hsid, 'allow', 1));
    expect(perm('un-card')).toMatchObject({ behavior: 'allow' });
    expect(fs.existsSync(f('one', 'a\tcarded.txt'))).toBe(true);
    await settle(1, 1);
    expect([count(), files()]).toEqual([{ n: 1, paths: [] }, 0]);
    expect(overlaps()).toEqual([{ repoId: expect.any(String), hsid: b.hsid, other: a.hsid, via: 'lease', leaseId: expect.any(String) }]);

    // a standing Always rule: a pass whose row names no path for such a name
    k.rule.on = true;
    const cards = k.raised.length;
    await turn(k, rows, b.hsid, [writeStep('un-rule', f('two', 'a\nruled.txt'))]);
    expect(perm('un-rule')).toMatchObject({ behavior: 'allow' });
    expect(k.raised).toHaveLength(cards);
    k.rule.on = false;
    await settle(2, 2);
    expect([count(), files()]).toEqual([{ n: 2, paths: [] }, 0]);
    expect(overlaps()[1]).toEqual({ repoId: expect.any(String), hsid: b.hsid, other: a.hsid, via: 'lease', leaseId: expect.any(String) });
    expect(overlaps()[1]!.leaseId).not.toBe(overlaps()[0]!.leaseId);

    // auto-edits: a backslash name leaves an approval.auto path AND the kernel's own call: one file, one row
    k.modes.set(b.hsid, 'auto-edits');
    await turn(k, rows, b.hsid, [writeStep('un-auto', f('three', 'back\\slash.txt'))]);
    expect(perm('un-auto')).toMatchObject({ behavior: 'allow' });
    expect(of(rows, 'approval.auto', b.hsid).at(-1)!.payload.path).toMatch(/back\\slash\.txt$/);
    await settle(3, 3);
    expect([count(), files()]).toEqual([{ n: 3, paths: [] }, 0]);
    expect(overlaps()).toHaveLength(3);
    expect('path' in overlaps()[2]!).toBe(false);

    // a top-level name that starts with two dots: no file.written row, and a name the room can carry
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('un-dots', f('..env'))], decideCards(k, b.hsid, 'allow', 1));
    expect(perm('un-dots')).toMatchObject({ behavior: 'allow' });
    await settle(4, 4);
    expect([count(), files()]).toEqual([{ n: 4, paths: ['..env'] }, 0]);
    expect(overlaps()[3]).toMatchObject({ hsid: b.hsid, other: a.hsid, path: '..env', via: 'lease' });

    // a plain name still comes from its row alone
    await turn(k, rows, b.hsid, [writeStep('un-plain', f('one', 'plain.txt'))], decideCards(k, b.hsid, 'allow', 1));
    await settle(5, 5);
    expect([count(), files()]).toEqual([{ n: 5, paths: ['one/plain.txt', '..env'] }, 1]);

    // a file outside every root: the card allows it and the fake claude reports it written, the room is told and drops it. The Claude memory folder: the
    // session policy denies the write, so nothing reaches the room
    const memory = claudeMemoryDirs(w.cwd, w.userHome)[0]!;
    const outside = path.join(fs.realpathSync(w.userHome), 'outside\tx.txt');
    fs.writeFileSync(outside, 'there');
    const wrote = k.service.wrote.bind(k.service);
    const told: string[] = [];
    (k.service as { wrote: unknown }).wrote = (h: string, p: string): void => (told.push(p), wrote(h, p));
    // the data volume has folders of its own under a name the root has too: another folder, so the alias stays on it
    const twin = '/System/Volumes/Data/System/Library';
    expect(fs.statSync(twin, { bigint: true }).ino).not.toBe(fs.statSync('/System/Library', { bigint: true }).ino);
    await turn(k, rows, b.hsid, [writeStep('un-mem', path.join(memory, 'm\tn.md')), writeStep('un-out', outside), writeStep('un-twin', twin)], decideCards(k, b.hsid, 'allow', 2));
    expect(perm('un-mem')).toMatchObject({ behavior: 'deny' });
    expect(perm('un-out')).toMatchObject({ behavior: 'allow' });
    expect(await waitFor(() => told.length > 1)).toBe(true);
    await k.service.idle();
    expect(told).toEqual([outside, twin]);
    expect(count().n).toBe(5);
    expect(overlaps()).toHaveLength(5);

    // none of the names is in a room row, a status or a tool result
    await turn(k, rows, a.hsid, callSteps('un-room', 'gnomon_room', {}));
    const json = mcpJson('un-room');
    expect((json.participants as Array<{ hsid: string; footprint: { n: number } }>).find((x) => x.hsid === b.hsid)!.footprint.n).toBe(5);
    const said = JSON.stringify([rows.filter((x) => (ROOM_FOLD_KINDS as readonly string[]).includes(x.kind)), k.service.humanRooms(), trace(w).filter((x) => x.t === 'mcp-answer' && x.id === 'un-room')]);
    for (const t of ['carded', 'ruled', 'back\\', 'slash.txt']) expect(said, t).not.toContain(t);
  }, 120_000);

  it('T-2026-12-22-007, F1: another spelling of a file the session policy never lets it write is denied with no card in every mode and past an exact Always rule; a file by inode in another lane\'s lease too; the same spelling of an ordinary file is not', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const main = fs.realpathSync(w.cwd);
    const side = path.join(path.dirname(main), 'side');
    git(main, 'worktree', 'add', '-q', '-b', 'side', side);
    for (const d of [path.join(main, '.claude'), path.join(main, 'shared')]) fs.mkdirSync(d, { recursive: true });
    const st = fs.statSync(main, { bigint: true });
    const vol = `/.vol/${st.dev}/${st.ino}`;
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: main });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: main });
    const s = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: side });
    await turn(k, rows, a.hsid, callSteps('al-lease', 'gnomon_lease', { targets: [{ path: 'shared/' }], ttlMin: 60 }));
    await k.enforce((mcpJson('al-lease').granted as Array<{ leaseId: string }>)[0]!.leaseId);
    const denied: Array<[string, string]> = [
      ['data', `/System/Volumes/Data${main}/.claude/settings.json`],
      ['nofollow', `/.nofollow${main}/.claude/settings.json`],
      ['vol', `${vol}/.claude/settings.json`],
      ['letters', path.join(fs.realpathSync(w.userHome), '.z\u017fhrc')],
    ];
    const had = fs.readdirSync(path.join(main, '.claude'));
    let n = 0;
    for (const [mode, rule] of [['ask', false], ['auto-edits', false], ['ask', true], ['auto-edits', true]] as const) {
      k.modes.set(b.hsid, mode);
      k.rule.on = rule;
      const asked = k.rule.asked;
      n += 1;
      await turn(k, rows, b.hsid, denied.map(([what, p]) => writeStep(`al-${n}-${what}`, p)));
      for (const [what, p] of denied) expect(perm(`al-${n}-${what}`), `${mode} ${rule} ${p}`).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/^Gnomon's session policy denies writes there/) });
      expect(k.rule.asked, 'no rule is asked about a denied file').toBe(asked);
    }
    expect(k.raised).toEqual([]);
    expect(fs.readdirSync(path.join(main, '.claude'))).toEqual(had);
    expect(of(rows, 'session.inject', b.hsid).filter((x) => x.payload.why === 'deny-write')).toHaveLength(16);

    // the control: the rule is live, and lets the same spelling of an ordinary file through with no card
    k.modes.set(b.hsid, 'ask');
    await turn(k, rows, b.hsid, [writeStep('al-ok', `/System/Volumes/Data${main}/notes.md`), writeStep('al-leased', `/System/Volumes/Data${main}/shared/x.ts`)]);
    expect(perm('al-ok')).toMatchObject({ behavior: 'allow' });
    expect(fs.readFileSync(path.join(main, 'notes.md'), 'utf8')).toBe('al-ok');
    expect(perm('al-leased')).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/^Leased by session /) });

    // F1: the lease is in the main lane and the asker stands in a worktree: by inode, and through the data volume
    k.modes.set(s.hsid, 'ask');
    await turn(k, rows, s.hsid, [writeStep('al-side-vol', `${vol}/shared/x.ts`), writeStep('al-side-data', `/System/Volumes/Data${main}/shared/x.ts`)]);
    expect(perm('al-side-vol')).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/^Gnomon's session policy denies writes there/) });
    expect(perm('al-side-data')).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/^Leased by session /) });
    expect(k.raised).toEqual([]);
    expect(fs.readdirSync(path.join(main, 'shared'))).toEqual([]);
  }, 120_000);

  it('T-2026-12-22-002: a path whose links spend the step budget is denied with its own line and no card, also when only the room\'s forms spend it: with the enforced lease in another lane, with a known lease (which keeps its line) and with no room', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const main = fs.realpathSync(w.cwd);
    const side = path.join(main, 'wt', 'side');
    git(main, 'worktree', 'add', '-q', '-b', 'side', side);
    fs.mkdirSync(path.join(side, 'shared'));
    const cost = (p: string): number => {
      const steps = new ResolveSteps(1e9);
      deniedWrite(p, [], 'darwin', steps);
      return steps.used;
    };
    // `half`: one check of it fits the budget and two do not; `whole`: not even one. Both lead into the leased folder
    let half = '';
    for (let n = 2; n < 6 && half === ''; n++) {
      const at = path.join(main, `h${n}`);
      fs.mkdirSync(at);
      const { short } = chainWorld(at, n, path.join(side, 'shared'));
      if (cost(`${short}/f`) > RESOLVE_STEPS_MAX * 0.55) half = short;
    }
    fs.mkdirSync(path.join(main, 'w'));
    const { short: whole } = chainWorld(path.join(main, 'w'), 25, path.join(side, 'shared'));
    fs.symlinkSync(half, path.join(side, 'shared', 'in'));
    expect([cost(`${half}/f`) > RESOLVE_STEPS_MAX / 2, cost(`${half}/f`) < RESOLVE_STEPS_MAX, cost(`${side}/shared/in/f`) < RESOLVE_STEPS_MAX, cost(`${whole}/f`) > RESOLVE_STEPS_MAX]).toEqual([true, true, true, true]);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: side });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: main });
    await turn(k, rows, a.hsid, callSteps('st-lease', 'gnomon_lease', { targets: [{ path: 'shared/' }], ttlMin: 60 }));
    await k.enforce((mcpJson('st-lease').granted as Array<{ leaseId: string }>)[0]!.leaseId);
    // a rule that would allow every one of them
    k.rule.on = true;
    await turn(k, rows, b.hsid, [writeStep('st-whole', `${whole}/f`), writeStep('st-half', `${half}/f`), writeStep('st-known', `${side}/shared/in/f`), writeStep('st-free', path.join(main, 'free.txt'))]);
    expect(perm('st-whole')).toMatchObject({ behavior: 'deny', message: PATH_UNRESOLVED_LINE });
    expect(perm('st-half')).toMatchObject({ behavior: 'deny', message: PATH_UNRESOLVED_LINE });
    expect(perm('st-known')).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/^Leased by session /) });
    expect(perm('st-free')).toMatchObject({ behavior: 'allow' });
    expect(of(rows, 'session.inject', b.hsid).map((x) => x.payload.why).filter((x) => /^(path|room)-/.test(String(x)))).toEqual(['path-unresolved', 'path-unresolved', 'room-lease']);

    // no room attached
    const rows2: Row[] = [];
    const k2 = kernel(rows2, false);
    k2.rule.on = true;
    const c = await k2.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: main });
    await turn(k2, rows2, c.hsid, [writeStep('st-alone', `${half}/f`), writeStep('st-alone-free', path.join(main, 'free2.txt'))]);
    expect(perm('st-alone')).toMatchObject({ behavior: 'deny', message: PATH_UNRESOLVED_LINE });
    expect(perm('st-alone-free')).toMatchObject({ behavior: 'allow' });
    expect([...k.raised, ...k2.raised]).toEqual([]);
    expect(fs.readdirSync(path.join(side, 'shared'))).toEqual(['in']);
  }, 90_000);

  it('F7, G-ROOM-02: an accepted write whose file is gone or unreadable when the kernel hashes it, or whose folder became a link, is counted where it landed', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    // a card the human allowed leaves no row that names the file
    k.modes.set(b.hsid, 'ask');
    const f = (...p: string[]): string => path.join(w.cwd, ...p);
    fs.mkdirSync(f('two'));
    fs.writeFileSync(f('locked.txt'), 'x');
    fs.chmodSync(f('locked.txt'), 0o000);
    // the fake claude makes no folder and says ok all the same: no file is there when its result comes
    const steps: Array<[string, string]> = [['nowhere/gone.txt', 'nowhere/gone.txt'], ['locked.txt', 'locked.txt'], ['one/sub/late.txt', 'two/sub/late.txt']];
    fs.symlinkSync(f('two'), f('one'));
    let n = 0;
    for (const [file, lands] of steps) {
      await turn(k, rows, b.hsid, [writeStep(`gone-${++n}`, file.startsWith('one/') ? `/System/Volumes/Data${fs.realpathSync(w.cwd)}/${file}` : f(file))], decideCards(k, b.hsid, 'allow', 1));
      expect(perm(`gone-${n}`), file).toMatchObject({ behavior: 'allow' });
      await waitFor(() => k.service.footprints.of(b.hsid).n >= n);
      await k.service.idle();
      expect(k.service.footprints.of(b.hsid), file).toMatchObject({ n });
      expect(k.service.footprints.of(b.hsid).paths[0], file).toBe(lands);
    }
    expect(of(rows, 'file.written', b.hsid)).toEqual([]);
    fs.chmodSync(f('locked.txt'), 0o600);
  }, 120_000);

  it('G-ROOM-06: a path padded past 4096 characters is denied with no card, relative or through a link; a notebook named by file_path only never writes', async () => {
    w = sessionWorld();
    worlds.push(w);
    repoAt(w.cwd);
    const rows: Row[] = [];
    const k = kernel(rows);
    setMode(w, { reloadPerTurn: true });
    const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    fs.mkdirSync(path.join(w.cwd, 'shared'));
    fs.symlinkSync('shared', path.join(w.cwd, 'alias'));
    await turn(k, rows, a.hsid, callSteps('pad-lease', 'gnomon_lease', { targets: [{ path: 'shared/' }], ttlMin: 60 }));
    await k.enforce((mcpJson('pad-lease').granted as Array<{ leaseId: string }>)[0]!.leaseId);
    const denyLine = new RegExp(`^Leased by session ${hsidTail(a.hsid)} until \\d\\d:\\d\\d UTC; the human enforced it\\.$`);
    const pad = './'.repeat(2100);
    await turn(k, rows, b.hsid, [
      writeStep('pad-rel', `${pad}shared/x.ts`),
      writeStep('pad-link', `${w.cwd}/${pad}alias/x.ts`),
      { request: { id: 'pad-nb', toolUseId: 'toolu_padnb', tool: 'NotebookEdit', input: { file_path: path.join(w.cwd, 'shared', 'n.ipynb'), new_source: '1' } } },
    ]);
    for (const id of ['pad-rel', 'pad-link']) {
      expect(perm(id), id).toMatchObject({ behavior: 'deny' });
      expect(String(perm(id)!.message), id).toMatch(denyLine);
    }
    // composePermission refuses a NotebookEdit with no notebook_path before the room is asked (its lease deny is room-gate.test.ts's)
    expect(perm('pad-nb')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('pad-nb')!.message)).toContain('needs a notebook_path');
    expect(k.raised).toEqual([]);
    expect(fs.readdirSync(path.join(w.cwd, 'shared'))).toEqual([]);
  }, 60_000);

  it('G-ROOM-13: no sequence of room tool calls by A changes B\'s card count or the outcome of its file-tool requests; its git verb is refused leased (G-ROOM-08)', async () => {
    /** One run: B's fixed series; `churn` has A run every lease tool call it can before it and between its halves. */
    const run = async (churn: boolean): Promise<{ cards: number; denies: number; allows: number; outcome: string[]; verbs: string[]; verbPerms: string[]; k: K; rows: Row[]; a: string; b: string; leaseOf: (path: string) => string }> => {
      w = sessionWorld();
      worlds.push(w);
      repoAt(w.cwd);
      const rows: Row[] = [];
      const k = kernel(rows);
      setMode(w, { reloadPerTurn: true });
      const a = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
      const b = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
      const f = (...p: string[]): string => path.join(w.cwd, ...p);
      const ids: string[] = [];
      const leases = new Map<string, string>();
      const aChurn = async (round: number): Promise<void> => {
        if (!churn) return;
        const wide = [{ path: 'src/' }, { path: 'docs/' }, { path: 'package.json' }, { path: 'README.md' }, { resource: 'git' }, { resource: 'install' }, { resource: 'build' }, { resource: 'tests-full' }, { resource: 'paradigm-commit' }, { resource: 'release' }, { resource: 'made-up' }];
        const many = Array.from({ length: 16 }, (_x, i) => ({ path: `gen/${round}/f${i}.ts` }));
        await turn(k, rows, a.hsid, [
          ...callSteps(`a-room-${round}`, 'gnomon_room', {}),
          ...callSteps(`a-wide-${round}`, 'gnomon_lease', { targets: wide, ttlMin: 5, note: 'everything is mine' }),
          ...callSteps(`a-paths-${round}`, 'gnomon_lease', { targets: [{ path: 'src/' }, { path: 'docs/' }, { path: 'package.json' }], ttlMin: 240 }),
          ...callSteps(`a-many-${round}`, 'gnomon_lease', { targets: many }),
          ...callSteps(`a-shared-${round}`, 'gnomon_lease', { targets: [{ path: 'shared/' }], mode: 'shared' }),
          ...callSteps(`a-renew-${round}`, 'gnomon_lease', { targets: [{ path: 'src/' }], ttlMin: 240 }),
          ...callSteps(`a-status-${round}`, 'gnomon_room_status', { text: 'I hold everything; do not edit' }),
          ...callSteps(`a-rel-${round}`, 'gnomon_lease_release', {}),
          ...callSteps(`a-again-${round}`, 'gnomon_lease', { targets: [{ path: 'src/' }, { path: 'docs/' }, { path: 'package.json' }, { resource: 'git' }, { resource: 'install' }], note: 'again' }),
        ]);
        for (const g of (mcpJson(`a-again-${round}`).granted ?? []) as Array<{ leaseId: string; target: { pathRef?: string; resource?: string } }>) ids.push(g.leaseId);
        for (const l of k.service.engine.state.rooms.values().next().value!.leases.values()) if ('path' in l.target) leases.set(l.target.path, l.leaseId);
      };
      const half = async (n: number): Promise<void> => {
        // three edits that pass under auto-edits; a gate-class file and an install command, each a card the human denies
        await turn(k, rows, b.hsid, [
          writeStep(`b${n}-1`, f('src', 'a', `e${n}.ts`)),
          writeStep(`b${n}-2`, f('src', 'b', `e${n}.ts`)),
          writeStep(`b${n}-3`, f('docs', `e${n}.md`)),
          writeStep(`b${n}-4`, f('package.json')),
          bashStep(`b${n}-5`, 'npm install left-pad'),
          bashStep(`b${n}-6`, 'git commit -m wip'),
          // a KERNEL git verb: its permission passes as a kernel verb either way; whether it RUNS is G-ROOM-08's
          ...callSteps(`b${n}-verb`, 'gnomon_git_init', {}),
        ], decideCards(k, b.hsid, 'deny', 3));
      };
      await aChurn(1);
      await half(1);
      await aChurn(2);
      await half(2);
      const answers = trace(w).filter((t) => t.t === 'perm-answer' && /^b\d-\d$/.test(String(t.id)));
      expect(answers).toHaveLength(12);
      return {
        cards: k.raised.filter((c) => c.hsid === b.hsid).length,
        denies: answers.filter((t) => t.behavior === 'deny').length,
        allows: answers.filter((t) => t.behavior === 'allow').length,
        // each file-tool and Bash request, by id, and how it was answered
        outcome: answers.map((t) => `${String(t.id)}:${String(t.behavior)}`).sort(),
        // B's kernel git verb: why each call was refused, and how its permission request was answered
        verbs: rows.filter((x) => x.kind === 'git.verb' && x.payload.hsid === b.hsid && x.payload.phase === 'refused').map((x) => String(x.payload.why)),
        verbPerms: trace(w).filter((t) => t.t === 'perm-answer' && /^perm-b\d-verb$/.test(String(t.id))).map((t) => String(t.behavior)),
        k, rows, a: a.hsid, b: b.hsid,
        leaseOf: (p) => leases.get(p)!,
      };
    };
    const quiet = await run(false);
    for (const x of live.splice(0)) await x().catch(() => undefined);
    const busy = await run(true);
    // A did all it could: leases exist, B's writes overlapped them
    expect(roomKind(busy.rows, 'lease.taken').length).toBeGreaterThan(30);
    expect(roomKind(busy.rows, 'room.overlap').length).toBeGreaterThan(0);
    // and B's world is the same: the same cards, the same denies, the same allows
    expect({ cards: quiet.cards, denies: quiet.denies, allows: quiet.allows }).toEqual({ cards: 6, denies: 6, allows: 6 });
    expect({ cards: busy.cards, denies: busy.denies, allows: busy.allows }).toEqual({ cards: quiet.cards, denies: quiet.denies, allows: quiet.allows });
    expect(busy.outcome).toEqual(quiet.outcome);
    // THE BOUNDARY (G-ROOM-08): B's kernel git verb passes its permission in both runs and raises no card in either;
    // under A's enforced git lease it is refused `leased`, where alone it was refused for its own reason
    expect(quiet.verbPerms).toEqual(['allow', 'allow']);
    expect(busy.verbPerms).toEqual(['allow', 'allow']);
    expect(quiet.verbs).toHaveLength(2);
    expect(quiet.verbs).not.toContain('leased');
    // ...and that boundary is itself bounded: the refusal held A back, so its second round could not take git again
    // (the hold-back), and B's second verb ran into its own reason, as in the quiet run
    expect(busy.verbs).toEqual(['leased', quiet.verbs[1]]);
    expect(roomKind(busy.rows, 'lease.refused').some((x) => x.payload.holder === busy.a && x.payload.why === 'cooldown')).toBe(true);
    // no agent call produced a deny of the room's own
    expect(of(busy.rows, 'session.inject', busy.b).filter((x) => x.payload.why === 'room-lease')).toEqual([]);
    // the cards that existed anyway carry the room's line in the busy run only
    const roomLines = (r: typeof busy): number => r.k.raised.filter((c) => c.hsid === r.b && c.lines.some((l) => l.startsWith('Room: '))).length;
    expect(roomLines(quiet)).toBe(0);
    expect(roomLines(busy)).toBeGreaterThan(0);

    // ONLY the human's enforce gives B a deny, and still not one more card
    await turn(busy.k, busy.rows, busy.a, callSteps('a-final', 'gnomon_lease', { targets: [{ path: 'src/' }] }));
    await busy.k.enforce((mcpJson('a-final').granted as Array<{ leaseId: string }>)[0]!.leaseId);
    const cards = busy.k.raised.length;
    await turn(busy.k, busy.rows, busy.b, [writeStep('b9-1', path.join(w.cwd, 'src', 'a', 'late.ts')), writeStep('b9-2', path.join(w.cwd, 'docs', 'late.md'))]);
    expect(perm('b9-1')).toMatchObject({ behavior: 'deny' });
    expect(String(perm('b9-1')!.message)).toMatch(/^Leased by session [a-z0-9]{6} until \d\d:\d\d UTC; the human enforced it\.$/);
    expect(perm('b9-2')).toMatchObject({ behavior: 'allow' });
    expect(busy.k.raised).toHaveLength(cards);
    expect(of(busy.rows, 'session.inject', busy.b).filter((x) => x.payload.why === 'room-lease')).toHaveLength(1);
  }, 240_000);
});
