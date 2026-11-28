/**
 * T-2026-11-28-004 end to end: the REAL neurons MCP server (a-neurons' built dist; NEURONS_DIST or the sibling checkout)
 * spawned by the kernel's relay under the real `mod-mcp` profile, on a THROWAWAY vault in a throwaway user home
 * (never the human's ~/neurons). The test plays claude: the same initialize / initialized / tools/list / tools/call
 * messages Claude Code sends on the SDK channel (probe items 3 and 4). A neurons tool call writes the vault and
 * commits; the session profile still cannot write it. Skipped without the dist or below the sandbox floor.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pinWriteRoot } from '../src/kernel/desk/mcp-write-roots.js';
import type { RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';
import { buildSessionPolicy, type SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import { ModMcpRelay } from '../src/kernel/modhost/mcp-relay.js';
import { prepareRelaySpawn, removeRelayDirs } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { darwinFloor, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { waitFor } from './session-helpers.js';

const DIST = process.env.NEURONS_DIST ?? path.resolve(import.meta.dirname, '..', '..', '..', '..', 'a-neurons', 'dist', 'cli', 'main.js');
const READY = darwinFloor().ok && fs.existsSync(DIST);

describe.skipIf(!READY)('the real neurons server behind the relay writes a throwaway vault and commits', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-neurons-e2e-')));
  const home = path.join(root, 'gnomon-home');
  const userHome = path.join(root, 'userhome');
  const cwd = path.join(root, 'repo');
  const vault = path.join(userHome, 'neurons-throwaway');
  const sessTmp = path.join(root, 'sesstmp');
  const gitEnv = { PATH: '/usr/bin:/bin', HOME: userHome, GIT_CONFIG_NOSYSTEM: '1' };
  let relay: ModMcpRelay | null = null;
  const dirs: string[] = [];
  afterAll(async () => {
    await relay?.close();
    removeRelayDirs(home, 'e2e', dirs);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('source_note through the relay lands in the vault as a commit', async () => {
    for (const d of [path.join(home, 'keys'), path.join(home, 'sessions', 'e2e'), path.join(userHome, '.claude'), cwd, sessTmp]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(userHome, '.gitconfig'), '[user]\n\tname = Throwaway\n\temail = throwaway@example.invalid\n');
    spawnSync('/usr/bin/git', ['init', '-q', cwd], { env: gitEnv });
    // the throwaway vault: created and committed unsandboxed by the test (a human's setup)
    const init = spawnSync(process.execPath, [DIST, 'init', vault], { env: { ...gitEnv, NEURONS_VAULT: vault }, encoding: 'utf8' });
    expect(init.status, init.stderr).toBe(0);
    if (!fs.existsSync(path.join(vault, '.git'))) spawnSync('/usr/bin/git', ['init', '-q', vault], { env: gitEnv });
    spawnSync('/usr/bin/git', ['-C', vault, 'add', '-A'], { env: gitEnv });
    spawnSync('/usr/bin/git', ['-C', vault, 'commit', '-qm', 'init', '--allow-empty'], { env: gitEnv });
    const before = spawnSync('/usr/bin/git', ['-C', vault, 'rev-list', '--count', 'HEAD'], { env: gitEnv, encoding: 'utf8' }).stdout.trim();

    const pin = pinWriteRoot('NEURONS_VAULT', vault, { userHome, gnomonHome: home });
    if (!pin.ok) throw new Error(pin.why);
    const spec: RelaySpec = { mod: 'gnomon.neurons', server: 'gm_gnomon_neurons', launch: { command: fs.realpathSync(process.execPath), args: [DIST, 'mcp'], env: { NEURONS_VAULT: vault } }, launchHash: 'h', tier: 'first-party', grant: { writeRoots: [pin.pin], credentials: [] }, ungranted: [], extended: true };
    const policyInput: SessionPolicyInput = { home, cwd, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: sessTmp, homeReadable: [{ path: path.join(home, 'sessions', 'e2e'), match: 'subpath' }] };
    const extras = { uid: process.getuid?.() ?? 0, tmpdir: sessTmp, home: userHome, roots: [cwd] };
    const answers = new Map<string, Record<string, unknown>>();
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    let profileHash = '';
    relay = new ModMcpRelay([spec], {
      spawn: async (s, attempt) => {
        const r = await prepareRelaySpawn(s, { home, hsid: 'e2e', hsidShort: 'e2e', userHome, policyInput, extras, sessionEnv: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' }, projectDir: cwd, roots: [cwd], index: 0 }, attempt);
        dirs.push(...r.dirs);
        profileHash = r.profileHash;
        return { child: r.child, profileHash: r.profileHash };
      },
      answer: (id, resp) => answers.set(id, resp as Record<string, unknown>),
      notify: () => undefined,
      roots: () => [cwd],
      event: (name, data) => events.push({ name, data }),
    });
    // claude's opening sequence (probe item 4), then the call
    relay.onMessage(spec.server, 'c1', { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.332' } } });
    expect(await waitFor(() => answers.has('c1'), 30_000)).toBe(true);
    expect(answers.get('c1')?.error, JSON.stringify(answers.get('c1'))).toBeUndefined();
    relay.onMessage(spec.server, 'c2', { jsonrpc: '2.0', method: 'notifications/initialized' });
    relay.onMessage(spec.server, 'c3', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(await waitFor(() => answers.has('c3'), 30_000)).toBe(true);
    const tools = (answers.get('c3')?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(tools).toContain('source_note');
    relay.onMessage(spec.server, 'c4', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'source_note', arguments: { title: 'Relay e2e observation', body: 'The Gnomon relay carried this note into a throwaway vault.', how: 'test/mod-mcp-relay-neurons.e2e.test.ts' }, _meta: { 'claudecode/toolUseId': 'toolu_e2e', progressToken: 2 } } });
    expect(await waitFor(() => answers.has('c4'), 60_000)).toBe(true);
    const text = JSON.stringify(answers.get('c4'));
    expect(text).toMatch(/Saved first-hand note s:/);
    expect(answers.get('c4')?.id).toBe(2);
    expect(events.find((e) => e.name === 'mcp.relay.started')?.data.extended).toBe(true);
    expect(profileHash).toMatch(/^sha256:/);
    // the vault: a new commit by neurons (its own trailer form), and the note's file
    const after = spawnSync('/usr/bin/git', ['-C', vault, 'rev-list', '--count', 'HEAD'], { env: gitEnv, encoding: 'utf8' }).stdout.trim();
    expect(Number(after)).toBeGreaterThan(Number(before));
    const subject = spawnSync('/usr/bin/git', ['-C', vault, 'log', '-1', '--format=%s%n%b'], { env: gitEnv, encoding: 'utf8' }).stdout;
    expect(subject.length).toBeGreaterThan(0);
    const status = spawnSync('/usr/bin/git', ['-C', vault, 'status', '--porcelain'], { env: gitEnv, encoding: 'utf8' }).stdout;
    expect(status.trim()).toBe(''); // everything the tool wrote is committed
    // and the agent (the session profile) still cannot write that vault
    const session = sessionLaunchPlan({ policy: buildSessionPolicy(policyInput), binaryReal: '/bin/sh', argv: [], extras }).args[1]!;
    const w = spawnSync('/usr/bin/sandbox-exec', ['-p', session, '/bin/sh', '-c', `echo x > "${vault}/agent.md"`], { encoding: 'utf8' });
    expect(w.status).not.toBe(0);
    fs.writeFileSync(path.join(root, 'e2e-subject.txt'), subject);
  }, 120_000);
});
