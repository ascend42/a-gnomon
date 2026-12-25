/**
 * @symbol #app-link
 *
 * #app-link, the grant book (design §1.3 rules, §2.9 revoke order, step 2c). The paired apps, DERIVED from the
 * kernel log's rows; nothing is stored elsewhere. Pure: no sockets, no crypto, no clock of its own (the caller passes
 * `now` and the log's last time), no logging (kernel events are rows).
 *
 *   grant.app{appId, grant, sig, by}  counts only when it is a kernel-key row from the kernel principal, its grant
 *                                     passes the contract (validateKindPayload), grant.logId names THIS log, and the
 *                                     root signature (verifyRow over exactly the grant) is good. A row that fails any
 *                                     of these consumes nothing, so a junk first row never blocks the valid one.
 *   the first valid grant per appId counts; each cardId works once; a repeat is ignored.
 *   app.revoked{appId, reason, by}    counts from any key in the chain (narrowing.ts) of the kernel principal. A revoked
 *                                     appId stays revoked whatever the row order: a grant that arrives after its revoke
 *                                     does not count.
 *   newest per identity               only the newest valid grant for a team and identifier is live. Pairing again
 *                                     leaves one key, even when the older grant's revoke is not written yet.
 *   expiry                            `until` is compared with the LATER of the clock and the log's last time, so
 *                                     turning the clock back does not revive a grant.
 *
 * Revoke (`revoke`): the grant ends in memory first, the connection listeners are told (so connections drop), and the
 * row is written. A failed write is retried with backoff and shows as `revokePending` in status until it lands. A
 * revoke still pending when the kernel stops is kept in the pending-revoke store (revoke-store.ts): the next start honours
 * it before anything is served, and writes its row. A damaged store is reported (`notice`), never silently ignored.
 */
import { validateKindPayload, type AppScopeKind } from '@a-company/gnomon-contracts';
import { isNarrowingRow } from '../log/narrowing.js';

/** One log row as the book reads it. `seq` is the log position; rows must be folded in log order (duplicates are ignored). */
export interface AppRow {
  seq: number;
  kind: string;
  principal?: string;
  keyId?: string;
  /** the envelope time (ISO), used for display only (status lastSeenAt) */
  at?: string;
  payload?: unknown;
}

/** The kernel's trust in the chain (KernelLog.isKernelKey, as standing-grant.ts takes it). */
export interface AppKernelTrust {
  principal: string;
  isKernelKey: (keyId: string, seq?: number) => boolean;
}

/** The root authority's row check (RowVerifier in identity/registry.ts), reduced to what this book uses. */
export interface AppRootVerifier {
  readonly rootKeyId: string | null;
  verifyRow: (signer: string, row: unknown, sigB64: string) => boolean;
}

/** human: the person; replaced: a re-pairing; not-delivered: the grant row landed but the app was never told (by null). */
export type AppRevokeReason = 'human' | 'replaced' | 'not-delivered';
/** status.apps.lastPairing.why (the contract's APP_LAST_PAIRING_WHYS). */
export type PairLastWhy = 'connected' | 'expired' | 'cancelled' | 'declined' | 'failed' | 'tries';
/** status.apps.lastPairing: how the last pairing window's attempt ended. */
export interface PairLastPairing {
  at: string;
  why: PairLastWhy;
  appId?: string;
}
export type AppScopeList = readonly ('view' | 'show')[];

export interface AppBinding {
  kind: 'code-signature';
  teamId: string;
  identifier: string;
  profile: 'developer-id' | 'development';
}

/** A live (or revoke-pending) paired app, as the book holds it. */
export interface AppGrant {
  appId: string;
  publicKey: string;
  binding: AppBinding;
  transport: 'local';
  scopes: AppScopeList;
  names: readonly string[];
  /** ISO time, or null for no end */
  until: string | null;
  cardId: string;
  createdAt: string;
  logId: string;
  /** the log position of the grant row */
  seq: number;
  /** the grant row's `by` (the principal who accepted the card) */
  by: string | null;
  /** the reason the grant was revoked, in memory or in the log; null while live */
  revoked: AppRevokeReason | null;
  /** true while a revoke is ended in memory but its row is not written yet */
  revokePending: boolean;
}

export interface AppRevokeListener {
  (appId: string, reason: AppRevokeReason): void;
}

export interface AppRevokeOptions {
  /** writes one kernel row; rejects when the row was not written */
  append: (kind: 'app.revoked', payload: { appId: string; reason: AppRevokeReason; by: string | null }) => Promise<void>;
  /** schedules a retry; default: setTimeout, unref'd */
  schedule?: (fn: () => void, ms: number) => void;
  /** first retry delay and the cap of the backoff */
  retryBaseMs?: number;
  retryMaxMs?: number;
}

/** A revoke that is ended in memory but whose row is not in the log yet (kept by revoke-store.ts across a stop). */
export interface PendingRevoke {
  appId: string;
  reason: AppRevokeReason;
  by: string | null;
}

/** The small store of pending revokes. `load` reports `damaged` when the file was unreadable or malformed, or was saved with that mark (its valid entries are kept). */
export interface PendingRevokeStore {
  load: () => { entries: PendingRevoke[]; damaged: boolean };
  /** replaces the whole set atomically; throws when the write did not land */
  save: (entries: PendingRevoke[], damaged: boolean) => void;
}

/**
 * The public key of a grant the kernel has validly signed for this log, whatever its state now (live, revoked, expired
 * or replaced). It grants NO access: it is not an AppGrant, has no state, and is never in the live list. The socket uses
 * it only to open the encrypted channel that answers `not-paired` to an app whose grant is gone. An id that was never
 * validly granted has no KnownAppKey.
 */
export interface KnownAppKey {
  readonly appId: string;
  readonly publicKey: string;
}

export interface AppBookOptions {
  /** this log's id, `log:<ULID>`: a grant for another log does not count */
  logId: string;
  trust: AppKernelTrust;
  root: AppRootVerifier;
  revoke: AppRevokeOptions;
  /** the pending-revoke store (revoke-store.ts): honoured at construction, before anything is folded or served */
  pending?: PendingRevokeStore;
}

export type AppRevokeResult = { ok: true; pending: boolean; changed: boolean } | { ok: false; why: 'not-found' };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const identityKey = (teamId: string, identifier: string): string => `${teamId}/${identifier}`;

/** Milliseconds since the epoch of an ISO time, or NaN. */
const timeOf = (iso: string): number => Date.parse(iso);

/** The row kinds the grant book folds (the settings book folds app.settings). */
const BOOK_KINDS: ReadonlySet<string> = new Set(['grant.app', 'app.revoked', 'app.connected', 'app.refused']);

export class AppGrantBook {
  readonly #o: AppBookOptions;
  readonly #grants = new Map<string, AppGrant>();
  /** appId → the reason it was revoked, for ids with no grant in this book too (a grant that comes later is refused) */
  readonly #revoked = new Map<string, AppRevokeReason>();
  readonly #usedCards = new Set<string>();
  /** identity key → the appId of its newest valid grant (the higher log position) */
  readonly #newest = new Map<string, string>();
  /** appId → the last `app.connected` row the kernel wrote for it (by log position: a row that lands late does not win) */
  readonly #seen = new Map<string, { at: string; seq: number }>();
  /** appId → the last `app.refused` row the kernel wrote for it (by log position) */
  readonly #refused = new Map<string, { at: string | null; why: string; seq: number }>();
  readonly #listeners = new Set<AppRevokeListener>();
  /** a revoke ended in memory whose row is not written yet */
  readonly #pending = new Map<string, { reason: AppRevokeReason; by: string | null; attempts: number }>();
  /** appId → the public key of its first validly signed grant (known(): never a grant, never access) */
  readonly #keys = new Map<string, string>();
  #saveFailed = false;
  #storeDamaged = false;
  /** the log positions folded so far: a replay of one is ignored, a row that lands late is not */
  readonly #folded = new Set<number>();

  constructor(o: AppBookOptions) {
    this.#o = o;
    if (!o.pending) return;
    // a revoke pending at the last stop stays revoked: honoured here, before any row is folded or anything is served
    try {
      const loaded = o.pending.load();
      this.#storeDamaged = loaded.damaged;
      for (const e of loaded.entries) {
        if (typeof e.appId !== 'string' || (e.reason !== 'human' && e.reason !== 'replaced' && e.reason !== 'not-delivered')) continue;
        this.#revoked.set(e.appId, e.reason);
        this.#pending.set(e.appId, { reason: e.reason, by: e.by ?? null, attempts: 0 });
      }
    } catch {
      this.#storeDamaged = true;
    }
  }

  /** The public key of a validly signed grant for this log (see KnownAppKey: it grants nothing). */
  known(appId: string): KnownAppKey | null {
    const publicKey = this.#keys.get(appId);
    return publicKey === undefined ? null : { appId, publicKey };
  }

  /**
   * Whether the pending-revoke store lost entries: it could not be read at some start (its valid entries were honoured), so
   * a disconnect may have been forgotten. Every later save keeps the mark, so neither Gnomon's own rewrite nor a restart
   * ends it: only the person's own disconnect does (damageSeen).
   */
  storeDamaged(): boolean {
    return this.#storeDamaged;
  }

  /** The person disconnected an app after the damage: they have seen the list, so the mark ends and the store is saved without it. */
  damageSeen(): void {
    if (!this.#storeDamaged) return;
    this.#storeDamaged = false;
    this.#persist();
  }

  /** False when the last save of the pending-revoke store failed: the revokes are held in memory and shown as not saved. */
  pendingSaved(): boolean {
    return this.#o.pending !== undefined && !this.#saveFailed;
  }

  /** Retry every pending revoke's row write now (step 3 calls this once the log is open). Resolves with the rows written. */
  async resumePending(): Promise<number> {
    let written = 0;
    for (const appId of [...this.#pending.keys()]) {
      if (await this.#write(appId)) written++;
    }
    return written;
  }

  /** Write the pending set to the store; a failed save keeps the revokes pending in memory (never dropped). */
  #persist(): void {
    const store = this.#o.pending;
    if (!store) return;
    try {
      store.save([...this.#pending].map(([appId, p]) => ({ appId, reason: p.reason, by: p.by })), this.#storeDamaged);
      this.#saveFailed = false;
    } catch {
      this.#saveFailed = true;
    }
  }

  /**
   * Fold one committed row. Rows may land out of log order (an append resolves after a later row was folded), so the
   * book keeps the positions it has folded: a replay of one is ignored, and a row of a kind the book does not use never
   * touches that record. Order matters where it counts: a revoke leaves a tombstone, and the times keep the newest row.
   */
  fold(row: AppRow): void {
    if (!BOOK_KINDS.has(row.kind)) return;
    if (typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq) || this.#folded.has(row.seq)) return;
    this.#folded.add(row.seq);
    if (row.principal !== this.#o.trust.principal || typeof row.keyId !== 'string') return;
    const kernelKey = this.#o.trust.isKernelKey(row.keyId, row.seq);
    if (row.kind === 'app.revoked') {
      if (!kernelKey && !isNarrowingRow(row.kind, row.payload)) return;
      if (validateKindPayload('app.revoked', row.payload).length) return;
      const p = row.payload as { appId: string; reason: AppRevokeReason; by: string | null };
      this.#cut(p.appId, p.reason, true);
      return;
    }
    if (!kernelKey) return;
    if (row.kind === 'grant.app') this.#grant(row);
    else if (row.kind === 'app.connected' && isObj(row.payload) && typeof row.payload.appId === 'string') {
      const seen = this.#seen.get(row.payload.appId);
      if (validateKindPayload('app.connected', row.payload).length === 0 && row.at && (seen === undefined || row.seq > seen.seq)) {
        this.#seen.set(row.payload.appId, { at: row.at, seq: row.seq });
      }
    } else if (row.kind === 'app.refused' && isObj(row.payload) && typeof row.payload.appId === 'string') {
      const refused = this.#refused.get(row.payload.appId);
      if (validateKindPayload('app.refused', row.payload).length === 0 && (refused === undefined || row.seq > refused.seq)) {
        this.#refused.set(row.payload.appId, { at: row.at ?? null, why: String(row.payload.why), seq: row.seq });
      }
    }
  }

  #grant(row: AppRow): void {
    if (validateKindPayload('grant.app', row.payload).length) return;
    const p = row.payload as { appId: string; grant: Record<string, unknown> & { cardId: string; logId: string; appId: string }; sig: { signer: string; sig: string }; by: string | null };
    const g = p.grant;
    if (g.appId !== p.appId || g.logId !== this.#o.logId) return; // another log, or a grant naming another app
    if (this.#o.root.rootKeyId === null || p.sig.signer !== this.#o.root.rootKeyId) return;
    let good = false;
    try {
      good = this.#o.root.verifyRow(p.sig.signer, g, p.sig.sig);
    } catch {
      good = false;
    }
    if (!good) return;
    if (!this.#keys.has(p.appId)) this.#keys.set(p.appId, g.publicKey as string);
    if (this.#grants.has(p.appId) || this.#usedCards.has(g.cardId)) return;
    // a revoke that is only pending (loaded from the store, or its row not yet written) still holds the grant in the book
    const revoked = this.#revoked.get(p.appId) ?? null;
    if (revoked !== null && !this.#pending.has(p.appId)) return;
    const binding = g.binding as unknown as AppBinding;
    const grant: AppGrant = {
      appId: p.appId,
      publicKey: g.publicKey as string,
      binding: { ...binding },
      transport: 'local',
      scopes: [...(g.scopes as AppScopeList)],
      names: [...(g.names as string[])],
      until: (g.until as string | null) ?? null,
      cardId: g.cardId,
      createdAt: g.createdAt as string,
      logId: g.logId,
      seq: row.seq,
      by: p.by ?? null,
      revoked,
      revokePending: revoked !== null,
    };
    this.#usedCards.add(g.cardId);
    this.#grants.set(p.appId, grant);
    // the newest is the grant with the higher log position, not the one that arrived last (Aegis N2)
    const key = identityKey(binding.teamId, binding.identifier);
    const held = this.#newest.get(key);
    const heldSeq = held === undefined ? -1 : (this.#grants.get(held)?.seq ?? -1);
    if (held === undefined || row.seq > heldSeq) this.#newest.set(key, p.appId);
  }

  /**
   * The one place a grant ends, from a row (`fromRow`) or from a revoke. Idempotent; listeners hear only a live grant's
   * end. A row is the record, so a row clears the pending write; a revoke keeps it until the write lands.
   */
  #cut(appId: string, reason: AppRevokeReason, fromRow: boolean): void {
    if (fromRow) {
      // the row is the record: a write that reported failure but landed must not leave the revoke pending
      if (this.#pending.delete(appId)) this.#persist();
      const held = this.#grants.get(appId);
      if (held) held.revokePending = false;
    }
    if (!this.#revoked.has(appId)) this.#revoked.set(appId, reason);
    const g = this.#grants.get(appId);
    if (!g || g.revoked) return;
    g.revoked = reason;
    g.revokePending = !fromRow;
    for (const l of [...this.#listeners]) {
      try {
        l(appId, reason);
      } catch {
        // a listener's failure never keeps the access cut: the other listeners still hear it and the row is written
      }
    }
  }

  /** Listen for revokes: a listener is told before the row is written, so connections drop first. Returns the unsubscribe. */
  onRevoke(listener: AppRevokeListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Revoke one live app (design §2.9): end it in memory, tell the listeners, then write `app.revoked`. Resolves once the
   * first write attempt is done: `pending` says the write has not landed and is being retried.
   */
  revoke(appId: string, by: { reason: AppRevokeReason; by: string | null }): Promise<AppRevokeResult> {
    const g = this.#grants.get(appId);
    if (!g) return Promise.resolve({ ok: false, why: 'not-found' });
    if (g.revoked) {
      if (!g.revokePending) return Promise.resolve({ ok: true, pending: false, changed: false });
      return Promise.resolve({ ok: true, pending: true, changed: false });
    }
    g.revokePending = true;
    this.#pending.set(appId, { reason: by.reason, by: by.by, attempts: 0 });
    // the connections end first, so a slow disk never delays a disconnect; then the save, BEFORE the append, so a stop
    // during the write loses nothing. A failed save never blocks the revoke.
    this.#cut(appId, by.reason, false);
    this.#persist();
    return this.#write(appId).then((written) => ({ ok: true as const, pending: !written, changed: true }));
  }

  /**
   * A grant whose append reported failure may still have landed: the kernel log can reject a critical append after its row
   * committed (ENGINE anchor-failed). The log marks such a row, and log.read never returns it, so it does not count. The app
   * is ended in memory as not-delivered, by nobody, and the revoke is saved to the pending store (never dropped). Its row is
   * written when the revoke is retried, or by resumePending at the next start. Accepts an appId the book does not know; it
   * writes no row now.
   */
  endUndelivered(appId: string): void {
    const g = this.#grants.get(appId);
    if (g?.revoked) return;
    this.#pending.set(appId, { reason: 'not-delivered', by: null, attempts: 0 });
    this.#cut(appId, 'not-delivered', false);
    this.#persist();
  }

  /** Try the row write; on failure schedule the next try with backoff, until the row lands. */
  #write(appId: string): Promise<boolean> {
    const p = this.#pending.get(appId);
    if (!p) return Promise.resolve(true);
    p.attempts++;
    // a synchronous throw from the append is a failed append, like a rejected one
    return new Promise<void>((resolve) => resolve(this.#o.revoke.append('app.revoked', { appId, reason: p.reason, by: p.by })))
      .then(
        () => {
          this.#pending.delete(appId);
          this.#persist();
          const g = this.#grants.get(appId);
          if (g) g.revokePending = false;
          return true;
        },
        () => {
          // the failed write is saved at once: the revoke must survive a stop before the next try
          this.#persist();
          const base = this.#o.revoke.retryBaseMs ?? 1000;
          const cap = this.#o.revoke.retryMaxMs ?? 60_000;
          const ms = Math.min(cap, base * 2 ** Math.min(p.attempts - 1, 20));
          const schedule = this.#o.revoke.schedule ?? defaultSchedule;
          schedule(() => {
            if (this.#pending.has(appId)) void this.#write(appId);
          }, ms);
          return false;
        },
      );
  }

  /** Whether a grant is live at `now`: not revoked, the newest for its identity, and not past its end. */
  #isLive(g: AppGrant, effNow: number): boolean {
    if (g.revoked) return false;
    if (this.#newest.get(identityKey(g.binding.teamId, g.binding.identifier)) !== g.appId) return false;
    if (g.until !== null && !(timeOf(g.until) > effNow)) return false;
    return true;
  }

  /** The effective clock: the later of `now` and the log's last time (expiry never runs backwards). */
  static effectiveNow(now: number, logLastMs: number | undefined): number {
    return Math.max(now, logLastMs ?? 0);
  }

  /** The live grants at `now`. */
  live(now: number, logLastMs?: number): AppGrant[] {
    const eff = AppGrantBook.effectiveNow(now, logLastMs);
    return [...this.#grants.values()].filter((g) => this.#isLive(g, eff)).map(copy);
  }

  /** The live grant of one app, or null. */
  get(appId: string, now: number, logLastMs?: number): AppGrant | null {
    const g = this.#grants.get(appId);
    return g && this.#isLive(g, AppGrantBook.effectiveNow(now, logLastMs)) ? copy(g) : null;
  }

  /** The live grants of one team and identifier (at most one, by the newest rule). */
  liveFor(teamId: string, identifier: string, now: number, logLastMs?: number): AppGrant | null {
    const id = this.#newest.get(identityKey(teamId, identifier));
    return id === undefined ? null : this.get(id, now, logLastMs);
  }

  /** Whether an app id was revoked in this log (the book's memory: no grant after it counts). */
  wasRevoked(appId: string): AppRevokeReason | null {
    return this.#revoked.get(appId) ?? null;
  }

  /** The apps status lists: live grants and grants whose revoke is pending (not superseded). */
  listed(now: number, logLastMs?: number): AppGrant[] {
    const eff = AppGrantBook.effectiveNow(now, logLastMs);
    return [...this.#grants.values()]
      .filter((g) => (g.revokePending && !this.#superseded(g)) || this.#isLive(g, eff))
      .map(copy);
  }

  #superseded(g: AppGrant): boolean {
    return this.#newest.get(identityKey(g.binding.teamId, g.binding.identifier)) !== g.appId;
  }

  /** The last `app.connected` time the kernel wrote for an app, or undefined. */
  lastSeen(appId: string): string | undefined {
    return this.#seen.get(appId)?.at;
  }

  /** The last `app.refused` the kernel wrote for an app, or undefined. */
  lastRefused(appId: string): { at: string | null; why: string } | undefined {
    const r = this.#refused.get(appId);
    return r ? { at: r.at, why: r.why } : undefined;
  }
}

function copy(g: AppGrant): AppGrant {
  return { ...g, binding: { ...g.binding }, scopes: [...g.scopes], names: [...g.names] };
}

function defaultSchedule(fn: () => void, ms: number): void {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
}

/* ── status (design §1.3 status.apps) ───────────────────────────────────────────────────────────────────────────── */

export type AppsAvailable = { available: true } | { available: false; why: 'helper-too-old' | 'no-root' | 'no-certificate' | 'platform' | 'not-listening' };

export interface AppsPairingStatus {
  /** ISO time the window ends */
  until: string;
  triesLeft: number;
  cardId?: string;
}

export interface AppsStatusRow {
  appId: string;
  binding: AppBinding;
  scopes: AppScopeList;
  names: readonly string[];
  until: string | null;
  pairedAt: string;
  lastSeenAt?: string;
  connected: boolean;
  lastRefused?: { at: string | null; why: string };
  revokePending: boolean;
}

/** status.apps.settings: every stored scope with its rev, its trusted values and its caps (absent when it has none). */
export interface AppsSettingsStatusRow {
  scope: { kind: AppScopeKind; teamId?: string; identifier?: string; repoKey?: string };
  rev: number;
  values: Record<string, unknown>;
  caps?: Record<string, unknown>;
}

export interface AppsStatus {
  available: AppsAvailable;
  pairing: AppsPairingStatus | null;
  apps: AppsStatusRow[];
  settings: AppsSettingsStatusRow[];
  lastPairing?: PairLastPairing;
  /** 'attempts' while the hello cap is refusing new connections (the host adds it; absent otherwise) */
  busy?: 'attempts';
  /** 'revokes-damaged' while the pending-revoke store is damaged (the host adds it; absent otherwise) */
  notice?: 'revokes-damaged';
}

/**
 * The design's status.apps. The caller gives what the book does not hold: whether the platform can offer apps, the
 * open window (or null), the settings' stored scopes (AppSettingsBook.scopes()), and the connected app ids.
 */
export function appsStatus(o: {
  available: AppsAvailable;
  pairing: AppsPairingStatus | null;
  grants: AppGrantBook;
  settings: { scopes: () => AppsSettingsStatusRow[] };
  connected: ReadonlySet<string>;
  now: number;
  logLastMs?: number;
  /** the last pairing's ending (PairingWindow.lastPairing()); omitted from status until one has ended */
  lastPairing?: PairLastPairing | null;
}): AppsStatus {
  const apps = o.grants.listed(o.now, o.logLastMs).map((g): AppsStatusRow => {
    const seen = o.grants.lastSeen(g.appId);
    const refused = o.grants.lastRefused(g.appId);
    return {
      appId: g.appId,
      binding: { ...g.binding },
      scopes: [...g.scopes],
      names: [...g.names],
      until: g.until,
      pairedAt: g.createdAt,
      ...(seen !== undefined ? { lastSeenAt: seen } : {}),
      connected: o.connected.has(g.appId),
      ...(refused ? { lastRefused: refused } : {}),
      revokePending: g.revokePending,
    };
  });
  return {
    available: o.available,
    pairing: o.pairing ? { ...o.pairing } : null,
    apps,
    settings: o.settings.scopes(),
    ...(o.lastPairing ? { lastPairing: { ...o.lastPairing } } : {}),
  };
}
