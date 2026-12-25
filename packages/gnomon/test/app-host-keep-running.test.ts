/**
 * @symbol #app-host
 *
 * #app-link step 3, review 5: the global `keepRunning` setting holds the idle exit while an app is connected. The hold is
 * taken when an app connection opens with the setting on and connect on, and released when the last one goes, when the
 * setting is turned off, when connect is off, and at stop. The test host is built the way the handshake test builds it.
 */
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { mkdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_SERVER_SHAPES, appCertPin, canonicalJson, mintId } from '@a-company/gnomon-contracts';
import { AppHost, type AppHostOptions } from '../src/kernel/apps/link.js';
import { AppCertificate, type AppCertificateGrant } from '../src/kernel/apps/certificate.js';
import { AppClient } from '../src/kernel/apps/channel.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import { appServerIdentity } from '../src/kernel/apps/server-identity.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { KERNEL, KEY_K, LOG, T0, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';
import { FakeCheck, PEER, Wire, makeAppKey, type AppKey } from './app-socket-fixtures.js';
import { tempHome } from './daemon-helpers.js';
import type { KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';

const HOUR = 60 * 60 * 1000;

function certificateFor(signer: SoftwareEd25519Signer, endMs: number): KernelCertRecord {
  const certKp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const certKeyRaw = (certKp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-65);
  const now = new Date(T0).toISOString();
  const certRow = {
    boot: 'boot-test',
    callerCdhash: 'a'.repeat(40),
    expiresAt: new Date(endMs).toISOString(),
    issuedAt: now,
    kernelKeyId: signer.keyId,
    logId: LOG,
    pid: 2,
    pidVersion: 1,
    pub: signer.publicKeyPem.replace(/\n+$/, ''),
    schemaVersion: APP_SERVER_SHAPES.certRow.schemaVersion,
    startedAt: now,
  };
  const signed = Buffer.from(APP_SERVER_SHAPES.certRow.domain + canonicalJson(certRow), 'utf8');
  const sig = crypto.sign('sha256', signed, certKp.privateKey);
  return { cert: signed.toString('base64'), sig: sig.toString('base64'), certKey: certKeyRaw.toString('base64'), certKeyId: 'sha256:certkey' };
}

/** The idle holds the host has taken and not yet released. */
function holdCounter(): { hold: () => () => void; held: () => number } {
  let live = 0;
  return {
    hold: () => {
      live += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        live -= 1;
      };
    },
    held: () => live,
  };
}

/** Waits until a condition holds (the socket's close is seen on a real connection). */
async function until(what: string, ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('#app-host keepRunning: the idle exit is held while an app is connected (review 5)', () => {
  let dir: (() => void) | undefined;
  let host: AppHost | null = null;
  afterEach(async () => {
    if (host) await host.stop('stopping');
    host = null;
    dir?.();
    dir = undefined;
  });

  /** A host with one paired app and the given setting rows; keepRunning is `on` only when the row says so. */
  async function boot(keepRunning: 'on' | 'off' | null, holds: ReturnType<typeof holdCounter>, o: { until?: string | null; clock?: { t: number } } = {}) {
    const h = tempHome('app-keep-');
    dir = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    const signer = SoftwareEd25519Signer.generate('kernel');
    const record = certificateFor(signer, T0 + 24 * HOUR);
    const certificate = new AppCertificate({
      now: () => T0,
      schedule: () => ({ cancel: () => undefined }),
      fetch: (): AppCertificateGrant => ({ record, identity: appServerIdentity(signer, record) }),
    });
    const key: AppKey = makeAppKey();
    const appId = mintId('app');
    const grant = grantRow({ appId, cardId: `card:${appId.slice(4)}`, pk: key.pk, names: [], until: o.until ?? null, createdAt: new Date(T0).toISOString() });
    const rows = [row(1, 'grant.app', grantPayload(grant), { keyId: KEY_K, principal: KERNEL })];
    if (keepRunning !== null) rows.push(row(2, 'app.settings', { scope: { kind: 'all' }, rev: 1, values: { keepRunning } }, { keyId: KEY_K, principal: KERNEL }));
    const check = (socket: import('node:net').Socket) => new FakeCheck(socket, { ok: true, peer: PEER }, { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion });
    const opts: AppHostOptions = {
      home: h.home,
      socketPath: path.join(h.home, 'app.sock'),
      logId: LOG,
      kernelPrincipal: KERNEL,
      isKernelKey: trust.isKernelKey,
      root,
      append: async () => undefined,
      now: () => o.clock?.t ?? T0,
      logLastMs: () => undefined,
      ids: { card: () => mintId('card'), app: () => mintId('app') },
      ownTeamId: null,
      gnomonVersion: 'test',
      aliasKey: Buffer.alloc(32, 9),
      certificate,
      startCheck: async (socket) => ({ ok: true, check: check(socket) }),
      show: async () => ({ ok: false, why: 'not-allowed' }),
      passwordOpen: () => false,
      view: () => ({ rows: [], settings: {} as never }),
      onCard: () => undefined,
      available: () => ({ available: true }),
      notice: () => undefined,
      holdIdle: holds.hold,
    };
    host = await AppHost.boot(opts, rows as never);
    return { host, opts, key, appId, record, socketPath: opts.socketPath };
  }

  /** The app signs in (steps 1 to 4) and holds the connection open. */
  async function signIn(b: Awaited<ReturnType<typeof boot>>): Promise<{ wire: Wire; client: AppClient }> {
    const wire = new Wire(b.socketPath);
    await wire.connected();
    const pin = appCertPin(Buffer.from(b.record.certKey, 'base64'));
    const client = new AppClient({ mode: 'auth', appId: b.appId, sign: b.key.sign, expectedPin: pin });
    wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
    const step2 = parseFromGnomon((await wire.next(3_000))!);
    expect(step2.kind).toBe('result');
    const step3 = client.respond((step2 as Extract<AppFromGnomon, { kind: 'result' }>).result);
    wire.write(encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>));
    const step4 = await wire.next(3_000);
    expect(step4).not.toBeNull();
    expect(parseFromGnomon(client.channel!.open(step4!)).kind).toBe('result');
    return { wire, client };
  }

  it('with keepRunning on, a connected app holds the idle exit, and the last one to go releases it', async () => {
    const holds = holdCounter();
    const b = await boot('on', holds);
    expect(holds.held()).toBe(0);
    const { wire } = await signIn(b);
    expect(holds.held()).toBe(1);
    wire.end();
    await until('the release', () => holds.held() === 0);
  });

  it('with keepRunning off (the default), a connected app takes no hold', async () => {
    const holds = holdCounter();
    const b = await boot(null, holds);
    const { wire } = await signIn(b);
    expect(holds.held()).toBe(0);
    wire.end();
  });

  it('turning keepRunning off releases the hold while the app stays connected', async () => {
    const holds = holdCounter();
    const b = await boot('on', holds);
    const { wire } = await signIn(b);
    expect(holds.held()).toBe(1);
    b.host.fold(row(3, 'app.settings', { scope: { kind: 'all' }, rev: 2, values: { keepRunning: 'off' } }, { keyId: KEY_K, principal: KERNEL }));
    await b.host.refresh();
    expect(holds.held()).toBe(0);
    wire.end();
  });

  it('stopping the host releases a hold that is still taken', async () => {
    const holds = holdCounter();
    const b = await boot('on', holds);
    const { wire } = await signIn(b);
    expect(holds.held()).toBe(1);
    await b.host.stop('stopping');
    host = null;
    expect(holds.held()).toBe(0);
    wire.end();
  });

  it('a grant that ends while its app is connected tells the app expired, not stopping (review 9)', async () => {
    const holds = holdCounter();
    const clock = { t: T0 };
    // the grant ends 50 ms after the boot (real time). The host's own timer runs its sync, which finds the grant gone; the
    // connection's expiry timer, armed later at sign-in, is the other timer that can end it. Both paths must say expired.
    const b = await boot(null, holds, { until: new Date(T0 + 50).toISOString(), clock });
    const { wire, client } = await signIn(b);
    clock.t = T0 + 100;
    const line = await wire.next(3_000);
    expect(line).not.toBeNull();
    const told = parseFromGnomon(client.channel!.open(line!));
    expect(told).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'expired' } });
    wire.end();
  });
});
