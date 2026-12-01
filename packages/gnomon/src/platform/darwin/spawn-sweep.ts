/**
 * @symbol #net-guard
 * @aspect ~no-egress-when-tainted
 *
 * Process attribution for the guarded respawn's sweep (8.2.4 D4 chunk D2 for D3; arky-d4-plan §2c step 4 and
 * Addendum 2). `sweepCandidates(spawn)` returns the pids the kernel MAY signal for one recorded session spawn. It
 * NEVER signals anything itself.
 *
 * INCIDENT RULE (2026-12-01: a marker-only sweep in a probe SIGKILLed ~270 of the founder's app-sandboxed processes,
 * whose own sandboxes also deny the marker). A pid is a candidate only when BOTH hold:
 *   (a) ATTRIBUTION by the kernel's own spawn: the pid is the recorded claude pid (its start time within
 *       START_SLACK_US of the recorded spawn time, so a reused pid is not it), or a descendant of it through an
 *       unbroken ppid chain in which every process started no earlier than its parent (a reused ancestor pid breaks
 *       the chain), or carries the recorded pgid and started no earlier than the spawn (the group counts only while
 *       its leader is the verified claude pid or has exited);
 *   (b) SANDBOX IDENTITY: sandbox_check(pid, "file-read-data", PATH, marker) is 1 (denied: the per-spawn marker the
 *       session profile names, session-sbpl.ts `spawnMarker` / `guard.markerPath`) AND sandbox_check on an undenied
 *       sibling control file is 0 (allowed). An app sandbox or any profile denying the marker's directory denies both.
 * Every process is of this uid (others are never listed). Anything else is not returned; marker-matching processes
 * that fail (a) — an orphan that left the tree and the group (setsid then double-fork) — are only COUNTED in
 * `unattributed`, never named, so the caller can fail the respawn closed but cannot signal them.
 *
 * The native seam (`ProcSource`): one call lists this uid's processes with ppid, pgid, start time (µs) and the two
 * sandbox_check answers, from a small C helper (SWEEP_HELPER_C = native/gnomon-sweep.c, libproc + libsandbox).
 * D3 (Addendum 2, "ship it prebuilt, never compile at runtime"): the kernel build compiles it ONCE into
 * `dist/native/gnomon-sweep-<tag>` (tsup.config.ts; tag = the source's sha256 prefix, so a binary of other source is
 * never found) and the release signs it beside the voice addons; at runtime `prebuiltProcSource()` only RUNS that
 * binary, and none = `ok:false` (fail closed: the guard ends `failed`). `ensureSweepHelper` (xcrun clang into a dir)
 * is for tests and probes only. A GnomonHelper op can replace it behind the same interface.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runningAsSea } from '../../kernel/lifecycle/sea.js';

/** What the kernel recorded when it spawned the session (D3 keeps it on the Session). */
export interface SpawnRecord {
  claudePid: number;
  /** the process group (`detached: true` makes it the claude pid) */
  pgid: number;
  /** wall-clock ms when the kernel spawned it (taken right before spawn) */
  startedAtMs: number;
  /** the per-spawn marker file the profile read-denies (must exist) */
  markerPath: string;
  /** an undenied sibling file (must exist) */
  controlPath: string;
}

export interface ProcRow {
  pid: number;
  ppid: number;
  pgid: number;
  /** start time, µs since the epoch */
  startUs: number;
  /** sandbox_check on the marker: 1 denied, 0 allowed, <0 error */
  marker: number;
  /** sandbox_check on the control file */
  control: number;
}

/** One process to kill, named by pid AND start time (µs): the helper kills it only if both still match. */
export interface KillTarget {
  pid: number;
  startUs: number;
}

/** The helper's answer for one target: killed, or skipped with why (gone, uid, start, marker, control, kill, bad-target). */
export interface KillAnswer extends KillTarget {
  killed: boolean;
  why?: string;
}

/**
 * Aegis 824 M5: the helper's `kill` op. It re-reads each target's start time and both sandbox_check answers immediately
 * before kill(2) and kills only on an exact match, so a pid reused between the listing and the kill is never signalled.
 */
export type ProcKiller = (markerPath: string, controlPath: string, targets: readonly KillTarget[]) => Promise<KillAnswer[]>;

/** Lists this uid's processes with the two sandbox_check answers (the native seam); `kill` is the helper's kill op. */
export type ProcSource = ((markerPath: string, controlPath: string) => Promise<ProcRow[]>) & { kill?: ProcKiller };

export type SweepResult =
  | { ok: true; candidates: number[]; targets: KillTarget[]; orphans: KillTarget[]; unattributed: number; scanned: number }
  | { ok: false; reason: string; candidates: []; targets: []; orphans: []; unattributed: 0; scanned: 0 };

/**
 * Aegis 824 Q1: orphan kills (marker-identity processes that left the tree and the group) stay OFF. Every condition
 * but one has landed here (the start-time bound, the kill inside the helper, the integrity check, the 64 cap, one
 * KillRecord per kill, the spawnMarker test); the ledger row per orphan kill is the supervisor's call site. Turn on
 * only once that row is written.
 */
export const ORPHAN_KILLS_ENABLED = false;

/** Aegis 824 Q1 (5): more marker-identity orphans than this fails the sweep, and nothing is killed. */
export const ORPHAN_MAX = 64;

/** The recorded spawn time is taken before spawn(2): the child's own start time is a little after it. */
export const START_SLACK_US = 2_000_000;

/**
 * The pure attribution (exported for the test): which rows of `rows` are candidates for `spawn`, and how many
 * marker-matching rows are not attributable. Never touches a process.
 */
export function attributeSweep(spawn: SpawnRecord, rows: readonly ProcRow[], selfPid: number = process.pid, nowUs: number = Date.now() * 1000): { candidates: number[]; targets: KillTarget[]; orphans: KillTarget[]; unattributed: number } {
  const by = new Map(rows.map((r) => [r.pid, r] as const));
  const spawnUs = spawn.startedAtMs * 1000;
  const root = by.get(spawn.claudePid);
  const rootOk = root !== undefined && Math.abs(root.startUs - spawnUs) <= START_SLACK_US;
  const descends = (r: ProcRow): boolean => {
    if (!rootOk) return false;
    let cur = r;
    for (let i = 0; i < 4096; i++) {
      if (cur.pid === spawn.claudePid) return true;
      const parent = by.get(cur.ppid);
      if (!parent || parent.pid === cur.pid || parent.pid <= 1) return false;
      if (cur.startUs < parent.startUs) return false; // a child never starts before its parent: a reused pid
      cur = parent;
    }
    return false;
  };
  // the group is trusted only while its leader is the verified claude pid or gone (a live leader that is a reused pid
  // heads some other group of the same number)
  const leader = by.get(spawn.pgid);
  const groupOk = spawn.pgid > 1 && (leader === undefined || (spawn.pgid === spawn.claudePid && rootOk));
  const inGroup = (r: ProcRow): boolean => groupOk && r.pgid === spawn.pgid && r.startUs >= spawnUs - START_SLACK_US;
  const candidates: number[] = [];
  const targets: KillTarget[] = [];
  const orphans: KillTarget[] = [];
  let unattributed = 0;
  for (const r of rows) {
    if (r.pid <= 1 || r.pid === selfPid) continue;
    const identity = r.marker === 1 && r.control === 0;
    if (!identity) continue;
    if (descends(r) || inGroup(r)) {
      candidates.push(r.pid);
      targets.push({ pid: r.pid, startUs: r.startUs });
      continue;
    }
    unattributed++;
    // Aegis 824 Q1 (1): an orphan is a kill target only when it started inside this spawn's life (no earlier than the
    // spawn, no later than now); anything else that answers to the marker is counted and never named
    if (r.startUs >= spawnUs - START_SLACK_US && r.startUs <= nowUs + START_SLACK_US) orphans.push({ pid: r.pid, startUs: r.startUs });
  }
  return { candidates, targets, orphans, unattributed };
}

/**
 * The candidates for one recorded spawn (see the module doc). Fails closed (`ok:false`, no candidates) when the marker
 * or control file is missing (sandbox_check answers 1 for a missing path) or the native source fails.
 */
export async function sweepCandidates(spawn: SpawnRecord, o: { source?: ProcSource; helperDir?: string } = {}): Promise<SweepResult> {
  const fail = (reason: string): SweepResult => ({ ok: false, reason, candidates: [], targets: [], orphans: [], unattributed: 0, scanned: 0 });
  if (!Number.isSafeInteger(spawn.claudePid) || spawn.claudePid <= 1) return fail('bad claude pid');
  if (!fs.existsSync(spawn.markerPath) || !fs.existsSync(spawn.controlPath)) return fail('marker or control file missing');
  if (path.resolve(spawn.markerPath) === path.resolve(spawn.controlPath)) return fail('marker and control are the same file');
  const source = o.source ?? (o.helperDir ? nativeProcSource(o.helperDir) : null);
  if (!source) return fail('no process source (pass source or helperDir)');
  let rows: ProcRow[];
  try {
    rows = await source(fs.realpathSync.native(spawn.markerPath), fs.realpathSync.native(spawn.controlPath));
  } catch (err) {
    return fail(`process source failed: ${(err as Error).message.slice(0, 200)}`);
  }
  const a = attributeSweep(spawn, rows);
  return { ok: true, candidates: a.candidates, targets: a.targets, orphans: a.orphans, unattributed: a.unattributed, scanned: rows.length };
}

/**
 * The native helper: `<bin> list <marker> <control>` prints `pid ppid pgid startUs marker control` for every process
 * of the caller's uid (libproc proc_listallpids + PROC_PIDTBSDINFO; libsandbox sandbox_check, filter type 1 = path).
 * `<bin> kill <marker> <control> <pid> <startUs>…` re-checks each target and SIGKILLs it only on an exact match
 * (Aegis 824 M5), printing `killed <pid> <startUs>` or `skip <pid> <why>` per target.
 */
export const SWEEP_HELPER_C = `#include <libproc.h>
#include <sys/proc_info.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
extern int sandbox_check(pid_t pid, const char *op, int type, ...);
static unsigned long long start_us(const struct proc_bsdinfo *bi) {
  return (unsigned long long)bi->pbi_start_tvsec * 1000000ULL + (unsigned long long)bi->pbi_start_tvusec;
}
/* list <marker> <control>: pid ppid pgid startUs marker control, one line per process of this uid */
static int list(const char *marker, const char *control) {
  int n = proc_listallpids(NULL, 0);
  if (n <= 0) return 3;
  int cap = n + 512;
  pid_t *pids = calloc((size_t)cap, sizeof(pid_t));
  if (!pids) return 4;
  n = proc_listallpids(pids, cap * (int)sizeof(pid_t));
  if (n <= 0) return 3;
  uid_t me = getuid();
  for (int i = 0; i < n; i++) {
    struct proc_bsdinfo bi;
    if (pids[i] <= 0) continue;
    if (proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &bi, sizeof bi) != (int)sizeof bi) continue;
    if (bi.pbi_uid != me) continue;
    int m = sandbox_check(pids[i], "file-read-data", 1, marker);
    int c = sandbox_check(pids[i], "file-read-data", 1, control);
    printf("%d %u %u %llu %d %d\\n", pids[i], bi.pbi_ppid, bi.pbi_pgid, start_us(&bi), m, c);
  }
  return 0;
}
/*
 * kill <marker> <control> <pid> <startUs> [<pid> <startUs> ...]: for each target, re-read its start time and both
 * sandbox_check answers IMMEDIATELY before kill(2) and SIGKILL it only on an exact match (this uid, the same start
 * time, marker denied, control allowed). One line per target: "killed <pid> <startUs>" or "skip <pid> <why>".
 */
static int killop(int argc, char **argv) {
  if (argc < 6 || (argc - 4) % 2 != 0 || (argc - 4) / 2 > 4096) return 2;
  uid_t me = getuid();
  pid_t self = getpid();
  for (int i = 4; i + 1 < argc; i += 2) {
    char *e1 = NULL, *e2 = NULL;
    long pid = strtol(argv[i], &e1, 10);
    unsigned long long want = strtoull(argv[i + 1], &e2, 10);
    if (!e1 || *e1 || !e2 || *e2 || pid <= 1 || pid == self || pid == getppid()) { printf("skip %s bad-target\\n", argv[i]); continue; }
    struct proc_bsdinfo bi;
    if (proc_pidinfo((pid_t)pid, PROC_PIDTBSDINFO, 0, &bi, sizeof bi) != (int)sizeof bi) { printf("skip %ld gone\\n", pid); continue; }
    if (bi.pbi_uid != me) { printf("skip %ld uid\\n", pid); continue; }
    if (start_us(&bi) != want) { printf("skip %ld start\\n", pid); continue; }
    if (sandbox_check((pid_t)pid, "file-read-data", 1, argv[2]) != 1) { printf("skip %ld marker\\n", pid); continue; }
    if (sandbox_check((pid_t)pid, "file-read-data", 1, argv[3]) != 0) { printf("skip %ld control\\n", pid); continue; }
    if (kill((pid_t)pid, SIGKILL) != 0) { printf("skip %ld kill\\n", pid); continue; }
    printf("killed %ld %llu\\n", pid, want);
  }
  return 0;
}
int main(int argc, char **argv) {
  if (argc == 4 && strcmp(argv[1], "list") == 0) return list(argv[2], argv[3]);
  if (argc >= 6 && strcmp(argv[1], "kill") == 0) return killop(argc, argv);
  return 2;
}
`;

/** Parse the helper's output (exported for the test). Malformed lines are dropped. */
export function parseSweepRows(stdout: string): ProcRow[] {
  const out: ProcRow[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^(\d+) (\d+) (\d+) (\d+) (-?\d+) (-?\d+)$/.exec(line.trim());
    if (!m) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), startUs: Number(m[4]), marker: Number(m[5]), control: Number(m[6]) });
  }
  return out;
}

/** Parse the helper's kill output (exported for the test). Only targets asked for are reported; an unanswered one is skipped `no-answer`. */
export function parseKillAnswers(stdout: string, targets: readonly KillTarget[]): KillAnswer[] {
  const got = new Map<number, KillAnswer>();
  for (const line of stdout.split('\n')) {
    const k = /^killed (\d+) (\d+)$/.exec(line.trim());
    if (k) {
      got.set(Number(k[1]), { pid: Number(k[1]), startUs: Number(k[2]), killed: true });
      continue;
    }
    const sk = /^skip (\d+) ([a-z-]+)$/.exec(line.trim());
    if (sk) got.set(Number(sk[1]), { pid: Number(sk[1]), startUs: 0, killed: false, why: sk[2]! });
  }
  return targets.map((t) => {
    const a = got.get(t.pid);
    if (!a) return { ...t, killed: false, why: 'no-answer' };
    if (a.killed && a.startUs !== t.startUs) return { ...t, killed: false, why: 'start' }; // never reported as ours
    return { ...a, startUs: t.startUs };
  });
}

/** The helper's file name: `gnomon-sweep-<first 16 hex of sha256(SWEEP_HELPER_C)>` (the build and the kernel agree on it). */
export function sweepHelperName(): string {
  return `gnomon-sweep-${createHash('sha256').update(SWEEP_HELPER_C).digest('hex').slice(0, 16)}`;
}

/**
 * The PREBUILT helper (never compiled here): `<dir>/native/<sweepHelperName()>` for the first of `dirs` that holds a
 * regular executable file, else null. Default dirs (Aegis 824 L5): in a SEA only the kernel's sibling dist/
 * (Resources/kernel/gnomon.kernel → Resources/kernel/dist); under plain node only the running module's dir and its
 * parent (dist/ or dist/cli/ in a build). The execPath fallback never applies outside a SEA.
 */
export function prebuiltSweepHelper(dirs: readonly string[] = defaultHelperDirs()): string | null {
  const name = sweepHelperName();
  for (const d of dirs) {
    const bin = path.join(d, 'native', name);
    try {
      const st = fs.lstatSync(bin);
      if (st.isFile() && (st.mode & 0o111) !== 0) return bin;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** The default helper dirs for this process (exported for the test): SEA → execPath/dist only; else the module dirs. */
export function defaultHelperDirs(sea: boolean = runningAsSea(), moduleUrl: string | undefined = import.meta.url, execPath: string = process.execPath): string[] {
  if (sea) return [path.join(path.dirname(execPath), 'dist')];
  try {
    const here = path.dirname(fileURLToPath(moduleUrl ?? ''));
    return [here, path.resolve(here, '..')];
  } catch {
    return [];
  }
}

declare const __GNOMON_RELEASE__: boolean | undefined;
declare const __GNOMON_SWEEP_SHA256__: string | undefined;

/** The team every release-signed Gnomon executable carries (scripts/release-darwin.mjs TEAM; a test keeps them equal). */
export const SWEEP_TEAM = 'SW4BMQ8PNL';
/** The helper's code-signing identifier (release-darwin.mjs signs it so). */
export const SWEEP_IDENTIFIER = 'gnomon.sweep';
/** Aegis 824 H6: the designated requirement a release helper must meet (Developer ID, our team, its identifier). */
export const SWEEP_REQUIREMENT = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${SWEEP_TEAM}" and identifier "${SWEEP_IDENTIFIER}"`;

/** How the kernel decides a helper binary is its own (Aegis 824 H6). */
export interface HelperTrust {
  /** the live AND starting session roots, read at each run: a helper inside any of them is refused */
  roots: () => readonly string[];
  /** a release build: the code signature must meet SWEEP_REQUIREMENT (default: __GNOMON_RELEASE__) */
  release?: boolean;
  /** a dev build: the sha256 the build baked in (default: __GNOMON_SWEEP_SHA256__); none = refused */
  sha256?: string | null;
  /** the codesign check (a seam for the test): true when `bin` meets `requirement` */
  codesign?: (bin: string, requirement: string) => boolean;
  /** this uid (a seam for the test) */
  uid?: number;
}

const inside = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const realOr = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

function defaultCodesign(bin: string, requirement: string): boolean {
  const r = spawnSync('/usr/bin/codesign', ['--verify', '--strict', `-R=${requirement}`, bin], { encoding: 'utf8', timeout: 15_000 });
  return r.status === 0;
}

/**
 * Aegis 824 H6: is `bin` the helper this kernel shipped? Refused when its realpath is not a regular file owned by this
 * uid, is group- or other-writable, sits in a directory that is not this uid's or root's or is group/other-writable,
 * or lies inside any live or starting session root. Then a release build checks the code signature against
 * SWEEP_REQUIREMENT, and a dev build checks the sha256 the build baked in. Every refusal names why.
 */
export function verifySweepHelper(bin: string, t: HelperTrust): { ok: true; real: string } | { ok: false; why: string } {
  const uid = t.uid ?? process.getuid?.() ?? -1;
  let real: string;
  let st: fs.Stats;
  let dst: fs.Stats;
  try {
    real = fs.realpathSync.native(bin);
    st = fs.lstatSync(real);
    dst = fs.statSync(path.dirname(real));
  } catch {
    return { ok: false, why: 'helper unreadable' };
  }
  if (!st.isFile()) return { ok: false, why: 'helper not a regular file' };
  if (st.uid !== uid) return { ok: false, why: 'helper not owned by this user' };
  if ((st.mode & 0o022) !== 0) return { ok: false, why: 'helper group or other writable' };
  if ((dst.uid !== uid && dst.uid !== 0) || (dst.mode & 0o022) !== 0) return { ok: false, why: 'helper directory writable by others' };
  let roots: readonly string[];
  try {
    roots = t.roots();
  } catch {
    return { ok: false, why: 'session roots unknown' };
  }
  for (const r of roots) if (inside(real, realOr(r))) return { ok: false, why: 'helper inside a session root' };
  const release = t.release ?? (typeof __GNOMON_RELEASE__ !== 'undefined' && __GNOMON_RELEASE__ === true);
  if (release) return (t.codesign ?? defaultCodesign)(real, SWEEP_REQUIREMENT) ? { ok: true, real } : { ok: false, why: 'helper signature does not meet the requirement' };
  const want = t.sha256 !== undefined ? t.sha256 : typeof __GNOMON_SWEEP_SHA256__ === 'string' ? __GNOMON_SWEEP_SHA256__ : null;
  if (!want) return { ok: false, why: 'no helper hash baked into this build' };
  const got = createHash('sha256').update(fs.readFileSync(real)).digest('hex');
  return got === want ? { ok: true, real } : { ok: false, why: 'helper hash differs from the build' };
}

/**
 * The production ProcSource: the prebuilt helper, verified before EVERY run (verifySweepHelper), or null (none
 * shipped: the caller fails closed). With no `roots` the check refuses (`session roots unknown`): the caller passes the
 * live and starting session roots.
 */
export function prebuiltProcSource(o: { dirs?: readonly string[]; roots?: () => readonly string[]; trust?: Omit<HelperTrust, 'roots'> } = {}): ProcSource | null {
  const bin = prebuiltSweepHelper(o.dirs);
  if (!bin) return null;
  const roots = o.roots ?? ((): readonly string[] => {
    throw new Error('no session roots');
  });
  return runHelper(bin, { ...o.trust, roots });
}

function checked(bin: string, trust: HelperTrust): string {
  const v = verifySweepHelper(bin, trust);
  if (!v.ok) throw new Error(`sweep helper refused: ${v.why}`);
  return v.real;
}

function runHelper(bin: string, trust: HelperTrust): ProcSource {
  const list = ((marker: string, control: string) =>
    new Promise<ProcRow[]>((resolve, reject) => {
      let real: string;
      try {
        real = checked(bin, trust);
      } catch (err) {
        return reject(err as Error);
      }
      execFile(real, ['list', marker, control], { timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) reject(err);
        else resolve(parseSweepRows(String(stdout)));
      });
    })) as ProcSource;
  list.kill = (marker, control, targets) =>
    new Promise<KillAnswer[]>((resolve, reject) => {
      if (targets.length === 0) return resolve([]);
      if (targets.length > 4096) return reject(new Error('too many kill targets'));
      let real: string;
      try {
        real = checked(bin, trust);
      } catch (err) {
        return reject(err as Error);
      }
      const args = ['kill', marker, control, ...targets.flatMap((t) => [String(t.pid), String(t.startUs)])];
      execFile(real, args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) reject(err);
        else resolve(parseKillAnswers(String(stdout), targets));
      });
    });
  return list;
}

/** TESTS AND PROBES ONLY: build (once per source hash) and return the helper binary path in `dir` (0700), or throw. */
export function ensureSweepHelper(dir: string): string {
  const bin = path.join(dir, sweepHelperName());
  if (fs.existsSync(bin)) return bin;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const src = `${bin}.c`;
  fs.writeFileSync(src, SWEEP_HELPER_C, { mode: 0o600 });
  const tmp = `${bin}.${process.pid}.tmp`;
  const cc = spawnSync('/usr/bin/xcrun', ['clang', '-O2', '-o', tmp, src], { encoding: 'utf8', timeout: 120_000 });
  fs.rmSync(src, { force: true });
  if (cc.status !== 0) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`could not build the sweep helper (xcrun clang): ${String(cc.stderr ?? cc.error?.message ?? '').slice(0, 200)}`);
  }
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, bin);
  return bin;
}

/**
 * TESTS AND PROBES ONLY: a ProcSource that builds the helper in `dir` first (production uses prebuiltProcSource). The
 * hash is pinned when first built or found (trust on first use, tests only); the ownership, mode and root checks apply.
 */
export function nativeProcSource(dir: string, o: { roots?: () => readonly string[] } = {}): ProcSource {
  let inner: ProcSource | null = null;
  const get = (): ProcSource => {
    if (inner) return inner;
    const bin = ensureSweepHelper(dir);
    const sha256 = createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
    inner = runHelper(bin, { roots: o.roots ?? (() => []), release: false, sha256 });
    return inner;
  };
  const src = ((marker: string, control: string) => {
    try {
      return get()(marker, control);
    } catch (err) {
      return Promise.reject(err as Error);
    }
  }) as ProcSource;
  src.kill = (marker, control, targets) => {
    try {
      return get().kill!(marker, control, targets);
    } catch (err) {
      return Promise.reject(err as Error);
    }
  };
  return src;
}
