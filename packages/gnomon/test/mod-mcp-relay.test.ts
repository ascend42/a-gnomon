/**
 * T-2026-11-28-004 (#mod-mcp-relay): every relay rule, each at its own assertion, against a real stub server process
 * (test/fixtures/relay-stub-server.mjs). The spawn seam runs the stub unsandboxed (the profile has its own tests,
 * mod-mcp-sandbox.test.ts); what is under test here is the relay's JSON-RPC handling.
 */
// @gnomon-platform: darwin, linux
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModMcpRelay, MOD_MCP_RELAY_LIMITS, RelayRefused, type RelayPort } from '../src/kernel/modhost/mcp-relay.js';
import type { RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';
import { waitFor } from './session-helpers.js';

const STUB = path.join(import.meta.dirname, 'fixtures', 'relay-stub-server.mjs');
const spec = (server = 'gm_acme_stub'): RelaySpec => ({ mod: 'acme.stub', server, launch: { command: process.execPath, args: [STUB], env: {} }, launchHash: 'h', tier: 'local', grant: { writeRoots: [], credentials: [] }, ungranted: [], extended: false });

interface Rig {
  relay: ModMcpRelay;
  answers: Array<{ controlId: string; r: Record<string, unknown> }>;
  notes: Array<{ server: string; m: Record<string, unknown> }>;
  events: Array<{ name: string; data: Record<string, unknown> }>;
  children: ChildProcess[];
  spawns: number;
  log: string;
  timers: Array<{ fn: () => void; ms: number; cleared: boolean }>;
  received: () => Array<Record<string, unknown>>;
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.relay.close();
    for (const c of r.children) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  }
});

function rig(o: { refuse?: RelayRefused; manualTimers?: boolean; roots?: string[] } = {}): Rig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-relay-'));
  const log = path.join(dir, 'received.jsonl');
  const r: Rig = {
    relay: null as unknown as ModMcpRelay,
    answers: [], notes: [], events: [], children: [], spawns: 0, log, timers: [],
    received: () => {
      try {
        return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
      } catch {
        return [];
      }
    },
  };
  const port: RelayPort = {
    spawn: async (s) => {
      r.spawns += 1;
      if (o.refuse) throw o.refuse;
      const c = spawn(s.launch.command, s.launch.args, { env: { PATH: process.env.PATH ?? '', STUB_LOG: log }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
      r.children.push(c);
      await new Promise<void>((res) => c.once('spawn', () => res()));
      return { child: c, profileHash: 'sha256:test' };
    },
    answer: (controlId, resp) => r.answers.push({ controlId, r: resp as Record<string, unknown> }),
    notify: (server, m) => r.notes.push({ server, m: m as Record<string, unknown> }),
    roots: () => o.roots ?? ['/tmp/root-a'],
    event: (name, data) => r.events.push({ name, data }),
    ...(o.manualTimers ? { setTimer: (fn: () => void, ms: number) => { const t = { fn, ms, cleared: false }; r.timers.push(t); return t; }, clearTimer: (t: unknown) => { (t as { cleared: boolean }).cleared = true; } } : {}),
  };
  r.relay = new ModMcpRelay([spec()], port);
  rigs.push(r);
  return r;
}

const S = 'gm_acme_stub';
const call = (id: number | string, name: string, args: Record<string, unknown> = {}): Record<string, unknown> => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: { progressToken: id } } });
const init = (r: Rig): void => r.relay.onMessage(S, 'c-init', { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude', version: 'x' } } });
const answerOf = (r: Rig, controlId: string): Record<string, unknown> | undefined => r.answers.find((a) => a.controlId === controlId)?.r;
const textOf = (a: Record<string, unknown> | undefined): string => ((a?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ?? '');

describe('#mod-mcp-relay rules', () => {
  it('spawns lazily: nothing runs before the first message, initialize spawns it', async () => {
    const r = rig();
    expect(r.spawns).toBe(0);
    init(r);
    await waitFor(() => r.answers.length === 1);
    expect(r.spawns).toBe(1);
    expect((answerOf(r, 'c-init')?.result as { serverInfo?: { name?: string } }).serverInfo?.name).toBe('stub');
  });

  it('routes concurrent answers by id, never in order; the server leg uses the relay\'s own ids, mapped back (N1)', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-a', call(2, 'slow', { v: 'a', ms: 400 }));
    r.relay.onMessage(S, 'c-b', call('three', 'slow', { v: 'b', ms: 50 }));
    await waitFor(() => r.answers.length === 3, 5_000);
    expect(r.answers.map((a) => a.controlId)).toEqual(['c-init', 'c-b', 'c-a']); // b answered first
    expect(answerOf(r, 'c-a')?.id).toBe(2);
    expect(textOf(answerOf(r, 'c-a'))).toMatch(/^slow:a:id=g\d+$/);
    expect(answerOf(r, 'c-b')?.id).toBe('three');
    expect(textOf(answerOf(r, 'c-b'))).toMatch(/^slow:b:id=g\d+$/);
    expect(r.received().filter((m) => m.method === 'tools/call').map((m) => m.id)).not.toContain(2);
  });

  it('passes tool annotations through unchanged (readOnlyHint decides concurrency in claude)', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-list', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    await waitFor(() => !!answerOf(r, 'c-list'));
    const tools = (answerOf(r, 'c-list')?.result as { tools: Array<Record<string, unknown>> }).tools;
    expect(tools.find((t) => t.name === 'slow')?.annotations).toEqual({ readOnlyHint: true, title: 'Slow' });
  });

  it('a timeout answers that request once with an error, cancels it at the server and does not kill the server', async () => {
    const r = rig({ manualTimers: true });
    init(r);
    await waitFor(() => r.answers.length === 1);
    r.relay.onMessage(S, 'c-hang', call(7, 'hang'));
    await waitFor(() => r.received().some((m) => (m.params as { name?: string } | undefined)?.name === 'hang'));
    const sentAs = r.received().find((m) => (m.params as { name?: string } | undefined)?.name === 'hang')!.id;
    const t = r.timers.find((x) => !x.cleared && x.ms === MOD_MCP_RELAY_LIMITS.requestTimeoutMs)!;
    expect(t.ms).toBe(5 * 60_000);
    t.fn();
    const a = answerOf(r, 'c-hang');
    expect((a?.error as { code: number }).code).toBe(-32001);
    expect(r.answers.filter((x) => x.controlId === 'c-hang')).toHaveLength(1);
    await waitFor(() => r.received().some((m) => m.method === 'notifications/cancelled'));
    expect(r.received().find((m) => m.method === 'notifications/cancelled')?.params).toMatchObject({ requestId: sentAs });
    r.relay.onMessage(S, 'c-after', call(8, 'echo', { v: 'alive' }));
    await waitFor(() => !!answerOf(r, 'c-after'));
    expect(textOf(answerOf(r, 'c-after'))).toMatch(/^echo:alive:id=g\d+$/);
    expect(r.spawns).toBe(1);
  });

  it('notifications/cancelled from claude is forwarded, answers the request once and drops the late answer', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-slow', call(4, 'slow', { ms: 300 }));
    r.relay.onMessage(S, 'c-cancel', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 4, reason: 'AbortError' } });
    expect((answerOf(r, 'c-slow')?.error as { code: number }).code).toBe(-32800);
    expect(answerOf(r, 'c-cancel')).toEqual({ jsonrpc: '2.0', id: 0, result: {} });
    await waitFor(() => r.received().some((m) => m.method === 'notifications/cancelled'));
    await new Promise((res) => setTimeout(res, 600)); // the server's late answer arrives and is dropped
    expect(r.answers.filter((x) => x.controlId === 'c-slow')).toHaveLength(1);
  });

  it('forwards tools/list_changed to claude and drops progress and logging', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-p', call(5, 'progress'));
    await waitFor(() => !!answerOf(r, 'c-p'));
    expect(r.notes).toEqual([]);
    r.relay.onMessage(S, 'c-ch', call(6, 'changed'));
    await waitFor(() => r.notes.length === 1);
    expect(r.notes[0]).toEqual({ server: S, m: { jsonrpc: '2.0', method: 'notifications/tools/list_changed' } });
  });

  it('answers roots/list itself with the session roots and refuses every other server request', async () => {
    const r = rig({ roots: ['/tmp/the-repo'] });
    init(r);
    r.relay.onMessage(S, 'c-roots', call(9, 'roots'));
    await waitFor(() => !!answerOf(r, 'c-roots'));
    expect(JSON.parse(textOf(answerOf(r, 'c-roots'))).result.roots).toEqual([{ uri: 'file:///tmp/the-repo', name: 'the-repo' }]);
    r.relay.onMessage(S, 'c-sample', call(10, 'sample'));
    await waitFor(() => !!answerOf(r, 'c-sample'));
    expect(JSON.parse(textOf(answerOf(r, 'c-sample'))).error.code).toBe(-32601);
  });

  it('a crash answers every outstanding request once; the next request respawns and replays initialize', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-hang', call(11, 'hang'));
    r.relay.onMessage(S, 'c-crash', call(12, 'crash'));
    await waitFor(() => !!answerOf(r, 'c-hang') && !!answerOf(r, 'c-crash'));
    expect((answerOf(r, 'c-hang')?.error as { message: string }).message).toMatch(/exited/);
    expect(r.events.some((e) => e.name === 'mcp.relay.failed')).toBe(true);
    r.relay.onMessage(S, 'c-again', call(13, 'echo', { v: 'back' }));
    await waitFor(() => !!answerOf(r, 'c-again'));
    expect(textOf(answerOf(r, 'c-again'))).toMatch(/^echo:back:id=g\d+$/);
    expect(r.spawns).toBe(2);
    expect(r.received().filter((m) => m.method === 'initialize')).toHaveLength(2); // replayed for the new process
    expect(r.answers.filter((a) => a.controlId === 'c-init')).toHaveLength(1); // the replay's answer is the relay's own
  });

  it('a server line over the cap kills the server and answers the request', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-big', call(14, 'big', { bytes: MOD_MCP_RELAY_LIMITS.lineBytes + 10 }));
    await waitFor(() => !!answerOf(r, 'c-big'), 5_000);
    expect(answerOf(r, 'c-big')?.error).toBeTruthy();
    expect(r.events.find((e) => e.name === 'mcp.relay.failed')?.data.why).toBe('line-cap');
    await waitFor(() => r.children[0]!.exitCode !== null || r.children[0]!.signalCode !== null, 4_000);
    expect(r.children[0]!.signalCode ?? r.children[0]!.exitCode).not.toBeNull();
  });

  it('a claude message over the cap is refused, never forwarded', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-huge', call(15, 'echo', { v: 'y'.repeat(MOD_MCP_RELAY_LIMITS.messageBytes) }));
    expect((answerOf(r, 'c-huge')?.error as { code: number }).code).toBe(-32600);
    await new Promise((res) => setTimeout(res, 200));
    expect(r.received().some((m) => (m.params as { arguments?: { v?: string } } | undefined)?.arguments?.v?.startsWith('yyy'))).toBe(false);
  });

  it('a refused spawn answers with the readable reason and never falls back', async () => {
    const r = rig({ refuse: new RelayRefused("drive Vault isn't connected: connect it, and the next new session starts it", true) });
    init(r);
    await waitFor(() => r.answers.length === 1);
    expect((answerOf(r, 'c-init')?.error as { message: string }).message).toContain("drive Vault isn't connected");
    expect(r.events.find((e) => e.name === 'mcp.relay.refused')?.data.why).toContain("drive Vault isn't connected");
    r.relay.onMessage(S, 'c-list', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect((answerOf(r, 'c-list')?.error as { message: string }).message).toContain("drive Vault isn't connected");
    expect(r.spawns).toBe(1);
  });

  it('close kills the whole process group (a grandchild too) and answers what is outstanding', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-gc', call(16, 'grandchild'));
    await waitFor(() => !!answerOf(r, 'c-gc'));
    const gc = Number(textOf(answerOf(r, 'c-gc')));
    expect(gc).toBeGreaterThan(0);
    r.relay.onMessage(S, 'c-hang', call(17, 'hang'));
    await r.relay.close();
    expect(answerOf(r, 'c-hang')?.error).toBeTruthy();
    await waitFor(() => spawnSync('/bin/kill', ['-0', String(gc)]).status !== 0, 4_000);
    expect(spawnSync('/bin/kill', ['-0', String(gc)]).status).not.toBe(0);
  });

  it('N1: a reused id after a cancel never receives the old request\'s late answer; an id "gnomon-relay-init" is plain', async () => {
    const r = rig();
    init(r);
    r.relay.onMessage(S, 'c-old', call(30, 'slow', { v: 'old', ms: 300 }));
    r.relay.onMessage(S, 'c-cx', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 30 } });
    r.relay.onMessage(S, 'c-new', call(30, 'slow', { v: 'new', ms: 600 }));
    await waitFor(() => !!answerOf(r, 'c-new'), 5_000);
    expect(textOf(answerOf(r, 'c-new'))).toMatch(/^slow:new:/);
    r.relay.onMessage(S, 'c-odd', call('gnomon-relay-init', 'echo', { v: 'odd' }));
    await waitFor(() => !!answerOf(r, 'c-odd'));
    expect(answerOf(r, 'c-odd')?.id).toBe('gnomon-relay-init');
  });

  it('N2: a request that cannot be queued while the server starts is answered at once', async () => {
    const r = rig();
    // requests alone stop at the outstanding cap (32 < 64); notifications held while it starts fill the rest
    init(r);
    for (let i = 1; i < MOD_MCP_RELAY_LIMITS.queued; i++) r.relay.onMessage(S, `n${i}`, { jsonrpc: '2.0', method: 'notifications/initialized' });
    r.relay.onMessage(S, 'q-full', call(100, 'echo', { v: 'x' }));
    expect((answerOf(r, 'q-full')?.error as { message: string }).message).toMatch(/queue is full/);
  });

  it('N3: a burst of tools/list_changed reaches claude as one now and one trailing', async () => {
    const r = rig();
    init(r);
    for (let i = 0; i < 5; i++) r.relay.onMessage(S, `ch${i}`, call(200 + i, 'changed'));
    await waitFor(() => r.answers.length === 6);
    expect(r.notes).toHaveLength(1);
    await waitFor(() => r.notes.length === 2, 3_000);
    await new Promise((res) => setTimeout(res, 300));
    expect(r.notes).toHaveLength(2);
  });

  it('a name outside this session\'s relayed list is not the relay\'s', () => {
    const r = rig();
    expect(r.relay.has(S)).toBe(true);
    expect(r.relay.has('gm_other_mod')).toBe(false);
  });
});
