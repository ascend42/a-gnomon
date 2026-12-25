/**
 * #gui small session window, the page's press gate and strip (ui/session-window.ts) in a tiny fake document. The repo has
 * no jsdom (gui.test.ts does the same), so this fake keeps what the gate needs: a capture phase and a bubble phase along
 * the path, stopPropagation, attributes, dataset, textContent, readOnly and closest for attribute selectors. The real
 * page (ui/app.ts in session mode) with real pointer and key events is in test/session-window-browser.test.ts.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPressGate, markHeld, mountSessionGate, openingLine, type SessionGate, type SessionSwap } from '../src/ui/session-window.js';
import { vi as _vi } from 'vitest';
import { DEFAULT_SHOW_WAIT_MS } from '../src/core/session-window.js';

type Fn = (e: FakeEvent) => void;

class FakeEvent {
  defaultPrevented = false;
  propagationStopped = false;
  detail = 0;
  key = '';
  code = '';
  metaKey = false;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  target: FakeNode | null = null;
  constructor(readonly type: string, init: Partial<FakeEvent> = {}) {
    Object.assign(this, init);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

class FakeNode {
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly listeners: { type: string; fn: Fn; capture: boolean }[] = [];
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  textContent = '';
  placeholder = '';
  readOnly = false;
  value = '';
  focused = false;
  constructor(readonly tag: string) {}
  get tagName(): string {
    return this.tag.toUpperCase();
  }
  append(...xs: FakeNode[]): void {
    for (const x of xs) {
      x.parent = this;
      this.children.push(x);
    }
  }
  addEventListener(type: string, fn: Fn, opts?: boolean | { capture?: boolean }): void {
    this.listeners.push({ type, fn, capture: typeof opts === 'object' ? !!opts.capture : !!opts });
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  focus(): void {
    this.focused = true;
  }
  querySelectorAll(): FakeNode[] {
    return [];
  }
  /** the node or an ancestor that has the attribute (the only selector the gate uses: `[name]`) */
  closest(sel: string): FakeNode | null {
    const name = sel.replace(/^\[|\]$/g, '');
    for (let n: FakeNode | null = this; n; n = n.parent) if (n.attrs.has(name) || (n.dataset as Record<string, string>)[name] !== undefined) return n;
    return null;
  }
  contains(x: Node | FakeNode | null): boolean {
    for (let n: FakeNode | null = x as FakeNode | null; n; n = n.parent) if (n === this) return true;
    return false;
  }
}

/** Dispatch the way a page does: the capture listeners from the root down, then the bubble listeners from the target up. */
function dispatch(target: FakeNode, ev: FakeEvent): FakeEvent {
  ev.target = target;
  const path: FakeNode[] = [];
  for (let n: FakeNode | null = target; n; n = n.parent) path.unshift(n);
  for (const n of path) {
    if (ev.propagationStopped) return ev;
    for (const l of n.listeners) if (l.type === ev.type && l.capture) l.fn(ev);
  }
  for (const n of [...path].reverse()) {
    if (ev.propagationStopped) return ev;
    for (const l of n.listeners) if (l.type === ev.type && !l.capture) l.fn(ev);
  }
  return ev;
}

interface Parts {
  doc: FakeNode;
  shell: FakeNode;
  strip: FakeNode;
  stripTitle: FakeNode;
  stripMeta: FakeNode;
  stop: FakeNode;
  composer: FakeNode;
  say: FakeNode;
  card: FakeNode;
  openMain: FakeNode;
  deny: FakeNode;
  stopped: number;
}

const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAW';
const FIRST: SessionSwap = { hsid: HSID, openedAt: Date.parse('2026-12-25T14:06:00'), mark: { openedByApp: true, appWindowApprove: false }, appIdentifier: null, showWait: DEFAULT_SHOW_WAIT_MS };

describe('the page parts: one document with the strip, Stop, the composer and a card', () => {
  let t = 0;
  let parts: Parts;
  let gate: SessionGate;
  const now = (): number => t;

  function build(connected = true): void {
    const doc = new FakeNode('document');
    const shell = new FakeNode('div');
    shell.setAttribute('id', 'gnomon');
    doc.append(shell);
    (doc as unknown as { body: FakeNode; hasFocus: () => boolean }).body = shell;
    (doc as unknown as { hasFocus: () => boolean }).hasFocus = () => true;
    (doc as unknown as { activeElement: FakeNode }).activeElement = shell;
    const strip = new FakeNode('button');
    const stripTitle = new FakeNode('span');
    const stripMeta = new FakeNode('span');
    strip.append(stripTitle, stripMeta);
    const stop = new FakeNode('button');
    stop.setAttribute('data-stop', '');
    const composer = new FakeNode('textarea');
    const say = new FakeNode('p');
    const card = new FakeNode('section');
    const openMain = new FakeNode('button');
    openMain.setAttribute('data-open-main', '');
    openMain.dataset.cardId = 'card:1';
    const deny = new FakeNode('button');
    deny.setAttribute('data-decision', 'deny');
    card.append(openMain, deny);
    shell.append(strip, stop, composer, card, say);
    parts = { doc, shell, strip, stripTitle, stripMeta, stop, composer, say, card, openMain, deny, stopped: 0 };
    installPressGate(doc as unknown as Document, (k, e) => gate.decide(k, e));
    gate = mountSessionGate({
      doc: doc as unknown as Document,
      shell: shell as unknown as HTMLElement,
      strip: strip as unknown as HTMLButtonElement,
      stripTitle: stripTitle as unknown as HTMLElement,
      stripMeta: stripMeta as unknown as HTMLElement,
      stop: stop as unknown as HTMLElement,
      composer: composer as unknown as HTMLTextAreaElement,
      say: say as unknown as HTMLElement,
      now,
      titleOf: () => 'Checkout rounding',
      first: FIRST,
      connected,
    });
    // the page's own listeners: Stop and the deny key count a click when the gate passes it
    stop.addEventListener('click', () => (parts.stopped += 1));
    deny.addEventListener('click', () => (parts.stopped += 100));
    openMain.addEventListener('click', () => (parts.stopped += 10000));
  }

  const press = (target: FakeNode, detail = 1): { down: FakeEvent; up: FakeEvent; click: FakeEvent } => {
    const down = dispatch(target, new FakeEvent('pointerdown', { detail }));
    dispatch(target, new FakeEvent('mousedown', { detail }));
    dispatch(target, new FakeEvent('mouseup', { detail }));
    const click = dispatch(target, new FakeEvent('click', { detail }));
    return { down, up: new FakeEvent('pointerup'), click };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    t = 10_000;
    build();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is held when shown: the strip says Click to use this window, the composer is read-only, nothing is live', () => {
    expect(parts.stripTitle.textContent).toBe('Click to use this window');
    expect(parts.stripMeta.textContent).toBe('An app opened it at ' + new Date(FIRST.openedAt).toTimeString().slice(0, 5));
    expect(parts.composer.readOnly).toBe(true);
    expect(parts.shell.dataset.swLive).toBe('false');
    expect(gate.live()).toBe(false);
  });

  it('the first press wakes and is swallowed: nothing acts, and nothing moves on it', () => {
    const r = press(parts.deny);
    expect(r.click.propagationStopped).toBe(true);
    expect(parts.stopped).toBe(0);
    expect(parts.composer.readOnly).toBe(true);
    expect(parts.stripTitle.textContent).toBe('Click to use this window');
  });

  it('nothing counts for the show wait after the wake, then keys and buttons go live with no press', () => {
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS - 1;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS - 1);
    expect(gate.live()).toBe(false);
    t += 1;
    vi.advanceTimersByTime(1);
    expect(gate.live()).toBe(true);
    expect(parts.composer.readOnly).toBe(false);
    expect(parts.stripTitle.textContent).toBe('You can use this window now');
    expect(parts.shell.dataset.swLive).toBe('true');
  });

  it('a second press inside the wait does nothing, and a press after it acts once', () => {
    press(parts.deny);
    t += 100;
    expect(press(parts.deny).click.propagationStopped).toBe(true);
    expect(parts.stopped).toBe(0);
    t += DEFAULT_SHOW_WAIT_MS;
    press(parts.deny);
    expect(parts.stopped).toBe(100);
  });

  it('a held press longer than the wait does not act: its pointerdown was the wake, so its release is swallowed', () => {
    // the button goes down on a held window (the wake), is held past the wait, and is released on the same control
    dispatch(parts.deny, new FakeEvent('pointerdown', { detail: 1 }));
    dispatch(parts.deny, new FakeEvent('mousedown', { detail: 1 }));
    t += DEFAULT_SHOW_WAIT_MS + 300;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS + 300);
    expect(gate.live()).toBe(true);
    dispatch(parts.deny, new FakeEvent('mouseup', { detail: 1 }));
    const up = dispatch(parts.deny, new FakeEvent('click', { detail: 1 }));
    expect(up.propagationStopped).toBe(true);
    expect(parts.stopped).toBe(0);
  });

  it('a double click acts on neither click when the first was the wake (the second comes inside the double-click time)', () => {
    press(parts.deny, 1); // the wake
    t += 100;
    const second = dispatch(parts.deny, new FakeEvent('pointerdown', { detail: 2 }));
    expect(second.propagationStopped).toBe(true);
    press(parts.deny, 1);
    expect(parts.stopped).toBe(0);
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    t += DEFAULT_SHOW_WAIT_MS;
    press(parts.deny, 1);
    expect(parts.stopped).toBe(100);
  });

  it('a key never wakes a held window, Enter included; a Tab from the page takes the strip (M5), and a Tab inside the page is let through', () => {
    const enter = dispatch(parts.composer, new FakeEvent('keydown', { key: 'Enter' }));
    expect(enter.propagationStopped).toBe(true);
    expect(dispatch(parts.strip, new FakeEvent('keydown', { key: 'Enter' })).propagationStopped).toBe(true);
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: 'Tab' })).propagationStopped).toBe(true);
    expect(parts.strip.focused).toBe(true);
    (parts.doc as unknown as { activeElement: FakeNode }).activeElement = parts.composer;
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: 'Tab' })).propagationStopped).toBe(false);
    expect(gate.live()).toBe(false);
  });

  it('a keyboard Space on the strip wakes it through its click, and Enter never does', () => {
    expect(dispatch(parts.strip, new FakeEvent('keydown', { key: ' ' })).propagationStopped).toBe(false);
    dispatch(parts.strip, new FakeEvent('click', { detail: 0 }));
    expect(parts.strip.dataset.state).toBe('held');
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    expect(gate.live()).toBe(true);
  });

  it('a keyboard activation (detail 0) acts only when live', () => {
    dispatch(parts.deny, new FakeEvent('click', { detail: 0 }));
    expect(parts.stopped).toBe(0);
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    dispatch(parts.deny, new FakeEvent('click', { detail: 0 }));
    expect(parts.stopped).toBe(100);
  });

  it('Open in Gnomon counts on the very first press, once per double click', () => {
    const first = press(parts.openMain, 1);
    expect(first.click.propagationStopped).toBe(false);
    expect(parts.stopped).toBe(10000);
    const second = press(parts.openMain, 2);
    expect(second.click.propagationStopped).toBe(true);
    expect(parts.stopped).toBe(10000);
  });

  it('Open in Gnomon needs the connection', () => {
    gate.setConnected(false);
    press(parts.openMain, 1);
    expect(parts.stopped).toBe(0);
  });

  it('the composer takes no focus and no caret from the waking press, and its mousedown goes with the press', () => {
    const down = dispatch(parts.composer, new FakeEvent('pointerdown', { detail: 1 }));
    expect(down.propagationStopped).toBe(true);
    expect(dispatch(parts.composer, new FakeEvent('mousedown', { detail: 1 })).propagationStopped).toBe(true);
    expect(parts.composer.focused).toBe(false);
  });

  it('the shell shortcuts do nothing in the small window, live or not', () => {
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: 'k', metaKey: true })).propagationStopped).toBe(true);
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: 'Tab', shiftKey: true })).propagationStopped).toBe(false); // M5: ⇧Tab is not blocked by the gate; the composer ignores it here
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: 'n', metaKey: true })).propagationStopped).toBe(true);
  });

  it('ended: the strip and composer say so, and Stop is off', () => {
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    gate.setEnded(true);
    expect(parts.stripTitle.textContent).toBe('This session has ended');
    expect(parts.composer.placeholder).toBe('This session has ended');
    expect(parts.stop.getAttribute('aria-disabled')).toBe('true');
    expect(parts.composer.readOnly).toBe(true);
  });

  it('disconnected: the strip and composer say Not connected, and a reconnect holds the window again', () => {
    gate.setConnected(false);
    expect(parts.stripTitle.textContent).toBe('Not connected to Gnomon');
    expect(parts.strip.getAttribute('aria-disabled')).toBe('true');
    gate.setConnected(true);
    expect(gate.live()).toBe(false);
    expect(parts.stripTitle.textContent).toBe('Click to use this window');
  });

  it('a raise, even of the same session, runs the wait again: presses inside it do not wake', () => {
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    expect(gate.live()).toBe(true);
    (parts.doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false; // an idle window: not in use (M2), so the raise runs its wait
    gate.raised();
    expect(gate.live()).toBe(false);
    t += 100;
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    expect(gate.live()).toBe(false); // the press inside the wait did not wake it
  });

  it('a swap holds the window again, names the new session and says the opening line once', () => {
    press(parts.deny);
    t += DEFAULT_SHOW_WAIT_MS;
    vi.advanceTimersByTime(DEFAULT_SHOW_WAIT_MS);
    gate.swapped({ hsid: OTHER, openedAt: FIRST.openedAt + 60_000, mark: FIRST.mark, appIdentifier: 'com.example.tideboard', showWait: DEFAULT_SHOW_WAIT_MS }, false);
    expect(gate.hsid).toBe(OTHER);
    expect(gate.live()).toBe(false);
    expect(parts.stripMeta.textContent).toBe('com.example.tideboard opened it at ' + new Date(FIRST.openedAt + 60_000).toTimeString().slice(0, 5));
    expect(gate.spoken).toBe('Checkout rounding, opened by com.example.tideboard. Not in use yet.');
    expect(parts.say.textContent).toBe(gate.spoken);
  });

  it('a keyboard show takes keyboard focus to the strip, and nothing counts before the gate opens', () => {
    gate.swapped({ hsid: OTHER, openedAt: FIRST.openedAt, mark: FIRST.mark, appIdentifier: null, showWait: DEFAULT_SHOW_WAIT_MS }, true);
    expect(parts.strip.focused).toBe(true);
    expect(dispatch(parts.deny, new FakeEvent('keydown', { key: 'Enter' })).propagationStopped).toBe(true);
  });

  it('planShow: a window in use (typing, a draft or a card being answered) is never swapped', () => {
    expect(gate.planShow(OTHER)).toEqual({ answer: 'shown', swap: true });
    expect(gate.planShow(HSID)).toEqual({ answer: 'shown', swap: false });
    parts.composer.value = 'a draft';
    expect(gate.planShow(OTHER)).toEqual({ answer: 'in-use', swap: false });
    parts.composer.value = '';
  });

  it('the opening line names the title and the app, and falls back to plain words', () => {
    expect(openingLine('Checkout rounding', 'com.example.tideboard')).toBe('Checkout rounding, opened by com.example.tideboard. Not in use yet.');
    expect(openingLine('', null)).toBe('This session, opened by an app. Not in use yet.');
  });
  it('release: once the strip is passed the gate lets go of the window, and a pending edge does not paint it held again', () => {
    press(parts.composer); // the first press wakes the window (swallowed): a live edge is pending
    expect(parts.composer.readOnly).toBe(true);
    gate.release();
    expect(parts.composer.readOnly).toBe(false);
    expect(parts.shell.dataset.swLive).toBeUndefined();
    expect(parts.strip.hasAttribute('aria-disabled')).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(parts.composer.readOnly).toBe(false);
    expect(parts.shell.dataset.swLive).toBeUndefined();
  });
});

describe('M2 M4 M5 M9 N1: Tab, the backtick, Space on Open in Gnomon, and a show that changes the whole session', () => {
  let t = 20_000;
  let parts: Parts;
  let gate: SessionGate;
  const now = (): number => t;
  const mk = (): void => {
    const doc = new FakeNode('document');
    const shell = new FakeNode('div');
    doc.append(shell);
    (doc as unknown as { body: FakeNode }).body = shell;
    (doc as unknown as { activeElement: FakeNode }).activeElement = shell;
    (doc as unknown as { hasFocus: () => boolean }).hasFocus = () => true;
    const strip = new FakeNode('button');
    const stripTitle = new FakeNode('span');
    const stripMeta = new FakeNode('span');
    strip.append(stripTitle, stripMeta);
    const stop = new FakeNode('button');
    const composer = new FakeNode('textarea');
    const say = new FakeNode('p');
    const card = new FakeNode('section');
    const openMain = new FakeNode('button');
    openMain.setAttribute('data-open-main', '');
    openMain.dataset.cardId = 'card:1';
    const deny = new FakeNode('button');
    deny.setAttribute('data-decision', 'deny');
    card.append(openMain, deny);
    shell.append(strip, stop, composer, card, say);
    parts = { doc, shell, strip, stripTitle, stripMeta, stop, composer, say, card, openMain, deny, stopped: 0 };
    installPressGate(doc as unknown as Document, (k, e) => gate.decide(k, e));
    gate = mountSessionGate({
      doc: doc as unknown as Document,
      shell: shell as unknown as HTMLElement,
      strip: strip as unknown as HTMLButtonElement,
      stripTitle: stripTitle as unknown as HTMLElement,
      stripMeta: stripMeta as unknown as HTMLElement,
      stop: stop as unknown as HTMLElement,
      composer: composer as unknown as HTMLTextAreaElement,
      say: say as unknown as HTMLElement,
      now,
      titleOf: () => 'Checkout rounding',
      first: FIRST,
      connected: true,
    });
  };
  const wake = (): void => {
    dispatch(parts.deny, new FakeEvent('pointerdown', { detail: 1 }));
    dispatch(parts.deny, new FakeEvent('mouseup', { detail: 1 }));
    dispatch(parts.deny, new FakeEvent('click', { detail: 1 }));
  };
  const live = (ms = DEFAULT_SHOW_WAIT_MS): void => {
    t += ms;
    vi.advanceTimersByTime(ms);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    t = 20_000;
    mk();
  });
  afterEach(() => vi.useRealTimers());

  it('M5: a Tab while held with focus on the page moves focus to the strip, and the page does not take it', () => {
    const tab = dispatch(parts.composer, new FakeEvent('keydown', { key: 'Tab' }));
    expect(tab.defaultPrevented).toBe(true);
    expect(parts.strip.focused).toBe(true);
  });

  it('M5: ⇧Tab is not a shortcut the gate blocks once live (the composer does not cycle the run mode here)', () => {
    wake();
    live();
    const e = new FakeEvent('keydown', { key: 'Tab', shiftKey: true });
    expect(dispatch(parts.composer, e).propagationStopped).toBe(false);
  });

  it('M9: a bare backtick (the microphone toggle) does nothing unless the target is a text field', () => {
    wake();
    live();
    expect(dispatch(parts.deny, new FakeEvent('keydown', { key: '`' })).propagationStopped).toBe(true);
    expect(dispatch(parts.composer, new FakeEvent('keydown', { key: '`' })).propagationStopped).toBe(false);
  });

  it('N1: a focused Open in Gnomon takes Space while held (never Enter, never a repeat)', () => {
    const space = dispatch(parts.openMain, new FakeEvent('keydown', { key: ' ' }));
    expect(space.propagationStopped).toBe(false);
    expect(dispatch(parts.openMain, new FakeEvent('keydown', { key: 'Enter' })).propagationStopped).toBe(true);
    expect(dispatch(parts.openMain, new FakeEvent('keydown', { key: ' ', repeat: true } as Partial<FakeEvent>)).propagationStopped).toBe(true);
  });

  it('M4: a show that is not the first (the window is woken) keeps the wait it has; a show before the first press takes its own', () => {
    const next = { ...FIRST, hsid: OTHER, showWait: 800 };
    gate.marked(next);
    wake();
    live(DEFAULT_SHOW_WAIT_MS);
    expect(gate.live()).toBe(false);
    live(300);
    expect(gate.live()).toBe(true);
  });

  it('M4: a same-session show names the app, moves the open time, and says the opening line', () => {
    gate.marked({ ...FIRST, appIdentifier: 'com.example.tideboard', openedAt: FIRST.openedAt + 5_000 });
    expect(parts.say.textContent).toBe('Checkout rounding, opened by com.example.tideboard. Not in use yet.');
    expect(parts.stripMeta.textContent).toContain('com.example.tideboard opened it at');
  });

  it('M2: the in-use facts are the draft and the typing only; the window being focused is read from the page, not from listeners', () => {
    parts.composer.value = 'a draft';
    expect(gate.planShow(OTHER)).toEqual({ answer: 'in-use', swap: false });
    parts.composer.value = '';
    expect(gate.planShow(OTHER)).toEqual({ answer: 'shown', swap: true });
  });
});

describe('the source of the gate', () => {
  it('builds no HTML from text, and reaches no widening, pairing or revoke ask', () => {
    const src = readFileSync(new URL('../src/ui/session-window.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    expect(src).not.toMatch(/'settings\.set'|'pair\.open'|'revoke'/);
  });
});

describe('press gate: F3 (a held press and its click), F4 (a card being answered), F5 (a reconnect), F9 (held marks), F10 (typing), F11 (a double click)', () => {
  let t = 0;
  let deny: FakeNode;
  let stopped: number;
  let shell: FakeNode;
  let doc: FakeNode;
  let composer: FakeNode;
  let gate: SessionGate;
  const now = (): number => t;
  const OTHER_SESSION = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAW';

  function build(): void {
    doc = new FakeNode('document');
    shell = new FakeNode('div');
    shell.setAttribute('id', 'gnomon');
    doc.append(shell);
    (doc as unknown as { body: FakeNode; hasFocus: () => boolean; activeElement: FakeNode }).body = shell;
    (doc as unknown as { hasFocus: () => boolean }).hasFocus = () => true;
    (doc as unknown as { activeElement: FakeNode }).activeElement = shell;
    const strip = new FakeNode('button');
    const stripTitle = new FakeNode('span');
    const stripMeta = new FakeNode('span');
    strip.append(stripTitle, stripMeta);
    const stop = new FakeNode('button');
    composer = new FakeNode('textarea');
    const say = new FakeNode('p');
    const card = new FakeNode('section');
    deny = new FakeNode('button');
    deny.setAttribute('data-decision', 'deny');
    card.append(deny);
    shell.append(strip, stop, composer, card, say);
    stopped = 0;
    gate = mountSessionGate({
      doc: doc as unknown as Document,
      shell: shell as unknown as HTMLElement,
      strip: strip as unknown as HTMLButtonElement,
      stripTitle: stripTitle as unknown as HTMLElement,
      stripMeta: stripMeta as unknown as HTMLElement,
      stop: stop as unknown as HTMLElement,
      composer: composer as unknown as HTMLTextAreaElement,
      say: say as unknown as HTMLElement,
      now,
      titleOf: () => 'Checkout rounding',
      first: FIRST,
      connected: true,
    });
    installPressGate(doc as unknown as Document, (k, e) => gate.decide(k, e));
    deny.addEventListener('click', () => (stopped += 1));
  }

  /** a pointer's press: its pointerdown (the event returned), the pointer-up, and mouse up for a mouse */
  const pointer = (id: number, type: 'mouse' | 'touch', detail = 1): FakeEvent => dispatch(deny, new FakeEvent('pointerdown', { detail, pointerId: id, pointerType: type } as unknown as Partial<FakeEvent>));
  const up = (id: number, type: 'mouse' | 'touch'): void => {
    dispatch(deny, new FakeEvent('pointerup', { pointerId: id, pointerType: type } as unknown as Partial<FakeEvent>));
    if (type === 'mouse') dispatch(deny, new FakeEvent('mouseup', { detail: 1 }));
  };
  const click = (detail: number): FakeEvent => dispatch(deny, new FakeEvent('click', { detail }));
  const key = (k: string): void => {
    dispatch(deny, new FakeEvent('keydown', { key: k }));
  };
  /** wakes the window with a press on Deny, then waits past the show wait: the next press counts */
  const wakeAndWait = (): void => {
    pointer(1, 'mouse');
    up(1, 'mouse');
    click(1);
    t += 600;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    t = 10_000;
    build();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('F3: a mouse press refused for the wake, then a key down before the release: its click does not act', () => {
    pointer(1, 'mouse');
    key('Shift');
    up(1, 'mouse');
    expect(click(1).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
  });

  it('F3: a refused press, then a key held and released, then the click: still refused', () => {
    pointer(1, 'mouse');
    key('Control');
    key('Control');
    up(1, 'mouse');
    expect(click(1).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
  });

  it('F3: a refused touch, then its click: refused; the next counted touch clicks normally', () => {
    pointer(2, 'touch');
    up(2, 'touch');
    expect(click(1).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
    t += 600;
    expect(pointer(3, 'touch').propagationStopped).toBe(false);
    up(3, 'touch');
    expect(click(1).propagationStopped).toBe(false);
    expect(stopped).toBe(1);
  });

  it('F3: a second pointer down while a first is refused: neither press acts', () => {
    pointer(2, 'touch');
    up(2, 'touch');
    pointer(3, 'touch');
    up(3, 'touch');
    expect(click(1).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
  });

  it('F3: a keyboard activation (no pointer, detail 0) is judged by the window, not by a held press before it', () => {
    pointer(1, 'mouse');
    up(1, 'mouse');
    t += 600;
    key('Enter');
    expect(click(0).propagationStopped).toBe(false);
    expect(stopped).toBe(1);
  });

  it('F4: a press on a card key is not in use by itself; a card being answered is, and only until its request settles', () => {
    (doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
    wakeAndWait();
    expect(pointer(1, 'mouse').propagationStopped).toBe(false);
    up(1, 'mouse');
    click(1);
    expect(stopped).toBe(1);
    expect(gate.planShow(OTHER_SESSION)).toEqual({ answer: 'shown', swap: true });
    gate.answering(true);
    expect(gate.planShow(OTHER_SESSION)).toEqual({ answer: 'in-use', swap: false });
    gate.answering(false);
    expect(gate.planShow(OTHER_SESSION)).toEqual({ answer: 'shown', swap: true });
  });

  it('F5: a reconnect drops the approving mark: the kernel unbound the window, so no key may approve there', () => {
    gate.swapped({ ...FIRST, mark: { openedByApp: true, appWindowApprove: true } }, false);
    expect(gate.mark).toEqual({ openedByApp: true, appWindowApprove: true });
    gate.setConnected(false);
    gate.setConnected(true);
    expect(gate.mark).toEqual({ openedByApp: true, appWindowApprove: false });
  });

  it('F10: text the page itself dispatches into the composer is not typing: a window with no focus stays out of use', () => {
    (doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
    const fake = new FakeEvent('input');
    dispatch(composer, fake);
    expect(gate.planShow(OTHER_SESSION)).toEqual({ answer: 'shown', swap: true });
    dispatch(composer, Object.assign(new FakeEvent('input'), { isTrusted: true }) as unknown as FakeEvent);
    expect(gate.planShow(OTHER_SESSION)).toEqual({ answer: 'in-use', swap: false });
  });

  it('F11: a double click is refused only inside the double-click time of the press that woke the window; on a live window a second click on a decision key is still refused (one approval), and text is not', () => {
    pointer(1, 'mouse');
    up(1, 'mouse');
    t += 100;
    expect(pointer(1, 'mouse', 2).propagationStopped).toBe(true); // the second click of the waking double click
    t += 600;
    expect(pointer(1, 'mouse', 2).propagationStopped).toBe(true); // a second click on the Deny key does not decide twice
    up(1, 'mouse');
    expect(click(2).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
    // a second click on the composer (word selection) counts on the live window
    const text = dispatch(composer, new FakeEvent('pointerdown', { detail: 2, pointerId: 1, pointerType: 'mouse' } as unknown as Partial<FakeEvent>));
    expect(text.propagationStopped).toBe(false);
  });

  it('W1: a keyboard activation (no count, detail 0) does not release a refused mouse press: its release still does not act', () => {
    pointer(1, 'mouse'); // the wake, refused
    click(0); // Space on the strip, with the strip focused
    up(1, 'mouse');
    expect(click(1).propagationStopped).toBe(true);
    expect(stopped).toBe(0);
  });

  it('W4: a refused touch that is cancelled (pointercancel) does not hold the next real tap', () => {
    pointer(2, 'touch');
    dispatch(deny, new FakeEvent('pointercancel', { pointerId: 2, pointerType: 'touch' } as unknown as Partial<FakeEvent>));
    t += 600;
    pointer(3, 'touch');
    up(3, 'touch');
    expect(click(1).propagationStopped).toBe(false);
    expect(stopped).toBe(1);
  });

  it('F9: a held mark gives back the aria-disabled it had before (a key that is disabled for its own reason keeps it)', () => {
    const k = new FakeNode('button');
    k.setAttribute('aria-disabled', 'true');
    markHeld(k as unknown as HTMLElement, true);
    markHeld(k as unknown as HTMLElement, false);
    expect(k.getAttribute('aria-disabled')).toBe('true');
    const plain = new FakeNode('button');
    markHeld(plain as unknown as HTMLElement, true);
    markHeld(plain as unknown as HTMLElement, false);
    expect(plain.getAttribute('aria-disabled')).toBeNull();
  });
});
