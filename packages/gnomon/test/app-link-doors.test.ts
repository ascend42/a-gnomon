/**
 * 8.4:app-link (TD-2026-12-25-833, design §1.1): the kernel's closed doors in step 1. Nothing can sign in as an app on
 * an existing socket: a device row of kind app is never read as a device (identity/registry.ts), the app kind is a
 * matrix class no verb admits (socket/dispatch.ts, socket/methods.ts), and the pairing card is root-accepted, cached on
 * reject, never standing and never a click. The app protocol itself (app.sock) is not served in this step.
 */
import { describe, expect, it } from 'vitest';
import { SoftwareEd25519Signer } from '../src/kernel/log/index.js';
import { resolveRegistryText, type RowVerifier } from '../src/kernel/identity/registry.js';
import { KIND_DECISIONS } from '../src/kernel/broker/classes.js';
import { NEVER_STANDING_KINDS } from '../src/kernel/broker/standing-grant.js';
import { CLICK_APPROVABLE_KINDS, CLICK_ROOT_KINDS } from '../src/kernel/identity/decision-batch.js';
import { matrixClass, matrixClassOf } from '../src/kernel/socket/dispatch.js';
import { MATRIX_CLASSES } from '../src/kernel/socket/methods.js';
import { VERBS, HUMAN_DEVICE_VERBS } from '@a-company/gnomon-contracts';

const NS = 'a1b2c3d4';
const ROOT = `gkey-p256:v1:${'a'.repeat(64)}`;
const verifier: RowVerifier = { rootKeyId: ROOT, ns: NS, verifyRow: () => true };

/** A device row the way registry.ts writes one, with the given principal kind (checkRow's own rules applied by the reader). */
function rowOf(principalKind: string): Record<string, unknown> {
  const key = SoftwareEd25519Signer.generate('device');
  return {
    schemaVersion: 'registryRow:v1',
    kind: 'device',
    keyId: key.keyId,
    publicKeyPem: key.publicKeyPem,
    createdAt: new Date().toISOString(),
    deviceId: `dev:${NS}/mac-1`,
    principalId: `p:${NS}/paired-app`,
    principalKind,
  };
}
const line = (row: Record<string, unknown>): string => `${JSON.stringify({ row, signer: ROOT, sig: 'AA==' })}\n`;

describe('8.4:app-link: a device row can never sign in as an app', () => {
  it('a signed device row of kind app is rejected with principalKind (never a device)', () => {
    const out = resolveRegistryText(line(rowOf('app')), verifier);
    expect(out.rejected).toEqual([{ line: 1, reason: 'principalKind' }]);
    expect(out.devices.size).toBe(0);
  });
  it('the same row as a human device is accepted, so the refusal is the kind and nothing else', () => {
    const out = resolveRegistryText(line(rowOf('human')), verifier);
    expect(out.rejected).toEqual([]);
    expect(out.devices.size).toBe(1);
  });
  it('peer and kernel device rows stay refused as before', () => {
    expect(resolveRegistryText(line(rowOf('peer')), verifier).rejected.map((r) => r.reason)).toEqual(['principalKind']);
    expect(resolveRegistryText(line(rowOf('kernel')), verifier).rejected.map((r) => r.reason)).toEqual(['principalKind']);
  });
});

describe('8.4:app-link: the app kind is a matrix class that no verb admits', () => {
  it('app is its own matrix column, never a peer, and every verb and relay refuses it', () => {
    expect(matrixClass('app')).toBe('app');
    expect(matrixClassOf({ credential: null, principalKind: 'app' } as never)).toBe('app');
    expect(MATRIX_CLASSES).toContain('app');
    for (const v of [...VERBS, ...HUMAN_DEVICE_VERBS]) expect((v.access as Record<string, unknown>).app, v.verb).toBe(false);
  });
});

describe('8.4:app-link: the pairing card is root-accepted, cached on reject, never standing, never a click', () => {
  it('app-pair: accept by root, reject by cached presence (broker/classes.ts)', () => {
    expect(KIND_DECISIONS['app-pair']).toEqual({ accept: 'root', reject: 'cached' });
  });
  it('app-pair is never covered by a standing grant', () => {
    expect(NEVER_STANDING_KINDS.has('app-pair')).toBe(true);
  });
  it('app-pair is a root kind, never approved by a click', () => {
    expect(CLICK_ROOT_KINDS).toContain('app-pair');
    expect(CLICK_APPROVABLE_KINDS).not.toContain('app-pair');
  });
});
