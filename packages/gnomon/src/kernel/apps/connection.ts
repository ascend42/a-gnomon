/**
 * @symbol #app-socket
 *
 * One connection on the app socket (design §2.2 to §2.9; the state machine behind socket.ts). One AppConnection serves one
 * accepted stream, from its first line to its end. Its order, which nothing reorders:
 *
 *   hello (plain) -> check started (verified before the check is asked) -> check A -> [pair: ticket] -> step 2 (plain)
 *   -> step 3 (plain) -> check B -> step 4 (encrypted) -> view and show requests
 *
 *   - The sign-in deadline (signinTime) covers the whole handshake and is cleared when step 4 goes out, or when the
 *     connection ends. A refused auth connection gets only limits.refusedStepMs to send step 3.
 *   - A check child is started only after a valid hello, after the data listener is attached, and only when the socket
 *     allows one more running check. The child is verified before check A is asked. The start can be aborted; the child is
 *     ended on every path: each close() calls check.close() and aborts a start still in progress.
 *   - Between step 3 and check B the app may send one frame. It is held, not opened, and is handled only after B passes.
 *   - Seal only when handing a line to the socket. While the socket is backed up no view is sealed (AppView coalesces),
 *     and at most one show waits, for limits.heldShowMs at most.
 *   - A peer that has not read for limits.unreadMs with bytes waiting is dropped.
 *   - Every outside effect comes in through AppConnectionDeps. Nothing here logs, and an error in any handler closes this
 *     connection only (guard).
 */
import type { RequirementWatch } from './requirement-watch.js';
import type * as net from 'node:net';
import {
  APP_ALIAS_PATTERN,
  APP_LINE_LIMITS,
  APP_PAIR_MODES,
  APP_PROTOCOL,
  appNoSharedProtocolNext,
  type APP_SHOW_REFUSALS,
} from '@a-company/gnomon-contracts';
import { AppChannel, AppChannelError, AppServer, type AppAccepted, type AppMode, type AppServerIdentity } from './channel.js';
import { encodeError, encodeNotification, encodeResult, parseRequest, type AppErrorData, type AppId, type AppRequest } from './protocol.js';
import type { AppCheckAOutcome, AppCheckBOutcome, AppPeer } from '../identity/app-identity.js';
import type { AppGrant, AppGrantBook } from './grants.js';
import type { AppSettingsBook } from './settings.js';
import type { PairCardDetail, PairingWindow } from './pairing.js';
import { AppView, type AppViewRow, type AppViewSettings } from './view.js';
import { AppAliases } from './alias.js';

export type AppShowRefusal = (typeof APP_SHOW_REFUSALS)[number];
export type AppShowOutcome = { readonly ok: true } | { readonly ok: false; readonly why: AppShowRefusal; readonly retryAfterMs?: number };

/** The kernel's certificate for one connection: the identity to sign with, and when its certificate ends (null: none). */
export interface AppServerSource {
  readonly identity: AppServerIdentity;
  readonly expiresAtMs: number | null;
}

/** The rows and settings one app's view is built from, read when a view is sent. */
export type AppViewSource = (grant: AppGrant) => { rows: readonly AppViewRow[]; settings: AppViewSettings };

/** The rows the socket writes, for the kernel log (the caller appends them). */
export type AppSocketRow =
  | { readonly kind: 'app.connected'; readonly payload: { readonly appId: string; readonly cdhash: string; readonly version?: string } }
  | { readonly kind: 'app.refused'; readonly payload: { readonly appId: string; readonly why: 'wrong-program' | 'program-changed' } }
  | { readonly kind: 'app.shown'; readonly payload: { readonly appId: string; readonly hsid: string } };

/** A pairing card the socket raised after check B and admit. The caller builds the card from it. */
export interface AppCardRaised {
  readonly cardId: string;
  readonly appId: string;
  readonly detail: PairCardDetail;
}

/** The part of a check child this file uses (AppCheck satisfies it). */
export interface AppCheckLike {
  a(): Promise<AppCheckAOutcome>;
  b(): Promise<AppCheckBOutcome>;
  close(): void;
}

/** The result of starting one check child: ok with the child, or not started (the app is answered UNAVAILABLE). */
export type AppCheckStarted = { ok: true; check: AppCheckLike } | { ok: false };

/**
 * Starts one check child on the accepted socket, verified before it resolves ok. Aborting `signal` ends the start and the
 * child; the promise then resolves not-ok. Check A is never asked before this resolves ok.
 */
export type AppCheckStarter = (socket: net.Socket, signal: AbortSignal) => Promise<AppCheckStarted>;

/**
 * The named limits of the app socket, in one place. Each one is injectable through AppSocketOptions.limits; none is a
 * person's setting (those are the settings book's, and the per-app caps read from it).
 */
export interface AppSocketLimits {
  /** A refused auth connection must send step 3 within this (and never more than signinTime). */
  readonly refusedStepMs: number;
  /** Refused auth connections held at once; the oldest is ended past it. */
  readonly refusedConnections: number;
  /** Check children being verified or running at once. */
  readonly runningChecks: number;
  /** Valid hellos admitted to a check child per second. */
  readonly hellosPerSecond: number;
  /** The window over which an app's shows are counted against its showRate (a per-minute setting). */
  readonly showWindowMs: number;
  /** A show that waits for a backed-up socket is answered in-use after this. */
  readonly heldShowMs: number;
  /** A peer with bytes waiting that has read nothing for this long is dropped. */
  readonly unreadMs: number;
  /** How long a final line may take to flush before its stream is destroyed. */
  readonly flushMs: number;
}

export const APP_SOCKET_LIMITS: AppSocketLimits = Object.freeze({
  refusedStepMs: 1_000,
  refusedConnections: 2,
  runningChecks: 4,
  hellosPerSecond: 10,
  showWindowMs: 60_000,
  heldShowMs: 5_000,
  unreadMs: 60_000,
  flushMs: 1_000,
});

/** Everything a connection reads or writes outside itself. */
export interface AppConnectionDeps {
  /** Gnomon's own team id, or null when unknown (then no app is the same team). */
  readonly ownTeamId: string | null;
  /** Aegis L3: the repeats of a requirement-failed check (absent: none is recorded for a repeat). */
  readonly requirementWatch?: RequirementWatch;
  readonly gnomonVersion: string;
  /** The 32-byte alias key (alias.ts). */
  readonly aliasKey: Buffer;
  readonly clock: () => number;
  readonly logLastMs: () => number | undefined;
  readonly grants: AppGrantBook;
  readonly settings: AppSettingsBook;
  readonly pairing: PairingWindow;
  readonly view: AppViewSource;
  /** The kernel's identity and certificate for this connection, or null when none can sign now. */
  readonly server: () => AppServerSource | null;
  readonly startCheck: AppCheckStarter;
  /** The show the person asked for. Its ok outcome is recorded as app.shown whatever happens to the connection. */
  readonly show: (grant: AppGrant, hsid: string) => Promise<AppShowOutcome>;
  /** True while a password prompt is open: show is refused. */
  readonly passwordOpen: () => boolean;
  readonly onEvent: (row: AppSocketRow) => void;
  readonly onCard: (card: AppCardRaised) => void;
  readonly limits: AppSocketLimits;
}

/** What the socket offers each connection: its sign-in time, and the caps only the socket can count. */
export interface AppConnectionHost {
  readonly signinMs: number;
  /** Counts the connection against its app's open connections. False when the app or the open pool is full. */
  open(conn: AppConnection, appId: string): boolean;
  /** The connection is over: it no longer counts anywhere. */
  leave(conn: AppConnection): void;
  /** True when one more check child may start (running cap, hello rate); counts the start when true. */
  mayStartCheck(conn: AppConnection): boolean;
  /** After check A passes: the handshake for this team and identifier may go on (connsPerApp per identity). */
  beginHandshake(conn: AppConnection, identity: string): boolean;
  /** A check A refusal was recorded: the socket keeps at most limits.refusedConnections of them. */
  refusedCreated(conn: AppConnection): void;
  /** Counts one show of an app, across its connections, against its showRate per window. */
  showAllowed(appId: string, perMinute: number, now: number): { ok: true } | { ok: false; retryAfterMs: number };
}

type Phase = 'hello' | 'check' | 'step' | 'verify' | 'open' | 'closed';

const HELLO_COMMIT = /^[A-Za-z0-9+/]{43}=$/;
/** The protocol names an app offered, as strings (anything else is not a name). */
function offeredNames(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : [];
}
/** The longest delay one timer may hold (the platform's 32-bit limit). */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** The connection's tick runs at least this often, whatever the pace: a view waits out its pace in pump, not by a long tick. */
const TICK_MAX_MS = 1_000;
/** Milliseconds since `then`, or null when the clock has gone back (the caller decides what that means). */
function sinceMs(now: number, then: number): number | null {
  const d = now - then;
  return d < 0 ? null : d;
}
/** A pairing hello the window refused, as the app is told: code, reason and next step. */
const PAIR_HELLO_FAILS: Readonly<Record<'busy' | 'app-limit' | 'pairing-closed', { code: AppErrorData['code']; reason: string; next: AppErrorData['next'] }>> = Object.freeze({
  busy: { code: 'UNAVAILABLE', reason: 'busy', next: 'retry' },
  'app-limit': { code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' },
  'pairing-closed': { code: 'FORBIDDEN', reason: 'pairing-closed', next: 'pair' },
});
const SHOW_REFUSAL_CODES: Readonly<Record<AppShowRefusal, { code: AppErrorData['code']; next: AppErrorData['next'] }>> = Object.freeze({
  'not-found': { code: 'NOT_FOUND', next: 'none' },
  'not-allowed': { code: 'FORBIDDEN', next: 'none' },
  'in-use': { code: 'UNAVAILABLE', next: 'retry' },
  'rate-limited': { code: 'RATE_LIMITED', next: 'retry' },
  'password-open': { code: 'UNAVAILABLE', next: 'retry' },
  'no-window': { code: 'UNAVAILABLE', next: 'retry' },
});

export class AppConnection {
  readonly #sock: net.Socket;
  readonly #d: AppConnectionDeps;
  readonly #host: AppConnectionHost;
  #phase: Phase = 'hello';
  #closed = false;
  /** received bytes not yet split into lines (never more than one line's cap plus one chunk) */
  #buf: Buffer = Buffer.alloc(0);
  #signin: NodeJS.Timeout | undefined;
  #expiry: NodeJS.Timeout | undefined;
  #tick: NodeJS.Timeout | undefined;
  #batchMs = 0;
  #server: AppServer | undefined;
  #check: AppCheckLike | undefined;
  /** the start of this connection's check child, until it resolves or the connection ends */
  #startAbort: AbortController | undefined;
  /** a check child is being verified or is running and check A has not answered: counted against runningChecks */
  #checkBusy = false;
  #mode: AppMode = 'auth';
  #reqId: AppId | null = null;
  #hello: Record<string, unknown> = {};
  #peer: AppPeer | undefined;
  /** check A refused an auth connection: step 3 still runs, so the app's key can be proved (security rule 2) */
  #refusedA = false;
  /** check A refused for requirement-failed (an app mid-update): answered retry, and recorded only as a repeat (Aegis L3: see requirement-watch.ts) */
  #retryA = false;
  #subject = '';
  #appPublicKey = '';
  /** the six-digit code, kept from step 3 until the card is admitted */
  #code = '';
  #channel: AppChannel | undefined;
  #ticket: string | undefined;
  #cardId: string | undefined;
  /** the app the held card is for (the window's own record of a connected pairing names it) */
  #cardAppId: string | undefined;
  #grant: AppGrant | undefined;
  #view: AppView | undefined;
  #snapped = false;
  #viewPending: AppId | undefined;
  #lastViewAt = Number.NEGATIVE_INFINITY;
  /** the writable backlog at the last tick, and when the peer last made progress on it */
  #lastWritable = 0;
  #progressAt = 0;
  #showing = false;
  /** one show waiting for the socket to be ready (the slot); a newer one replaces it; heldAt is when it was taken */
  #heldShow: { id: AppId; alias: string } | undefined;
  #heldAt = 0;
  /** the one frame received between step 3 and check B: held, opened only after B */
  #early: string | undefined;

  constructor(sock: net.Socket, deps: AppConnectionDeps, host: AppConnectionHost) {
    this.#sock = sock;
    this.#d = deps;
    this.#host = host;
    // the data listener first: a stream handed to a child is read only once someone listens (identity/app-identity.ts)
    sock.on('data', (chunk: Buffer) => this.#onData(chunk));
    sock.on('drain', () => {
      this.#progressAt = this.#d.clock();
      this.#guard(() => this.#pump());
    });
    sock.on('end', () => this.close());
    sock.on('error', () => this.close());
    sock.on('close', () => this.close());
    this.#signin = setTimeout(() => this.close(), host.signinMs);
  }

  /** The pairing card this connection holds, until it is decided. */
  get cardId(): string | undefined {
    return this.#cardId;
  }

  /** The app this connection is open for, or undefined before step 4. */
  get appId(): string | undefined {
    return this.#grant?.appId;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** True until a valid hello has arrived: such a stranger is the first one the socket ends to make room. */
  get awaitingHello(): boolean {
    return this.#phase === 'hello';
  }

  /** True when check A refused this auth connection: it may hold a handshake slot only briefly. */
  get refused(): boolean {
    return this.#refusedA;
  }

  /** True while this connection's check child is being verified or running, before check A has answered. */
  get checkBusy(): boolean {
    return this.#checkBusy;
  }

  /** Ends the connection now, with no message: a peer that went away, a timeout, or a protocol error. */
  close(): void {
    this.#finish(undefined);
  }

  /**
   * Ends an open connection with an encrypted `bye` (why), then closes. Before step 4 it only closes: nothing encrypted is
   * owed.
   */
  endWith(why: 'revoked' | 'expired' | 'paused' | 'stopping' | 'restarting'): void {
    if (this.#closed) return;
    if (this.#phase !== 'open' || this.#mode !== 'auth' || this.#channel === undefined) return this.close();
    this.#guard(() => this.#finish(this.#channel!.seal(encodeNotification('bye', { why }))));
  }

  /**
   * The pairing window decided this connection's card. `paired` is sent with the app id; `pair.ended` with its reason.
   * Returns false when this connection holds no card.
   */
  decide(done: { kind: 'paired'; appId: string } | { kind: 'ended'; why: 'declined' | 'cancelled' | 'expired' | 'failed' }): boolean {
    if (this.#closed || this.#mode !== 'pair' || this.#phase !== 'open' || this.#cardId === undefined) return false;
    this.#cardId = undefined; // the window already decided it: a later close must not withdraw it
    this.#guard(() => {
      const text = done.kind === 'paired' ? encodeNotification('paired', { appId: done.appId }) : encodeNotification('pair.ended', { why: done.why });
      this.#finish(this.#channel!.seal(text));
    });
    return true;
  }

  /**
   * Re-checks an open connection now: its grant, the connect and development settings, and a pairing window that has gone
   * without a decision. A card the window reports as connected waits for notifyPaired; it is never ended here.
   */
  refresh(): void {
    this.#guard(() => {
      if (this.#phase !== 'open') return;
      if (this.#mode === 'auth') {
        // a change of the rows reaches the app now (the pump sends at most one change per pace, and only when ready)
        if (this.#stillAllowed()) this.#pump();
      } else if (this.#cardId !== undefined && !this.#cardStillNamed()) {
        this.decide({ kind: 'ended', why: 'expired' });
      }
    });
  }

  /**
   * The window still holds this card: its status names this card's id, or its last ending is `connected` for this card's
   * app. A window that now holds another card, or none, means this card's ending was missed.
   */
  #cardStillNamed(): boolean {
    const status = this.#d.pairing.status();
    if (status !== null && status.cardId === this.#cardId) return true;
    const last = this.#d.pairing.lastPairing();
    return last !== null && last.why === 'connected' && last.appId === this.#cardAppId;
  }

  /* ── reading lines ──────────────────────────────────────────────────────────────────────────────────────────── */

  #onData(chunk: Buffer): void {
    if (this.#closed) return;
    this.#guard(() => {
      this.#buf = this.#buf.length === 0 ? chunk : Buffer.concat([this.#buf, chunk]);
      const limit = APP_LINE_LIMITS.toGnomon;
      for (;;) {
        const nl = this.#buf.indexOf(0x0a);
        // the cap is enforced while reading: a line with no newline yet may not pass the limit either
        if (nl < 0) {
          if (this.#buf.length > limit) this.close();
          return;
        }
        if (nl > limit) return this.close();
        const line = this.#buf.subarray(0, nl).toString('utf8');
        this.#buf = this.#buf.subarray(nl + 1);
        this.#line(line);
        if (this.#closed) return;
      }
    });
  }

  #line(text: string): void {
    switch (this.#phase) {
      case 'hello':
        return this.#onHello(text);
      case 'step':
        return this.#onStep(text);
      case 'verify':
        // exactly one frame between step 3 and check B; a second one is a protocol error
        if (this.#early !== undefined) return this.close();
        this.#early = text;
        return;
      case 'open':
        return this.#onFrame(text);
      default:
        // check: the app waits for step 2 and must send nothing; closed: nothing reads
        return this.close();
    }
  }

  /* ── the handshake ─────────────────────────────────────────────────────────────────────────────────────────── */

  #onHello(text: string): void {
    let req: AppRequest;
    try {
      req = parseRequest(text);
    } catch {
      return this.#failPlain(null, 'BAD_REQUEST', 'refused', 'none');
    }
    if (req.method !== 'hello') return this.#failPlain(req.id, 'BAD_REQUEST', 'refused', 'none');
    this.#reqId = req.id;
    const p = req.params;
    const protocols = p.protocols;
    if (!Array.isArray(protocols) || !protocols.includes(APP_PROTOCOL)) {
      return this.#failPlain(req.id, 'UNSUPPORTED', 'no-shared-protocol', appNoSharedProtocolNext(offeredNames(protocols)), [APP_PROTOCOL]);
    }
    if (typeof p.mode !== 'string' || !(APP_PAIR_MODES as readonly string[]).includes(p.mode) || typeof p.commit !== 'string' || !HELLO_COMMIT.test(p.commit)) {
      return this.#failPlain(req.id, 'BAD_REQUEST', 'refused', 'none');
    }
    // a certificate that has ended is answered UNAVAILABLE, per connection (security rule 5)
    const src = this.#d.server();
    if (src === null || (src.expiresAtMs !== null && this.#d.clock() >= src.expiresAtMs)) {
      return this.#failPlain(req.id, 'UNAVAILABLE', 'unavailable', 'retry');
    }
    try {
      this.#server = new AppServer({ identity: src.identity });
    } catch {
      return this.#failPlain(req.id, 'UNAVAILABLE', 'unavailable', 'retry');
    }
    // a helper starts only after a valid hello (security rule 6), and only while the socket allows one more running check
    if (!this.#host.mayStartCheck(this)) return this.#failPlain(req.id, 'UNAVAILABLE', 'busy', 'retry');
    this.#mode = p.mode as AppMode;
    this.#hello = p;
    this.#phase = 'check';
    this.#checkBusy = true;
    const abort = new AbortController();
    this.#startAbort = abort;
    this.#d.startCheck(this.#sock, abort.signal).then(
      (started) => {
        // a start that resolves after the connection ended still owns a child: it is closed here, once
        if (this.#closed) {
          if (started.ok) started.check.close();
          return;
        }
        this.#guard(() => this.#onStarted(started));
      },
      () => this.#guard(() => this.#onStarted({ ok: false })),
    );
  }

  /** The check child is verified (or not). Check A is asked only here, and only when the child is ok. */
  #onStarted(started: AppCheckStarted): void {
    this.#startAbort = undefined;
    if (this.#closed) {
      if (started.ok) started.check.close();
      return;
    }
    if (!started.ok) {
      this.#checkBusy = false;
      return this.#failPlain(this.#reqId, 'UNAVAILABLE', 'unavailable', 'retry');
    }
    this.#check = started.check;
    started.check.a().then(
      (o) => this.#guard(() => this.#onA(o)),
      () => this.#guard(() => this.#onA({ ok: false, kind: 'unavailable', why: 'protocol' })),
    );
  }

  /** Check A has answered. Step 2 goes out only after this, and in pair mode the ticket is taken here first. */
  #onA(o: AppCheckAOutcome): void {
    if (this.#closed) return;
    this.#checkBusy = false;
    if (!o.ok && o.kind === 'unavailable') return this.#failPlain(this.#reqId, 'UNAVAILABLE', 'unavailable', 'retry');
    if (o.ok) {
      this.#peer = o.peer;
      if (!this.#host.beginHandshake(this, `${o.peer.teamId}/${o.peer.identifier}`)) {
        return this.#failPlain(this.#reqId, 'UNAVAILABLE', 'busy', 'retry');
      }
    } else {
      if (this.#mode === 'pair') return this.#failPlain(this.#reqId, 'AUTH', 'refused', 'none');
      // a refused auth connection still runs step 3 (security rule 2), but only briefly, and only a few may exist at once
      this.#refusedA = true;
      this.#retryA = o.why === 'requirement-failed';
      this.#rearmSignin(Math.min(this.#d.limits.refusedStepMs, this.#host.signinMs));
      this.#host.refusedCreated(this);
    }
    if (this.#mode === 'pair') {
      const t = this.#d.pairing.answerHello();
      if (!t.ok) {
        const f = PAIR_HELLO_FAILS[t.why];
        return this.#failPlain(this.#reqId, f.code, f.reason, f.next);
      }
      this.#ticket = t.ticket;
    }
    let result: ReturnType<AppServer['answer']>;
    try {
      result = this.#server!.answer(this.#hello);
    } catch (err) {
      const unsupported = err instanceof AppChannelError && err.reason === 'no-shared-protocol';
      return unsupported
        ? this.#failPlain(this.#reqId, 'UNSUPPORTED', 'no-shared-protocol', appNoSharedProtocolNext(offeredNames(this.#hello.protocols)), [APP_PROTOCOL])
        : this.#failPlain(this.#reqId, 'BAD_REQUEST', 'refused', 'none');
    }
    this.#phase = 'step';
    this.#sock.write(`${encodeResult(this.#reqId!, 'hello', { ...result })}\n`);
  }

  /** Step 3: the app's signed answer. The channel exists after this, but it opens nothing until check B passes. */
  #onStep(text: string): void {
    let req: AppRequest;
    try {
      req = parseRequest(text);
    } catch {
      return this.#failPlain(this.#reqId, 'AUTH', 'refused', 'none');
    }
    if (req.method !== this.#mode) return this.#failPlain(req.id, 'AUTH', 'refused', 'none');
    this.#reqId = req.id;
    let acc: AppAccepted;
    try {
      acc = this.#server!.accept(req.params, (appId) => this.#keyFor(appId));
    } catch (err) {
      if (!this.#refusedA && err instanceof AppChannelError && err.reason === 'unknown-app') return this.#failPlain(req.id, 'AUTH', 'not-paired', 'pair');
      return this.#failPlain(req.id, 'AUTH', 'refused', 'none');
    }
    // the server object has done its one job: the ephemeral key inside it is spent
    this.#server = undefined;
    this.#channel = acc.channel;
    this.#subject = acc.subject;
    this.#appPublicKey = acc.appPublicKey;
    this.#code = acc.pairingCode;
    if (this.#refusedA && this.#retryA) {
      // an app whose requirement check failed mid-update: told to retry, and recorded only when the same app fails again
      // minutes after its first failure (Aegis L3: not an update any more)
      if (this.#d.requirementWatch?.failed(acc.subject) === true) this.#d.onEvent({ kind: 'app.refused', payload: { appId: acc.subject, why: 'wrong-program' } });
      return this.#failPlain(req.id, 'AUTH', 'refused', 'retry');
    }
    if (this.#refusedA) {
      // a valid signature from the app's own key, used from another program: recorded, then refused
      this.#d.onEvent({ kind: 'app.refused', payload: { appId: acc.subject, why: 'wrong-program' } });
      return this.#failPlain(req.id, 'AUTH', 'refused', 'none');
    }
    this.#phase = 'verify';
    this.#check!.b().then(
      (o) => this.#guard(() => this.#onB(o)),
      () => this.#guard(() => this.#onB({ ok: false, kind: 'unavailable', why: 'protocol' })),
    );
  }

  /** Check B: the same program as A, or the handshake ends. Only after it may the channel open or seal anything. */
  #onB(o: AppCheckBOutcome): void {
    if (this.#closed) return;
    if (!o.ok) {
      if (o.kind === 'program-changed' && this.#mode === 'auth') {
        this.#d.onEvent({ kind: 'app.refused', payload: { appId: this.#subject, why: 'program-changed' } });
      }
      if (o.kind === 'unavailable') return this.#failPlain(this.#reqId, 'UNAVAILABLE', 'unavailable', 'retry');
      return this.#failPlain(this.#reqId, 'AUTH', 'refused', 'none');
    }
    this.#channel!.confirmCheckB();
    if (this.#mode === 'pair') return this.#finishPair();
    return this.#finishAuth();
  }

  /** The key for an app id: a live grant's key, else the key of any validly signed grant (it grants nothing). */
  #keyFor(appId: string): string | undefined {
    const live = this.#d.grants.get(appId, this.#d.clock(), this.#d.logLastMs());
    if (live !== null) return live.publicKey;
    return this.#d.grants.known(appId)?.publicKey;
  }

  /** Auth after check B: the grant and settings are read again now, and only then is step 4 sealed. */
  #finishAuth(): void {
    const peer = this.#peer;
    if (peer === undefined) return this.close();
    const appId = this.#subject;
    const grant = this.#d.grants.get(appId, this.#d.clock(), this.#d.logLastMs());
    if (grant === null) {
      // revoked, expired, or never live: an encrypted not-paired, for an id whose key is known
      return this.#finishEncrypted(encodeNotification('not-paired', {}));
    }
    const b = grant.binding;
    if (peer.teamId !== b.teamId || peer.identifier !== b.identifier || peer.profile !== b.profile) {
      this.#d.onEvent({ kind: 'app.refused', payload: { appId, why: 'wrong-program' } });
      return this.#finishEncrypted(encodeError(this.#reqId, { code: 'FORBIDDEN', reason: 'identity-changed', next: 'pair' }));
    }
    const ceiling = { scopes: grant.scopes, names: grant.names };
    const eff = this.#d.settings.effective({ identity: { teamId: b.teamId, identifier: b.identifier }, ceiling });
    if (eff.connect !== 'on') return this.#finishEncrypted(encodeNotification('bye', { why: 'paused' }));
    if (peer.profile === 'development' && this.#d.settings.effective({}).devBuilds !== 'on') {
      return this.#finishEncrypted(encodeError(this.#reqId, { code: 'FORBIDDEN', reason: 'development-off', next: 'none' }));
    }
    if (!this.#host.open(this, appId)) {
      return this.#finishEncrypted(encodeError(this.#reqId, { code: 'UNAVAILABLE', reason: 'busy', next: 'retry' }));
    }
    this.#grant = grant;
    this.#view = new AppView(new AppAliases(this.#d.aliasKey, b.teamId, b.identifier));
    const authed = {
      appId,
      scopes: grant.scopes,
      names: grant.names,
      limits: { batchMs: eff.pace, showPerMinute: eff.showRate, maxSessions: eff.sessionsMax },
      gnomonVersion: this.#d.gnomonVersion,
    };
    const line = this.#channel!.seal(encodeResult(this.#reqId!, 'auth', authed));
    this.#d.onEvent({ kind: 'app.connected', payload: { appId, cdhash: peer.cdhash, ...(peer.version !== null ? { version: peer.version } : {}) } });
    this.#batchMs = eff.pace as number;
    // Aegis N1: a sign-in forgets the app's first requirement failure, so a later update starts from a first failure
    this.#d.requirementWatch?.forget(appId);
    this.#open(line);
  }

  /** Pair after check B: admit the card with A's identity and the channel's key and code, then answer `waiting`. */
  #finishPair(): void {
    const peer = this.#peer;
    // a pair connection sends nothing after step 3: a held frame is a protocol error, and no card is raised for it
    if (peer === undefined || this.#ticket === undefined || this.#early !== undefined) return this.close();
    // a development build gets no card while devBuilds is off: the answer is encrypted, and nothing is admitted
    if (peer.profile === 'development' && this.#d.settings.effective({}).devBuilds !== 'on') {
      return this.#finishEncrypted(encodeError(this.#reqId, { code: 'FORBIDDEN', reason: 'development-off', next: 'none' }));
    }
    const sameTeam = this.#d.ownTeamId !== null && peer.teamId === this.#d.ownTeamId;
    const r = this.#d.pairing.admit(this.#ticket, {
      binding: { kind: 'code-signature', teamId: peer.teamId, identifier: peer.identifier, profile: peer.profile },
      publicKey: this.#appPublicKey,
      code: this.#code,
      sameTeam,
    });
    if (!r.ok) {
      if (r.why === 'app-limit') return this.#finishEncrypted(encodeError(this.#reqId, { code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' }));
      if (r.why === 'bad-params') return this.#finishEncrypted(encodeError(this.#reqId, { code: 'BAD_REQUEST', reason: 'refused', next: 'none' }));
      return this.#finishEncrypted(encodeError(this.#reqId, { code: 'FORBIDDEN', reason: 'pairing-closed', next: 'pair' }));
    }
    this.#ticket = undefined;
    this.#code = ''; // the code was shown to the person through the card's hashed detail; nothing here needs it again
    this.#cardId = r.cardId;
    this.#cardAppId = r.appId;
    this.#d.onCard({ cardId: r.cardId, appId: r.appId, detail: r.detail });
    this.#phase = 'open';
    this.#disarmSignin();
    this.#sock.write(this.#channel!.seal(encodeResult(this.#reqId!, 'pair', { state: 'waiting' })));
  }

  /** Auth: after the sealed step 4 went out, the connection is open and its clock starts. */
  #open(line: string): void {
    this.#sock.write(line);
    this.#phase = 'open';
    this.#disarmSignin();
    this.#armExpiry();
    this.#snapped = false;
    this.#lastWritable = 0;
    this.#progressAt = this.#d.clock();
    this.#schedule();
    const early = this.#early;
    this.#early = undefined;
    if (early !== undefined) this.#onFrame(early);
  }

  /** A sealed line and an end: used for every final message after step 4. */
  #finishEncrypted(text: string): void {
    if (this.#closed) return;
    this.#guard(() => this.#finish(this.#channel!.seal(text)));
  }

  /** A plain error and an end: before step 4 errors are plain and change no stored state. */
  #failPlain(id: AppId | null, code: AppErrorData['code'], reason: string, next: AppErrorData['next'], protocols?: readonly string[]): void {
    if (this.#closed) return;
    const data: AppErrorData = protocols === undefined ? { code, reason, next } : { code, reason, next, protocols };
    this.#finish(`${encodeError(id, data)}\n`);
  }

  /* ── an open connection ────────────────────────────────────────────────────────────────────────────────────── */

  #onFrame(line: string): void {
    if (this.#mode !== 'auth' || this.#channel === undefined || this.#grant === undefined) return this.close();
    const text = this.#channel.open(line);
    let req: AppRequest;
    try {
      req = parseRequest(text);
    } catch {
      return this.close();
    }
    if (req.method === 'view') return this.#onView(req.id);
    if (req.method === 'show') return this.#onShow(req.id, req.params.alias);
    return this.close();
  }

  #onView(id: AppId): void {
    if (!this.#stillAllowed()) return;
    if (this.#viewPending !== undefined) return this.close(); // one view answer waits at a time
    if (!this.#viewDue() || !this.#ready()) {
      this.#viewPending = id;
      return;
    }
    this.#answerView(id);
  }

  /**
   * At most one view answer per pace interval (batchMs): a view asked for sooner is held until the interval has passed. A
   * clock that has gone back counts as due, so a view is never held for the length of the backwards step.
   */
  #viewDue(): boolean {
    const d = sinceMs(this.#d.clock(), this.#lastViewAt);
    return d === null || d >= this.#batchMs;
  }

  #answerView(id: AppId): void {
    const grant = this.#grant!;
    const src = this.#d.view(grant);
    const snap = this.#view!.snapshot(src.rows, src.settings, this.#d.clock());
    this.#batchMs = src.settings.batchMs;
    this.#lastViewAt = this.#d.clock();
    this.#snapped = true;
    this.#sock.write(this.#channel!.seal(encodeResult(id, 'view', { ...snap })));
  }

  /**
   * A show is checked first (the grant, connect and development settings), counted against the app's showRate, and then
   * handled. One show runs at a time. A show that arrives while another is in flight, on a socket that can take the answer,
   * is answered in-use (retry). While the socket is backed up, one show waits in a slot and runs once the socket is ready; a
   * newer one takes the slot and the older one is answered in-use. Past APP_LINE_LIMITS.toApp unsent the peer is not reading
   * at all, and the connection closes.
   */
  #onShow(id: AppId, alias: unknown): void {
    if (typeof alias !== 'string') return this.close();
    if (!this.#stillAllowed()) return;
    const grant = this.#grant!;
    const b = grant.binding;
    const perMinute = this.#d.settings.effective({ identity: { teamId: b.teamId, identifier: b.identifier }, ceiling: { scopes: grant.scopes, names: grant.names } }).showRate as number;
    // every show counts, before the view is built, whatever the answer
    const counted = this.#host.showAllowed(grant.appId, perMinute, this.#d.clock());
    if (!counted.ok) {
      if (!this.#ready()) return this.close(); // a peer that floods shows while not reading is not kept
      return this.#refuseShow(id, 'rate-limited', counted.retryAfterMs);
    }
    if (!this.#ready()) {
      const old = this.#heldShow;
      if (old !== undefined) {
        if (this.#sock.writableLength >= APP_LINE_LIMITS.toApp) return this.close();
        this.#sendSealed(encodeError(old.id, { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' }));
      }
      this.#heldShow = { id, alias };
      this.#heldAt = this.#d.clock();
      return;
    }
    if (this.#showing) return this.#refuseShow(id, 'in-use');
    this.#runShow(id, alias);
  }

  #runShow(id: AppId, alias: string): void {
    if (!this.#stillAllowed()) return;
    const grant = this.#grant!;
    if (!grant.scopes.includes('show')) return this.#refuseShow(id, 'not-allowed');
    const ceiling = { scopes: grant.scopes, names: grant.names };
    const b = grant.binding;
    const eff = this.#d.settings.effective({ identity: { teamId: b.teamId, identifier: b.identifier }, ceiling });
    if (eff.appShow !== 'on') return this.#refuseShow(id, 'not-allowed');
    // checked before the alias: while a password prompt is open every alias gets the same answer
    if (this.#d.passwordOpen()) return this.#refuseShow(id, 'password-open');
    if (!APP_ALIAS_PATTERN.test(alias)) return this.#refuseShow(id, 'not-found');
    // the view must index its sessions first: resolve answers only for the last build (view.ts)
    const src = this.#d.view(grant);
    this.#view!.next(src.rows, src.settings, this.#d.clock(), false);
    const hsid = this.#view!.resolve(alias);
    if (hsid === null) return this.#refuseShow(id, 'not-found');
    this.#showing = true;
    const appId = grant.appId;
    this.#d.show(grant, hsid).then(
      (out) => {
        // recorded once, whatever has happened to the connection since: a window opened for the person has a record
        if (out.ok) this.#recordShown(appId, hsid);
        this.#guard(() => this.#showDone(id, out));
      },
      () => this.#guard(() => this.#showDone(id, { ok: false, why: 'no-window' })),
    );
  }

  /** The kernel's own row: a failing appender must not end the connection or undo the show. */
  #recordShown(appId: string, hsid: string): void {
    try {
      this.#d.onEvent({ kind: 'app.shown', payload: { appId, hsid } });
    } catch {
      /* the appender is the kernel's own callback; a throw there is its bug, not a reason to end the show */
    }
  }

  #showDone(id: AppId, out: AppShowOutcome): void {
    this.#showing = false;
    if (this.#closed || !this.#stillAllowed()) return;
    if (out.ok) this.#sendSealed(encodeResult(id, 'show', { shown: true }));
    else this.#refuseShow(id, out.why, out.retryAfterMs);
    this.#pump(); // a held show, if any, runs now
  }

  #refuseShow(id: AppId, why: AppShowRefusal, retryAfterMs?: number): void {
    const f = SHOW_REFUSAL_CODES[why];
    this.#sendSealed(encodeError(id, { code: f.code, reason: why, next: f.next, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }));
  }

  /** Seals one line, at the moment it goes to the socket. */
  #sendSealed(text: string): void {
    if (this.#closed) return;
    this.#guard(() => this.#sock.write(this.#channel!.seal(text)));
  }

  /** The view's changes, one at a time, only while the socket can take them (the slow-reader rule). */
  #pump(): void {
    if (this.#closed || this.#phase !== 'open' || this.#grant === undefined) return;
    if (!this.#stillAllowed() || !this.#ready()) return;
    if (this.#heldShow !== undefined && !this.#showing) {
      const held = this.#heldShow;
      this.#heldShow = undefined;
      return this.#runShow(held.id, held.alias);
    }
    if (this.#viewPending !== undefined && this.#viewDue()) {
      const id = this.#viewPending;
      this.#viewPending = undefined;
      return this.#answerView(id);
    }
    if (!this.#snapped) return;
    const src = this.#d.view(this.#grant);
    this.#batchMs = src.settings.batchMs;
    const next = this.#view!.next(src.rows, src.settings, this.#d.clock(), true);
    if (next === null) return;
    if (next.kind === 'reset') {
      this.#snapped = false; // the app asks for the whole view again
      this.#sock.write(this.#channel!.seal(encodeNotification('view.reset', {})));
      return;
    }
    this.#sock.write(this.#channel!.seal(encodeNotification('view.changed', { ...next.change })));
  }

  #ready(): boolean {
    return this.#sock.writableLength < APP_LINE_LIMITS.unsentHold;
  }

  /** Checks the grant, and the connect and development settings, before anything is sent; ends the connection when one is gone. */
  #stillAllowed(): boolean {
    const g = this.#grant;
    if (g === undefined) return false;
    const live = this.#d.grants.get(g.appId, this.#d.clock(), this.#d.logLastMs());
    if (live === null) {
      this.endWith(this.#d.grants.wasRevoked(g.appId) !== null ? 'revoked' : 'expired');
      return false;
    }
    const b = g.binding;
    const eff = this.#d.settings.effective({ identity: { teamId: b.teamId, identifier: b.identifier }, ceiling: { scopes: g.scopes, names: g.names } });
    // connect off pauses: the pairing stands, and the app is told so, not that it was revoked
    if (eff.connect !== 'on') {
      this.endWith('paused');
      return false;
    }
    if (b.profile === 'development' && this.#d.settings.effective({}).devBuilds !== 'on') {
      this.#finishEncrypted(encodeError(null, { code: 'FORBIDDEN', reason: 'development-off', next: 'none' }));
      return false;
    }
    return true;
  }

  #armExpiry(): void {
    clearTimeout(this.#expiry);
    const g = this.#grant;
    if (g === undefined || g.until === null) return;
    const delay = Math.min(Math.max(Date.parse(g.until) - this.#d.clock(), 0), MAX_TIMER_MS);
    this.#expiry = setTimeout(() => {
      this.#expiry = undefined;
      this.#guard(() => {
        if (this.#stillAllowed()) this.#armExpiry();
      });
    }, delay);
  }

  #schedule(): void {
    clearTimeout(this.#tick);
    this.#tick = setTimeout(
      () => {
        this.#tick = undefined;
        this.#guard(() => {
          this.#checkBacklog();
          this.#expireHeldShow();
          this.#pump();
          if (!this.#closed) this.#schedule();
        });
      },
      // capped: the unread and held-show limits are checked on the tick, so a long pace must not delay them
      Math.min(Math.max(this.#batchMs, 1), TICK_MAX_MS),
    );
  }

  /** A peer with bytes waiting that has made no progress for limits.unreadMs is dropped. A clock that went back restarts it. */
  #checkBacklog(): void {
    const w = this.#sock.writableLength;
    const now = this.#d.clock();
    if (w === 0 || w < this.#lastWritable || this.#lastWritable === 0) this.#progressAt = now;
    this.#lastWritable = w;
    if (w === 0) return;
    const d = sinceMs(now, this.#progressAt);
    if (d === null) {
      this.#progressAt = now;
      return;
    }
    if (d >= this.#d.limits.unreadMs) this.close();
  }

  /** A show held for a backed-up socket is answered in-use once it has waited limits.heldShowMs. */
  #expireHeldShow(): void {
    const held = this.#heldShow;
    if (held === undefined) return;
    const now = this.#d.clock();
    const d = sinceMs(now, this.#heldAt);
    if (d === null) {
      this.#heldAt = now;
      return;
    }
    if (d < this.#d.limits.heldShowMs) return;
    this.#heldShow = undefined;
    if (this.#sock.writableLength >= APP_LINE_LIMITS.toApp) return this.close();
    this.#sendSealed(encodeError(held.id, { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' }));
  }

  #rearmSignin(ms: number): void {
    clearTimeout(this.#signin);
    this.#signin = setTimeout(() => this.close(), ms);
  }

  #disarmSignin(): void {
    clearTimeout(this.#signin);
    this.#signin = undefined;
  }

  /* ── ending ────────────────────────────────────────────────────────────────────────────────────────────────── */

  #guard(fn: () => void): void {
    if (this.#closed) return;
    try {
      fn();
    } catch {
      this.close();
    }
  }

  /** Ends the connection. `out` is the final line, already sealed or plain; it is written, then the stream ends. */
  #finish(out: string | undefined): void {
    if (this.#closed) return;
    this.#teardown();
    if (out !== undefined && this.#sock.writable) {
      // the stream ends once the final line is flushed; a peer that never reads is destroyed after the flush limit
      this.#sock.end(out);
      this.#sock.once('finish', () => this.#sock.destroy());
      const t = setTimeout(() => this.#sock.destroy(), this.#d.limits.flushMs);
      t.unref();
    } else {
      this.#sock.destroy();
    }
  }

  #teardown(): void {
    this.#closed = true;
    this.#phase = 'closed';
    this.#checkBusy = false;
    this.#disarmSignin();
    clearTimeout(this.#expiry);
    clearTimeout(this.#tick);
    this.#startAbort?.abort();
    this.#startAbort = undefined;
    if (this.#cardId !== undefined) this.#d.pairing.withdraw(this.#cardId);
    if (this.#ticket !== undefined) this.#d.pairing.drop(this.#ticket);
    this.#check?.close();
    this.#channel?.close();
    this.#server = undefined;
    this.#buf = Buffer.alloc(0);
    this.#early = undefined;
    this.#viewPending = undefined;
    this.#heldShow = undefined;
    this.#host.leave(this);
  }
}
