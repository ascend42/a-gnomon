/**
 * #app-host, slice A (app key design 2.2; coordinator decisions 1 and 2): a host built the way the daemon builds it
 * completes an `auth` handshake with the real client. The kernel key (a SoftwareEd25519Signer) signs S through
 * appServerIdentity, the certificate names that key, the grant is folded from the log, check A and B come from a fake
 * check child, and the client reads step 4 through the encrypted channel. No real helper is started.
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
import { AppFromGnomon as _unused } from '../src/kernel/apps/protocol.js';
void _unused;

const HOUR = 60 * 60 * 1000;

/** A certificate the way the helper signs it: the kernel key's PEM is `pub`, signed by a P-256 cert key. */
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

describe('#app-host slice A: the handshake with the real client, a fake check child', () => {
  let dir: (() => void) | undefined;
  let host: AppHost | null = null;
  afterEach(async () => {
    if (host) await host.stop('stopping');
    host = null;
    dir?.();
    dir = undefined;
  });

  it('auth completes to step 4 and the client reads the encrypted result', async () => {
    const h = tempHome('app-hs-');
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
    const grant = grantRow({ appId, cardId: `card:${appId.slice(4)}`, pk: key.pk, names: [], createdAt: new Date(T0).toISOString() });
    const rows = [row(1, 'grant.app', grantPayload(grant), { keyId: KEY_K, principal: KERNEL })];
    const check = (socket: import('node:net').Socket) => new FakeCheck(socket, { ok: true, peer: PEER }, { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion });
    const opts: AppHostOptions = {
      home: h.home,
      socketPath: path.join(h.home, 'app.sock'),
      logId: LOG,
      kernelPrincipal: KERNEL,
      isKernelKey: trust.isKernelKey,
      root,
      append: async () => undefined,
      now: () => T0,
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
    };
    host = await AppHost.boot(opts, rows as never);
    expect(host.socket).not.toBeNull();

    const wire = new Wire(opts.socketPath);
    await wire.connected();
    const pin = appCertPin(Buffer.from(record.certKey, 'base64'));
    const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: pin });
    wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
    const step2 = parseFromGnomon((await wire.next(3_000))!);
    expect(step2.kind).toBe('result');
    const step3 = client.respond((step2 as Extract<AppFromGnomon, { kind: 'result' }>).result);
    wire.write(encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>));
    const step4 = await wire.next(3_000);
    expect(step4).not.toBeNull();
    expect(step4!.startsWith('{')).toBe(false);
    const result = parseFromGnomon(client.channel!.open(step4!));
    expect(result.kind).toBe('result');
    expect((result as Extract<AppFromGnomon, { kind: 'result' }>).result).toMatchObject({ appId });
    wire.end();
  });
});
