/**
 * #mod-mcp-relay item 5 (the real-server probe): a relayed server's stderr is drained, redacted and kept. Before, the
 * relay spawned with stderr ignored, so neurons' "push failed" and an EPERM's cause never reached anyone.
 *   - the mcp.relay.failed event carries a SHORT redacted tail (URL userinfo and every launch-env value replaced);
 *   - the full redacted stream is in the per-session file, 0600, capped (a marker, then only counted);
 *   - a server writing megabytes to stderr is drained continuously: it never blocks on a full pipe.
 */
// @gnomon-platform: darwin, linux, win32
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModMcpRelay, type RelayPort } from '../src/kernel/modhost/mcp-relay.js';
import { RELAY_STDERR_LIMITS, RelayStderr, redactStderr, relayStderrDir } from '../src/kernel/modhost/mcp-relay-stderr.js';
import type { RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';
import { waitFor } from './session-helpers.js';

const SECRET = 'nv_secret_value_123';
const S = 'gm_acme_noisy';
const kids: ChildProcess[] = [];
const roots: string[] = [];
const relays: ModMcpRelay[] = [];
afterEach(async () => {
  for (const r of relays.splice(0)) await r.close();
  for (const c of kids.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function rig(script: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-relay-err-'));
  roots.push(dir);
  const spec: RelaySpec = { mod: 'acme.noisy', server: S, launch: { command: process.execPath, args: ['-e', script], env: { NOISY_TOKEN: SECRET } }, launchHash: 'h', tier: 'local', grant: { writeRoots: [], credentials: [] }, ungranted: [], extended: false };
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const answers: Array<Record<string, unknown>> = [];
  const file = path.join(relayStderrDir(dir, 'h0001'), `${S}.log`);
  const port: RelayPort = {
    spawn: async (s) => {
      const c = spawn(s.launch.command, s.launch.args, { env: { PATH: process.env.PATH ?? '', ...s.launch.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      kids.push(c);
      await new Promise<void>((res) => c.once('spawn', () => res()));
      return { child: c, profileHash: 'sha256:test' };
    },
    answer: (_id, r) => answers.push(r as Record<string, unknown>),
    notify: () => undefined,
    roots: () => [dir],
    event: (name, data) => events.push({ name, data }),
    stderrFile: () => file,
  };
  const relay = new ModMcpRelay([spec], port);
  relays.push(relay);
  return { relay, events, answers, file, dir };
}
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

describe('#mod-mcp-relay item 5: the server\'s stderr', () => {
  it('a server that fails says why: the failed event carries a short redacted tail; the session file holds it all, 0600', async () => {
    const r = rig(`process.stderr.write('starting\\n');process.stderr.write('push failed: https://matt:ghp_abc123@github.com/x/vault.git EPERM token=${SECRET}\\n');setTimeout(()=>process.exit(3),20)`);
    r.relay.onMessage(S, 'c1', init);
    expect(await waitFor(() => r.events.some((e) => e.name === 'mcp.relay.failed'), 10_000)).toBe(true);
    const ev = r.events.find((e) => e.name === 'mcp.relay.failed')!.data;
    expect(ev).toMatchObject({ server: S, why: 'exited', code: 3 });
    expect(ev.stderr).toBe('starting | push failed: https://***@github.com/x/vault.git EPERM token=***');
    expect(String(ev.stderr).length).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.tailChars);
    expect(JSON.stringify(r.events)).not.toContain(SECRET);
    expect(JSON.stringify(r.events)).not.toContain('ghp_abc123');
    expect(r.relay.stderrOf(S)).toEqual(['starting', 'push failed: https://***@github.com/x/vault.git EPERM token=***']);
    const text = fs.readFileSync(r.file, 'utf8');
    expect(text).toBe('starting\npush failed: https://***@github.com/x/vault.git EPERM token=***\n');
    if (process.platform !== 'win32') expect(fs.statSync(r.file).mode & 0o777).toBe(0o600);
  }, 20_000);

  it('a server spamming stderr (8 MiB) is drained: it still answers, the file stops at its cap, the tail stays short', async () => {
    const r = rig(`const l='x'.repeat(1023)+'\\n';let n=0;function go(){while(n<8192){n++;if(!process.stderr.write(l)){process.stderr.once('drain',go);return;}}process.stdin.once('data',()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:'g1',result:{ok:true}})+'\\n'));}go();setInterval(()=>{},1000)`);
    r.relay.onMessage(S, 'c1', init);
    expect(await waitFor(() => r.answers.length > 0, 20_000)).toBe(true);
    expect(r.answers[0]).toMatchObject({ id: 1, result: { ok: true } });
    const size = fs.statSync(r.file).size;
    expect(size).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.fileBytes + 200);
    expect(fs.readFileSync(r.file, 'utf8')).toContain('is not kept for this session');
    expect(r.relay.stderrOf(S).length).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.ringLines);
  }, 30_000);
});

describe('#mod-mcp-relay item 5: the kernel spawn pipes stderr (source fence)', () => {
  it('prepareRelaySpawn spawns with stderr piped (the relay drains it), never ignored', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'kernel', 'modhost', 'mcp-relay-spawn.ts'), 'utf8');
    const line = src.split('\n').find((l) => l.includes('(ctx.spawn ?? nodeSpawn)('))!;
    expect(line).toContain("stdio: ['pipe', 'pipe', 'pipe']");
    expect(line).not.toContain("'ignore'");
  });
});

describe('#mod-mcp-relay item 5: redaction and bounds (no process)', () => {
  it('URL userinfo and every launch-env value are replaced; a short value is not a secret', () => {
    expect(redactStderr('pull failed: ssh://git:pw@host/r and https://tok@x.io/y', [])).toBe('pull failed: ssh://***@host/r and https://***@x.io/y');
    expect(redactStderr(`a ${SECRET} b ${SECRET}`, [SECRET])).toBe('a *** b ***');
    expect(redactStderr('mode 1 on', ['1'])).toBe('mode 1 on');
  });

  it('a run with no newline is cut, the ring keeps its last lines, the file write is capped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-relay-err-'));
    roots.push(dir);
    const file = path.join(dir, 'x.log');
    const e = new RelayStderr({ file, secrets: [] });
    e.take('y'.repeat(RELAY_STDERR_LIMITS.lineBytes * 10));
    expect(e.lines()).toHaveLength(1);
    expect(Buffer.byteLength(e.lines()[0]!)).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.lineBytes + 3);
    for (let i = 0; i < 400; i++) e.take(`line ${i} ${'z'.repeat(900)}\n`);
    expect(e.lines().length).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.ringLines);
    expect(e.lines().at(-1)).toMatch(/^line 399 /);
    expect(e.tail().length).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.tailChars);
    e.close();
    expect(fs.statSync(file).size).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.fileBytes + 200);
  });

  it('only the newest session dirs are kept', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-relay-err-'));
    roots.push(home);
    for (let i = 0; i < RELAY_STDERR_LIMITS.keptSessions + 5; i++) {
      const d = relayStderrDir(home, `h${String(i).padStart(4, '0')}`);
      const t = new Date(Date.now() - (100 - i) * 1000);
      fs.utimesSync(d, t, t);
    }
    relayStderrDir(home, 'hnew');
    expect(fs.readdirSync(path.join(home, 'logs', 'mcp-relay')).length).toBeLessThanOrEqual(RELAY_STDERR_LIMITS.keptSessions);
    expect(fs.existsSync(path.join(home, 'logs', 'mcp-relay', 'hnew'))).toBe(true);
  });
});
