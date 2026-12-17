/**
 * #gui-room (core/room.ts, ui/room-rail.ts): the page's room state and the session rail's location groups
 * (spec §3.10 "Client API and GUI"; 8.3:linked-sessions slices 13 and 14; design luna-room-ui.md revision 3).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crockford, PREF_VALIDATORS, ROOMS_HELLO_FEATURE, sha256, sha256Tagged, validateConfigPrefsRequest, validateStatusRooms } from '@a-company/gnomon-contracts';
import { describe, expect, it } from 'vitest';
import { GUI_FEATURES } from '../src/core/client.js';
import { displayPath } from '../src/core/launch.js';
import { PREFS_DEBOUNCE_MS, PrefsStore, type PrefsSendRequest } from '../src/core/prefs.js';
import type { MiniDoc } from '../src/core/render.js';
import { buildRail, FOLD_OVER, folderLocationHash, folderParts, groupLaunch, groupOpenRequest, hashList, isLocationHash, LOCATION_LIST_MAX, pinKeysOf, railStateWord, RoomState, sessionSaidName, stapleOf, unpinKeysOf, withHashes, type RailGroupView, type RailSession } from '../src/core/room.js';
import { groupEl, rowMarksEl, rowNameEl } from '../src/ui/room-rail.js';
import { ROOM_LEAF_READY } from '../src/ui/room-leaf.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');
const RAIL = readFileSync(path.join(ROOT, 'src/ui/room-rail.ts'), 'utf8');

const ulid = (seed: string): string => `01J${crockford(sha256(seed)).toUpperCase().slice(0, 23)}`;
const hs = (name: string): string => `hsid:v1:${ulid(`hsid ${name}`)}`;
const repo = (name: string): string => sha256Tagged(`repo ${name}`);
const leaseId = (name: string): string => `lease:${ulid(`lease ${name}`)}`;
const KERNEL = 'p:abcd1234/kernel';
const AT = '2026-12-15T14:00:00.000Z';
const NOW = Date.parse('2026-12-15T14:12:30.000Z');
const HOSTILE = `<img src=x onerror=alert(1)>"'`;

const MAIN = { kind: 'main' } as const;
const WT = { kind: 'wt', name: 'fix-rounding' } as const;
const part = (hsid: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ hsid, lane: MAIN, view: 'full', state: 'idle', lastActiveAt: AT, tainted: false, footprint: { n: 0, paths: [] }, leases: [], ...o });
const lease = (name: string, holder: string, target: Record<string, string>, o: Record<string, unknown> = {}): Record<string, unknown> => ({ leaseId: leaseId(name), gen: 1, holder, lane: MAIN, target, scope: 'lane', mode: 'exclusive', state: 'advisory', stale: false, expiresAt: '2026-12-15T14:45:00.000Z', ...o });
const room = (name: string, participants: Record<string, unknown>[], leases: Record<string, unknown>[] = [], label = name): Record<string, unknown> => ({ repoId: repo(name), label, participants, hidden: { n: participants.filter((p) => p.view === 'lane-leases').length }, leases });

let seq = 0;
const sess = (name: string, o: Partial<RailSession> = {}): RailSession => ({ hsid: hs(name), title: name, name: null, state: 'idle', pending: 0, openedSeq: ++seq, cwd: null, repo: null, worktree: null, loop: false, hidden: false, lastAt: AT, ...o });
const state = (rooms: unknown, negotiated = true, head = 10): RoomState => {
  const s = new RoomState();
  s.reset(negotiated);
  s.setStatus(rooms, head);
  return s;
};
const rail = (sessions: RailSession[], rooms: RoomState, o: Partial<Parameters<typeof buildRail>[0]> = {}) => buildRail({ sessions, rooms, collapsed: [], pinned: [], ...o });
const group = (v: { groups: RailGroupView[] }, name: string): RailGroupView => {
  const g = v.groups.find((x) => x.name === name);
  if (!g) throw new Error(`no group ${name}: ${v.groups.map((x) => x.name).join(', ')}`);
  return g;
};

/** The billing room of the design: ui and docs in the main checkout, api in a worktree, one hidden session holding git. */
function billing() {
  const ui = sess('billing-ui', { name: 'billing-ui', cwd: '/Users/matt/code/billing', repo: 'billing', state: 'streaming', pending: 1 });
  const docs = sess('billing-docs', { name: 'billing-docs', cwd: '/Users/matt/code/billing', repo: 'billing' });
  const api = sess('billing-api', { name: 'billing-api', cwd: '/Users/matt/code/billing', repo: 'billing', worktree: '/Users/matt/code/billing/.claude/worktrees/fix-rounding', state: 'streaming' });
  const hidden = hs('billing-hidden');
  const rooms = [
    room(
      'billing',
      [part(ui.hsid, { branch: 'main', state: 'waiting-on-human', leases: [leaseId('ui')] }), part(docs.hsid, { branch: 'main', tainted: true, leases: [leaseId('docs')] }), part(hidden, { view: 'lane-leases', leases: [leaseId('git')] }), part(api.hsid, { lane: WT, branch: 'fix/rounding-once', state: 'working', leases: [leaseId('api')] })],
      [lease('ui', ui.hsid, { path: 'src/totals/' }, { state: 'enforced', gen: 2 }), lease('docs', docs.hsid, { path: 'docs/' }, { stale: true }), lease('git', hidden, { resource: 'git' }, { state: 'enforced' }), lease('api', api.hsid, { path: 'src/routes/' }, { lane: WT })],
    ),
  ];
  return { ui, docs, api, hidden, rooms };
}

describe('#gui-room: the page offers the hello feature `rooms`', () => {
  it('GUI_FEATURES names the contract’s feature, beside prefs', () => {
    expect(GUI_FEATURES).toContain(ROOMS_HELLO_FEATURE);
    expect(GUI_FEATURES).toContain('prefs');
  });
  it('the page reads status.rooms where it reads status, resets the room state per connection, and applies room rows from the one follow', () => {
    expect(APP.match(/roomState\.setStatus\(status\.rooms, store\.head\)/g)).toHaveLength(2);
    expect(APP).toContain('roomState.reset(Array.isArray(out.session.hello.features) && out.session.hello.features.includes(ROOMS_FEATURE))');
    expect(APP).toMatch(/dictationRow\(r\);[^\n]*\n\s+roomRow\(r\);/);
    // one log follow: the page never asks for a second one
    expect(APP.match(/followLog\(c, logStore\)/g)).toHaveLength(2); // the first follow, and its restart when the kernel ends it
    expect(APP.match(/followLog\(/g)).toHaveLength(2);
    expect(APP).not.toContain('follow: true');
    expect(APP).not.toMatch(/log\.read[^\n]*room/);
  });
});

describe('#gui-room: location hashes are never paths', () => {
  it('a folder’s key is a sha256 in the repoId format that the prefs contract accepts, and does not contain the folder', () => {
    const k = folderLocationHash('/Users/matt/Desktop/scratch');
    expect(k).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(isLocationHash(k)).toBe(true);
    expect(k).not.toContain('scratch');
    expect(PREF_VALIDATORS.groupsCollapsed([k])).toBeNull();
    expect(PREF_VALIDATORS.pinnedLocations([k, repo('billing')])).toBeNull();
    expect(PREF_VALIDATORS.pinnedLocations(['/Users/matt/Desktop/scratch'])).not.toBeNull();
    expect(folderLocationHash('/a')).not.toBe(folderLocationHash('/b'));
    // it is not the bare sha256 of the path
    expect(k).not.toBe(sha256Tagged('/Users/matt/Desktop/scratch'));
  });
  it('a preference list keeps hashes only, each once, at most 64', () => {
    expect(hashList(['/Users/matt/code', repo('a'), repo('a'), 7, null, repo('b')])).toEqual([repo('a'), repo('b')]);
    expect(hashList('nope')).toEqual([]);
    const many = Array.from({ length: 70 }, (_, i) => repo(`r${i}`));
    expect(withHashes(many.slice(0, 64), [many[64]!, many[65]!], true)).toHaveLength(LOCATION_LIST_MAX);
    expect(withHashes([repo('a')], ['/a/path'], true)).toEqual([repo('a')]);
    expect(withHashes([repo('a'), repo('b')], [repo('a')], false)).toEqual([repo('b')]);
  });
  it('every key the rail writes to the DOM or to a preference is a hash', () => {
    const b = billing();
    const scratch = sess('scratch', { cwd: '/Users/matt/Desktop/scratch' });
    const v = rail([b.ui, b.docs, b.api, scratch], state(b.rooms));
    for (const g of v.groups) {
      for (const k of [g.key, ...g.keys, ...pinKeysOf(g), ...unpinKeysOf(g), ...g.lanes.map((l) => l.foldKey)]) expect(isLocationHash(k)).toBe(true);
    }
    expect(pinKeysOf(group(v, 'billing'))).toEqual([folderLocationHash('/Users/matt/code/billing')]);
    expect(unpinKeysOf(group(v, 'billing'))).toEqual([repo('billing'), folderLocationHash('/Users/matt/code/billing')]);
  });
});

describe('#gui-room: status.rooms is checked again, entry by entry', () => {
  it('a valid list is held; a bad entry is dropped and the others stay', () => {
    const b = billing();
    const bad = room('evil', [part(hs('x'), { state: 'sleeping' })]);
    const dupe = room('billing', []);
    expect(validateStatusRooms(b.rooms)).toEqual([]);
    const s = state([...b.rooms, bad, { repoId: 'not-a-hash' }, 'text', dupe]);
    expect([...s.rooms.keys()]).toEqual([repo('billing')]);
    expect(s.dropped).toBe(4);
  });
  it('a label, a branch or a status with a newline, a bidi mark or a control character fails the check, so the entry is never drawn', () => {
    for (const label of ['bill\ning', 'bill‮ing', 'bill\u0007ing', '']) expect(state([room('billing', [], [], label)]).rooms.size).toBe(0);
    expect(state([room('billing', [part(hs('a'), { branch: 'main‮' })])]).rooms.size).toBe(0);
    expect(state([room('billing', [part(hs('a'), { status: { text: 'a\nb', at: AT, tainted: false } })])]).rooms.size).toBe(0);
    expect(state([room('billing', [part(hs('a'), { lane: { kind: 'wt', name: 'x y' } })])]).rooms.size).toBe(0);
  });
  it('a kernel without the feature gives no rooms, whatever status carries', () => {
    const b = billing();
    expect(state(b.rooms, false).rooms.size).toBe(0);
    expect(state(undefined).rooms.size).toBe(0);
    expect(state({ rooms: 1 }).rooms.size).toBe(0);
  });
});

describe('#gui-room: grouping', () => {
  it('a repo room groups every session of that repo across lanes; a plain folder groups by folder; a session with no folder is alone', () => {
    const b = billing();
    const s1 = sess('note one', { cwd: '/Users/matt/Desktop/scratch' });
    const s2 = sess('note two', { cwd: '/Users/matt/Desktop/scratch' });
    const lost1 = sess('lost one');
    const lost2 = sess('lost two');
    const v = rail([b.ui, s1, b.api, lost1, b.docs, s2, lost2], state(b.rooms));
    expect(v.groups.map((g) => [g.kind, g.name, g.count])).toEqual([['repo', 'billing', 3], ['folder', 'scratch', 2], ['none', 'no folder', 1], ['none', 'no folder', 1]]);
    expect(v.total).toBe(7);
    const g = group(v, 'billing');
    expect(g.key).toBe(repo('billing'));
    expect(g.lanes.map((l) => [l.kind, l.name, l.branch, l.rows.map((r) => r.hsid)])).toEqual([
      ['main', null, 'main', [b.ui.hsid, b.docs.hsid]],
      ['wt', 'fix-rounding', 'fix/rounding-once', [b.api.hsid]],
    ]);
    const f = group(v, 'scratch');
    expect(f.key).toBe(folderLocationHash('/Users/matt/Desktop/scratch'));
    expect(f.path).toEqual({ head: '~/Desktop', tail: '/scratch' });
    expect(f.lanes.map((l) => l.kind)).toEqual(['flat']);
    expect(f.roomKey).toBeNull();
    const none = v.groups.filter((x) => x.kind === 'none');
    expect(none.every((x) => x.folder === null && !x.canPin)).toBe(true);
    expect(new Set(none.map((x) => x.key)).size).toBe(2);
  });
  it('a session that left the room (a failed one) stays with its repo’s group when its folder is the room’s', () => {
    const b = billing();
    const failed = sess('billing-qa', { cwd: '/Users/matt/code/billing', repo: 'billing', state: 'failed' });
    const v = rail([b.ui, b.docs, b.api, failed], state(b.rooms));
    expect(v.groups).toHaveLength(1);
    expect(group(v, 'billing').lanes[0]!.rows.map((r) => r.hsid)).toEqual([b.ui.hsid, b.docs.hsid, failed.hsid]);
  });
  it('a single session with nothing beside it is one flat row under its header', () => {
    const a = sess('tether', { cwd: '/Users/matt/code/atelier', repo: 'atelier' });
    const v = rail([a], state([room('atelier', [part(a.hsid, { branch: 'main' })])]));
    expect(group(v, 'atelier').lanes.map((l) => [l.kind, l.rows.length])).toEqual([['flat', 1]]);
    expect(group(v, 'atelier').countText).toBe('1');
  });
  it('a kernel without `rooms`: groups from each session’s folder, no room key, no staple, no lanes', () => {
    const b = billing();
    const v = rail([b.ui, b.docs, b.api], state(b.rooms, false));
    expect(v.groups.map((g) => [g.kind, g.name, g.count, g.roomKey])).toEqual([['repo', 'billing', 3, null]]);
    const g = v.groups[0]!;
    expect(g.key).toBe(folderLocationHash('/Users/matt/code/billing'));
    expect(g.lanes.map((l) => l.kind)).toEqual(['flat']);
    expect(g.lanes[0]!.rows.every((r) => r.staple === null && !r.tainted)).toBe(true);
    expect(g.hiddenN).toBe(0);
    expect(g.folder).toBe('/Users/matt/code/billing');
  });
});

describe('#gui-room: order', () => {
  it('groups: repos, then folders, then the rest, each by name; rows in open order; the main checkout before worktrees', () => {
    const z = sess('z', { cwd: '/Users/matt/code/zeta', repo: 'zeta' });
    const a2 = sess('a second', { cwd: '/Users/matt/code/alpha', repo: 'alpha' });
    const f = sess('f', { cwd: '/Users/matt/Desktop/aaa' });
    const n = sess('n');
    const a1 = sess('a first', { cwd: '/Users/matt/code/alpha', repo: 'alpha', openedSeq: 1 });
    const wtB = sess('wt b', { cwd: '/Users/matt/code/alpha', repo: 'alpha' });
    const wtA = sess('wt a', { cwd: '/Users/matt/code/alpha', repo: 'alpha' });
    const rooms = state([room('alpha', [part(wtB.hsid, { lane: { kind: 'wt', name: 'bbb' } }), part(a2.hsid), part(wtA.hsid, { lane: { kind: 'wt', name: 'aaa' } }), part(a1.hsid)])]);
    const v = rail([n, f, z, a2, wtB, wtA, a1], rooms);
    expect(v.groups.map((g) => g.name)).toEqual(['alpha', 'zeta', 'aaa', 'no folder']);
    expect(group(v, 'alpha').lanes.map((l) => [l.kind, l.name, l.rows.map((r) => r.hsid)])).toEqual([
      ['main', null, [a1.hsid, a2.hsid]],
      ['wt', 'aaa', [wtA.hsid]],
      ['wt', 'bbb', [wtB.hsid]],
    ]);
    // the order does not follow activity: nothing moves under the pointer
    const again = rail([a1, a2, wtA, wtB, z, f, n].map((s) => ({ ...s, state: s === z ? 'streaming' : s.state })), rooms);
    expect(again.groups.map((g) => g.name)).toEqual(v.groups.map((g) => g.name));
  });
});

describe('#gui-room: the header line and the collapsed summary', () => {
  it('expanded: the count and the hidden count; cards show on their rows, not on the header', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    expect(g.countText).toBe('3 · 1 hidden');
    expect(g.attention).toBeNull();
    expect(g.enforced).toBe(false);
    expect(g.collapsed).toBe(false);
    expect(g.summary).toBe('3 sessions · 1 hidden · 1 working · 1 card waiting on you · 2 enforced leases');
    expect(g.toggleLabel.startsWith('billing · ')).toBe(true);
  });
  it('collapsed: working sessions are counted; a card is said in the attention part; an enforced lease is marked', () => {
    const b = billing();
    const s = state(b.rooms);
    const g = group(rail([b.ui, b.docs, b.api], s, { collapsed: [repo('billing')] }), 'billing');
    expect(g.collapsed).toBe(true);
    // folded with a card to show: the card takes the line and the hidden count is left to the summary words
    expect(g.countText).toBe('3');
    expect(g.attention).toBe('1 card');
    expect(g.summary).toContain('1 hidden');
    expect(g.enforced).toBe(true);
    const calm = group(rail([{ ...b.ui, pending: 0 }, b.docs, b.api], s, { collapsed: [repo('billing')] }), 'billing');
    expect(calm.countText).toBe('3 · 1 hidden · 2 working');
    expect(calm.attention).toBeNull();
    const two = group(rail([{ ...b.ui, pending: 2 }, { ...b.docs, state: 'failed' }], s, { collapsed: [repo('billing')] }), 'billing');
    expect(two.attention).toBe('2 cards ✕ 1 failed');
    expect(two.countText).toBe('2');
    const failedOnly = group(rail([{ ...b.ui, pending: 0, state: 'failed' }, b.docs, b.api], s, { collapsed: [repo('billing')] }), 'billing');
    expect([failedOnly.countText, failedOnly.attention]).toEqual(['3', '✕ 1 failed']);
  });
  it('a folder collapsed by its hash stays collapsed; another location’s hash does nothing', () => {
    const s1 = sess('a', { cwd: '/Users/matt/Desktop/scratch' });
    expect(group(rail([s1], state([]), { collapsed: [folderLocationHash('/Users/matt/Desktop/scratch')] }), 'scratch').collapsed).toBe(true);
    expect(group(rail([s1], state([]), { collapsed: [folderLocationHash('/Users/matt/Desktop/other')] }), 'scratch').collapsed).toBe(false);
  });
  it('a collision row marks the group ◆ with its words, until the room is looked at or a party leaves', () => {
    const b = billing();
    const s = state(b.rooms);
    expect(group(rail([b.ui, b.docs, b.api], s), 'billing').conflict).toBe(false);
    expect(s.applyRow({ seq: 11, kind: 'room.overlap', at: AT, principal: KERNEL, payload: { repoId: repo('billing'), hsid: b.ui.hsid, other: b.docs.hsid, path: 'docs/billing.md', via: 'lease', leaseId: leaseId('docs') } }, { kernelPrincipal: KERNEL })).toBe(true);
    const g = group(rail([b.ui, b.docs, b.api], s, { collapsed: [repo('billing')] }), 'billing');
    expect(g.conflict).toBe(true);
    expect(g.attention).toBe('1 card ◆');
    expect(g.summary).toContain('lease conflict');
    s.markSeen(repo('billing'));
    expect(group(rail([b.ui, b.docs, b.api], s), 'billing').conflict).toBe(false);
    expect(s.applyRow({ seq: 12, kind: 'lease.refused', at: AT, principal: KERNEL, payload: { holder: b.docs.hsid, repoId: repo('billing'), target: { path: 'src/totals/' }, why: 'conflict', against: [leaseId('ui')] } }, { kernelPrincipal: KERNEL })).toBe(true);
    expect(s.conflict(repo('billing'))).toBe(true);
    expect(s.applyRow({ seq: 13, kind: 'room.left', at: AT, principal: KERNEL, payload: { hsid: b.docs.hsid, repoId: repo('billing'), reason: 'exited' } }, { kernelPrincipal: KERNEL })).toBe(true);
    expect(s.conflict(repo('billing'))).toBe(false);
  });
});

describe('#gui-room: rows, marks and the hidden line', () => {
  it('one staple per row, in four forms, each with its words; ◌ is the kernel’s taint fact', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    const rows = g.lanes.flatMap((l) => l.rows);
    expect(rows.map((r) => [r.staple, r.stapleWords, r.tainted])).toEqual([
      ['enf', 'holds an enforced lease', false],
      ['stale', 'holds a stale lease', true],
      ['adv', 'holds an advisory lease', false],
    ]);
    expect(stapleOf([])).toBeNull();
    expect(stapleOf([lease('g', hs('x'), { resource: 'git' }, { state: 'enforced' }) as never])).toBe('solid');
    expect(stapleOf([lease('g', hs('x'), { resource: 'git' }, { state: 'enforced' }) as never, lease('p', hs('x'), { path: 'src/' }, { state: 'enforced' }) as never])).toBe('enf');
  });
  it('a hidden session is not a row: its lane says how many and what they hold, in kernel words', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    expect(g.hiddenN).toBe(1);
    expect(g.lanes[0]!.hidden).toEqual({ n: 1, words: '1 hidden · holds git', staple: 'solid' });
    expect(g.lanes[1]!.hidden).toBeNull();
    expect(g.lanes.flatMap((l) => l.rows).some((r) => r.hsid === b.hidden)).toBe(false);
    // a resource the kernel does not know is never named: its name is a session's choice
    const other = hs('other-hidden');
    const rooms = [room('billing', [part(b.ui.hsid), part(b.hidden, { view: 'lane-leases', leases: [leaseId('odd')] }), part(other, { view: 'lane-leases', leases: [] })], [lease('odd', b.hidden, { resource: 'my-own-thing' })])];
    const h2 = group(rail([b.ui], state(rooms)), 'billing').lanes[0]!.hidden!;
    expect(h2.n).toBe(2);
    expect(h2.words).toBe('2 hidden · holds a lease');
    expect(h2.words).not.toContain('my-own-thing');
  });
  it('a loop session is a quiet row with no lease mark', () => {
    const b = billing();
    const loop = sess('loop', { cwd: '/Users/matt/code/billing', repo: 'billing', loop: true });
    const g = group(rail([b.ui, loop], state([room('billing', [part(b.ui.hsid), part(loop.hsid, { view: 'lane-state' })])])), 'billing');
    expect(g.lanes[0]!.rows.find((r) => r.hsid === loop.hsid)).toMatchObject({ loop: true, staple: null });
  });
  it('the state word of a grouped row: new, working, idle with its age', () => {
    expect(railStateWord('open', null, NOW)).toBe('new');
    expect(railStateWord('streaming', AT, NOW)).toBe('working');
    expect(railStateWord('idle', AT, NOW)).toBe('idle 12m');
    expect(railStateWord('idle', '2026-12-15T14:12:00.000Z', NOW)).toBe('idle');
    expect(railStateWord('idle', '2026-12-15T11:00:00.000Z', NOW)).toBe('idle 3h');
    expect(railStateWord('idle', '2026-12-12T11:00:00.000Z', NOW)).toBe('idle 3d');
    expect(railStateWord('idle', null, NOW)).toBe('idle');
    expect(railStateWord('failed', AT, NOW)).toBe('failed');
  });
  it('a session is said by the name the human gave it, else by its short id; never by its derived title', () => {
    expect(sessionSaidName({ name: 'billing-ui', hsid: hs('a') })).toBe('billing-ui');
    expect(sessionSaidName({ name: null, hsid: 'hsid:v1:01JAAAAAAAAAAAAAAAAAAA4F2A' })).toBe('session 4F2A');
  });
});

describe('#gui-room: twelve sessions in one location', () => {
  const twelve = () => {
    const ss = Array.from({ length: 12 }, (_, i) => sess(`warp ${i}`, { name: `warp-${i}`, cwd: '/Users/matt/code/warpline', repo: 'warpline', state: i < 3 ? 'streaming' : 'idle', pending: i === 3 ? 1 : 0 }));
    const rooms = [room('warpline', ss.map((s, i) => part(s.hsid, { branch: 'main', leases: i === 4 ? [leaseId('w4')] : [] })), [lease('w4', ss[4]!.hsid, { path: 'src/' })])];
    return { ss, rooms };
  };
  it('working, waiting and lease-holding rows show; the quiet rest fold under one key', () => {
    const { ss, rooms } = twelve();
    const g = group(rail(ss, state(rooms)), 'warpline');
    expect(g.count).toBe(12);
    expect(g.countText).toBe('12');
    const l = g.lanes[0]!;
    expect(l.rows.map((r) => r.hsid)).toEqual(ss.slice(0, 5).map((s) => s.hsid));
    expect(l.folded).toHaveLength(7);
    expect(l.foldOpen).toBe(false);
    expect(isLocationHash(l.foldKey)).toBe(true);
    const opened = group(rail(ss, state(rooms), { unfolded: new Set([l.foldKey]) }), 'warpline').lanes[0]!;
    expect(opened.foldOpen).toBe(true);
    expect(opened.folded).toHaveLength(7);
  });
  it('the centre session is never folded; at or under the limit nothing folds; collapsed it reads "12 · 3 working"', () => {
    const { ss, rooms } = twelve();
    const l = group(rail(ss, state(rooms), { focused: ss[11]!.hsid }), 'warpline').lanes[0]!;
    expect(l.rows.map((r) => r.hsid)).toContain(ss[11]!.hsid);
    expect(l.folded).toHaveLength(6);
    expect(group(rail(ss.slice(0, FOLD_OVER), state(rooms)), 'warpline').lanes[0]!.folded).toEqual([]);
    const calm = ss.map((s) => ({ ...s, pending: 0 }));
    expect(group(rail(calm, state(rooms), { collapsed: [repo('warpline')] }), 'warpline').countText).toBe('12 · 3 working');
  });
});

describe('#gui-room: search', () => {
  it('a search keeps the rows that match, drops the groups with none, says "n of m", and never folds or collapses', () => {
    const b = billing();
    const scratch = sess('draft the investor note', { cwd: '/Users/matt/Desktop/scratch' });
    const matches = (s: RailSession, name: string): boolean => s.title.includes('docs') || name.includes('docs');
    const v = rail([b.ui, b.docs, b.api, scratch], state(b.rooms), { query: 'docs', matches, collapsed: [repo('billing')] });
    expect(v.groups.map((g) => g.name)).toEqual(['billing']);
    const g = v.groups[0]!;
    expect(g.lanes.flatMap((l) => l.rows).map((r) => r.hsid)).toEqual([b.docs.hsid]);
    expect(g.countText).toBe('1 of 3');
    expect(g.collapsed).toBe(false);
    expect(g.searching).toBe(true);
    expect(g.roomKey).toBeNull();
    expect(v.total).toBe(1);
    // a search by the group's name keeps all of its rows
    const all = rail([b.ui, b.docs, b.api, scratch], state(b.rooms), { query: 'billing', matches: (_s, name) => name === 'billing' });
    expect(all.groups[0]!.countText).toBe('3');
  });
  it('the page’s rail passes its one search rule and the group’s name', () => {
    expect(APP).toContain('matches: (s, name) => matchesSearch({ hsid: s.hsid }, `${name} ${s.repo ?? \'\'}`, s.title, q, false)');
  });
});

describe('#gui-room: pinned locations', () => {
  const WARP = '/Users/matt/code/warpline';
  it('a pinned location with no live session stays: one line named from a folder the page holds, with its +', () => {
    const v = rail([], state([]), { pinned: [folderLocationHash(WARP)], known: [{ folder: WARP, repo: 'warpline' }, { folder: '/Users/matt/code/other', repo: 'other' }] });
    expect(v.groups).toHaveLength(1);
    expect(v.groups[0]).toMatchObject({ name: 'warpline', kind: 'repo', empty: true, pinned: true, count: 0, countText: 'none live', folder: WARP, addLabel: 'New session in warpline', pinLabel: 'Unpin warpline', lanes: [] });
    expect(v.total).toBe(0);
  });
  it('a pinned hash the page cannot match to a folder it holds draws nothing; nothing is guessed from the hash', () => {
    expect(rail([], state([]), { pinned: [folderLocationHash(WARP), repo('gone')], known: [] }).groups).toEqual([]);
  });
  it('pinning a room writes its folder’s hash, so the pin is found again when the room is empty; unpinning leaves nothing behind', () => {
    const b = billing();
    const live = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    expect(live.pinned).toBe(false);
    const pinned = withHashes([], pinKeysOf(live), true);
    expect(pinned).toEqual([folderLocationHash('/Users/matt/code/billing')]);
    expect(group(rail([b.ui, b.docs, b.api], state(b.rooms), { pinned }), 'billing')).toMatchObject({ pinned: true, pinLabel: 'Unpin billing', empty: false });
    // every session ended and the page was reloaded: only a past session's folder is left
    const after = rail([], state([]), { pinned, known: [{ folder: '/Users/matt/code/billing', repo: 'billing' }] });
    expect(after.groups.map((g) => [g.name, g.empty, g.pinned])).toEqual([['billing', true, true]]);
    expect(withHashes(pinned, unpinKeysOf(after.groups[0]!), false)).toEqual([]);
    expect(withHashes([...pinned, repo('billing')], unpinKeysOf(live), false)).toEqual([]);
    // a live group and its pin are one line, not two
    expect(rail([b.ui], state(b.rooms), { pinned, known: [{ folder: '/Users/matt/code/billing', repo: 'billing' }] }).groups).toHaveLength(1);
  });
  it('unpinning an empty location leaves its undo line where it stood', () => {
    const undo = { key: folderLocationHash(WARP), name: 'warpline', folder: WARP, repo: true };
    const a = sess('a', { cwd: '/Users/matt/code/atelier', repo: 'atelier' });
    const z = sess('z', { cwd: '/Users/matt/code/zeta', repo: 'zeta' });
    const v = rail([a, z], state([]), { undo, known: [{ folder: WARP, repo: 'warpline' }] });
    expect(v.groups.map((g) => [g.kind, g.name])).toEqual([['repo', 'atelier'], ['undo', 'warpline'], ['repo', 'zeta']]);
    expect(rail([a, z], state([]), { undo: null }).groups).toHaveLength(2);
  });
  it('the page writes both preference keys through the store, as hash lists', () => {
    expect(APP).toContain("groupsCollapsed = withHashes(groupsCollapsed, g.collapsed ? g.keys : [g.key], !g.collapsed);\n  prefs.set({ groupsCollapsed });");
    expect(APP).toContain('pinnedLocations = g.pinned ? withHashes(pinnedLocations, unpinKeysOf(g), false) : withHashes(pinnedLocations, keys, true);\n  prefs.set({ pinnedLocations });');
    expect(APP).toContain("groupsCollapsed = hashList(prefs.get('groupsCollapsed'));");
    expect(APP).toContain("pinnedLocations = hashList(prefs.get('pinnedLocations'));");
    expect(APP).toContain("if (has('pastOpen', 'groupsCollapsed', 'pinnedLocations')) paintSessions();");
  });
});

describe('#gui-room: the two preferences through the prefs store', () => {
  class Cache {
    readonly m = new Map<string, string>();
    getItem(k: string): string | null {
      return this.m.get(k) ?? null;
    }
    setItem(k: string, v: string): void {
      this.m.set(k, v);
    }
    removeItem(k: string): void {
      this.m.delete(k);
    }
  }
  function rig(cache = new Cache()) {
    const sent: PrefsSendRequest[] = [];
    let now = 1_000_000;
    let timers: Array<{ fn: () => void; at: number }> = [];
    let held: { rev: number; values: Record<string, unknown> } = { rev: 0, values: {} };
    const store = new PrefsStore({
      cache,
      now: () => now,
      setTimer: (fn, ms) => {
        const t = { fn, at: now + ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => void (timers = timers.filter((x) => x !== t)),
      send: async (req) => {
        sent.push(JSON.parse(JSON.stringify(req)) as PrefsSendRequest);
        const values = { ...held.values };
        for (const [k, v] of Object.entries(req.payload.set)) v === null ? delete values[k] : (values[k] = v);
        held = { rev: req.payload.base + 1, values };
        return { ...held, changed: true };
      },
    });
    const run = async (ms: number): Promise<void> => {
      const end = now + ms;
      for (;;) {
        await new Promise((r) => setImmediate(r));
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = Math.max(now, due.at);
        due.fn();
      }
      now = end;
      await new Promise((r) => setImmediate(r));
    };
    return { store, cache, sent, run, held: () => held };
  }
  it('collapsing two groups and pinning one is ONE coalesced request of hashes, which the contract accepts', async () => {
    const { store, sent, run } = rig();
    store.applyAuth({ rev: 3, values: {} });
    const b = billing();
    const v = rail([b.ui, b.docs, b.api, sess('s', { cwd: '/Users/matt/Desktop/scratch' })], state(b.rooms));
    let collapsed = hashList(store.get('groupsCollapsed'));
    collapsed = withHashes(collapsed, [group(v, 'billing').key], true);
    store.set({ groupsCollapsed: collapsed });
    collapsed = withHashes(collapsed, [group(v, 'scratch').key], true);
    store.set({ groupsCollapsed: collapsed });
    store.set({ pinnedLocations: withHashes([], pinKeysOf(group(v, 'billing')), true) });
    expect(sent).toEqual([]);
    await run(PREFS_DEBOUNCE_MS);
    expect(sent).toHaveLength(1);
    expect(validateConfigPrefsRequest(sent[0]!.payload)).toEqual([]);
    expect(sent[0]!.payload).toEqual({ base: 3, set: { groupsCollapsed: [repo('billing'), folderLocationHash('/Users/matt/Desktop/scratch')], pinnedLocations: [folderLocationHash('/Users/matt/code/billing')] } });
    expect(JSON.stringify(sent)).not.toMatch(/Users|scratch|billing/);
  });
  it('the choices survive a reload: a new store on the same cache, then the kernel’s auth result', async () => {
    const first = rig();
    first.store.applyAuth({ rev: 0, values: {} });
    const k = folderLocationHash('/Users/matt/Desktop/scratch');
    first.store.set({ groupsCollapsed: [k], pinnedLocations: [k] });
    await first.run(PREFS_DEBOUNCE_MS);
    const second = rig(first.cache);
    second.store.reload();
    second.store.applyAuth(first.held());
    expect(hashList(second.store.get('groupsCollapsed'))).toEqual([k]);
    expect(hashList(second.store.get('pinnedLocations'))).toEqual([k]);
    const s1 = sess('a', { cwd: '/Users/matt/Desktop/scratch' });
    const g = group(rail([s1], state([]), { collapsed: hashList(second.store.get('groupsCollapsed')), pinned: hashList(second.store.get('pinnedLocations')) }), 'scratch');
    expect([g.collapsed, g.pinned]).toEqual([true, true]);
  });
  it('a path is never stored: the store refuses a list that holds one', () => {
    const { store } = rig();
    store.applyAuth({ rev: 0, values: {} });
    expect(store.set({ pinnedLocations: ['/Users/matt/code/billing'] })).toEqual([]);
    expect(store.get('pinnedLocations')).toBeUndefined();
  });
});

describe('#gui-room: followed room.* and lease.* rows', () => {
  const O = { kernelPrincipal: KERNEL };
  const row = (seqN: number, kind: string, payload: Record<string, unknown>, principal = KERNEL) => ({ seq: seqN, kind, at: AT, principal, payload });
  it('rows apply in order: a join, a lease, its enforcement, its release, a leave', () => {
    const b = billing();
    const s = state(b.rooms, true, 10);
    const qa = hs('billing-qa');
    expect(s.applyRow(row(11, 'room.joined', { hsid: qa, repoId: repo('billing'), lane: MAIN, branch: 'main', view: 'full' }), O)).toBe(true);
    expect(s.roomOf(qa)?.repoId).toBe(repo('billing'));
    expect(s.applyRow(row(12, 'lease.taken', { leaseId: leaseId('qa'), gen: 1, holder: qa, repoId: repo('billing'), lane: MAIN, target: { path: 'test/' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: '2026-12-15T15:00:00.000Z' }), O)).toBe(true);
    const held = () => s.rooms.get(repo('billing'))!.leases.find((l) => l.leaseId === leaseId('qa'));
    expect(held()).toMatchObject({ state: 'advisory', gen: 1, holder: qa });
    expect(s.applyRow(row(13, 'lease.enforced', { leaseId: leaseId('qa'), gen: 2, connId: `conn:${ulid('c')}` }), O)).toBe(true);
    expect(held()).toMatchObject({ state: 'enforced', gen: 2 });
    expect(s.applyRow(row(14, 'lease.renewed', { leaseId: leaseId('qa'), gen: 3, expiresAt: '2026-12-15T16:00:00.000Z' }), O)).toBe(true);
    expect(held()).toMatchObject({ gen: 3, expiresAt: '2026-12-15T16:00:00.000Z' });
    expect(s.applyRow(row(15, 'lease.released', { leaseId: leaseId('qa'), gen: 3, reason: 'human' }), O)).toBe(true);
    expect(held()).toBeUndefined();
    expect(s.applyRow(row(16, 'room.lane', { repoId: repo('billing'), lane: MAIN, from: 'refs/heads/main', to: 'refs/heads/fix/once', branch: 'fix/once' }), O)).toBe(true);
    expect(s.rooms.get(repo('billing'))!.participants.filter((p) => p.lane.kind === 'main' && p.view === 'full').every((p) => p.branch === 'fix/once')).toBe(true);
    expect(s.applyRow(row(17, 'room.left', { hsid: qa, repoId: repo('billing'), reason: 'exited' }), O)).toBe(true);
    expect(s.roomOf(qa)).toBeNull();
    expect(s.notices(repo('billing')).map((n) => n.kind)).toEqual(['room.joined', 'lease.taken', 'lease.enforced', 'lease.renewed', 'lease.released', 'room.lane', 'room.left']);
  });
  it('a join of a repo the page has not seen makes its room; the last leave removes it', () => {
    const s = state([], true, 0);
    const a = sess('a', { cwd: '/Users/matt/code/newrepo', repo: 'newrepo' });
    expect(s.applyRow(row(1, 'room.joined', { hsid: a.hsid, repoId: repo('newrepo'), lane: MAIN, view: 'full' }), O)).toBe(true);
    // no label yet (a row carries none): the group is named by its folder until status is read again
    expect(rail([a], s).groups.map((g) => [g.name, g.key])).toEqual([['newrepo', repo('newrepo')]]);
    expect(s.applyRow(row(2, 'room.left', { hsid: a.hsid, repoId: repo('newrepo'), reason: 'exited' }), O)).toBe(true);
    expect(s.rooms.size).toBe(0);
  });
  it('ignored: a row at or before the status read, an older or repeated seq, a row that is not the kernel’s', () => {
    const b = billing();
    const s = state(b.rooms, true, 10);
    const join = (n: number, who: string) => row(n, 'room.joined', { hsid: hs(who), repoId: repo('billing'), lane: MAIN, view: 'full' });
    expect(s.applyRow(join(10, 'early'), O)).toBe(false);
    expect(s.applyRow(join(4, 'backlog'), O)).toBe(false);
    expect(s.applyRow(join(20, 'ok'), O)).toBe(true);
    expect(s.applyRow(join(20, 'again'), O)).toBe(false);
    expect(s.applyRow(join(15, 'late'), O)).toBe(false);
    expect(s.applyRow({ ...join(21, 'forged'), principal: 'p:abcd1234/claude' }, O)).toBe(false);
    expect(s.applyRow({ ...join(22, 'other home'), principal: 'p:ffff0000/kernel' }, O)).toBe(false);
    expect(['early', 'backlog', 'again', 'late', 'forged', 'other home'].some((w) => s.roomOf(hs(w)) !== null)).toBe(false);
    // a later status read moves the mark: rows it already covers are ignored
    s.setStatus(b.rooms, 40);
    expect(s.applyRow(join(30, 'covered'), O)).toBe(false);
    expect(s.applyRow(join(41, 'fresh'), O)).toBe(true);
  });
  it('ignored: another kind, a payload the contract refuses, a room or a lease the page does not hold', () => {
    const b = billing();
    const s = state(b.rooms, true, 10);
    const before = JSON.stringify([...s.rooms]);
    expect(s.applyRow(row(11, 'session.open', { hsid: hs('x') }), O)).toBe(false);
    expect(s.applyRow(row(12, 'room.post', { text: 'hi' }), O)).toBe(false);
    expect(s.applyRow(row(13, 'room.joined', { hsid: hs('x'), repoId: 'nope', lane: MAIN, view: 'full' }), O)).toBe(false);
    expect(s.applyRow(row(14, 'room.joined', { hsid: hs('x'), repoId: repo('billing'), lane: { kind: 'wt', name: 'a\nb' }, view: 'full' }), O)).toBe(false);
    expect(s.applyRow(row(15, 'room.joined', { hsid: hs('x'), repoId: repo('billing'), lane: MAIN, view: 'full', extra: 1 }), O)).toBe(false);
    expect(s.applyRow(row(16, 'room.left', { hsid: hs('stranger'), repoId: repo('billing'), reason: 'exited' }), O)).toBe(false);
    expect(s.applyRow(row(17, 'room.left', { hsid: b.ui.hsid, repoId: repo('elsewhere'), reason: 'exited' }), O)).toBe(false);
    expect(s.applyRow(row(18, 'lease.released', { leaseId: leaseId('unknown'), gen: 1, reason: 'expired' }), O)).toBe(false);
    expect(s.applyRow(row(19, 'lease.enforced', { leaseId: leaseId('ui'), gen: 1, connId: `conn:${ulid('c')}` }), O)).toBe(false); // an older gen
    expect(s.applyRow(row(20, 'lease.taken', { leaseId: leaseId('z'), gen: 1, holder: hs('stranger'), repoId: repo('billing'), lane: MAIN, target: { path: 'a/' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: AT }), O)).toBe(false);
    expect(s.applyRow(row(21, 'room.overlap', { repoId: repo('elsewhere'), hsid: b.ui.hsid, other: b.docs.hsid, path: 'a.ts', via: 'footprint' }), O)).toBe(false);
    expect(JSON.stringify([...s.rooms])).toBe(before);
    // an ignored row does not move the order mark
    expect(s.applyRow(row(11, 'room.status', { hsid: b.ui.hsid, repoId: repo('billing'), textHash: sha256Tagged('x'), bytes: 1, tainted: false }), O)).toBe(true);
  });
  it('a kernel without the feature applies no row', () => {
    const s = state([], false, 0);
    expect(s.applyRow(row(1, 'room.joined', { hsid: hs('a'), repoId: repo('r'), lane: MAIN, view: 'full' }), O)).toBe(false);
  });
});

describe('#gui-room: starting a session from a group', () => {
  it('the request carries the folder the page holds for the group from kernel rows, the model, attended, and no worktree field', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    const l = groupLaunch(g, [b.ui, b.docs, b.api])!;
    expect(l.cwd).toBe('/Users/matt/code/billing');
    expect(l.cwd).toBe(b.ui.cwd);
    expect(l.title).toBe('New session in billing');
    const req = groupOpenRequest(l, 'opus');
    expect(req).toEqual({ cwd: '/Users/matt/code/billing', model: 'opus', attended: true });
    expect(Object.keys(req).sort()).toEqual(['attended', 'cwd', 'model']);
  });
  it('the folder is the main checkout’s, never a worktree folder, a lease path, a status or a stored value', () => {
    const b = billing();
    const onlyWt = sess('api', { name: 'billing-api', cwd: '/Users/matt/code/billing', repo: 'billing', worktree: '/Users/matt/code/billing/.claude/worktrees/fix-rounding' });
    const rooms = [room('billing', [part(onlyWt.hsid, { lane: WT, status: { text: '/etc/passwd', at: AT, tainted: true } })], [], '/tmp/evil')];
    const g = rail([onlyWt], state(rooms)).groups[0]!;
    expect(g.folder).toBe('/Users/matt/code/billing');
    expect(groupLaunch(g, [onlyWt])!.cwd).toBe('/Users/matt/code/billing');
    // a pinned hash alone opens nothing: there is no folder to send
    expect(rail([], state([]), { pinned: [folderLocationHash('/Users/matt/code/billing')] }).groups).toEqual([]);
    expect(groupLaunch({ ...g, folder: null }, [onlyWt])).toBeNull();
    void b;
  });
  it('the one fact line: who is in that checkout, by human-set name or short id', () => {
    const b = billing();
    const fact = (ss: RailSession[], rooms: unknown): string | null => groupLaunch(rail(ss, state(rooms)).groups[0]!, ss)!.fact;
    const solo = [room('billing', [part(b.ui.hsid)])];
    expect(fact([b.ui], solo)).toBe('billing-ui is working here too · same checkout');
    expect(fact([{ ...b.ui, state: 'idle' }], solo)).toBe('billing-ui is here too · same checkout');
    // no human-set name: the SAME title its rail row shows, never another identifier
    expect(fact([{ ...b.ui, name: null, title: 'draft the Q1 investor note', state: 'idle' }], solo)).toBe('draft the Q1 investor note is here too · same checkout');
    // the worktree's session is not in this checkout; one of the two here is working; the hidden one is counted, not named
    expect(fact([b.ui, b.docs, b.api], b.rooms)).toBe('3 sessions here too · 1 working · 1 hidden · same checkout');
    expect(fact([{ ...b.ui, state: 'idle' }, b.docs, b.api], b.rooms)).toBe('3 sessions here too · 1 hidden · same checkout');
    const two = [room('billing', [part(b.ui.hsid), part(b.docs.hsid)])];
    expect(fact([b.ui, { ...b.docs, state: 'streaming' }], two)).toBe('2 sessions here too · 2 working · same checkout');
    expect(fact([{ ...b.ui, state: 'idle' }, b.docs], two)).toBe('2 sessions here too · same checkout');
    // one visible and one hidden is two, so nobody is named; a hidden session alone is said as hidden
    const oneAndHidden = [room('billing', [part(b.ui.hsid), part(b.hidden, { view: 'lane-leases' })])];
    expect(fact([b.ui], oneAndHidden)).toBe('2 sessions here too · 1 working · 1 hidden · same checkout');
    const hiddenOnly = [room('billing', [part(b.api.hsid, { lane: WT }), part(b.hidden, { view: 'lane-leases' })])];
    expect(fact([b.api], hiddenOnly)).toBe('1 hidden session is here too · same checkout');
    const empty = rail([], state([]), { pinned: [folderLocationHash('/w')], known: [{ folder: '/w', repo: 'w' }] }).groups[0]!;
    expect(groupLaunch(empty, [])).toEqual({ cwd: '/w', title: 'New session in w', fact: null });
  });
  it('the page: + opens the sheet on the group’s folder; the one session.open call has no worktree; a refusal puts the folder field back', () => {
    expect(APP).toContain("const choice = { real: launch.cwd, display: displayPath(launch.cwd), name: g.name, source: 'value' as const, when: '' };");
    expect(APP).toContain("client.call<{ hsid: string }>('session.open', { cwd, model, attended: true })");
    expect(APP.match(/'session\.open', \{/g)).toHaveLength(1);
    expect(APP).not.toMatch(/'session\.open', \{[^}]*worktree/);
    expect(APP).toContain('nsGroup = null; // #gui-room: a refusal shows in the folder field, in place');
    // only the human's own press opens the sheet or the room
    expect(APP).toMatch(/if \(!e\.isTrusted \|\| !singlePress\(\(e as MouseEvent\)\.detail\)\) return;\n\s+if \(d\.gadd\) return openGroupSheet\(d\.gadd\);/);
  });
});

/* ── the DOM of a group, over a minimal document ──────────────────────────────────────────────────────────────── */

class FEl {
  className = '';
  readonly attrs = new Map<string, string>();
  readonly children: Array<FEl | string> = [];
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl | string);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  get text(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join('');
  }
  all(): FEl[] {
    return [this, ...this.children.flatMap((c) => (typeof c === 'string' ? [] : c.all()))];
  }
}
const FDOC = { createElement: (tag: string) => new FEl(tag), createTextNode: (t: string) => t } as unknown as MiniDoc;
const draw = (g: RailGroupView, roomKey = true): FEl => groupEl(FDOC, g, { hue: 1, row: (r) => { const b = new FEl('button'); b.attrs.set('data-hsid', r.hsid); b.appendChild(rowMarksEl(FDOC, r, true)); return b as never; }, launching: false, roomKey }) as unknown as FEl;
const attrText = (el: FEl): string => el.all().map((x) => `${x.className} ${[...x.attrs].map(([k, v]) => `${k}=${v}`).join(' ')}`).join('\n');
const buttons = (el: FEl): FEl[] => el.all().filter((x) => x.tag === 'button');

describe('#gui-room: the group’s DOM (the security conditions)', () => {
  it('the header is a plain disclosure button with aria-expanded; pin and + are keys beside it, each named by its own text', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms), { pinned: [repo('billing')] }), 'billing');
    const el = draw(g);
    const [tog, pin, add] = buttons(el.children[0] as FEl);
    expect(tog!.attrs.get('aria-expanded')).toBe('true');
    expect(tog!.attrs.get('data-grp')).toBe(repo('billing'));
    expect(tog!.text).toBe('▾billing3 · 1 hidden · 3 sessions · 1 hidden · 1 working · 1 card waiting on you · 2 enforced leases');
    expect(tog!.all().some((x) => x.tag === 'button' && x !== tog)).toBe(false); // no key inside the header button
    expect(pin!.attrs.get('aria-pressed')).toBe('true');
    expect(pin!.text).toBe('Unpin billing');
    expect(add!.text).toBe('+New session in billing');
    expect(el.all().some((x) => x.attrs.has('role'))).toBe(false); // not a tree
    const folded = draw(group(rail([b.ui, b.docs, b.api], state(b.rooms), { collapsed: [repo('billing')] }), 'billing'));
    expect(buttons(folded)[0]!.attrs.get('aria-expanded')).toBe('false');
    expect(folded.children).toHaveLength(1); // the header line only: a card landing inside pushes no row
    expect(buttons(folded)[0]!.text).toContain('1 card');
  });
  it('state is in words or a shape with its words: the staple and ◌ each carry sr-only text', () => {
    const b = billing();
    const el = draw(group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing'));
    const marks = el.all().filter((x) => x.className === 'marks');
    expect(marks.map((m) => m.text)).toEqual(['holds an enforced lease', '◌tainted: it has read outside textholds a stale lease', 'holds an advisory lease']);
    expect(el.all().filter((x) => x.className.startsWith('staple')).every((x) => x.attrs.get('aria-hidden') === 'true')).toBe(true);
    expect(el.all().find((x) => x.className === 'hid')!.text).toBe('1 hidden · holds git');
  });
  it('hostile text lands as text only: never in an attribute, a class name or a data key', () => {
    const cwd = `/Users/matt/code/${HOSTILE}`;
    const ui = sess('s', { name: HOSTILE, title: HOSTILE, cwd, repo: HOSTILE });
    const api = sess('t', { cwd, repo: HOSTILE, worktree: `${cwd}/wt` });
    const rooms = [room('hostile', [part(ui.hsid, { branch: 'feat/x', status: { text: HOSTILE, at: AT, tainted: true } }), part(api.hsid, { lane: { kind: 'wt', name: HOSTILE }, branch: 'a+b' })], [lease('h', ui.hsid, { path: `src/${HOSTILE}/` }, { note: HOSTILE })], HOSTILE)];
    const s = state(rooms);
    expect(s.rooms.size).toBe(1); // the contract allows this text: it is display data
    for (const g of [...rail([ui, api], s, { pinned: [repo('hostile')] }).groups, ...rail([ui], state([])).groups, ...rail([], state([]), { pinned: [folderLocationHash(cwd)], known: [{ folder: cwd, repo: null }] }).groups, ...rail([], state([]), { undo: { key: folderLocationHash(cwd), name: HOSTILE, folder: cwd, repo: false } }).groups]) {
      const el = draw(g);
      const attrs = attrText(el);
      for (const bad of ['<img', 'onerror', 'alert(1)', '"', "'"]) expect(attrs).not.toContain(bad);
      expect(el.text).toContain('<img src=x onerror=alert(1)>');
      for (const x of el.all()) for (const [k, v] of x.attrs) if (k.startsWith('data-g')) expect(isLocationHash(v)).toBe(true);
    }
  });
  it('a folder with a newline, a bidi mark or a control character is shown escaped, by the page’s display-path rule', () => {
    const cwd = '/Users/matt/co\nde/a‮b\u0007c';
    expect(displayPath('a‮b')).toBe('a\\u{202e}b');
    expect(folderParts(cwd)).toEqual({ head: '~/co\\u{a}de', tail: '/a\\u{202e}b\\u{7}c' });
    const g = rail([sess('s', { cwd })], state([])).groups[0]!;
    expect(g.name).toBe('a\\u{202e}b\\u{7}c');
    const text = draw(g).text;
    expect(text).not.toMatch(/[\n‮\u0007]/);
    expect(g.folder).toBe(cwd); // the folder sent to the kernel is the one it gave, byte for byte
  });
  it('nothing a session wrote is inside a key: a branch and a worktree name sit in the lane’s heading line, marked as such', () => {
    const b = billing();
    const el = draw(group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing'));
    const inKeys = buttons(el).map((x) => x.text).join('\n');
    for (const agentText of ['fix-rounding', 'fix/rounding-once', 'main checkout', 'src/totals', 'docs/']) expect(inKeys).not.toContain(agentText);
    const heads = el.all().filter((x) => x.className === 'lane-head');
    expect(heads.map((x) => x.text)).toEqual(['main checkout · on main', 'worktree fix-rounding']);
    expect(heads.every((x) => x.tag === 'div')).toBe(true);
    const names = el.all().filter((x) => x.className === 'un');
    expect(names.map((x) => [x.text, x.attrs.get('title')])).toEqual([['main', 'a name a session can write'], ['fix-rounding', 'a name a session can write']]);
    // a status, a note and a lease path are not drawn in the rail at all
    const rooms = [room('billing', [part(b.ui.hsid, { status: { text: 'STATUS-TEXT', at: AT, tainted: false }, leases: [leaseId('n')], footprint: { n: 1, paths: ['FOOT/print.ts'] } })], [lease('n', b.ui.hsid, { path: 'LEASE/path/' }, { note: 'NOTE-TEXT' })])];
    const text = draw(rail([b.ui], state(rooms)).groups[0]!).text;
    for (const t of ['STATUS-TEXT', 'NOTE-TEXT', 'LEASE/path', 'FOOT/print']) expect(text).not.toContain(t);
  });
  it('the builders write text through the checked element helper only: no markup sink in the file', () => {
    expect(RAIL).not.toMatch(/innerHTML|outerHTML|insertAdjacent|document\.write|\.style\b|setAttribute\(/);
    expect(RAIL).not.toMatch(/'aria-label'/);
  });
  it('a pinned empty location is one line with no caret and no disclosure; an undo line has only Undo', () => {
    const W = '/Users/matt/code/warpline';
    const empty = draw(rail([], state([]), { pinned: [folderLocationHash(W)], known: [{ folder: W, repo: 'warpline' }] }).groups[0]!);
    expect(buttons(empty).map((x) => x.text)).toEqual(['Unpin warpline', '+New session in warpline']);
    expect(empty.all().some((x) => x.attrs.has('aria-expanded') && x.attrs.has('data-grp'))).toBe(false);
    expect(empty.text).toContain('none live');
    const undo = draw(rail([], state([]), { undo: { key: folderLocationHash(W), name: 'warpline', folder: W, repo: true } }).groups[0]!);
    expect(undo.text).toBe('Unpinned warplineUndo');
    expect(buttons(undo).map((x) => [x.text, x.attrs.get('data-gundo')])).toEqual([['Undo', folderLocationHash(W)]]);
  });
});

describe('#gui-room: what a screen reader gets, and where the names are', () => {
  it('the header’s summary is said once: the title sits on the count, not on the button', () => {
    const b = billing();
    const el = draw(group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing'));
    const tog = buttons(el)[0]!;
    expect(tog.attrs.has('title')).toBe(false);
    expect(tog.attrs.has('aria-disabled')).toBe(false);
    const count = tog.all().find((x) => x.className === 'gcount')!;
    expect(count.attrs.get('title')).toBe('3 sessions · 1 hidden · 1 working · 1 card waiting on you · 2 enforced leases');
    expect(count.attrs.get('aria-hidden')).toBe('true');
  });
  it('while a search is on, the header that does not fold is aria-disabled and its count says why', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms), { query: 'billing', matches: () => true }), 'billing');
    const tog = buttons(draw(g))[0]!;
    expect(tog.attrs.get('aria-disabled')).toBe('true');
    expect(tog.attrs.get('aria-expanded')).toBe('true');
    expect(tog.all().find((x) => x.className === 'gcount')!.attrs.get('title')).toMatch(/ · clear the search to fold$/);
    expect(APP).toContain('if (!g || g.searching) return;');
  });
  it('a path is read as one unbroken string: the drawn head and tail are hidden from a screen reader', () => {
    const g = rail([sess('s', { cwd: '/Users/matt/Desktop/scratch' })], state([])).groups[0]!;
    const name = draw(g).all().find((x) => x.className === 'gname mid')!;
    const [hd, tl, said] = name.children as FEl[];
    expect([hd!.className, hd!.attrs.get('aria-hidden'), hd!.text]).toEqual(['hd', 'true', '~/Desktop']);
    expect([tl!.className, tl!.attrs.get('aria-hidden'), tl!.text]).toEqual(['tl', 'true', '/scratch']);
    expect([said!.className, said!.text]).toEqual(['sr-only', '~/Desktop/scratch']);
    expect(name.all().filter((x) => !x.attrs.has('aria-hidden') && x !== name && !name.all().some((p) => p !== x && p.attrs.has('aria-hidden') && p.all().includes(x))).map((x) => x.text)).toEqual(['~/Desktop/scratch']);
    expect(buttons(draw(g))[0]!.text).not.toContain('Desktop /');
  });
  it('a row’s whole name is text in the row, never an attribute: the cut name is hidden from a screen reader when the whole one follows', () => {
    const short = rowNameEl(FDOC, 'billing-ui', 'billing-ui') as unknown as FEl;
    expect([short.className, short.text, short.children.length]).toEqual(['sname', 'billing-ui', 1]);
    const full = 'move invoice rounding into the shared money module and keep the old export';
    const long = rowNameEl(FDOC, 'move invoice rounding into t…', full) as unknown as FEl;
    const [cut, whole] = long.children as FEl[];
    expect([cut!.className, cut!.attrs.get('aria-hidden'), cut!.text]).toEqual(['sn-cut', 'true', 'move invoice rounding into t…']);
    expect([whole!.className, whole!.text, [...whole!.attrs.keys()]]).toEqual(['sn-full', full, []]);
    const hostile = rowNameEl(FDOC, `${HOSTILE.slice(0, 8)}…`, HOSTILE) as unknown as FEl;
    const attrs = attrText(hostile);
    for (const bad of ['<img', 'onerror', 'alert(1)', '"', "'"]) expect(attrs).not.toContain(bad);
    expect(hostile.text).toContain('<img src=x onerror=alert(1)>');
    // the page's row: the name goes through this builder, and the row's title attribute is its id and backend only
    expect(APP).toContain('grp && !grp.loop ? rowNameEl(doc, sessionTitle(s), sessionFullTitle(s))');
    expect(APP).toMatch(/'data-hsid': s\.hsid, title: `\$\{s\.hsid\}\$\{s\.backend \? ` · \$\{backendWord\(s\.backend\)\}` : ''\}`\}/);
    expect(RAIL).not.toMatch(/title: [^,}]*(g\.name|\bfull\b|\bshown\b|Label|g\.path|l\.name|l\.branch)/);
  });
});

describe('#gui-room: the room key and the seam for the room leaf', () => {
  it('a group with a room carries the key’s counts when the kernel negotiated `rooms`; a plain folder and an older kernel carry none', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    expect(g.roomKey).toEqual({ repoId: repo('billing'), words: '4 leases · 2 enforced', label: 'Open the room of billing · 4 leases · 2 enforced' });
    expect(rail([b.ui], state([room('billing', [part(b.ui.hsid)])])).groups[0]!.roomKey!.words).toBe('no leases');
    expect(rail([b.ui, b.docs, b.api], state(b.rooms, false)).groups[0]!.roomKey).toBeNull();
    expect(rail([sess('s', { cwd: '/x/y' })], state(b.rooms)).groups[0]!.roomKey).toBeNull();
  });
  it('the key is drawn only when the leaf is ready, with kernel words and counts; the leaf is built (slice 15), so the rail draws it', () => {
    const b = billing();
    const g = group(rail([b.ui, b.docs, b.api], state(b.rooms)), 'billing');
    const key = buttons(draw(g, true)).find((x) => x.attrs.has('data-groom'))!;
    expect(key.text).toBe('room4 leases · 2 enforced▸ of billing');
    expect(key.attrs.get('data-groom')).toBe(repo('billing'));
    expect(buttons(draw(g, false)).some((x) => x.attrs.has('data-groom'))).toBe(false);
    expect(ROOM_LEAF_READY).toBe(true);
    expect(APP).toContain('roomKey: ROOM_LEAF_READY');
    // the seam opens the one mounted leaf (ui/room-panel.ts); app.ts gives it to the seam
    expect(APP).toContain('setRoomPanel(roomPanel);');
    expect(APP).toContain('if (d.groom) return openRoomLeaf(d.groom, gk);');
  });
});

describe('#gui-room: the rail’s paint keeps focus', () => {
  it('a repaint restores focus by the key’s own data attribute, the group keys included, then falls back to the nearest row, then the nearest group', () => {
    expect(APP).toContain("['hsid', 'remove', 'unhide', 'grp', 'gpin', 'gadd', 'gfold', 'gundo', 'groom'].map(");
    expect(APP).toContain('else if (nextSel) list.querySelector<HTMLElement>(nextSel)?.focus();\n    else if (grpSel) list.querySelector<HTMLElement>(grpSel)?.focus();');
    expect(APP).toContain('railPainting = true; // clearing drops the focused key: its focusout must not repaint inside this paint');
  });
});
