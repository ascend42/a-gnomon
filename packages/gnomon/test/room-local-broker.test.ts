/**
 * #repo-room through the local tool broker (spec §3.10, G-ROOM-12; 8.3:linked-sessions slice 10), in process and on
 * every platform: a local-model session's brokered call of each room tool goes through LocalToolBroker and the
 * kernel SDK target (`kernelSdkTarget`, the same `kernelMcpAnswer` a Claude session's mcp_message reaches) and gives
 * the result the Claude path gives; the four tools are offered as `read` (no card, kept in manual mode); a loop
 * session's broker runs none; and the fold's digest after the run equals a replay of the log. The spawned half (a
 * real gnomon-local child) is test/room-local-lane.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ROOM_TOOLS, validateKindPayload } from '@a-company/gnomon-contracts';
import type { VerbSession } from '../src/kernel/git/kernel-verbs.js';
import { GIT_VERB_TOOL_SPECS } from '../src/kernel/git/kernel-verbs.js';
import { KERNEL_TOOL_CLASSES, LocalToolBroker, kernelSdkTarget, offeredKernelTools, validateBrokeredArgs } from '../src/kernel/local/tool-broker.js';
import { ROOM_FOLD_KINDS, ROOM_TOOL_SPECS, foldRoomRows, roomsDigest } from '../src/kernel/room/index.js';
import { kernelMcpAnswer, kernelVerbs } from '../src/kernel/supervisor/kernel-mcp.js';
import { HAVE_GIT, KERNEL, gitWorld, parseFence, serviceRig, type GitWorld, type ServiceRig } from './room-service-rig.js';

let g: GitWorld;
const rigs: ServiceRig[] = [];
beforeAll(() => {
  if (HAVE_GIT) g = gitWorld();
});
afterAll(() => g?.cleanup());
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
});

type Row = { kind: string; payload: Record<string, unknown> };
const verbSession = (hsid: string, loop = false): VerbSession => ({ hsid, principalId: 'p:abcdefgh/s-x', cwd: '/', repoKey: '', mode: 'ask', planApproved: false, loop, worktreesGuarded: false });

async function world(o: { loop?: boolean } = {}) {
  const r = serviceRig();
  rigs.push(r);
  const local = await r.session(g.main, { loop: o.loop === true });
  const claude = await r.session(g.main);
  const verbs = kernelVerbs({ tools: () => GIT_VERB_TOOL_SPECS, call: async () => ({ ok: false, text: 'not under test' }) }, r.verbs)!;
  const target = kernelSdkTarget(verbs, () => verbSession(local, o.loop === true));
  const rows: Row[] = [];
  const raised: unknown[] = [];
  const tools = (await offeredKernelTools(target)).filter((t) => (ROOM_TOOLS as readonly string[]).includes(t.name));
  const broker = new LocalToolBroker({
    hsid: local,
    principalId: 'p:abcdefgh/s-x',
    repo: g.main,
    loop: o.loop === true,
    log: async (kind, payload) => void rows.push({ kind, payload }),
    broker: { raise: async (i: unknown) => (raised.push(i), { cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }) as never, decisionOf: async () => 'allow', expire: async () => true } as never,
    target,
    tools,
    running: () => true,
  });
  let n = 0;
  const viaBroker = (name: string, args: Record<string, unknown>) => broker.handle({ id: `tr-${++n}`, toolCallId: `call_${n}`, name, args, error: null });
  /** the Claude path: one mcp_message tools/call, answered by the same verb set */
  const viaMcp = async (hsid: string, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
    const a = await kernelMcpAnswer({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }, verbs, () => verbSession(hsid));
    const res = a.result as { content: Array<{ text: string }>; isError: boolean };
    return { text: res.content[0]!.text, isError: res.isError };
  };
  return { r, local, claude, target, tools, rows, raised, viaBroker, viaMcp };
}

describe.skipIf(!HAVE_GIT)('G-ROOM-12: the four room tools through the local tool broker', () => {
  it('are offered as read tools with schemas the broker validates, in manual mode too, beside the git verbs', async () => {
    const w = await world();
    expect(ROOM_TOOLS.map((t) => KERNEL_TOOL_CLASSES[t])).toEqual(['read', 'read', 'read', 'read']);
    expect(w.tools.map((t) => [t.name, t.class])).toEqual(ROOM_TOOLS.map((t) => [t, 'read']));
    expect((await offeredKernelTools(w.target)).map((t) => t.name)).toEqual(['gnomon_git_init', 'gnomon_git_push', 'gnomon_repo_create', ...ROOM_TOOLS]);
    expect((await offeredKernelTools(w.target, { manual: true })).map((t) => t.name)).toEqual([...ROOM_TOOLS]);
    // every schema uses only keywords the broker's validator knows, and it refuses an extra key before the target runs
    const schema = (name: string): Record<string, unknown> => ROOM_TOOL_SPECS.find((t) => t.name === name)!.inputSchema;
    expect(validateBrokeredArgs(schema('gnomon_lease'), { targets: [{ path: 'src/a/' }], mode: 'shared', ttlMin: 30, note: 'n' })).toBeNull();
    expect(validateBrokeredArgs(schema('gnomon_lease'), { targets: [{ path: 'a', also: 1 }] })).not.toBeNull();
    expect(validateBrokeredArgs(schema('gnomon_room'), { verbose: true })).not.toBeNull();
    expect(validateBrokeredArgs(schema('gnomon_lease_release'), {})).toBeNull();
    expect(validateBrokeredArgs(schema('gnomon_room_status'), {})).not.toBeNull();
  });

  it('a brokered call gives the result the Claude path gives, writes one hash-only tool.brokered row and raises no card', async () => {
    const w = await world();
    // the local session sets its status and takes a lease, through the broker
    const st = await w.viaBroker('gnomon_room_status', { text: 'local model at work' });
    expect(st).toMatchObject({ isError: false, decision: 'ran', provenance: 'kernel', content: '{"fence":"gnomon-room:v1","ok":true}' });
    const lease = await w.viaBroker('gnomon_lease', { targets: [{ path: 'src/a/' }, { resource: 'build' }] });
    expect(lease).toMatchObject({ isError: false, decision: 'ran' });
    const lj = parseFence(lease.content).json as { granted: Array<{ leaseId: string; state: string }> };
    expect(lj.granted.map((x) => x.state)).toEqual(['advisory', 'enforced']);
    // the same read through both paths, for the same session: the same text
    const viaB = await w.viaBroker('gnomon_room', {});
    const viaM = await w.viaMcp(w.local, 'gnomon_room', {});
    expect(viaB.content).toBe(viaM.text);
    expect(viaB).toMatchObject({ isError: false, decision: 'ran' });
    // a Claude session sees what the local one did, and is stopped by its lease like by any other
    const seen = parseFence((await w.viaMcp(w.claude, 'gnomon_room', {})).text);
    const pl = (seen.json.participants as Array<Record<string, unknown>>).find((p) => p.hsid === w.local)!;
    expect(seen.blocks.get(pl.statusRef as string)).toMatchObject({ kind: 'status', hsid: w.local, text: 'local model at work' });
    expect(pl.leases).toEqual(lj.granted.map((x) => x.leaseId));
    const no = await w.viaMcp(w.claude, 'gnomon_lease', { targets: [{ path: 'src/a/x.ts' }] });
    expect(no.isError).toBe(true);
    expect(parseFence(no.text).json).toMatchObject({ ok: false, refused: 'lease-conflict', conflicts: [{ heldBy: w.local }] });
    // and the other way round: the broker's refusal is the verb's own answer, decision `refused`, no deny strike
    await w.viaMcp(w.claude, 'gnomon_lease', { targets: [{ path: 'docs/' }] });
    const refused = await w.viaBroker('gnomon_lease', { targets: [{ path: 'docs/guide.md' }] });
    expect(refused).toMatchObject({ isError: true, decision: 'refused' });
    expect(parseFence(refused.content).json).toMatchObject({ ok: false, refused: 'lease-conflict', conflicts: [{ heldBy: w.claude }] });
    // an extra key never reaches the verb; a release through the broker releases only the caller's own
    expect(await w.viaBroker('gnomon_room', { all: true })).toMatchObject({ isError: true, decision: 'bad-args' });
    const rel = await w.viaBroker('gnomon_lease_release', {});
    expect(parseFence(rel.content).json).toEqual({ fence: 'gnomon-room:v1', released: lj.granted.map((x) => x.leaseId) });
    // rows: one tool.brokered per call, hash only, class read, and no card was raised by the broker or the verb
    expect(w.raised).toEqual([]);
    const brokered = w.rows.filter((x) => x.kind === 'tool.brokered');
    for (const b of brokered) expect(validateKindPayload('tool.brokered', b.payload)).toEqual([]);
    expect(brokered.map((b) => [b.payload.tool, b.payload.class, b.payload.decision])).toEqual([
      ['gnomon_room_status', 'read', 'ran'],
      ['gnomon_lease', 'read', 'ran'],
      ['gnomon_room', 'read', 'ran'],
      ['gnomon_lease', 'read', 'refused'],
      ['gnomon_room', 'read', 'bad-args'],
      ['gnomon_lease_release', 'read', 'ran'],
    ]);
    expect(JSON.stringify(brokered)).not.toContain('local model at work');
    // RM1: replay rebuilds the fold byte for byte
    const replay = foldRoomRows(w.r.rows(ROOM_FOLD_KINDS).map((e) => ({ kind: e.kind, principal: e.principal, at: e.at, seq: e.seq, payload: e.payload })), KERNEL);
    expect(w.r.service.engine.fold.digest()).toBe(roomsDigest(replay));
    expect(w.r.roomRows().length).toBeGreaterThan(8);
  });

  it('a loop session\'s broker runs no room tool and offers none', async () => {
    const w = await world({ loop: true });
    for (const t of ROOM_TOOLS) expect(await w.viaBroker(t, {})).toMatchObject({ isError: true, decision: 'loop-session' });
    // and were a call to reach the verb set for a loop session, it refuses there too
    expect(await w.target.call('gnomon_room', {}, { signal: new AbortController().signal, deadline: Date.now() + 1000 })).toEqual({ text: 'Loop sessions never run room tools.', isError: true, why: 'loop-session' });
    expect(w.r.roomRows().map((x) => x.kind)).toEqual(['room.joined', 'room.joined']);
  });
});
