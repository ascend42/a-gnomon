/**
 * @symbol #mod-mcp-relay
 *
 * A relayed mod server's stderr (T-2026-11-28 real-server probe, item 5). Before, the relay spawned with stderr
 * ignored, so a server's own diagnostics (neurons' "push failed" / "pull failed", an EPERM's cause) were lost.
 *
 *   - drained continuously from the first byte (the pipe never fills, so a server spamming stderr never blocks);
 *   - every line is redacted before it is kept anywhere: URL userinfo (`https://user:token@host` → `https://***@host`)
 *     and every value the kernel set in the server's env (its launch env: the kernel knows those may be secret);
 *   - a bounded ring per server (the last RELAY_STDERR_LIMITS.ringLines lines inside ringBytes) feeds a SHORT tail
 *     (tailChars) on the `mcp.relay.failed` event: names and short text only, never an env value;
 *   - the full redacted stream goes to `<home>/logs/mcp-relay/<hsidShort>/<server>.log` (0600 in 0700 dirs). The Gnomon
 *     home is read-denied to every session and every mod server profile, so no session reads it. The file is capped
 *     at fileBytes per server per session (then one marker line, and the rest is only counted), and only the newest
 *     keptSessions session dirs are kept, so a spamming server can never fill the disk.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable } from 'node:stream';

export const RELAY_STDERR_LIMITS = Object.freeze({
  ringLines: 50,
  ringBytes: 8 * 1024,
  /** one line kept at most this long (a longer one, or a run with no newline, is cut) */
  lineBytes: 1024,
  /** the tail on an mcp.relay.failed event */
  tailChars: 400,
  /** the per-session file, per server */
  fileBytes: 256 * 1024,
  /** session dirs kept under <home>/logs/mcp-relay (the oldest go first) */
  keptSessions: 20,
});

const SECRET_MIN = 6;
/** at least this much is carried across a forced cut (a URL's userinfo is matched whole) */
const CARRY_MIN = 512;
// (the scheme is bounded: unbounded, `[a-z][a-z0-9+.-]*` re-scanned the rest of the line from every letter, so a
// 1 KiB line of letters cost about 500k steps and an 8 MiB stderr spam took seconds to drain (CI, PR #152); real
// schemes are short, RFC 3986 names none past 32)
const USERINFO = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@]+@/gi;

/** A line as it may be kept: URL userinfo and every known secret value replaced. */
export function redactStderr(line: string, secrets: readonly string[]): string {
  // (no '://' in the line, no URL userinfo to find: the scan is skipped)
  let out = line.includes('://') ? line.replace(USERINFO, '$1***@') : line;
  for (const v of secrets) if (v.length >= SECRET_MIN) out = out.split(v).join('***');
  return out;
}

const dirName = (hsidShort: string): string => hsidShort.replace(/[^A-Za-z0-9_.-]/g, '_');

/**
 * The per-session dir of the relay logs; the oldest beyond keptSessions are removed, but never the dir of a session
 * still live (`live`: their short hsids; Aegis nit), so a long session's log is never deleted under it.
 */
export function relayStderrDir(home: string, hsidShort: string, live: readonly string[] = []): string {
  const root = path.join(home, 'logs', 'mcp-relay');
  const dir = path.join(root, dirName(hsidShort));
  const keep = new Set([dirName(hsidShort), ...live.map(dirName)]);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const all = fs.readdirSync(root).map((n) => ({ n, t: fs.statSync(path.join(root, n)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const old of all.slice(RELAY_STDERR_LIMITS.keptSessions)) if (!keep.has(old.n)) fs.rmSync(path.join(root, old.n), { recursive: true, force: true });
  } catch {
    /* best effort: the ring still works without the file */
  }
  return dir;
}

const cut = (s: string, bytes: number): string => (Buffer.byteLength(s, 'utf8') <= bytes ? s : `${Buffer.from(s, 'utf8').subarray(0, bytes).toString('utf8').replace(/�$/, '')}…`);

export class RelayStderr {
  readonly #secrets: readonly string[];
  /** Aegis nit: carried across a forced cut, so a secret or a URL's userinfo is never split in two unredacted */
  readonly #carry: number;
  readonly #file: string | null;
  #fd: number | null = null;
  #written = 0;
  #capped = false;
  #ring: string[] = [];
  #ringBytes = 0;
  #partial = '';
  /** bytes read in all (a spamming server is visible by count, not by content) */
  bytes = 0;

  /** T-2026-11-29-008: the write roots (env name and path) a denied write is matched against, on the RAW line */
  readonly #roots: ReadonlyArray<{ env: string; path: string }>;
  #denied: string | null = null;

  constructor(o: { file: string | null; secrets: readonly string[]; writeRoots?: ReadonlyArray<{ env: string; path: string }> }) {
    this.#file = o.file;
    this.#roots = (o.writeRoots ?? []).filter((r) => r.path.length >= 4);
    this.#secrets = [...new Set(o.secrets.filter((v) => typeof v === 'string' && v.length >= SECRET_MIN))].sort((a, b) => b.length - a.length);
    this.#carry = Math.max(CARRY_MIN, (this.#secrets[0]?.length ?? 0) - 1);
  }

  /** Drain this child's stderr from now on (never paused). */
  attach(stream: Readable | null | undefined): void {
    if (!stream) return;
    stream.setEncoding('utf8');
    stream.on('data', (d: string) => this.take(d));
    stream.on('end', () => this.flush());
    stream.on('error', () => undefined);
  }

  take(d: string): void {
    this.bytes += Buffer.byteLength(d, 'utf8');
    this.#partial += d;
    let nl: number;
    while ((nl = this.#partial.indexOf('\n')) >= 0) {
      this.#line(this.#partial.slice(0, nl));
      this.#partial = this.#partial.slice(nl + 1);
    }
    // a run with no newline never grows without bound: it is kept as a cut line. Redacted BEFORE the cut, and the
    // last #carry characters go forward, so a secret straddling the cut is still whole when it is matched (Aegis nit)
    if (this.#partial.length > RELAY_STDERR_LIMITS.lineBytes * 4) {
      this.#watch(this.#partial);
      const red = redactStderr(this.#partial, this.#secrets);
      const at = Math.max(0, red.length - this.#carry);
      this.#line(red.slice(0, at));
      this.#partial = red.slice(at);
    }
  }

  /** The unterminated rest, as a line (the stream ended). */
  flush(): void {
    if (this.#partial) this.#line(this.#partial);
    this.#partial = '';
  }

  /**
   * T-2026-11-29-008: an EPERM / EACCES / "operation not permitted" naming a path under one of the server's write roots
   * marks the stream write-denied (the env NAME is kept, never the path): the row says "can't write its vault folder".
   * Read on the raw line, since redaction replaces the root's own value.
   */
  #watch(raw: string): void {
    if (this.#denied !== null || !this.#roots.length || !/\b(EPERM|EACCES)\b|operation not permitted|permission denied/i.test(raw)) return;
    this.#denied = this.#roots.find((r) => raw.includes(r.path))?.env ?? null;
  }

  /** The env name of the write root a denied write named, or null. */
  writeDenied(): string | null {
    return this.#denied;
  }

  #line(raw: string): void {
    this.#watch(raw);
    const line = cut(redactStderr(raw.replace(/\r$/, ''), this.#secrets), RELAY_STDERR_LIMITS.lineBytes);
    if (!line.trim()) return;
    this.#ring.push(line);
    this.#ringBytes += Buffer.byteLength(line, 'utf8');
    while (this.#ring.length > RELAY_STDERR_LIMITS.ringLines || this.#ringBytes > RELAY_STDERR_LIMITS.ringBytes) this.#ringBytes -= Buffer.byteLength(this.#ring.shift()!, 'utf8');
    this.#toFile(`${line}\n`);
  }

  #toFile(text: string): void {
    if (!this.#file || this.#capped) return;
    try {
      if (this.#fd === null) this.#fd = fs.openSync(this.#file, 'a', 0o600);
      const n = Buffer.byteLength(text, 'utf8');
      if (this.#written + n > RELAY_STDERR_LIMITS.fileBytes) {
        this.#capped = true;
        fs.writeSync(this.#fd, `[gnomon: stderr past ${RELAY_STDERR_LIMITS.fileBytes} bytes is not kept for this session]\n`);
        return;
      }
      fs.writeSync(this.#fd, text);
      this.#written += n;
    } catch {
      this.#capped = true; // a write that fails stops the file; the ring goes on
    }
  }

  /** The last lines, joined, at most `chars` from the end (redacted already). '' when nothing was written. */
  tail(chars: number = RELAY_STDERR_LIMITS.tailChars): string {
    const all = this.#ring.join(' | ');
    return all.length <= chars ? all : `…${all.slice(all.length - chars + 1)}`;
  }

  lines(): readonly string[] {
    return [...this.#ring];
  }

  close(): void {
    this.flush();
    if (this.#fd !== null) {
      try {
        fs.closeSync(this.#fd);
      } catch {
        /* closed */
      }
    }
    this.#fd = null;
  }
}

/** The private events file of the relay (its rows WITH their stderr tails), and its cap before one rotation. */
export const RELAY_EVENTS_FILE = 'relay-events.jsonl';
export const RELAY_EVENTS_MAX_BYTES = 1024 * 1024;

/**
 * Aegis follow-up (where daemon stderr goes): the daemon's events go to its stderr, which the app appends to
 * ~/Library/Logs/Gnomon/kernel.log (0600, but outside the Gnomon home, so not read-denied to a session). So an event's
 * stderr tail never goes there: the whole row is appended to `<home>/logs/mcp-relay/relay-events.jsonl` (0600 in 0700,
 * read-denied to every session with the rest of the home; one rotation to `.1` past RELAY_EVENTS_MAX_BYTES), and the
 * event sent on is the same row with `stderr` replaced by `stderrKept: true`. Never throws.
 */
export function keepRelayEvent(home: string, row: Record<string, unknown>): Record<string, unknown> {
  if (typeof row.stderr !== 'string') return row;
  try {
    const dir = path.join(home, 'logs', 'mcp-relay');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = path.join(dir, RELAY_EVENTS_FILE);
    try {
      if (fs.statSync(f).size > RELAY_EVENTS_MAX_BYTES) fs.renameSync(f, `${f}.1`);
    } catch {
      /* absent */
    }
    const fd = fs.openSync(f, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    /* best effort: the event still goes on, without its text */
  }
  const { stderr: _kept, ...rest } = row;
  return { ...rest, stderrKept: true };
}
