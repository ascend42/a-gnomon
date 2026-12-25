/**
 * @symbol #gui
 *
 * #gui small session window, the pure rules (design 4b: app-key-design-2026-12-25.md 2.8, 3 and the R1, R3 rules of its
 * Aegis re-check; screen F of connected-apps-screens-2026-12-25.md). No DOM here: the strip and the cards are in
 * ui/session-window.ts, and the wrapper's side is packages/gnomon-wrapper/src/session.rs.
 *
 * What the page decides, and why it is the person's comfort and not the protection: the kernel enforces every one of
 * these again (the in-use answer, the app-window refusal, the mark on the connection). A page check here only keeps a
 * press from doing something the person did not mean.
 *
 *  - Nothing works until a press: a window shown by an app starts "held" and its keys and card buttons are dead.
 *  - The first press wakes the window and is swallowed. Keys go live when the show wait has passed after that press.
 *    Presses inside the wait do nothing, so a double click's second press is refused.
 *  - A pointer click acts only when the press that began it was the one that counted (the pointerdown outcome), and
 *    a click that is the second of a double click never acts. A keyboard activation (no pointer) acts when live.
 *  - "Open in Gnomon" needs only the connection: it works on the first press, and one double click sends one request.
 *  - Every raise runs the wait again: the raised main window ignores presses for it (R3); a raised small window ignores
 *    presses for it, and only then does a press wake it.
 *  - A window is in use when it is active (the person is in it), has a draft, a card being answered, or typing. An
 *    awake window that is no longer active, with no draft and no card pending, may be reused, and is held again.
 *  - The opened-by-an-app mark is kept with the page's resume record. A record without the mark counts as opened by an
 *    app. The small window never asks for widening, pairing, revoking or approving unless appWindowApprove is on.
 */

/** The show wait, the default (500 ms) and the lowest a person may set (warned, 200 ms). */
export const DEFAULT_SHOW_WAIT_MS = 500;
export const SHOW_WAIT_FLOOR_MS = 200;

/** The wait a page uses: the value the kernel sent when it is a whole number of at least the floor, else the default. */
export function showWaitOf(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= SHOW_WAIT_FLOOR_MS ? v : DEFAULT_SHOW_WAIT_MS;
}

/** How a window got into its press state: `held` after a show (a press must wake it), `armed` after a raise of the main window. */
export type GateMode = 'held' | 'armed';

/** A press's outcome: `wake` (swallowed, the window is now awake), `ignored` (inside the wait), or `count`. */
export type PressOutcome = 'wake' | 'ignored' | 'count';

/**
 * The press gate of one window. Time is always passed in (ms, any origin), so the rule is testable without a clock.
 * `woken` is whether a press has reached the window since it was shown; `liveAt` is when its keys and buttons start to count.
 */
export class SessionPressGate {
  readonly #wait: number;
  #woken: boolean;
  #liveAt: number | null;

  constructor(mode: GateMode, now: number, waitMs: number) {
    this.#wait = showWaitOf(waitMs);
    if (mode === 'held') {
      this.#woken = false;
      this.#liveAt = null;
    } else {
      this.#woken = true;
      this.#liveAt = now + this.#wait;
    }
  }

  /** Whether a press has reached the window since it was shown or raised. */
  get woken(): boolean {
    return this.#woken;
  }

  /** The instant keys and buttons start to count, or null while the window is held and not yet woken. */
  get liveAt(): number | null {
    return this.#liveAt;
  }

  /** A press at `now`. The first press of a held window wakes it and is swallowed; a press inside the wait is ignored. */
  press(now: number): PressOutcome {
    if (!this.#woken) {
      this.#woken = true;
      this.#liveAt = now + this.#wait;
      return 'wake';
    }
    if (this.#liveAt !== null && now < this.#liveAt) return 'ignored';
    return 'count';
  }

  /** Keys and buttons are live at `now`: woken, and the wait has passed. A key never wakes a held window. */
  live(now: number): boolean {
    return this.#woken && this.#liveAt !== null && now >= this.#liveAt;
  }
}

/**
 * Whether a pointer click acts. `pressCounted` is the outcome of the pointerdown that began it (a pointer click acts
 * only when that press counted). `detail` is the click count: a second click of a double click never acts. A keyboard
 * activation (detail 0) acts only when the window is live.
 */
export function clickCounts(detail: number, pressCounted: boolean, live: boolean): boolean {
  if (detail === 0) return live;
  return detail === 1 && pressCounted;
}

/** "Open in Gnomon" needs only the connection: it acts on the first press too, and one request per double click. */
export function openMainCounts(detail: number, connected: boolean): boolean {
  return connected && detail <= 1;
}

/** What the page holds at the moment a show arrives. */
export interface UseFacts {
  /** the person is in this window (focus or input inside it) right now */
  active: boolean;
  /** a draft (non-empty composer text) is in the window */
  draft: boolean;
  /** a card in the window is being answered (its request is out, not yet answered) */
  cardPressed: boolean;
  /** the person is typing in the window right now */
  typing: boolean;
}

/** In use: the person is in the window, or it holds a draft, a card being answered, or typing. */
export function inUse(f: UseFacts): boolean {
  return f.active || f.draft || f.cardPressed || f.typing;
}

/** The page's answer to a show: `shown` only once the window shows that session, `in-use` when nothing moved. */
export interface ShowPlan {
  answer: 'shown' | 'in-use';
  /** whether the window must switch to the new session */
  swap: boolean;
}

/**
 * The show decision. A window in use answers `in-use` and keeps what it shows, even for the session it shows: a show
 * never makes a window that the person is typing in read-only. The one exception is the first show after launch
 * (`firstShow`, the window does not yet name its app): for its own session it answers `shown` with no swap, so the app
 * gets its name. Otherwise an idle window shows the same session with no swap, or swaps to the new one (answer shown).
 */
export function planShow(current: string | null, target: string, f: UseFacts, firstShow = false): ShowPlan {
  if (inUse(f) && !(firstShow && current === target)) return { answer: 'in-use', swap: false };
  if (current === target) return { answer: 'shown', swap: false };
  return { answer: 'shown', swap: true };
}

/** What a card offers, in order. `open-main` (Open in Gnomon) replaces Allow and Always, unless approving there is on. */
export type CardAction = 'open-main' | 'allow' | 'always' | 'deny';

/** The mark on a window: it was opened by an app, and whether the person let it approve there. */
export interface WindowMark {
  openedByApp: boolean;
  appWindowApprove: boolean;
}

/** The buttons of a card in this window, in order. Deny is always there, with a card. */
export function cardActions(m: WindowMark): CardAction[] {
  if (!m.openedByApp) return ['allow', 'always', 'deny'];
  return m.appWindowApprove ? ['open-main', 'allow', 'always', 'deny'] : ['open-main', 'deny'];
}

/** The line under a card, shown only when another app opened the window and approving there is off. */
export function cardNoteShown(m: WindowMark): boolean {
  return m.openedByApp && !m.appWindowApprove;
}

/** The one fixed line under a card, when another app opened the window and approving there is off (screen F). */
export const APP_OPENED_CARD_LINE = 'Approve it in Gnomon’s own window: another app opened this one.';

/** The line under a question or an outside-text card (the person answers it, nothing is approved), when approving here is off. */
export const ANSWER_CARD_LINE = 'Answer it in Gnomon’s own window: another app opened this one.';

/** The keys of a press or key, as the page reads them (the shortcut rule below). */
export interface KeyFacts {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * The shortcuts that open a hidden part of the app (palette, new session, Settings, the mode cycle, the board): in the
 * small window they do nothing, whatever the press gate says. ⌘K, ⌘N, ⌘, , ⇧Tab and ⌥B.
 */
export function sessionShortcutOf(k: KeyFacts): boolean {
  const cmd = (k.metaKey || k.ctrlKey) && !k.altKey;
  const low = k.key.toLowerCase();
  if (cmd && !k.shiftKey && (low === 'k' || low === 'n' || k.key === ',')) return true;
  return k.altKey && !k.metaKey && !k.ctrlKey && !k.shiftKey && k.code === 'KeyB';
}

/** What a page asks of the kernel, for the page-side gate. */
export type WindowAsk =
  | 'session.send'
  | 'session.stop'
  | 'card.deny'
  | 'card.open-main'
  | 'card.allow'
  | 'card.always'
  | 'window.open-main'
  | 'window.shown'
  | 'window.in-use'
  | 'settings.set'
  | 'pair.open'
  | 'pair.close'
  | 'revoke';

/** The asks an app-opened window may make. Widening, pairing and revoking are never among them. */
const APP_WINDOW_ASKS: ReadonlySet<WindowAsk> = new Set<WindowAsk>(['session.send', 'session.stop', 'card.deny', 'card.open-main', 'window.open-main', 'window.shown', 'window.in-use']);

/** The approving asks, which an app-opened window may make only when the person let it approve there. */
const APPROVE_ASKS: ReadonlySet<WindowAsk> = new Set<WindowAsk>(['card.allow', 'card.always']);

/**
 * The page-side gate. A window the person opened (not opened by an app) is not limited here: the kernel decides it. An
 * app-opened window gets only the asks above; approving is added only when appWindowApprove is on.
 */
export function askAllowed(ask: WindowAsk, m: WindowMark): boolean {
  if (!m.openedByApp) return true;
  if (APP_WINDOW_ASKS.has(ask)) return true;
  if (APPROVE_ASKS.has(ask)) return m.appWindowApprove;
  return false;
}

/** The key of the page's session-window record in sessionStorage (one per tab). */
export const SESSION_RECORD_KEY = 'gnomon.sessionWindow.v1';

/** The record a session window keeps across a reload: which session it shows, when it was opened, and the mark. */
export interface SessionRecord {
  window: 'session';
  hsid: string;
  /** when the app opened the window (ms); the strip's "opened it at" time, set at the show and never re-read */
  openedAt?: number;
  openedByApp?: boolean;
}

/** The opened-by-an-app mark of a resume record. A record without the mark counts as opened by an app. */
export function openedByAppOf(record: unknown): boolean {
  return !(record !== null && typeof record === 'object' && (record as { openedByApp?: unknown }).openedByApp === false);
}

/** Read the session record; null when there is none or it is not one. */
export function readSessionRecord(raw: string | null): SessionRecord | null {
  if (raw === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object') return null;
  const o = v as { window?: unknown; hsid?: unknown; openedAt?: unknown };
  if (o.window !== 'session' || typeof o.hsid !== 'string') return null;
  const openedAt = typeof o.openedAt === 'number' && Number.isFinite(o.openedAt) ? o.openedAt : undefined;
  return { window: 'session', hsid: o.hsid, openedAt, openedByApp: openedByAppOf(v) };
}

/** The record written when the window shows a session: the mark is written as true, and survives a reload. */
export function sessionRecordFor(hsid: string, openedAt: number): SessionRecord {
  return { window: 'session', hsid, openedAt, openedByApp: true };
}

/**
 * The label over the pinned cards. The count shows only in the small window (F12): the main window of a person with no
 * app says the same words whatever the number of cards.
 */
export function pendingLabelOf(count: number, smallWindow: boolean): string {
  return `Pending in this session${smallWindow && count > 1 ? ` · ${count}` : ''}`;
}

/**
 * Whether a page may use the stale-tab BroadcastChannel of its origin (F7). The wrapper's web views share one data store,
 * so every page of the origin hears it: the session window never takes part (no "attached", no "who", no reaction).
 */
export function staleChannelAllowed(sessionMode: boolean): boolean {
  return !sessionMode;
}

/**
 * Whether a card landing still holds (F13, A2): the person has not moved on. It stops when another session is shown, or
 * when the person has typed since the press (typedSince). The focus alone does not stop it: the composer keeps the focus
 * it had, its usual state.
 */
export function landingHolds(focusedNow: string | null, hsid: string, typedSince: boolean): boolean {
  return focusedNow === hsid && !typedSince;
}

/**
 * The answers of this page that are out (F4, W4). A card being answered is in use while any of them is out: each answer
 * counts when it goes out and uncounts when it settles, so two in flight do not clear each other.
 */
export class AnswersInFlight {
  #n = 0;
  /** an answer goes out: busy after it */
  begin(): boolean {
    this.#n++;
    return this.busy;
  }
  /** an answer settled: busy after it (never below none) */
  end(): boolean {
    this.#n = Math.max(0, this.#n - 1);
    return this.busy;
  }
  get busy(): boolean {
    return this.#n > 0;
  }
}

/**
 * The decisions that do not approve a card: the deny direction, which an app-opened window may send (the kernel's
 * CLICK_DENY_DECISIONS, broker/classes.ts; W3). An app-opened card keeps these keys and drops the approving ones.
 */
export const NON_APPROVING_DECISIONS: readonly string[] = ['deny', 'reject', 'stop'];

/** The gap (ms) after a counted press in which a second click of a double click is still refused (the OS double-click time). */
export const DOUBLE_CLICK_MS = 500;

/**
 * The main window's R3 guard (design 4b, the Aegis re-check R3). Inactive until an app's show or open-main raises the
 * main window: then presses in the whole window do not count until the show wait has passed, and the second click of a
 * double click is refused. The first counted press ends the raise, and a double click's second click is refused for
 * DOUBLE_CLICK_MS after it. With no raise, every press counts: a person working normally notices nothing.
 */
export class RaiseGuard {
  #gate: SessionPressGate | null = null;
  #dblUntil = -Infinity;

  /** the main window was raised by an app at `now`: presses wait for the wait */
  arm(now: number, waitMs: number): void {
    this.#gate = new SessionPressGate('armed', now, waitMs);
  }

  /** whether an approval may count at `now` (no raise: always) */
  counts(now: number): boolean {
    return this.#gate === null || this.#gate.live(now);
  }

  /**
   * Whether a pointer press at `now` with click count `detail` counts in the main window. Inside an armed raise every
   * press waits for the wait and a second click is refused; the first counted press ends the raise.
   */
  press(now: number, detail: number): boolean {
    if (detail >= 2 && (this.#gate !== null || now < this.#dblUntil)) return false;
    if (this.#gate === null) return true;
    if (!this.#gate.live(now)) return false;
    this.#gate = null;
    this.#dblUntil = now + DOUBLE_CLICK_MS;
    return true;
  }

  /** whether an app raised the window and the wait is still running (or the raise has not yet had a counted press) */
  /** when the wait of the current raise ends (ms, the gate's clock), or null when no raise is waiting */
  get liveAt(): number | null {
    return this.#gate === null ? null : this.#gate.liveAt;
  }

  get armed(): boolean {
    return this.#gate !== null;
  }
}

/**
 * A performance.now() stamp on the Date.now() clock. The two clocks start at different origins, so a stamp taken with
 * one is compared with the other only through this: the stack's move time against the raise wait's Date.now() (the
 * cards-settling wait of the main window's approving keys, CARD_ARM_MS).
 */
export function epochOfPerf(perfMs: number, epochNow: number, perfNow: number): number {
  return epochNow - perfNow + perfMs;
}

/** The one R3 guard of the main window, shared by the page's approval path and the wrapper's raise hook (main.ts). */
export const mainRaiseGuard = new RaiseGuard();
