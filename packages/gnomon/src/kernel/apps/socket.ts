/**
 * @symbol #app-socket
 *
 * #app-socket (design §2.1, §2.2, §2.6, §2.9; security rules for 2e; step 2e): the socket a paired Mac app connects to,
 * `<home>/app.sock`, and the set of its connections. The app host (link.ts) owns it and the daemon boots that host; nothing
 * here reads the status or the GUI. It owns the listener, the caps and the named limits, and it routes the kernel's decisions to connections.
 *
 *   - listen(): binds the way listenSocket does (private name under umask 0177, chmod 0600, read back, then published
 *     with link() so no existing name is replaced without a dead-holder proof). Owner-only directory required.
 *   - Two separate pools, each of appsMax x connsPerApp. Handshaking connections (before step 4) are counted in their own
 *     pool and never take a signed-in slot. Open connections (after step 4) are counted on their own; a new one is refused
 *     busy when that pool is full. When the handshake pool is full, the oldest stranger (no valid hello yet) is ended to
 *     make room; with no stranger, the oldest refused connection (check A refused) is; a connection that sent a valid hello
 *     and was not refused is never ended for a newcomer. Otherwise the newcomer is destroyed before any read.
 *   - Refused connections: at most limits.refusedConnections exist at once; the oldest is ended past that.
 *   - Running checks: at most limits.runningChecks check children are being verified or running at once, and at most
 *     limits.hellosPerSecond valid hellos start one. Past either, the hello is answered UNAVAILABLE busy before any spawn.
 *   - Per identity (team and identifier, after check A): at most connsPerApp handshakes at once.
 *   - Per app: at most connsPerApp open connections, and its shows counted against showRate per window.
 *   - refresh(): re-checks every open connection's grant, connect and development settings, and a pair window that has gone.
 *   - onRevoke: a revoke ends that app's open connections at once (bye revoked).
 *   - notifyPaired / notifyPairEnded: the window's card decision (step 3 calls them after the grant row is written).
 *   - stop(why): bye `why` (stopping or restarting) on every open connection; the public name is unlinked while the listener
 *     still pins its inode; resolves within limits.flushMs. A second call returns the same promise.
 *
 * Every outside effect is an injected dependency (AppConnectionDeps); the clock, the check child and the certificate are
 * never read from anywhere else. Sign-in time and per-app caps are read from the settings book, never written here.
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { APP_SOCKET_LIMITS, AppConnection, type AppConnectionDeps, type AppConnectionHost, type AppSocketLimits } from './connection.js';
import { SOCKET_MODE, assertPrivateDir, privateBindName, publishSocket, verifySocketAcl, DEFAULT_HOLDER_PROBE_MS } from '../socket/server.js';

/** The hello rate is counted over one second; limits.hellosPerSecond is the number admitted within it. */
const ONE_SECOND_MS = 1_000;
/** status.apps.busy holds this long after the last hello the rate cap refused, so the status does not flicker. */
export const APP_BUSY_HOLD_MS = 5_000;

export interface AppSocketOptions extends Omit<AppConnectionDeps, 'limits'> {
  /** `<home>/app.sock`: the public name. Its directory must be owner-only (0700). */
  readonly socketPath: string;
  /** How long a connect probe may take before an old holder is "undecided" (default: DEFAULT_HOLDER_PROBE_MS). */
  readonly holderProbeMs?: number;
  /** The named limits, each overridable; the rest keep APP_SOCKET_LIMITS. */
  readonly limits?: Partial<AppSocketLimits>;
  /** Test seam: builds the net server from the connection handler (default net.createServer). */
  readonly createServer?: (handler: (conn: net.Socket) => void) => net.Server;
  /** Called when the number of open (signed-in) connections changes: keepRunning's hold follows it. Its throw is its own. */
  readonly onOpenChange?: () => void;
}

/** The mode the socket's public name holds after it is published: its inode, pinned while the listener is bound. */
interface Published {
  readonly dev: number;
  readonly ino: number;
}

/** The current umask is set to 0177 for the bind only; a platform without umask (a worker) binds under the default. */
function setUmask(mask: number): number | null {
  try {
    return process.umask(mask);
  } catch {
    return null;
  }
}

export class AppSocket implements AppConnectionHost {
  readonly #deps: AppConnectionDeps;
  readonly #limits: AppSocketLimits;
  readonly #socketPath: string;
  readonly #server: net.Server;
  /** connections before step 4, oldest first (a Set keeps insertion order) */
  readonly #handshake = new Set<AppConnection>();
  /** open (signed-in) connections, by app */
  readonly #byApp = new Map<string, Set<AppConnection>>();
  #openCount = 0;
  /** handshakes past check A, by team and identifier, and the identity each connection counts under */
  readonly #identity = new Map<string, Set<AppConnection>>();
  readonly #identityOf = new Map<AppConnection, string>();
  /** when valid hellos started a check child, within the last second */
  #hellos: number[] = [];
  /** when the hello cap last refused a valid hello (for status.apps.busy); undefined before any refusal */
  #helloRefusedAt: number | undefined;
  /** when each app's shows arrived, within the show window */
  readonly #shows = new Map<string, number[]>();
  readonly #unsubscribe: () => void;
  #published: Published | null = null;
  #onOpenChange: (() => void) | null = null;
  #stopped = false;
  #stopping: Promise<void> | undefined;

  private constructor(deps: AppConnectionDeps, limits: AppSocketLimits, socketPath: string, server: net.Server) {
    this.#deps = deps;
    this.#limits = limits;
    this.#socketPath = socketPath;
    this.#server = server;
    this.#unsubscribe = deps.grants.onRevoke((appId) => this.#revoked(appId));
  }

  /**
   * Binds and publishes the app socket. Refuses a directory that is not owner-only, a live holder of the name, and any
   * publish that cannot prove the old holder dead. Resolves once the public name serves connections.
   */
  static async listen(o: AppSocketOptions): Promise<AppSocket> {
    assertPrivateDir(path.dirname(o.socketPath));
    const limits: AppSocketLimits = { ...APP_SOCKET_LIMITS, ...o.limits };
    const { socketPath, holderProbeMs, limits: _limits, createServer, onOpenChange, ...rest } = o;
    void _limits;
    const deps: AppConnectionDeps = { ...rest, limits };
    const bindPath = privateBindName(socketPath);
    const holder: { self?: AppSocket } = {};
    const handler = (conn: net.Socket): void => {
      if (holder.self === undefined) {
        conn.destroy();
        return;
      }
      holder.self.#accept(conn);
    };
    const server = createServer ? createServer(handler) : net.createServer(handler);
    await new Promise<void>((resolve, reject) => {
      const previous = setUmask(0o177);
      const restore = (): void => {
        if (previous !== null) setUmask(previous);
      };
      const onListenError = (err: Error): void => {
        restore();
        reject(err);
      };
      server.once('error', onListenError);
      server.listen(bindPath, () => {
        restore();
        server.removeListener('error', onListenError);
        // an error after the listener is up never throws out of the kernel; the listener keeps serving
        server.on('error', () => undefined);
        resolve();
      });
    });
    const sock = new AppSocket(deps, limits, socketPath, server);
    sock.#onOpenChange = onOpenChange ?? null;
    holder.self = sock;
    try {
      fs.chmodSync(bindPath, SOCKET_MODE);
      verifySocketAcl(bindPath);
      await publishSocket(bindPath, socketPath, holderProbeMs ?? DEFAULT_HOLDER_PROBE_MS);
      const st = fs.lstatSync(socketPath);
      sock.#published = { dev: st.dev, ino: st.ino };
      verifySocketAcl(socketPath);
    } catch (err) {
      sock.#unsubscribe();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        fs.unlinkSync(bindPath);
      } catch {
        /* the bind name was already removed */
      }
      throw err;
    }
    return sock;
  }

  /** The two pools' sizes: connections still in the handshake, and signed-in (open) connections. Each is counted alone. */
  connections(): { handshaking: number; open: number } {
    return { handshaking: this.#handshake.size, open: this.#openCount };
  }

  /** The app ids with at least one open (signed-in) connection now. */
  connectedAppIds(): Set<string> {
    return new Set(this.#byApp.keys());
  }

  /** The sign-in time in ms (settings: signinTime), read now. Each connection takes it at accept. */
  get signinMs(): number {
    return Number(this.#deps.settings.effective({}).signinTime) * 1000;
  }

  /**
   * Called by a connection at step 4: moves it from the handshake pool to the open pool. False when the open pool is full
   * (appsMax x connsPerApp) or the app is at connsPerApp; the connection then stays where it is. Nothing is created for a
   * refusal.
   */
  open(conn: AppConnection, appId: string): boolean {
    const limits = this.#deps.settings.effective({});
    const perApp = Number(limits.connsPerApp);
    if (this.#openCount >= Number(limits.appsMax) * perApp) return false;
    const set = this.#byApp.get(appId);
    if (set !== undefined && set.size >= perApp && !set.has(conn)) return false;
    if (set === undefined) this.#byApp.set(appId, new Set([conn]));
    else set.add(conn);
    this.#openCount += 1;
    this.#dropIdentity(conn);
    this.#handshake.delete(conn);
    this.#changed();
    return true;
  }

  /** The open pool changed: its owner hears it (keepRunning). A throw there is the owner's own. */
  #changed(): void {
    try {
      this.#onOpenChange?.();
    } catch {
      /* the owner's hook never changes a connection */
    }
  }

  /** Called by a connection when it ends. */
  leave(conn: AppConnection): void {
    this.#handshake.delete(conn);
    this.#dropIdentity(conn);
    let closed = false;
    for (const [appId, set] of this.#byApp) {
      if (set.delete(conn)) {
        this.#openCount -= 1;
        closed = true;
        if (set.size === 0) this.#byApp.delete(appId);
      }
    }
    if (closed) this.#changed();
  }

  /** Whether one more check child may start (running cap and hello rate); counts the start when it may. */
  mayStartCheck(_conn: AppConnection): boolean {
    const now = this.#deps.clock();
    this.#hellos = this.#hellos.filter((t) => {
      const d = now - t;
      return d >= 0 && d < ONE_SECOND_MS;
    });
    if (this.#hellos.length >= this.#limits.hellosPerSecond) {
      this.#helloRefusedAt = now;
      return false;
    }
    const running = [...this.#handshake].filter((c) => c.checkBusy).length;
    if (running >= this.#limits.runningChecks) return false;
    this.#hellos.push(now);
    return true;
  }

  /**
   * status.apps.busy: true while the hello cap has refused a valid hello within APP_BUSY_HOLD_MS. A clock that goes back is
   * never a reason to hold: the hold ends there (a fresh refusal sets it again).
   */
  busyAttempts(now: number = this.#deps.clock()): boolean {
    if (this.#helloRefusedAt === undefined) return false;
    const d = now - this.#helloRefusedAt;
    return d >= 0 && d < APP_BUSY_HOLD_MS;
  }

  /** After check A passes: connsPerApp handshakes at once per team and identifier. */
  beginHandshake(conn: AppConnection, identity: string): boolean {
    const perApp = Number(this.#deps.settings.effective({}).connsPerApp);
    const set = this.#identity.get(identity);
    if (set !== undefined && set.size >= perApp && !set.has(conn)) return false;
    if (set === undefined) this.#identity.set(identity, new Set([conn]));
    else set.add(conn);
    this.#identityOf.set(conn, identity);
    return true;
  }

  /** A refused auth connection exists now: the oldest refused ones beyond limits.refusedConnections are ended. */
  refusedCreated(_conn: AppConnection): void {
    const refused = [...this.#handshake].filter((c) => c.refused);
    while (refused.length > this.#limits.refusedConnections) refused.shift()!.close();
  }

  /** One show of an app, counted against its showRate per window across all its connections. */
  showAllowed(appId: string, perMinute: number, now: number): { ok: true } | { ok: false; retryAfterMs: number } {
    const window = this.#limits.showWindowMs;
    const past = (this.#shows.get(appId) ?? []).filter((t) => {
      const d = now - t;
      return d >= 0 && d < window;
    });
    if (past.length >= perMinute) {
      this.#shows.set(appId, past);
      return { ok: false, retryAfterMs: Math.max(1, past[0]! + window - now) };
    }
    past.push(now);
    this.#shows.set(appId, past);
    return { ok: true };
  }

  /** Re-checks every connection: grants, connect and development settings, and a pair window that has gone. Cheap; call it on change. */
  refresh(): void {
    for (const c of this.#all()) c.refresh();
  }

  /** The window's decision: the card's app is paired. Returns false when no connection holds that card. */
  notifyPaired(cardId: string, appId: string): boolean {
    return this.#decide(cardId, { kind: 'paired', appId });
  }

  /** The window's decision: the card ended without a pairing. Returns false when no connection holds that card. */
  notifyPairEnded(cardId: string, why: 'declined' | 'cancelled' | 'expired' | 'failed'): boolean {
    return this.#decide(cardId, { kind: 'ended', why });
  }

  /**
   * Ends the listener: bye `why` on every open connection, the others ended; the public name is removed only while it is
   * still the inode this listener published. Resolves within limits.flushMs, after every peer that could not take its last
   * line has been ended. A second call returns the same promise.
   */
  stop(why: 'stopping' | 'restarting' = 'stopping'): Promise<void> {
    this.#stopping ??= this.#stopNow(why);
    return this.#stopping;
  }

  async #stopNow(why: 'stopping' | 'restarting'): Promise<void> {
    this.#stopped = true;
    this.#unsubscribe();
    if (this.#published !== null) {
      try {
        const st = fs.lstatSync(this.#socketPath);
        if (st.dev === this.#published.dev && st.ino === this.#published.ino) fs.unlinkSync(this.#socketPath);
      } catch {
        /* already gone */
      }
    }
    for (const c of this.#all()) c.endWith(why);
    await new Promise<void>((resolve) => {
      // a peer that cannot take its last line is ended here, so the wait is bounded by the flush limit
      const t = setTimeout(() => {
        for (const c of this.#all()) c.close();
      }, this.#limits.flushMs);
      this.#server.close(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  /**
   * Before any read or any check child. The handshake pool is capped at appsMax x connsPerApp. Past it the oldest stranger
   * (no valid hello yet) makes room, then the oldest refused connection; with neither, the newcomer is destroyed.
   */
  #accept(conn: net.Socket): void {
    const limits = this.#deps.settings.effective({});
    const cap = Number(limits.appsMax) * Number(limits.connsPerApp);
    if (this.#stopped) {
      conn.destroy();
      return;
    }
    if (this.#handshake.size >= cap) {
      const victim = [...this.#handshake].find((c) => c.awaitingHello) ?? [...this.#handshake].find((c) => c.refused);
      if (victim === undefined) {
        conn.on('error', () => undefined);
        conn.destroy();
        return;
      }
      victim.close();
    }
    this.#handshake.add(new AppConnection(conn, this.#deps, this));
  }

  #dropIdentity(conn: AppConnection): void {
    const key = this.#identityOf.get(conn);
    if (key === undefined) return;
    this.#identityOf.delete(conn);
    const set = this.#identity.get(key);
    if (set === undefined) return;
    set.delete(conn);
    if (set.size === 0) this.#identity.delete(key);
  }

  #all(): AppConnection[] {
    return [...this.#handshake, ...[...this.#byApp.values()].flatMap((s) => [...s])];
  }

  #revoked(appId: string): void {
    const set = this.#byApp.get(appId);
    if (set === undefined) return;
    for (const c of [...set]) c.endWith('revoked');
  }

  #decide(cardId: string, done: Parameters<AppConnection['decide']>[0]): boolean {
    for (const c of this.#all()) {
      if (c.cardId === cardId) return c.decide(done);
    }
    return false;
  }
}
