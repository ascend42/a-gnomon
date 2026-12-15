/**
 * #repo-room on the local lane, end to end (spec §3.10, G-ROOM-12; 8.3:linked-sessions slice 10): a REAL gnomon-local
 * child (packages/gnomon-local/dist/cli.js, built by build:gnomon) against a fake in-process OpenAI-compatible
 * endpoint, a real LocalLane, a real KernelLog and the real RoomService. The local session joins the room of its
 * folder when it is live, its model calls the room tools through the tool broker and reads the same fence a Claude
 * session reads, its exit releases its leases, and the fold's digest equals a replay of the log. Never a real model.
 * The `session` sandbox profile is replaced through the test-rig-only `launchPlan` seam, as in
 * test/local-lane-spawn.test.ts. The in-process half (every platform) is test/room-local-broker.test.ts.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeOpenAI, type FakeServer } from '../../gnomon-local/test/fake-openai.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { tierProbeBodies } from '../src/kernel/local/probe.js';
import { pinOf } from '../src/kernel/local/runner-pin.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { ROOM_FOLD_KINDS, foldRoomRows, roomsDigest } from '../src/kernel/room/index.js';
import { kernelMcpAnswer } from '../src/kernel/supervisor/kernel-mcp.js';
import { LocalLane } from '../src/kernel/supervisor/local-session.js';
import { PKG_ROOT } from './helpers.js';
import { HAVE_GIT, KERNEL, gitWorld, parseFence, serviceRig, type GitWorld, type ServiceRig } from './room-service-rig.js';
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
