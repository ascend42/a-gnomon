// @gnomon-platform: darwin, linux
/**
 * @symbol #app-socket
 *
 * #app-socket, the limit and re-check findings on real Unix sockets, driven by the real AppClient: a show re-checks the
 * grant without a refresh; a show's app.shown row is recorded once whatever the connection does; refused programs cannot
 * hold the handshake pool; the check child is verified before check A; the running-check, hello-rate, showRate, identity and
 * refused caps; a pair card that the window reports connected waits for notifyPaired; stop, the listener's error handling,
 * and the show refusals (password prompt, appShow off, no show scope).
 */
import * as net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../src/kernel/apps/channel.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import { HUMAN, PEER, closeHarness, foldGrant, listen, makeAppKey, makeHarness, setAll, until, viewRow, Wire, type AppKey, type Harness } from './app-socket-fixtures.js';

interface Run {
  readonly wire: Wire;
  readonly client: AppClient;
  readonly mode: 'auth' | 'pair';
  step?: ReturnType<AppClient['respond']>;
}

async function connectAuth(h: Harness, appId: string, key: AppKey): Promise<Run> {
  const wire = new Wire(h.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: h.kernel.pin });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  return { wire, client, mode: 'auth' };
}

async function read(run: Run, ms = 3_000): Promise<AppFromGnomon | null> {
  const line = await run.wire.next(ms);
  if (line === null) return null;
  if (line.startsWith('{')) return parseFromGnomon(line);
  return parseFromGnomon(run.client.channel!.open(line));
}

async function stepTwoAndThree(run: Run, id = 2): Promise<AppFromGnomon | null> {
  const r = await read(run);
  if (r === null || r.kind !== 'result') return r;
  run.step = run.client.respond(r.result);
  run.wire.write(encodeRequest(id, run.mode, { ...run.step } as Record<string, unknown>));
  return r;
}

function sealed(run: Run, id: number, method: 'view' | 'show', params: Record<string, unknown> = {}): void {
  run.wire.write(run.client.channel!.seal(encodeRequest(id, method, params)));
}

function notification(r: AppFromGnomon | null): { method: string; params: Record<string, unknown> } {
  if (r === null || r.kind !== 'notification') throw new Error(`expected a notification, got ${JSON.stringify(r)}`);
  return { method: r.method, params: r.params };
}

function errorOf(r: AppFromGnomon | null): { code: string; reason: string; next: string; retryAfterMs?: number } {
  if (r === null || r.kind !== 'error') throw new Error(`expected an error, got ${JSON.stringify(r)}`);
  return { code: r.error.code, reason: r.error.reason, next: r.error.next, ...(r.error.retryAfterMs !== undefined ? { retryAfterMs: r.error.retryAfterMs } : {}) };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('M1: a show re-checks the grant, connect and development settings without a refresh', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('M1: connect turned off, then a show with no refresh, ends the connection with bye paused and shows nothing', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    setAll(h, { connect: 'off' });
    sealed(run, 3, 'show', { alias: 's_' + 'a'.repeat(26) });
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'paused' } });
    expect(h.shows).toHaveLength(0);
  });

  it('M1: development build with devBuilds turned off, then a show with no refresh, is development-off and shows nothing', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    setAll(h, { devBuilds: 'on' });
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'], profile: 'development' });
    h.autoA = { ok: true, peer: { ...PEER, profile: 'development' } };
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    setAll(h, { devBuilds: 'off' });
    sealed(run, 3, 'show', { alias: 's_' + 'a'.repeat(26) });
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'development-off', next: 'none' });
    expect(h.shows).toHaveLength(0);
  });

  it('a show with a password prompt open is refused password-open and shows nothing', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    const snap = (await read(run)) as { result: { sessions: Array<{ alias: string }> } };
    h.passwordOpen = true;
    sealed(run, 4, 'show', { alias: snap.result.sessions[0]!.alias });
    expect(errorOf(await read(run))).toEqual({ code: 'UNAVAILABLE', reason: 'password-open', next: 'retry' });
    expect(h.shows).toHaveLength(0);
  });

  it('a show with appShow turned off is refused not-allowed and shows nothing', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1)];
    setAll(h, { appShow: 'off' });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    const snap = (await read(run)) as { result: { sessions: Array<{ alias: string }> } };
    sealed(run, 4, 'show', { alias: snap.result.sessions[0]!.alias });
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'not-allowed', next: 'none' });
    expect(h.shows).toHaveLength(0);
  });

  it('a show from a grant without the show scope is refused not-allowed and shows nothing', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['view'] });
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    const snap = (await read(run)) as { result: { sessions: Array<{ alias: string }> } };
    sealed(run, 4, 'show', { alias: snap.result.sessions[0]!.alias });
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'not-allowed', next: 'none' });
    expect(h.shows).toHaveLength(0);
  });
});

describe('M2: app.shown is recorded once when the show completes, whatever the connection did meanwhile', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  async function openShowing(): Promise<{ run: Run; appId: string; alias: string; release: () => void }> {
    h!.viewRows = [viewRow(1)];
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h!, appId, key.pk, { scopes: ['show', 'view'] });
    let release!: () => void;
    h!.showGate = new Promise<void>((r) => {
      release = r;
    });
    const run = await connectAuth(h!, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    const snap = (await read(run)) as { result: { sessions: Array<{ alias: string }> } };
    sealed(run, 4, 'show', { alias: snap.result.sessions[0]!.alias });
    await until(() => h!.shows.length === 1);
    return { run, appId, alias: snap.result.sessions[0]!.alias, release };
  }

  it('M2: the person disconnects during a show: app.shown is still recorded, exactly once', async () => {
    h = await makeHarness();
    await listen(h);
    const { run, appId, release } = await openShowing();
    run.wire.end();
    await sleep(50);
    release();
    await until(() => h!.events.some((e) => e.kind === 'app.shown'));
    await sleep(100);
    expect(h.events.filter((e) => e.kind === 'app.shown')).toEqual([{ kind: 'app.shown', payload: { appId, hsid: h.viewRows[0]!.hsid } }]);
  });

  it('M2: a revoke lands during a show: app.shown is still recorded once, and the connection gets bye revoked and no show answer', async () => {
    h = await makeHarness();
    await listen(h);
    const { run, appId, release } = await openShowing();
    await h.grants.revoke(appId, { reason: 'human', by: HUMAN });
    release();
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'revoked' } });
    expect(await run.wire.next()).toBeNull();
    await sleep(50);
    expect(h.events.filter((e) => e.kind === 'app.shown')).toHaveLength(1);
  });
});

describe('M3: refused programs cannot hold the handshake pool', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('M3: 16 refused auth hellos hold at most two slots, and a real app then gets in', async () => {
    h = await makeHarness({ limits: { hellosPerSecond: 100 } });
    await listen(h);
    h.autoA = { ok: false, kind: 'refused', why: 'ad-hoc', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const refused: Run[] = [];
    for (let i = 0; i < 16; i++) refused.push(await connectAuth(h, mintId('app'), makeAppKey()));
    await until(() => h!.checks.length === 16);
    await sleep(100);
    expect(h.sock!.connections().handshaking).toBeLessThanOrEqual(2);
    h.autoA = { ok: true, peer: PEER };
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const real = await connectAuth(h, appId, key);
    await stepTwoAndThree(real);
    expect(await read(real)).toMatchObject({ kind: 'result', id: 2, result: { appId } });
    real.wire.end();
    for (const r of refused) r.wire.end();
  });

  it('M3: a refused auth connection that sends no step 3 is closed within one second', async () => {
    h = await makeHarness();
    await listen(h);
    h.autoA = { ok: false, kind: 'refused', why: 'ad-hoc', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    expect(await read(run)).toMatchObject({ kind: 'result', id: 1 });
    const t0 = Date.now();
    expect(await run.wire.next(3_000)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it('M3: at most connsPerApp handshakes per team and identifier after check A passes; the next gets busy', async () => {
    h = await makeHarness({ connsPerApp: 1 });
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoB = 'hold';
    const first = await connectAuth(h, appId, key);
    await stepTwoAndThree(first);
    const second = await connectAuth(h, appId, key);
    expect(errorOf(await read(second))).toEqual({ code: 'UNAVAILABLE', reason: 'busy', next: 'retry' });
    expect(await second.wire.next()).toBeNull();
    first.wire.end();
  });
});

describe('M4: the check child is verified before check A is asked', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('M4: check A is never asked while the child is still being verified', async () => {
    h = await makeHarness();
    await listen(h);
    let release!: () => void;
    h.startGate = new Promise<void>((r) => {
      release = r;
    });
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const run = await connectAuth(h, appId, key);
    expect(await run.wire.quiet(150)).toBe(true);
    expect(h.checks).toHaveLength(0);
    release();
    expect(await stepTwoAndThree(run)).toMatchObject({ kind: 'result' });
    expect(h.checks[0]!.calledA).toBe(1);
  });

  it('M4: a child that fails verification answers UNAVAILABLE and check A is never asked', async () => {
    h = await makeHarness();
    await listen(h);
    h.startFails = true;
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    expect(errorOf(await read(run))).toEqual({ code: 'UNAVAILABLE', reason: 'unavailable', next: 'retry' });
    expect(h.checks).toHaveLength(0);
  });

  it('M4: a close during verification aborts the start; the child is never kept', async () => {
    h = await makeHarness();
    await listen(h);
    let release!: () => void;
    h.startGate = new Promise<void>((r) => {
      release = r;
    });
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    await until(() => h!.signals.length === 1);
    run.wire.end();
    await sleep(30);
    expect(h.signals[0]!.aborted).toBe(true);
    release();
    await sleep(50);
    expect(h.checks).toHaveLength(0);
  });
});

describe('M5: the running-check cap and the hello rate are answered busy before any spawn', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('M5: a hello while the running-check cap is full is answered UNAVAILABLE busy, and nothing is spawned', async () => {
    h = await makeHarness({ limits: { runningChecks: 1 } });
    await listen(h);
    let release!: () => void;
    h.startGate = new Promise<void>((r) => {
      release = r;
    });
    const first = await connectAuth(h, mintId('app'), makeAppKey());
    await until(() => h!.starts.length === 1);
    const second = await connectAuth(h, mintId('app'), makeAppKey());
    expect(errorOf(await read(second))).toEqual({ code: 'UNAVAILABLE', reason: 'busy', next: 'retry' });
    expect(h.starts).toHaveLength(1);
    release();
    first.wire.end();
  });

  it('M5: a valid hello past the hello rate in one second is answered UNAVAILABLE busy, and nothing is spawned', async () => {
    h = await makeHarness({ limits: { hellosPerSecond: 2 } });
    await listen(h);
    for (let i = 0; i < 2; i++) {
      const run = await connectAuth(h, mintId('app'), makeAppKey());
      expect(await stepTwoAndThree(run)).toMatchObject({ kind: 'result' });
      run.wire.end();
    }
    const third = await connectAuth(h, mintId('app'), makeAppKey());
    expect(errorOf(await read(third))).toEqual({ code: 'UNAVAILABLE', reason: 'busy', next: 'retry' });
    expect(h.starts).toHaveLength(2);
  });
});

describe('L5, L6, L8, L11: showRate, a pair card the window reports connected, stop, and the listener error', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('L5: showRate counts every show of an app across its connections, and the one past it is rate-limited with retryAfterMs', async () => {
    h = await makeHarness();
    await listen(h);
    setAll(h, { showRate: 2 });
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1)];
    const a = await connectAuth(h, appId, key);
    await stepTwoAndThree(a);
    await read(a);
    sealed(a, 3, 'view');
    const snap = (await read(a)) as { result: { sessions: Array<{ alias: string }> } };
    const alias = snap.result.sessions[0]!.alias;
    const b = await connectAuth(h, appId, key);
    await stepTwoAndThree(b);
    await read(b);
    sealed(a, 4, 'show', { alias });
    sealed(b, 4, 'show', { alias });
    expect(await read(a)).toMatchObject({ kind: 'result', id: 4 });
    expect(await read(b)).toMatchObject({ kind: 'result', id: 4 });
    sealed(a, 5, 'show', { alias });
    const limited = errorOf(await read(a));
    expect(limited).toMatchObject({ code: 'RATE_LIMITED', reason: 'rate-limited', next: 'retry' });
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect(h.shows).toHaveLength(2);
    a.wire.end();
    b.wire.end();
  });

  it('L6: refresh does not end a card the window reports connected; the card waits for notifyPaired', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    vi.spyOn(h.pairing, 'status').mockReturnValue(null);
    // the window's record names the card's app: that is what keeps the card (refresh checks the app, not only the status)
    vi.spyOn(h.pairing, 'lastPairing').mockImplementation(() => ({ at: new Date().toISOString(), why: 'connected', appId: h.cards[0]?.appId }));
    const wire = new Wire(h.socketPath);
    await wire.connected();
    const appKey = makeAppKey();
    const client = new AppClient({ mode: 'pair', publicKey: appKey.pk, sign: appKey.sign });
    const run: Run = { wire, client, mode: 'pair' };
    wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
    await stepTwoAndThree(run);
    expect(await read(run)).toMatchObject({ kind: 'result', result: { state: 'waiting' } });
    h.sock!.refresh();
    expect(await wire.quiet(200)).toBe(true);
    expect(h.sock!.notifyPaired(h.cards[0]!.cardId, h.cards[0]!.appId)).toBe(true);
    expect(notification(await read(run))).toEqual({ method: 'paired', params: { appId: h.cards[0]!.appId } });
  });

  it('L8: stop resolves within the flush limit with a backed-up peer, and a second stop returns the same promise', async () => {
    h = await makeHarness({ limits: { flushMs: 300 } });
    await listen(h);
    h.batchMs = 5;
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.viewRows = Array.from({ length: 120 }, (_, i) => viewRow(i + 1, { typedName: 'name-0-' + 'x'.repeat(60) }));
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    await read(run);
    run.wire.sock.pause();
    for (let r = 1; r <= 60; r++) {
      h.viewRows = h.viewRows.map((v) => ({ ...v, typedName: `name-${r}-${'x'.repeat(60)}` }) as typeof v);
      await sleep(6);
    }
    const t0 = Date.now();
    const first = h.sock!.stop();
    expect(h.sock!.stop()).toBe(first);
    await first;
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('L11: an error on the listener after it is up does not throw out of the kernel', async () => {
    let captured: net.Server | undefined;
    h = await makeHarness({
      createServer: (handler) => {
        captured = net.createServer(handler);
        return captured;
      },
    });
    await listen(h);
    expect(() => captured!.emit('error', new Error('accept failed'))).not.toThrow();
    expect(() => captured!.emit('error', new Error('accept failed again'))).not.toThrow();
  });
});

describe('R2, R3: a check that resolves after the close is ended; refresh keeps a card only while the window names it', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  async function connectPair(harness: Harness, key: AppKey): Promise<Run> {
    const wire = new Wire(harness.socketPath);
    await wire.connected();
    const client = new AppClient({ mode: 'pair', publicKey: key.pk, sign: key.sign });
    wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
    return { wire, client, mode: 'pair' };
  }

  it('R2: a starter that ignores abort and resolves ok after the close has its child closed, exactly once', async () => {
    h = await makeHarness();
    await listen(h);
    h.startIgnoresAbort = true;
    let release!: () => void;
    h.startGate = new Promise<void>((r) => {
      release = r;
    });
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const run = await connectAuth(h, appId, key);
    await until(() => h!.signals.length === 1);
    run.wire.end();
    await sleep(30);
    release();
    await until(() => h!.checks.length === 1);
    await sleep(50);
    expect(h.checks[0]!.closed).toBe(1);
  });

  it('R3: a missed ending followed by another window ends the old card as expired on refresh, and keeps the new one', async () => {
    h = await makeHarness();
    await listen(h);
    const open = () => h!.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    expect(open().ok).toBe(true);
    const a = await connectPair(h, makeAppKey());
    await stepTwoAndThree(a);
    expect(await read(a)).toMatchObject({ kind: 'result', result: { state: 'waiting' } });
    // the window ends without the card's connection being told (the missed ending)
    h.pairing.close('cancelled');
    expect(open().ok).toBe(true);
    const b = await connectPair(h, makeAppKey());
    await stepTwoAndThree(b);
    expect(await read(b)).toMatchObject({ kind: 'result', result: { state: 'waiting' } });
    h.sock!.refresh();
    expect(notification(await read(a))).toEqual({ method: 'pair.ended', params: { why: 'expired' } });
    expect(await b.wire.quiet(200)).toBe(true);
    b.wire.end();
  });
});
