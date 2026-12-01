/**
 * @symbol #mod-mcp-relay
 *
 * Founder TD (Constellation listens on a random port, `CONSTELLATION_PORT=0`, and records it in its
 * `connection.json`): a manifest's `requires.loopback` entry `{fromFile, key}` names the port by file. The kernel reads
 * that file UNSANDBOXED at relay spawn, so the read is narrow and fails closed:
 *   - the path is fixed: `<OS app-data dir>/<fromFile>` (macOS `~/Library/Application Support`), `fromFile` re-checked
 *     here (checkLoopbackFromFile: 1..4 plain segments, no `.`/`..`, no dot file);
 *   - every directory below the app-data dir and the file itself are lstat'd: no symlink anywhere, directories are
 *     directories, everything is owned by the uid;
 *   - the file is a regular file of at most LOOPBACK_FILE_MAX_BYTES, opened O_NOFOLLOW and fstat'd again (same dev and
 *     inode as the lstat, so a swap between the two is refused);
 *   - the JSON's own `key` holds an integer port 1024..65535.
 * Anything else is a refusal with a reason (the relay reports it, `mcp.relay.refused{what:'loopback'}`), and the server
 * gets no allow for that entry. The port is never cached: it is read at each spawn.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkLoopbackFileKey, checkLoopbackFromFile, loopbackFileWord, type ManifestLoopbackFile } from '../manifest/manifest.js';
import { LOOPBACK_FILE_PORT_MAX, LOOPBACK_FILE_PORT_MIN } from '../../platform/darwin/mod-mcp-sbpl.js';

/** The file's size cap (Constellation's connection.json is about 200 bytes). */
export const LOOPBACK_FILE_MAX_BYTES = 4096;

export type LoopbackFileResult = { ok: true; port: number; file: string } | { ok: false; file: string; why: string };

/** The OS app-data dir a loopback file is relative to (the relay is darwin-only; the others are for completeness). */
export function appDataDirOf(userHome: string, platform: string = process.platform, env: Readonly<Record<string, string | undefined>> = {}): string {
  if (platform === 'darwin') return path.join(userHome, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA ?? path.join(userHome, 'AppData', 'Roaming');
  return env.XDG_DATA_HOME ?? path.join(userHome, '.local', 'share');
}

/**
 * Read one loopback file's port. `base` is the app-data dir (appDataDirOf); `uid` defaults to the daemon's own.
 * Never throws.
 */
export function readLoopbackFilePort(base: string, entry: ManifestLoopbackFile, opts: { uid?: number } = {}): LoopbackFileResult {
  const bad = checkLoopbackFromFile(entry.fromFile) ?? checkLoopbackFileKey(entry.key);
  const file = path.join(base, ...String(entry.fromFile).split('/'));
  if (bad) return { ok: false, file, why: bad };
  const uid = opts.uid ?? process.getuid?.() ?? -1;
  const segs = entry.fromFile.split('/');
  // every directory below the app-data dir: a real directory of the uid (no symlink)
  let dir = base;
  for (const seg of segs.slice(0, -1)) {
    dir = path.join(dir, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(dir);
    } catch {
      return { ok: false, file, why: 'missing' };
    }
    if (st.isSymbolicLink()) return { ok: false, file, why: `symlink: ${seg}` };
    if (!st.isDirectory()) return { ok: false, file, why: `not a directory: ${seg}` };
    if (st.uid !== uid) return { ok: false, file, why: `not yours: ${seg}` };
  }
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(file);
  } catch {
    return { ok: false, file, why: 'missing' };
  }
  if (lst.isSymbolicLink()) return { ok: false, file, why: 'symlink' };
  if (!lst.isFile()) return { ok: false, file, why: 'not a regular file' };
  if (lst.uid !== uid) return { ok: false, file, why: 'not yours' };
  if (lst.size > LOOPBACK_FILE_MAX_BYTES) return { ok: false, file, why: `larger than ${LOOPBACK_FILE_MAX_BYTES} bytes` };
  let text: string;
  let fd = -1;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    if (st.dev !== lst.dev || st.ino !== lst.ino || !st.isFile() || st.uid !== uid) return { ok: false, file, why: 'changed while read' };
    const buf = Buffer.alloc(LOOPBACK_FILE_MAX_BYTES + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (n > LOOPBACK_FILE_MAX_BYTES) return { ok: false, file, why: `larger than ${LOOPBACK_FILE_MAX_BYTES} bytes` };
    text = buf.subarray(0, n).toString('utf8');
  } catch {
    return { ok: false, file, why: 'unreadable' };
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, file, why: 'not JSON' };
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, entry.key)) return { ok: false, file, why: `no ${entry.key}` };
  const port = (v as Record<string, unknown>)[entry.key];
  if (typeof port !== 'number' || !Number.isInteger(port) || port < LOOPBACK_FILE_PORT_MIN || port > LOOPBACK_FILE_PORT_MAX) {
    return { ok: false, file, why: `${entry.key} is not a port ${LOOPBACK_FILE_PORT_MIN}..${LOOPBACK_FILE_PORT_MAX}` };
  }
  return { ok: true, port, file };
}

/** Every loopback file of a spec: the ports read, and one refusal line per entry that failed (its card word and why). */
export function loopbackFilePortsOf(base: string, entries: readonly ManifestLoopbackFile[] | undefined, opts: { uid?: number } = {}): { ports: number[]; refused: string[] } {
  const ports = new Set<number>();
  const refused: string[] = [];
  for (const e of entries ?? []) {
    const r = readLoopbackFilePort(base, e, opts);
    if (r.ok) ports.add(r.port);
    else refused.push(`${loopbackFileWord(e)}: ${r.why} (no loopback allow)`);
  }
  return { ports: [...ports].sort((a, b) => a - b), refused };
}
