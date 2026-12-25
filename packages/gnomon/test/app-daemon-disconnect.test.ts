// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 5: disconnecting an app, a disconnect the log could not write, a restart, the end
 * of a grant and the main socket, which serves no app. See test/app-daemon-fixtures.ts for what is real.
 */
import { generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_RELAYS, HUMAN_DEVICE_VERBS, VERBS } from '@a-company/gnomon-contracts';
import { GnomonClient } from '../src/clients/ts/index.js';
import { appendSignedRegistryRow, deviceRowFor, type RegistryRow } from '../src/kernel/identity/registry.js';
import type { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { App, DaemonRig, eventually, type Json } from './app-daemon-fixtures.js';
import { rawConnect } from './daemon-helpers.js';
import { HELLO, rpc } from './web-helpers.js';
import { Wire } from './app-socket-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
const VERB_NAMES = [...VERBS.map((v) => v.verb), ...HUMAN_DEVICE_VERBS.map((v) => v.verb), ...CLIENT_RELAYS.map((v) => v.relay)] as string[];
let r: DaemonRig;
afterEach(async () => {
  vi.restoreAllMocks();
  await r?.cleanup();
});

/** The log refuses every row of these kinds from now on (a full disk, for those rows). */
function failRows(...kinds: string[]): void {
  const log = r.handle.log;
  const append = log.append.bind(log);
  vi.spyOn(log, 'append').mockImplementation((e) => (kinds.includes(e.kind) ? Promise.reject(new Error('disk full')) : append(e)));
}

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: disconnect and restart', () => {
  it('disconnecting a connected app drops it at once with bye revoked; it is then not paired, and its other peer goes on', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    const one = await r.pairedApp(main, 'com.example.one');
    const two = await r.pairedApp(main, 'com.example.two');
    const asked = r.promptsAsked;
    // from any page, with no password
    expect((await browser.request('request.app.revoke', { appId: one.app.appId })).error).toBeNull();
    expect(await eventually('bye', () => one.conn.note('bye'), 1_000)).toEqual({ why: 'revoked' });
    await eventually('the end of the connection', () => one.conn.ended, 2_000);
    expect(r.promptsAsked).toBe(asked);
    expect(r.rows('app.revoked').map((x) => x.payload)).toEqual([{ appId: one.app.appId, reason: 'human', by: main.principal }]);
    expect((await main.apps()).apps).toMatchObject([{ appId: two.app.appId, connected: true }]);
    expect(await r.refusedConnect(one.app)).toBe('not-paired');
    expect(await main.request('request.app.view', { appId: one.app.appId })).toMatchObject({ ok: false, reason: 'not-found' });
    await r.openSession(main, r.repo('alpha'));
    await eventually('the other app goes on', () => two.conn.list().length === 1);
  });

  it('an app that pairs again replaces its old pairing: the old connection is told revoked', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const old = await r.pairedApp(main, 'com.example.one');
    const next = await r.pairedApp(main, 'com.example.one');
    expect(next.app.appId).not.toBe(old.app.appId);
    expect(await eventually('bye', () => old.conn.note('bye'))).toEqual({ why: 'revoked' });
    expect((await main.apps()).apps).toMatchObject([{ appId: next.app.appId, connected: true }]);
    expect(r.rows('app.revoked').map((x) => x.payload)).toEqual([{ appId: old.app.appId, reason: 'replaced', by: null }]);
  });

  it('a disconnect the log cannot write still drops the app, says so, and holds over a restart, which writes the row', async () => {
    r = await DaemonRig.create();
    let main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    failRows('app.revoked');
    expect((await main.request('request.app.revoke', { appId: app.appId })).error).toBeNull();
    expect(await eventually('bye', () => conn.note('bye'))).toEqual({ why: 'revoked' });
    expect(r.rows('app.revoked')).toEqual([]);
    expect((await main.apps()).apps).toMatchObject([{ appId: app.appId, connected: false, revokePending: true }]);
    await r.stop();
    vi.restoreAllMocks();

    await r.start();
    main = await r.mainWindow();
    expect((await main.apps()).apps).toEqual([]);
    expect(r.rows('app.revoked').map((x) => x.payload)).toEqual([{ appId: app.appId, reason: 'human', by: main.principal }]);
    // nothing is paired, so nothing listens
    expect(fs.existsSync(r.appSocket)).toBe(false);
    // and with a window open for another app, the old one is still refused
    await main.request('request.app.pair', { op: 'open' });
    await eventually('the app socket', () => fs.existsSync(r.appSocket));
    expect(await r.refusedConnect(app)).toBe('not-paired');
  });

  it('a pairing whose grant row the log cannot write: the app is told failed, and nothing is paired, now or after a restart', async () => {
    r = await DaemonRig.create();
    let main = await r.mainWindow();
    await main.request('request.app.pair', { op: 'open' });
    const waiting = await r.askToPair(new App('com.example.one'));
    const card = await eventually('the card', () => r.pairCards()[0]);
    failRows('grant.app');
    expect((await main.call('approve', { cardId: card.cardId, decision: 'accept' })).ok).toBe(false);
    expect(await eventually('pair.ended', () => waiting.note('pair.ended'))).toEqual({ why: 'failed' });
    expect(await main.apps()).toMatchObject({ pairing: null, apps: [], lastPairing: { why: 'failed' } });
    vi.restoreAllMocks();
    await r.restart();
    main = await r.mainWindow();
    expect((await main.apps()).apps).toEqual([]);
  });

  it('restart with a paired app: it is told stopping, connects again with the same id and pin, and sees new sessions', async () => {
    r = await DaemonRig.create();
    let main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    const hsid = await r.openSession(main, r.repo('alpha'));
    const alias = await r.aliasOf(conn, hsid);
    const key = r.handle.kernelSigner.keyId;
    await r.restart();
    expect(conn.note('bye')).toEqual({ why: 'stopping' });
    // the kernel key is new, the pin the app stored is the certificate's and still holds
    expect(r.handle.kernelSigner.keyId).not.toBe(key);
    const again = await r.connect(app);
    expect(again.client.pin).toBe(app.pin);
    await again.readView();
    expect(again.view!.sessions.has(alias)).toBe(false);
    main = await r.mainWindow();
    expect((await main.apps()).apps).toMatchObject([{ appId: app.appId, connected: true }]);
    await r.openSession(main, r.repo('alpha'));
    await eventually('a session of this run', () => again.list().length === 1);
  });
});

describe.skipIf(!SANDBOX_OK)('the real daemon after it stopped', () => {
  // daemon.ts calls wireLoops and, in shutdown, the close() it gives back: that removes the exit listener (loops/wire.ts).
  it('a stopped kernel leaves no exit listener on the process (its loops are closed at shutdown)', async () => {
    const before = process.listenerCount('exit');
    r = await DaemonRig.create();
    await r.stop();
    expect(process.listenerCount('exit')).toBe(before);
  });
});

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: the main socket serves no app', () => {
  /** A fresh connection to gnomon.sock that has said hello, as any local program can. */
  async function hello(): Promise<Awaited<ReturnType<typeof rawConnect>>> {
    const c = await rawConnect(r.handle.pidfile.socketPath);
    r.keep({ close: () => c.conn.destroy() });
    c.send(rpc(1, 'hello', { ...HELLO(), client: { name: 'an-app', version: '1', surface: 'cli' } }));
    expect((await c.next())[0]).toHaveProperty('result');
    return c;
  }
  const refusal = (f: Json | undefined): string => {
    const d = ((f?.error as Json | undefined)?.data ?? {}) as Json;
    return `${String(d.code)} ${String((d.data as Json | undefined)?.reason)}`;
  };

  it('every verb is refused to a paired app: it has no way to sign in there, with its id, its key or a registry row of its own', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const { app } = await r.pairedApp(main, 'com.example.one', { show: true });
    expect(VERB_NAMES.length).toBeGreaterThanOrEqual(15);

    // each verb, straight after hello
    for (const verb of VERB_NAMES) {
      const c = await hello();
      c.send(rpc(2, verb, {}));
      expect(refusal((await c.next())[0]), verb).toBe('AUTH unauthenticated');
    }
    // its id and its key in each form of auth
    const sig = Buffer.from(app.key.sign(Buffer.from('anything'))).toString('base64');
    const ns = r.kernel!.identity.record.ns;
    for (const auth of [{ appId: app.appId, sig }, { principal: `p:${ns}/person`, deviceId: r.kernel!.deviceId, sig }, { principal: app.appId, deviceId: app.appId, sig }]) {
      const c = await hello();
      c.send(rpc(2, 'auth', auth));
      expect(refusal((await c.next())[0]), JSON.stringify(Object.keys(auth))).toMatch(/^AUTH /);
      c.send(rpc(3, 'status', {}));
      expect((await c.next(1, 300))[0]?.result).toBeUndefined();
    }
    // a device row of kind app, signed by the real root: never a device
    const pair = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    const row = { ...deviceRowFor(ns, { host: 'app-host', name: 'paired', publicKeyPem: pair.publicKey }), principalKind: 'app' } as unknown as RegistryRow;
    appendSignedRegistryRow(r.kernel!.home, row, await r.kernel!.identity.root.signRowAsync(row));
    const k = r.handle.kernelSigner as SoftwareEd25519Signer;
    await expect(
      GnomonClient.connect({
        socketPath: r.handle.pidfile.socketPath,
        client: { name: 'an-app', version: '1', surface: 'cli' },
        kernelKey: { keyId: k.keyId, publicKeyPem: k.publicKeyPem },
        credential: { kind: 'device', principalId: row.principalId as string, deviceId: row.deviceId as string, privateKeyPem: pair.privateKey },
      }),
    ).rejects.toMatchObject({ refusal: { code: 'AUTH' } });
    expect(r.handle.dispatcher.clients().every((c) => c.principalKind === 'human')).toBe(true);
  });

  it('and no verb of the main socket is served on the app socket: the connection ends without an answer', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.one', { show: true });
    conn.close();
    for (const verb of ['status', 'log.read', 'session.send', 'approve', 'log.append']) {
      const c = await r.connect(app);
      c.wire.write(c.client.channel!.seal(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: 9, method: verb, params: {} })));
      await eventually(`the end of the connection after ${verb}`, () => c.ended);
      expect(c.notes).toEqual([]);
    }
    // in the clear, before any sign-in: refused as well
    const w = new Wire(r.appSocket);
    r.keep({ close: () => w.end() });
    await w.connected();
    w.write(JSON.stringify(rpc(1, 'status', {})));
    const answer = await w.next();
    expect(answer === null || (JSON.parse(answer) as Json).result === undefined).toBe(true);
  });
});
