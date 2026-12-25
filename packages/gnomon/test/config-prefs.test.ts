/**
 * #config-prefs (spec §11.3, T-2026-12-15-003; reservation 8.3:linked-sessions), the kernel side: G-PRF-02 and
 * G-PRF-03, and the `auth` result's `prefs`.
 *
 * Three layers. The fold and the request over a fake append and a fake clock (config/prefs.ts). The dispatcher with a
 * stub authenticator, for every caller class and credential. And REAL GUI connections: the `gnomon-web` child, a
 * WebSocket, a launch token bound to a device, the real dispatcher, a real kernel log and its subscription hub (two
 * devices, a second tab, a restart). The device-key path through a whole daemon is in test/socket-abi.test.ts.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG_PREFS_REQUEST, PREFS_MAX_BYTES, PREFS_WRITES_PER_MINUTE, canonicalJson, validateAuthPrefs, validateKindPayload, type EventV1 } from '@a-company/gnomon-contracts';
import { ConfigPrefs, CONFIG_PREFS_DEVICES_CAP, CONFIG_PREFS_HOUR_WINDOW_MS, CONFIG_PREFS_SEED_KINDS, CONFIG_PREFS_WRITES_PER_HOUR, type PrefsAsker, type PrefsRow } from '../src/kernel/config/prefs.js';
import { UnprovisionedRootAuthority } from '../src/kernel/identity/index.js';
import { SoftwareEd25519Signer, type KernelLog } from '../src/kernel/log/index.js';
import { createKernelDispatcher, RpcRefusal, SERVER_FEATURES, SocketAuthenticator, SubscriptionHub } from '../src/kernel/socket/index.js';
import { createWebEndpointForTest, openKernelLog } from '../src/kernel/testing.js';
import type { WebEndpoint } from '../src/kernel/web/index.js';
import { mintResumeToken, ResumeGate, resumeRecordOf } from '../src/kernel/web/resume.js';
import { PKG_ROOT } from './helpers.js';
import { tempHome } from './daemon-helpers.js';
import { HELLO, rpc, wsConnect, type RawWs } from './web-helpers.js';

const KERNEL = 'p:abcdefgh/kernel';
const HUMAN = 'p:abcdefgh/founder';
const DEV_A = 'dev:abcdefgh/mac-1';
const DEV_B = 'dev:abcdefgh/mac-2';
const conn = (n: number): string => `conn:01J${'0'.repeat(21)}${String(n).padStart(2, '0')}`;
const asker = (deviceId: string | null = DEV_A, more: Partial<PrefsAsker> = {}): PrefsAsker => ({ connId: conn(1), principal: HUMAN, principalClass: 'human', credential: 'gui', ...(deviceId ? { deviceId } : {}), ...more });
const SHA = (c: string): string => `sha256:${c.repeat(64)}`;
const FOLDER = '/Users/founder/work/project';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function rig() {
  const clock = { t: 1_000_000 };
  const written: PrefsRow[] = [];
  const ids: Array<{ connId: string; deviceId: string }> = [];
  const prefs = new ConfigPrefs({ kernelPrincipal: KERNEL, append: async (kind, payload, i) => void (written.push({ kind, principal: KERNEL, payload }), ids.push(i)), now: () => clock.t });
  return { prefs, written, ids, clock };
}
async function refusal(p: Promise<unknown>): Promise<{ code: string; reason: unknown; data: Record<string, unknown> }> {
  const e = await p.then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(RpcRefusal);
  const r = (e as RpcRefusal).refusal;
  return { code: r.code, reason: r.data?.reason, data: (r.data ?? {}) as Record<string, unknown> };
}

describe('#config-prefs G-PRF-02: a refused request writes no row', () => {
  it('an unknown key, an out-of-set value, a bad folder path, a stale base, an oversize object, a non-human caller, a wrong credential and a connection with no device', async () => {
    const t = rig();
    const a = asker();
    const cases: Array<[string, () => Promise<unknown>, string, string]> = [
      ['unknown key', () => t.prefs.request(a, { base: 0, set: { fontSize: 12 } }), 'BAD_REQUEST', 'bad-params'],
      ['out-of-set value', () => t.prefs.request(a, { base: 0, set: { theme: 'sepia' } }), 'BAD_REQUEST', 'bad-params'],
      ['out-of-set number', () => t.prefs.request(a, { base: 0, set: { dictationDelayMs: 1 } }), 'BAD_REQUEST', 'bad-params'],
      ['a path where a hash belongs', () => t.prefs.request(a, { base: 0, set: { pinnedLocations: [FOLDER] } }), 'BAD_REQUEST', 'bad-params'],
      ['relative folder path', () => t.prefs.request(a, { base: 0, set: { modelByFolder: { 'work/project': 'sonnet' } } }), 'BAD_REQUEST', 'bad-params'],
      ['folder path with a control character', () => t.prefs.request(a, { base: 0, set: { modelByFolder: { '/Users/founder/a\u0007b': 'sonnet' } } }), 'BAD_REQUEST', 'bad-params'],
      ['folder path with a bidi override', () => t.prefs.request(a, { base: 0, set: { modelByFolder: { '/Users/founder/a‮b': 'sonnet' } } }), 'BAD_REQUEST', 'bad-params'],
      ['folder path with a zero-width character', () => t.prefs.request(a, { base: 0, set: { modelByFolder: { '/Users/founder/a​b': 'sonnet' } } }), 'BAD_REQUEST', 'bad-params'],
      ['folder path with an escape sequence', () => t.prefs.request(a, { base: 0, set: { modelByFolder: { '/Users/founder/a\u001b[31mb': 'sonnet' } } }), 'BAD_REQUEST', 'bad-params'],
      ['stale base', () => t.prefs.request(a, { base: 3, set: { theme: 'night' } }), 'BAD_REQUEST', 'stale-base'],
      ['empty set', () => t.prefs.request(a, { base: 0, set: {} }), 'BAD_REQUEST', 'bad-params'],
      ['an extra request key', () => t.prefs.request(a, { base: 0, set: { theme: 'night' }, deviceId: DEV_B }), 'BAD_REQUEST', 'bad-params'],
      ['not an object', () => t.prefs.request(a, 'theme=night'), 'BAD_REQUEST', 'bad-params'],
      ['agent', () => t.prefs.request(asker(DEV_A, { principalClass: 'agent' }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['mod', () => t.prefs.request(asker(DEV_A, { principalClass: 'mod' }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['voice', () => t.prefs.request(asker(DEV_A, { principalClass: 'voice' }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['read token', () => t.prefs.request(asker(DEV_A, { credential: 'read-token' }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['no credential', () => t.prefs.request(asker(DEV_A, { credential: undefined }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['no principal', () => t.prefs.request(asker(DEV_A, { principal: undefined }), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'matrix'],
      ['no device id', () => t.prefs.request(asker(null), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'no-device'],
      ['a malformed device id', () => t.prefs.request(asker('mac-1'), { base: 0, set: { theme: 'night' } }), 'FORBIDDEN', 'no-device'],
    ];
    for (const [name, ask, code, reason] of cases) {
      const got = await ask().then((v) => ({ served: v }), (e: unknown) => (e instanceof RpcRefusal ? { code: e.refusal.code, reason: e.refusal.data?.reason } : { threw: String(e) }));
      expect(got, name).toEqual({ code, reason });
    }
    expect(t.written).toEqual([]);
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 0, values: {} });
  });

  it('a refusal never echoes the value it refused', async () => {
    const t = rig();
    const e = await t.prefs.request(asker(), { base: 0, set: { modelByFolder: { 'SECRET-relative/path': 'sonnet' } } }).then(() => undefined, (x: unknown) => x);
    expect(JSON.stringify([(e as RpcRefusal).message, (e as RpcRefusal).refusal])).not.toContain('SECRET');
  });

  it('an object over the cap is refused too-large and the smaller object before it stands', async () => {
    const t = rig();
    const folders = (n: number, pad: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/Users/founder/${'d'.repeat(pad)}/${i}`, 'sonnet']));
    await t.prefs.request(asker(), { base: 0, set: { theme: 'night' } });
    const big = folders(64, 200);
    expect(Buffer.byteLength(canonicalJson({ theme: 'night', modelByFolder: big }), 'utf8')).toBeGreaterThan(PREFS_MAX_BYTES);
    expect(await refusal(t.prefs.request(asker(), { base: 1, set: { modelByFolder: big } }))).toMatchObject({ code: 'BAD_REQUEST', reason: 'too-large', data: { maxBytes: PREFS_MAX_BYTES } });
    expect(t.written.length).toBe(1);
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 1, values: { theme: 'night' } });
    // just under the cap is taken
    expect(await t.prefs.request(asker(), { base: 1, set: { modelByFolder: folders(20, 200) } })).toMatchObject({ rev: 2, changed: true });
  });
});

describe('#config-prefs G-PRF-03: the fold and the row', () => {
  it('each write is one config.prefs row with the whole object, stamped with principal, deviceId and connId; rev rises by one; null resets a key', async () => {
    const t = rig();
    expect(await t.prefs.request(asker(), { base: 0, set: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' }, pinnedLocations: [SHA('a')] } })).toEqual({
      rev: 1,
      values: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' }, pinnedLocations: [SHA('a')] },
      changed: true,
    });
    expect(await t.prefs.request(asker(DEV_A, { connId: conn(2) }), { base: 1, set: { motion: 'reduced' } })).toMatchObject({ rev: 2, changed: true });
    expect(await t.prefs.request(asker(), { base: 2, set: { theme: null, pinnedLocations: null } })).toEqual({ rev: 3, values: { motion: 'reduced', modelByFolder: { [FOLDER]: 'sonnet' } }, changed: true });
    expect(t.written.map((w) => w.payload)).toEqual([
      { principal: HUMAN, deviceId: DEV_A, connId: conn(1), rev: 1, prefs: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' }, pinnedLocations: [SHA('a')] } },
      { principal: HUMAN, deviceId: DEV_A, connId: conn(2), rev: 2, prefs: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' }, pinnedLocations: [SHA('a')], motion: 'reduced' } },
      { principal: HUMAN, deviceId: DEV_A, connId: conn(1), rev: 3, prefs: { motion: 'reduced', modelByFolder: { [FOLDER]: 'sonnet' } } },
    ]);
    expect(t.ids).toEqual([{ connId: conn(1), deviceId: DEV_A }, { connId: conn(2), deviceId: DEV_A }, { connId: conn(1), deviceId: DEV_A }]);
    for (const w of t.written) {
      expect(w.kind).toBe('config.prefs');
      expect(validateKindPayload('config.prefs', w.payload)).toEqual([]);
    }
    expect(validateAuthPrefs(t.prefs.forDevice(DEV_A))).toEqual([]);
  });

  it('a request that changes nothing writes no row; two requests on the same base cannot both pass', async () => {
    const t = rig();
    await t.prefs.request(asker(), { base: 0, set: { theme: 'night' } });
    expect(await t.prefs.request(asker(), { base: 1, set: { theme: 'night' } })).toEqual({ rev: 1, values: { theme: 'night' }, changed: false });
    expect(await t.prefs.request(asker(), { base: 1, set: { motion: null } })).toMatchObject({ rev: 1, changed: false });
    expect(t.written.length).toBe(1);
    const both = await Promise.allSettled([t.prefs.request(asker(), { base: 1, set: { theme: 'day' } }), t.prefs.request(asker(DEV_A, { connId: conn(2) }), { base: 1, set: { theme: 'auto' } })]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((both[1] as PromiseRejectedResult).reason).toMatchObject({ refusal: { code: 'BAD_REQUEST', data: { reason: 'stale-base', rev: 2 } } });
    expect(t.written.length).toBe(2);
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 2, values: { theme: 'day' } });
  });

  it('two devices keep separate preferences, and a replay of the rows rebuilds each byte for byte', async () => {
    const t = rig();
    await t.prefs.request(asker(DEV_A), { base: 0, set: { theme: 'night', layout: { name: 'Focus', visible: { sessions: true, transcript: true, stack: false, workshop: false }, stackWide: false, workshop: 'footer' } } });
    await t.prefs.request(asker(DEV_B, { connId: conn(2) }), { base: 0, set: { theme: 'day', voicePreset: 'pieces' } });
    await t.prefs.request(asker(DEV_A), { base: 1, set: { composerTall: true } });
    expect(t.prefs.forDevice(DEV_A)).toMatchObject({ rev: 2, values: { theme: 'night', composerTall: true } });
    expect(t.prefs.forDevice(DEV_B)).toEqual({ rev: 1, values: { theme: 'day', voicePreset: 'pieces' } });
    expect(t.prefs.forDevice('dev:abcdefgh/mac-3')).toEqual({ rev: 0, values: {} });
    const again = rig();
    again.prefs.seed(t.written);
    for (const d of [DEV_A, DEV_B]) expect(canonicalJson(again.prefs.forDevice(d))).toBe(canonicalJson(t.prefs.forDevice(d)));
    // the replayed fold takes the next write at the replayed rev
    expect(await again.prefs.request(asker(DEV_B), { base: 1, set: { theme: null } })).toEqual({ rev: 2, values: { voicePreset: 'pieces' }, changed: true });
  });

  it('only the kernel\'s own, well-formed config.prefs rows are folded; what forDevice returns is a copy', async () => {
    const t = rig();
    const row = { principal: HUMAN, deviceId: DEV_A, connId: conn(1), rev: 1, prefs: { theme: 'night' } };
    t.prefs.observe({ kind: 'config.prefs', principal: HUMAN, payload: row }); // not the kernel's
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, payload: { ...row, prefs: { theme: 'sepia' } } });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, payload: { ...row, prefs: { fontSize: 12 } } });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, payload: { note: 'an older test row' } });
    t.prefs.observe({ kind: 'session.renamed', principal: KERNEL, payload: row });
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 0, values: {} });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, payload: row });
    const got = t.prefs.forDevice(DEV_A);
    (got.values as Record<string, unknown>).theme = 'day';
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 1, values: { theme: 'night' } });
    expect(CONFIG_PREFS_SEED_KINDS).toEqual(['config.prefs']);
    expect(CONFIG_PREFS_DEVICES_CAP).toBe(1024);
  });

  it(`the rate cap is the DEVICE's: the ${PREFS_WRITES_PER_MINUTE + 1}st write in a minute is refused and writes no row, on any connection of that device; another device and a later minute are not`, async () => {
    const t = rig();
    const themes = ['day', 'night'];
    for (let i = 0; i < PREFS_WRITES_PER_MINUTE; i++) {
      t.clock.t += 100;
      expect(await t.prefs.request(asker(), { base: i, set: { theme: themes[i % 2] } })).toMatchObject({ rev: i + 1, changed: true });
    }
    expect(t.written.length).toBe(PREFS_WRITES_PER_MINUTE);
    const r = await refusal(t.prefs.request(asker(), { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'auto' } }));
    expect(r).toMatchObject({ code: 'BAD_REQUEST', reason: 'rate-limited' });
    expect(r.data.retryAfterMs).toBe(60_000 - (PREFS_WRITES_PER_MINUTE - 1) * 100);
    // reconnecting does NOT reset it: the same device on a new connection is refused too
    expect(await refusal(t.prefs.request(asker(DEV_A, { connId: conn(2) }), { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'auto' } }))).toMatchObject({ code: 'BAD_REQUEST', reason: 'rate-limited' });
    expect(t.written.length).toBe(PREFS_WRITES_PER_MINUTE);
    expect(t.prefs.forDevice(DEV_A).rev).toBe(PREFS_WRITES_PER_MINUTE);
    // another device is not held back by it
    expect(await t.prefs.request(asker(DEV_B, { connId: conn(3) }), { base: 0, set: { theme: 'auto' } })).toMatchObject({ rev: 1, changed: true });
    // and a minute after its first write the device writes again
    t.clock.t += 60_000;
    expect(await t.prefs.request(asker(DEV_A, { connId: conn(2) }), { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'auto' } })).toMatchObject({ changed: true });
  });

  it(`the hourly bound: ${CONFIG_PREFS_WRITES_PER_HOUR} writes an hour per device, whatever the pace; retryAfterMs names the window that is full`, async () => {
    const t = rig();
    let rev = 0;
    const write = (connId = conn(1)) => t.prefs.request(asker(DEV_A, { connId }), { base: rev, set: { pastOpen: rev % 2 === 0 } }).then((x) => void (rev = x.rev));
    // 10 s apart: never more than 6 a minute, so only the hour can stop it
    const start = t.clock.t;
    for (let i = 0; i < CONFIG_PREFS_WRITES_PER_HOUR; i++) {
      await write(conn(1 + (i % 7))); // across seven connections: one device, one cap
      t.clock.t += 10_000;
    }
    expect(t.written.length).toBe(CONFIG_PREFS_WRITES_PER_HOUR);
    const r = await refusal(write());
    expect(r).toMatchObject({ code: 'BAD_REQUEST', reason: 'rate-limited' });
    expect(r.data.retryAfterMs).toBe(CONFIG_PREFS_HOUR_WINDOW_MS - (t.clock.t - start));
    expect(t.written.length).toBe(CONFIG_PREFS_WRITES_PER_HOUR);
    // when the first write leaves the hour, exactly one more is taken
    t.clock.t = start + CONFIG_PREFS_HOUR_WINDOW_MS;
    await write();
    expect(await refusal(write())).toMatchObject({ reason: 'rate-limited' });
    expect(t.written.length).toBe(CONFIG_PREFS_WRITES_PER_HOUR + 1);
  });

  it('G-PRF-05 lookHint: day or night for a device whose stored theme is one; auto, no stored prefs and an evicted device give null', async () => {
    const t = rig();
    expect(t.prefs.lookHint(DEV_A)).toBeNull(); // nothing stored
    await t.prefs.request(asker(DEV_A), { base: 0, set: { theme: 'day', motion: 'reduced' } });
    await t.prefs.request(asker(DEV_B, { connId: conn(2) }), { base: 0, set: { theme: 'night' } });
    expect([t.prefs.lookHint(DEV_A), t.prefs.lookHint(DEV_B), t.prefs.lookHint('dev:abcdefgh/mac-3')]).toEqual(['day', 'night', null]);
    await t.prefs.request(asker(DEV_A), { base: 1, set: { theme: 'auto' } });
    expect(t.prefs.lookHint(DEV_A)).toBeNull(); // auto: the page's OS guess is the right first frame
    await t.prefs.request(asker(DEV_A), { base: 2, set: { theme: null } });
    expect(t.prefs.lookHint(DEV_A)).toBeNull(); // reset: nothing stored for the key
    expect(t.prefs.forDevice(DEV_A).values).toEqual({ motion: 'reduced' });
    expect(t.prefs.lookHint(DEV_B)).toBe('night'); // another device's own
    // a replay gives the same hints
    const again = rig().prefs;
    again.seed(t.written);
    expect([again.lookHint(DEV_A), again.lookHint(DEV_B)]).toEqual([null, 'night']);
    // a device that fell out of the bounded fold reads as nothing stored
    for (let i = 0; i < CONFIG_PREFS_DEVICES_CAP; i++) again.observe({ kind: 'config.prefs', principal: KERNEL, payload: { principal: HUMAN, deviceId: `dev:abcdefgh/fill-${i}`, connId: conn(1), rev: 1, prefs: { theme: 'day' } } });
    expect(again.lookHint(DEV_B)).toBeNull();
    expect(again.lookHint(`dev:abcdefgh/fill-${CONFIG_PREFS_DEVICES_CAP - 1}`)).toBe('day');
    // reading a hint writes nothing
    expect(t.written.length).toBe(4);
  });

  it('the fold never goes backwards and never takes a row for another device than its envelope names', () => {
    const t = rig();
    const row = (deviceId: string, rev: number, theme: string) => ({ principal: HUMAN, deviceId, connId: conn(1), rev, prefs: { theme } });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_A, payload: row(DEV_A, 2, 'night') });
    // a lower or equal rev is ignored
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_A, payload: row(DEV_A, 1, 'day') });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_A, payload: row(DEV_A, 2, 'auto') });
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 2, values: { theme: 'night' } });
    // the envelope says device B wrote it, the payload says device A: ignored for both
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_B, payload: row(DEV_A, 3, 'day') });
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 2, values: { theme: 'night' } });
    expect(t.prefs.forDevice(DEV_B)).toEqual({ rev: 0, values: {} });
    // a higher rev whose envelope agrees (or gives no device) is taken
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_A, payload: row(DEV_A, 3, 'day') });
    t.prefs.observe({ kind: 'config.prefs', principal: KERNEL, payload: row(DEV_A, 4, 'auto') });
    expect(t.prefs.forDevice(DEV_A)).toEqual({ rev: 4, values: { theme: 'auto' } });
  });
});

/* ── the dispatcher: every caller class and credential ─────────────────────── */

type Who = { kind: 'human' | 'agent' | 'session' | 'mod' | 'voice'; credential?: 'device' | 'gui'; deviceId?: string | null; features?: string[] } | { kind: 'readToken' };

function dispatchRig() {
  const t = rig();
  const status = { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial' as const, source: 'test' }), root: () => ({ state: 'dev-test' as const, rootKeyId: null }) };
  const d = createKernelDispatcher({
    authenticator: {
      now: () => Date.now(),
      checkToken: () => ({ ok: true }),
      authenticate: (s: Record<string, unknown>, p: { who: Who }) => {
        s.phase = 'authenticated';
        s.principal = HUMAN;
        if (p.who.kind === 'readToken') {
          Object.assign(s, { credential: 'read-token', tokenId: 'rtk:T', tokenExpiresAtMs: Date.now() + 60_000, features: ['prefs'] });
          return { ok: true, credential: 'read-token', principal: HUMAN, tokenId: 'rtk:T', expiresAt: new Date(Date.now() + 60_000).toISOString() };
        }
        const deviceId = p.who.deviceId === null ? undefined : (p.who.deviceId ?? DEV_A);
        Object.assign(s, { principalKind: p.who.kind, credential: p.who.credential ?? 'device', features: p.who.features ?? ['prefs'], ...(p.who.credential === 'gui' ? { openedByApp: false } : {}) }, deviceId ? { deviceId } : {});
        if (p.who.credential === 'gui') return { ok: true, credential: 'gui', principal: HUMAN, deviceId, via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
        return { ok: true, credential: 'device', principal: HUMAN, principalKind: p.who.kind, deviceId, keyId: 'k' };
      },
    } as never,
    status,
    log: async () => undefined,
    requests: { modeSet: async () => ({}), status: () => ({}), prefs: { request: (a, payload) => t.prefs.request(a, payload), forDevice: (deviceId) => t.prefs.forDevice(deviceId) } },
  });
  let n = 0;
  const connect = async (who: Who) => {
    const ctx = { connId: conn(++n), closed: false, close() {}, authenticated() {}, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
    d.onConnect(ctx as never);
    const auth = (await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who } }, ctx as never)) as Record<string, unknown>;
    const call = (method: string, params: unknown = {}) => d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method, params }, ctx as never);
    return { auth, call, connId: ctx.connId, close: () => d.onDisconnect(ctx as never) };
  };
  return { ...t, connect };
}

describe('#config-prefs at the dispatcher (G-PRF-02, the auth result)', () => {
  const write = { kind: CONFIG_PREFS_REQUEST, payload: { base: 0, set: { theme: 'night' } } };

  it('only the human on a gui or device credential is served; every other class and a read token is refused and nothing is written', async () => {
    const r = dispatchRig();
    for (const kind of ['agent', 'mod', 'voice'] as const) {
      const c = await r.connect({ kind });
      expect(c.auth, kind).not.toHaveProperty('prefs');
      expect(await refusal(c.call('log.append', write) as Promise<unknown>), kind).toMatchObject({ code: 'FORBIDDEN', reason: 'kernel-owned' });
    }
    for (const who of [{ kind: 'session' }, { kind: 'readToken' }] as Who[]) {
      const c = await r.connect(who);
      expect(c.auth, who.kind).not.toHaveProperty('prefs');
      expect(await refusal(c.call('log.append', write) as Promise<unknown>), who.kind).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    }
    const noDevice = await r.connect({ kind: 'human', credential: 'gui', deviceId: null });
    expect(noDevice.auth).not.toHaveProperty('prefs');
    expect(await refusal(noDevice.call('log.append', write) as Promise<unknown>)).toMatchObject({ code: 'FORBIDDEN', reason: 'no-device' });
    const h = await r.connect({ kind: 'human', credential: 'gui' });
    expect(await refusal(h.call('log.append', { ...write, deviceId: DEV_B }) as Promise<unknown>)).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params' });
    expect(await refusal(h.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: 0, set: { theme: 'sepia' } } }) as Promise<unknown>)).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params' });
    expect(await refusal(h.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: 9, set: { theme: 'night' } } }) as Promise<unknown>)).toMatchObject({ code: 'BAD_REQUEST', reason: 'stale-base' });
    expect(r.written).toEqual([]);
  });

  it('the write is stamped from the connection (never from params), and the auth result carries the caller\'s own device only', async () => {
    const r = dispatchRig();
    const a1 = await r.connect({ kind: 'human', credential: 'gui', deviceId: DEV_A });
    expect(a1.auth.prefs).toEqual({ rev: 0, values: {} });
    expect(await a1.call('log.append', write)).toEqual({ rev: 1, values: { theme: 'night' }, changed: true });
    expect(r.written.map((w) => w.payload)).toEqual([{ principal: HUMAN, deviceId: DEV_A, connId: a1.connId, rev: 1, prefs: { theme: 'night' } }]);
    const b = await r.connect({ kind: 'human', credential: 'device', deviceId: DEV_B });
    expect(b.auth.prefs).toEqual({ rev: 0, values: {} }); // never device A's
    expect(await b.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: 0, set: { theme: 'day', modelLast: 'sonnet' } } })).toMatchObject({ rev: 1, changed: true });
    const a2 = await r.connect({ kind: 'human', credential: 'device', deviceId: DEV_A });
    expect(a2.auth.prefs).toEqual({ rev: 1, values: { theme: 'night' } });
    expect((await r.connect({ kind: 'human', credential: 'gui', deviceId: DEV_B })).auth.prefs).toEqual({ rev: 1, values: { theme: 'day', modelLast: 'sonnet' } });
    // a client that did not negotiate the hello feature gets the auth result it always got
    const old = await r.connect({ kind: 'human', credential: 'gui', deviceId: DEV_A, features: ['journal.cursor'] });
    expect(old.auth).toEqual({ guiToken: 'g', principal: HUMAN, connId: old.connId });
    expect(SERVER_FEATURES).toContain('prefs');
  });

  it('reconnecting does not reset the rate cap: it is the device\'s', async () => {
    const r = dispatchRig();
    const c = await r.connect({ kind: 'human', credential: 'gui' });
    for (let i = 0; i < PREFS_WRITES_PER_MINUTE; i++) await c.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: i, set: { pastOpen: i % 2 === 0 } } });
    expect(await refusal(c.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'day' } } }) as Promise<unknown>)).toMatchObject({ code: 'BAD_REQUEST', reason: 'rate-limited' });
    expect(r.written.length).toBe(PREFS_WRITES_PER_MINUTE);
    c.close();
    for (const credential of ['gui', 'device'] as const) {
      const again = await r.connect({ kind: 'human', credential });
      expect(again.auth.prefs).toMatchObject({ rev: PREFS_WRITES_PER_MINUTE });
      expect(await refusal(again.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'day' } } }) as Promise<unknown>), credential).toMatchObject({ code: 'BAD_REQUEST', reason: 'rate-limited' });
      again.close();
    }
    expect(r.written.length).toBe(PREFS_WRITES_PER_MINUTE);
    // another device writes; a minute later so does the first
    const other = await r.connect({ kind: 'human', credential: 'gui', deviceId: DEV_B });
    expect(await other.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: 0, set: { theme: 'day' } } })).toMatchObject({ changed: true });
    r.clock.t += 60_000;
    const later = await r.connect({ kind: 'human', credential: 'gui' });
    expect(await later.call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base: PREFS_WRITES_PER_MINUTE, set: { theme: 'day' } } })).toMatchObject({ changed: true });
  });
});

/* ── real GUI connections: two devices, a second tab, a restart ────────────── */

const CHILD = path.join(PKG_ROOT, 'dist', 'transport', 'gnomon-web.js');
const device = (deviceId: string, n: number) => ({ connId: conn(90 + n), phase: 'authenticated' as const, credential: 'device' as const, principalKind: 'human' as const, principal: HUMAN, deviceId });
type Frame = { id?: number; result?: Record<string, unknown>; error?: { data?: { code?: string; data?: { reason?: string } } }; method?: string; params?: { subscription?: string; row?: { event?: EventV1 } } };

/** The real dispatcher behind the real `gnomon-web` child, over a real kernel log and its subscription hub. */
function kernelRig(home: string, signer: SoftwareEd25519Signer, resume?: { token: string; deviceId: string }) {
  const log: KernelLog = openKernelLog({ home, kernelPrincipal: KERNEL, signer });
  const hub = new SubscriptionHub({ log });
  const prefs = new ConfigPrefs({ kernelPrincipal: KERNEL, append: (kind, payload, ids) => log.append({ kind, principal: KERNEL, payload: { ...payload }, connId: ids.connId, deviceId: ids.deviceId }).then(() => undefined) });
  // boot, as the daemon does it: seed from the log, then follow every commit
  const seed: PrefsRow[] = [];
  for (const v of log.read({ reader: { class: 'human' }, kinds: CONFIG_PREFS_SEED_KINDS })) if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, ...(v.event.deviceId ? { deviceId: v.event.deviceId } : {}), payload: v.event.payload });
  prefs.seed(seed);
  log.onCommit((e) => prefs.observe(e));
  const trust = new UnprovisionedRootAuthority();
  /** every row the web endpoint asked the log to write (socket.* kinds) */
  const endpointRows: unknown[] = [];
  let ep!: WebEndpoint;
  ep = createWebEndpointForTest(
    {
      home,
      kernelPublicKeyPem: signer.publicKeyPem,
      scriptPath: CHILD,
      log: async (kind, payload, ids) => void endpointRows.push({ kind, payload, ids }),
      // as the daemon wires it: the fold's second reader, for the launch grant of the device's own launch
      launchLook: (deviceId) => prefs.lookHint(deviceId),
      // #gui-resume: the page that was open across the restart reattaches once with its resume token, as its device
      ...(resume ? { resume: new ResumeGate({ record: resumeRecordOf(resume.token, { principal: HUMAN, deviceId: resume.deviceId, ns: 'abcdefgh', openedByApp: false }, Date.now()), ns: 'abcdefgh', isHumanDevice: (p, d) => p === HUMAN && d === resume.deviceId }) } : {}),
      dispatcher: (endpointPath, web) =>
        createKernelDispatcher({
          authenticator: new SocketAuthenticator({ home, endpointPath, kernelSigner: signer, trust }),
          web,
          reads: { log, hub },
          log: async () => undefined,
          status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: signer.keyId, custody: 'partial', source: 'test' }), root: () => ({ state: 'unprovisioned', rootKeyId: null }), web: () => ep.status() },
          requests: { modeSet: async () => ({}), status: () => ({}), prefs: { request: (a, payload) => prefs.request(a, payload), forDevice: (deviceId) => prefs.forDevice(deviceId) } },
        }),
    },
    {},
  );
  let launches = 0;
  /** One GUI page: its own launch token, minted for `deviceId`'s device connection. */
  const gui = async (deviceId: string, features: string[] = ['journal.cursor', 'prefs'], resumeToken?: string) => {
    // a resumed page holds no launch token: it reconnects to the endpoint that is already up (deviceId is unused)
    const grant = resumeToken === undefined ? await ep.requestLaunch(device(deviceId, ++launches)) : { port: ep.port, launchToken: '' };
    const ws: RawWs = await wsConnect(grant.port);
    cleanups.push(() => ws.end());
    ws.sendJson(rpc(1, 'hello', { ...HELLO('browser'), features }));
    const hello = ((await ws.nextJson()) as Frame).result as { features: string[] };
    ws.sendJson(rpc(2, 'auth', resumeToken === undefined ? { launchToken: grant.launchToken } : { resumeToken }));
    const auth = ((await ws.nextJson()) as Frame).result as { connId: string; principal: string; guiToken: string; prefs?: { rev: number; values: Record<string, unknown> } };
    let id = 10;
    const pushed: Frame[] = [];
    /** the reply to one call; `event` notifications that arrive meanwhile are kept in `pushed` */
    const call = async (method: string, params: unknown): Promise<Frame> => {
      const mine = ++id;
      ws.sendJson(rpc(mine, method, params));
      for (;;) {
        const f = (await ws.nextJson()) as Frame;
        if (f.id === mine) return f;
        pushed.push(f);
      }
    };
    const nextEvent = async (): Promise<EventV1> => {
      for (;;) {
        const f = pushed.shift() ?? ((await ws.nextJson()) as Frame);
        if (f.method === 'event' && f.params?.row?.event) return f.params.row.event;
      }
    };
    const write = (base: number, set: Record<string, unknown>) => call('log.append', { kind: CONFIG_PREFS_REQUEST, payload: { base, set } });
    return { ws, hello, auth, call, write, nextEvent };
  };
  const rows = (): EventV1[] => [...log.read({ reader: { class: 'human' }, kinds: ['config.prefs'] })].flatMap((v) => (v.view === 'full' ? [v.event] : []));
  const stop = async (): Promise<void> => {
    await ep.stop('test');
    hub.close();
    await log.close();
  };
  /** A launch grant for `deviceId`'s device connection, as `gnomon` or Gnomon.app would ask for one. */
  const launch = (deviceId: string) => ep.requestLaunch(device(deviceId, ++launches));
  return { log, gui, rows, stop, launch, endpointRows, status: () => ep.status(), port: () => ep.port };
}

describe('#config-prefs over real GUI connections (G-PRF-03)', () => {
  it('a gui connection carries its launching device; two devices stay separate; a second tab follows the row; every row is kernel-signed; a restart rebuilds each', async () => {
    const t = tempHome('gp-');
    cleanups.push(t.cleanup);
    mkdirSync(t.home, { recursive: true, mode: 0o700 });
    const signer = SoftwareEd25519Signer.generate('kernel');
    let k = kernelRig(t.home, signer);
    let stopped = false;
    cleanups.push(() => (stopped ? undefined : k.stop()));

    const a1 = await k.gui(DEV_A);
    expect(a1.hello.features).toEqual(['journal.cursor', 'prefs']);
    expect(a1.auth.prefs).toEqual({ rev: 0, values: {} });
    // the second tab of device A follows config.prefs rows (the existing log.read follow of a gui connection)
    const a2 = await k.gui(DEV_A);
    expect((await a2.call('log.read', { follow: true, kinds: ['config.prefs'] })).result).toHaveProperty('subscription');
    const b = await k.gui(DEV_B);

    expect((await a1.write(0, { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' } })).result).toEqual({ rev: 1, values: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' } }, changed: true });
    const seen = await a2.nextEvent();
    expect(seen).toMatchObject({ kind: 'config.prefs', principal: KERNEL, deviceId: DEV_A, connId: a1.auth.connId, payload: { principal: HUMAN, deviceId: DEV_A, connId: a1.auth.connId, rev: 1, prefs: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' } } } });
    // the second tab writes on the rev it just saw; the first tab's old base is now stale
    expect((await a2.write(1, { motion: 'reduced' })).result).toMatchObject({ rev: 2, changed: true });
    expect((await a1.write(1, { theme: 'day' })).error?.data).toMatchObject({ code: 'BAD_REQUEST', data: { reason: 'stale-base', rev: 2 } });
    // device B has its own object and its own revs
    expect(b.auth.prefs).toEqual({ rev: 0, values: {} });
    expect((await b.write(0, { theme: 'day' })).result).toEqual({ rev: 1, values: { theme: 'day' }, changed: true });
    expect((await b.write(1, { fontSize: 12 })).error?.data).toMatchObject({ code: 'BAD_REQUEST', data: { reason: 'bad-params' } });
    // a page that did not offer the feature gets no prefs in its auth result
    const old = await k.gui(DEV_A, ['journal.cursor']);
    expect(old.hello.features).toEqual(['journal.cursor']);
    expect(Object.keys(old.auth).sort()).toEqual(['connId', 'guiToken', 'principal']);

    const rows = k.rows();
    expect(rows.map((e) => [e.deviceId, e.connId, (e.payload as { rev: number }).rev])).toEqual([[DEV_A, a1.auth.connId, 1], [DEV_A, a2.auth.connId, 2], [DEV_B, b.auth.connId, 1]]);
    for (const e of rows) {
      expect(e.principal).toBe(KERNEL); // kernel-signed: the page holds no device key
      expect(e.keyId).toBe(signer.keyId);
      expect(typeof e.sig).toBe('string');
      const p = e.payload as { principal: string; deviceId: string; connId: string };
      expect([p.principal, p.deviceId, p.connId]).toEqual([HUMAN, e.deviceId, e.connId]);
      expect(validateKindPayload('config.prefs', e.payload)).toEqual([]);
    }
    expect(await k.log.verify()).toMatchObject({ ok: true });

    // a kernel restart: a new endpoint (a new port, so a new origin) over the same log
    await k.stop();
    stopped = true;
    k = kernelRig(t.home, signer);
    stopped = false;
    const a3 = await k.gui(DEV_A);
    expect(a3.auth.prefs).toEqual({ rev: 2, values: { theme: 'night', modelByFolder: { [FOLDER]: 'sonnet' }, motion: 'reduced' } });
    expect((await k.gui(DEV_B)).auth.prefs).toEqual({ rev: 1, values: { theme: 'day' } });
    expect((await a3.write(2, { theme: null })).result).toEqual({ rev: 3, values: { modelByFolder: { [FOLDER]: 'sonnet' }, motion: 'reduced' }, changed: true });
    expect(k.rows().length).toBe(4);
  }, 60_000);

  it('G-PRF-05: a launch for a device whose stored theme is day or night carries the look in its URL, after a restart too; auto and no stored prefs carry none; the look is in no row and not in status', async () => {
    const t = tempHome('gl-');
    cleanups.push(t.cleanup);
    mkdirSync(t.home, { recursive: true, mode: 0o700 });
    const signer = SoftwareEd25519Signer.generate('kernel');
    let k = kernelRig(t.home, signer);
    let stopped = false;
    cleanups.push(() => (stopped ? undefined : k.stop()));
    const PLAIN = /^http:\/\/127\.0\.0\.1:\d+\/#launch=[A-Za-z0-9_-]{43}&k=[A-Za-z0-9_-]+$/;
    const hinted = (look: string): RegExp => new RegExp(`^http://127\\.0\\.0\\.1:\\d+/#launch=[A-Za-z0-9_-]{43}&k=[A-Za-z0-9_-]+&look=${look}$`);

    expect((await k.launch(DEV_A)).url).toMatch(PLAIN); // nothing stored
    const a = await k.gui(DEV_A);
    expect((await a.write(0, { theme: 'day' })).result).toMatchObject({ rev: 1, changed: true });
    const b = await k.gui(DEV_B);
    expect((await b.write(0, { theme: 'night' })).result).toMatchObject({ rev: 1, changed: true });
    const dayA = await k.launch(DEV_A);
    expect(dayA.url).toMatch(hinted('day'));
    expect(dayA.look).toBe('day');
    expect((await k.launch(DEV_B)).url).toMatch(hinted('night')); // each device's own
    expect((await k.launch('dev:abcdefgh/mac-3')).url).toMatch(PLAIN);
    // the hinted token is an ordinary launch token: it authenticates, and the auth result carries the preferences that win
    const ws = await wsConnect(dayA.port);
    cleanups.push(() => ws.end());
    ws.sendJson(rpc(1, 'hello', { ...HELLO('browser'), features: ['prefs'] }));
    await ws.nextJson();
    ws.sendJson(rpc(2, 'auth', { launchToken: dayA.launchToken }));
    expect(((await ws.nextJson()) as Frame).result).toMatchObject({ prefs: { rev: 1, values: { theme: 'day' } } });

    // the kernel restarts: a new port, the same log
    const portBefore = k.port();
    await k.stop();
    stopped = true;
    k = kernelRig(t.home, signer);
    stopped = false;
    const afterA = await k.launch(DEV_A);
    expect(afterA.port).not.toBe(portBefore);
    expect(afterA.url).toMatch(hinted('day'));
    expect((await k.launch(DEV_B)).url).toMatch(hinted('night'));
    // the person picks auto: the next launch carries no look
    const a2 = await k.gui(DEV_A);
    expect((await a2.write(1, { theme: 'auto' })).result).toMatchObject({ rev: 2, changed: true });
    const autoA = await k.launch(DEV_A);
    expect(autoA.url).toMatch(PLAIN);
    expect('look' in autoA).toBe(false);

    // the look is in no row: not in the kernel log (every kind) and not in a row the endpoint wrote; not in status
    await new Promise((r) => setTimeout(r, 200));
    const all = [...k.log.read({ reader: { class: 'human' } })].flatMap((v) => (v.view === 'full' ? [v.event] : []));
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(all.map((e) => e.kind).filter((kind) => kind !== 'config.prefs')).toEqual([]); // this rig's log holds only the preference rows (the person's own choice)
    expect(JSON.stringify(all)).not.toMatch(/look/i);
    expect(k.endpointRows.length).toBeGreaterThan(0);
    expect(JSON.stringify(k.endpointRows)).not.toMatch(/look|"day"|"night"|=day|=night/i);
    expect(JSON.stringify(k.status())).not.toMatch(/look|"day"|"night"/i);
    expect(await k.log.verify()).toMatchObject({ ok: true });
  }, 60_000);

  it('a gui connection made through RESUME (not launch) carries its device: it gets that device\'s prefs and its write is stamped with it', async () => {
    const t = tempHome('gr-');
    cleanups.push(t.cleanup);
    mkdirSync(t.home, { recursive: true, mode: 0o700 });
    const signer = SoftwareEd25519Signer.generate('kernel');
    const first = kernelRig(t.home, signer);
    let firstUp = true;
    cleanups.push(() => (firstUp ? first.stop() : undefined));
    expect((await (await first.gui(DEV_A)).write(0, { theme: 'night' })).result).toMatchObject({ rev: 1 });
    expect((await (await first.gui(DEV_B)).write(0, { theme: 'day' })).result).toMatchObject({ rev: 1 });
    await first.stop();
    firstUp = false;

    const token = mintResumeToken();
    const k = kernelRig(t.home, signer, { token, deviceId: DEV_A });
    cleanups.push(() => k.stop());
    await k.gui(DEV_B); // the endpoint is up (a launch for ANOTHER device)
    const resumed = await k.gui('unused', ['journal.cursor', 'prefs'], token);
    expect(resumed.auth.guiToken).toEqual(expect.any(String));
    expect(resumed.auth.prefs).toEqual({ rev: 1, values: { theme: 'night' } }); // device A's, from the resume binding
    expect((await resumed.write(1, { motion: 'reduced' })).result).toEqual({ rev: 2, values: { theme: 'night', motion: 'reduced' }, changed: true });
    const last = k.rows().at(-1)!;
    expect(last).toMatchObject({ principal: KERNEL, deviceId: DEV_A, connId: resumed.auth.connId, payload: { principal: HUMAN, deviceId: DEV_A, connId: resumed.auth.connId, rev: 2 } });
    // the token is single use: a second page with it is refused and gets no prefs
    const ws = await wsConnect(k.port());
    cleanups.push(() => ws.end());
    ws.sendJson(rpc(1, 'hello', { ...HELLO('browser'), features: ['prefs'] }));
    await ws.nextJson();
    ws.sendJson(rpc(2, 'auth', { resumeToken: token }));
    const again = (await ws.nextJson()) as Frame;
    expect(again.result).toBeUndefined();
    expect(again.error?.data?.code).toBe('AUTH');
  }, 60_000);
});
