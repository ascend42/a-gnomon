/**
 * @symbol #app-host
 *
 * #app-host (app key design section 5 step 3; Aegis wiring rules 1 to 14): the one owner that connects the paired-app
 * books, the app socket, the certificate and the kernel's log. The books and the socket are built and tested alone
 * (#app-link, #app-socket, #app-link-certificate); this file is where they meet the running kernel.
 *
 *   - boot(): folds the log's app rows in log order, honours the pending revokes (resumePending) and tells the person when
 *     the pending-revoke store was damaged, all before the socket can open. Then the certificate starts and the socket is
 *     synchronised.
 *   - The socket is open only while a live grant or a pairing window exists, and for APP_REVOKE_GRACE_MS after a revoke,
 *     so a connected app is told `bye revoked` and not just cut off. Grant expiry and the pairing window's end are timers.
 *   - Syncs are serialised: a listen and a close never overlap, and the last state wins.
 *   - stop(why): ends the socket with bye `why` first (connections close before the revoke rows are written), then
 *     retries the pending revokes. A revoke still pending stays in the store and is honoured at the next start.
 *   - onEvent never throws. Rows from the socket are appended asynchronously; a failed append is reported as a notice.
 *     app.connected follows recordConnections (and is written once per app, build and kernel run); app.refused is written
 *     at most once a minute per app; app.shown follows recordShow.
 *
 * Nothing here is read by the permission path. Limits are named constants; the person's own values come from the
 * settings book. Nothing here logs: a failure is a notice (the daemon's diagnostics) or a row.
 */
import { AppGrantBook, appsStatus, type AppRow, type AppRootVerifier, type AppsAvailable, type AppsStatus } from './grants.js';
import { AppSettingsBook } from './settings.js';
import { PairingWindow } from './pairing.js';
import { AppSocket, type AppSocketOptions } from './socket.js';
import { type AppCardRaised, type AppCheckStarter, type AppConnectionDeps, type AppSocketLimits, type AppSocketRow, type AppShowOutcome, type AppViewSource, type AppServerSource } from './connection.js';
import { fileRevokeStore } from './revoke-store.js';
import type { AppCertificate } from './certificate.js';
import type { AppGrant } from './grants.js';

/** After a revoke the socket stays open this long, so a connected app is told `bye revoked`. */
export const APP_REVOKE_GRACE_MS = 5_000;
/** At most one app.refused row a minute per app (design section 1.3). */
export const APP_REFUSED_ROW_GAP_MS = 60_000;
/** The longest delay one timer may hold (the platform's 32-bit limit). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** What the person is told, when the kernel cannot keep a promise silently. */
export type AppHostNotice = 'store-damaged' | 'row-lost' | 'listen-failed';

export interface AppHostOptions {
  readonly home: string;
  /** `<home>/app.sock` */
  readonly socketPath: string;
  readonly logId: string;
  /** the kernel principal and its key test (KernelLog.isKernelKey) */
  readonly kernelPrincipal: string;
  readonly isKernelKey: (keyId: string, seq?: number) => boolean;
  /** the root authority: rootKeyId and verifyRow (what a grant row is checked with) */
  readonly root: AppRootVerifier;
  /** appends one kernel row; resolves when the row is in the log */
  readonly append: (kind: string, payload: Record<string, unknown>) => Promise<void>;
  readonly now: () => number;
  /** the log's last time (ms), undefined before any row */
  readonly logLastMs: () => number | undefined;
  readonly ids: { card: () => string; app: () => string };
  readonly ownTeamId: string | null;
  readonly gnomonVersion: string;
  /** the 32-byte alias key (alias.ts) */
  readonly aliasKey: Buffer;
  readonly certificate: AppCertificate;
  readonly startCheck: AppCheckStarter;
  readonly show: (grant: AppGrant, hsid: string) => Promise<AppShowOutcome>;
  readonly passwordOpen: () => boolean;
  readonly view: AppViewSource;
  readonly onCard: (card: AppCardRaised) => void;
  readonly available: () => AppsAvailable;
  readonly notice: (what: AppHostNotice, detail?: string) => void;
  readonly limits?: Partial<AppSocketLimits>;
  /** Test seam: the socket's listener (default AppSocket.listen). */
  readonly listen?: (o: AppSocketOptions) => Promise<AppSocket>;
  readonly revokeGraceMs?: number;
  /** the first retry delay of a revoke row that failed to write (the book doubles it, capped; default 1000 ms) */
  readonly revokeRetryMs?: number;
}

export class AppHost {
  readonly #o: AppHostOptions;
  readonly #grants: AppGrantBook;
  readonly #settings: AppSettingsBook;
  readonly #pairing: PairingWindow;
  #socket: AppSocket | null = null;
  #chain: Promise<void> = Promise.resolve();
  #stopped = false;
  #stopping: Promise<void> | undefined;
  #graceUntil = Number.NEGATIVE_INFINITY;
  #timers: NodeJS.Timeout[] = [];
  /** the retries of revoke rows that failed to write: stop() cancels them, so none writes after the log closes */
  readonly #retries = new Set<NodeJS.Timeout>();
  readonly #unsubscribe: () => void;
  /** app.connected already written this run: appId → build key (cdhash and version) */
  readonly #connectedSeen = new Map<string, string>();
  /** when an app.refused row was last written, per app */
  readonly #refusedAt = new Map<string, number>();

  private constructor(o: AppHostOptions) {
    this.#o = o;
    const trust = { principal: o.kernelPrincipal, isKernelKey: o.isKernelKey };
    this.#grants = new AppGrantBook({
      logId: o.logId,
      trust,
      root: o.root,
      revoke: {
        append: (kind, payload) => o.append(kind, { ...payload }),
        ...(o.revokeRetryMs !== undefined ? { retryBaseMs: o.revokeRetryMs } : {}),
        schedule: (fn, ms) => this.#retry(fn, ms),
      },
      pending: fileRevokeStore(o.home),
    });
    this.#settings = new AppSettingsBook(trust);
    this.#pairing = new PairingWindow({
      logId: o.logId,
      grants: this.#grants,
      root: o.root,
      now: o.now,
      logLastMs: () => o.logLastMs() ?? 0,
      ids: o.ids,
    });
    this.#unsubscribe = this.#grants.onRevoke(() => {
      this.#graceUntil = this.#o.now() + (this.#o.revokeGraceMs ?? APP_REVOKE_GRACE_MS);
      void this.#sync();
    });
  }

  /**
   * Builds the host from the log's rows, before anything serves. `rows` are the app rows of the log in any order (they are
   * folded in log order here). Resolves once the pending revokes are written (or kept) and the socket is synchronised.
   */
  static async boot(o: AppHostOptions, rows: readonly AppRow[]): Promise<AppHost> {
    const host = new AppHost(o);
    for (const r of [...rows].sort((a, b) => a.seq - b.seq)) host.fold(r);
    await host.#grants.resumePending().catch(() => 0);
    if (host.#grants.storeDamaged()) o.notice('store-damaged');
    o.certificate.start();
    await host.#sync();
    return host;
  }

  /** Folds one committed row into the books (the rows of the log, in order). Unknown kinds are ignored by each book. */
  fold(row: AppRow): void {
    this.#grants.fold(row);
    this.#settings.fold(row);
  }

  /** The books, for the requests and the view (read only from here: changes go through the host). */
  get grants(): AppGrantBook {
    return this.#grants;
  }

  get settings(): AppSettingsBook {
    return this.#settings;
  }

  get pairing(): PairingWindow {
    return this.#pairing;
  }

  /** The socket now, or null while it is closed. */
  get socket(): AppSocket | null {
    return this.#socket;
  }

  /** status.apps (the human's view): the books, the connected apps and the window. */
  status(): AppsStatus {
    const now = this.#o.now();
    const logLast = this.#o.logLastMs();
    return appsStatus({
      available: this.#o.available(),
      pairing: this.#pairing.status(),
      grants: this.#grants,
      settings: this.#settings,
      connected: this.#socket?.connectedAppIds() ?? new Set<string>(),
      now,
      ...(logLast !== undefined ? { logLastMs: logLast } : {}),
      lastPairing: this.#pairing.lastPairing(),
    });
  }

  /** Whether the socket should be open now. */
  wanted(now: number = this.#o.now()): boolean {
    if (this.#pairing.status() !== null) return true;
    if (now < this.#graceUntil) return true;
    const logLast = this.#o.logLastMs();
    return this.#grants.live(now, logLast).length > 0;
  }

  /**
   * request.app.revoke{appId} from a human gui or device connection (the caller checks that). Narrowing: it needs no
   * password. The connections end at once (the grant book tells the socket), the row is written, and the socket closes
   * after the revoke grace. An unknown or not-live app is refused `not-found`.
   */
  async requestRevoke(by: string | null, appId: string): Promise<{ ok: true; pending: boolean } | { ok: false; why: 'not-found' }> {
    const r = await this.#grants.revoke(appId, { reason: 'human', by });
    void this.#sync();
    if (!r.ok) return { ok: false, why: 'not-found' };
    return { ok: true, pending: r.pending };
  }

  /** Re-checks the socket and its timers now (after a fold, a setting change or a window end). */
  refresh(): Promise<void> {
    this.#socket?.refresh();
    return this.#sync();
  }

  /** Called by the socket when the app's row must be written. Never throws; a failure is a notice. */
  onEvent(row: AppSocketRow): void {
    try {
      const g = this.#settings.effective({});
      if (row.kind === 'app.shown' && g.recordShow === 'off') return;
      if (row.kind === 'app.connected') {
        if (g.recordConnections === 'off') return;
        const key = `${row.payload.cdhash}|${row.payload.version ?? ''}`;
        if (this.#connectedSeen.get(row.payload.appId) === key) return;
        this.#connectedSeen.set(row.payload.appId, key);
      }
      if (row.kind === 'app.refused') {
        const now = this.#o.now();
        const last = this.#refusedAt.get(row.payload.appId);
        if (last !== undefined && now - last < APP_REFUSED_ROW_GAP_MS) return;
        this.#refusedAt.set(row.payload.appId, now);
      }
      const p = this.#o.append(row.kind, { ...row.payload });
      void p.catch(() => this.#o.notice('row-lost', row.kind));
    } catch {
      this.#o.notice('row-lost', row.kind);
    }
  }

  /** The certificate the socket answers with now, or null (the link is then answered UNAVAILABLE). */
  #server(): AppServerSource | null {
    const g = this.#o.certificate.identity();
    const expiresAtMs = this.#o.certificate.expiresAtMs();
    return g === null || expiresAtMs === null ? null : { identity: g.identity, expiresAtMs };
  }

  #deps(): AppConnectionDeps {
    return {
      ownTeamId: this.#o.ownTeamId,
      gnomonVersion: this.#o.gnomonVersion,
      aliasKey: this.#o.aliasKey,
      clock: this.#o.now,
      logLastMs: this.#o.logLastMs,
      grants: this.#grants,
      settings: this.#settings,
      pairing: this.#pairing,
      view: this.#o.view,
      server: () => this.#server(),
      startCheck: this.#o.startCheck,
      show: this.#o.show,
      passwordOpen: this.#o.passwordOpen,
      onEvent: (row) => this.onEvent(row),
      onCard: this.#o.onCard,
      limits: { ...(this.#o.limits ?? {}) } as AppSocketLimits,
    };
  }

  /** A revoke retry: tracked so stop() cancels it, and never run once the host has stopped. */
  #retry(fn: () => void, ms: number): void {
    if (this.#stopped) return;
    const t = setTimeout(() => {
      this.#retries.delete(t);
      if (!this.#stopped) fn();
    }, ms);
    t.unref();
    this.#retries.add(t);
  }

  /** Serialises the socket's open and close: a listen and a close never overlap, and the last state wins. */
  #sync(): Promise<void> {
    this.#chain = this.#chain.then(() => this.#syncNow(), () => this.#syncNow());
    return this.#chain;
  }

  async #syncNow(): Promise<void> {
    if (this.#stopped) return;
    const now = this.#o.now();
    this.#armTimers(now);
    if (this.wanted(now)) {
      if (this.#socket !== null) {
        this.#socket.refresh();
        return;
      }
      try {
        const listen = this.#o.listen ?? ((x: AppSocketOptions) => AppSocket.listen(x));
        this.#socket = await listen({ ...this.#deps(), socketPath: this.#o.socketPath, ...(this.#o.limits ? { limits: this.#o.limits } : {}) } as AppSocketOptions);
      } catch {
        this.#o.notice('listen-failed');
      }
      return;
    }
    if (this.#socket !== null) {
      const s = this.#socket;
      this.#socket = null;
      await s.stop('stopping');
    }
  }

  /** The timers that move the socket's state: the grant ends, the pairing window's end and the revoke grace. */
  #armTimers(now: number): void {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers = [];
    const at: number[] = [];
    const logLast = this.#o.logLastMs();
    for (const g of this.#grants.live(now, logLast)) {
      if (g.until !== null) at.push(Date.parse(g.until));
    }
    const w = this.#pairing.status();
    if (w !== null) at.push(Date.parse(w.until));
    if (now < this.#graceUntil) at.push(this.#graceUntil);
    for (const when of at) {
      const ms = Math.min(Math.max(when - now, 0) + 1, MAX_TIMER_MS);
      if (!Number.isFinite(ms)) continue;
      const t = setTimeout(() => void this.#sync(), ms);
      t.unref();
      this.#timers.push(t);
    }
  }

  /**
   * Ends the host: the socket first (bye `why` on each open connection, then the connections are closed), then the
   * pending revokes are retried. A revoke whose row still fails stays in the store and the next start honours it. A
   * second call returns the same promise.
   */
  stop(why: 'stopping' | 'restarting' = 'stopping'): Promise<void> {
    this.#stopping ??= (async () => {
      this.#stopped = true;
      for (const t of this.#timers) clearTimeout(t);
      this.#timers = [];
      for (const t of this.#retries) clearTimeout(t);
      this.#retries.clear();
      this.#unsubscribe();
      this.#o.certificate.stop();
      await this.#chain.catch(() => undefined);
      if (this.#socket !== null) {
        const s = this.#socket;
        this.#socket = null;
        await s.stop(why);
      }
      await this.#grants.resumePending().catch(() => 0);
    })();
    return this.#stopping;
  }
}

/** The row kinds the host folds at boot: the grant, the revokes, the settings and the two kinds the grant book keeps times for. */
export const APP_HOST_ROW_KINDS: readonly string[] = Object.freeze(['grant.app', 'app.revoked', 'app.settings', 'app.connected', 'app.refused']);
