#!/usr/bin/env node
/**
 * @symbol #kernel-log
 *
 * `npm run test:perf` — the isolated G-LOG-04 perf pass (#kernel-log), then the dimension M3 bound (#dimension-mod) and
 * the G-ABI-03 status bound (#socket-abi), zero deps, cmd.exe-safe (no `VAR=1 cmd` shell syntax; T-2026-10-17-011).
 *
 * ON DEMAND ONLY (TD-2026-11-30-757, T-2026-11-30-003): these speed falsifiers are out of CI and out of `npm test`;
 * run `npm run test:perf` (here or from the repo root) when you are working on log, dimension or socket speed.
 *
 * The target lives in test/kernel-log-posix.test.ts (marked darwin, linux),
 * which vitest.config.ts excludes on win32 — so ONLY on win32 is "no test
 * files" an expected outcome (--passWithNoTests). Everywhere else a missing
 * target is a loud failure, never a silent pass.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'test/kernel-log-posix.test.ts';
const win32 = process.platform === 'win32';
// a file whose `// @gnomon-platform:` marker leaves this platform out is excluded by vitest.config.ts (G-WIN-05)
const excludedHere = (file) => {
  const m = /^\/\/ @gnomon-platform:\s*(.+)$/m.exec(readFileSync(path.join(PKG_ROOT, file), 'utf8').split('\n').slice(0, 3).join('\n'));
  return !!m && !m[1].split(/[ ,]+/).includes(process.platform);
};

if (!win32 && !existsSync(path.join(PKG_ROOT, TARGET))) {
  process.stderr.write(`test:perf: ${TARGET} is missing — the G-LOG-04 falsifier cannot be skipped on ${process.platform}\n`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
const vitestPkg = require.resolve('vitest/package.json');
const vitestBin = path.join(path.dirname(vitestPkg), require(vitestPkg).bin.vitest);
const args = [vitestBin, 'run', '--no-file-parallelism', TARGET, '-t', 'G-LOG-04'];
if (win32) args.push('--passWithNoTests');

const r = spawnSync(process.execPath, args, { cwd: PKG_ROOT, stdio: 'inherit', env: { ...process.env, GNOMON_PERF: '1' } });
if (r.error) {
  process.stderr.write(`test:perf: could not run vitest: ${r.error.message}\n`);
  process.exit(1);
}
if (r.status !== 0) process.exit(r.status ?? 1);

// #dimension-mod (S1.4 E1, Aegis G6/M3): the 5 s per-call bound with 32 checkpoints held over eight 10,048-node
// boards, asserted only here (alone, no file parallelism); the parallel suite records the figures only.
// #socket-abi G-ABI-03 (T-2026-11-30-003): the status round-trip p99 < 50 ms, for a device key and for a read token,
// asserted only here; the parallel suite serves the same calls and records the figures.
const MORE = [
  ['test/dimension-edit.test.ts', 'M3 with the history', 'the dimension M3 bound'],
  ['test/socket-auth.test.ts', 'G-ABI-03', 'G-ABI-03 (device key)'],
  ['test/socket-abi.test.ts', 'G-ABI-03', 'G-ABI-03 (read token)'],
];
for (const [file, name, what] of MORE) {
  if (!existsSync(path.join(PKG_ROOT, file))) {
    process.stderr.write(`test:perf: ${file} is missing — ${what} cannot be skipped\n`);
    process.exit(1);
  }
  const extra = excludedHere(file) ? ['--passWithNoTests'] : [];
  const d = spawnSync(process.execPath, [vitestBin, 'run', '--no-file-parallelism', file, '-t', name, ...extra], { cwd: PKG_ROOT, stdio: 'inherit', env: { ...process.env, GNOMON_PERF: '1' } });
  if (d.error) {
    process.stderr.write(`test:perf: could not run vitest: ${d.error.message}\n`);
    process.exit(1);
  }
  if (d.status !== 0) process.exit(d.status ?? 1);
}
process.exit(0);
