#!/usr/bin/env node
/**
 * @symbol #test-browser
 *
 * `npm run test:browser` — every real-Chrome test, on demand (TD-2026-11-30-757, T-2026-11-30-003).
 *
 * A plain `npm test` / `npm run test:gnomon` skips real Chrome. Run this before a GUI, board or CSP PR. It sets
 * GNOMON_BROWSER_TESTS=1 (the ask: a missing Chrome FAILS, it never skips), builds the Gnomon packages, then runs the
 * whole gnomon-gui suite and the five kernel files that drive Chrome. Zero deps, cmd.exe-safe (no `VAR=1 cmd`).
 *
 *   npm run test:browser                 build, then all of it
 *   npm run test:browser -- --no-build   skip the build (dist is current)
 *   npm run test:browser -- <files…>     only these gnomon-gui test files
 *
 * 3 workers by default (GNOMON_BROWSER_WORKERS overrides): Chrome tests run real input at frame timing, and a
 * saturated machine misses frames. Measured on an M4 (T-2026-11-30-003): at 5 workers three files timed out; at 3 they pass.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const noBuild = argv.includes('--no-build');
const files = argv.filter((a) => a !== '--no-build');
const env = { ...process.env, GNOMON_BROWSER_TESTS: '1' };
const workers = process.env.GNOMON_BROWSER_WORKERS ?? '3';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) {
    process.stderr.write(`test:browser: could not run ${cmd}: ${r.error.message}\n`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (!noBuild) run(npm, ['run', 'build:gnomon'], ROOT);
run(npm, ['exec', '--workspace=@a-company/gnomon-gui', '--', 'vitest', 'run', `--maxWorkers=${workers}`, ...files], ROOT);
if (files.length === 0) {
  run(npm, ['exec', '--workspace=@a-company/gnomon', '--', 'vitest', 'run', 'test/gui-browser-darwin.test.ts', 'test/gui-prefs-browser-darwin.test.ts', 'test/dimension-board-browser.test.ts', 'test/net-run-card-browser.test.ts', 'test/app-page-browser.test.ts', '--passWithNoTests'], ROOT);
}
