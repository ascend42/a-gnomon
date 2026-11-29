/**
 * @symbol #mod-mcp-relay
 *
 * The SDK relay between a Claude session and its mods' MCP servers (T-2026-11-28-004; Aegis option (b) condition 5,
 * addendum condition 3; founder call TD-2026-11-28-361: every mod server goes on the relay). The session's mcp.json
 * names each mod server `{type:'sdk', name:<gm_…>}`; Claude Code sends its JSON-RPC as `control_request{mcp_message}`
 * and the supervisor hands those for THIS session's relayed names (mergeDeskMcp().relayed) to this class. The kernel
 * spawns each server itself, outside the session's process tree, under its own `mod-mcp` profile (#mod-mcp-sandbox).
 *
 * Rules (each one has its own test, test/mod-mcp-relay.test.ts):
 *   - JSON-RPC passes through raw, ids preserved; several requests per server may be outstanding and answers are
 *     routed by id, never in order (probe item 3: readOnlyHint tools run concurrently). Tool annotations pass
 *     unchanged (the result of tools/list is never rewritten);
 *   - exactly ONE answer per control request: the server's answer, a timeout error, a cancel, a crash, a refusal or a
 *     cap; a notification from claude is acknowledged as #kernel-mcp does;
 *   - the per-request timeout is MOD_MCP_RELAY_LIMITS.requestTimeoutMs (5 min: Claude Code has no practical limit of
 *     its own, probe item 2; neurons' longest operations are a git pull/push and a large ingest, well inside it; a
 *     wedged server is bounded). A timeout answers that request with an error, sends `notifications/cancelled` to the
 *     server and does NOT kill it. MCP_TOOL_TIMEOUT is NOT set in claude's env: it is process-wide, and the kernel's
 *     own SDK verbs (a push, a repo create) wait on a human's card inside a tools/call with no deadline;
 *   - `notifications/cancelled` from claude is forwarded to the server; that request is answered at once and any late
 *     answer for its id is dropped;
 *   - server → client: `notifications/tools/list_changed` is forwarded to claude (it takes effect, probe item 1);
 *     progress and logging notifications are dropped (claude drops them anyway); `roots/list` is answered by the relay
 *     with the session roots; every other server request (sampling, elicitation, …) gets a JSON-RPC error;
 *   - caps: a server line over lineBytes kills the server (only a crash or a broken cap kills it); a claude message
 *     over messageBytes is refused with an error (never forwarded); outstanding requests per server are capped;
 *   - spawn is lazy on the first message (claude sends `initialize` at session start, probe item 4, so in practice the
 *     server starts with the session); one instance per session, its own process group, killed at session end. A
 *     crashed server is respawned on the next request (bounded), with the cached `initialize` replayed;
 *   - a refused spawn (pin mismatch, launchCheck, sandbox-unavailable) answers every request with the readable reason
 *     and NEVER falls back to the stdio path.
 */
import type { ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import type { RelaySpec } from '../desk/mcp-passthrough.js';
import { RelayStderr } from './mcp-relay-stderr.js';

export const MOD_MCP_RELAY_LIMITS = Object.freeze({
  /** per request (Claude Code has no practical limit of its own: probe item 2) */
  requestTimeoutMs: 5 * 60_000,
  /** one server line (a tools/call result included); over it the server is killed */
  lineBytes: 1024 * 1024,
  /** one message from claude; over it the request is refused */
  messageBytes: 256 * 1024,
  /** outstanding requests per server */
  outstanding: 32,
  /** messages held while the server starts */
  queued: 64,
  /** respawns after a crash, per server per session */
  respawns: 3,
  /** SIGTERM → SIGKILL at close */
  killGraceMs: 2_000,
});

/** A spawn the kernel refuses (readable `why`); never a fallback. */
export class RelayRefused extends Error {
  /** T-2026-11-29-008: 'needs-approval' (a server with a declared write root and no pin): the row and bar say so */
  constructor(readonly why: string, readonly reapprove = false, readonly cause?: 'needs-approval') {
    super(why);
  }
}

export interface RelayPort {
  /** spawn the server under its own profile (pin checks first); throws RelayRefused or Error */
  spawn(spec: RelaySpec, attempt: number): Promise<{ child: ChildProcess; profileHash: string }>;
  /** the ONE answer to claude's control request */
  answer(controlId: string, mcpResponse: unknown): void;
  /** a server notification for claude (a kernel control_request mcp_message) */
  notify(server: string, message: unknown): void;
  /** the session roots, for roots/list */
  roots(): readonly string[];
  event(name: 'mcp.relay.started' | 'mcp.relay.failed' | 'mcp.relay.refused', data: Record<string, unknown>): void;
  /** a refused pin, or a server that needs approval, raises the mod's setup card (request.mod.setup, prefilled; one press) */
  reapprove?(spec: RelaySpec, why: string, cause?: 'needs-approval'): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(t: unknown): void;
  /** item 5: where this server's redacted stderr is kept for the session (null: the ring only) */
  stderrFile?(server: string): string | null;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const idKey = (id: unknown): string | null => (typeof id === 'string' ? `s:${id}` : typeof id === 'number' && Number.isFinite(id) ? `n:${id}` : null);
const rpcError = (id: unknown, code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } });
/** what #kernel-mcp answers a notification with */
const NOTIFY_ACK = Object.freeze({ jsonrpc: '2.0', id: 0, result: {} });
/** Aegis review N3: at most one tools/list_changed to claude per server per window (a later one is coalesced) */
export const LIST_CHANGED_WINDOW_MS = 1_000;

interface Pending {
  controlId: string;
  /** claude's own id (the answer carries it back) and its key */
  id: unknown;
  key: string;
  timer: unknown;
}

/** T-2026-11-29-008: the server's write roots (pinned or not yet), by env name, for the write-denied cause. */
function writeRootsOf(spec: RelaySpec): Array<{ env: string; path: string }> {
  const env = spec.launch.env ?? {};
  const out: Array<{ env: string; path: string }> = [];
  for (const w of spec.grant?.writeRoots ?? []) for (const p of [w.real, env[w.env]]) if (p) out.push({ env: w.env, path: p });
  for (const n of spec.ungranted ?? []) if (env[n]) out.push({ env: n, path: env[n]! });
  return out;
}

class RelayServer {
  state: 'idle' | 'starting' | 'up' | 'dead' | 'refused' = 'idle';
  why = '';
  child: ChildProcess | null = null;
  buf = '';
  /** Aegis review N1: keyed by the relay's OWN id on the server leg (`g<n>`), never by claude's */
  pending = new Map<string, Pending>();
  /** claude's id key → the relay id it was sent as (duplicate check, cancel lookup) */
  byClient = new Map<string, string>();
  /** relay ids of the relay's own requests (a replayed initialize): their answers are dropped */
  internal = new Set<string>();
  seq = 0;
  lastListChanged = 0;
  listChangedTimer: unknown = null;
  queue: string[] = [];
  init: Json | null = null;
  initialized = false;
  attempts = 0;
  /** item 5: the server's redacted stderr, across its respawns in this session */
  readonly stderr: RelayStderr;
  constructor(readonly spec: RelaySpec, file: string | null) {
    // Aegis nit: an arg value may be a secret too (a token passed on the command line)
    this.stderr = new RelayStderr({ file, secrets: [...Object.values(spec.launch.env ?? {}), ...(spec.launch.args ?? [])], writeRoots: writeRootsOf(spec) });
  }
}

export class ModMcpRelay {
  readonly #servers = new Map<string, RelayServer>();
  readonly #port: RelayPort;
  #closed = false;

  constructor(specs: readonly RelaySpec[], port: RelayPort) {
    this.#port = port;
    for (const s of specs) this.#servers.set(s.server, new RelayServer(s, this.#stderrFile(s.server)));
  }

  #stderrFile(server: string): string | null {
    try {
      return this.#port.stderrFile?.(server) ?? null;
    } catch {
      return null;
    }
  }

  /** item 5: the redacted stderr lines this session kept for a server (the ring) */
  stderrOf(server: string): readonly string[] {
    return this.#servers.get(server)?.stderr.lines() ?? [];
  }

  has(server: string): boolean {
    return this.#servers.has(server);
  }

  names(): string[] {
    return [...this.#servers.keys()];
  }

  /** One `mcp_message` from claude. Always answers `controlId` exactly once (now or later). */
  onMessage(server: string, controlId: string, message: unknown): void {
    const s = this.#servers.get(server);
    if (!s || this.#closed) return this.#port.answer(controlId, rpcError(isObj(message) ? (message.id ?? null) : null, -32603, 'the session has ended'));
    let line: string;
    try {
      line = JSON.stringify(message);
    } catch {
      return this.#port.answer(controlId, rpcError(null, -32700, 'unserializable message'));
    }
    if (!isObj(message)) return this.#port.answer(controlId, rpcError(null, -32600, 'not a JSON-RPC message'));
    const method = typeof message.method === 'string' ? message.method : null;
    const hasId = message.id !== undefined && message.id !== null;
    if (Buffer.byteLength(line, 'utf8') > MOD_MCP_RELAY_LIMITS.messageBytes) return this.#port.answer(controlId, hasId ? rpcError(message.id, -32600, `the message is larger than the relay carries (${MOD_MCP_RELAY_LIMITS.messageBytes} bytes)`) : NOTIFY_ACK);
    if (method === null) return this.#port.answer(controlId, NOTIFY_ACK); // a response from claude: the relay never forwards a server request
    if (!hasId) {
      // a notification: acknowledged now, forwarded (cancelled first settles its request)
      if (method === 'notifications/cancelled') {
        // the server only ever saw the relay's id: the cancel is forwarded under it, or not at all
        const rid = this.#cancel(s, isObj(message.params) ? message.params.requestId : undefined, 'cancelled by the client');
        this.#port.answer(controlId, NOTIFY_ACK);
        if (rid && (s.state === 'up' || s.state === 'starting')) this.#send(s, JSON.stringify({ ...message, params: { ...(message.params as Json), requestId: rid } }));
        return;
      }
      if (method === 'notifications/initialized') s.initialized = true;
      this.#port.answer(controlId, NOTIFY_ACK);
      if (s.state === 'up' || s.state === 'starting') this.#send(s, line);
      return;
    }
    const key = idKey(message.id);
    if (key === null) return this.#port.answer(controlId, rpcError(message.id, -32600, 'the request id must be a string or a number'));
    if (s.state === 'refused') return this.#port.answer(controlId, rpcError(message.id, -32603, `${s.spec.server}: ${s.why}`));
    if (s.byClient.has(key)) return this.#port.answer(controlId, rpcError(message.id, -32600, 'a request with this id is already outstanding'));
    if (s.pending.size >= MOD_MCP_RELAY_LIMITS.outstanding) return this.#port.answer(controlId, rpcError(message.id, -32603, `${s.spec.server}: too many requests outstanding`));
    // Aegis review N2: a request that cannot be queued is answered now, never at its timeout
    if (s.state !== 'up' && s.queue.length >= MOD_MCP_RELAY_LIMITS.queued) return this.#port.answer(controlId, rpcError(message.id, -32603, `${s.spec.server}: the server is starting and its queue is full`));
    if (method === 'initialize') s.init = message;
    const rid = `g${++s.seq}`;
    const timer = this.#setTimer(() => this.#timeout(s, rid), MOD_MCP_RELAY_LIMITS.requestTimeoutMs);
    s.pending.set(rid, { controlId, id: message.id, timer, key });
    s.byClient.set(key, rid);
    if (s.state === 'dead') {
      if (s.attempts > MOD_MCP_RELAY_LIMITS.respawns) return this.#settle(s, rid, rpcError(message.id, -32603, `${s.spec.server}: ${s.why}`));
      s.state = 'idle';
      // a respawn replays the cached initialize (its answer is the relay's own) unless this IS the initialize
      if (s.init && method !== 'initialize') {
        const iid = `g${++s.seq}`;
        s.internal.add(iid);
        this.#send(s, JSON.stringify({ ...s.init, id: iid }));
        if (s.initialized) this.#send(s, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
      }
    }
    this.#send(s, JSON.stringify({ ...message, id: rid }));
  }

  /** Session end: every server's group is killed; nothing outstanding is left unanswered. */
  async close(): Promise<void> {
    this.#closed = true;
    const waits: Array<Promise<void>> = [];
    for (const s of this.#servers.values()) {
      for (const key of [...s.pending.keys()]) this.#settle(s, key, rpcError(s.pending.get(key)!.id, -32603, 'the session has ended'));
      s.queue = [];
      if (s.child) waits.push(this.#kill(s));
      s.state = 'dead';
    }
    await Promise.all(waits);
    for (const s of this.#servers.values()) s.stderr.close();
  }

  /* ── internals ─────────────────────────────────────────────────────────── */

  #setTimer(fn: () => void, ms: number): unknown {
    if (this.#port.setTimer) return this.#port.setTimer(fn, ms);
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  }

  #clearTimer(t: unknown): void {
    if (this.#port.clearTimer) this.#port.clearTimer(t);
    else clearTimeout(t as NodeJS.Timeout);
  }

  /** The ONE answer for relay id `rid`, carrying claude's own id (a server answer is passed raw, its id mapped back). */
  #settle(s: RelayServer, rid: string, response: unknown): void {
    const p = s.pending.get(rid);
    if (!p) return;
    s.pending.delete(rid);
    s.byClient.delete(p.key);
    this.#clearTimer(p.timer);
    this.#port.answer(p.controlId, isObj(response) ? { ...response, id: p.id } : response);
  }

  /** Settle claude's request `requestId` as cancelled; returns the relay id it was sent as (or null). */
  #cancel(s: RelayServer, requestId: unknown, why: string): string | null {
    const key = idKey(requestId);
    const rid = key === null ? undefined : s.byClient.get(key);
    if (!rid || !s.pending.has(rid)) return null;
    this.#settle(s, rid, rpcError(requestId, -32800, `request ${why}`));
    return rid;
  }

  #timeout(s: RelayServer, rid: string): void {
    const p = s.pending.get(rid);
    if (!p) return;
    this.#settle(s, rid, rpcError(p.id, -32001, `${s.spec.server}: no answer within ${MOD_MCP_RELAY_LIMITS.requestTimeoutMs / 1000} s (the Gnomon relay's limit)`));
    // the server is told, and keeps running (a timeout never kills it)
    this.#send(s, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: rid, reason: 'timed out at the Gnomon relay' } }));
  }

  /** item 5: the short redacted tail for an mcp.relay.failed event (names and short text only), or nothing */
  #tailOf(s: RelayServer): { stderr?: string } {
    const t = s.stderr.tail();
    return t ? { stderr: t } : {};
  }

  #send(s: RelayServer, line: string): void {
    if (s.state === 'up' && s.child?.stdin?.writable) {
      s.child.stdin.write(`${line}\n`);
      return;
    }
    if (s.state === 'refused' || this.#closed) return;
    if (s.queue.length >= MOD_MCP_RELAY_LIMITS.queued) return; // its request (if any) is answered by its timeout
    s.queue.push(line);
    if (s.state === 'idle') void this.#start(s);
  }

  async #start(s: RelayServer): Promise<void> {
    s.state = 'starting';
    s.attempts += 1;
    let r: { child: ChildProcess; profileHash: string };
    try {
      r = await this.#port.spawn(s.spec, s.attempts);
    } catch (e) {
      const refused = e instanceof RelayRefused;
      s.state = 'refused';
      s.why = refused ? e.why : `the server could not start: ${(e as Error).message ?? String(e)}`.slice(0, 300);
      s.queue = [];
      this.#port.event(refused ? 'mcp.relay.refused' : 'mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: s.why, ...(refused && e.cause ? { cause: e.cause } : {}), ...this.#tailOf(s) });
      if (refused && e.reapprove) this.#port.reapprove?.(s.spec, e.why, e.cause);
      for (const key of [...s.pending.keys()]) this.#settle(s, key, rpcError(s.pending.get(key)!.id, -32603, `${s.spec.server}: ${s.why}`));
      return;
    }
    s.stderr.attach(r.child.stderr); // drained from the first byte, so the pipe never fills
    if (this.#closed) {
      s.child = r.child;
      await this.#kill(s);
      return;
    }
    s.child = r.child;
    s.buf = '';
    s.why = '';
    s.state = 'up';
    const child = r.child;
    this.#port.event('mcp.relay.started', { server: s.spec.server, name: s.spec.mod, profileHash: r.profileHash, extended: s.spec.extended, attempt: s.attempts, ...(child.pid !== undefined ? { pid: child.pid } : {}) });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => this.#onData(s, child, d));
    child.stdin?.on('error', () => undefined);
    child.once('exit', (code, signal) => this.#onExit(s, child, code, signal));
    child.once('error', () => this.#onExit(s, child, null, null));
    const q = s.queue;
    s.queue = [];
    for (const l of q) this.#send(s, l);
  }

  #onData(s: RelayServer, child: ChildProcess, d: string): void {
    if (s.child !== child) return;
    s.buf += d;
    let nl: number;
    while ((nl = s.buf.indexOf('\n')) >= 0) {
      const line = s.buf.slice(0, nl);
      s.buf = s.buf.slice(nl + 1);
      if (Buffer.byteLength(line, 'utf8') > MOD_MCP_RELAY_LIMITS.lineBytes) return this.#capBroken(s, child);
      if (line.trim()) this.#fromServer(s, line);
    }
    if (Buffer.byteLength(s.buf, 'utf8') > MOD_MCP_RELAY_LIMITS.lineBytes) this.#capBroken(s, child);
  }

  #capBroken(s: RelayServer, child: ChildProcess): void {
    s.buf = '';
    s.why = `a line was larger than the relay carries (${MOD_MCP_RELAY_LIMITS.lineBytes} bytes)`;
    this.#port.event('mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: 'line-cap', ...this.#tailOf(s) });
    s.attempts = Number.MAX_SAFE_INTEGER; // a broken cap is not retried
    this.#down(s, child);
    void this.#killChild(child);
  }

  #fromServer(s: RelayServer, line: string): void {
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      return; // not JSON-RPC: dropped (stdout noise)
    }
    if (!isObj(m)) return;
    const method = typeof m.method === 'string' ? m.method : null;
    const hasId = m.id !== undefined && m.id !== null;
    if (method === null) {
      if (typeof m.id !== 'string') return; // the relay only ever sends `g<n>` ids
      if (s.internal.delete(m.id)) return; // the replayed initialize's answer is the relay's own
      // raw, claude's id mapped back; a cancelled or timed-out request is no longer pending (relay ids are never
      // reused), so its late answer settles nothing and is dropped
      this.#settle(s, m.id, m);
      return;
    }
    if (hasId) {
      // a server → client request: roots/list is the relay's to answer; everything else is refused
      const reply = method === 'roots/list' ? { jsonrpc: '2.0', id: m.id, result: { roots: this.#port.roots().map((r) => ({ uri: pathToFileURL(r).href, name: path.basename(r) })) } } : rpcError(m.id, -32601, `${method} is not available through the Gnomon relay`);
      if (s.state === 'up' && s.child?.stdin?.writable) s.child.stdin.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    if (method === 'notifications/tools/list_changed') this.#listChanged(s);
    // progress, logging and every other notification: dropped
  }

  /** Aegis review N3: one list_changed per window; a burst becomes one trailing notification */
  #listChanged(s: RelayServer): void {
    const now = Date.now();
    const fire = (): void => {
      s.listChangedTimer = null;
      s.lastListChanged = Date.now();
      if (!this.#closed) this.#port.notify(s.spec.server, { jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    };
    if (now - s.lastListChanged >= LIST_CHANGED_WINDOW_MS && s.listChangedTimer === null) return fire();
    if (s.listChangedTimer === null) s.listChangedTimer = this.#setTimer(fire, Math.max(0, LIST_CHANGED_WINDOW_MS - (now - s.lastListChanged)));
  }

  #onExit(s: RelayServer, child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (s.child !== child) return;
    if (!this.#closed) {
      if (!s.why) s.why = `the server exited (${signal ?? `code ${code ?? '?'}`})`;
      // item 5: the event waits briefly for the last stderr bytes (a child's exit can come before its pipe's end)
      // T-2026-11-29-008: the cause in plain words for the row and the bar (a denied write under a write root, by env name)
      const ev = (): void => {
        const denied = s.stderr.writeDenied();
        this.#port.event('mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: 'exited', ...(code !== null ? { code } : {}), ...(signal ? { signal } : {}), cause: denied ? 'write-denied' : 'exited', ...(denied ? { env: denied } : {}), ...this.#tailOf(s) });
      };
      const err = child.stderr;
      if (err && !err.readableEnded && !err.destroyed) {
        let done = false;
        const once = (): void => {
          if (done) return;
          done = true;
          s.stderr.flush();
          ev();
        };
        err.once('end', once);
        err.once('close', once);
        this.#setTimer(once, 100);
      } else ev();
    }
    this.#down(s, child);
  }

  #down(s: RelayServer, child: ChildProcess): void {
    if (s.child !== child) return;
    s.child = null;
    s.state = 'dead';
    for (const key of [...s.pending.keys()]) this.#settle(s, key, rpcError(s.pending.get(key)!.id, -32603, `${s.spec.server}: ${s.why || 'the server exited'}`));
    s.internal.clear();
    s.why = s.why || 'the server exited';
  }

  async #kill(s: RelayServer): Promise<void> {
    const c = s.child;
    if (!c) return;
    s.child = null;
    await this.#killChild(c);
  }

  /** the whole process group (the server and anything it started) */
  async #killChild(c: ChildProcess): Promise<void> {
    if (c.exitCode !== null || c.signalCode !== null) return;
    const sig = (n: NodeJS.Signals): void => {
      try {
        if (c.pid !== undefined && process.platform !== 'win32') process.kill(-c.pid, n);
        else c.kill(n);
      } catch {
        try {
          c.kill(n);
        } catch {
          /* gone */
        }
      }
    };
    const exited = new Promise<void>((r) => c.once('exit', () => r()));
    sig('SIGTERM');
    const t = setTimeout(() => sig('SIGKILL'), MOD_MCP_RELAY_LIMITS.killGraceMs);
    t.unref?.();
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, MOD_MCP_RELAY_LIMITS.killGraceMs + 500).unref?.())]);
    clearTimeout(t);
    sig('SIGKILL');
  }
}
