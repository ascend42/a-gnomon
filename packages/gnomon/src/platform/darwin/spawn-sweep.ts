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

/** Lists this uid's processes with the two sandbox_check answers (the native seam). */
export type ProcSource = (markerPath: string, controlPath: string) => Promise<ProcRow[]>;

export type SweepResult =
  | { ok: true; candidates: number[]; unattributed: number; scanned: number }
  | { ok: false; reason: string; candidates: []; unattributed: 0; scanned: 0 };

/** The recorded spawn time is taken before spawn(2): the child's own start time is a little after it. */
export const START_SLACK_US = 2_000_000;

/**
 * The pure attribution (exported for the test): which rows of `rows` are candidates for `spawn`, and how many
 * marker-matching rows are not attributable. Never touches a process.
 */
export function attributeSweep(spawn: SpawnRecord, rows: readonly ProcRow[], selfPid: number = process.pid): { candidates: number[]; unattributed: number } {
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
  let unattributed = 0;
  for (const r of rows) {
    if (r.pid <= 1 || r.pid === selfPid) continue;
    const identity = r.marker === 1 && r.control === 0;
    if (!identity) continue;
    if (descends(r) || inGroup(r)) candidates.push(r.pid);
    else unattributed++;
  }
  return { candidates, unattributed };
}

/**
 * The candidates for one recorded spawn (see the module doc). Fails closed (`ok:false`, no candidates) when the marker
 * or control file is missing (sandbox_check answers 1 for a missing path) or the native source fails.
 */
export async function sweepCandidates(spawn: SpawnRecord, o: { source?: ProcSource; helperDir?: string } = {}): Promise<SweepResult> {
  const fail = (reason: string): SweepResult => ({ ok: false, reason, candidates: [], unattributed: 0, scanned: 0 });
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
  return { ok: true, candidates: a.candidates, unattributed: a.unattributed, scanned: rows.length };
}

/**
 * The native helper: `<bin> <marker> <control>` prints `pid ppid pgid startUs marker control` for every process of
 * the caller's uid (libproc proc_listallpids + PROC_PIDTBSDINFO; libsandbox sandbox_check, filter type 1 = path).
 */
export const SWEEP_HELPER_C = `#include <libproc.h>
#include <sys/proc_info.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
extern int sandbox_check(pid_t pid, const char *op, int type, ...);
int main(int argc, char **argv) {
  if (argc != 3) return 2;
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
    int m = sandbox_check(pids[i], "file-read-data", 1, argv[1]);
    int c = sandbox_check(pids[i], "file-read-data", 1, argv[2]);
    printf("%d %u %u %llu %d %d\\n", pids[i], bi.pbi_ppid, bi.pbi_pgid,
      (unsigned long long)bi.pbi_start_tvsec * 1000000ULL + (unsigned long long)bi.pbi_start_tvusec, m, c);
  }
  return 0;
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

/** The helper's file name: `gnomon-sweep-<first 16 hex of sha256(SWEEP_HELPER_C)>` (the build and the kernel agree on it). */
export function sweepHelperName(): string {
  return `gnomon-sweep-${createHash('sha256').update(SWEEP_HELPER_C).digest('hex').slice(0, 16)}`;
}

/**
 * The PREBUILT helper (never compiled here): `<dir>/native/<sweepHelperName()>` for the first of `dirs` that holds a
 * regular executable file, else null. Default dirs: the running module's dir and its parent (dist/ or dist/cli/ in a
 * build), and the SEA kernel's sibling dist/ (Resources/kernel/gnomon.kernel → Resources/kernel/dist).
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

function defaultHelperDirs(): string[] {
  const out: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    out.push(here, path.resolve(here, '..'));
  } catch {
    /* no module url (a SEA): the exec path below */
  }
  out.push(path.join(path.dirname(process.execPath), 'dist'));
  return out;
}

/** The production ProcSource: the prebuilt helper, or null (none shipped: the caller fails closed). */
export function prebuiltProcSource(dirs?: readonly string[]): ProcSource | null {
  const bin = prebuiltSweepHelper(dirs);
  return bin ? runHelper(bin) : null;
}

function runHelper(bin: string): ProcSource {
  return (marker, control) =>
    new Promise((resolve, reject) => {
      execFile(bin, [marker, control], { timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) reject(err);
        else resolve(parseSweepRows(String(stdout)));
      });
    });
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
  fs.renameSync(tmp, bin);
  return bin;
}

/** TESTS AND PROBES ONLY: a ProcSource that builds the helper in `dir` first (production uses prebuiltProcSource). */
export function nativeProcSource(dir: string): ProcSource {
  return (marker, control) => {
    let bin: string;
    try {
      bin = ensureSweepHelper(dir);
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return runHelper(bin)(marker, control);
  };
}
