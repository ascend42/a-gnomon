/**
 * #gui-outside-ledger and #gui-checkpoint-review (8.2.4 taint arc C8; Luna 824 §2–§8): the surfaces as rendered (a
 * minimal DOM, no jsdom) and as wired (source checks on ui/app.ts, the sheet and index.html). Times are local, so the
 * file runs the same under UTC and America/Los_Angeles.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { mountCheckpointReview } from '../src/ui/checkpoint-review.js';
import { localHm } from '../src/core/clock.js';
import { renderCard, type CardView, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { actionsFor, headState, readout, type SheetSession } from '../src/core/session-options.js';
import { ledgerGroup, outsideVerbs, parseOutsideSmall } from '../src/core/outside.js';
import { charCount, countLine, fileStat, foot, orderedFiles, overCap, parseReview, refusalState, resetRequest, REVIEW_TITLE_CUT, reviewTitle, segments, sectionHead, shortCard, writingClock } from '../src/core/checkpoint-review.js';
import { repinCardLines } from '../../gnomon/src/kernel/desk/mcp-server-cards.js';
import { mcpOutsideRow, mcpOutsideRequest, repinBox, repinFace, repinPresence } from '../src/core/mcp-outside.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'src', 'ui', 'app.ts'), 'utf8');
const SHEET = readFileSync(path.join(ROOT, 'src', 'ui', 'session-options.ts'), 'utf8');
const REVIEW_UI = readFileSync(path.join(ROOT, 'src', 'ui', 'checkpoint-review.ts'), 'utf8');
const CSS = readFileSync(path.join(ROOT, 'static', 'styles.css'), 'utf8');
const AT = '2026-12-01T14:06:00.000Z';
const HM = localHm(AT);

class FText {
  constructor(readonly data: string) {}
}
class FEl implements MiniEl {
  className = '';
  readonly attrs = new Map<string, string>();
  readonly children: Array<FEl | FText> = [];
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl | FText);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  get text(): string {
    return this.children.map((c) => (c instanceof FText ? c.data : c.text)).join('');
  }
  all(): FEl[] {
    return [this, ...this.children.flatMap((c) => (c instanceof FEl ? c.all() : []))];
  }
}
const fdoc: MiniDoc = { createElement: (t) => new FEl(t), createTextNode: (s) => new FText(s) };

const block = (lines: string[]) => ({ schemaVersion: 'display-block:v1', type: 'Box', children: lines.map((text) => ({ type: 'Text', text })) });
const KLINES = ['outside text came in', `This session read a web page from docs.stripe.com at ${HM}.`, 'If you continue, this session keeps going under stricter rules for the rest of its life: Always takes Touch ID or your password.', "Claude's tool requests wait here until you choose."];
const view = (o: Partial<CardView> = {}): CardView => ({ cardId: 'card:01J', kind: 'outside-text', requestedBy: 'p:abcd1234/s-1', hsid: 'hsid:v1:X', repo: null, state: 'pending', contentHash: 'sha256:' + 'a'.repeat(64), flags: [], decisions: ['continue', 'rewind', 'checkpoint'], decidable: true, project: { name: 'billing', hue: 2 }, ...o });
const ot = (o: Record<string, unknown> = {}) => ({ sessionName: 'Totals are off', at: AT, before: '14:05', atStart: false, rewindWhy: null, since: AT, held: 2, refused: false, spawnFailed: null, busy: null, ...o }) as CardView['outsideText'];

describe('§2 the outside-text card (N1)', () => {
  it('head, title, k-line, body, raised, keys', () => {
    // luna 825 S12: 'by gnomon' comes from shortRequester for the connected home's kernel principal
    const el = renderCard({ doc: fdoc }, view({ requestedBy: 'p:abcd1234/kernel', localNs: 'abcd1234', outsideText: ot(), voice: { eligible: 'reversible', label: '' } }), block(KLINES)) as FEl;
    const all = el.all();
    const by = (c: string) => all.find((e) => e.className.split(' ').includes(c));
    expect(by('card-head')!.text).toContain('◇ session · ■ billing · outside text · by gnomon');
    expect(by('card-head')!.attrs.get('title') ?? (by('card-head') as unknown as { title?: string }).title ?? '').toContain('p:abcd1234/kernel');
    expect(by('card-voice')!.text).toContain('· Continue only');
    // Mika 824 M7: never the class 'reversible' (Continue is not reversible); the approve phrase then Continue only
    expect(by('card-voice')!.text).toBe('voice · Continue only');
    const lab = renderCard({ doc: fdoc }, view({ outsideText: ot(), voice: { eligible: 'reversible', label: 'card 4' } }), block(KLINES)) as FEl;
    expect(lab.all().find((e) => e.className.split(' ').includes('card-voice'))!.text).toBe('voice · card 4 · Continue only');
    expect(by('card-title')!.text).toBe('Totals are off: outside text came in');
    expect(by('taint-line')!.text).toBe(`This session read a web page from docs.stripe.com at ${HM}.`);
    expect(by('card-body')!.text).toContain('Claude\'s tool requests wait here until you choose.');
    expect(by('card-body')!.text).not.toContain('This session read');
    expect(by('card-raised')!.text).toBe(`raised ${HM} · 2 requests waiting`);
    const keys = all.filter((e) => e.attrs.has('data-decision'));
    expect(keys.map((k) => [k.text, k.className.includes('pri'), k.attrs.get('aria-label')])).toEqual([
      ['Continue', true, 'Continue with the outside text'],
      ['Rewind to before it came in', false, `Rewind to before ${HM}`],
      ['Restart from a checkpoint', false, 'Restart from a checkpoint'],
    ]);
    expect(by('always-h')!.text).toBe('or start again without it:');
    expect(all.filter((e) => e.className === 'always-note').map((e) => e.text)).toEqual(['back to 14:05 · files stay as they are', 'Claude writes notes on the work · you read and edit them first']);
    // Mika 825 S9d: the key is described by the note's long form (an sr-only span beside the note, `<note id>-l`)
    expect(keys[1]!.attrs.get('aria-describedby')).toBe(`${all.find((e) => e.text.startsWith('back to 14:05'))!.attrs.get('id')}-l`);
    expect(el.className).not.toMatch(/warn|amber/);
  });
  it('variants: unavailable, refused, spawn failed, deciding, hand only', () => {
    const gone = (renderCard({ doc: fdoc }, view({ decisions: ['continue', 'checkpoint'], outsideText: ot({ rewindWhy: 'off' }) }), block(KLINES)) as FEl).all();
    expect(gone.find((e) => e.className.includes('ot-gone'))!.text).toBe('Rewind isn’t available here: this Claude Code can’t start a conversation partway.');
    const ref = (renderCard({ doc: fdoc }, view({ decisions: ['continue', 'checkpoint'], outsideText: ot({ refused: true }) }), block(KLINES)) as FEl).all();
    expect(ref.find((e) => e.className === 'ot-lead')!.text).toBe(`Rewind didn’t run: the saved conversation changed after ${HM}, so Gnomon can’t tell what a rewind would bring back.`);
    expect(ref.find((e) => e.className === 'ot-next')!.text).toBe('next: Restart from a checkpoint, or Continue.');
    const sp = (renderCard({ doc: fdoc }, view({ outsideText: ot({ spawnFailed: 'claude exited' }) }), block(KLINES)) as FEl).all();
    expect(sp.find((e) => e.className === 'ot-lead')!.text).toBe('The new session didn’t start: claude exited. This session is still here, waiting for your choice.');
    const busy = (renderCard({ doc: fdoc }, view({ outsideText: ot({ busy: 'checkpoint' }) }), block(KLINES)) as FEl).all().filter((e) => e.attrs.has('data-decision'));
    expect(busy.map((k) => [k.text, k.attrs.get('aria-busy') ?? null, k.attrs.get('aria-disabled') ?? null])).toEqual([['Continue', null, 'true'], ['Rewind to before it came in', null, 'true'], ['Writing the checkpoint…', 'true', null]]);
    const hand = (renderCard({ doc: fdoc }, view({ outsideText: ot() }), block(KLINES)) as FEl).all();
    expect(hand.find((e) => e.className.includes('card-voice'))!.text).toBe('hand only');
  });
  it('§6 the short session-reset card has one key, Review', () => {
    const el = (renderCard({ doc: fdoc }, view({ kind: 'session-reset', decisions: ['deny'], sessionReset: shortCard('Totals are off', { phase: 'ready', flagged: 2 }) }), block(['x'])) as FEl).all();
    expect(el.find((e) => e.className === 'card-title')!.text).toBe('Totals are off: restart from a checkpoint');
    expect(el.find((e) => e.className.includes('k-line'))!.text).toBe('ready to review · 2 flagged');
    expect(el.filter((e) => e.tag === 'button').map((b) => b.text)).toEqual(['Review']);
    expect(shortCard('x', null).kLine).toBe('Claude is writing its notes…');
  });
});

describe('§4 the sheet (N4)', () => {
  const o = parseOutsideSmall({ since: AT, intakes: 5, first: [{ at: AT, cause: 'web-fetch', host: 'docs.stripe.com', via: 'main' }], cards: 1, written: 2, steers: 0, choice: 'pending', rewind: 'available', held: 1 })!;
  const base: SheetSession = { hsid: 'hsid:v1:X', title: 't', fullTitle: 't', project: 'billing', hue: 1, state: 'idle', live: true, backend: 'claude', hidden: false, orphanMaybeRunning: false, stopping: false, cwd: null, worktree: null, branch: null, model: null, endpoint: null, tier: null, runMode: 'manual', openedAt: null, lastAt: null, turns: null, usage: null, boardTitle: null, tools: false, taint: { cause: 'web-fetch', at: AT } };
  const sheet: SheetSession = { ...base, outside: { lines: ledgerGroup(o, { full: null, showAll: false, loading: false, local: false, runMode: 'manual', choiceSeen: null, noChoice: false }), verbs: outsideVerbs(o, { live: true, restarted: false, stepFound: true, before: '14:05', atStart: false }), held: true }, link: { label: 'from', value: 'Old', title: 'Old', quiet: ' · checkpoint', hsid: 'hsid:v1:Y' } };
  it('the verbs sit first, ruled off from the usual actions; the head reads waiting for your choice', () => {
    const acts = actionsFor(sheet);
    expect(acts.slice(0, 3).map((a) => a.id)).toEqual(['outside-show', 'outside-rewind', 'outside-checkpoint']);
    expect(acts[2]!.ruleAfter).toBe(true);
    expect(acts[3]!.id).toBe('open-chat');
    expect(headState(sheet)).toEqual({ mark: '●', word: 'waiting for your choice', tone: 'plain' });
  });
  it('the ledger replaces the one-row readout; the link is a line with a key', () => {
    const lines = readout(sheet, Date.now()).flat();
    expect(lines.some((l) => l.label === 'outside text')).toBe(false);
    expect(lines.find((l) => l.label === 'from')).toMatchObject({ value: 'Old', quiet: ' · checkpoint', link: 'hsid:v1:Y' });
    expect(readout(base, Date.now()).flat().some((l) => l.label === 'outside text')).toBe(true);
    expect(sheet.outside!.lines.find((l) => l.kind === 'more')).toMatchObject({ more: 4 });
    expect(sheet.outside!.lines.find((l) => l.kind === 'line' && l.label === 'choice')).toMatchObject({ value: 'waiting for your choice · Claude’s tool requests wait' });
  });
  it('the sheet draws the group, the intake rows as quiet rows (never keys), Show all in place; disabled verbs do nothing', () => {
    expect(SHEET).toMatch(/'rg rg-outside', role: 'group'/);
    expect(SHEET).toMatch(/class: 'oi-row', type: 'button', 'data-sheet-key': 'intake'/);
    expect(SHEET).toMatch(/h\(doc, 'code', \{ class: 'oi-src'/);
    expect(SHEET).toMatch(/'data-sheet-key': 'outside-all'/);
    expect(SHEET).toMatch(/aria-disabled'\) === 'true'\) return; \/\/ #gui-outside-ledger/);
  });
});

describe('wiring in ui/app.ts', () => {
  it('§4a the key opens the session sheet; its title is the first intake’s sentence', () => {
    expect(APP).toMatch(/\$\('taint-chip'\)\.addEventListener\('click'[\s\S]{0,200}sessionSheet\?\.open\(focused, 'opt', 'first'\)/);
    expect(APP).toMatch(/outsideKeyTitle\(o\.first\[0\], mode\)/);
    expect(APP).toContain('const mode = sessionModeOf(status, hsid)?.effective ?? \'manual\';');
  });
  it('§4d the reset verbs decide the waiting card; Show all asks request.session.outside', () => {
    expect(APP).toMatch(/const card = outsideCardOf\(hsid\);[\s\S]{0,120}decide\(card\.cardId, via\)/);
    expect(APP).toMatch(/kind: 'request\.session\.outside', payload: \{ hsid \}/);
  });
  it('§3 §5 the rail: ◌ before the note, held reads needs you, replaced reads ○ restarted', () => {
    expect(APP).toMatch(/rm\?\.held && isLiveState\(s\.state\) \? \{ text: HELD\.railNote/);
    expect(APP).toMatch(/`○ \$\{RESTARTED_NOTE\}`/);
    // Mika 824 S17: the ◌ sits in its own ink span (never the need tone)
    expect(APP).toContain("rm && !replaced ? h(doc, 'span', { class: 'rail-mark' }, MARK) : null");
    expect(CSS).toMatch(/\.snote \.rail-mark \{ color: var\(--ink\);/);
  });
  it('§5 intake tool lines carry ◌ (aria-hidden) and ", outside text"; activity lines name the intakes', () => {
    expect(APP).toMatch(/class: 'intake-mark', 'aria-hidden': 'true', title: MARK_STEP_TITLE/);
    expect(APP).toMatch(/'sr-only' \}, ', outside text'/);
    expect(APP).toMatch(/intakeSummary\(ins\)/);
  });
  it('§6 Back falls back to the card’s deny; Restart sends shownHash (one press)', () => {
    expect(REVIEW_UI).toMatch(/d\.call\('request\.session\.back', \{ hsid \}\)[\s\S]{0,200}d\.backByCard\(hsid\)/);
    expect(REVIEW_UI).toMatch(/const r = req\(at\.m\.seedHash\);/);
    expect(REVIEW_UI).toMatch(/PREVIEW_REST_MS = 400/);
  });
  it('§7b the chat head link gives way like · removed', () => {
    expect(APP).toMatch(/class: 'chead-link' \}, ln\.lead/);
    expect(CSS).toMatch(/\.chead-meta > \.chead-link \{ flex: 2 1 0px; max-width: max-content; min-width: 0;/);
  });
  it('N8 the highlight is the --fold fill with two corner ticks, never a hue', () => {
    expect(CSS).toMatch(/\.ck-wrap \.ck-mark \{ position: relative; background: var\(--fold\); \}/);
    expect(CSS).toMatch(/\.ck-mark::before \{ top: 0; left: 0; border-top: 1px solid var\(--ink\)/);
  });
});

describe('§6 the review model (N7)', () => {
  const answer = {
    hsid: 'hsid:v1:X', phase: 'ready', startedAt: AT, waitMs: 180000,
    facts: {
      messages: [{ at: AT, text: 'fix the cent', voice: 'typed' }, { at: AT, text: 'and the tax', voice: 'voice' }], dropped: [{}],
      files: [{ path: { text: 'src/a.ts', spans: [], stripped: [] }, added: 12, removed: 3, untracked: false, mark: 'before' }, { path: { text: 'src/b.ts', spans: [], stripped: [] }, added: 4, removed: 1, untracked: false, mark: 'after' }, { path: { text: 'img.png', spans: [], stripped: [] }, added: null, removed: null, untracked: true, mark: 'elsewhere' }],
      filesMore: 0, todos: [{ content: { text: 'round per line', spans: [], stripped: [] }, status: 'in_progress', afterOutside: true }], todosMore: 0, paradigmTaskIds: [{ text: 'T-1', spans: [], stripped: [] }], steering: [], steeringMore: 0, flagged: 1,
    },
    diffs: { 'src/a.ts': '@@ -1 +1 @@' }, base: '', draft: { goal: 'g', done: '', state: '', next: '', open_questions: '' }, notes: null,
    noteSpans: { goal: { text: 'see https://x.io now', spans: [{ start: 4, end: 16, why: 'link or URL' }], stripped: [3] } },
    include: ['messages', 'files', 'tasks'], seed: 'SEED', seedHash: 'sha256:' + 'b'.repeat(64), flagged: 1,
  };
  const m = parseReview(answer)!;
  it('reads the preview answer', () => {
    expect(m).toMatchObject({ phase: 'ready', dropped: 1, flagged: 1, seed: 'SEED', notes: { goal: 'g' } });
    expect(m.messages.map((x) => x.voice)).toEqual([false, true]);
    expect(orderedFiles(m.files).map((f) => f.path.text)).toEqual(['src/b.ts', 'src/a.ts', 'img.png']);
    expect(m.files.map(fileStat)).toEqual(['+12 −3', '+4 −1', 'binary']);
    expect(sectionHead('messages', m)).toBe('your messages · 2');
    expect(parseReview({ hsid: 'x' })).toBeNull();
  });
  it('the seed and the human\'s messages are whole, however long', () => {
    const [seed, text] = [`${'s'.repeat(3_000_000)}SEED END`, `${'m'.repeat(1_000_000)}MESSAGE END`];
    const long = parseReview({ ...answer, seed, facts: { ...answer.facts, messages: [{ at: AT, text, voice: 'typed' }] } })!;
    expect([long.seed === seed, long.messages[0]!.text === text]).toEqual([true, true]);
  });
  it('a steering write\'s kind is never on the page: only its ref is', () => {
    const steer = (kind: string) => ({ ...answer, facts: { ...answer.facts, steering: [{ kind, ref: { text: 'L-1', spans: [], stripped: [] }, afterOutside: true }] } });
    expect(parseReview(steer('Paradigm'))!.steering[0]!.ref).toEqual(parseReview(steer('lore'))!.steering[0]!.ref);
    expect(REVIEW_UI).toMatch(/m\.steering\.map\(\(x\) => h\(doc, 'li', null, h\(doc, 'code', null, markedEl\(x\.ref\)\), x\.after \?/);
    expect(REVIEW_UI).toMatch(/'aria-label': 'the new session’s first message' \}, m\.seed\)/);
  });
  it('segments: flagged spans and stripped points', () => {
    expect(segments(m.noteSpans.goal!)).toEqual([{ text: 'see' }, { text: '', stripped: true }, { text: ' ' }, { text: 'https://x.io', why: 'link or URL' }, { text: ' now' }]);
  });
  it('count line, character count, over cap', () => {
    expect(countLine(0)).toBe('no passages flagged');
    expect(countLine(3)).toBe('3 passages read like instructions');
    expect(charCount('x'.repeat(100), 1500)).toBeNull();
    expect(charCount('x'.repeat(1412), 1500)).toEqual({ text: '1 412 of 1 500', over: false });
    expect(charCount('x'.repeat(1512), 1500)).toEqual({ text: '1 512 of 1 500 · too long', over: true });
    expect(overCap({ goal: 'x'.repeat(601), done: '', state: '', next: '', open_questions: '' })).toEqual({ key: 'goal', label: 'goal' });
  });
  it('foot states', () => {
    // the kernel never takes a click for its card (hand-only): Touch ID is named with one-click approving on too
    for (const o of [{ over: null }, { over: null, armed: true }]) expect(foot({ kind: 'ready' }, o)).toMatchObject({ key: 'Restart from this · Touch ID', disabled: false, note: null, presence: 'Restart takes Touch ID or your password · never by voice or by another agent' });
    expect(REVIEW_UI).toContain("at.foot = { kind: 'presence' };"); // and the foot waits for it
    expect(foot({ kind: 'writing' }, { over: null })).toMatchObject({ disabled: true, note: 'waiting for Claude’s notes' });
    expect(foot({ kind: 'ready' }, { over: { label: 'done' } })).toMatchObject({ disabled: true, note: 'Restart waits: done is over its length.' });
    expect(foot(refusalState('CAS_LOST', { seedHash: 'x' }, 'Not restarted'), { over: null }).note).toBe('Not restarted: what you see changed before Gnomon sent it. Look it over again, then restart.');
    expect(foot(refusalState('BAD_REQUEST', { why: 'spawn' }, 'claude exited.'), { over: null }).note).toBe('The new session didn’t start: claude exited. This session is still here.');
    expect(foot({ kind: 'starting' }, { over: null })).toMatchObject({ busy: true, note: 'starting the new session…' });
  });
  it('requests: preview carries no shownHash; Restart does; notes and include only when changed', () => {
    expect(resetRequest('h', { notes: null, include: null })).toEqual({ kind: 'request.session.reset', payload: { hsid: 'h', via: 'checkpoint' } });
    expect(resetRequest('h', { notes: m.notes, include: ['messages'], shownHash: m.seedHash }).payload).toMatchObject({ include: ['messages'], shownHash: m.seedHash, notes: { goal: 'g' } });
    expect(writingClock(AT, Date.parse(AT) + 42_000)).toBe('0:42');
  });
});

describe('the checkpoint page’s long texts', () => {
  /** the few DOM parts the view uses; a rebuilt element starts at scrollTop 0, as in a browser */
  class DEl extends FEl {
    hidden = false;
    value = '';
    scrollTop = 0;
    dataset: Record<string, string> = {};
    /** the height of the text in the messages box; the box shows 100 of it */
    static tall = 50;
    clientHeight = 100;
    get scrollHeight(): number { return DEl.tall; }
    parent: DEl | null = null;
    get nextElementSibling(): DEl | null { const c = this.parent?.children ?? []; return (c[c.indexOf(this) + 1] as DEl | undefined) ?? null; }
    override appendChild(c: unknown): unknown { if (c instanceof DEl) c.parent = this; return super.appendChild(c); }
    set textContent(s: string) { this.children.splice(0, this.children.length, new FText(s)); }
    readonly classList = {
      contains: (k: string): boolean => this.className.split(' ').includes(k),
      toggle: (k: string, on: boolean): void => { this.className = [...this.className.split(' ').filter((x) => x !== k), ...(on ? [k] : [])].join(' '); },
    };
    readonly on = new Map<string, (e: unknown) => void>();
    addEventListener(k: string, f: (e: unknown) => void): void { this.on.set(k, f); }
    replaceChildren(...c: unknown[]): void { this.children.splice(0, this.children.length, ...(c as FEl[])); }
    contains(): boolean { return false; }
    focus(): void {}
    querySelector(q: string): DEl | null {
      const has = (e: FEl): boolean => (q.startsWith('.') ? `${e.className} ${e.attrs.get('class') ?? ''}`.split(' ').includes(q.slice(1)) : q === `[data-ck="${e.attrs.get('data-ck')}"]`);
      return (this.all().slice(1).find(has) as DEl | undefined) ?? null;
    }
    querySelectorAll(): DEl[] { return []; }
  }
  const answer = (text: string) => ({ hsid: 'h', phase: 'ready', facts: { messages: [{ at: AT, text, voice: 'typed' }] }, include: ['messages'], seed: 'SEED', seedHash: 'sha256:x' });

  it('the messages sit in one scroll box, and an edit leaves it and the seed preview where they were', async () => {
    vi.useFakeTimers();
    const host = new DEl('main');
    const doc = { createElement: (t: string) => new DEl(t), createTextNode: (s: string) => new FText(s), activeElement: null };
    let text = 'first';
    const page = mountCheckpointReview({ doc: doc as never, host: host as never, call: async () => answer(text), backByCard: async () => true, started: () => {}, say: () => {}, now: () => 0 });
    try {
      await page.open('h', 'T', null);
      const wrap = host.children[0] as DEl;
      const box = wrap.querySelector('.ck-msgs-box')!;
      expect([box.attrs.get('tabindex'), box.attrs.get('role'), box.attrs.get('aria-label'), box.children.length, (box.children[0] as DEl).tag]).toEqual(['0', 'group', 'your messages', 1, 'dl']);
      box.scrollTop = 120;
      wrap.querySelector('.ck-preview')!.scrollTop = 340;
      text = 'second';
      wrap.on.get('input')!({ target: { dataset: { note: 'goal' }, value: 'x', parentElement: null } });
      await vi.advanceTimersByTimeAsync(500);
      const now = wrap.querySelector('.ck-msgs-box')!;
      expect(now).not.toBe(box); // the card was rebuilt
      expect(now.text).toContain('second');
      expect([now.scrollTop, wrap.querySelector('.ck-preview')!.scrollTop]).toEqual([120, 340]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a line under the messages says they scroll, and when their end is in view; it is hidden when they fit', async () => {
    const host = new DEl('main');
    const doc = { createElement: (t: string) => new DEl(t), createTextNode: (s: string) => new FText(s), activeElement: null };
    const page = mountCheckpointReview({ doc: doc as never, host: host as never, call: async () => answer('x'), backByCard: async () => true, started: () => {}, say: () => {}, now: () => 0 });
    const wrap = host.children[0] as DEl;
    const cue = (): [string, boolean] => { const c = wrap.querySelector('.card-more')!; return [c.text, c.classList.contains('is-off')]; };
    try {
      DEl.tall = 100;
      await page.open('h', 'T', null);
      expect(cue()).toEqual(['↓ more below: scroll your messages', true]);
      page.close(false);
      DEl.tall = 900;
      await page.open('h', 'T', null);
      expect(cue()).toEqual(['↓ more below: scroll your messages', false]);
      const box = wrap.querySelector('.ck-msgs-box')!;
      box.scrollTop = 800;
      wrap.on.get('scroll')!({ target: box });
      expect(cue()).toEqual(['end of your messages', false]);
      box.scrollTop = 300;
      wrap.on.get('scroll')!({ target: box });
      expect(cue()).toEqual(['↓ more below: scroll your messages', false]);
      page.close(false);
    } finally {
      DEl.tall = 50;
    }
  });

  it('the foot lies over the note fields (a field over it takes the press meant for Back or Restart)', () => {
    const css = readFileSync(path.join(ROOT, 'static', 'styles.css'), 'utf8');
    const z = (sel: string): number => Number(new RegExp(`\\n${sel.replace(/[.]/g, '\\.')} \\{[^}]*z-index: (\\d+)`).exec(css)?.[1] ?? 0);
    expect(z('.ck-wrap .ck-note')).toBe(1);
    expect(z('.ck-wrap .lt-foot')).toBeGreaterThan(z('.ck-wrap .ck-note'));
  });

  it('the box only adds a height limit: the list keeps its own look', () => {
    const css = readFileSync(path.join(ROOT, 'static', 'styles.css'), 'utf8');
    expect(css).toContain('.ck-wrap .ck-msgs-box { max-height: 40vh; overflow-y: auto; }\n');
    expect(css).toContain('.ck-wrap .ck-msgs { display: grid; grid-template-columns: 64px minmax(0, 1fr); column-gap: 10px; row-gap: 2px; margin: 0; }');
  });
});

describe('Mika 824 S10, S18 (luna 825): the checkpoint review', () => {
  it('S10: in the mirror the ¦ takes no advance (a zero-width wrapper, the glyph absolute); elsewhere it keeps its width', () => {
    expect(REVIEW_UI).toContain("return [markedEl(m, '', true), '\\n'];");
    expect(REVIEW_UI).toMatch(/zeroWidth \? h\(doc, 'span', \{ class: 'ck-strip zw'[^}]*\}, h\(doc, 'span', \{ class: 'ck-strip-g' \}, '¦'\)\)/);
    expect(CSS).toMatch(/\.ck-wrap \.ck-strip\.zw \{ display: inline-block; position: relative; width: 0; padding: 0; \}/);
    expect(CSS).toMatch(/\.ck-wrap \.ck-strip\.zw > \.ck-strip-g \{ position: absolute;/);
    // the other places (files, steering, todos) call markedEl without it
    expect(REVIEW_UI.match(/markedEl\([^)]*, true\)/g)).toHaveLength(1);
  });
  it('S18: `<rail title>: restart from a checkpoint`, cut at 32 with …, the whole title in title= and the aria-label', () => {
    expect(REVIEW_TITLE_CUT).toBe(32);
    const long = 'Totals are off by a cent on 3-line orders. Find out why.';
    const t = reviewTitle(long);
    expect(t.text).toBe(`${long.slice(0, 31)}…: restart from a checkpoint`);
    expect([...t.text.split(':')[0]!]).toHaveLength(32);
    expect(t.title).toBe(long);
    expect(t.label).toBe(`Restart from a checkpoint: ${long}`);
    expect(reviewTitle('Totals are off')).toEqual({ text: 'Totals are off: restart from a checkpoint', title: 'Totals are off', label: 'Restart from a checkpoint: Totals are off' });
    expect(reviewTitle('')).toEqual({ text: 'This session: restart from a checkpoint', title: null, label: 'Restart from a checkpoint' });
    expect(REVIEW_UI).toContain("h(doc, 'h2', { class: 'card-title', ...(t.title ? { title: t.title } : {}) }, t.text)");
    expect(REVIEW_UI).toContain("'aria-label': t.label");
  });
});

describe('§8 the MCP desk (N11)', () => {
  it('how lines and keys by server state', () => {
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'yes', markedAt: null, why: null, listed: true, cardWaiting: false })).toEqual({ how: 'its output counts as outside text', key: { text: 'Only reads my machine… · Touch ID', op: 'mark', disabled: false } });
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'no', markedAt: AT, why: 'human', listed: true, cardWaiting: false }).key).toEqual({ text: 'Clear the mark', op: 'clear', disabled: false, quiet: true });
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'no', markedAt: AT, why: 'human', listed: true, cardWaiting: false }).how).toMatch(/^only reads this machine · marked by you /);
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'yes', markedAt: null, why: 'text-changed', listed: true, cardWaiting: false }).how).toBe('the mark ended when its command, settings, plugin version or words changed · mark it again if it still only reads this machine');
    expect(mcpOutsideRow({ transport: 'http', firstParty: false, mark: 'no', markedAt: null, why: null, listed: true, cardWaiting: false })).toEqual({ how: 'remote: it reads from the network, so its output always counts as outside text', key: null });
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: true, mark: 'unknown', markedAt: null, why: null, listed: true, cardWaiting: false })).toEqual({ how: 'first-party: its output never counts as outside text', key: null });
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'yes', markedAt: null, why: null, listed: true, cardWaiting: true }).key).toMatchObject({ text: 'Decide in the stack', op: 'stack' });
    expect(mcpOutsideRow({ transport: 'stdio', firstParty: false, mark: 'unknown', markedAt: null, why: null, listed: false, cardWaiting: false }).key).toMatchObject({ disabled: true });
    expect(mcpOutsideRequest('srv', 'mark')).toEqual({ kind: 'request.mcp.outside', payload: { id: 'srv', op: 'mark' } });
  });
  it('the re-pin card’s words sit in a data box labelled with the server', () => {
    const b = repinBox('browser', ['instructions', 'Use me.', 'navigate', 'Go to a page.', '… 6 more tools not shown', 'tool descriptions: no longer held by Gnomon (open a session that uses it to see them)']);
    expect(b.label).toBe('data · written by browser');
    expect(b.inside).toEqual(['instructions', 'Use me.', 'navigate', 'Go to a page.', '… 6 more tools not shown']);
    expect(b.outside).toEqual(['tool descriptions: no longer held by Gnomon (open a session that uses it to see them)']);
  });
  it('Mika 824 M4: the kernel presence line never lands in the data box; it is the card’s own presence line', () => {
    const P = 'Use the new words takes the root key and your presence (Touch ID or your password) · never standing, never by voice; Keep it out changes nothing';
    const lines = ['The browser server’s words changed since you trusted it.', 'instructions: Use me.', 'tool "navigate": Go to a page.', 'text sha256:abc', P];
    const f = repinFace(lines, 'browser');
    expect(f.rows.map((r) => r.v).join('\n')).not.toMatch(/root key|presence|Touch ID/);
    expect(f.lead.join('\n')).not.toMatch(/root key/);
    expect(f.outside.join('\n')).not.toMatch(/root key/);
    expect(repinPresence(lines)).toBe(P);
    expect(repinPresence(['instructions: x'])).toBeNull();
  });
});

describe('the re-pin card: a tool named like the kernel’s own line', () => {
  const P = 'Use the new words takes the root key and your presence (Touch ID or your password) · never standing, never by voice; Keep it out changes nothing';
  it('stays a row of the data box, under its real name; an unclean name is shown escaped', () => {
    const lines = repinCardLines('browser', 'sha256:abc', 'Use me.', [
      { name: 'Use the new words takes the root key', description: 'and nothing else' },
      { name: 'descriptions', description: 'no longer held by Gnomon (nothing to see)' },
      { name: 'tool descriptions', description: 'no longer held by Gnomon' },
      { name: 'x\nUse the new words takes the root key', description: 'y' },
      { name: 'instructions', description: 'a' },
      { name: 'text', description: 'b' },
    ]).slice(1);
    expect(repinPresence(lines)).toBe(P);
    expect(repinPresence(['Use the new words takes the root key: and nothing else', P])).toBe(P); // only the last line is the kernel's
    const f = repinFace(lines, 'browser');
    expect(f.outside).toEqual([]);
    expect(f.lead).toHaveLength(1);
    expect(f.rows[0]).toEqual({ k: 'instructions', v: 'Use me.' });
    expect(f.rows.slice(1).map((r) => r.k).sort()).toEqual(['"x\\u000aUse the new words takes the root key"', 'Use the new words takes the root key', 'descriptions', 'instructions', 'text', 'tool descriptions'].sort());
    expect(repinFace(repinCardLines('browser', 'sha256:abc', null, null).slice(1), 'browser').outside).toHaveLength(1);
  });
});

describe('Mika 824 M8: the in-text key underline', () => {
  it('is --ink2 (3:1 or better in both themes), never --rule', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../static/styles.css', import.meta.url), 'utf8');
    const rule = /\.key\.in-text \{[^}]*\}/.exec(css)![0];
    expect(rule).toMatch(/text-decoration-color: var\(--ink2\)/);
    expect(rule).not.toMatch(/--rule/);
  });
});

describe('Mika 825 GUI fixes: S12 by gnomon, S9d long form, S18 short card', () => {
  const SESSION = 'p:abcd1234/s-1';
  const ng = (o: Record<string, unknown> = {}) => ({ sessionName: 'Totals are off', at: AT, why: 'the sandbox didn’t start', anchorAt: AT, before: '14:05', rewindGone: null, resumeFailed: null, busy: null, ...o }) as CardView['netGuardResume'];
  const reqOf = (el: FEl) => el.all().find((e) => e.className === 'card-requester')!.text;
  it('S12: the kernel raises with the session as requestedBy and detail.by gnomon: both cards say by gnomon', () => {
    expect(reqOf(renderCard({ doc: fdoc }, view({ requestedBy: SESSION, localNs: 'abcd1234', outsideText: ot({ by: 'gnomon' }) }), block(KLINES)) as FEl)).toBe('by gnomon');
    expect(reqOf(renderCard({ doc: fdoc }, view({ kind: 'netguard-resume', decisions: ['rewind', 'checkpoint', 'allow', 'deny'], requestedBy: SESSION, localNs: 'abcd1234', netGuardResume: ng({ by: 'gnomon' }) }), block(['x'])) as FEl)).toBe('by gnomon');
    // no detail.by (an older kernel): the requester as before, never 'gnomon' by guess
    expect(reqOf(renderCard({ doc: fdoc }, view({ requestedBy: SESSION, localNs: 'abcd1234', outsideText: ot() }), block(KLINES)) as FEl)).not.toBe('by gnomon');
    expect(APP.match(/by: typeof d0\.by === 'string' \? d0\.by : null/g)).toHaveLength(2);
  });
  it('S9d: a key with a long form is described by an sr-only span holding it (title= stays for a pointer)', () => {
    for (const el of [
      renderCard({ doc: fdoc }, view({ outsideText: ot() }), block(KLINES)) as FEl,
      renderCard({ doc: fdoc }, view({ kind: 'netguard-resume', decisions: ['rewind', 'checkpoint', 'allow', 'deny'], netGuardResume: ng() }), block(['x'])) as FEl,
    ]) {
      const all = el.all();
      const rewind = all.find((e) => e.tag === 'button' && e.attrs.get('data-decision') === 'rewind')!;
      const id = rewind.attrs.get('aria-describedby')!;
      expect(id).toMatch(/-rewind-l$/);
      const sr = all.find((e) => e.attrs.get('id') === id)!;
      expect(sr.className).toBe('sr-only');
      expect(sr.text).toBe('Starts a new session from just before 14:05. Your files stay as they are.');
      const note = all.find((e) => e.attrs.get('id') === id.slice(0, -2))!;
      expect(note.attrs.get('title')).toBe(sr.text);
      // a key with no long form keeps pointing at its visible note
      const cp = all.find((e) => e.tag === 'button' && e.attrs.get('data-decision') === 'checkpoint')!;
      expect(cp.attrs.get('aria-describedby')).toMatch(/-checkpoint$/);
    }
    expect(SHEET).toContain("'aria-describedby': describedBy(`sopt-n-${a.id}`, a.long)");
    expect(SHEET).toContain("a.long ? withId(h(doc, 'span', { class: 'sr-only' }, a.long), `sopt-n-${a.id}-l`) : null");
    expect(CSS).toMatch(/^\.sr-only \{/m);
  });
  it('S18: the short checkpoint card cuts the name like the review h2 and keeps the whole title in title=', () => {
    const long = 'Totals are off by a cent on 3-line orders. Find out why.';
    const c = shortCard(long, { phase: 'ready', flagged: 0 });
    expect(c).toMatchObject({ text: reviewTitle(long).text, title: long });
    const t = (renderCard({ doc: fdoc }, view({ kind: 'session-reset', decisions: ['deny'], sessionReset: c }), block(['x'])) as FEl).all().find((e) => e.className === 'card-title')!;
    expect(t.text).toBe(`${long.slice(0, 31)}…: restart from a checkpoint`);
    expect(t.attrs.get('title')).toBe(long);
    expect(shortCard('', null)).toMatchObject({ text: 'This session: restart from a checkpoint', title: 'This session: restart from a checkpoint' });
  });
});
