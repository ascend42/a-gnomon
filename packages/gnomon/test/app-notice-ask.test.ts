/**
 * #app-requests request.app.notice (8.4:app-link, step 3 item 5): the person says they checked the damaged pending-revoke
 * list. The dispatcher routes it to the apps port for a human on a gui or device connection and writes no row; the port
 * answers {} and ends the damaged mark (the grant book's damageSeen). A page an app opened is refused app-window before the
 * port. Any key beside kind and payload, and any seen value other than revokes-damaged, is refused bad-params.
 */
import { describe, expect, it } from 'vitest';
import { createKernelDispatcher, RpcRefusal } from '../src/kernel/socket/index.js';
import { createAppRequests, type AppRequestAsker } from '../src/kernel/apps/requests.js';

type Credential = 'gui' | 'device';

/** A dispatcher signed in as the human, on a gui page (opened by the person or by an app) or a device; the apps port records its asks. */
function rig(credential: Credential, openedByApp: boolean | undefined = undefined) {
  const appended: unknown[] = [];
  const asked: Array<{ asker: Record<string, unknown>; payload: unknown }> = [];
  const d = createKernelDispatcher({
    authenticator: {
      now: () => Date.now(),
      checkToken: () => ({ ok: true }),
      authenticate: (s: Record<string, unknown>) => {
        Object.assign(s, { phase: 'authenticated', principal: 'p:abcdefgh/matt', principalKind: 'human', deviceId: 'dev:abcdefgh/mac', credential });
        if (credential === 'gui') {
          Object.assign(s, openedByApp === undefined ? {} : { openedByApp });
          return { ok: true, credential: 'gui', principal: 'p:abcdefgh/matt', deviceId: 'dev:abcdefgh/mac', via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
        }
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
        notice: async (asker: Record<string, unknown>, payload: unknown) => {
          asked.push({ asker, payload });
          return {};
        },
      },
    },
  } as never);
  let n = 0;
  const ctx = { connId: `conn:notice-${++n}`, closed: false, authed: 0, close() { ctx.closed = true; }, authenticated() { ctx.authed++; }, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
  d.onConnect(ctx as never);
  return { d, ctx, appended, asked };
}

const frame = (id: number, params: Record<string, unknown>) => ({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id, method: 'log.append', params });
const SEEN = { kind: 'request.app.notice', payload: { seen: 'revokes-damaged' } };

describe('#app-requests: request.app.notice is answered by the port, writes no row', () => {
  it('a human device connection and a gui page the person opened get {} from the port, and no row is appended', async () => {
    for (const [credential, mark] of [['device', undefined], ['gui', false]] as const) {
      const { d, ctx, appended, asked } = rig(credential, mark);
      await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: credential === 'gui' ? { kind: 'human', credential: 'gui' } : { kind: 'human' } } }, ctx as never);
      expect(await d.handle(frame(2, SEEN), ctx as never), credential).toEqual({});
      expect(asked.map((a) => a.payload), credential).toEqual([{ seen: 'revokes-damaged' }]);
      expect(appended.filter((p) => JSON.stringify(p).includes('request.app.notice')), credential).toEqual([]);
    }
  });

  it('a page an app opened is refused app-window before the port, and no row is appended', async () => {
    const { d, ctx, appended, asked } = rig('gui', true);
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human', credential: 'gui' } } }, ctx as never);
    const err = await d.handle(frame(2, SEEN), ctx as never).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(RpcRefusal);
    expect((err as RpcRefusal).refusal).toMatchObject({ code: 'FORBIDDEN', data: { reason: 'app-window' } });
    expect(asked).toHaveLength(0);
    expect(appended.filter((p) => JSON.stringify(p).includes('request.app.notice'))).toEqual([]);
  });

  it('any key beside kind and payload is refused bad-params before the port', async () => {
    const { d, ctx, asked } = rig('device');
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human' } } }, ctx as never);
    const err = await d.handle(frame(2, { ...SEEN, extra: 1 }), ctx as never).then(() => undefined, (e: unknown) => e);
    expect((err as RpcRefusal).refusal.code).toBe('BAD_REQUEST');
    expect(asked).toHaveLength(0);
  });
});

describe('#app-requests: the notice ask answers {} for revokes-damaged and clears the damaged mark', () => {
  const asker: AppRequestAsker = { connId: 'conn:own', principal: 'p:abcdefgh/matt', principalClass: 'human', credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: false };
  const hostWith = () => {
    const seen: string[] = [];
    return { seen, host: { noticeChecked: () => seen.push('checked') } as never };
  };

  it('seen: revokes-damaged answers {} and tells the host once', async () => {
    const h = hostWith();
    const r = createAppRequests(() => h.host);
    expect(await r.notice(asker, { seen: 'revokes-damaged' })).toEqual({});
    expect(h.seen).toEqual(['checked']);
  });

  it('a missing seen, another value, or another key is bad-params, and the host is not told', async () => {
    const h = hostWith();
    const r = createAppRequests(() => h.host);
    for (const payload of [{}, { seen: 'something' }, { seen: 'revokes-damaged', by: 'p:abcdefgh/matt' }, null, 'revokes-damaged']) {
      const err = await r.notice(asker, payload).then(() => undefined, (e: unknown) => e);
      expect((err as RpcRefusal).refusal.code, JSON.stringify(payload)).toBe('BAD_REQUEST');
    }
    expect(h.seen).toEqual([]);
  });
});
