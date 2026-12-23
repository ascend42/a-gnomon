/**
 * #gui-prefs (core/prefs.ts): the page side of #config-prefs (spec §11.3; 8.3:linked-sessions slice 6). The store,
 * Aegis's rules for the slice, the legacy migration and the Layout parity the contract asked for.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_MODEL_ALIASES, PREF_KEYS, PREF_LAYOUT_KEYS, PREF_LAYOUT_NAME_MAX, PREF_LAYOUT_PANES, PREF_LAYOUT_WORKSHOP_PLACES, PREF_MOTIONS, PREF_SELECTION_ONLY_KEYS, PREF_THEMES, PREF_VALIDATORS, PREFS_HELLO_FEATURE, PREFS_WRITES_PER_MINUTE, VOICE_LIABILITY_ACK_HASH, validateConfigPrefsRequest, validateKindPayload, type VoicePreset } from '@a-company/gnomon-contracts';
import { describe, expect, it } from 'vitest';
import { GUI_FEATURES } from '../src/core/client.js';
import { applyPreset, PANES, placeWorkshop, PRESETS, serializeLayout, togglePane, WORKSHOP_PLACES } from '../src/core/commands.js';
import { CUSTOM, MODEL_CHOICES, rememberChoice, rememberedChoice } from '../src/core/model-picker.js';
import { actingPreset, cleanPrefs, LEGACY, legacyStorage, pageDelay, pageLayout, pageMotion, pageTheme, prefDelay, prefLayout, prefMotion, PREFS_DEBOUNCE_MS, PREFS_MIN_GAP_MS, PrefsStore, readLegacy, restoredModel, SENDS_PER_HOUR, SENDS_PER_MINUTE, type PrefsSendRequest } from '../src/core/prefs.js';
import type { MiniDoc } from '../src/core/render.js';
import { settingsModel } from '../src/core/settings.js';
import { ladderEntries, PAUSED_LINE, pausedFact, shownRungOf, voicePillOf } from '../src/core/voice-ladder.js';
import { acked, attachSend, liabilityAckOf, liabilityAckRequest } from '../src/core/voice-presets.js';
import { ladderEls } from '../src/ui/voice-settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');
const fnBody = (name: string): string => {
  const m = new RegExp(`\\n(?:async )?function ${name}\\([^\\n]*\\n([\\s\\S]*?)\\n}\\n`).exec(APP);
  if (!m) throw new Error(`app.ts has no function ${name}`);
  return m[1]!;
};

/** A minimal element for the pure DOM builders (core/render.ts MiniDoc): attributes and text only. */
class FEl {
  className = '';
  readonly attrs = new Map<string, string>();
  readonly children: Array<FEl | string> = [];
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl | string);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  get text(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join('');
  }
}
const FDOC = { createElement: () => new FEl(), createTextNode: (t: string) => t } as unknown as MiniDoc;

const KERNEL = 'p:abcd1234/kernel';
const HUMAN = 'p:abcd1234/founder';
const DEV = 'dev:abcd1234/mac-1';
const OTHER = 'dev:abcd1234/mac-2';
const CONN = 'conn:01JZZZZZZZZZZZZZZZZZZZZZZZ';
const HOSTILE = `<img src=x onerror=alert(1)>"'`;

class Cache {
  readonly m = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.m.set(k, v);
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

type Answer = (req: PrefsSendRequest) => unknown;
const refuse = (reason: string, data: Record<string, unknown> = {}, code = 'BAD_REQUEST'): never => {
  throw Object.assign(new Error(reason), { refusal: { code, reason, data } });
};
/** A store on a fake clock, fake timers and a scripted kernel. */
function rig(o: { cache?: Cache; answers?: Answer[] } = {}) {
  const cache = o.cache ?? new Cache();
  const sent: PrefsSendRequest[] = [];
  const answers = [...(o.answers ?? [])];
  let now = 1_000_000;
  let timers: Array<{ fn: () => void; at: number; ms: number }> = [];
  let held: { rev: number; values: Record<string, unknown> } = { rev: 0, values: {} };
  const store = new PrefsStore({
    cache,
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => void (timers = timers.filter((x) => x !== t)),
    send: async (req) => {
      sent.push(JSON.parse(JSON.stringify(req)) as PrefsSendRequest);
      const a = answers.shift();
      if (a) return a(req);
      // the default kernel: apply the set at the next rev
      const values = { ...held.values };
      for (const [k, v] of Object.entries(req.payload.set)) v === null ? delete values[k] : (values[k] = v);
      held = { rev: req.payload.base + 1, values };
      return { ...held, changed: true };
    },
  });
  /** Advance the clock, running every timer that comes due (and what they schedule), and let promises settle. */
  const run = async (ms = 0): Promise<void> => {
    const end = now + ms;
    for (;;) {
      await new Promise((r) => setImmediate(r));
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = Math.max(now, due.at);
      due.fn();
    }
    now = end;
    await new Promise((r) => setImmediate(r));
  };
  return { store, cache, sent, run, timers: () => timers.map((t) => t.ms), setHeld: (h: typeof held) => void (held = h) };
}
const row = (over: { principal?: string; envDevice?: string; payDevice?: string; rev?: number; prefs?: unknown; kind?: string } = {}) => {
  const payload = { principal: HUMAN, deviceId: over.payDevice ?? DEV, connId: CONN, rev: over.rev ?? 5, prefs: over.prefs ?? { theme: 'night' } };
  return { envelope: { kind: over.kind ?? 'config.prefs', principal: over.principal ?? KERNEL, deviceId: over.envDevice ?? DEV, payload }, payload };
};
const GATE = { ownDeviceId: DEV, kernelPrincipal: KERNEL };

describe('#gui-prefs: the page offers the hello feature and holds this device’s {rev, values}', () => {
  it('the hello offers `prefs`, the contract’s feature name', () => {
    expect(GUI_FEATURES).toContain(PREFS_HELLO_FEATURE);
  });

  it('every one of the 13 keys is in the store; groupsCollapsed and pinnedLocations have no legacy key', () => {
    expect(PREF_KEYS).toHaveLength(13);
    expect(PREF_KEYS.filter((k) => !LEGACY[k])).toEqual(['groupsCollapsed', 'pinnedLocations']);
    expect(PREF_KEYS.filter((k) => LEGACY[k]).map((k) => LEGACY[k]!.storageKey)).toEqual(['gnomon.gui.theme', 'gnomon.gui.motion', 'gnomon.gui.layout', 'gnomon.gui.pastOpen', 'gnomon.composer.tall', 'gnomon.model.last', 'gnomon.model.byFolder', 'gnomon.standing.offeredDay', 'gnomon.dictation.delayMs', 'gnomon.voice.preset', 'gnomon.voice.capture']);
    const { store } = rig();
    const h = `sha256:${'a'.repeat(64)}`;
    store.applyAuth({ rev: 2, values: { groupsCollapsed: [h], pinnedLocations: [h] } });
    expect(store.get('groupsCollapsed')).toEqual([h]);
    expect(store.get('pinnedLocations')).toEqual([h]);
  });

  it('applyAuth: the kernel’s values win over the cache and overwrite it; a key the kernel lacks leaves the cache', () => {
    const cache = new Cache({ 'gnomon.gui.theme': 'night', 'gnomon.gui.pastOpen': '1', 'gnomon.pin.other': 'kept' });
    const { store, sent, run } = rig({ cache });
    expect(store.kernel).toBe(false);
    expect(store.get('theme')).toBe('night'); // the first frame: the same-origin cache
    const seen: string[][] = [];
    store.subscribe((keys, source) => void (source === 'kernel' && seen.push(keys)));
    store.applyAuth({ rev: 4, values: { theme: 'day', composerTall: true } });
    expect(store.kernel).toBe(true);
    expect(store.rev).toBe(4);
    expect(store.get('theme')).toBe('day');
    expect(store.get('pastOpen')).toBeUndefined(); // not the kernel's: back to the default
    expect(cache.getItem('gnomon.gui.theme')).toBe('day');
    expect(cache.getItem('gnomon.composer.tall')).toBe('1');
    expect(cache.getItem('gnomon.gui.pastOpen')).toBeNull();
    expect(cache.getItem('gnomon.pin.other')).toBe('kept'); // not a preference key: untouched
    expect(seen).toEqual([['theme', 'pastOpen', 'composerTall']]);
    return run(5_000).then(() => expect(sent).toEqual([])); // rev > 0: nothing is migrated, nothing is written
  });

  it('G-PRF-01 (store half): an EMPTY cache on a new origin takes the kernel’s theme at auth', () => {
    const { store, cache } = rig();
    expect(pageTheme(store.get('theme'))).toBe('auto'); // until auth: the OS colour scheme
    store.applyAuth({ rev: 1, values: { theme: 'day' } });
    expect(pageTheme(store.get('theme'))).toBe('day');
    expect(cache.getItem('gnomon.gui.theme')).toBe('day');
  });

  it('validation fallback: a value outside its closed set, an unknown key and a malformed object read as defaults', () => {
    const { store } = rig();
    store.applyAuth({ rev: 3, values: { theme: 'neon', pastOpen: true, motion: 7, evil: 'x', layout: { name: 'desk' }, modelByFolder: { 'relative/path': 'opus' }, dictationDelayMs: 1 } });
    expect(store.values()).toEqual({ pastOpen: true });
    expect(store.rev).toBe(3);
    for (const bad of [null, 'x', [], { rev: -1, values: 'no' }, { rev: 1.5 }]) {
      const s = rig().store;
      s.applyAuth(bad);
      expect(s.values()).toEqual({});
      expect(s.rev).toBe(0);
    }
    expect(cleanPrefs({ theme: 'day', __proto__: { motion: 'full' } })).toEqual({ theme: 'day' }); // own keys only
  });

  it('an older kernel (no `prefs` in the auth result): localStorage exactly as before, and nothing is sent', async () => {
    const cache = new Cache({ 'gnomon.gui.theme': 'night', 'gnomon.gui.motion': 'reduce' });
    const { store, sent, run } = rig({ cache });
    store.applyAuth(undefined);
    expect(store.kernel).toBe(false);
    expect(store.get('theme')).toBe('night');
    store.set({ theme: 'day', composerTall: true });
    expect(cache.getItem('gnomon.gui.theme')).toBe('day');
    expect(cache.getItem('gnomon.composer.tall')).toBe('1');
    expect(cache.getItem('gnomon.gui.motion')).toBe('reduce');
    await run(60_000);
    expect(sent).toEqual([]);
  });
});

describe('#gui-prefs: a followed config.prefs row (Aegis: principal, device and rev)', () => {
  const fresh = () => {
    const r = rig();
    r.store.applyAuth({ rev: 4, values: { theme: 'day' } });
    return r;
  };
  it('applies this device’s kernel row with a higher rev, and tells subscribers', () => {
    const { store } = fresh();
    const seen: string[][] = [];
    store.subscribe((keys, source) => void (source === 'kernel' && seen.push(keys)));
    const r = row({ rev: 5, prefs: { theme: 'night', pastOpen: true } });
    expect(validateKindPayload('config.prefs', r.payload)).toEqual([]);
    expect(store.applyRow(r.envelope, r.payload, GATE)).toBe(true);
    expect(store.values()).toEqual({ theme: 'night', pastOpen: true });
    expect(store.rev).toBe(5);
    expect(seen).toEqual([['theme', 'pastOpen']]);
  });
  it.each([
    ['a principal that is not the kernel’s', row({ principal: HUMAN }), GATE],
    ['an envelope naming another device', row({ envDevice: OTHER }), GATE],
    ['a payload naming another device', row({ payDevice: OTHER }), GATE],
    ['another device’s row entirely', row({ envDevice: OTHER, payDevice: OTHER }), GATE],
    ['an equal rev', row({ rev: 4 }), GATE],
    ['a lower rev', row({ rev: 2 }), GATE],
    ['a payload outside the closed shape', row({ prefs: { theme: 'neon' } }), GATE],
    ['another kind', row({ kind: 'config.other' }), GATE],
    ['no known own device (status not read)', row(), { ownDeviceId: null, kernelPrincipal: KERNEL }],
    ['no known kernel principal', row(), { ownDeviceId: DEV, kernelPrincipal: null }],
  ])('ignores %s', (_n, r, gate) => {
    const { store } = fresh();
    expect(store.applyRow(r.envelope, r.payload, gate)).toBe(false);
    expect(store.values()).toEqual({ theme: 'day' });
    expect(store.rev).toBe(4);
  });
  it('ignores an envelope with no device, a non-object, and any row while the legacy store is in use', () => {
    const { store } = fresh();
    const r = row();
    const { deviceId: _d, ...noDevice } = r.envelope;
    expect(store.applyRow(noDevice, r.payload, GATE)).toBe(false);
    expect(store.applyRow(null, r.payload, GATE)).toBe(false);
    expect(store.applyRow(r.envelope, 'x', GATE)).toBe(false);
    const local = rig().store;
    expect(local.applyRow(r.envelope, r.payload, GATE)).toBe(false);
    expect(local.values()).toEqual({});
  });
});

describe('#gui-prefs: writes (debounced, coalesced, no-ops skipped, far below the kernel’s cap)', () => {
  it('a burst of changes becomes ONE request.config.prefs{base, set}; the reply’s rev is the next base', async () => {
    const { store, sent, run, timers } = rig();
    store.applyAuth({ rev: 4, values: { theme: 'auto' } });
    store.set({ theme: 'night' });
    store.set({ theme: 'day' });
    store.set({ pastOpen: true, composerTall: true });
    expect(timers()).toEqual([PREFS_DEBOUNCE_MS]);
    expect(sent).toEqual([]);
    await run(PREFS_DEBOUNCE_MS);
    expect(sent).toEqual([{ kind: 'request.config.prefs', payload: { base: 4, set: { theme: 'day', pastOpen: true, composerTall: true } } }]);
    expect(validateConfigPrefsRequest(sent[0]!.payload)).toEqual([]);
    expect(store.rev).toBe(5);
    expect(store.dirty).toBe(false);
    store.set({ theme: null }); // back to the default
    await run(10_000);
    expect(sent[1]).toEqual({ kind: 'request.config.prefs', payload: { base: 5, set: { theme: null } } });
    expect(store.get('theme')).toBeUndefined();
  });

  it('a no-op and a value outside its closed set are skipped: no change, no timer, no request', async () => {
    const { store, sent, run, timers, cache } = rig();
    store.applyAuth({ rev: 4, values: { theme: 'day', layout: prefLayout(applyPreset('desk')) } });
    const seen: unknown[] = [];
    store.subscribe((k) => void seen.push(k));
    expect(store.set({ theme: 'day' })).toEqual([]);
    expect(store.set({ layout: prefLayout(applyPreset('desk')) })).toEqual([]); // the same object, key order aside
    expect(store.set({ pastOpen: null })).toEqual([]); // already the default
    expect(store.set({ theme: 'neon' as never, motion: 'reduce' as never, modelByFolder: { rel: 'opus' } })).toEqual([]);
    expect(store.set({ dictationDelayMs: 1234 as never, standingOfferedDay: '15/12/2026' })).toEqual([]);
    expect(timers()).toEqual([]);
    await run(60_000);
    expect(sent).toEqual([]);
    expect(seen).toEqual([]);
    expect(cache.getItem('gnomon.gui.theme')).toBe('day');
  });

  it('stale-base: takes the kernel’s current rev and sends the pending patch again, ONCE', async () => {
    const stale: Answer = () => refuse('stale-base', { field: 'base', rev: 9 });
    const a = rig({ answers: [stale] });
    a.setHeld({ rev: 9, values: { pastOpen: true } });
    a.store.applyAuth({ rev: 4, values: {} });
    a.store.set({ theme: 'day' });
    await a.run(PREFS_DEBOUNCE_MS);
    expect(a.sent.map((r) => r.payload)).toEqual([{ base: 4, set: { theme: 'day' } }, { base: 9, set: { theme: 'day' } }]);
    expect(a.store.rev).toBe(10);
    expect(a.store.values()).toEqual({ pastOpen: true, theme: 'day' }); // the reply carries the whole object: the other tab's change too
    // a second stale-base in a row is not retried again: the change stays on this page, nothing loops
    const b = rig({ answers: [stale, stale] });
    b.store.applyAuth({ rev: 4, values: {} });
    b.store.set({ theme: 'day' });
    await b.run(120_000);
    expect(b.sent).toHaveLength(2);
    expect(b.store.get('theme')).toBe('day');
    expect(b.store.dirty).toBe(false);
  });

  it('rate-limited: waits retryAfterMs and tries again, ONCE', async () => {
    const limited: Answer = () => refuse('rate-limited', { why: 'rate-limited', retryAfterMs: 7_000 });
    const a = rig({ answers: [limited] });
    a.store.applyAuth({ rev: 4, values: {} });
    a.store.set({ theme: 'day' });
    await a.run(PREFS_DEBOUNCE_MS);
    expect(a.sent).toHaveLength(1);
    expect(a.timers()).toEqual([7_000]);
    await a.run(6_900);
    expect(a.sent).toHaveLength(1);
    await a.run(200);
    expect(a.sent.map((r) => r.payload)).toEqual([{ base: 4, set: { theme: 'day' } }, { base: 4, set: { theme: 'day' } }]);
    expect(a.store.rev).toBe(5);
    const b = rig({ answers: [limited, limited] });
    b.store.applyAuth({ rev: 4, values: {} });
    b.store.set({ theme: 'day' });
    await b.run(3_600_000);
    expect(b.sent).toHaveLength(2); // once, never a loop
  });

  it('a refusal the page cannot mend (bad-params, too-large) drops the write; the value stays applied on this page', async () => {
    const a = rig({ answers: [() => refuse('too-large', { maxBytes: 8192 })] });
    a.store.applyAuth({ rev: 4, values: {} });
    a.store.set({ theme: 'night' });
    await a.run(60_000);
    expect(a.sent).toHaveLength(1);
    expect(a.store.get('theme')).toBe('night');
    expect(a.store.dirty).toBe(false);
  });

  it('the link down: the change waits and is sent after the next auth, over the kernel’s values', async () => {
    const a = rig({ answers: [() => refuse('connection-closed', {}, 'CLOSED')] });
    a.store.applyAuth({ rev: 4, values: { pastOpen: true } });
    a.store.set({ theme: 'night' });
    await a.run(60_000);
    expect(a.sent).toHaveLength(1);
    expect(a.store.dirty).toBe(true);
    a.store.applyAuth({ rev: 6, values: { pastOpen: true, theme: 'day', composerTall: true } });
    expect(a.store.get('theme')).toBe('night'); // the human's own unsent change stays over the kernel's value
    await a.run(60_000);
    expect(a.sent[1]!.payload).toEqual({ base: 6, set: { theme: 'night' } });
  });

  it('the page’s own budget is far below the kernel’s: a held-down toggle sends at most 10 a minute and 100 an hour', async () => {
    expect(SENDS_PER_MINUTE).toBeLessThanOrEqual(PREFS_WRITES_PER_MINUTE / 3);
    expect(SENDS_PER_HOUR).toBeLessThanOrEqual(300 / 3);
    const { store, sent, run } = rig();
    store.applyAuth({ rev: 0, values: { theme: 'auto' } });
    let on = false;
    for (let i = 0; i < 600; i++) {
      store.set({ pastOpen: (on = !on) }); // a change every 100 ms for a minute
      await run(100);
    }
    expect(sent.length).toBeGreaterThan(1); // a steady stream is not starved: PREFS_MAX_WAIT_MS bounds the debounce
    expect(sent.length).toBeLessThanOrEqual(SENDS_PER_MINUTE + 1);
    for (let i = 0; i < 3_600; i++) {
      store.set({ pastOpen: (on = !on) }); // and one a second for the rest of the hour
      await run(1_000);
    }
    expect(sent.length).toBeLessThanOrEqual(SENDS_PER_HOUR + SENDS_PER_MINUTE);
    expect(PREFS_MIN_GAP_MS).toBeGreaterThanOrEqual(2_000);
  }, 60_000);
});

describe('#gui-prefs: the legacy localStorage values move to the kernel ONCE', () => {
  const legacy = (): Cache =>
    new Cache({
      'gnomon.gui.theme': 'day',
      'gnomon.gui.motion': 'reduce',
      'gnomon.gui.layout': serializeLayout(togglePane(applyPreset('desk'), 'stack')),
      'gnomon.gui.pastOpen': '1',
      'gnomon.composer.tall': '0',
      'gnomon.model.last': 'opus',
      'gnomon.model.byFolder': JSON.stringify({ '/Users/founder/work': 'sonnet' }),
      'gnomon.standing.offeredDay': '2026-12-15',
      'gnomon.dictation.delayMs': '8000',
      'gnomon.voice.preset': 'dictate',
      'gnomon.voice.capture': 'toggle',
      'gnomon.voice.liabilityAck.p:abcd1234/founder': 'x', // a consent record: never migrated
      'gnomon.kernelPublicKey.v1': 'PIN', // the key pin stays in localStorage
    });
  const WANT = {
    theme: 'day',
    motion: 'reduced',
    layout: { name: 'custom', visible: { sessions: true, transcript: true, stack: false, workshop: true }, stackWide: false, workshop: 'footer' },
    pastOpen: true,
    composerTall: false,
    modelLast: 'opus',
    standingOfferedDay: '2026-12-15',
    dictationDelayMs: 8000,
    voicePreset: 'dictate',
    voiceCapture: 'toggle',
  };

  it('rev 0 and nothing held: the legacy values are written (motion mapped; the folder map in its own request)', async () => {
    const cache = legacy();
    const { store, sent, run } = rig({ cache });
    expect(readLegacy(cache)).toEqual({ ...WANT, modelByFolder: { '/Users/founder/work': 'sonnet' } });
    expect(store.applyAuth({ rev: 0, values: {} })).toEqual([]); // nothing changes on the page
    await run(10_000);
    expect(sent.map((r) => r.payload)).toEqual([
      { base: 0, set: WANT },
      { base: 1, set: { modelByFolder: { '/Users/founder/work': 'sonnet' } } },
    ]);
    for (const r of sent) expect(validateConfigPrefsRequest(r.payload)).toEqual([]);
    expect(JSON.stringify(sent)).not.toMatch(/liabilityAck|kernelPublicKey|PIN/);
    expect(store.rev).toBe(2);
    expect(cache.getItem('gnomon.kernelPublicKey.v1')).toBe('PIN');
  });

  it('never again: not on a second auth at rev 0, not when the kernel already holds something, not with an empty cache', async () => {
    const a = rig({ cache: legacy(), answers: [() => refuse('bad-params')] });
    a.store.applyAuth({ rev: 0, values: {} });
    await a.run(10_000);
    const n = a.sent.length;
    a.store.applyAuth({ rev: 0, values: {} }); // a reconnect in the same page load
    await a.run(10_000);
    expect(a.sent).toHaveLength(n);
    const b = rig({ cache: legacy() });
    b.store.applyAuth({ rev: 3, values: { theme: 'night' } });
    await b.run(10_000);
    expect(b.sent).toEqual([]);
    expect(b.store.values()).toEqual({ theme: 'night' }); // the kernel wins; the old cache is overwritten
    expect(b.cache.getItem('gnomon.gui.pastOpen')).toBeNull();
    const c = rig();
    c.store.applyAuth({ rev: 0, values: {} });
    await c.run(10_000);
    expect(c.sent).toEqual([]);
  });

  it('a hostile or broken legacy value is not migrated', () => {
    const cache = new Cache({ 'gnomon.gui.theme': 'night" onload="x', 'gnomon.gui.layout': '{not json', 'gnomon.model.byFolder': JSON.stringify({ 'relative/x': 'opus' }), 'gnomon.dictation.delayMs': '1', 'gnomon.voice.preset': '__proto__', 'gnomon.gui.pastOpen': 'yes' });
    expect(readLegacy(cache)).toEqual({});
  });
});

describe('#gui-prefs: stored values reach the page only through fixed tables (Aegis must-nots)', () => {
  it('the motion mapping, both ways: the contract’s full | reduced | auto and the page’s reduce | system', () => {
    expect(PREF_MOTIONS.map((m) => [m, pageMotion(m)])).toEqual([['full', 'system'], ['reduced', 'reduce'], ['auto', 'system']]);
    expect([prefMotion('reduce'), prefMotion('system')]).toEqual(['reduced', 'auto']);
    for (const m of ['reduce', 'system'] as const) expect(pageMotion(prefMotion(m))).toBe(m);
    expect(LEGACY.motion!.parse('reduce')).toBe('reduced');
    expect(LEGACY.motion!.parse('system')).toBe('auto');
    expect(LEGACY.motion!.parse('reduced')).toBeUndefined(); // the page never stored the contract's word
    expect(LEGACY.motion!.serialize('reduced')).toBe('reduce');
    expect(LEGACY.motion!.serialize('full')).toBe('system');
    for (const bad of [undefined, null, 7, 'reduce', 'constructor', '__proto__', HOSTILE]) expect(pageMotion(bad)).toBe('system');
  });

  it('theme and delay: only the closed values come out; anything else is the default', () => {
    expect(PREF_THEMES.map((t) => pageTheme(t))).toEqual(['day', 'night', 'auto']);
    for (const bad of [undefined, null, 7, 'constructor', 'toString', '__proto__', `night ${HOSTILE}`]) expect(pageTheme(bad)).toBe('auto');
    expect([3000, 5000, 8000, 15000, 'off'].map((d) => pageDelay(d))).toEqual([3000, 5000, 8000, 15000, null]);
    expect([undefined, '3000', 1, 'on'].map((d) => pageDelay(d))).toEqual([undefined, undefined, undefined, undefined]);
    expect([prefDelay(null), prefDelay(5000)]).toEqual(['off', 5000]);
  });

  it('a hostile layout.name stays inert text: the layout is rebuilt from booleans and a table, and the name is never rendered', () => {
    const stored = { name: HOSTILE, visible: { sessions: true, transcript: false, stack: false, workshop: true }, stackWide: true, workshop: 'left' };
    expect(PREF_VALIDATORS.layout(stored)).toBeNull(); // the contract allows it: it is plain text
    const l = pageLayout(stored)!;
    expect(l).toEqual({ name: HOSTILE, visible: { sessions: true, transcript: true, stack: false, workshop: true }, stackWide: true, workshop: 'left' });
    expect(pageLayout({ ...stored, workshop: 'top' })).toBeNull();
    expect(pageLayout({ ...stored, extra: 1 })).toBeNull();
    // the Settings model compares the name and never shows it
    const model = JSON.stringify(settingsModel({ theme: 'auto', prefersDark: false, motion: 'system', prefersReduced: false, layout: l, status: null, mode: null, connection: null, gui: { name: 'gnomon-gui', version: 'test' }, unlock: { state: 'open', at: '2026-12-15T10:00:00.000Z', reason: null } }));
    expect(model).not.toContain('<img');
    expect(model).not.toContain('onerror');
    // and app.ts never writes a layout's name or a stored folder into markup
    expect(APP).not.toMatch(/innerHTML[^\n]*layout/);
    expect(APP).not.toMatch(/layout\.name/);
    for (const use of [...readFileSync(path.join(ROOT, 'src/core/settings.ts'), 'utf8').matchAll(/layout\.name[^\n]{0,12}/g)]) expect(use[0]).toMatch(/^layout\.name === /);
  });

  it('modelByFolder: looked up with Object.hasOwn by the session’s own folder; a hostile path is only ever a key', () => {
    const map = { '/Users/founder/work': 'sonnet', [`/tmp/${HOSTILE}`]: 'opus' };
    expect(PREF_VALIDATORS.modelByFolder(map)).toBeNull();
    const values = { modelByFolder: map };
    expect(restoredModel(values, '/Users/founder/work', MODEL_CHOICES, CUSTOM)).toEqual({ choice: 'sonnet', custom: '' });
    expect(restoredModel(values, `/tmp/${HOSTILE}`, MODEL_CHOICES, CUSTOM)).toEqual({ choice: 'opus', custom: '' }); // the path never comes back out
    for (const proto of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(restoredModel(values, proto, MODEL_CHOICES, CUSTOM)).toBeNull();
    expect(restoredModel(values, '/Users/founder/other', MODEL_CHOICES, CUSTOM)).toBeNull();
    expect(restoredModel(values, null, MODEL_CHOICES, CUSTOM)).toBeNull();
  });

  it('a restored model id is checked against the models offered: an unknown id is rejected', () => {
    expect(restoredModel({ modelLast: 'gpt-4' }, null, MODEL_CHOICES, CUSTOM)).toBeNull();
    expect(restoredModel({ modelLast: HOSTILE }, null, MODEL_CHOICES, CUSTOM)).toBeNull();
    expect(restoredModel({ modelLast: CUSTOM }, null, MODEL_CHOICES, CUSTOM)).toBeNull(); // "custom" is a choice, never an id
    expect(restoredModel({ modelLast: 'opus' }, null, ['default', 'sonnet'], null)).toBeNull(); // valid, but not offered here
    expect(restoredModel({ modelLast: 'opus', modelByFolder: { '/w': 'not-a-model' } }, '/w', MODEL_CHOICES, CUSTOM)).toEqual({ choice: 'opus', custom: '' }); // the bad folder entry is skipped
    expect(restoredModel({ modelLast: 'claude-opus-5-5' }, null, MODEL_CHOICES, CUSTOM)).toEqual({ choice: CUSTOM, custom: 'claude-opus-5-5' });
    expect(restoredModel({ modelLast: 'claude-opus-5-5' }, null, [...CLAUDE_MODEL_ALIASES], null)).toBeNull(); // no custom entry offered
  });

  it('the model picker’s memory runs over the store (the legacy keys, parsed and checked)', async () => {
    const { store, sent, run } = rig();
    store.applyAuth({ rev: 2, values: {} });
    const st = legacyStorage(store);
    rememberChoice(st, '/Users/founder/work', 'opus');
    expect(store.get('modelLast')).toBe('opus');
    expect(store.get('modelByFolder')).toEqual({ '/Users/founder/work': 'opus' });
    expect(rememberedChoice(st, '/Users/founder/work')).toEqual({ choice: 'opus', custom: '' });
    expect(rememberedChoice(st, '__proto__')).toEqual({ choice: 'opus', custom: '' }); // the last overall, never a prototype key
    st.setItem('gnomon.model.last', 'gpt-4'); // outside the closed set: not stored
    st.setItem('gnomon.model.byFolder', '{broken');
    expect(store.get('modelLast')).toBe('opus');
    st.setItem('gnomon.standing.offeredDay', '2026-12-15');
    expect(st.getItem('gnomon.standing.offeredDay')).toBe('2026-12-15');
    expect(st.getItem('gnomon.kernelPublicKey.v1')).toBeNull(); // not a preference: never served from the store
    await run(10_000);
    expect(sent).toHaveLength(1); // one coalesced write
    expect(sent[0]!.payload.set).toEqual({ modelLast: 'opus', modelByFolder: { '/Users/founder/work': 'opus' }, standingOfferedDay: '2026-12-15' });
  });
});

describe('#gui-prefs G-PRF-04 (unit half): a restored voice key is a SELECTION only', () => {
  it('the three voice keys are the contract’s selection-only keys', () => {
    expect([...PREF_SELECTION_ONLY_KEYS]).toEqual(['dictationDelayMs', 'voicePreset', 'voiceCapture']);
  });

  it('restoring a liability preset sends nothing: the store only reads, and the page acts as Dictate until a gesture', async () => {
    const { store, sent, run } = rig();
    const seen: string[][] = [];
    store.subscribe((k) => void seen.push(k));
    store.applyAuth({ rev: 7, values: { voicePreset: 'pieces', voiceCapture: 'open', dictationDelayMs: 3000 } });
    await run(3_600_000);
    expect(sent).toEqual([]); // no request of any kind from a restore
    expect(seen).toEqual([['dictationDelayMs', 'voicePreset', 'voiceCapture']]);
    expect(actingPreset('pieces', { restored: true, chosenThisLoad: false })).toBe('dictate');
    expect(actingPreset('send-word', { restored: true, chosenThisLoad: false })).toBe('dictate');
    expect(actingPreset('pieces', { restored: true, chosenThisLoad: true })).toBe('pieces'); // the human chose a rung in this page load
    expect(actingPreset('talk', { restored: true, chosenThisLoad: false })).toBe('talk');
    expect(actingPreset('dictate', { restored: true, chosenThisLoad: false })).toBe('dictate');
    expect(actingPreset('pieces', { restored: false, chosenThisLoad: false })).toBe('pieces'); // an older kernel: as before
  });

  it('app.ts: applying restored values makes no request, attaches nothing, restarts no voice app and opens no microphone', () => {
    for (const name of ['pullPrefs', 'kernelPrefs', 'prefsRow']) {
      const body = fnBody(name);
      expect(body, name).not.toMatch(/client\b|\.call\(|setVoice|applyCapture|chooseRung|micToggle|dispatchDictation|syncVoicePolicy|getUserMedia|mediaDevices|notice\(/);
    }
    // the page has no microphone API at all (the mic is the voice app's), and the policy the reducer gets is the acting preset
    expect(APP).not.toMatch(/getUserMedia|mediaDevices/);
    expect(APP).toContain('const policy = policyOf(actingVoicePreset());');
    // voiceChosen is set in ONE place, behind chooseRungUi's trusted-gesture check
    expect(APP.match(/voiceChosen = true/g)).toHaveLength(1);
    expect(fnBody('chooseRungUi')).toMatch(/^\s*if \(!trusted\) return;/);
    expect(fnBody('applyVoicePreset')).toContain('voiceChosen = true;');
    expect(APP.match(/applyVoicePreset\(/g)).toHaveLength(2); // its definition and chooseRungUi's call
    // a restored delay never starts a countdown on a draft that is already on the page
    expect(fnBody('pullPrefs')).toMatch(/if \(hasDraft\(dict\)\) delayWaiting = \{ ms: d \};/);
  });

  it('the acknowledgement is the kernel’s row: asked only from a trusted gesture, read from status, never sent on attach', () => {
    expect(liabilityAckRequest()).toEqual({ kind: 'request.voice.liability.ack', payload: { textHash: VOICE_LIABILITY_ACK_HASH } });
    expect(validateKindPayload('request.voice.liability.ack', liabilityAckRequest().payload)).toEqual([]);
    expect(liabilityAckOf({ voice: { liabilityAck: { at: '2026-12-15T10:00:00.000Z' } } })).toEqual({ at: '2026-12-15T10:00:00.000Z' });
    for (const none of [null, {}, { voice: {} }, { voice: { liabilityAck: null } }, { voice: { liabilityAck: 'yes' } }, { voice: { liabilityAck: [] } }]) expect(liabilityAckOf(none)).toBeNull();
    const body = fnBody('recordLiabilityAck');
    expect(body).toMatch(/^\s*if \(!trusted\) return false;/);
    expect(APP.match(/liabilityAckRequest\(\)/g)).toHaveLength(1); // sent from recordLiabilityAck only
    expect(APP.match(/recordLiabilityAck\(/g)).toHaveLength(3); // its definition, the risk check's "I understand", the teach flow's save
    expect(fnBody('submitRisk')).toMatch(/^\s*if \(!trusted \|\| !riskAck/);
    expect(fnBody('submitTeach')).toMatch(/^\s*if \(!trusted \|\|/);
    // a kernel that holds the row gets a hashless attach; only an older kernel is sent the constant hash
    expect(APP).toContain('send: ceil, ...(ackByKernel ? {} : { liabilityAck: VOICE_LIABILITY_ACK_HASH })');
    expect(APP.match(/VOICE_LIABILITY_ACK_HASH/g)).toHaveLength(2); // the import and that one older-kernel branch
    // against such a kernel the per-principal localStorage record is neither read nor written, and nothing is migrated
    expect(APP).toContain('const liabilityAcked = (): boolean => (ackByKernel ? liabilityAckOf(status) !== null : acked(localStorage, myPrincipal()));');
    expect(APP.match(/recordAck\(localStorage/g)).toHaveLength(1);
    expect(body).toMatch(/if \(!ackByKernel\) \{[\s\S]*recordAck\(localStorage, me\);\s*return true;\s*\}/);
    const st = new Cache({ 'gnomon.voice.liabilityAck.p:abcd1234/founder': 'x' });
    expect(acked(st, HUMAN)).toBe(false); // the legacy record needs the exact text
    // the status field is never read as presence: it feeds readiness and the sheet's date only
    expect(APP.match(/liabilityAckOf\(status\)/g)!.length).toBeLessThanOrEqual(5);
    expect(APP).not.toMatch(/voicePresenceDone = [^;\n]*liabilityAck/);
  });
});

describe('#gui-prefs: a paused preset is SHOWN as paused (the founder’s ruling; Mika fix 1)', () => {
  const pill = { hotkey: '⌃⌥Space', sendWord: 'over', attached: true, target: 'billing', clientConnected: true, clientFact: null, capture: null, micClosed: false, micKeyBare: false, heardAgoS: null };
  const restored = (p: VoicePreset) => actingPreset(p, { restored: true, chosenThisLoad: false });
  const chosen = (p: VoicePreset) => actingPreset(p, { restored: true, chosenThisLoad: true });
  const ladder = { acked: true, sendWord: { text: 'over' } as never, hotkey: '⌃⌥Space', attachable: true, target: 'hsid:x', ceiling: 'ambient' as const };

  it('acting versus stored: a restored Send word or Pieces shows Dictate, paused; after a trusted choice it is on; dictate and talk are never paused', () => {
    expect(shownRungOf({ state: 'ambient', send: 'word' }, 'send-word', restored('send-word'))).toEqual({ rung: 'dictate', paused: 'word' });
    expect(shownRungOf({ state: 'ambient', send: 'pieces' }, 'pieces', restored('pieces'))).toEqual({ rung: 'dictate', paused: 'pieces' });
    expect(shownRungOf({ state: 'ambient', send: 'word' }, 'send-word', chosen('send-word'))).toEqual({ rung: 'word', paused: null });
    expect(shownRungOf({ state: 'ambient', send: 'pieces' }, 'pieces', chosen('pieces'))).toEqual({ rung: 'pieces', paused: null });
    expect(shownRungOf({ state: 'ambient', send: 'key' }, 'dictate', restored('dictate'))).toEqual({ rung: 'dictate', paused: null });
    expect(shownRungOf({ state: 'ptt', send: null }, 'talk', restored('talk'))).toEqual({ rung: 'talk', paused: null });
    // the founder's ruling of 2026-12-22 (it replaces the older scope asserted here): the pause shows whenever the open
    // mic is on and the stored preset is not the acting one, also after a NEW attach in this load that sends as Dictate
    expect(shownRungOf({ state: 'ambient', send: 'key' }, 'pieces', restored('pieces'))).toEqual({ rung: 'dictate', paused: 'pieces' });
    expect(shownRungOf({ state: 'ambient', send: 'key' }, 'send-word', restored('send-word'))).toEqual({ rung: 'dictate', paused: 'word' });
    expect(shownRungOf({ state: 'ambient', send: null }, 'send-word', restored('send-word'))).toEqual({ rung: 'dictate', paused: 'word' }); // an older status with no send
    // what waits is the STORED preset, whatever ceiling the kernel's old attach carries
    expect(shownRungOf({ state: 'ambient', send: 'word' }, 'pieces', restored('pieces'))).toEqual({ rung: 'dictate', paused: 'pieces' });
    // voice off, or Talk held: nothing reads paused
    expect(shownRungOf({ state: 'off', send: null }, 'pieces', restored('pieces'))).toEqual({ rung: 'off', paused: null });
    expect(shownRungOf({ state: 'ptt', send: null }, 'send-word', restored('send-word'))).toEqual({ rung: 'talk', paused: null });
    // a rung chosen in this load ends the pause until the next reload: the chosen preset itself, Dictate, or Talk
    expect(shownRungOf({ state: 'ambient', send: 'key' }, 'send-word', chosen('send-word'))).toEqual({ rung: 'dictate', paused: null }); // (the kernel's own state shows until the re-attach lands)
    expect(shownRungOf({ state: 'ambient', send: 'key' }, 'dictate', chosen('dictate'))).toEqual({ rung: 'dictate', paused: null });
    expect(shownRungOf({ state: 'ptt', send: null }, 'talk', chosen('talk'))).toEqual({ rung: 'talk', paused: null });
    expect(APP).toMatch(/voicePreset = p;\n\s+voiceChosen = true;/); // every rung choice sets it, and nothing clears it
    expect(APP.match(/voiceChosen = /g)).toHaveLength(2); // its declaration (false) and that one assignment
    // what is SENT did not change: an attach with no rung choice still carries the acting preset's ceiling (Dictate's: none)
    // an older kernel (nothing restored from the kernel): as before
    expect(shownRungOf({ state: 'ambient', send: 'pieces' }, 'pieces', actingPreset('pieces', { restored: false, chosenThisLoad: false }))).toEqual({ rung: 'pieces', paused: null });
  });

  it('the pill reads "Dictate · Send word paused" / "Dictate · Pieces paused", and its accessible name says the same', () => {
    const w = voicePillOf({ ...pill, rung: 'dictate', paused: 'word' });
    expect(`${w.name} · ${w.fact}`).toBe('Dictate · Send word paused');
    expect(w.aria).toBe('Voice: Dictate, mic open, Send word paused');
    expect(w.tone).toBe('plain'); // a state in ink, not a warning
    const p = voicePillOf({ ...pill, rung: 'dictate', paused: 'pieces' });
    expect(`${p.name} · ${p.fact}`).toBe('Dictate · Pieces paused');
    expect(p.aria).toBe('Voice: Dictate, mic open, Pieces paused');
    // the title keeps the kernel-owned line and says the pause as PAGE state
    expect(p.title).toBe('Voice: Dictate on billing (mic open). Pieces was paused by the reload: speech fills the box and you press Enter. Choose Pieces in the ladder to turn it on again. Kernel-owned: it shows what the kernel says. Click for the ladder.');
    // it outlasts "heard Ns ago", and a passing fact keeps the pause in the accessible name
    expect(voicePillOf({ ...pill, rung: 'dictate', paused: 'word', heardAgoS: 3 }).fact).toBe('Send word paused');
    expect(voicePillOf({ ...pill, rung: 'dictate', paused: 'word', replyMode: 'show' }).fact).toBe('Send word paused · show only');
    expect(voicePillOf({ ...pill, rung: 'dictate', paused: 'word', replyMode: 'show' }).aria).toBe('Voice: Dictate, mic open, Send word paused, replies shown only, not spoken');
    expect(voicePillOf({ ...pill, rung: 'dictate', paused: 'word', micClosed: true }).aria).toBe('Voice: Dictate, mic closed, mic off · ⌃`, Send word paused');
    // not paused: exactly as before
    expect(voicePillOf({ ...pill, rung: 'word' }).aria).toBe('Voice: Send word, mic open, say “over”');
    expect(voicePillOf({ ...pill, rung: 'dictate' }).aria).toBe('Voice: Dictate, mic open, listening');
    expect(voicePillOf({ ...pill, rung: 'dictate', paused: null }).title).not.toContain('paused');
    expect([pausedFact('word'), pausedFact('pieces')]).toEqual(['Send word paused', 'Pieces paused']);
  });

  it('the ladder: the paused row is NOT checked and carries its line; Dictate is the checked row; choosing the row is still offered', () => {
    for (const [paused, line] of [['word', 'paused by the reload; choose it to send by word again'], ['pieces', 'paused by the reload; choose it to send in pieces again']] as const) {
      const entries = ladderEntries({ ...ladder, rung: 'dictate', paused });
      const row = entries.find((e) => e.rung === paused)!;
      expect(row.current).toBe(false);
      expect(row.line).toBe(line);
      expect(PAUSED_LINE[paused]).toBe(line);
      expect(row.disabled).toBe(false); // a trusted press on it resumes the preset
      expect(row.needs).toBeNull();
      expect(row.tagKind).not.toBe('setup');
      expect(entries.filter((e) => e.current).map((e) => e.rung)).toEqual(['dictate']);
      expect(entries.filter((e) => e.line.startsWith('paused')).map((e) => e.rung)).toEqual([paused]);
      const els = ladderEls(FDOC, entries, 'foot') as unknown as FEl[];
      const btn = els.find((e) => e.attrs.get('data-rung') === paused)!;
      expect(btn.attrs.get('aria-checked')).toBe('false');
      expect(btn.className || btn.attrs.get('class')).toBe('rung is-paused'); // no "current", no warning class: its line in ink at weight 600
      expect(entries.filter((e) => e.paused).map((e) => e.rung)).toEqual([paused]);
      expect(btn.attrs.get('aria-label')).toBe(`${row.name}: ${line}`);
      expect(btn.text).toContain(line); // the line is on the row itself, as text
      expect(els.find((e) => e.attrs.get('data-rung') === 'dictate')!.attrs.get('aria-checked')).toBe('true');
    }
    const plain = ladderEntries({ ...ladder, rung: 'word' });
    expect(plain.find((e) => e.rung === 'word')).toMatchObject({ current: true, line: 'say your word to send' });
  });

  it('app.ts: the pill, the ladder and the attach default all use the ACTING preset; a trusted choice repaints both', () => {
    expect(APP).toContain('const actingVoicePreset = (): typeof voicePreset => actingPreset(voicePreset, { restored: prefs.kernel, chosenThisLoad: voiceChosen });');
    expect(fnBody('paintVoice')).toContain('const { rung, paused } = shownRungOf(v, voicePreset, actingVoicePreset());');
    expect(fnBody('paintVoiceMenu')).toContain('const shown = shownRungOf(v, voicePreset, actingVoicePreset());');
    expect(fnBody('paintVoiceMenu')).toContain('rung: shown.rung, paused: shown.paused,');
    expect(APP).not.toMatch(/rungOf\(v, voicePreset\)/);
    // the attach default: an attach started without a rung choice in this page load sends as Dictate
    expect(APP).toContain("send: 'word' | 'pieces' | null = attachSend(actingVoicePreset())): Promise<void> {");
    expect(APP).not.toContain('attachSend(voicePreset)');
    expect([attachSend(restored('pieces')), attachSend(restored('send-word')), attachSend(restored('dictate')), attachSend(restored('talk'))]).toEqual([null, null, null, null]);
    expect([attachSend(chosen('pieces')), attachSend(chosen('send-word'))]).toEqual(['pieces', 'word']);
    expect(fnBody('applyVoicePreset')).toMatch(/voiceChosen = true;[\s\S]*syncVoicePolicy\(\);[\s\S]*paintVoice\(\);/);
  });
});

describe('#gui-prefs parity: the page’s Layout and the contract’s closed lists cannot drift', () => {
  it('the pane keys and the Workshop places are the same lists, in the same order', () => {
    expect([...PANES]).toEqual([...PREF_LAYOUT_PANES]);
    expect([...WORKSHOP_PLACES]).toEqual([...PREF_LAYOUT_WORKSHOP_PLACES]);
  });
  it('every preset has exactly the contract’s Layout keys and pane keys, and a name the contract takes', () => {
    expect(Object.keys(PRESETS)).toEqual(['desk', 'focus', 'decide']);
    for (const [name, p] of Object.entries(PRESETS)) {
      expect(p.name).toBe(name);
      expect(Object.keys(p).sort()).toEqual([...PREF_LAYOUT_KEYS].sort());
      expect(Object.keys(p.visible).sort()).toEqual([...PREF_LAYOUT_PANES].sort());
      expect([...name].length).toBeLessThanOrEqual(PREF_LAYOUT_NAME_MAX);
    }
  });
  it('every layout the page can make passes the contract’s check and comes back the same', () => {
    const made = Object.keys(PRESETS).flatMap((n) => WORKSHOP_PLACES.flatMap((w) => [applyPreset(n, w), placeWorkshop(applyPreset(n), w), ...PANES.map((p) => togglePane(applyPreset(n, w), p))]));
    expect(made.length).toBeGreaterThan(40);
    for (const l of made) {
      const stored = prefLayout(l);
      expect(PREF_VALIDATORS.layout(stored), JSON.stringify(l)).toBeNull();
      expect(Object.keys(stored)).toEqual([...PREF_LAYOUT_KEYS]);
      expect(pageLayout(stored)).toEqual(l);
    }
    expect(made.some((l) => l.name === 'custom')).toBe(true);
  });
});
