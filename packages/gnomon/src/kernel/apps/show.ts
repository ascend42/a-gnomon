/**
 * @symbol #app-show
 *
 * #app-show (design 2.8, 4b; 5 step 3; Aegis rules 1, 10 and the re-check's 2 to 4): the show of one session to a paired
 * app, and Gnomon's "Open in Gnomon" press. One router per kernel run, wired by the daemon:
 *
 *   show(grant, hsid)  Reserves the window for this show at once (a second show for the same window is in-use, before any
 *                      wait, so two shows never both launch). Checks the password prompt, the live grant, appShow and that
 *                      the session is still in the app's view, and again just before the window opens. A small window
 *                      with no live page (not open, or its page died) gets a fresh launch that the wrapper uses to replace that
 *                      window's page; a window with a connected page never gets one, so a window in use is never replaced. The
 *                      page is told gui.show
 *                      when it connects. A page answers request.app.window shown or in-use; the answer is taken only from
 *                      the page the show went to, once. shown binds the window to this app and session, and raises it
 *                      (raise line); the wrapper answers raised ok or not. Every show ends within a named limit with one
 *                      outcome. An unused launch token is withdrawn when the show ends.
 *   request(asker)     request.app.window from a page: shown and in-use answer a pending show; open-main is "Open in Gnomon"
 *                      from the app's own small window, for the session it shows. The press reaches Gnomon's main window
 *                      (the landing page: a wrapper page no app opened); a press with none held for OPEN_MAIN_HOLD_MS, and
 *                      then the main window is brought forward anyway when the wrapper has one.
 *   attach / detach    The wrapper channel attaches its writer and its launch; a wrapper that goes away ends every show.
 *   pageAuthed         A page's authentication (web/endpoint.ts onAuthed). A landing page is Gnomon's main window. A window
 *                      an app opened that connects for a show's launch is bound at that connect; one that connects any
 *                      other way (a resume, a reconnect) is unbound to any app (approve false) until the next show, and
 *                      keeps its last committed session for Open in Gnomon and the session's own calls.
 *   pageClosed         A page's connection ended (web/endpoint.ts onClosed): its binding ends with it.
 *   sessionOf / appWindowApproveFor
 *                      What the dispatcher's window gate reads (window-gate.ts): the session this window shows, and the
 *                      app's appWindowApprove, read now, for that window only.
 *
 * The wrapper lines (packages/gnomon-wrapper/src/contract.rs) go through the channel's send(). Nothing here reads a launch
 * token, logs, or writes a row: the connection records app.shown on an ok outcome. Nothing here imports the permission
 * path. Limits are named constants below.
 */
import { ulid, validateGuiShow, APP_WINDOW_OPS, HSID_PATTERN, ULID_PATTERN } from '@a-company/gnomon-contracts';
import type { AppShowOutcome, AppShowRefusal } from './connection.js';
import type { AppGrant } from './grants.js';
import { appWindowFacts, type AppWindowConnection, type AppWindowFacts } from './window-facts.js';
import { LifecycleRefusal } from '../lifecycle/refusal.js';

/** A small window that is not open yet: the page loads, authenticates and answers within this (design 2.8 says 2 s for a page already up). */
export const SHOW_OPEN_WINDOW_MS = 8_000;
/** A page that is already connected answers a show within this, else the show is no-window (design 2.8). */
export const SHOW_PAGE_ANSWER_MS = 2_000;
/** The wrapper answers a raise (`raised`) within this, else the show is no-window. */
export const SHOW_RAISE_ANSWER_MS = 2_000;
/** "Open in Gnomon" with no main window connected: the press is held this long for one to connect. */
export const OPEN_MAIN_HOLD_MS = 10_000;

/** The launch a small window needs when it has no live page (the wrapper channel's launch, minted with the opened-by-app mark). */
export interface ShowLaunch {
  readonly port: number;
  readonly launchToken: string;
  readonly kernelPublicKey: string;
  readonly bundleHash: string;
  readonly look?: 'day' | 'night';
}

/** The wrapper channel as the router uses it: a writer, a launch for a small window that is not open, and a withdrawal. */
export interface WrapperWindowChannel {
  /** one channel line to the wrapper (the channel adds v:1) */
  readonly send: (line: Record<string, unknown>) => void;
  /** a single-use launch for the small window, bound to the opened-by-app mark */
  readonly launch: () => Promise<ShowLaunch>;
  /** withdraws an unconsumed launch token; false (and no effect) for one a page has used */
  readonly withdraw: (launchToken: string) => boolean;
}

/** The show values the router reads from the settings book (the effective value of each, for this app's grant). */
export interface ShowSettings {
  readonly appShow: string;
  readonly showWindow: string;
  readonly showKeyboard: string;
  readonly appWindowApprove: string;
  readonly showWait: number;
}

export interface ShowRouterDeps {
  readonly now: () => number;
  /** a fresh ULID for a showId */
  readonly newId?: () => string;
  /** the live grant of an app now; null when it is revoked, expired, or its connection is off */
  readonly live: (appId: string) => AppGrant | null;
  /** the effective show values for a grant */
  readonly effective: (grant: AppGrant) => ShowSettings;
  /** true while a password prompt is outstanding (broker) */
  readonly passwordOpen: () => boolean;
  /** true while the session is still in the app's view */
  readonly visible: (grant: AppGrant, hsid: string) => boolean;
  /** one notification to one live page connection; false when it is gone */
  readonly notify: (connId: string, method: string, params: Record<string, unknown>) => boolean;
  /** a card is pending in this session (Open in Gnomon keeps its cardId only then) */
  readonly cardInSession: (cardId: string, hsid: string) => boolean;
}

/** The connection that asked for request.app.window. */
export interface AppWindowAsker extends AppWindowConnection {
  readonly connId: string;
}

/** A refusal of request.app.window, as the dispatcher reports it. */
export type AppWindowAnswer = { ok: true } | { ok: false; code: 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST'; why: string };

type WindowName = 'small' | 'main';

interface PendingShow {
  readonly showId: string;
  readonly window: WindowName;
  readonly appId: string;
  readonly hsid: string;
  readonly params: Record<string, unknown>;
  readonly chan: WrapperWindowChannel;
  /** the launch minted for this show (a small window that was not open); withdrawn at the end unless a page used it */
  launch: ShowLaunch | undefined;
  /** this show launched the small window: its page is bound at its first connect */
  fresh: boolean;
  /** the page the show went to: null while a launched window has not connected */
  connId: string | null;
  answered: boolean;
  timer: NodeJS.Timeout | undefined;
  readonly resolve: (o: AppShowOutcome) => void;
  done: boolean;
}

interface HeldOpenMain {
  readonly hsid: string;
  readonly cardId?: string;
  readonly timer: NodeJS.Timeout;
}

/** The small window's binding: the page that has it, the app it was last shown for (null after a resume), and its session. */
interface SmallWindow {
  connId: string | null;
  appId: string | null;
  hsid: string | null;
}

type Check = { ok: true; grant: AppGrant; eff: ShowSettings } | { ok: false; why: AppShowRefusal };

const NO_WINDOW: AppShowOutcome = { ok: false, why: 'no-window' };

/**
 * What a refused launch means to the app (review 11): the show share or the shared launch cap refusing is `rate-limited`
 * (the app sends the request again); any other refusal, a busy mint or a broken channel, is no-window.
 */
function launchRefused(e: unknown): AppShowOutcome {
  return e instanceof LifecycleRefusal && e.detail.cap === 'rate' ? { ok: false, why: 'rate-limited' } : NO_WINDOW;
}

function later(fn: () => void, ms: number): NodeJS.Timeout {
  const t = setTimeout(fn, ms);
  t.unref();
  return t;
}

export class ShowRouter {
  readonly #d: ShowRouterDeps;
  readonly #newId: () => string;
  #chan: WrapperWindowChannel | null = null;
  /** the small window is open in the wrapper (its `window` line said so) */
  #smallOpen = false;
  /** the landing page: Gnomon's main window, a wrapper page no app opened */
  #landing = new Map<string, boolean>();

  /** The landing page that is Gnomon's main window: the app-bound one when there is one, else any landing page still connected. */
  #mainConn(): string | null {
    let any: string | null = null;
    for (const [connId, appBound] of this.#landing) {
      if (appBound) return connId;
      any ??= connId;
    }
    return any;
  }

  /** The connected landing pages, the app-bound one first (the order #mainConn picks from). */
  #landingOrder(): string[] {
    const bound = [...this.#landing].filter(([, appBound]) => appBound).map(([connId]) => connId);
    const rest = [...this.#landing].filter(([, appBound]) => !appBound).map(([connId]) => connId);
    return [...bound, ...rest];
  }
  #small: SmallWindow = { connId: null, appId: null, hsid: null };
  /** one reserved or running show per window */
  readonly #pending = new Map<WindowName, PendingShow>();
  /** the raise answers waited for: key `window|showId` */
  readonly #raises = new Map<string, (ok: boolean) => void>();
  #hold: HeldOpenMain | null = null;

  constructor(d: ShowRouterDeps) {
    this.#d = d;
    this.#newId = d.newId ?? (() => ulid());
  }

  /** The wrapper channel is up (cli/launch-tty.ts). Returns the detach the channel calls when it ends. */
  attach(chan: WrapperWindowChannel): () => void {
    this.#chan = chan;
    this.#smallOpen = false;
    return () => this.detach(chan);
  }

  /** The wrapper channel went away: every show ends with no-window, and no window is open or bound any more. */
  detach(chan?: WrapperWindowChannel): void {
    if (chan !== undefined && this.#chan !== chan) return;
    this.#chan = null;
    this.#smallOpen = false;
    this.#small = { connId: null, appId: null, hsid: null };
    for (const p of [...this.#pending.values()]) this.#finish(p, NO_WINDOW);
    for (const [k, w] of [...this.#raises]) {
      this.#raises.delete(k);
      w(false);
    }
    if (this.#hold !== null) clearTimeout(this.#hold.timer);
    this.#hold = null;
  }

  /** One line the wrapper sent on its channel: `window` (the small window is open or not) and `raised` (the raise's answer). */
  receive(line: unknown): void {
    if (line === null || typeof line !== 'object') return;
    const v = line as Record<string, unknown>;
    if (v.v !== 1) return;
    if (v.t === 'window' && v.window === 'small' && typeof v.open === 'boolean') {
      this.#smallOpen = v.open;
      // a window that closed is bound to nothing; the next show opens it again. A show waiting on a window that did not
      // come up (its replacement did not build) ends now, not at its wait (review S2)
      if (!v.open) {
        this.#small = { connId: null, appId: null, hsid: null };
        const waiting = this.#pending.get('small');
        if (waiting !== undefined) this.#finish(waiting, NO_WINDOW);
      }
      return;
    }
    if (v.t === 'raised' && (v.window === 'small' || v.window === 'main') && typeof v.ok === 'boolean') {
      const showId = typeof v.showId === 'string' ? v.showId : '';
      const w = this.#raises.get(`${v.window}|${showId}`);
      if (w === undefined) return;
      this.#raises.delete(`${v.window}|${showId}`);
      w(v.ok);
    }
  }

  /** A page authenticated (web/endpoint.ts onAuthed, after its facts are set). */
  pageAuthed(connId: string, facts: AppWindowFacts): void {
    if (facts.landing) {
      this.#landing.set(connId, facts.ownWindow);
      const h = this.#hold;
      if (h !== null) {
        this.#hold = null;
        clearTimeout(h.timer);
        if (this.#notifyOpen(connId, h)) this.#raiseMain();
        else this.#landing.delete(connId);
      }
      return;
    }
    if (!facts.openedByApp || facts.ownWindow) return;
    const p = this.#pending.get('small');
    if (p !== undefined && p.fresh && p.connId === null && !p.done) {
      // the window a show launched: bound to that app and session at its first connect
      p.connId = connId;
      this.#small = { connId, appId: p.appId, hsid: p.hsid };
      if (!this.#d.notify(connId, 'gui.show', p.params)) this.#finish(p, NO_WINDOW);
      return;
    }
    // a resumed or reconnected small window: unbound to any app until the next show; its last committed session stays
    this.#small = { connId, appId: null, hsid: this.#small.hsid };
  }

  /** A page's connection ended: its binding ends with it (the session it last showed stays for a resume). */
  pageClosed(connId: string): void {
    if (this.#small.connId === connId) {
      this.#small = { connId: null, appId: null, hsid: this.#small.hsid };
    }
    this.#landing.delete(connId);
  }

  /** The session the window of this connection shows, or null (the dispatcher's window gate reads it). */
  sessionOf(connId: string): string | null {
    return connId === this.#small.connId ? this.#small.hsid : null;
  }

  /** The effective appWindowApprove of the app this connection's window is bound to, read now; false when unbound. */
  appWindowApproveFor(connId: string): boolean {
    if (connId !== this.#small.connId || this.#small.appId === null) return false;
    const g = this.#d.live(this.#small.appId);
    return g !== null && this.#d.effective(g).appWindowApprove === 'on';
  }

  /** The show the connection asked for (AppConnectionDeps.show). */
  show(grant: AppGrant, hsid: string): Promise<AppShowOutcome> {
    const first = this.#check(grant.appId, hsid);
    if (!first.ok) return Promise.resolve({ ok: false, why: first.why });
    const chan = this.#chan;
    if (chan === null) return Promise.resolve(NO_WINDOW);
    const win: WindowName = first.eff.showWindow === 'main' ? 'main' : 'small';
    // reserved before anything waits: the slot is taken here, so a second show for this window is in-use at once
    if (this.#pending.has(win)) return Promise.resolve({ ok: false, why: 'in-use' });
    if (win === 'main' && this.#mainConn() === null) return Promise.resolve(NO_WINDOW);
    const showId = this.#newId();
    const params = this.#paramsOf(first.grant, hsid, showId, first.eff, win);
    if (params === null) return Promise.resolve(NO_WINDOW);
    return new Promise<AppShowOutcome>((resolve) => {
      const p: PendingShow = { showId, window: win, appId: grant.appId, hsid, params, chan, launch: undefined, fresh: false, connId: null, answered: false, timer: undefined, resolve, done: false };
      this.#pending.set(win, p);
      // a throw in the show's own steps ends the show (its slot is freed); it never leaves the slot taken or unhandled
      this.#go(p).catch(() => this.#finish(p, NO_WINDOW));
    });
  }

  /** The launch (when the small window is not open), the checks again, the show line, and the page's notice. */
  async #go(p: PendingShow): Promise<void> {
    // a small window with no live page (not open, or its page died) gets a fresh launch; one with a connected page never does
    if (p.window === 'small' && (!this.#smallOpen || this.#small.connId === null)) {
      let launch: ShowLaunch;
      try {
        launch = await p.chan.launch();
      } catch (e) {
        return this.#finish(p, launchRefused(e));
      }
      p.launch = launch;
      // ended while the launch was minted: #finish ran before the token was known, so it is withdrawn here
      if (p.done) return void p.chan.withdraw(launch.launchToken);
      if (this.#chan !== p.chan) return this.#finish(p, NO_WINDOW);
      p.fresh = true;
      this.#sendShow(p, launch);
      if (p.done) return;
      p.timer = later(() => this.#finish(p, NO_WINDOW), SHOW_OPEN_WINDOW_MS);
      return;
    }
    if (p.done) return;
    this.#sendShow(p, undefined);
    if (p.done) return;
    const to = p.window === 'small' ? this.#small.connId : this.#mainConn();
    if (to === null || !this.#d.notify(to, 'gui.show', p.params)) return this.#finish(p, NO_WINDOW);
    p.connId = to;
    p.timer = later(() => this.#finish(p, NO_WINDOW), SHOW_PAGE_ANSWER_MS);
  }

  /** The show line, after the checks read again just before it goes. A failed check ends the show with its own refusal. */
  #sendShow(p: PendingShow, launch: ShowLaunch | undefined): void {
    const now = this.#check(p.appId, p.hsid);
    if (!now.ok) return this.#finish(p, { ok: false, why: now.why });
    p.chan.send({ t: 'show', window: p.window, showId: p.showId, hsid: p.hsid, keyboard: now.eff.showKeyboard === 'on', ...(launch !== undefined ? launchFields(launch) : {}) });
  }

  /** request.app.window from a page (the dispatcher's route). */
  request(asker: AppWindowAsker, payload: unknown): AppWindowAnswer {
    const v = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
    if (v === null) return { ok: false, code: 'BAD_REQUEST', why: 'bad-params' };
    const op = v.op;
    if (typeof op !== 'string' || !(APP_WINDOW_OPS as readonly string[]).includes(op)) return { ok: false, code: 'BAD_REQUEST', why: 'bad-params' };
    if (typeof v.hsid !== 'string' || !HSID_PATTERN.test(v.hsid)) return { ok: false, code: 'BAD_REQUEST', why: 'bad-params' };
    const hsid = v.hsid;
    const facts = appWindowFacts(asker);
    if (op === 'open-main') {
      if (v.showId !== undefined) return { ok: false, code: 'BAD_REQUEST', why: 'bad-params' };
      // the app's own small window, and only the session it shows
      if (!facts.openedByApp || facts.ownWindow || asker.connId !== this.#small.connId || hsid !== this.#small.hsid) return { ok: false, code: 'FORBIDDEN', why: 'app-window' };
      const cardId = typeof v.cardId === 'string' && this.#d.cardInSession(v.cardId, hsid) ? v.cardId : undefined;
      this.#openMain(hsid, cardId);
      return { ok: true };
    }
    if (v.cardId !== undefined || typeof v.showId !== 'string' || !ULID_PATTERN.test(v.showId)) return { ok: false, code: 'BAD_REQUEST', why: 'bad-params' };
    const showId = v.showId;
    const hit = [...this.#pending.values()].find((p) => p.showId === showId);
    if (hit === undefined || hit.answered) return { ok: false, code: 'NOT_FOUND', why: 'not-found' };
    if (hit.connId !== asker.connId || hit.hsid !== hsid) return { ok: false, code: 'FORBIDDEN', why: 'app-window' };
    // answered once: the page's timer ends here; the raise has its own
    hit.answered = true;
    if (hit.timer !== undefined) clearTimeout(hit.timer);
    hit.timer = undefined;
    if (op === 'in-use') {
      // no binding on in-use: the window keeps whatever it was bound to
      this.#finish(hit, { ok: false, why: 'in-use' });
      return { ok: true };
    }
    // shown: the window is bound to this page, app and session now (not when the line was sent)
    if (hit.window === 'small') this.#small = { connId: asker.connId, appId: hit.appId, hsid: hit.hsid };
    this.#raise(hit).catch(() => this.#finish(hit, NO_WINDOW));
    return { ok: true };
  }

  /** Just before the window comes forward: the checks are read again, then the raise goes to the wrapper and its answer is waited for. */
  async #raise(p: PendingShow): Promise<void> {
    if (p.done) return;
    const again = this.#check(p.appId, p.hsid);
    if (!again.ok) return this.#finish(p, { ok: false, why: again.why });
    const chan = this.#chan;
    if (chan === null || chan !== p.chan) return this.#finish(p, NO_WINDOW);
    const key = `${p.window}|${p.showId}`;
    const answered = new Promise<boolean>((resolve) => {
      this.#raises.set(key, resolve);
      later(() => {
        if (this.#raises.get(key) === resolve) this.#raises.delete(key);
        resolve(false);
      }, SHOW_RAISE_ANSWER_MS);
    });
    chan.send({ t: 'raise', window: p.window, keyboard: again.eff.showKeyboard === 'on', showId: p.showId });
    const ok = await answered;
    this.#finish(p, ok ? { ok: true } : NO_WINDOW);
  }

  /**
   * Ends a show with its one answer: the timer stops, the window slot is released, and a launch the show minted is
   * withdrawn (a page that used it is not affected: withdraw does nothing to a used token). A second call does nothing.
   */
  #finish(p: PendingShow, out: AppShowOutcome): void {
    if (p.done) return;
    p.done = true;
    if (p.timer !== undefined) clearTimeout(p.timer);
    p.timer = undefined;
    if (this.#pending.get(p.window) === p) this.#pending.delete(p.window);
    if (p.launch !== undefined) p.chan.withdraw(p.launch.launchToken);
    p.resolve(out);
  }

  #openMain(hsid: string, cardId: string | undefined): void {
    // the landing pages in order (app-bound first): a page that does not take the notice is passed over for the next (review L5)
    for (const connId of this.#landingOrder()) {
      if (this.#notifyOpen(connId, { hsid, ...(cardId !== undefined ? { cardId } : {}) })) {
        this.#raiseMain();
        return;
      }
      this.#landing.delete(connId);
    }
    if (this.#hold !== null) clearTimeout(this.#hold.timer);
    // a held press that runs out still brings the main window forward when the wrapper has one (it is not lost)
    const timer = later(() => {
      this.#hold = null;
      if (this.#chan !== null) this.#raiseMain();
    }, OPEN_MAIN_HOLD_MS);
    this.#hold = { hsid, ...(cardId !== undefined ? { cardId } : {}), timer };
  }

  #notifyOpen(connId: string, o: { hsid: string; cardId?: string }): boolean {
    return this.#d.notify(connId, 'gui.open', { hsid: o.hsid, ...(o.cardId !== undefined ? { cardId: o.cardId } : {}) });
  }

  /** The main window comes forward; a press in Gnomon, so the keyboard may go to it. */
  #raiseMain(): void {
    this.#chan?.send({ t: 'raise', window: 'main', keyboard: true });
  }

  /** The show's checks, read now (password prompt, live grant, appShow, the session still in view). */
  #check(appId: string, hsid: string): Check {
    if (this.#d.passwordOpen()) return { ok: false, why: 'password-open' };
    const g = this.#d.live(appId);
    if (g === null || !g.scopes.includes('show')) return { ok: false, why: 'not-allowed' };
    const eff = this.#d.effective(g);
    if (eff.appShow !== 'on') return { ok: false, why: 'not-allowed' };
    if (!this.#d.visible(g, hsid)) return { ok: false, why: 'not-found' };
    return { ok: true, grant: g, eff };
  }

  /** The gui.show values, checked by the contract (validateGuiShow); null when they do not check. */
  #paramsOf(g: AppGrant, hsid: string, showId: string, eff: ShowSettings, win: WindowName): Record<string, unknown> | null {
    const params: Record<string, unknown> = {
      showId,
      hsid,
      window: win,
      openedAt: new Date(this.#d.now()).toISOString(),
      keyboard: eff.showKeyboard === 'on',
      showWait: eff.showWait,
      appWindowApprove: eff.appWindowApprove === 'on',
      app: { appId: g.appId, identifier: g.binding.identifier },
    };
    return validateGuiShow(params).length === 0 ? params : null;
  }
}

/** The launch fields of a show line (the wrapper reads them only for a small window that is not open). */
function launchFields(l: ShowLaunch): Record<string, unknown> {
  return {
    port: l.port,
    launchToken: l.launchToken,
    kernelPublicKey: l.kernelPublicKey,
    bundleHash: l.bundleHash,
    ...(l.look !== undefined ? { look: l.look } : {}),
  };
}
