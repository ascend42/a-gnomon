/**
 * #app-host, the status and refresh a person and an app see (step 3): status.apps.busy while the hello cap refuses real
 * hellos (and for APP_BUSY_HOLD_MS after), status.apps.notice while the pending-revoke store is damaged (kept over a plain
 * restart, cleared by a clean rewrite), and one coalesced socket refresh for a burst of session-row changes.
 */
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_SERVER_SHAPES, canonicalJson, mintId } from '@a-company/gnomon-contracts';
import { AppHost, APP_VIEW_COALESCE_MS, type AppHostOptions } from '../src/kernel/apps/link.js';
import { APP_BUSY_HOLD_MS } from '../src/kernel/apps/socket.js';
import { AppCertificate, type AppCertificateGrant } from '../src/kernel/apps/certificate.js';
import { AppClient } from '../src/kernel/apps/channel.js';
import { encodeRequest, parseFromGnomon } from '../src/kernel/apps/protocol.js';
import { pendingRevokesPath } from '../src/kernel/apps/revoke-store.js';
import { appServerIdentity } from '../src/kernel/apps/server-identity.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import type { KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';
import { HUMAN, KERNEL, LOG, T0, grantPayload, grantRow, root, row, trust, KEY_K } from './app-link-fixtures.js';
import { FakeCheck, PEER, Wire, makeAppKey, type AppKey } from './app-socket-fixtures.js';
import { tempHome } from './daemon-helpers.js';

const ALIAS_KEY = Buffer.alloc(32, 9);

/** A certificate the way the helper signs it (the same construction as app-host-handshake.test.ts). */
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

/** The options a daemon-like host is built with; `now` is the test's own clock. The certificate answers, so a hello is served. */
function hostOptions(home: string, now: () => number, extra: Partial<AppHostOptions> = {}): AppHostOptions {
  const signer = SoftwareEd25519Signer.generate('kernel');
  const record = certificateFor(signer, T0 + 24 * 60 * 60 * 1000);
  const certificate = new AppCertificate({
    now: () => T0,
    schedule: () => ({ cancel: () => undefined }),
    fetch: (): AppCertificateGrant => ({ record, identity: appServerIdentity(signer, record) }),
  });
  return {
    home,
    socketPath: path.join(home, 'app.sock'),
    logId: LOG,
    kernelPrincipal: KERNEL,
    isKernelKey: trust.isKernelKey,
    root,
    append: async () => undefined,
    now,
    logLastMs: () => undefined,
    ids: { card: () => mintId('card'), app: () => mintId('app') },
    ownTeamId: null,
    gnomonVersion: 'test',
    aliasKey: ALIAS_KEY,
    certificate,
    startCheck: async (socket) => ({ ok: true, check: new FakeCheck(socket, { ok: true, peer: PEER }, { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion }) }),
    show: async () => ({ ok: false, why: 'not-allowed' }),
    passwordOpen: () => false,
    view: () => ({ rows: [], settings: {} as never }),
    onCard: () => undefined,
    available: () => ({ available: true }),
    notice: () => undefined,
    ...extra,
  };
}

/** One live grant for an app, as the log folds it. */
function grantRows(appId: string, key: AppKey) {
  const grant = grantRow({ appId, cardId: `card:${appId.slice(4)}`, pk: key.pk, createdAt: new Date(T0).toISOString() });
  return [row(1, 'grant.app', grantPayload(grant), { keyId: KEY_K, principal: KERNEL })] as never;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('#app-host status and refresh (step 3)', () => {
  let cleanup: (() => void) | undefined;
  let host: AppHost | null = null;
  afterEach(async () => {
    if (host) await host.stop('stopping');
    host = null;
    cleanup?.();
    cleanup = undefined;
    vi.restoreAllMocks();
  });

  it('status.apps.busy is attempts while the hello cap refuses real hellos, and holds for APP_BUSY_HOLD_MS after the last refusal', async () => {
    const h = tempHome('app-host-busy-');
    cleanup = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    let clock = T0;
    const key = makeAppKey();
    const appId = mintId('app');
    const opts = hostOptions(h.home, () => clock, { limits: { hellosPerSecond: 1 } });
    host = await AppHost.boot(opts, grantRows(appId, key));
    expect(host.socket).not.toBeNull();
    expect(host.status().busy).toBeUndefined();

    // the first valid hello takes the one hello of the second; the second is refused busy before any check starts
    const first = new Wire(opts.socketPath);
    await first.connected();
    first.write(encodeRequest(1, 'hello', { ...new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: 'x' }).hello() }));
    await sleep(50);
    const second = new Wire(opts.socketPath);
    await second.connected();
    second.write(encodeRequest(1, 'hello', { ...new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: 'x' }).hello() }));
    const refused = parseFromGnomon((await second.next(3_000))!);
    expect(refused).toMatchObject({ kind: 'error', error: { code: 'UNAVAILABLE', reason: 'busy' } });
    expect(host.status().busy).toBe('attempts');

    clock += APP_BUSY_HOLD_MS - 1;
    expect(host.status().busy).toBe('attempts');
    clock += 1;
    expect(host.status().busy).toBeUndefined();
    first.end();
    second.end();
  });

  it('status.apps.notice is revokes-damaged over a plain restart, and clears only when a revoke rewrites the store cleanly', async () => {
    const h = tempHome('app-host-notice-');
    cleanup = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    writeFileSync(pendingRevokesPath(h.home), 'not a store {', { mode: 0o600 });
    const key = makeAppKey();
    const appId = mintId('app');
    const now = () => T0;

    host = await AppHost.boot(hostOptions(h.home, now), grantRows(appId, key));
    expect(host.status().notice).toBe('revokes-damaged');
    await host.stop('stopping');
    host = null;

    // a plain restart repairs nothing, so the person is told again
    host = await AppHost.boot(hostOptions(h.home, now), grantRows(appId, key));
    expect(host.status().notice).toBe('revokes-damaged');

    // a disconnect saves the store cleanly, and the notice goes
    const r = await host.requestRevoke(HUMAN, appId);
    expect(r).toEqual({ ok: true, pending: false });
    expect(host.status().notice).toBeUndefined();
    await host.stop('stopping');
    host = null;

    host = await AppHost.boot(hostOptions(h.home, now), grantRows(appId, key));
    expect(host.status().notice).toBeUndefined();
  });

  it('the notice outlives a rewrite Gnomon makes by itself at start, over restarts, and shows only while an app is paired', async () => {
    const h = tempHome('app-host-notice-own-');
    cleanup = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    const key = makeAppKey();
    const appId = mintId('app');
    const lost = mintId('app');
    // one good entry and one that cannot be read: the start finishes the good one and saves the file cleanly
    const doc = { format: 'gnomon-app-pending-revokes:v1', revokes: [{ appId: lost, reason: 'human', by: HUMAN }, { appId: 'app:unreadable' }] };
    writeFileSync(pendingRevokesPath(h.home), JSON.stringify(doc), { mode: 0o600 });
    for (let i = 0; i < 3; i += 1) {
      host = await AppHost.boot(hostOptions(h.home, () => T0), grantRows(appId, key));
      expect(host.status().notice).toBe('revokes-damaged');
      await host.stop('stopping');
      host = null;
    }
    // nothing paired: no app can still be connected, so there is nothing to warn about
    host = await AppHost.boot(hostOptions(h.home, () => T0), []);
    expect(host.status().notice).toBeUndefined();
    await host.stop('stopping');
    // the person's own disconnect is what ends it
    host = await AppHost.boot(hostOptions(h.home, () => T0), grantRows(appId, key));
    await host.requestRevoke(HUMAN, appId);
    expect(host.grants.storeDamaged()).toBe(false);
    await host.stop('stopping');
    host = await AppHost.boot(hostOptions(h.home, () => T0), grantRows(mintId('app'), makeAppKey()));
    expect(host.status().notice).toBeUndefined();
  });

  it('viewChanged coalesces a burst of row changes into one socket refresh, and does nothing with no socket open', async () => {
    const h = tempHome('app-host-coalesce-');
    cleanup = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    const key = makeAppKey();
    const appId = mintId('app');
    host = await AppHost.boot(hostOptions(h.home, () => T0), grantRows(appId, key));
    const sock = host.socket!;
    const spy = vi.spyOn(sock, 'refresh');
    for (let i = 0; i < 20; i += 1) host.viewChanged();
    expect(spy).not.toHaveBeenCalled(); // the burst waits for the coalescing window
    await sleep(APP_VIEW_COALESCE_MS * 3);
    expect(spy).toHaveBeenCalledTimes(1);
    await host.stop('stopping');
    host = null;

    // no grant, so no socket: a change costs nothing and sends nothing
    const h2 = tempHome('app-host-nosock-');
    const prev = cleanup;
    cleanup = () => {
      prev?.();
      h2.cleanup();
    };
    mkdirSync(h2.home, { recursive: true, mode: 0o700 });
    host = await AppHost.boot(hostOptions(h2.home, () => T0), []);
    expect(host.socket).toBeNull();
    expect(() => host!.viewChanged()).not.toThrow();
    await sleep(APP_VIEW_COALESCE_MS * 2);
    expect(host.socket).toBeNull();
  });
});
