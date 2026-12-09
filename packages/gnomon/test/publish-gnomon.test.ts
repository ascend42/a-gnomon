/**
 * #publish-gnomon, #release-publish: the founder's `npm run publish:gnomon` (scripts/publish-gnomon.mjs) publishes in
 * order (gate, platform package, gnomon), then repairs the platform lock and requires it on main.
 * T-2026-12-03-004 (8.2.4 and 8.2.5 both left main's lock holding the platform placeholder): the a-company packages
 * publish STAGED, and a staged version is invisible until it is approved on npmjs.com, so the run stopped at verify
 * (about 30 s of polling) and never reached the lock step, with a message that did not say how to finish. Now a run
 * that published waits for the approval, and if it does not come it exits 3 naming `--finish`, which runs only
 * verify, the lock repair, the lock check and lock-committed.
 * Aegis F2.2 / F2.1: the gate packs each package once into the staging folder and records it (gated.json); a publish
 * step publishes THAT tarball, refused if it changed since, and npm's dist.integrity must equal it afterwards.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as release from '../../../scripts/release.mjs';
import {
  APPROVAL_WAIT_MS,
  EXIT_AWAITING_APPROVAL,
  filePublishedLog,
  FINISH,
  gatedFile,
  lockNotOnMain,
  parseArgs,
  publishPlan,
  runPublish,
  stagingDir,
  usageFrom,
  VISIBLE_WAIT_MS,
  visibleOnNpm,
  // @ts-expect-error -- a plain .mjs script, no declarations
} from '../../../scripts/publish-gnomon.mjs';
import { PKG_ROOT } from './helpers.js';

const REPO = path.resolve(PKG_ROOT, '..', '..');
const rootPkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const version = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version as string;
// Apple silicon only in 8.0 (TD-2026-10-22-310): x64 is neither published nor checked on npm
const MANUAL = ['@a-company/gnomon-darwin-arm64', '@a-company/gnomon'];
type Step = { kind: string; name?: string; args?: string[]; waitMs?: number };
const label = (s: Step): string => `${s.kind}${s.name ? ` ${s.name}` : ''}`;
const DIRS = ['packages/gnomon-darwin-arm64', 'packages/gnomon'];
const GATED = `sha512-${'g'.repeat(86)}==`;
/** The gate's record and the registry, faked: every gated tarball (and npm) answers GATED; nothing touches disk. */
function fake(o: { file?: string; served?: string } = {}) {
  const log = new Set<string>();
  return {
    gated: () => ({ packages: MANUAL.map((name, i) => ({ name, version, file: gatedFile(DIRS[i], name, version), integrity: GATED })) }),
    fileIntegrity: () => o.file ?? GATED,
    registryIntegrity: () => o.served ?? GATED,
    publishedLog: { has: (_s: string, n: string) => log.has(n), add: (_s: string, n: string) => void log.add(n) },
    log,
  };
}

describe('the release library (scripts/release.mjs)', () => {
  it('exports only what the Gnomon scripts use: no paradigm release, preflight or changesets', () => {
    expect(Object.keys(release).sort()).toEqual(['ARCHES', 'PLATFORM_LOCK_KEY', 'REPO', 'manualOnlyPackages', 'npmHasVersion', 'npmIntegrity', 'platformLockProblems', 'readLock']);
    const src = readFileSync(path.join(REPO, 'scripts', 'release.mjs'), 'utf8');
    expect(src).not.toMatch(/import [^\n]*audit-shipped|'changeset'|process\.argv/);
  });

  it('lists the arm64 platform package and gnomon (no x64) as manual-only, in publish order, at the repo version', () => {
    const pkgs = release.manualOnlyPackages();
    expect(pkgs.map((p: { name: string }) => p.name)).toEqual(MANUAL);
    for (const p of pkgs) expect(p.version).toBe(version);
  });

  it('reads this checkout\'s lock', () => {
    expect(release.readLock().packages['']).toBeDefined();
  });

  it('the platform packages are not workspaces (os/cpu would fail npm install on the other arch)', () => {
    expect(rootPkg.workspaces).toContain('!packages/gnomon-darwin-*');
  });
});

describe('#audit-shipped weekly run', () => {
  it('a weekly scheduled run (and workflow_dispatch) audits main\'s lock and the GUI bundle\'s inlined packages', () => {
    const wf = readFileSync(path.join(REPO, '.github', 'workflows', 'audit-shipped-weekly.yml'), 'utf8');
    expect(wf).toMatch(/schedule:\s*\n\s*- cron: '[^']+'/);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --root');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --gui');
    expect(wf.indexOf('--workspace=@a-company/gnomon-gui')).toBeLessThan(wf.indexOf('audit-shipped.mjs --gui'));
  });
});

describe('founder publish order', () => {
  it('gate, then arm64, gnomon, then verify, then the lock repair, its check and lock-committed; no paradigm step', () => {
    const steps: Step[] = publishPlan({ hasVersion: () => false });
    expect(steps.map(label)).toEqual(['gate', ...MANUAL.map((n) => `publish ${n}`), ...MANUAL.map((n) => `verify ${n}`), 'lock', 'lock-check', 'lock-committed']);
    expect(steps.some((s) => s.kind === 'release' || (s.args ?? []).includes('release'))).toBe(false);
  });

  it('a re-run skips what is already on npm but still gates first', () => {
    const steps: Step[] = publishPlan({ hasVersion: (n: string) => n !== '@a-company/gnomon' });
    expect(steps[0].kind).toBe('gate');
    expect(steps.filter((s) => s.kind === 'publish').map((s) => s.name)).toEqual(['@a-company/gnomon']);
  });

  it('exits 2 when the repaired lock is not on main, after the lock repair ran', () => {
    const ran: string[][] = [];
    let msg = '';
    const code = runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => true }),
      run: (_cmd: string, args: string[]) => (ran.push(args), 0),
      visible: () => true,
      lockProblems: () => [],
      lockOnMain: () => 'package-lock.json has uncommitted changes',
      out: () => undefined,
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(2);
    expect(ran.map((a) => a[0])).toEqual(['scripts/gate-gnomon-publish.mjs', 'scripts/refresh-platform-lock.mjs']);
    expect(msg).toContain('uncommitted');
  });

  it('refuses to finish when the lock is still wrong after the repair (the CI check, run here first)', () => {
    let msg = '';
    let asked = false;
    const code = runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => true }),
      run: () => 0,
      visible: () => true,
      lockProblems: () => ['package-lock.json node_modules/@a-company/gnomon-darwin-arm64 is a versionless placeholder'],
      lockOnMain: () => ((asked = true), null),
      out: () => undefined,
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(1);
    expect(asked).toBe(false);
    expect(msg).toContain('versionless placeholder');
  });

  it('a re-run once the lock is on main finishes (idempotent)', () => {
    let msg = '';
    const code = runPublish({ ...fake(), steps: publishPlan({ hasVersion: () => true }), run: () => 0, visible: () => true, lockProblems: () => [], lockOnMain: () => null, out: (s: string) => (msg += s), err: () => undefined });
    expect(code).toBe(0);
    expect(msg).toContain('done');
  });

  it('lockNotOnMain: dirty, differs from origin/main, git failure, clean', () => {
    const git = (answers: Record<string, number>) => (args: string[]) => ({ status: answers[args.join(' ')] ?? 0, stderr: 'boom' });
    const DIRTY = 'diff --quiet HEAD -- package-lock.json';
    const FETCH = 'fetch --quiet origin main';
    const MAIN = 'diff --quiet origin/main -- package-lock.json';
    expect(lockNotOnMain(git({ [DIRTY]: 1 }))).toContain('commit package-lock.json to main');
    expect(lockNotOnMain(git({ [DIRTY]: 1 }))).toContain(FINISH);
    expect(lockNotOnMain(git({ [MAIN]: 1 }))).toContain('differs from origin/main');
    expect(lockNotOnMain(git({ [FETCH]: 128 }))).toContain('cannot fetch');
    expect(lockNotOnMain(git({ [DIRTY]: 128 }))).toContain('cannot read');
    const asked: string[] = [];
    expect(lockNotOnMain((a: string[]) => (asked.push(a.join(' ')), { status: 0 }))).toBeNull();
    expect(asked).toEqual([DIRTY, FETCH, MAIN]);
  });

  it('--help / -h and unknown flags never reach the plan (a typo, or the old --release, cannot publish)', () => {
    expect(parseArgs(['--help'])).toEqual({ help: true });
    expect(parseArgs(['--finish', '-h'])).toEqual({ help: true });
    for (const typo of [['--dryrun'], ['--dry-run', '--finsh'], ['release'], ['-n'], ['--release']]) {
      const r = parseArgs(typo);
      expect(r.error).toContain('unknown argument');
      expect(r.dry).toBeUndefined();
    }
    expect(parseArgs([])).toEqual({ dry: false, finish: false });
    expect(parseArgs(['--finish', '--dry-run'])).toEqual({ dry: true, finish: true });
  });

  it('the usage is the script header, without comment markers or the @symbol line', () => {
    const usage: string = usageFrom(readFileSync(path.join(REPO, 'scripts', 'publish-gnomon.mjs'), 'utf8'));
    expect(usage).toContain('node scripts/publish-gnomon.mjs [--dry-run]');
    expect(usage).toContain('node scripts/publish-gnomon.mjs --finish');
    expect(usage).toContain('--help | -h');
    expect(usage).not.toContain('@symbol');
    expect(usage).not.toContain('--release');
    expect(usage).not.toMatch(/^\s*\*/m);
  });
});

describe('T-2026-12-03-004: a staged publish no longer strands the lock repair', () => {
  it('a run that publishes waits for the approval; a package already on npm only waits out registry lag', () => {
    const steps: Step[] = publishPlan({ hasVersion: (n: string) => n === '@a-company/gnomon' });
    const wait = Object.fromEntries(steps.filter((s) => s.kind === 'verify').map((s) => [s.name, s.waitMs]));
    expect(wait).toEqual({ '@a-company/gnomon-darwin-arm64': APPROVAL_WAIT_MS, '@a-company/gnomon': VISIBLE_WAIT_MS });
    expect(APPROVAL_WAIT_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('the 8.2.5 run: published, still staged after the wait -> exit 3 naming --finish and npmjs.com, lock untouched', () => {
    const ran: string[][] = [];
    let out = '';
    let msg = '';
    const waits: number[] = [];
    const code = runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => false }),
      run: (_cmd: string, args: string[]) => (ran.push(args), 0),
      visible: (_n: string, _v: string, o: { waitMs: number; onWait: () => void }) => (waits.push(o.waitMs), o.onWait(), false),
      lockProblems: () => {
        throw new Error('lock-check ran before the packages were visible');
      },
      lockOnMain: () => {
        throw new Error('lock-committed ran before the packages were visible');
      },
      out: (s: string) => (out += `${s}\n`),
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(EXIT_AWAITING_APPROVAL);
    expect(code).toBe(3);
    expect(waits).toEqual([APPROVAL_WAIT_MS]);
    expect(ran.map((a) => a[0])).toEqual(['scripts/gate-gnomon-publish.mjs', 'publish', 'publish']);
    expect(out).toContain('https://www.npmjs.com/package/@a-company/gnomon-darwin-arm64');
    expect(out).toContain('approve');
    expect(msg).toContain(FINISH);
    expect(msg).toContain('https://www.npmjs.com/package/@a-company/gnomon-darwin-arm64');
  });

  it('the founder approves during the wait: the same run goes on to the lock repair', () => {
    const ran: string[][] = [];
    let polls = 0;
    const code = runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => false }),
      run: (_cmd: string, args: string[]) => (ran.push(args), 0),
      // the real visibleOnNpm, its registry turning visible on the third poll (the approval)
      visible: (n: string, v: string, o: { waitMs: number; onWait: () => void }) => visibleOnNpm(n, v, { ...o, hasVersion: () => ++polls >= 3, sleep: () => undefined }),
      lockProblems: () => [],
      lockOnMain: () => null,
      out: () => undefined,
      err: () => undefined,
    });
    expect(code).toBe(0);
    expect(ran.at(-1)).toEqual(['scripts/refresh-platform-lock.mjs']);
  });

  it('--finish: no gate and no publish, then verify, lock repair, lock check and lock-committed', () => {
    let asked = false;
    const steps: Step[] = publishPlan({
      finish: true,
      hasVersion: () => ((asked = true), true),
    });
    expect(asked).toBe(false);
    expect(steps.map(label)).toEqual([...MANUAL.map((n) => `verify ${n}`), 'lock', 'lock-check', 'lock-committed']);
    for (const s of steps.filter((x) => x.kind === 'verify')) expect(s.waitMs).toBe(VISIBLE_WAIT_MS);
    const ran: string[][] = [];
    const code = runPublish({ ...fake(), steps, run: (_c: string, a: string[]) => (ran.push(a), 0), visible: () => true, lockProblems: () => [], lockOnMain: () => null, out: () => undefined, err: () => undefined });
    expect(code).toBe(0);
    expect(ran).toEqual([['scripts/refresh-platform-lock.mjs']]);
  });

  it('--finish before the approval: exit 3 again, nothing run', () => {
    const ran: string[][] = [];
    const code = runPublish({ ...fake(), steps: publishPlan({ finish: true }), run: (_c: string, a: string[]) => (ran.push(a), 0), visible: () => false, out: () => undefined, err: () => undefined });
    expect(code).toBe(3);
    expect(ran).toEqual([]);
  });

  it('--dry-run runs only the gate and never waits on the registry', () => {
    const ran: string[][] = [];
    const code = runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => false }),
      dry: true,
      run: (_c: string, a: string[]) => (ran.push(a), 0),
      visible: () => {
        throw new Error('waited in a dry run');
      },
      out: () => undefined,
      err: () => undefined,
    });
    expect(code).toBe(0);
    expect(ran).toEqual([['scripts/gate-gnomon-publish.mjs', '--out', stagingDir(REPO, version)]]);
  });

  it('visibleOnNpm: polls until the deadline, says why once, and treats a registry error as not yet', () => {
    let t = 0;
    let told = 0;
    let calls = 0;
    const seen = visibleOnNpm('x', '1.0.0', {
      waitMs: 60_000,
      pollMs: 10_000,
      now: () => t,
      sleep: (ms: number) => (t += ms),
      onWait: () => told++,
      hasVersion: () => {
        calls++;
        throw new Error('ETIMEDOUT');
      },
    });
    expect(seen).toBe(false);
    expect(told).toBe(1);
    expect(calls).toBe(7); // t = 0, 10 s, ..., 60 s
    expect(visibleOnNpm('x', '1.0.0', { hasVersion: () => true, onWait: () => (told = -1) })).toBe(true);
    expect(told).toBe(1);
  });
});

describe('Aegis F2.2, F2.1: publish exactly the tarball the gate checked, and confirm npm serves it', () => {
  const plan = (): Step[] => publishPlan({ hasVersion: () => false });
  const quiet = { visible: () => true, lockProblems: () => [], lockOnMain: () => null, out: () => undefined };

  it('the gate packs into the staging folder; each publish is `npm publish <gated .tgz>`, never a second pack', () => {
    const staging = stagingDir(REPO, version);
    expect(staging).toBe(path.join(REPO, '.cache', 'gnomon-release', version));
    const steps = plan() as Array<Step & { file?: string; staging?: string; cmd?: string }>;
    expect(steps[0].args).toEqual(['scripts/gate-gnomon-publish.mjs', '--out', staging]);
    const pubs = steps.filter((s) => s.kind === 'publish');
    expect(pubs.map((s) => s.args)).toEqual([
      ['publish', path.join(staging, 'tarballs', 'gnomon-darwin-arm64', `a-company-gnomon-darwin-arm64-${version}.tgz`), '--access', 'public'],
      ['publish', path.join(staging, 'tarballs', 'gnomon', `a-company-gnomon-${version}.tgz`), '--access', 'public'],
    ]);
    expect(steps.some((s) => (s.args ?? []).some((a) => a.startsWith('--workspace')))).toBe(false);
    expect(pubs.every((s) => s.cmd === 'npm' && s.staging === staging)).toBe(true);
  });

  it('a tarball that changed after the gate (or no gated.json) is refused before anything is published', () => {
    for (const f of [fake({ file: `sha512-${'x'.repeat(86)}==` }), { ...fake(), gated: () => { throw new Error('ENOENT'); } }]) {
      const ran: string[][] = [];
      let msg = '';
      const code = runPublish({ ...f, ...quiet, steps: plan(), run: (_c: string, a: string[]) => (ran.push(a), 0), err: (s: string) => (msg += s) });
      expect(code).toBe(1);
      expect(ran.map((a) => a[0])).toEqual(['scripts/gate-gnomon-publish.mjs']);
      expect(msg).toMatch(/publish @a-company\/gnomon-darwin-arm64 refused, nothing after it ran: (.*but the gate checked|no gated\.json)/);
    }
  });

  it('after the publish, npm\'s dist.integrity must be the gated tarball\'s; a mismatch stops before the lock', () => {
    const ran: string[][] = [];
    let msg = '';
    const f = fake({ served: `sha512-${'n'.repeat(86)}==` });
    const code = runPublish({ ...f, ...quiet, steps: plan(), run: (_c: string, a: string[]) => (ran.push(a), 0), err: (s: string) => (msg += s) });
    expect(code).toBe(1);
    expect(msg).toContain('npm does not serve what the gate checked');
    expect(ran.map((a) => a[0])).toEqual(['scripts/gate-gnomon-publish.mjs', 'publish', 'publish']);
    expect([...f.log]).toEqual(MANUAL);
  });

  it('a package this run skipped is not compared; --finish compares what the earlier run recorded as published', () => {
    const asked: string[] = [];
    const f = { ...fake(), registryIntegrity: (n: string) => (asked.push(n), GATED) };
    expect(runPublish({ ...f, ...quiet, steps: publishPlan({ hasVersion: (n: string) => n !== '@a-company/gnomon' }), run: () => 0, err: () => undefined })).toBe(0);
    expect(asked).toEqual(['@a-company/gnomon']);
    // --finish: the earlier run published the platform package only
    const g = fake({ served: `sha512-${'n'.repeat(86)}==` });
    g.log.add('@a-company/gnomon-darwin-arm64');
    let msg = '';
    expect(runPublish({ ...g, ...quiet, steps: publishPlan({ finish: true }), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(msg).toContain('@a-company/gnomon-darwin-arm64');
  });

  it('filePublishedLog keeps the published names beside gated.json', () => {
    const d = mkdtempSync(path.join(os.tmpdir(), 'publish-log-'));
    try {
      expect(filePublishedLog.has(d, '@a-company/gnomon')).toBe(false);
      filePublishedLog.add(d, '@a-company/gnomon');
      filePublishedLog.add(d, '@a-company/gnomon');
      expect(filePublishedLog.read(d)).toEqual(['@a-company/gnomon']);
      expect(filePublishedLog.has(d, '@a-company/gnomon')).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('Aegis F2.7: the usage says a direct npm publish bypasses the gate', () => {
    const usage: string = usageFrom(readFileSync(path.join(REPO, 'scripts', 'publish-gnomon.mjs'), 'utf8'));
    expect(usage).toMatch(/A direct `npm publish` \(in packages\/gnomon, or with\s+--workspace=@a-company\/gnomon\) bypasses this flow/);
  });
});
