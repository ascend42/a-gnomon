/**
 * #release-publish, #publish-gnomon: CI's `npm run release` (scripts/release.mjs) never lets changesets publish
 * @a-company/gnomon or its platform packages, and never publishes paradigm before they are on npm; the founder's
 * `npm run publish:gnomon` (scripts/publish-gnomon.mjs) publishes in order: gate, platform packages, gnomon.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as release from '../../../scripts/release.mjs';
// @ts-expect-error -- a plain .mjs script, no declarations
import { lockNotOnMain, parseArgs, publishPlan, runPublish, usageFrom } from '../../../scripts/publish-gnomon.mjs';
import { PKG_ROOT } from './helpers.js';

const REPO = path.resolve(PKG_ROOT, '..', '..');
const rootPkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const version = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version as string;
// Apple silicon only in 8.0 (TD-2026-10-22-310): x64 is neither published nor checked on npm
const MANUAL = ['@a-company/gnomon-darwin-arm64', '@a-company/gnomon'];
// a lock that is right for this checkout's version (the real one may lag a version bump on a release branch)
const goodLock = { packages: { 'node_modules/@a-company/gnomon-darwin-arm64': { version, optional: true } } };

describe('CI release excludes gnomon', () => {
  it('the root release script goes through the preflight, never a bare changeset publish', () => {
    expect(rootPkg.scripts.release).toBe('node scripts/release.mjs --check && npm run build && node scripts/release.mjs');
    expect(rootPkg.scripts.release).not.toMatch(/changeset publish/);
    const wf = readFileSync(path.join(REPO, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(wf).toMatch(/publish: npm run release\b/);
  });

  it('every push to main (release.yml) and every PR (paradigm-ci.yml) runs the platform lock check', () => {
    for (const f of ['release.yml', 'paradigm-ci.yml']) {
      const wf = readFileSync(path.join(REPO, '.github', 'workflows', f), 'utf8');
      expect(wf).toContain('run: node scripts/refresh-platform-lock.mjs --check --if-published');
    }
  });

  it('#audit-shipped: every PR (paradigm-ci.yml, unfiltered) audits the root lock and scans the built dist', () => {
    const wf = readFileSync(path.join(REPO, '.github', 'workflows', 'paradigm-ci.yml'), 'utf8');
    const job = wf.slice(wf.indexOf('\n  audit-shipped:'), wf.indexOf('\n  build:'));
    expect(job).toContain('run: node scripts/audit-shipped.mjs --root');
    expect(job).toContain('run: node scripts/audit-shipped.mjs --dist');
    expect(job).not.toMatch(/\bif:|needs:/);
  });

  it('#audit-shipped: a weekly scheduled run (and workflow_dispatch) audits main\'s locks and the GUI bundle\'s inlined packages', () => {
    const wf = readFileSync(path.join(REPO, '.github', 'workflows', 'audit-shipped-weekly.yml'), 'utf8');
    expect(wf).toMatch(/schedule:\s*\n\s*- cron: '[^']+'/);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain('ref: main');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --root');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --gui');
    expect(wf.indexOf('--workspace=@a-company/gnomon-gui')).toBeLessThan(wf.indexOf('audit-shipped.mjs --gui'));
  });

  it('the platform packages are not workspaces (changesets cannot see them)', () => {
    expect(rootPkg.workspaces).toContain('!packages/gnomon-darwin-*');
  });

  it('lists gnomon and the arm64 platform package (no x64) as manual-only, in publish order, at the repo version', () => {
    const pkgs = release.manualOnlyPackages();
    expect(pkgs.map((p: { name: string }) => p.name)).toEqual(MANUAL);
    for (const p of pkgs) expect(p.version).toBe(version);
  });

  it('refuses, without running changeset publish, when any manual-only package is not on npm', () => {
    for (const missing of MANUAL) {
      const ran: string[][] = [];
      let msg = '';
      const code = release.runRelease({
        hasVersion: (name: string) => name !== missing,
        run: (cmd: string, args: string[]) => (ran.push([cmd, ...args]), 0),
        write: (s: string) => (msg += s),
      });
      expect(code).toBe(1);
      expect(ran).toEqual([]);
      expect(msg).toContain(`${missing}@${version} is not on npm`);
      expect(msg).toContain('npm run publish:gnomon');
    }
  });

  it('fails closed when the registry cannot be read', () => {
    const ran: string[][] = [];
    const code = release.runRelease({
      hasVersion: () => {
        throw new Error('ETIMEDOUT');
      },
      run: (cmd: string, args: string[]) => (ran.push([cmd, ...args]), 0),
      write: () => undefined,
    });
    expect(code).toBe(1);
    expect(ran).toEqual([]);
  });

  it('runs changeset publish only once both are on npm (changesets then skips them as published)', () => {
    const ran: string[][] = [];
    const code = release.runRelease({ hasVersion: () => true, lock: goodLock, run: (cmd: string, args: string[]) => (ran.push([cmd, ...args]), 0), write: () => undefined, auditShipped: () => [] });
    expect(code).toBe(0);
    expect(ran).toHaveLength(1);
    expect(ran[0].slice(1)).toEqual(['changeset', 'publish']);
    // --check is the registry preflight only: the shipped audit (pack, install, audit) never runs there
    const audit = () => {
      throw new Error('audit-shipped ran under --check');
    };
    expect(release.runRelease({ hasVersion: () => true, lock: goodLock, run: () => 0, checkOnly: true, write: () => undefined, auditShipped: audit })).toBe(0);
  });

  it('#audit-shipped: refuses, without running changeset publish, when what paradigm ships is not clean', () => {
    const ran: string[][] = [];
    let msg = '';
    const code = release.runRelease({
      hasVersion: () => true,
      lock: goodLock,
      run: (cmd: string, args: string[]) => (ran.push([cmd, ...args]), 0),
      write: (s: string) => (msg += s),
      auditShipped: () => ['root package-lock.json: npm audit --omit=dev reports 1 (1 high)'],
    });
    expect(code).toBe(1);
    expect(ran).toEqual([]);
    expect(msg).toContain('audit-shipped');
    expect(msg).toContain('1 high');
  });

  it('refuses when the lock still holds the platform placeholder or a stale version (8.2.4 main)', () => {
    for (const entry of [{ optional: true }, { version: '0.0.1', optional: true }]) {
      const ran: string[][] = [];
      let msg = '';
      const code = release.runRelease({
        hasVersion: () => true,
        lock: { packages: { 'packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64': entry } },
        run: (cmd: string, args: string[]) => (ran.push([cmd, ...args]), 0),
        write: (s: string) => (msg += s),
      });
      expect(code).toBe(1);
      expect(ran).toEqual([]);
      expect(msg).toContain('packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64');
      expect(msg).toContain('refresh-platform-lock.mjs');
    }
    const problems: string[] = release.releasePreflightProblems({ hasVersion: () => true, lock: { packages: {} } });
    expect(problems.some((p) => p.includes('no entry for @a-company/gnomon-darwin-arm64'))).toBe(true);
  });
});

describe('founder publish order', () => {
  it('gate, then arm64, gnomon, then verify, then the lock repair; paradigm only with --release (no x64 step)', () => {
    const steps = publishPlan({ hasVersion: () => false, release: true });
    expect(steps.map((s: { kind: string; name?: string }) => `${s.kind}${s.name ? ` ${s.name}` : ''}`)).toEqual([
      'gate',
      ...MANUAL.map((n) => `publish ${n}`),
      ...MANUAL.map((n) => `verify ${n}`),
      'lock',
      'lock-committed',
      'release',
    ]);
    expect(steps.at(-1).args).toEqual(['run', 'release']);
    expect(publishPlan({ hasVersion: () => false }).some((s: { kind: string }) => s.kind === 'release')).toBe(false);
  });

  it('a re-run skips what is already on npm but still gates first', () => {
    const steps = publishPlan({ hasVersion: (n: string) => n !== '@a-company/gnomon' });
    expect(steps[0].kind).toBe('gate');
    expect(steps.filter((s: { kind: string }) => s.kind === 'publish').map((s: { name: string }) => s.name)).toEqual(['@a-company/gnomon']);
  });

  const plan = () => publishPlan({ hasVersion: () => true, release: true });

  it('exits 2 and skips the paradigm release when the repaired lock is not on main', () => {
    const ran: string[][] = [];
    let msg = '';
    const code = runPublish({
      steps: plan(),
      run: (cmd: string, args: string[]) => (ran.push(args), 0),
      visible: () => true,
      lockOnMain: () => 'package-lock.json has uncommitted changes',
      out: () => undefined,
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(2);
    expect(ran.map((a) => a[0])).toEqual(['scripts/gate-gnomon-publish.mjs', 'scripts/refresh-platform-lock.mjs']);
    expect(msg).toContain('uncommitted');
  });

  it('a re-run once the lock is on main goes through to the release (idempotent)', () => {
    const ran: string[][] = [];
    const code = runPublish({ steps: plan(), run: (cmd: string, args: string[]) => (ran.push(args), 0), visible: () => true, lockOnMain: () => null, out: () => undefined, err: () => undefined });
    expect(code).toBe(0);
    expect(ran.at(-1)).toEqual(['run', 'release']);
  });

  it('lockNotOnMain: dirty, differs from origin/main, git failure, clean', () => {
    const git = (answers: Record<string, number>) => (args: string[]) => ({ status: answers[args.join(' ')] ?? 0, stderr: 'boom' });
    const DIRTY = 'diff --quiet HEAD -- package-lock.json';
    const FETCH = 'fetch --quiet origin main';
    const MAIN = 'diff --quiet origin/main -- package-lock.json';
    expect(lockNotOnMain(git({ [DIRTY]: 1 }))).toContain('commit package-lock.json to main');
    expect(lockNotOnMain(git({ [MAIN]: 1 }))).toContain('differs from origin/main');
    expect(lockNotOnMain(git({ [FETCH]: 128 }))).toContain('cannot fetch');
    expect(lockNotOnMain(git({ [DIRTY]: 128 }))).toContain('cannot read');
    const asked: string[] = [];
    expect(lockNotOnMain((a: string[]) => (asked.push(a.join(' ')), { status: 0 }))).toBeNull();
    expect(asked).toEqual([DIRTY, FETCH, MAIN]);
  });

  it('--help / -h and unknown flags never reach the plan (a typo cannot publish)', () => {
    expect(parseArgs(['--help'])).toEqual({ help: true });
    expect(parseArgs(['--release', '-h'])).toEqual({ help: true });
    for (const typo of [['--dryrun'], ['--dry-run', '--relase'], ['release'], ['-n']]) {
      const r = parseArgs(typo);
      expect(r.error).toContain('unknown argument');
      expect(r.release).toBeUndefined();
    }
    expect(parseArgs([])).toEqual({ release: false, dry: false });
    expect(parseArgs(['--release', '--dry-run'])).toEqual({ release: true, dry: true });
  });

  it('the usage is the script header, without comment markers or the @symbol line', () => {
    const usage: string = usageFrom(readFileSync(path.join(REPO, 'scripts', 'publish-gnomon.mjs'), 'utf8'));
    expect(usage).toContain('node scripts/publish-gnomon.mjs [--release] [--dry-run]');
    expect(usage).toContain('--help | -h');
    expect(usage).not.toContain('@symbol');
    expect(usage).not.toMatch(/^\s*\*/m);
  });
});
