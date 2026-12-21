/**
 * @symbol #mcp-write-roots
 *
 * Where a mod MCP server's write root may be, and its pin (T-2026-11-28-004; Aegis condition 2 and 3, addendum (3)
 * and conditions 7 and 8; founder call TD-2026-11-28-361: write roots may be on external drives).
 *
 * checkWriteRootPlace (at the card AND at every spawn and respawn): the realpath must be
 *   - strictly below the user home (depth ≥ 1), and none of: the home, `~/Library`, `~/.claude`, `~/.claude.json`, the
 *     Gnomon home, a CREDENTIAL_READ_DENY or PERSISTENCE_PATHS entry or an ANCESTOR of one; or
 *   - on an external drive, `/Volumes/<name>/<x>[/…]` (never the volume root): `dev(/Volumes/<name>) ≠ dev(/Volumes)`
 *     (a real mount, not a stale folder on the boot disk), `dev(path) = dev(/Volumes/<name>)`, and dev(path) differs from
 *     dev(/), dev(/System/Volumes/Data) and dev(<home>); the `/sbin/mount` line (run unsandboxed) says `local`, not
 *     `read-only`, with fstype apfs, hfs, exfat or msdos; no `Backups.backupdb` or `.timemachine` segment;
 * and in every case: never under /System/Volumes (a firmlinked spelling of a home path), never /private/tmp,
 * /private/var/tmp or TMPDIR, never inside a `.git` entry, never covered by any of the session's write denies (the way
 * policy.ts carve() refuses) and never an ancestor of one.
 *
 * pinWriteRoot records `{env, real, dev, ino, mount, fstype}` (override store v3, #mcp-passthrough); verifyWriteRootPin
 * at every spawn: lstat shows a real directory (no symlink), the env value's realpath, the pinned realpath, dev and ino
 * all equal, and for a drive the same mount and fstype. Any mismatch refuses the server with a readable reason (never a
 * fallback to the stdio path); an unmounted drive says "drive <name> isn't connected: …", a remount "drive <name> was
 * reconnected: allow its card in the stack …" (notConnected / reconnected).
 *
 * remoteUserinfo: a credential grant is refused when a remote URL of the write root carries a secret in its userinfo
 * (a password, or any userinfo on an http(s)/ftp URL), because git's error lines would print it into tool results.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildSessionPolicy, CREDENTIAL_READ_DENY, exactMatch, PERSISTENCE_PATHS, realpathLoose, userTempRoot, WRITE_TEMP_PATHS, type PolicyPath } from '../manifest/policy.js';

export interface WriteRootPin {
  env: string;
  real: string;
  dev: number;
  ino: number;
  /** the mount point (`/` for a home path, `/Volumes/<name>` for a drive) */
  mount: string;
  fstype: string;
}

/** Mika (item-4 wording): each reason names the drive or folder and the next step; no "write root", no "resolves". */
export const notConnected = (name: string): string => `drive ${name} isn't connected: connect it, and the next new session starts it`;
export const reconnected = (name: string): string => `drive ${name} was reconnected: allow its card in the stack to start it again`;
const driveOf = (p: string): string => p.split('/')[2] ?? 'drive';

export const DRIVE_FSTYPES = Object.freeze(['apfs', 'hfs', 'exfat', 'msdos']);

export interface PlaceInput {
  userHome: string;
  gnomonHome: string;
  /** the session/daemon TMPDIR */
  tmpdir?: string;
  /** the write denies a session gets (buildSessionPolicy().denyWrite + denyWriteAlways): a covered root is refused */
  denyWrite?: readonly PolicyPath[];
  /** test seam: the `/sbin/mount` output */
  mountTable?: () => string;
  /** test seam: stat (dev numbers) */
  stat?: (p: string) => { dev: number; ino: number };
}

export type PlaceResult = { ok: true; real: string; dev: number; ino: number; mount: string; fstype: string; drive: string | null } | { ok: false; why: string };

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function covers(d: PolicyPath, p: string): boolean {
  if (exactMatch(d.match)) return d.path === p;
  if (d.match === 'prefix') return p.startsWith(d.path);
  if (d.match === 'subpath') return within(p, d.path);
  return false;
}

/** The mount line for `mountPoint` in `/sbin/mount` output: `<dev> on <mp> (<fstype>, opt, …)`. */
export function mountLineOf(table: string, mountPoint: string): { fstype: string; opts: string[] } | null {
  for (const line of table.split('\n')) {
    const m = / on (.+) \(([^()]*)\)\s*$/.exec(line);
    if (!m || m[1] !== mountPoint) continue;
    const parts = m[2]!.split(',').map((x) => x.trim());
    return { fstype: parts[0] ?? '', opts: parts.slice(1) };
  }
  return null;
}

const defaultMountTable = (): string => execFileSync('/sbin/mount', [], { encoding: 'utf8', timeout: 5_000 });

export function checkWriteRootPlace(value: string, i: PlaceInput): PlaceResult {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('${') || /["\\\n\r]/.test(value)) return { ok: false, why: 'a write root must be an absolute path without ${, quotes or backslashes' };
  let real: string;
  let st: fs.Stats;
  try {
    real = fs.realpathSync.native(value);
    st = fs.lstatSync(real);
  } catch {
    return { ok: false, why: value.startsWith('/Volumes/') ? notConnected(driveOf(value)) : `its folder ${value} can't be found` };
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return { ok: false, why: 'the write root is not a directory' };
  const stat = i.stat ?? ((p: string) => fs.statSync(p));
  if (real.startsWith('/System/Volumes/') || real === '/System/Volumes') return { ok: false, why: 'a /System/Volumes spelling is refused (it would get around the home rules)' };
  if (real.split(path.sep).some((x) => x.toLowerCase() === '.git')) return { ok: false, why: 'a write root never lies inside a .git entry' };
  const temps = [...WRITE_TEMP_PATHS.map(realpathLoose), ...(i.tmpdir ? [userTempRoot(i.tmpdir)] : [])];
  if (temps.some((t) => within(real, t) || within(t, real))) return { ok: false, why: 'a write root is never a temp dir' };
  const home = realpathLoose(i.userHome);
  const gnomon = realpathLoose(i.gnomonHome);
  const protectedPaths = [
    gnomon,
    path.join(home, 'Library'),
    path.join(home, '.claude'),
    path.join(home, '.claude.json'),
    ...CREDENTIAL_READ_DENY.map((c) => realpathLoose(path.join(home, ...c.rel.split('/')))),
    ...PERSISTENCE_PATHS.map((c) => realpathLoose(path.join(home, ...c.rel.split('/')))),
  ];
  for (const p of protectedPaths) {
    if (real === p || within(p, real)) return { ok: false, why: `a write root is never ${p} or a folder that holds it` };
    if (within(real, p) && p !== path.join(home, 'Library')) return { ok: false, why: `a write root never lies inside ${p}` };
  }
  if (within(real, home) && real !== home) {
    const rel = real.slice(home.length + 1).split(path.sep);
    // Aegis review N6: no dot segment below the home (dot folders hold tools' config and code; a vault is never one)
    if (rel.some((x) => x.startsWith('.'))) return { ok: false, why: 'a write root never lies in a dot folder of your home' };
    // Aegis review I4: under ~/Library only a synced folder's content: Mobile Documents/<container>/<x>… (iCloud) or
    // CloudStorage/<provider>/<x>…; everything else there (Application Support, Preferences, Keychains…) is refused
    if (rel[0] === 'Library' && !((rel[1] === 'Mobile Documents' || rel[1] === 'CloudStorage') && rel.length >= 4)) return { ok: false, why: 'under ~/Library a write root is only a folder inside iCloud (Mobile Documents) or CloudStorage' };
  }
  for (const d of i.denyWrite ?? []) {
    if (!exactMatch(d.match) && d.match !== 'subpath' && d.match !== 'prefix') continue;
    if (covers(d, real)) return { ok: false, why: `a write root is covered by a session write deny (${d.class})` };
    if (d.match !== 'prefix' && within(d.path, real) && d.path !== real) return { ok: false, why: `a write root holds a session write deny (${d.class}: ${d.path})` };
  }
  let mount = '/';
  let fstype = 'apfs';
  let drive: string | null = null;
  if (within(real, home) && real !== home) {
    // under the home: the mount is the home's own volume (no mount check: the rules above are the whole rule)
  } else if (real.startsWith('/Volumes/')) {
    const parts = real.slice('/Volumes/'.length).split(path.sep);
    if (parts.length < 2 || parts.some((x) => x === '')) return { ok: false, why: 'a drive write root is a folder on the drive, never the drive itself' };
    if (parts.some((x) => x === 'Backups.backupdb' || x === '.timemachine')) return { ok: false, why: 'a Time Machine folder is never a write root' };
    drive = parts[0]!;
    mount = path.join('/Volumes', drive);
    try {
      const dv = stat(mount).dev;
      if (dv === stat('/Volumes').dev) return { ok: false, why: `${notConnected(drive)} (/Volumes/${drive} is only a folder on this Mac's disk)` };
      if (stat(real).dev !== dv) return { ok: false, why: 'the write root is not on the drive it names' };
      const others = ['/', '/System/Volumes/Data', home].map((p) => {
        try {
          return stat(p).dev;
        } catch {
          return -1;
        }
      });
      if (others.includes(dv)) return { ok: false, why: 'the write root is on the boot disk, not a drive' };
    } catch {
      return { ok: false, why: notConnected(drive) };
    }
    let line: ReturnType<typeof mountLineOf>;
    try {
      line = mountLineOf((i.mountTable ?? defaultMountTable)(), mount);
    } catch {
      return { ok: false, why: 'the mount table could not be read' };
    }
    if (!line) return { ok: false, why: notConnected(drive) };
    if (!DRIVE_FSTYPES.includes(line.fstype)) return { ok: false, why: `a ${line.fstype || 'unknown'} drive is refused (only local apfs, hfs, exfat or msdos)` };
    if (!line.opts.includes('local')) return { ok: false, why: 'a network drive is refused' };
    if (line.opts.includes('read-only') || line.opts.includes('rdonly')) return { ok: false, why: 'the drive is read-only' };
    fstype = line.fstype;
  } else {
    return { ok: false, why: 'a write root lies strictly inside your home folder or on a drive under /Volumes' };
  }
  const s = stat(real);
  return { ok: true, real, dev: s.dev, ino: s.ino, mount, fstype, drive };
}

export function pinWriteRoot(env: string, value: string, i: PlaceInput): { ok: true; pin: WriteRootPin; drive: string | null } | { ok: false; why: string } {
  const r = checkWriteRootPlace(value, i);
  if (!r.ok) return r;
  return { ok: true, pin: { env, real: r.real, dev: r.dev, ino: r.ino, mount: r.mount, fstype: r.fstype }, drive: r.drive };
}

/** The spawn-time check of one pin against the override's current value. null = it holds; otherwise the readable reason. */
export function verifyWriteRootPin(pin: WriteRootPin, value: string | undefined, i: PlaceInput): string | null {
  if (value === undefined) return `its folder setting (${pin.env}) is gone: set it up again in Mods`;
  let st: fs.Stats;
  try {
    st = fs.lstatSync(pin.real);
  } catch {
    return pin.mount !== '/' ? notConnected(path.basename(pin.mount)) : "its folder can't be found: allow its card in the stack once it's back";
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return 'its folder was replaced by a link or a file: allow its card in the stack after checking it';
  let realNow: string;
  try {
    realNow = fs.realpathSync.native(value);
  } catch {
    return "its folder can't be found: allow its card in the stack once it's back";
  }
  if (realNow !== pin.real || fs.realpathSync.native(pin.real) !== pin.real) return 'its folder now points somewhere else: allow its card in the stack after checking it';
  const place = checkWriteRootPlace(value, i);
  if (!place.ok) return place.why;
  if (place.dev !== pin.dev || place.ino !== pin.ino || place.mount !== pin.mount || place.fstype !== pin.fstype) return pin.mount !== '/' ? reconnected(path.basename(pin.mount)) : 'its folder was replaced: approve again';
  return null;
}

/** A remote URL whose userinfo would print a secret (a password, or any userinfo on an http(s)/ftp URL). */
export function urlCarriesSecret(url: string): boolean {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)@/i.exec(url.trim());
  if (!m) return false;
  const scheme = m[1]!.toLowerCase();
  if (m[2]!.includes(':')) return true;
  return scheme === 'http' || scheme === 'https' || scheme === 'ftp' || scheme === 'ftps';
}

/**
 * The remote URLs (and insteadOf rewrites) of a write root, read UNSANDBOXED by the kernel with git's hooks and
 * fsmonitor off. Returns the offending remote names (empty = none carries a secret).
 */
export function remoteUserinfo(root: string, git: string, env: Readonly<Record<string, string>> = {}): string[] {
  let out = '';
  try {
    out = execFileSync(git, ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'config', '--includes', '--get-regexp', '^(remote\\..*\\.(url|pushurl)|url\\..*\\.(insteadof|pushinsteadof))$'], { encoding: 'utf8', timeout: 10_000, env: { PATH: '/usr/bin:/bin', HOME: env.HOME ?? '/nonexistent', GIT_TERMINAL_PROMPT: '0', ...env }, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    // exit 1 = no such key (no remote): nothing to refuse
    if ((e as { status?: number }).status === 1) return [];
    return ['(the remotes could not be read)'];
  }
  const bad: string[] = [];
  for (const line of out.split('\n')) {
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    const key = line.slice(0, sp);
    const value = line.slice(sp + 1);
    // url.<base>.insteadOf: the BASE (in the key) is what git uses
    const url = /^url\./i.test(key) ? key.replace(/^url\./i, '').replace(/\.(push)?insteadof$/i, '') : value;
    if (urlCarriesSecret(url)) bad.push(key.replace(/\.(url|pushurl)$/i, '').replace(/^remote\./i, ''));
  }
  return [...new Set(bad)];
}

/* ── the card (Aegis condition 7, addendum condition 11) ─────────────────── */

export const WRITES_ONLY_LINE = "your sessions can't write these folders directly; only this server can, through its tools";
export const writesLine = (real: string, env: string): string => `can change files in ${real} (the folder ${env} names)`;
/** two lines (Mika): what it uses, then what runs */
export const credentialLines = (roots: readonly string[], keychain: boolean): string[] => [`uses your git sign-in (ssh agent${keychain ? ', keychain' : ''}) to pull and push ${roots.join(', ')}`, 'first-party mod: what runs is the command shown above'];
export const obsidianLine = (root: string): string => `this server can change your Obsidian plugins (${path.join(root, '.obsidian', 'plugins')}), and Obsidian runs them as code; a git pull can update them`;
export const driveLine = (name: string): string => `on drive ${name}: if you eject and reconnect it, you'll be asked to allow this again`;

export interface GrantPlan {
  pins: WriteRootPin[];
  drives: Array<{ env: string; drive: string; fstype: string }>;
  credentials: Array<'git'>;
  /** card lines, in order; never names only: every path in full */
  lines: string[];
}

/**
 * What an allow would grant for a launch: a pin per declared writeEnv the launch sets (each place-checked: a refusal
 * throws, so the card is never raised), and `git` credentials only for a first-party mod that declares them and whose
 * write roots carry no secret in a remote URL. The lines are what the card shows.
 */
/**
 * Aegis review N4: does the human's git config name the macOS keychain helper (the card says "keychain" only then)?
 * Read unsandboxed by the kernel, global and system scopes, like the push snapshot.
 */
export function hasKeychainHelper(userHome: string, git = '/usr/bin/git'): boolean {
  try {
    const out = execFileSync(git, ['config', '--get-all', 'credential.helper'], { encoding: 'utf8', timeout: 5_000, cwd: userHome, env: { PATH: '/usr/bin:/bin', HOME: userHome, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').some((l) => /(^|[\s/])(git-credential-)?osxkeychain(\s|$)/.test(l.trim()));
  } catch {
    return false;
  }
}

/**
 * Aegis review N8: the place input at the CARD: the write denies every session gets whatever its folder (the Gnomon
 * home, ~/.claude, credentials, persistence; computed with a folder inside the read-denied Gnomon home, which adds
 * none of its own) and the daemon's TMPDIR. A session's own roots are checked again at every spawn (I3).
 */
export function cardPlace(userHome: string, gnomonHome: string, tmpdir?: string): PlaceInput {
  const p = buildSessionPolicy({ home: gnomonHome, cwd: path.join(gnomonHome, 'sessions', 'card-check'), userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null });
  const denyWrite = p.denyWrite.filter((d) => !within(d.path, path.join(gnomonHome, 'sessions', 'card-check')) && d.path !== path.join(gnomonHome, 'sessions', 'card-check'));
  return { userHome, gnomonHome, denyWrite, ...(tmpdir ? { tmpdir } : {}) };
}

export function planGrant(i: { writeEnv: readonly string[]; credentials: readonly string[]; tier: string | undefined; env: Readonly<Record<string, string>>; place: PlaceInput; git?: string; remotes?: (root: string) => string[]; keychain?: boolean }): GrantPlan {
  const pins: WriteRootPin[] = [];
  const drives: GrantPlan['drives'] = [];
  const lines: string[] = [];
  for (const name of i.writeEnv) {
    const v = i.env[name];
    if (v === undefined) continue;
    const r = pinWriteRoot(name, v, i.place);
    if (!r.ok) throw new TypeError(`mcp config: write root ${name}: ${r.why}`);
    pins.push(r.pin);
    lines.push(writesLine(r.pin.real, name));
    if (r.drive) {
      drives.push({ env: name, drive: r.drive, fstype: r.pin.fstype });
      lines.push(driveLine(r.drive));
    }
    if (fs.existsSync(path.join(r.pin.real, '.obsidian'))) lines.push(obsidianLine(r.pin.real));
  }
  if (pins.length) lines.push(WRITES_ONLY_LINE);
  let credentials: Array<'git'> = [];
  if (i.tier === 'first-party' && i.credentials.includes('git') && pins.length) {
    const bad = pins.flatMap((p) => (i.remotes ?? ((root: string) => remoteUserinfo(root, i.git ?? '/usr/bin/git', { HOME: i.place.userHome })))(p.real));
    if (bad.length) lines.push(`git sign-in not given: remote ${bad.join(', ')} has a password or token in its URL; remove it there to allow sign-in`);
    else {
      credentials = ['git'];
      lines.push(...credentialLines(pins.map((p) => p.real), i.keychain ?? hasKeychainHelper(i.place.userHome, i.git)));
    }
  }
  return { pins, drives, credentials, lines };
}
