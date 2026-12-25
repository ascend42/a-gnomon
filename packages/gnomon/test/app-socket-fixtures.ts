/**
 * Fixtures for the #app-socket tests (step 2e): a real kernel identity with a real certificate (Ed25519 and P-256, as the
 * kernel signs it), a fake check child whose answers the test sets, and the kernel books folded from log rows. The
 * client side is the real AppClient (channel.ts) on a real Unix socket in a private temporary directory.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { APP_SERVER_SHAPES, appCertPin, canonicalJson, mintId } from '@a-company/gnomon-contracts';
import { AppGrantBook } from '../src/kernel/apps/grants.js';
import { AppSettingsBook } from '../src/kernel/apps/settings.js';
import { PairingWindow } from '../src/kernel/apps/pairing.js';
import { AppSocket, type AppSocketOptions } from '../src/kernel/apps/socket.js';
import type { AppCardRaised, AppCheckLike, AppShowOutcome, AppSocketRow, AppServerSource, AppSocketLimits } from '../src/kernel/apps/connection.js';
import type { AppCheckAOutcome, AppCheckBOutcome, AppPeer } from '../src/kernel/identity/app-identity.js';
import type { AppViewRow, AppViewSettings } from '../src/kernel/apps/view.js';
import { liveViewStateOf } from '../src/kernel/supervisor/local-session.js';
import type { RequirementWatch } from '../src/kernel/apps/requirement-watch.js';
import { privateTmpRoot } from './daemon-helpers.js';
import { HUMAN, IDENT, KEY_K, KERNEL, LOG, TEAM, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';

export { HUMAN, IDENT, KERNEL, LOG, TEAM, row };

export const PEER: AppPeer = { pid: 4321, pidVersion: 7, teamId: TEAM, identifier: IDENT, profile: 'developer-id', cdhash: 'c'.repeat(40), version: '1.2.3' };

/** One fake check child. A result is given up front (`auto`) or held and resolved by the test. */
export class FakeCheck implements AppCheckLike {
  readonly aDone: { promise: Promise<AppCheckAOutcome>; resolve: (v: AppCheckAOutcome) => void };
  readonly bDone: { promise: Promise<AppCheckBOutcome>; resolve: (v: AppCheckBOutcome) => void };
  readonly socket: net.Socket;
  calledA = 0;
  calledB = 0;
  closed = 0;

  constructor(socket: net.Socket, autoA: AppCheckAOutcome | 'hold', autoB: AppCheckBOutcome | 'hold') {
    this.socket = socket;
    this.aDone = deferred<AppCheckAOutcome>();
    this.bDone = deferred<AppCheckBOutcome>();
    if (autoA !== 'hold') this.aDone.resolve(autoA);
    if (autoB !== 'hold') this.bDone.resolve(autoB);
  }

  a(): Promise<AppCheckAOutcome> {
    this.calledA += 1;
    return this.aDone.promise;
  }

  b(): Promise<AppCheckBOutcome> {
    this.calledB += 1;
    return this.bDone.promise;
  }

  close(): void {
    this.closed += 1;
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The kernel's identity: an Ed25519 key, and a P-256 certificate that names it, signed as the kernel signs it. */
export interface KernelIdentity {
  readonly publicKeyPem: string;
  readonly server: { cert: string; sig: string; certKey: string };
  readonly pin: string;
  sign(message: Uint8Array): Uint8Array;
}

export function makeKernelIdentity(expiresAtMs: number): KernelIdentity {
  const kernel = crypto.generateKeyPairSync('ed25519');
  const pem = kernel.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const certKp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const certKeyRaw = (certKp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-65);
  const now = new Date().toISOString();
  const certRow = {
    boot: 'boot-test',
    callerCdhash: 'a'.repeat(40),
    expiresAt: new Date(expiresAtMs).toISOString(),
    issuedAt: now,
    kernelKeyId: 'kernel-test',
    logId: LOG,
    pid: 2,
    pidVersion: 1,
    pub: pem.replace(/\n+$/, ''),
    schemaVersion: APP_SERVER_SHAPES.certRow.schemaVersion,
    startedAt: now,
  };
  const signed = Buffer.from(APP_SERVER_SHAPES.certRow.domain + canonicalJson(certRow), 'utf8');
  const sig = crypto.sign('sha256', signed, certKp.privateKey);
  return {
    publicKeyPem: pem,
    server: { cert: signed.toString('base64'), sig: sig.toString('base64'), certKey: certKeyRaw.toString('base64') },
    pin: appCertPin(certKeyRaw),
    sign: (m) => new Uint8Array(crypto.sign(null, m, kernel.privateKey)),
  };
}

/** An app's P-256 key: its public key (base64, 65 bytes) and its signer (ECDSA, SHA-256, DER). */
export interface AppKey {
  readonly pk: string;
  sign(message: Uint8Array): Uint8Array;
}

export function makeAppKey(): AppKey {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const raw = (kp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-65);
  return { pk: raw.toString('base64'), sign: (m) => new Uint8Array(crypto.sign('sha256', m, kp.privateKey)) };
}

/** A view row the way the view reads it (the supervisor's live facts, with the typed name and the removed flag). */
export function viewRow(n: number, over: { typedName?: string | null; cwd?: string } = {}): AppViewRow {
  const cwd = over.cwd ?? `/nonexistent-gnomon-test/repo-${n}`;
  const facts = { state: 'running' as const, turnInFlight: false, pendingCards: 0 };
  const base = {
    hsid: `hsid:v1:${String(n).padStart(26, '0')}`,
    backend: 'claude' as const,
    owner: HUMAN,
    loop: false,
    cwd,
    gitRoot: cwd,
    repoKey: `sha256:${String(n % 10).repeat(64)}`,
    folder: `repo-${n}`,
    ...facts,
    typedName: over.typedName ?? null,
    removed: false,
  };
  return { ...base, viewState: liveViewStateOf(facts), viewStateAt: Date.parse('2027-01-01T00:00:00.000Z') } as unknown as AppViewRow;
}

export interface Harness {
  readonly dir: string;
  readonly socketPath: string;
  readonly grants: AppGrantBook;
  readonly settings: AppSettingsBook;
  readonly pairing: PairingWindow;
  readonly kernel: KernelIdentity;
  readonly checks: FakeCheck[];
  readonly starts: Array<{ listeners: number }>;
  readonly events: AppSocketRow[];
  readonly cards: AppCardRaised[];
  readonly shows: Array<{ appId: string; hsid: string }>;
  readonly serverCalls: { n: number };
  /** what the next check A and check B answer; 'hold' leaves it to the test (FakeCheck.aDone / bDone) */
  autoA: AppCheckAOutcome | 'hold';
  autoB: AppCheckBOutcome | 'hold';
  /** the certificate's expiry, read per connection */
  certExpiresMs: number;
  passwordOpen: boolean;
  showOutcome: AppShowOutcome;
  /** when set, the show callback waits for it: a show stays in flight until the test resolves it */
  showGate: Promise<void> | undefined;
  /** the view's rows and pace (batchMs), read on every view */
  viewRows: AppViewRow[];
  batchMs: number;
  sock: AppSocket | undefined;
  /** the settings rows folded so far: the next seq to use */
  seq: number;
  readonly ownTeamId: string;
  readonly options: AppSocketOptions;
  /** when set, the check start waits for it (the child is verified before check A is asked) */
  startGate: Promise<void> | undefined;
  /** when true, the check start fails (the app is answered UNAVAILABLE) */
  startFails: boolean;
  /** when true, the check start ignores its abort signal and resolves ok anyway */
  startIgnoresAbort: boolean;
  /** the abort signal each start was given */
  readonly signals: AbortSignal[];
}

export interface HarnessOptions {
  signinSeconds?: number;
  connsPerApp?: number;
  appsMax?: number;
  ownTeamId?: string;
  limits?: Partial<AppSocketLimits>;
  createServer?: (handler: (conn: net.Socket) => void) => net.Server;
  requirementWatch?: RequirementWatch;
}

/** The fixed settings a test starts from: the sign-in time, and the caps. Other settings keep their defaults. */
function kernelSettingsRow(seq: number, values: Record<string, unknown>, scope: Record<string, unknown> = { kind: 'all' }): Record<string, unknown> {
  return row(seq, 'app.settings', { scope, rev: seq, values, by: KERNEL }, { keyId: KEY_K }) as unknown as Record<string, unknown>;
}

export async function makeHarness(o: HarnessOptions = {}): Promise<Harness> {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'app-sk-')));
  const socketPath = path.join(dir, 'app.sock');
  const grants = new AppGrantBook({ logId: LOG, trust, root, revoke: { append: () => Promise.resolve(), schedule: () => undefined } });
  const settings = new AppSettingsBook(trust);
  const kernel = makeKernelIdentity(Date.now() + 60 * 60_000);
  const pairing = new PairingWindow({
    logId: LOG,
    grants,
    root,
    now: () => Date.now(),
    logLastMs: () => 0,
    ids: { card: () => mintId('card'), app: () => mintId('app') },
  });
  let seq = 1;
  settings.fold(kernelSettingsRow(seq++, { signinTime: o.signinSeconds ?? 2, connsPerApp: o.connsPerApp ?? 2, appsMax: o.appsMax ?? 8 }) as never);
  const h: Harness = {
    dir,
    socketPath,
    grants,
    settings,
    pairing,
    kernel,
    checks: [],
    starts: [],
    events: [],
    cards: [],
    shows: [],
    serverCalls: { n: 0 },
    autoA: { ok: true, peer: PEER },
    autoB: { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion },
    certExpiresMs: Date.now() + 60 * 60_000,
    passwordOpen: false,
    showOutcome: { ok: true },
    showGate: undefined,
    viewRows: [],
    batchMs: 250,
    sock: undefined,
    seq,
    ownTeamId: o.ownTeamId ?? 'FFFFFFFFFF',
    options: undefined as unknown as AppSocketOptions,
    startGate: undefined,
    startFails: false,
    startIgnoresAbort: false,
    signals: [],
  };
  const options: AppSocketOptions = {
    socketPath,
    limits: o.limits,
    createServer: o.createServer,
    ...(o.requirementWatch !== undefined ? { requirementWatch: o.requirementWatch } : {}),
    ownTeamId: h.ownTeamId,
    gnomonVersion: '0.0.0-test',
    aliasKey: Buffer.alloc(32, 9),
    clock: () => Date.now(),
    logLastMs: () => undefined,
    grants,
    settings,
    pairing,
    view: () => ({
      rows: h.viewRows,
      settings: {
        principal: HUMAN,
        includeRemoved: false,
        maxSessions: 256,
        batchMs: h.batchMs,
        forRepo: () => ({ shown: true, names: ['project', 'title', 'branch'], includeLoops: false, endedKeepMs: 60 * 60_000 }),
      } as AppViewSettings,
    }),
    server: (): AppServerSource | null => {
      h.serverCalls.n += 1;
      return { identity: { publicKey: kernel.publicKeyPem, server: kernel.server, sign: kernel.sign }, expiresAtMs: h.certExpiresMs };
    },
    startCheck: async (socket, signal) => {
      h.starts.push({ listeners: socket.listenerCount('data') });
      h.signals.push(signal);
      if (h.startGate !== undefined) await h.startGate;
      if ((signal.aborted && !h.startIgnoresAbort) || h.startFails) return { ok: false };
      const c = new FakeCheck(socket, h.autoA, h.autoB);
      h.checks.push(c);
      return { ok: true, check: c };
    },
    show: async (grant, hsid) => {
      h.shows.push({ appId: grant.appId, hsid });
      if (h.showGate !== undefined) await h.showGate;
      return h.showOutcome;
    },
    passwordOpen: () => h.passwordOpen,
    onEvent: (r) => {
      h.events.push(r);
    },
    onCard: (c) => {
      h.cards.push(c);
    },
  };
  Object.assign(h, { options });
  return h;
}

/** Starts the socket on the harness's path. */
export async function listen(h: Harness): Promise<AppSocket> {
  const sock = await AppSocket.listen(h.options);
  h.sock = sock;
  return sock;
}

/** Folds a valid grant for an app: the kernel row the root signed, live until `until` (ISO) or forever. */
let grantSeq = 1_000;
export function foldGrant(
  h: Harness,
  appId: string,
  pk: string,
  o: { until?: string | null; scopes?: ('view' | 'show')[]; names?: string[]; identifier?: string; profile?: 'developer-id' | 'development' } = {},
): void {
  const g = grantRow({ appId, cardId: mintId('card'), pk, until: o.until ?? null, scopes: o.scopes ?? ['view'], names: o.names ?? ['project', 'title'], identifier: o.identifier });
  // the profile is part of the signed grant: set before grantPayload signs it
  (g.binding as Record<string, unknown>).profile = o.profile ?? 'developer-id';
  grantSeq += 1;
  h.grants.fold(row(grantSeq, 'grant.app', grantPayload(g)));
}

/** Folds a kernel row that sets one setting for every scope (connect, for example). */
export function setAll(h: Harness, values: Record<string, unknown>): void {
  h.settings.fold(kernelSettingsRow(h.seq++, values) as never);
}

export async function closeHarness(h: Harness): Promise<void> {
  if (h.sock) await h.sock.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
}

/** A line reader over a real client socket. Lines are the text between newlines; `next` resolves null at the end. */
export class Wire {
  readonly sock: net.Socket;
  #buf = '';
  #queue: string[] = [];
  #waiters: Array<(line: string | null) => void> = [];
  #ended = false;
  readonly connectedAt: number;

  constructor(socketPath: string) {
    this.connectedAt = performance.now();
    this.sock = net.createConnection(socketPath);
    this.sock.setEncoding('utf8');
    this.sock.on('data', (d: string) => {
      this.#buf += d;
      let i: number;
      while ((i = this.#buf.indexOf('\n')) >= 0) {
        this.#push(this.#buf.slice(0, i));
        this.#buf = this.#buf.slice(i + 1);
      }
    });
    const end = (): void => {
      this.#ended = true;
      for (const w of this.#waiters.splice(0)) w(null);
    };
    this.sock.on('end', end);
    this.sock.on('close', end);
    this.sock.on('error', end);
  }

  #push(line: string): void {
    const w = this.#waiters.shift();
    if (w) w(line);
    else this.#queue.push(line);
  }

  connected(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.sock.once('connect', () => resolve());
      this.sock.once('error', reject);
    });
  }

  write(line: string): void {
    this.sock.write(line.endsWith('\n') ? line : `${line}\n`);
  }

  /** The next line, or null when the peer ended first. Rejects on no line within `ms`. */
  next(ms = 3_000): Promise<string | null> {
    const queued = this.#queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.#ended) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.#waiters = this.#waiters.filter((w) => w !== wrapped);
        reject(new Error(`no line within ${ms} ms`));
      }, ms);
      const wrapped = (line: string | null): void => {
        clearTimeout(t);
        resolve(line);
      };
      this.#waiters.push(wrapped);
    });
  }

  /** True when no line arrives within `ms` and the peer has not ended. */
  async quiet(ms: number): Promise<boolean> {
    if (this.#queue.length > 0 || this.#ended) return false;
    await new Promise((r) => setTimeout(r, ms));
    return this.#queue.length === 0 && !this.#ended;
  }

  get ended(): boolean {
    return this.#ended;
  }

  end(): void {
    this.sock.destroy();
  }
}

/** Polls until `cond` holds, or throws after `ms`. */
export async function until(cond: () => boolean, ms = 3_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('condition not reached in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}
