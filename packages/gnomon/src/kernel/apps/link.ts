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
import { AppSettingsBook, normalizeScope, type AppSettingScope, type AppSettingsCeiling, type AppSettingsPlan, type AppSettingsPlanInput } from './settings.js';
import { PairingWindow, pairEndedOf, type PairEnd, type PairOpenInput, type PairOpenResult } from './pairing.js';
import type { PairCardRaise } from './pair-card.js';
import { AppSocket, type AppSocketOptions } from './socket.js';
import { AppKeepRunning } from './keep-running.js';
import { RequirementWatch } from './requirement-watch.js';
import { type AppCardRaised, type AppCheckStarter, type AppConnectionDeps, type AppSocketLimits, type AppSocketRow, type AppShowOutcome, type AppViewSource, type AppServerSource } from './connection.js';
import { fileRevokeStore } from './revoke-store.js';
import type { AppCertificate } from './certificate.js';
import type { AppGrant } from './grants.js';

/** After a revoke the socket stays open this long, so a connected app is told `bye revoked`. */
export const APP_REVOKE_GRACE_MS = 5_000;
/**
 * A failed listen while the socket is wanted (an old holder of the name, too many open files) is tried again for as long as
 * it is wanted, with no try limit (Kernel 1): the first wait is APP_LISTEN_RETRY_MS, doubling up to APP_LISTEN_RETRY_MAX_MS
 * and then staying there. A cause that clears is picked up within a minute, and a pairing tries the socket at once.
 */
export const APP_LISTEN_RETRY_MS = 1_000;
export const APP_LISTEN_RETRY_MAX_MS = 60_000;
/** At most one app.refused row a minute per app (design section 1.3). */
export const APP_REFUSED_ROW_GAP_MS = 60_000;
/** A change of the session rows reaches the connected apps this long after it, however many rows change in that time. */
export const APP_VIEW_COALESCE_MS = 100;
/** The longest delay one timer may hold (the platform's 32-bit limit). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** request.app.settings: a row could not be written. `saved` rows before it were written and folded. */
export class AppSettingsWriteFailed extends Error {
  constructor(readonly saved: number) {
    super(`${saved} app.settings row(s) written before a write failed`);
    this.name = 'AppSettingsWriteFailed';
  }
}

/** The broker's side of an app-pair card: raise it (its decision comes back through the host), or expire it. */
export interface AppPairCards {
  raise(input: PairCardRaise): Promise<void>;
  expire(cardId: string, why: string): Promise<unknown>;
}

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
  /** appends one kernel row; resolves with the row as the log holds it (seq, key and principal), so it can be folded */
  readonly append: (kind: string, payload: Record<string, unknown>) => Promise<AppRow | void>;
  /** the app-pair card: raised and expired through the approval broker (pair-card.ts, daemon wiring) */
  readonly pairCards: AppPairCards;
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
  /** The first wait after a failed listen (test seam; default APP_LISTEN_RETRY_MS). */
  readonly listenRetryMs?: number;
  /** keepRunning's hold on the idle exit (the daemon's IdleMonitor.hold): returns its release. Absent: no hold is taken. */
  readonly holdIdle?: () => () => void;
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
  /** the settings requests run one after another: a plan is always appended before the next is planned */
  #settingsChain: Promise<unknown> = Promise.resolve();
  #timers: NodeJS.Timeout[] = [];
  /** the one pending view refresh (viewChanged coalesces every change into it) */
  #viewTimer: NodeJS.Timeout | undefined;
  /** the retries of revoke rows that failed to write: stop() cancels them, so none writes after the log closes */
  readonly #retries = new Set<NodeJS.Timeout>();
  readonly #unsubscribe: () => void;
  /** app.connected already written this run: appId → build key (cdhash and version) */
  readonly #connectedSeen = new Map<string, string>();
  /** when an app.refused row was last written, per app */
  readonly #refusedAt = new Map<string, number>();
  /** the idle hold while an app is connected and keepRunning is on (null: the host was given no hold) */
  readonly #keep: AppKeepRunning | null;
  /** failed listens since the last one that held: the backoff's step (no bound: the wait stays at its maximum) */
  #listenFails = 0;
  /** the one waiting retry of a failed listen */
  #listenRetry: NodeJS.Timeout | null = null;
  /** Aegis L3: the first requirement-failed check of each app, for the repeats */
  readonly #requirements: RequirementWatch;

  private constructor(o: AppHostOptions) {
    this.#o = o;
    this.#keep = o.holdIdle ? new AppKeepRunning(o.holdIdle) : null;
    this.#requirements = new RequirementWatch(o.now);
    const trust = { principal: o.kernelPrincipal, isKernelKey: o.isKernelKey };
    this.#grants = new AppGrantBook({
      logId: o.logId,
      trust,
      root: o.root,
      revoke: {
        append: async (kind, payload) => {
          await o.append(kind, { ...payload });
        },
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
      onEnd: (e) => this.#pairEnded(e),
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

  /** status.apps (the human's view): the books, the connected apps, the window, and the busy and notice facts. */
  status(): AppsStatus {
    const now = this.#o.now();
    const logLast = this.#o.logLastMs();
    const busy = this.#socket?.busyAttempts(now) === true;
    return {
      ...appsStatus({
        // a socket that could not open while it is wanted is not available: the retry (#armListenRetry) is still to come
        available: this.#listenFails > 0 && this.#socket === null && this.wanted(now) ? { available: false, why: 'not-listening' } : this.#o.available(),
        pairing: this.#pairing.status(),
        grants: this.#grants,
        settings: this.#settings,
        connected: this.#socket?.connectedAppIds() ?? new Set<string>(),
        now,
        ...(logLast !== undefined ? { logLastMs: logLast } : {}),
        lastPairing: this.#pairing.lastPairing(),
      }),
      ...(busy ? { busy: 'attempts' as const } : {}),
      ...(this.#grants.storeDamaged() && this.#grants.live(now, logLast).length > 0 ? { notice: 'revokes-damaged' as const } : {}),
    };
  }

  /**
   * The session rows changed (the daemon calls this from the log's commits): the connected apps are re-checked once,
   * APP_VIEW_COALESCE_MS later, so a burst of rows is one refresh. With no socket open it does nothing at all.
   */
  viewChanged(): void {
    if (this.#stopped || this.#socket === null || this.#viewTimer !== undefined) return;
    const t = setTimeout(() => {
      this.#viewTimer = undefined;
      this.#socket?.refresh();
    }, APP_VIEW_COALESCE_MS);
    t.unref();
    this.#viewTimer = t;
  }

  /** accepts running (commit to grant row): the socket is wanted while any is */
  #accepting = 0;

  /** Whether the socket should be open now. */
  wanted(now: number = this.#o.now()): boolean {
    if (this.#pairing.status() !== null) return true;
    // an accept between its commit and its grant row: no window and no grant yet, so the socket stays open (Aegis wiring finding 7)
    if (this.#accepting > 0) return true;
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
    this.#grants.damageSeen();
    return { ok: true, pending: r.pending };
  }

  /**
   * request.app.notice{seen: revokes-damaged}: the person checked the damaged pending-revoke list. The mark ends (the grant
   * book's damageSeen, the same as a disconnect); no row is written and the socket is not touched.
   */
  noticeChecked(): void {
    this.#grants.damageSeen();
  }

  /**
   * request.app.pair open: one window at a time. It opens the socket at once (refresh). The caller has checked that the
   * request may widen (mayWiden) and that the link is available.
   */
  openPairing(input: PairOpenInput): PairOpenResult {
    const r = this.#pairing.open(input);
    if (r.ok) void this.refresh();
    return r;
  }

  /**
   * request.app.pair close, with no password: "Not now" on a card declines it; "Cancel" on the waiting screen cancels.
   * The listener ends the card and tells the connection. Nothing is granted.
   */
  closePairing(): { ok: true; ended: 'declined' | 'cancelled' } | { ok: false } {
    const st = this.#pairing.status();
    if (st === null) return { ok: false };
    const why = st.cardId !== undefined ? 'declined' : 'cancelled';
    const r = this.#pairing.close(why);
    void this.refresh();
    return r.ok ? { ok: true, ended: why } : { ok: false };
  }

  /**
   * request.app.settings: plan (SettingsBook.plan), then append each row in the order planned, folding each, then refresh
   * the connections. Requests are serialised: one plan and its appends finish before the next plan reads the book.
   */
  changeSettings(input: AppSettingsPlanInput, ctx: { by: string; widenAllowed: boolean }): Promise<AppSettingsPlan> {
    const run = async (): Promise<AppSettingsPlan> => {
      const scope = normalizeScope(input.scope);
      const plan = this.#settings.plan(input, { by: ctx.by, widenAllowed: ctx.widenAllowed, ...(scope?.kind === 'app' ? { ceiling: this.#ceilingOf(scope) } : {}) });
      if (!plan.ok || !plan.changed) return plan;
      let saved = 0;
      try {
        for (const r of plan.rows) {
          const row = await this.#o.append('app.settings', { ...r } as unknown as Record<string, unknown>);
          if (!row) throw new Error('app.settings row not written');
          this.fold(row);
          saved++;
        }
      } catch {
        // the rows before this one are in the log and folded: the caller says so, and the page re-reads the settings
        throw new AppSettingsWriteFailed(saved);
      } finally {
        await this.refresh();
      }
      return plan;
    };
    const next = this.#settingsChain.then(run, run);
    this.#settingsChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** The grant ceiling of one app scope: its live grant's scopes and names, or null (not paired: the plan refuses). */
  #ceilingOf(scope: Extract<AppSettingScope, { kind: 'app' }>): AppSettingsCeiling | null {
    const g = this.#grants.liveFor(scope.teamId, scope.identifier, this.#o.now(), this.#o.logLastMs());
    return g === null ? null : { scopes: g.scopes, names: g.names };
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
        // a clock set back counts as due: the gap holds a row only for a step forward that has not yet passed
        if (last !== undefined && now - last >= 0 && now - last < APP_REFUSED_ROW_GAP_MS) return;
        this.#refusedAt.set(row.payload.appId, now);
      }
      const p = this.#o.append(row.kind, { ...row.payload });
      // the book hears the row when it is written (last seen, last refused); a failed connected write may be tried again this run
      p.then((landed) => {
        if (landed) this.#grants.fold(landed);
      }).catch(() => {
        if (row.kind === 'app.connected') this.#connectedSeen.delete(row.payload.appId);
        this.#o.notice('row-lost', row.kind);
      });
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
      requirementWatch: this.#requirements,
      view: this.#o.view,
      server: () => this.#server(),
      startCheck: this.#o.startCheck,
      show: this.#o.show,
      passwordOpen: this.#o.passwordOpen,
      onEvent: (row) => this.onEvent(row),
      onCard: (card) => this.#onCard(card),
      limits: { ...(this.#o.limits ?? {}) } as AppSocketLimits,
    };
  }

  /** A revoke retry: tracked so stop() cancels it, and never run once the host has stopped. */
  #retry(fn: () => void, ms: number): NodeJS.Timeout | null {
    if (this.#stopped) return null;
    const t = setTimeout(() => {
      this.#retries.delete(t);
      if (!this.#stopped) fn();
    }, ms);
    t.unref();
    this.#retries.add(t);
    return t;
  }

  /** Serialises the socket's open and close: a listen and a close never overlap, and the last state wins. */
  #sync(): Promise<void> {
    this.#chain = this.#chain.then(() => this.#syncNow(), () => this.#syncNow());
    return this.#chain;
  }

  /** A failed listen while the socket is wanted is tried again, with backoff and no try limit (review 6, Kernel 1). One waits
   *  at a time: a try from elsewhere (a pairing, a setting) that fails too replaces it, so chains never stack (Aegis R16). */
  #armListenRetry(): void {
    this.#dropListenRetry();
    // the exponent is capped, so the wait is the maximum long before it could overflow
    const ms = Math.min(APP_LISTEN_RETRY_MAX_MS, (this.#o.listenRetryMs ?? APP_LISTEN_RETRY_MS) * 2 ** Math.min(this.#listenFails, 30));
    this.#listenFails += 1;
    this.#listenRetry = this.#retry(() => void this.#sync(), ms);
  }

  #dropListenRetry(): void {
    if (this.#listenRetry === null) return;
    clearTimeout(this.#listenRetry);
    this.#retries.delete(this.#listenRetry);
    this.#listenRetry = null;
  }

  /**
   * keepRunning (review 5): the idle exit is held while an app is connected, with keepRunning on and connect on. Called
   * whenever the open pool, a setting or the socket changes; the last state wins.
   */
  #keepSync(): void {
    if (this.#keep === null) return;
    const eff = this.#settings.effective({});
    const connected = (this.#socket?.connections().open ?? 0) > 0;
    this.#keep.set(!this.#stopped && connected && eff.keepRunning === 'on' && eff.connect === 'on');
  }

  async #syncNow(): Promise<void> {
    if (this.#stopped) {
      this.#keepSync();
      return;
    }
    const now = this.#o.now();
    this.#armTimers(now);
    // this pass is the try, or finds none wanted: a retry still waiting has nothing left to do
    this.#dropListenRetry();
    if (this.wanted(now)) {
      if (this.#socket !== null) {
        this.#socket.refresh();
        this.#keepSync();
        return;
      }
      try {
        const listen = this.#o.listen ?? ((x: AppSocketOptions) => AppSocket.listen(x));
        this.#socket = await listen({ ...this.#deps(), socketPath: this.#o.socketPath, ...(this.#o.limits ? { limits: this.#o.limits } : {}), onOpenChange: () => this.#keepSync() } as AppSocketOptions);
        this.#listenFails = 0;
      } catch {
        this.#o.notice('listen-failed');
        // a window that cannot open its socket ends as failed: the person sees it, rather than waiting in silence
        if (this.#pairing.status() !== null) this.#pairing.abort();
        this.#armListenRetry();
      }
      this.#keepSync();
      return;
    }
    if (this.#socket !== null) {
      const s = this.#socket;
      this.#socket = null;
      // the connections re-check their grants first: one whose grant ended is told expired, and only the rest stopping
      s.refresh();
      this.#keepSync();
      await s.stop('stopping');
    }
    this.#keepSync();
  }

  /** The window's ending: a card the connection holds is told (pair.ended), and the broker's card is ended. Not for connected. */
  #pairEnded(e: PairEnd): void {
    if (e.why === 'connected' || e.cardId === undefined) return;
    const ended = pairEndedOf(e.why);
    if (ended !== null) this.#socket?.notifyPairEnded(e.cardId, ended);
    try {
      void this.#o.pairCards.expire(e.cardId, `app pairing ${e.why}`).catch(() => undefined);
    } catch {
      /* the broker refused the expiry: the card stays for the person to see, and the window has ended */
    }
  }

  /** A connection admitted its card (after check B): raised on the next turn, so no decision can land inside the connection's call. */
  #onCard(card: AppCardRaised): void {
    this.#o.onCard(card);
    setImmediate(() => void this.#raiseCard(card));
  }

  async #raiseCard(card: AppCardRaised): Promise<void> {
    const g = this.#pairing.grantToSign(card.cardId);
    if (!g.ok) return;
    try {
      await this.#o.pairCards.raise({
        home: this.#o.home,
        cardId: card.cardId,
        requestedBy: this.#o.kernelPrincipal,
        detail: card.detail,
        grant: g.grant,
        onAccept: (sig, approver) => this.#accept(card.cardId, sig, approver),
        onReject: () => this.#reject(card.cardId),
        onAbandon: () => this.#abandon(card.cardId),
      });
    } catch {
      this.#abandon(card.cardId);
    }
  }

  /**
   * Allow, with the root's signature: commit the pairing (the window is connected), append grant.app, fold it, revoke the
   * app's replaced grants, then tell the connection. A refused commit or a failed append ends the window as failed, with
   * no grant. If the connection is gone, or the grant is not live after the fold, the app is not told paired and the
   * new grant is ended as not-delivered.
   */
  async #accept(cardId: string, sig: { signer: string; sig: string }, approver: string | null): Promise<void> {
    this.#accepting += 1;
    try {
      return await this.#acceptRun(cardId, sig, approver);
    } finally {
      this.#accepting -= 1;
    }
  }

  async #acceptRun(cardId: string, sig: { signer: string; sig: string }, approver: string | null): Promise<void> {
    const c = this.#pairing.commit(cardId, sig, approver);
    if (!c.ok) {
      if (c.why === 'bad-signature' || c.why === 'bad-params') this.#pairing.abort();
      // thrown, so the broker records approval.effect.failed and the card never reads accepted (Aegis wiring finding 4)
      throw new Error(`the pairing was not committed: ${c.why}`);
    }
    const { appId, grant, by } = c.payload;
    let row: AppRow | void;
    try {
      row = await this.#o.append('grant.app', { appId, grant: { ...grant }, sig: { ...c.payload.sig }, by });
    } catch {
      row = undefined;
    }
    if (!row) {
      // the row may have landed (the log can refuse after its commit): the log marks it so it does not count, and the revoke is kept until its row is written
      this.#grants.endUndelivered(appId);
      this.#pairing.failedAfterCommit(appId);
      this.#socket?.notifyPairEnded(cardId, 'failed');
      // the card ends too (#pairEnded skips a connected window): deferred by the broker until this accept settles
      void this.#o.pairCards.expire(cardId, 'pairing-failed').catch(() => undefined);
      void this.refresh();
      throw new Error('the grant row did not land');
    }
    this.fold(row);
    for (const old of c.replaces) void this.#grants.revoke(old, { reason: 'replaced', by: null });
    // the app hears `paired` only when its grant is live in the book (a revoke or a later row may have ended it already)
    const live = this.#grants.get(appId, this.#o.now(), this.#o.logLastMs()) !== null;
    const told = live && (this.#socket?.notifyPaired(cardId, appId) ?? false);
    // the connection left before the grant was told: the grant is ended as not-delivered, by nobody (the person did not do it), and the window says failed
    if (!told) {
      this.#pairing.failedAfterCommit(appId);
      void this.#grants.revoke(appId, { reason: 'not-delivered', by: null }).then((r) => {
        // the book does not hold the grant (its row was refused by the fold): it is ended as undelivered, and the revoke is
        // kept until the next start writes its row, so the grant cannot come back live at that start
        if (!r.ok) this.#grants.endUndelivered(appId);
      });
    }
    void this.refresh();
  }

  /** Not now on the card: the window declines; the listener ends the card. */
  #reject(cardId: string): void {
    if (this.#pairing.status()?.cardId !== cardId) return;
    this.#pairing.close('declined');
    void this.refresh();
  }

  /**
   * The host's own failure that can no longer succeed (the raise failed, or an accept came back without its signature): the
   * window ends failed. A wrong or cancelled password, or a refused prepare, leaves the card pending (pair-card.ts).
   */
  #abandon(cardId: string): void {
    if (this.#pairing.status()?.cardId !== cardId) return;
    this.#pairing.abort();
    void this.refresh();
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
      this.#keep?.set(false);
      for (const t of this.#timers) clearTimeout(t);
      this.#timers = [];
      clearTimeout(this.#viewTimer);
      this.#viewTimer = undefined;
      for (const t of this.#retries) clearTimeout(t);
      this.#retries.clear();
      this.#unsubscribe();
      this.#o.certificate.stop();
      await this.#chain.catch(() => undefined);
      // an open window ends first (its card is told, while the socket still holds the connection)
      if (this.#pairing.status() !== null) this.#pairing.abort();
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
