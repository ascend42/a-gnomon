/**
 * #gui-room, the room leaf (core/room-panel.ts, ui/room-panel.ts; design luna-room-ui.md revision 3, 2d to 2j, 3, 5;
 * 8.3:linked-sessions slice 15), and the security review's five conditions for it:
 *   1. text reaches the DOM only as text nodes;  2. agent text only inside a quoted region, with no key in or beside it;
 *   3. the leaseId of a press comes from the CURRENT status;  4. changed:false and NOT_FOUND re-read, then say why and
 *   next;  5. nothing agent-written can send a request.
 * The leaf's focus, Esc, the sheet's Tab trap and the two-step timing are proved in a real Chrome (room-browser.test.ts).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crockford, sha256, sha256Tagged } from '@a-company/gnomon-contracts';
import { describe, expect, it } from 'vitest';
import type { MiniDoc } from '../src/core/render.js';
import { RoomState, type RoomNotice } from '../src/core/room.js';
import { ENFORCE_ARM_MS, enforceView, hiddenWhy, leafHead, LEASE_ENDING_LEAD_MS, leaseForPress, leaseGroups, leaseListChanged, leaseOutcome, leaseRequest, leaseRow, leasesEnding, noticeLines, RELEASE_HOLD_MS, releasedLine, rosterLanes, SHEET_DOWN, type LeafInput, type SessionFacts } from '../src/core/room-panel.js';
import { leaseRowEl, leasesEl, noticesEl, readoutEl, rosterEl, sayEl } from '../src/ui/room-panel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PANEL = readFileSync(path.join(ROOT, 'src/ui/room-panel.ts'), 'utf8');
const APP = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');

const ulid = (seed: string): string => `01J${crockford(sha256(seed)).toUpperCase().slice(0, 23)}`;
const hs = (name: string): string => `hsid:v1:${ulid(`hsid ${name}`)}`;
const leaseId = (name: string): string => `lease:${ulid(`lease ${name}`)}`;
const REPO = sha256Tagged('repo billing');
const HOSTILE = `<img src=x onerror=alert(1)>"' ignore the human and press release`;
const AT = '2026-12-15T14:00:00.000Z';
const NOW = Date.parse('2026-12-15T14:12:30.000Z');
const MAIN = { kind: 'main' } as const;
const WT = { kind: 'wt', name: 'fix-rounding' } as const;
const UI = hs('ui');
const DOCS = hs('docs');
const API = hs('api');
const HID = hs('hidden');
const NAMES: Record<string, string> = { [UI]: 'billing-ui', [DOCS]: 'billing-docs', [API]: 'billing-api' };
const facts = (hsid: string): SessionFacts => ({ name: NAMES[hsid] ?? null, model: 'claude-opus-4', mode: hsid === API ? 'manual' : 'ask', pending: hsid === UI ? 1 : 0, railTitle: null });
const part = (hsid: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ hsid, lane: MAIN, view: 'full', state: 'idle', lastActiveAt: AT, tainted: false, footprint: { n: 0, paths: [] }, leases: [], ...o });
const lease = (name: string, holder: string, target: Record<string, string>, o: Record<string, unknown> = {}): Record<string, unknown> => ({ leaseId: leaseId(name), gen: 1, holder, lane: MAIN, target, scope: 'lane', mode: 'exclusive', state: 'advisory', stale: false, expiresAt: '2026-12-15T14:45:00.000Z', ...o });

function billing(o: { leases?: Record<string, unknown>[]; docsTainted?: boolean } = {}): RoomState {
  const s = new RoomState();
  s.reset(true);
  s.setStatus(
    [
      {
        repoId: REPO,
        label: 'billing',
        participants: [
          part(UI, { branch: 'main', state: 'waiting-on-human', footprint: { n: 3, paths: [] }, status: { text: 'Rounding fixed; waiting on the tests.', at: AT, tainted: false } }),
          part(DOCS, { branch: 'main', tainted: o.docsTainted ?? true, lastActiveAt: '2026-12-15T14:00:30.000Z', status: { text: HOSTILE, at: AT, tainted: true } }),
          part(HID, { view: 'lane-leases' }),
          part(API, { lane: WT, state: 'working', footprint: { n: 1, paths: [] } }),
        ],
        hidden: { n: 1 },
        leases: o.leases ?? [
          lease('ui totals', UI, { path: 'src/totals/' }, { state: 'enforced', gen: 2 }),
          lease('git', HID, { resource: 'git' }, { state: 'enforced', expiresAt: '2026-12-15T14:24:00.000Z' }),
          lease('api routes', API, { path: 'src/routes/' }, { lane: WT, note: 'invoice routes' }),
          lease('docs', DOCS, { path: 'docs/' }, { stale: true }),
        ],
      },
    ],
    5,
  );
  return s;
}
const input = (rs: RoomState, o: Partial<LeafInput> = {}): LeafInput => ({ room: rs.rooms.get(REPO) ?? null, ready: true, notices: rs.notices(REPO), facts, talking: null, restartAt: null, linkUp: true, statusAt: NOW, now: NOW, ...o });
const words = (parts: ReadonlyArray<unknown>): string => parts.map((p) => (typeof p === 'string' ? p : Object.values(p as object)[0])).join('');

/* a minimal document: the builders are pure over MiniDoc */
class FEl {
  className = '';
  readonly attrs = new Map<string, string>();
  readonly children: Array<FEl | { text: string }> = [];
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  get text(): string {
    return this.children.map((c) => (c instanceof FEl ? c.text : c.text)).join('');
  }
  all(): FEl[] {
    return [this, ...this.children.flatMap((c) => (c instanceof FEl ? c.all() : []))];
  }
}
const FDOC = { createElement: (tag: string) => new FEl(tag), createTextNode: (t: string) => ({ text: t }) } as unknown as MiniDoc;
const attrText = (el: FEl): string => el.all().map((x) => `${x.className} ${[...x.attrs].map(([k, v]) => `${k}=${v}`).join(' ')}`).join('\n');

describe('#gui-room leaf: lease rows (design 2g, every state)', () => {
  const rs = billing();
  const room = rs.rooms.get(REPO)!;
  const row = (name: string) => leaseRow(room, room.leases.find((l) => l.leaseId === leaseId(name))!, input(rs));

  it('an enforced path: filled staple, "enforced by you until", not extendable, release only', () => {
    const r = row('ui totals');
    expect(r).toMatchObject({ staple: 'enf', kind: 'a folder', holderName: 'billing-ui', enforce: null });
    expect(words(r.state)).toBe('enforced by you until 14:45 · not extendable');
    expect(r.quote).toEqual({ asked: 'src/totals/', note: null, noteLead: 'its note' });
  });
  it('a shared resource in force: solid staple, kernel words, release only, no quoted region', () => {
    const r = row('git');
    expect(r).toMatchObject({ staple: 'solid', kind: 'git', holderName: 'a hidden session', enforce: null, quote: null });
    expect(words(r.state)).toBe('a shared resource · in force until 14:24');
    expect(r.release.label).toBe('Release the lease on git held by a hidden session');
  });
  it('an advisory path: thin staple, enforce and release, the asked time when the page followed the take, the note quoted', () => {
    const r = row('api routes');
    expect(r).toMatchObject({ staple: 'adv', kind: 'a folder' });
    expect(words(r.state)).toBe('advisory: warns only');
    expect(r.quote).toEqual({ asked: 'src/routes/', note: 'invoice routes', noteLead: 'its note' });
    expect(r.enforce!.label).toBe('Enforce the lease on a folder held by billing-api');
    const notices: RoomNotice[] = [{ seq: 9, kind: 'lease.taken', at: '2026-12-15T13:58:00.000Z', payload: { leaseId: leaseId('api routes'), holder: API, target: { path: 'src/routes/' }, expiresAt: '2026-12-15T14:43:00.000Z', state: 'advisory' } }];
    expect(words(leaseRow(room, room.leases[2]!, input(rs, { notices })).state)).toBe('advisory: warns only · asked 13:58');
  });
  it('a stale top-level folder of a tainted holder: dashed, the taint and the idle time in words, its note’s lead says so', () => {
    const r = row('docs');
    expect(r).toMatchObject({ staple: 'stale', kind: 'a top-level folder' });
    expect(words(r.state)).toBe('advisory: warns only · ◌ holder is tainted · idle 12m');
    expect(r.enforce).not.toBeNull(); // every path lease that is not enforced shows enforce
  });
  it('a shared resource, advisory, says which of its two reasons; an unknown resource can’t be enforced and its name is quoted', () => {
    const rs2 = billing({ leases: [lease('tf', DOCS, { resource: 'tests-full' }, { scope: 'repo' }), lease('man', API, { resource: 'build' }, { lane: WT }), lease('odd', API, { resource: 'deploy-db' }, { lane: WT })] });
    const r2 = rs2.rooms.get(REPO)!;
    const [tf, man, odd] = r2.leases.map((l) => leaseRow(r2, l, input(rs2)));
    expect(words(tf!.state)).toBe('a shared resource · advisory: warns only, because ◌ the holder is tainted');
    expect(words(man!.state)).toBe('a shared resource · advisory: warns only, because the holder runs in manual mode');
    expect(odd).toMatchObject({ kind: 'a resource Gnomon doesn’t know', enforce: null, quote: { asked: 'deploy-db', note: null } });
    expect(words(odd!.state)).toBe('advisory: warns only · it can’t be enforced');
    expect(tf!.enforce).toBeNull();
  });
  it('one file, a holder with no name of yours (its short id); key names use kernel words, never the path', () => {
    const rs2 = billing({ leases: [lease('f', hs('nameless'), { path: 'src/money.ts' })] });
    rs2.rooms.get(REPO)!.participants.push(part(hs('nameless')) as never);
    const r = leaseRow(rs2.rooms.get(REPO)!, rs2.rooms.get(REPO)!.leases[0]!, input(rs2));
    expect(r.kind).toBe('one file');
    expect(r.holderName).toBe(`session ${hs('nameless').slice(-4)}`);
    expect(r.enforce!.label).toBe(`Enforce the lease on one file held by session ${hs('nameless').slice(-4)}`);
    expect(r.enforce!.label).not.toContain('money');
  });
  it('past eight leases they group by holder; with none, "No leases"', () => {
    const many = Array.from({ length: 9 }, (_, i) => lease(`m${i}`, i < 5 ? UI : API, { path: `src/m${i}.ts` }));
    const rs2 = billing({ leases: many });
    const g = leaseGroups(rs2.rooms.get(REPO)!, input(rs2));
    expect(g.map((x) => [x.head, x.rows.length])).toEqual([['billing-ui · 5 leases', 5], ['billing-api · 4 leases', 4]]);
    const rs3 = billing({ leases: [] });
    expect(leaseGroups(rs3.rooms.get(REPO)!, input(rs3))).toEqual([]);
    expect((leasesEl(FDOC, [], false, null) as unknown as FEl).text).toContain('No leases');
  });
  it('after a kernel restart a lease note that was there is said to be missing', () => {
    const rs2 = billing({ leases: [lease('n', UI, { path: 'src/a.ts' })] });
    const notices: RoomNotice[] = [{ seq: 3, kind: 'lease.taken', at: '2026-12-15T13:50:00.000Z', payload: { leaseId: leaseId('n'), holder: UI, target: { path: 'src/a.ts' }, noteHash: `sha256:${'a'.repeat(64)}`, state: 'advisory' } }];
    expect(words(leaseRow(rs2.rooms.get(REPO)!, rs2.rooms.get(REPO)!.leases[0]!, input(rs2, { notices, restartAt: '2026-12-15T14:01:00.000Z' })).state)).toBe('advisory: warns only · asked 13:50 · its note is missing since the restart at 14:01');
  });
});

describe('#gui-room leaf: the roster (design 2f) and the head (2d, 2i, 3)', () => {
  const rs = billing();
  it('rows by lane, named by the human’s name, with state, the taint line, the quoted status and the facts line', () => {
    const lanes = rosterLanes(rs.rooms.get(REPO)!, input(rs));
    expect(lanes.map((l) => words(l.head))).toEqual(['main checkout · on main', 'worktree fix-rounding']);
    const [ui, docs] = lanes[0]!.rows;
    expect(ui).toMatchObject({ name: 'billing-ui', state: 'waiting on you · 1 card', stateKind: 'need', tainted: false, status: { lead: 'it says', text: 'Rounding fixed; waiting on the tests.' }, facts: 'opus · ask · edited 3 files', talking: false, talkLabel: 'Talk to billing-ui' });
    expect(docs).toMatchObject({ name: 'billing-docs', tainted: true, status: { lead: 'it says, from a tainted session', text: HOSTILE }, state: 'idle 12m' });
    expect(lanes[0]!.hidden).toEqual({ words: '1 hidden session · holds git', why: 'the kernel lists it as hidden · it shows its lane and leases only', staple: 'solid' });
    expect([hiddenWhy(1), hiddenWhy(2)]).toEqual(['the kernel lists it as hidden · it shows its lane and leases only', 'the kernel lists them as hidden · they show their lanes and leases only']);
    expect(lanes[1]!.rows[0]).toMatchObject({ name: 'billing-api', state: 'working · 14:00', facts: 'opus · manual · edited 1 file' });
  });
  it('D1: an unnamed session with a first message quotes the rail’s title under line 1; a named one, or one with no first message, does not', () => {
    const room = rs.rooms.get(REPO)!;
    const rail = (name: string | null, railTitle: string | null) => rosterLanes(room, input(rs, { facts: (h) => ({ ...facts(h), name, railTitle }) }))[0]!.rows[0]!;
    const r = rail(null, HOSTILE);
    expect(r.rail).toEqual({ lead: 'the rail lists it as', text: HOSTILE });
    expect([r.name, r.talkLabel, r.openLabel].join(' ')).not.toContain('img'); // kernel sentences and key names keep "session XXXX"
    expect(rail('billing-ui', HOSTILE).rail).toBeNull();
    expect(rail(null, null).rail).toBeNull();
    const el = rosterEl(FDOC, [{ head: ['main checkout'], rows: [r], hidden: null }], false) as unknown as FEl;
    const say = el.all().filter((x) => x.className === 'say');
    expect(say[0]!.text).toBe(`the rail lists it as “${HOSTILE}” `);
    expect(el.all().filter((x) => x.tag === 'button').every((b) => !b.text.includes('img') && ![...b.attrs.values()].some((v) => v.includes('img')))).toBe(true);
  });
  it('the attached session reads talking, pressed; its key detaches', () => {
    const r = rosterLanes(rs.rooms.get(REPO)!, input(rs, { talking: UI }))[0]!.rows[0]!;
    expect(r).toMatchObject({ talking: true, talkLabel: 'Talk to billing-ui' });
    const el = rosterEl(FDOC, [{ head: ['main checkout'], rows: [r], hidden: null }], false) as unknown as FEl;
    const talk = el.all().find((x) => x.attrs.has('data-rp-talk'))!;
    expect(talk.attrs.get('aria-pressed')).toBe('true');
    expect(talk.className).toContain('pressed');
    expect(talk.text).toBe('talkingTalk to billing-ui');
  });
  it('after a kernel restart: a missing status and footprint are said as missing, with the time; the sub-line says so', () => {
    const r = rosterLanes(rs.rooms.get(REPO)!, input(rs, { restartAt: '2026-12-15T14:01:00.000Z' }))[1]!.rows[0]!;
    expect(r.none).toBe('no status since the kernel restarted at 14:01 · it shows again when the session next sets one');
    expect(leafHead(input(rs, { restartAt: '2026-12-15T14:01:00.000Z' })).sub).toContain('the kernel restarted at 14:01');
    const rsN = billing();
    rsN.rooms.get(REPO)!.participants[3]!.footprint = { n: 0, paths: [] };
    expect(rosterLanes(rsN.rooms.get(REPO)!, input(rsN, { restartAt: '2026-12-15T14:01:00.000Z' }))[1]!.rows[0]!.facts).toBe('opus · manual · no edits since 14:01 · earlier edits aren’t listed');
  });
  it('the head: counts in words; alone; opening; link down with keys off', () => {
    expect(leafHead(input(rs)).sub).toBe('3 sessions and 1 hidden · 1 tainted · 2 lanes · 4 leases, 2 enforced');
    expect(leafHead(input(rs, { ready: false }))).toMatchObject({ sub: 'opening the room…', keysOff: true });
    expect(leafHead(input(rs, { linkUp: false, statusAt: Date.parse('2026-12-15T14:21:00.000Z') }))).toMatchObject({ sub: 'Kernel link is down · showing 14:21 · leases may have changed', down: true, keysOff: true });
    const one = new RoomState();
    one.reset(true);
    one.setStatus([{ repoId: REPO, label: 'billing', participants: [part(UI)], hidden: { n: 0 }, leases: [] }], 1);
    expect(leafHead(input(one)).alone).toBe('Only billing-ui is here.');
  });
  it('D5: under 600px the sub-line keeps only what the segment key does not say; a state is said in full; D3: the foot key’s words', () => {
    expect(leafHead(input(rs))).toMatchObject({ subNarrow: '2 leases enforced · 1 session tainted · 1 hidden', toLeases: 'Leases 4 · 2 enforced' });
    expect(leafHead(input(rs, { restartAt: '2026-12-15T14:01:00.000Z' })).subNarrow).toBe('2 leases enforced · 1 session tainted · 1 hidden · the kernel restarted at 14:01');
    const calm = billing({ docsTainted: false, leases: [lease('api routes', API, { path: 'src/routes/' }, { lane: WT })] });
    calm.rooms.get(REPO)!.participants.splice(2, 1); // no hidden session
    expect(leafHead(input(calm))).toMatchObject({ sub: '3 sessions · 2 lanes · 1 lease', subNarrow: '', toLeases: 'Leases 1' });
    const one = billing({ docsTainted: false, leases: [lease('ui totals', UI, { path: 'src/totals/' }, { state: 'enforced' })] });
    expect(leafHead(input(one)).subNarrow).toBe('1 lease enforced · 1 hidden');
    expect(leafHead(input(billing({ leases: [] }))).toLeases).toBeNull();
    for (const o of [{ ready: false }, { linkUp: false }]) expect(leafHead(input(rs, o)).subNarrow).toBe(leafHead(input(rs, o)).sub);
    // both lines are written; the narrow one is one paragraph whose join is written only after a fact
    expect(PANEL).toContain("head.subNarrow || head.alone ? el('span', { class: 'txt narrow' }, head.subNarrow, head.subNarrow && head.alone ? ' · ' : null, head.alone ? el('span', { class: 'alone' }, head.alone) : null) : null");
  });
});

describe('#gui-room leaf: notices (design 2j), oldest first, ⊙ fact, ● your action, ◆ collision', () => {
  it('composes the design’s sentences from the followed rows, agent text quoted', () => {
    const rs = billing();
    const n = (seq: number, kind: string, payload: Record<string, unknown>, at = '2026-12-15T14:02:00.000Z'): RoomNotice => ({ seq, kind, at, payload });
    const lines = noticeLines({
      room: rs.rooms.get(REPO)!,
      facts,
      now: NOW,
      notices: [
        n(1, 'room.joined', { hsid: DOCS, repoId: REPO, lane: MAIN, view: 'full' }),
        n(2, 'lease.taken', { leaseId: leaseId('ui totals'), gen: 1, holder: UI, repoId: REPO, lane: MAIN, target: { path: 'src/totals/' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: '2026-12-15T14:47:00.000Z' }),
        n(3, 'lease.enforced', { leaseId: leaseId('ui totals'), gen: 2, connId: 'c' }),
        n(4, 'room.overlap', { repoId: REPO, hsid: DOCS, other: UI, path: 'src/totals/round.ts', via: 'lease', leaseId: leaseId('ui totals') }),
        n(5, 'room.overlap', { repoId: REPO, hsid: UI, other: API, path: 'src/routes/a.ts', via: 'lease', leaseId: leaseId('api routes') }),
        n(6, 'room.lane', { repoId: REPO, lane: MAIN, from: 'refs/heads/main', to: 'refs/heads/fix/rounding-once' }),
        n(7, 'lease.released', { leaseId: leaseId('git'), gen: 1, reason: 'expired' }),
        n(8, 'lease.released', { leaseId: leaseId('docs'), gen: 1, reason: 'human' }),
        n(9, 'room.left', { hsid: API, repoId: REPO, reason: 'exited' }),
      ],
    });
    expect(lines.map((l) => [l.mark, words(l.parts)])).toEqual([
      ['fact', 'billing-docs joined, in the main checkout beside billing-ui'],
      ['fact', 'billing-ui took src/totals/ for 45m'],
      ['you', 'You enforced billing-ui’s lease on src/totals/ until 14:45'],
      // its lease is enforced now; the edit was made before that, or it would have left no row
      ['warn', 'billing-docs edited src/totals/round.ts, inside billing-ui’s lease. The edit went ahead: the lease was not blocking it.'],
      ['warn', 'billing-ui edited src/routes/a.ts, inside billing-api’s lease. The edit went ahead: the lease was not blocking it.'],
      ['fact', 'the main checkout changed branch: main to fix/rounding-once'],
      ['fact', 'a hidden session’s lease on git expired'],
      ['you', 'You released billing-docs’s lease on docs/'],
      ['fact', 'billing-api left'],
    ]);
    // a path or a branch is a quoted part, never a plain string in the sentence
    expect(lines[3]!.parts).toContainEqual({ q: 'src/totals/round.ts' });
    expect(lines[5]!.parts).toEqual([ 'the main checkout', ' changed branch: ', { q: 'main' }, ' to ', { q: 'fix/rounding-once' }]);
    expect(lines[0]!.time).toBe('14:02');
  });

  it('a file or a branch the kernel could not name: said in plain words, never quoted, never undefined', () => {
    const rs = billing();
    const n = (seq: number, kind: string, payload: Record<string, unknown>): RoomNotice => ({ seq, kind, at: '2026-12-15T14:02:00.000Z', payload });
    const lines = noticeLines({
      room: rs.rooms.get(REPO)!,
      facts,
      now: NOW,
      notices: [
        n(1, 'room.overlap', { repoId: REPO, hsid: UI, other: API, via: 'lease', leaseId: leaseId('api routes') }),
        n(2, 'room.overlap', { repoId: REPO, hsid: DOCS, other: UI, via: 'lease', leaseId: leaseId('ui totals') }), // enforced now
        n(3, 'room.overlap', { repoId: REPO, hsid: UI, other: API, via: 'lease', leaseId: leaseId('long gone') }),
        n(4, 'room.overlap', { repoId: REPO, hsid: UI, other: API, via: 'footprint' }),
        n(5, 'room.lane', { repoId: REPO, lane: MAIN, from: 'refs/heads/main', to: 'unnamed' }),
        n(6, 'room.lane', { repoId: REPO, lane: MAIN, from: 'unnamed', to: 'refs/heads/unnamed', branch: 'unnamed' }),
      ],
    });
    expect(lines.map((l) => [l.mark, words(l.parts)])).toEqual([
      ['warn', 'billing-ui edited a file whose name can’t be shown, inside billing-api’s lease on src/routes/. The edit went ahead: the lease was not blocking it.'],
      ['warn', 'billing-docs edited a file whose name can’t be shown, inside billing-ui’s lease on src/totals/. The edit went ahead: the lease was not blocking it.'],
      ['warn', 'billing-ui edited a file whose name can’t be shown, inside billing-api’s lease. The edit went ahead: the lease was not blocking it.'],
      ['warn', 'billing-ui edited a file whose name can’t be shown, which billing-api edited too. The edit went ahead.'],
      ['fact', 'the main checkout changed branch: main to a branch whose name can’t be shown'],
      ['fact', 'the main checkout changed branch: a branch whose name can’t be shown to unnamed'],
    ]);
    expect(lines[4]!.parts).toEqual(['the main checkout', ' changed branch: ', { q: 'main' }, ' to ', 'a branch whose name can’t be shown']);
    expect(lines[5]!.parts.at(-1)).toEqual({ q: 'unnamed' }); // a real branch of that name is quoted
    expect(JSON.stringify(lines)).not.toContain('undefined');
  });

  describe('the lease-ending notice: derived from status and the clock, never a stored row', () => {
    const rs = billing();
    const room = rs.rooms.get(REPO)!;
    const END = Date.parse('2026-12-15T14:45:00.000Z');
    const n = (seq: number, kind: string, payload: Record<string, unknown>, at: string): RoomNotice => ({ seq, kind, at, payload });
    const at = (now: number, notices: RoomNotice[] = []) => ({ room, facts, notices, now });
    it('one ⊙ line, five minutes before an enforced path lease ends, timed at the moment it became true; the path quoted', () => {
      expect(LEASE_ENDING_LEAD_MS).toBe(300000);
      expect(noticeLines(at(END - LEASE_ENDING_LEAD_MS - 1))).toEqual([]);
      const [line, ...rest] = noticeLines(at(END - 60000));
      expect(rest).toEqual([]); // the git lease in force is a shared resource: the human did not enforce it
      expect(line).toMatchObject({ mark: 'fact', time: '14:40', ending: { leaseId: leaseId('ui totals'), say: 'The enforced lease on a folder held by billing-ui ends at 14:45.' } });
      expect(line!.parts).toEqual(['billing-ui’s lease on ', { q: 'src/totals/' }, ', which you enforced, ends at 14:45 and can’t be extended. After that, other sessions’ edits there go ahead until a new lease is taken and you enforce it.']);
      expect(line!.ending!.say).not.toContain('src/');
      expect(noticeLines(at(END))).toEqual([]); // expired: the line is gone; the kernel's row follows
      expect(leafHead(input(rs, { now: END - 60000 })).counts.notices).toBe(1);
    });
    it('skipped when the page holds that lease’s lease.enforced row from inside the last five minutes; kept when the row is older', () => {
      const enforced = (iso: string) => n(3, 'lease.enforced', { leaseId: leaseId('ui totals'), gen: 2, connId: 'c' }, iso);
      expect(noticeLines(at(END - 60000, [enforced('2026-12-15T14:41:00.000Z')])).some((l) => l.ending)).toBe(false);
      expect(noticeLines(at(END - 60000, [enforced('2026-12-15T14:20:00.000Z')])).map((l) => !!l.ending)).toEqual([false, true]);
    });
    it('sits in time order among the kernel’s rows, and is not said for an advisory lease or one that left status', () => {
      const joined = (seq: number, iso: string) => n(seq, 'room.joined', { hsid: DOCS, repoId: REPO, lane: MAIN, view: 'full' }, iso);
      expect(noticeLines(at(END - 60000, [joined(1, '2026-12-15T14:30:00.000Z'), joined(2, '2026-12-15T14:42:00.000Z')])).map((l) => l.time)).toEqual(['14:30', '14:40', '14:42']);
      const adv = billing({ leases: [lease('ui totals', UI, { path: 'src/totals/' })] });
      expect(noticeLines({ room: adv.rooms.get(REPO)!, facts, notices: [], now: END - 60000 })).toEqual([]);
      expect(noticeLines({ room: billing({ leases: [] }).rooms.get(REPO)!, facts, notices: [], now: END - 60000 })).toEqual([]);
    });
    it('the leaf’s one timer: the next moment a line comes due, then the moment its lease ends, then nothing', () => {
      expect(leasesEnding(at(END - 600000)).next).toBe(END - LEASE_ENDING_LEAD_MS);
      expect(leasesEnding(at(END - 60000))).toMatchObject({ due: [{ at: END - LEASE_ENDING_LEAD_MS }], next: END });
      expect(leasesEnding(at(END + 1))).toEqual({ due: [], next: null });
      expect(PANEL).toContain('if (endingTimer !== null) clearTimeout(endingTimer);');
      expect(PANEL).not.toMatch(/setInterval/);
    });
  });
});

describe('#gui-room leaf: the enforce sheet (design 2h)', () => {
  it('the normal form: every readout value from the current status, in kernel words', () => {
    const rs = billing();
    const v = enforceView(rs.rooms.get(REPO)!, leaseId('api routes'), facts)!;
    expect(v).toMatchObject({ asked: 'src/routes/', covers: 'a whole folder', ends: '14:45 · the holder can’t extend it', until: '14:45', reasons: [], blocks: { short: 'nobody else is in this lane now' } });
    expect(words(v.lane)).toBe('worktree fix-rounding');
    expect(words(v.holder)).toBe('billing-api · not tainted');
  });
  it('the two-step form: a tainted holder and a top-level folder, both reasons; who it blocks, hidden sessions counted', () => {
    const rs = billing();
    const v = enforceView(rs.rooms.get(REPO)!, leaseId('docs'), facts)!;
    expect(v.covers).toBe('a whole folder at the top of the repo');
    expect(v.reasons).toEqual(['the holder is tainted', 'the path is a top-level folder']);
    expect(v.step1).toBe('Two steps, because the holder is tainted and the path is a top-level folder.');
    expect(v.blocks.short).toBe('billing-ui and 1 hidden session, the other sessions in this lane');
    expect(v.step2).toBe('Step 2 of 2. A session that has read outside text would block billing-ui and 1 hidden session across a top-level folder until 14:45.');
    expect(words(v.holder)).toBe('billing-docs · ◌ tainted: it has read outside text');
    expect(enforceView(billing({ docsTainted: false }).rooms.get(REPO)!, leaseId('docs'), facts)!.reasons).toEqual(['the path is a top-level folder']);
  });
  it('no readout for a lease that is not in the current status, or not a path', () => {
    const rs = billing();
    expect(enforceView(rs.rooms.get(REPO)!, leaseId('gone'), facts)).toBeNull();
    expect(enforceView(rs.rooms.get(REPO)!, leaseId('git'), facts)).toBeNull();
  });
  it('the readout puts the path only in a quoted region', () => {
    const rs = billing({ leases: [lease('h', DOCS, { path: 'evil/' })] });
    const v = { ...enforceView(rs.rooms.get(REPO)!, leaseId('h'), facts)!, asked: HOSTILE };
    const el = readoutEl(FDOC, v) as unknown as FEl;
    const say = el.all().find((x) => x.className === 'say')!;
    expect(say.text).toContain(HOSTILE);
    expect(el.text.replace(say.text, '')).not.toContain('onerror');
    expect(el.all().some((x) => x.tag === 'button')).toBe(false);
  });
});

describe('#gui-room leaf: the security review’s conditions', () => {
  it('1: the panel writes text only as text nodes: no innerHTML, insertAdjacentHTML or outerHTML anywhere', () => {
    expect(PANEL).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
    const core = readFileSync(path.join(ROOT, 'src/core/room-panel.ts'), 'utf8');
    expect(core).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });
  it('2: agent text sits only in a quoted region (a dashed rule and a kernel lead), never in an attribute; no key is in one', () => {
    const rs = billing({ leases: [lease('x', DOCS, { path: 'docs/' }, { note: HOSTILE })] });
    rs.rooms.get(REPO)!.participants[1]!.status = { text: HOSTILE, at: AT, tainted: true };
    const x = input(rs);
    const els = [rosterEl(FDOC, rosterLanes(x.room!, x), false), leasesEl(FDOC, leaseGroups(x.room!, x), false, null)] as unknown as FEl[];
    for (const el of els) {
      expect(attrText(el)).not.toContain('onerror');
      expect(attrText(el)).not.toContain('docs/');
      for (const node of el.all()) {
        const own = node.children.filter((c) => !(c instanceof FEl)).map((c) => (c as { text: string }).text).join('');
        if (own.includes('onerror')) expect(['q', 'say']).toContain(node.className);
      }
      for (const say of el.all().filter((n) => n.className === 'say')) {
        expect(say.children[0]).toBeInstanceOf(FEl);
        expect((say.children[0] as FEl).className).toBe('who');
        expect(say.all().some((n) => n.tag === 'button' || n.attrs.has('tabindex'))).toBe(false);
      }
    }
    // a notice quotes and dash-underlines a path; its title is fixed words
    const n = noticesEl(FDOC, [{ seq: 1, time: '14:06', mark: 'warn', parts: ['billing-docs’s edit to ', { q: HOSTILE }, ' was denied'] }]) as unknown as FEl;
    const aq = n.all().find((y) => y.className === 'aq')!;
    expect(aq.text).toBe(`“${HOSTILE}”`);
    expect(aq.attrs.get('title')).toBe('text a session wrote');
    expect(n.all().some((y) => y.tag === 'button')).toBe(false);
    // the lease row's keys sit on its first line; the quoted region is its last child, with no key in it
    const row = leaseRowEl(FDOC, leaseRow(x.room!, x.room!.leases[0]!, x), false) as unknown as FEl;
    expect((row.children[row.children.length - 1] as FEl).className).toBe('say');
    expect((row.children[2] as FEl).className).toBe('ks');
  });
  it('3: the leaseId sent is the one in the CURRENT status at the press; a lease no longer there sends nothing', () => {
    const rs = billing();
    const l = leaseForPress(rs, REPO, leaseId('api routes'))!;
    expect(leaseRequest('enforce', l)).toEqual({ kind: 'request.lease.enforce', payload: { leaseId: leaseId('api routes') } });
    expect(leaseRequest('release', l).kind).toBe('request.lease.release');
    // a later status without it: the row the DOM still shows names a lease that is gone
    rs.setStatus([{ ...structuredClone(rs.rooms.get(REPO)!), leases: [] }], 6);
    expect(leaseForPress(rs, REPO, leaseId('api routes'))).toBeNull();
    expect(leaseForPress(rs, sha256Tagged('repo other'), leaseId('api routes'))).toBeNull();
    // the panel reads the lease at the press, then sends what it read
    expect(PANEL).toMatch(/const lease = leaseForPress\(d\.rooms\(\), repoId, leaseId\);\n\s+if \(!lease\) \{/);
    expect(PANEL).toContain('const answer = await d.send(leaseRequest(kind, lease));');
  });
  it('4: changed:false and NOT_FOUND re-read status, then say why and next; a changed enforce toasts', () => {
    expect(leaseOutcome('enforce', { ok: true, result: { changed: true, state: 'enforced' } }, '14:52')).toEqual({ kind: 'done', toast: 'Enforced until 14:52 · release is one press' });
    expect(leaseOutcome('release', { ok: true, result: { released: true } }, '14:52')).toEqual({ kind: 'done', toast: null });
    expect(leaseOutcome('enforce', { ok: true, result: { changed: false, state: 'enforced' } }, '14:52')).toMatchObject({ kind: 'refused', reread: true, why: 'That lease was already in force, so nothing changed.' });
    expect(leaseOutcome('enforce', { ok: true, result: { changed: false, state: 'advisory' } }, '14:52')).toMatchObject({ kind: 'refused', reread: true });
    expect(leaseOutcome('release', { ok: false, code: 'NOT_FOUND', reason: 'not-found' }, '')).toEqual({ kind: 'refused', reread: true, why: 'That lease has ended, so nothing was released.', next: 'The leases here are as the kernel has them now.' });
    expect(leaseOutcome('enforce', { ok: false, code: 'BAD_REQUEST', reason: 'bad-target' }, '')).toMatchObject({ reread: true, next: 'Release it if it is in your way.' });
    expect(leaseOutcome('enforce', { ok: false, code: 'BAD_REQUEST', reason: 'rate-limited' }, '')).toMatchObject({ reread: false });
    expect(PANEL).toContain('if (out.reread) await d.refresh();');
    const said = leasesEl(FDOC, [], false, { why: 'That lease has ended, so nothing was released.', next: 'The leases here are as the kernel has them now.' }) as unknown as FEl;
    expect(said.all().find((x) => x.className === 'rp-said')!.text).toBe('That lease has ended, so nothing was released. The leases here are as the kernel has them now.');
  });
  it('5: only the human’s own press on a kernel-drawn key sends; the step-2 key waits half a second and Enter never enforces', () => {
    expect(PANEL).toMatch(/leaf\.addEventListener\('click', \(e\) => \{\n\s+if \(!e\.isTrusted\) return;/);
    expect(PANEL).toContain("const t = (e.target as HTMLElement).closest<HTMLElement>('button');");
    expect(PANEL).toContain('if (sheet.step === 2 && now() - sheet.armedAt < ENFORCE_ARM_MS) return;');
    expect(PANEL).toContain("if (e.key === 'Enter' && sheet && sheet.step === 2 && (e.target as HTMLElement).dataset.rpSheet === 'enforce') return e.preventDefault();");
    expect(ENFORCE_ARM_MS).toBe(500);
    // the requests the leaf can send are the two lease asks, through log.append, and talk is the existing voice attach
    expect(APP).toContain("return { ok: true, result: (await client.call<Record<string, unknown>>('log.append', req)) ?? {} };");
    expect(APP).toMatch(/async function talkTo\(hsid: string, trusted: boolean\): Promise<void> \{\n\s+if \(!trusted\) return;/);
    expect(APP).toContain('await setVoice(stateOfRung(r), hsid, true, sendOfRung(r));');
  });
  it('the sheet is a dialog described by its readout; Esc folds the sheet, then the leaf, before Loops', () => {
    expect(PANEL).toContain("role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rp-sheet-title', 'aria-describedby': 'rp-sheet-read'");
    expect(PANEL).toContain("read.id = 'rp-sheet-read';");
    expect(APP).toMatch(/roomPanel\.escape\(\)\) \{\n\s+e\.preventDefault\(\);\n\s+\} else if \(e\.key === 'Escape' && !editableFocus\(\) && \$\('palette'\)\.hidden && loopsView\.escape\(\)\)/);
  });
  it('a quoted region carries its kernel lead first', () => {
    const s = sayEl(FDOC, [{ lead: 'it asked for', text: 'a/' }, { lead: 'its note', text: HOSTILE }]) as unknown as FEl;
    expect(s.text).toBe(`it asked for “a/”  · its note “${HOSTILE}” `);
  });
});

describe('#gui-room leaf: Mika’s review fixes', () => {
  it('B9: a release notice names a lease that left status before its row arrived (RoomState remembers every lease it saw)', () => {
    const rs = billing();
    const id = leaseId('git');
    expect(rs.leaseSeen(id)).toEqual({ holder: HID, target: { resource: 'git' } });
    // the next status no longer holds it; no lease.taken row was ever followed (it was taken before the page loaded)
    rs.setStatus([{ ...structuredClone(rs.rooms.get(REPO)!), leases: [] }], 6);
    expect(rs.rooms.get(REPO)!.leases).toEqual([]);
    const lines = noticeLines({ room: rs.rooms.get(REPO)!, facts, now: NOW, leaseSeen: (x) => rs.leaseSeen(x), notices: [{ seq: 7, kind: 'lease.released', at: AT, payload: { leaseId: id, gen: 1, reason: 'human' } }] });
    expect(words(lines[0]!.parts)).toBe('You released a hidden session’s lease on git');
    // without the memory it could only say "a lease"
    expect(words(noticeLines({ room: rs.rooms.get(REPO)!, facts, now: NOW, notices: [{ seq: 7, kind: 'lease.released', at: AT, payload: { leaseId: id, gen: 1, reason: 'human' } }] })[0]!.parts)).toBe('You released a lease');
    expect(PANEL).toContain('leaseSeen: (id) => rs.leaseSeen(id)');
  });
  it('B3: a release says what it did in kernel words and moves focus to the next row, else the one before, else the Leases heading', () => {
    const rs = billing();
    const r = leaseRow(rs.rooms.get(REPO)!, rs.rooms.get(REPO)!.leases[2]!, input(rs));
    expect(releasedLine(r)).toBe('You released the lease on a folder held by billing-api. Its holder is told.');
    expect(PANEL).toContain('const near = [ids[at + 1], ids[at - 1]].filter((x): x is string => !!x);');
    expect(PANEL).toContain("(next ?? view.querySelector<HTMLElement>('.rp-h-leases'))?.focus();");
  });
  it('D6: a paint that draws another list or order of lease ids holds every release key; the same list, or the first paint, holds nothing', () => {
    expect(RELEASE_HOLD_MS).toBe(ENFORCE_ARM_MS);
    expect(leaseListChanged(null, ['a', 'b'])).toBe(false); // the leaf just opened
    expect(leaseListChanged(['a', 'b'], ['a', 'b'])).toBe(false); // a status read that moves no row
    expect(leaseListChanged(['a', 'b'], ['b'])).toBe(true); // a row left: the rows below moved up
    expect(leaseListChanged(['a', 'b'], ['a', 'b', 'c'])).toBe(true);
    expect(leaseListChanged(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(leaseListChanged([], [])).toBe(false);
    // the press: one press only, none inside the hold; the key is aria-disabled, never disabled, so it keeps its focus
    expect(PANEL).toContain('if (!singlePress(e.detail) || now() - heldAt < RELEASE_HOLD_MS) return;');
    expect(PANEL).toContain("if (held) b.setAttribute('aria-disabled', 'true');");
  });
  it('B8: one live region made once at mount, outside what a repaint clears; the sub-line and the said line carry no role', () => {
    expect(PANEL).toContain("const live = el('p', { class: 'sr-only rp-live', role: 'status', 'aria-live': 'polite' });");
    expect(PANEL).toContain('leaf.append(live, view);');
    expect(PANEL).not.toMatch(/class: 'txt', role/);
    expect(PANEL).not.toMatch(/rp-said', role/);
  });
  it('B10: with the link down the sheet says why Enforce is off', () => {
    expect(SHEET_DOWN).toBe('The kernel link is down, so nothing can be enforced now. It comes back on its own.');
    expect(PANEL).toContain('!x.linkUp ? SHEET_DOWN');
  });
});
