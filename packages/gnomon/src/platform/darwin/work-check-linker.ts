/**
 * @symbol #work-check
 *
 * The cargo family's linker on darwin (8.2.5 B2, Aegis 825 §3 and addendum (b); spec §15.5 work-check v4, G-AWK-26).
 * rustc links through /usr/bin/cc → xcrun → the developer dir's clang and ld. The Command Line Tools come first: when
 * present and passing §3 they are pinned whatever xcode-select says; otherwise the realpath of `xcode-select -p`, but an
 * `/Applications/<name>.app/Contents/Developer` is never granted (cargo is unoffered: "install the Command Line Tools").
 * The pinned dir is root-owned (it and every ancestor), not under $HOME, and neither inside nor containing a root; the
 * xcode-select link is a literal read; DEVELOPER_DIR is set to the pinned path. Anything else: no linker grant (a link
 * step then fails inside the profile; fail closed). No mach-lookup is granted for it.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import * as path from 'node:path';

export const WORK_CHECK_CLT_DIR = '/Library/Developer/CommandLineTools';
export const WORK_CHECK_XCODE_SELECT_LINK = '/private/var/db/xcode_select_link';
/** `/Applications/<one name>.app/Contents/Developer`, nothing deeper or shallower. */
export const WORK_CHECK_XCODE_DEV_RE = /^\/Applications\/[^/]+\.app\/Contents\/Developer$/;

const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** The path shape Aegis 825 §3 allows (pure, posix). */
export function developerDirShapeOk(real: string): boolean {
  return real === WORK_CHECK_CLT_DIR || WORK_CHECK_XCODE_DEV_RE.test(real);
}

export interface DeveloperDirSeams {
  /** `xcode-select -p` (default: /usr/bin/xcode-select with a clean env; null when it fails) */
  xcodeSelect?: () => string | null;
  /** owner uid of a path, not following links (default lstat) */
  uidOf?: (p: string) => number | null;
  realpath?: (p: string) => string | null;
}

export function xcodeSelectPath(): string | null {
  try {
    const out = execFileSync('/usr/bin/xcode-select', ['-p'], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out && out.startsWith('/') ? out : null;
  } catch {
    return null;
  }
}

/**
 * The developer dir a cargo run may read and exec, or null with the reason. `raw` (default xcode-select -p) is
 * realpath'd; then the shape, root ownership of it and every ancestor, not under $HOME, neither inside nor containing
 * a root. Called at plan time and again just before the spawn (the pin).
 */
export function workCheckDeveloperDir(rootsReal: readonly string[], userHomeReal: string, seams: DeveloperDirSeams = {}, raw?: string | null): { dir: string } | { dir: null; why: string } {
  const sel = raw === undefined ? (seams.xcodeSelect ?? xcodeSelectPath)() : raw;
  if (!sel) return { dir: null, why: 'no developer dir selected' };
  const rp =
    seams.realpath ??
    ((p: string) => {
      try {
        return realpathSync.native(p);
      } catch {
        return null;
      }
    });
  const uid =
    seams.uidOf ??
    ((p: string) => {
      try {
        return lstatSync(p).uid;
      } catch {
        return null;
      }
    });
  const dir = rp(sel);
  if (!dir) return { dir: null, why: `${sel} does not resolve` };
  if (!developerDirShapeOk(dir)) return { dir: null, why: `${dir} is not the Command Line Tools or an /Applications app's Developer dir` };
  for (let d = dir; ; d = path.posix.dirname(d)) {
    if (uid(d) !== 0) return { dir: null, why: `${d} is not owned by root` };
    if (d === path.posix.dirname(d)) break;
  }
  if (within(dir, userHomeReal) || within(userHomeReal, dir)) return { dir: null, why: `${dir} is under or contains your home folder` };
  for (const r of rootsReal) if (within(dir, r) || within(r, dir)) return { dir: null, why: `${dir} is inside or contains the root ${r}` };
  return { dir };
}

/** The words a cargo check is refused with on a Mac whose only developer dir is an Xcode app's (Aegis 825 addendum (b)). */
export const WORK_CHECK_INSTALL_CLT = 'install the Command Line Tools (xcode-select --install): a contained cargo check links only with them';

export type WorkCheckDeveloperDirChoice = { dir: string } | { dir: null; why: string; unoffered?: true };

/**
 * Aegis 825 addendum, option (b): the Command Line Tools first. When /Library/Developer/CommandLineTools exists and
 * passes §3 it is pinned whatever xcode-select says; otherwise the realpath of `xcode-select -p`. An Xcode app's
 * Developer dir is never granted (it needs SharedFrameworks, Info.plist and more outside the dir): the answer is null
 * with `unoffered` and WORK_CHECK_INSTALL_CLT, and the cargo offer gate (#auto-work) refuses cargo as unavailable.
 * WORK_CHECK_XCODE_DEV_RE stays in the shape check for a future measured option. Called at plan time, by the offer
 * gate, and again just before the spawn (the same selection, compared with the pin).
 */
export function selectWorkCheckDeveloperDir(rootsReal: readonly string[], userHomeReal: string, seams: DeveloperDirSeams = {}): WorkCheckDeveloperDirChoice {
  const rp =
    seams.realpath ??
    ((p: string) => {
      try {
        return realpathSync.native(p);
      } catch {
        return null;
      }
    });
  if (rp(WORK_CHECK_CLT_DIR) !== null) {
    const clt = workCheckDeveloperDir(rootsReal, userHomeReal, seams, WORK_CHECK_CLT_DIR);
    if (clt.dir === WORK_CHECK_CLT_DIR) return clt;
  }
  const sel = (seams.xcodeSelect ?? xcodeSelectPath)();
  const selReal = sel ? rp(sel) : null;
  if (selReal && WORK_CHECK_XCODE_DEV_RE.test(selReal)) return { dir: null, why: `${selReal} is an Xcode app's developer dir: ${WORK_CHECK_INSTALL_CLT}`, unoffered: true };
  return workCheckDeveloperDir(rootsReal, userHomeReal, seams, sel);
}
