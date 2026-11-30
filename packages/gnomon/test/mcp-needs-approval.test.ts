// @gnomon-platform: darwin, linux
/**
 * T-2026-11-29-008 (#mod-mcp-relay, #mcp-setup, #mods-admin): a mod that declares a write root (`config.writeEnv`) whose
 * override in force has no pin for it (the 8.2.1 v2 store, or a v3 entry without that pin) NEEDS APPROVAL. The relay
 * refuses it up front (never a plain spawn that fails on its first write), the refusal raises the one-press approval
 * card prefilled from the override in force, allow writes the v3 pins and sign-in, and the next session's server is
 * spawned extended. win32 (no relay) is unchanged. Throwaway dirs only.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { ManifestMcp, ManifestV2 } from '../src/kernel/manifest/manifest.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { folderWordOf, MCP_OVERRIDES_SCHEMA, MCP_OVERRIDES_SCHEMA_V2, mcpOverridesPath, mergeDeskMcp, needsApprovalOf, readMcpGrants, readMcpOverrides, type DeskMod, type RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';
import { ModSetup, TOO_LARGE } from '../src/kernel/desk/mcp-setup.js';
import { writePause } from '../src/kernel/modhost/control.js';
import { prepareRelaySpawn, type RelaySpawnContext } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { ModMcpRelay, RelayRefused } from '../src/kernel/modhost/mcp-relay.js';
import { RelayStderr } from '../src/kernel/modhost/mcp-relay-stderr.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { privateTmpRoot } from './daemon-helpers.js';
import { waitFor } from './session-helpers.js';

const KEY = Buffer.alloc(32, 9);
const HUMAN = { connId: 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA', principal: 'p:abcdefgh/matt', principalClass: 'human', credential: 'gui' };
const NEURONS: ManifestMcp = { command: 'neurons', args: ['mcp'], config: { command: true, args: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] } } as ManifestMcp;
const modOf = (entry: ManifestMcp = NEURONS): DeskMod => ({ name: 'gnomon.neurons', manifest: { name: 'gnomon.neurons', provides: { mcp: [entry] } } as unknown as ManifestV2, tier: 'first-party' });

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A home whose override store is the 8.2.1 v2 one: neurons' command, args and NEURONS_VAULT, no grant. */
function rig(o: { maxCardChars?: number; vaultRel?: string } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'gna-')));
  cleanups.push(() => removeTree(root));
  const userHome = path.join(root, 'user');
  const home = path.join(root, 'gnomon');
  const cwd = path.join(root, 'repo');
  const sessTmp = path.join(root, 'sesstmp');
  const vault = path.join(userHome, o.vaultRel ?? 'neurons');
  for (const d of [userHome, home, cwd, sessTmp, vault, path.join(userHome, '.claude')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const script = path.join(root, 'srv', 'dist', 'cli', 'main.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const command = fs.realpathSync(process.execPath);
  fs.mkdirSync(path.dirname(mcpOverridesPath(home)), { recursive: true });
  fs.writeFileSync(mcpOverridesPath(home), JSON.stringify({ schema: MCP_OVERRIDES_SCHEMA_V2, mods: { 'gnomon.neurons': { command, args: [script, 'mcp'], env: { NEURONS_VAULT: vault } } } }), { mode: 0o600 });
  const raised: Array<Record<string, any>> = [];
  const state = new Map<string, string>();
  const broker = {
    raise: async (input: Record<string, any>) => {
      raised.push(input);
      state.set(input.cardId, 'pending');
      return { cardId: input.cardId } as any;
    },
    card: (id: string) => (state.has(id) ? ({ state: state.get(id) } as any) : undefined),
  };
  const decide = async (i: number, decision: string): Promise<void> => {
    const c = raised[i]!;
    state.set(c.cardId, decision);
    await c.effect(decision, { connId: HUMAN.connId });
  };
  let clock = Date.parse('2026-11-29T18:00:00Z');
  const events: Array<Record<string, unknown>> = [];
  const setup = new ModSetup({ home, broker, mods: () => [modOf()], userHome, pathDirs: () => [], launchKey: KEY, emit: (e) => events.push(e), runsIn: 'mod-mcp', kernelPrincipal: 'p:abcdefgh/kernel', remotes: () => [], keychain: true, platform: 'darwin', now: () => clock, ...(o.maxCardChars ? { maxCardChars: o.maxCardChars } : {}) });
  const spawned: Array<{ command: string; args: readonly string[] }> = [];
  const fakeSpawn = ((c: string, a: readonly string[]) => {
    spawned.push({ command: c, args: a });
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 4242, exitCode: null, signalCode: null, kill: () => true });
    process.nextTick(() => child.emit('spawn'));
    return child;
  }) as unknown as RelaySpawnContext['spawn'];
  const ctx = (): RelaySpawnContext => ({
    home,
    hsid: 'h1',
    hsidShort: 'h1',
    userHome,
    policyInput: { home, cwd, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: sessTmp },
    extras: { uid: process.getuid?.() ?? 0, tmpdir: sessTmp, home: userHome, roots: [cwd] },
    sessionEnv: { PATH: '/usr/bin:/bin' },
    projectDir: cwd,
    roots: [cwd],
    platform: 'darwin',
    index: 0,
    spawn: fakeSpawn,
    capture: async (dir: string) => {
      const p = path.join(dir, 'gitconfig');
      fs.writeFileSync(p, '');
      return { path: p, hash: 'sha256:x', programs: [], origins: [] };
    },
    remotes: () => [],
  });
  const specOf = (): RelaySpec => mergeDeskMcp({}, [modOf()], { overrides: readMcpOverrides(home), grants: readMcpGrants(home), launchKey: KEY, platform: 'darwin', relay: true }).relayed[0]!;
  return { root, userHome, home, vault, raised, decide, setup, events, spawned, ctx, specOf, tick: (ms: number) => (clock += ms) };
}

describe('NEEDS APPROVAL: a declared write root with no pin (T-2026-11-29-008)', () => {
  it('a v2 store + a writeEnv-declaring mod: the relay refuses needs-approval up front and nothing spawns', async () => {
    const t = rig();
    expect(needsApprovalOf(modOf(), readMcpOverrides(t.home), readMcpGrants(t.home), 'darwin')).toEqual({ writeEnv: ['NEURONS_VAULT'], folders: ['vault folder'], signIn: true });
    const spec = t.specOf();
    expect(spec.ungranted).toEqual(['NEURONS_VAULT']);
    expect(spec.extended).toBe(false);
    const e = await prepareRelaySpawn(spec, t.ctx(), 1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RelayRefused);
    expect((e as RelayRefused).cause).toBe('needs-approval');
    expect((e as RelayRefused).reapprove).toBe(true);
    expect((e as RelayRefused).why).toBe('needs your approval: its vault folder and git sign-in');
    expect(t.spawned).toHaveLength(0);
  });

  it('through the relay: the refusal answers claude readably, raises ONE approval card, and allow writes v3 pins', async () => {
    const t = rig();
    const answers = new Map<string, Record<string, unknown>>();
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    const relay = new ModMcpRelay([t.specOf()], {
      spawn: async (s, attempt) => prepareRelaySpawn(s, t.ctx(), attempt),
      answer: (id, r) => answers.set(id, r as Record<string, unknown>),
      notify: () => undefined,
      roots: () => [],
      event: (name, data) => {
        t.setup.noteRelay(name, data);
        events.push({ name, data });
      },
      reapprove: (spec, why, cause) => void t.setup.reapprove(spec.mod, why, cause ? { cause } : {}),
    });
    cleanups.push(() => relay.close());
    relay.onMessage('gm_gnomon_neurons', 'c1', { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
    expect(await waitFor(() => answers.has('c1') && t.raised.length === 1, 5_000)).toBe(true);
    expect((answers.get('c1')!.error as { message: string }).message).toBe('gm_gnomon_neurons: needs your approval: its vault folder and git sign-in');
    expect(events.map((e) => [e.name, e.data.cause])).toEqual([['mcp.relay.refused', 'needs-approval']]);
    expect(t.spawned).toHaveLength(0);
    // the card: the same mod.mcp.setup card, prefilled from the override in force, one press
    const c = t.raised[0]!;
    expect(c.detail.action).toBe('mod.mcp.setup');
    expect(c.detail.mods[0]).toMatchObject({ name: 'gnomon.neurons', from: 'override', reapprove: true, approval: true });
    expect(c.decisions).toEqual(['allow', 'deny']);
    expect(c.lines[0]).toBe("Approve mod gnomon.neurons's MCP server gm_gnomon_neurons: it needs your approval: its vault folder and git sign-in");
    expect(c.lines).toContain(`can change files in ${t.vault} (the folder NEURONS_VAULT names)`);
    expect(c.lines).toContain('requested by: the kernel (its launch was set before Gnomon asked for write folders and sign-in)');
    // the row says NEEDS APPROVAL from the store, not as a refusal
    expect(t.setup.relayRefusedOf('gnomon.neurons')).toBeNull();
    expect(t.setup.needsApprovalOf('gnomon.neurons')).toMatchObject({ folders: ['vault folder'], signIn: true });
    // never a second card while one waits: a second session's refusal, and the row's Approve…, both return the waiting one
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBeNull();
    expect(await t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).toMatchObject({ pending: true, cardId: c.cardId });
    expect(t.raised).toHaveLength(1);
    await t.decide(0, 'allow');
    const store = JSON.parse(fs.readFileSync(mcpOverridesPath(t.home), 'utf8')) as { schema: string };
    expect(store.schema).toBe(MCP_OVERRIDES_SCHEMA);
    const g = readMcpGrants(t.home)['gnomon.neurons']!;
    expect(g.writeRoots.map((w) => [w.env, w.real])).toEqual([['NEURONS_VAULT', t.vault]]);
    expect(g.credentials).toEqual(['git']);
    expect(t.setup.needsApprovalOf('gnomon.neurons')).toBeNull();
    expect(t.setup.approvedAtOf('gnomon.neurons')).toBe('2026-11-29T18:00:00.000Z');
  });

  it('after allow, the next session plans the server extended (pins and sign-in), never refused needs-approval', async () => {
    const t = rig();
    expect(await t.setup.reapprove('gnomon.neurons', 'needs your approval: its vault folder and git sign-in', { cause: 'needs-approval' })).toBeTruthy();
    await t.decide(0, 'allow');
    const spec = t.specOf();
    expect(spec.ungranted).toEqual([]);
    expect(spec.approval).toBeUndefined();
    expect(spec.extended).toBe(true);
    expect(spec.grant.writeRoots.map((w) => [w.env, w.real])).toEqual([['NEURONS_VAULT', t.vault]]);
    expect(spec.grant.credentials).toEqual(['git']);
    // with the floor withheld (SIP off, as on the macos-15 CI runner) the spawn gets past needs-approval and every pin
    // check and is refused only for the floor: the plan is the extended one
    // (on linux the floor fails earlier, on the macOS probe: only darwin can name SIP)
    const e = await prepareRelaySpawn(spec, { ...t.ctx(), sip: () => false }, 1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LifecycleRefusal);
    expect(e).not.toBeInstanceOf(RelayRefused);
    expect((e as LifecycleRefusal).reason).toBe('sandbox-unavailable');
    expect((e as LifecycleRefusal).detail.profile).toBe('mod-mcp');
    if (process.platform === 'darwin') expect((e as LifecycleRefusal).detail.floor).toBe('sip');
    expect(t.spawned).toHaveLength(0);
  });

  // the real spawn needs the mod-mcp floor (macOS 15+, SIP enabled: the real probe by design, Aegis 1(b)), as the other
  // real-spawn relay tests do (mod-mcp-sandbox, mod-mcp-relay-neurons.e2e); a CI runner with SIP off skips it
  it.skipIf(!darwinFloor().ok)('starting a session after allow spawns the server extended (pins and sign-in)', async () => {
    const t = rig();
    expect(await t.setup.reapprove('gnomon.neurons', 'needs your approval: its vault folder and git sign-in', { cause: 'needs-approval' })).toBeTruthy();
    await t.decide(0, 'allow');
    const spec = t.specOf();
    expect(spec.extended).toBe(true);
    const r = await prepareRelaySpawn(spec, t.ctx(), 1);
    cleanups.push(() => r.child.emit('exit', 0, null));
    expect(t.spawned).toHaveLength(1);
    expect(r.policy.writeAllow?.some((w) => w.path === t.vault) || r.policy.allowWrite?.some((w) => w.path === t.vault)).toBe(true);
  });

  it("the row's Approve… raises the same card; a server that needs nothing is refused not-needed", async () => {
    const t = rig();
    const r = await t.setup.request(HUMAN, { approve: 'gnomon.neurons' });
    expect(r).toMatchObject({ pending: true, mods: ['gnomon.neurons'] });
    expect(t.raised).toHaveLength(1);
    expect(t.raised[0]!.lines).toContain('requested via: the Gnomon app, on your own connection');
    expect(t.raised[0]!.requestedBy).toBe(HUMAN.principal);
    await t.decide(0, 'allow');
    await expect(t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).rejects.toMatchObject({ refusal: { data: { why: 'not-needed' } } });
    await expect(t.setup.request({ ...HUMAN, principalClass: 'agent' }, { approve: 'gnomon.neurons' })).rejects.toMatchObject({ refusal: { data: { reason: 'human-only' } } });
  });

  it('win32 is unchanged: no relay, no approval state, the server stays a plain stdio one', () => {
    // the same v2 entry as Windows stores it (an .exe command)
    const overrides = { 'gnomon.neurons': { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\srv\\main.js', 'mcp'], env: { NEURONS_VAULT: 'C:\\Users\\x\\neurons' } } };
    expect(needsApprovalOf(modOf(), overrides, {}, 'win32')).toBeNull();
    expect(needsApprovalOf(modOf(), { 'gnomon.neurons': { ...overrides['gnomon.neurons'], command: '/usr/local/bin/node' } }, {}, 'darwin')).not.toBeNull();
    const r = mergeDeskMcp({}, [modOf()], { overrides, grants: {}, launchKey: KEY, platform: 'win32', relay: false });
    expect(r.relayed).toEqual([]);
    expect((r.servers.gm_gnomon_neurons as { type: string }).type).toBe('stdio');
  });

  it('a v3 entry WITH the pin is not in the state (and a v3 entry without it is)', async () => {
    const t = rig();
    await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' });
    await t.decide(0, 'allow');
    expect(needsApprovalOf(modOf(), readMcpOverrides(t.home), readMcpGrants(t.home), 'darwin')).toBeNull();
    const v3 = JSON.parse(fs.readFileSync(mcpOverridesPath(t.home), 'utf8')) as { mods: Record<string, Record<string, unknown>> };
    delete v3.mods['gnomon.neurons']!.writeRoots;
    delete v3.mods['gnomon.neurons']!.credentials;
    fs.writeFileSync(mcpOverridesPath(t.home), JSON.stringify(v3));
    expect(needsApprovalOf(modOf(), readMcpOverrides(t.home), readMcpGrants(t.home), 'darwin')?.writeEnv).toEqual(['NEURONS_VAULT']);
  });
});

describe('the kernel reason for the row and the bar (T-2026-11-29-008, T-2026-11-29-006)', () => {
  it('folder words come from the env name, never its value', () => {
    expect(folderWordOf('gnomon.neurons', 'NEURONS_VAULT')).toBe('vault folder');
    expect(folderWordOf('acme.notes', 'NOTES_DATA_DIR')).toBe('data folder');
    expect(folderWordOf('acme.notes', 'WORKSPACE_ROOT')).toBe('workspace folder');
    expect(folderWordOf('acme.notes', 'NOTES_DIR')).toBe('folder');
  });

  it('an EPERM naming a path under a write root marks the stream write-denied (read raw, kept redacted)', () => {
    const s = new RelayStderr({ file: null, secrets: ['/Users/x/neurons'], writeRoots: [{ env: 'NEURONS_VAULT', path: '/Users/x/neurons' }] });
    s.take('neurons: starting\n');
    expect(s.writeDenied()).toBeNull();
    s.take("neurons: EPERM: operation not permitted, open '/Users/x/neurons/.neurons/git.lock'\n");
    expect(s.writeDenied()).toBe('NEURONS_VAULT');
    expect(s.tail()).not.toContain('/Users/x/neurons');
    const other = new RelayStderr({ file: null, secrets: [], writeRoots: [{ env: 'NEURONS_VAULT', path: '/Users/x/neurons' }] });
    other.take("EPERM: operation not permitted, open '/private/tmp/x'\n");
    expect(other.writeDenied()).toBeNull();
  });

  it('a failed start keeps its cause until a start or an approval; approval stamps approvedAt', async () => {
    const t = rig();
    t.setup.noteRelay('mcp.relay.failed', { name: 'gnomon.neurons', why: 'exited', code: 1, cause: 'write-denied', env: 'NEURONS_VAULT' });
    expect(t.setup.relayFailedOf('gnomon.neurons')).toEqual({ cause: 'write-denied', code: 1, folder: 'vault folder' });
    t.setup.noteRelay('mcp.relay.started', { name: 'gnomon.neurons' });
    expect(t.setup.relayFailedOf('gnomon.neurons')).toBeNull();
    t.setup.noteRelay('mcp.relay.failed', { name: 'gnomon.neurons', why: 'exited', code: 3, cause: 'exited' });
    expect(t.setup.relayFailedOf('gnomon.neurons')).toEqual({ cause: 'exited', code: 3, folder: null });
    expect(t.setup.approvedAtOf('gnomon.neurons')).toBeNull();
    t.tick(60_000);
    await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' });
    await t.decide(0, 'allow');
    expect(t.setup.relayFailedOf('gnomon.neurons')).toBeNull();
    expect(t.setup.approvedAtOf('gnomon.neurons')).toBe('2026-11-29T18:01:00.000Z');
    // a change of the launch by any other path ends the approval stamp (the store is the one truth)
    const v = JSON.parse(fs.readFileSync(mcpOverridesPath(t.home), 'utf8')) as { mods: Record<string, Record<string, unknown>> };
    v.mods['gnomon.neurons']!.args = ['mcp', '--other'];
    fs.writeFileSync(mcpOverridesPath(t.home), JSON.stringify(v));
    expect(t.setup.approvedAtOf('gnomon.neurons')).toBeNull();
  });
});

describe('Aegis review lows (T-2026-11-29-008)', () => {
  it('L1: a write folder the card cannot grant (a dot folder) is blocked: no card, the request names why', async () => {
    const t = rig({ vaultRel: '.hidden-vault' });
    expect(t.setup.needsApprovalOf('gnomon.neurons')).toMatchObject({ blocked: { env: 'NEURONS_VAULT', folder: 'vault folder' }, declined: false });
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBeNull();
    await expect(t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).rejects.toMatchObject({ refusal: { data: { why: 'not-permitted' } } });
    expect(t.raised).toHaveLength(0);
    expect(rig().setup.needsApprovalOf('gnomon.neurons')?.blocked).toBeNull();
  });

  it('L2: a denied card is not raised again by a spawn while the launch stands; Approve… raises it', async () => {
    const t = rig();
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBeTruthy();
    await t.decide(0, 'deny');
    expect(t.setup.needsApprovalOf('gnomon.neurons')?.declined).toBe(true);
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBeNull();
    expect(t.raised).toHaveLength(1);
    expect(await t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).toMatchObject({ pending: true });
    expect(t.raised).toHaveLength(2);
    // a change of the launch ends the denial
    await t.decide(1, 'deny');
    const v = JSON.parse(fs.readFileSync(mcpOverridesPath(t.home), 'utf8')) as { mods: Record<string, Record<string, unknown>> };
    v.mods['gnomon.neurons']!.args = ['mcp', '--other'];
    fs.writeFileSync(mcpOverridesPath(t.home), JSON.stringify(v));
    expect(t.setup.needsApprovalOf('gnomon.neurons')?.declined).toBe(false);
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBeTruthy();
  });

  it('L3: the approval card is size-checked like request(): too large raises nothing', async () => {
    const t = rig({ maxCardChars: 200 });
    expect(await t.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' })).toBe(TOO_LARGE);
    await expect(t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).rejects.toMatchObject({ refusal: { data: { why: 'too-large' } } });
    expect(t.raised).toHaveLength(0);
    const ok = rig();
    await ok.setup.reapprove('gnomon.neurons', 'x', { cause: 'needs-approval' });
    expect(ok.raised[0]!.block).toBeTruthy();
  });

  it('N2: a paused mod is refused', async () => {
    const t = rig();
    writePause(t.home, 'gnomon.neurons');
    await expect(t.setup.request(HUMAN, { approve: 'gnomon.neurons' })).rejects.toMatchObject({ refusal: { data: { why: 'paused' } } });
  });
});
