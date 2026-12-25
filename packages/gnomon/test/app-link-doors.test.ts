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
import { VERBS, HUMAN_DEVICE_VERBS, appServerKeyId, APP_REQUEST_METHODS, APP_NOTIFICATION_METHODS, APP_RPC_ERROR_CODE, APP_PROTOCOL_NAME_PATTERN } from '@a-company/gnomon-contracts';
import * as kernelProtocol from '../src/kernel/apps/protocol.js';
import { ed25519KeyId } from '../src/kernel/log/signer.js';
import { createKernelDispatcher, RpcRefusal } from '../src/kernel/socket/index.js';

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

describe('8.4:app-link: the serve path refuses an app connection (dispatch.ts serve)', () => {
  /** A dispatcher whose authenticator signs a connection in as an app. The real auth path refuses an app device first
   *  (identity/registry.ts, socket/auth.ts); this reaches serve() directly, the defence in depth the design asks for. */
  function appRig() {
    const d = createKernelDispatcher({
      authenticator: {
        now: () => Date.now(),
        checkToken: () => ({ ok: true }),
        authenticate: (s: Record<string, unknown>) => {
          Object.assign(s, { phase: 'authenticated', principal: 'p:abcdefgh/paired-app', principalKind: 'app', deviceId: 'dev:abcdefgh/mac', credential: 'device' });
          return { ok: true, credential: 'device', principal: 'p:abcdefgh/paired-app', principalKind: 'app', deviceId: 'dev:abcdefgh/mac', keyId: 'k' };
        },
      } as never,
      status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial', source: 'test' }), root: () => ({ state: 'dev-test', rootKeyId: null }) } as never,
      log: async () => undefined,
    } as never);
    let n = 0;
    const ctx = { connId: `conn:app-${++n}`, closed: false, authed: 0, close() { ctx.closed = true; }, authenticated() { ctx.authed++; }, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
    d.onConnect(ctx as never);
    return { d, ctx };
  }
  it('an app connection is refused AUTH app-not-client for every verb, and never reaches the matrix', async () => {
    const { d, ctx } = appRig();
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'app' } } }, ctx as never);
    expect(d.clients().find((c) => c.connId === ctx.connId)).toMatchObject({ principalKind: 'app' });
    for (const method of ['status', 'approve', 'session.open', 'log.append']) {
      const err = await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method, params: {} }, ctx as never).then(() => undefined, (e: unknown) => e);
      expect(err, method).toBeInstanceOf(RpcRefusal);
      expect((err as RpcRefusal).refusal.code, method).toBe('AUTH');
      expect((err as RpcRefusal).refusal.data?.reason ?? (err as RpcRefusal).refusal.reason, method).toBe('app-not-client');
    }
  });
});

describe('8.4:app-link: the server key id is the kernel\'s gkey:v1 id', () => {
  it('appServerKeyId equals the kernel ed25519KeyId of the same PEM, with or without trailing newlines', () => {
    const key = SoftwareEd25519Signer.generate('device');
    expect(appServerKeyId(key.publicKeyPem)).toBe(ed25519KeyId(key.publicKeyPem));
    expect(appServerKeyId(`${key.publicKeyPem}\n\n`)).toBe(ed25519KeyId(key.publicKeyPem));
  });
});

describe('8.4:app-link: the kernel\'s protocol.ts holds the contract\'s method names and error code exactly', () => {
  it('request methods, notification methods and -32000 are the same lists, in the same order', () => {
    expect([...kernelProtocol.APP_REQUEST_METHODS]).toEqual([...APP_REQUEST_METHODS]);
    expect([...kernelProtocol.APP_NOTIFICATION_METHODS]).toEqual([...APP_NOTIFICATION_METHODS]);
    expect(kernelProtocol.APP_RPC_ERROR_CODE).toBe(APP_RPC_ERROR_CODE);
  });
  it('the kernel\'s protocol tag passes the contract\'s name pattern', () => {
    expect(APP_PROTOCOL_NAME_PATTERN.test(kernelProtocol.APP_RPC_TAG)).toBe(true);
  });
});

describe('8.4:app-link: the contract\'s settings classes are the kernel\'s APP_SETTING_CLASS, key for key', () => {
  it('every settings key has the same class in the contracts and in kernel/apps/settings.ts', async () => {
    const { APP_SETTING_CLASS } = await import('../src/kernel/apps/settings.js');
    const { appSettingClassOf, APP_SETTING_KEYS } = await import('@a-company/gnomon-contracts');
    expect(Object.keys(APP_SETTING_CLASS).sort()).toEqual([...APP_SETTING_KEYS].sort());
    for (const k of APP_SETTING_KEYS) expect(appSettingClassOf(k), k).toBe(APP_SETTING_CLASS[k]);
  });
});
