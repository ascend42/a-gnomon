/**
 * 8.3:linked-sessions (TD-2026-12-15-790; the linked-sessions arc's ONE clientApiId move, contracts first): the pin,
 * the inverse (removing exactly this delta gives back the 8.2.5:auto-work id), an 8.2.5 client's reading, and the
 * closed shapes: session.anomaly's messaging reasons, the room and lease rows, status.rooms, config.prefs with its
 * request and auth result, the voice liability acknowledgement, and the names reserved for phase 2.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ADDITIVE_ENUMS,
  AUTH_PREFS_KEYS,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  CONFIG_PREFS_KEYS,
  CONFIG_PREFS_REQUEST,
  EVENT_KINDS,
  EVENT_KIND_NAMES,
  GIT_VERB_REASONS,
  INJECT_ORIGINS,
  INTAKE_SRC_KINDS,
  KIND_PAYLOADS,
  KIND_PAYLOAD_OPTIONAL,
  KIT_ID,
  LEASE_KNOWN_RESOURCE_NAMES,
  LEASE_KNOWN_RESOURCES,
  LEASE_MODES,
  LEASE_REFUSAL_REASONS,
  LEASE_REQUEST_KINDS,
  LEASE_RESOURCE_PATTERN,
  LEASE_SCOPES,
  LEASE_STATES,
  LEASE_TTL_MIN,
  LOOP_LAND_WAIT_REASONS,
  MOD_ABI_ID,
  PREFS_LAYOUT_MAX_BYTES,
  PREF_LAYOUT_KEYS,
  PREF_LAYOUT_NAME_MAX,
  PREF_LAYOUT_PANES,
  PREF_LAYOUT_WORKSHOP_PLACES,
  PREFS_MAX_BYTES,
  PREF_KEYS,
  PREF_VALIDATORS,
  REFUSAL_REASONS,
  RESERVATION_TAGS,
  RESERVED_HELLO_FEATURES,
  ROOM_CAPS,
  ROOM_HEAD_UNNAMED,
  ROOM_ROW_KINDS,
  ROOM_TOOLS,
  ROOM_VIEWS,
  SESSION_ANOMALY_FIELDS,
  SESSION_ANOMALY_FIELD_NAMES,
  SESSION_ANOMALY_REASONS,
  SESSION_TAINTS,
  STATUS_RESERVED_FIELDS,
  TAINT_CAUSES,
  VOICE_LIABILITY_ACK_HASH,
  applyPrefsSet,
  canonicalJson,
  computeClientApiId,
  defaultLabelsFor,
  isLeasePath,
  isRepoRelPath,
  isRoomFilePath,
  kindOwner,
  utf8,
  validateAuthPrefs,
  validateConfigPrefsRequest,
  validateKindPayload,
  validatePrefs,
  validateStatusRooms,
} from '../src/index.js';
import { APP_RETIRED_KINDS } from './app-link-delta.js';
import {
  CLIENT_API_ID_8_2_5,
  LINKED_NEW_ANOMALY_REASONS,
  LINKED_NEW_DESCRIPTOR_KEYS,
  LINKED_NEW_HELLO_FEATURES,
  LINKED_NEW_KINDS,
  LINKED_NEW_REFUSAL_REASONS,
  LINKED_NEW_STATUS_FIELDS,
  withoutLinkedSessionsDelta,
} from './linked-sessions-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const U = (c: string) => `01HZZZZZZZZZZZZZZZZZZZZZZ${c}`;
const HSID = `hsid:v1:${U('A')}`;
const OTHER = `hsid:v1:${U('B')}`;
const LEASE = `lease:${U('C')}`;
const LEASE2 = `lease:${U('D')}`;
const CONN = `conn:${U('E')}`;
const H = (c: string) => `sha256:${c.repeat(64)}`;
const REPO = H('a');
const AT = '2026-12-15T10:00:00.000Z';
const PRINCIPAL = 'p:0123456a/founder';
const DEVICE = 'dev:0123456a/mac';
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);

describe('8.3:linked-sessions: the one contract move', () => {
  it('pins: clientApiId is sha256:35716875337c5a1f23135d6d7041351e2e493732d7ed3cbb270dac1bce56de0d…; kitId and modAbiId did not move; the ids file agrees', () => {
    expect(RESERVATION_TAGS).toContain('8.3:linked-sessions');
    expect(CLIENT_API_ID).toBe('sha256:35716875337c5a1f23135d6d7041351e2e493732d7ed3cbb270dac1bce56de0d');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(MOD_ABI_ID).toBe('sha256:fb9bd26ac5577300dee3d6dc9c3dbe1e5927eca0655e976d7f4f372c273d3f66');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('INVERSE: removing exactly the linked-sessions delta gives back the 8.2.5:auto-work id', () => {
    expect(CLIENT_API_ID).not.toBe(CLIENT_API_ID_8_2_5);
    expect(computeClientApiId(withoutLinkedSessionsDelta(copy()))).toBe(CLIENT_API_ID_8_2_5);
    // idempotent: an older inverse runs it again
    expect(computeClientApiId(withoutLinkedSessionsDelta(withoutLinkedSessionsDelta(copy())))).toBe(CLIENT_API_ID_8_2_5);
  });
  it('INVERSE: leaving any one part in moves the id away from the 8.2.5 id', () => {
    const now = copy();
    const ev = (d: { schemas: Record<string, Record<string, unknown>> }) => d.schemas['event.v1.schema.json'] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts: Array<(d: any) => void> = [
      ...LINKED_NEW_DESCRIPTOR_KEYS.map((k) => (d: any) => (d[k] = now[k])), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...LINKED_NEW_KINDS.map((k) => (d: any) => ev(d)['x-gnomon-kinds'].push(k)), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...LINKED_NEW_KINDS.map((k) => (d: any) => (ev(d)['x-gnomon-reserved-kinds'][k] = '8.3:linked-sessions')), // eslint-disable-line @typescript-eslint/no-explicit-any
      (d) => (ev(d)['x-gnomon-kind-payloads']['room.joined'] = ['hsid']),
      (d) => (ev(d)['x-gnomon-kind-payloads']['config.prefs'] = ['prefs']),
      (d) => ev(d)['x-gnomon-kind-payloads']['session.anomaly'].push('toHash'),
      (d) => (ev(d)['x-gnomon-reserved-payload-fields']['session.anomaly'].tool = '8.3:linked-sessions'),
      (d) => (ev(d)['x-gnomon-reserved-payload-fields']['config.prefs'] = { rev: '8.3:linked-sessions' }),
      (d) => (d.desk.optionalPayloadKeys['lease.taken'] = ['noteHash']),
      (d) => d.desk.optionalPayloadKeys['session.anomaly'].push('recipientKind'),
      ...LINKED_NEW_ANOMALY_REASONS.map((r) => (d: any) => d.sessionAnomaly.reasons.push(r)), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...LINKED_NEW_REFUSAL_REASONS.map((r) => (d: any) => d.additiveEnums['refusal.reason'].push(r)), // eslint-disable-line @typescript-eslint/no-explicit-any
      (d) => d.schemas['refusal.v1.schema.json'].properties.data.properties.reason.enum.push('leased'),
      (d) => d.gitVerbs.reasons.push('leased'),
      (d) => d.loops.landWaitReasons.push('leased'),
      ...LINKED_NEW_HELLO_FEATURES.map((f) => (d: any) => d.helloFeatures.reserved.push(f)), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...LINKED_NEW_STATUS_FIELDS.map((f) => (d: any) => (d.statusFields[f] = now.statusFields[f])), // eslint-disable-line @typescript-eslint/no-explicit-any
    ];
    expect(parts.length).toBeGreaterThan(50);
    for (const put of parts) {
      const d = withoutLinkedSessionsDelta(copy());
      put(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_5);
    }
  });
  it('the delta names exactly what this move added', () => {
    // 8.4:app-link retired the three phase 2 kinds, so the registry no longer holds them (the names list keeps them)
    expect(EVENT_KIND_NAMES.filter((k) => EVENT_KINDS[k]!.reserved === '8.3:linked-sessions').sort()).toEqual(LINKED_NEW_KINDS.filter((k) => !APP_RETIRED_KINDS.includes(k)).sort());
    expect(LINKED_NEW_ANOMALY_REASONS).toEqual(SESSION_ANOMALY_REASONS.slice(4));
    expect(LINKED_NEW_REFUSAL_REASONS).toEqual([...LEASE_REFUSAL_REASONS]);
    expect(LINKED_NEW_HELLO_FEATURES).toEqual(RESERVED_HELLO_FEATURES.slice(2, 4)); // apps is 8.4:app-link's
    for (const f of LINKED_NEW_STATUS_FIELDS) expect((STATUS_RESERVED_FIELDS as Record<string, { reserved: string }>)[f]!.reserved).toBe('8.3:linked-sessions');
  });
  it('an 8.2.5 client has none of it, and nothing older moved', () => {
    const old = withoutLinkedSessionsDelta(copy());
    for (const k of LINKED_NEW_DESCRIPTOR_KEYS) expect(old[k]).toBeUndefined();
    expect(old.sessionAnomaly.reasons).toEqual(['result-without-turn', 'sweep-timeout', 'sweep-kill', 'carve-link']);
    expect(old.sessionAnomaly.fields).toEqual({ 'sweep-kill': ['pid', 'startUs', 'killKind'], 'carve-link': ['removed', 'multiLinked'] });
    expect(old.helloFeatures.reserved).toEqual(['journal.cursor', 'session.resume']);
    expect(old.schemas['event.v1.schema.json']['x-gnomon-kinds']).toContain('config.prefs'); // the kind is as old as the registry
    expect(old.schemas['event.v1.schema.json']['x-gnomon-kinds']).not.toContain('room.joined');
  });
  it('phase 2 and 3 reserve nothing but names: no taint, cause, intake source or inject origin was added', () => {
    expect(SESSION_TAINTS).toEqual(['none', 'peer', 'peer-teammate']);
    expect(TAINT_CAUSES).toEqual(['web-fetch', 'web-search', 'peer-handoff', 'loop-origin', 'inherited', 'local-tool-result', 'skill-template', 'bash-network', 'mcp-outside', 'plugin-skill', 'inherited-file']);
    expect(INTAKE_SRC_KINDS).toEqual(['web', 'search', 'mcp', 'bash', 'skill', 'peer', 'file']);
    expect(INJECT_ORIGINS).toEqual(['kernel', 'client', 'peer']);
    expect(EVENT_KIND_NAMES.filter((k) => k.startsWith('link.') && EVENT_KINDS[k]!.reserved === '8.3:linked-sessions')).toEqual([]);
  });
});

describe('8.3:linked-sessions: built-in messaging closed (session.anomaly)', () => {
  it('the three reasons, their fields, and the descriptor', () => {
    expect(SESSION_ANOMALY_REASONS).toEqual(['result-without-turn', 'sweep-timeout', 'sweep-kill', 'carve-link', 'messaging-open', 'messaging-refused', 'init-tool-unknown']);
    expect(SESSION_ANOMALY_FIELDS['messaging-refused']).toEqual(['toHash', 'recipientKind']);
    expect(SESSION_ANOMALY_FIELDS['init-tool-unknown']).toEqual(['tool']);
    // every field some reason owns is a payload key that may be absent, and no other key may be
    expect([...SESSION_ANOMALY_FIELD_NAMES].sort()).toEqual([...KIND_PAYLOAD_OPTIONAL['session.anomaly']!].sort());
    expect(KIND_PAYLOADS['session.anomaly']).toEqual(['hsid', 'why', ...SESSION_ANOMALY_FIELD_NAMES]);
    expect(CLIENT_API_DESCRIPTOR.messaging).toEqual({
      modeRef: 'subagent-message',
      anomaly: {
        reasons: ['messaging-open', 'messaging-refused', 'init-tool-unknown'],
        fields: { 'messaging-refused': ['toHash', 'recipientKind'], 'init-tool-unknown': ['tool'] },
        toHashPattern: '^sha256:[0-9a-f]{64}$',
        recipientKinds: ['agent', 'name', 'other'],
        toolPattern: '^[A-Za-z][A-Za-z0-9_]{0,63}$',
      },
    });
  });
  it('each field is required for its reason and refused for every other', () => {
    const own: Record<string, Record<string, unknown>> = {
      'result-without-turn': {},
      'sweep-timeout': {},
      'sweep-kill': { pid: 4242, startUs: 1, killKind: 'orphan' },
      'carve-link': { removed: 1, multiLinked: 0 },
      'messaging-open': {},
      'messaging-refused': { toHash: H('b'), recipientKind: 'name' },
      'init-tool-unknown': { tool: 'TeleportSession' },
    };
    const sample: Record<string, unknown> = { pid: 4242, startUs: 1, killKind: 'orphan', removed: 1, multiLinked: 0, toHash: H('b'), recipientKind: 'name', tool: 'TeleportSession' };
    expect(Object.keys(own)).toEqual([...SESSION_ANOMALY_REASONS]);
    expect(Object.keys(sample).sort()).toEqual([...SESSION_ANOMALY_FIELD_NAMES].sort());
    for (const why of SESSION_ANOMALY_REASONS) {
      const row = { hsid: HSID, why, ...own[why] };
      ok('session.anomaly', row);
      for (const k of Object.keys(own[why]!)) {
        const { [k]: _gone, ...rest } = row as Record<string, unknown>;
        bad('session.anomaly', rest);
      }
      for (const k of SESSION_ANOMALY_FIELD_NAMES) if (!(k in own[why]!)) bad('session.anomaly', { ...row, [k]: sample[k] });
    }
  });
  it('toHash is a tagged sha256, recipientKind is closed, tool is a plain name of 1..64 characters', () => {
    const r = { hsid: HSID, why: 'messaging-refused', toHash: H('b'), recipientKind: 'agent' };
    for (const k of ['agent', 'name', 'other']) ok('session.anomaly', { ...r, recipientKind: k });
    bad('session.anomaly', { ...r, recipientKind: 'peer' });
    bad('session.anomaly', { ...r, recipientKind: 'Agent' });
    bad('session.anomaly', { ...r, toHash: 'b'.repeat(64) }); // bare hex
    bad('session.anomaly', { ...r, toHash: `sha256:${'B'.repeat(64)}` });
    bad('session.anomaly', { ...r, toHash: `sha256:${'b'.repeat(63)}` });
    bad('session.anomaly', { ...r, to: 'other-session' }); // never the text
    const t = { hsid: HSID, why: 'init-tool-unknown' };
    ok('session.anomaly', { ...t, tool: 'A' });
    ok('session.anomaly', { ...t, tool: 'malformed_name' });
    ok('session.anomaly', { ...t, tool: `T${'x'.repeat(63)}` });
    for (const tool of ['', `T${'x'.repeat(64)}`, '1Tool', '_Tool', 'mcp__x__y ', 'Tool-Name', 'Tool Name', 'Tool\n', 7]) bad('session.anomaly', { ...t, tool });
  });
});

describe('8.3:linked-sessions: #repo-room rows', () => {
  const main = { kind: 'main' };
  const wt = { kind: 'wt', name: 'fix-leases' };
  const GOOD: Record<string, Record<string, unknown>> = {
    'room.joined': { hsid: HSID, repoId: REPO, lane: wt, branch: 'feat/linked-sessions', view: 'full', resumed: true },
    'room.left': { hsid: HSID, repoId: REPO, reason: 'exited' },
    'room.status': { hsid: HSID, repoId: REPO, textHash: H('c'), bytes: 41, tainted: false },
    'room.lane': { repoId: REPO, lane: main, from: 'refs/heads/main', to: 'c'.repeat(40), branch: 'main' },
    'room.overlap': { repoId: REPO, hsid: HSID, other: OTHER, path: 'src/kernel/room/fold.ts', via: 'lease', leaseId: LEASE },
    'lease.taken': { leaseId: LEASE, gen: 1, holder: HSID, repoId: REPO, lane: main, target: { path: 'src/kernel/' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: AT, noteHash: H('d') },
    'lease.renewed': { leaseId: LEASE, gen: 2, expiresAt: AT },
    'lease.enforced': { leaseId: LEASE, gen: 2, connId: CONN },
    'lease.released': { leaseId: LEASE, gen: 2, reason: 'human' },
    'lease.refused': { holder: HSID, repoId: REPO, target: { resource: 'git' }, why: 'conflict', against: [LEASE, LEASE2] },
    'request.lease.release': { leaseId: LEASE },
    'request.lease.enforce': { leaseId: LEASE },
  };
  it('the ten rows and the two asks are kernel-owned, closed and registered under the tag', () => {
    expect(Object.keys(GOOD)).toEqual([...ROOM_ROW_KINDS, ...LEASE_REQUEST_KINDS]);
    for (const k of Object.keys(GOOD)) {
      expect(EVENT_KINDS[k]).toMatchObject({ owner: 'kernel', reserved: '8.3:linked-sessions' });
      // kernel-owned: socket/log-append.ts refuses every principal's append of a kind whose owner is not userland
      expect(kindOwner(k)).toBe('kernel');
      expect(KIND_PAYLOADS[k]).toBeDefined();
      ok(k, GOOD[k]);
      bad(k, { ...GOOD[k], extra: 1 });
      const optional = KIND_PAYLOAD_OPTIONAL[k] ?? [];
      for (const key of KIND_PAYLOADS[k]!) {
        const { [key]: _gone, ...rest } = GOOD[k]!;
        if (optional.includes(key)) {
          // room.overlap's leaseId goes with via lease: the footprint form is checked below
          if (!(k === 'room.overlap' && key === 'leaseId')) ok(k, rest);
        } else bad(k, rest);
      }
    }
  });
  it('the labels are the spec table: room.status is a sensitive kind; names, branches, heads, paths and targets are sensitive fields', () => {
    expect(defaultLabelsFor('room.status')).toEqual({ audience: 'private', sensitivity: 'sensitive' });
    for (const k of [...ROOM_ROW_KINDS, ...LEASE_REQUEST_KINDS]) if (k !== 'room.status') expect(defaultLabelsFor(k)).toEqual({ audience: 'private', sensitivity: 'normal' });
    expect(EVENT_KINDS['room.joined']!.fieldLabels).toEqual({ lane: 'sensitive', branch: 'sensitive' });
    expect(EVENT_KINDS['room.lane']!.fieldLabels).toEqual({ lane: 'sensitive', from: 'sensitive', to: 'sensitive', branch: 'sensitive' });
    expect(EVENT_KINDS['room.overlap']!.fieldLabels).toEqual({ path: 'sensitive' });
    expect(EVENT_KINDS['lease.taken']!.fieldLabels).toEqual({ target: 'sensitive', lane: 'sensitive', noteHash: 'sensitive' });
    expect(EVENT_KINDS['lease.refused']!.fieldLabels).toEqual({ target: 'sensitive' });
    for (const k of ['room.left', 'lease.renewed', 'lease.enforced', 'lease.released']) expect(EVENT_KINDS[k]!.fieldLabels).toBeUndefined();
  });
  it('a lane is main, or a named worktree', () => {
    const j = GOOD['room.joined']!;
    ok('room.joined', { ...j, lane: main });
    bad('room.joined', { ...j, lane: { kind: 'wt' } });
    bad('room.joined', { ...j, lane: { kind: 'main', name: 'x' } });
    bad('room.joined', { ...j, lane: { kind: 'branch', name: 'x' } });
    bad('room.joined', { ...j, lane: 'wt:fix-leases' });
    bad('room.joined', { ...j, lane: { kind: 'wt', name: 'a\u202eb' } }); // a format character
    bad('room.joined', { ...j, lane: { kind: 'wt', name: 'a\nb' } });
    bad('room.joined', { ...j, lane: { kind: 'wt', name: 'n'.repeat(81) } });
    bad('room.joined', { ...j, lane: { kind: 'wt', name: 'x', path: '/tmp/x' } });
  });
  it('a branch is a plain ref name of at most 80 characters; a view and a reason are closed', () => {
    const j = GOOD['room.joined']!;
    for (const branch of ['-rf', '/x', 'a..b', 'a/', 'a.lock', 'a b', 'a\u0000b', 'b'.repeat(81), '']) bad('room.joined', { ...j, branch });
    ok('room.joined', { ...j, branch: 'b'.repeat(80) });
    for (const view of ROOM_VIEWS) ok('room.joined', { ...j, view });
    bad('room.joined', { ...j, view: 'all' });
    bad('room.joined', { ...j, resumed: false });
    bad('room.joined', { ...j, repoId: '/Users/x/repo' });
    for (const reason of ['exited', 'orphaned', 'drained', 'refused']) ok('room.left', { ...GOOD['room.left'], reason });
    bad('room.left', { ...GOOD['room.left'], reason: 'crashed' });
    bad('room.status', { ...GOOD['room.status'], text: 'working on the fold' }); // the body is a blob, never in the row
    bad('room.status', { ...GOOD['room.status'], bytes: -1 });
    bad('room.status', { ...GOOD['room.status'], tainted: 'no' });
  });
  it('room.lane carries what HEAD held: a branch ref or a commit id', () => {
    const l = GOOD['room.lane']!;
    ok('room.lane', { ...l, from: 'd'.repeat(64), to: 'refs/heads/feat/x' });
    // `unnamed`: a branch git accepts and a row cannot carry; it is never beside a branch name
    const { branch: _b, ...noBranch } = l;
    expect(ROOM_HEAD_UNNAMED).toBe('unnamed');
    ok('room.lane', { ...noBranch, to: ROOM_HEAD_UNNAMED });
    ok('room.lane', { ...l, from: ROOM_HEAD_UNNAMED, to: 'refs/heads/main' });
    ok('room.lane', { ...l, to: 'refs/heads/unnamed', branch: 'unnamed' }); // a real branch of that name is another value
    bad('room.lane', { ...l, to: ROOM_HEAD_UNNAMED });
    for (const head of ['Unnamed', 'unnamed ', 'refs/heads/feature/#1']) bad('room.lane', { ...noBranch, to: head });
    for (const head of ['main', 'ref: refs/heads/main', 'refs/tags/v1', 'refs/heads/', 'refs/heads/a..b', 'c'.repeat(39), 'C'.repeat(40), '']) bad('room.lane', { ...l, to: head });
  });
  it('room.overlap names a file path, and a lease exactly when via is lease', () => {
    const o = GOOD['room.overlap']!;
    const { leaseId: _l, ...noLease } = o;
    ok('room.overlap', { ...noLease, via: 'footprint' });
    bad('room.overlap', { ...o, via: 'footprint' });
    bad('room.overlap', noLease);
    bad('room.overlap', { ...o, via: 'notice' });
    bad('room.overlap', { ...o, other: HSID });
    for (const p of ['/abs/path', '../up', 'a//b', 'src/', 'a\\b', 'C:/x', '', 'a\nb', null, undefined]) bad('room.overlap', { ...o, path: p });
    // no path at all: a file whose path a row cannot carry; the lease rules hold all the same
    const { path: _p, ...noPath } = o;
    ok('room.overlap', noPath);
    const { leaseId: _i, ...bare } = noPath;
    ok('room.overlap', { ...bare, via: 'footprint' });
    bad('room.overlap', bare);
  });
  it('a lease target is one path (a file, or a subtree with one trailing slash) or one resource name', () => {
    const t = GOOD['lease.taken']!;
    for (const target of [{ path: 'README.md' }, { path: 'src/kernel/' }, { resource: 'git' }, { resource: 'x-my-thing' }]) ok('lease.taken', { ...t, target });
    for (const target of [{}, { path: 'a', resource: 'git' }, { path: '/abs' }, { path: 'a/../b' }, { path: 'src//' }, { path: 'src/*.ts/..' }, { resource: 'Git' }, { resource: 'tests:full' }, { resource: 'r'.repeat(41) }, { resource: '' }, { glob: '**' }, 'git']) {
      bad('lease.taken', { ...t, target });
    }
    // NFC only: a decomposed name is refused, its composed form passes
    ok('lease.taken', { ...t, target: { path: 'caf\u00e9.md' } });
    bad('lease.taken', { ...t, target: { path: 'cafe\u0301.md' } });
    // the file-path rule is event.ts isRepoRelPath's plus NFC; a subtree is only a lease target
    for (const p of ['a', 'a/b.ts', 'a/', '/a', '../a', 'a//b', 'a\\b', '', 'C:/a']) {
      expect(isRoomFilePath(p)).toBe(isRepoRelPath(p));
      expect(isLeasePath(p)).toBe(isRepoRelPath(p.endsWith('/') ? p.slice(0, -1) : p));
    }
  });
  it('state, mode and scope are closed; a known resource has its own scope; an unknown one is never enforced', () => {
    const t = GOOD['lease.taken']!;
    expect([...LEASE_STATES]).toEqual(['advisory', 'enforced']);
    expect([...LEASE_MODES]).toEqual(['exclusive', 'shared']);
    expect([...LEASE_SCOPES]).toEqual(['lane', 'repo']);
    expect(LEASE_KNOWN_RESOURCE_NAMES).toEqual(['git', 'install', 'build', 'tests-full', 'paradigm-commit', 'release']);
    for (const r of LEASE_KNOWN_RESOURCE_NAMES) expect(LEASE_RESOURCE_PATTERN.test(r)).toBe(true);
    for (const r of LEASE_KNOWN_RESOURCES.lane) {
      ok('lease.taken', { ...t, target: { resource: r }, scope: 'lane', state: 'enforced' });
      ok('lease.taken', { ...t, target: { resource: r }, scope: 'lane', state: 'advisory' }); // a tainted holder
      bad('lease.taken', { ...t, target: { resource: r }, scope: 'repo', state: 'enforced' });
    }
    for (const r of LEASE_KNOWN_RESOURCES.repo) {
      ok('lease.taken', { ...t, target: { resource: r }, scope: 'repo', state: 'enforced' });
      bad('lease.taken', { ...t, target: { resource: r }, scope: 'lane', state: 'enforced' });
    }
    ok('lease.taken', { ...t, target: { resource: 'my-thing' }, state: 'advisory' });
    bad('lease.taken', { ...t, target: { resource: 'my-thing' }, state: 'enforced' });
    // a path lease is never TAKEN enforced, whatever its depth: only a later lease.enforced{connId} row enforces one
    ok('lease.taken', { ...t, state: 'advisory' });
    bad('lease.taken', { ...t, state: 'enforced' });
    bad('lease.taken', { ...t, target: { path: 'README.md' }, state: 'enforced' });
    ok('lease.taken', { ...t, target: { resource: 'git' }, scope: 'lane', state: 'enforced' }); // a known resource is enforced at grant
    bad('lease.taken', { ...t, scope: 'repo' }); // a path lease has lane scope
    bad('lease.taken', { ...t, state: 'held' });
    bad('lease.taken', { ...t, mode: 'write' });
    bad('lease.taken', { ...t, gen: 0 });
    bad('lease.taken', { ...t, leaseId: `card:${U('C')}` });
    bad('lease.taken', { ...t, expiresAt: 'in an hour' });
    bad('lease.taken', { ...t, note: 'mine' }); // the note is a blob
  });
  it('release reasons and refusal whys are closed; against names leases', () => {
    for (const reason of ['released', 'expired', 'holder-exited', 'idle', 'human']) ok('lease.released', { ...GOOD['lease.released'], reason });
    bad('lease.released', { ...GOOD['lease.released'], reason: 'evicted' });
    const r = GOOD['lease.refused']!;
    for (const why of ['conflict', 'cap', 'cooldown', 'bad-target']) ok('lease.refused', { ...r, why });
    bad('lease.refused', { ...r, why: 'lease-conflict' }); // the wire reason, not the row's why
    ok('lease.refused', { ...r, why: 'cap', against: [] });
    bad('lease.refused', { ...r, against: [LEASE, LEASE] });
    bad('lease.refused', { ...r, against: [HSID] });
    bad('lease.refused', { ...r, against: LEASE });
    bad('lease.enforced', { ...GOOD['lease.enforced'], connId: HSID });
    for (const k of LEASE_REQUEST_KINDS) {
      bad(k, { leaseId: 'lease:1' });
      bad(k, { leaseId: LEASE, hsid: HSID });
      bad(k, {});
    }
  });
  it('the caps, the ttl bounds and the descriptor', () => {
    expect(ROOM_CAPS).toMatchObject({ leasesPerParticipant: 32, leasesPerRoom: 256, participants: 64, targetsPerCall: 16, footprint: 64, notices: 10 });
    expect(LEASE_TTL_MIN).toEqual({ path: { min: 5, max: 240, default: 60 }, resource: { min: 1, max: 15, default: 5 } });
    const d = CLIENT_API_DESCRIPTOR.rooms;
    expect(d.feature).toBe('rooms');
    expect(d.rows).toEqual([...ROOM_ROW_KINDS]);
    expect(d.requests).toEqual(['request.lease.release', 'request.lease.enforce']);
    expect(d.lease.resourcePattern).toBe('^[a-z0-9-]{1,40}$');
    expect(d.lease.knownResources).toEqual({ lane: ['git', 'install', 'build'], repo: ['tests-full', 'paradigm-commit', 'release'] });
    expect(d.refusals).toEqual(['leased', 'lease-conflict', 'lease-cap', 'lease-cooldown', 'bad-target']);
    for (const r of d.refusals) {
      expect(REFUSAL_REASONS).toContain(r);
      expect(ADDITIVE_ENUMS['refusal.reason']).toContain(r);
    }
    expect(new Set(REFUSAL_REASONS).size).toBe(REFUSAL_REASONS.length); // no reason is listed twice
    expect(LOOP_LAND_WAIT_REASONS).toContain('leased');
    expect(CLIENT_API_DESCRIPTOR.loops.landWaitReasons).toContain('leased');
    expect(GIT_VERB_REASONS).toContain('leased');
    expect(RESERVED_HELLO_FEATURES).toContain('rooms');
  });
  it('8.4:app-link retired the phase 2 names: no kind, no payload check, no tool, no reserved list', () => {
    // section 1.5 of the design: room.post, room.read, request.room.post, gnomon_room_post, gnomon_room_read
    expect([...APP_RETIRED_KINDS]).toEqual(['room.post', 'room.read', 'request.room.post']);
    for (const k of APP_RETIRED_KINDS) {
      expect(EVENT_KIND_NAMES).not.toContain(k);
      expect(EVENT_KINDS[k]).toBeUndefined();
      expect(KIND_PAYLOADS[k]).toBeUndefined();
      expect(validateKindPayload(k, {})[0]).toContain('no closed payload check');
    }
    expect([...ROOM_TOOLS]).toEqual(['gnomon_room', 'gnomon_lease', 'gnomon_lease_release', 'gnomon_room_status']);
    expect(CLIENT_API_DESCRIPTOR.rooms).not.toHaveProperty('reserved');
    expect(CLIENT_API_DESCRIPTOR.rooms.tools).toEqual([...ROOM_TOOLS]);
  });
});

describe('8.3:linked-sessions: status.rooms', () => {
  const lease = { leaseId: LEASE, gen: 1, holder: HSID, lane: { kind: 'main' }, target: { path: 'src/' }, scope: 'lane', mode: 'exclusive', state: 'advisory', stale: false, expiresAt: AT, note: 'refactoring the fold' };
  const full = { hsid: HSID, lane: { kind: 'main' }, branch: 'main', view: 'full', state: 'working', lastActiveAt: AT, tainted: false, footprint: { n: 70, paths: ['src/a.ts'] }, status: { text: 'on the fold', at: AT, tainted: false }, leases: [LEASE] };
  const loop = { hsid: OTHER, lane: { kind: 'wt', name: 'loop-1' }, view: 'lane-state', state: 'idle', lastActiveAt: AT, tainted: true, footprint: { n: 0, paths: [] }, leases: [] };
  const room = { repoId: REPO, label: 'a-gnomon', participants: [full, loop], hidden: { n: 1 }, leases: [lease] };
  const rooms = (over: Record<string, unknown> = {}) => [{ ...room, ...over }];
  const good = (v: unknown) => expect(validateStatusRooms(v)).toEqual([]);
  const wrong = (v: unknown) => expect(validateStatusRooms(v).length).toBeGreaterThan(0);
  it('the reserved field and the specified shape', () => {
    expect(STATUS_RESERVED_FIELDS.rooms).toEqual({ reserved: '8.3:linked-sessions', section: '§3.10' });
    expect(CLIENT_API_DESCRIPTOR.rooms.status).toMatchObject({
      field: 'status.rooms',
      keys: ['repoId', 'label', 'participants', 'hidden', 'leases'],
      participantKeys: ['hsid', 'lane', 'branch', 'view', 'state', 'lastActiveAt', 'tainted', 'footprint', 'status', 'leases'],
      leaseKeys: ['leaseId', 'gen', 'holder', 'lane', 'target', 'scope', 'mode', 'state', 'stale', 'expiresAt', 'note'],
    });
    good([]);
    good(rooms());
    const { note: _n, ...noNote } = lease;
    good(rooms({ leases: [noNote] }));
  });
  it('closed at every level', () => {
    wrong({});
    wrong(rooms({ extra: 1 }));
    wrong(rooms({ repoId: '/Users/x/repo' }));
    wrong(rooms({ label: 'a\nb' }));
    wrong(rooms({ hidden: { n: -1 } }));
    wrong(rooms({ hidden: { n: 1, hsids: [] } }));
    wrong(rooms({ participants: [{ ...full, state: 'thinking' }] }));
    // the holder's taint is required at every view
    wrong(rooms({ participants: [{ ...full, tainted: 'no' }] }));
    wrong(rooms({ participants: [(({ tainted: _t, ...rest }) => rest)(full)] }));
    wrong(rooms({ participants: [(({ tainted: _t, ...rest }) => rest)(loop)] }));
    wrong(rooms({ participants: [{ ...full, cwd: '/Users/x' }] }));
    wrong(rooms({ participants: [{ ...full, footprint: { n: 0, paths: ['src/a.ts'] } }] }));
    wrong(rooms({ participants: [{ ...full, footprint: { n: 1, paths: ['/abs'] } }] }));
    wrong(rooms({ participants: [{ ...full, status: { text: 's'.repeat(201), at: AT, tainted: false } }] }));
    wrong(rooms({ participants: [{ ...full, status: { text: 'ok', at: AT } }] }));
    wrong(rooms({ leases: [{ ...lease, stale: 'no' }] }));
    wrong(rooms({ leases: [{ ...lease, note: 'n'.repeat(121) }] }));
    wrong(rooms({ leases: [{ ...lease, target: { path: '/abs' } }] }));
    const { hidden: _h, ...noHidden } = room;
    wrong([noHidden]);
  });
  it('a loop session shows lane and state only; a hidden one lane and leases only', () => {
    wrong(rooms({ participants: [{ ...loop, branch: 'main' }] }));
    wrong(rooms({ participants: [{ ...loop, leases: [LEASE] }] }));
    wrong(rooms({ participants: [{ ...loop, footprint: { n: 1, paths: ['a'] } }] }));
    wrong(rooms({ participants: [{ ...loop, status: { text: 'x', at: AT, tainted: false } }] }));
    good(rooms({ participants: [{ ...loop, view: 'lane-leases', leases: [LEASE] }] }));
    wrong(rooms({ participants: [{ ...loop, view: 'lane-leases', status: { text: 'x', at: AT, tainted: false } }] }));
  });
  it('the caps hold', () => {
    wrong(rooms({ participants: Array.from({ length: 65 }, () => loop) }));
    wrong(rooms({ leases: Array.from({ length: 257 }, () => lease) }));
    wrong(rooms({ participants: [{ ...full, leases: Array.from({ length: 33 }, () => LEASE) }] }));
    wrong(rooms({ participants: [{ ...full, footprint: { n: 65, paths: Array.from({ length: 65 }, (_x, i) => `f${i}.ts`) } }] }));
  });
});

describe('8.3:linked-sessions: #config-prefs', () => {
  const LAYOUT = { name: 'desk', visible: { sessions: true, transcript: true, stack: true, workshop: false }, stackWide: false, workshop: 'footer' };
  const prefs = {
    theme: 'night',
    motion: 'reduced',
    layout: LAYOUT,
    pastOpen: true,
    groupsCollapsed: [H('1'), H('2')],
    pinnedLocations: [H('3')],
    composerTall: false,
    modelLast: 'opus',
    modelByFolder: { '/Users/x/repo': 'claude-opus-5-5', 'C:\\Users\\x\\repo': 'default' },
    standingOfferedDay: '2026-12-15',
    dictationDelayMs: 'off',
    voicePreset: 'send-word',
    voiceCapture: 'toggle',
  };
  it('the closed key set, exactly the spec table, with one check per key', () => {
    expect([...PREF_KEYS]).toEqual(['theme', 'motion', 'layout', 'pastOpen', 'groupsCollapsed', 'pinnedLocations', 'composerTall', 'modelLast', 'modelByFolder', 'standingOfferedDay', 'dictationDelayMs', 'voicePreset', 'voiceCapture']);
    expect(Object.keys(PREF_VALIDATORS)).toEqual([...PREF_KEYS]);
    expect(Object.keys(prefs)).toEqual([...PREF_KEYS]);
    expect(validatePrefs(prefs)).toEqual([]);
    expect(validatePrefs({})).toEqual([]);
    for (const k of PREF_KEYS) expect(validatePrefs({ [k]: prefs[k] })).toEqual([]);
    expect(CLIENT_API_DESCRIPTOR.prefs.keys).toEqual([...PREF_KEYS]);
    expect(CLIENT_API_DESCRIPTOR.prefs.maxBytes).toBe(8192);
    expect(Object.keys(CLIENT_API_DESCRIPTOR.prefs.values)).toEqual([...PREF_KEYS]);
    expect(CLIENT_API_DESCRIPTOR.prefs.selectionOnly).toEqual(['dictationDelayMs', 'voicePreset', 'voiceCapture']);
    expect(RESERVED_HELLO_FEATURES).toContain('prefs');
  });
  it('layout is the closed Layout shape: {name, visible:{sessions, transcript, stack, workshop}, stackWide, workshop}', () => {
    // The shape is the GUI's Layout (packages/gnomon-gui/src/core/commands.ts: Layout, PANES, WORKSHOP_PLACES), written
    // out again here because contracts never imports the GUI package. NOTE for slice 6 (#config-prefs, GUI): add the
    // parity test there, asserting PANES equals PREF_LAYOUT_PANES, WORKSHOP_PLACES equals PREF_LAYOUT_WORKSHOP_PLACES
    // and that every PRESETS entry and serializeLayout output passes PREF_VALIDATORS.layout.
    expect([...PREF_LAYOUT_KEYS]).toEqual(['name', 'visible', 'stackWide', 'workshop']);
    expect([...PREF_LAYOUT_PANES]).toEqual(['sessions', 'transcript', 'stack', 'workshop']);
    expect([...PREF_LAYOUT_WORKSHOP_PLACES]).toEqual(['footer', 'right', 'left']);
    expect(PREF_LAYOUT_NAME_MAX).toBe(40);
    expect(CLIENT_API_DESCRIPTOR.prefs.values.layout).toEqual({
      keys: ['name', 'visible', 'stackWide', 'workshop'],
      nameMax: 40,
      visibleKeys: ['sessions', 'transcript', 'stack', 'workshop'],
      workshopPlaces: ['footer', 'right', 'left'],
      maxBytes: 2048,
    });
    for (const workshop of PREF_LAYOUT_WORKSHOP_PLACES) expect(validatePrefs({ layout: { ...LAYOUT, workshop } })).toEqual([]);
    for (const name of ['desk', 'focus', 'decide', 'custom', 'my layout', 'n'.repeat(40)]) expect(validatePrefs({ layout: { ...LAYOUT, name } })).toEqual([]);
    expect(validatePrefs({ layout: { ...LAYOUT, visible: { sessions: false, transcript: true, stack: false, workshop: false }, stackWide: true } })).toEqual([]);
  });
  it('an unknown key and a value outside its closed set are refused', () => {
    const no = (v: unknown) => expect(validatePrefs(v).length).toBeGreaterThan(0);
    no(null);
    no([]);
    no({ ...prefs, kernelPublicKey: 'x' });
    no({ ...prefs, 'voice.liabilityAck': AT }); // a consent record is never a preference
    const out: Record<string, unknown[]> = {
      theme: ['dark', 'Day', 1, null],
      motion: ['reduce', 'system', true],
      layout: [
        'desk',
        [],
        null,
        {},
        { ...LAYOUT, extra: 1 },
        { ...LAYOUT, visible: { ...LAYOUT.visible, shuttle: true } },
        { ...LAYOUT, visible: { sessions: true, transcript: true, stack: true } },
        { ...LAYOUT, visible: { ...LAYOUT.visible, stack: 'yes' } },
        { ...LAYOUT, stackWide: 0 },
        { ...LAYOUT, workshop: 'top' },
        { ...LAYOUT, name: '' },
        { ...LAYOUT, name: 'n'.repeat(41) },
        { ...LAYOUT, name: 'de\u202esk' },
        { ...LAYOUT, name: 'de\nsk' },
        { name: 'desk', visible: LAYOUT.visible, stackWide: false },
      ],
      pastOpen: ['1', 1, null],
      groupsCollapsed: [[`/Users/x/repo`], ['a'.repeat(64)], [H('1'), H('1')], Array.from({ length: 65 }, (_x, i) => `sha256:${i.toString(16).padStart(64, '0')}`), H('1')],
      pinnedLocations: [['~/repo'], [7]],
      composerTall: ['yes'],
      modelLast: ['--help', 'gpt-4', '', 'claude opus'],
      modelByFolder: [{ 'relative/path': 'opus' }, { '/Users/x/\u202erepo': 'opus' }, { '/Users/x/repo\n': 'opus' }, { '/Users/x/repo': '--flag' }, { '//server/share': 'opus' }, ['/x'], Object.fromEntries(Array.from({ length: 65 }, (_x, i) => [`/r/${i}`, 'opus']))],
      standingOfferedDay: ['today', '2026-13-01', '2026-12-15T00:00:00Z', 20261215],
      dictationDelayMs: [4000, '3000', null, 0],
      voicePreset: ['off', 'ambient', 'word'],
      voiceCapture: ['ptt', 'closed'],
    };
    expect(Object.keys(out)).toEqual([...PREF_KEYS]);
    for (const k of PREF_KEYS) for (const v of out[k]!) no({ [k]: v });
    for (const d of [3000, 5000, 8000, 15000, 'off']) expect(validatePrefs({ dictationDelayMs: d })).toEqual([]);
    expect(validatePrefs({ groupsCollapsed: Array.from({ length: 64 }, (_x, i) => `sha256:${i.toString(16).padStart(64, '0')}`) })).toEqual([]);
  });
  it('the object is at most 8 KiB of canonical JSON, and the layout at most 2 KiB', () => {
    expect(PREFS_MAX_BYTES).toBe(8192);
    expect(PREFS_LAYOUT_MAX_BYTES).toBe(2048);
    const folders = (n: number, pad: number) => Object.fromEntries(Array.from({ length: n }, (_x, i) => [`/Users/x/${String(i).padStart(3, '0')}${'d'.repeat(pad)}`, 'claude-opus-5-5']));
    const under = { modelByFolder: folders(64, 80) };
    const over = { modelByFolder: folders(64, 120) };
    expect(utf8(canonicalJson(under)).length).toBeLessThanOrEqual(PREFS_MAX_BYTES);
    expect(utf8(canonicalJson(over)).length).toBeGreaterThan(PREFS_MAX_BYTES);
    expect(validatePrefs(under)).toEqual([]);
    expect(validatePrefs(over).length).toBeGreaterThan(0);
    // the closed layout is far under its own cap: the largest one (a 40 code point name of 4-byte characters)
    const widest = { ...LAYOUT, name: '\u{1F600}'.repeat(40), workshop: 'footer' };
    expect(validatePrefs({ layout: widest })).toEqual([]);
    expect(utf8(canonicalJson(widest)).length).toBeLessThanOrEqual(PREFS_LAYOUT_MAX_BYTES);
  });
  it('config.prefs{principal, deviceId, connId, rev, prefs}: closed, kernel-owned, the whole object in every row', () => {
    const row = { principal: PRINCIPAL, deviceId: DEVICE, connId: CONN, rev: 1, prefs };
    expect(EVENT_KINDS['config.prefs']).toMatchObject({ owner: 'kernel', sensitivity: 'normal', fieldLabels: { prefs: 'sensitive' } });
    expect(EVENT_KINDS['config.prefs']!.reserved).toBeUndefined(); // the kind predates the move; its payload is what moved
    expect(KIND_PAYLOADS['config.prefs']).toEqual([...CONFIG_PREFS_KEYS]);
    expect(CLIENT_API_DESCRIPTOR.prefs.row).toEqual({ kind: 'config.prefs', keys: ['principal', 'deviceId', 'connId', 'rev', 'prefs'] });
    ok('config.prefs', row);
    ok('config.prefs', { ...row, prefs: {} });
    for (const k of CONFIG_PREFS_KEYS) {
      const { [k]: _gone, ...rest } = row;
      bad('config.prefs', rest);
    }
    bad('config.prefs', { ...row, rev: 0 });
    bad('config.prefs', { ...row, rev: 1.5 });
    bad('config.prefs', { ...row, principal: 'founder' });
    bad('config.prefs', { ...row, deviceId: 'my-mac' });
    bad('config.prefs', { ...row, connId: HSID });
    bad('config.prefs', { ...row, prefs: { theme: 'dark' } });
    bad('config.prefs', { ...row, prefs: { unknown: 1 } });
    bad('config.prefs', { ...row, set: {} });
  });
  it('request.config.prefs{base, set} is dispatcher-only (not an event kind); null puts a key back to its default', () => {
    expect(CONFIG_PREFS_REQUEST).toBe('request.config.prefs');
    expect(EVENT_KINDS[CONFIG_PREFS_REQUEST]).toBeUndefined();
    expect(CLIENT_API_DESCRIPTOR.prefs.request).toMatchObject({ kind: 'request.config.prefs', keys: ['base', 'set'], dispatcherOnly: true, unset: null, writesPerMinute: 30 });
    expect(validateConfigPrefsRequest({ base: 0, set: { theme: 'day' } })).toEqual([]);
    expect(validateConfigPrefsRequest({ base: 7, set: { theme: null, pastOpen: true } })).toEqual([]);
    for (const v of [{}, { base: 0 }, { set: { theme: 'day' } }, { base: -1, set: { theme: 'day' } }, { base: 0, set: {} }, { base: 0, set: { theme: 'dark' } }, { base: 0, set: { nope: 1 } }, { base: 0, set: { theme: 'day' }, deviceId: DEVICE }, { base: '0', set: { theme: 'day' } }, { base: 0, set: ['theme'] }]) {
      expect(validateConfigPrefsRequest(v).length).toBeGreaterThan(0);
    }
    const next = applyPrefsSet({ theme: 'night', pastOpen: true }, { theme: null, motion: 'full' });
    expect(next).toEqual({ pastOpen: true, motion: 'full' });
    expect(validatePrefs(next)).toEqual([]);
  });
  it('the auth result field prefs{rev, values}', () => {
    expect([...AUTH_PREFS_KEYS]).toEqual(['rev', 'values']);
    expect(CLIENT_API_DESCRIPTOR.prefs.authResult).toEqual({ field: 'prefs', keys: ['rev', 'values'] });
    expect(validateAuthPrefs({ rev: 0, values: {} })).toEqual([]);
    expect(validateAuthPrefs({ rev: 3, values: prefs })).toEqual([]);
    for (const v of [{ rev: 0 }, { values: {} }, { rev: -1, values: {} }, { rev: 0, values: { theme: 'dark' } }, { rev: 0, values: {}, keys: [] }, null]) expect(validateAuthPrefs(v).length).toBeGreaterThan(0);
  });
});

describe('8.3:linked-sessions: the voice liability acknowledgement', () => {
  it('the ask and the kernel-signed row are closed; the row is kernel-owned inside the userland voice namespace', () => {
    expect(EVENT_KINDS['voice.liability.ack']).toMatchObject({ owner: 'kernel', reserved: '8.3:linked-sessions' });
    expect(EVENT_KINDS['request.voice.liability.ack']).toMatchObject({ owner: 'kernel', reserved: '8.3:linked-sessions' });
    expect(kindOwner('voice.liability.ack')).toBe('kernel');
    expect(kindOwner('voice.turn.user')).toBe('userland');
    ok('request.voice.liability.ack', { textHash: VOICE_LIABILITY_ACK_HASH });
    bad('request.voice.liability.ack', { textHash: 'I understand' });
    bad('request.voice.liability.ack', { textHash: VOICE_LIABILITY_ACK_HASH, principal: PRINCIPAL });
    bad('request.voice.liability.ack', {});
    const row = { principal: PRINCIPAL, textHash: VOICE_LIABILITY_ACK_HASH, at: AT };
    ok('voice.liability.ack', row);
    bad('voice.liability.ack', { ...row, at: 'now' });
    bad('voice.liability.ack', { ...row, principal: 'founder' });
    bad('voice.liability.ack', { ...row, textHash: VOICE_LIABILITY_ACK_HASH.slice(7) });
    bad('voice.liability.ack', { ...row, text: 'Anyone near my mic can send for me' });
    for (const k of ['principal', 'textHash', 'at'] as const) {
      const { [k]: _gone, ...rest } = row;
      bad('voice.liability.ack', rest);
    }
  });
  it('status.voice.liabilityAck{at} and the descriptor', () => {
    expect(STATUS_RESERVED_FIELDS['voice.liabilityAck']).toEqual({ reserved: '8.3:linked-sessions', section: '§11.3' });
    expect(CLIENT_API_DESCRIPTOR.voiceLiabilityAck).toEqual({
      request: { kind: 'request.voice.liability.ack', keys: ['textHash'] },
      row: { kind: 'voice.liability.ack', keys: ['principal', 'textHash', 'at'] },
      status: { field: 'status.voice.liabilityAck', keys: ['at'] },
    });
    expect(KIND_PAYLOADS['voice.liability.ack']).toEqual(['principal', 'textHash', 'at']);
    expect(KIND_PAYLOADS['request.voice.liability.ack']).toEqual(['textHash']);
  });
});
