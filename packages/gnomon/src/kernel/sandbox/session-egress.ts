/**
 * @symbol #session-egress
 * @aspect ~no-egress-when-tainted
 *
 * The guarded session's egress proxy (8.2.4 D4 chunk D2; arky-d4-plan §2e and its Addendum; spec §3.4.6). One per
 * guarded session, on `127.0.0.1:<ephemeral>`; the guarded profile (platform/darwin/session-sbpl.ts `guard`) lets the
 * session's processes reach nothing else but the kernel socket. Built on the CONNECT core (modhost/egress-proxy.ts
 * `ConnectProxy`): CONNECT only, a head timeout, resolve-then-check (a granted name that resolves to a non-public
 * address is refused `private-address`), tunnels closed with the proxy.
 *
 * Policy (`sessionEgressDecide`, pure), in order:
 *   0. `Proxy-Authorization: Basic base64("gnomon:<nonce>")` must match this proxy's nonce (407 `auth`); port 443
 *      only (`port`); the target must be a plain host name (`not-a-host`; IP literals never match a list below).
 *   1. every peer pid is the claude pid AND the host is in GUARD_API_HOSTS (kernel/manifest/egress.ts) → allow `api`;
 *   2. every peer pid is the claude pid AND the host is an http/sse MCP host of this session's composed mcp.json
 *      (decision F4) → allow `mcp`;
 *   3. every peer pid is the claude pid AND a live WebFetch window is open for the host (§2g; `openWindow` /
 *      `closeWindow`, 120 s at most; closing destroys the window's tunnels) → allow `window`;
 *   4. otherwise 403 with NET_GUARD_DENY_BODY (proxy-aware children such as curl, gh and npm print it).
 * Peer attribution goes through a `PeerPidSource` seam (platform/darwin/peer-pid.ts; lsof today, libproc later) and
 * fails closed: no owner, an error, or any owner that is not the claude pid is refused (`by: 'child'`).
 *
 * Rows: `net.refused{hsid, host, by, why, count, windowMs}`, aggregated per (host, by) per minute, written through the
 * injected `append` (the kernel log in the supervisor; a list in tests). The first refusal of a (host, by) in a window
 * is written at once (so the next card can highlight it, Aegis requirement 8); repeats are counted and written when the
 * window ends or the proxy closes. Limits: 64 connections, a 60 s idle timeout.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ConnectProxy, type ConnectVerdict, type EgressDial } from '../modhost/egress-proxy.js';
import { GUARD_API_HOSTS, normalizeHost } from '../manifest/egress.js';
import type { PeerPidSource } from '../../platform/darwin/peer-pid.js';

export const SESSION_EGRESS_LIMITS = Object.freeze({ headMs: 5_000, maxConnections: 64, idleMs: 60_000 });
/** §2g: a WebFetch window closes at its tool_use's result or after this, whichever is first. */
export const WEBFETCH_WINDOW_MS = 120_000;
/** net.refused rows are aggregated per (host, by) over this window. */
export const NET_REFUSED_WINDOW_MS = 60_000;
/** The proxy's refusal body (Arky §2e; Luna words): a proxy-aware child prints it, which steers the model. */
export const NET_GUARD_DENY_BODY = 'Gnomon: this session has no network (outside text came in). To run this with network, call gnomon_run with the whole command; the human decides.';
/** The Proxy-Authorization user name; the password is the per-proxy nonce. */
export const PROXY_USER = 'gnomon';

export type NetRefusedBy = 'claude' | 'child';
export type SessionEgressAllowWhy = 'api' | 'mcp' | 'window';
export type SessionEgressRefuseWhy = 'auth' | 'port' | 'not-a-host' | 'no-owner' | 'peer-not-claude' | 'no-claude-pid' | 'no-network';

export interface NetRefusedRow {
  hsid: string;
  host: string;
  by: NetRefusedBy;
  why: string;
  /** refusals this row stands for (1 for the first of a window; the rest at the window's end) */
  count: number;
  windowMs: number;
}

export interface SessionEgressInput {
  peerPids: readonly number[];
  /** the session's claude pid (null before spawn: everything is refused) */
  claudePid: number | null;
  host: string;
  port: number;
  /** the request's Proxy-Authorization matched the nonce */
  authOk: boolean;
  apiHosts: readonly string[];
  mcpHosts: ReadonlySet<string>;
  /** hosts with a live WebFetch window */
  windowHosts: ReadonlySet<string>;
}

export type SessionEgressVerdict =
  | { allow: true; host: string; why: SessionEgressAllowWhy; by: 'claude' }
  | { allow: false; host: string; why: SessionEgressRefuseWhy; by: NetRefusedBy };

/** The §2e policy table (pure; the proxy and session-egress.test.ts both call it). */
export function sessionEgressDecide(i: SessionEgressInput): SessionEgressVerdict {
  const raw = i.host.toLowerCase();
  const isClaude = i.claudePid !== null && i.peerPids.length > 0 && i.peerPids.every((p) => p === i.claudePid);
  const by: NetRefusedBy = isClaude ? 'claude' : 'child';
  if (!i.authOk) return { allow: false, host: raw, why: 'auth', by };
  if (i.port !== 443) return { allow: false, host: raw, why: 'port', by };
  const h = normalizeHost(i.host);
  if (h === null || h.includes('*') || /^(0x[0-9a-f]+|\d+)$/.test(h.split('.').pop() ?? '')) return { allow: false, host: raw, why: 'not-a-host', by };
  if (i.claudePid === null) return { allow: false, host: h, why: 'no-claude-pid', by };
  if (i.peerPids.length === 0) return { allow: false, host: h, why: 'no-owner', by };
  if (!isClaude) return { allow: false, host: h, why: 'peer-not-claude', by };
  if (i.apiHosts.includes(h)) return { allow: true, host: h, why: 'api', by: 'claude' };
  if (i.mcpHosts.has(h)) return { allow: true, host: h, why: 'mcp', by: 'claude' };
  if (i.windowHosts.has(h)) return { allow: true, host: h, why: 'window', by: 'claude' };
  return { allow: false, host: h, why: 'no-network', by: 'claude' };
}

/** Constant-time check of a `Basic base64(gnomon:<nonce>)` Proxy-Authorization value. */
export function proxyAuthOk(header: string | undefined, nonce: string): boolean {
  if (!header) return false;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!m) return false;
  const got = Buffer.from(Buffer.from(m[1]!, 'base64').toString('utf8'));
  const want = Buffer.from(`${PROXY_USER}:${nonce}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The proxy env a guarded spawn gets (§2c step 6): the proxy URL with the nonce, NO_PROXY empty, and the courier routes off (Aegis risk 2, F11). */
export function guardedProxyEnv(proxyUrl: string): Record<string, string> {
  return {
    HTTPS_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    HTTP_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    NO_PROXY: '',
    no_proxy: '',
    CLAUDE_CODE_DISABLE_ARTIFACT: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  };
}

/** The env names guardedProxyEnv sets that a `gnomon_run` sibling must NOT inherit (§2f: s.env minus the proxy variables). */
export const GUARD_PROXY_ENV_NAMES = Object.freeze(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']);

export interface SessionEgressOptions {
  hsid: string;
  /** writes one row (`net.refused`) to the kernel log; injected so this module needs no log of its own */
  append(kind: 'net.refused', row: NetRefusedRow): void;
  /** the client end's owning pids (darwin: platform/darwin/peer-pid.ts `peerPids`) */
  peer: PeerPidSource;
  /** the http/sse MCP hosts of this session's composed mcp.json (F4); read on every CONNECT */
  mcpHosts?: () => ReadonlySet<string>;
  apiHosts?: readonly string[];
  dial?: EgressDial;
  /** a fixed nonce (tests); default 32 random bytes, hex */
  nonce?: string;
  now?: () => number;
  windowMs?: number;
  refusedWindowMs?: number;
}

interface Window {
  host: string;
  timer: NodeJS.Timeout;
}

interface Bucket {
  first: number;
  why: string;
  extra: number;
}

/** One guarded session's egress proxy (see the module doc). */
export class SessionEgressProxy {
  readonly nonce: string;
  readonly #o: SessionEgressOptions;
  readonly #proxy: ConnectProxy;
  readonly #windows = new Map<string, Window>();
  readonly #buckets = new Map<string, Bucket>();
  #flushTimer: NodeJS.Timeout | null = null;
  #claudePid: number | null = null;
  /** §2c step 7: at least one CONNECT whose every peer pid was the claude pid (any host) */
  claudeConnectSeen = false;

  constructor(o: SessionEgressOptions) {
    this.#o = o;
    this.nonce = o.nonce ?? randomBytes(32).toString('hex');
    this.#proxy = new ConnectProxy({
      peer: o.peer,
      ...(o.dial ? { dial: o.dial } : {}),
      limits: SESSION_EGRESS_LIMITS,
      refuseBody: NET_GUARD_DENY_BODY,
      decide: (peerPids, host, req) => this.#decide(peerPids, host, req.port, req.headers['proxy-authorization']),
      onRefuse: (host, why, peerPids) => {
        // the core's own refusals (head, method, resolve, address) are recorded too; the policy's are recorded in #decide
        if (why === 'policy') return;
        this.#record(host, this.#byOf(peerPids), why);
      },
    });
  }

  get port(): number {
    return this.#proxy.port;
  }

  /** `http://gnomon:<nonce>@127.0.0.1:<port>` (after listen). */
  get proxyUrl(): string {
    return `http://${PROXY_USER}:${this.nonce}@127.0.0.1:${this.#proxy.port}`;
  }

  get tunnels(): number {
    return this.#proxy.tunnels;
  }

  listen(): Promise<number> {
    return this.#proxy.listen();
  }

  /** The spawned claude pid (set right after the spawn; null refuses everything). */
  setClaudePid(pid: number | null): void {
    this.#claudePid = pid !== null && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  }

  get claudePid(): number | null {
    return this.#claudePid;
  }

  /** §2g: open a WebFetch window for the approved tool_use's host (normalised; refused names are a no-op). */
  openWindow(toolUseId: string, host: string): boolean {
    const h = normalizeHost(host);
    if (h === null || h.includes('*')) return false;
    this.closeWindow(toolUseId);
    const timer = setTimeout(() => this.closeWindow(toolUseId), this.#o.windowMs ?? WEBFETCH_WINDOW_MS);
    timer.unref();
    this.#windows.set(toolUseId, { host: h, timer });
    return true;
  }

  /** Close a window (its tool_use's result, or the timeout) and destroy the tunnels it admitted. */
  closeWindow(toolUseId: string): void {
    const w = this.#windows.get(toolUseId);
    if (!w) return;
    clearTimeout(w.timer);
    this.#windows.delete(toolUseId);
    this.#proxy.closeTunnels(`window:${toolUseId}`);
  }

  /** Hosts with a live window (status, tests). */
  windowHosts(): Set<string> {
    return new Set([...this.#windows.values()].map((w) => w.host));
  }

  /** Destroy every tunnel and stop listening; pending net.refused counts are written. */
  async close(): Promise<void> {
    for (const id of [...this.#windows.keys()]) this.closeWindow(id);
    this.flushRefused(true);
    await this.#proxy.close();
  }

  /** Write the counted repeats of every ended window (all of them with `all`). */
  flushRefused(all = false): void {
    const now = (this.#o.now ?? Date.now)();
    const span = this.#o.refusedWindowMs ?? NET_REFUSED_WINDOW_MS;
    for (const [k, b] of this.#buckets) {
      if (!all && now - b.first < span) continue;
      this.#buckets.delete(k);
      if (b.extra > 0) {
        const [by, host] = JSON.parse(k) as [NetRefusedBy, string];
        this.#o.append('net.refused', { hsid: this.#o.hsid, host, by, why: b.why, count: b.extra, windowMs: span });
      }
    }
    if (this.#buckets.size === 0 && this.#flushTimer) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
  }

  #byOf(peerPids: readonly number[]): NetRefusedBy {
    return this.#claudePid !== null && peerPids.length > 0 && peerPids.every((p) => p === this.#claudePid) ? 'claude' : 'child';
  }

  #record(host: string, by: NetRefusedBy, why: string): void {
    this.flushRefused();
    const k = JSON.stringify([by, host]);
    const b = this.#buckets.get(k);
    if (b) {
      b.extra++;
      return;
    }
    const span = this.#o.refusedWindowMs ?? NET_REFUSED_WINDOW_MS;
    this.#buckets.set(k, { first: (this.#o.now ?? Date.now)(), why, extra: 0 });
    this.#o.append('net.refused', { hsid: this.#o.hsid, host, by, why, count: 1, windowMs: span });
    if (!this.#flushTimer) {
      this.#flushTimer = setInterval(() => this.flushRefused(), span);
      this.#flushTimer.unref();
    }
  }

  #decide(peerPids: readonly number[], host: string, port: number, auth: string | undefined): ConnectVerdict {
    const v = sessionEgressDecide({
      peerPids,
      claudePid: this.#claudePid,
      host,
      port,
      authOk: proxyAuthOk(auth, this.nonce),
      apiHosts: this.#o.apiHosts ?? GUARD_API_HOSTS,
      mcpHosts: this.#o.mcpHosts?.() ?? new Set(),
      windowHosts: this.windowHosts(),
    });
    if (v.by === 'claude' && v.why !== 'auth') this.claudeConnectSeen = true;
    if (v.allow) {
      const win = v.why === 'window' ? [...this.#windows].find(([, w]) => w.host === v.host)?.[0] : undefined;
      return { allow: true, host: v.host, ...(win !== undefined ? { tag: `window:${win}` } : {}) };
    }
    this.#record(v.host, v.by, v.why);
    // onRefuse is told `policy` so the refusal is not recorded twice
    return v.why === 'auth'
      ? { allow: false, host: v.host, why: 'policy', status: '407 Proxy Authentication Required', headers: [`Proxy-Authenticate: Basic realm="${PROXY_USER}"`] }
      : { allow: false, host: v.host, why: 'policy' };
  }
}
