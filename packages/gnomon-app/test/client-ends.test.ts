/**
 * The client's ends and limits (round 2, N1 to N10 and the minor items). One state machine per connection holds one end: it is
 * delivered once to every listener, however late the listener is added; every promise the connection handed out settles at
 * that end; a listener that throws stops nothing else; every error is a GnomonAppError with its end. The reconnect table is
 * checked against every reason the contract and the client can produce. The timing limits are checked against the kernel's
 * own constants, which this test imports (it is not bundled).
 */
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appCertPin, APP_BYE_WHYS, APP_PAIR_ENDED_WHYS, APP_PROTOCOL_REASONS, APP_SHOW_REFUSALS } from '@a-company/gnomon-contracts';
import { GnomonApp, GnomonAppError, HeldView, keepSignedIn, reconnectAfter, readGnomonLine, GNOMON_APP_LIMITS, CLIENT_REFUSAL_REASONS, LOST_REASONS, type GnomonAppEnd } from '../src/index.ts';
import { APP_SCHEMAS } from '../src/schemas.ts';
import { throwawayIdentity } from '../src/replay.ts';
import { APP_SOCKET_LIMITS } from '../../gnomon/src/kernel/apps/connection.ts';
import { SHOW_OPEN_WINDOW_MS, SHOW_PAGE_ANSWER_MS, SHOW_RAISE_ANSWER_MS } from '../../gnomon/src/kernel/apps/show.ts';
import { WEB_READY_TIMEOUT_MS } from '../../gnomon/src/kernel/web/endpoint.ts';

interface Vectors {
  inputs: { appId: string; appPublicKey: string; appPrivateKey: string };
}
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = JSON.parse(readFileSync(path.join(PKG, 'vectors', 'app-channel-v1.json'), 'utf8')) as Vectors;
const REPLAY = path.join(PKG, 'dist', 'replay.js');
const README = readFileSync(path.join(PKG, 'README.md'), 'utf8');

function appSign(message: Uint8Array): Uint8Array {
  const scalar = Buffer.from(V.inputs.appPrivateKey, 'hex');
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  return nodeSign('sha256', message, key);
}

const children: ChildProcessWithoutNullStreams[] = [];
const servers: Server[] = [];
const dirs: string[] = [];
afterAll(() => {
  for (const c of children) c.kill();
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const alias1 = 's_00000000000000000000000001';
const alias3 = 's_00000000000000000000000003';

/** Starts the replay and waits for its "listening on" line (round 2: not the socket file, which exists before listen). */
async function replay(fixture: string, seed: string): Promise<{ socketPath: string; pin: string }> {
  if (!existsSync(REPLAY)) throw new Error('run npm run build in packages/gnomon-app first');
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-ends-'));
  dirs.push(dir);
  const socketPath = path.join(dir, 'app.sock');
  const child = spawn(process.execPath, [REPLAY, '--socket', socketPath, '--fixture', path.join(PKG, 'fixtures', `${fixture}.json`), '--seed', seed]);
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no listen line: ${out}`)), 15_000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const pin = appCertPin(Buffer.from((throwawayIdentity(Date.now(), seed).server as { certKey: string }).certKey, 'base64'));
  return { socketPath, pin };
}

/** A server that does what the test says on each connection, on a fresh socket. */
async function customServer(onConnection: (sock: Socket) => void): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-custom-'));
  dirs.push(dir);
  const socketPath = path.join(dir, 'app.sock');
  const server = createServer((sock) => {
    sock.on('error', () => undefined);
    onConnection(sock);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
  return socketPath;
}

const signInOf = (socketPath: string, pin: string, extra: Record<string, unknown> = {}) => GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign, ...extra });

/* ── N1: a listener or a socket error never kills the loop, and never hangs a promise ───────────────────────────────── */

describe('N1: an error in a listener or on the socket is a GnomonAppError at the end, never a crash', () => {
  it('a listener that throws does not stop the other listeners or the list', async () => {
    // view-reset: the list is reset and the app asks again; the snapshot that answers comes after the listeners are added
    const { socketPath, pin } = await replay('view-reset', 'n1-listener');
    const app = await signInOf(socketPath, pin);
    const sizes: number[] = [];
    app.onChange(() => {
      throw new Error('a listener of the app');
    });
    app.onChange(() => sizes.push(app.sessions().length));
    for (let i = 0; i < 200 && !(app.sessions().length === 1 && app.sessions()[0]!.alias === alias3); i++) await wait(25);
    await wait(10);
    expect(app.sessions().map((x) => x.alias)).toEqual([alias3]);
    expect(sizes[sizes.length - 1]).toBe(1);
    app.close();
  });

  it('a listener that throws is reported to onListenerError, and the others still run', async () => {
    const { socketPath, pin } = await replay('view-reset', 'n1-report');
    const errors: unknown[] = [];
    const app = await signInOf(socketPath, pin, { onListenerError: (e: unknown) => errors.push(e) });
    const sizes: number[] = [];
    app.onChange(() => {
      throw new Error('boom');
    });
    app.onChange(() => sizes.push(app.sessions().length));
    for (let i = 0; i < 200 && !(app.sessions().length === 1 && app.sessions()[0]!.alias === alias3); i++) await wait(25);
    await wait(10);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(sizes[sizes.length - 1]).toBe(1);
    app.close();
  });

  it('a throwing onEnd listener does not stop the other end listeners', async () => {
    const { socketPath, pin } = await replay('stop', 'n1-end');
    const app = await signInOf(socketPath, pin, { onListenerError: () => undefined });
    const ends: GnomonAppEnd[] = [];
    app.onEnd(() => {
      throw new Error('boom');
    });
    app.onEnd((end) => ends.push(end));
    for (let i = 0; i < 200 && ends.length === 0; i++) await wait(20);
    expect(ends).toEqual([{ kind: 'bye', why: 'stopping' }]);
  });

  it('a socket that dies while a show is asked settles the show with a GnomonAppError and reports the end', async () => {
    const { socketPath, pin } = await replay('crash', 'n1-crash');
    const app = await signInOf(socketPath, pin);
    const ends: GnomonAppEnd[] = [];
    app.onEnd((end) => ends.push(end));
    const outcome = await app.show(alias1).then(
      () => 'resolved',
      (e: unknown) => e,
    );
    expect(outcome).toBeInstanceOf(GnomonAppError);
    for (let i = 0; i < 100 && ends.length === 0; i++) await wait(20);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ kind: 'lost' });
    expect(['closed', 'socket-error']).toContain((ends[0] as { reason: string }).reason);
  });

  it('a socket that closes during the handshake is a GnomonAppError with a lost end, not a raw error', async () => {
    const socketPath = await customServer((sock) => sock.destroy());
    const err = await signInOf(socketPath, 'cert:sha256:' + '0'.repeat(64)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GnomonAppError);
    expect((err as GnomonAppError).end).toMatchObject({ kind: 'lost' });
    expect(['closed', 'socket-error']).toContain(((err as GnomonAppError).end as { reason: string }).reason);
  });

  it('a socket that is not there is no-gnomon, and the end says so', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-none-'));
    dirs.push(dir);
    const err = await GnomonApp.pair({ socketPath: path.join(dir, 'missing.sock'), publicKey: V.inputs.appPublicKey, sign: appSign }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('no-gnomon');
    expect((err as GnomonAppError).end).toEqual({ kind: 'lost', reason: 'no-gnomon' });
  });
});

/* ── N2: a closed set of ends, one table that says retry or stop ───────────────────────────────────────────────────── */

describe('N2: the reconnect table covers every end the contract and the client can produce', () => {
  /** The expected answer for each reason, written out here, not read from the code under test. */
  const LADDER = [1000, 2000, 5000, 10000];

  it('byes: stopping and restarting climb the ladder, paused is a minute, revoked and expired stop', () => {
    expect(APP_BYE_WHYS).toEqual(['stopping', 'restarting', 'revoked', 'expired', 'paused']);
    expect(reconnectAfter({ kind: 'bye', why: 'stopping' }, 0)).toBe(LADDER[0]);
    expect(reconnectAfter({ kind: 'bye', why: 'restarting' }, 1)).toBe(LADDER[1]);
    expect(reconnectAfter({ kind: 'bye', why: 'paused' }, 0)).toBe(60_000);
    expect(reconnectAfter({ kind: 'bye', why: 'revoked' }, 0)).toBe('stop');
    expect(reconnectAfter({ kind: 'bye', why: 'expired' }, 0)).toBe('stop');
  });

  it('pair endings and cancellation stop; not-paired stops', () => {
    for (const why of APP_PAIR_ENDED_WHYS) expect(reconnectAfter({ kind: 'pair-ended', why }, 0), why).toBe('stop');
    expect(reconnectAfter({ kind: 'cancelled' }, 0)).toBe('stop');
    expect(reconnectAfter({ kind: 'not-paired' }, 0)).toBe('stop');
  });

  it('a Gnomon error retries only when its next is retry; each reason Gnomon sends to an app has a row', () => {
    const retryReasons = ['busy', 'unavailable', 'in-use', 'rate-limited', 'password-open', 'no-window', 'refused'];
    for (const reason of [...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, 'app-limit']) {
      const next = retryReasons.includes(reason) ? 'retry' : 'none';
      const got = reconnectAfter({ kind: 'error', error: { code: 'BAD_REQUEST', reason, next } as never }, 0);
      expect(got, reason).toBe(next === 'retry' ? LADDER[0] : 'stop');
    }
    expect(reconnectAfter({ kind: 'error', error: { code: 'UNAVAILABLE', reason: 'busy', next: 'retry', retryAfterMs: 700 }, authenticated: true }, 3)).toBe(700);
    expect(reconnectAfter({ kind: 'error', error: { code: 'UNSUPPORTED', reason: 'no-shared-protocol', next: 'update-app' } }, 0)).toBe('stop');
  });

  it('client refusals stop, except an expired certificate, which Gnomon renews', () => {
    for (const reason of CLIENT_REFUSAL_REASONS) {
      const want = reason === 'expired' ? LADDER[0] : 'stop';
      expect(reconnectAfter({ kind: 'refused', reason }, 0), reason).toBe(want);
    }
    for (const reason of ['wrong-pin', 'sign-failed', 'no-certificate', 'bad-certificate']) expect(CLIENT_REFUSAL_REASONS).toContain(reason);
  });

  it('lost connections climb the ladder for every lost reason', () => {
    expect(LOST_REASONS).toEqual(['no-gnomon', 'closed', 'socket-error', 'timeout', 'exhausted']);
    for (const reason of LOST_REASONS) expect(reconnectAfter({ kind: 'lost', reason }, 0), reason).toBe(LADDER[0]);
    expect(reconnectAfter({ kind: 'lost', reason: 'closed' }, 9)).toBe(10_000);
  });

  it('every reason in the table is written in the README, in backticks', () => {
    const sentToApp = [...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, 'app-limit'];
    const reasons = [...APP_BYE_WHYS, ...APP_PAIR_ENDED_WHYS, ...sentToApp, ...CLIENT_REFUSAL_REASONS, ...LOST_REASONS, 'cancelled', 'not-paired'];
    for (const r of reasons) expect(README, r).toContain(`\`${r}\``);
  });
});

/* ── onChange: a listener is told the list on the next tick, and never after the end ──────────────────────────────────── */

describe('onChange: the list that arrived before the listener is told to it on the next tick', () => {
  it('a listener added after the first list is called on the next tick with that list, whatever arrived before it', async () => {
    const { socketPath, pin } = await replay('reconnect', 'onchange-next');
    const app = await signInOf(socketPath, pin);
    const sizes: number[] = [];
    app.onChange(() => sizes.push(app.sessions().length));
    await wait(30);
    expect(sizes).toEqual([2]);
    app.close();
  });

  it('a listener is not called after the end', async () => {
    const { socketPath, pin } = await replay('stop', 'onchange-end');
    const app = await signInOf(socketPath, pin);
    const calls: number[] = [];
    app.onChange(() => calls.push(calls.length));
    await wait(300); // the bye has arrived by now
    const seen = calls.length;
    app.onChange(() => calls.push(99));
    await wait(50);
    expect(calls.length).toBe(seen + 0);
    expect(calls).not.toContain(99);
  });
});

/* ── N3: a listener added after the end is called once with that end ──────────────────────────────────────────────── */

describe('N3: onEnd after the connection has ended still delivers its end, once', () => {
  it('a bye that arrived before the listener was added is delivered to it', async () => {
    const { socketPath, pin } = await replay('stop', 'n3-late');
    const app = await signInOf(socketPath, pin);
    await wait(300);
    const ends: GnomonAppEnd[] = [];
    app.onEnd((end) => ends.push(end));
    await wait(100);
    expect(ends).toEqual([{ kind: 'bye', why: 'stopping' }]);
  });
});

/* ── N4: promises settle, the limits are defaults the app can change, and an AbortSignal cancels ──────────────────── */

describe('N4: every promise settles at the end, and a stuck or cancelled Gnomon does not hang the app', () => {
  it('close() rejects a show that is still waiting', async () => {
    const { socketPath, pin } = await replay('reconnect', 'n4-close');
    const app = await signInOf(socketPath, pin);
    const pending = app.show(alias1);
    app.close();
    const err = await pending.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GnomonAppError);
    expect((err as GnomonAppError).reason).toBe('cancelled');
  });

  it('a silent Gnomon times the sign-in out at the handshake limit', async () => {
    const socketPath = await customServer(() => undefined);
    const err = await signInOf(socketPath, 'cert:sha256:' + '0'.repeat(64), { limits: { handshakeMs: 300 } }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('timeout');
    expect((err as GnomonAppError).end).toEqual({ kind: 'lost', reason: 'timeout' });
  });

  it('a show that Gnomon never answers times out at the show limit, and the connection ends', async () => {
    const { socketPath, pin } = await replay('reconnect', 'n4-show');
    const app = await signInOf(socketPath, pin, { limits: { showMs: 300 } });
    const ends: GnomonAppEnd[] = [];
    app.onEnd((end) => ends.push(end));
    const err = await app.show(alias1).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('timeout');
    await wait(50);
    expect(ends).toEqual([{ kind: 'lost', reason: 'timeout' }]);
  });

  it('an aborted pair is cancelled: before it starts, and while it waits for Gnomon', async () => {
    const { socketPath } = await replay('pairing', 'n4-abort-before');
    const before = new AbortController();
    before.abort();
    const early = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign, signal: before.signal }).catch((e: unknown) => e);
    expect((early as GnomonAppError).reason).toBe('cancelled');

    const silent = await customServer(() => undefined);
    const during = new AbortController();
    const pending = GnomonApp.pair({ socketPath: silent, publicKey: V.inputs.appPublicKey, sign: appSign, signal: during.signal }).catch((e: unknown) => e);
    await wait(100);
    during.abort();
    expect(((await pending) as GnomonAppError).reason).toBe('cancelled');
  });

  it('an aborted show is cancelled for its call only: the link stays open (round 3, P4; see client-phases.test.ts)', async () => {
    const { socketPath, pin } = await replay('reconnect', 'n4-abort-show');
    const app = await signInOf(socketPath, pin);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    const ac = new AbortController();
    const pending = app.show(alias1, { signal: ac.signal }).catch((e: unknown) => e);
    ac.abort();
    expect(((await pending) as GnomonAppError).reason).toBe('cancelled');
    await wait(20);
    expect(ends).toEqual([]);
    app.close();
  });

  it('the default limits are above the kernel\'s own worst case for a show, and above the sign-in maximum', () => {
    // a show waits at most: the held show (APP_SOCKET_LIMITS.heldShowMs, only when the socket is backed up), an open window
    // (SHOW_OPEN_WINDOW_MS), then the raise (SHOW_RAISE_ANSWER_MS). The steps run one after another: their sum is the bound.
    // the kernel's own sums: a show after its launch 10 s; from a cold start the launch waits for the web transport
    // (WEB_READY_TIMEOUT_MS) first, 20 s; with the held show (5 s, only while the socket is backed up) 25 s; with a page already
    // connected or the main window, 4 s.
    const afterLaunch = SHOW_OPEN_WINDOW_MS + SHOW_RAISE_ANSWER_MS;
    const cold = afterLaunch + WEB_READY_TIMEOUT_MS;
    const worst = APP_SOCKET_LIMITS.heldShowMs + cold;
    expect([afterLaunch, cold, worst]).toEqual([10_000, 20_000, 25_000]);
    expect(SHOW_PAGE_ANSWER_MS + SHOW_RAISE_ANSWER_MS).toBe(4_000);
    expect(GNOMON_APP_LIMITS.showMs).toBeGreaterThan(worst);
    expect(GNOMON_APP_LIMITS.handshakeMs).toBeGreaterThan(30_000);
    expect(Object.isFrozen(GNOMON_APP_LIMITS)).toBe(true);
  });
});

/* ── N5: keepSignedIn is shipped, tested, and hands over the app ───────────────────────────────────────────────────── */

describe('N5: keepSignedIn hands over the app and reconnects by the table', () => {
  it('a sign-in refused as not-paired stops at once, and never hands over an app', async () => {
    const { socketPath, pin } = await replay('not-paired-on-sign-in', 'n5-np');
    let handed = 0;
    const end = await keepSignedIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign, onSignedIn: () => void handed++ });
    expect(end).toEqual({ kind: 'not-paired' });
    expect(handed).toBe(0);
  });

  it('hands over the signed-in app, and stops with cancelled when its signal is aborted', async () => {
    const { socketPath, pin } = await replay('show-and-refusals', 'n5-signed');
    const ac = new AbortController();
    const sessions: number[] = [];
    const end = keepSignedIn({
      socketPath,
      appId: V.inputs.appId,
      pin,
      sign: appSign,
      signal: ac.signal,
      onSignedIn: (app) => {
        sessions.push(app.sessions().length);
        setTimeout(() => ac.abort(), 150);
      },
    });
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(sessions).toEqual([1]);
  });

  it('a connection that drops at once is retried on the ladder, each wait reported', async () => {
    const { socketPath, pin } = await replay('crash', 'n5-climb');
    const ac = new AbortController();
    const waits: number[] = [];
    const end = keepSignedIn({
      socketPath,
      appId: V.inputs.appId,
      pin,
      sign: appSign,
      signal: ac.signal,
      stableMs: 60_000,
      onSignedIn: () => undefined,
      onRetry: (ms) => {
        waits.push(ms);
        if (waits.length === 2) ac.abort();
      },
    });
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(waits).toEqual([1000, 2000]);
  }, 30_000);

  it('a connection that stays up for its stable time starts the ladder again', async () => {
    const { socketPath, pin } = await replay('crash', 'n5-stable');
    const ac = new AbortController();
    const waits: number[] = [];
    const end = keepSignedIn({
      socketPath,
      appId: V.inputs.appId,
      pin,
      sign: appSign,
      signal: ac.signal,
      stableMs: 0,
      onSignedIn: () => undefined,
      onRetry: (ms) => {
        waits.push(ms);
        if (waits.length === 2) ac.abort();
      },
    });
    expect(await end).toEqual({ kind: 'cancelled' });
    expect(waits).toEqual([1000, 1000]);
  }, 30_000);
});

/* ── N10 and the minor items: the list, the refusals, the reader and the schemas ───────────────────────────────────── */

describe('the list and the refusals through GnomonApp', () => {
  it('a view.reset empties the list, and a new snapshot fills it again', async () => {
    const { socketPath, pin } = await replay('view-reset', 'n10-reset');
    const app = await signInOf(socketPath, pin);
    // the reset may arrive before or after the listener is added; either way the last word is the new list. The reset's
    // own rule (the list is empty until the snapshot) is proven in client.test.ts, against HeldView.
    const sizes: number[] = [];
    app.onChange(() => sizes.push(app.sessions().length));
    for (let i = 0; i < 200 && !(app.sessions().length === 1 && app.sessions()[0]!.alias === alias3); i++) await wait(20);
    await wait(10);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.every((n) => n === 0 || n === 1 || n === 2)).toBe(true);
    expect(sizes[sizes.length - 1]).toBe(1);
    expect(app.sessions().map((s) => s.alias)).toEqual([alias3]);
    app.close();
  });

  it('a truncated list says so', async () => {
    const { socketPath, pin } = await replay('truncated-list', 'n10-trunc');
    const app = await signInOf(socketPath, pin);
    expect(app.truncated).toBe(true);
    app.close();
  });

  it('identity-changed and development-off, encrypted, in answer to sign-in, are GnomonAppErrors with their next', async () => {
    const a = await replay('identity-changed-on-sign-in', 'n10-ic');
    const ic = await signInOf(a.socketPath, a.pin).catch((e: unknown) => e);
    expect((ic as GnomonAppError).reason).toBe('identity-changed');
    expect((ic as GnomonAppError).end).toMatchObject({ kind: 'error', error: { next: 'pair' } });
    const d = await replay('development-off-on-sign-in', 'n10-dev');
    const dev = await signInOf(d.socketPath, d.pin).catch((e: unknown) => e);
    expect((dev as GnomonAppError).reason).toBe('development-off');
  });

  it('a show with an alias that is not one is refused locally, and the next show still works', async () => {
    const { socketPath, pin } = await replay('show-and-refusals', 'n10-alias');
    const app = await signInOf(socketPath, pin);
    const bad = await app.show('not-an-alias').catch((e: unknown) => e);
    expect((bad as GnomonAppError).reason).toBe('bad-alias');
    expect(await app.show(alias1)).toEqual({ shown: true });
    app.close();
  });

  it('a pairing whose signer returns a promise is sign-failed, not a signature', async () => {
    const { socketPath } = await replay('pairing', 'n10-sign');
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: (async () => new Uint8Array(64)) as never }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('sign-failed');
  });

  it('a line over 4 MiB from Gnomon is refused as too-long', async () => {
    const socketPath = await customServer((sock) => sock.write('x'.repeat(4 * 1024 * 1024 + 16) + '\n'));
    const err = await signInOf(socketPath, 'cert:sha256:' + '0'.repeat(64)).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('too-long');
    expect((err as GnomonAppError).end).toEqual({ kind: 'refused', reason: 'too-long' });
  });
});

describe('the schemas keep their base64 patterns, and the readers stay as they were', () => {
  it('a commit is 44 characters of base64 with one pad (32 bytes), and the pattern says so', () => {
    const commit = (APP_SCHEMAS.hello as { properties: { commit: { pattern?: string } } }).properties.commit;
    expect(typeof commit.pattern).toBe('string');
    const re = new RegExp(commit.pattern!);
    expect(re.test(Buffer.alloc(32, 1).toString('base64'))).toBe(true);
    expect(re.test(Buffer.alloc(31, 1).toString('base64'))).toBe(false);
  });

  it('an ephemeral key is 65 bytes, and the shipped schema file carries the pattern too', () => {
    const key = (APP_SCHEMAS.pairStep as { properties: { publicKey: { pattern?: string } } }).properties.publicKey;
    expect(new RegExp(key.pattern!).test(Buffer.alloc(65, 4).toString('base64'))).toBe(true);
    expect(new RegExp(key.pattern!).test(Buffer.alloc(64, 4).toString('base64'))).toBe(false);
    const onDisk = readFileSync(path.join(PKG, 'schemas', 'hello.schema.json'), 'utf8');
    expect(onDisk).toContain('"pattern"');
  });

  it('a HeldView keeps the truncated flag', () => {
    const held = new HeldView();
    held.askedView();
    held.snapshot({ rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: true, sessions: [] });
    expect(held.truncated).toBe(true);
  });

  it('readGnomonLine still refuses an encrypted line with no channel', () => {
    expect(() => readGnomonLine('AAAA')).toThrow();
  });
});
