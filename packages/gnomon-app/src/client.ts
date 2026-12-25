/**
 * The app's client for gnomon-app:v1: one reader for every form a line comes in (readGnomonLine), the held list with the
 * rules that keep it right (HeldView), the table of when to connect again (reconnectAfter), and a connection that pairs,
 * signs in, keeps the list current, shows a session and says how it ended (GnomonApp, keepSignedIn). It is built on the
 * kernel's own channel and protocol, bundled from packages/gnomon/src/kernel/apps, so no rule is copied here.
 *
 * The rules (round 2 and 3):
 *   - One state machine per connection (Connection) holds ONE end. The end is kept in a field and delivered once to every
 *     end listener, however late the listener is added (a late one is called on the next tick). Every promise the
 *     connection handed out settles at that end. Nothing ends a connection except through end().
 *   - Listeners: a listener of onChange is called on the next tick with the list as it is then, and after each change and
 *     reset, never after the end. Each listener runs isolated: a throw, or a rejected promise, goes to onListenerError, and
 *     stops nothing else. onListenerError is guarded too. Each subscription returns a function that removes it.
 *   - The phase decides which lines may come (readGnomonLine). A plain line is legal only as the answer to hello (a result or
 *     an error) and as an ERROR answering step 3 (an unauthenticated refusal). Every encrypted line after step 3 is read with
 *     the channel. Any other plain line ends the connection as refused, bad-frame.
 *   - The limits are defaults the app can change; an odd value is refused, not turned into a 1 ms timer. The show limit is
 *     the kernel's worst case of 25 seconds (see the README).
 *   - An AbortSignal on pair or signIn ends the connection (cancelled). An AbortSignal on a show rejects that call only; the
 *     link stays open, and the show Gnomon still holds keeps its id until Gnomon answers it or its limit passes.
 *
 * Nothing here logs and nothing is written to disk: the app stores the app id and the pin itself, after `paired`.
 */
import { createConnection, type Socket } from 'node:net';
import { APP_ALIAS_PATTERN, APP_LINE_LIMITS, APP_PAUSED_RETRY_MS, APP_PROTOCOL } from '@a-company/gnomon-contracts';
import { AppChannel, AppChannelError, AppClient, type AppStep } from '../../gnomon/src/kernel/apps/channel.js';
import { encodeRequest, parseFromGnomon, AppProtocolError, type AppErrorData, type AppFromGnomon } from '../../gnomon/src/kernel/apps/protocol.js';
import type { AuthedPayload, ByePayload, SessionPayload, ViewChangedPayload, ViewSnapshotPayload } from './generated/messages.js';
import { readIncoming } from './validate.js';

/** Why Gnomon ended a connection, as a bye says it. */
export type GnomonByeWhy = ByePayload['why'];

/** The reasons a connection can be lost without Gnomon saying why. */
export const LOST_REASONS = ['no-gnomon', 'closed', 'socket-error', 'timeout', 'exhausted'] as const;
export type GnomonLostReason = (typeof LOST_REASONS)[number];

/**
 * The reasons the client refuses Gnomon's answer (or the app's signer) with. Each is an end of its own (kind `refused`).
 * `expired` (Gnomon's certificate has ended) is the only one that is retried; the table in reconnectAfter says so.
 */
export const CLIENT_REFUSAL_REASONS = [
  'bad-message',
  'bad-frame',
  'sign-failed',
  'no-shared-protocol',
  'bad-point',
  'no-certificate',
  'bad-certificate',
  'expired',
  'wrong-pin',
  'bad-server-key-id',
  'bad-server-sig',
  'bad-commit',
  'bad-client-sig',
  'bad-identity',
  'too-long',
  'wrong-state',
  'bad-json',
  'bad-envelope',
  'bad-tag',
  'unknown-method',
  'bad-result',
  'bad-notification',
  'bad-error',
] as const;

/**
 * How a connection ended. Exactly one per connection, kept by the connection and delivered to every end listener. An `error`
 * carries `authenticated`: false for a plain error (before check B, so it proves nothing about the app's pairing), true for an
 * encrypted one. The table in reconnectAfter says what to do for each.
 */
export type GnomonAppEnd =
  | { readonly kind: 'bye'; readonly why: GnomonByeWhy }
  | { readonly kind: 'not-paired' }
  | { readonly kind: 'error'; readonly error: AppErrorData; readonly authenticated: boolean }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'lost'; readonly reason: GnomonLostReason }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'pair-ended'; readonly why: string };

/** One line from Gnomon, read in its phase. `authenticated` is true for an encrypted line; a plain line never is. */
export type GnomonLine = AppFromGnomon & { readonly encrypted: boolean; readonly authenticated: boolean };

/**
 * Where a line may come from, by the connection's phase: `hello` (step 1's answer: plain only, a result or an error),
 * `step` (the answer to step 3: a plain ERROR, or an encrypted answer, with the channel), `frames` (after step 4: encrypted
 * only). Every other combination is refused with bad-frame.
 */
export type ReadPhase = 'hello' | 'step' | 'frames';

/**
 * The one reader for a line from Gnomon, in its phase. A line that starts with `{` is plain JSON; any other line is an
 * encrypted frame, opened with the channel. A plain line is accepted only where the phase allows it (see ReadPhase), so a
 * relay that writes plain `paired`, grant, list or bye lines after the handshake is refused. A refusal throws AppChannelError
 * with reason bad-frame (or wrong-state when a frame has no channel); the connection that reads it must end.
 */
export function readGnomonLine(line: string, phase: ReadPhase, channel?: AppChannel): GnomonLine {
  const plain = line.startsWith('{');
  if (phase === 'hello') {
    if (!plain) throw new AppChannelError('bad-frame');
    return { ...shaped(line), encrypted: false, authenticated: false };
  }
  if (phase === 'step' && plain) {
    const parsed = shaped(line);
    if (parsed.kind !== 'error') throw new AppChannelError('bad-frame');
    return { ...parsed, encrypted: false, authenticated: false };
  }
  if (phase === 'frames' && plain) throw new AppChannelError('bad-frame');
  if (channel === undefined) throw new AppChannelError('wrong-state');
  return { ...shaped(channel.open(line)), encrypted: true, authenticated: true };
}

/**
 * The envelope's shape, the same rule the Swift reader keeps (vectors/envelope-shapes.json is read by both tests): the tag and
 * version are right, exactly one of result, error and method is present (a JSON null counts as present), and its value is what
 * its kind needs (an object for result and error, a string for method). Returns the problem, or undefined when it is well formed.
 */
export function envelopeShapeProblem(text: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'bad-json';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'not-an-object';
  const o = value as Record<string, unknown>;
  if (o.jsonrpc !== '2.0' || o.rpc !== APP_PROTOCOL) return 'bad-tag';
  const present = ['result', 'error', 'method'].filter((k) => Object.hasOwn(o, k));
  if (present.length !== 1) return 'not-exactly-one';
  const kind = present[0]!;
  if (kind === 'method') return typeof o.method === 'string' ? undefined : 'bad-method';
  const v = o[kind];
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? undefined : `bad-${kind}`;
}

/** A line's envelope, parsed with the kernel's parser once its shape is checked: a malformed one is a bad-envelope refusal. */
function shaped(text: string): AppFromGnomon {
  if (envelopeShapeProblem(text) !== undefined) throw new AppProtocolError('bad-envelope');
  return parseFromGnomon(text);
}

/**
 * The list an app holds, kept as the kernel sends it (S7): a snapshot replaces it and sets its rev; a change applies only
 * when its base is the rev held, and then sets its rev; a reset empties it. A change while a view is asked for is ignored,
 * because the snapshot that answers the view replaces it. `ask` means: send one view request (if none is waiting).
 */
export class HeldView {
  #rev: number | undefined;
  #sessions = new Map<string, SessionPayload>();
  #waiting = false;
  #truncated = false;

  /** The rev this list is at, or undefined before a snapshot and after a reset. */
  get rev(): number | undefined {
    return this.#rev;
  }

  /** The sessions held, by alias. */
  get sessions(): ReadonlyMap<string, SessionPayload> {
    return this.#sessions;
  }

  /** True while a view request is waiting for its snapshot. */
  get waiting(): boolean {
    return this.#waiting;
  }

  /** True when the list was cut at the app's maxSessions (the last snapshot or change said so). */
  get truncated(): boolean {
    return this.#truncated;
  }

  /** The app has sent a view request. Only one may wait at a time. */
  askedView(): void {
    this.#waiting = true;
  }

  /** The answer to a view request: the whole list, at its rev. */
  snapshot(s: ViewSnapshotPayload): void {
    this.#waiting = false;
    this.#rev = s.rev;
    this.#truncated = s.truncated;
    this.#sessions = new Map(s.sessions.map((x) => [x.alias, x]));
  }

  /** A change: applied when its base is the rev held, otherwise `ask`; ignored while a view is waiting. */
  change(c: ViewChangedPayload): 'applied' | 'ask' | 'ignored' {
    if (this.#waiting || this.#rev === undefined) return 'ignored';
    if (c.base !== this.#rev) return 'ask';
    for (const alias of c.gone) this.#sessions.delete(alias);
    for (const s of c.set) this.#sessions.set(s.alias, s);
    this.#rev = c.rev;
    this.#truncated = c.truncated;
    return 'applied';
  }

  /** A reset: the list is empty until the snapshot. Nothing more comes until the app asks for a view. */
  reset(): 'ask' {
    this.#rev = undefined;
    this.#sessions = new Map();
    this.#truncated = false;
    return 'ask';
  }
}

/** The delays before a new connection, in ms: 1, 2 and 5 seconds, then every 10 seconds. */
const LADDER_MS = [1_000, 2_000, 5_000, 10_000] as const;
const ladder = (attempt: number): number => LADDER_MS[Math.min(Math.max(attempt, 0), LADDER_MS.length - 1)]!;
/** The longest delay one timer may hold (the platform's 32-bit limit). */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** The longest wait an authenticated retryAfterMs may ask for: a minute (S1). */
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * THE TABLE. When to connect again after a connection ended, given how many times it has been tried before (0 for the
 * first). Returns the wait in ms, or `stop`: the person must act, or the app must be updated.
 *   - bye stopping, bye restarting: the ladder (Gnomon is coming back).
 *   - bye paused: every minute (the pairing stands).
 *   - bye revoked, bye expired, not-paired: stop (the person must connect the app again).
 *   - error: the ladder, or its retryAfterMs (clamped), when its next is retry; stop for any other next. A plain error
 *     (authenticated false) follows the same rule and never changes what the app keeps: see the README.
 *   - refused: the ladder for `expired` (Gnomon renews its certificate); stop for every other refusal.
 *   - lost: the ladder (no-gnomon, closed, socket-error, timeout, exhausted).
 *   - cancelled (the app cancelled it), pair-ended (a pairing that did not happen): stop.
 */
export function reconnectAfter(end: GnomonAppEnd, attempt: number): number | 'stop' {
  switch (end.kind) {
    case 'bye':
      if (end.why === 'stopping' || end.why === 'restarting') return ladder(attempt);
      if (end.why === 'paused') return APP_PAUSED_RETRY_MS;
      return 'stop';
    case 'not-paired':
      return 'stop';
    case 'error': {
      if (end.error.next !== 'retry') return 'stop';
      // a plain error is unauthenticated: a relay could send any wait, so its retryAfterMs is not used
      if (!end.authenticated) return ladder(attempt);
      const v = end.error.retryAfterMs;
      return v === undefined || !Number.isFinite(v) ? ladder(attempt) : Math.min(Math.max(v, 500), MAX_RETRY_AFTER_MS);
    }
    case 'refused':
      return end.reason === 'expired' ? ladder(attempt) : 'stop';
    case 'lost':
      return ladder(attempt);
    case 'cancelled':
    case 'pair-ended':
      return 'stop';
  }
}

/** The reason an end is named by: a bye's why, not-paired, an error's reason, a refusal's, a lost reason, or cancelled. */
export function endReason(end: GnomonAppEnd): string {
  switch (end.kind) {
    case 'bye':
      return end.why;
    case 'not-paired':
      return 'not-paired';
    case 'error':
      return end.error.reason;
    case 'refused':
      return end.reason;
    case 'lost':
      return end.reason;
    case 'cancelled':
      return 'cancelled';
    case 'pair-ended':
      return end.why;
  }
}

/**
 * A failure of the client. `reason` names it. `end` is the connection's end when the connection ended; a local refusal (a bad
 * alias, a bad limit, a path that is not a socket path, an abort before the call) has no end and sends nothing.
 */
export class GnomonAppError extends Error {
  readonly reason: string;
  readonly error: AppErrorData | undefined;
  readonly end: GnomonAppEnd | undefined;
  constructor(reason: string, detail: { readonly error?: AppErrorData; readonly end?: GnomonAppEnd } = {}) {
    super(`gnomon-app: ${reason}`);
    this.name = 'GnomonAppError';
    this.reason = reason;
    this.error = detail.error;
    this.end = detail.end;
  }
}

/**
 * The limits a connection keeps, in ms. They are defaults: pass `limits` to change them. Infinity means no timer. A value that
 * is NaN, zero or negative is refused locally (bad-limit); a value above the timer's maximum is clamped to it.
 */
export interface GnomonAppLimits {
  /** From connecting to the first list (sign-in), or to `waiting` (pairing). Above the 30 seconds Gnomon's sign-in time can normally be set to (up to 120 with a warning: raise this too). */
  readonly handshakeMs: number;
  /** From asking for a show to its answer. Above the kernel's worst case of 25 seconds (see the README). */
  readonly showMs: number;
  /** From `waiting` to `paired`: the person's time to accept in Gnomon. Above the 60-minute pairing window (a warned setting). Gnomon ends the window itself with pair.ended; this guards only a silent Gnomon. */
  readonly pairingMs: number;
}
export const GNOMON_APP_LIMITS: Readonly<GnomonAppLimits> = Object.freeze({ handshakeMs: 45_000, showMs: 30_000, pairingMs: 3_660_000 });

export interface GnomonAppOptions {
  /** The app socket of the Gnomon on this Mac: `~/.gnomon/app.sock`, or the replay's socket in a test. */
  readonly socketPath: string;
  /** P-256 ECDSA with SHA-256, DER encoded, over the bytes given: the app's keychain signer. Must return bytes now. */
  readonly sign: (message: Uint8Array) => Uint8Array;
  /** Accept a development Gnomon with no certificate. Off by default; a release app never sets it. */
  readonly allowKernelPin?: boolean;
  /** Ends the connection (cancelled) when aborted: a pairing, a sign-in, or everything on a signed-in connection. */
  readonly signal?: AbortSignal;
  /** The limits, when the app wants its own (see GNOMON_APP_LIMITS). */
  readonly limits?: Partial<GnomonAppLimits>;
  /** Called with an error a listener threw or rejected with. The other listeners still run. Without it, such an error is ignored. */
  readonly onListenerError?: (error: unknown) => void;
}
export interface PairOptions extends GnomonAppOptions {
  /** The app's own public key: X9.63, 65 bytes, base64. */
  readonly publicKey: string;
  /** Called once with the six-digit code, after Gnomon has answered `waiting`. Show the code here, and nowhere earlier. */
  readonly onCode?: (code: string) => void | Promise<void>;
}
export interface SignInOptions extends GnomonAppOptions {
  /** The id `paired` gave, `app:<ULID>`. */
  readonly appId: string;
  /** The pin the pairing proved (cert:sha256:... or kernel:...). */
  readonly pin: string;
}
export interface KeepSignedInOptions extends SignInOptions {
  /** Called with each signed-in app. Its list and its shows are the app's. May be async: a rejection goes to onListenerError. */
  readonly onSignedIn: (app: GnomonApp) => void | Promise<void>;
  /** Called before each wait, with its length in ms and the end it follows. */
  readonly onRetry?: (waitMs: number, end: GnomonAppEnd) => void | Promise<void>;
  /** A connection that stayed up this long starts the ladder again. Default 60 seconds. NaN is refused; Infinity never resets. */
  readonly stableMs?: number;
}
export interface ShowOptions {
  /** Rejects this show's call (cancelled). The link stays open, and the show Gnomon holds keeps its place until it answers. */
  readonly signal?: AbortSignal;
}
/** The answer to a show: shown, or the refusal (its reason and next step). */
export type ShowOutcome = { readonly shown: true } | { readonly error: AppErrorData };

/** A refusal of the channel or the protocol, named as an end. */
function refusalOf(err: unknown): GnomonAppEnd {
  if (err instanceof AppChannelError) return err.reason === 'exhausted' ? { kind: 'lost', reason: 'exhausted' } : { kind: 'refused', reason: err.reason };
  if (err instanceof AppProtocolError) return { kind: 'refused', reason: err.reason };
  return { kind: 'refused', reason: 'bad-message' };
}

/** The app's signer, checked: it must return bytes now (a promise is refused, and the channel then says sign-failed). */
function checkedSign(sign: (message: Uint8Array) => Uint8Array): (message: Uint8Array) => Uint8Array {
  return (message) => {
    const signature = sign(message);
    if (!(signature instanceof Uint8Array)) throw new TypeError('the signer must return bytes');
    return signature;
  };
}

/** A limit as the timer uses it: undefined (no timer) for Infinity, the value clamped to the timer's maximum otherwise. */
function limitMs(value: number | undefined, dflt: number): number | undefined {
  if (value === undefined) return dflt;
  if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) throw new GnomonAppError('bad-limit');
  if (value === Infinity) return undefined;
  return Math.min(value, MAX_TIMER_MS);
}

/** A listener's result: a promise that rejects goes to the report, and a throw goes there too. Nothing escapes. */
function runListener<A extends unknown[]>(fn: (...args: A) => unknown, args: A, report: (error: unknown) => void): void {
  try {
    const result = fn(...args);
    if (result !== null && typeof result === 'object' && typeof (result as PromiseLike<unknown>).then === 'function') {
      (result as PromiseLike<unknown>).then(undefined, report);
    }
  } catch (error) {
    report(error);
  }
}

/** A subscription: the listener and whether it is still subscribed (a remover turns it off). */
interface Subscription<A extends unknown[]> {
  readonly fn: (...args: A) => unknown;
  live: boolean;
}

/** Removes one subscription from its list, if it is still there. */
function removeFrom<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

/** A show asked and not yet answered: its id, whether its caller still waits, its time limit and its signal. */
interface PendingShow {
  readonly id: number;
  open: boolean;
  readonly resolve: (o: ShowOutcome) => void;
  readonly reject: (e: GnomonAppError) => void;
  timer: NodeJS.Timeout | undefined;
  detach: (() => void) | undefined;
}

/** The limits a connection keeps, each undefined when it has no timer. */
interface ConnectionLimits {
  readonly handshakeMs: number | undefined;
  readonly showMs: number | undefined;
  readonly pairingMs: number | undefined;
}

/** One connection: the socket, the one end, the subscriptions, and the promises it handed out. */
class Connection {
  readonly #socket: Socket;
  readonly #limits: ConnectionLimits;
  readonly #onListenerError: ((error: unknown) => void) | undefined;
  readonly view = new HeldView();
  #buffer: Buffer = Buffer.alloc(0);
  #queue: string[] = [];
  #waiter: { phase: ReadPhase; resolve: (raw: string) => void; reject: (e: GnomonAppError) => void } | undefined;
  #channel: AppChannel | undefined;
  #open = false;
  #end: GnomonAppEnd | undefined;
  #endError: GnomonAppError | undefined;
  #silent = false;
  readonly #endSubs: Array<Subscription<[GnomonAppEnd]>> = [];
  readonly #changeSubs: Array<Subscription<[]>> = [];
  #timer: NodeJS.Timeout | undefined;
  #detachSignal: (() => void) | undefined;
  #firstList: { resolve: () => void; reject: (e: GnomonAppError) => void } | undefined;
  #pendingShow: PendingShow | undefined;
  #nextId = 3;
  #viewId: number | undefined;

  constructor(socket: Socket, limits: ConnectionLimits, onListenerError: ((error: unknown) => void) | undefined) {
    this.#socket = socket;
    this.#limits = limits;
    this.#onListenerError = onListenerError;
    socket.on('data', (chunk: Buffer) => this.#onData(chunk));
    socket.on('error', () => this.end({ kind: 'lost', reason: 'socket-error' }));
    socket.on('close', () => this.end({ kind: 'lost', reason: 'closed' }));
  }

  /** The end, once the connection has ended. */
  get ended(): GnomonAppEnd | undefined {
    return this.#end;
  }

  /** The connection's signal: an abort ends it (cancelled). Detached when it ends. */
  watch(signal: AbortSignal | undefined): void {
    if (signal === undefined) return;
    if (signal.aborted) {
      this.end({ kind: 'cancelled' });
      return;
    }
    const onAbort = (): void => {
      this.end({ kind: 'cancelled' });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    this.#detachSignal = () => signal.removeEventListener('abort', onAbort);
  }

  /** The handshake's time limit (from connecting to the first list, or to `waiting`). No timer when the limit is Infinity. */
  startHandshakeTimer(): void {
    this.#startTimer(this.#limits.handshakeMs);
  }

  /** The pairing's time limit, from `waiting` to `paired`. */
  startPairingTimer(): void {
    this.#startTimer(this.#limits.pairingMs);
  }

  stopHandshakeTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #startTimer(ms: number | undefined): void {
    this.stopHandshakeTimer();
    if (ms === undefined || this.#end !== undefined) return;
    this.#timer = setTimeout(() => this.end({ kind: 'lost', reason: 'timeout' }), ms);
  }

  /** The next raw line from Gnomon, in order. Rejects with the connection's own error once it has ended. */
  nextRaw(phase: ReadPhase): Promise<string> {
    if (this.#end !== undefined) return Promise.reject(this.#endError!);
    const queued = this.#queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.#waiter !== undefined) return Promise.reject(new GnomonAppError('wrong-state'));
    return new Promise<string>((resolve, reject) => {
      this.#waiter = { phase, resolve, reject };
    });
  }

  /** Reads one line in its phase; a refused line ends the connection with its reason. */
  decode(raw: string, phase: ReadPhase, channel: AppChannel | undefined): GnomonLine {
    try {
      return readGnomonLine(raw, phase, channel);
    } catch (err) {
      throw this.end(refusalOf(err));
    }
  }

  async decodeNext(phase: ReadPhase, channel: AppChannel | undefined): Promise<GnomonLine> {
    return this.decode(await this.nextRaw(phase), phase, channel);
  }

  /** Writes one plain line (a request before step 4). Nothing is written once the connection has ended. */
  writeLine(text: string): void {
    if (this.#end === undefined) this.#socket.write(`${text}\n`);
  }

  /** Frames are read from here on: the channel is the one the handshake made. Lines queued before are read now, in order. */
  openList(channel: AppChannel): void {
    this.#channel = channel;
    this.#open = true;
    while (this.#end === undefined && this.#queue.length > 0) this.#onFrame(this.#queue.shift()!);
  }

  /** Asks Gnomon for the whole list; one view request waits at a time. */
  ask(): void {
    if (this.#end !== undefined || this.view.waiting || this.#channel === undefined) return;
    this.view.askedView();
    this.#viewId = this.#nextId++;
    this.#socket.write(this.#channel.seal(encodeRequest(this.#viewId, 'view', {})));
  }

  /** Resolves at the first list, or rejects with the end. */
  firstList(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.#end !== undefined) reject(this.#endError!);
      else this.#firstList = { resolve, reject };
    });
  }

  show(alias: string, signal: AbortSignal | undefined): Promise<ShowOutcome> {
    if (!APP_ALIAS_PATTERN.test(alias)) return Promise.reject(new GnomonAppError('bad-alias'));
    if (signal?.aborted) return Promise.reject(new GnomonAppError('cancelled'));
    if (this.#end !== undefined) return Promise.reject(this.#endError!);
    // one show at a time: a show Gnomon still holds (even one whose caller aborted) answers the next one in-use
    if (this.#pendingShow !== undefined) return Promise.resolve({ error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
    if (this.#channel === undefined) return Promise.reject(new GnomonAppError('wrong-state'));
    const id = this.#nextId++;
    let line: string;
    try {
      line = this.#channel.seal(encodeRequest(id, 'show', { alias }));
    } catch (err) {
      return Promise.reject(this.end(refusalOf(err)));
    }
    return new Promise<ShowOutcome>((resolve, reject) => {
      const pending: PendingShow = { id, open: true, resolve, reject, timer: undefined, detach: undefined };
      const showMs = this.#limits.showMs;
      if (showMs !== undefined) pending.timer = setTimeout(() => this.end({ kind: 'lost', reason: 'timeout' }), showMs);
      if (signal !== undefined) {
        const onAbort = (): void => {
          // this call only: the show stays with Gnomon until it answers (its answer is then dropped), and the link stays open
          if (!pending.open) return;
          pending.open = false;
          pending.detach = undefined;
          reject(new GnomonAppError('cancelled'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending.detach = () => signal.removeEventListener('abort', onAbort);
      }
      this.#pendingShow = pending;
      if (this.#end === undefined) this.#socket.write(line);
    });
  }

  /** Subscribes to the end. Returns the remover. A subscriber added after the end is called with it on the next tick. */
  onEnd(listener: (end: GnomonAppEnd) => void): () => void {
    const sub: Subscription<[GnomonAppEnd]> = { fn: listener, live: true };
    if (this.#end !== undefined) {
      const end = this.#end;
      queueMicrotask(() => {
        if (sub.live) runListener(listener, [end], (e) => this.#report(e));
        sub.live = false;
      });
      return () => {
        sub.live = false;
      };
    }
    this.#endSubs.push(sub);
    return () => {
      sub.live = false;
      removeFrom(this.#endSubs, sub);
    };
  }

  /**
   * Subscribes to the list. The listener is called on the next tick with the list as it is then, and after each change or
   * reset, and never after the end. Returns the remover.
   */
  onChange(listener: () => void): () => void {
    const sub: Subscription<[]> = { fn: listener, live: true };
    if (this.#end !== undefined) {
      sub.live = false;
      return () => undefined;
    }
    this.#changeSubs.push(sub);
    queueMicrotask(() => {
      if (sub.live && this.#end === undefined) runListener(listener, [], (e) => this.#report(e));
    });
    return () => {
      sub.live = false;
      removeFrom(this.#changeSubs, sub);
    };
  }

  /** Ends the connection with this end: every promise settles, every listener is told once, the socket is closed. Idempotent. */
  end(end: GnomonAppEnd): GnomonAppError {
    if (this.#end !== undefined) return this.#endError!;
    this.#end = end;
    this.#endError = new GnomonAppError(endReason(end), { end, error: end.kind === 'error' ? end.error : undefined });
    this.stopHandshakeTimer();
    this.#detachSignal?.();
    this.#detachSignal = undefined;
    this.#socket.destroy();
    const waiter = this.#waiter;
    this.#waiter = undefined;
    waiter?.reject(this.#endError);
    const first = this.#firstList;
    this.#firstList = undefined;
    first?.reject(this.#endError);
    const pending = this.#pendingShow;
    this.#pendingShow = undefined;
    if (pending !== undefined) {
      clearTimeout(pending.timer);
      pending.detach?.();
      if (pending.open) {
        pending.open = false;
        pending.reject(this.#endError);
      }
    }
    const subs = this.#endSubs.splice(0);
    this.#changeSubs.length = 0;
    if (!this.#silent) {
      for (const sub of subs) {
        if (sub.live) runListener(sub.fn, [end], (e) => this.#report(e));
        sub.live = false;
      }
    }
    return this.#endError;
  }

  /** The connection is finished on purpose (a pairing that was paired): it ends, and nobody is told. */
  dispose(): void {
    this.#silent = true;
    this.end({ kind: 'cancelled' });
  }

  /** Reports an error the app's own code threw (onCode, for one): to onListenerError, guarded. */
  report(error: unknown): void {
    this.#report(error);
  }

  #report(error: unknown): void {
    try {
      this.#onListenerError?.(error);
    } catch {
      // onListenerError itself failed: nothing else may be stopped by it
    }
  }

  #changed(): void {
    for (const sub of [...this.#changeSubs]) {
      if (this.#end !== undefined) return; // a listener that closed the connection: nobody after it hears a change
      if (sub.live) runListener(sub.fn, [], (e) => this.#report(e));
    }
  }

  #onData(chunk: Buffer): void {
    if (this.#end !== undefined) return;
    try {
      this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
      const limit = APP_LINE_LIMITS.toApp;
      for (;;) {
        const nl = this.#buffer.indexOf(0x0a);
        if (nl < 0) {
          if (this.#buffer.length > limit) this.end({ kind: 'refused', reason: 'too-long' });
          return;
        }
        if (nl > limit) {
          this.end({ kind: 'refused', reason: 'too-long' });
          return;
        }
        const raw = this.#buffer.subarray(0, nl).toString('utf8');
        this.#buffer = this.#buffer.subarray(nl + 1);
        this.#deliver(raw);
        if (this.#end !== undefined) return;
      }
    } catch {
      this.end({ kind: 'refused', reason: 'bad-message' });
    }
  }

  #deliver(raw: string): void {
    if (this.#waiter !== undefined) {
      const waiter = this.#waiter;
      this.#waiter = undefined;
      waiter.resolve(raw);
      return;
    }
    if (this.#open) this.#onFrame(raw);
    else this.#queue.push(raw);
  }

  #onFrame(raw: string): void {
    try {
      let line: GnomonLine;
      try {
        line = readGnomonLine(raw, 'frames', this.#channel);
      } catch (err) {
        this.end(refusalOf(err));
        return;
      }
      this.#dispatch(line);
    } catch {
      this.end({ kind: 'refused', reason: 'bad-message' });
    }
  }

  #dispatch(line: GnomonLine): void {
    if (line.kind === 'notification') {
      switch (line.method) {
        case 'view.changed': {
          if (readIncoming('viewChanged', line.params).length > 0) {
            this.end({ kind: 'refused', reason: 'bad-notification' });
            return;
          }
          const outcome = this.view.change(line.params as unknown as ViewChangedPayload);
          if (outcome === 'ask') this.ask();
          else if (outcome === 'applied') this.#changed();
          return;
        }
        case 'view.reset':
          this.view.reset();
          this.#changed();
          this.ask();
          return;
        case 'bye':
          this.end({ kind: 'bye', why: line.params.why as GnomonByeWhy });
          return;
        case 'not-paired':
          this.end({ kind: 'not-paired' });
          return;
        default:
          this.end({ kind: 'refused', reason: 'bad-notification' });
          return;
      }
    }
    if (line.kind === 'result') {
      if (this.#viewId !== undefined && line.id === this.#viewId) {
        if (readIncoming('viewSnapshot', line.result).length > 0) {
          this.end({ kind: 'refused', reason: 'bad-result' });
          return;
        }
        this.#viewId = undefined;
        this.view.snapshot(line.result as unknown as ViewSnapshotPayload);
        this.#changed();
        this.stopHandshakeTimer();
        const first = this.#firstList;
        this.#firstList = undefined;
        first?.resolve();
        return;
      }
      const pending = this.#pendingShow;
      if (pending !== undefined && line.id === pending.id) {
        this.#settleShow(pending, { shown: true });
        return;
      }
      this.end({ kind: 'refused', reason: 'bad-result' });
      return;
    }
    const pending = this.#pendingShow;
    if (line.id !== null && pending !== undefined && line.id === pending.id) {
      this.#settleShow(pending, { error: line.error });
      return;
    }
    this.end({ kind: 'error', error: line.error, authenticated: line.authenticated });
  }

  /** A show's answer: resolved if its caller still waits; dropped if the caller aborted. The slot is free again. */
  #settleShow(pending: PendingShow, outcome: ShowOutcome): void {
    clearTimeout(pending.timer);
    pending.detach?.();
    this.#pendingShow = undefined;
    if (pending.open) {
      pending.open = false;
      pending.resolve(outcome);
    }
  }
}

/** Connects to the socket. A missing socket is no-gnomon; an abort while connecting is cancelled. */
function connectSocket(socketPath: string, signal: AbortSignal | undefined): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const cancelled = (): GnomonAppError => new GnomonAppError('cancelled', { end: { kind: 'cancelled' } });
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const socket = createConnection(socketPath);
    const onAbort = (): void => {
      socket.destroy();
      reject(cancelled());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      const reason: GnomonLostReason = err.code === 'ENOENT' || err.code === 'ECONNREFUSED' ? 'no-gnomon' : 'socket-error';
      reject(new GnomonAppError(reason, { end: { kind: 'lost', reason } }));
    });
    socket.once('connect', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(socket);
    });
  });
}

async function openConnection(options: GnomonAppOptions): Promise<Connection> {
  if (typeof options.socketPath !== 'string' || options.socketPath.length === 0 || Buffer.byteLength(options.socketPath) >= 104) {
    throw new GnomonAppError('bad-socket-path');
  }
  const limits = {
    handshakeMs: limitMs(options.limits?.handshakeMs, GNOMON_APP_LIMITS.handshakeMs),
    showMs: limitMs(options.limits?.showMs, GNOMON_APP_LIMITS.showMs),
    pairingMs: limitMs(options.limits?.pairingMs, GNOMON_APP_LIMITS.pairingMs),
  };
  const socket = await connectSocket(options.socketPath, options.signal);
  const conn = new Connection(socket, limits, options.onListenerError);
  conn.watch(options.signal);
  // a connection the signal ended while it connected has no timer to start
  if (conn.ended === undefined) conn.startHandshakeTimer();
  return conn;
}

/** The step-2 answer: the client checks Gnomon and returns step 3. A plain error or a refusal ends the connection. */
function answerHello(conn: Connection, client: AppClient, line: GnomonLine): AppStep {
  if (line.kind === 'error') throw conn.end({ kind: 'error', error: line.error, authenticated: false });
  if (line.kind !== 'result') throw conn.end({ kind: 'refused', reason: 'bad-message' });
  try {
    return client.respond(line.result);
  } catch (err) {
    if (err instanceof AppChannelError) throw conn.end({ kind: 'refused', reason: err.reason });
    throw conn.end({ kind: 'refused', reason: 'bad-message' });
  }
}

/** The answer to a sign-in: the grant, or the end it names. A plain not-paired is unauthenticated (see the README). */
function expectGrant(conn: Connection, line: GnomonLine): AuthedPayload {
  if (line.kind === 'result') {
    if (readIncoming('authed', line.result).length > 0) throw conn.end({ kind: 'refused', reason: 'bad-result' });
    return line.result as unknown as AuthedPayload;
  }
  if (line.kind === 'error') throw conn.end({ kind: 'error', error: line.error, authenticated: line.authenticated });
  if (line.kind === 'notification' && line.method === 'not-paired') throw conn.end({ kind: 'not-paired' });
  if (line.kind === 'notification' && line.method === 'bye') throw conn.end({ kind: 'bye', why: line.params.why as GnomonByeWhy });
  throw conn.end({ kind: 'refused', reason: 'bad-message' });
}

async function runPair(conn: Connection, options: PairOptions): Promise<{ readonly appId: string; readonly pin: string }> {
  const client = new AppClient({ mode: 'pair', publicKey: options.publicKey, sign: checkedSign(options.sign), allowKernelPin: options.allowKernelPin === true });
  conn.writeLine(encodeRequest(1, 'hello', { ...client.hello() }));
  const step = answerHello(conn, client, await conn.decodeNext('hello', undefined));
  conn.writeLine(encodeRequest(2, 'pair', { ...step }));
  const waiting = await conn.decodeNext('step', client.channel);
  if (waiting.kind !== 'result' || waiting.result.state !== 'waiting') {
    if (waiting.kind === 'error') throw conn.end({ kind: 'error', error: waiting.error, authenticated: waiting.authenticated });
    throw conn.end({ kind: 'refused', reason: 'bad-message' });
  }
  conn.startPairingTimer();
  runListener(options.onCode ?? (() => undefined), [client.pairingCode!], (error) => conn.report(error));
  const done = await conn.decodeNext('frames', client.channel);
  if (done.kind === 'notification' && done.method === 'paired') {
    if (readIncoming('paired', done.params).length > 0) throw conn.end({ kind: 'refused', reason: 'bad-notification' });
    const appId = String(done.params.appId);
    conn.dispose();
    return { appId, pin: client.pin! };
  }
  if (done.kind === 'notification' && done.method === 'pair.ended') throw conn.end({ kind: 'pair-ended', why: String(done.params.why) });
  if (done.kind === 'error') throw conn.end({ kind: 'error', error: done.error, authenticated: true });
  throw conn.end({ kind: 'refused', reason: 'bad-message' });
}

async function runSignIn(conn: Connection, options: SignInOptions): Promise<AuthedPayload> {
  const client = new AppClient({ mode: 'auth', appId: options.appId, expectedPin: options.pin, sign: checkedSign(options.sign), allowKernelPin: options.allowKernelPin === true });
  conn.writeLine(encodeRequest(1, 'hello', { ...client.hello() }));
  const step = answerHello(conn, client, await conn.decodeNext('hello', undefined));
  conn.writeLine(encodeRequest(2, 'auth', { ...step }));
  const grant = expectGrant(conn, await conn.decodeNext('step', client.channel));
  conn.openList(client.channel!);
  const first = conn.firstList();
  conn.ask();
  await first;
  return grant;
}

/** Runs one flow on a connection; whatever it throws is a GnomonAppError, and the connection is ended. */
async function guarded<T>(conn: Connection, flow: () => Promise<T>): Promise<T> {
  try {
    return await flow();
  } catch (err) {
    if (err instanceof GnomonAppError) throw err;
    throw conn.end({ kind: 'refused', reason: 'bad-message' });
  }
}

/**
 * A connection that has signed in. The grant holds the values Gnomon gave at sign-in: a pace or show rate changed later in
 * Gnomon is not sent to an open connection, so `grant` does not follow it.
 */
export class GnomonApp {
  /** The grant Gnomon gave at sign-in: appId, scopes, names, limits and gnomonVersion. It does not change while connected. */
  readonly grant: AuthedPayload;
  readonly #conn: Connection;

  private constructor(conn: Connection, grant: AuthedPayload) {
    this.#conn = conn;
    this.grant = grant;
  }

  /** Pairs a new app. Resolves with the app id and the pin: store both, after this resolves. Rejects with a GnomonAppError. */
  static async pair(options: PairOptions): Promise<{ readonly appId: string; readonly pin: string }> {
    const conn = await openConnection(options);
    return guarded(conn, () => runPair(conn, options));
  }

  /** Signs in with a paired app's id and pin. Resolves once the first list has arrived. Rejects with a GnomonAppError. */
  static async signIn(options: SignInOptions): Promise<GnomonApp> {
    const conn = await openConnection(options);
    const grant = await guarded(conn, () => runSignIn(conn, options));
    conn.stopHandshakeTimer();
    return new GnomonApp(conn, grant);
  }

  /** The sessions held now, in the order they were received. */
  sessions(): SessionPayload[] {
    return [...this.#conn.view.sessions.values()];
  }

  /** True when the list was cut at the app's maxSessions. */
  get truncated(): boolean {
    return this.#conn.view.truncated;
  }

  /**
   * Subscribes to the list. The listener is called on the next tick with the list as it is then (read it with sessions()), and
   * after each change and each reset; a reset may leave the list empty until the snapshot. A call means "read the list now", not
   * "exactly one change happened": a listener added during a burst may hear the same state twice. Never called after the end.
   * Returns the function that removes the listener.
   */
  onChange(listener: () => void): () => void {
    return this.#conn.onChange(listener);
  }

  /**
   * Subscribes to the end: a bye, not-paired, a refusal, a lost connection, or close() (cancelled). Called once, with the end. A
   * listener added after the end is called with it on the next tick, so a bye that came first is never missed. Returns the
   * function that removes the listener.
   */
  onEnd(listener: (end: GnomonAppEnd) => void): () => void {
    return this.#conn.onEnd(listener);
  }

  /**
   * Asks Gnomon to show one session, by the alias of a session in the list. One show runs at a time: while one is pending
   * (also one whose caller aborted, until Gnomon answers it) this answers `in-use` locally and sends nothing. A refusal comes
   * back as its error, and its `next` says what to do. A show that Gnomon does not answer within the show limit ends the
   * connection (timeout). An aborted show rejects only this call; the link stays open.
   */
  show(alias: string, options: ShowOptions = {}): Promise<ShowOutcome> {
    return this.#conn.show(alias, options.signal);
  }

  /** Ends this connection now (cancelled); a show that is waiting is rejected. */
  close(): void {
    this.#conn.end({ kind: 'cancelled' });
  }
}

/** The ladder's wait: a timer for `ms`, cut short by the signal. Resolves true when the timer ran out. */
function backoffWait(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Keeps an app signed in: signs in, hands over each signed-in app, and when the connection ends, waits as THE TABLE says and
 * connects again. Resolves with the end that needs the person (or cancelled, when the signal aborts). A connection that stays
 * up for `stableMs` starts the ladder again; a connection that drops at once keeps climbing it.
 */
export async function keepSignedIn(options: KeepSignedInOptions): Promise<GnomonAppEnd> {
  if (options.stableMs !== undefined && Number.isNaN(options.stableMs)) throw new GnomonAppError('bad-limit');
  const stableMs = options.stableMs ?? 60_000;
  const report = (error: unknown): void => {
    try {
      options.onListenerError?.(error);
    } catch {
      // onListenerError itself failed: the loop goes on
    }
  };
  let attempt = 0;
  for (;;) {
    if (options.signal?.aborted) return { kind: 'cancelled' };
    let end: GnomonAppEnd;
    try {
      const app = await GnomonApp.signIn(options);
      const since = Date.now();
      runListener(options.onSignedIn, [app], report);
      end = await new Promise<GnomonAppEnd>((resolve) => {
        app.onEnd(resolve);
      });
      if (Date.now() - since >= stableMs) attempt = 0;
    } catch (err) {
      if (!(err instanceof GnomonAppError) || err.end === undefined) throw err;
      end = err.end;
    }
    const wait = reconnectAfter(end, attempt);
    if (wait === 'stop') return end;
    runListener(
      (w: number, e: GnomonAppEnd) => options.onRetry?.(w, e),
      [wait, end],
      report,
    );
    attempt += 1;
    if (!(await backoffWait(wait, options.signal))) return { kind: 'cancelled' };
  }
}
