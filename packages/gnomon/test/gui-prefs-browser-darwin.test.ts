// @gnomon-platform: darwin
/**
 * #config-prefs in a REAL Chrome over a REAL dev kernel that is restarted (spec §11.3 falsifiers G-PRF-01, G-PRF-04
 * and G-PRF-05, the browser halves; 8.3:linked-sessions slice 6 and the launch look hint).
 *
 * The founder's bug: the web port, and so the page's origin, changes at every kernel start, so `localStorage` is
 * empty after a restart and the theme fell back to the Mac's (dark). Here:
 *
 *   1. Kernel A. Chrome is told the OS colour scheme is DARK. Origin A's localStorage holds the legacy voice keys
 *      (preset Pieces, a 3 s delay), as an install from before this slice would. The page loads, moves them to the
 *      kernel once, and the person picks the Day theme in the Gnomon menu.
 *   2. Kernel A stops. Kernel B starts on the same home: a NEW port, so a new origin with EMPTY localStorage.
 *   3. The page loads on B. A recorder injected before any page script samples every animation frame.
 *      G-PRF-01: no frame shows the shell in any theme but Day. G-PRF-04: the restored Pieces preset is on the page
 *      (its cache key is written) and the page called getUserMedia zero times and sent no voice, session or
 *      preference request. The liability acknowledgement the person made on A (one request, from their press on
 *      "acknowledge") is read back on B from status.voice.liabilityAck: it survived the restart through its row.
 *      G-PRF-05: kernel B's launch line carries `look: 'day'` (the stored theme), so the URL carries `&look=day` and
 *      the FIRST frame's ground is Day, on a dark Mac with an empty cache; boot.js cleared the hash and wrote no
 *      theme entry to localStorage. The control: the same kernel, a fresh browser context (so an empty cache again)
 *      and the same launch WITHOUT the look paints its held frames on the dark ground (the bug the hint fixes).
 *
 * No dependency: Chrome is driven over the DevTools protocol with Node's global WebSocket. darwin only, like
 * gui-browser-darwin.test.ts (Chrome's install path; the kernel's GUI endpoint needs the darwin transport profile).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { runDevCommand } from '../src/cli/dev-cli.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { privateTmpRoot } from './daemon-helpers.js';

const CHROME = process.env.GNOMON_TEST_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HAVE_CHROME = fs.existsSync(CHROME);
const RUN_CHROME = HAVE_CHROME && (!!process.env.CI || process.env.GNOMON_BROWSER_TESTS === '1');
/** How long a page may take to reach a state (a bound, G-HON-07): at most this many ms of polling. */
const RENDER_MS = 15_000;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function tmp(prefix: string): string {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), prefix)));
  cleanups.push(() => removeTree(d));
  return d;
}

type Cdp = { send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>> };

/** Headless Chrome with a private profile (as gui-browser-darwin.test.ts); resolves the browser's CDP connection. */
async function chrome(): Promise<Cdp> {
  const own = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'gpc-')));
  const profile = path.join(own, 'profile');
  const chromeTmp = path.join(own, 'tmp');
  fs.mkdirSync(profile);
  fs.mkdirSync(chromeTmp);
  cleanups.push(() => {
    try {
      fs.rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      /* a lingering Chrome helper: the OS tmp reaper takes it */
    }
  });
  const p: ChildProcess = spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, TMPDIR: `${chromeTmp}/`, MAC_CHROMIUM_TMPDIR: chromeTmp },
  });
  cleanups.push(() => new Promise<void>((r) => (p.exitCode !== null ? r() : (p.once('exit', () => r()), p.kill('SIGKILL')))));
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let err = '';
    const t = setTimeout(() => reject(new Error(`chrome gave no DevTools URL in at most 20 s: ${err}`)), 20_000);
    p.stderr!.on('data', (d) => {
      err += String(d);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) {
        clearTimeout(t);
        resolve(m[1]!);
      }
    });
    p.once('exit', (c) => (clearTimeout(t), reject(new Error(`chrome exited ${c}: ${err}`))));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((r, j) => ((ws.onopen = () => r()), (ws.onerror = () => j(new Error('CDP connect failed')))));
  cleanups.push(() => ws.close());
  let id = 0;
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as Record<string, unknown>;
    if (typeof m.id === 'number') pending.get(m.id)?.(m), pending.delete(m.id);
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const n = ++id;
        pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve((m.result ?? {}) as Record<string, unknown>)));
        ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
  };
}

/**
 * Injected before ANY page script (Page.addScriptToEvaluateOnNewDocument): what localStorage held at document start,
 * every animation frame's theme, hold and shell visibility, every getUserMedia call and every RPC frame the page
 * sends. `seed` (origin A only) writes the legacy keys an install from before this slice would hold.
 */
const recorder = (seed: Record<string, string>): string => `(() => {
  if (location.protocol !== 'http:') return;
  const rec = { startKeys: null, startHash: location.hash, afterBoot: null, frames: [], gum: 0, sent: [] };
  try { rec.startKeys = Object.keys(localStorage); } catch (e) { rec.startKeys = ['<refused>']; }
  // what the page is right after static/boot.js ran (the microtask after it set data-boot), before app.js (deferred)
  new MutationObserver((_m, o) => {
    const r = document.documentElement;
    if (rec.afterBoot !== null || !r || !r.hasAttribute('data-boot')) return;
    rec.afterBoot = { theme: r.getAttribute('data-theme'), keys: Object.keys(localStorage), hash: location.hash, attrs: r.getAttributeNames().sort(), app: typeof window.gnomonTakeLaunch };
    o.disconnect();
  }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-boot'] }); // the root element does not exist yet
  for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, v);
  Object.defineProperty(window, '__prf', { value: rec });
  const md = navigator.mediaDevices;
  if (md) md.getUserMedia = function () { rec.gum++; return Promise.reject(new Error('recorded')); };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) {
    try { const f = JSON.parse(d); rec.sent.push({ method: f.method, kind: f.params && f.params.kind ? f.params.kind : null, features: f.method === 'hello' ? f.params.features : undefined }); } catch (e) { rec.sent.push({ method: '<unparsed>' }); }
    return send.call(this, d);
  };
  const tick = () => {
    const r = document.documentElement;
    const shell = document.getElementById('gnomon');
    const own = getComputedStyle(r).backgroundColor;
    // the ground: the root's own background, or the body's when the root has none
    const ground = own !== 'rgba(0, 0, 0, 0)' ? own : document.body ? getComputedStyle(document.body).backgroundColor : null;
    let cache = '<refused>';
    try { cache = localStorage.getItem('gnomon.gui.theme'); } catch (e) { /* kept as refused */ }
    rec.frames.push({ t: Math.round(performance.now()), theme: r.getAttribute('data-theme'), boot: r.getAttribute('data-boot'), shell: shell ? getComputedStyle(shell).visibility : null, ground, cache, hash: location.hash });
    if (rec.frames.length < 900) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

interface Frame {
  t: number;
  theme: string | null;
  boot: string | null;
  shell: string | null;
  /** the computed background colour of the empty ground at this frame */
  ground: string | null;
  /** localStorage's theme entry at this frame */
  cache: string | null;
  hash: string;
}
interface Rec {
  startKeys: string[];
  startHash: string;
  afterBoot: { theme: string | null; keys: string[]; hash: string; attrs: string[]; app: string } | null;
  frames: Frame[];
  gum: number;
  sent: Array<{ method?: string; kind: string | null; features?: string[] }>;
}

/** A tab on `url` with the OS colour scheme forced DARK and the recorder in place. */
async function openDark(cdp: Cdp, url: string, seed: Record<string, string> = {}, browserContextId?: string): Promise<{ evaluate: <T>(expr: string) => Promise<T>; until: (expr: string, what: string) => Promise<void>; press: (selector: string) => Promise<void> }> {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', ...(browserContextId ? { browserContextId } : {}) });
  const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: recorder(seed) }, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  const evaluate = async <T>(expr: string): Promise<T> => {
    // bounded: a DevTools call that never answers fails here by name, never as a bare test timeout
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, j) => (timer = setTimeout(() => j(new Error(`chrome did not answer in at most ${RENDER_MS} ms: ${expr.slice(0, 120)}`)), RENDER_MS)));
    const r = (await Promise.race([cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId), late]).finally(() => clearTimeout(timer))) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (r.exceptionDetails) throw new Error(`page threw on ${expr}: ${JSON.stringify(r.exceptionDetails)}`);
    return r.result?.value as T;
  };
  const until = async (expr: string, what: string): Promise<void> => {
    const end = Date.now() + RENDER_MS;
    while (Date.now() < end) {
      if (await evaluate<boolean>(`!!(${expr})`).catch(() => false)) return;
      await new Promise((x) => setTimeout(x, 50));
    }
    throw new Error(`the page did not reach "${what}" in at most ${RENDER_MS} ms`);
  };
  /** A real (trusted) pointer press at the element's centre: the page's menus act only on the human's own press. */
  const press = async (selector: string): Promise<void> => {
    const at = await evaluate<{ x: number; y: number; hit: string } | null>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y); return { x, y, hit: top && (top === e || e.contains(top)) ? '' : (top ? top.tagName + '#' + top.id + '.' + top.className : 'nothing') }; })()`);
    if (!at) throw new Error(`nothing to press at ${selector}`);
    if (at.hit) throw new Error(`${selector} is covered at its centre by ${at.hit}: a real press would not reach it`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 }, sessionId);
  };
  return { evaluate, until, press };
}

/** The ONLY text a look adds to the URL, as Gnomon.app builds it (gnomon-wrapper src/contract.rs `url()`): a table, never the received string. */
const LOOK_FRAGMENT: Record<string, string> = { day: '&look=day', night: '&look=night' };
interface Launch {
  /** the URL Gnomon.app would load: built from the launch line's fields, the look from the table */
  url: string;
  /** the same launch without the look (the control: what an older kernel's line gives) */
  bare: string;
  /** the launch line's keys, and its look when it has one */
  keys: string[];
  look: unknown;
}

/** A dev kernel on `devHome`: resolves its first launch and port; `launch` mints another; `stop` quits it and waits for the exit. */
async function kernel(devHome: string, userHome: string): Promise<Launch & { port: number; launch: () => Promise<Launch>; stop: () => Promise<void> }> {
  const lines: Record<string, unknown>[] = [];
  let buf = '';
  const stdin = new PassThrough();
  const c = {
    stdin,
    stdout: { write: (s: string) => { buf += s; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i)) as Record<string, unknown>); buf = buf.slice(i + 1); } return true; } },
    stderr: { write: () => true },
  };
  const run = runDevCommand(['up', '--home', devHome, '--wrapper'], c, { userHome, runtime: { env: {}, execArgv: ['--disable-sigusr1'] } });
  const next = async (t: string): Promise<Record<string, unknown>> => {
    const end = Date.now() + 20_000;
    for (;;) {
      const hit = lines.find((l) => l.t === t);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`no ${t} line: ${JSON.stringify(lines)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    stdin.write('quit\n');
    await run;
  };
  cleanups.push(stop);
  await next('up');
  let taken = 0;
  const launch = async (): Promise<Launch> => {
    const want = ++taken;
    stdin.write('launch\n');
    const end = Date.now() + 20_000;
    while (lines.filter((l) => l.t === 'launch').length < want) {
      if (Date.now() > end) throw new Error(`no launch line ${want}: ${JSON.stringify(lines.map((l) => l.t))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    const g = lines.filter((l) => l.t === 'launch')[want - 1]!;
    const bare = `http://127.0.0.1:${String(g.port)}/#launch=${String(g.launchToken)}&k=${String(g.kernelPublicKey)}`;
    return { url: `${bare}${typeof g.look === 'string' ? (LOOK_FRAGMENT[g.look] ?? '') : ''}`, bare, keys: Object.keys(g).sort(), look: g.look };
  };
  const first = await launch();
  return { ...first, port: Number(new URL(first.url).port), launch, stop };
}

const CONNECTED = `(document.getElementById('conn') || {}).title && document.getElementById('conn').title.includes('·')`;
const REC = `JSON.parse(JSON.stringify(window.__prf))`;
/** Gnomon menu → Voice settings… (the pill is left alone: pressing it can start the voice app). */
async function openVoiceSettings(page: Awaited<ReturnType<typeof openDark>>): Promise<void> {
  if (await page.evaluate<boolean>(`document.getElementById('wordmark-menu').hidden`)) await page.press('#wordmark-btn');
  await page.until(`document.querySelector('#wordmark-menu [data-run="voice.settings.open"]')`, 'the Gnomon menu with Voice settings');
  await page.press('#wordmark-menu [data-run="voice.settings.open"]');
  await page.until(`!document.getElementById('voice-settings').hidden && document.querySelector('${RISK}')`, 'the Voice settings sheet').catch(async (err: unknown) => {
    throw new Error(`${String(err)}; the page: ${await page.evaluate<string>(`JSON.stringify({ sheetHidden: document.getElementById('voice-settings').hidden, menuHidden: document.getElementById('wordmark-menu').hidden, sections: [...document.querySelectorAll('#voice-settings-body [data-vs-section]')].map((e) => e.dataset.vsSection), body: document.getElementById('voice-settings-body').textContent.slice(0, 300), toasts: document.getElementById('toasts').textContent.slice(0, 300) })`)}`);
  });
}
const RISK = '#voice-settings-body [data-vs-section="risk"]';
const RISK_TEXT = `((document.querySelector('${RISK}') || {}).textContent || '')`;
const ackAsks = (r: Rec): number => r.sent.filter((f) => f.kind === 'request.voice.liability.ack').length;
const prefWrites = (r: Rec): number => r.sent.filter((f) => f.kind === 'request.config.prefs').length;

describe.skipIf(!RUN_CHROME)('#config-prefs in headless Chrome over a restarted kernel (G-PRF-01, G-PRF-04, G-PRF-05)', () => {
  it('a theme chosen on one origin is the first painted theme of the shell on a new port after a kernel restart, with empty localStorage and a dark Mac, and with the launch look hint the FIRST frame has the Day ground; the restored Pieces preset opens no microphone and sends nothing', async () => {
    const w = tmp('gpb-');
    const devHome = path.join(w, 'devhome');
    const quiet = { stdin: new PassThrough(), stdout: { write: () => true }, stderr: { write: () => true } };
    expect(await runDevCommand(['init', '--home', devHome], quiet, { userHome: w, host: 'mac-1' })).toBe(0);
    const cdp = await chrome();

    /* ── kernel A: an install from before this slice (legacy voice keys in localStorage), then the person picks Day ── */
    const a = await kernel(devHome, w);
    // nothing stored for this device yet: the launch line carries no look
    expect(a.keys).toEqual(['bundleHash', 'expiresAt', 'kernelPublicKey', 'launchToken', 'port', 't', 'v']);
    expect(a.url).toBe(a.bare);
    const pageA = await openDark(cdp, a.url, { 'gnomon.voice.preset': 'pieces', 'gnomon.voice.capture': 'open', 'gnomon.dictation.delayMs': '3000' });
    await pageA.until(CONNECTED, 'connected on kernel A');
    expect(await pageA.evaluate<string>(`document.documentElement.getAttribute('data-theme')`)).toBe('night'); // nothing chosen yet: the (dark) OS scheme
    // the legacy values of this origin move to the kernel, once (rev 0 → 1)
    await pageA.until(`window.__prf.sent.filter((f) => f.kind === 'request.config.prefs').length >= 1`, 'the legacy migration write');
    await pageA.press('#wordmark-btn');
    await pageA.until(`document.querySelector('#wordmark-menu [data-run="theme.day"]')`, 'the Gnomon menu with its theme row');
    await pageA.press('#wordmark-menu [data-run="theme.day"]'); // a trusted press, as the menu requires
    expect(await pageA.evaluate<string>(`document.documentElement.getAttribute('data-theme')`)).toBe('day');
    await pageA.until(`window.__prf.sent.filter((f) => f.kind === 'request.config.prefs').length >= 2`, 'the theme write');
    // the person reads the voice liability text and acknowledges it: Voice settings → risk → review → the box → acknowledge
    await openVoiceSettings(pageA);
    await pageA.until(`document.querySelector('${RISK} [data-vs-act="risk"]')`, 'the risk row with its review key');
    expect(await pageA.evaluate<string>(RISK_TEXT)).toContain('not acknowledged');
    await pageA.press(`${RISK} [data-vs-act="risk"]`);
    await pageA.until(`document.querySelector('[data-vs-risk="go"]')`, 'the risk check');
    expect(ackAsks(await pageA.evaluate<Rec>(REC))).toBe(0); // opening and reading asks nothing
    await pageA.press('[data-vs-ack="risk"]');
    await pageA.until(`document.querySelector('[data-vs-risk="go"]') && !document.querySelector('[data-vs-risk="go"]').disabled`, 'the acknowledge key enabled by the ticked box');
    expect(ackAsks(await pageA.evaluate<Rec>(REC))).toBe(0); // ticking the box asks nothing either
    await pageA.press('[data-vs-risk="go"]');
    await pageA.until(`/acknowledged · today/.test(${RISK_TEXT})`, 'the risk row reading acknowledged (status.voice.liabilityAck)');
    await new Promise((r) => setTimeout(r, 500)); // the kernel commits the rows before it is asked to stop
    const recA = await pageA.evaluate<Rec>(REC);
    expect(ackAsks(recA)).toBe(1); // one explicit gesture, one request.voice.liability.ack
    expect(await pageA.evaluate<string[]>(`Object.keys(localStorage).filter((k) => k.startsWith('gnomon.voice.liabilityAck'))`)).toEqual([]); // no per-browser record
    expect(recA.sent.find((f) => f.method === 'hello')?.features).toContain('prefs');
    expect(prefWrites(recA)).toBe(2); // the migration and the theme: no chatter

    /* ── the kernel restarts: a new port, so a new origin ── */
    await a.stop();
    const b = await kernel(devHome, w);
    expect(b.port).not.toBe(a.port);
    // G-PRF-05: the device's stored theme is day, so kernel B's launch line carries the look and the URL the app builds has it
    expect(b.keys).toEqual(['bundleHash', 'expiresAt', 'kernelPublicKey', 'launchToken', 'look', 'port', 't', 'v']);
    expect(b.look).toBe('day');
    expect(b.url).toBe(`${b.bare}&look=day`);
    const bControl = await b.launch(); // a second launch of the same kernel, loaded WITHOUT the look further down

    /* ── kernel B: empty localStorage, a dark Mac; the first painted shell is Day ── */
    const pageB = await openDark(cdp, b.url);
    await pageB.until(CONNECTED, 'connected on kernel B');
    await pageB.until(`window.__prf.frames.length >= 30`, 'thirty animation frames');
    await new Promise((r) => setTimeout(r, 3_000)); // long enough for any write a restore would (wrongly) send
    const rec = await pageB.evaluate<Rec>(REC);
    expect(rec.startKeys).toEqual([]); // EMPTY localStorage at document start: nothing but the kernel can know the theme
    expect(rec.startHash).toMatch(/^#launch=[A-Za-z0-9_-]{43}&k=[A-Za-z0-9_-]+&look=day$/); // the page was loaded with the hint
    const painted = rec.frames.filter((f) => f.shell === 'visible');
    expect(painted.length).toBeGreaterThan(0);
    // G-PRF-01: every frame that showed the shell showed it in the chosen theme (never the Mac's dark one)
    expect([...new Set(painted.map((f) => f.theme))]).toEqual(['day']);
    expect(painted[0]!.boot).toBeNull();
    // before that the shell was held (not painted), and the hold was short
    const held = rec.frames.filter((f) => f.shell !== 'visible');
    for (const f of held) expect(f.boot).toBe('hold');
    // G-PRF-05: the FIRST frame, and every frame after it, has the Day ground: on a dark Mac, with an empty cache
    const dayGround = await pageB.evaluate<string>(`(() => { const own = getComputedStyle(document.documentElement).backgroundColor; return own !== 'rgba(0, 0, 0, 0)' ? own : getComputedStyle(document.body).backgroundColor; })()`);
    expect(dayGround).toMatch(/^rgb/);
    expect(held.length).toBeGreaterThan(0); // there WERE frames before the auth result: the hint is what themed them
    expect(rec.frames[0]!.boot).toBe('hold');
    expect(rec.frames[0]!.theme).toBe('day');
    expect(rec.frames[0]!.ground).toBe(dayGround);
    expect([...new Set(rec.frames.map((f) => f.theme))]).toEqual(['day']);
    expect([...new Set(rec.frames.map((f) => f.ground))]).toEqual([dayGround]);
    // boot.js cleared the hash before any other script ran, and wrote nothing to localStorage: no theme entry, no entry at all
    expect(rec.afterBoot).toMatchObject({ theme: 'day', keys: [], hash: '', app: 'function' }); // app: boot.js's hand-over is still untaken, so app.js has not run
    expect(rec.afterBoot!.attrs.filter((n) => /look|hint/i.test(n))).toEqual([]); // the look is on the page only as the theme the table gave
    for (const f of rec.frames) expect(f.hash).toBe('');
    // while the shell was held the cache held no theme: the theme entry is written by the auth result, never from the hint
    for (const f of held) expect(f.cache).toBeNull();
    expect(painted[0]!.t).toBeLessThan(800); // released by the auth result, not by boot.js's 800 ms bound
    expect(await pageB.evaluate<string>(`document.documentElement.getAttribute('data-theme')`)).toBe('day');
    // the kernel's values overwrote the (empty) cache
    expect(await pageB.evaluate<string | null>(`localStorage.getItem('gnomon.gui.theme')`)).toBe('day');

    /* ── G-PRF-04: the restored liability preset is a selection only ── */
    expect(await pageB.evaluate<string | null>(`localStorage.getItem('gnomon.voice.preset')`)).toBe('pieces'); // it WAS restored
    expect(await pageB.evaluate<string | null>(`localStorage.getItem('gnomon.dictation.delayMs')`)).toBe('3000');
    expect(rec.gum).toBe(0); // no microphone
    const kinds = rec.sent.map((f) => f.kind).filter((k): k is string => k !== null);
    expect(kinds.filter((k) => /voice|session|config\.prefs/.test(k))).toEqual([]); // no attach, no voice app start, no send, no write-back
    expect([...new Set(rec.sent.map((f) => f.method))].sort()).toEqual(['auth', 'hello', 'log.read', 'status'].sort());
    expect(['off', 'client-idle']).toContain(await pageB.evaluate<string>(`document.getElementById('voice-pill').dataset.state`)); // nothing attached, the voice app not started
    // the acknowledgement survived the restart through its kernel row: with an empty localStorage the sheet reads it
    // from status (looking needs the person's presses; they come AFTER the record above was taken)
    await openVoiceSettings(pageB);
    await pageB.until(`/acknowledged · today/.test(${RISK_TEXT})`, 'the risk row reading acknowledged after the restart');
    expect(await pageB.evaluate<boolean>(`!!document.querySelector('${RISK} [data-vs-act="risk"]')`)).toBe(false); // nothing to review again
    expect(ackAsks(await pageB.evaluate<Rec>(REC))).toBe(0); // and the page never asked on B
    expect(await pageB.evaluate<string[]>(`Object.keys(localStorage).filter((k) => k.startsWith('gnomon.voice.liabilityAck'))`)).toEqual([]);

    /* ── the control: the same kernel and stored theme, an empty cache again, the launch WITHOUT the look ── */
    const { browserContextId } = (await cdp.send('Target.createBrowserContext', {})) as { browserContextId: string };
    const pageC = await openDark(cdp, bControl.bare, {}, browserContextId);
    await pageC.until(CONNECTED, 'connected on kernel B without the look');
    await pageC.until(`window.__prf.frames.length >= 30`, 'thirty animation frames without the look');
    const recC = await pageC.evaluate<Rec>(REC);
    expect(recC.startKeys).toEqual([]);
    expect(recC.startHash).not.toMatch(/look/);
    const heldC = recC.frames.filter((f) => f.shell !== 'visible');
    const paintedC = recC.frames.filter((f) => f.shell === 'visible');
    expect(heldC.length).toBeGreaterThan(0);
    // the bug the hint fixes: with no look the empty ground is the Mac's (dark) until the auth result arrives
    expect([...new Set(heldC.map((f) => f.theme))]).toEqual(['night']);
    const nightGround = recC.frames[0]!.ground;
    expect(nightGround).not.toBe(dayGround);
    expect([...new Set(heldC.map((f) => f.ground))]).toEqual([nightGround]);
    // and the auth result still wins there: the painted shell is Day (G-PRF-01, unchanged)
    expect([...new Set(paintedC.map((f) => f.theme))]).toEqual(['day']);
    if (process.env.GNOMON_PRF_REPORT) fs.writeFileSync(process.env.GNOMON_PRF_REPORT, JSON.stringify({ portA: a.port, portB: b.port, firstPaintMs: painted[0]!.t, heldFrames: held.length, heldTheme: [...new Set(held.map((f) => f.theme))], lookB: b.look, dayGround, nightGround, afterBoot: rec.afterBoot, heldFramesNoLook: heldC.length, heldThemeNoLook: [...new Set(heldC.map((f) => f.theme))], firstPaintMsNoLook: paintedC[0]?.t, framesNoLook: recC.frames.slice(0, 6), frames: rec.frames.slice(0, 12), sentB: rec.sent, sentA: recA.sent }, null, 1));
  }, 120_000);
});

describe.runIf(!RUN_CHROME)('#config-prefs in headless Chrome over a restarted kernel (G-PRF-01, G-PRF-04, G-PRF-05)', () => {
  it.skip(HAVE_CHROME ? 'skipped: real Chrome runs on CI or when asked (GNOMON_BROWSER_TESTS=1, npm run test:browser)' : `skipped: Google Chrome is not installed at ${CHROME} (set GNOMON_TEST_CHROME to a Chrome binary)`, () => undefined);
});
