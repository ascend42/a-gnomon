/**
 * #app-server-sign (step 3, slice A; coordinator decision 1): the kernel key signs the app handshake's S with the
 * `appServer` domain. The signature over the exact bytes of S equals a plain Ed25519 signature over those bytes (the
 * client verifies over S). Only the kernel key class may sign it, and the identity refuses any bytes whose first line is
 * not gnomon:app-server:v1.
 */
import * as crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APP_DOMAINS } from '@a-company/gnomon-contracts';
import { SoftwareEd25519Signer, SignerDomainError, signaturePreimage } from '../src/kernel/log/signer.js';
import { appServerIdentity } from '../src/kernel/apps/server-identity.js';
import type { KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';

const S = [APP_DOMAINS.server, 'proto', 'gnomon-app:v1', 'auth', 'c'.repeat(43) + '=', 'e'.repeat(43) + '=', 'gkey:v1:x', 'pin'].join('\n');
const CERT: KernelCertRecord = { cert: 'Y2VydA==', sig: 'c2ln', certKey: 'a2V5', certKeyId: 'sha256:key' };

describe('#app-server-sign: the kernel key signs S with the appServer domain', () => {
  it('the domain line is the contract constant, and the preimage is exactly S', () => {
    expect(signaturePreimage('appServer', S.slice(APP_DOMAINS.server.length + 1)).toString('utf8')).toBe(S);
  });

  it('the signature equals a plain Ed25519 signature over S with the same key', () => {
    const signer = SoftwareEd25519Signer.generate('kernel');
    const id = appServerIdentity(signer, CERT);
    const sig = id.sign(Buffer.from(S, 'utf8'));
    // the client verifies a plain Ed25519 signature over the bytes of S
    const ok = crypto.verify(null, Buffer.from(S, 'utf8'), crypto.createPublicKey(signer.publicKeyPem), Buffer.from(sig));
    expect(ok).toBe(true);
    expect(sig.length).toBe(64);
  });

  it('a key class other than kernel may not sign the appServer domain', () => {
    const device = SoftwareEd25519Signer.generate('device');
    expect(() => device.sign('appServer', S.slice(APP_DOMAINS.server.length + 1))).toThrow(SignerDomainError);
  });

  it('the identity refuses bytes whose first line is not the app-server line', () => {
    const signer = SoftwareEd25519Signer.generate('kernel');
    const id = appServerIdentity(signer, CERT);
    expect(() => id.sign(Buffer.from(S.replace(APP_DOMAINS.server, 'gnomon:app-auth:v1'), 'utf8'))).toThrow(/app-server/);
    expect(() => id.sign(Buffer.from('no line here', 'utf8'))).toThrow(/app-server/);
  });

  it('the identity carries the certificate as the handshake shape, and the kernel PEM as its key', () => {
    const signer = SoftwareEd25519Signer.generate('kernel');
    const id = appServerIdentity(signer, CERT);
    expect(id.publicKey).toBe(signer.publicKeyPem);
    expect(id.server).toEqual({ cert: CERT.cert, sig: CERT.sig, certKey: CERT.certKey });
  });
});
