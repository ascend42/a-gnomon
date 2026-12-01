/**
 * Aegis 824 L4 (and the M6 residual, measured): execContained signals its group once at the leader's exit; after an
 * ESRCH no second group signal is sent. A `setsid` child the TEST spawns leaves the group, so it outlives the run
 * (M6 is not closed here: the per-run marker sweep needs the supervisor's launch to carry a marker); the test kills
 * only that pid, which it spawned through its own command.
 */
// @gnomon-platform: darwin, linux
import { describe, expect, it } from 'vitest';
import { execContained } from '../src/kernel/sandbox/work-check.js';

describe('Aegis 824 L4 the group kill', () => {
  it('a run whose group is already empty finishes without a second signal; a setsid child (the test spawned) survives', async () => {
    const r = await execContained('/bin/sh', ['-c', "perl -MPOSIX -e 'setsid; sleep 30' >/dev/null 2>&1 & sleep 0.5; echo $!"], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 });
    const pid = Number(r.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    expect(alive).toBe(true); // M6 residual: it left the group
    process.kill(pid, 'SIGKILL'); // the test's own child only
    expect(r.timedOut).toBe(false);
  }, 20_000);
});
