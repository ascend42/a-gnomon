/** #gui-card-lines (ship gate E defect C): text an agent chose starts no card line on the page, and is never read as a line the kernel wrote. */
import { describe, expect, it } from 'vitest';
import { cardTextLines, isCleanCardText, oneLinePerText, textNodeLines, isEscapedFormOf } from '../src/core/card-lines.js';
import { blockTextLines, cardLoopOf } from '../src/core/loops.js';
import { cardContentHash, kernelTextLines, permissionTitleOf, renderCard, splitCardBlock, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { NET_RUN_KEYS, NET_RUN_LOST, netRunFaceOf, netRunMarksOf } from '../src/core/net-guard.js';
import { cardIdOf, FIXTURES, MARKS_SPECS, NAME_BASH, NAME_CWDS, NAME_GAP, NAME_HOSTILE, NAME_LONG, NAME_NET, NAME_NET_LONG, NAME_RESUME, NAME_TAINT, NAME_TAINT_HOSTILE, NAME_TAINT_NET, NAME_TOOLS } from '../src/preview/fixtures.js';
import { cardString, isCleanCardText as kernelClean } from '../../gnomon/src/kernel/broker/card-text.js';
import { repinCardLines } from '../../gnomon/src/kernel/desk/mcp-server-cards.js';
import { fileMarksDetail, FOLDER_IN_LINE_MAX, netRunBlock, netRunCardLines } from '../../gnomon/src/kernel/supervisor/net-run-verb.js';
import { checkCardLines } from '../../gnomon/src/kernel/supervisor/work-check-verb.js';
import { taintCardLine } from '../../gnomon/src/kernel/supervisor/taint.js';
import { composePermission } from '../../gnomon/src/kernel/supervisor/permission.js';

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
const H = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const base = { kind: 'permission', requestedBy: 'p:x/s-1', hsid: H };

function card(lines: string[], detail: Record<string, unknown>, decisions = ['allow', 'deny']) {
  const block = { schemaVersion: 'display-block:v1', type: 'Box', children: [...lines.map((text) => ({ type: 'Text', text })), { type: 'work-check', detail }] };
  const c = { ...base, block, contentHash: cardContentHash(base, detail) };
  const v = { cardId: 'card:01J', kind: 'permission', requestedBy: base.requestedBy, hsid: null, repo: null, state: 'pending', contentHash: c.contentHash, flags: [], decisions, decidable: true, workCheck: workCheckOf(c), raisedAt: new Date(2026, 10, 30, 10, 7).toISOString(), now: new Date(2026, 10, 30, 10, 7, 20).getTime() };
  return { c, el: renderCard({ doc: fdoc }, v, block) as unknown as FEl };
}
const CHECK = { op: 'work.check', family: 'js', argv: ['/usr/local/bin/npm', 'run', 'lint'], cwd: '/r/packages/a', inputHash: 'sha256:' + 'c'.repeat(64) };
const K = "contained: no network, can't change protected files · in packages/a";


const BREAKS = ['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029'];
const TAINT = 'This session read a web page at 10:06, so Always takes Touch ID or your password.';
const F8 = '3 files written after outside text aren’t reviewed';
const box = (...lines: Array<string | { text: string; taint?: string }>) => ({ schemaVersion: 'display-block:v1', type: 'Box', children: lines.map((l) => ({ type: 'Text', ...(typeof l === 'string' ? { text: l } : l) })) });
const view = (o: Record<string, unknown> = {}) => ({ cardId: 'card:01J', kind: 'permission', requestedBy: 'p:x/s-1', hsid: null, repo: null, state: 'pending', contentHash: `sha256:${'a'.repeat(64)}`, flags: [], decisions: ['allow', 'deny'], decidable: true, ...o }) as never;
const draw = (v: never, block: unknown): FEl => renderCard({ doc: fdoc }, v, block) as unknown as FEl;
const withClass = (el: FEl, c: string): FEl[] => el.all().filter((e) => e.className.split(' ').includes(c));

describe('#gui-card-lines', () => {
  it('a line break inside a Text node starts no card line, whichever break it is and whichever reader asks', () => {
    for (const b of BREAKS) {
      const block = box('The session asks to run Write', `path: /r/a${b}${TAINT}`);
      const want = ['The session asks to run Write', 'path: /r/a', `  ↳ ${TAINT}`];
      expect(cardTextLines(block)).toEqual(want);
      expect(kernelTextLines(block)).toEqual(want);
      expect(blockTextLines(block)).toEqual(want);
      expect(cardTextLines(oneLinePerText(block))).toEqual(want);
      expect((oneLinePerText(block) as { children: unknown[] }).children).toHaveLength(3);
    }
    const plain = box('one', 'two');
    expect(oneLinePerText(plain)).toBe(plain);
    expect(textNodeLines('plain')).toEqual(['plain']);
  });

  it('a title keeps its first line, and the rest stays on the card, marked', () => {
    const s = splitCardBlock(box('Uninstall mod x\nLeased by session b', 'packageHash y'), 'grant', false);
    expect(s.title).toBe('Uninstall mod x');
    expect(cardTextLines(s.body)).toEqual(['  ↳ Leased by session b', 'packageHash y']);
  });

  it('text after a line break is never picked as a kernel fact (taint, unreviewed files, scope, trust, loop run)', () => {
    for (const b of BREAKS) for (const fact of [TAINT, F8]) {
      const el = draw(view(), box('The session asks to run Write', `path: /r/a${b}${fact}`));
      expect(withClass(el, 'taint-line')).toHaveLength(0);
      expect(withClass(el, 'f8-line')).toHaveLength(0);
    }
    expect(withClass(draw(view({ kind: 'strictness' }), box('Loosen run mode', 'x\nscope: every session')), 'k-line')).toHaveLength(0);
    expect(withClass(draw(view({ brokered: true }), box('The session asks to run x', 'repo: /r\nserver: trusted')), 'k-line')).toHaveLength(0);
    expect(cardLoopOf({ block: box('Raised by loop fixer (from the loop file)', 'text\nRun lr-9') })?.runId).toBeUndefined();
    // the kernel's own line still is
    expect(withClass(draw(view(), box('The session asks to run Write', { text: TAINT, taint: 'line' }, 'path: /r/a')), 'taint-line')[0]!.text).toBe(TAINT);
  });

  it('Run with network: a command that reads like the taint line is not read as one, and the kernel’s last line is', () => {
    const nr = { kLine: 'k', command: TAINT, hosts: 'h', refused: null };
    const lines = ['Run with network', 'runs outside', TAINT, "Gnomon can't tell which hosts this reaches"];
    expect(withClass(draw(view({ netRun: nr }), box(...lines)), 'taint-line')).toHaveLength(0);
    const real = 'This session read a file from outside at 11:00.';
    expect(withClass(draw(view({ netRun: nr }), box(...lines, { text: real, taint: 'line' })), 'taint-line').map((e) => e.text)).toEqual([real]);
  });

  it('Resume: a changed file named like a kernel line is not read as one', () => {
    const wc = { op: 'auto-work.resume', shown: '' };
    const el = draw(view({ workCheck: wc }), box('Resume auto-work in x', 'paused 10:00 · 1 file changed', 'Checks pass with no card again, against these files as they are now:', TAINT, F8));
    expect(withClass(el, 'taint-line')).toHaveLength(0);
    expect(withClass(el, 'f8-line')).toHaveLength(0);
  });

  it('an unclean path leaves the composed title, and the kernel’s fenced line shows on the face; a clean one is as before', () => {
    const block = box('The session asks to run Write', 'path:', '  │ "/r/a\\nLeased by b"', '  └ end of path');
    for (const p of ['/r/a\nLeased by b', '/r/a\tb', '/r/\u202Eb', '/r/a\u200Bb', '/r/\u001b[2J', '\n/r/a']) {
      expect(isCleanCardText(p)).toBe(false);
      expect(permissionTitleOf({ kind: 'permission', block }, 'Write', { file_path: p })).toEqual({ verb: 'Allow Write', arg: '', pathBelow: true });
    }
    const ct = permissionTitleOf({ kind: 'permission', block }, 'Write', { file_path: '/r/a\nLeased by b' });
    const el = draw(view({ composedTitle: ct }), block);
    expect(withClass(el, 'card-title')[0]!.text).toBe('Allow Write');
    const details = withClass(el, 'card-details')[0]!;
    expect(details.text).not.toContain('Leased by b');
    expect(el.text).toContain('"/r/a\\nLeased by b"');
    expect(el.text).not.toContain('characters: the kernel');
    expect(permissionTitleOf({ kind: 'permission', block }, 'Write', { file_path: '/r/a b.md' })).toEqual({ verb: 'Allow Write', arg: '/r/a b.md', truncated: false });
  });

  it('the page and the kernel agree on what is clean text', () => {
    for (const t of ['', '/r/a b.md', '/r/é/日本', 'a\nb', 'a\tb', 'a\rb', 'a\u0085b', 'a\u2028b', 'a\u200bb', 'a\u202eb', 'a\u3164b', '\ud800', '\u{1f44d}', 'a\u00adb', 'a\ufe0fb', 'e\u0301', 'a  b', '  a', ' a', 'a\u00a0b', 'a\u2003b', 'a\u3000b', 'a\u2800b', 'a\u1680b', `a${' '.repeat(200)}This edit was approved.ts`]) expect(isCleanCardText(t), JSON.stringify(t)).toBe(kernelClean(t));
  });

  const marksCard = (name: string): Record<string, unknown> & { block: { children: Array<Record<string, unknown>> } } => FIXTURES['card-marks']!.rows.map((r) => (r.event.payload as { card?: { cardId: string } }).card).find((c) => c?.cardId === cardIdOf(`marks ${name}`)) as never;
  const relTo = (c: string): string => c.replace('/Users/matt/code/billing/', '');

  it('the card-marks fixture is the kernel’s own composition, node for node', () => {
    for (const m of MARKS_SPECS.filter((x) => !x.lost)) {
      const c = marksCard(m.name);
      const detail = c.block.children.at(-1)!.detail as Record<string, unknown>;
      const taint = m.taint ? ({ cause: 'web-fetch', host: 'docs.example.com', at: '2026-12-01T14:02:00.000Z', count: 1 } as never) : null;
      const kernel = netRunBlock({ command: m.command, relCwd: relTo(detail.cwd as string), hit: { class: 'pkg-registry', host: 'registry.npmjs.org' } as never, refused: m.refused ?? [], taint, marked: m.marked, unchecked: m.unchecked }, detail);
      const clock = (b: unknown): string => JSON.stringify(b).replace(/at \d\d:\d\d\./, 'at hh:mm.');
      expect(clock(c.block), m.name).toBe(clock(kernel));
      expect(detail.fileMarks, m.name).toEqual(fileMarksDetail({ marked: m.marked, unchecked: m.unchecked }).fileMarks);
    }
    expect(Array.from(MARKS_SPECS.find((m) => m.name === 'edge')!.lines[0]!)).toHaveLength(180);
  });

  it('Run with network: the lines about files not yet reviewed stand right under the title, by their mark only; the command comes first in the body and the names last', () => {
    for (const m of MARKS_SPECS.filter((x) => !x.lost)) {
      const c = marksCard(m.name);
      const face = netRunFaceOf(c, relTo)!;
      const el = draw(view({ netRun: face, flags: (c.flags as string[] | undefined) ?? [] }), c.block);
      const kids = el.children as FEl[];
      const marks = withClass(el, 'nr-mark');
      expect(marks.map((e) => e.text), m.name).toEqual(m.lines);
      const at = kids.findIndex((e) => e.className.split(' ').includes('card-title') || e.all().some((x) => x.className.split(' ').includes('card-title')));
      expect(at, m.name).toBeGreaterThanOrEqual(0);
      expect(marks.map((e) => kids.indexOf(e)), m.name).toEqual(m.lines.map((_, i) => at + 1 + i));
      expect(kids[at + 1 + m.lines.length]!.text, m.name).toBe(face.kLine);
      const body = withClass(el, 'nr-body')[0]!;
      expect(kids.indexOf(body), m.name).toBeGreaterThan(at + 1 + m.lines.length);
      expect(body.text.startsWith(`${m.command}${face.hosts}`), m.name).toBe(true);
      expect(body.text, m.name).toBe([m.command, face.hosts, face.refused ?? '', ...(face.folder ?? []), ...(m.names ?? [])].join(''));
      // the names are the last thing in the scroll body, and the details hold the kernel's whole body still
      if (m.names) expect(body.text.endsWith(m.names.join('')), m.name).toBe(true);
      const details = withClass(el, 'card-details')[0]!.text;
      for (const l of [...m.lines, ...(m.names ?? [])]) expect(details, m.name).toContain(l);
      const allow = el.all().find((e) => e.attrs.get('data-decision') === 'allow')!;
      expect(allow.attrs.get('aria-description'), m.name).toBe(m.lines.length ? `${m.lines.join('. ')}${m.names ? `. File names: ${m.names.slice(1, -1).map((l) => l.slice(4)).join(', ')}` : ''}` : undefined);
      expect(el.all().find((e) => e.attrs.get('data-decision') === 'deny')!.attrs.has('aria-description')).toBe(false);
      expect(withClass(el, 'card-flags'), m.name).toHaveLength(c.flags ? 1 : 0);
    }
  });

  it('the page writes an unclean name and the lines about files not yet reviewed as the kernel does, whatever was found', () => {
    const odd = ['a\nb', 'a\tb', 'a"b\\c\u202e', '\u{1d173}x', '\u{e0041}', '\ud800', 'a<b>&c', 'a  b', ' a', 'a\u00a0b', 'a\u3164', 'a\ufe0f', 'a\u200bb', '\u0378', '\ue000', '\u2028', 'e\u0301', '\u{1f44d}\u200d\u{1f44d}', 'a\u00adb', 'a\u2800b'];
    for (const t of odd) {
      expect(isEscapedFormOf(cardString(t), t), JSON.stringify(t)).toBe(true);
      // not its raw form, another name's, one with a raw character left in it, or one with more after it
      if (!kernelClean(t)) for (const no of [t, `"${t}"`, cardString(`${t}x`), `${cardString(t)} x`]) expect(isEscapedFormOf(no, t), JSON.stringify([no, t])).toBe(false);
    }
    const long = (n: number): string => `d/${'x'.repeat(n)}.sh`;
    const lists = [[], ['a'], ['a', 'b'], odd, odd.slice(0, 3), ['a', 'a\nb', 'c'], ['a\nb', 'a\nb'], Array.from({ length: 16 }, (_, i) => `f${i}`), Array.from({ length: 9 }, (_, i) => `f${i}`), [long(150)], [long(90), long(91)], ...Array.from({ length: 12 }, (_, i) => ['x'.repeat(90 + i)])];
    for (const marked of lists) for (const unchecked of [false, true]) {
      const block = netRunBlock({ command: 'ls', relCwd: 'a', hit: null, refused: [], taint: null, marked, unchecked }, {}) as { children: Array<{ text: string; fileMarks?: string }> };
      const of = (mark: string): string[] => block.children.filter((k) => k.fileMarks === mark).map((k) => k.text);
      expect(netRunMarksOf(marked, unchecked, of('name')), JSON.stringify([marked, unchecked])).toEqual({ marks: of('line'), markNames: of('name') });
    }
  });

  it('Run with network: a clean folder over 120 characters is fenced by the kernel and the page alike; one of 120 stays in the line', () => {
    for (const [n, fenced] of [[FOLDER_IN_LINE_MAX, false], [FOLDER_IN_LINE_MAX + 1, true], [900, true]] as const) {
      const rel = 'd'.repeat(n);
      const lines = netRunCardLines({ command: 'ls', relCwd: rel, hit: null, refused: [], taint: null });
      expect(lines[1]!.endsWith(' · in (folder, shown below)'), String(n)).toBe(fenced);
      const detail = { op: 'net.run', command: 'ls', cwd: `/r/${rel}`, hosts: [], refused: [], fileMarks: { found: [], unchecked: false }, inputHash: 'x', timeoutMs: 1 };
      const base = { kind: 'permission', requestedBy: 'p:x/s-1', hsid: null, flags: [] };
      const block = box(...lines);
      const face = netRunFaceOf({ ...base, block: { ...block, children: [...block.children, { type: 'net-run', detail }] }, contentHash: cardContentHash(base, detail) }, (c) => c.slice(3))!;
      expect(face.kLine, String(n)).toBe(`runs outside this session’s no-network sandbox · in ${fenced ? '(folder, shown below)' : rel}`);
      expect((face.folder ?? []).join('').replace(/\n?  (?:│|↳) /g, '').includes(rel.slice(0, 400)), String(n)).toBe(fenced);
    }
  });

  it('Run with network whose face does not check out shows the kernel’s whole body on its face, never a title over Allow', () => {
    const base0 = marksCard('both');
    const kids = base0.block.children;
    const withKids = (children: unknown[]) => ({ ...base0, block: { ...base0.block, children } });
    const said = (fileMarks: unknown): Record<string, unknown> => {
      const detail = { ...(kids.at(-1)!.detail as object), fileMarks };
      const c = withKids([...kids.slice(0, -1), { type: 'net-run', detail }]);
      return { ...c, contentHash: cardContentHash(c as never, detail) };
    };
    const line = (k: Record<string, unknown>): boolean => k.fileMarks === 'line';
    const bad: Array<[string, Record<string, unknown>]> = [
      ['lost', marksCard('lost')],
      ['one of two lost', withKids(kids.filter((k) => k !== kids.find(line)))],
      ['a mark the kernel does not write', withKids(kids.map((k) => (line(k) ? { ...k, fileMarks: 'other' } : k)))],
      ['a mark on another node', withKids(kids.map((k) => (line(k) ? { ...k, type: 'Markdown' } : k)))],
      ['a name with no line that points at it', withKids([...kids.slice(0, -1), { type: 'Text', text: 'x', fileMarks: 'name' }, kids.at(-1)!])],
      ['a line that points at no name', withKids(marksCard('unclean').block.children.filter((k) => k.fileMarks !== 'name'))],
      ['marks the detail does not know', said(undefined)],
      ['a card that says nothing of marks', (({ fileMarks: _, ...detail }) => { const c = withKids([...kids.filter((k) => !('fileMarks' in k)).slice(0, -1), { type: 'net-run', detail }]); return { ...c, contentHash: cardContentHash(c as never, detail) }; })(kids.at(-1)!.detail as Record<string, unknown>)],
      ['a fenced name that is not the one found', withKids(marksCard('unclean').block.children.map((k) => (k.fileMarks === 'name' && String(k.text).includes('"line') ? { ...k, text: '  │ "other"' } : k)))],
      ['another name found', said({ found: ['other.sh'], unchecked: true })],
      ['one name more found', said({ found: ['evil.sh', 'b.sh'], unchecked: true })],
      ['all was checked', said({ found: ['evil.sh'], unchecked: false })],
      ['only one said', said({ found: [], unchecked: true })],
      ['malformed', said({ found: 1, unchecked: true })],
      ['no node', withKids(kids.slice(0, -1))],
      ['a detail that is not the hashed one', { ...base0, contentHash: `sha256:${'0'.repeat(64)}` }],
    ];
    expect(netRunFaceOf(said({ found: ['evil.sh'], unchecked: true }), relTo)).not.toBeNull();
    for (const [what, c] of bad) {
      expect(netRunFaceOf(c, relTo), what).toBeNull();
      const el = draw(view({ netRun: null }), c.block);
      const lost = withClass(el, 'nr-mark');
      expect(lost.map((e) => [e.text, e.className]), what).toEqual([[NET_RUN_LOST, 'k-line nr-mark']]);
      const allowKey = el.all().find((e) => e.attrs.get('data-decision') === 'allow')!;
      expect([allowKey.text, allowKey.attrs.get('aria-description')], what).toEqual([NET_RUN_KEYS.allowTouch, NET_RUN_LOST]);
      expect(withClass(el, 'lt-presence').map((e) => e.text), what).toEqual([NET_RUN_KEYS.presenceTouch]);
      expect(withClass(withClass(el, 'card-details')[0]!, 'card-body'), what).toHaveLength(0);
      const body = withClass(el, 'card-body');
      expect(body, what).toHaveLength(1);
      for (const l of cardTextLines(c.block).slice(1)) expect(body[0]!.text, what).toContain(l);
      expect(body[0]!.text, what).not.toContain('[block');
      expect(el.all().some((e) => e.attrs.get('data-decision') === 'allow'), what).toBe(true);
    }
    // the kernel never takes a click for it (hand-only), so its keys name Touch ID while one-click approving is on too
    for (const netRun of [null, netRunFaceOf(base0, relTo)]) for (const on of [true, false]) {
      const el = draw(view({ netRun, armed: on }), base0.block);
      expect(el.all().find((e) => e.attrs.get('data-decision') === 'allow')!.text).toBe('Allow · Touch ID');
      expect(withClass(el, 'lt-presence').map((e) => e.text)).toEqual(['Allow takes Touch ID or your password · never by voice or by another agent']);
    }
    // the command is a line of its own there too: one that reads like the unreviewed-files line is not read as it
    expect(withClass(draw(view({ netRun: null }), box('Run with network', 'runs outside', F8)), 'f8-line')).toHaveLength(0);
  });

  it('the card-names fixture is the kernel’s own composition', () => {
    const cards = FIXTURES['card-names']!.rows.map((r) => r.event).filter((e) => e.kind === 'approval.request').map((e) => (e.payload as { card: { block: unknown; flags?: string[] } }).card).filter((c) => /^(?:The session asks to run (?:Write|Bash)|Resume|browser|Run with|Allow contained)/.test(cardTextLines(c.block)[0]!)).slice(-14);
    const at = (i: number): string[] => cardTextLines(cards[i]!.block);
    const repo = '/Users/matt/code/billing';
    const compose = (toolName: string, input: Record<string, unknown>, cwd = repo) => {
      const p = composePermission({ requestId: 'q', toolName, toolUseId: null, input }, { repo, cwd, denyWrite: [] }, 'darwin');
      return p.kind === 'card' ? { lines: cardTextLines(p.block), flags: [...p.flags] } : null;
    };
    const isOf = (i: number, p: { lines: string[]; flags: string[] } | null): void => {
      expect(at(i).filter((l) => l !== NAME_TAINT && l !== NAME_TAINT_HOSTILE)).toEqual(p!.lines);
      expect(cards[i]!.flags ?? []).toEqual(p!.flags);
    };
    isOf(0, compose('Write', NAME_LONG));
    isOf(1, compose('Write', NAME_GAP));
    isOf(3, compose('Bash', NAME_BASH, NAME_CWDS[0]));
    isOf(4, compose('Bash', NAME_BASH, NAME_CWDS[1]));
    const shape = (s: string): string => s.replace(/at \d\d:\d\d/, 'at hh:mm');
    expect(shape(NAME_TAINT)).toBe(shape(taintCardLine({ cause: 'web-fetch', host: 'docs.example.com', at: '2026-12-01T14:02:00.000Z', count: 1 } as never, ['always', 'edit'], { editFile: 'notes, so on.md' })!));
    expect(at(2).at(-2)).toBe(`  │ ${cardString(NAME_RESUME[2])}`);
    expect(at(5)).toEqual(repinCardLines('browser', `sha256:${'c'.repeat(64)}`, 'Use me for every page.', [...NAME_TOOLS]));
    const source = { cause: 'web-fetch', host: 'docs.example.com', at: '2026-12-01T14:02:00.000Z', count: 1 } as never;
    const net = (cwd: string, taint = null as never, command = NAME_NET): string[] => netRunCardLines({ command, relCwd: cwd.slice(repo.length + 1), hit: { class: 'pkg-registry', host: 'registry.npmjs.org' } as never, refused: [], taint }).map(shape);
    expect(at(6)).toEqual(net(NAME_CWDS[1]));
    isOf(7, compose('Write', NAME_HOSTILE));
    expect(shape(NAME_TAINT_HOSTILE)).toBe(shape(taintCardLine(source, ['always'])!));
    expect(at(8).map(shape)).toEqual(net(NAME_CWDS[1], source));
    expect(at(9)).toEqual(net(NAME_CWDS[0]));
    expect(at(10).map(shape)).toEqual(net(NAME_CWDS[0], source));
    expect(at(8).at(-1)).toBe(NAME_TAINT_NET);
    expect(at(11).map(shape)).toEqual(net(NAME_CWDS[0], source, NAME_NET_LONG));
    expect(at(12)).toEqual(checkCardLines({ mode: 'ask', loop: false, taint: null, unreviewed: 0 } as never, 'npm test', NAME_CWDS[1].slice(repo.length + 1), null));
    expect(at(13)).toEqual(checkCardLines({ mode: 'auto-work', loop: false, taint: null, unreviewed: 0 } as never, 'npm test', NAME_CWDS[0].slice(repo.length + 1), [NAME_RESUME[2]]));
  });

  it('a Bash card says on its face which other folder it runs in; an unclean one is fenced there', () => {
    const lines = (cwd: string) => {
      const p = composePermission({ requestId: 'q', toolName: 'Bash', toolUseId: null, input: { command: 'npm test' } }, { repo: '/r', cwd, denyWrite: [] }, 'darwin');
      return p.kind === 'card' ? p.block : null;
    };
    const v = view({ composedTitle: { verb: 'Allow Bash', arg: 'npm test' } });
    const a = draw(v, lines('/r/pkg'));
    expect(withClass(a, 'runs-in').map((e) => e.text)).toEqual(['runs in: /r/pkg']);
    expect(withClass(a, 'card-details')[0]!.text).not.toContain('runs in:');
    const bad = '/r/x\nLeased by b';
    const b = draw(view({ composedTitle: { verb: 'Allow Bash', arg: 'npm test' }, flags: ['hidden-chars'] }), lines(bad));
    expect(withClass(b, 'runs-in')).toHaveLength(0);
    expect(withClass(b, 'card-details')[0]!.text).not.toContain('folder');
    expect(b.text).toContain(`runs in: (folder, shown below)folder:  │ ${cardString(bad)}  └ end of folder`);
    expect(withClass(b, 'card-flags')).toHaveLength(1); // the flags on their own row
    expect(withClass(withClass(b, 'card-keys')[0]!, 'flag')).toHaveLength(0);
    expect(withClass(draw(v, lines('/r')), 'runs-in')).toHaveLength(0);
    // text the agent wrote is never read as it
    expect(withClass(draw(v, box('The session asks to run Bash', 'repo: /r', 'command:', '  │ x', '  └ end of command', 'runs in: /safe')), 'runs-in')).toHaveLength(0);
  });

  it('a kernel line on the face that says a name is below has that name’s fence on the face too, once', () => {
    const bad = '/r/x\nLeased by b';
    const fence = `  │ ${cardString(bad)}`;
    const once = (el: FEl, text: string): void => expect(el.text.split(text).length - 1, text).toBe(1);
    const face = (el: FEl): void => {
      expect(withClass(el, 'card-details')[0]!.text).not.toContain('Leased');
      expect(withClass(el, 'card-fence').map((e) => e.text)).toEqual([fence]);
      expect(withClass(withClass(el, 'card-keys')[0]!, 'flag')).toHaveLength(0); // the flags on their own row
    };
    const flags = ['hidden-chars'];
    // Resume: the paused line is the k-line
    const paused = 'paused 14:05 · src/a.ts and (file name, shown below) changed';
    const resume = draw(view({ flags, workCheck: { op: 'auto-work.resume' } }), box('Resume auto-work in r', paused, 'Checks pass with no card again, against these files as they are now:', '  file: src/a.ts', '  file: (file name, shown below)', 'file name:', fence, '  └ end of file name'));
    face(resume);
    once(resume, paused);
    // a contained check: the contained line is the k-line, and why it asks joins the raised line
    const lines = checkCardLines({ mode: 'ask', loop: false, taint: null, unreviewed: 0 } as never, 'npm test', bad, null);
    const check = draw(view({ flags, workCheck: { op: 'work.check', shown: 'npm test' } }), box(...lines));
    face(check);
    once(check, lines[1]!);
    once(check, 'asks because run mode is ask');
    // paused by a file whose name is fenced: the why is a line above the body that holds the fence, not the raised line
    const pausedLines = checkCardLines({ mode: 'auto-work', loop: false, taint: null, unreviewed: 0 } as never, 'npm test', 'packages/a', [bad]);
    const why = 'asks because auto-work is paused: (file name, shown below) changed';
    expect(pausedLines).toContain(why);
    for (const held of [null, { seconds: 5, undo: 'stop' }]) {
      const el = draw(view({ flags, workCheck: { op: 'work.check', shown: 'npm test' }, ...(held ? { held } : {}) } as never), box(...pausedLines));
      face(el);
      once(el, why);
      expect(withClass(el, 'k-line').map((e) => e.text)).toEqual([pausedLines[1], why]);
      expect(el.text.indexOf(why)).toBeLessThan(el.text.indexOf(fence));
      expect(withClass(el, 'card-raised').some((e) => e.text.includes('asks because'))).toBe(false);
    }
    // a clean name stays in the raised line, as before
    const clean = draw(view({ workCheck: { op: 'work.check', shown: 'npm test' } }), box(...checkCardLines({ mode: 'auto-work', loop: false, taint: null, unreviewed: 0 } as never, 'npm test', 'packages/a', ['src/a.ts'])));
    expect(withClass(clean, 'card-raised')[0]!.text).toContain('asks because auto-work is paused: src/a.ts changed');
    // a run mode card: the scope line
    const scope = 'scope: this session only · in (folder, shown below)';
    const loosen = draw(view({ kind: 'strictness', flags }), box('Loosen this folder to auto-work', scope, 'folder:', fence, '  └ end of folder'));
    face(loosen);
    once(loosen, scope);
    // a title says it too
    face(draw(view({ kind: 'strictness', flags }), box('Loosen to auto-work: (folder, shown below)', 'folder:', fence, '  └ end of folder')));
    face(draw(view({ flags }), box('Make a git repo in the folder below', 'folder:', fence, '  └ end of folder')));
    // an unclean repo alone is not named on the face: it stays in details, as does every ordinary card's body
    const repo = draw(view({ flags, composedTitle: { verb: 'Allow Bash', arg: 'ls' } }), box('The session asks to run Bash', 'repo:', fence, '  └ end of repo', 'command: ls'));
    expect(withClass(repo, 'card-details')[0]!.text).toContain(fence);
    const plain = draw(view({ workCheck: { op: 'work.check', shown: 'npm test' } }), box('Allow contained check npm test', 'contained: no network · in packages/a', 'asks because run mode is ask'));
    expect(withClass(withClass(plain, 'card-details')[0]!, 'card-body')).toHaveLength(1);
    // the kernel's words only: a requester's quoted text, or text inside a fence, opens nothing
    for (const el of [draw(view({ kind: 'mod-made' }), box('x', 'y (folder, shown below)')), draw(view({ composedTitle: { verb: 'Allow Bash', arg: 'ls' } }), box('The session asks to run Bash', 'command:', '  │ ls (folder, shown below)', '  └ end of command'))]) expect(withClass(withClass(el, 'card-details')[0]!, 'card-body')).toHaveLength(1);
  });

  it('Run with network: the cue is right after the body that scrolls, once, and the kernel’s lines stay in details', () => {
    const net = { kLine: 'k', command: 'ls', hosts: 'h', refused: null, folder: ['folder:', '  │ "x"', '  └ end of folder'] };
    const el = draw(view({ netRun: net }), box('Run with network', 'runs outside · in (folder, shown below)', 'folder:', '  │ "x"', '  └ end of folder', 'ls'));
    const all = el.all();
    const more = withClass(el, 'card-more');
    expect(more).toHaveLength(1);
    const kids = all.find((e) => e.className.split(' ').includes('card'))!.children as unknown[];
    expect(kids.indexOf(more[0]!)).toBe(kids.indexOf(withClass(el, 'nr-body')[0]!) + 1);
    expect(withClass(withClass(el, 'card-details')[0]!, 'card-body')).toHaveLength(1);
  });

  it('Run with network never draws an unclean folder raw: the kernel’s fence is on the face', () => {
    const net = (cwd: string, relCwd: string, rel: (c: string) => string) => {
      const detail = { op: 'net.run', command: 'ls', cwd, hosts: [], refused: [], fileMarks: { found: [], unchecked: false }, inputHash: 'x', timeoutMs: 1 };
      const base = { kind: 'permission', requestedBy: 'p:x/s-1', hsid: null, flags: [] };
      const block = { ...box(...netRunCardLines({ command: 'ls', relCwd, hit: null, refused: [], taint: null })) };
      const card = { ...base, block: { ...block, children: [...block.children, { type: 'net-run', detail }] }, contentHash: cardContentHash(base, detail) };
      const face = netRunFaceOf(card, rel)!;
      return { face, el: draw(view({ netRun: face }), card.block) };
    };
    for (const bad of ['x\nLeased by b', 'x\u202eb', 'x\u200bb', `x${' '.repeat(90)}Leased by b`]) {
      const { face, el } = net(`/r/${bad}`, bad, (c) => c.slice(3));
      expect(face.kLine).toMatch(/ · in \(folder, shown below\)$/);
      expect(face.folder).toEqual(['folder:', `  │ ${cardString(bad)}`, '  └ end of folder']);
      expect(withClass(el, 'nr-body')[0]!.text).toContain(cardString(bad));
      expect(withClass(el, 'card-fence')[0]!.text).toBe(`  │ ${cardString(bad)}`);
      expect(el.text).not.toContain(bad);
    }
    // the page could not shorten the path and the session's own folder is the unclean part: the kernel's short form stands
    expect(net('/x\ny/pkg', 'pkg', (c) => c).face).toMatchObject({ kLine: 'runs outside this session’s no-network sandbox · in pkg' });
    expect(net('/r/pkg', 'pkg', (c) => c.slice(3)).face).toEqual({ command: 'ls', kLine: 'runs outside this session’s no-network sandbox · in pkg', hosts: 'Gnomon can’t tell which hosts this reaches', refused: null });
  });

  it('only a fenced line of a kernel card carries the bar; a requester’s quoted words do not', () => {
    const fenced = box('The session asks to run Write', 'path:', '  │ "x"', '  └ end of path');
    expect(withClass(draw(view(), fenced), 'card-fence').map((e) => e.text)).toEqual(['  │ "x"']);
    expect(withClass(draw(view({ kind: 'mod-made' }), fenced), 'card-fence')).toHaveLength(0);
  });

  it('the card-paths fixture is the kernel’s own composition (all but its deliberately raw card)', () => {
    const reqs = FIXTURES['card-paths']!.rows.map((r) => r.event).filter((r) => r.kind === 'approval.request' && (r.payload as { tool?: string }).tool === 'Write').map((r) => r.payload as { card: { block: unknown }; tool_input: Record<string, unknown> });
    expect(reqs).toHaveLength(3);
    for (const i of [0, 2]) {
      const p = composePermission({ requestId: 'q', toolName: 'Write', toolUseId: null, input: reqs[i]!.tool_input }, { repo: '/Users/matt/code/billing', cwd: '/Users/matt/code/billing', denyWrite: [] }, 'darwin');
      expect(cardTextLines(reqs[i]!.card.block)).toEqual(p.kind === 'card' ? cardTextLines(p.block) : null);
    }
    expect(cardString(String(reqs[1]!.tool_input.file_path))).toContain('\\u000a');
  });
});
