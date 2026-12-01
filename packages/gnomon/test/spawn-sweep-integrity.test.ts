/**
 * Aegis 824 H6, L5, M5 and Q1 (#net-guard): the sweep helper's integrity check, the SEA-only execPath fallback, the
 * kill inside the helper, and the orphan conditions. Pure: fake sources and temp files (no process is signalled).
 * POSIX file modes and uids, so darwin and linux.
 */
// @gnomon-platform: darwin, linux
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { makeSpawnMarker, sweepSpawn } from '../src/kernel/supervisor/net-guard.js';
import {
  attributeSweep,
  defaultHelperDirs,
  ORPHAN_KILLS_ENABLED,
  ORPHAN_MAX,
  parseKillAnswers,
  prebuiltProcSource,
  prebuiltSweepHelper,
  SWEEP_IDENTIFIER,
  SWEEP_REQUIREMENT,
  SWEEP_TEAM,
  sweepHelperName,
  verifySweepHelper,
  type KillTarget,
  type ProcRow,
  type ProcSource,
  type SpawnRecord,
} from '../src/platform/darwin/spawn-sweep.js';
import { sweepRequirement, SWEEP_IDENTIFIER as RELEASE_SWEEP_IDENTIFIER, TEAM } from '../scripts/release-darwin.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-sw-')));
  fs.chmodSync(d, 0o755);
  dirs.push(d);
  return d;
};
const sha = (f: string): string => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const uid = process.getuid!();

function helper(): { dir: string; bin: string } {
  const dir = tmp();
  const bin = path.join(dir, 'gnomon-sweep-x');
  fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
  fs.chmodSync(bin, 0o755);
  return { dir, bin };
}

describe('#net-guard helper integrity (Aegis 824 H6)', () => {
  it('dev: runs only a uid-owned, not group/other-writable helper whose sha256 is the baked one, outside every session root', () => {
    const { dir, bin } = helper();
    const t = { roots: () => [] as string[], release: false, sha256: sha(bin), uid };
    expect(verifySweepHelper(bin, t)).toEqual({ ok: true, real: bin });
    expect(verifySweepHelper(bin, { ...t, sha256: null })).toEqual({ ok: false, why: 'no helper hash baked into this build' });
    expect(verifySweepHelper(bin, { ...t, sha256: '0'.repeat(64) })).toEqual({ ok: false, why: 'helper hash differs from the build' });
    expect(verifySweepHelper(bin, { ...t, roots: () => [dir] })).toEqual({ ok: false, why: 'helper inside a session root' });
    expect(verifySweepHelper(bin, { ...t, roots: () => [path.dirname(dir)] })).toEqual({ ok: false, why: 'helper inside a session root' });
    expect(verifySweepHelper(bin, { ...t, roots: () => [path.join(dir, 'other')] })).toMatchObject({ ok: true });
    expect(verifySweepHelper(bin, { ...t, roots: () => { throw new Error('x'); } })).toEqual({ ok: false, why: 'session roots unknown' });
    expect(verifySweepHelper(bin, { ...t, uid: uid + 1 })).toEqual({ ok: false, why: 'helper not owned by this user' });
    fs.chmodSync(bin, 0o775);
    expect(verifySweepHelper(bin, t)).toEqual({ ok: false, why: 'helper group or other writable' });
    fs.chmodSync(bin, 0o757);
    expect(verifySweepHelper(bin, t)).toEqual({ ok: false, why: 'helper group or other writable' });
    fs.chmodSync(bin, 0o755);
    fs.chmodSync(dir, 0o777);
    expect(verifySweepHelper(bin, t)).toEqual({ ok: false, why: 'helper directory writable by others' });
    fs.chmodSync(dir, 0o755);
  });

  it('a symlink is judged by its realpath: a link from outside to a helper inside a session root is refused', () => {
    const { dir, bin } = helper();
    const out = tmp();
    const link = path.join(out, 'gnomon-sweep-link');
    fs.symlinkSync(bin, link);
    expect(verifySweepHelper(link, { roots: () => [dir], release: false, sha256: sha(bin), uid })).toEqual({ ok: false, why: 'helper inside a session root' });
  });

  it('release: the code signature must meet the team requirement (the hash is not consulted)', () => {
    const { bin } = helper();
    const asked: string[] = [];
    const t = { roots: () => [], release: true, sha256: null, uid };
    expect(verifySweepHelper(bin, { ...t, codesign: (_b, req) => (asked.push(req), true) })).toMatchObject({ ok: true });
    expect(asked).toEqual([SWEEP_REQUIREMENT]);
    expect(verifySweepHelper(bin, { ...t, codesign: () => false })).toEqual({ ok: false, why: 'helper signature does not meet the requirement' });
    expect(SWEEP_TEAM).toBe(TEAM);
    expect(sweepRequirement()).toBe(SWEEP_REQUIREMENT);
    expect(RELEASE_SWEEP_IDENTIFIER).toBe(SWEEP_IDENTIFIER);
    expect(SWEEP_REQUIREMENT).toContain(`certificate leaf[subject.OU] = "${TEAM}"`);
    expect(SWEEP_REQUIREMENT).toContain(`identifier "${SWEEP_IDENTIFIER}"`);
    expect(fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'release-darwin.mjs'), 'utf8')).toContain(`identifier: '${SWEEP_IDENTIFIER}'`);
  });

  it('the production source refuses to run without session roots, and with a tampered helper', async () => {
    const d = tmp();
    fs.mkdirSync(path.join(d, 'native'));
    const bin = path.join(d, 'native', sweepHelperName());
    fs.writeFileSync(bin, '#!/bin/sh\necho 1 1 1 1 1 0\n', { mode: 0o755 });
    fs.chmodSync(bin, 0o755);
    await expect(prebuiltProcSource({ dirs: [d] })!('/m', '/c')).rejects.toThrow(/session roots unknown/);
    await expect(prebuiltProcSource({ dirs: [d], roots: () => [], trust: { release: false, sha256: '0'.repeat(64) } })!('/m', '/c')).rejects.toThrow(/hash differs/);
    await expect(prebuiltProcSource({ dirs: [d], roots: () => [d], trust: { release: false, sha256: sha(bin) } })!.kill!('/m', '/c', [{ pid: 9, startUs: 1 }])).rejects.toThrow(/inside a session root/);
  });
});

describe('#net-guard helper dirs (Aegis 824 L5)', () => {
  it('Addendum 2: the kernel only finds a prebuilt binary of the attributed source, executable (POSIX mode bits)', () => {
    const d = tmp();
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.mkdirSync(path.join(d, 'native'));
    fs.writeFileSync(path.join(d, 'native', 'gnomon-sweep-0000000000000000'), '', { mode: 0o755 }); // other source: never found
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.writeFileSync(path.join(d, 'native', sweepHelperName()), '', { mode: 0o644 }); // not executable
    expect(prebuiltSweepHelper([d])).toBeNull();
    fs.chmodSync(path.join(d, 'native', sweepHelperName()), 0o755);
    expect(prebuiltSweepHelper([d])).toBe(path.join(d, 'native', sweepHelperName()));
  });
  it('the execPath/dist fallback applies only in a SEA', () => {
    const url = pathToFileURL('/opt/g/dist/cli/kernel.js').href;
    expect(defaultHelperDirs(false, url, '/usr/local/bin/node')).toEqual(['/opt/g/dist/cli', '/opt/g/dist']);
    expect(defaultHelperDirs(true, url, '/A/Gnomon.app/Contents/Resources/kernel/gnomon.kernel')).toEqual(['/A/Gnomon.app/Contents/Resources/kernel/dist']);
    expect(defaultHelperDirs(false, '', '/usr/local/bin/node')).toEqual([]);
  });
});

describe('#net-guard kill inside the helper and the orphan conditions (Aegis 824 M5, Q1)', () => {
  const rec = (): SpawnRecord => {
    const m = makeSpawnMarker(tmp());
    return { claudePid: 5000, pgid: 5000, startedAtMs: 1_000_000, markerPath: m.markerPath, controlPath: m.controlPath };
  };
  const row = (pid: number, ppid: number, pgid: number, startS: number, marker = 1, control = 0): ProcRow => ({ pid, ppid, pgid, startUs: startS * 1_000_000, marker, control });
  /** a fake helper: lists `rows` once, then nothing; its kill op answers `killed` for every target unless `refuse` names it */
  const fake = (rows: ProcRow[], refuse: Set<number> = new Set()): { src: ProcSource; asked: KillTarget[][] } => {
    let round = 0;
    const asked: KillTarget[][] = [];
    const src = (async () => (round++ === 0 ? rows : [])) as ProcSource;
    src.kill = async (_m, _c, targets) => {
      asked.push([...targets]);
      return targets.map((t) => (refuse.has(t.pid) ? { ...t, killed: false, why: 'start' } : { ...t, killed: true }));
    };
    return { src, asked };
  };

  it('orphan kills are ON (the supervisor writes a row per kill); turned off, an orphan is never asked for', async () => {
    expect(ORPHAN_KILLS_ENABLED).toBe(true);
    const { src, asked } = fake([row(5000, 1, 5000, 1000), row(7777, 1, 7777, 1002)]);
    const plain: number[] = [];
    const out = await sweepSpawn(rec(), { source: src, kill: (p) => plain.push(p), sleep: async () => undefined, orphanKills: false });
    expect(out).toMatchObject({ ok: false, unattributed: 1, kills: [{ pid: 5000, kind: 'attributed' }] });
    expect(asked).toEqual([[{ pid: 5000, startUs: 1000 * 1_000_000, kind: 'attributed' }]]);
    expect(plain).toEqual([]); // the helper's kill op is used, never a plain pid kill
  });

  it('a target the helper refuses (its start time moved) is not reported killed', async () => {
    const { src } = fake([row(5000, 1, 5000, 1000), row(5001, 5000, 5000, 1001)], new Set([5001]));
    const out = await sweepSpawn(rec(), { source: src, sleep: async () => undefined });
    expect(out).toEqual({ ok: true, killed: [5000], kills: [{ pid: 5000, startUs: 1000 * 1_000_000, kind: 'attributed' }] });
  });

  it('with orphan kills on: start-bounded orphans are killed through the helper, one record each', async () => {
    const { src, asked } = fake([row(5000, 1, 5000, 1000), row(7777, 1, 7777, 1002)]);
    const out = await sweepSpawn(rec(), { source: src, orphanKills: true, sleep: async () => undefined });
    expect(out).toMatchObject({ ok: true, killed: [5000, 7777] });
    expect(out.kills).toEqual([{ pid: 5000, startUs: 1000e6, kind: 'attributed' }, { pid: 7777, startUs: 1002e6, kind: 'orphan' }]);
    expect(asked[0]!.map((t) => t.pid)).toEqual([5000, 7777]);
  });

  it('an orphan that started before the spawn is never a target: the sweep fails with nothing of it killed', async () => {
    const spawn = rec();
    const rows = [row(5000, 1, 5000, 1000), row(7777, 1, 7777, 900)];
    expect(attributeSweep(spawn, rows, 99, 2000e6).orphans).toEqual([]);
    const { src, asked } = fake(rows);
    const out = await sweepSpawn(spawn, { source: src, orphanKills: true, sleep: async () => undefined });
    expect(out).toMatchObject({ ok: false, unattributed: 1 });
    expect(asked.flat().map((t) => t.pid)).toEqual([5000]);
  });

  it('an orphan is never killed by a plain pid kill (a source with no kill op)', async () => {
    let round = 0;
    const src = (async () => (round++ === 0 ? [row(5000, 1, 5000, 1000), row(7777, 1, 7777, 1002)] : [])) as ProcSource;
    const plain: number[] = [];
    const out = await sweepSpawn(rec(), { source: src, kill: (p) => plain.push(p), orphanKills: true, sleep: async () => undefined });
    expect(out).toMatchObject({ ok: false, unattributed: 1 });
    expect(plain).toEqual([5000]);
  });

  it(`more than ${ORPHAN_MAX} unattributed marked processes fails with NOTHING killed`, async () => {
    expect(ORPHAN_MAX).toBe(64);
    const rows = [row(5000, 1, 5000, 1000), ...Array.from({ length: ORPHAN_MAX + 1 }, (_, i) => row(10_000 + i, 1, 10_000 + i, 1002))];
    const { src, asked } = fake(rows);
    const out = await sweepSpawn(rec(), { source: src, orphanKills: true, sleep: async () => undefined });
    expect(out).toMatchObject({ ok: false, killed: [], kills: [], unattributed: ORPHAN_MAX + 1, reason: 'too many unattributed marked processes' });
    expect(asked).toEqual([]);
  });

  it('parseKillAnswers: only asked targets, an unanswered one is no-answer, a killed line with another start is not ours', () => {
    const t = [{ pid: 10, startUs: 5 }, { pid: 11, startUs: 6 }, { pid: 12, startUs: 7 }];
    expect(parseKillAnswers('killed 10 5\nskip 11 marker\nkilled 13 9\n', t)).toEqual([
      { pid: 10, startUs: 5, killed: true },
      { pid: 11, startUs: 6, killed: false, why: 'marker' },
      { pid: 12, startUs: 7, killed: false, why: 'no-answer' },
    ]);
    expect(parseKillAnswers('killed 10 4\n', [{ pid: 10, startUs: 5 }])).toEqual([{ pid: 10, startUs: 5, killed: false, why: 'start' }]);
  });
});

describe('#net-guard only the session spawn carries spawnMarker (Aegis 824 Q1 (3))', () => {
  const SRC = path.resolve(__dirname, '..', 'src');
  const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));
  // code lines only (doc and line comments dropped: a comment naming spawnMarker launches nothing)
  const code = (f: string): string => fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join('\n');
  const all = files(SRC).map((f) => ({ f: path.relative(SRC, f).split(path.sep).join('/'), c: code(f) }));
  const where = (re: RegExp): string[] => all.flatMap(({ f, c }) => (c.match(new RegExp(re.source, 'g')) ?? []).map(() => f));

  it('one marker is minted (supervisor.ts) and set as spawnMarker on exactly one launch; gnomon_run relaunches use the marker-free extras', () => {
    // the definition, the session's call and (Aegis 824 M6) each gnomon_run's own marker, rendered by launch() not as spawnMarker:
    expect(where(/makeSpawnMarker\(/)).toEqual(['kernel/supervisor/net-guard.ts', 'kernel/supervisor/net-run-verb.ts', 'kernel/supervisor/supervisor.ts']);
    // the session spawn's marker, and (M6) the gnomon_run launch's OWN marker (never the session's)
    expect(where(/spawnMarker\s*:/)).toEqual(['kernel/supervisor/supervisor.ts', 'kernel/supervisor/supervisor.ts']);
    expect(where(/spawnMarker\?\s*:/)).toEqual(['platform/darwin/session-sbpl.ts']); // the field's declaration
    const sup = all.find((x) => x.f === 'kernel/supervisor/supervisor.ts')!.c;
    // the one launch with the marker is the session spawn, the same statement block that records the SpawnRecord
    const line = sup.split('\n').filter((l) => /spawnMarker\s*:/.test(l));
    expect(line).toHaveLength(2);
    expect(line[1]).toMatch(/extras: marker \? \{ \.\.\.s\.launchExtras, spawnMarker: marker \} : s\.launchExtras/);
    expect(line[0]).toMatch(/const spawnExtras: DarwinSessionExtras = marker \? \{ \.\.\.extras, spawnMarker: marker\.markerPath \} : extras;/);
    expect(sup.match(/extras: spawnExtras/g)).toHaveLength(1);
    expect(sup).toMatch(/launchExtras: extras\b/); // gnomon_run relaunches (launch(argv)) never carry the session marker
    expect(sup).not.toMatch(/launchExtras: spawnExtras/);
    // nothing else names the guard's markerPath (a guarded profile needs the marker; only the session spawn passes one)
    expect(where(/markerPath: marker\.markerPath/).every((f) => f === 'kernel/supervisor/supervisor.ts')).toBe(true);
  });
});
