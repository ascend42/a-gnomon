#!/usr/bin/env node
/**
 * Builds and runs the Swift side of gnomon-app:v1 (CryptoKit): the XCTest suite against the shared vectors, and the
 * peer executable the live tests drive. macOS only: on any other platform it says so and exits 0, so CI stays green.
 *
 *   node scripts/swift-test.mjs
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  process.stdout.write('gnomon-app: Swift tests skipped (CryptoKit runs on macOS only)\n');
  process.exit(0);
}
const SWIFT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'swift');
const run = (args) => spawnSync('swift', args, { cwd: SWIFT, stdio: 'inherit' });
const build = run(['build']);
if (build.status !== 0) process.exit(build.status ?? 1);
const test = run(['test']);
process.exit(test.status ?? 1);
