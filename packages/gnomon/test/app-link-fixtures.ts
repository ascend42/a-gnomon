/**
 * Fixtures for the #app-link kernel books (step 2c): log rows, a fake root authority, and well-formed grant rows.
 * The root "signature" is base64 of `GOOD:` plus the canonical row, so a row is good only over exactly its own bytes.
 */
import { APP_GRANT_SCHEMA, canonicalJson, mintId } from '@a-company/gnomon-contracts';
import type { AppRow, AppRootVerifier } from '../src/kernel/apps/grants.js';

export const KERNEL = 'p:abcdefgh/kernel';
export const HUMAN = 'p:abcdefgh/matt';
export const KEY_K = 'gkey-p256:v1:kernelkey';
export const KEY_OTHER = 'gkey-p256:v1:stranger';
export const ROOT = `gkey-p256:v1:${'a'.repeat(64)}`;
export const TEAM = 'ABCDE12345';
export const IDENT = 'com.example.app';
export const T0 = Date.parse('2027-01-01T00:00:00.000Z');

export const LOG = mintId('log');

/** The fake root: verifies `sig` only over exactly `row`, signed by ROOT. */
export const root: AppRootVerifier = {
  rootKeyId: ROOT,
  verifyRow: (signer, row, sigB64) => signer === ROOT && Buffer.from(sigB64, 'base64').toString('utf8') === `GOOD:${canonicalJson(row)}`,
};

export function rootSig(row: unknown, signer: string = ROOT): { signer: string; sig: string } {
  return { signer, sig: Buffer.from(`GOOD:${canonicalJson(row)}`, 'utf8').toString('base64') };
}

export function publicKey(fill = 7): string {
  return Buffer.concat([Buffer.from([4]), Buffer.alloc(64, fill)]).toString('base64');
}

/** The exact grant row the root signs (gnomon-app-grant:v1). */
export function grantRow(o: {
  appId: string;
  cardId: string;
  logId?: string;
  teamId?: string;
  identifier?: string;
  names?: string[];
  scopes?: ('view' | 'show')[];
  until?: string | null;
  createdAt?: string;
  pk?: string;
}): Record<string, unknown> {
  return {
    schemaVersion: APP_GRANT_SCHEMA,
    appId: o.appId,
    publicKey: o.pk ?? publicKey(),
    binding: { kind: 'code-signature', teamId: o.teamId ?? TEAM, identifier: o.identifier ?? IDENT, profile: 'developer-id' },
    transport: 'local',
    scopes: o.scopes ?? ['view'],
    names: o.names ?? [],
    until: o.until ?? null,
    cardId: o.cardId,
    createdAt: o.createdAt ?? new Date(T0).toISOString(),
    logId: o.logId ?? LOG,
  };
}

/** A grant.app payload the way the pairing writes it (grant, its root signature, the accepting principal). */
export function grantPayload(grant: Record<string, unknown>, signer: string = ROOT, sigOver: unknown = grant): Record<string, unknown> {
  return { appId: grant.appId, grant, sig: rootSig(sigOver, signer), by: HUMAN };
}

/** A log row. `keyId` defaults to the kernel key; the principal is the kernel's unless given. */
export function row(seq: number, kind: string, payload: unknown, o: { keyId?: string | null; principal?: string; at?: string } = {}): AppRow {
  return {
    seq,
    kind,
    principal: o.principal ?? KERNEL,
    ...(o.keyId === null ? {} : { keyId: o.keyId ?? KEY_K }),
    at: o.at ?? new Date(T0 + seq * 1000).toISOString(),
    payload,
  };
}

export const trust = {
  principal: KERNEL,
  isKernelKey: (keyId: string): boolean => keyId === KEY_K,
};

export const revokeOpts = (append: (kind: string, p: unknown) => Promise<void>, extra: { schedule?: (fn: () => void, ms: number) => void } = {}) => ({
  append: append as never,
  ...extra,
});
