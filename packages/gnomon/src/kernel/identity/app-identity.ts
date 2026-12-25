/**
 * @symbol #identity
 *
 * #identity app identity (app key build design, section 2.5 and section 5 "Helper (2a)", spec §3.11 #app-link): the
 * kernel's side of `gnomon-helper app-check`, the one-shot child that tells which signed program is on an app's socket.
 *
 * The kernel accepts an app connection, then: `start` spawns the pinned helper with the accepted socket as fd 3 (stdio
 * index 3; the helper never reads it) and its own stdin/stdout as the request channel. It then asks check A (`a`, after
 * the app's `hello`) and check B (`b`, after the app's signed answer). B reads the peer token again: the kernel accepts
 * only when A and B name the same process id and process version (`sameProgram`). `close` always ends the child.
 *
 * Check A's reply is held to the helper's closed set (a refusal names its `why`); check B is only a pid and a version.
 * A check that cannot run is `unavailable` (the kernel answers UNAVAILABLE, never AUTH refused): the helper's protocol
 * error, a missing socket, a timeout, a child that died. A refusal is `refused`. The mirror of the helper's rule is
 * AppIdentity.swift (appCheckVerdict); the reply shape is its AppCheckSession.answer.
 *
 * The socket: Node stops reading a socket that was passed in stdio, so `start` calls `socket.resume()` after the spawn
 * (probe P1). The caller must attach its own 'data' listener BEFORE calling `start`, or bytes read while nothing listens
 * are lost. Nothing here reads the socket's data.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type * as net from 'node:net';
import { HELPER_OP_MIN, helperEnv, versionAtLeast, type PinnedHelper } from './helper.js';

/** The helper's `why` for a refused check A (the closed set; AppIdentity.swift AppCheckRefusal). A check that cannot run (an unreadable cdhash included) is never one of these: it is `unavailable`. */
export const APP_CHECK_REFUSAL_WHYS = ['ad-hoc', 'no-team', 'bad-team', 'bad-identifier', 'requirement-failed'] as const;
export type AppCheckRefusalWhy = (typeof APP_CHECK_REFUSAL_WHYS)[number];
/** Why a check could not run (the kernel's UNAVAILABLE). */
export type AppCheckUnavailableWhy = 'helper-unavailable' | 'spawn' | 'timeout' | 'protocol' | 'exited';

/** Per-request time limits. Check A reads the code signature (0.2 to 0.7 s on a large bundle, probe P5); B is a token read. */
export const APP_CHECK_A_TIMEOUT_MS = 5_000;
export const APP_CHECK_B_TIMEOUT_MS = 1_000;
/** How long the asynchronous running-process check of the child may take before it counts as a refusal. */
export const APP_CHECK_VERIFY_TIMEOUT_MS = 5_000;
/** The child never lives past this, whatever the caller does (the sign-in time is at most 120 s). */
export const APP_CHECK_LIFETIME_MS = 150_000;

/** What check A says about the peer (the same fields the grant's binding is compared with). */
export interface AppPeer {
  readonly pid: number;
  readonly pidVersion: number;
  readonly teamId: string;
  readonly identifier: string;
  readonly profile: 'developer-id' | 'development';
  readonly cdhash: string;
  /** From the signed bundle's Info.plist; null when absent. Never from the app's messages. */
  readonly version: string | null;
}

export type AppCheckAOutcome =
  | { ok: true; peer: AppPeer }
  | { ok: false; kind: 'refused'; why: AppCheckRefusalWhy; pid: number; pidVersion: number }
  | { ok: false; kind: 'unavailable'; why: AppCheckUnavailableWhy };

/** Check B: the same program as check A (`ok`), a different process id or version (`program-changed`: a swap), or it could not run. */
export type AppCheckBOutcome =
  | { ok: true; pid: number; pidVersion: number }
  | { ok: false; kind: 'program-changed'; pid: number; pidVersion: number }
  | { ok: false; kind: 'unavailable'; why: AppCheckUnavailableWhy };

export type AppCheckStart = { ok: true; check: AppCheck } | { ok: false; kind: 'helper-too-old'; version: string | undefined } | { ok: false; kind: 'unavailable'; why: AppCheckUnavailableWhy };

/** Check B against check A: the same process id and the same process version, or the program changed (a swap). */
export function sameProgram(a: { pid: number; pidVersion: number }, b: { pid: number; pidVersion: number }): boolean {
  return a.pid === b.pid && a.pidVersion === b.pidVersion;
}

export interface AppCheckStartOptions {
  /** The pinned helper; re-checked before the spawn, and the running child is verified by pid (the same as `serve`). */
  readonly pin: PinnedHelper;
  /** The helper version the kernel's running `serve` child reported (`info`); an older helper has no app-check. */
  readonly helperVersion: string | undefined;
  /** The accepted app socket (fd 3 in the child). */
  readonly socket: net.Socket;
  /** Test seam: the spawn (default child_process.spawn). */
  readonly spawnFn?: typeof spawn;
  readonly aTimeoutMs?: number;
  readonly bTimeoutMs?: number;
  readonly lifetimeMs?: number;
}

/** The asynchronous start: the same options, plus the verification's own time limit and an abort signal. */
export interface AppCheckStartAsyncOptions extends AppCheckStartOptions {
  /** How long the running child's code-signature check may take (default APP_CHECK_VERIFY_TIMEOUT_MS). */
  readonly verifyTimeoutMs?: number;
  /** Ends the start, and the child with it, at any point before the check is returned. */
  readonly signal?: AbortSignal;
}

/** One conversation with one `app-check` child: A once, then B once, then `close`. */
export class AppCheck {
  readonly #child: ChildProcess;
  readonly #aMs: number;
  readonly #bMs: number;
  #buf = '';
  #waiting: { id: number; resolve: (a: Asked) => void; timer: NodeJS.Timeout } | null = null;
  #nextId = 1;
  #alive = true;
  #lifetime: NodeJS.Timeout;
  #step: 'a' | 'b' | 'done' = 'a';
  /** what check A named (pass or refusal): check B must name the same process id and version */
  #named: { pid: number; pidVersion: number } | null = null;

  private constructor(child: ChildProcess, o: { aTimeoutMs: number; bTimeoutMs: number; lifetimeMs: number }) {
    this.#child = child;
    this.#aMs = o.aTimeoutMs;
    this.#bMs = o.bTimeoutMs;
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => this.#onData(d));
    child.stderr!.on('data', () => undefined); // drained, never logged (it could carry anything)
    child.stdin!.on('error', () => undefined);
    child.on('exit', () => this.#gone());
    child.on('error', () => this.#gone());
    this.#lifetime = setTimeout(() => this.close(), o.lifetimeMs);
    this.#lifetime.unref();
  }

  /**
   * Spawn the check child and verify it. Refuses an older helper before anything is spawned (`helper-too-old`). The
   * caller must hold its socket's data listener already (see the module comment).
   */
  static start(o: AppCheckStartOptions): AppCheckStart {
    if (!versionAtLeast(o.helperVersion, HELPER_OP_MIN['app-check'] as string)) return { ok: false, kind: 'helper-too-old', version: o.helperVersion };
    try {
      o.pin.recheck();
    } catch {
      return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    }
    const spawnFn = o.spawnFn ?? spawn;
    let child: ChildProcess;
    try {
      child = spawnFn(o.pin.exe, ['app-check'], { stdio: ['pipe', 'pipe', 'pipe', o.socket], env: helperEnv(), windowsHide: true });
    } catch {
      return { ok: false, kind: 'unavailable', why: 'spawn' };
    }
    // a failed spawn emits its error on the next tick (EAGAIN, EMFILE, ENOENT): with no listener that is an uncaught error
    child.on('error', () => undefined);
    // Node stopped reading the socket when it went into the child's stdio: take it back for the handshake (probe P1)
    o.socket.resume();
    if (typeof child.pid !== 'number') {
      child.kill('SIGKILL');
      return { ok: false, kind: 'unavailable', why: 'spawn' };
    }
    try {
      o.pin.verifier.verifyRunning(child.pid);
    } catch {
      child.kill('SIGKILL');
      return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    }
    if (child.exitCode !== null || child.signalCode !== null) return { ok: false, kind: 'unavailable', why: 'exited' };
    const check = new AppCheck(child, {
      aTimeoutMs: o.aTimeoutMs ?? APP_CHECK_A_TIMEOUT_MS,
      bTimeoutMs: o.bTimeoutMs ?? APP_CHECK_B_TIMEOUT_MS,
      lifetimeMs: o.lifetimeMs ?? APP_CHECK_LIFETIME_MS,
    });
    return { ok: true, check };
  }

  /**
   * The same start, without blocking the main thread on the running-process check (the code-signature check of the child
   * runs as an asynchronous codesign). Check A is not asked until this resolves ok. A verification that fails, times out or
   * is aborted kills the child and the check, and resolves unavailable. Aborting `signal` at any point ends the start the
   * same way, and the child is never left running.
   */
  static async startAsync(o: AppCheckStartAsyncOptions): Promise<AppCheckStart> {
    if (!versionAtLeast(o.helperVersion, HELPER_OP_MIN['app-check'] as string)) return { ok: false, kind: 'helper-too-old', version: o.helperVersion };
    if (o.signal?.aborted) return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    try {
      o.pin.recheck();
    } catch {
      return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    }
    const spawnFn = o.spawnFn ?? spawn;
    let child: ChildProcess;
    try {
      child = spawnFn(o.pin.exe, ['app-check'], { stdio: ['pipe', 'pipe', 'pipe', o.socket], env: helperEnv(), windowsHide: true });
    } catch {
      return { ok: false, kind: 'unavailable', why: 'spawn' };
    }
    // a failed spawn emits its error on the next tick (EAGAIN, EMFILE, ENOENT): with no listener that is an uncaught error
    child.on('error', () => undefined);
    o.socket.resume();
    if (typeof child.pid !== 'number') {
      child.kill('SIGKILL');
      return { ok: false, kind: 'unavailable', why: 'spawn' };
    }
    const pid = child.pid;
    const ac = new AbortController();
    const abort = (): void => {
      ac.abort();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    o.signal?.addEventListener('abort', abort, { once: true });
    const verifyMs = o.verifyTimeoutMs ?? APP_CHECK_VERIFY_TIMEOUT_MS;
    // the start enforces its own limit: a verifier that ignores its signal cannot hold the start past it
    const timer = setTimeout(abort, verifyMs);
    try {
      const refused = new Promise<never>((_, reject) => {
        ac.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      await Promise.race([o.pin.verifier.verifyRunningAsync(pid, { timeoutMs: verifyMs, signal: ac.signal }), refused]);
      if (o.signal?.aborted || ac.signal.aborted) throw new Error('aborted');
    } catch {
      abort();
      return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', abort);
    }
    if (child.exitCode !== null || child.signalCode !== null) return { ok: false, kind: 'unavailable', why: 'exited' };
    const check = new AppCheck(child, {
      aTimeoutMs: o.aTimeoutMs ?? APP_CHECK_A_TIMEOUT_MS,
      bTimeoutMs: o.bTimeoutMs ?? APP_CHECK_B_TIMEOUT_MS,
      lifetimeMs: o.lifetimeMs ?? APP_CHECK_LIFETIME_MS,
    });
    return { ok: true, check };
  }

  /** Check A: the peer's code. Only once, and before B. */
  async a(): Promise<AppCheckAOutcome> {
    if (this.#step !== 'a') return { ok: false, kind: 'unavailable', why: 'protocol' };
    this.#step = 'b';
    const got = await this.#ask('app.check.a', this.#aMs);
    if (got.kind !== 'reply') {
      this.close();
      return { ok: false, kind: 'unavailable', why: got.kind === 'timeout' ? 'timeout' : got.kind === 'exited' ? 'exited' : 'protocol' };
    }
    const r = parseCheckA(got.value);
    if (typeof r === 'object') this.#named = r.ok ? { pid: r.peer.pid, pidVersion: r.peer.pidVersion } : { pid: r.pid, pidVersion: r.pidVersion };
    if (r === 'helper-error') {
      this.close();
      return { ok: false, kind: 'unavailable', why: 'helper-unavailable' };
    }
    if (r === 'protocol') {
      this.close();
      return { ok: false, kind: 'unavailable', why: 'protocol' };
    }
    if (!r.ok) return { ok: false, kind: 'refused', why: r.why, pid: r.pid, pidVersion: r.pidVersion };
    return { ok: true, peer: r.peer };
  }

  /** Check B: the peer token again. Only after A, and the child ends with it. */
  async b(): Promise<AppCheckBOutcome> {
    if (this.#step !== 'b') return { ok: false, kind: 'unavailable', why: 'protocol' };
    this.#step = 'done';
    const got = await this.#ask('app.check.b', this.#bMs);
    this.close();
    if (got.kind !== 'reply') return { ok: false, kind: 'unavailable', why: got.kind === 'timeout' ? 'timeout' : got.kind === 'exited' ? 'exited' : 'protocol' };
    const c = got.value.check as Record<string, unknown> | undefined;
    if (got.value.ok !== true || !c || c.ok !== true || !isPid(c.pid) || !isPidVersion(c.pidVersion)) return { ok: false, kind: 'unavailable', why: 'protocol' };
    if (!this.#named || !sameProgram(this.#named, { pid: c.pid, pidVersion: c.pidVersion })) return { ok: false, kind: 'program-changed', pid: c.pid, pidVersion: c.pidVersion };
    return { ok: true, pid: c.pid, pidVersion: c.pidVersion };
  }

  /** Always end the child (SIGKILL when it has not exited). Idempotent. */
  close(): void {
    clearTimeout(this.#lifetime);
    this.#gone();
    if (this.#child.exitCode === null && this.#child.signalCode === null) this.#child.kill('SIGKILL');
  }

  get alive(): boolean {
    return this.#alive;
  }

  /** The child's process id (undefined only if the spawn gave none, which start refuses). */
  get pid(): number | undefined {
    return this.#child.pid;
  }

  #gone(): void {
    if (!this.#alive) return;
    this.#alive = false;
    if (this.#waiting) {
      clearTimeout(this.#waiting.timer);
      this.#waiting.resolve({ kind: 'exited' });
      this.#waiting = null;
    }
  }

  #ask(op: string, timeoutMs: number): Promise<Asked> {
    if (!this.#alive) return Promise.resolve({ kind: 'exited' });
    const id = this.#nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting = null;
        resolve({ kind: 'timeout' });
        this.close();
      }, timeoutMs);
      this.#waiting = { id, resolve, timer };
      this.#child.stdin!.write(`${JSON.stringify({ id, op })}\n`);
    });
  }

  #onData(d: string): void {
    this.#buf += d;
    let nl: number;
    while ((nl = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + 1);
      const w = this.#waiting;
      if (!w || line.trim() === '') continue;
      clearTimeout(w.timer);
      this.#waiting = null;
      w.resolve(parseLine(line, w.id));
    }
    if (this.#buf.length > 1 << 20) this.close(); // an unbounded line is never an answer
  }
}

/** One answer from the child: a reply object, or why there is none. */
type Asked = { kind: 'reply'; value: Record<string, unknown> } | { kind: 'timeout' } | { kind: 'exited' } | { kind: 'protocol' };

function parseLine(line: string, id: number): Asked {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { kind: 'protocol' };
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { kind: 'protocol' };
  const o = v as Record<string, unknown>;
  if (o.id !== id) return { kind: 'protocol' };
  return { kind: 'reply', value: o };
}

const TEAM = /^[A-Z0-9]{10}$/;
const IDENTIFIER = /^[A-Za-z0-9.-]{1,128}$/;
const CDHASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
const isPid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 1;
const isPidVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Read a check A reply: the identity, a refusal, or a protocol error. `unavailable` = the reply is not a check A at all;
 * `unavailable-helper` = the helper answered an error (it could not run the check, or refused this caller).
 */
function parseCheckA(o: Record<string, unknown>): { ok: true; peer: AppPeer } | { ok: false; why: AppCheckRefusalWhy; pid: number; pidVersion: number } | 'helper-error' | 'protocol' {
  if (o.ok !== true) return 'helper-error'; // the helper could not run the check, or refused this caller (a protocol error)
  const c = o.check as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object') return 'protocol';
  if (!isPid(c.pid) || !isPidVersion(c.pidVersion)) return 'protocol';
  if (c.ok === false) {
    if (!(APP_CHECK_REFUSAL_WHYS as readonly unknown[]).includes(c.why)) return 'protocol';
    return { ok: false, why: c.why as AppCheckRefusalWhy, pid: c.pid, pidVersion: c.pidVersion };
  }
  if (c.ok !== true) return 'protocol';
  const version = c.version === null ? null : typeof c.version === 'string' && VERSION.test(c.version) ? c.version : undefined;
  if (typeof c.teamId !== 'string' || !TEAM.test(c.teamId) || typeof c.identifier !== 'string' || !IDENTIFIER.test(c.identifier)) return 'protocol';
  if (c.profile !== 'developer-id' && c.profile !== 'development') return 'protocol';
  if (typeof c.cdhash !== 'string' || !CDHASH.test(c.cdhash) || version === undefined) return 'protocol';
  return { ok: true, peer: { pid: c.pid, pidVersion: c.pidVersion, teamId: c.teamId, identifier: c.identifier, profile: c.profile, cdhash: c.cdhash, version } };
}
