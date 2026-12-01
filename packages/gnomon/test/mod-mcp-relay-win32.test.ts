/**
 * T-2026-11-28-004 (#mod-mcp-relay, Aegis addendum 14): the win32 path, where no mod-mcp sandbox exists. A plain mod
 * server keeps today's stdio entry; an extended one (write roots or credentials) is refused `sandbox-unavailable` and
 * never falls back to stdio; the cards pin no write root, so neurons stays a plain server there. Every test names the
 * platform explicitly and touches only the host's own temp dir, so it runs on every host and for real on win32 (the
 * sibling of the POSIX-only mod-mcp-sandbox, mcp-write-roots and mod-mcp-relay tests).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { launchHashOf, mergeDeskMcp, readMcpGrants, readMcpOverrides, relayedOn, type DeskMod } from '../src/kernel/desk/mcp-passthrough.js';
import { ModSetup } from '../src/kernel/desk/mcp-setup.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { readManifest, validateMcpUserConfig, type ManifestMcp } from '../src/kernel/manifest/manifest.js';
import { prepareRelaySpawn } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { RelayRefused } from '../src/kernel/modhost/mcp-relay.js';
import { buildModMcpPolicy, modMcpLaunchPlan } from '../src/kernel/sandbox/mod-mcp.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-w32-')));
  dirs.push(d);
  return d;
};

const manifest = (): ReturnType<typeof readManifest> =>
  readManifest(Buffer.from(JSON.stringify({ manifest: 2, kind: 'mod', publisher: 'gnomon', name: 'neurons', version: '1.2.0', abi: 'mod-abi:v1', description: 'test', provides: { mcp: [{ command: 'neurons', args: ['mcp'], config: { command: true, args: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] } }] }, requires: { egress: 'none' } })), { tier: 'first-party' });
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const VAULT = 'C:\\Users\\me\\neurons';

describe('#mod-mcp-relay on win32: no relay, plain stays stdio, extended is refused', () => {
  it('relayedOn: darwin only', () => {
    expect([relayedOn('darwin'), relayedOn('win32'), relayedOn('linux')]).toEqual([true, false, false]);
  });

  it('a Windows drive path is a valid write-root value (a plain env value there); a relative or mixed one is not', () => {
    const e = manifest().manifest.provides!.mcp![0]!;
    expect(validateMcpUserConfig(e, { env: { NEURONS_VAULT: VAULT } }).env).toEqual({ NEURONS_VAULT: VAULT });
    for (const bad of ['neurons', 'C:neurons', 'C:\\a/b', 'C:\\a\\${HOME}', 'C:\\a"b']) expect([bad, (() => { try { validateMcpUserConfig(e, { env: { NEURONS_VAULT: bad } }); return 'ok'; } catch { return 'refused'; } })()]).toEqual([bad, 'refused']);
  });

  it('mergeDeskMcp without the relay: a plain server keeps its stdio entry; an extended one is refused sandbox-unavailable', () => {
    const mod: DeskMod = { name: 'gnomon.neurons', manifest: manifest().manifest, tier: 'first-party' };
    const overrides = { 'gnomon.neurons': { command: NODE, args: ['C:\\n\\main.js', 'mcp'], env: { NEURONS_VAULT: VAULT } } };
    const plain = mergeDeskMcp({}, [mod], { overrides, relay: relayedOn('win32'), platform: 'win32' });
    expect(plain.servers.gm_gnomon_neurons).toEqual({ type: 'stdio', command: NODE, args: ['C:\\n\\main.js', 'mcp'], env: { NEURONS_VAULT: VAULT, GNOMON_MOD_NAME: 'gnomon.neurons' } });
    expect(plain.relayed).toEqual([]);
    const pin = { env: 'NEURONS_VAULT', real: VAULT, dev: 1, ino: 2, mount: '/', fstype: 'ntfs' };
    const ext = mergeDeskMcp({}, [mod], { overrides, grants: { 'gnomon.neurons': { writeRoots: [pin], credentials: ['git'] } }, relay: relayedOn('win32'), platform: 'win32' });
    expect(ext.servers).toEqual({});
    expect(ext.added).toEqual([]);
    expect(ext.skipped).toEqual([{ mod: 'gnomon.neurons', server: 'gm_gnomon_neurons', why: 'sandbox-unavailable' }]);
  });

  it('the win32 stdio entry carries the kernel-set GNOMON_MOD_NAME; a launch GNOMON_* name never stands; the marker feeds no launch hash', () => {
    const mod: DeskMod = { name: 'gnomon.neurons', manifest: manifest().manifest, tier: 'first-party' };
    const key = Buffer.alloc(32, 7);
    const launch = { command: NODE, args: ['C:\\n\\main.js', 'mcp'], env: { NEURONS_VAULT: VAULT } };
    const r = mergeDeskMcp({}, [mod], { overrides: { 'gnomon.neurons': launch }, relay: relayedOn('win32'), platform: 'win32', launchKey: key });
    expect((r.servers.gm_gnomon_neurons as { env: Record<string, string> }).env).toEqual({ NEURONS_VAULT: VAULT, GNOMON_MOD_NAME: 'gnomon.neurons' });
    // the hash is the launch's own, as before the marker: an existing approval still matches, no card is re-raised
    expect(r.added[0]!.launchHash).toBe(launchHashOf(launch, key, { writeRoots: [], credentials: [] }));
    // an override naming GNOMON_* is not honoured at all (the env denylist): the spoofed value never reaches mcp.json
    const spoof = mergeDeskMcp({}, [mod], { overrides: { 'gnomon.neurons': { ...launch, env: { NEURONS_VAULT: VAULT, GNOMON_MOD_NAME: 'spoofed', gnomon_hsid: 'x' } } }, relay: false, platform: 'win32', launchKey: key });
    expect(JSON.stringify(spoof.servers)).not.toContain('spoofed');
    expect(spoof.skipped).toEqual([{ mod: 'gnomon.neurons', server: 'gm_gnomon_neurons', why: 'needs-config' }]);
  });
  it('an extended spawn and the mod-mcp launch plan both refuse sandbox-unavailable on win32', async () => {
    const root = tmp();
    const home = path.join(root, 'gnomon');
    const userHome = path.join(root, 'home');
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.mkdirSync(userHome, { recursive: true });
    const spec = { mod: 'gnomon.neurons', server: 'gm_gnomon_neurons', launch: { command: NODE, args: [], env: { NEURONS_VAULT: VAULT } }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [], credentials: ['git'] as Array<'git'> }, ungranted: [], extended: true };
    const policyInput = { home, cwd: root, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null };
    const ctx = { home, hsid: 'h1', hsidShort: 'h1', userHome, policyInput, extras: { uid: 0, tmpdir: root, home: userHome, roots: [root] }, sessionEnv: {}, projectDir: root, roots: [root], platform: 'win32', index: 0 };
    const e = await prepareRelaySpawn(spec, ctx, 1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RelayRefused);
    expect((e as RelayRefused).why).toMatch(/^sandbox-unavailable/);
    const p = buildModMcpPolicy(policyInput, { neutralCwd: path.join(home, 'sessions', 'h1-mcp') });
    try {
      modMcpLaunchPlan({ policy: p, extras: ctx.extras, command: NODE, args: [], network: { kind: 'none' } }, 'win32');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(LifecycleRefusal);
      expect((err as LifecycleRefusal).reason).toBe('sandbox-unavailable');
    }
  });

  it('the setup card pins nothing on win32: no write-root lines, and allow writes no grant (neurons stays plain)', async () => {
    const root = tmp();
    const userHome = path.join(root, 'user');
    const home = path.join(root, 'gnomon');
    const bin = path.join(root, 'bin');
    for (const d of [userHome, home, bin]) fs.mkdirSync(d, { recursive: true });
    const node = path.join(bin, 'node.exe');
    fs.writeFileSync(node, '', { mode: 0o755 });
    const vault = path.join(userHome, 'vault');
    fs.mkdirSync(vault);
    const script = path.join(root, 'main.js');
    fs.writeFileSync(script, '');
    fs.writeFileSync(path.join(userHome, '.claude.json'), JSON.stringify({ mcpServers: { neurons: { command: node, args: [script, 'mcp'], env: { NEURONS_VAULT: vault } } } }));
    const raised: Array<Record<string, unknown> & { effect: (d: string) => Promise<void> }> = [];
    const state = new Map<string, string>();
    const broker = { raise: async (i: Record<string, unknown>) => (raised.push(i as never), state.set(i.cardId as string, 'pending'), { cardId: i.cardId } as never), card: (id: string) => (state.has(id) ? ({ state: state.get(id) } as never) : undefined) };
    const entry = manifest().manifest.provides!.mcp![0]! as ManifestMcp;
    const mod: DeskMod = { name: 'gnomon.neurons', manifest: { name: 'gnomon.neurons', provides: { mcp: [entry] } } as never, tier: 'first-party' };
    const s = new ModSetup({ home, broker: broker as never, mods: () => [mod], userHome, pathDirs: () => [bin], launchKey: Buffer.alloc(32, 1), platform: 'win32', runsIn: 'session', remotes: () => [], keychain: true });
    await s.request({ connId: 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA', principal: 'p:abcdefgh/me', principalClass: 'human', credential: 'gui' }, { items: [{ name: 'gnomon.neurons', from: 'user::neurons' }] });
    expect(raised).toHaveLength(1);
    const lines = (raised[0]!.lines as string[]).join('\n');
    expect(lines).not.toContain('can change files in');
    expect(lines).not.toContain('git sign-in');
    expect(lines).toContain("inside the session's sandbox");
    await raised[0]!.effect('allow');
    expect(readMcpOverrides(home)['gnomon.neurons']?.env).toEqual({ NEURONS_VAULT: vault });
    expect(readMcpGrants(home)).toEqual({});
  });
});
