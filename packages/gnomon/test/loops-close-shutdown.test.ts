/**
 * @symbol #loop-timers
 *
 * #loop-events and #loop-runner at shutdown (review 9 of the Aegis pass; lifecycle/daemon.ts calls loops.close() before the
 * log closes): closing the loops writes no row once the log has closed. A late append would be refused by a closed log,
 * so the test makes the fake log refuse every append after its close, and proves nothing reaches it.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileLoop, loopFileJson } from '../src/loops/index.js';
import { readShebang } from '../src/kernel/loops/hash.js';
import { LOOPS_DRAIN_MS, wireLoops } from '../src/kernel/loops/wire.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import type { CheckResult } from '../src/kernel/loops/check-exec.js';

const KERNEL = 'p:kernel';
const HUMAN = 'p:abcdefgh/matt';

const tmps: string[] = [];
afterEach(() => {
  while (tmps.length) removeTree(tmps.pop()!);
});

function closingLog() {
  const rows: Array<{ kind: string }> = [];
  let closed = false;
  let late = 0;
  return {
    rows,
    get late() {
      return late;
    },
    log: {
      append: async (x: { kind: string }) => {
        if (closed) {
          late += 1;
          throw new Error('the log is closed');
        }
        rows.push({ kind: x.kind });
        return { seq: rows.length, kind: x.kind } as never;
      },
      read: () => [],
      onCommit: () => () => undefined,
      isKernelKey: () => true,
      lastEventAt: () => new Date(0).toISOString(),
    } as never,
    closeLog: () => {
      closed = true;
    },
  };
}

describe('loops.close() at shutdown writes no row after the log has closed', () => {
  it('closing the loops with no run in flight writes nothing, and nothing late reaches the closed log', async () => {
    const f = closingLog();
    const w = wireLoops({
      home: process.cwd(),
      kernelPrincipal: KERNEL,
      start: false,
      broker: { raise: async () => { throw new Error('no card in this test'); } },
      log: f.log,
    });
    const before = f.rows.length;
    w.close(); // the loops stop first (the daemon's order): nothing is written by the close itself
    f.closeLog(); // then the log closes
    await new Promise((res) => setTimeout(res, 50));
    expect(f.rows.length).toBe(before);
    expect(f.late).toBe(0);
  });

  it('the drain at shutdown costs nothing when no run is in flight', async () => {
    const f = closingLog();
    const w = wireLoops({ home: process.cwd(), kernelPrincipal: KERNEL, start: false, broker: { raise: async () => { throw new Error('no card'); } }, log: f.log });
    w.close();
    const t0 = Date.now();
    await w.drained(5000);
    expect(Date.now() - t0).toBeLessThan(200);
    f.closeLog();
    expect(f.late).toBe(0);
  });
});

describe('the drain bound at shutdown: a run that outlives it writes nothing once the log is sealed (Kernel 5)', () => {
  it('the bound is a named two seconds, not a setting', () => {
    expect(LOOPS_DRAIN_MS).toBe(2_000);
  });

  it('a check that ignores its abort outlives the bound: drained resolves at the bound, and the run end row never reaches the log', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-drain-repo-')));
    tmps.push(root);
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-drain-home-')));
    tmps.push(home);
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'check'), '#!/usr/bin/env node\nprocess.exit(0)\n');
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}\n');
    const def = {
      schema: 'loop:v2', id: 'lint', flows: [], autonomy: 'act', notify: { on: [], as: 'toast' }, goal: { node: 'b', verdict: 'pass', inputs: ['src/**'] }, start: 'a',
      nodes: [
        { id: 'a', type: 'check', run: ['bin/check', 'a'], on: { pass: 'b', fail: '@stop' } },
        { id: 'b', type: 'check', run: ['bin/check', 'b'], on: { pass: '@goal', fail: '@stop' } },
      ],
    };
    const compiled = compileLoop(def, { scope: 'repo', readShebang: (a0) => (a0.includes('/') ? readShebang(path.join(root, a0)) : null) });
    if (!compiled.compiled) throw new Error(JSON.stringify(compiled.errors));
    fs.mkdirSync(path.join(root, '.paradigm', 'loops'), { recursive: true });
    fs.writeFileSync(path.join(root, '.paradigm', 'loops', 'lint.loop.json'), loopFileJson(compiled.compiled));
    const rows: Array<{ kind: string }> = [];
    const w = wireLoops({
      home,
      kernelPrincipal: KERNEL,
      start: false,
      platform: 'darwin',
      broker: { raise: async () => { throw new Error('no card'); } },
      log: {
        append: async (i: { kind: string; principal: string; payload: Record<string, unknown> }) => {
          rows.push({ kind: i.kind });
          return { seq: rows.length, kind: i.kind, principal: i.principal, keyId: 'kk', at: new Date().toISOString(), payload: i.payload } as never;
        },
        read: function* () {},
        onCommit: () => () => undefined,
        isKernelKey: (k: string) => k === 'kk',
      } as never,
      // the check ignores its abort and ends 150 ms later: it outlives the 20 ms bound used here
      check: () => new Promise<CheckResult>((res) => setTimeout(() => res({ verdict: 'error', exitCode: 1, signal: null, durationMs: 150, evidence: { stdoutTail: '', stderrTail: '', stdoutTruncated: false, stderrTruncated: false, redactions: [], label: 'private', sensitive: true }, profileHash: null, envKeys: [], copy: { dir: '', files: 0, bytes: 0, kept: false } } as CheckResult), 150)),
    });
    w.registry.addRepo(root);
    w.registry.scan();
    const key = `repo/${repoKeyOf([root])}/lint`;
    const e = w.registry.verify(key)!;
    expect(e).toBeTruthy();
    w.registry.observe({ kind: 'loop.trusted', principal: KERNEL, keyId: 'kk', payload: { loopId: e.loopId, scope: e.scope, repoKey: e.repoKey, contentHash: e.hash!.contentHash, coreHash: e.hash!.coreHash, ...(e.compiled!.compiled.sourceHash ? { sourceHash: e.compiled!.compiled.sourceHash } : {}), by: HUMAN } });
    const started = w.runner.start(key, { type: 'manual', by: HUMAN });
    if (!('done' in started)) throw new Error(`not started: ${JSON.stringify(started)}`);
    await new Promise((res) => setTimeout(res, 10));
    w.close();
    const t0 = Date.now();
    await w.drained(20);
    expect(Date.now() - t0).toBeLessThan(120);
    // the run ends after the seal: its end row is refused, so nothing reaches the log
    await new Promise((res) => setTimeout(res, 300));
    expect(rows.some((r) => r.kind === 'loop.run.ended')).toBe(false);
  });
});
