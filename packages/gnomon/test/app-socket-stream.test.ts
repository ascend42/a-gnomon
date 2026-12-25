/**
 * @symbol #app-socket
 *
 * #app-socket, rule 10 (.paradigm/research/gnomon-sharing, "Rules for 2e"): a sealed frame is made only when it is
 * handed to the socket, and a slow reader gets no sealed backlog. One AppConnection is driven over a stream whose
 * writableLength the test sets, so the backlog is exact. The app side is the real AppClient.
 */
// @gnomon-platform: darwin, linux
import { EventEmitter } from 'node:events';
import type * as net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../src/kernel/apps/channel.js';
import { APP_SOCKET_LIMITS, AppConnection, type AppConnectionDeps } from '../src/kernel/apps/connection.js';
import { encodeRequest, parseFromGnomon } from '../src/kernel/apps/protocol.js';
import { closeHarness, foldGrant, until, viewRow, makeAppKey, makeHarness, type Harness } from './app-socket-fixtures.js';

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

  /** the reader has taken everything: the socket is writable and 'drain' is due */
  drain(): void {
    this.writableLength = 0;
    this.emit('drain');
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The socket's side of a connection, as a stub: every cap is open here (the socket tests cover the caps). */
function stubHost() {
  return {
    signinMs: 2_000,
    open: () => true,
    leave: () => undefined,
    mayStartCheck: () => true,
    beginHandshake: () => true,
    refusedCreated: () => undefined,
    showAllowed: () => ({ ok: true as const }),
  };
}

/** The connection's dependencies: the harness's, with the default named limits. */
function connDeps(h: Harness): AppConnectionDeps {
  return { ...h.options, limits: APP_SOCKET_LIMITS };
}
const SESSIONS = 120;
const named = (n: number) => Array.from({ length: SESSIONS }, (_, i) => viewRow(i + 1, { typedName: `name-${n}` }));

describe('#app-socket rule 10: sealing and the slow reader', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await closeHarness(h);
    h = undefined;
  });

  it('rule 10: while the socket is backed up nothing is sealed, and the newest view goes out once as one change', async () => {
    h = await makeHarness();
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk);
    h.batchMs = 5;
    h.viewRows = named(0);
    const fake = new FakeSocket();
    new AppConnection(fake as unknown as net.Socket, connDeps(h), stubHost());

    const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: h.kernel.pin });
    fake.emit('data', Buffer.from(`${encodeRequest(1, 'hello', { ...client.hello() })}\n`));
    await until(() => fake.out.length === 1);
    const step2 = parseFromGnomon(fake.out[0]!.trim());
    if (step2.kind !== 'result') throw new Error('expected step 2');
    const step3 = client.respond(step2.result);
    fake.emit('data', Buffer.from(`${encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>)}\n`));
    await until(() => fake.out.length === 2);
    expect(parseFromGnomon(client.channel!.open(fake.out[1]!.trim()))).toMatchObject({ kind: 'result', id: 2 });

    fake.emit('data', Buffer.from(client.channel!.seal(encodeRequest(3, 'view', {}))));
    await until(() => fake.out.length === 3);
    expect(parseFromGnomon(client.channel!.open(fake.out[2]!.trim()))).toMatchObject({ kind: 'result', id: 3 });
    const beforeStall = fake.out.length;

    // the reader stops: 512 KiB unsent, above the 256 KiB hold, for 100 changes
    fake.writableLength = 512 * 1024;
    for (let n = 1; n <= 100; n++) {
      h.viewRows = named(n);
      await sleep(6);
    }
    expect(fake.out.length).toBe(beforeStall);

    // the reader takes everything: one coalesced change, carrying the newest names
    fake.drain();
    await until(() => fake.out.length === beforeStall + 1);
    const change = parseFromGnomon(client.channel!.open(fake.out[beforeStall]!.trim()));
    expect(change).toMatchObject({ kind: 'notification', method: 'view.changed' });
    const set = (change as { params: { set: Array<{ title?: string }> } }).params.set;
    expect(set).toHaveLength(SESSIONS);
    expect(set.every((s) => s.title === 'name-100')).toBe(true);

    // nothing more without another change
    await sleep(40);
    expect(fake.out.length).toBe(beforeStall + 1);
  });

  it('item 1 show backed up: one show waits for the socket, a newer one replaces it (the older is answered in-use), and the connection stays', async () => {
    h = await makeHarness();
    const key = makeAppKey();
    const appId = mintId('app');
    foldGrant(h, appId, key.pk, { scopes: ['show', 'view'] });
    h.viewRows = [viewRow(1), viewRow(2), viewRow(3)];
    const fake = new FakeSocket();
    new AppConnection(fake as unknown as net.Socket, connDeps(h), stubHost());
    const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: h.kernel.pin });
    fake.emit('data', Buffer.from(`${encodeRequest(1, 'hello', { ...client.hello() })}\n`));
    await until(() => fake.out.length === 1);
    const step2 = parseFromGnomon(fake.out[0]!.trim());
    if (step2.kind !== 'result') throw new Error('expected step 2');
    const step3 = client.respond(step2.result);
    fake.emit('data', Buffer.from(`${encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>)}\n`));
    await until(() => fake.out.length === 2);
    client.channel!.open(fake.out[1]!.trim());
    fake.emit('data', Buffer.from(client.channel!.seal(encodeRequest(3, 'view', {}))));
    await until(() => fake.out.length === 3);
    const snap = parseFromGnomon(client.channel!.open(fake.out[2]!.trim()));
    const sessions = (snap as { result: { sessions: Array<{ alias: string }> } }).result.sessions;

    fake.writableLength = 512 * 1024;
    fake.emit('data', Buffer.from(client.channel!.seal(encodeRequest(4, 'show', { alias: sessions[0]!.alias }))));
    fake.emit('data', Buffer.from(client.channel!.seal(encodeRequest(5, 'show', { alias: sessions[1]!.alias }))));
    fake.emit('data', Buffer.from(client.channel!.seal(encodeRequest(6, 'show', { alias: sessions[2]!.alias }))));
    await sleep(20);
    expect(h.shows).toHaveLength(0);
    // the two older holds were answered in-use, one at a time as they were replaced; the newest waits
    const answered = fake.out.slice(3).map((line) => parseFromGnomon(client.channel!.open(line.trim())));
    expect(answered).toHaveLength(2);
    expect(answered.every((a) => a.kind === 'error' && a.error.reason === 'in-use')).toBe(true);
    expect(fake.writable).toBe(true);

    fake.drain();
    await until(() => h!.shows.length === 1);
    await until(() => fake.out.length === 6);
    expect(parseFromGnomon(client.channel!.open(fake.out[5]!.trim()))).toMatchObject({ kind: 'result', id: 6, result: { shown: true } });
  });
});
