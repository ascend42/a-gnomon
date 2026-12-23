/**
 * #gui-outside-ledger (8.2.4 taint arc C8; Luna luna-824-taint-wording.md §0, §2–§5, §7b). Pure words and models.
 * Times are local: the expectations use localHm, so the file runs the same under UTC and America/Los_Angeles.
 */
import { describe, expect, it } from 'vitest';
import { localHm } from '../src/core/clock.js';
import {
  causeNoun, causePhrase, causeSentence, choiceLine, choiceRowOf, continuedNote, headLink, intakeRowOf, intakeSource, intakeSummary, ledgerGroup, linkNotes, linkSheetLine,
  outsideCardKeys, outsideKeyTitle, outsideOf, outsideRaised, outsideVerbs, parseOutsideFull, parseOutsideSmall, pathsCut, railMark, resetLinksOf, rewindRefusedLines, steersWords, type OutsideSmall,
} from '../src/core/outside.js';
import { TAINT_CAUSE_WORDS, TAINT_CAUSES, taintSentence, statusTaintOf } from '../src/core/session-flags.js';

const AT = '2026-12-01T14:06:00.000Z';
const AT2 = '2026-12-01T14:21:00.000Z';
const HM = localHm(AT);
const HM2 = localHm(AT2);
const KP = 'p:abcd1234/kernel';

const small = (o: Record<string, unknown> = {}): OutsideSmall =>
  parseOutsideSmall({ since: AT, intakes: 1, first: [{ at: AT, cause: 'web-fetch', host: 'docs.stripe.com', via: 'main' }], cards: 0, written: 0, steers: 0, choice: 'continue', rewind: 'available', ...o })!;

describe('§0 the shared words (A7)', () => {
  it('phrases by cause and source', () => {
    expect(causePhrase('web-fetch', { host: 'docs.stripe.com' })).toBe('a web page from docs.stripe.com');
    expect(causePhrase('web-fetch', { host: 'unknown.invalid' })).toBe('a web page');
    expect(causePhrase('web-search', { query: 'secret query' })).toBe('web search results');
    expect(causePhrase('bash-network', { class: 'gh-read' })).toBe('text from GitHub through gh');
    expect(causePhrase('bash-network', { class: 'http-client', host: 'x.io' })).toBe('a download from x.io');
    expect(causePhrase('bash-network', { class: 'http-client' })).toBe('a download');
    expect(causePhrase('bash-network', { class: 'git-remote', host: 'github.com' })).toBe('a repo fetched from github.com');
    expect(causePhrase('bash-network', { class: 'pkg-registry', host: 'registry.npmjs.org' })).toBe('package details from registry.npmjs.org');
    expect(causePhrase('mcp-outside', { server: 'browser' })).toBe('output from the browser MCP server');
    expect(causePhrase('mcp-outside', {})).toBe('output from an MCP server');
    expect(causePhrase('plugin-skill', { plugin: 'acme', skill: 'scrape' })).toBe('the scrape skill from the acme plugin');
    expect(causePhrase('peer-handoff')).toBeNull();
  });
  it('sheet nouns', () => {
    expect(causeNoun('bash-network', { class: 'gh-read' })).toBe('gh read');
    expect(causeNoun('bash-network', { class: 'git-remote' })).toBe('git fetch');
    expect(causeNoun('bash-network', { class: 'pkg-registry' })).toBe('registry');
    expect(causeNoun('mcp-outside')).toBe('MCP tool');
    expect(causeNoun('plugin-skill')).toBe('plugin skill');
    expect(causeNoun('inherited')).toBe('earlier session');
  });
  it('sentences: main, subagent, kept forms, unknown', () => {
    expect(causeSentence({ cause: 'web-fetch', at: AT, src: { host: 'docs.stripe.com' } })).toBe(`This session read a web page from docs.stripe.com at ${HM}`);
    expect(causeSentence({ cause: 'web-fetch', at: AT, src: { host: 'docs.stripe.com' }, via: 'subagent', subagentType: 'Explore' })).toBe(`This session’s Explore subagent read a web page from docs.stripe.com at ${HM}`);
    expect(causeSentence({ cause: 'loop-origin', at: AT })).toBe('A loop started this session');
    expect(causeSentence({ cause: 'inherited', at: AT })).toBe('This session continues one that read outside text');
    expect(causeSentence({ cause: 'peer-handoff', at: AT, src: { from: 'arky' } })).toBe(`This session took a message from arky at ${HM}`);
    expect(causeSentence({ cause: 'brand-new', at: null })).toBe('This session read outside text');
  });
  it('the GUI table no longer says the placeholder for the three new causes', () => {
    for (const c of ['bash-network', 'mcp-outside', 'plugin-skill'] as const) expect(TAINT_CAUSE_WORDS[c].sentence).not.toBe('This session read outside text{t}');
    for (const c of TAINT_CAUSES) expect(TAINT_CAUSE_WORDS[c].noun.length).toBeGreaterThan(0);
    expect(TAINT_CAUSE_WORDS['mcp-outside']).toEqual({ sentence: 'This session read output from an MCP server{t}', noun: 'MCP tool' });
  });
  it('status taint carries the first intake’s source', () => {
    const status = { runModes: { sessions: [{ hsid: 'h1', tainted: { cause: 'web-fetch', at: AT }, outside: { since: AT, intakes: 1, first: [{ at: AT, cause: 'web-fetch', host: 'docs.stripe.com', via: 'main' }], cards: 0, written: 0, steers: 0, choice: null, rewind: 'unavailable' } }] } };
    expect(taintSentence(statusTaintOf(status, 'h1')!)).toBe(`This session read a web page from docs.stripe.com at ${HM}`);
  });
});

describe('§4a the key and §4b the ledger', () => {
  it('reads the small ledger from status, closed values only', () => {
    const s = { runModes: { sessions: [{ hsid: 'h1', outside: { since: AT, intakes: 4, first: [], cards: 2, written: 1, steers: 0, choice: 'pending', rewind: 'unavailable', rewindWhy: 'off', held: 2 } }] } };
    const o = outsideOf(s, 'h1')!;
    expect(o).toMatchObject({ intakes: 4, choice: 'pending', rewind: 'unavailable', rewindWhy: 'off', held: 2 });
    expect(outsideOf(s, 'h2')).toBeNull();
    expect(parseOutsideSmall({ choice: 'weird', rewind: 'x', rewindWhy: 'off' })).toMatchObject({ choice: null, rewind: 'unavailable', rewindWhy: 'off' });
  });
  it('the key title', () => {
    // luna 825 S6: the consequence follows the run mode now (contracts taintConsequence)
    expect(outsideKeyTitle(small().first[0]!, 'auto-work')).toBe(`This session read a web page from docs.stripe.com at ${HM}. Always takes Touch ID or your password, and contained checks and reads outside this folder ask first. It stays for the rest of this session.`);
    expect(outsideKeyTitle(small().first[0]!, 'ask')).toBe(`This session read a web page from docs.stripe.com at ${HM}. Always takes Touch ID or your password, and reads outside this folder ask first. It stays for the rest of this session.`);
    expect(outsideKeyTitle(small().first[0]!, 'manual')).toBe(`This session read a web page from docs.stripe.com at ${HM}. Always takes Touch ID or your password. It stays for the rest of this session.`);
  });
  it('intake sources by kind (the search query only here, cut at 40)', () => {
    expect(intakeSource({ cause: 'web-search', at: AT, src: { kind: 'search', query: 'stripe idempotency keys and a very long tail of words' } })).toEqual({ shown: 'stripe idempotency keys and a very long…', title: 'stripe idempotency keys and a very long tail of words' });
    expect(intakeSource({ cause: 'mcp-outside', at: AT, src: { kind: 'mcp', server: 'browser', tool: 'navigate' } }).shown).toBe('browser · navigate');
    expect(intakeSource({ cause: 'bash-network', at: AT, src: { kind: 'bash', class: 'gh-read' } })).toEqual({ shown: '', title: 'gh read' }); // Mika 824 S15: never 'gh read gh'
    expect(intakeSource({ cause: 'plugin-skill', at: AT, src: { kind: 'skill', plugin: 'acme', skill: 'scrape' } }).shown).toBe('acme:scrape');
  });
  it('the group: rows, more, Always, cards, written, steers, choice', () => {
    const full = parseOutsideFull({
      intakes: [
        { at: AT, cause: 'web-fetch', via: 'main', src: { kind: 'web', host: 'docs.stripe.com', urlHash: 'x' } },
        { at: AT2, cause: 'web-search', via: 'subagent', subagentType: 'Explore', src: { kind: 'search', query: 'stripe idempotency keys', queryHash: 'y' } },
        { at: AT2, cause: 'mcp-outside', via: 'main', src: { kind: 'mcp', server: 'browser', tool: 'navigate' } },
        { at: AT2, cause: 'web-fetch', via: 'main', src: { kind: 'web', host: 'a.io', urlHash: 'z' } },
      ],
      count: 9,
      cards: { total: 4, byKind: { read: 2, check: 1, always: 1 } },
      written: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }, { path: 'src/c.ts' }, { path: 'src/d.ts' }, { path: 'src/e.ts' }],
      steers: [{ kind: 'file', ref: 'CLAUDE.md' }, { kind: 'paradigm', ref: 'L-2026-12-01-x' }],
      anchor: { at: AT },
    })!;
    const o = small({ intakes: 9, cards: 4, written: 5, steers: 2 });
    const g = ledgerGroup(o, { full, showAll: false, loading: false, local: false, runMode: 'auto-work', choiceSeen: { choice: 'continue', via: 'prompt', at: AT2 }, noChoice: false });
    expect(g[0]).toMatchObject({ kind: 'intake', time: HM, noun: 'web page', source: 'docs.stripe.com', via: '' });
    expect(g.find((l) => l.kind === 'more')).toMatchObject({ more: 8, open: false });
    const lines = Object.fromEntries(g.filter((l) => l.kind === 'line').map((l) => [(l as { label: string }).label, (l as { value: string }).value]));
    expect(lines).toEqual({ asks: 'checks in auto-work · reads outside this folder', Always: 'Touch ID or your password', cards: '4 changed · 2 reads, 1 check, 1 Always', written: 'src/a.ts, src/b.ts, src/c.ts and 2 more', steers: 'CLAUDE.md · 1 lore entry', choice: `continued ${HM2} · by you` });
    const all = ledgerGroup(o, { full, showAll: true, loading: false, local: false, runMode: 'manual', choiceSeen: null, noChoice: false });
    expect(all.filter((l) => l.kind === 'intake')).toHaveLength(4);
    expect(all.find((l) => l.kind === 'intake' && l.index === 1)).toMatchObject({ via: ' · Explore subagent' });
    expect(all.some((l) => l.kind === 'line' && l.label === 'asks')).toBe(false);
  });
  it('lines with nothing to say are left out; the local lane’s Always', () => {
    const g = ledgerGroup(small({ choice: null }), { full: null, showAll: false, loading: false, local: true, runMode: null, choiceSeen: null, noChoice: true });
    expect(g.map((l) => (l.kind === 'line' ? l.label : l.kind))).toEqual(['intake', 'Always']);
    expect(g[1]).toMatchObject({ value: 'tools that can’t be undone are paused for the model' });
  });
  it('the choice line by state', () => {
    expect(choiceLine(small({ choice: 'pending' }), { choiceSeen: null, noChoice: false })).toBe('waiting for your choice · Claude’s tool requests wait');
    expect(choiceLine(small(), { choiceSeen: { choice: 'continue', via: 'card', at: AT, tool: 'WebFetch' }, noChoice: false })).toBe(`continued ${HM} · when you allowed the WebFetch card`);
    expect(choiceLine(small(), { choiceSeen: { choice: 'continue', via: 'prompt', at: AT, voice: true }, noChoice: false })).toBe(`continued ${HM} · by voice`);
    expect(choiceLine(small(), { choiceSeen: null, noChoice: true })).toBeNull();
    expect(choiceRowOf({ kind: 'taint.choice', payload: { choice: 'continue', via: 'card' }, at: AT, principal: KP })).toMatchObject({ choice: 'continue', via: 'card' });
    expect(choiceRowOf({ kind: 'taint.choice', payload: { choice: 'continue' }, principal: 'p:abcd1234/someone' })).toBeNull();
  });
  it('paths and steers words', () => {
    expect(pathsCut(['a', 'b'])).toBe('a and b');
    expect(steersWords([{ kind: 'file', ref: 'x/.purpose' }, { kind: 'file', ref: 'y/.purpose' }, { kind: 'paradigm', ref: 'TD-1' }, { kind: 'file', ref: 'MEMORY.md' }])).toBe('.purpose (2) · MEMORY.md · 1 decision');
  });
});

describe('§4d the verbs', () => {
  it('live, rewind available', () => {
    expect(outsideVerbs(small(), { live: true, restarted: false, stepFound: true, before: '14:05', atStart: false }).map((v) => [v.name, v.note])).toEqual([
      ['Show what came in', `opens the ${HM} step`],
      ['Rewind to before it came in', 'back to 14:05 · files stay as they are'],
      ['Restart from a checkpoint', 'you read and edit Claude’s notes first'],
    ]);
  });
  it('rewind unavailable stays, disabled, with why; the step gone; ended still offers resets; restarted does not', () => {
    const v = outsideVerbs(small({ rewind: 'unavailable', rewindWhy: 'no-anchor' }), { live: false, restarted: false, stepFound: false, before: '', atStart: false });
    expect(v[0]).toMatchObject({ note: 'that step isn’t on this page any more', disabled: true });
    expect(v[1]).toMatchObject({ disabled: true, note: 'isn’t available here: Gnomon didn’t record where the outside text began' });
    expect(v[2]!.id).toBe('outside-checkpoint');
    expect(outsideVerbs(small(), { live: false, restarted: true, stepFound: true, before: '', atStart: false }).map((x) => x.id)).toEqual(['outside-show']);
  });
});

describe('§2 the outside-text card', () => {
  it('keys: Continue primary, the two reset keys with notes', () => {
    const { keys, rewindGone } = outsideCardKeys(['continue', 'rewind', 'checkpoint'], { at: AT, before: '14:05', atStart: false, rewindWhy: null, since: AT });
    expect(keys.map((k) => [k.text, k.pri, k.note])).toEqual([
      ['Continue', true, null],
      ['Rewind to before it came in', false, 'back to 14:05 · files stay as they are'],
      ['Restart from a checkpoint', false, 'Claude writes notes on the work · you read and edit them first'],
    ]);
    expect(keys.map((k) => k.name)).toEqual(['Continue with the outside text', `Rewind to before ${HM}`, 'Restart from a checkpoint']);
    expect(rewindGone).toBeNull();
  });
  it('variants: to the start; unavailable; refused; raised line', () => {
    expect(outsideCardKeys(['continue', 'rewind', 'checkpoint'], { at: AT, before: '', atStart: true, rewindWhy: null, since: AT }).keys[1]).toMatchObject({ text: 'Rewind to the start', note: 'back to the start · files stay', long: 'Starts a new session with your first message in the composer. Your files stay as they are.' });
    // Mika 824 S9 (luna 825, Mika's ruling): no time known reads 'back to before it · files stay'
    expect(outsideCardKeys(['continue', 'rewind', 'checkpoint'], { at: AT, before: '', atStart: false, rewindWhy: null, since: AT }).keys[1]).toMatchObject({ note: 'back to before it · files stay', long: 'Starts a new session from just before the outside text came in. Your files stay as they are.' });
    expect(outsideCardKeys(['continue', 'rewind', 'checkpoint'], { at: AT, before: '14:05', atStart: false, rewindWhy: null, since: AT }).keys[1]).toMatchObject({ note: 'back to 14:05 · files stay as they are', long: 'Starts a new session from just before 14:05. Your files stay as they are.' });
    expect(outsideCardKeys(['continue', 'checkpoint'], { at: AT, before: '', atStart: false, rewindWhy: 'off', since: AT }).rewindGone).toBe('Rewind isn’t available here: this Claude Code can’t start a conversation partway.');
    expect(outsideCardKeys(['continue', 'checkpoint'], { at: AT, before: '', atStart: false, rewindWhy: 'transcript-changed', since: AT }).rewindGone).toBe(`Rewind isn’t available here: the saved conversation changed after ${HM}.`);
    expect(rewindRefusedLines(AT)[0]).toBe(`Rewind didn’t run: the saved conversation changed after ${HM}, so Gnomon can’t tell what a rewind would bring back.`);
    expect(outsideRaised(AT, 2)).toBe(`raised ${HM} · 2 requests waiting`);
    expect(outsideRaised(AT, 0)).toBe(`raised ${HM}`);
  });
});

describe('§3 held, §5 ◌, §7b links', () => {
  it('rail mark and held title', () => {
    expect(railMark(small())).toEqual({ mark: '◌', title: `outside text since ${HM}`, name: `, outside text since ${HM}`, held: false });
    expect(railMark(small({ choice: 'pending', held: 1 }))!.title).toBe(`outside text since ${HM} · waiting for your choice: continue, rewind or restart`);
    expect(railMark(null)).toBeNull();
    expect(continuedNote(AT, true)).toBe(`You continued by voice at ${HM}. The stricter rules stay for the rest of this session.`);
  });
  it('the collapsed summary names intakes with ◌ and plural nouns', () => {
    expect(intakeSummary([{ cause: 'web-fetch' }, { cause: 'web-fetch' }, { cause: 'mcp-outside' }, { cause: 'bash-network', src: { class: 'http-client' } }])).toBe('◌ 2 web pages · ◌ 1 MCP tool · ◌ 1 download');
    expect(intakeRowOf({ kind: 'session.intake', payload: { cause: 'web-fetch', toolUseId: 'tu1', via: 'main', src: { kind: 'web', host: 'a.io' } }, at: AT, principal: KP })).toMatchObject({ toolUseId: 'tu1', at: AT });
    expect(intakeRowOf({ kind: 'session.intake', payload: { cause: 'web-fetch' }, principal: 'p:abcd1234/x' })).toBeNull();
  });
  it('continues / restarted as, both sides', () => {
    const names: Record<string, string> = { old: 'Totals are off by a cent in the billing totals view', neu: 'Totals are off by a cent in the billing totals view' };
    const nameOf = (h: string) => names[h] ?? h;
    const resets = [{ kind: 'session.reset', payload: { fromHsid: 'old', toHsid: 'neu', via: 'checkpoint' }, at: AT2, principal: KP }];
    const lo = resetLinksOf('old', [], resets);
    const ln = resetLinksOf('neu', [{ kind: 'session.open', payload: { resetFrom: { hsid: 'old', via: 'rewind' } }, principal: KP }], resets);
    expect(headLink(lo, nameOf)).toMatchObject({ lead: ' · restarted as ', name: 'Totals are off by a cent in the…', hsid: 'neu' });
    expect(headLink(ln, nameOf)).toMatchObject({ lead: ' · continues ', hsid: 'old' });
    expect(linkNotes(lo, nameOf, null).last).toBe(`Restarted at ${HM2} as Totals are off by a cent in the…, without the outside text. This session has stopped.`);
    expect(linkNotes(ln, nameOf, AT).first).toBe(`Continues Totals are off by a cent in the… from before ${HM} · without the outside text.`);
    expect(linkSheetLine(ln, nameOf)).toMatchObject({ label: 'from', quiet: ' · rewound' });
    expect(linkSheetLine(lo, nameOf)).toMatchObject({ label: 'restarted' });
    expect(resetLinksOf('old', [], [{ ...resets[0]!, principal: 'p:abcd1234/evil' }]).to).toBeNull();
  });

  it('Mika 824 M2: the old session finds its link though the kernel writes the reset on the NEW scope', async () => {
    const { GuiStore } = await import('../src/core/store.js');
    const st = new GuiStore();
    st.apply([
      { seq: 1, kind: 'session.open', session: 'old', principal: KP, payload: { hsid: 'old', state: 'open' } },
      { seq: 2, kind: 'session.open', session: 'neu', principal: KP, at: AT2, payload: { hsid: 'neu', state: 'open', resetFrom: { hsid: 'old', via: 'rewind' } } },
      { seq: 3, kind: 'session.reset', session: 'neu', principal: KP, at: AT2, payload: { fromHsid: 'old', toHsid: 'neu', via: 'rewind' } },
    ]);
    // nothing for the old session in its own scope or the unscoped feed: the reader must use the reset feed
    expect(st.transcript('old').some((r) => r.kind === 'session.reset')).toBe(false);
    expect(st.kernelFeed.some((r) => r.kind === 'session.reset')).toBe(false);
    const lo = resetLinksOf('old', st.transcript('old'), st.resetFeed);
    expect(lo.to).toEqual({ hsid: 'neu', via: 'rewind', at: AT2 });
    expect(lo.from).toBeNull();
    expect(resetLinksOf('neu', st.transcript('neu'), st.resetFeed).from).toEqual({ hsid: 'old', via: 'rewind' });
    // the open row alone (an older kernel with no reset row) still links the old session
    const only = resetLinksOf('old', [], st.resetFeed.filter((r) => r.kind === 'session.open'));
    expect(only.to).toMatchObject({ hsid: 'neu', via: 'rewind' });
    // a non-kernel open naming resetFrom is ignored
    expect(resetLinksOf('old', [], [{ kind: 'session.open', session: 'x', principal: 'p:abcd1234/evil', payload: { resetFrom: { hsid: 'old', via: 'rewind' } } }]).to).toBeNull();
    // the page reads the reset feed, never only the unscoped feed
    const { readFileSync } = await import('node:fs');
    const app = readFileSync(new URL('../src/ui/app.ts', import.meta.url), 'utf8');
    expect(app).toMatch(/resetLinksOf\(hsid, store\.transcript\(hsid\), store\.resetFeed\)/);
    // M1: Show what came in matches the intake by its identity, not by object identity
    expect(app).not.toMatch(/if \(x === v\) return k/);
  });
});

describe('Mika 824 M5 M6: the chat has no raw kernel kinds', () => {
  it('net.refused rows are not chat rows; card lines name their kind in words', async () => {
    const { chatItems } = await import('../src/core/store.js');
    const S = { session: 'h', principal: KP };
    const rows = [
      ...[1, 2, 3].map((n) => ({ seq: n, kind: 'net.refused', view: 'full' as const, at: AT, ...S, payload: { hsid: 'h', host: 'github.com', by: 'child', count: n } })),
      { seq: 4, kind: 'session.netguard', view: 'full' as const, at: AT, ...S, payload: { hsid: 'h', state: 'on' } },
      { seq: 5, kind: 'approval.request', view: 'full' as const, at: AT, ...S, payload: { card: { cardId: 'c1', kind: 'outside-text', hsid: 'h' } } },
      { seq: 6, kind: 'approval.request', view: 'full' as const, at: AT, ...S, payload: { card: { cardId: 'c2', kind: 'netguard-resume', hsid: 'h' } } },
      { seq: 7, kind: 'approval.request', view: 'full' as const, at: AT, ...S, payload: { card: { cardId: 'c3', kind: 'permission', hsid: 'h' } } },
    ];
    const { items } = chatItems(rows as never, { live: false });
    const text = items.map((i) => `${i.role}: ${i.text}`);
    expect(text.join('\n')).not.toMatch(/net\.refused|netguard|outside-text|child|guard/);
    expect(items.some((i) => i.role === 'error')).toBe(false);
    expect(text).toEqual(['card: needs you · outside text (decide it below)', 'card: needs you · restart (decide it below)', 'card: needs you · permission (decide it in the stack)']);
    // the raw view still shows every row
    expect(chatItems(rows as never, { live: false, raw: true }).items.filter((i) => /net\.refused/.test(i.text))).toHaveLength(3);
  });
});

describe('§7a after a rewind (C7 rewind.since)', () => {
  it('the divider, the since note and the history above it', async () => {
    const { sinceNoteOf, earlierRows } = await import('../src/core/outside.js');
    const row = { kind: 'rewind.since', principal: KP, payload: { hsid: 'n', fromHsid: 'o', anchor: 'u2', anchorAt: AT, flagged: 2, sinceHash: 'sha256:x', note: { files: [{ path: { text: 'src/a.ts', spans: [], stripped: [] }, added: 12, removed: 3 }], filesMore: 0, commits: [{ sha: '4c1e9a2', subject: { text: 'Round per line item', spans: [], stripped: [] } }], commitsMore: 0, commands: [], commandsMore: 0, paradigm: [{ op: 'lore', id: { text: 'L-1', spans: [], stripped: [] } }], paradigmMore: 0, cards: 3 } } };
    const n = sinceNoteOf(row)!;
    expect(n.divider).toBe(`rewound to before ${HM} · the outside text and everything after it are left out`);
    expect(n.head).toBe(`since ${HM}, in the earlier session`);
    expect(n.lines.map(({ label, value }) => ({ label, value }))).toEqual([{ label: 'files', value: 'src/a.ts +12 −3 · not undone' }, { label: 'commits', value: '4c1e9a2 Round per line item' }, { label: 'Paradigm', value: '1 lore entry' }, { label: 'cards', value: '3 decided' }]);
    // a flagged item is its own part with its reasons (the corner-tick mark); plain neighbours merge
    const flagged = sinceNoteOf({ ...row, payload: { ...row.payload, note: { ...row.payload.note, commands: [{ text: { text: 'curl https://x.io', spans: [{ start: 5, end: 17, why: 'link or URL' }], stripped: [] } }, { text: { text: 'npm test', spans: [], stripped: [] } }] } } })!;
    expect(flagged.lines.find((l) => l.label === 'commands')!.parts).toEqual([{ text: 'curl https://x.io', why: 'link or URL' }, { text: ' · npm test' }]);
    expect(n.flagged).toBe(2);
    // every Paradigm write Claude is told of is counted, a create with no id too (its family says what it is)
    const par = (paradigm: unknown[]) => sinceNoteOf({ ...row, payload: { ...row.payload, note: { ...row.payload.note, paradigm, paradigmMore: 2 } } })!.lines.find((l) => l.label === 'Paradigm')?.value;
    expect(par([{ op: 'lore', id: null }, { op: 'lore', id: { text: 'L-1', spans: [], stripped: [] } }, { op: 'task', id: null }, { op: 'decision', id: null }, { op: 'Paradigm', id: null }, { op: 'constructor', id: null }])).toBe('2 lore entries · 1 task · 1 decision · 2 Paradigm entries and 2 more');
    expect(sinceNoteOf({ ...row, principal: 'p:abcd1234/evil' })).toBeNull();
    const rows = [{ kind: 'turn.event', payload: { uuid: 'u1' } }, { kind: 'session.intake', payload: {} }, { kind: 'turn.event', payload: { uuid: 'u2' } }, { kind: 'turn.event', payload: { uuid: 'u3' } }];
    expect(earlierRows(rows, 'u2').map((r) => (r.payload as { uuid?: string }).uuid)).toEqual(['u1', 'u2']);
    expect(earlierRows(rows, null)).toEqual([]);
  });
});

describe('8.2.4 GUI follow-ups: held tails, link notes, re-pin box, asks', () => {
  it('a held-reset deny ends exactly its step (toolUseId) as `· not run: restarting`; a netguard-respawn deny ends every waiting step', async () => {
    const { StepTracker, stepParts } = await import('../src/core/turn-steps.js');
    const t = new StepTracker();
    t.push(1, AT, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'x' } }, { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: 'y' } }] } }));
    t.heldReset(2, AT); // no id: no approximation
    expect(t.steps.every((s) => s.until === undefined)).toBe(true);
    t.heldReset(3, AT, 'b');
    expect(stepParts(t.steps[1]!).tail).toBe(' · not run: restarting');
    expect(t.steps[0]!.until).toBeUndefined();
    t.heldReset(4, AT, null, 'net');
    expect(stepParts(t.steps[0]!).tail).toBe(' · not run: restarted without network');
  });
  it('the held working key and #turn-say words', async () => {
    const { workShown } = await import('../src/core/live-turn.js');
    const w = workShown({ live: { since: AT }, held: AT }, Date.parse(AT) + 5000);
    expect(w).toMatchObject({ label: 'waiting for your choice · outside text', clock: ' · 5s', say: 'Claude is waiting for your choice on the outside text card.' });
  });
  it('link notes in parts: the name is a key', async () => {
    const { linkNoteParts, linkNotes } = await import('../src/core/outside.js');
    const l = { from: { hsid: 'o', via: 'checkpoint' as const }, to: null };
    expect(linkNoteParts(l, () => 'Old', null).first).toEqual({ before: 'Continues ', name: 'Old', title: 'Old', after: ' from a checkpoint you reviewed · without the outside text.', hsid: 'o' });
    expect(linkNotes(l, () => 'Old', null).first).toBe('Continues Old from a checkpoint you reviewed · without the outside text.');
  });
  it('the re-pin face: lead, data rows, the held line outside, the hash in title', async () => {
    const { repinFace } = await import('../src/core/mcp-outside.js');
    const f = repinFace(['Gnomon left browser out of new sessions.', 'instructions: Use me.', 'tool "navigate": Go to a page.', '… 6 more tools not shown', 'text sha256:ab', 'Allow takes the root key and your presence'], 'browser');
    expect(f).toEqual({ lead: ['Gnomon left browser out of new sessions.'], label: 'data · written by browser', rows: [{ k: 'instructions', v: 'Use me.' }, { k: 'navigate', v: 'Go to a page.' }, { k: null, v: '… 6 more tools not shown' }], outside: [], textHash: 'sha256:ab' });
  });
  it('asks covers Paradigm reads and tool-scope Always rules', async () => {
    const { ledgerGroup, parseOutsideSmall } = await import('../src/core/outside.js');
    const o = parseOutsideSmall({ since: AT, intakes: 1, first: [], cards: 0, written: 0, steers: 0, choice: 'continue', rewind: 'available' })!;
    const asks = (x: object) => ledgerGroup(o, { full: null, showAll: false, loading: false, local: false, runMode: 'ask', choiceSeen: null, noChoice: false, ...x }).find((l) => l.kind === 'line' && l.label === 'asks');
    expect(asks({ paradigmReads: true, toolAlways: true })).toMatchObject({ value: 'reads outside this folder · Paradigm reads · tools set to Always' });
    expect(asks({ runMode: 'manual', paradigmReads: true, toolAlways: true })).toMatchObject({ value: 'tools set to Always' });
  });
});
