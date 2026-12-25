/**
 * #gui-session-window: the cards of a small window (render.ts renderCard with the window's mark). A card an app opened,
 * with approving off, draws Open in Gnomon and Deny only, and the line that says approving is in Gnomon's own window;
 * a question says Answer it. Approving on draws the normal keys, with Open in Gnomon still first. The page never offers
 * a key the kernel refuses (app-window asks: deny and open-main, and the window's own answer).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderCard, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { ANSWER_CARD_LINE, APP_OPENED_CARD_LINE } from '../src/core/session-window.js';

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
const fdoc: MiniDoc = { createElement: (t) => new FEl(t), createTextNode: (s) => new FText(s) } as unknown as MiniDoc;

const block = { schemaVersion: 'display-block:v1', type: 'Box', children: [{ type: 'Text', text: 'Allow Bash pnpm test --filter billing' }, { type: 'Text', text: 'raised 10:06' }] };
const view = (kind: string, decisions: string[], appWindow: { openedByApp: boolean; appWindowApprove: boolean } | null) => ({
  cardId: 'card:01J',
  kind,
  requestedBy: 'p:x/s-1',
  hsid: 'hsid:v1:01JABCDEFGHJKMNPQRSTVWXYZ0',
  repo: null,
  state: 'pending',
  contentHash: 'sha256:' + '0'.repeat(64),
  flags: [],
  decisions,
  decidable: true,
  appWindow,
  project: null,
  raisedAt: null,
  now: 0,
  localNs: null,
  rootRows: null,
  batchUnavailable: false,
  alwaysOpen: false,
});
const keysOf = (el: FEl): string[] => el.all().filter((e) => e.attrs.has('data-decision') || e.attrs.has('data-open-main')).map((e) => (e.attrs.has('data-open-main') ? 'open-main' : e.attrs.get('data-decision')!));
const lineOf = (el: FEl): string[] => el.all().filter((e) => e.className.includes('lt-presence')).map((e) => e.text);
const render = (v: ReturnType<typeof view>) => renderCard({ doc: fdoc }, v as never, block) as unknown as FEl;

describe('a card an app opened, approving off (M6, N2)', () => {
  it('draws Open in Gnomon and Deny only, never Allow or Always, and the fixed line', () => {
    const el = render(view('permission', ['allow', 'always', 'deny'], { openedByApp: true, appWindowApprove: false }));
    expect(keysOf(el)).toEqual(['open-main', 'deny']);
    expect(lineOf(el)).toEqual([APP_OPENED_CARD_LINE]);
  });

  it('a question says Answer it, and offers no answer key', () => {
    const el = render(view('ask-user', ['answer', 'deny'], { openedByApp: true, appWindowApprove: false }));
    expect(keysOf(el)).toEqual(['open-main', 'deny']);
    expect(lineOf(el)).toEqual([ANSWER_CARD_LINE]);
  });
});

describe('approving on in the window: the normal keys come back behind the gate, Open in Gnomon stays first', () => {
  it('Allow, Always and Deny, with Open in Gnomon first, and no line', () => {
    const el = render(view('permission', ['allow', 'always', 'deny'], { openedByApp: true, appWindowApprove: true }));
    expect(keysOf(el)).toEqual(['open-main', 'allow', 'always', 'deny']);
    expect(lineOf(el)).toEqual([]);
  });
});

describe('a card the person opened in the main window is unchanged', () => {
  it('has the normal keys and no Open in Gnomon', () => {
    const el = render(view('permission', ['allow', 'always', 'deny'], null));
    expect(keysOf(el)).toEqual(['allow', 'always', 'deny']);
  });
});

describe('W3: an app-opened card keeps every decision that does not approve (the kernel lets the window send them)', () => {
  // the lists are read from the kernel's decision table, not named here: the deny direction (CLICK_DENY_DECISIONS) and each
  // card kind's decisions (classes.ts); a decision the table adds later is then checked too
  const kernel = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'gnomon', 'src', 'kernel', 'broker', 'classes.ts'), 'utf8');
  const quoted = (s: string): string[] => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  const deny = quoted(/CLICK_DENY_DECISIONS: readonly string\[\] = Object\.freeze\(\[([^\]]*)\]\)/.exec(kernel)![1]!);
  const byKind = [...kernel.matchAll(/^ {2}'?([a-z][a-z-]*)'?: Object\.freeze\(\[([^\]]*)\]\),?$/gm)].map((m) => [m[1]!, quoted(m[2]!)] as const);

  it('reads the deny direction and the kinds from the kernel table', () => {
    expect(deny).toEqual(['deny', 'reject', 'stop']);
    expect(byKind.length).toBeGreaterThan(10);
  });

  it('for every card kind: each deny-direction decision is drawn, and each approving decision is not', () => {
    for (const [kind, decisions] of byKind) {
      const keys = keysOf(render(view(kind, [...decisions], { openedByApp: true, appWindowApprove: false })));
      for (const d of decisions.filter((x) => deny.includes(x))) expect(keys, `${kind} keeps ${d}`).toContain(d);
      for (const d of decisions.filter((x) => !deny.includes(x))) expect(keys, `${kind} draws no ${d}`).not.toContain(d);
    }
  });
});

describe('A1: in an app-opened window with approving off, no decision key is the filled primary one (Reject and Stop are plain)', () => {
  const primaryKeys = (el: FEl): string[] => el.all().filter((e) => e.attrs.has('data-decision') && e.className.split(/\s+/).includes('pri')).map((e) => e.attrs.get('data-decision')!);
  it('a plan card, and a loop choice, draw no primary key when approving is off', () => {
    for (const [kind, decisions] of [['plan', ['approve-plan', 'reject']], ['loop-choice', ['continue', 'stop']]] as const) {
      expect(primaryKeys(render(view(kind, [...decisions], { openedByApp: true, appWindowApprove: false }))), kind).toEqual([]);
    }
  });
  it('the positive control: with approving on the plan card keeps its primary key', () => {
    expect(primaryKeys(render(view('plan', ['approve-plan', 'reject'], { openedByApp: true, appWindowApprove: true }))).length).toBeGreaterThan(0);
  });
});
