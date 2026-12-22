/**
 * #gui-session-flags, 8.2.4 GUI chunk A2 (Luna's brief §1; founder T1): the `outside text` chip, the session sheet row,
 * the one transcript note, and the card's taint k-line with its Always cost. Times are LOCAL: run under UTC and
 * America/Los_Angeles.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localHm } from '../src/core/clock.js';
import { cardContentHash, editScopesOf, renderCard, taintNodeOf, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { readout, type SheetSession } from '../src/core/session-options.js';
import { sessionTaintOf, statusTaintOf, TAINT_CAUSE_WORDS, TAINT_CAUSES, taintChip, taintNote, taintSentence, taintSheetRow } from '../src/core/session-flags.js';
import { chatItems, type Row } from '../src/core/store.js';
import { wrappedBlock } from '../../gnomon/src/kernel/manifest/install.js';
import { taintCardLine, taintNode, withTaintLine, type TaintCardChange } from '../../gnomon/src/kernel/supervisor/taint.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const KERNEL = 'p:0123abcd/kernel';
const AT = '2026-11-30T14:06:00.000Z';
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

describe('G-GTN-01: the outside text chip, sheet row and note (Luna §1a, 1c, 1d)', () => {
  it('every cause has a sentence and a sheet noun; the time is local', () => {
    for (const c of TAINT_CAUSES) expect(TAINT_CAUSE_WORDS[c].noun.length).toBeGreaterThan(0);
    expect(taintSentence({ cause: 'web-fetch', at: AT })).toBe(`This session read a web page at ${HM}`);
    expect(taintSentence({ cause: 'loop-origin', at: AT })).toBe('A loop started this session');
    expect(taintSentence({ cause: 'something-new', at: null })).toBe('This session read outside text');
  });
  it('the chip: face `outside text`, title = cause, consequence, stays (by lane)', () => {
    expect(taintChip(null, 'auto-work')).toBeNull();
    expect(taintChip({ cause: 'web-search', at: AT }, 'auto-work')).toEqual({ text: 'outside text', title: `This session read web search results at ${HM}. Always takes Touch ID or your password, and contained checks and reads outside this folder ask first. It stays for the rest of this session.` });
    // luna 825 S6: by the run mode now (S6a manual, S6b ask / auto-edits); local causes keep S6d whatever the mode
    expect(taintChip({ cause: 'web-search', at: AT }, 'auto-edits')!.title).toContain('. Always takes Touch ID or your password, and reads outside this folder ask first. It stays');
    expect(taintChip({ cause: 'web-search', at: AT }, 'manual')!.title).toContain('. Always takes Touch ID or your password. It stays');
    expect(taintChip({ cause: 'skill-template', at: AT }, 'manual')!.title).toContain('Always rules for tools that can’t be undone are paused for the model; your / runs are not affected.');
  });
  it('the sheet row follows run mode: `<noun> · <hh:mm>`, the sentence in title', () => {
    expect(taintSheetRow({ cause: 'web-fetch', at: AT })).toEqual({ label: 'outside text', value: `web page · ${HM}`, title: `This session read a web page at ${HM}.` });
    expect(taintSheetRow({ cause: 'loop-origin', at: AT })!.value).toBe('loop start');
    expect(taintSheetRow({ cause: 'inherited', at: AT })!.value).toBe('earlier session');
    const s = { hsid: H, title: 't', fullTitle: 't', project: 'p', hue: 0, state: 'running', live: true, backend: 'claude', hidden: false, orphanMaybeRunning: false, stopping: false, cwd: '/w', worktree: null, branch: null, model: null, endpoint: null, tier: null, runMode: 'ask', openedAt: null, lastAt: null, turns: null, usage: null, boardTitle: null, tools: false } satisfies SheetSession;
    const how = readout({ ...s, taint: { cause: 'web-fetch', at: AT } }, Date.parse(AT)).find((g) => g.some((l) => l.label === 'run mode'))!;
    expect(how.map((l) => l.label).slice(-2)).toEqual(['run mode', 'outside text']);
    expect(readout(s, Date.parse(AT)).flat().some((l) => l.label === 'outside text')).toBe(false);
  });
  it('status first, else the first kernel session.tainted row', () => {
    const st = { sessions: [{ hsid: H, tainted: { cause: 'web-fetch', at: AT } }] };
    expect(statusTaintOf(st, H)).toEqual({ cause: 'web-fetch', at: AT });
    // Mika S6: the human status carries it on status.runModes.sessions[] (sessions there is {n, list}, not an array)
    expect(statusTaintOf({ sessions: { n: 1, list: [] }, runModes: { sessions: [{ hsid: H, tainted: { cause: 'web-search', at: AT } }] } }, H)).toEqual({ cause: 'web-search', at: AT });
    expect(sessionTaintOf({ runModes: { sessions: [{ hsid: H, tainted: { cause: 'web-search', at: AT } }] } }, H, [])).toEqual({ cause: 'web-search', at: AT });
    const rows: Row[] = [{ seq: 1, kind: 'session.tainted', session: H, principal: KERNEL, at: AT, payload: { hsid: H, cause: 'peer-handoff' } }];
    expect(sessionTaintOf({}, H, rows)).toEqual({ cause: 'peer-handoff', at: AT });
    expect(sessionTaintOf({}, H, [{ ...rows[0]!, principal: 'p:0123abcd/somebody' }])).toBeNull();
  });
  it('ONE transcript note, at the first taint, for both lanes; later causes add none', () => {
    const rows: Row[] = [
      { seq: 1, kind: 'session.tainted', session: H, principal: KERNEL, at: AT, payload: { hsid: H, cause: 'web-fetch' } },
      { seq: 2, kind: 'session.tainted', session: H, principal: KERNEL, at: AT, payload: { hsid: H, cause: 'web-search' } },
      { seq: 3, kind: 'tool.result.sent', session: H, principal: KERNEL, at: AT, payload: { hsid: H, policy: 'send' } },
    ];
    const notes = chatItems(rows, { mode: 'auto-work' }).items.filter((i) => i.role === 'system');
    expect(notes.map((i) => i.text)).toEqual([taintNote({ cause: 'web-fetch', at: AT }, 'auto-work')]);
    expect(notes[0]!.text).toBe(`This session read a web page at ${HM}. From now on in this session, Always takes Touch ID or your password, and contained checks and reads outside this folder ask first.`);
    // no mode known: manual (the fail-safe reading)
    expect(chatItems(rows).items.find((i) => i.role === 'system')!.text).toBe(`This session read a web page at ${HM}. From now on in this session, Always takes Touch ID or your password.`);
  });
  it('luna 825 S6: the note is a record: the mode when the outside text came in, read from the mode rows around it', () => {
    const t: Row = { seq: 5, kind: 'session.tainted', session: H, principal: KERNEL, at: AT, payload: { hsid: H, cause: 'web-fetch' } };
    const set = (seq: number, from: string, to: string): Row => ({ seq, kind: 'approval.mode.set', session: H, principal: KERNEL, at: AT, payload: { scope: { hsid: H }, from, to, by: 'p:0123abcd/me', presence: 'fresh' } });
    const note = (rows: Row[]) => chatItems(rows, { mode: 'manual' }).items.find((i) => i.text.startsWith('This session read'))!.text;
    // switched to ask before it: ask's words, though the mode now is manual
    expect(note([set(1, 'manual', 'ask'), t])).toContain('your password, and reads outside this folder ask first.');
    // switched later (auto-work → auto-edits after it): the mode it came in under was auto-work
    expect(note([t, set(9, 'auto-work', 'auto-edits')])).toContain('and contained checks and reads outside this folder ask first.');
  });
  it('the page draws the `outside text ▾` key after run mode ▾ (8.2.4 C8: the chip became a key, Luna 824 §4a), plain, kernel-owned', () => {
    const html = readFileSync(path.join(ROOT, 'static/index.html'), 'utf8');
    expect(html).toMatch(/id="mode-menu"[^>]*><\/span><\/span><button id="taint-chip" class="key quiet outside-key kernel-owned" type="button" hidden aria-haspopup="dialog" aria-expanded="false" aria-label="outside text" aria-describedby="taint-chip-sr"><span class="ok-face">outside text ▾<\/span><\/button><span id="taint-chip-sr" class="sr-only"><\/span>/);
  });
});

describe('G-GTN-02: the kernel taint line on a card and the Always cost (Luna §1b)', () => {
  const line = `This session read a web page at ${HM}, so Always takes Touch ID or your password.`;
  // kernel taint.ts: the four things taint can change, a name that reads like the sentence's own words, and a very long one
  const src = { cause: 'inherited-file', at: AT, count: 1 };
  const long = `docs/${'very-long-name-'.repeat(60)}.md`;
  const CASES: Array<[string, TaintCardChange[], Record<string, unknown>, string | null]> = [
    ['read', ['read'], { cause: 'web-fetch', at: AT }, null],
    ['check', ['check'], { cause: 'web-fetch', at: AT }, null],
    ['tool', ['tool', 'always'], { cause: 'web-fetch', at: AT }, null],
    ['edit', ['edit', 'always'], { cause: 'web-fetch', at: AT }, 'docs/notes, so on.md'],
    ['a name with the sentence’s own words', ['read', 'always'], { ...src, path: 'notes, so this read asks first.md' }, null],
    ['a name that claims the Always words', ['read'], { ...src, path: 'Always takes Touch ID or your password.md' }, null],
    ['a very long name', ['always'], { ...src, path: long }, null],
    ['a file in the starting context', ['always'], { ...src, path: 'a.md', via: 'context' }, null],
    ['nothing changed', [], { cause: 'web-fetch', at: AT }, null],
  ];
  it.each(CASES)('%s: the line is on the face, and the Always key names Touch ID only when the kernel says so', (_n, changes, source, editFile) => {
    const text = taintCardLine(source as never, changes, { editFile })!;
    const block = withTaintLine(wrappedBlock(['The session asks to run Read', 'repo: /r', 'path: /r/a']).block, taintNode(text, changes));
    const v = { cardId: 'card:01J', kind: 'permission', requestedBy: 'p:x/s-1', hsid: null, repo: null, state: 'pending', contentHash: `sha256:${'a'.repeat(64)}`, flags: [], decisions: ['allow', 'deny', 'always'], decidable: true };
    const el = renderCard({ doc: fdoc }, v as never, block) as unknown as FEl;
    expect(el.all().filter((e) => e.className.includes('taint-line')).map((e) => e.text)).toEqual([text]);
    expect(el.all().find((e) => e.attrs.get('data-decision') === 'always')!.text).toBe(changes.includes('always') ? 'Always · Touch ID' : 'always');
    expect(el.all().find((e) => e.className === 'card-details')!.text).not.toContain(text);
  });
  it('the words alone are never read as the line', () => {
    expect(taintNodeOf({ children: [{ type: 'Text', text: line }] })).toBeNull();
    expect(taintNodeOf({ children: [{ type: 'Box', children: [{ type: 'Text', text: line, taint: 'always' }] }] })).toBeNull();
  });
  it('shows as a k-line under the title and each Always choice names Touch ID', () => {
    const detail = { tool: 'Write', toolUseId: 't', requestId: 'r', inputHash: 'sha256:' + 'c'.repeat(64), repo: '/r', editScopes: ['file', 'repo-edits'], editPath: '/r/a.ts' };
    const base = { kind: 'permission', requestedBy: 'p:x/s-1', hsid: H };
    const block = { schemaVersion: 'display-block:v1', type: 'Box', children: [{ type: 'Text', text: 'Write /r/a.ts' }, { type: 'Text', text: line, taint: 'always' }, { type: 'edit-scope', detail }] };
    const card = { ...base, block, contentHash: cardContentHash(base, detail) };
    const v = { cardId: 'card:01J', kind: 'permission', requestedBy: base.requestedBy, hsid: null, repo: null, state: 'pending', contentHash: card.contentHash, flags: [], decisions: ['allow', 'deny', 'always'], decidable: true, editScopes: editScopesOf(card) };
    const el = renderCard({ doc: fdoc }, v, block) as unknown as FEl;
    const k = el.all().find((e) => e.className.includes('taint-line'))!;
    expect(k.className).toBe('k-line kernel-owned taint-line');
    expect(k.text).toBe(line);
    const keys = el.all().filter((e) => e.attrs.get('data-decision') === 'always');
    expect(keys.map((e) => e.text)).toEqual(['this exact edit · Touch ID', 'edits to this file · Touch ID', 'edits in this repo · Touch ID']);
    expect(keys[2]!.attrs.get('aria-label')).toBe('Always: edits in this repo · Touch ID');
    // not twice: the body under details no longer carries it
    const details = el.all().find((e) => e.className === 'card-details')!;
    expect(details.text).not.toContain(line);
  });
});
