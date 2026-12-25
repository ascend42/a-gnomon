/**
 * Headless Chrome for the app-page end to end test (app-page-browser.test.ts): the page a show or a launch loads, driven
 * over the DevTools protocol with trusted input (Input.dispatchMouseEvent, Input.dispatchKeyEvent, Input.insertText), so the
 * page's own press gate sees what a person's press looks like. No dependency: Node's global WebSocket.
 *
 * The page is hosted the way the wrapper hosts it (packages/gnomon-wrapper/src/surface.rs): `gnomonSurface` is set to
 * 'wrapper', read-only and non-configurable, before any page script runs, so the kernel treats the tab as the wrapper's own
 * window. The URL (its single-use launch token) goes over CDP, never Chrome's argv.
 *
 * Every wait is a condition with a limit (see `until`); there is no fixed sleep.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { privateTmpRoot } from './daemon-helpers.js';

/** Chrome's macOS install path, or GNOMON_TEST_CHROME. */
export const CHROME_PATH = process.env.GNOMON_TEST_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** The script the wrapper's WebView runs before the page (surface.rs SURFACE_SCRIPT, the same property). */
export const WRAPPER_SURFACE_SCRIPT = `(function () {
  if (!/^http:\\/\\/127\\.0\\.0\\.1:[0-9]{1,5}$/.test(location.origin)) return;
  Object.defineProperty(window, 'gnomonSurface', { value: 'wrapper', writable: false, configurable: false, enumerable: false });
})();`;

/** How long a condition may take before the test fails (a bound, not a wait). */
export const PAGE_WAIT_MS = 15_000;

/** A DevTools command: method, params and the session it is for. */
type Send = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;

/** Polls `get` until it returns something truthy or `ms` passes; throws with `what`. */
export async function until<T>(what: string, get: () => Promise<T | false | null | undefined> | T | false | null | undefined, ms = PAGE_WAIT_MS): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v !== false && v !== null && v !== undefined) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** One Chrome, with its profile and temporary folders removed when the test ends. */
export class Chrome {
  readonly #proc: ChildProcess;
  readonly #ws: WebSocket;
  readonly #cleanups: Array<() => unknown>;
  #id = 0;
  readonly #pending = new Map<number, (m: Record<string, unknown>) => void>();
  readonly tabs: Tab[] = [];

  private constructor(proc: ChildProcess, ws: WebSocket, cleanups: Array<() => unknown>) {
    this.#proc = proc;
    this.#ws = ws;
    this.#cleanups = cleanups;
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Record<string, unknown>;
      if (typeof m.id === 'number') this.#pending.get(m.id)?.(m), this.#pending.delete(m.id);
    };
  }

  /** Starts Chrome headless with a private profile, and connects to its DevTools endpoint. */
  static async start(): Promise<Chrome> {
    const own = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'apc-')));
    const profile = path.join(own, 'profile');
    const chromeTmp = path.join(own, 'tmp');
    fs.mkdirSync(profile);
    fs.mkdirSync(chromeTmp);
    const cleanups: Array<() => unknown> = [
      () => {
        try {
          fs.rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        } catch {
          /* a lingering Chrome helper: the OS tmp reaper takes it */
        }
      },
    ];
    const proc = spawn(CHROME_PATH, ['--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TMPDIR: `${chromeTmp}/`, MAC_CHROMIUM_TMPDIR: chromeTmp },
    });
    cleanups.push(() => new Promise<void>((r) => (proc.exitCode !== null ? r() : (proc.once('exit', () => r()), proc.kill('SIGKILL')))));
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let err = '';
      const t = setTimeout(() => reject(new Error(`chrome gave no DevTools URL in at most 20 s: ${err}`)), 20_000);
      proc.stderr!.on('data', (d) => {
        err += String(d);
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
        if (m) {
          clearTimeout(t);
          resolve(m[1]!);
        }
      });
      proc.once('exit', (c) => (clearTimeout(t), reject(new Error(`chrome exited ${c}: ${err}`))));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((r, j) => ((ws.onopen = () => r()), (ws.onerror = () => j(new Error('CDP connect failed')))));
    cleanups.push(() => ws.close());
    return new Chrome(proc, ws, cleanups);
  }

  readonly send: Send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const n = ++this.#id;
      this.#pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve((m.result ?? {}) as Record<string, unknown>)));
      this.#ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  /** A new tab, hosted as the wrapper hosts its window (the surface script runs before every page script). */
  async tab(width = 520, height = 760): Promise<Tab> {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = (await this.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await this.send('Page.enable', {}, sessionId);
    await this.send('Runtime.enable', {}, sessionId);
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: WRAPPER_SURFACE_SCRIPT }, sessionId);
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    const t = new Tab(this, sessionId);
    this.tabs.push(t);
    return t;
  }

  async close(): Promise<void> {
    for (const c of this.#cleanups.splice(0).reverse()) await c();
  }
}

/** One page: navigation, evaluation, and trusted input at a point or on a selector. */
export class Tab {
  constructor(
    readonly chrome: Chrome,
    readonly sessionId: string,
  ) {}

  async navigate(url: string): Promise<void> {
    await this.chrome.send('Page.navigate', { url }, this.sessionId);
  }

  /** A JSON-able value of a page expression (a promise is awaited). */
  async eval<T = unknown>(expr: string): Promise<T> {
    const r = (await this.chrome.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (r.exceptionDetails !== undefined) throw new Error(`page expression threw: ${expr.slice(0, 120)}`);
    return r.result?.value as T;
  }

  /** Waits until a page expression is truthy; gives the value. */
  waitFor<T = unknown>(what: string, expr: string, ms = PAGE_WAIT_MS): Promise<T> {
    return until(what, () => this.eval<T | false>(expr).then((v) => (v ? v : false)), ms);
  }

  /** The centre of the first visible element matching `selector`, in CSS pixels, or null. */
  async centre(selector: string): Promise<{ x: number; y: number } | null> {
    return this.eval<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.getClientRects().length > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  }

  /** A trusted press and release at a point (`clicks` is the click count: 2 for a double click). */
  async press(x: number, y: number, clicks = 1): Promise<void> {
    const s = this.sessionId;
    await this.chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, s);
    await this.chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: clicks }, s);
    await this.chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: clicks }, s);
  }

  /**
   * A trusted press on the first visible element of `selector`, made once its place is still: a page that repaints (a
   * view arriving, a card landing) moves its keys, and a press made mid-move lands on what is beside them. The press waits
   * until two readings a tenth of a second apart agree (bounded: the last reading is used if they never do).
   */
  async click(selector: string, clicks = 1): Promise<void> {
    let at = await until(`a visible ${selector}`, () => this.centre(selector));
    let steady = false;
    for (let i = 0; i < 30 && !steady; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const next = await this.centre(selector);
      if (next === null) continue;
      steady = Math.abs(next.x - at.x) < 0.5 && Math.abs(next.y - at.y) < 0.5;
      at = next;
    }
    if (!steady) throw new Error(`${selector} went away or kept moving: it was not pressed`);
    // a press that something covers would go to what covers it, silently
    const hit = await this.eval<boolean>(`(() => { const t = document.elementFromPoint(${at.x}, ${at.y}); return !!t?.closest(${JSON.stringify(selector)}) || [...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.contains(t)); })()`);
    if (!hit) throw new Error(`${selector} is covered or off the screen: it was not pressed`);
    await this.press(at.x, at.y, clicks);
  }

  /** A trusted key (down and up); `text` is what the key types, if any. */
  async key(key: string, code: string, opts: { text?: string; modifiers?: number; vk?: number } = {}): Promise<void> {
    const base = { key, code, windowsVirtualKeyCode: opts.vk ?? 0, modifiers: opts.modifiers ?? 0 };
    await this.chrome.send('Input.dispatchKeyEvent', { type: opts.text !== undefined ? 'keyDown' : 'rawKeyDown', ...base, ...(opts.text !== undefined ? { text: opts.text } : {}) }, this.sessionId);
    await this.chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.sessionId);
  }

  /** Trusted text input at the focused element. */
  async type(text: string): Promise<void> {
    await this.chrome.send('Input.insertText', { text }, this.sessionId);
  }

  /** Brings this page to the front, as the wrapper raises its window: only a page in front has `:focus`. */
  async front(): Promise<void> {
    await this.chrome.send('Page.bringToFront', {}, this.sessionId);
  }

  async close(): Promise<void> {
    await this.chrome.send('Runtime.evaluate', { expression: 'void 0' }, this.sessionId).catch(() => undefined);
  }
}
