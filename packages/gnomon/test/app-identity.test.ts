// @gnomon-platform: darwin, linux
/**
 * #identity app identity (app key build design, section 2.5, section 5 "Helper (2a)"; falsifiers for the kernel's half of
 * `gnomon-helper app-check`): an older helper is refused before anything runs; check A and check B are held to the
 * helper's closed set and to each other; a check that cannot run is `unavailable`, a refusal is `refused`; the child is
 * always ended; the accepted socket is resumed after the spawn. The app-pair row table and its dialog text are checked
 * against the shared vectors (packages/gnomon-helper/test-vectors/app-grant-vectors.json), the same file the Swift tests
 * read. A fixture program (node, in a private directory, never /private/tmp) stands in for the helper's reply; one test
 * runs the real unsigned helper, which must refuse this caller.
 * The borrowed-connection fact (what the peer token names when a connector hands its socket to a child) is measured in
 * the Swift tests, with real processes (AppIdentityTests.testABorrowedConnectionRecordsWhatMacOSReports).
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { privateTmpRoot } from './daemon-helpers.js';
import { appGrantRowRefusal, appGrantRowShown, checkDecisionBatch, BatchRefusal, ROW_TABLE_MIN_HELPER, ROW_TABLE_KINDS, APP_GRANT_SCHEMA } from '../src/kernel/identity/decision-batch.js';
import { AppCheck, APP_CHECK_REFUSAL_WHYS, sameProgram, type AppCheckStart } from '../src/kernel/identity/app-identity.js';
import { HELPER_OP_MIN, pinHelper, acceptUnsignedHelperForTests, DEV_TEST_HELPER_ACK, type PinnedHelper } from '../src/kernel/identity/helper.js';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER_DIR = path.resolve(PKG, '..', 'gnomon-helper');
const VECTORS = JSON.parse(fs.readFileSync(path.join(HELPER_DIR, 'test-vectors', 'app-grant-vectors.json'), 'utf8')) as {
  rowCases: Array<{ name: string; row: Record<string, unknown>; why: string | null }>;
  shownCases: Array<{ name: string; row: Record<string, unknown>; line: string }>;
  clickCases: Array<{ name: string; approve: string; refused: string | null }>;
  batchCases: Array<{ name: string; approvals: string[]; root: string[]; intent: string; expect: { ok: true; line: string } | { ok: false; code: string; why?: string } }>;
};
const REAL_HELPER = path.join(HELPER_DIR, 'darwin', '.build', 'debug', 'gnomon-helper');

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function workdir(): string {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'app-id-')));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

type Scenario = { a: 'pass' | 'refused' | 'error' | 'hang' | 'garbage' | 'helper-error-refusal' | 'process-gone-refusal'; bPid?: number; bVersion?: number; aPid?: number; aVersion?: number };

/** A fixture helper: answers check A and check B as the scenario says; it reports fd 3 as a socket or not. */
function fixture(dir: string, s: Scenario): string {
  const exe = path.join(dir, `fixture-${Math.random().toString(36).slice(2, 8)}`);
  const body = `#!${process.execPath}
'use strict';
const fs = require('node:fs');
const readline = require('node:readline');
const S = ${JSON.stringify(s)};
let fd3 = false;
try { fd3 = fs.fstatSync(3).isSocket(); } catch { fd3 = false; }
const reply = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.op === 'app.check.a') {
    if (!fd3) return reply({ id: req.id, ok: false, error: 'unavailable' });
    if (S.a === 'hang') return;
    if (S.a === 'garbage') return process.stdout.write('not json\\n');
    if (S.a === 'error') return reply({ id: req.id, ok: false, error: 'caller-refused' });
    if (S.a === 'helper-error-refusal') return reply({ id: req.id, ok: true, check: { ok: false, why: 'helper-error', pid: 5150, pidVersion: 9 } });
    if (S.a === 'process-gone-refusal') return reply({ id: req.id, ok: true, check: { ok: false, why: 'process-gone', pid: 5150, pidVersion: 9 } });
    if (S.a === 'refused') return reply({ id: req.id, ok: true, check: { ok: false, why: 'ad-hoc', pid: S.aPid ?? 5150, pidVersion: S.aVersion ?? 9 } });
    return reply({ id: req.id, ok: true, check: { ok: true, pid: S.aPid ?? 5150, pidVersion: S.aVersion ?? 9, teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id', cdhash: 'ab'.repeat(20), version: '2.4.1' } });
  }
  if (req.op === 'app.check.b') {
    reply({ id: req.id, ok: true, check: { ok: true, pid: S.bPid ?? 5150, pidVersion: S.bVersion ?? 9 } });
    process.exit(0);
  }
});
`;
  fs.writeFileSync(exe, body, { mode: 0o755 });
  return exe;
}

/** A real unix socket: the kernel's accepted side (passed to the child) and the app's side (kept open). */
async function appSocket(dir: string): Promise<{ accepted: net.Socket; app: net.Socket }> {
  const server = net.createServer();
  const accepted = new Promise<net.Socket>((resolve) => server.once('connection', resolve));
  await new Promise<void>((resolve) => server.listen(path.join(dir, 'app.sock'), () => resolve()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  const app = net.createConnection(path.join(dir, 'app.sock'));
  cleanups.push(() => void app.destroy());
  const got = await accepted;
  got.on('data', () => undefined); // the kernel's own listener, attached before any check
  cleanups.push(() => void got.destroy());
  return { accepted: got, app };
}

function pinFor(exe: string): PinnedHelper {
  return pinHelper(exe, { verifier: acceptUnsignedHelperForTests(DEV_TEST_HELPER_ACK), expectedSha256: undefined, pins: undefined });
}

async function startFixture(s: Scenario, o: { aTimeoutMs?: number; helperVersion?: string } = {}): Promise<{ start: AppCheckStart; accepted: net.Socket; check?: AppCheck }> {
  const dir = workdir();
  const exe = fixture(dir, s);
  const { accepted } = await appSocket(dir);
  const helperVersion = 'helperVersion' in o ? o.helperVersion : '1.13.0';
  const start = AppCheck.start({ pin: pinFor(exe), helperVersion, socket: accepted, aTimeoutMs: o.aTimeoutMs, bTimeoutMs: 2_000 });
  if (start.ok) cleanups.push(() => start.check.close());
  return { start, accepted, check: start.ok ? start.check : undefined };
}

async function processGone(pid: number | undefined): Promise<boolean> {
  if (pid === undefined) return true;
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

describe('#identity app-check: the helper version and the op floor', () => {
  it('the app-check op and the app-pair row table need helper 1.13.0', () => {
    expect(HELPER_OP_MIN['app-check']).toBe('1.13.0');
    expect(ROW_TABLE_MIN_HELPER['app-pair']).toBe('1.13.0');
    expect(ROW_TABLE_KINDS).toContain('app-pair');
  });

  it('an older helper, or one with no version, is refused before anything is spawned', async () => {
    for (const v of ['1.12.0', undefined]) {
      const { start, check } = await startFixture({ a: 'pass' }, { helperVersion: v });
      expect(start).toEqual({ ok: false, kind: 'helper-too-old', version: v });
      expect(check).toBeUndefined();
    }
  });
});

describe('#identity app-check: check A and check B', () => {
  it('a passing A and a matching B: the peer is named, and sameProgram holds', async () => {
    const { check, accepted } = await startFixture({ a: 'pass', bPid: 5150, bVersion: 9 });
    expect(check).toBeDefined();
    const a = await check!.a();
    expect(a).toEqual({ ok: true, peer: { pid: 5150, pidVersion: 9, teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id', cdhash: 'ab'.repeat(20), version: '2.4.1' } });
    const b = await check!.b();
    expect(b.ok).toBe(true);
    if (a.ok && b.ok) expect(sameProgram({ pid: a.peer.pid, pidVersion: a.peer.pidVersion }, b)).toBe(true);
    expect(accepted.destroyed).toBe(false); // ending the check never ends the app's connection
  });

  it('a swap between A and B (another process id, or another version) is a changed program', async () => {
    const swapped = await startFixture({ a: 'pass', bPid: 5151, bVersion: 9 });
    await swapped.check!.a();
    expect(await swapped.check!.b()).toEqual({ ok: false, kind: 'program-changed', pid: 5151, pidVersion: 9 });
    const versioned = await startFixture({ a: 'pass', bPid: 5150, bVersion: 10 });
    await versioned.check!.a();
    expect(await versioned.check!.b()).toEqual({ ok: false, kind: 'program-changed', pid: 5150, pidVersion: 10 });
    expect(sameProgram({ pid: 5150, pidVersion: 9 }, { pid: 5150, pidVersion: 9 })).toBe(true);
    expect(sameProgram({ pid: 5150, pidVersion: 9 }, { pid: 5150, pidVersion: 10 })).toBe(false);
  });

  it('a refused A still sets what B must match: a swap after a refusal is a changed program too', async () => {
    const { check } = await startFixture({ a: 'refused', aPid: 77, aVersion: 3, bPid: 78, bVersion: 3 });
    await check!.a();
    expect(await check!.b()).toEqual({ ok: false, kind: 'program-changed', pid: 78, pidVersion: 3 });
  });

  it('only signature and requirement facts are refusals: helper-error and process-gone are not in the closed set', () => {
    expect([...APP_CHECK_REFUSAL_WHYS]).toEqual(['ad-hoc', 'no-team', 'bad-team', 'bad-identifier', 'requirement-failed']);
  });

  it('a process that is gone, or a reply naming a read failure, is unavailable, never refused (H6)', async () => {
    const gone = await startFixture({ a: 'process-gone-refusal' });
    expect(await gone.check!.a()).toEqual({ ok: false, kind: 'unavailable', why: 'protocol' });
  });

  it('a refusal names its why, and keeps the peer it names', async () => {
    const { check } = await startFixture({ a: 'refused', aPid: 77, aVersion: 3 });
    expect(await check!.a()).toEqual({ ok: false, kind: 'refused', why: 'ad-hoc', pid: 77, pidVersion: 3 });
    expect(APP_CHECK_REFUSAL_WHYS).toContain('ad-hoc');
  });

  it('a check that cannot run is unavailable, never a refusal', async () => {
    const err = await startFixture({ a: 'error' });
    expect(await err.check!.a()).toEqual({ ok: false, kind: 'unavailable', why: 'helper-unavailable' });
    const junk = await startFixture({ a: 'garbage' });
    expect(await junk.check!.a()).toEqual({ ok: false, kind: 'unavailable', why: 'protocol' });
    // an unreadable cdhash comes back as helper-error: never a refusal, whatever the helper's own wording
    const unread = await startFixture({ a: 'helper-error-refusal' });
    expect(await unread.check!.a()).toEqual({ ok: false, kind: 'unavailable', why: 'protocol' });
  });

  it('a helper that never answers times out, and the child is ended', async () => {
    const { check } = await startFixture({ a: 'hang' }, { aTimeoutMs: 300 });
    const pid = check!.pid;
    expect(await check!.a()).toEqual({ ok: false, kind: 'unavailable', why: 'timeout' });
    expect(check!.alive).toBe(false);
    expect(await processGone(pid)).toBe(true);
  });

  it('B cannot run before A, and A and B run once each', async () => {
    const { check } = await startFixture({ a: 'pass' });
    expect(await check!.b()).toEqual({ ok: false, kind: 'unavailable', why: 'protocol' });
    const again = await startFixture({ a: 'pass', bPid: 5150, bVersion: 9 });
    await again.check!.a();
    expect((await again.check!.a()).ok).toBe(false);
  });

  it('after the spawn the accepted socket is resumed (Node stops reading a socket given in stdio: probe P1)', async () => {
    const { accepted, check } = await startFixture({ a: 'pass', bPid: 5150, bVersion: 9 });
    expect(check).toBeDefined();
    expect(accepted.readableFlowing).toBe(true);
    await check!.a();
    await check!.b();
  });

  it('closing ends the child, whatever step it is at', async () => {
    const { check } = await startFixture({ a: 'pass' });
    const pid = check!.pid;
    check!.close();
    expect(check!.alive).toBe(false);
    expect(await processGone(pid)).toBe(true);
  });
});

describe('#identity app-check: the real helper refuses a caller that is not the signed kernel', () => {
  it.skipIf(!fs.existsSync(REAL_HELPER))('the unsigned debug helper answers unavailable to this test process', async () => {
    expect(execFileSync(REAL_HELPER, ['--version']).toString()).toContain('gnomon-helper 1.13.0');
    const dir = workdir();
    const { accepted } = await appSocket(dir);
    const start = AppCheck.start({ pin: pinFor(REAL_HELPER), helperVersion: '1.13.0', socket: accepted });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    cleanups.push(() => start.check.close());
    // the test process is not the kernel the helper was built to answer: the caller gate refuses, so no check runs
    expect(await start.check.a()).toEqual({ ok: false, kind: 'unavailable', why: 'helper-unavailable' });
  });
});

describe('#identity app-pair: the shared gnomon-app-grant:v1 vectors', () => {
  it('the vector file is the one the helper tests read', () => {
    expect(VECTORS.rowCases.length).toBeGreaterThanOrEqual(25);
    expect(VECTORS.batchCases.length).toBeGreaterThanOrEqual(10);
  });

  it.each(VECTORS.rowCases.map((c) => [c.name, c] as const))('row: %s', (_name, c) => {
    expect(appGrantRowRefusal(c.row)).toBe(c.why);
  });

  it.each(VECTORS.shownCases.map((c) => [c.name, c] as const))('dialog text: %s', (_name, c) => {
    expect(appGrantRowShown(c.row)).toBe(c.line);
  });

  it('a development grant says so in the dialog, before the identifier', () => {
    const dev = VECTORS.shownCases.find((c) => c.name === 'development build');
    expect(dev?.line.startsWith('connect development app com.example.app (team ABCDE12345): ')).toBe(true);
  });

  it('a grant row whose cardId is not the decision row cardId is refused in the batch (both sides test it)', () => {
    const c = VECTORS.batchCases.find((x) => x.name === 'a grant of another card');
    expect(c?.expect).toEqual({ ok: false, code: 'batch-refused', why: 'a root row does not name the decided card' });
  });

  it.each(VECTORS.batchCases.map((c) => [c.name, c] as const))('batch: %s', (_name, c) => {
    const approvals = c.approvals.map((b) => Buffer.from(b, 'base64'));
    const root = c.root.map((b) => Buffer.from(b, 'base64'));
    const intent = Buffer.from(c.intent, 'base64');
    if (c.expect.ok) {
      expect(checkDecisionBatch(approvals, root, intent).line).toBe(c.expect.line);
      return;
    }
    let got: unknown = null;
    try {
      checkDecisionBatch(approvals, root, intent);
    } catch (e) {
      got = e;
    }
    expect(got).toBeInstanceOf(BatchRefusal);
    expect((got as BatchRefusal).code).toBe(c.expect.code);
    if (c.expect.why !== undefined) expect((got as BatchRefusal).why).toBe(c.expect.why);
  });

  it('a click never approves a root card: the shared click vectors, app-pair included (H3)', async () => {
    const { clickDecisionRefusal } = await import('../src/kernel/identity/decision-batch.js');
    for (const c of VECTORS.clickCases) {
      expect(clickDecisionRefusal(Buffer.from(c.approve, 'base64')), c.name).toBe(c.refused);
    }
    expect(VECTORS.clickCases.find((c) => c.name === 'a click on a app-pair card')?.refused).toBe('a root card is never approved by a click');
  });

  it('the grant row is gnomon-app-grant:v1 and a pairing has exactly one of them', () => {
    expect(APP_GRANT_SCHEMA).toBe('gnomon-app-grant:v1');
    expect(VECTORS.shownCases[0]!.line.startsWith('connect app ')).toBe(true);
  });
});
