/**
 * #gui-session-window: the cards of a small window (render.ts renderCard with the window's mark). A card an app opened,
 * with approving off, draws Open in Gnomon and Deny only, and the line that says approving is in Gnomon's own window;
 * a question says Answer it. Approving on draws the normal keys, with Open in Gnomon still first. The page never offers
 * a key the kernel refuses (app-window asks: deny and open-main, and the window's own answer).
 */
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
