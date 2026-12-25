/**
 * #app-view request routing (step 3, 2d): request.app.view{appId} is sent with log.append, but the kernel answers it before
 * any append. A human device connection reaches the apps port with the payload, gets the port's answer, and writes no row.
 * Any other key is refused bad-params, and a connection that is not a human on a gui or device connection never reaches the port.
 */
import { describe, expect, it } from 'vitest';
import { createKernelDispatcher, RpcRefusal } from '../src/kernel/socket/index.js';

const APP_ID = 'app:01HZZZZZZZZZZZZZZZZZZZZZB2';

/** A dispatcher signed in as the human on a device connection, with an apps port that records what it is asked. */
function rig(credential: 'gui' | 'device' = 'device') {
  const appended: unknown[] = [];
  const asked: Array<{ asker: Record<string, unknown>; payload: unknown }> = [];
  const answer = { view: { rev: 1, at: '2027-01-01T00:00:00.000Z', truncated: false, sessions: [] }, projects: [], sessions: [] };
  const d = createKernelDispatcher({
    authenticator: {
      now: () => Date.now(),
      checkToken: () => ({ ok: true }),
      authenticate: (s: Record<string, unknown>) => {
        Object.assign(s, { phase: 'authenticated', principal: 'p:abcdefgh/matt', principalKind: 'human', deviceId: 'dev:abcdefgh/mac', credential });
        return { ok: true, credential, principal: 'p:abcdefgh/matt', principalKind: 'human', deviceId: 'dev:abcdefgh/mac', keyId: 'k' };
      },
    } as never,
    status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial', source: 'test' }), root: () => ({ state: 'dev-test', rootKeyId: null }) } as never,
    log: async (p: unknown) => {
      appended.push(p);
    },
    requests: {
      apps: {
        status: () => ({}),
        revoke: async () => ({}),
        view: async (asker: Record<string, unknown>, payload: unknown) => {
          asked.push({ asker, payload });
          return answer;
        },
      },
    },
  } as never);
  let n = 0;
  const ctx = { connId: `conn:view-${++n}`, closed: false, authed: 0, close() { ctx.closed = true; }, authenticated() { ctx.authed++; }, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
  d.onConnect(ctx as never);
  return { d, ctx, appended, asked, answer };
}

const frame = (id: number, params: Record<string, unknown>) => ({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id, method: 'log.append', params });

describe('#app-view: request.app.view is routed to the apps port and writes no row', () => {
  it('a human device connection gets the port answer, with the asker and the appId, and no row is appended', async () => {
    const { d, ctx, appended, asked, answer } = rig('device');
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human' } } }, ctx as never);
    const out = await d.handle(frame(2, { kind: 'request.app.view', payload: { appId: APP_ID } }), ctx as never);
    expect(out).toEqual(answer);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.payload).toEqual({ appId: APP_ID });
    expect(asked[0]!.asker).toMatchObject({ principal: 'p:abcdefgh/matt', principalClass: 'human', credential: 'device' });
    // the sign-in writes its own socket row; the view writes none
    expect(appended.filter((p) => JSON.stringify(p).includes('request.app.view'))).toEqual([]);
  });

  it('any key beside kind and payload is refused bad-params before the port', async () => {
    const { d, ctx, asked } = rig('device');
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human' } } }, ctx as never);
    const err = await d.handle(frame(2, { kind: 'request.app.view', payload: { appId: APP_ID }, extra: 1 }), ctx as never).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(RpcRefusal);
    expect((err as RpcRefusal).refusal.code).toBe('BAD_REQUEST');
    expect(asked).toHaveLength(0);
  });
});
