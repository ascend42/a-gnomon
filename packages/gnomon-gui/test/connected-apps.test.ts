/**
 * #gui-connected-apps (screens A to E and G of connected-apps-screens-2026-12-25.md): the facts and words
 * (core/apps.ts), what is drawn (ui/apps-panel.ts, over a tiny fake document) and the press path (ui/apps-press.ts)
 * against a stand-in kernel that answers in the contract's shapes (preview/apps-kernel.ts).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_SETTINGS, validateAppsSettings, validateAppView, validateAppLastPairing } from '@a-company/gnomon-contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appsStatusOf, APPS_WHY, appViewOf, GROUPS, pairFactsOf, settingKeysWithoutWords, SETTING_WORDS, SHARED_KEYS, typedValue } from '../src/core/apps.js';
import { RpcError } from '../src/core/client.js';
import { displayText, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { appsEl, appsForSettings, appsRepoEls, BUSY_COPY, NOTICE_COPY, NOTICE_SEEN_COPY, pairCardEl } from '../src/ui/apps-panel.js';
import { AppsPress, CARD_ARM_MS, IDLE_POLL_MS, VIEW_EVERY_MS, type HeldCard } from '../src/ui/apps-press.js';
import { appsKey, sectionEl } from '../src/ui/settings-sheet.js';
import { EXAMPLE_ID, EXAMPLE_REPOS, EXAMPLE_SESSIONS, EXAMPLE_TEAM, fakeApp, FakeApps, repoKeyOf, type AppsScenario, type FakeScope } from '../src/preview/apps-kernel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-25T14:06:00.000Z');

class El {
  readonly attrs = new Map<string, string>();
  readonly kids: Array<El | string> = [];
  className = '';
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.kids.push(c as El | string);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  all(): El[] {
    return [this, ...this.kids.flatMap((k) => (typeof k === 'string' ? [] : k.all()))];
  }
  text(): string {
    return this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join('');
  }
  at(n: string): string | undefined {
    return this.attrs.get(n);
  }
  has(c: string): boolean {
    return `${this.className} ${this.at('class') ?? ''}`.split(/\s+/).includes(c);
  }
}
const doc: MiniDoc = { createElement: (t: string) => new El(t) as unknown as MiniEl, createTextNode: (t: string) => t } as unknown as MiniDoc;
const ALL: FakeScope = { kind: 'all' };
const APP: FakeScope = { kind: 'app', teamId: EXAMPLE_TEAM, identifier: EXAMPLE_ID };
const SHOP = EXAMPLE_REPOS[0]!.repoKey;
const BASE: AppsScenario = { repos: EXAMPLE_REPOS, sessions: EXAMPLE_SESSIONS };
const tide = fakeApp(EXAMPLE_ID);

/** The page around the press path: the stand-in kernel, a feed, a sheet, and where focus is. */
function page(s: AppsScenario = BASE, o: { status?: () => unknown } = {}) {
  const k = new FakeApps(s, () => Date.now());
  const feed: Array<{ kind: string; at: string; principal: string; payload: unknown }> = [];
  const add = (kind: string, payload: Record<string, unknown>, principal = 'p:ab12cd34/kernel'): void => void feed.push({ kind, at: new Date().toISOString(), principal, payload });
  k.onRow = (kind, payload) => add(kind, payload);
  const x = {
    k, feed, add,
    sheet: true, visible: true, linked: true, focus: 'section' as 'section' | 'sheet' | 'elsewhere',
    focused: [] as string[], repaints: 0, keyPaints: 0, clocks: [] as number[], said: [] as string[], toasts: [] as Array<{ text: string; key?: string; persistent: boolean }>,
    approves: [] as unknown[], approve: async (): Promise<void> => k.accept(), stamped: [] as string[], hold: false,
    status: null as unknown,
    verified: ['accept', 'reject'] as readonly string[] | null,
    press: null as unknown as AppsPress,
    root: (): El => appsEl(doc, x.press.view()) as unknown as El,
    text: (): string => x.root().text(),
    find: (act: string, value?: string): El | undefined => x.root().all().find((e) => e.at('data-lm-act') === `app:${act}` && (value === undefined || e.at('data-lm-value') === value)),
    /** press the key as the sheet does: a disabled one does nothing */
    tap: (act: string, value?: string): void => {
      const e = x.find(act, value);
      if (!e) throw new Error(`no key app:${act} ${value ?? ''}`);
      if (e.at('aria-disabled') === 'true' || e.at('aria-busy') === 'true') return;
      x.press.press(`app:${act}`, e.at('data-lm-value') ?? null, true);
    },
    field: (at: string): El => x.root().all().find((e) => e.at('data-app-field') === at)!,
    set: (at: string): El => x.root().all().find((e) => e.at('data-ca-set') === at)!,
    flush: async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0)),
    card: (): HeldCard | null => {
      const c = k.card();
      return c ? { cardId: String(c.cardId), card: c, verified: x.verified } : null;
    },
    asked: (kind: string): number => k.asked.filter((a) => a.kind === kind).length,
  };
  x.press = new AppsPress({
    call: async (method, params) => {
      if (method === 'approve') {
        x.approves.push(params);
        return x.approve();
      }
      if (!x.linked) throw new Error('not connected');
      try {
        return structuredClone(k.request(params.kind as string, params.payload as Record<string, unknown>));
      } catch (e) {
        const r = (e as { refusal?: { code: string; reason: string; message: string; data: Record<string, unknown> } }).refusal;
        throw r ? new RpcError({ ...r, next: [] }) : e;
      }
    },
    status: () => x.status,
    linked: () => x.linked,
    own: () => s.appBound !== false,
    repoName: (key) => EXAMPLE_REPOS.slice(0, 2).find((r) => r.repoKey === key)?.label ?? null,
    feed: () => feed,
    card: x.card,
    now: () => Date.now(),
    refreshStatus: async () => {
      x.status = o.status ? o.status() : { apps: k.status() };
      x.press.statusChanged();
      if (x.sheet) x.press.afterPaint(); // the page repaints the open sheet after every status read
    },
    repaint: () => {
      x.repaints++;
      x.press.afterPaint();
    },
    sheetOpen: () => x.sheet,
    openSheet: () => {
      x.sheet = true;
      x.press.sheetOpened();
    },
    pageVisible: () => x.visible,
    focusIn: () => x.focus,
    focus: (sel) => (x.focused.push(sel), true),
    paintKeys: () => void x.keyPaints++,
    clocks: (left) => void x.clocks.push(left),
    say: (t) => void x.said.push(t),
    stamp: (id) => (x.stamped.push(id), x.hold),
    toast: (text, t) => void x.toasts.push({ text, persistent: t.persistent, ...(t.key ? { key: t.key.label } : {}) }),
  });
  return x;
}
type Page = ReturnType<typeof page>;
async function started(s: AppsScenario = BASE, o: { status?: () => unknown } = {}): Promise<Page> {
  const x = page(s, o);
  x.press.sheetOpened();
  await x.flush();
  x.focused.length = 0;
  x.repaints = 0;
  return x;
}
async function withCard(s: AppsScenario = {}): Promise<Page> {
  const x = await started({ ...BASE, card: {}, ...s });
  x.tap('connect');
  await x.flush();
  x.k.raise();
  await vi.advanceTimersByTimeAsync(3000 + CARD_ARM_MS + 100);
  return x;
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('the stand-in answers in the contract’s shapes', () => {
  it('request.app.view and lastPairing pass the contract’s own checks', async () => {
    const x = await started({ ...BASE, apps: [tide], settings: [{ scope: { kind: 'repo', repoKey: repoKeyOf('2') }, values: { repoShown: 'off' } }] });
    expect(validateAppView(x.k.view(tide.appId))).toEqual([]);
    x.k.end('connected', tide.appId);
    expect(validateAppLastPairing((x.k.status() as { lastPairing: unknown }).lastPairing)).toEqual([]);
  });
});

describe('A. nothing connected', () => {
  it('one sentence and one filled key; nothing else until an app is there', async () => {
    const x = await started();
    const sec = sectionEl(doc, appsForSettings(x.press.view(), '', null).section) as unknown as El;
    expect(sec.text()).toContain('Let another app on this Mac see which sessions are running. It can’t read messages, send text or approve anything.');
    expect(x.find('connect')!.text()).toBe('Connect an app');
    expect(x.find('connect')!.has('pri')).toBe(true);
    expect(x.text()).not.toContain('New projects');
  });
  it.each([
    ['helper-too-old', 'Update Gnomon to connect apps. Its helper is too old for this.'],
    ['no-root', 'Finish setting up Gnomon’s approval key first, then connect apps here.'],
    ['no-certificate', 'Gnomon can’t prove to other apps that it is Gnomon right now. Quit and reopen it, then try again.'],
    ['platform', 'Connecting apps works on a Mac only, for now.'],
    ['a-later-reason', APPS_WHY.unknown!],
  ])('%s: its sentence instead of the key; an app stays, with Disconnect only', async (why, words) => {
    const x = await started({ ...BASE, available: { available: false, why }, apps: [tide] });
    expect(x.text()).toContain(words);
    expect([x.find('connect'), x.find('open'), x.find('limits')]).toEqual([undefined, undefined, undefined]);
    expect(x.find('revoke')!.text()).toBe('Disconnect');
    expect(x.press.repoView(SHOP)).toBeNull();
  });
  it('an older kernel (no status.apps): one sentence, no control, no G rows, no polling', async () => {
    let reads = 0;
    const x = await started(BASE, { status: () => (reads++, { voice: {} }) });
    expect(x.text()).toBe('Update Gnomon to connect apps.');
    expect(x.root().all().filter((e) => e.tag === 'button')).toEqual([]);
    expect(x.press.repoView(SHOP)).toBeNull();
    const n = reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(n);
  });
  it('not connected to the kernel', async () => {
    const x = await started({ ...BASE, apps: [tide] });
    x.linked = false;
    x.press.statusChanged();
    expect(x.text()).toBe('Not connected to Gnomon. Reconnect to see your apps.');
  });
  it('a malformed status is left out, never guessed', () => {
    const st = appsStatusOf({ apps: { available: true, apps: [null, { appId: 4 }, { appId: 'app:x', binding: {} }], settings: ['x', { scope: { kind: 'repo', repoKey: 'no' }, rev: 1 }], pairing: { until: 'soon' } } })!;
    expect([st.apps, st.pairing, st.settings.size, st.why]).toEqual([[], null, 0, null]);
  });
  it('a browser tab: says so first; disconnect and narrowing work, widening and connecting do not', async () => {
    const x = await started({ ...BASE, appBound: false, apps: [tide], settings: [{ scope: ALL, values: { loopSessions: 'off' } }, { scope: { kind: 'repo', repoKey: SHOP }, values: { repoShown: 'off' } }] });
    expect(x.text().startsWith('Here you can turn things off and disconnect apps. To connect one or allow more, use the Gnomon app’s own window.')).toBe(true);
    expect(x.find('connect')).toBeUndefined();
    x.tap('limits');
    x.tap('group', 'sent');
    expect(x.find('set', 'all|loopSessions|on')!.at('aria-disabled')).toBe('true');
    expect(x.find('set', 'all|loopSessions|on')!.at('aria-describedby')).toBe('ca-own-line');
    expect(x.find('set', 'all|connect|off')!.at('aria-disabled')).toBeUndefined();
    x.tap('open', tide.appId);
    await x.flush();
    expect(x.find('show', SHOP)!.at('aria-disabled')).toBe('true');
    // a typed wider number says so and sends nothing
    const n = x.asked('request.app.settings');
    x.press.input('all|sessionsMax', '900');
    x.press.commit('all|sessionsMax', true);
    expect(x.set('all|sessionsMax').text()).toContain('✕ Only the Gnomon app’s own window can allow more');
    expect(x.asked('request.app.settings')).toBe(n);
    x.tap('set', 'all|connect|off');
    await x.flush();
    expect(x.k.setting(ALL, 'connect')).toBe('off');
  });
  it('connections off, and the app limit: a sentence, and the way back stays', async () => {
    const off = await started({ ...BASE, settings: [{ scope: ALL, values: { connect: 'off' } }] });
    expect(off.text()).toContain('Connections are off, so no app can connect.');
    expect(off.find('set', 'all|connect|on')!.at('aria-disabled')).toBeUndefined();
    const full = await started({ ...BASE, apps: [tide], settings: [{ scope: ALL, values: { appsMax: 1 } }] });
    expect(full.text()).toContain('1 of 1 apps are connected. Disconnect one, or raise the limit under Limits and timing.');
    expect(full.find('connect')).toBeUndefined();
  });
});

describe('B. the wait', () => {
  it('one press opens it with both choices on; focus goes to its lead line; a script’s press does nothing', async () => {
    const x = await started();
    x.press.press('app:connect', null, false);
    expect(x.k.asked).toEqual([]);
    x.tap('connect');
    await x.flush();
    expect(x.k.asked).toEqual([{ kind: 'request.app.pair', payload: { op: 'open', names: ['branch', 'project', 'title'], show: true } }]);
    expect(x.focused).toContain('#ca-wait-lead');
    const t = x.text();
    for (const w of ['In the other app, choose Connect to Gnomon.', '2:00 left · the code to compare shows here', 'Include names', 'Project, session and branch names. They can reveal client work; you can turn them off now or later.', 'Let it ask Gnomon to show a session', 'Cancel']) expect(t).toContain(w);
    expect(x.find('wait-names', 'on')!.at('aria-checked')).toBe('true');
  });
  it('the countdown asks for no repaint: none in 25 s of an unchanged wait', async () => {
    const x = await started();
    x.tap('connect');
    await x.flush();
    x.repaints = 0;
    x.clocks.length = 0;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(x.repaints).toBe(0);
    expect(x.clocks.length).toBeGreaterThanOrEqual(25);
  });
  it('“30 seconds left” is spoken once', async () => {
    const x = await started();
    x.tap('connect');
    await vi.advanceTimersByTimeAsync(110_000);
    expect(x.said.filter((s) => s === '30 seconds left')).toHaveLength(1);
  });
  it('a changed choice closes and opens again with it, and says nothing about the close', async () => {
    const x = await started();
    x.tap('connect');
    await x.flush();
    x.tap('wait-names', 'off');
    await x.flush();
    expect(x.k.asked.slice(1).map((a) => a.payload)).toEqual([{ op: 'close' }, { op: 'open', names: [], show: true }]);
    expect(x.text()).toContain('In the other app');
    expect(x.text()).not.toContain('Cancelled');
    expect(x.find('wait-names', 'off')!.at('aria-checked')).toBe('true');
  });
  it('shared settings are a ceiling: names off for every app shuts the choice and sends none', async () => {
    const x = await started({ ...BASE, settings: [{ scope: ALL, values: { names: [] } }] });
    x.tap('connect');
    await x.flush();
    expect(x.k.asked[0]!.payload.names).toEqual([]);
    expect(x.find('wait-names', 'on')!.at('aria-disabled')).toBe('true');
    expect(x.text()).toContain('Names are off for every app. Change that under Limits and timing.');
  });
  it('the wait is the kernel’s: closing Settings keeps it, a second window shows it', async () => {
    const x = await started();
    x.tap('connect');
    await x.flush();
    x.press.sheetClosed();
    x.sheet = false;
    expect(x.k.asked).toHaveLength(1);
    x.press.sheetOpened();
    x.sheet = true;
    await x.flush();
    expect(x.text()).toContain('In the other app, choose Connect to Gnomon.');
    const y = page({ ...BASE, waiting: true });
    y.add('request.app.pair', { op: 'open', names: ['project'], show: false }, 'p:example/me');
    y.press.sheetOpened();
    await y.flush();
    expect(y.find('wait-show', 'on')!.at('aria-checked')).toBe('false');
    expect(y.find('wait-names', 'on')!.at('aria-checked')).toBe('true');
    const z = await started({ ...BASE, waiting: true });
    expect(z.text()).toContain('What it may see was chosen in another window.');
  });
  it.each<[string, (x: Page) => Promise<void> | void, string]>([
    ['timed out', async () => void (await vi.advanceTimersByTimeAsync(121_000)), 'No app connected in 2 minutes. Nothing changed.'],
    ['cancelled', (x) => x.tap('cancel'), 'Cancelled. Nothing changed.'],
    ['too many tries', (x) => x.k.end('tries'), '◆ Stopped after 5 tries. If that wasn’t you, another program may be trying to connect. Nothing was connected.'],
    ['failed', (x) => x.k.end('failed'), 'Not connected. The connection stopped partway. Nothing changed; you can try again.'],
  ])('%s', async (_n, act, words) => {
    const x = await started();
    x.tap('connect');
    await x.flush();
    await act(x);
    await vi.advanceTimersByTimeAsync(3100);
    expect(x.text()).toContain(words);
    expect(x.find('connect')).toBeDefined();
    expect(x.focused.at(-1)).toBe('[data-lm-act="app:connect"]');
    // the line stays until the next press in the section
    x.tap('limits');
    expect(x.text()).not.toContain(words);
  });
  it('refused: busy elsewhere, or no answer', async () => {
    const x = await started({ ...BASE, refuse: 'silent' });
    x.tap('connect');
    await x.flush();
    expect(x.text()).toContain('Not started. Gnomon didn’t answer. Try again.');
  });
  it('with Settings closed: connected is a toast that leaves, too many tries one that stays, the rest say nothing', async () => {
    for (const [why, n] of [['connected', 1], ['tries', 1], ['expired', 0], ['declined', 0]] as const) {
      const x = await started({ ...BASE, card: {} });
      x.tap('connect');
      await x.flush();
      x.press.sheetClosed();
      x.sheet = false;
      if (why === 'connected') {
        x.k.raise();
        x.k.accept();
      } else x.k.end(why);
      await vi.advanceTimersByTimeAsync(3100);
      expect(x.toasts, why).toHaveLength(n);
      if (why === 'connected') expect(x.toasts[0]).toEqual({ text: `Connected ${EXAMPLE_ID}`, persistent: false, key: 'See what it sees' });
      if (why === 'tries') expect(x.toasts[0]!.persistent).toBe(true);
    }
  });
});

describe('C. the card', () => {
  it('shows in Settings in place of the wait; focus was in the section, so it goes to the card, never a key', async () => {
    const x = await withCard();
    const t = x.text();
    for (const w of ['Does the other app show this code?', 'If not, press Not now.', EXAMPLE_ID, `team ${EXAMPLE_TEAM}`, 'which sessions are running and their state, with project, session and branch names', 'Gnomon to show a session', 'read messages, send text or approve anything', 'until you disconnect it', 'left · your Mac then asks for your password and names this app']) expect(t).toContain(w);
    expect(t).not.toContain('In the other app, choose');
    expect(x.focused.at(-1)).toMatch(/^\.ca-pair\[data-card-id=/);
    expect(x.said).toContain('An app wants to connect. Compare the code.');
  });
  it('focus elsewhere in Settings stays there; the head line leads to the card', async () => {
    const x = await started({ ...BASE, card: {} });
    x.tap('connect');
    await x.flush();
    x.focus = 'sheet';
    x.focused.length = 0;
    x.k.raise();
    await vi.advanceTimersByTimeAsync(3100);
    expect(x.focused).toEqual([]);
    expect(x.press.headline()).toBe(true);
    x.press.press('app:compare', null, true);
    expect([x.focused, x.press.headline()]).toEqual([['.ca-pair'], false]);
  });
  it('Not now is first, neither key is filled, and both wait 500 ms', async () => {
    const x = await started({ ...BASE, card: {} });
    x.tap('connect');
    await x.flush();
    x.k.raise();
    x.press.cardChanged();
    const keys = (): El[] => x.root().all().filter((e) => e.tag === 'button' && ['app:not-now', 'app:accept'].includes(e.at('data-lm-act') ?? ''));
    expect(keys().map((k) => k.text())).toEqual(['Not now', 'The codes match · password']);
    expect(keys().some((k) => k.has('pri'))).toBe(false);
    expect(keys().map((k) => k.at('aria-disabled'))).toEqual(['true', 'true']);
    const id = String(x.k.card()!.cardId);
    await vi.advanceTimersByTimeAsync(CARD_ARM_MS - 1);
    x.press.press('app:accept', id, true);
    x.press.press('app:not-now', id, true);
    expect([x.approves.length, x.asked('request.app.pair')]).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(keys().map((k) => k.at('aria-disabled'))).toEqual([undefined, undefined]);
  });
  it('no Enter accepts: Enter and a held Space on the accept key are stopped; Not now takes Enter', () => {
    const on = (act: string, key: string, repeat = false): boolean => {
      let stopped = false;
      const el = { dataset: { lmAct: act }, closest: (s: string) => (s === '[data-lm-act]' ? el : null) };
      appsKey({ target: el, key, repeat, preventDefault: () => void (stopped = true) } as unknown as KeyboardEvent);
      return stopped;
    };
    expect([on('app:accept', 'Enter'), on('app:accept', ' ', true), on('app:accept', ' '), on('app:not-now', 'Enter')]).toEqual([true, true, false, false]);
  });
  it('no generic path reaches it: no data-decision, no default, no title but the hash, and the palette opens Settings only', async () => {
    const x = await withCard();
    const card = pairCardEl(doc, x.press.pairCard()!) as unknown as El;
    expect(card.all().filter((e) => e.at('data-decision') !== undefined || e.at('data-default') !== undefined || e.at('accesskey') !== undefined)).toEqual([]);
    expect(card.all().map((e) => e.at('title')).filter(Boolean)).toEqual([`contentHash ${String(x.k.card()!.contentHash)}`]);
  });
  it('the code is in the card only: never a title, a label of the card, a live line, a toast or what is sent', async () => {
    const x = await withCard();
    const id = String(x.k.card()!.cardId);
    const all = (appsEl(doc, x.press.view()) as unknown as El).all();
    for (const e of all) for (const [n, v] of e.attrs) expect(v.replace(/\D/g, '').includes('481902') && n !== 'data-card-id', `${n}=${v}`).toBe(false);
    const spoken = all.find((e) => e.text() === 'Code: 4 8 1, 9 0 2');
    expect(spoken?.has('sr-only')).toBe(true);
    x.press.press('app:accept', id, true);
    await x.flush();
    expect(JSON.stringify([x.said, x.toasts, x.approves, x.k.asked])).not.toMatch(/481902|4 8 1/);
    for (const f of ['src/ui/apps-press.ts', 'src/ui/apps-panel.ts', 'src/core/apps.ts']) expect(readFileSync(path.join(ROOT, f), 'utf8')).not.toMatch(/console\./);
  });
  it('accept is one approve of this card; while the Mac asks the key is busy; then CONNECTED, the row opens itself', async () => {
    const x = await withCard();
    let go!: () => void;
    x.approve = () => new Promise<void>((r) => (go = () => (x.k.accept(), r())));
    const id = String(x.k.card()!.cardId);
    x.tap('accept');
    expect(x.find('accept')!.text()).toBe('Waiting for your password…');
    expect(x.find('accept')!.at('aria-busy')).toBe('true');
    x.press.press('app:accept', id, true);
    go();
    await x.flush();
    expect(x.approves).toEqual([{ cardId: id, decision: 'accept' }]);
    expect(x.stamped).toEqual([id]);
    expect(x.text()).toContain(`Connected. This is what ${EXAMPLE_ID} sees now. You can hide any of it.`);
    expect(x.text()).toContain('It sees 6 sessions now');
    expect(x.focused.some((f) => f.startsWith('[data-ca-name='))).toBe(true);
  });
  it('a cancelled password keeps the card, and says so', async () => {
    const x = await withCard();
    x.approve = () => Promise.reject(new RpcError({ code: 'FORBIDDEN', reason: 'presence', message: 'presence was not proved', next: [], data: {} }));
    x.tap('accept');
    await x.flush();
    expect(x.text()).toContain('Not connected yet. The password wasn’t entered.');
    expect(x.find('accept')!.text()).toBe('The codes match · password');
    expect(x.approves).toHaveLength(1);
  });
  it('Not now closes with no password', async () => {
    const x = await withCard();
    x.tap('not-now');
    await x.flush();
    expect(x.k.asked.at(-1)).toEqual({ kind: 'request.app.pair', payload: { op: 'close' } });
    expect(x.approves).toEqual([]);
    expect(x.text()).toContain('Not connected. The app was told no.');
  });
  it('the code ran out; the other app stopped (the wait goes on)', async () => {
    const x = await withCard();
    x.k.withdraw();
    await vi.advanceTimersByTimeAsync(3100);
    expect(x.text()).toContain('The other app stopped. Still waiting; choose Connect to Gnomon there again.');
    expect(x.text()).toContain('In the other app, choose Connect to Gnomon.');
    x.k.raise();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(x.text()).toContain('The code ran out. Nothing changed.');
  });
  it('connected again keeps its settings', async () => {
    const x = await started({ ...BASE, apps: [tide], card: {} });
    x.tap('connect');
    await x.flush();
    x.k.raise();
    await vi.advanceTimersByTimeAsync(3600);
    x.tap('accept');
    await x.flush();
    expect(x.text()).toContain('Connected again. Its settings are as you left them.');
  });
  it('no code, a changed detail, or a row that says something else: no accept key, and why', async () => {
    const none = await withCard({ card: { code: null } });
    expect(none.find('accept')).toBeUndefined();
    expect(none.text()).toContain('This card has no code to compare, so it can’t be accepted. Press Not now and try again.');
    const row = await withCard({ card: { names: [], rowNames: ['branch', 'project', 'title'] } });
    expect(row.find('accept')).toBeUndefined();
    expect(row.text()).toContain('What this card would sign isn’t what it shows');
    const x = await withCard();
    const c = structuredClone(x.k.card()!) as { block: { children: Array<{ detail?: { code: string } }> } };
    expect(pairFactsOf(c as never).ok).toBe(true);
    c.block.children[1]!.detail!.code = '111111';
    expect(pairFactsOf(c as never)).toEqual({ ok: false, why: 'code' });
    x.verified = ['reject'];
    expect(x.find('accept')).toBeUndefined();
    expect(x.find('not-now')).toBeDefined();
  });
  it('a development build warns; without names or show, the card says so', async () => {
    const x = await withCard({ card: { development: true, names: [], show: false, until: '2027-01-24T14:06:00.000Z', sameTeam: true } });
    const t = x.text();
    expect(t).toContain('◆ Development build: other programs on this Mac can control it.');
    expect(t).toContain('which sessions are running and their state, without names');
    expect(t).toContain('until Jan 24 2027 14:06');
    expect(t).toContain(', the same team as Gnomon');
    expect(t).not.toContain('can ask');
  });
  it('closing Settings over the stack makes both keys wait again', async () => {
    const x = await withCard();
    await vi.advanceTimersByTimeAsync(CARD_ARM_MS);
    expect(x.press.pairCard()!.ready).toBe(true);
    x.press.sheetClosed();
    expect(x.press.pairCard()!.ready).toBe(false);
  });
});

describe('D. connected apps', () => {
  it('every state has its mark and its words', async () => {
    const id = (n: string): string => `com.example.${n}`;
    const x = await started({
      ...BASE,
      apps: [
        fakeApp(id('a'), { lastRefused: { at: '2026-12-25T13:52:00.000Z', why: 'program-changed' } }),
        fakeApp(id('b'), { connected: false, lastSeenAt: '2026-12-24T18:20:00.000Z', development: true, lastRefused: { at: null, why: 'development' } }),
        fakeApp(id('c'), { connected: false }),
        fakeApp(id('d'), { connected: false }),
        fakeApp(id('e'), { connected: false, until: '2026-12-20T10:00:00.000Z' }),
        fakeApp(id('f'), { connected: false, revokePending: true }),
      ],
      settings: [{ scope: { kind: 'app', teamId: EXAMPLE_TEAM, identifier: id('d') }, values: { connect: 'off' } }],
    });
    const rows = x.root().all().filter((e) => e.at('data-ca-app'));
    const t = rows.map((r) => r.text());
    expect(t[0]).toContain(`●com.example.a`);
    expect(t[0]).toContain(`connected now · team ${EXAMPLE_TEAM}`);
    expect(t[0]).toMatch(/◆ Another program tried to use this app’s connection at .*13:52\. Gnomon refused it\. If you didn’t expect that, disconnect this app and connect it again\./);
    expect(t[1]).toContain('○');
    expect(t[1]).toContain(`last seen Dec 24 18:20 · team ${EXAMPLE_TEAM} · development build`);
    expect(t[1]).toContain('◆ A development build of this app tried to connect. Those are off, so Gnomon refused it.');
    expect(t[2]).toContain('not seen yet');
    expect(t[3]).toContain('paused');
    expect(t[4]).toContain('ended Dec 20, as you set');
    expect(t[4]).toContain('Connect again · password');
    expect(t[5]).toContain('Disconnected, not saved yet. It can’t connect now. Gnomon keeps trying to save this; if Gnomon restarts first, check this list again.');
    expect(rows[5]!.all().filter((e) => e.tag === 'button')).toEqual([]);
  });
  it('Disconnect acts on the first press, says so until Settings closes, and focus goes to the next app', async () => {
    const b = fakeApp('com.example.lanternwatch');
    const x = await started({ ...BASE, apps: [tide, b] });
    expect(x.find('revoke', tide.appId)!.at('aria-label')).toBe(`Disconnect ${EXAMPLE_ID}`);
    x.tap('revoke', tide.appId);
    await x.flush();
    expect(x.k.asked.at(-1)).toEqual({ kind: 'request.app.revoke', payload: { appId: tide.appId } });
    expect(x.text()).toContain(`Disconnected ${EXAMPLE_ID}. Connecting it again takes your password.`);
    expect(x.focused.at(-1)).toBe(`[data-lm-act="app:open"][data-lm-value="${b.appId}"]`);
    x.press.sheetClosed();
    expect(x.text()).not.toContain('Disconnected');
  });
  it('a disconnect that got no answer keeps the app and says so', async () => {
    const x = await started({ ...BASE, apps: [tide], refuse: 'silent' });
    x.tap('revoke', tide.appId);
    await x.flush();
    expect(x.text()).toContain('Not disconnected. Gnomon didn’t answer. Try again.');
    expect(x.find('revoke', tide.appId)).toBeDefined();
  });
  it('connect again for more than was granted keeps what it has and adds what was missing', async () => {
    const x = await started({ ...BASE, apps: [fakeApp(EXAMPLE_ID, { names: [], scopes: ['view'] })] });
    x.tap('open');
    await x.flush();
    expect(x.text()).toContain('You connected it without names. To send them, connect it again; its settings stay.');
    expect(x.text()).toContain('You connected it without this. To allow it, connect it again; its settings stay.');
    expect(x.find('set', `${tide.appId}|appShow|on`)!.at('aria-disabled')).toBe('true');
    x.tap('again', `${tide.appId}|names`);
    await x.flush();
    expect(x.k.asked.at(-1)!.payload).toEqual({ op: 'open', names: ['branch', 'project', 'title'], show: false });
  });
});

describe('E. what an app can see', () => {
  const S: AppsScenario = { ...BASE, apps: [tide], settings: [{ scope: { kind: 'repo', repoKey: repoKeyOf('2') }, values: { repoShown: 'off' } }, { scope: { kind: 'repo', repoKey: repoKeyOf('3') }, values: { names: [] } }] };
  const opened = async (s: AppsScenario = S): Promise<Page> => {
    const x = await started(s);
    x.tap('open', s.apps![0]!.appId);
    await x.flush();
    return x;
  };
  it('ink is what the app gets; grey has words, and begins with a hidden “not sent:”', async () => {
    const x = await opened();
    const t = x.text();
    for (const w of ['It sees 5 sessions now', 'Ink is what the app gets. Grey is only for you.', 'Checkout rounding · claude · fix/rounding', 'no name of its own, so none is sent', '· names not sent', 'Not sent: 1 loop session', 'Not sent: ledger-tools']) expect(t).toContain(w);
    expect(t).not.toContain('from this app');
    const grey = x.root().all().filter((e) => e.has('ca-mine') && e.text().includes('Tide tables'));
    expect(grey[0]!.text().startsWith(' not sent: ')).toBe(true);
    expect(x.find('hide', SHOP)!.at('aria-label')).toBe('Hide storefront from connected apps');
  });
  it('asked only while the row, the sheet and the page show; at 5 s; one at a time; stopped when closed', async () => {
    const x = await started(S);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(x.asked('request.app.view')).toBe(0);
    x.tap('open', tide.appId);
    await x.flush();
    expect(x.asked('request.app.view')).toBe(1);
    await vi.advanceTimersByTimeAsync(VIEW_EVERY_MS * 3);
    expect(x.asked('request.app.view')).toBe(4);
    x.visible = false;
    await vi.advanceTimersByTimeAsync(30_000);
    const n = x.asked('request.app.view');
    expect(n).toBeLessThanOrEqual(5);
    x.visible = true;
    x.press.wake();
    await x.flush();
    expect(x.asked('request.app.view')).toBe(n + 1);
    x.tap('open', tide.appId);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(x.asked('request.app.view')).toBe(n + 1);
    x.tap('open', tide.appId);
    await x.flush();
    x.press.sheetClosed();
    x.sheet = false;
    const m = x.asked('request.app.view');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(x.asked('request.app.view')).toBe(m);
  });
  it('Hide and Hide names are per project, for every app; Send names clears the project’s own value', async () => {
    const x = await opened();
    x.tap('hide', SHOP);
    await x.flush();
    expect(x.k.asked.filter((a) => a.kind === 'request.app.settings').at(-1)!.payload).toEqual({ scope: { kind: 'repo', repoKey: SHOP }, base: 0, set: { repoShown: 'off' } });
    expect(x.text()).toContain('Not sent: storefront');
    expect(x.focused.at(-1)).toBe(`[data-lm-act="app:show"][data-lm-value="${SHOP}"]`);
    x.tap('show', SHOP);
    await x.flush();
    expect(x.k.setting({ kind: 'repo', repoKey: SHOP }, 'repoShown')).toBeUndefined(); // shown is what every project is
    x.tap('names-on', repoKeyOf('3'));
    await x.flush();
    expect(x.k.asked.filter((a) => a.kind === 'request.app.settings').at(-1)!.payload).toEqual({ scope: { kind: 'repo', repoKey: repoKeyOf('3') }, base: 1, set: { names: null } });
  });
  it('empty, all hidden, paused, and a list that did not load', async () => {
    expect((await opened({ ...S, sessions: [] })).text()).toContain('Nothing to show it nowSessions appear here as you start them.');
    expect((await opened({ ...S, sessions: EXAMPLE_SESSIONS.filter((s) => s.repoKey === repoKeyOf('2')) })).text()).toContain('Every project with sessions is hidden.');
    const p = await opened({ ...S, settings: [{ scope: APP, values: { connect: 'off' } }] });
    expect(p.text()).toContain('It sees nothing while it can’t connect');
    expect(p.asked('request.app.view')).toBe(0);
    const f = await opened({ ...S, refuse: { kind: 'request.app.view', code: 'INTERNAL', reason: 'x', message: 'x' } });
    expect(f.text()).toContain('Couldn’t read what it sees.');
    f.tap('view-again');
    await f.flush();
    expect(f.text()).toContain('It sees 5 sessions now');
  });
  it('48 sessions: twelve, then all; cut by the limit says so', async () => {
    const many = Array.from({ length: 48 }, (_, i) => ({ ...EXAMPLE_SESSIONS[0]!, title: `Work ${i}` }));
    const x = await opened({ ...S, sessions: many, settings: [{ scope: ALL, values: { sessionsMax: 20 } }] });
    const lines = (): number => x.root().all().filter((e) => e.has('ca-ses') && e.text().includes('Work')).length;
    expect(lines()).toBe(12);
    expect(x.text()).toContain('Only 20 are sent. Change that under Limits for this app.');
    x.tap('all');
    expect(lines()).toBe(20);
  });
  it('an answer that is not the contract’s, or places a session nowhere, is not shown; a new state word is', () => {
    const k = new FakeApps(S, () => NOW);
    const v = k.view(tide.appId) as { view: { sessions: Array<Record<string, unknown>> }; sessions: Array<Record<string, unknown>> };
    expect(appViewOf({ ...v, extra: 1 }, NOW)).toBeNull();
    const lost = structuredClone(v);
    delete lost.sessions[0]!.alias;
    expect(appViewOf(lost, NOW)).toBeNull();
    const later = structuredClone(v);
    later.view.sessions[0]!.state = 'paused';
    later.sessions[0]!.state = 'paused';
    expect(appViewOf(later, NOW)!.projects[0]!.sessions[0]).toMatchObject({ state: 'paused', mark: '' });
  });
  it('a shared setting that is off is off here too, and says so; an app’s own value can go back to the shared one', async () => {
    const x = await opened({ ...S, settings: [{ scope: ALL, values: { appShow: 'off' } }, { scope: APP, values: { pace: 1000 } }] });
    expect(x.find('set', `${tide.appId}|appShow|on`)!.at('aria-disabled')).toBe('true');
    expect(x.set(`${tide.appId}|appShow`).text()).toContain('Off for every app, so it’s off here too.');
    x.tap('app-limits');
    expect(x.set(`${tide.appId}|sessionsMax`).text()).toContain('shared');
    expect(x.set(`${tide.appId}|pace`).text()).toContain('only this app · use the shared one');
    x.tap('clear', `${tide.appId}|pace`);
    await x.flush();
    expect(x.k.asked.filter((a) => a.kind === 'request.app.settings').at(-1)!.payload).toEqual({ scope: APP, base: 1, set: { pace: null } });
    x.press.input(`${tide.appId}|sessionsMax`, '300');
    x.press.commit(`${tide.appId}|sessionsMax`, true);
    expect(x.set(`${tide.appId}|sessionsMax`).text()).toContain('✕ at most 256, as for every app');
  });
  it('what an app’s own wider value sends is shown as sent, never as off', async () => {
    const x = await opened({ ...S, settings: [{ scope: ALL, values: { names: [] } }, { scope: APP, values: { names: ['project'] } }] });
    expect(x.find('name', `${tide.appId}|names|project`)!.at('aria-pressed')).toBe('true');
  });
});

describe('limits and timing', () => {
  const S: AppsScenario = { ...BASE, apps: [tide] };
  const openAll = async (s: AppsScenario = S, g = 'showing'): Promise<Page> => {
    const x = await started(s);
    x.tap('limits');
    x.tap('group', g);
    return x;
  };
  it('all 24 settings of the contract have a place and words', async () => {
    expect(settingKeysWithoutWords()).toEqual([]);
    expect([...SHARED_KEYS, ...GROUPS.flatMap((g) => g.keys)].sort()).toEqual(APP_SETTINGS.map((r) => r.key).sort());
    expect(Object.keys(SETTING_WORDS)).toHaveLength(24);
    const x = await started(S);
    x.tap('limits');
    const seen = new Set<string>();
    for (const g of GROUPS) {
      x.tap('group', g.id);
      for (const e of x.root().all()) if (e.at('data-ca-set')?.startsWith('all|')) seen.add(e.at('data-ca-set')!.slice(4));
      expect(x.root().all().filter((e) => e.tag === 'details' && e.at('open') !== undefined)).toHaveLength(1);
    }
    expect(seen.size).toBe(24);
  });
  it('every warned value asks first, with its own question; every normal one does not', async () => {
    for (const row of APP_SETTINGS) {
      if (row.type !== 'enum') continue;
      for (const v of row.order) {
        if (v === row.default) continue;
        const x = await openAll(S, GROUPS.find((g) => g.keys.includes(row.key))?.id ?? 'sent');
        x.tap('set', `all|${row.key}|${v}`);
        await x.flush();
        const warned = row.warned.includes(v);
        expect(x.asked('request.app.settings'), `${row.key} ${v}`).toBe(warned ? 0 : 1);
        if (warned) {
          expect(x.text()).toContain(SETTING_WORDS[row.key]!.ask!);
          expect(x.focused.at(-1)).toBe('[data-lm-act="app:ask-no"]');
          expect(x.find('set', `all|${row.key}|${row.default}`)!.at('aria-checked')).toBe('true');
          x.tap('ask-yes');
          await x.flush();
          expect(x.k.setting(ALL, row.key)).toBe(v);
        }
      }
    }
  });
  it('a number: Enter saves with the base rev; the usual range is the note; out of range keeps the typing', async () => {
    const x = await openAll();
    expect(x.set('all|showRate').text()).toContain('1 to 30');
    x.press.input('all|showRate', '12');
    x.press.commit('all|showRate', true);
    await x.flush();
    expect(x.k.asked.at(-1)!.payload).toEqual({ scope: ALL, base: 0, set: { showRate: 12 } });
    expect(x.field('all|showRate').at('value')).toBe('12');
    x.press.input('all|showRate', '99999');
    x.press.commit('all|showRate', true);
    expect(x.set('all|showRate').text()).toMatch(/✕ 1 to 600/);
    expect(x.field('all|showRate').at('value')).toBe('99999');
    expect(x.press.escape('all|showRate')).toBe(true);
    expect(x.field('all|showRate').at('value')).toBe('12');
  });
  it('a warned number: “Use 120 · Keep 6”; Keep puts it back; in force it has a way back', async () => {
    const x = await openAll();
    x.press.input('all|showRate', '120');
    x.press.commit('all|showRate', true);
    expect(x.text()).toContain('An app could keep bringing windows up while you work.');
    expect([x.find('ask-yes')!.text(), x.find('ask-no')!.text()]).toEqual(['Use 120', 'Keep 6']);
    x.tap('ask-no');
    expect(x.field('all|showRate').at('value')).toBe('6');
    expect(x.asked('request.app.settings')).toBe(0);
    x.press.input('all|showRate', '120');
    x.press.commit('all|showRate', true);
    x.tap('ask-yes');
    await x.flush();
    expect(x.set('all|showRate').text()).toContain('◆ past the usual 1 to 30 · back to 6');
    expect(x.text()).toContain('◆ 1 past the usual range');
    x.tap('clear', 'all|showRate');
    await x.flush();
    expect(x.k.asked.at(-1)!.payload).toEqual({ scope: ALL, base: 1, set: { showRate: null } });
  });
  it('changed elsewhere: read again, the typing kept, only Enter sends it again', async () => {
    const x = await openAll();
    x.press.input('all|showRate', '12');
    x.k.elsewhere(ALL, { showRate: 9 });
    x.press.commit('all|showRate', false);
    await x.flush();
    expect(x.set('all|showRate').text()).toContain('Not saved. It changed in another window; this is the current value.');
    expect(x.field('all|showRate').at('value')).toBe('12');
    const n = x.asked('request.app.settings');
    x.press.commit('all|showRate', false);
    expect(x.asked('request.app.settings')).toBe(n);
    x.press.commit('all|showRate', true);
    await x.flush();
    expect(x.k.setting(ALL, 'showRate')).toBe(12);
  });
  it('a half-typed number survives every repaint and a new status', async () => {
    const x = await openAll();
    x.press.input('all|showWait', '7');
    await vi.advanceTimersByTimeAsync(25_000);
    x.k.elsewhere(ALL, { pace: 300 });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(x.field('all|showWait').at('value')).toBe('7');
  });
  it.each([
    [{ kind: 'request.app.settings', code: 'FORBIDDEN', reason: 'app-window', message: 'm' }, 'Not saved. Only the Gnomon app’s own window can allow more.'],
    [{ kind: 'request.app.settings', code: 'FORBIDDEN', reason: 'app-above-grant', message: 'm' }, 'Not saved. You connected it without this. To allow it, connect it again.'],
    ['silent' as const, 'Not saved. Gnomon didn’t answer. Try again.'],
  ])('refused by the kernel: %j', async (refuse, words) => {
    const x = await openAll({ ...S, refuse });
    x.tap('set', 'all|appShow|off');
    await x.flush();
    expect(x.set('all|appShow').text()).toContain(words);
    expect(x.find('set', 'all|appShow|on')!.at('aria-checked')).toBe('true');
  });
  it('an entry that is not the contract’s shape: nothing is shown as in force', async () => {
    const x: Page = page(S, { status: () => ({ apps: { ...x.k.status(), settings: [{ scope: ALL, rev: 3 }] } }) });
    x.press.sheetOpened();
    await x.flush();
    expect([x.find('set', 'all|connect|on')!.at('aria-checked'), x.find('set', 'all|connect|off')!.at('aria-checked')]).toEqual(['false', 'false']);
    expect(x.set('all|connect').text()).toContain('Gnomon hasn’t told this page the value in force.');
  });
  it('status is the one source: a change elsewhere shows at the next read, a log row alone changes nothing', async () => {
    const x = await started({ ...S, settings: [{ scope: ALL, values: { pace: 300 } }] });
    expect(validateAppsSettings((x.k.status() as { settings: unknown }).settings)).toEqual([]);
    x.add('app.settings', { scope: ALL, rev: 9, values: { connect: 'off' } });
    expect(x.find('set', 'all|connect|on')!.at('aria-checked')).toBe('true');
    x.k.elsewhere(ALL, { connect: 'off' });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(x.find('set', 'all|connect|off')!.at('aria-checked')).toBe('true');
  });
  it('a capped value shows as its narrowed result, never wider', async () => {
    const x = await started({ ...S, settings: [{ scope: ALL, values: { sessionsMax: 100 }, caps: { connect: 'off', sessionsMax: 200, names: ['project'] } }] });
    expect(x.find('set', 'all|connect|off')!.at('aria-checked')).toBe('true');
    x.tap('limits');
    x.tap('group', 'sent');
    expect(x.field('all|sessionsMax').at('value')).toBe('100');
    expect(x.find('name', 'all|names|branch')!.at('aria-pressed')).toBe('false');
  });
  describe('narrowing for every app resets those set apart', () => {
    const SHOP_AT: FakeScope = { kind: 'repo', repoKey: SHOP };
    const NOTES_AT: FakeScope = { kind: 'repo', repoKey: EXAMPLE_REPOS[1]!.repoKey };
    const BOTH = `${EXAMPLE_REPOS[1]!.label} and storefront`;
    const APART: AppsScenario = { ...S, settings: [{ scope: ALL, values: { loopSessions: 'on' } }, { scope: NOTES_AT, values: { loopSessions: 'on' } }, { scope: SHOP_AT, values: { loopSessions: 'on' } }] };
    it('says which before the press; one press resets them; then says what it did', async () => {
      const x = await openAll(APART, 'sent');
      expect(x.set('all|loopSessions').text()).toContain(`Off here applies to ${BOTH} too · leave them as they are`);
      x.tap('set', 'all|loopSessions|off');
      await x.flush();
      expect(x.k.asked.at(-1)!.payload).toEqual({ scope: ALL, base: 1, set: { loopSessions: 'off' } });
      expect([x.k.setting(NOTES_AT, 'loopSessions'), x.k.setting(SHOP_AT, 'loopSessions')]).toEqual([undefined, undefined]);
      expect(x.set('all|loopSessions').text()).toContain(`Off for every app. This now applies to ${BOTH}.`);
      expect(x.said.at(-1)).toContain('This now applies to');
    });
    it('“leave them as they are” sends keepWider for that change only, and the row goes on saying who is apart', async () => {
      const x = await openAll(APART, 'sent');
      x.tap('keep', 'loopSessions');
      expect(x.set('all|loopSessions').text()).toContain(`Off here leaves ${BOTH} as they are · apply it there too`);
      x.tap('set', 'all|loopSessions|off');
      await x.flush();
      expect(x.k.asked.at(-1)!.payload).toEqual({ scope: ALL, base: 1, set: { loopSessions: 'off' }, keepWider: true });
      expect(x.set('all|loopSessions').text()).toContain(`Off for every app. Still as they were: ${BOTH}.`);
      x.tap('group', 'sent');
      x.tap('group', 'sent');
      expect(x.set('all|loopSessions').text()).toContain(`except ${BOTH}`);
      x.tap('set', 'all|loopSessions|on');
      await x.flush();
      expect(x.k.asked.at(-1)!.payload).toEqual({ scope: ALL, base: 2, set: { loopSessions: 'on' } });
    });
    it('nothing set apart: nothing extra, and no keepWider; a project this page can’t name is counted', async () => {
      const x = await openAll(S, 'sent');
      expect(x.set('all|loopSessions').text()).not.toMatch(/applies|leave|except/);
      const y = await openAll({ ...S, settings: [{ scope: { kind: 'repo', repoKey: repoKeyOf('9') }, values: { names: ['project'] } }] }, 'sent');
      expect(y.set('all|names').text()).toContain('Fewer names here applies to 1 project too · leave it as it is');
    });
    it('a number and a time say “if it has more”; a switch does not', async () => {
      const x = await openAll({ ...S, settings: [{ scope: APP, values: { sessionsMax: 512, pairLife: 30 } }] }, 'sent');
      expect(x.set('all|sessionsMax').text()).toContain(`A lower number here applies to ${EXAMPLE_ID} too, if it has more · leave it as it is`);
      x.tap('keep', 'sessionsMax');
      expect(x.set('all|sessionsMax').text()).toContain(`A lower number here leaves ${EXAMPLE_ID} as it is · apply it there too`);
      x.tap('group', 'connecting');
      expect(x.set('all|pairLife').text()).toContain(`A shorter time here applies to ${EXAMPLE_ID} too, if it has more`);
    });
    it('a value that is what every app has is sent as null, never a copy', async () => {
      const x = await openAll({ ...S, settings: [{ scope: APP, values: { removedSessions: 'off', names: ['project', 'title'] } }] }, 'sent');
      x.tap('open', tide.appId);
      x.tap('name', `${tide.appId}|names|branch`);
      await x.flush();
      expect(x.k.asked.filter((a) => a.kind === 'request.app.settings').at(-1)!.payload).toEqual({ scope: APP, base: 1, set: { names: null } });
    });
  });
  it('a kernel without connected apps: opening Settings reads no status', async () => {
    let reads = 0;
    const x = page(S, { status: () => (reads++, {}) });
    x.status = {};
    x.press.sheetOpened();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(0);
    expect(x.text()).toContain('Update Gnomon to connect apps.');
  });
  describe('an app connected with less', () => {
    const LESS: AppsScenario = { ...BASE, apps: [{ ...tide, scopes: ['view'], names: ['project'] }] };
    const opened = async (s: AppsScenario): Promise<Page> => {
      const x = await started(s);
      x.tap('open', tide.appId);
      x.tap('app-limits', tide.appId);
      await x.flush();
      return x;
    };
    it('every aria-describedby names a line that is there, and a shut key’s is the reason', async () => {
      for (const s of [LESS, { ...LESS, appBound: false }, { ...S, settings: [{ scope: ALL, values: { names: ['project'], appShow: 'off' } }] }] as AppsScenario[]) {
        const x = await opened(s);
        const all = x.root().all();
        const ids = new Set(all.map((e) => e.at('id') ?? (e as unknown as { id?: string }).id).filter(Boolean));
        const wants = all.map((e) => e.at('aria-describedby')).filter((v) => v !== undefined && v !== 'ca-own-line');
        expect(wants.length).toBeGreaterThan(0);
        expect(wants.filter((v) => !ids.has(v))).toEqual([]);
      }
      const x = await opened(LESS);
      const why = (act: string, v: string): string => {
        const id = x.find(act, v)!.at('aria-describedby');
        return x.root().all().find((e) => (e.at('id') ?? (e as unknown as { id?: string }).id) === id)!.text();
      };
      expect(why('name', `${tide.appId}|names|branch`)).toContain('You connected it without');
      expect(why('set', `${tide.appId}|appShow|on`)).toContain('You connected it without this.');
    });
    it('its limits leave out what it can’t do; an app that may show has them, by names that say what they are', async () => {
      const x = await opened(LESS);
      for (const k of ['showWindow', 'showKeyboard', 'appWindowApprove', 'showRate']) expect(x.set(`${tide.appId}|${k}`)).toBeUndefined();
      expect(x.set(`${tide.appId}|endedKeep`)).toBeDefined();
      const y = await opened(S);
      expect(['showWindow', 'showKeyboard', 'appWindowApprove', 'showRate', 'pairLife'].map((k) => (y.set(`${tide.appId}|${k}`).kids[0] as El).text())).toEqual(['Sessions open in', 'Showing one may take the keyboard', 'Approve in the small window', 'Requests a minute', 'If you connect it again, it lasts']);
    });
  });
  it('two changes at once go one after the other, each on the rev it finds', async () => {
    const x = await openAll(S, 'sent');
    x.tap('set', 'all|loopSessions|on');
    x.tap('set', 'all|removedSessions|on');
    await x.flush();
    await x.flush();
    expect(x.k.asked.filter((a) => a.kind === 'request.app.settings').map((a) => a.payload)).toEqual([
      { scope: ALL, base: 0, set: { loopSessions: 'on' } },
      { scope: ALL, base: 1, set: { removedSessions: 'on' } },
    ]);
  });
  it('new connections: until you disconnect, or days', async () => {
    const x = await openAll(S, 'connecting');
    x.tap('set', 'all|pairLife|days');
    expect(x.asked('request.app.settings')).toBe(0);
    x.press.input('all|pairLife', '30');
    x.press.commit('all|pairLife', true);
    await x.flush();
    expect(x.k.setting(ALL, 'pairLife')).toBe(30);
    expect(typedValue('pairLife', '366')).toBeNull();
    x.tap('set', 'all|pairLife|until-disconnected');
    await x.flush();
    expect(x.k.setting(ALL, 'pairLife')).toBe('until-disconnected');
  });
  it('Esc: the question, then the open row, then the fold, then Settings; during the wait Settings at once', async () => {
    const x = await openAll();
    x.tap('open', tide.appId);
    x.tap('set', 'all|showKeyboard|on');
    expect([1, 2, 3, 4, 5].map(() => x.press.escape(null))).toEqual([true, true, true, true, false]);
    const w = await started();
    w.tap('limits');
    w.tap('connect');
    await w.flush();
    expect(w.press.escape(null)).toBe(false);
    expect(w.asked('request.app.pair')).toBe(1);
  });
});

describe('G. in a project’s settings', () => {
  const rows = (x: Page): El[] => appsRepoEls(doc, x.press.repoView(SHOP)!) as unknown as El[];
  it('the same stored values as Hide and Hide names', async () => {
    const x = await started();
    expect(rows(x).map((r) => r.text())).toEqual(['Shown in connected appsOnOff', 'Include namesOnOffProject, session and branch names, for every connected app']);
    x.press.press('app:repo', `${SHOP}|names|off`, true);
    await x.flush();
    expect(x.k.setting({ kind: 'repo', repoKey: SHOP }, 'names')).toEqual([]);
    x.press.press('app:repo', `${SHOP}|names|on`, true);
    await x.flush();
    expect(x.k.setting({ kind: 'repo', repoKey: SHOP }, 'names')).toBeUndefined();
    x.press.press('app:repo', `${SHOP}|repoShown|off`, true);
    await x.flush();
    expect(rows(x)[1]!.text()).toContain('Hidden projects send nothing.');
    expect(rows(x)[1]!.all().filter((e) => e.tag === 'button').every((b) => b.at('aria-disabled') === 'true')).toBe(true);
  });
  it('one or two names: neither choice is pressed and the note says which', async () => {
    const x = await started({ ...BASE, settings: [{ scope: { kind: 'repo', repoKey: SHOP }, values: { names: ['project'] } }] });
    const r = rows(x)[1]!;
    expect(r.text()).toContain('Project names only');
    expect(r.all().filter((e) => e.at('aria-checked') === 'true')).toEqual([]);
  });
  it('no folder key: no rows', async () => {
    const x = await started();
    expect([x.press.repoView(null), x.press.repoView('billing')]).toEqual([null, null]);
  });
});

describe('hostile text is text', () => {
  const EVIL = '<img src=x onerror=alert(1)>\u202Egnp.exe';
  it('markup, right-to-left controls and very long names stay text, each in its own isolated span', async () => {
    const long = 'x'.repeat(80);
    const x = await started({ ...BASE, repos: [{ repoKey: SHOP, label: 'store\u202Efront' }], sessions: [{ ...EXAMPLE_SESSIONS[0]!, repoKey: SHOP, title: '<b>bold</b>' }, { ...EXAMPLE_SESSIONS[1]!, repoKey: SHOP, title: long }], apps: [tide] });
    x.tap('open', tide.appId);
    await x.flush();
    const all = x.root().all();
    expect(all.some((e) => ['b', 'img', 'script'].includes(e.tag))).toBe(false);
    expect(x.text()).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
    // the contract refuses a label with a direction control: the list then says it could not be read
    expect(x.text()).toContain('Couldn’t read what it sees.');
    const y = await started({ ...BASE, repos: [{ repoKey: SHOP, label: 'storefront' }], sessions: [{ ...EXAMPLE_SESSIONS[0]!, repoKey: SHOP, title: '<b>bold</b>' }, { ...EXAMPLE_SESSIONS[1]!, repoKey: SHOP, title: long }], apps: [tide] });
    y.tap('open', tide.appId);
    await y.flush();
    const span = y.root().all().find((e) => e.text() === '<b>bold</b>');
    expect(span?.has('ca-t')).toBe(true);
    expect(y.root().all().some((e) => e.tag === 'b')).toBe(false);
    expect(y.text()).toContain(long);
  });
  it('an identifier from status that is not one is still only text, its controls made visible', async () => {
    const x = await started({ ...BASE, apps: [fakeApp(EVIL)] });
    const n = x.root().all().find((e) => e.has('ca-app-n'))!;
    expect(n.all().every((e) => ['h4', 'strong'].includes(e.tag))).toBe(true);
    expect(n.text()).toBe(displayText(EVIL.slice(0, EVIL.lastIndexOf('.') + 1)) + 'exe');
    expect(n.text()).not.toContain('\u202E');
  });
  it('a 128-character identifier is shown whole on the card', async () => {
    const id = `com.example.${'a'.repeat(100)}.tideboard`;
    const x = await withCard({ card: { identifier: id } });
    expect(x.text()).toContain(id);
  });
  it('the styles isolate it, wrap it and never cut it', () => {
    const css = readFileSync(path.join(ROOT, 'static/styles.css'), 'utf8');
    expect(css).toMatch(/\.ca-t \{ unicode-bidi: isolate; overflow-wrap: anywhere; \}/);
    expect(css).toMatch(/\.ca-id \{[^}]*overflow-wrap: anywhere/);
  });
});

describe('F6 and the notice: a status line is said once, when it appears, and is drawn with no live region of its own', () => {
  /** one status read, as the page does it: the press path reads the status, then the sheet repaints */
  const read = async (x: Page, extra: Record<string, unknown> = {}): Promise<void> => {
    x.status = { apps: { ...x.k.status(), ...extra } };
    x.press.statusChanged();
    x.press.afterPaint();
    await x.flush();
  };

  it('the busy line is said once, when it first appears; repeated status reads and repaints do not say it again', async () => {
    const x = page({ ...BASE, busy: 'attempts' });
    x.press.sheetOpened();
    await read(x);
    await read(x);
    await read(x);
    expect(x.said.filter((t) => t === BUSY_COPY)).toHaveLength(1);
    const line = x.root().all().find((e) => e.has('ca-warn') && e.text().includes('Too many connection attempts'));
    expect(line, 'the busy line is drawn').toBeTruthy();
    expect(line!.at('role')).toBeUndefined();
    expect(line!.at('aria-live')).toBeUndefined();
  });

  it('the notice (status.apps.notice revokes-damaged) is one amber line at the top of Connected apps, said once', async () => {
    const x = page({ ...BASE, apps: [fakeApp(EXAMPLE_ID)] });
    x.press.sheetOpened();
    await read(x, { notice: 'revokes-damaged' });
    await read(x, { notice: 'revokes-damaged' });
    expect(x.said.filter((t) => t === NOTICE_COPY)).toHaveLength(1);
    expect(NOTICE_COPY).toBe('Gnomon couldn’t read its list of unfinished disconnects, so an app you disconnected may still be connected. Check the apps below and disconnect any you don’t want.');
    const root = x.root();
    expect(root.text().startsWith('◆ ' + NOTICE_COPY), 'the notice is the first thing in the section').toBe(true);
    const line = root.all().find((e) => e.has('ca-warn') && e.text().includes(NOTICE_COPY));
    expect(line!.at('role')).toBeUndefined();
  });

  it('I checked: one press sends request.app.notice (no password), the line goes, focus goes to the heading, and it is said once', async () => {
    const x = page({ ...BASE, apps: [fakeApp(EXAMPLE_ID)], notice: 'revokes-damaged' });
    x.press.sheetOpened();
    await read(x);
    x.tap('notice-seen');
    await x.flush();
    await read(x);
    expect(x.k.asked.filter((a) => a.kind === 'request.app.notice')).toEqual([{ kind: 'request.app.notice', payload: { seen: 'revokes-damaged' } }]);
    expect(x.root().text()).not.toContain(NOTICE_COPY);
    expect(x.said.filter((t) => t === NOTICE_SEEN_COPY)).toHaveLength(1);
    expect(x.focused).toContain('h3');
  });

  it('I checked refused: the line stays with the short failure text', async () => {
    const x = page({ ...BASE, apps: [fakeApp(EXAMPLE_ID)], notice: 'revokes-damaged' });
    x.press.sheetOpened();
    await read(x);
    x.k.refuseNext = { kind: 'request.app.notice', code: 'BAD_REQUEST', reason: 'busy', message: 'the list is busy' };
    x.tap('notice-seen');
    await x.flush();
    await read(x);
    expect(x.root().text()).toContain(NOTICE_COPY);
    expect(x.root().text()).toContain('the list is busy');
    expect(x.said.filter((t) => t === NOTICE_SEEN_COPY)).toHaveLength(0);
    // the refusal is spoken (the words the line shows), and focus stays on the key that was pressed, not the heading
    expect(x.said.some((t) => t.includes('the list is busy')), JSON.stringify(x.said)).toBe(true);
    expect(x.focused[0]).toBe('[data-lm-act="app:notice-seen"]');
  });

  it('a notice the validator refuses is not drawn', async () => {
    const x = page({ ...BASE, apps: [fakeApp(EXAMPLE_ID)] });
    x.press.sheetOpened();
    await read(x, { notice: 'bogus' });
    expect(x.root().text()).not.toContain(NOTICE_COPY);
    expect(x.said.filter((t) => t === NOTICE_COPY)).toHaveLength(0);
  });
});

describe('F6, F8: the live list resumes after a link drop; a wait keeps the names it was opened with', () => {
  it('F6: a read stopped by a link drop starts again when the link returns (statusChanged wakes the open row)', async () => {
    const x = await started({ ...BASE, apps: [tide] });
    x.tap('open', tide.appId);
    await x.flush();
    const before = x.asked('request.app.view');
    x.linked = false;
    x.press.statusChanged();
    await vi.advanceTimersByTimeAsync(120_000); // the read loop runs out while the link is down: it has no timer left
    x.linked = true;
    x.press.statusChanged();
    await x.flush();
    expect(x.asked('request.app.view')).toBeGreaterThan(before);
  });

  it('F8: “Let it ask” changed during a wait opened with some names reopens it with those names, not all of them', async () => {
    const x = await started({ ...BASE, apps: [fakeApp(EXAMPLE_ID, { names: ['project'], scopes: ['view'] })] });
    x.tap('open', tide.appId);
    await x.flush();
    x.tap('again', `${tide.appId}|show`);
    await x.flush();
    expect(x.k.asked.at(-1)!.payload).toEqual({ op: 'open', names: ['project'], show: true });
    x.tap('wait-show', 'off');
    await x.flush();
    expect(x.k.asked.at(-1)!.payload).toEqual({ op: 'open', names: ['project'], show: false });
  });
});

describe('not-listening: Gnomon cannot open the door for apps right now', () => {
  it('a plain line says it keeps trying, Connect is not offered, and a connected app can still be disconnected', async () => {
    const x: Page = page({ ...BASE, apps: [tide] }, { status: () => ({ apps: { ...x.k.status(), available: { available: false, why: 'not-listening' } } }) });
    x.press.sheetOpened();
    await x.flush();
    expect(x.text()).toContain('Gnomon can’t accept app connections right now. It keeps trying.');
    expect(x.text()).not.toContain('Quit and reopen');
    expect(x.find('connect')).toBeUndefined();
    const cut = x.find('revoke', tide.appId);
    expect(cut).toBeDefined();
    expect(cut!.at('aria-disabled')).not.toBe('true');
  });
});

describe('A3: while Gnomon cannot accept app connections, an open Settings keeps asking; the reason clears and Connect returns within one poll', () => {
  it.each([
    ['with apps', { ...BASE, apps: [tide] }],
    ['without apps', { ...BASE, apps: [] }],
  ] as const)('%s: the reason clears and Connect comes back after one poll', async (_name, s) => {
    let available: Record<string, unknown> = { available: false, why: 'not-listening' };
    const x: Page = page(s, { status: () => ({ apps: { ...x.k.status(), available } }) });
    x.press.sheetOpened();
    await x.flush();
    expect(x.text()).toContain('It keeps trying.');
    expect(x.find('connect')).toBeUndefined();
    available = { available: true };
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS + 1);
    await x.flush();
    expect(x.text()).not.toContain('It keeps trying.');
    expect(x.find('connect')).toBeDefined();
  });
});
