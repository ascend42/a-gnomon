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
 * Aegis re-review N1: the gate runs in-process and hands back the record and the bytes; a publish writes those bytes
 * to a fresh private 0700 folder (file 0400), runs `npm publish <it> --json`, and npm's reported integrity must match.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as release from '../../../scripts/release.mjs';
// @ts-expect-error -- a plain .mjs script, no declarations
import { sri512 } from '../../../scripts/fetch-paradigm.mjs';
import {
  APPROVAL_WAIT_MS,
  EXIT_AWAITING_APPROVAL,
  filePublishedLog,
  FINISH,
  gatedFile,
  lockNotOnMain,
  npmPublishedIntegrity,
  parseArgs,
  PUBLISH_FLAGS,
  publishPlan,
  runPublish,
  stagePublishCopy,
  stagingDir,
  tarballName,
  usageFrom,
  VISIBLE_WAIT_MS,
  visibleOnNpm,
  // @ts-expect-error -- a plain .mjs script, no declarations
} from '../../../scripts/publish-gnomon.mjs';
import { PKG_ROOT } from './helpers.js';
import { realpathSync as fsReal } from 'node:fs';

const REPO = path.resolve(PKG_ROOT, '..', '..');
const rootPkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const version = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version as string;
// Apple silicon only in 8.0 (TD-2026-10-22-310): x64 is neither published nor checked on npm
const MANUAL = ['@a-company/gnomon-darwin-arm64', '@a-company/gnomon'];
type Step = { kind: string; name?: string; args?: string[]; waitMs?: number };
const label = (s: Step): string => `${s.kind}${s.name ? ` ${s.name}` : ''}`;
const DIRS = ['packages/gnomon-darwin-arm64', 'packages/gnomon'];
/** The bytes the faked gate read for each package, and their sri512 (what it records). */
const BYTES: Record<string, Buffer> = Object.fromEntries(MANUAL.map((n) => [n, Buffer.from(`the gated tarball of ${n}`)]));
const SRI: Record<string, string> = Object.fromEntries(MANUAL.map((n) => [n, sri512(BYTES[n]) as string]));
const OTHER = `sha512-${'n'.repeat(86)}==`;
type Fake = ReturnType<typeof fake>;
/**
 * The gate, npm and the registry, faked: the gate hands back a record and the bytes it read; npm "publishes" by
 * reading the private copy it is given and reports that copy's integrity (or `reported`); the registry serves the
 * gated integrity (or `served`). `pubs` lists each npm call's args, with the copy's bytes, mode and folder mode.
 */
function fake(o: { bytes?: Record<string, Buffer>; served?: string; reported?: string; refused?: string[] } = {}) {
  const log = new Set<string>();
  const pubs: Array<{ args: string[]; bytes: Buffer; mode: number; dirMode: number }> = [];
  const gates: string[] = [];
  const record = { packages: MANUAL.map((name, i) => ({ name, version, file: gatedFile(DIRS[i], name, version), integrity: SRI[name] })) };
  return {
    gate: async (staging: string) => (gates.push(staging), { problems: o.refused ?? [], gated: record, bytes: o.bytes ?? BYTES }),
    gated: () => record,
    npm: async (args: string[]) => {
      const file = args[1];
      const bytes = readFileSync(file);
      pubs.push({ args, bytes, mode: statSync(file).mode & 0o777, dirMode: statSync(path.dirname(file)).mode & 0o777 });
      const name = MANUAL.find((n) => path.basename(file) === tarballName(n, version))!;
      return { status: 0, stdout: `${JSON.stringify({ [name]: { id: `${name}@${version}`, name, version, integrity: o.reported ?? sri512(bytes) } }, null, 2)}\n` };
    },
    registryIntegrity: (n: string) => o.served ?? SRI[n],
    publishedLog: { has: (_s: string, n: string) => log.has(n), add: (_s: string, n: string) => void log.add(n) },
    log,
    pubs,
    gates,
  };
}
const pubNames = (f: Fake): string[] => f.pubs.map((p) => MANUAL.find((n) => path.basename(p.args[1]) === tarballName(n, version))!);

describe('the release library (scripts/release.mjs)', () => {
  it('exports only what the Gnomon scripts use: no paradigm release, preflight or changesets', async () => {
    expect(Object.keys(release).sort()).toEqual(['ARCHES', 'PLATFORM_LOCK_KEY', 'REPO', 'manualOnlyPackages', 'npmHasVersion', 'npmIntegrity', 'platformLockProblems', 'readLock']);
    const src = readFileSync(path.join(REPO, 'scripts', 'release.mjs'), 'utf8');
    expect(src).not.toMatch(/import [^\n]*audit-shipped|'changeset'|process\.argv/);
  });

  it('lists the arm64 platform package and gnomon (no x64) as manual-only, in publish order, at the repo version', async () => {
    const pkgs = release.manualOnlyPackages();
    expect(pkgs.map((p: { name: string }) => p.name)).toEqual(MANUAL);
    for (const p of pkgs) expect(p.version).toBe(version);
  });

  it('reads this checkout\'s lock', async () => {
    expect(release.readLock().packages['']).toBeDefined();
  });

  it('the platform packages are not workspaces (os/cpu would fail npm install on the other arch)', async () => {
    expect(rootPkg.workspaces).toContain('!packages/gnomon-darwin-*');
  });
});

describe('#audit-shipped manual run', () => {
  it('runs by hand only (no schedule; founder 2026-12-09) and audits main\'s lock and the GUI bundle\'s inlined packages', async () => {
    const wf = readFileSync(path.join(REPO, '.github', 'workflows', 'audit-shipped.yml'), 'utf8');
    expect(wf).not.toMatch(/^\s*schedule:/m);
    expect(wf).not.toMatch(/cron:/);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --root');
    expect(wf).toContain('run: node scripts/audit-shipped.mjs --gui');
    expect(wf.indexOf('--workspace=@a-company/gnomon-gui')).toBeLessThan(wf.indexOf('audit-shipped.mjs --gui'));
  });
});

describe('founder publish order', () => {
  it('gate, then arm64, gnomon, then verify, then the lock repair, its check and lock-committed; no paradigm step', async () => {
    const steps: Step[] = publishPlan({ hasVersion: () => false });
    expect(steps.map(label)).toEqual(['gate', ...MANUAL.map((n) => `publish ${n}`), ...MANUAL.map((n) => `verify ${n}`), 'lock', 'lock-check', 'lock-committed']);
    expect(steps.some((s) => s.kind === 'release' || (s.args ?? []).includes('release'))).toBe(false);
  });

  it('a re-run skips what is already on npm but still gates first', async () => {
    const steps: Step[] = publishPlan({ hasVersion: (n: string) => n !== '@a-company/gnomon' });
    expect(steps[0].kind).toBe('gate');
    expect(steps.filter((s) => s.kind === 'publish').map((s) => s.name)).toEqual(['@a-company/gnomon']);
  });

  it('exits 2 when the repaired lock is not on main, after the lock repair ran', async () => {
    const ran: string[][] = [];
    let msg = '';
    const f = fake();
    const code = await runPublish({
      ...f,
      steps: publishPlan({ hasVersion: () => true }),
      run: (_cmd: string, args: string[]) => (ran.push(args), 0),
      visible: () => true,
      lockProblems: () => [],
      lockOnMain: () => 'package-lock.json has uncommitted changes',
      out: () => undefined,
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(2);
    expect(f.gates).toEqual([stagingDir(REPO, version)]);
    expect(ran.map((a) => a[0])).toEqual(['scripts/refresh-platform-lock.mjs']);
    expect(msg).toContain('uncommitted');
  });

  it('refuses to finish when the lock is still wrong after the repair (the CI check, run here first)', async () => {
    let msg = '';
    let asked = false;
    const code = await runPublish({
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

  it('a re-run once the lock is on main finishes (idempotent)', async () => {
    let msg = '';
    const code = await runPublish({ ...fake(), steps: publishPlan({ hasVersion: () => true }), run: () => 0, visible: () => true, lockProblems: () => [], lockOnMain: () => null, out: (s: string) => (msg += s), err: () => undefined });
    expect(code).toBe(0);
    expect(msg).toContain('done');
  });

  it('lockNotOnMain: dirty, differs from origin/main, git failure, clean', async () => {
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

  it('--help / -h and unknown flags never reach the plan (a typo, or the old --release, cannot publish)', async () => {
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

  it('the usage is the script header, without comment markers or the @symbol line', async () => {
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
  it('a run that publishes waits for the approval; a package already on npm only waits out registry lag', async () => {
    const steps: Step[] = publishPlan({ hasVersion: (n: string) => n === '@a-company/gnomon' });
    const wait = Object.fromEntries(steps.filter((s) => s.kind === 'verify').map((s) => [s.name, s.waitMs]));
    expect(wait).toEqual({ '@a-company/gnomon-darwin-arm64': APPROVAL_WAIT_MS, '@a-company/gnomon': VISIBLE_WAIT_MS });
    expect(APPROVAL_WAIT_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('the 8.2.5 run: published, still staged after the wait -> exit 3 naming --finish and npmjs.com, lock untouched', async () => {
    const ran: string[][] = [];
    let out = '';
    let msg = '';
    const waits: number[] = [];
    const f = fake();
    const code = await runPublish({
      ...f,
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
    expect(f.gates.length).toBe(1);
    expect(pubNames(f)).toEqual(MANUAL);
    expect(ran).toEqual([]);
    expect(out).toContain('https://www.npmjs.com/package/@a-company/gnomon-darwin-arm64');
    expect(out).toContain('approve');
    // 8.2.6: both packages are named while the run waits on the first (each needs its own approval)
    expect(out).toContain('This release published 2 packages and each needs its own approval, this one first: also approve https://www.npmjs.com/package/@a-company/gnomon');
    expect(msg).toContain(FINISH);
    expect(msg).toContain('https://www.npmjs.com/package/@a-company/gnomon-darwin-arm64');
    expect(msg).toContain('(and https://www.npmjs.com/package/@a-company/gnomon: each package needs its own approval)');
  });

  it('--finish names the other staged package too, from published.json (Aegis T-2026-12-08-004 finding 4)', async () => {
    let out = '';
    let msg = '';
    const code = await runPublish({
      ...fake(),
      steps: publishPlan({ hasVersion: () => false, finish: true }),
      publishedLog: { add: () => undefined, has: () => true },
      visible: (_n: string, _v: string, o: { waitMs: number; onWait: () => void }) => (o.onWait(), false),
      out: (s: string) => (out += `${s}\n`),
      err: (s: string) => (msg += s),
    });
    expect(code).toBe(EXIT_AWAITING_APPROVAL);
    expect(out).toContain('This release published 2 packages and each needs its own approval, this one first: also approve https://www.npmjs.com/package/@a-company/gnomon');
    expect(msg).toContain('(and https://www.npmjs.com/package/@a-company/gnomon: each package needs its own approval)');
  });

  it('the founder approves during the wait: the same run goes on to the lock repair', async () => {
    const ran: string[][] = [];
    let polls = 0;
    const code = await runPublish({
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

  it('--finish: no gate and no publish, then verify, lock repair, lock check and lock-committed', async () => {
    let asked = false;
    const steps: Step[] = publishPlan({
      finish: true,
      hasVersion: () => ((asked = true), true),
    });
    expect(asked).toBe(false);
    expect(steps.map(label)).toEqual([...MANUAL.map((n) => `verify ${n}`), 'lock', 'lock-check', 'lock-committed']);
    for (const s of steps.filter((x) => x.kind === 'verify')) expect(s.waitMs).toBe(VISIBLE_WAIT_MS);
    const ran: string[][] = [];
    const code = await runPublish({ ...fake(), steps, run: (_c: string, a: string[]) => (ran.push(a), 0), visible: () => true, lockProblems: () => [], lockOnMain: () => null, out: () => undefined, err: () => undefined });
    expect(code).toBe(0);
    expect(ran).toEqual([['scripts/refresh-platform-lock.mjs']]);
  });

  it('--finish before the approval: exit 3 again, nothing run', async () => {
    const ran: string[][] = [];
    const code = await runPublish({ ...fake(), steps: publishPlan({ finish: true }), run: (_c: string, a: string[]) => (ran.push(a), 0), visible: () => false, out: () => undefined, err: () => undefined });
    expect(code).toBe(3);
    expect(ran).toEqual([]);
  });

  it('--dry-run runs only the gate and never waits on the registry', async () => {
    const ran: string[][] = [];
    const f = fake();
    const code = await runPublish({
      ...f,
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
    expect(f.gates).toEqual([stagingDir(REPO, version)]);
    expect(f.pubs).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('visibleOnNpm: polls until the deadline, says why once, and treats a registry error as not yet', async () => {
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

  it('the gate packs into the staging folder; each publish is `npm publish <gated .tgz>`, never a second pack', async () => {
    const staging = stagingDir(REPO, version);
    expect(staging).toBe(path.join(REPO, '.cache', 'gnomon-release', version));
    const steps = plan() as Array<Step & { file?: string; staging?: string; cmd?: string }>;
    expect(steps[0]).toEqual({ kind: 'gate', staging });
    const pubs = steps.filter((s) => s.kind === 'publish');
    expect(pubs.map((s) => s.file)).toEqual([`tarballs/gnomon-darwin-arm64/a-company-gnomon-darwin-arm64-${version}.tgz`, `tarballs/gnomon/a-company-gnomon-${version}.tgz`]);
    expect(pubs.every((s) => s.staging === staging && s.args === undefined)).toBe(true);
    // N1: each publish is `npm publish <a private copy of the gated bytes> --access public --json`, never a second pack
    const f = fake();
    expect(await runPublish({ ...f, ...quiet, steps: plan(), run: () => 0, err: () => undefined })).toBe(0);
    expect(PUBLISH_FLAGS).toEqual(['--access', 'public', '--json']);
    for (const [i, p] of f.pubs.entries()) {
      expect(p.args.slice(2)).toEqual([...PUBLISH_FLAGS]);
      expect(p.args[0]).toBe('publish');
      expect(p.bytes.equals(BYTES[MANUAL[i]])).toBe(true);
      expect(p.args[1].startsWith(staging)).toBe(false);
      expect(p.args[1].startsWith(fsReal(os.tmpdir()))).toBe(true);
      expect(p.mode).toBe(0o400);
      expect(p.dirMode).toBe(0o700);
    }
    // a fresh folder per publish, removed afterwards
    expect(new Set(f.pubs.map((p) => path.dirname(p.args[1]))).size).toBe(2);
    for (const p of f.pubs) expect(() => statSync(p.args[1])).toThrow();
  });

  it('bytes that do not match the gated record, a refused gate, or no gate in this process: nothing is published', async () => {
    const changed = fake({ bytes: { ...BYTES, '@a-company/gnomon-darwin-arm64': Buffer.from('swapped') } });
    let msg = '';
    expect(await runPublish({ ...changed, ...quiet, steps: plan(), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(changed.pubs).toEqual([]);
    expect(msg).toMatch(/publish @a-company\/gnomon-darwin-arm64 refused, nothing after it ran: the bytes held are sha512-.*but the gate checked/);
    const refused = fake({ refused: ['@a-company/gnomon: dist is a dev build, not a release'] });
    msg = '';
    expect(await runPublish({ ...refused, ...quiet, steps: plan(), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(refused.pubs).toEqual([]);
    expect(msg).toContain('gate refused, nothing published');
    expect(msg).toContain('dist is a dev build');
    // publish steps without this process's gate (an on-disk gated.json is not enough to publish from)
    const nogate = fake();
    msg = '';
    expect(await runPublish({ ...nogate, ...quiet, steps: plan().filter((s) => s.kind !== 'gate'), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(nogate.pubs).toEqual([]);
    expect(msg).toContain('no gated bytes for @a-company/gnomon-darwin-arm64 in memory');
  });

  it('N1: a full run uses the record it gated in memory, never the on-disk gated.json', async () => {
    const f = { ...fake(), gated: () => { throw new Error('read the on-disk gated.json during a full run'); } };
    expect(await runPublish({ ...f, ...quiet, steps: plan(), run: () => 0, err: () => undefined })).toBe(0);
    expect(f.pubs.length).toBe(2);
  });

  it('N1: npm reporting an integrity other than the gated one stops the run loudly, before the next publish', async () => {
    const f = fake({ reported: OTHER });
    let msg = '';
    expect(await runPublish({ ...f, ...quiet, steps: plan(), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(pubNames(f)).toEqual(['@a-company/gnomon-darwin-arm64']);
    expect(msg).toContain(`REFUSED: npm published @a-company/gnomon-darwin-arm64@${version} but reports integrity ${OTHER}`);
    expect(msg).toContain('Do NOT approve');
    // it was published, so --finish compares it too
    expect([...f.log]).toEqual(['@a-company/gnomon-darwin-arm64']);
    // npm printing no JSON is refused the same way
    const g = { ...fake(), npm: async () => ({ status: 0, stdout: '+ @a-company/gnomon-darwin-arm64@x\n' }) };
    msg = '';
    expect(await runPublish({ ...g, ...quiet, steps: plan(), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(msg).toContain('no usable integrity (npm printed no JSON result)');
  });

  it('npmPublishedIntegrity reads npm 12\'s --json shape, after any prompt text', () => {
    const name = '@a-company/gnomon';
    const doc = (o: Record<string, unknown> = {}) => JSON.stringify({ [name]: { id: `${name}@${version}`, name, version, integrity: SRI[name], files: [{ path: 'x' }], ...o } }, null, 2);
    expect(npmPublishedIntegrity(doc(), name, version)).toEqual({ integrity: SRI[name] });
    expect(npmPublishedIntegrity(`Enter OTP: 123456\n${doc()}\n`, name, version)).toEqual({ integrity: SRI[name] });
    expect(npmPublishedIntegrity(doc({ version: '0.0.1' }), name, version).why).toMatch(/reports @a-company\/gnomon@0\.0\.1/);
    expect(npmPublishedIntegrity(doc({ integrity: 'sha1-x' }), name, version).why).toMatch(/no sha512 integrity/);
    expect(npmPublishedIntegrity(doc(), '@a-company/gnomon-darwin-arm64', version).why).toMatch(/no result for/);
    expect(npmPublishedIntegrity('', name, version).why).toBe('npm printed no JSON result');
  });

  it('stagePublishCopy: a fresh 0700 folder under the temp dir, the file 0400 and exclusive, bare names only', () => {
    const c = stagePublishCopy(Buffer.from('abc'), 'a.tgz');
    try {
      expect(statSync(c.dir).mode & 0o777).toBe(0o700);
      expect(statSync(c.file).mode & 0o777).toBe(0o400);
      expect(readFileSync(c.file, 'utf8')).toBe('abc');
      expect(c.dir.startsWith(fsReal(os.tmpdir()))).toBe(true);
    } finally {
      c.cleanup();
    }
    expect(() => statSync(c.dir)).toThrow();
    expect(() => stagePublishCopy(Buffer.from('x'), '../a.tgz')).toThrow(/not a bare file name/);
  });

  it('after the publish, npm\'s dist.integrity must be the gated tarball\'s; a mismatch stops before the lock', async () => {
    const ran: string[][] = [];
    let msg = '';
    const f = fake({ served: OTHER });
    const code = await runPublish({ ...f, ...quiet, steps: plan(), run: (_c: string, a: string[]) => (ran.push(a), 0), err: (s: string) => (msg += s) });
    expect(code).toBe(1);
    expect(msg).toContain('npm does not serve what the gate checked');
    expect(pubNames(f)).toEqual(MANUAL);
    expect(ran).toEqual([]);
    expect([...f.log]).toEqual(MANUAL);
  });

  it('a package this run skipped is not compared; --finish compares what the earlier run recorded as published', async () => {
    const asked: string[] = [];
    const f = { ...fake(), registryIntegrity: (n: string) => (asked.push(n), SRI[n]) };
    expect(await runPublish({ ...f, ...quiet, steps: publishPlan({ hasVersion: (n: string) => n !== '@a-company/gnomon' }), run: () => 0, err: () => undefined })).toBe(0);
    expect(asked).toEqual(['@a-company/gnomon']);
    // --finish: the earlier run published the platform package only
    const g = fake({ served: OTHER });
    g.log.add('@a-company/gnomon-darwin-arm64');
    let msg = '';
    expect(await runPublish({ ...g, ...quiet, steps: publishPlan({ finish: true }), run: () => 0, err: (s: string) => (msg += s) })).toBe(1);
    expect(msg).toContain('@a-company/gnomon-darwin-arm64');
  });

  it('filePublishedLog keeps the published names beside gated.json', async () => {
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

  it('Aegis F2.7: the usage says a direct npm publish bypasses the gate', async () => {
    const usage: string = usageFrom(readFileSync(path.join(REPO, 'scripts', 'publish-gnomon.mjs'), 'utf8'));
    expect(usage).toMatch(/A direct `npm publish` \(in packages\/gnomon, or with\s+--workspace=@a-company\/gnomon\) bypasses this flow/);
  });
});
