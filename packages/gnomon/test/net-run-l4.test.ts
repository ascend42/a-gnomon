/**
 * Aegis 824 L4 and M6.
 *   L4: execContained signals its group once at the leader's exit; after an ESRCH no second group signal is sent. A
 *       `setsid` child leaves the group, so execContained ALONE leaves it running (measured below; the test kills only
 *       that pid, which it spawned through its own command).
 *   M6 (darwin, real sandbox-exec and the real sweep helper): a gnomon_run run carries its own spawn marker; at its
 *       exit the kernel sweeps that spawn, so the same setsid child (marker identity, outside the run's tree and group)
 *       is killed as an orphan (ORPHAN_KILLS_ENABLED), a session.anomaly{why:'sweep-kill', killKind:'orphan'} row is
 *       written and net.run{phase:'ran'} carries orphans:1. Falsifier: with orphan kills off the child survives, is
 *       still counted (orphans:1) and nothing is signalled; the test then kills its own child.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { execContained } from '../src/kernel/sandbox/work-check.js';
import { buildSessionPolicy, type SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import { darwinFloor, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { NetRunVerb, NET_RUN_TOOL, type NetRunSession } from '../src/kernel/supervisor/net-run-verb.js';
import { nativeProcSource } from '../src/platform/darwin/spawn-sweep.js';
import type { DarwinSessionExtras } from '../src/platform/darwin/session-sbpl.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const SETSID_CHILD = "perl -MPOSIX -e 'setsid; sleep 30' >/dev/null 2>&1 & sleep 0.5; echo CHILD=$!";

describe('Aegis 824 L4 the group kill', () => {
  it('a run whose group is already empty finishes without a second signal; a setsid child (the test spawned) survives execContained alone', async () => {
    const r = await execContained('/bin/sh', ['-c', "perl -MPOSIX -e 'setsid; sleep 30' >/dev/null 2>&1 & sleep 0.5; echo $!"], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 });
    const pid = Number(r.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(true); // it left the group: only the M6 sweep below reaches it
    process.kill(pid, 'SIGKILL'); // the test's own child only
    expect(r.timedOut).toBe(false);
  }, 20_000);
});

const SANDBOX_OK = process.platform === 'darwin' && darwinFloor().ok && fs.existsSync('/usr/bin/xcrun') && fs.existsSync('/usr/bin/perl');

describe.skipIf(!SANDBOX_OK)('Aegis 824 M6 gnomon_run sweeps its own spawn at exit (darwin, real sandbox and sweep helper)', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-netrun-m6-')));
  const helperDir = path.join(root, 'helper');
  const home = path.join(root, 'gnomon-home');
  const userHome = path.join(root, 'userhome');
  const cwd = path.join(root, 'repo');
  const sessDir = path.join(home, 'sessions', 'abc');
  const sessTmp = path.join(root, 'sesstmp');
  for (const d of [helperDir, path.join(home, 'keys'), sessDir, path.join(userHome, '.claude'), cwd, sessTmp]) fs.mkdirSync(d, { recursive: true });
  const input: SessionPolicyInput = { home, cwd, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: sessTmp, homeReadable: [{ path: sessDir, match: 'subpath' }] };
  const extras: DarwinSessionExtras = { uid: process.getuid?.() ?? 0, tmpdir: sessTmp, home: userHome, roots: [cwd] };
  const policy = buildSessionPolicy(input);
  const source = nativeProcSource(helperDir);
  const leftovers: number[] = [];
  afterAll(() => {
    for (const p of leftovers) if (alive(p)) process.kill(p, 'SIGKILL'); // only children this test's command spawned
    fs.rmSync(root, { recursive: true, force: true });
  });

  const runOnce = async (orphanKills: boolean): Promise<{ pid: number; rows: Array<{ kind: string; payload: Record<string, unknown> }> }> => {
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const verb = new NetRunVerb({
      log: async (kind, payload) => void rows.push({ kind, payload }),
      broker: { raise: async () => ({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }) as never, decisionOf: async () => 'allow' as never },
      sweep: { source: () => source, orphanKills, ms: 3_000 },
    });
    const s = {
      hsid: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA', principalId: 'p:abcdefgh/s-01hzzzzz', cwd, repoKey: 'sha256:x', mode: 'ask', planApproved: false, loop: false,
      run: {
        env: { PATH: '/usr/bin:/bin', HOME: userHome },
        hitOf: async () => null,
        refusedHosts: () => [],
        markerDir: path.join(sessDir, 'net-run'),
        launch: (argv: readonly string[], marker?: string) => {
          expect(marker).toBeTruthy(); // every run carries its own marker
          const p = sessionLaunchPlan({ policy, binaryReal: argv[0]!, argv: argv.slice(1), extras: { ...extras, spawnMarker: marker! } });
          return { command: p.command, args: p.args };
        },
        onRan: async () => undefined,
      },
    } as unknown as NetRunSession;
    const r = await verb.call(NET_RUN_TOOL, { command: SETSID_CHILD }, s);
    const pid = Number(/CHILD=(\d+)/.exec(r.text)?.[1] ?? 0);
    if (pid > 0) leftovers.push(pid);
    return { pid, rows };
  };

  it('the setsid child is killed as an orphan; net.run carries orphans:1 and the kill is a session.anomaly row', async () => {
    const { pid, rows } = await runOnce(true);
    expect(pid).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
    const ran = rows.find((x) => x.kind === 'net.run' && x.payload.phase === 'ran')!;
    expect(ran.payload.orphans).toBe(1);
    expect(validateKindPayload('net.run', ran.payload)).toEqual([]);
    const kill = rows.find((x) => x.kind === 'session.anomaly');
    expect(validateKindPayload('session.anomaly', kill!.payload)).toEqual([]);
    expect(kill?.payload).toMatchObject({ why: 'sweep-kill', pid, killKind: 'orphan' });
    // the run's marker files are gone
    expect(fs.readdirSync(path.join(sessDir, 'net-run', 'spawn'))).toEqual([]);
  }, 60_000);

  it('falsifier: orphan kills off, the child survives and is still counted; nothing is signalled', async () => {
    const { pid, rows } = await runOnce(false);
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(true);
    expect(rows.find((x) => x.kind === 'net.run' && x.payload.phase === 'ran')?.payload.orphans).toBe(1);
    expect(rows.some((x) => x.kind === 'session.anomaly')).toBe(false);
    process.kill(pid, 'SIGKILL'); // the test's own child only
  }, 60_000);
});
