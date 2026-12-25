// @gnomon-platform: darwin, linux
/**
 * @symbol #app-socket
 *
 * #app-socket, the clock-driven findings: one connection is driven over a fake stream with a clock the test moves. A show
 * re-checks an expired grant with no timer in play (M1); a peer with bytes waiting and no progress for unreadMs is dropped
 * (L7); a show held for a backed-up socket is answered in-use after heldShowMs (L9); a clock that went back counts as due
 * for a view (L10).
 */
import { EventEmitter } from 'node:events';
import type * as net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../src/kernel/apps/channel.js';
import { APP_SOCKET_LIMITS, AppConnection, type AppConnectionDeps, type AppSocketLimits } from '../src/kernel/apps/connection.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import { closeHarness, foldGrant, makeAppKey, makeHarness, setAll, until, viewRow, type Harness } from './app-socket-fixtures.js';

/** A stream the test controls: what was written, and how much is still unsent. */
class FakeSocket extends EventEmitter {
  writable = true;
  writableLength = 0;
  readonly out: string[] = [];

  write(chunk: string | Buffer): boolean {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.out.push(text);
    this.writableLength += Buffer.byteLength(text);
    return true;
  }

  end(chunk?: string): this {
    if (chunk !== undefined) this.write(chunk);
    this.writable = false;
    return this;
  }

  destroy(): this {
    this.writable = false;
    this.emit('close');
    return this;
  }

  drain(): void {
    this.writableLength = 0;
    this.emit('drain');
  }
}

const stubHost = () => ({
  signinMs: 2_000,
  open: () => true,
  leave: () => undefined,
  mayStartCheck: () => true,
  beginHandshake: () => true,
  refusedCreated: () => undefined,
  showAllowed: () => ({ ok: true as const }),
});

interface Opened {
  readonly fake: FakeSocket;
  readonly client: AppClient;
  readonly now: { v: number };
}

/** One authenticated connection over the fake stream, on the test's clock. */
async function openFake(h: Harness, appId: string, key: ReturnType<typeof makeAppKey>, now: { v: number }, limits: Partial<AppSocketLimits> = {}): Promise<Opened> {
  const deps: AppConnectionDeps = { ...h.options, clock: () => now.v, limits: { ...APP_SOCKET_LIMITS, ...limits } };
  const fake = new FakeSocket();
  new AppConnection(fake as unknown as net.Socket, deps, stubHost());
  const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: h.kernel.pin });
  fake.emit('data', Buffer.from(`${encodeRequest(1, 'hello', { ...client.hello() })}\n`));
  await until(() => fake.out.length === 1);
  const step2 = parseFromGnomon(fake.out[0]!.trim());
  if (step2.kind !== 'result') throw new Error('expected step 2');
  const step3 = client.respond(step2.result);
  fake.emit('data', Buffer.from(`${encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>)}\n`));
  await until(() => fake.out.length === 2);
  client.channel!.open(fake.out[1]!.trim());
  return { fake, client, now };
}

function decrypt(o: Opened, index: number): AppFromGnomon {
  const line = o.fake.out[index]!.trim();
  return line.startsWith('{') ? parseFromGnomon(line) : parseFromGnomon(o.client.channel!.open(line));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('#app-socket clock: M1, L7, L9, L10', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('M1: a show after the grant has expired, with no refresh and no timer fired, ends with bye expired and shows nothing', async () => {
    h = await makeHarness();
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'], until: new Date(now.v + 2_000).toISOString() });
    const o = await openFake(h, appId, key, now);
    // the clock moves past the grant's end; the expiry timer (real time) has not fired
    now.v += 5_000;
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(3, 'show', { alias: 's_' + 'a'.repeat(26) }))));
    await until(() => o.fake.out.length === 3);
    expect(decrypt(o, 2)).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'expired' } });
    expect(h.shows).toHaveLength(0);
  });

  it('L7: a peer with bytes waiting and no progress for unreadMs is dropped', async () => {
    h = await makeHarness();
    h.batchMs = 5;
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk);
    const o = await openFake(h, appId, key, now);
    o.fake.writableLength = 512 * 1024; // the peer has stopped reading with bytes waiting
    await sleep(300); // at least one tick (the pace is the settings' 250 ms) records the backlog
    expect(o.fake.writable).toBe(true);
    now.v += 61_000; // a minute and a second with no progress
    await until(() => o.fake.writable === false);
  });

  it('L7: a peer that reads (its backlog shrinks) is not dropped, however long it takes', async () => {
    h = await makeHarness();
    h.batchMs = 5;
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk);
    const o = await openFake(h, appId, key, now);
    o.fake.writableLength = 512 * 1024;
    await sleep(30);
    now.v += 50_000;
    o.fake.writableLength = 256 * 1024; // progress: the backlog shrank
    await sleep(30);
    now.v += 50_000;
    o.fake.writableLength = 128 * 1024; // progress again
    await sleep(30);
    expect(o.fake.writable).toBe(true);
  });

  it('L9: a show held for a backed-up socket is answered in-use after heldShowMs', async () => {
    h = await makeHarness();
    h.batchMs = 5;
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    const o = await openFake(h, appId, key, now);
    o.fake.writableLength = 512 * 1024;
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(3, 'show', { alias: 's_' + 'a'.repeat(26) }))));
    await sleep(20);
    expect(o.fake.out.length).toBe(2); // held, not answered
    now.v += 6_000;
    await until(() => o.fake.out.length === 3);
    expect(decrypt(o, 2)).toMatchObject({ kind: 'error', id: 3, error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
  });

  it('L10: a clock that went back counts as due: a view is not held for the length of the backwards step', async () => {
    h = await makeHarness();
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const o = await openFake(h, appId, key, now);
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(3, 'view', {}))));
    await until(() => o.fake.out.length === 3);
    decrypt(o, 2); // the first answer is read in order, so the receive counter follows the stream
    now.v -= 60_000; // the clock moves back a minute
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(4, 'view', {}))));
    await until(() => o.fake.out.length === 4, 100);
    expect(decrypt(o, 3)).toMatchObject({ kind: 'result', id: 4 });
  });
});

describe('R5: the tick is capped at about a second; the view still follows the pace', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('R5: with a 3 s pace, a peer with no progress is dropped within about a second of the limit, not a whole pace later', async () => {
    h = await makeHarness();
    setAll(h, { pace: 3000 });
    h.batchMs = 3000;
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk);
    const o = await openFake(h, appId, key, now);
    o.fake.writableLength = 512 * 1024;
    await sleep(1_200); // at least one capped tick records the backlog
    expect(o.fake.writable).toBe(true);
    now.v += 61_000;
    await until(() => o.fake.writable === false, 2_500);
  });

  it('R5: the view still waits out a 3 s pace, while the tick is capped', async () => {
    h = await makeHarness();
    setAll(h, { pace: 3000 });
    h.batchMs = 3000;
    const key = makeAppKey();
    const appId = mintId('app');
    const now = { v: Date.now() };
    foldGrant(h, appId, key.pk);
    h.viewRows = [viewRow(1)];
    const o = await openFake(h, appId, key, now);
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(3, 'view', {}))));
    await until(() => o.fake.out.length === 3);
    decrypt(o, 2);
    // the connection's clock is the test's: it moves only when the test moves it, so the pace is measured on it
    const t0 = now.v;
    o.fake.emit('data', Buffer.from(o.client.channel!.seal(encodeRequest(4, 'view', {}))));
    for (let i = 0; i < 200 && o.fake.out.length < 4; i++) {
      await sleep(50);
      now.v += 50;
    }
    expect(o.fake.out.length).toBe(4);
    expect(now.v - t0).toBeGreaterThanOrEqual(3_000);
  });
});
