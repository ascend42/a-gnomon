/**
 * @symbol #app-link
 *
 * #app-link, the pairing window (design §2.6, step 2c). One window at a time, opened by the person's "Connect an app".
 * Pure: no sockets and no crypto. The caller passes the verified identity (check A and B, as a binding), the app's
 * public key, the six-digit code both sides worked out, and `sameTeam` (the kernel's own comparison with Gnomon's team).
 *
 *   open         one window at a time (app-pairing-busy), its length, the tries limit, the app limit (app-limit), and
 *                the sign-in time that frees a stalled hello. The grant's scopes and names come from the request; its
 *                `until` is the earlier of the request's and the pairLife end (shorten only).
 *   answerHello  the step that decides a pair hello BEFORE the server ephemeral is sent. Answering a hello spends one try
 *                and issues a ticket. Refusals spend nothing: pairing-closed (no window), busy (a card is pending, or a
 *                ticket is in flight), app-limit. With no tries left and nothing in flight, the window ends `tries`.
 *                A relay that takes the answer, computes the code and drops the connection spends its try and never
 *                reaches admit: `drop(ticket)` then frees the slot.
 *   admit        the same connection, after check B passed: the ticket becomes one card with the code. A ticket that is
 *                not the one in flight is refused (no-ticket).
 *   withdraw     the app disconnects or is cancelled while its card is open: the card ends (`cancelled`), the window
 *                stays open for its remaining time and tries.
 *   grantToSign  the exact grant row the card's root signature covers, fixed once.
 *   commit       the signed row. A signature that is not the root's, or does not verify over exactly that row, is
 *                refused and the card stays. The result names the live grants of the same team and identifier: the
 *                caller revokes them as `replaced`. The window closes `connected`.
 *   close        "Not now" on the card is `declined`; "Cancel" on the waiting screen is `cancelled`.
 *   expiry       the window ends at its length, measured from the later of the clock and the log's last time, and a
 *                pending card ends with it (`expired`). `expire` returns that ending once for the caller's pair.ended.
 *
 * Limits and the in-flight ticket. One ticket at a time. A ticket lives until it is admitted, dropped, or its sign-in
 * time (signinMs, from the signinTime setting) runs out, whichever is first. A stalled ticket therefore blocks
 * other hellos for at most signinMs, and each stall costs a try, so the blocking is bounded by tries x signinMs. A
 * busy answer never costs a try and never ends a window that holds a card or a ticket.
 *
 * What the page sees. The card's hashed detail is the contract's closed set (APP_PAIR_DETAIL_KEYS): code,
 * appIdentifier, teamId, sameTeam, profile, scopes, names and until. The app's public key and appId are NOT in it. They
 * are bound to the card this way: the card's cardId maps to exactly one pending record holding the appId and the public
 * key; grantToSign builds the grant row from that record, and the root's signature covers that row (cardId, appId,
 * publicKey, binding). Step 3 must put that row into the card's prepared rows, so the person's password covers it. The
 * code is derived from both ephemeral keys and the app's public key (the channel's commit), so a swapped key changes
 * the code the app shows.
 *
 * Refusals are plain `why` values. The caller maps them to the closed protocol reasons and to pair.ended (`pairEndedOf`).
 */
import { APP_GRANT_SCHEMA, APP_NAMES, APP_PUBLIC_KEY_PATTERN, APP_PROFILES } from '@a-company/gnomon-contracts';
import type { AppBinding, AppGrantBook, AppRootVerifier, AppsPairingStatus, PairLastPairing, PairLastWhy } from './grants.js';

/** One window ending, for the host: the card (if any) the connection holds and the app it names. */
export interface PairEnd {
  why: PairLastWhy;
  cardId?: string;
  appId?: string;
}

export interface PairingOptions {
  /** this log's id, `log:<ULID>`, written into the grant */
  logId: string;
  /** told once per window ending (connected included), before the caller's next step; the host ends the card from it */
  onEnd?: (e: PairEnd) => void;
  /** the grant book: its live grants give the app count and the identity's older grants */
  grants: AppGrantBook;
  root: AppRootVerifier;
  /** the kernel clock (ms) */
  now: () => number;
  /** the log's last time (ms): expiry uses the later of the clock and this */
  logLastMs?: () => number;
  /** fresh ids: `card:<ULID>` and `app:<ULID>` */
  ids: { card: () => string; app: () => string };
}

export interface PairOpenInput {
  /** the window's length in ms (settings: pairWindow) */
  lengthMs: number;
  /** the tries limit (settings: pairTries) */
  triesLimit: number;
  /** the app limit (settings: appsMax) */
  appsMax: number;
  /** the sign-in time in ms (settings: signinTime): how long one hello may stay in flight */
  signinMs: number;
  /** the names the grant sends: a sorted subset of branch, project and title */
  names: readonly string[];
  /** whether the grant includes the `show` scope */
  show: boolean;
  /** the request's `until`: ISO, or null for no end; undefined when the request did not ask */
  requestUntil?: string | null;
  /** the pairLife end (ISO, or null for no end): the grant never outlives it */
  lifeUntil: string | null;
}

export interface PairAdmitInput {
  binding: AppBinding;
  /** the app's P-256 public key, base64 (88 characters) */
  publicKey: string;
  /** the six-digit pairing code, as shown to the person */
  code: string;
  /** the kernel's own comparison: the app's team is Gnomon's team */
  sameTeam: boolean;
}

/** The app-pair card's hashed detail: the contract's closed set (APP_PAIR_DETAIL_KEYS). */
export interface PairCardDetail {
  code: string;
  appIdentifier: string;
  teamId: string;
  sameTeam: boolean;
  profile: 'developer-id' | 'development';
  scopes: ('view' | 'show')[];
  names: string[];
  /** ISO, or null for no end */
  until: string | null;
}

/** The grant row, exactly as the root signs it (the closed keys of gnomon-app-grant:v1). */
export type PairGrantRow = Record<string, unknown>;

export type PairOpenResult = { ok: true; pairing: AppsPairingStatus } | { ok: false; why: 'app-pairing-busy' | 'app-limit' | 'bad-params' };

/** A hello answer: a ticket (one try spent) or a refusal that spent nothing. */
export type PairHelloResult =
  | { ok: true; ticket: string; triesLeft: number }
  | { ok: false; why: 'pairing-closed' | 'busy' | 'app-limit' };

export type PairAdmitResult =
  | { ok: true; cardId: string; appId: string; detail: PairCardDetail }
  | { ok: false; why: 'pairing-closed' | 'no-ticket' | 'bad-params' | 'app-limit'; ended?: PairLastWhy };

export type PairDropResult = { ok: true; ended?: PairLastWhy } | { ok: false; why: 'pairing-closed' | 'no-ticket' };

export type PairWithdrawResult = { ok: true; ended: 'cancelled'; windowEnded?: PairLastWhy } | { ok: false; why: 'no-card' };

export type PairGrantResult = { ok: true; grant: PairGrantRow } | { ok: false; why: 'no-card' };

export type PairCommitResult =
  | { ok: true; payload: { appId: string; grant: PairGrantRow; sig: { signer: string; sig: string }; by: string | null }; replaces: string[]; ended: 'connected' }
  | { ok: false; why: 'no-card' | 'bad-signature' | 'bad-params' | 'app-limit'; ended?: 'failed' };

export type PairCloseResult = { ok: true; ended: 'declined' | 'cancelled'; hadCard: boolean } | { ok: false; why: 'pairing-closed' };

/** pair.ended for a window ending: tries reads as failed (the app is told something else may be connecting). */
export function pairEndedOf(why: PairLastWhy): 'declined' | 'cancelled' | 'expired' | 'failed' | null {
  if (why === 'connected') return null;
  if (why === 'tries') return 'failed';
  return why;
}

interface Pending {
  cardId: string;
  appId: string;
  binding: AppBinding;
  publicKey: string;
  detail: PairCardDetail;
  scopes: ('view' | 'show')[];
  names: string[];
  until: string | null;
  /** the grant row, fixed when the card's grant is prepared */
  row: PairGrantRow | null;
}

interface Ticket {
  id: string;
  expiresAt: number;
}

interface Window {
  endsAt: number;
  signinMs: number;
  triesLeft: number;
  appsMax: number;
  scopes: ('view' | 'show')[];
  names: string[];
  until: string | null;
  ticket: Ticket | null;
  pending: Pending | null;
}

const CODE = /^[0-9]{6}$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const ISO = (ms: number): string => new Date(ms).toISOString();

export class PairingWindow {
  readonly #o: PairingOptions;
  #window: Window | null = null;
  /** an ending that happened inside another call (a sweep), not yet reported by expire() */
  #unreported: { why: PairLastWhy; hadCard: boolean } | null = null;
  #last: PairLastPairing | null = null;
  #ticketSeq = 0;

  constructor(o: PairingOptions) {
    this.#o = o;
  }

  #nowMs(): number {
    return Math.max(this.#o.now(), this.#o.logLastMs?.() ?? 0);
  }

  /** Close the window when its time is past; free an expired ticket; end a window that is out of tries with nothing left. */
  #sweep(): void {
    const w = this.#window;
    if (!w) return;
    const now = this.#nowMs();
    if (now >= w.endsAt) {
      const hadCard = w.pending !== null;
      const why = this.#end('expired', w.pending);
      this.#unreported = { why, hadCard };
      return;
    }
    if (w.ticket && now >= w.ticket.expiresAt) w.ticket = null;
    const ended = this.#maybeTriesEnd();
    if (ended) this.#unreported = { why: ended, hadCard: false };
  }

  /** The window ends `tries` when no tries are left and no card or ticket holds it open. */
  #maybeTriesEnd(): PairLastWhy | undefined {
    const w = this.#window;
    if (!w || w.triesLeft > 0 || w.pending || w.ticket) return undefined;
    return this.#end('tries', null);
  }

  /** End the window now and record how it ended. */
  #end(why: PairLastWhy, pending: Pending | null | undefined): PairLastWhy {
    this.#window = null;
    this.#record(why, pending ?? null);
    return why;
  }

  #record(why: PairLastWhy, pending: Pending | null): void {
    this.#last = { at: ISO(this.#nowMs()), why, ...(pending ? { appId: pending.appId } : {}) };
    this.#o.onEnd?.({ why, ...(pending ? { cardId: pending.cardId, appId: pending.appId } : {}) });
  }

  /** The window's ending, once, when it ran out or ran out of tries (the caller's pair.ended, via pairEndedOf). */
  expire(): { why: PairLastWhy; hadCard: boolean } | null {
    this.#sweep();
    const u = this.#unreported;
    this.#unreported = null;
    return u ? { why: u.why, hadCard: u.hadCard } : null;
  }

  /** The last pairing's ending, for status.apps.lastPairing (null before any has ended). */
  lastPairing(): PairLastPairing | null {
    return this.#last ? { ...this.#last } : null;
  }

  #liveCount(exceptFor?: AppBinding): number {
    const live = this.#o.grants.live(this.#o.now(), this.#o.logLastMs?.());
    return live.filter((g) => !exceptFor || g.binding.teamId !== exceptFor.teamId || g.binding.identifier !== exceptFor.identifier).length;
  }

  /** Open the window (the person pressed "Connect an app"). */
  open(input: PairOpenInput): PairOpenResult {
    this.#sweep();
    if (this.#window) return { ok: false, why: 'app-pairing-busy' };
    if (!Number.isSafeInteger(input.lengthMs) || input.lengthMs <= 0) return { ok: false, why: 'bad-params' };
    if (!Number.isSafeInteger(input.triesLimit) || input.triesLimit < 1) return { ok: false, why: 'bad-params' };
    if (!Number.isSafeInteger(input.appsMax) || input.appsMax < 1) return { ok: false, why: 'bad-params' };
    if (!Number.isSafeInteger(input.signinMs) || input.signinMs <= 0) return { ok: false, why: 'bad-params' };
    const names = namesOf(input.names);
    if (!names) return { ok: false, why: 'bad-params' };
    const now = this.#nowMs();
    if (typeof input.requestUntil === 'string') {
      const t = Date.parse(input.requestUntil);
      if (!Number.isFinite(t) || t <= now) return { ok: false, why: 'bad-params' };
    }
    if (this.#liveCount() >= input.appsMax) return { ok: false, why: 'app-limit' };
    this.#unreported = null;
    this.#window = {
      endsAt: now + input.lengthMs,
      signinMs: input.signinMs,
      triesLeft: input.triesLimit,
      appsMax: input.appsMax,
      scopes: input.show ? ['show', 'view'] : ['view'],
      names,
      until: untilOf(input.requestUntil, input.lifeUntil),
      ticket: null,
      pending: null,
    };
    return { ok: true, pairing: this.status() as AppsPairingStatus };
  }

  /**
   * A pair hello, before the server ephemeral is sent. Spends one try and issues a ticket when it is answered; the
   * refusals spend nothing. The ticket expires with the sign-in time, so a stalled hello frees the slot.
   */
  answerHello(): PairHelloResult {
    this.#sweep();
    const w = this.#window;
    if (!w) return { ok: false, why: 'pairing-closed' };
    if (w.pending || w.ticket) return { ok: false, why: 'busy' };
    if (this.#liveCount() >= w.appsMax) return { ok: false, why: 'app-limit' };
    if (w.triesLeft <= 0) return { ok: false, why: 'pairing-closed' };
    const now = this.#nowMs();
    w.triesLeft--;
    this.#ticketSeq++;
    w.ticket = { id: `ticket-${this.#ticketSeq}`, expiresAt: Math.min(now + w.signinMs, w.endsAt) };
    return { ok: true, ticket: w.ticket.id, triesLeft: w.triesLeft };
  }

  /** The hello's connection ended first (or the check failed): the ticket is freed; its try stays spent. */
  drop(ticket: string): PairDropResult {
    this.#sweep();
    const w = this.#window;
    if (!w) return { ok: false, why: 'pairing-closed' };
    if (!w.ticket || w.ticket.id !== ticket) return { ok: false, why: 'no-ticket' };
    w.ticket = null;
    const ended = this.#maybeTriesEnd();
    return ended ? { ok: true, ended } : { ok: true };
  }

  /** The ticket's hello passed check B: one card with the code. */
  admit(ticket: string, input: PairAdmitInput): PairAdmitResult {
    this.#sweep();
    const w = this.#window;
    if (!w) return { ok: false, why: 'pairing-closed' };
    if (!w.ticket || w.ticket.id !== ticket) return { ok: false, why: 'no-ticket' };
    if (!isObj(input) || !isObj(input.binding) || typeof input.publicKey !== 'string' || !APP_PUBLIC_KEY_PATTERN.test(input.publicKey) || typeof input.code !== 'string' || !CODE.test(input.code) || typeof input.sameTeam !== 'boolean') {
      return { ok: false, why: 'bad-params' };
    }
    const binding = input.binding as unknown as AppBinding;
    if (!(APP_PROFILES as readonly string[]).includes(binding.profile)) return { ok: false, why: 'bad-params' };
    w.ticket = null;
    if (this.#liveCount(binding) >= w.appsMax) {
      const ended = this.#maybeTriesEnd();
      return ended ? { ok: false, why: 'app-limit', ended } : { ok: false, why: 'app-limit' };
    }
    const appId = this.#o.ids.app();
    const cardId = this.#o.ids.card();
    const detail: PairCardDetail = {
      code: input.code,
      appIdentifier: binding.identifier,
      teamId: binding.teamId,
      sameTeam: input.sameTeam,
      profile: binding.profile,
      scopes: [...w.scopes],
      names: [...w.names],
      until: w.until,
    };
    w.pending = {
      cardId,
      appId,
      binding: { ...binding },
      publicKey: input.publicKey,
      detail,
      scopes: [...w.scopes],
      names: [...w.names],
      until: w.until,
      row: null,
    };
    return { ok: true, cardId, appId, detail: { ...detail, scopes: [...detail.scopes], names: [...detail.names] } };
  }

  /** The app disconnected, or the person cancelled its card: the card ends; the window stays for its time and tries. */
  withdraw(cardId: string): PairWithdrawResult {
    this.#sweep();
    const w = this.#window;
    const p = w?.pending;
    if (!w || !p || p.cardId !== cardId) return { ok: false, why: 'no-card' };
    w.pending = null;
    this.#record('cancelled', p);
    const windowEnded = this.#maybeTriesEnd();
    return windowEnded ? { ok: true, ended: 'cancelled', windowEnded } : { ok: true, ended: 'cancelled' };
  }

  /** The grant row the card's root signature covers. Fixed on first call, so the signed bytes never change. */
  grantToSign(cardId: string): PairGrantResult {
    this.#sweep();
    const p = this.#window?.pending;
    if (!p || p.cardId !== cardId) return { ok: false, why: 'no-card' };
    if (!p.row) {
      p.row = {
        schemaVersion: APP_GRANT_SCHEMA,
        appId: p.appId,
        publicKey: p.publicKey,
        binding: { kind: 'code-signature', teamId: p.binding.teamId, identifier: p.binding.identifier, profile: p.binding.profile },
        transport: 'local',
        scopes: [...p.scopes],
        names: [...p.names],
        until: p.until,
        cardId: p.cardId,
        createdAt: ISO(this.#nowMs()),
        logId: this.#o.logId,
      };
    }
    return { ok: true, grant: structuredClone(p.row) };
  }

  /**
   * The signed grant: the root's signature over exactly the prepared row. Closes the window `connected`. `replaces` are
   * the live grants of the same team and identifier, which the caller revokes as `replaced`.
   */
  commit(cardId: string, sig: { signer: string; sig: string }, by: string | null): PairCommitResult {
    this.#sweep();
    const w = this.#window;
    const p = w?.pending;
    if (!w || !p || p.cardId !== cardId) return { ok: false, why: 'no-card' };
    if (!isObj(sig) || typeof sig.signer !== 'string' || typeof sig.sig !== 'string' || (by !== null && typeof by !== 'string')) return { ok: false, why: 'bad-params' };
    const prepared = this.grantToSign(cardId);
    if (!prepared.ok) return { ok: false, why: 'no-card' };
    const row = prepared.grant;
    if (this.#o.root.rootKeyId === null || sig.signer !== this.#o.root.rootKeyId) return { ok: false, why: 'bad-signature' };
    let good = false;
    try {
      good = this.#o.root.verifyRow(sig.signer, row, sig.sig);
    } catch {
      good = false;
    }
    if (!good) return { ok: false, why: 'bad-signature' };
    if (this.#liveCount(p.binding) >= w.appsMax) {
      this.#end('failed', p);
      return { ok: false, why: 'app-limit', ended: 'failed' };
    }
    const replaces = this.#o.grants
      .live(this.#o.now(), this.#o.logLastMs?.())
      .filter((g) => g.binding.teamId === p.binding.teamId && g.binding.identifier === p.binding.identifier)
      .map((g) => g.appId);
    const appId = p.appId;
    this.#end('connected', p);
    return { ok: true, payload: { appId, grant: row, sig: { signer: sig.signer, sig: sig.sig }, by }, replaces, ended: 'connected' };
  }

  /** "Not now" (declined) or "Cancel" (cancelled): the window ends at once, with no signature. */
  close(why: 'declined' | 'cancelled'): PairCloseResult {
    this.#sweep();
    const w = this.#window;
    if (!w) return { ok: false, why: 'pairing-closed' };
    const hadCard = w.pending !== null;
    this.#end(why, w.pending);
    return { ok: true, ended: why, hadCard };
  }

  /** Ends the window as failed, whatever its card (the listener is told). An open window only; a pairing that did not finish. */
  abort(): { ok: true; hadCard: boolean } | { ok: false; why: 'pairing-closed' } {
    this.#sweep();
    const w = this.#window;
    if (!w) return { ok: false, why: 'pairing-closed' };
    const hadCard = w.pending !== null;
    this.#end('failed', w.pending);
    return { ok: true, hadCard };
  }

  /**
   * The grant could not be written after commit marked the window connected: the last pairing reads failed, not connected.
   * Returns false when the last ending is not this app's connected.
   */
  failedAfterCommit(appId: string): boolean {
    if (this.#last?.why !== 'connected' || this.#last.appId !== appId) return false;
    this.#last = { at: this.#last.at, why: 'failed', appId };
    return true;
  }

  /** The open window, for status.apps.pairing (null when closed). */
  status(): AppsPairingStatus | null {
    this.#sweep();
    const w = this.#window;
    if (!w) return null;
    return { until: ISO(w.endsAt), triesLeft: w.triesLeft, ...(w.pending ? { cardId: w.pending.cardId } : {}) };
  }
}

/** The names in the contract's order (sorted), or null when they are not a set of known names. */
function namesOf(names: readonly string[]): string[] | null {
  if (!Array.isArray(names) || !names.every((n) => (APP_NAMES as readonly string[]).includes(n))) return null;
  if (new Set(names).size !== names.length) return null;
  return APP_NAMES.filter((n) => names.includes(n));
}

/**
 * The grant's until: the request's, shortened by the pairLife end (never longer). Both are normalised to UTC ISO, so the
 * helper's pattern (a `Z` time) accepts the card; an offset in the request is converted, never copied.
 */
function untilOf(requestUntil: string | null | undefined, lifeUntil: string | null): string | null {
  const life = lifeUntil === null ? null : utcIso(lifeUntil);
  if (typeof requestUntil !== 'string') return life;
  const req = utcIso(requestUntil);
  if (life === null) return req;
  return Date.parse(req) < Date.parse(life) ? req : life;
}

function utcIso(text: string): string {
  return new Date(Date.parse(text)).toISOString();
}
