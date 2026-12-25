/**
 * @symbol #app-socket
 *
 * #app-socket (step 2e): the app socket and its connections on real Unix sockets, driven by the real AppClient. One named
 * test per security rule for 2e (.paradigm/research/gnomon-sharing, "Rules for 2e"), then the hostile and load cases:
 * a flood, a half-open peer, stop with live connections, revoke during a view, and a stalled reader.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../src/kernel/apps/channel.js';
import { REQUIREMENT_RECORD_AFTER_MS, RequirementWatch } from '../src/kernel/apps/requirement-watch.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import type { AppCheckAOutcome } from '../src/kernel/identity/app-identity.js';
import {
  HUMAN,
  PEER,
  closeHarness,
  foldGrant,
  listen,
  makeAppKey,
  makeHarness,
  setAll,
  until,
  viewRow,
  Wire,
  type AppKey,
  type Harness,
} from './app-socket-fixtures.js';

type Method = 'auth' | 'pair';

/** One connection driven by the real AppClient: its wire, the client and the step-3 answer in flight. */
interface Run {
  readonly wire: Wire;
  readonly client: AppClient;
  readonly mode: Method;
  step?: ReturnType<AppClient['respond']>;
}

async function connectAuth(h: Harness, appId: string, key: AppKey, expectedPin = h.kernel.pin): Promise<Run> {
  const wire = new Wire(h.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  return { wire, client, mode: 'auth' };
}

async function connectPair(h: Harness, key: AppKey): Promise<Run> {
  const wire = new Wire(h.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'pair', publicKey: key.pk, sign: key.sign });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  return { wire, client, mode: 'pair' };
}

/** The next line, read as the app reads it: a plain error or result while plain, sealed after step 4. Null when ended. */
async function read(run: Run, ms = 3_000): Promise<AppFromGnomon | null> {
  const line = await run.wire.next(ms);
  if (line === null) return null;
  if (line.startsWith('{')) return parseFromGnomon(line);
  return parseFromGnomon(run.client.channel!.open(line));
}

/** Step 2: read Gnomon's hello answer and respond with step 3 (`id` is the request id). */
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

function errorOf(r: AppFromGnomon | null): { code: string; reason: string; next: string } {
  if (r === null || r.kind !== 'error') throw new Error(`expected an error, got ${JSON.stringify(r)}`);
  return { code: r.error.code, reason: r.error.reason, next: r.error.next };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const MEASURE = process.env.APP_SOCKET_MEASURE === '1';

describe('#app-socket: the paths that succeed', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('auth: step 2 and 3, check B, step 4, then the view and a show; connect to first view is measured', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1, { typedName: 'Build the thing' })];
    const run = await connectAuth(h, appId, key);
    const t0 = run.wire.connectedAt;
    await stepTwoAndThree(run);
    const authed = await read(run);
    expect(authed).toMatchObject({ kind: 'result', result: { appId, scopes: ['show', 'view'], gnomonVersion: '0.0.0-test' } });
    sealed(run, 3, 'view');
    const snap = await read(run);
    const firstViewMs = performance.now() - t0;
    expect(snap).toMatchObject({ kind: 'result', id: 3 });
    const sessions = (snap as { result: { sessions: Array<{ alias: string }> } }).result.sessions;
    expect(sessions).toHaveLength(1);
    sealed(run, 4, 'show', { alias: sessions[0]!.alias });
    expect(await read(run)).toMatchObject({ kind: 'result', id: 4, result: { shown: true } });
    expect(h.shows).toEqual([{ appId, hsid: h.viewRows[0]!.hsid }]);
    expect(h.events.map((e) => e.kind)).toContain('app.connected');
    expect(firstViewMs).toBeLessThan(2_000);
    if (MEASURE) process.stdout.write(`measure connect-to-first-view ms=${firstViewMs.toFixed(1)}\n`);
    run.wire.end();
  });

  it('pair: a card is raised after check B, the app waits, and the window decision reaches it as paired', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    const key = makeAppKey();
    const run = await connectPair(h, key);
    await stepTwoAndThree(run);
    expect(await read(run)).toMatchObject({ kind: 'result', id: 2, result: { state: 'waiting' } });
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0]!.detail.code).toBe(run.client.pairingCode);
    expect(h.sock!.notifyPaired(h.cards[0]!.cardId, h.cards[0]!.appId)).toBe(true);
    expect(notification(await read(run))).toEqual({ method: 'paired', params: { appId: h.cards[0]!.appId } });
    expect(await run.wire.next()).toBeNull();
  });
});

describe('#app-socket: the 13 rules for step 2e', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('rule 1: step 2 waits for check A to finish, and the pair ticket is taken only after A passes', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    const spy = vi.spyOn(h.pairing, 'answerHello');
    h.autoA = 'hold';
    const run = await connectPair(h, makeAppKey());
    expect(await run.wire.quiet(150)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    h.checks[0]!.aDone.resolve({ ok: true, peer: PEER });
    expect(await stepTwoAndThree(run)).toMatchObject({ kind: 'result' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('rule 2: a refused check A on pair closes with no ticket taken', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    const spy = vi.spyOn(h.pairing, 'answerHello');
    h.autoA = { ok: false, kind: 'refused', why: 'ad-hoc', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const run = await connectPair(h, makeAppKey());
    expect(errorOf(await read(run))).toEqual({ code: 'AUTH', reason: 'refused', next: 'none' });
    expect(await run.wire.next()).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('rule 2: a refused check A on auth still proves the key in step 3, writes app.refused, then refuses', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoA = { ok: false, kind: 'refused', why: 'bad-team', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const run = await connectAuth(h, appId, key);
    expect(await stepTwoAndThree(run)).toMatchObject({ kind: 'result' });
    expect(errorOf(await read(run))).toEqual({ code: 'AUTH', reason: 'refused', next: 'none' });
    expect(h.events).toContainEqual({ kind: 'app.refused', payload: { appId, why: 'wrong-program' } });
    expect(await run.wire.next()).toBeNull();
  });

  it('rule 2: a refused check A with a key that does not sign writes no row, and the same plain refusal', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoA = { ok: false, kind: 'refused', why: 'ad-hoc', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const run = await connectAuth(h, appId, makeAppKey());
    await stepTwoAndThree(run);
    expect(errorOf(await read(run))).toEqual({ code: 'AUTH', reason: 'refused', next: 'none' });
    expect(h.events.filter((e) => e.kind === 'app.refused')).toHaveLength(0);
  });

  it('rule 2: a check that cannot run answers UNAVAILABLE, with no step 2', async () => {
    h = await makeHarness();
    await listen(h);
    h.autoA = { ok: false, kind: 'unavailable', why: 'timeout' };
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    expect(errorOf(await read(run))).toEqual({ code: 'UNAVAILABLE', reason: 'unavailable', next: 'retry' });
    expect(await run.wire.next()).toBeNull();
  });

  it('an app mid-update (a requirement-failed check A) is not recorded as wrong-program, and is answered next: retry (Aegis wiring finding 9)', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoA = { ok: false, kind: 'refused', why: 'requirement-failed', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    expect(errorOf(await read(run))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    expect(h.events.some((e) => (e as { kind: string }).kind === 'app.refused')).toBe(false);
  });

  it('L3: an app whose requirement check fails again minutes later is recorded as wrong-program; the first failure is not', async () => {
    // a watch that counts any repeat as due (the gap is covered by requirement-watch.test.ts)
    h = await makeHarness({ requirementWatch: new RequirementWatch(() => Date.now(), 0) });
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoA = { ok: false, kind: 'refused', why: 'requirement-failed', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const first = await connectAuth(h, appId, key);
    await stepTwoAndThree(first);
    expect(errorOf(await read(first))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    expect(h.events.some((e) => (e as { kind: string }).kind === 'app.refused')).toBe(false);
    const again = await connectAuth(h, appId, key);
    await stepTwoAndThree(again);
    expect(errorOf(await read(again))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    expect(h.events).toContainEqual({ kind: 'app.refused', payload: { appId, why: 'wrong-program' } });
  });

  it('Aegis N1: an app that signs in forgets its first requirement failure, so a failure days later is a first one (no row); a failure minutes after that is a row', async () => {
    let clock = 1_000_000;
    h = await makeHarness({ requirementWatch: new RequirementWatch(() => clock, REQUIREMENT_RECORD_AFTER_MS) });
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const refusedRows = () => h.events.filter((e) => (e as { kind: string }).kind === 'app.refused');
    // the update's first failure: answered retry, no row
    h.autoA = { ok: false, kind: 'refused', why: 'requirement-failed', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const first = await connectAuth(h, appId, key);
    await stepTwoAndThree(first);
    expect(errorOf(await read(first))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    // the app then signs in normally: the first failure is forgotten
    h.autoA = { ok: true, peer: PEER };
    const signed = await connectAuth(h, appId, key);
    await stepTwoAndThree(signed);
    expect(await read(signed)).toMatchObject({ kind: 'result', result: { appId } });
    signed.wire.end();
    // days later the app fails once more: a first failure again, so no row
    clock += 3 * 24 * 60 * 60 * 1000;
    h.autoA = { ok: false, kind: 'refused', why: 'requirement-failed', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const later = await connectAuth(h, appId, key);
    await stepTwoAndThree(later);
    expect(errorOf(await read(later))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    expect(refusedRows()).toHaveLength(0);
    // a failure more than a few minutes after that first one is a repeat: its row is written
    clock += REQUIREMENT_RECORD_AFTER_MS;
    const repeat = await connectAuth(h, appId, key);
    await stepTwoAndThree(repeat);
    expect(errorOf(await read(repeat))).toEqual({ code: 'AUTH', reason: 'refused', next: 'retry' });
    expect(h.events).toContainEqual({ kind: 'app.refused', payload: { appId, why: 'wrong-program' } });
  });

  it('rule 3: after check B the peer must match the grant binding; a team change is identity-changed and the grant stands', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoA = { ok: true, peer: { ...PEER, teamId: 'OTHERTEAM1' } };
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'identity-changed', next: 'pair' });
    expect(h.events).toContainEqual({ kind: 'app.refused', payload: { appId, why: 'wrong-program' } });
    expect(h.grants.get(appId, Date.now())).not.toBeNull();
  });

  it('rule 3: a revoke that lands between step 3 and check B sends not-paired over the encrypted channel', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoB = 'hold';
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await h.grants.revoke(appId, { reason: 'human', by: HUMAN });
    h.checks[0]!.bDone.resolve({ ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion });
    expect(notification(await read(run))).toEqual({ method: 'not-paired', params: {} });
    expect(await run.wire.next()).toBeNull();
  });

  it('rule 3: a revoked app whose key is still known gets an encrypted not-paired, never a view', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    await h.grants.revoke(appId, { reason: 'human', by: HUMAN });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    expect(notification(await read(run))).toEqual({ method: 'not-paired', params: {} });
    expect(await run.wire.next()).toBeNull();
  });

  it('rule 3: an app id that was never granted gets a plain not-paired, before any channel', async () => {
    h = await makeHarness();
    await listen(h);
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    await stepTwoAndThree(run);
    expect(errorOf(await read(run))).toEqual({ code: 'AUTH', reason: 'not-paired', next: 'pair' });
  });

  it('rule 4: one frame between step 3 and check B is held, and answered after step 4 once B passes', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoB = 'hold';
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    sealed(run, 3, 'view');
    expect(await run.wire.quiet(150)).toBe(true);
    h.checks[0]!.bDone.resolve({ ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion });
    expect(await read(run)).toMatchObject({ kind: 'result', id: 2, result: { appId } });
    expect(await read(run)).toMatchObject({ kind: 'result', id: 3 });
  });

  it('rule 4: a second line before check B closes the connection', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.autoB = 'hold';
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    sealed(run, 3, 'view');
    run.wire.write('x');
    expect(await run.wire.next()).toBeNull();
    await until(() => h!.checks[0]!.closed >= 1);
    expect(h.sock!.connections().handshaking).toBe(0);
  });

  it('rule 5: a certificate that has ended answers UNAVAILABLE on the next connection, and no check starts', async () => {
    h = await makeHarness();
    await listen(h);
    h.certExpiresMs = Date.now() - 1;
    const run = await connectAuth(h, mintId('app'), makeAppKey());
    expect(errorOf(await read(run))).toEqual({ code: 'UNAVAILABLE', reason: 'unavailable', next: 'retry' });
    expect(h.checks).toHaveLength(0);
  });

  it('rule 6: a connection past appsMax x connsPerApp is destroyed before any read or check child, when every one has sent a hello', async () => {
    h = await makeHarness({ appsMax: 1, connsPerApp: 1 });
    await listen(h);
    h.autoA = 'hold';
    // the first has sent a valid hello, so it is not a stranger and cannot be made room for
    const first = await connectPair(h, makeAppKey());
    await until(() => h!.checks.length === 1);
    const second = new Wire(h.socketPath);
    await second.connected();
    expect(await second.next()).toBeNull();
    expect(h.sock!.connections().handshaking).toBe(1);
    expect(h.checks).toHaveLength(1);
    first.wire.end();
  });

  it('rule 6: a newcomer past the handshake cap ends the oldest stranger (no hello yet), and never a connection that sent one', async () => {
    h = await makeHarness({ appsMax: 1, connsPerApp: 2 });
    await listen(h);
    h.autoA = 'hold';
    const strangers: Wire[] = [];
    for (let i = 0; i < 2; i++) {
      const w = new Wire(h.socketPath);
      await w.connected();
      strangers.push(w);
    }
    await until(() => h!.sock!.connections().handshaking === 2);
    const newcomer = await connectPair(h, makeAppKey());
    expect(await strangers[0]!.next()).toBeNull();
    expect(await strangers[1]!.quiet(100)).toBe(true);
    expect(h.sock!.connections().handshaking).toBe(2);
    newcomer.wire.end();
    strangers[1]!.end();
  });

  it('rule 6: a line over 16 KiB closes the connection before a newline arrives', async () => {
    h = await makeHarness();
    await listen(h);
    const wire = new Wire(h.socketPath);
    await wire.connected();
    wire.sock.write('a'.repeat(16 * 1024 + 1));
    expect(await wire.next()).toBeNull();
    expect(h.checks).toHaveLength(0);
  });

  it('rule 6: no check child starts for a line that is not a valid hello', async () => {
    h = await makeHarness();
    await listen(h);
    const wire = new Wire(h.socketPath);
    await wire.connected();
    // an auth line where a hello belongs: well-formed JSON, but not a hello, so no helper may start
    wire.write(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: 1, method: 'auth', params: { appId: mintId('app') } }));
    expect(parseFromGnomon((await wire.next())!)).toMatchObject({ kind: 'error', error: { code: 'BAD_REQUEST' } });
    expect(await wire.next()).toBeNull();
    expect(h.checks).toHaveLength(0);
  });

  it('rule 6: the sign-in deadline closes a peer that never finishes the handshake', async () => {
    h = await makeHarness({ signinSeconds: 1 });
    await listen(h);
    h.autoA = 'hold';
    const t0 = Date.now();
    const run = await connectPair(h, makeAppKey());
    expect(await run.wire.next(4_000)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(h.checks[0]!.closed).toBeGreaterThanOrEqual(1);
  });

  it('rule 7: every path ends the check child: a refusal, a timeout, and a client that vanishes', async () => {
    h = await makeHarness({ signinSeconds: 1 });
    await listen(h);
    h.autoA = { ok: false, kind: 'refused', why: 'ad-hoc', pid: PEER.pid, pidVersion: PEER.pidVersion };
    const refused = await connectPair(h, makeAppKey());
    await read(refused);
    await until(() => h!.checks[0]!.closed === 1);

    h.autoA = 'hold';
    const timedOut = await connectPair(h, makeAppKey());
    expect(await timedOut.wire.next(4_000)).toBeNull();
    await until(() => h!.checks[1]!.closed === 1);

    const vanished = await connectPair(h, makeAppKey());
    await until(() => h!.checks.length === 3);
    vanished.wire.end();
    await until(() => h!.checks[2]!.closed === 1);
  });

  it('rule 8: a failure after the ticket drops it, and a disconnect after the card withdraws it', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    const drop = vi.spyOn(h.pairing, 'drop');
    h.autoB = 'hold';
    const failed = await connectPair(h, makeAppKey());
    await stepTwoAndThree(failed);
    h.checks[0]!.bDone.resolve({ ok: false, kind: 'program-changed', pid: 1, pidVersion: 1 });
    expect(errorOf(await read(failed))).toEqual({ code: 'AUTH', reason: 'refused', next: 'none' });
    await until(() => drop.mock.calls.length === 1);

    h.autoB = { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion };
    const withdraw = vi.spyOn(h.pairing, 'withdraw');
    const gone = await connectPair(h, makeAppKey());
    await stepTwoAndThree(gone);
    expect(await read(gone)).toMatchObject({ kind: 'result', result: { state: 'waiting' } });
    const cardId = h.cards[h.cards.length - 1]!.cardId;
    gone.wire.end();
    await until(() => withdraw.mock.calls.length === 1);
    expect(withdraw.mock.calls[0]![0]).toBe(cardId);
  });

  it('rule 9: a revoke ends a live connection at once with bye revoked, even when a view is sent right after', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    expect(await read(run)).toMatchObject({ kind: 'result', id: 3 });
    await h.grants.revoke(appId, { reason: 'human', by: HUMAN });
    sealed(run, 4, 'view');
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'revoked' } });
    expect(await run.wire.next()).toBeNull();
    expect(h.sock!.connections().open).toBe(0);
  });

  it('rule 9: an expiry ends the connection at the grant\'s until, with bye expired', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { until: new Date(Date.now() + 800).toISOString() });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    expect(await read(run)).toMatchObject({ kind: 'result', id: 2 });
    expect(notification(await read(run, 4_000))).toEqual({ method: 'bye', params: { why: 'expired' } });
  });

  it('rule 9: switching connect off pauses a live connection on refresh, with bye paused; the grant stands', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    setAll(h, { connect: 'off' });
    h.sock!.refresh();
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'paused' } });
    expect(h.grants.get(appId, Date.now())).not.toBeNull();
  });

  it('pause: connect off at sign-in sends an encrypted bye paused, and the app may reconnect once it is on again', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    setAll(h, { connect: 'off' });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'paused' } });
    setAll(h, { connect: 'on' });
    const again = await connectAuth(h, appId, key);
    await stepTwoAndThree(again);
    expect(await read(again)).toMatchObject({ kind: 'result', id: 2, result: { appId } });
    again.wire.end();
  });

  it('item 2 devBuilds: a development build gets development-off on auth while devBuilds is off, and is admitted when it is on', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { profile: 'development' });
    h.autoA = { ok: true, peer: { ...PEER, profile: 'development' } };
    const off = await connectAuth(h, appId, key);
    await stepTwoAndThree(off);
    expect(errorOf(await read(off))).toEqual({ code: 'FORBIDDEN', reason: 'development-off', next: 'none' });
    expect(await off.wire.next()).toBeNull();
    setAll(h, { devBuilds: 'on' });
    const on = await connectAuth(h, appId, key);
    await stepTwoAndThree(on);
    expect(await read(on)).toMatchObject({ kind: 'result', id: 2, result: { appId } });
    on.wire.end();
  });

  it('item 2 devBuilds: on pair a development build gets development-off and no card', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    h.autoA = { ok: true, peer: { ...PEER, profile: 'development' } };
    const run = await connectPair(h, makeAppKey());
    await stepTwoAndThree(run);
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'development-off', next: 'none' });
    expect(h.cards).toHaveLength(0);
  });

  it('item 2 devBuilds: turning devBuilds off ends a live development connection on refresh, with development-off', async () => {
    h = await makeHarness();
    await listen(h);
    setAll(h, { devBuilds: 'on' });
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { profile: 'development' });
    h.autoA = { ok: true, peer: { ...PEER, profile: 'development' } };
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    setAll(h, { devBuilds: 'off' });
    h.sock!.refresh();
    expect(errorOf(await read(run))).toEqual({ code: 'FORBIDDEN', reason: 'development-off', next: 'none' });
    expect(await run.wire.next()).toBeNull();
  });

  it('item 4: no shared protocol says update-gnomon when every gnomon-app:vN offered is newer, update-app otherwise', async () => {
    h = await makeHarness();
    await listen(h);
    const cases: Array<[string[], string]> = [
      [['gnomon-app:v2'], 'update-gnomon'],
      [['gnomon-app:v2', 'gnomon-app:v3'], 'update-gnomon'],
      [['gnomon-app:v0'], 'update-app'],
      [['gnomon-app:v2', 'junk'], 'update-gnomon'],
      [['junk:v9'], 'update-app'],
    ];
    for (const [protocols, next] of cases) {
      const wire = new Wire(h.socketPath);
      await wire.connected();
      wire.write(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: 1, method: 'hello', params: { protocols, mode: 'auth', commit: 'A'.repeat(43) + '=' } }));
      const r = parseFromGnomon((await wire.next())!);
      expect(r).toMatchObject({ kind: 'error', error: { code: 'UNSUPPORTED', reason: 'no-shared-protocol', next } });
      expect(await wire.next()).toBeNull();
    }
  });

  it('item 5: app-limit on pair at appsMax passes encodeError and reaches the app as a BAD_REQUEST it can read', async () => {
    h = await makeHarness();
    await listen(h);
    // open first (open itself refuses app-limit once a grant fills appsMax), then a live grant fills the one slot
    expect(h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 1, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null }).ok).toBe(true);
    foldGrant(h, mintId('app'), makeAppKey().pk);
    // refused at hello, before any step 2: a plain line the app can read
    const run = await connectPair(h, makeAppKey());
    const line = (await run.wire.next())!;
    expect(line.startsWith('{')).toBe(true);
    expect(parseFromGnomon(line)).toMatchObject({ kind: 'error', id: 1, error: { code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' } });
    expect(h.cards).toHaveLength(0);
  });

  it('item 6: stop(restarting) sends bye restarting to a live connection', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    await h.sock!.stop('restarting');
    expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'restarting' } });
  });

  it('item 7: a view asked inside the pace interval is answered only after the interval has passed', async () => {
    h = await makeHarness();
    await listen(h);
    h.batchMs = 200;
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    expect(await read(run)).toMatchObject({ kind: 'result', id: 3 });
    const t0 = Date.now();
    sealed(run, 4, 'view');
    expect(await read(run)).toMatchObject({ kind: 'result', id: 4 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
    run.wire.end();
  });

  it('item 7: a second view pipelined while one is held closes the connection (one held answer at a time)', async () => {
    h = await makeHarness();
    await listen(h);
    h.batchMs = 200;
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    expect(await read(run)).toMatchObject({ kind: 'result', id: 3 });
    sealed(run, 4, 'view');
    sealed(run, 5, 'view');
    expect(await run.wire.next()).toBeNull();
  });

  it('item 1 show: a second show while one is in flight is answered in-use, and the first still completes', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1), viewRow(2)];
    let release!: () => void;
    h.showGate = new Promise<void>((r) => {
      release = r;
    });
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    const sessions = (await read(run) as { result: { sessions: Array<{ alias: string }> } }).result.sessions;
    sealed(run, 4, 'show', { alias: sessions[0]!.alias });
    await until(() => h!.shows.length === 1);
    sealed(run, 5, 'show', { alias: sessions[1]!.alias });
    expect(errorOf(await read(run))).toEqual({ code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' });
    release();
    expect(await read(run)).toMatchObject({ kind: 'result', id: 4, result: { shown: true } });
    run.wire.end();
  });

  it('rule 11: the data listener is attached before the check child starts', async () => {
    h = await makeHarness();
    await listen(h);
    const run = await connectPair(h, makeAppKey());
    await until(() => h!.starts.length === 1);
    expect(h.starts[0]!.listeners).toBeGreaterThan(0);
    run.wire.end();
  });

  it('rule 12: every refusal of check A is the same plain AUTH refused, with no code, key or frame in it', async () => {
    h = await makeHarness();
    await listen(h);
    h.pairing.open({ lengthMs: 120_000, triesLimit: 5, appsMax: 8, signinMs: 2_000, names: ['project'], show: false, lifeUntil: null });
    const lines: string[] = [];
    for (const why of ['ad-hoc', 'bad-team'] as const) {
      h.autoA = { ok: false, kind: 'refused', why, pid: PEER.pid, pidVersion: PEER.pidVersion } satisfies AppCheckAOutcome;
      const run = await connectPair(h, makeAppKey());
      lines.push((await run.wire.next())!);
    }
    expect(lines[0]).toBe(lines[1]);
    expect(lines[0]).not.toMatch(/why|ad-hoc|bad-team|pid|sig|clientEphemeral/);
  });

  it('rule 13: each connection gets its own server object and its own ephemeral key', async () => {
    h = await makeHarness();
    await listen(h);
    // two live apps, so both get step 2 (a pair hello would be refused busy while the other holds the ticket)
    const grants = [makeAppKey(), makeAppKey()].map((key) => ({ key, appId: mintId('app') }));
    for (const g of grants) foldGrant(h, g.appId, g.key.pk);
    const a = await connectAuth(h, grants[0]!.appId, grants[0]!.key);
    const b = await connectAuth(h, grants[1]!.appId, grants[1]!.key);
    const ra = await read(a);
    const rb = await read(b);
    expect(h.serverCalls.n).toBe(2);
    expect(ra?.kind === 'result' && rb?.kind === 'result' && ra.result.serverEphemeral !== rb.result.serverEphemeral).toBe(true);
    a.wire.end();
    b.wire.end();
  });
});

describe('#app-socket: the hostile and load cases', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('a flood of connections is capped at appsMax x connsPerApp and costs no check child', async () => {
    h = await makeHarness({ appsMax: 2, connsPerApp: 2 });
    await listen(h);
    const wires: Wire[] = [];
    for (let i = 0; i < 12; i++) {
      const w = new Wire(h.socketPath);
      await w.connected();
      wires.push(w);
    }
    await sleep(300);
    expect(h.sock!.connections().handshaking).toBeLessThanOrEqual(4);
    expect(wires.filter((w) => w.ended).length).toBeGreaterThanOrEqual(8);
    expect(h.checks).toHaveLength(0);
    for (const w of wires) w.end();
  });

  it('item 8: a flood of half-open peers cannot keep real apps out: a signed-in app stays, and another signs in during the flood', async () => {
    h = await makeHarness({ appsMax: 2, connsPerApp: 2, signinSeconds: 2 });
    await listen(h);
    const keyA = makeAppKey();
    const appA = mintId('app');
    foldGrant(h, appA, keyA.pk);
    const runA = await connectAuth(h, appA, keyA);
    await stepTwoAndThree(runA);
    expect(await read(runA)).toMatchObject({ kind: 'result', id: 2 });

    const flood: Wire[] = [];
    for (let i = 0; i < 30; i++) {
      const w = new Wire(h.socketPath);
      await w.connected();
      flood.push(w);
    }
    expect(h.sock!.connections().handshaking).toBeLessThanOrEqual(4);

    // a second real app signs in during the flood, within one sign-in time
    // a different app: its own identifier, so the newest-per-identity rule keeps A's grant live
    const keyB = makeAppKey();
    const appB = mintId('app');
    foldGrant(h, appB, keyB.pk, { identifier: 'com.example.second' });
    h.autoA = { ok: true, peer: { ...PEER, identifier: 'com.example.second' } };
    h.autoB = { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion };
    const t0 = performance.now();
    const runB = await connectAuth(h, appB, keyB);
    await stepTwoAndThree(runB);
    expect(await read(runB)).toMatchObject({ kind: 'result', id: 2, result: { appId: appB } });
    expect(performance.now() - t0).toBeLessThan(2_000);

    // the first app is still signed in and its view still answers
    sealed(runA, 3, 'view');
    expect(await read(runA)).toMatchObject({ kind: 'result', id: 3 });
    expect(h.sock!.connections().open).toBe(2);
    for (const w of flood) w.end();
    runB.wire.end();
    runA.wire.end();
  });

  it('a half-open peer (its hello, then its end) is closed at once, and its check child ends', async () => {
    h = await makeHarness();
    await listen(h);
    h.autoA = 'hold';
    const run = await connectPair(h, makeAppKey());
    await until(() => h!.checks.length === 1);
    run.wire.sock.end();
    await until(() => h!.checks[0]!.closed === 1, 1_000);
    expect(h.sock!.connections().handshaking).toBe(0);
  });

  it('stop with live connections sends each open app bye stopping, then removes the socket', async () => {
    h = await makeHarness();
    await listen(h);
    const keys = [makeAppKey(), makeAppKey()];
    const runs: Run[] = [];
    for (const key of keys) {
      const appId = mintId('app');
      foldGrant(h, appId, key.pk);
      const run = await connectAuth(h, appId, key);
      await stepTwoAndThree(run);
      await read(run);
      runs.push(run);
    }
    expect(h.sock!.connections().open).toBe(2);
    await h.sock!.stop();
    for (const run of runs) {
      expect(notification(await read(run))).toEqual({ method: 'bye', params: { why: 'stopping' } });
      expect(await run.wire.next()).toBeNull();
    }
    expect(fs.existsSync(h.socketPath)).toBe(false);
  });

  it('a stalled reader: the view catches up as one coalesced change when the reader resumes; memory is measured', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.batchMs = 5;
    const sessions = 120;
    h.viewRows = Array.from({ length: sessions }, (_, i) => viewRow(i + 1, { typedName: `name-0-${'x'.repeat(60)}` }));
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    expect(await read(run)).toMatchObject({ kind: 'result', id: 3 });

    run.wire.sock.pause();
    const heapBefore = process.memoryUsage().heapUsed;
    const rssBefore = process.memoryUsage().rss;
    const changes = 200;
    for (let r = 1; r <= changes; r++) {
      h.viewRows = h.viewRows.map((v) => ({ ...v, typedName: `name-${r}-${'x'.repeat(60)}` }) as typeof v);
      await sleep(6);
    }
    const heapStalled = process.memoryUsage().heapUsed;
    const rssStalled = process.memoryUsage().rss;

    run.wire.sock.resume();
    let received = 0;
    let lastName = '';
    const t0 = Date.now();
    while (Date.now() - t0 < 4_000 && !lastName.includes(`name-${changes}-`)) {
      const r = await read(run, 2_000);
      if (r === null) break;
      if (r.kind === 'notification' && r.method === 'view.changed') {
        received += 1;
        const set = (r.params as { set: Array<{ title?: string }> }).set;
        for (const s of set) if (s.title) lastName = s.title;
      }
      if (r.kind === 'notification' && r.method === 'view.reset') break;
    }
    if (MEASURE) {
      process.stdout.write(
        `measure stalled reader: ${changes} changes while stalled, ${received} change message(s) after resume, heap delta ${((heapStalled - heapBefore) / 1024).toFixed(0)} KiB, rss delta ${((rssStalled - rssBefore) / 1024).toFixed(0)} KiB\n`,
      );
    }
    expect(lastName).toContain(`name-${changes}-`);
    expect(received).toBeLessThan(changes);
    run.wire.end();
  });

  it('revoke during a view: the view in flight is never followed by data after the bye', async () => {
    h = await makeHarness();
    await listen(h);
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const run = await connectAuth(h, appId, key);
    await stepTwoAndThree(run);
    await read(run);
    sealed(run, 3, 'view');
    await h.grants.revoke(appId, { reason: 'human', by: HUMAN });
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await read(run);
      if (r === null) break;
      seen.push(r.kind === 'notification' ? r.method : r.kind);
    }
    expect(seen[seen.length - 1]).toBe('bye');
    expect(seen.slice(0, -1).every((s) => s === 'result' || s === 'notification')).toBe(true);
  });
});
