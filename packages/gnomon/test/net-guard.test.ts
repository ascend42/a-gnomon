/**
 * #net-guard (8.2.4 D3) pure parts, every OS: the sweep loop never signals an unattributed process, the marker pair, the
 * http/sse MCP hosts (F4), the WebFetch host, the provenance env, the shipped helper source and the backend rule.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeSpawnMarker, mcpHostsOf, netGuardBackend, netGuardContinueText, netGuardResumeLines, NETGUARD_FAIL_WORDS, PROVENANCE_ENV, sweepSpawn, webFetchHost, withProvenance } from '../src/kernel/supervisor/net-guard.js';
import { SWEEP_HELPER_C, sweepHelperName, prebuiltSweepHelper, type ProcRow, type SpawnRecord } from '../src/platform/darwin/spawn-sweep.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-ng-'));
  dirs.push(d);
  return d;
};

function rec(): SpawnRecord {
  const m = makeSpawnMarker(tmp());
  return { claudePid: 5000, pgid: 5000, startedAtMs: 1_000_000, markerPath: m.markerPath, controlPath: m.controlPath };
}
const row = (pid: number, ppid: number, pgid: number, startS: number, marker = 1, control = 0): ProcRow => ({ pid, ppid, pgid, startUs: startS * 1_000_000, marker, control });

describe('#net-guard sweepSpawn (the never-kill rule)', () => {
  it('kills only attributed pids, then fails on any unattributed marked process without signalling it', async () => {
    const killed: number[] = [];
    const rows = [row(5000, 1, 5000, 1000), row(5001, 5000, 5000, 1001), row(7777, 1, 7777, 1002), row(8888, 1, 8888, 900, 1, 1)];
    const out = await sweepSpawn(rec(), { source: async () => rows, kill: (p) => killed.push(p), ms: 50, sleep: async () => undefined });
    expect(out).toMatchObject({ ok: false, unattributed: 1 });
    expect(killed.sort()).toEqual([5000, 5001]);
    expect(killed).not.toContain(7777); // marker-denied but outside the tree and the group
    expect(killed).not.toContain(8888); // an app sandbox denying both files is never ours
  });

  it('re-sweeps until empty; no source (no prebuilt helper) or a failing source fails closed with nothing signalled', async () => {
    let round = 0;
    const killed: number[] = [];
    const ok = await sweepSpawn(rec(), { source: async () => (round++ === 0 ? [row(5000, 1, 5000, 1000)] : []), kill: (p) => killed.push(p), sleep: async () => undefined });
    expect(ok).toEqual({ ok: true, killed: [5000], kills: [{ pid: 5000, startUs: 1000 * 1_000_000, kind: 'attributed' }] });
    expect(await sweepSpawn(rec(), { source: null, kill: () => killed.push(-1) })).toMatchObject({ ok: false, killed: [] });
    expect(await sweepSpawn(rec(), { source: async () => Promise.reject(new Error('boom')), kill: () => killed.push(-1) })).toMatchObject({ ok: false, killed: [] });
    expect(killed).not.toContain(-1);
  });
});

describe('#net-guard helpers', () => {
  it('a fresh marker pair per spawn in the kernel dir; earlier pairs are removed', () => {
    const d = tmp();
    const a = makeSpawnMarker(d);
    const b = makeSpawnMarker(d);
    expect(fs.existsSync(a.markerPath)).toBe(false);
    expect(fs.existsSync(b.markerPath) && fs.existsSync(b.controlPath)).toBe(true);
    expect(path.dirname(b.markerPath)).toBe(path.join(d, 'spawn'));
  });

  it('F4: only https http/sse MCP entries give hosts; stdio servers and bad URLs give none', () => {
    expect([...mcpHostsOf({ a: { type: 'http', url: 'https://MCP.Example.com/x' }, b: { type: 'sse', url: 'https://sse.example.org' }, c: { command: 'node', args: [] }, d: { type: 'http', url: 'http://plain.example.com' }, e: { type: 'http', url: 'not a url' }, f: { url: 'https://bare.example.net' } })].sort()).toEqual(['bare.example.net', 'mcp.example.com', 'sse.example.org']);
  });

  it('§2g: the WebFetch host; D8: the first-party server gets PARADIGM_PROVENANCE, others untouched', () => {
    expect(webFetchHost({ url: 'https://Docs.Stripe.com/a?b' })).toBe('docs.stripe.com');
    expect(webFetchHost({ url: 'nope' })).toBeNull();
    const out = withProvenance({ paradigm: { command: 'x', env: { A: '1' } }, other: { command: 'y' } }, 'paradigm') as Record<string, { env?: Record<string, string> }>;
    expect(out.paradigm!.env).toEqual({ A: '1', [PROVENANCE_ENV]: 'outside-text' });
    expect(out.other!.env).toBeUndefined();
  });

  it('§2a: only darwin at the floor has a backend; the words name every failure', () => {
    expect(netGuardBackend('darwin', true)).toBe(true);
    expect(netGuardBackend('darwin', false)).toBe(false);
    expect(netGuardBackend('win32', true)).toBe(false);
    expect(netGuardBackend('linux', true)).toBe(false);
    // Luna D9 §2: the phrase (not the host); with none the parenthesis goes
    expect(netGuardContinueText('a web page from docs.stripe.com')).toBe('Gnomon restarted this session without network because outside text came in (a web page from docs.stripe.com). The conversation is the same. Commands now run with no network: when one needs it (an install, a download, git fetch or push, gh), call gnomon_run with the command and the human decides. Any command that was running before the restart was stopped; run it again if you still need it. Carry on with the task.');
    expect(netGuardContinueText(null)).toContain('because outside text came in. The conversation');
    // Luna D9 §5: [title, k-line, body]; the k-line names the why
    for (const why of Object.keys(NETGUARD_FAIL_WORDS)) expect(netGuardResumeLines(why as never)[1]).toContain(NETGUARD_FAIL_WORDS[why as keyof typeof NETGUARD_FAIL_WORDS]);
    expect(netGuardResumeLines('no-init', { name: 'Fix rounding' })[0]).toBe("Fix rounding couldn't restart without network");
    expect(netGuardResumeLines('no-init')[2]).toBe('Gnomon stopped the session so nothing would run with network after outside text came in. Nothing runs until you choose.');
  });

  it('Addendum 2: the shipped helper source IS the attributed source; the kernel only finds a prebuilt binary of it', () => {
    expect(fs.readFileSync(path.resolve(__dirname, '..', 'src', 'platform', 'darwin', 'native', 'gnomon-sweep.c'), 'utf8')).toBe(SWEEP_HELPER_C);
    const d = tmp();
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.mkdirSync(path.join(d, 'native'));
    fs.writeFileSync(path.join(d, 'native', 'gnomon-sweep-0000000000000000'), '', { mode: 0o755 }); // other source: never found
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.writeFileSync(path.join(d, 'native', sweepHelperName()), '', { mode: 0o644 }); // not executable
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.chmodSync(path.join(d, 'native', sweepHelperName()), 0o755);
    expect(prebuiltSweepHelper([d])).toBe(path.join(d, 'native', sweepHelperName()));
  });
});
