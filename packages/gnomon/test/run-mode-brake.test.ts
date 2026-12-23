/**
 * T-2026-12-23-003 (Aegis): tightening a repo's run mode reaches every session of it. "Before" and "after" are log
 * sequence numbers. The pure half: the book, the control's queue, its cards and its brake, every platform; delays are
 * held log rows, never a clock. Live sessions: test/run-modes-session.test.ts (A, F, item 4), test/session-resume.test.ts
 * (C); the strictness level (I): test/strictness-levels.test.ts; gnomon_check (K): test/auto-work-session.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { RunModeBook } from '../src/kernel/broker/index.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import { ASK_GUI, controlRig, errOf, gate, HSID_A, KP, settle } from './run-mode-helpers.js';

const REPO = repoKeyOf(['/work/repo-a']);
const HSID_B = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
const A = { hsid: HSID_A, repoKey: REPO, cwd: '/work/repo-a' };
const B = { ...A, hsid: HSID_B };
type Rig = ReturnType<typeof controlRig>;
const newBook = () => new RunModeBook({ principal: KP, isKernelKey: (k) => k === 'kernel-key' });
const effective = (r: Rig, h = HSID_A) => r.control.view(h, REPO).effective;
const setRow = (r: Rig, to: string, hsid?: string, from = 'ask') => r.log('approval.mode.set', { scope: { repo: REPO, ...(hsid ? { hsid } : {}) }, from, to, presence: 'fresh' });
const openRow = (r: Rig, runMode: string, hsid = HSID_A) => r.log('session.open', { hsid, runMode });
const tighten = (r: Rig, to = 'ask', scope: Record<string, unknown> = { repo: REPO }) => r.control.request(ASK_GUI, { ...scope, to });
const loosen = async (r: Rig, scope: Record<string, unknown>, to = 'auto-edits') => ((await r.control.request(ASK_GUI, { ...scope, to })) as { cardId: string }).cardId;
const looseRows = (r: Rig) => r.kinds('approval.mode.set').filter((p) => p.to === 'auto-edits' && p.presence !== 'none');
/** Hold the first row `pick` names; `seen` resolves when it is held. */
function holdRow(r: Rig, pick: (kind: string, p: any) => boolean) {
  const g = gate();
  const seen = gate();
  let done = false;
  r.hold.fn = (kind, p) => {
    if (done || !pick(kind, p)) return;
    done = true;
    seen.open();
    return g.p;
  };
  return { open: g.open, seen: seen.p };
}

describe('the view: which of a session\'s own modes counts (part 1)', () => {
  it('A, F: a mode set by session.open never counts as looser than the repo, whichever row came first', async () => {
    for (const order of ['open-first', 'brake-first']) {
      const live: typeof A[] = [];
      const r = controlRig({ sessions: live });
      await setRow(r, 'auto-edits');
      if (order === 'open-first') await openRow(r, 'auto-edits');
      await tighten(r);
      if (order === 'brake-first') await openRow(r, 'auto-edits');
      live.push(A);
      expect(effective(r), order).toBe('ask');
    }
  });

  it('C: a session that was not live at the brake comes back at the repo\'s mode, also in a book folded from scratch', async () => {
    const live: typeof A[] = [];
    const r = controlRig({ sessions: live });
    await setRow(r, 'auto-edits', HSID_A);
    await tighten(r, 'manual');
    live.push(A);
    expect(effective(r)).toBe('manual');
    const again = newBook();
    r.rows.forEach((x, i) => again.fold({ seq: i + 1, kind: x.kind, principal: KP, keyId: 'kernel-key', payload: x.payload }));
    expect(again.ownMode(HSID_A, REPO, 'manual')).toBeNull();
  });

  it('E: while a session\'s own row is held, every session of the repo is already at the new mode and was told', async () => {
    const r = controlRig({ sessions: [A, B] });
    await setRow(r, 'auto-edits', HSID_A);
    await setRow(r, 'auto-edits', HSID_B);
    const h = holdRow(r, (k, p) => k === 'approval.mode.set' && p.scope.hsid === HSID_A);
    const t = tighten(r, 'manual');
    await h.seen;
    expect([effective(r), effective(r, HSID_B)]).toEqual(['manual', 'manual']);
    expect(r.changes.n).toBe(1);
    expect(r.brakes).toEqual([REPO]);
    h.open();
    expect(await t).toMatchObject({ applied: true });
  });

  it('a stricter own mode stays through a brake and through a loosening of the repo; a loosening of the repo lowers nobody', async () => {
    const r = controlRig({ sessions: [A, B] });
    await openRow(r, 'manual');
    await setRow(r, 'auto-edits', HSID_B);
    expect([effective(r), effective(r, HSID_B)]).toEqual(['manual', 'auto-edits']);
    await setRow(r, 'manual', undefined, 'ask');
    await setRow(r, 'ask', undefined, 'manual');
    expect(effective(r)).toBe('manual');
    await setRow(r, 'auto-work', HSID_B, 'auto-edits');
    await setRow(r, 'auto-edits', undefined, 'ask'); // the repo loosens: the looser session keeps its own
    expect([effective(r), effective(r, HSID_B)]).toEqual(['manual', 'auto-edits']);
  });

  it('an old log (written before this rule) reads at the stricter mode; a row with an unknown `from` counts as a tightening', () => {
    const old: Array<[string, Record<string, unknown>]> = [
      ['approval.mode.set', { scope: { repo: REPO }, from: 'ask', to: 'auto-edits', presence: 'fresh' }],
      ['session.open', { hsid: HSID_A, runMode: 'auto-edits' }],
      ['approval.mode.set', { scope: { repo: REPO, hsid: HSID_B }, from: 'ask', to: 'auto-edits', presence: 'fresh' }],
      ['approval.mode.set', { scope: { repo: REPO }, to: 'ask', presence: 'none' }],
    ];
    const b = newBook();
    old.forEach(([kind, payload], i) => b.fold({ seq: i + 1, kind, principal: KP, keyId: 'kernel-key', payload }));
    expect([b.repoMode(REPO), b.ownMode(HSID_A, REPO, 'ask'), b.ownMode(HSID_B, REPO, 'ask')]).toEqual(['ask', null, null]);
  });

  it('the book is the same whatever order its rows reach it, and an older row folded late changes nothing', () => {
    let x = 7;
    const rnd = (n: number): number => (x = (x * 1103515245 + 12345) % 2147483648) % n;
    const modes = ['manual', 'ask', 'auto-edits', 'auto-work'];
    for (let round = 0; round < 200; round++) {
      const rows = Array.from({ length: 12 }, (_, i) => {
        const hsid = [undefined, HSID_A, HSID_B][rnd(3)];
        const to = modes[rnd(4)]!;
        return hsid && rnd(3) === 0
          ? { seq: i + 1, kind: 'session.open', payload: { hsid, runMode: to } }
          : { seq: i + 1, kind: 'approval.mode.set', payload: { scope: { repo: REPO, ...(hsid ? { hsid } : {}) }, from: rnd(5) ? modes[rnd(4)] : 'odd', to } };
      });
      const read = (b: RunModeBook) => [b.repoMode(REPO), ...[HSID_A, HSID_B].flatMap((h) => [b.sessionMode(h), ...modes.map((m) => b.ownMode(h, REPO, m as never))]), b.tightenedAt(REPO, HSID_A)];
      const fold = (list: typeof rows) => {
        const b = newBook();
        for (const r of list) b.fold({ ...r, principal: KP, keyId: 'kernel-key' });
        return read(b);
      };
      const mixed = [...rows].sort(() => rnd(3) - 1);
      expect(fold(mixed)).toEqual(fold(rows));
      expect(fold([...rows, ...rows.slice(0, 6)])).toEqual(fold(rows));
    }
  });
});

describe('the loosening card and the brake (parts 2 and 3)', () => {
  it('B: a loosening whose row is being written when the brake comes is braked; one allowed behind the brake is refused and writes no row', async () => {
    const first = controlRig({ sessions: [A] });
    const c1 = await loosen(first, { hsid: HSID_A });
    const h1 = holdRow(first, (k, p) => k === 'approval.mode.set' && p.to === 'auto-edits');
    const allow = first.approve(c1, 'allow');
    await h1.seen;
    const brake = tighten(first, 'manual');
    await settle();
    h1.open();
    await allow;
    expect(await brake).toMatchObject({ applied: true });
    expect(effective(first)).toBe('manual');

    const second = controlRig({ sessions: [A] });
    const c2 = await loosen(second, { hsid: HSID_A });
    const h2 = holdRow(second, (k, p) => k === 'approval.mode.set' && p.to === 'manual');
    const brake2 = tighten(second, 'manual');
    await h2.seen;
    const refused = errOf(second.approve(c2, 'allow'));
    await settle();
    h2.open();
    await refused;
    await brake2;
    expect(looseRows(second)).toEqual([]);
    expect(effective(second)).toBe('manual');
    expect(second.broker.card(c2)!.state).toBe('expired');
  });

  const CASES: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['D: a session with no mode of its own, by the repo\'s brake', { hsid: HSID_A }, { repo: REPO }],
    ['G: the repo\'s own card, by the repo\'s brake', { repo: REPO }, { repo: REPO }],
    ['H: a session\'s card, by tightening that session', { hsid: HSID_A }, { hsid: HSID_A }],
  ];
  it.each(CASES)('%s: the pending card is withdrawn; one being decided is refused, writes no row and does not stay open', async (_n, card, brake) => {
    const r = controlRig({ sessions: [A] });
    const id = await loosen(r, card);
    await tighten(r, 'manual', brake);
    expect(r.broker.card(id)!.state).toBe('expired');
    await errOf(r.approve(id, 'allow'));

    const d = controlRig({ sessions: [A] });
    const id2 = await loosen(d, card);
    const h = holdRow(d, (k, p) => k === 'approval.decide' && p.cardId === id2);
    const refused = errOf(d.approve(id2, 'allow'));
    await h.seen;
    await tighten(d, 'manual', brake); // done in full while the decision's row is held: the brake waits for no decision
    h.open();
    await refused;
    expect(d.broker.card(id2)!.state).toBe('expired');
    expect([...looseRows(r), ...looseRows(d)]).toEqual([]);
    expect([effective(r), effective(d)]).toEqual(['manual', 'manual']);
  });

  it('a card is refused when the mode is no longer the one it names, even back at it after a brake', async () => {
    const r = controlRig({ sessions: [A] });
    const id = await loosen(r, { hsid: HSID_A });
    await setRow(r, 'manual', HSID_A, 'ask'); // a tightening this control did not make: its card is still open
    await setRow(r, 'ask', HSID_A, 'manual');
    await errOf(r.approve(id, 'allow'));
    expect(looseRows(r)).toEqual([]);
    expect(r.broker.card(id)!.state).toBe('expired');
  });

  it('another repo\'s card is left alone; after a brake one session can be loosened again with a new card', async () => {
    const OTHER = repoKeyOf(['/work/repo-b']);
    const r = controlRig({ sessions: [A, { hsid: HSID_B, repoKey: OTHER, cwd: '/work/repo-b' }] });
    const other = await loosen(r, { hsid: HSID_B });
    await tighten(r, 'manual');
    expect(r.broker.card(other)!.state).toBe('pending');
    await r.approve(await loosen(r, { hsid: HSID_A }), 'allow');
    expect(effective(r)).toBe('auto-edits');
    expect(r.control.repoView(REPO).effective).toBe('manual');
  });
});

describe('the brake never stops half way (part 5)', () => {
  it('J: a session row or a withdrawal that fails leaves the others, the loops and the sessions braked', async () => {
    const r = controlRig({ sessions: [A, B] });
    await setRow(r, 'auto-edits', HSID_A);
    await setRow(r, 'auto-edits', HSID_B);
    const card = await loosen(r, { repo: REPO });
    r.hold.fn = (k, p) => {
      if (k === 'approval.mode.set' && p.scope.hsid === HSID_A) throw new Error('disk full');
    };
    const expire = r.broker.expire.bind(r.broker);
    let expired = 0;
    r.broker.expire = async (id, why) => (expired++, await expire(id, why), Promise.reject(new Error('expire failed')));
    expect(await tighten(r, 'manual')).toMatchObject({ applied: true });
    expect([effective(r), effective(r, HSID_B)]).toEqual(['manual', 'manual']);
    expect(r.kinds('approval.mode.set').some((p) => (p.scope as { hsid?: string }).hsid === HSID_B && p.to === 'manual')).toBe(true);
    expect(r.changes.n).toBe(1);
    expect(r.brakes).toEqual([REPO]);
    expect(expired).toBe(1);
    expect(r.broker.card(card)!.state).toBe('expired');
  });

  it('J: a loops brake or a live list that throws stops nothing else: the card is withdrawn and the sessions are braked', async () => {
    const r = controlRig({ sessions: [A, B] });
    await setRow(r, 'auto-edits', HSID_A);
    const card = await loosen(r, { repo: REPO });
    r.brakes.push = () => {
      throw new Error('the loops brake failed');
    };
    r.hold.live = () => {
      throw new Error('no live list');
    };
    expect(await tighten(r, 'manual')).toMatchObject({ applied: true });
    expect(effective(r)).toBe('manual');
    expect(r.changes.n).toBe(1);
    expect(r.broker.card(card)!.state).toBe('expired');
  });

  it('J: a book that cannot be read once the row is written: the sessions are told, the loops braked and the card withdrawn all the same', async () => {
    const r = controlRig({ sessions: [A] });
    await setRow(r, 'auto-edits', HSID_A);
    const card = await loosen(r, { repo: REPO });
    let bad = 0;
    r.hold.fn = (k) => {
      if (k === 'approval.mode.set' && bad === 0) r.hold.book = () => {
        if (bad++ === 0) throw new Error('the log could not be read');
      };
    };
    expect(await tighten(r, 'manual')).toMatchObject({ applied: true });
    expect(bad).toBeGreaterThan(0);
    expect([r.changes.n, r.brakes]).toEqual([1, [REPO]]);
    expect(r.broker.card(card)!.state).toBe('expired');
    expect(effective(r)).toBe('manual');
  });

  it('a repo row that is not written changes nothing', async () => {
    const r = controlRig({ sessions: [A] });
    r.hold.fn = (k) => {
      if (k === 'approval.mode.set') throw new Error('disk full');
    };
    await expect(tighten(r, 'manual')).rejects.toThrow('disk full');
    expect(effective(r)).toBe('ask');
    expect([r.changes.n, r.brakes.length]).toEqual([0, 0]);
  });
});

describe('a repo named by its path, under a root-signed default mode', () => {
  it('its loosening card, with no live session, is judged at the default of that folder and applies', async () => {
    const DIR = '/work/default-repo';
    const key = repoKeyOf([DIR]);
    const r = controlRig({ configDefault: () => 'auto-edits', autoWorkAvailable: () => true, level: () => 'L0' });
    const out = (await r.control.request(ASK_GUI, { repo: DIR, to: 'auto-work' })) as { cardId: string; from: string };
    expect(out.from).toBe('auto-edits');
    await r.approve(out.cardId, 'allow');
    expect(r.control.repoView(key, DIR).mode).toBe('auto-work');
  });
});
