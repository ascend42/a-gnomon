/**
 * Round 3 of the client: a relay that passes the genuine handshake and then writes plain lines (P1); a malformed payload
 * (P2); the limits and their odd values (P3); aborts that reject only their call (P4); async listeners (P6); removing a
 * listener; and the gap between the first list and a listener, tested for real.
 *
 * The server is scripted. It plays hello and step 3 with the kernel's own AppServer (the same channel code), and then runs the
 * script. The script waits for the client's requests (a view, a show) and answers with their ids, as Gnomon does.
 */
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appCertPin } from '@a-company/gnomon-contracts';
import {
  AppServer,
  GNOMON_APP_LIMITS,
  encodeError,
  reconnectAfter,
  GnomonApp,
  GnomonAppError,
  encodeNotification,
  encodeResult,
  keepSignedIn,
  parseRequest,
  reconnectAfter,
  type AppChannel,
  type AppServerIdentity,
} from '../src/index.ts';
import { throwawayIdentity } from '../src/replay.ts';

interface Vectors {
  inputs: { appId: string; appPublicKey: string; appPrivateKey: string };
}
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = JSON.parse(readFileSync(path.join(PKG, 'vectors', 'app-channel-v1.json'), 'utf8')) as Vectors;
// the script's identity is seeded, so its pin is known: the client must see it, or it refuses before any line matters
const SCRIPT_SEED = 'phase-script';
const PIN = appCertPin(Buffer.from((throwawayIdentity(Date.now(), SCRIPT_SEED).server as { certKey: string }).certKey, 'base64'));

function appSign(message: Uint8Array): Uint8Array {
  const scalar = Buffer.from(V.inputs.appPrivateKey, 'hex');
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  return nodeSign('sha256', message, key);
}

const servers: Server[] = [];
const dirs: string[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A session of the list. Aliases are `s_` and 26 characters; n is the last of them. */
const session = (n: number) => ({ alias: `s_${'0'.repeat(25)}${n}`, project: { alias: 'p_00000000000000000000000001' }, agent: 'claude', state: 'idle', changedAt: '2026-12-25T10:00:00.000Z' });
const alias1 = session(1).alias;
const alias2 = session(2).alias;

/** What a script can do after check B: wait for the client's next request, and write lines (one or several in one write). */
interface Io {
  readonly mode: 'auth' | 'pair';
  /** the id of step 3's request */
  readonly stepId: number | string;
  /** the client's next encrypted request (a view, a show): its id and method */
  nextRequest(): Promise<{ id: number | string; method: string; params: Record<string, unknown> }>;
  plain(line: string): void;
  /** encrypted answers, written in order, as one write */
  sealedTogether(texts: string[]): void;
  sealed(text: string): void;
  readonly channel: AppChannel;
}

/**
 * A Gnomon that plays hello and step 3 for real (the kernel's AppServer), then runs `script`. Each connection gets its own
 * AppServer, so a script can be run over and over.
 */
async function scriptedGnomon(script: (io: Io) => Promise<void> | void): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-phase-'));
  dirs.push(dir);
  const socketPath = path.join(dir, 'app.sock');
  const identity: AppServerIdentity = throwawayIdentity(Date.now(), SCRIPT_SEED);
  const server = createServer((sock) => {
    sock.on('error', () => undefined);
    const lines = readline.createInterface({ input: sock })[Symbol.asyncIterator]();
    void (async () => {
      const hello = parseRequest(String((await lines.next()).value));
      const gnomon = new AppServer({ identity });
      const answer = gnomon.answer(hello.params);
      sock.write(`${encodeResult(hello.id, 'hello', { ...answer } as unknown as Record<string, unknown>)}\n`);
      const step = parseRequest(String((await lines.next()).value));
      const accepted = gnomon.accept(step.params as never, (id) => (id === V.inputs.appId ? V.inputs.appPublicKey : undefined));
      accepted.channel.confirmCheckB();
      const io: Io = {
        mode: hello.params.mode as 'auth' | 'pair',
        stepId: step.id,
        nextRequest: async () => {
          const r = parseRequest(accepted.channel.open(String((await lines.next()).value)));
          return { id: r.id, method: r.method, params: r.params };
        },
        plain: (line) => sock.write(`${line}\n`),
        sealedTogether: (texts) => sock.write(texts.map((t) => accepted.channel.seal(t)).join('')),
        sealed: (text) => sock.write(accepted.channel.seal(text)),
        channel: accepted.channel,
      };
      await script(io);
    })().catch(() => sock.destroy());
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
  return socketPath;
}

const grantText = (id: number | string) => encodeResult(id, 'auth', { appId: V.inputs.appId, scopes: ['show', 'view'], names: ['branch', 'project', 'title'], limits: { batchMs: 250, showPerMinute: 6, maxSessions: 256 }, gnomonVersion: '8.3.0' });
const snapshotText = (id: number | string, sessions: unknown[] = [session(1)], rev = 1) => encodeResult(id, 'view', { rev, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions });
const changeText = (base: number, rev: number, set: unknown[] = [], gone: string[] = []) => encodeNotification('view.changed', { base, rev, truncated: false, set, gone });
const signIn = (socketPath: string, extra: Record<string, unknown> = {}) => GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin: PIN, sign: appSign, ...extra });

/** A signed-in Gnomon: the grant, then the first list, once the client has asked for it. */
const signedIn = (rest?: (io: Io) => Promise<void> | void) =>
  scriptedGnomon(async (io) => {
    if (io.mode !== 'auth') return;
    io.sealed(grantText(io.stepId));
    const v = await io.nextRequest();
    io.sealed(snapshotText(v.id));
    await rest?.(io);
  });

/* ── P1: a relay that passes the handshake and then writes plain lines ────────────────────────────────────────────── */

describe('P1: after step 3, a plain line is never Gnomon\'s answer', () => {
  /** Each plain form a relay could write after the handshake. */
  const injections: Array<[string, (stepId: number | string) => string]> = [
    ['a plain paired', () => encodeNotification('paired', { appId: V.inputs.appId })],
    ['a plain waiting result', (id) => encodeResult(id, 'pair', { state: 'waiting' })],
    ['a plain grant', (id) => grantText(id)],
    ['a plain first list', () => snapshotText(3)],
    ['a plain view.changed', () => changeText(1, 2, [session(2)])],
    ['a plain bye', () => encodeNotification('bye', { why: 'revoked' })],
    ['a plain not-paired', () => encodeNotification('not-paired', {})],
    ['a plain show answer', () => encodeResult(4, 'show', { shown: true })],
  ];

  it.each(injections)('signing in: %s after the handshake ends the connection as refused bad-frame, and no grant is returned', async (name, make) => {
    const socketPath = await scriptedGnomon((io) => {
      if (io.mode === 'auth') io.plain(make(io.stepId));
    });
    const got = await signIn(socketPath).then(
      (app) => ({ signedIn: app }),
      (e: unknown) => ({ error: e as GnomonAppError }),
    );
    expect('signedIn' in got, name).toBe(false);
    expect((got as { error: GnomonAppError }).error, name).toBeInstanceOf(GnomonAppError);
    expect((got as { error: GnomonAppError }).error.end, name).toEqual({ kind: 'refused', reason: 'bad-frame' });
  });

  it('pairing: a plain waiting in answer to step 3 is refused, and no code is shown', async () => {
    const socketPath = await scriptedGnomon((io) => {
      io.plain(encodeResult(io.stepId, 'pair', { state: 'waiting' }));
    });
    const codes: string[] = [];
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign, onCode: (c) => codes.push(c) }).catch((e: unknown) => e);
    expect((err as GnomonAppError).end).toEqual({ kind: 'refused', reason: 'bad-frame' });
    expect(codes).toEqual([]);
  });

  it('pairing: a plain paired after a real waiting is refused, and pair returns nothing to store', async () => {
    const socketPath = await scriptedGnomon((io) => {
      io.sealed(encodeResult(io.stepId, 'pair', { state: 'waiting' }));
      io.plain(encodeNotification('paired', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ' }));
    });
    let returned: unknown = 'not returned';
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign })
      .then((v) => {
        returned = v;
        return undefined;
      })
      .catch((e: unknown) => e);
    expect(returned).toBe('not returned');
    expect((err as GnomonAppError).end).toEqual({ kind: 'refused', reason: 'bad-frame' });
  });

  it('after a real first list, a plain view.changed is refused: the list does not move', async () => {
    const socketPath = await signedIn((io) => {
      io.plain(changeText(1, 2, [session(2)]));
    });
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    await wait(150);
    expect(app.sessions().map((s) => s.alias)).toEqual([alias1]);
    expect(ends).toEqual([{ kind: 'refused', reason: 'bad-frame' }]);
  });
});

/* ── P2: a malformed payload is a refusal, not a crash ───────────────────────────────────────────────────────────── */

describe('P2: a malformed payload ends the connection as refused, and nothing is thrown out of the reader', () => {
  it('a snapshot without sessions is refused as bad-result', async () => {
    const socketPath = await scriptedGnomon(async (io) => {
      if (io.mode !== 'auth') return;
      io.sealed(grantText(io.stepId));
      const v = await io.nextRequest();
      // written as raw JSON: the encoders refuse a payload that is not the contract's, which is the point of this test
      io.sealed(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: v.id, result: { rev: 1 } }));
    });
    const err = await signIn(socketPath).catch((e: unknown) => e);
    expect((err as GnomonAppError).end).toEqual({ kind: 'refused', reason: 'bad-result' });
  });

  it('a change whose gone is not an array is refused as bad-notification, after a good list', async () => {
    const socketPath = await signedIn((io) => {
      io.sealed(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', method: 'view.changed', params: { base: 1, rev: 2, truncated: false, set: [], gone: 'nope' } }));
    });
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    await wait(150);
    expect(ends).toEqual([{ kind: 'refused', reason: 'bad-notification' }]);
  });
});

/* ── P3: odd limits are refused or ignored, never turned into a 1 ms timer ───────────────────────────────────────── */

describe('P3: the limits', () => {
  it('NaN, zero and negative limits are refused locally (bad-limit), with no connection and no end', async () => {
    const socketPath = await scriptedGnomon(() => undefined);
    for (const bad of [Number.NaN, 0, -5]) {
      const err = await signIn(socketPath, { limits: { handshakeMs: bad } }).catch((e: unknown) => e);
      expect((err as GnomonAppError).reason, String(bad)).toBe('bad-limit');
      expect((err as GnomonAppError).end, String(bad)).toBeUndefined();
    }
  });

  it('an undefined limit keeps the default: the handshake is not cut short', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath, { limits: { handshakeMs: undefined } });
    expect(app.sessions()).toHaveLength(1);
    app.close();
  });

  it('an Infinity show limit is no limit: a show Gnomon has not answered keeps waiting past the default-free check', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath, { limits: { showMs: Number.POSITIVE_INFINITY } });
    const pending = app.show(alias1).then(
      () => 'answered',
      (e: unknown) => (e as GnomonAppError).reason,
    );
    await wait(150);
    expect(app.sessions()).toHaveLength(1);
    app.close();
    expect(await pending).toBe('cancelled');
  });

  it('reconnectAfter clamps a retryAfterMs that is too small or too large, and ignores one that is not a number', () => {
    const err = (retryAfterMs: number | undefined) => reconnectAfter({ kind: 'error', error: { code: 'UNAVAILABLE', reason: 'busy', next: 'retry', ...(retryAfterMs === undefined ? {} : { retryAfterMs }) }, authenticated: true }, 3);
    expect(err(1)).toBe(500);
    expect(err(1e12)).toBe(60_000);
    expect(err(Number.NaN)).toBe(10_000);
    expect(err(700)).toBe(700);
  });

  it('keepSignedIn refuses a NaN stableMs', async () => {
    const err = await keepSignedIn({ socketPath: '/nonexistent/app.sock', appId: V.inputs.appId, pin: PIN, sign: appSign, stableMs: Number.NaN, onSignedIn: () => undefined }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('bad-limit');
  });

  it('a socket path that cannot be a socket path is refused locally, and is not retried', async () => {
    const err = await signIn('x'.repeat(200)).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('bad-socket-path');
    expect((err as GnomonAppError).end).toBeUndefined();
  });
});

/* ── P4: an aborted show rejects only its call ───────────────────────────────────────────────────────────────────── */

describe('P4: a show is aborted, not the link', () => {
  it('a show whose signal is already aborted is rejected locally, and nothing is sent', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath);
    const ac = new AbortController();
    ac.abort();
    const err = await app.show(alias1, { signal: ac.signal }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('cancelled');
    expect((err as GnomonAppError).end).toBeUndefined();
    app.close();
  });

  it('aborting a show rejects that call only: the link stays open, and a show asked meanwhile is in-use', async () => {
    // a Gnomon that never answers a show: the show stays with Gnomon, and the link stays up
    const socketPath = await signedIn();
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    const ac = new AbortController();
    const first = app.show(alias1, { signal: ac.signal }).then(
      () => 'answered',
      (e: unknown) => (e as GnomonAppError).reason,
    );
    await wait(50);
    ac.abort();
    expect(await first).toBe('cancelled');
    expect(ends).toEqual([]);
    expect(await app.show(alias2)).toEqual({ error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
    app.close();
  });
});

/* ── P6: a listener that rejects is reported, not left as an unhandled rejection ───────────────────────────────────── */

describe('P6: async listeners', () => {
  it('an onChange listener that rejects goes to onListenerError; the others still run', async () => {
    const socketPath = await signedIn();
    const errors: unknown[] = [];
    const app = await signIn(socketPath, { onListenerError: (e: unknown) => errors.push(e) });
    const calls: number[] = [];
    app.onChange(async () => {
      throw new Error('an async failure');
    });
    app.onChange(() => calls.push(app.sessions().length));
    await wait(50);
    expect(calls).toEqual([1]);
    expect(errors).toHaveLength(1);
    app.close();
  });

  it('an onListenerError that itself throws does not stop the others or escape', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath, {
      onListenerError: () => {
        throw new Error('the report itself failed');
      },
    });
    const ends: unknown[] = [];
    app.onChange(() => {
      throw new Error('boom');
    });
    app.onEnd((e) => ends.push(e));
    app.close();
    expect(ends).toEqual([{ kind: 'cancelled' }]);
  });

  it('keepSignedIn: an async onSignedIn whose show is waiting when the connection drops is reported, and the loop goes on', async () => {
    const socketPath = await scriptedGnomon(async (io) => {
      if (io.mode !== 'auth') return;
      io.sealed(grantText(io.stepId));
      const v = await io.nextRequest();
      io.sealed(snapshotText(v.id));
      // the show the app asks next is not answered: the link goes away while it waits
      await io.nextRequest();
      io.sealed(encodeNotification('bye', { why: 'stopping' }));
    });
    const errors: unknown[] = [];
    const ac = new AbortController();
    const waits: number[] = [];
    const end = keepSignedIn({
      socketPath,
      appId: V.inputs.appId,
      pin: PIN,
      sign: appSign,
      signal: ac.signal,
      onListenerError: (e) => errors.push(e),
      onSignedIn: async (app) => {
        await app.show(alias1);
      },
      onRetry: (ms) => {
        waits.push(ms);
        ac.abort();
      },
    });
    const got = await end;
    expect(got, JSON.stringify(got)).toEqual({ kind: 'cancelled' });
    expect(waits).toEqual([1000]);
    expect(errors).toHaveLength(1);
    expect((errors[0] as GnomonAppError).reason).toBe('stopping');
  });
});

/* ── removing a listener, and the gap between the first list and a listener ──────────────────────────────────────── */

describe('onChange and onEnd return the function that removes the listener', () => {
  it('a removed onChange listener is not called again', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath);
    const calls: number[] = [];
    const remove = app.onChange(() => calls.push(calls.length));
    await wait(20);
    remove();
    const before = calls.length;
    app.onChange(() => undefined);
    await wait(20);
    expect(calls.length).toBe(before);
    app.close();
  });

  it('a removed onEnd listener is not called', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    const remove = app.onEnd((e) => ends.push(e));
    remove();
    app.close();
    await wait(10);
    expect(ends).toEqual([]);
  });
});

describe('onChange: no change is lost between the first list and the listener', () => {
  it('a change that arrived before the listener was added is in the list the listener is told on the next tick', async () => {
    // the change goes out right after the first list; the app adds its listener only later
    const socketPath = await signedIn((io) => {
      io.sealed(changeText(1, 2, [session(2)]));
    });
    const app = await signIn(socketPath);
    await wait(200);
    const seen: number[] = [];
    app.onChange(() => seen.push(app.sessions().length));
    await wait(20);
    expect(seen[seen.length - 1]).toBe(2);
    expect(app.sessions().map((s) => s.alias).sort()).toEqual([alias1, alias2].sort());
    app.close();
  });

  it('a snapshot and a change in one write: both are applied before the listener is told, and the listener sees the result', async () => {
    const socketPath = await scriptedGnomon(async (io) => {
      if (io.mode !== 'auth') return;
      io.sealed(grantText(io.stepId));
      const v = await io.nextRequest();
      io.sealedTogether([snapshotText(v.id), changeText(1, 2, [session(2)])]);
    });
    const app = await signIn(socketPath);
    const seen: number[] = [];
    app.onChange(() => seen.push(app.sessions().length));
    await wait(30);
    expect(app.sessions()).toHaveLength(2);
    expect(seen[seen.length - 1]).toBe(2);
    app.close();
  });
});


/* ── round 4: the show abort after its late answer and after its limit, both kinds of not-paired, the S1-S4 fixes ───── */

describe('round 4: a show abort, then its late answer or its limit', () => {
  it('the late answer to an aborted show is dropped; the slot is free after it, and a show asked meanwhile is in-use', async () => {
    const socketPath = await scriptedGnomon(async (io) => {
      if (io.mode !== 'auth') return;
      io.sealed(grantText(io.stepId));
      const v = await io.nextRequest();
      io.sealed(snapshotText(v.id));
      const first = await io.nextRequest();
      await wait(200);
      io.sealed(encodeResult(first.id, 'show', { shown: true })); // the late answer, after the caller aborted
      const second = await io.nextRequest();
      io.sealed(encodeResult(second.id, 'show', { shown: true }));
    });
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    const ac = new AbortController();
    const first = app.show(alias1, { signal: ac.signal }).then(
      () => 'answered',
      (e: unknown) => (e as GnomonAppError).reason,
    );
    await wait(50);
    ac.abort();
    expect(await first).toBe('cancelled');
    expect(await app.show(alias2)).toEqual({ error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
    await wait(300); // the late answer has come and gone
    expect(await app.show(alias2)).toEqual({ shown: true });
    expect(ends).toEqual([]);
    app.close();
  });

  it('the limit after an abort ends the connection as a timeout, and nothing waits for the answer', async () => {
    const socketPath = await signedIn(); // answers the first show never: only the limit can end the link
    const app = await signIn(socketPath, { limits: { showMs: 200 } });
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    const ac = new AbortController();
    const first = app.show(alias1, { signal: ac.signal }).then(
      () => 'answered',
      (e: unknown) => (e as GnomonAppError).reason,
    );
    await wait(50);
    ac.abort();
    expect(await first).toBe('cancelled');
    await wait(400);
    expect(ends).toEqual([{ kind: 'lost', reason: 'timeout' }]);
  });

  it('Infinity as the show limit: the slot stays taken for as long as the connection lives', async () => {
    const socketPath = await signedIn();
    const app = await signIn(socketPath, { limits: { showMs: Number.POSITIVE_INFINITY } });
    const ac = new AbortController();
    const first = app.show(alias1, { signal: ac.signal }).catch((e: unknown) => (e as GnomonAppError).reason);
    await wait(30);
    ac.abort();
    expect(await first).toBe('cancelled');
    await wait(150);
    expect(await app.show(alias2)).toEqual({ error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
    app.close();
  });
});

describe('round 4: both kinds of not-paired, and what the app keeps', () => {
  it('a plain not-paired (an id Gnomon has never seen) ends the sign-in as an unauthenticated error, and the app stops', async () => {
    const socketPath = await scriptedGnomon((io) => {
      if (io.mode === 'auth') io.plain(encodeError(io.stepId, { code: 'AUTH', reason: 'not-paired', next: 'pair' }));
    });
    const err = (await signIn(socketPath).catch((e: unknown) => e)) as GnomonAppError;
    expect(err.end).toMatchObject({ kind: 'error', authenticated: false, error: { reason: 'not-paired' } });
    expect(reconnectAfter(err.end!, 0)).toBe('stop');
  });

  it('an encrypted not-paired (the grant is gone, the key is known) ends the sign-in as not-paired, and the app stops', async () => {
    const socketPath = await scriptedGnomon((io) => {
      if (io.mode === 'auth') io.sealed(encodeNotification('not-paired', {}));
    });
    const err = (await signIn(socketPath).catch((e: unknown) => e)) as GnomonAppError;
    expect(err.end).toEqual({ kind: 'not-paired' });
    expect(reconnectAfter(err.end!, 0)).toBe('stop');
  });
});

describe('round 4: the S1 to S4 fixes', () => {
  it('S1: a plain error\'s retryAfterMs is not used; an authenticated one is capped at a minute', () => {
    const plain = { kind: 'error' as const, error: { code: 'UNAVAILABLE' as const, reason: 'busy', next: 'retry' as const, retryAfterMs: 2 ** 31 - 1 }, authenticated: false };
    expect(reconnectAfter(plain, 0)).toBe(1000);
    const authed = { ...plain, authenticated: true };
    expect(reconnectAfter(authed, 0)).toBe(60_000);
  });

  it('S3: the pairing limit is 61 minutes, above the 60-minute pairing window', () => {
    expect(GNOMON_APP_LIMITS.pairingMs).toBe(3_660_000);
  });

  it('S4: an async onCode that rejects is reported to onListenerError, and the pairing still completes', async () => {
    const socketPath = await scriptedGnomon((io) => {
      io.sealed(encodeResult(io.stepId, 'pair', { state: 'waiting' }));
      io.sealed(encodeNotification('paired', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ' }));
    });
    const errors: unknown[] = [];
    const paired = await GnomonApp.pair({
      socketPath,
      publicKey: V.inputs.appPublicKey,
      sign: appSign,
      onListenerError: (e) => errors.push(e),
      onCode: async () => {
        throw new Error('the app\'s own code view failed');
      },
    });
    expect(paired.appId).toBe('app:01HZZZZZZZZZZZZZZZZZZZZZZZ');
    await wait(10);
    expect(errors).toHaveLength(1);
  });

  it('a malformed grant (an encrypted authed without its scopes) is refused as bad-result', async () => {
    const socketPath = await scriptedGnomon((io) => {
      if (io.mode !== 'auth') return;
      io.sealed(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: io.stepId, result: { appId: V.inputs.appId } }));
    });
    const err = (await signIn(socketPath).catch((e: unknown) => e)) as GnomonAppError;
    expect(err.end).toEqual({ kind: 'refused', reason: 'bad-result' });
  });

  it('a malformed paired (an encrypted paired with no app id) is refused, and pair returns nothing', async () => {
    const socketPath = await scriptedGnomon((io) => {
      io.sealed(encodeResult(io.stepId, 'pair', { state: 'waiting' }));
      io.sealed(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', method: 'paired', params: { appId: 'not-an-id' } }));
    });
    let got: unknown = 'none';
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign }).then(
      (v) => {
        got = v;
        return undefined;
      },
      (e: unknown) => e,
    );
    expect(got).toBe('none');
    expect((err as GnomonAppError).end).toEqual({ kind: 'refused', reason: 'bad-notification' });
  });
});

describe('round 4: the lines a relay can still add after a real sign-in', () => {
  it.each([
    ['a plain bye', () => encodeNotification('bye', { why: 'revoked' })],
    ['a plain show answer', (id: number | string) => encodeResult(id, 'show', { shown: true })],
  ])('%s after a real first list ends the connection as refused bad-frame', async (_name, make) => {
    // the answer to a show is sent after the app asks for one; a bye needs no request
    const socketPath = await signedIn(async (io) => {
      if (_name === 'a plain bye') io.plain(make(0));
      else io.plain(make((await io.nextRequest()).id));
    });
    const app = await signIn(socketPath);
    const ends: unknown[] = [];
    app.onEnd((e) => ends.push(e));
    if (_name !== 'a plain bye') void app.show(alias1).catch(() => undefined);
    await wait(150);
    expect(ends).toEqual([{ kind: 'refused', reason: 'bad-frame' }]);
  });
});

describe('round 4: a listener that closes the connection stops the rest', () => {
  it('after a listener ends the connection, no later onChange listener is called', async () => {
    const socketPath = await signedIn((io) => {
      io.sealed(changeText(1, 2, [session(2)]));
    });
    const app = await signIn(socketPath);
    const later: number[] = [];
    app.onChange(() => app.close());
    app.onChange(() => later.push(later.length));
    await wait(100);
    expect(later).toEqual([]);
  });
});
