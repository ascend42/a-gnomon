/**
 * 8.4:app-link (TD-2026-12-25-833; the arc's ONE clientApiId move, contracts first): the pins, the inverse (removing
 * exactly this delta gives back the 8.3:linked-sessions id), the closed rows and asks, the settings table with its
 * ranges and narrowing, the refusals, the byte layouts and their vectors, non-canonical base64, and the closed doors
 * (no verb takes the app kind; a device row can not be an app; app-pair is hand-only).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APP_ALIAS_PATTERN,
  APP_API_ID,
  APP_CLIENT_DESCRIPTOR,
  APP_FRAME,
  APP_KEY_INFO,
  APP_PROTOCOL,
  APP_PROTOCOL_DESCRIPTOR,
  APP_REFUSAL_CODES,
  APP_SETTINGS,
  APP_SETTING_KEYS,
  appSettingClassOf,
  APP_CLIENT_DESCRIPTOR,
  APP_VIEW_LIMITS,
  validateAppView,
  validateAppViewRequest,
  validateAppsSettings,
  validateGuiOpen,
  validateAppsBusy,
  validateAppsNotice,
  validateGuiShow,
  APP_PROTOCOL_NAME_PATTERN,
  APP_REQUEST_METHODS,
  APP_NOTIFICATION_METHODS,
  APP_RPC_ERROR_CODE,
  APP_ERROR_REASONS,
  APP_PAUSED_RETRY_MS,
  appNoSharedProtocolNext,
  validateAppLastPairing,
  validateAppPairDetail,
  appServerKeyId,
  appBase64,
  appClientPreimage,
  appCommit,
  appCommitPreimage,
  appCertPin,
  appFrameLine,
  appFrameNonce,
  appKernelPin,
  appPairingCode,
  appServerKeyId,
  appServerPreimage,
  appSettingAllowed,
  appSettingKeysFor,
  appSettingNoWider,
  appSettingRow,
  appSettingWarned,
  appUnbase64,
  isCanonicalAppBase64,
  CARD_KINDS,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  EVENT_KINDS,
  HUMAN_DEVICE_VERBS,
  ID_PATTERNS,
  KEY_ID_PATTERN,
  KIT_ID,
  KIND_PAYLOADS,
  MOD_ABI_ID,
  PRINCIPAL_KINDS,
  REFUSAL_REASONS,
  RESERVED_HELLO_FEATURES,
  SOCKET_REASON_ROUTES,
  STATUS_RESERVED_FIELDS,
  VERBS,
  computeClientApiId,
  mintId,
  validateKindPayload,
  isId,
} from '../src/index.js';
import { withoutAppLinkDelta, APP_NEW_KINDS, APP_RETIRED_KINDS } from './app-link-delta.js';
import { CLIENT_API_ID_8_2_5, withoutLinkedSessionsDelta } from './linked-sessions-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const U = (c: string) => `01HZZZZZZZZZZZZZZZZZZZZZZ${c}`;
const APP = `app:${U('A')}`;
const OTHER_APP = `app:${U('B')}`;
const HSID = `hsid:v1:${U('C')}`;
const CARD = `card:${U('D')}`;
const LOG = `log:${U('E')}`;
const SHOW = U('F');
/** the app id the descriptor's vectors use (app.ts VECTOR_APP_ID) */
const VECTOR_APP = 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PRINCIPAL = 'p:0123456a/founder';
const ROOT = `gkey-p256:v1:${'a'.repeat(64)}`;
const AT = '2026-12-25T10:00:00.000Z';
const SHOW_ID = U('J');
const CDHASH = 'c'.repeat(40);
const TEAM = 'ABCDE12345';
const pk = (() => {
  const b = new Uint8Array(65);
  b[0] = 4;
  b[1] = 9;
  return appBase64(b);
})();
const GOOD_BINDING = { kind: 'code-signature', teamId: TEAM, identifier: 'com.example.app', profile: 'developer-id' };
const GOOD_GRANT = {
  schemaVersion: 'gnomon-app-grant:v1',
  appId: APP,
  publicKey: pk,
  binding: GOOD_BINDING,
  transport: 'local',
  scopes: ['show', 'view'],
  names: ['branch', 'project', 'title'],
  until: null,
  cardId: CARD,
  createdAt: AT,
  logId: LOG,
};
const GOOD: Record<string, Record<string, unknown>> = {
  'grant.app': { appId: APP, grant: GOOD_GRANT, sig: { signer: ROOT, sig: appBase64(Uint8Array.from([1, 2, 3])) }, by: PRINCIPAL },
  'app.revoked': { appId: APP, reason: 'human', by: PRINCIPAL },
  'app.connected': { appId: APP, cdhash: CDHASH, version: '1.4.0' },
  'app.refused': { appId: APP, why: 'wrong-program' },
  'app.shown': { appId: APP, hsid: HSID },
  'app.settings': { scope: { kind: 'all' }, rev: 3, values: { connect: 'on', names: ['project'], pace: 250 }, by: PRINCIPAL },
  'request.app.pair': { op: 'open', names: ['project'], show: true, until: null },
  'request.app.revoke': { appId: APP },
  'request.app.settings': { scope: { kind: 'app', teamId: TEAM, identifier: 'com.example.app' }, base: 2, set: { connect: 'off' } },
  'request.app.window': { op: 'shown', hsid: HSID, showId: SHOW },
  'request.app.notice': { seen: 'revokes-damaged' },
};
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);
const withField = (kind: string, patch: Record<string, unknown>) => ({ ...GOOD[kind], ...patch });
const withGrant = (patch: Record<string, unknown>) => ({ ...GOOD['grant.app'], grant: { ...GOOD_GRANT, ...patch } });

describe('8.4:app-link: the pins and the one move', () => {
  it('pins: clientApiId moved to sha256:c09fceb4…; kitId and modAbiId did not; the ids file agrees; apps are reserved', () => {
    expect(CLIENT_API_ID).toBe('sha256:56c5620fe2a69a091a71192caa6e4498ce9079878e389f3cca59c075833f6077');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(MOD_ABI_ID).toBe('sha256:fb9bd26ac5577300dee3d6dc9c3dbe1e5927eca0655e976d7f4f372c273d3f66');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
    expect(RESERVED_HELLO_FEATURES).toContain('apps');
    expect(STATUS_RESERVED_FIELDS).toHaveProperty('apps');
  });
  it('pins: the protocol id is sha256:62641be0…, pinned in schemas/app-api.ids.json, and is not an input of clientApiId', () => {
    expect(APP_API_ID).toBe('sha256:c4951eb76962d3ed5b6752f4f875a025200ef6c7e6178c76603273961a96347b');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'app-api.ids.json'), 'utf8'))).toEqual({ appApiId: APP_API_ID });
    expect(APP_PROTOCOL).toBe('gnomon-app:v1');
    expect(CLIENT_API_DESCRIPTOR.apps).toEqual(APP_CLIENT_DESCRIPTOR);
    expect(JSON.stringify(CLIENT_API_DESCRIPTOR)).not.toContain(APP_API_ID);
  });
  it('INVERSE: removing exactly the app-link delta gives back the 8.3:linked-sessions id (sha256:ce3c510f…)', () => {
    expect(computeClientApiId(withoutAppLinkDelta(copy()))).toBe('sha256:ce3c510fc82db2b28c0af83b722954e1c7fac529bc763be4addf8236a0b36179');
    // idempotent: the older inverses run it again
    expect(computeClientApiId(withoutAppLinkDelta(withoutAppLinkDelta(copy())))).toBe('sha256:ce3c510fc82db2b28c0af83b722954e1c7fac529bc763be4addf8236a0b36179');
  });
  it('INVERSE: every older inverse still holds (the chain strips this move first)', () => {
    expect(computeClientApiId(withoutLinkedSessionsDelta(copy()))).toBe(CLIENT_API_ID_8_2_5);
  });
  it('the three retired phase 2 kinds come back only in the inverse', () => {
    expect([...APP_RETIRED_KINDS]).toEqual(['room.post', 'room.read', 'request.room.post']);
    const back = withoutAppLinkDelta(copy());
    expect(back.schemas['event.v1.schema.json']['x-gnomon-kinds']).toEqual(expect.arrayContaining([...APP_RETIRED_KINDS]));
    expect(back.rooms.reserved).toEqual({ kinds: [...APP_RETIRED_KINDS], tools: ['gnomon_room_post', 'gnomon_room_read'] });
  });
});

describe('8.4:app-link: the kinds, the closed doors and the names', () => {
  it('every app kind is kernel-owned, reserved for 8.4:app-link, and has its closed payload', () => {
    for (const k of APP_NEW_KINDS) {
      expect(EVENT_KINDS[k], k).toMatchObject({ owner: 'kernel', reserved: '8.4:app-link' });
      expect(KIND_PAYLOADS[k], k).toBeDefined();
    }
    expect(KIND_PAYLOADS['grant.app']).toEqual(['appId', 'grant', 'sig', 'by']);
    expect(EVENT_KINDS['grant.app']!.sensitivity).toBe('sensitive');
    expect(EVENT_KINDS['app.settings']!.sensitivity).toBe('sensitive');
    expect(EVENT_KINDS['app.refused']!.sensitivity).toBe('sensitive');
  });
  it('all fifteen verbs refuse the app kind (access.app is false)', () => {
    expect(VERBS).toHaveLength(12);
    expect(HUMAN_DEVICE_VERBS).toHaveLength(3);
    for (const v of [...VERBS, ...HUMAN_DEVICE_VERBS]) expect((v.access as Record<string, unknown>).app, v.verb).toBe(false);
  });
  it('a device can not be an app (app is a principal kind a device row never takes; registry.ts refuses it)', () => {
    expect(PRINCIPAL_KINDS).toContain('app');
    expect(isId('app', APP)).toBe(true);
    expect(mintId('app', U('G'))).toBe(`app:${U('G')}`);
  });
  it('app-pair is a card kind, and voice never approves or refuses it', () => {
    expect(CARD_KINDS).toContain('app-pair');
    expect(CLIENT_API_DESCRIPTOR.additiveEnums['card.kind']).toContain('app-pair');
  });
  it('the retired names are not kinds any more', () => {
    for (const k of APP_RETIRED_KINDS) expect(EVENT_KINDS[k]).toBeUndefined();
  });
  it('the descriptor names the protocol, the rows, the asks and the gui.show notification', () => {
    expect(APP_CLIENT_DESCRIPTOR).toMatchObject({ protocol: 'gnomon-app:v1', feature: 'apps', card: { kind: 'app-pair' }, notification: { method: 'gui.show', params: ['showId', 'hsid', 'window', 'openedAt', 'keyboard', 'showWait', 'appWindowApprove', 'app'] } });
    expect(APP_CLIENT_DESCRIPTOR.rows).toEqual(['grant.app', 'app.revoked', 'app.connected', 'app.refused', 'app.shown', 'app.settings']);
    expect(APP_CLIENT_DESCRIPTOR.requests).toEqual(['request.app.pair', 'request.app.revoke', 'request.app.settings', 'request.app.window', 'request.app.notice']);
    expect(APP_CLIENT_DESCRIPTOR.revokeReasons).toEqual(['human', 'replaced', 'not-delivered']);
    expect(APP_CLIENT_DESCRIPTOR.noticeAsk).toMatchObject({ request: 'request.app.notice', seen: ['revokes-damaged'], writes: 'no row', answer: {} });
    expect(APP_PROTOCOL_DESCRIPTOR.frame).toMatchObject({ nonceBytes: 12, tagBytes: 16, maxFrames: 2 ** 24, maxBytes: 64 * 2 ** 30 });
  });
});

describe('8.4:app-link: the rows (section 1.3)', () => {
  it('the good shapes pass', () => {
    for (const k of Object.keys(GOOD)) ok(k, GOOD[k]);
  });
  it('grant.app: every closed field refused when wrong, and each reserved value refused', () => {
    bad('grant.app', { ...GOOD['grant.app'], extra: 1 });
    bad('grant.app', withGrant({ extra: 1 }));
    bad('grant.app', withGrant({ logId: 'log:not-a-ulid' }));
    bad('grant.app', withGrant({ logId: undefined })); // a missing logId
    bad('grant.app', withGrant({ appId: 'app:short' }));
    bad('grant.app', withGrant({ publicKey: appBase64(new Uint8Array(65)) })); // first byte is not 0x04
    bad('grant.app', withGrant({ publicKey: appBase64(new Uint8Array(64).fill(4)) })); // 64 bytes
    bad('grant.app', withGrant({ binding: { ...GOOD_BINDING, kind: 'hardware-key' } })); // reserved
    bad('grant.app', withGrant({ binding: { ...GOOD_BINDING, profile: 'release' } }));
    bad('grant.app', withGrant({ binding: { ...GOOD_BINDING, teamId: 'abcde12345' } }));
    bad('grant.app', withGrant({ binding: { ...GOOD_BINDING, identifier: 'x'.repeat(129) } }));
    bad('grant.app', withGrant({ transport: 'bridge' })); // reserved
    bad('grant.app', withGrant({ scopes: ['view', 'show'] }));
    bad('grant.app', withGrant({ scopes: ['show'] }));
    bad('grant.app', withGrant({ names: ['title', 'branch'] })); // unsorted
    bad('grant.app', withGrant({ names: ['branch', 'branch'] })); // repeated
    bad('grant.app', withGrant({ names: ['secret'] }));
    bad('grant.app', withGrant({ until: 'tomorrow' }));
    bad('grant.app', withGrant({ cardId: 'card:x' }));
    bad('grant.app', withGrant({ createdAt: 'yesterday' }));
    bad('grant.app', { ...GOOD['grant.app'], sig: { signer: 'gkey:v1:' + 'a'.repeat(64), sig: 'AAAA' } }); // not a root key
    bad('grant.app', { ...GOOD['grant.app'], by: 'nobody' });
  });
  it('grant.app: a non-canonical public key or signature is refused (R5)', () => {
    const s = pk; // 88 characters; the last group's low two bits are padding, so flipping one keeps the bytes
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const idx = alphabet.indexOf(s[86]!);
    const nonCanonical = s.slice(0, 86) + alphabet[idx ^ 1]! + s.slice(87);
    expect(appUnbase64(nonCanonical)).toEqual(appUnbase64(s));
    expect(isCanonicalAppBase64(nonCanonical)).toBe(false);
    bad('grant.app', withGrant({ publicKey: nonCanonical }));
    bad('grant.app', { ...GOOD['grant.app'], sig: { signer: ROOT, sig: 'AB==' } }); // decodes to one byte; the canonical form is AA==
  });
  it('app.revoked: replaced has by null; human names a principal; reason is closed', () => {
    ok('app.revoked', { appId: APP, reason: 'replaced', by: null });
    ok('app.revoked', { appId: APP, reason: 'not-delivered', by: null }); // the pairing's grant row landed but the app was not told: revoked, nobody did it
    bad('app.revoked', { appId: APP, reason: 'not-delivered', by: PRINCIPAL });
    bad('app.revoked', { appId: APP, reason: 'replaced', by: PRINCIPAL });
    bad('app.revoked', { appId: APP, reason: 'human', by: null });
    bad('app.revoked', { appId: APP, reason: 'expired', by: PRINCIPAL });
    bad('app.revoked', { appId: 'app:x', reason: 'human', by: PRINCIPAL });
  });
  it('app.connected: cdhash is hex; version is optional single-line text of at most 64 characters', () => {
    ok('app.connected', { appId: APP, cdhash: CDHASH });
    ok('app.connected', { appId: APP, cdhash: 'd'.repeat(64) });
    bad('app.connected', { appId: APP, cdhash: 'C'.repeat(40) });
    bad('app.connected', { appId: APP, cdhash: 'zz' });
    bad('app.connected', withField('app.connected', { version: 'x'.repeat(65) }));
    bad('app.connected', withField('app.connected', { version: 'a\nb' }));
    bad('app.connected', { appId: APP });
  });
  it('app.refused: why is one of the three closed values', () => {
    for (const why of ['wrong-program', 'program-changed', 'development']) ok('app.refused', { appId: APP, why });
    bad('app.refused', { appId: APP, why: 'other' });
  });
  it('app.shown: an hsid and an app', () => {
    bad('app.shown', { appId: APP, hsid: 'hsid:v9:x' });
    bad('app.shown', { appId: 'app:x', hsid: HSID });
  });
  it('app.settings: the whole object of one scope; only that scope may store a key; each value in its range', () => {
    ok('app.settings', { scope: { kind: 'repo', repoKey: `sha256:${'b'.repeat(64)}` }, rev: 0, values: { repoShown: 'off', names: [], endedKeep: 0 }, by: PRINCIPAL });
    bad('app.settings', withField('app.settings', { values: { connect: 'off', names: ['project'], pace: 5 } })); // pace below 16
    bad('app.settings', withField('app.settings', { values: { connect: 'maybe' } }));
    bad('app.settings', withField('app.settings', { values: { pace: 99999 } }));
    bad('app.settings', withField('app.settings', { scope: { kind: 'repo', repoKey: `sha256:${'b'.repeat(64)}` }, values: { connect: 'on' } })); // connect is not a repo key
    bad('app.settings', withField('app.settings', { scope: { kind: 'other' } }));
    bad('app.settings', withField('app.settings', { rev: -1 }));
    bad('app.settings', withField('app.settings', { values: { names: ['title', 'branch'] } })); // unsorted
  });
  it('request.app.pair: close takes no names, show or until; names are a sorted subset; until is ISO or null', () => {
    ok('request.app.pair', { op: 'close' });
    bad('request.app.pair', { op: 'close', names: ['project'] });
    bad('request.app.pair', { op: 'close', show: false });
    bad('request.app.pair', { op: 'open', names: ['bogus'] });
    bad('request.app.pair', { op: 'open', names: ['title', 'branch'] });
    bad('request.app.pair', { op: 'open', until: 'soon' });
    bad('request.app.pair', { op: 'open', show: 'yes' });
    bad('request.app.pair', { op: 'maybe' });
  });
  it('request.app.revoke names an app', () => {
    ok('request.app.revoke', { appId: OTHER_APP });
    bad('request.app.revoke', { appId: 'app:01' });
  });
  it('request.app.settings: a scope, the rev it changes from, and a partial set in that scope', () => {
    ok('request.app.settings', { scope: { kind: 'all' }, base: 0, set: { keepRunning: 'on' } });
    bad('request.app.settings', { scope: { kind: 'all' }, base: 0, set: { pace: 5 } });
    bad('request.app.settings', { scope: { kind: 'all' }, base: -1, set: {} });
    bad('request.app.settings', { scope: { kind: 'app', teamId: TEAM, identifier: 'x' }, base: 0, set: { keepRunning: 'on' } }); // keepRunning is global only
    bad('request.app.settings', { scope: { kind: 'app', teamId: 'bad', identifier: 'x' }, base: 0, set: {} });
  });
  it('request.app.notice: the one value is revokes-damaged, closed; no other key', () => {
    ok('request.app.notice', { seen: 'revokes-damaged' });
    bad('request.app.notice', { seen: 'something-else' });
    bad('request.app.notice', {});
    bad('request.app.notice', { seen: 'revokes-damaged', by: PRINCIPAL });
  });
  it('request.app.window: an answer names its show; open-main names none; the op is closed', () => {
    ok('request.app.window', { op: 'in-use', hsid: HSID, showId: SHOW });
    ok('request.app.window', { op: 'open-main', hsid: HSID });
    bad('request.app.window', { op: 'shown', hsid: HSID });
    bad('request.app.window', { op: 'in-use', hsid: HSID });
    bad('request.app.window', { op: 'open-main', hsid: HSID, showId: SHOW });
    bad('request.app.window', { op: 'shown', hsid: HSID, showId: 'not-a-ulid' });
    bad('request.app.window', { op: 'approve', hsid: HSID });
  });
});

describe('8.4:app-link: the settings table (section 3)', () => {
  it('lists every row of the table, in order', () => {
    expect(APP_SETTING_KEYS).toEqual([
      'connect', 'repoShown', 'names', 'loopSessions', 'removedSessions', 'appShow', 'showWindow', 'showKeyboard', 'appWindowApprove',
      'showWait', 'showRate', 'endedKeep', 'pace', 'sessionsMax', 'pairLife', 'pairWindow', 'pairTries', 'appsMax', 'connsPerApp',
      'signinTime', 'keepRunning', 'devBuilds', 'recordShow', 'recordConnections',
    ]);
  });
  it('every default is in its range, and the scopes match the table', () => {
    for (const row of APP_SETTINGS) expect(appSettingAllowed(row, row.default), row.key).toBe(true);
    expect(appSettingKeysFor('all')).toContain('keepRunning');
    expect(appSettingKeysFor('all')).toContain('pace'); // table: update pace is global and app
    expect(appSettingKeysFor('app')).toContain('pace');
    expect(appSettingKeysFor('app')).not.toContain('pairWindow');
    expect(appSettingKeysFor('repo')).toEqual(['repoShown', 'names', 'loopSessions', 'endedKeep']);
  });
  it('the ranges: section 3\'s normal and warned values, with the warned ones marked', () => {
    expect(appSettingRow('showWait')).toMatchObject({ default: 500, normalMin: 500, normalMax: 3000, warnedMin: 200 });
    expect(appSettingRow('endedKeep')).toMatchObject({ default: 60, normalMax: 1440, warnedMax: 10080 });
    expect(appSettingRow('signinTime')).toMatchObject({ default: 5, normalMin: 2, normalMax: 30, warnedMax: 120 });
    expect(appSettingRow('pairTries')).toMatchObject({ default: 5, normalMin: 1, normalMax: 10, warnedMax: null });
    expect(appSettingRow('showWindow')).toMatchObject({ default: 'small', normal: ['small'], warned: ['main'] });
    expect(appSettingRow('recordShow')).toMatchObject({ default: 'on', normal: ['on'], warned: ['off'] });
    expect(appSettingAllowed(appSettingRow('pace')!, 16)).toBe(true);
    expect(appSettingAllowed(appSettingRow('pace')!, 15)).toBe(false);
    expect(appSettingAllowed(appSettingRow('sessionsMax')!, 4097)).toBe(false);
    expect(appSettingWarned(appSettingRow('pace')!, 16)).toBe(true);
    expect(appSettingWarned(appSettingRow('pace')!, 250)).toBe(false);
    expect(appSettingWarned(appSettingRow('showKeyboard')!, 'on')).toBe(true);
    expect(appSettingAllowed(appSettingRow('showKeyboard')!, 'on')).toBe(true);
  });
  it('pair life: whole days from 1 to 365, until-disconnected, or never; nothing else', () => {
    const row = appSettingRow('pairLife')!;
    for (const v of [1, 365, 'until-disconnected']) expect(appSettingAllowed(row, v), String(v)).toBe(true);
    for (const v of [0, 366, 1.5, 'forever', 'never', null]) expect(appSettingAllowed(row, v), String(v)).toBe(false);
  });
  it('narrowing: less access, a smaller number, a slower pace, a longer press delay, logging on', () => {
    expect(appSettingNoWider('connect', 'off', 'on')).toBe(true);
    expect(appSettingNoWider('connect', 'on', 'off')).toBe(false);
    expect(appSettingNoWider('showRate', 1, 6)).toBe(true);
    expect(appSettingNoWider('showRate', 600, 6)).toBe(false);
    expect(appSettingNoWider('pace', 5000, 250)).toBe(true); // slower is narrower
    expect(appSettingNoWider('showWait', 3000, 500)).toBe(true); // a longer wait is narrower
    expect(appSettingNoWider('recordShow', 'on', 'off')).toBe(true); // logging on is narrower
    expect(appSettingNoWider('names', ['project'], ['branch', 'project', 'title'])).toBe(true);
    expect(appSettingNoWider('names', ['title'], ['project'])).toBe(false);
    expect(appSettingNoWider('pairLife', 1, 'until-disconnected')).toBe(true);
    expect(appSettingNoWider('pairLife', 'until-disconnected', 365)).toBe(false);
  });
});

describe('8.4:app-link: refusals and the socket door', () => {
  it('the five human-side refusals are closed, with their codes', () => {
    expect(APP_REFUSAL_CODES).toEqual({
      'app-pairing-busy': 'BAD_REQUEST', 'app-limit': 'BAD_REQUEST', 'app-above-grant': 'FORBIDDEN', 'app-unavailable': 'UNSUPPORTED', 'app-window': 'FORBIDDEN',
    });
    for (const r of Object.keys(APP_REFUSAL_CODES)) expect(REFUSAL_REASONS).toContain(r);
  });
  it('a kind of app on the main socket is refused as AUTH on the transport gate', () => {
    expect(SOCKET_REASON_ROUTES['app-not-client']).toEqual({ code: 'AUTH', gate: 'transport' });
  });
});

describe('8.4:app-link: the byte layouts (section 2.2 and 2.3), pure and pinned by vectors', () => {
  it('the commit preimage: domain, mode, clientEphemeral and subject, joined by newlines, no final newline', () => {
    expect(appCommitPreimage('auth', 'BBBB', APP)).toBe(`gnomon:app-commit:v1\nauth\nBBBB\n${APP}`);
    expect(appCommit('pair', 'BBBB', pk)).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });
  it('the server preimage S and the client preimage A', () => {
    const serverKeyId = appServerKeyId('kernel-key-text');
    expect(serverKeyId).toMatch(KEY_ID_PATTERN);
    const pin = appCertPin(new Uint8Array(65).fill(7));
    expect(pin).toMatch(/^cert:sha256:[0-9a-f]{64}$/);
    expect(appKernelPin(serverKeyId)).toBe(`kernel:${serverKeyId}`);
    const S = appServerPreimage({ protocol: APP_PROTOCOL, offered: [APP_PROTOCOL], mode: 'auth', commit: 'X', serverEphemeral: 'CCCC', serverKeyId, pin });
    expect(S.split('\n')).toEqual(['gnomon:app-server:v1', 'gnomon-app:v1', 'gnomon-app:v1', 'auth', 'X', 'CCCC', serverKeyId, pin]);
    const A = appClientPreimage('pair', S, 'BBBB', pk);
    expect(A.split('\n')[0]).toBe('gnomon:app-pair:v1');
    expect(A.split('\n')[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(appClientPreimage('auth', S, 'BBBB', APP).split('\n')[0]).toBe('gnomon:app-auth:v1');
  });
  it('the key info strings, the pairing code and the frame nonce', () => {
    expect(APP_KEY_INFO.appToGnomon).toBe('gnomon:app-keys:v1\napp-to-gnomon');
    expect(APP_KEY_INFO.gnomonToApp).toBe('gnomon:app-keys:v1\ngnomon-to-app');
    expect(APP_KEY_INFO.code).toBe('gnomon:app-keys:v1\ncode');
    expect(appPairingCode(Uint8Array.from([0, 0, 0, 0, 0, 0, 1, 2]))).toBe('000258');
    expect(appPairingCode(Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 255]))).toBe('551615');
    expect(() => appPairingCode(new Uint8Array(7))).toThrow();
    expect(Array.from(appFrameNonce(5))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
    expect(appFrameNonce(0).length).toBe(APP_FRAME.nonceBytes);
    expect(() => appFrameNonce(2 ** 24)).toThrow();
    expect(() => appFrameNonce(-1)).toThrow();
    expect(appFrameLine(new Uint8Array(16)).endsWith('\n')).toBe(true);
    expect(() => appFrameLine(new Uint8Array(15))).toThrow();
  });
  it('the vectors in the descriptor are the layouts run on their fixed inputs', () => {
    const v = APP_PROTOCOL_DESCRIPTOR.vectors;
    expect(v.commit.preimage).toBe(appCommitPreimage('auth', 'BBBB', VECTOR_APP));
    expect(v.commit.commit).toBe(appCommit('auth', 'BBBB', VECTOR_APP));
    expect(v.pairingCode.code).toBe('000258');
    expect(v.frameNonce.nonce).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
  });
  it('base64 is standard with padding: the RFC vectors, and only canonical forms are accepted (R5)', () => {
    expect(appBase64(Uint8Array.from([102]))).toBe('Zg==');
    expect(appBase64(Uint8Array.from([102, 111]))).toBe('Zm8=');
    expect(appBase64(Uint8Array.from([102, 111, 111]))).toBe('Zm9v');
    expect(isCanonicalAppBase64('Zg==')).toBe(true);
    expect(isCanonicalAppBase64('Zh==')).toBe(false); // the same byte with non-zero padding bits
    expect(isCanonicalAppBase64('Zg')).toBe(false); // no padding
    expect(isCanonicalAppBase64('Zg=')).toBe(false);
    expect(isCanonicalAppBase64('Zg==\n')).toBe(false);
    expect(isCanonicalAppBase64('Z!==')).toBe(false);
    expect(isCanonicalAppBase64(42)).toBe(false);
  });
  it('the alias pattern is s_ and 26 characters', () => {
    expect(APP_ALIAS_PATTERN.test(`s_${'a'.repeat(26)}`)).toBe(true);
    expect(APP_ALIAS_PATTERN.test(`s_${'a'.repeat(25)}`)).toBe(false);
    expect(ID_PATTERNS.app.test(APP)).toBe(true);
  });
});

describe('8.4:app-link: the protocol is closed, and the client descriptor has what the app needs', () => {
  it('the protocol descriptor fixes the domains, the messages and the error codes', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.errors.codes).toEqual(['BAD_REQUEST', 'UNSUPPORTED', 'AUTH', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'UNAVAILABLE']);
    expect(APP_PROTOCOL_DESCRIPTOR.errors.next).toEqual(['retry', 'pair', 'update-app', 'update-gnomon', 'none']);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.bye.whys).toEqual(['stopping', 'restarting', 'revoked', 'expired', 'paused']);
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.keyInfo.code).toBe(APP_KEY_INFO.code);
    expect(APP_PROTOCOL_DESCRIPTOR.patterns.appId).toBe(ID_PATTERNS.app.source);
  });
  it('the settings in the client descriptor carry both ranges', () => {
    expect(APP_CLIENT_DESCRIPTOR.settings.rows).toHaveLength(APP_SETTINGS.length);
    expect(APP_CLIENT_DESCRIPTOR.settings.rows.find((r) => r.key === 'pace')).toMatchObject({ default: 250, normalMin: 100, normalMax: 5000, warnedMin: 16 });
  });
  it('an unknown setting key is refused by the scope check', () => {
    bad('request.app.settings', { scope: { kind: 'all' }, base: 0, set: { unknownKey: 1 } });
  });
  it('an app id other than the one paired validates the same way', () => {
    expect(isId('app', OTHER_APP)).toBe(true);
    expect(validateKindPayload('request.app.revoke', { appId: OTHER_APP })).toEqual([]);
  });
});

describe('8.4:app-link: a setting is clearable by a request, never stored as null', () => {
  it('request.app.settings: null clears a key the scope may store, and a value stays in range', () => {
    ok('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { pace: null, names: null, connect: 'off' } });
    ok('request.app.settings', { scope: { kind: 'repo', repoKey: `sha256:${'b'.repeat(64)}` }, base: 1, set: { endedKeep: null } });
    bad('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { pace: null, showWait: 'x' } });
    bad('request.app.settings', { scope: { kind: 'app', teamId: TEAM, identifier: 'x' }, base: 1, set: { keepRunning: null } }); // global only
    bad('request.app.settings', { scope: { kind: 'all' }, base: 1, set: {} }); // an empty set is refused
  });
  it('app.settings (the whole object) never carries a null: an omitted key is unset', () => {
    bad('app.settings', withField('app.settings', { values: { connect: null } }));
    bad('app.settings', withField('app.settings', { values: { names: null } }));
    ok('app.settings', withField('app.settings', { values: {} }));
  });
});

describe('8.4:app-link: the server shapes and the key id text', () => {
  it('the certificate form and the development form are closed, with their encodings in the descriptor', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.server.certificate.keys).toEqual(['cert', 'sig', 'certKey']);
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.server.development.keys).toEqual(['publicKey']);
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.server.certRow.domain).toBe('gnomon:kernel-cert:v1\n');
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.server.certRow.schemaVersion).toBe('gnomon-kernel-cert:v1');
    expect([...APP_PROTOCOL_DESCRIPTOR.handshake.server.certRow.keys]).toEqual([...APP_PROTOCOL_DESCRIPTOR.handshake.server.certRow.keys].slice().sort());
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.server.certificate).toBeDefined();
  });
  it('appServerKeyId hashes the PEM with its trailing newlines removed', () => {
    const pem = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAA=\n-----END PUBLIC KEY-----';
    expect(appServerKeyId(pem)).toBe(appServerKeyId(`${pem}\n\n`));
    expect(appServerKeyId(pem)).toMatch(KEY_ID_PATTERN);
  });
});

describe('8.4:app-link: which messages are encrypted, and the error fields', () => {
  it('view and not-paired are encrypted; the handshake steps before step 4 are plain', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.messages.view.encrypted).toBe(true);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.notPaired.encrypted).toBe(true);
    for (const m of ['hello', 'result', 'authStep', 'pairStep'] as const) expect(APP_PROTOCOL_DESCRIPTOR.messages[m].encrypted, m).toBe(false);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.authed.encrypted).toBe(true);
  });
  it('error: retryAfterMs for rate-limited, protocols for no-shared-protocol, plain before step 4 and encrypted after', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.messages.error.optionalFields).toEqual({ retryAfterMs: 'rate-limited', protocols: 'no-shared-protocol' });
    expect(APP_PROTOCOL_DESCRIPTOR.errors.encryption).toMatchObject({ fromStep4: 'encrypted' });
    expect(APP_PROTOCOL_DESCRIPTOR.errors.encryption.beforeStep4).toMatch(/^plain/);
    expect(APP_PROTOCOL_DESCRIPTOR.errors.optionalFields).toEqual(APP_PROTOCOL_DESCRIPTOR.messages.error.optionalFields);
  });
});

describe('8.4:app-link: status.apps is published as design section 1.3 lists it', () => {
  it('the available whys, the pairing and apps[] keys with their optional ones, and settings', () => {
    const st = APP_CLIENT_DESCRIPTOR.status;
    expect(st.field).toBe('status.apps');
    expect(st.humanOnly).toBe(true);
    expect(st.available.unavailable.whys).toEqual(['helper-too-old', 'no-root', 'no-certificate', 'platform', 'not-listening']);
    expect(st.pairing.keys).toEqual(['until', 'triesLeft', 'cardId']);
    expect(st.pairing.optional).toEqual(['cardId']);
    expect(st.apps.keys).toEqual(['appId', 'binding', 'scopes', 'names', 'until', 'pairedAt', 'lastSeenAt', 'connected', 'lastRefused', 'revokePending']);
    expect(st.apps.optional).toEqual(['lastSeenAt', 'lastRefused', 'revokePending']);
    expect(st.settings.keys).toEqual(['scope', 'rev', 'values', 'caps']);
    expect(st.settings.optional).toEqual(['caps']);
  });
  it('the settings units are the closed set in use (no minutes-of-day)', () => {
    expect(new Set(APP_SETTINGS.filter((r) => r.type === 'int').map((r) => (r as { unit: string }).unit))).toEqual(new Set(['ms', 's', 'min', 'count']));
  });
});

describe('8.4:app-link: request.app.view (the human\'s read of what one app receives), and the lists beside it', () => {
  const HSID2 = `hsid:v1:${U('K')}`;
  const REPO = `sha256:${'c'.repeat(64)}`;
  const PALIAS = `p_${'a'.repeat(26)}`;
  const SALIAS = `s_${'b'.repeat(26)}`;
  const snapshot = { rev: 4, at: AT, truncated: false, sessions: [{ alias: SALIAS, project: { alias: PALIAS, label: 'repo' }, agent: 'claude', state: 'working', changedAt: AT }] };
  const project = { alias: PALIAS, repoKey: REPO, label: 'repo', shown: true, names: ['project'] };
  const session = { project: REPO, hsid: HSID2, state: 'idle', changedAt: AT, sent: true };
  const answer = { view: snapshot, projects: [project], sessions: [session] };
  it('request.app.view takes one app id; it is routed like request.local.probe and is never an event kind', () => {
    expect(validateAppViewRequest({ appId: APP })).toEqual([]);
    expect(validateAppViewRequest({ appId: 'app:x' }).length).toBeGreaterThan(0);
    expect(validateAppViewRequest({ appId: APP, extra: 1 }).length).toBeGreaterThan(0);
    expect(EVENT_KINDS['request.app.view']).toBeUndefined();
    expect(KIND_PAYLOADS['request.app.view']).toBeUndefined();
    expect(APP_CLIENT_DESCRIPTOR.requests).not.toContain('request.app.view');
    expect(APP_CLIENT_DESCRIPTOR.view.routing).toMatch(/request\.local\.probe/);
  });
  it('the answer: view is the snapshot, projects and sessions sit beside it', () => {
    expect(validateAppView(answer)).toEqual([]);
    expect(validateAppView({ ...answer, view: { ...snapshot, extra: 1 } }).length).toBeGreaterThan(0);
    expect(validateAppView({ view: snapshot, projects: [project], sessions: [session], extra: 1 }).length).toBeGreaterThan(0);
  });
  it('a held-back session carries a closed why and no alias; a sent one carries no why', () => {
    expect(validateAppView({ ...answer, sessions: [{ ...session, sent: false, why: 'repo-hidden' }] })).toEqual([]);
    for (const why of ['repo-hidden', 'loop', 'removed', 'over-limit']) expect(validateAppView({ ...answer, sessions: [{ ...session, sent: false, why }] }), why).toEqual([]);
    expect(validateAppView({ ...answer, sessions: [{ ...session, sent: false }] }).length).toBeGreaterThan(0); // why required
    expect(validateAppView({ ...answer, sessions: [{ ...session, sent: false, why: 'gone' }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, sessions: [{ ...session, why: 'loop' }] }).length).toBeGreaterThan(0); // sent with a why
  });
  it('a session names a project in the list; projects are closed; names sorted; repoKey tagged', () => {
    expect(validateAppView({ ...answer, sessions: [{ ...session, project: `sha256:${'d'.repeat(64)}` }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, projects: [{ ...project, names: ['title', 'branch'] }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, projects: [{ ...project, repoKey: 'repo' }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, projects: [{ ...project, extra: 1 }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, projects: [{ repoKey: REPO, label: 'repo', shown: false, names: [] }] })).toEqual([]); // alias optional
  });
  it('limits: projects at most 256, sessions at most 4096, and a label, title or branch in plain text', () => {
    expect(APP_VIEW_LIMITS).toEqual({ projects: 256, sessions: 4096 });
    expect(validateAppView({ ...answer, projects: Array.from({ length: 257 }, () => project) }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, sessions: Array.from({ length: 4097 }, () => session) }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, projects: [{ ...project, label: 'a\nb' }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, sessions: [{ ...session, branch: '../x' }] }).length).toBeGreaterThan(0);
    expect(validateAppView({ ...answer, sessions: [{ ...session, title: 'Fix the login' }] })).toEqual([]);
  });
  it('the descriptor publishes the view: request, keys, held reasons, limits and the write it makes', () => {
    expect(APP_CLIENT_DESCRIPTOR.view).toMatchObject({ request: 'request.app.view', heldWhys: ['repo-hidden', 'loop', 'removed', 'over-limit'], limits: { projects: 256, sessions: 4096 }, check: 'validateAppView' });
    expect(APP_CLIENT_DESCRIPTOR.view.writes).toMatch(/no row at all/);
  });
});

describe('8.4:app-link: status.apps.lastPairing and the app-pair card detail', () => {
  it('lastPairing is optional: {at, why, appId?} with a closed why', () => {
    expect(validateAppLastPairing({ at: AT, why: 'connected', appId: APP })).toEqual([]);
    expect(validateAppLastPairing({ at: AT, why: 'tries' })).toEqual([]);
    for (const why of ['connected', 'expired', 'cancelled', 'declined', 'failed', 'tries']) expect(validateAppLastPairing({ at: AT, why }), why).toEqual([]);
    expect(validateAppLastPairing({ at: AT, why: 'timeout' }).length).toBeGreaterThan(0);
    expect(validateAppLastPairing({ at: AT, why: 'failed', extra: 1 }).length).toBeGreaterThan(0);
    expect(validateAppLastPairing({ why: 'failed' }).length).toBeGreaterThan(0);
    expect(APP_CLIENT_DESCRIPTOR.status.lastPairing).toMatchObject({ optional: true, keys: ['at', 'why', 'appId'], optionalKeys: ['appId'], check: 'validateAppLastPairing' });
  });
  const DETAIL = { code: '123456', appIdentifier: 'com.example.app', teamId: TEAM, sameTeam: true, profile: 'developer-id', scopes: ['show', 'view'], names: ['project'], until: null };
  it('the app-pair detail: exactly the closed keys, each checked', () => {
    expect(validateAppPairDetail(DETAIL)).toEqual([]);
    expect(validateAppPairDetail({ ...DETAIL, until: AT })).toEqual([]);
    expect(validateAppPairDetail({ ...DETAIL, extra: 1 }).length).toBeGreaterThan(0);
    const { sameTeam: _s, ...noSame } = DETAIL;
    void _s;
    expect(validateAppPairDetail(noSame).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, code: '12345' }).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, sameTeam: 'yes' }).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, teamId: 'abc' }).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, profile: 'release' }).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, scopes: ['show'] }).length).toBeGreaterThan(0);
    expect(validateAppPairDetail({ ...DETAIL, names: ['title', 'branch'] }).length).toBeGreaterThan(0);
  });
  it('the descriptor publishes the card detail keys and its checker', () => {
    expect(APP_CLIENT_DESCRIPTOR.card).toEqual({ kind: 'app-pair', detailKeys: ['code', 'appIdentifier', 'teamId', 'sameTeam', 'profile', 'scopes', 'names', 'until'], detailCheck: 'validateAppPairDetail' });
  });
});

describe('8.4:app-link: the grant row, checked against the helper\'s vectors', () => {
  const VECTORS = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'gnomon-helper', 'test-vectors', 'app-grant-vectors.json'), 'utf8')) as {
    rowCases: Array<{ name: string; row: Record<string, unknown>; why: string | null }>;
  };
  const wrap = (row: Record<string, unknown>) => ({ appId: row.appId, grant: row, sig: { signer: ROOT, sig: appBase64(Uint8Array.from([1])) }, by: PRINCIPAL });
  it('every accepted row in the vectors file passes, and every refused one is refused', () => {
    expect(VECTORS.rowCases.length).toBeGreaterThan(20);
    for (const c of VECTORS.rowCases) {
      const errs = validateKindPayload('grant.app', wrap(c.row));
      if (c.why === null) expect(errs, c.name).toEqual([]);
      else expect(errs.length, c.name).toBeGreaterThan(0);
    }
  });
  it('a grant without schemaVersion is refused, and so is any other value of it', () => {
    const good = VECTORS.rowCases.find((c) => c.why === null)!.row;
    const { schemaVersion: _v, ...noSchema } = good;
    void _v;
    expect(validateKindPayload('grant.app', wrap(noSchema)).length).toBeGreaterThan(0);
    expect(validateKindPayload('grant.app', wrap({ ...good, schemaVersion: 'gnomon-app-grant:v2' })).length).toBeGreaterThan(0);
    expect(validateKindPayload('grant.app', wrap({ ...good, schemaVersion: undefined })).length).toBeGreaterThan(0);
    expect(validateKindPayload('grant.app', wrap(good))).toEqual([]);
  });
  it('until is UTC with at most milliseconds (the kernel\'s APP_UNTIL), not any ISO zone', () => {
    expect(validateKindPayload('grant.app', wrap({ ...GOOD_GRANT, until: '2027-01-31T00:00:00.000Z' }))).toEqual([]);
    expect(validateKindPayload('grant.app', wrap({ ...GOOD_GRANT, until: '2027-01-31T00:00:00Z' }))).toEqual([]);
    expect(validateKindPayload('grant.app', wrap({ ...GOOD_GRANT, until: '2027-01-31T00:00:00+09:00' })).length).toBeGreaterThan(0);
    expect(validateKindPayload('grant.app', wrap({ ...GOOD_GRANT, until: '2027-01-31T00:00:00.123456Z' })).length).toBeGreaterThan(0);
  });
  it('the protocol descriptor states the project alias pattern beside the session alias', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.patterns.projectAlias).toBe(`^p_[0-9a-hjkmnp-tv-z]{26}$`);
    expect(APP_PROTOCOL_DESCRIPTOR.patterns.alias).toBe(`^s_[0-9a-hjkmnp-tv-z]{26}$`);
  });
});

describe('8.4:app-link: the protocol names, methods and error shape', () => {
  it('each hello protocols entry has the form name:vN; gnomon-app:v1 is one', () => {
    expect(APP_PROTOCOL_NAME_PATTERN.test(APP_PROTOCOL)).toBe(true);
    for (const ok of ['gnomon-app:v1', 'a:v0', 'x-y-z:v12']) expect(APP_PROTOCOL_NAME_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ['gnomon-app', 'Gnomon:v1', 'gnomon-app:1', 'gnomon-app:v1 ', '1app:v1', 'gnomon-app:vx']) expect(APP_PROTOCOL_NAME_PATTERN.test(bad), bad).toBe(false);
    expect(APP_PROTOCOL_DESCRIPTOR.transport.methods).toBeDefined();
    expect(APP_PROTOCOL_DESCRIPTOR.handshake.protocolsEntry.pattern).toBe(APP_PROTOCOL_NAME_PATTERN.source);
  });
  it('the request and notification methods, and -32000 with the closed code in message and data.code', () => {
    expect([...APP_REQUEST_METHODS]).toEqual(['hello', 'auth', 'pair', 'view', 'show']);
    expect([...APP_NOTIFICATION_METHODS]).toEqual(['paired', 'pair.ended', 'view.changed', 'view.reset', 'bye', 'not-paired']);
    expect(APP_RPC_ERROR_CODE).toBe(-32000);
    expect(APP_PROTOCOL_DESCRIPTOR.transport.methods.requests).toEqual([...APP_REQUEST_METHODS]);
    expect(APP_PROTOCOL_DESCRIPTOR.transport.methods.notifications).toEqual([...APP_NOTIFICATION_METHODS]);
    expect(APP_PROTOCOL_DESCRIPTOR.transport.methods.error.code).toBe(-32000);
  });
  it('not-paired: on the encrypted one the app keeps its key and id until the person reconnects', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.messages.notPaired.effect).toMatch(/keeps its key and id until the person reconnects/);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.notPaired.encrypted).toBe(true);
  });
  it('the session agent is open for readers: claude and local known, at most 32 characters', () => {
    expect(APP_PROTOCOL_DESCRIPTOR.session.agent).toMatchObject({ known: ['claude', 'local'], maxLength: 32 });
  });
});

describe('8.4:app-link: status.apps.settings entries, checked on the settings table', () => {
  it('a good entry: scope, rev and the stored values; caps only when there are some', () => {
    expect(validateAppsSettings([{ scope: { kind: 'all' }, rev: 2, values: { connect: 'off', names: ['project'] } }])).toEqual([]);
    expect(validateAppsSettings([{ scope: { kind: 'repo', repoKey: `sha256:${'b'.repeat(64)}` }, rev: 0, values: {}, caps: { endedKeep: 0 } }])).toEqual([]);
    expect(validateAppsSettings([])).toEqual([]);
  });
  it('refused: caps empty or null, null values, a key outside the scope, a value outside its domain, extra keys', () => {
    const base = { scope: { kind: 'all' }, rev: 1, values: {} };
    expect(validateAppsSettings([{ ...base, caps: {} }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, caps: null }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, values: { connect: null } }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ scope: { kind: 'repo', repoKey: `sha256:${'b'.repeat(64)}` }, rev: 1, values: { connect: 'on' } }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, values: { pace: 5 } }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, caps: { sessionsMax: 99999 } }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, extra: 1 }]).length).toBeGreaterThan(0);
    expect(validateAppsSettings([{ ...base, rev: -1 }]).length).toBeGreaterThan(0);
  });
});

describe('8.4:app-link: gui.show, checked and published (the page is told, the kernel enforces)', () => {
  const SHOW = { showId: SHOW_ID, hsid: HSID, window: 'small', openedAt: AT, keyboard: false, showWait: 500, appWindowApprove: false, app: { appId: APP, identifier: 'com.example.app' } };
  it('a good show: every value from the table, the verified identifier', () => {
    expect(validateGuiShow(SHOW)).toEqual([]);
    expect(validateGuiShow({ ...SHOW, window: 'main', showWait: 200, keyboard: true, appWindowApprove: true })).toEqual([]);
  });
  it('refused: a missing value, a closed window, a showWait outside its domain, a bad identifier, an extra key', () => {
    const { app: _a, ...noApp } = SHOW;
    void _a;
    expect(validateGuiShow(noApp).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, window: 'big' }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, showWait: 100 }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, showWait: 3001 }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, app: { appId: APP, identifier: 'bad id' } }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, app: { appId: APP, identifier: 'x', teamId: 'ABCDE12345' } }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, openedAt: '2026-12-25T10:00:00' }).length).toBeGreaterThan(0);
    expect(validateGuiShow({ ...SHOW, extra: 1 }).length).toBeGreaterThan(0);
  });
  it('the descriptor publishes the page values, the check and that the kernel enforces the mark', () => {
    expect(APP_CLIENT_DESCRIPTOR.notification).toMatchObject({ method: 'gui.show', check: 'validateGuiShow' });
    expect(APP_CLIENT_DESCRIPTOR.notification.informs).toMatch(/the kernel enforces the mark/);
    expect(APP_CLIENT_DESCRIPTOR.notification.informs).toMatch(/No cards/);
  });
});

describe('8.4:app-link: request.app.window says everything the page answers', () => {
  it('shown and in-use name their show; open-main names none; each takes the hsid', () => {
    ok('request.app.window', { op: 'shown', hsid: HSID, showId: SHOW_ID });
    ok('request.app.window', { op: 'in-use', hsid: HSID, showId: SHOW_ID });
    ok('request.app.window', { op: 'open-main', hsid: HSID });
    bad('request.app.window', { op: 'open-main', showId: SHOW_ID });
    bad('request.app.window', { op: 'open-main' });
    bad('request.app.window', { op: 'shown', showId: SHOW_ID });
  });
});

describe('8.4:app-link: the row\'s caps and keepWider (the books builder\'s shapes)', () => {
  const REPO_KEY = `sha256:${'b'.repeat(64)}`;
  const rowAll = { scope: { kind: 'all' }, rev: 3, values: { connect: 'on' }, by: PRINCIPAL };
  it('app.settings: caps is optional; when present it is the settings table\'s keys and domains, never empty or null', () => {
    ok('app.settings', rowAll);
    ok('app.settings', { ...rowAll, caps: { connect: 'off', pace: 1000 } });
    ok('app.settings', { scope: { kind: 'repo', repoKey: REPO_KEY }, rev: 1, values: {}, by: PRINCIPAL, caps: { endedKeep: 0 } });
    bad('app.settings', { ...rowAll, caps: {} });
    bad('app.settings', { ...rowAll, caps: null });
    bad('app.settings', { ...rowAll, caps: { connect: null } });
    bad('app.settings', { ...rowAll, caps: { pace: 5 } }); // below the domain
    bad('app.settings', { ...rowAll, caps: { keepRunning: 'on', unknownKey: 1 } });
    bad('app.settings', { scope: { kind: 'repo', repoKey: REPO_KEY }, rev: 1, values: {}, by: PRINCIPAL, caps: { keepRunning: 'on' } }); // global only
  });
  it('request.app.settings: keepWider is only true, and only at scope all; absent is the default', () => {
    ok('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { connect: 'off' } });
    ok('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { connect: 'off' }, keepWider: true });
    bad('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { connect: 'off' }, keepWider: false });
    bad('request.app.settings', { scope: { kind: 'all' }, base: 1, set: { connect: 'off' }, keepWider: 'yes' });
    bad('request.app.settings', { scope: { kind: 'app', teamId: TEAM, identifier: 'com.example.app' }, base: 1, set: { connect: 'off' }, keepWider: true });
    bad('request.app.settings', { scope: { kind: 'repo', repoKey: REPO_KEY }, base: 1, set: { endedKeep: 0 }, keepWider: true });
  });
  it('the descriptor states caps, keepWider, and that the ask has no answer shape', () => {
    expect(APP_CLIENT_DESCRIPTOR.settings.rowCaps).toMatchObject({ key: 'caps', optional: true });
    expect(APP_CLIENT_DESCRIPTOR.settings.rowCaps.meaning).toMatch(/never the scope/);
    expect(APP_CLIENT_DESCRIPTOR.settings.keepWider).toMatchObject({ key: 'keepWider', value: true, scope: 'all' });
    expect(APP_CLIENT_DESCRIPTOR.settings.answer).toMatch(/no answer shape/);
    expect(APP_CLIENT_DESCRIPTOR.optionalKeys['app.settings']).toEqual(['caps']);
    expect(APP_CLIENT_DESCRIPTOR.optionalKeys['request.app.settings']).toEqual(['keepWider']);
  });
});

describe('8.4:app-link: every settings row has a class, and the class agrees with its scopes', () => {
  const EXPECTED: Record<string, string> = {
    connect: 'access', repoShown: 'access', names: 'access', loopSessions: 'access', removedSessions: 'access', appShow: 'access',
    appWindowApprove: 'access', showKeyboard: 'access', endedKeep: 'access', sessionsMax: 'access', showRate: 'access', pairLife: 'access',
    showWindow: 'choice', pace: 'choice', showWait: 'choice',
    pairWindow: 'global', pairTries: 'global', appsMax: 'global', connsPerApp: 'global', signinTime: 'global', keepRunning: 'global',
    devBuilds: 'global', recordShow: 'global', recordConnections: 'global',
  };
  it('each row carries exactly the class of the kernel table, and the lookup returns it', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...APP_SETTING_KEYS].sort());
    for (const row of APP_SETTINGS) expect(row.class, row.key).toBe(EXPECTED[row.key]);
    for (const k of Object.keys(EXPECTED)) expect(appSettingClassOf(k), k).toBe(EXPECTED[k]);
    expect(appSettingClassOf('nope')).toBeUndefined();
  });
  it('a global row has only scope all; an access or choice row includes all', () => {
    for (const row of APP_SETTINGS) {
      if (row.class === 'global') expect([...row.scopes], row.key).toEqual(['all']);
      else expect(row.scopes, row.key).toContain('all');
    }
  });
  it('the descriptor publishes the classes with one line each, and keepWider refers to class access', () => {
    expect(APP_CLIENT_DESCRIPTOR.settings.classes.values).toEqual(['access', 'choice', 'global']);
    expect(APP_CLIENT_DESCRIPTOR.settings.classes.meaning.access).toMatch(/narrower of app and repo/);
    expect(APP_CLIENT_DESCRIPTOR.settings.classes.meaning.choice).toMatch(/most specific/);
    expect(APP_CLIENT_DESCRIPTOR.settings.classes.meaning.global).toMatch(/one scope/);
    expect(APP_CLIENT_DESCRIPTOR.settings.keepWider.default).toMatch(/class is access/);
    expect(APP_CLIENT_DESCRIPTOR.settings.rows.find((r) => r.key === 'pace')).toMatchObject({ class: 'choice' });
  });
});

describe('8.4:app-link: paused, the governing error reasons, and no-shared-protocol\'s next', () => {
  it('bye{why: paused}: the pairing stands; the retry is the named 60 seconds, stated in the descriptor', () => {
    expect(APP_PAUSED_RETRY_MS).toBe(60_000);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.bye.whys).toContain('paused');
    expect(APP_PROTOCOL_DESCRIPTOR.messages.bye.pausedRetryMs).toBe(60_000);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.bye.pausedNote).toMatch(/Turned off in Gnomon/);
    expect(APP_PROTOCOL_DESCRIPTOR.messages.bye.pausedNote).toMatch(/keeps its key and id/);
  });
  it('the governing reason list is the union the encoder reads, and it holds app-limit', () => {
    expect(APP_ERROR_REASONS).toContain('app-limit');
    expect(APP_ERROR_REASONS).toContain('no-shared-protocol');
    expect(APP_ERROR_REASONS).toContain('rate-limited');
    expect(APP_ERROR_REASONS).toContain('app-window');
    expect(new Set(APP_ERROR_REASONS).size).toBe(APP_ERROR_REASONS.length);
    expect(APP_PROTOCOL_DESCRIPTOR.errors.reasons).toEqual([...APP_ERROR_REASONS]);
  });
  it('no-shared-protocol: update-gnomon only when every offered gnomon-app version is newer than Gnomon\'s', () => {
    expect(appNoSharedProtocolNext(['gnomon-app:v2'], ['gnomon-app:v1'])).toBe('update-gnomon');
    expect(appNoSharedProtocolNext(['gnomon-app:v2', 'gnomon-app:v3'], ['gnomon-app:v1'])).toBe('update-gnomon');
    expect(appNoSharedProtocolNext(['gnomon-app:v1', 'gnomon-app:v2'], ['gnomon-app:v1'])).toBe('update-app');
    expect(appNoSharedProtocolNext(['gnomon-app:v0'], ['gnomon-app:v1'])).toBe('update-app');
    expect(appNoSharedProtocolNext(['other:v9'], ['gnomon-app:v1'])).toBe('update-app');
    expect(appNoSharedProtocolNext([], ['gnomon-app:v1'])).toBe('update-app');
    expect(APP_PROTOCOL_DESCRIPTOR.errors).toBeDefined();
    expect((APP_PROTOCOL_DESCRIPTOR.errors as { noSharedProtocolNext?: string }).noSharedProtocolNext).toMatch(/update-gnomon/);
  });
});

describe('8.4:app-link: open-main carries the card to focus; gui.open moves the page there; status.apps.busy', () => {
  const CARD_ID = `card:${U('M')}`;
  it('request.app.window: open-main may carry a cardId; shown and in-use refuse it; showId stays refused on open-main', () => {
    ok('request.app.window', { op: 'open-main', hsid: HSID, cardId: CARD_ID });
    ok('request.app.window', { op: 'open-main', hsid: HSID });
    bad('request.app.window', { op: 'shown', hsid: HSID, showId: SHOW_ID, cardId: CARD_ID });
    bad('request.app.window', { op: 'in-use', hsid: HSID, showId: SHOW_ID, cardId: CARD_ID });
    bad('request.app.window', { op: 'open-main', hsid: HSID, cardId: 'card:x' });
    bad('request.app.window', { op: 'open-main', hsid: HSID, showId: SHOW_ID, cardId: CARD_ID });
  });
  it('gui.open {hsid, cardId?}: closed, validated, and published beside gui.show without touching it', () => {
    expect(validateGuiOpen({ hsid: HSID })).toEqual([]);
    expect(validateGuiOpen({ hsid: HSID, cardId: CARD_ID })).toEqual([]);
    expect(validateGuiOpen({ cardId: CARD_ID }).length).toBeGreaterThan(0);
    expect(validateGuiOpen({ hsid: 'hsid:v9:x' }).length).toBeGreaterThan(0);
    expect(validateGuiOpen({ hsid: HSID, cardId: 'card:x' }).length).toBeGreaterThan(0);
    expect(validateGuiOpen({ hsid: HSID, approve: true }).length).toBeGreaterThan(0);
    expect(APP_CLIENT_DESCRIPTOR.openNotification).toMatchObject({ method: 'gui.open', params: ['hsid', 'cardId'], optional: ['cardId'], check: 'validateGuiOpen' });
    expect(APP_CLIENT_DESCRIPTOR.openNotification.informs).toMatch(/never its approving key/);
    expect(APP_CLIENT_DESCRIPTOR.openNotification.informs).toMatch(/approves nothing/);
    expect(APP_CLIENT_DESCRIPTOR.notification.method).toBe('gui.show');
    expect(APP_CLIENT_DESCRIPTOR.notification.params).toContain('window');
  });
  it('status.apps.busy: optional; attempts is the only value; meaning published', () => {
    expect(validateAppsBusy('attempts')).toEqual([]);
    expect(validateAppsBusy('full').length).toBeGreaterThan(0);
    expect(validateAppsBusy(null).length).toBeGreaterThan(0);
    expect(APP_CLIENT_DESCRIPTOR.status.busy).toMatchObject({ field: 'busy', optional: true, values: ['attempts'], check: 'validateAppsBusy' });
    expect(APP_CLIENT_DESCRIPTOR.status.busy.meaning).toMatch(/too many connection attempts; new connections may be refused/);
  });
});

describe('8.4:app-link: status.apps.notice (the damaged pending-revoke store)', () => {
  it('notice: optional; revokes-damaged is the only value; its meaning is published', () => {
    expect(validateAppsNotice('revokes-damaged')).toEqual([]);
    expect(validateAppsNotice('damaged').length).toBeGreaterThan(0);
    expect(validateAppsNotice(null).length).toBeGreaterThan(0);
    expect(APP_CLIENT_DESCRIPTOR.status.notice).toMatchObject({ field: 'notice', optional: true, values: ['revokes-damaged'], check: 'validateAppsNotice' });
    expect(APP_CLIENT_DESCRIPTOR.status.notice.meaning).toMatch(/a disconnect may have been forgotten/);
    expect(APP_CLIENT_DESCRIPTOR.status.notice.meaning).toMatch(/clears when the person says they checked the list \(request\.app\.notice\) or next disconnects an app/);
  });
});
