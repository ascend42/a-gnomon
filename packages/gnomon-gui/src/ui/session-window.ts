/**
 * @symbol #gui
 *
 * #gui small session window, the page's gate and strip (design 4b; screen F of connected-apps-screens-2026-12-25.md).
 * The small window is the main app in session mode (ui/app.ts main): its head, transcript, cards, composer and feed
 * are the main app's own. This module adds the parts only the small window has, and the one press gate of the page:
 *
 *  - the strip ("<identifier> opened it at 14:06") and the spoken opening line (once per show, never takes focus);
 *  - installPressGate: ONE capture listener on the document for pointer presses, clicks and keys. A press it refuses is
 *    stopped before any control sees it, and its mouse and click events go with it. The rules are in core/session-window.ts.
 *  - the session gate (mountSessionGate): the held, armed and live state of the small window, its wake and its edges.
 *
 * Nothing here builds a card, a transcript or a control: the caller's parts are drawn once, by the main app. Text is
 * set with textContent only.
 */
import {
  DEFAULT_SHOW_WAIT_MS,
  DOUBLE_CLICK_MS,
  inUse,
  openMainCounts,
  planShow,
  SessionPressGate,
  sessionShortcutOf,
  type ShowPlan,
  type UseFacts,
  type WindowMark,
} from '../core/session-window.js';

/**
 * M3: the keys that approve, answer or reveal a decision: held (aria-disabled) while presses are refused. The stack's
 * copies are held too, because the main window's strip and raise hold them (ui/app.ts paintArmed). Open in Gnomon is never held.
 */
export const HELD_KEYS = ['#pinned', '#stack'].flatMap((zone) => [`${zone} [data-decision]`, `${zone} [data-always-fold]`, `${zone} [data-reset-review]`, `${zone} [data-file-review]`]).join(', ');
const HELD_COMPOSER_KEYS = '#composer-send, #composer-tall';
/** the keys that decide, answer or reveal a card: a double click never decides twice */
const DECISION_ZONES = ['[data-decision]', '[data-always-fold]', '[data-reset-review]', '[data-file-review]'] as const;

/**
 * M3: a key that is held (aria-disabled and data-sw-held) or released. Release gives back the aria-disabled the key had
 * before it was held (data-sw-prev, F9): a key disabled for its own reason (an incomplete answer, a busy key) keeps it.
 */
export function markHeld(el: HTMLElement, held: boolean): void {
  if (held) {
    if (!el.hasAttribute('data-sw-held')) el.setAttribute('data-sw-prev', el.getAttribute('aria-disabled') ?? NO_PREV);
    el.setAttribute('aria-disabled', 'true');
    el.setAttribute('data-sw-held', '');
  } else if (el.hasAttribute('data-sw-held')) {
    const prev = el.getAttribute('data-sw-prev') ?? NO_PREV;
    if (prev === NO_PREV) el.removeAttribute('aria-disabled');
    else el.setAttribute('aria-disabled', prev);
    el.removeAttribute('data-sw-held');
    el.removeAttribute('data-sw-prev');
  }
}
/** The data-sw-prev value of a key that had no aria-disabled before it was held. */
const NO_PREV = 'none';

/** Local HH:MM for "opened it at". */
export function clockText(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What the small window shows: the session, when and by whom it was opened, the mark, and the show wait (ms). */
export interface SessionSwap {
  hsid: string;
  openedAt: number;
  mark: WindowMark;
  /** the app's verified identifier, when a show named it; null until then ("An app") */
  appIdentifier: string | null;
  /** the show wait in ms for this show (core showWaitOf) */
  showWait: number;
}

/** The spoken opening line, once per show: the title, who opened it, and that nothing is in use yet. */
export function openingLine(title: string, appIdentifier: string | null): string {
  return `${title || 'This session'}, opened by ${appIdentifier ?? 'an app'}. Not in use yet.`;
}

/** The kind of event the page's press gate decides: a pointer press (pointerdown), a click, or a key. */
export type PressKind = 'pointerdown' | 'click' | 'key';

/** The page's last pointer press: when, where, and its count (for the click count below). */
let lastPress: { t: number; x: number; y: number; n: number } | null = null;

/**
 * The click count of a pointer press: the event's own detail, or this page's count of presses in one place within the
 * double-click time when the event carries none (a pointerdown's detail is not always its click count). Both windows use it.
 */
export function pressCountOf(e: PointerEvent): number {
  const t = Date.now();
  const near = lastPress !== null && t - lastPress.t < DOUBLE_CLICK_MS && Math.abs(lastPress.x - (e.clientX ?? NaN)) < 5 && Math.abs(lastPress.y - (e.clientY ?? NaN)) < 5;
  const n = near ? lastPress!.n + 1 : 1;
  lastPress = { t, x: e.clientX ?? NaN, y: e.clientY ?? NaN, n };
  return Math.max(e.detail ?? 0, n);
}

/**
 * The page's one press gate, in the capture phase on the document. `decide` says whether an event counts; a refused
 * event is stopped before any control sees it. A pointer press that is refused takes its mouse, pointer-up and click
 * events with it, until its click: a key, another press or a finger in between does not release it (F3). Only the click
 * that ends the refused press, or a counted mouse press (one mouse, one press at a time), clears it. A click with no
 * pointer (a keyboard activation, detail 0) is judged by `decide` as before.
 */
export function installPressGate(doc: Document, decide: (kind: PressKind, e: Event) => boolean): void {
  // the pointers refused at their press and not yet clicked (a touch can have one per finger, a mouse one at most)
  const refused = new Set<number>();
  const stop = (e: Event): void => {
    e.stopPropagation();
    e.preventDefault();
  };
  doc.addEventListener(
    'pointerdown',
    (e) => {
      const pe = e as PointerEvent;
      const id = pe.pointerId ?? 0;
      if (decide('pointerdown', e)) {
        if (pe.pointerType === 'mouse') refused.clear();
        refused.delete(id);
        return;
      }
      refused.add(id);
      stop(e);
    },
    { capture: true },
  );
  doc.addEventListener(
    'pointerup',
    (e) => {
      if (refused.has((e as PointerEvent).pointerId ?? 0)) stop(e);
    },
    { capture: true },
  );
  // W4: a press the browser cancels (a touch that scrolls away) has no click: its refusal ends with it
  doc.addEventListener('pointercancel', (e) => void refused.delete((e as PointerEvent).pointerId ?? 0), { capture: true });
  for (const type of ['mousedown', 'mouseup']) {
    doc.addEventListener(type, (e) => {
      if (refused.size > 0) stop(e);
    }, { capture: true });
  }
  doc.addEventListener(
    'click',
    (e) => {
      // a click with a count is the end of a pointer press: refused when any press before it was refused (fail closed)
      const detail = (e as MouseEvent).detail ?? 0;
      const held = refused.size > 0 && detail > 0;
      // W1: only a click that counts as a pointer click ends the refused presses (a keyboard activation has no press)
      if (detail > 0) refused.clear();
      if (held || !decide('click', e)) stop(e);
    },
    { capture: true },
  );
  doc.addEventListener(
    'keydown',
    (e) => {
      if (!decide('key', e)) stop(e);
    },
    { capture: true },
  );
}

/** The parts of the page the session gate draws (all owned by the main app's markup). */
export interface SessionGateOptions {
  doc: Document;
  /** the page's shell: `data-sw-live` says whether the window is live (CSS draws the held keys) */
  shell: HTMLElement;
  /** after each paint of the gate's parts: the page draws the marks it owns on the same keys (the main window's raise) */
  onPaint?: () => void;
  strip: HTMLButtonElement;
  stripTitle: HTMLElement;
  stripMeta: HTMLElement;
  stop: HTMLElement;
  composer: HTMLTextAreaElement;
  /** the polite status region of the page: the spoken opening line goes here */
  say: HTMLElement;
  now: () => number;
  /** the session's title, for the spoken line */
  titleOf: (hsid: string) => string;
  /** the first session (the launch's), held */
  first: SessionSwap;
  /** whether the page has a connection to Gnomon now */
  connected: boolean;
}

/** The small window's gate: what it shows, when its keys and buttons go live, and the rules of a show. */
export interface SessionGate {
  /** the session the window shows now */
  readonly hsid: string;
  /** the mark of the window: opened by an app, and whether approving here is allowed */
  readonly mark: WindowMark;
  /** the page's decision for one event; true when it counts */
  decide(kind: PressKind, e: Event): boolean;
  /** whether keys and buttons count now: connected, woken, and the wait has passed */
  live(): boolean;
  /** the window's parts follow the state: the strip, Stop, the composer, and the held look of the keys */
  paint(): void;
  /** the connection changed: a reconnect holds the window again */
  setConnected(v: boolean): void;
  /** the session has ended: the strip and composer say so, and Stop is off */
  setEnded(v: boolean): void;
  /** the window now shows `next`: held again, the spoken line once, the strip takes keyboard focus when keyboard is true */
  swapped(next: SessionSwap, keyboard: boolean): void;
  /** the kernel raised this window (every raise, even of the same session): presses inside the wait do not wake it */
  raised(): void;
  /** a show for the session the window already shows: no swap; the whole show takes effect (mark, name, open time), and the wait is its own until the window is woken */
  marked(next: SessionSwap): void;
  /** the page's answer to a show for `target` (the use facts are the window's own) */
  planShow(target: string): ShowPlan;
  /** a card's answer is being sent (on) or has settled (off): a card being answered is in use until then (F4) */
  answering(on: boolean): void;
  /** the gate is passed (the main window's strip after the first press that counts): its edge is cancelled, its marks and the composer's are let go, and its own listeners are removed */
  release(): void;
  /** the spoken line of the current show */
  readonly spoken: string;
  /** the window's first opening line, said once when it is mounted */
  announce(): void;
}

/**
 * The session gate: one object for the small window's held, armed and live states. The page's press gate calls `decide`;
 * the page's parts call `paint`, `swapped`, `raised` and `setConnected` as the state changes.
 */
export function mountSessionGate(o: SessionGateOptions): SessionGate {
  const doc = o.doc;
  let session = o.first;
  let connected = o.connected;
  let ended = false;
  let gate = new SessionPressGate('held', o.now(), session.showWait);
  let quietUntil = 0;
  let edge: ReturnType<typeof setTimeout> | null = null;
  let typing = false;
  let openSpace = false;
  // a card being answered: set only while its request is out (answering), cleared when it settles (F4)
  let pressed = false;
  // when the press that woke the window was counted (F11: only its own double click is refused)
  let wokeAt = -Infinity;
  let spoken = '';

  const now = (): number => o.now();
  const live = (): boolean => connected && gate.live(now());

  const paint = (): void => {
    const on = live();
    o.shell.dataset.swLive = String(on);
    o.stripTitle.textContent = !connected ? 'Not connected to Gnomon' : ended ? 'This session has ended' : on ? 'You can use this window now' : 'Click to use this window';
    o.stripMeta.textContent = `${session.appIdentifier ?? 'An app'} opened it at ${clockText(session.openedAt)}`;
    o.strip.dataset.state = !connected ? 'off' : ended ? 'ended' : on ? 'live' : 'held';
    o.strip.setAttribute('aria-disabled', String(!connected));
    o.stop.setAttribute('aria-disabled', String(!on || ended));
    o.composer.readOnly = !on || ended;
    o.composer.placeholder = ended ? 'This session has ended' : !connected ? 'Not connected to Gnomon' : 'Reply…';
    // M3: the keys that approve or answer look held (aria-disabled, data-sw-held) until the window is live; Open in Gnomon is never held
    for (const el of o.shell.querySelectorAll<HTMLElement>(HELD_KEYS)) markHeld(el, !on);
    for (const el of o.shell.querySelectorAll<HTMLElement>(HELD_COMPOSER_KEYS)) markHeld(el, !on || ended);
    o.onPaint?.();
  };

  // the edge: keys and buttons turn live at liveAt with no press; only attributes change, nothing moves
  const scheduleEdge = (): void => {
    if (edge !== null) clearTimeout(edge);
    edge = null;
    const at = gate.liveAt;
    if (at === null) return;
    edge = setTimeout(() => {
      edge = null;
      paint();
    }, Math.max(0, at - now()));
  };

  // a press that reaches the window: the first wakes it (refused), a press inside the wait is refused, then it counts
  const press = (detail: number): boolean => {
    if (!connected) return false;
    const t = now();
    // the second click of the double click that woke the window never counts; a later double click on the live window does
    if (detail >= 2 && t - wokeAt < DOUBLE_CLICK_MS) return false;
    if (t < quietUntil) {
      paint();
      return false;
    }
    const out = gate.press(t);
    if (out === 'wake') {
      wokeAt = t;
      scheduleEdge();
    }
    paint();
    return out === 'count';
  };

  const onStrip = (target: Element | null): boolean => !!target && o.strip.contains(target);
  const onOpenMain = (target: Element | null): boolean => !!target?.closest?.('[data-open-main]');
  const isText = (target: Element | null): boolean => ['TEXTAREA', 'INPUT'].includes(((target as { tagName?: string } | null)?.tagName ?? '').toUpperCase());
  // the facts a show is decided on: the page has focus and the window is woken (not merely a page that is open), a draft, typing, a card answered
  const useFacts = (): UseFacts => ({ active: gate.woken && doc.hasFocus(), draft: o.composer.value.trim() !== '', cardPressed: pressed, typing });

  const decide = (kind: PressKind, e: Event): boolean => {
    const target = e.target as Element | null;
    // the Reconnect overlay of a dropped connection is the one place a press counts with no connection
    if (target?.closest?.('#reconnect')) return kind !== 'key' || sessionShortcutOf(e as KeyboardEvent) === false;
    if (kind === 'key') {
      const k = e as KeyboardEvent;
      if (sessionShortcutOf(k)) return false;
      openSpace = false;
      // M5: a Tab with no focus in the page takes the strip, so a held window is reachable from the keyboard
      if (k.key === 'Tab') {
        if (!live() && doc.activeElement === doc.body) {
          k.preventDefault();
          o.strip.focus();
          return false;
        }
        return true;
      }
      // M9: a bare backtick is the microphone toggle of the whole app, so here it counts only in a text field
      if (k.key === '`' && !k.metaKey && !k.ctrlKey && !k.altKey && !isText(target)) return false;
      // N1: a focused Open in Gnomon takes Space while held (never Enter, never a held key)
      if (onOpenMain(target)) {
        if (k.key === ' ' && !k.repeat) {
          openSpace = true;
          return true;
        }
        return live();
      }
      // Space on the strip wakes it through its click (the keyboard wake); every other key waits for the live window
      if (onStrip(target) && k.key === ' ') return true;
      return live();
    }
    if (kind === 'pointerdown') {
      const detail = pressCountOf(e as PointerEvent);
      // Open in Gnomon: the first press works, once per double click (its request needs only the connection)
      if (target?.closest?.('[data-open-main]')) return openMainCounts(detail, connected);
      // F11: a second click of a double click on a decision key is refused (one answer); text and the rest count
      if (detail >= 2 && DECISION_ZONES.some((z) => target?.closest?.(z))) return false;
      return press(detail);
    }
    // a click: a pointer click was decided at its pointerdown; a keyboard activation (detail 0) acts only when live
    const detail = (e as MouseEvent).detail ?? 0;
    if (detail > 0) return true;
    if (openSpace && onOpenMain(target)) {
      openSpace = false;
      return true;
    }
    if (onStrip(target)) {
      press(1);
      return false;
    }
    return live();
  };

  const announce = (): void => {
    spoken = openingLine(o.titleOf(session.hsid), session.appIdentifier);
    o.say.textContent = spoken;
  };

  // typing and focus: the in-use facts of a show (a window the person is in, a draft, typing, a card being answered)
  const listeners = new AbortController();
  // F10: only what the person typed counts; text the page itself dispatches into the composer is not typing
  o.composer.addEventListener('input', (e) => {
    if (e.isTrusted) typing = true;
  }, { signal: listeners.signal });
  o.composer.addEventListener('blur', () => {
    typing = false;
  }, { signal: listeners.signal });
  // what the composer said before the gate: the gate's title and placeholder give way to the page's own on release
  const ownTitle = o.composer.title;
  const ownPlaceholder = o.composer.placeholder;
  o.composer.title = 'Enter sends, Shift+Enter is a newline.';

  paint();
  scheduleEdge();

  return {
    get hsid() {
      return session.hsid;
    },
    get mark() {
      return session.mark;
    },
    get spoken() {
      return spoken;
    },
    decide,
    live,
    paint,
    setConnected(v: boolean) {
      if (v && !connected) {
        // a reconnect holds the window again: the person has to press once more. The kernel unbound the window from its
        // app, so from this reconnect approving here is off until a show says otherwise (F5). While the link was down the
        // approving keys stayed, held (paint), and they go here
        gate = new SessionPressGate('held', now(), session.showWait);
        quietUntil = 0;
        session = { ...session, mark: { ...session.mark, appWindowApprove: false } };
      }
      connected = v;
      scheduleEdge();
      paint();
    },
    setEnded(v: boolean) {
      ended = v;
      paint();
    },
    swapped(next: SessionSwap, keyboard: boolean) {
      session = next;
      gate = new SessionPressGate('held', now(), next.showWait);
      quietUntil = 0;
      announce();
      scheduleEdge();
      paint();
      if (keyboard) o.strip.focus();
    },
    raised() {
      // a raise while the person is in the window (typing, a draft, a card, focus) changes nothing: the composer never goes read-only mid-word
      if (inUse(useFacts())) return paint();
      // every raise runs the wait again: the window is held, and presses inside the wait do not even wake it
      gate = new SessionPressGate('held', now(), session.showWait || DEFAULT_SHOW_WAIT_MS);
      quietUntil = now() + (session.showWait || DEFAULT_SHOW_WAIT_MS);
      scheduleEdge();
      paint();
    },
    marked(next: SessionSwap) {
      session = next;
      // a window not yet woken takes the show's own wait; a woken one keeps the wait it is in
      if (!gate.woken) gate = new SessionPressGate('held', now(), next.showWait);
      announce();
      scheduleEdge();
      paint();
    },
    planShow(target: string): ShowPlan {
      return planShow(session.hsid, target, useFacts(), session.appIdentifier === null);
    },
    answering(on: boolean) {
      pressed = on;
    },
    release() {
      if (edge !== null) clearTimeout(edge);
      edge = null;
      listeners.abort();
      delete o.shell.dataset.swLive;
      o.composer.readOnly = false;
      o.composer.title = ownTitle;
      o.composer.placeholder = ownPlaceholder;
      o.strip.removeAttribute('aria-disabled');
      delete o.strip.dataset.state;
      o.stop.removeAttribute('aria-disabled');
      for (const el of o.shell.querySelectorAll<HTMLElement>(HELD_KEYS)) markHeld(el, false);
      for (const el of o.shell.querySelectorAll<HTMLElement>(HELD_COMPOSER_KEYS)) markHeld(el, false);
    },
    announce,
  };
}
