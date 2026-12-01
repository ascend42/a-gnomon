/**
 * Aegis 824 M1 (Q2 a/b), enforced: a relayed mod server spawned by prepareRelaySpawn under the real mod-mcp profile.
 *   - no egress grant: the server cannot connect to a loopback listener (or anything else): no network;
 *   - granted egress: the server reaches a granted host only through its own mod EgressProxy (an ungranted host is
 *     refused, with `mod.effect.refused`), still cannot connect to the listener directly, and the proxy closes when the
 *     server exits;
 *   - founder TD: a declared loopback port (requires.loopback, Constellation's app) is reachable, no other port is;
 *   - founder TD: a loopback file's port (Constellation's connection.json, read at spawn; an ephemeral port) is
 *     reachable, no other port is; a file that fails its checks gives no allow and a refusal line.
 * The EgressProxy's dialer is the test seam: a local plain-HTTP server stands in for the internet (nothing leaves the
 * machine). Only processes this test spawns are ever signalled.
 */
// @gnomon-platform: darwin
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import type { DarwinSessionExtras } from '../src/platform/darwin/session-sbpl.js';
import { prepareRelaySpawn, type RelaySpawnContext } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import type { RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';

const SANDBOX_OK = darwinFloor().ok && fs.existsSync('/usr/bin/curl');

describe.skipIf(!SANDBOX_OK)('Aegis 824 M1 a relayed mod server network (darwin, real sandbox-exec)', () => {
  let root: string;
  let site: http.Server;
  let sitePort = 0;
  const kids: ChildProcess[] = [];
  let ctx: RelaySpawnContext;
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-modnet-')));
    const home = path.join(root, 'gnomon-home');
    const userHome = path.join(root, 'userhome');
    const cwd = path.join(root, 'repo');
    const sessTmp = path.join(root, 'sesstmp');
    for (const d of [path.join(home, 'keys'), path.join(home, 'sessions', 'abc'), path.join(userHome, '.claude'), cwd, sessTmp]) fs.mkdirSync(d, { recursive: true });
    site = http.createServer((_q, s) => s.end('SITE-OK'));
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
    sitePort = (site.address() as net.AddressInfo).port;
    const policyInput: SessionPolicyInput = { home, cwd, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: sessTmp, homeReadable: [{ path: path.join(home, 'sessions', 'abc'), match: 'subpath' }] };
    const extras: DarwinSessionExtras = { uid: process.getuid?.() ?? 0, tmpdir: sessTmp, home: userHome, roots: [cwd] };
    ctx = {
      home, hsid: 'h-modnet', hsidShort: 'abc', userHome, policyInput, extras, sessionEnv: { PATH: '/usr/bin:/bin' }, projectDir: cwd, roots: [cwd], index: 0,
      emit: (kind, payload) => void events.push({ kind, payload }),
      // the internet stand-in: a granted name "resolves" to a public address, and the tunnel goes to the local site
      egressDial: { resolve: async () => '93.184.216.34', connect: () => net.connect(sitePort, '127.0.0.1') },
    };
  });
  afterAll(async () => {
    for (const c of kids) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    site.closeAllConnections();
    await new Promise<void>((r) => site.close(() => r()));
    try {
      fs.chmodSync(path.join(root, 'gnomon-home', 'sessions', 'abc-mcp'), 0o700);
    } catch {
      /* not made */
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const spec = (script: string, egressHosts?: string[], loopback?: number[], loopbackFiles?: RelaySpec['loopbackFiles']): RelaySpec => ({ mod: 'acme.web', server: 'gm_acme_web', launch: { command: '/bin/sh', args: ['-c', script], env: {} }, launchHash: 'h', tier: 'local', grant: { writeRoots: [], credentials: [] }, ungranted: [], extended: false, ...(egressHosts ? { egressHosts } : {}), ...(loopback ? { loopback } : {}), ...(loopbackFiles ? { loopbackFiles } : {}) });
  const runToExit = async (s: RelaySpec, extra: Partial<RelaySpawnContext> = {}): Promise<{ out: string; network: unknown; proxyPort: number | null; loopbackRefused: string[] }> => {
    // the neutral cwd is re-made per spawn (it must be empty); remove it between runs
    const neutral = path.join(ctx.home, 'sessions', 'abc-mcp');
    if (fs.existsSync(neutral)) {
      fs.chmodSync(neutral, 0o700);
      fs.rmSync(neutral, { recursive: true });
    }
    const r = await prepareRelaySpawn(s, { ...ctx, ...extra }, 0);
    kids.push(r.child);
    r.child.stdin?.end();
    let out = '';
    r.child.stdout?.on('data', (d) => (out += String(d)));
    r.child.stderr?.on('data', (d) => (out += String(d)));
    await new Promise<void>((res) => r.child.once('exit', () => res()));
    return { out, network: r.network, proxyPort: r.network.kind === 'proxy' ? r.network.port : null, loopbackRefused: r.loopbackRefused };
  };

  it('no egress grant: no network (a loopback listener is unreachable)', async () => {
    const { out, network } = await runToExit(spec(`curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${sitePort}/ && echo DIRECT-REACHED; echo "proxy=[$HTTPS_PROXY]"; echo DONE`));
    expect(network).toEqual({ kind: 'none' });
    expect(out).toContain('DONE');
    expect(out).not.toContain('DIRECT-REACHED');
    expect(out).not.toContain('SITE-OK');
    expect(out).toContain('proxy=[]');
  }, 30_000);

  it('granted egress: only through its own EgressProxy to granted hosts; the proxy closes at exit', async () => {
    const script = [
      `curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${sitePort}/ && echo DIRECT-REACHED`,
      'curl -sSf -m 5 -p -x "$HTTPS_PROXY" http://granted.example.com:443/ && echo " GRANTED-REACHED"',
      'curl -sSf -m 5 -p -x "$HTTPS_PROXY" http://other.example.com:443/ && echo " OTHER-REACHED"',
      'echo DONE',
    ].join('; ');
    const { out, network, proxyPort } = await runToExit(spec(script, ['granted.example.com']));
    expect(network).toMatchObject({ kind: 'proxy' });
    expect(out).toContain('DONE');
    expect(out).not.toContain('DIRECT-REACHED');
    expect(out).toContain('SITE-OK GRANTED-REACHED');
    expect(out).not.toContain('OTHER-REACHED');
    expect(events.some((e) => e.kind === 'mod.effect.refused' && e.payload.host === 'other.example.com' && e.payload.why === 'ungranted')).toBe(true);
    // the proxy closed with the server
    await new Promise((r) => setTimeout(r, 100));
    const closed = await new Promise<boolean>((res) => {
      const s = net.connect(proxyPort!, '127.0.0.1');
      s.once('connect', () => (s.destroy(), res(false)));
      s.once('error', () => res(true));
    });
    expect(closed).toBe(true);
  }, 30_000);

  it('founder TD: a declared loopback port (Constellation) is reachable; another loopback port is not', async () => {
    // a listener in the declared range (1024..49151; the ephemeral range is refused)
    let app: http.Server | null = null;
    let appPort = 0;
    for (let i = 0; i < 20 && !app; i++) {
      const p = 30000 + Math.floor(Math.random() * 15000);
      const s = http.createServer((_q, r) => r.end('APP-OK'));
      const ok = await new Promise<boolean>((r) => {
        s.once('error', () => r(false));
        s.listen(p, '127.0.0.1', () => r(true));
      });
      if (ok) {
        app = s;
        appPort = p;
      }
    }
    expect(app).not.toBeNull();
    try {
      const script = [`curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${appPort}/ && echo " APP-REACHED"`, `curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${sitePort}/ && echo " SITE-REACHED"`, 'echo DONE'].join('; ');
      const { out, network } = await runToExit(spec(script, undefined, [appPort]));
      expect(network).toEqual({ kind: 'none', loopback: [appPort] });
      expect(out).toContain('APP-OK APP-REACHED');
      expect(out).not.toContain('SITE-REACHED');
      expect(out).toContain('DONE');
    } finally {
      app!.closeAllConnections();
      await new Promise<void>((r) => app!.close(() => r()));
    }
  }, 30_000);

  it("founder TD: a loopback file's port (Constellation connection.json, ephemeral) is reachable; another port is not; a linked file gives none", async () => {
    // the app on a random port (the ephemeral range: what CONSTELLATION_PORT=0 gets), recorded in its connection file
    const app = http.createServer((_q, r) => r.end('FILEAPP-OK'));
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()));
    const appPort = (app.address() as net.AddressInfo).port;
    const appData = path.join(root, 'appdata');
    fs.mkdirSync(path.join(appData, 'Constellation'), { recursive: true });
    const conn = path.join(appData, 'Constellation', 'connection.json');
    fs.writeFileSync(conn, JSON.stringify({ port: appPort, token: 't', pid: process.pid, version: '0' }), { mode: 0o600 });
    const files = [{ fromFile: 'Constellation/connection.json', key: 'port' }];
    try {
      const script = [`curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${appPort}/ && echo " APP-REACHED"`, `curl -sSf --noproxy '*' -m 3 http://127.0.0.1:${sitePort}/ && echo " SITE-REACHED"`, 'echo DONE'].join('; ');
      const { out, network, loopbackRefused } = await runToExit(spec(script, undefined, undefined, files), { appDataDir: appData });
      expect(network).toEqual({ kind: 'none', loopbackFile: [appPort] });
      expect(loopbackRefused).toEqual([]);
      expect(out).toContain('FILEAPP-OK APP-REACHED');
      expect(out).not.toContain('SITE-REACHED');
      expect(out).toContain('DONE');
      // fail closed: the same file behind a symlink gives no allow, and the app is not reachable
      const real = path.join(root, 'conn-real.json');
      fs.renameSync(conn, real);
      fs.symlinkSync(real, conn);
      const linked = await runToExit(spec(script, undefined, undefined, files), { appDataDir: appData });
      expect(linked.network).toEqual({ kind: 'none' });
      expect(linked.loopbackRefused).toEqual(["localhost port from Constellation's connection.json: symlink (no loopback allow)"]);
      expect(linked.out).not.toContain('APP-REACHED');
      expect(linked.out).toContain('DONE');
    } finally {
      app.closeAllConnections();
      await new Promise<void>((r) => app.close(() => r()));
    }
  }, 30_000);
});
