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
  constructor(readonly why: string, readonly reapprove = false) {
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
  /** a refused pin re-raises the mod's setup card (request.mod.setup, prefilled; one press) */
  reapprove?(spec: RelaySpec, why: string): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(t: unknown): void;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const idKey = (id: unknown): string | null => (typeof id === 'string' ? `s:${id}` : typeof id === 'number' && Number.isFinite(id) ? `n:${id}` : null);
const rpcError = (id: unknown, code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } });
/** what #kernel-mcp answers a notification with */
const NOTIFY_ACK = Object.freeze({ jsonrpc: '2.0', id: 0, result: {} });
const INTERNAL_INIT = 'gnomon-relay-init';

interface Pending {
  controlId: string;
  id: unknown;
  timer: unknown;
}

class RelayServer {
  state: 'idle' | 'starting' | 'up' | 'dead' | 'refused' = 'idle';
  why = '';
  child: ChildProcess | null = null;
  buf = '';
  pending = new Map<string, Pending>();
  dropLate = new Set<string>();
  queue: string[] = [];
  init: Json | null = null;
  initialized = false;
  attempts = 0;
  constructor(readonly spec: RelaySpec) {}
}

export class ModMcpRelay {
  readonly #servers = new Map<string, RelayServer>();
  readonly #port: RelayPort;
  #closed = false;

  constructor(specs: readonly RelaySpec[], port: RelayPort) {
    for (const s of specs) this.#servers.set(s.server, new RelayServer(s));
    this.#port = port;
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
      if (method === 'notifications/cancelled') this.#cancel(s, isObj(message.params) ? message.params.requestId : undefined, 'cancelled by the client');
      if (method === 'notifications/initialized') s.initialized = true;
      this.#port.answer(controlId, NOTIFY_ACK);
      if (s.state === 'up' || s.state === 'starting') this.#send(s, line);
      return;
    }
    const key = idKey(message.id);
    if (key === null) return this.#port.answer(controlId, rpcError(message.id, -32600, 'the request id must be a string or a number'));
    if (s.state === 'refused') return this.#port.answer(controlId, rpcError(message.id, -32603, `${s.spec.server}: ${s.why}`));
    if (s.pending.has(key)) return this.#port.answer(controlId, rpcError(message.id, -32600, 'a request with this id is already outstanding'));
    if (s.pending.size >= MOD_MCP_RELAY_LIMITS.outstanding) return this.#port.answer(controlId, rpcError(message.id, -32603, `${s.spec.server}: too many requests outstanding`));
    if (method === 'initialize') s.init = message;
    s.dropLate.delete(key);
    const timer = this.#setTimer(() => this.#timeout(s, key), MOD_MCP_RELAY_LIMITS.requestTimeoutMs);
    s.pending.set(key, { controlId, id: message.id, timer });
    if (s.state === 'dead') {
      if (s.attempts > MOD_MCP_RELAY_LIMITS.respawns) return this.#settle(s, key, rpcError(message.id, -32603, `${s.spec.server}: ${s.why}`));
      s.state = 'idle';
      // a respawn replays the cached initialize (its answer is the relay's own) unless this IS the initialize
      if (s.init && method !== 'initialize') {
        this.#send(s, JSON.stringify({ ...s.init, id: INTERNAL_INIT }));
        if (s.initialized) this.#send(s, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
      }
    }
    this.#send(s, line);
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

  #settle(s: RelayServer, key: string, response: unknown): void {
    const p = s.pending.get(key);
    if (!p) return;
    s.pending.delete(key);
    this.#clearTimer(p.timer);
    this.#port.answer(p.controlId, response);
  }

  #cancel(s: RelayServer, requestId: unknown, why: string): void {
    const key = idKey(requestId);
    if (key === null || !s.pending.has(key)) return;
    s.dropLate.add(key);
    this.#settle(s, key, rpcError(requestId, -32800, `request ${why}`));
  }

  #timeout(s: RelayServer, key: string): void {
    const p = s.pending.get(key);
    if (!p) return;
    s.dropLate.add(key);
    this.#settle(s, key, rpcError(p.id, -32001, `${s.spec.server}: no answer within ${MOD_MCP_RELAY_LIMITS.requestTimeoutMs / 1000} s (the Gnomon relay's limit)`));
    // the server is told, and keeps running (a timeout never kills it)
    this.#send(s, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: p.id, reason: 'timed out at the Gnomon relay' } }));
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
      this.#port.event(refused ? 'mcp.relay.refused' : 'mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: s.why });
      if (refused && e.reapprove) this.#port.reapprove?.(s.spec, e.why);
      for (const key of [...s.pending.keys()]) this.#settle(s, key, rpcError(s.pending.get(key)!.id, -32603, `${s.spec.server}: ${s.why}`));
      return;
    }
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
    this.#port.event('mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: 'line-cap' });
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
      if (m.id === INTERNAL_INIT) return; // the replayed initialize's answer is the relay's own
      const key = idKey(m.id);
      if (key === null) return;
      if (s.dropLate.delete(key)) return; // cancelled or timed out: the late answer is dropped
      this.#settle(s, key, m); // raw, id preserved
      return;
    }
    if (hasId) {
      // a server → client request: roots/list is the relay's to answer; everything else is refused
      const reply = method === 'roots/list' ? { jsonrpc: '2.0', id: m.id, result: { roots: this.#port.roots().map((r) => ({ uri: pathToFileURL(r).href, name: path.basename(r) })) } } : rpcError(m.id, -32601, `${method} is not available through the Gnomon relay`);
      if (s.state === 'up' && s.child?.stdin?.writable) s.child.stdin.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    if (method === 'notifications/tools/list_changed') this.#port.notify(s.spec.server, { jsonrpc: '2.0', method });
    // progress, logging and every other notification: dropped
  }

  #onExit(s: RelayServer, child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (s.child !== child) return;
    if (!this.#closed) {
      if (!s.why) s.why = `the server exited (${signal ?? `code ${code ?? '?'}`})`;
      this.#port.event('mcp.relay.failed', { server: s.spec.server, name: s.spec.mod, why: 'exited', ...(code !== null ? { code } : {}), ...(signal ? { signal } : {}) });
    }
    this.#down(s, child);
  }

  #down(s: RelayServer, child: ChildProcess): void {
    if (s.child !== child) return;
    s.child = null;
    s.state = 'dead';
    for (const key of [...s.pending.keys()]) this.#settle(s, key, rpcError(s.pending.get(key)!.id, -32603, `${s.spec.server}: ${s.why || 'the server exited'}`));
    s.dropLate.clear();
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
