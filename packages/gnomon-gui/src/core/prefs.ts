/**
 * @symbol #gui-prefs
 *
 * #gui-prefs: the page side of #config-prefs (spec §11.3, T-2026-12-15-003; 8.3:linked-sessions slice 6). PURE, no
 * DOM: the kernel holds presentation preferences per device, because the page's origin (the web port) changes at
 * every kernel start and `localStorage` does not survive that.
 *
 * `PrefsStore` holds `{rev, values}` for THIS device:
 *
 *   - Before auth, and against a kernel without the hello feature `prefs`, it reads and writes the legacy
 *     `localStorage` keys exactly as the page always did (LOCAL mode).
 *   - `applyAuth(prefs)` takes the `auth` result's `prefs{rev, values}` (KERNEL mode). Every value is checked again
 *     with the contract's validators; one that fails reads as its default. The kernel's values win and overwrite the
 *     cache. `applyAuth(undefined)` (the auth result carried none) returns to LOCAL mode.
 *   - Legacy migration, ONCE: when the kernel has nothing for this device (a valid `{rev: 0, values: {}}`) and the
 *     cache holds legacy values, they are written to the kernel. After that write rev > 0, so it never runs again.
 *   - `set(patch)` applies at once, skips no-ops and invalid values, and in KERNEL mode sends ONE coalesced
 *     `request.config.prefs{base, set}` after a debounce, never more than SENDS_PER_MINUTE a minute or
 *     SENDS_PER_HOUR an hour (the kernel's cap is 30 and 300 per device). A `stale-base` refusal takes the kernel's
 *     rev and sends the pending patch again, once; `rate-limited` waits `retryAfterMs` and tries again, once.
 *   - `applyRow(envelope, payload, {ownDeviceId, kernelPrincipal})` follows another tab's change: only a
 *     `config.prefs` row whose envelope principal is the kernel's, whose envelope AND payload deviceId are both this
 *     page's own device, whose payload passes validateKindPayload and whose rev is higher than the held one.
 *
 * Stored values are DATA. theme, motion and layout reach the DOM only through the fixed tables below (never as a
 * class name, attribute, selector, URL or CSS value); `layout.name` and folder paths are text (textContent) only;
 * `modelByFolder` is looked up with Object.hasOwn; a restored model id is checked against the models offered.
 * dictationDelayMs, voicePreset and voiceCapture are a SELECTION only: restoring one attaches nothing, opens no
 * microphone and starts no countdown (`actingPreset`).
 */
import { CONFIG_PREFS_REQUEST, PREF_KEYS, PREF_VALIDATORS, PREFS_HELLO_FEATURE, canonicalJson, claudeModelProblem, isPlainObject, validateAuthPrefs, validateKindPayload, validatePrefs, type ConfigPrefsRequest, type PrefKey, type PrefLayout, type Prefs, type VoicePreset } from '@a-company/gnomon-contracts';
import { PANES, WORKSHOP_PLACES, parseLayout, type Layout, type ThemeChoice, type WorkshopPlace } from './commands.js';

export const PREFS_FEATURE = PREFS_HELLO_FEATURE;
export const CONFIG_PREFS_KIND = 'config.prefs' as const;
/** A burst of changes becomes one request this long after the last one. */
export const PREFS_DEBOUNCE_MS = 400;
/** A steady stream of changes is still sent: the debounce never holds a change longer than this. */
export const PREFS_MAX_WAIT_MS = 2_000;
/** The page's own budget, far below the kernel's 30 a minute and 300 an hour per device. */
export const PREFS_MIN_GAP_MS = 2_000;
export const SENDS_PER_MINUTE = 10;
export const SENDS_PER_HOUR = 100;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The longest the page waits on a `rate-limited` refusal's retryAfterMs (the kernel's long window). */
export const RATE_RETRY_MAX_MS = HOUR;

/* ── fixed lookup tables: a stored string never reaches the DOM except through one of these ─────────────── */
type PageMotion = 'reduce' | 'system';
const THEME_TO_PAGE: Readonly<Record<string, ThemeChoice>> = Object.freeze({ day: 'day', night: 'night', auto: 'auto' });
/**
 * The contract's motion (full | reduced | auto) → the page's (reduce | system). The page has no "always full": a
 * stored `full` follows the Mac, like `auto` (it never overrides the Mac's reduce-motion setting).
 */
const MOTION_TO_PAGE: Readonly<Record<string, PageMotion>> = Object.freeze({ full: 'system', reduced: 'reduce', auto: 'system' });
const MOTION_FROM_PAGE: Readonly<Record<PageMotion, NonNullable<Prefs['motion']>>> = Object.freeze({ reduce: 'reduced', system: 'auto' });
const PLACE_TO_PAGE: Readonly<Record<string, WorkshopPlace>> = Object.freeze(Object.fromEntries(WORKSHOP_PLACES.map((p) => [p, p])));

export function pageTheme(v: unknown): ThemeChoice {
  return typeof v === 'string' && Object.hasOwn(THEME_TO_PAGE, v) ? THEME_TO_PAGE[v]! : 'auto';
}
export function pageMotion(v: unknown): PageMotion {
  return typeof v === 'string' && Object.hasOwn(MOTION_TO_PAGE, v) ? MOTION_TO_PAGE[v]! : 'system';
}
export function prefMotion(v: PageMotion): NonNullable<Prefs['motion']> {
  return MOTION_FROM_PAGE[v === 'reduce' ? 'reduce' : 'system'];
}
/** A stored layout → the page's Layout, rebuilt field by field (booleans, a place from the table; the name is text). */
export function pageLayout(v: unknown): Layout | null {
  if (PREF_VALIDATORS.layout(v) !== null) return null;
  const l = v as PrefLayout;
  const visible = {} as Layout['visible'];
  for (const p of PANES) visible[p] = p === 'transcript' ? true : l.visible[p] === true;
  return { name: String(l.name), visible, stackWide: l.stackWide === true, workshop: Object.hasOwn(PLACE_TO_PAGE, l.workshop) ? PLACE_TO_PAGE[l.workshop]! : 'footer' };
}
export function prefLayout(l: Layout): PrefLayout {
  return { name: l.name, visible: { sessions: l.visible.sessions === true, transcript: true, stack: l.visible.stack === true, workshop: l.visible.workshop === true }, stackWide: l.stackWide === true, workshop: l.workshop };
}
/** dictationDelayMs ↔ the page's delay in ms, or null for no auto-send; undefined when unset or not in the closed set. */
export function pageDelay(v: unknown): number | null | undefined {
  if (PREF_VALIDATORS.dictationDelayMs(v) !== null) return undefined;
  return v === 'off' ? null : (v as number);
}
export const prefDelay = (d: number | null): Prefs['dictationDelayMs'] => (d === null ? 'off' : (d as Prefs['dictationDelayMs']));

/**
 * The remembered model for a folder: looked up with Object.hasOwn by the session's OWN folder (never a prototype
 * key), then the last overall. A restored id is used only when it is one of the models offered, or (with `custom`
 * offered) a strict claude id; anything else is rejected and the next candidate is tried.
 */
export function restoredModel(values: Pick<Prefs, 'modelLast' | 'modelByFolder'>, folder: string | null, offered: readonly string[], custom: string | null = null): { choice: string; custom: string } | null {
  const map = values.modelByFolder;
  const byFolder = folder !== null && isPlainObject(map) && Object.hasOwn(map, folder) ? map[folder] : undefined;
  for (const v of [byFolder, values.modelLast]) {
    if (typeof v !== 'string') continue;
    if (v !== custom && offered.includes(v)) return { choice: v, custom: '' };
    if (custom !== null && offered.includes(custom) && claudeModelProblem(v) === null) return { choice: custom, custom: v };
  }
  return null;
}

const LIABILITY_PRESETS: ReadonlySet<string> = new Set(['send-word', 'pieces']);
/**
 * The preset the page ACTS on. A restored liability preset (Send word, Pieces) is a selection only: until a human
 * gesture in THIS page load chooses a rung, the page acts as Dictate (words fill the draft, Enter sends), so a
 * restored value sends nothing by itself. Talk and Dictate act as themselves.
 */
export function actingPreset(preset: VoicePreset, o: { restored: boolean; chosenThisLoad: boolean }): VoicePreset {
  return o.restored && !o.chosenThisLoad && LIABILITY_PRESETS.has(preset) ? 'dictate' : preset;
}

/* ── the legacy localStorage keys (the same-origin cache, and the whole store against an older kernel) ───── */
export interface PrefsCache {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem?(k: string): void;
}
interface Codec<K extends PrefKey> {
  storageKey: string;
  parse(s: string): Prefs[K] | undefined;
  serialize(v: NonNullable<Prefs[K]>): string;
}
const bool: Pick<Codec<'pastOpen'>, 'parse' | 'serialize'> = { parse: (s) => (s === '1' ? true : s === '0' ? false : undefined), serialize: (v) => (v ? '1' : '0') };
const same = <K extends PrefKey>(): Pick<Codec<K>, 'parse' | 'serialize'> => ({ parse: (s) => s as Prefs[K], serialize: (v) => String(v) });
const json = <K extends PrefKey>(): Pick<Codec<K>, 'parse' | 'serialize'> => ({
  parse: (s) => {
    try {
      return JSON.parse(s) as Prefs[K];
    } catch {
      return undefined;
    }
  },
  serialize: (v) => JSON.stringify(v),
});
/** key → its legacy localStorage name and string form (groupsCollapsed and pinnedLocations are new: no legacy key). */
export const LEGACY: { readonly [K in PrefKey]?: Codec<K> } = Object.freeze({
  theme: { storageKey: 'gnomon.gui.theme', ...same<'theme'>() },
  motion: { storageKey: 'gnomon.gui.motion', parse: (s: string) => (s === 'reduce' ? 'reduced' : s === 'system' ? 'auto' : undefined), serialize: (v: string) => (v === 'reduced' ? 'reduce' : 'system') } as Codec<'motion'>,
  layout: {
    storageKey: 'gnomon.gui.layout',
    parse: (s: string) => {
      const l = parseLayout(s);
      return l ? prefLayout(l) : undefined;
    },
    serialize: (v: PrefLayout) => JSON.stringify(v),
  } as Codec<'layout'>,
  pastOpen: { storageKey: 'gnomon.gui.pastOpen', ...bool },
  composerTall: { storageKey: 'gnomon.composer.tall', ...(bool as Pick<Codec<'composerTall'>, 'parse' | 'serialize'>) },
  modelLast: { storageKey: 'gnomon.model.last', ...same<'modelLast'>() },
  modelByFolder: { storageKey: 'gnomon.model.byFolder', ...json<'modelByFolder'>() },
  standingOfferedDay: { storageKey: 'gnomon.standing.offeredDay', ...same<'standingOfferedDay'>() },
  dictationDelayMs: { storageKey: 'gnomon.dictation.delayMs', parse: (s: string) => (s === 'off' ? 'off' : /^\d{4,5}$/.test(s) ? (Number(s) as Prefs['dictationDelayMs']) : undefined), serialize: (v: number | 'off') => String(v) } as Codec<'dictationDelayMs'>,
  voicePreset: { storageKey: 'gnomon.voice.preset', ...same<'voicePreset'>() },
  voiceCapture: { storageKey: 'gnomon.voice.capture', ...same<'voiceCapture'>() },
});
const KEY_OF_STORAGE: ReadonlyMap<string, PrefKey> = new Map(PREF_KEYS.flatMap((k) => (LEGACY[k] ? [[LEGACY[k]!.storageKey, k] as const] : [])));

const valid = <K extends PrefKey>(k: K, v: unknown): v is NonNullable<Prefs[K]> => v !== undefined && v !== null && PREF_VALIDATORS[k](v) === null;
const canon = (v: unknown): string => (v === undefined ? '' : canonicalJson(v));
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Keep only the keys of the closed set whose value passes its check; an object over the cap reads as empty. */
export function cleanPrefs(v: unknown): Prefs {
  if (!isPlainObject(v)) return {};
  const out: Record<string, unknown> = {};
  for (const k of PREF_KEYS) if (Object.hasOwn(v, k) && valid(k, v[k])) out[k] = clone(v[k]);
  return validatePrefs(out).length ? {} : (out as Prefs);
}

/** The legacy values a cache holds: each parsed from its string form and checked; anything else is absent. */
export function readLegacy(cache: PrefsCache | null): Prefs {
  const out: Record<string, unknown> = {};
  if (!cache) return {};
  for (const k of PREF_KEYS) {
    const c = LEGACY[k] as Codec<PrefKey> | undefined;
    if (!c) continue;
    let s: string | null = null;
    try {
      s = cache.getItem(c.storageKey);
    } catch {
      s = null;
    }
    if (s === null || s === '') continue;
    const v = c.parse(s);
    if (valid(k, v)) out[k] = v;
  }
  return validatePrefs(out).length ? {} : (out as Prefs);
}

export type PrefsPatch = ConfigPrefsRequest['set'];
export type PrefsSource = 'local' | 'kernel';
export interface PrefsSendRequest {
  kind: typeof CONFIG_PREFS_REQUEST;
  payload: ConfigPrefsRequest;
}
export interface PrefsStoreOptions {
  /** the same-origin cache (localStorage); null when storage is refused */
  cache: PrefsCache | null;
  /** send one request.config.prefs (a log.append); rejects with an error carrying `refusal{code, reason, data}` */
  send?: (req: PrefsSendRequest) => Promise<unknown>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  debounceMs?: number;
  minGapMs?: number;
}
export interface RowGate {
  /** this page's own device, from status.deviceId */
  ownDeviceId: string | null | undefined;
  /** the home's kernel principal */
  kernelPrincipal: string | null | undefined;
}

export class PrefsStore {
  readonly #o: PrefsStoreOptions;
  #kernel = false;
  #rev = 0;
  #values: Prefs;
  /** changes not yet confirmed by the kernel (null = back to the default) */
  #pending: PrefsPatch = {};
  /** legacy modelByFolder waits for the first migrated write: a path the kernel refuses must not refuse the theme */
  #migrateLater: PrefsPatch | null = null;
  #migrated = false;
  #inflight = false;
  /** when the oldest change still waiting was made (the debounce's bound) */
  #dirtyAt: number | null = null;
  #timer: unknown = null;
  #staleRetry: number | null = null;
  #rateRetried = false;
  #sends: number[] = [];
  readonly #subs = new Set<(keys: PrefKey[], source: PrefsSource) => void>();

  constructor(o: PrefsStoreOptions) {
    this.#o = o;
    this.#values = readLegacy(o.cache);
  }

  /** true once the kernel's values were applied (false: the legacy localStorage store) */
  get kernel(): boolean {
    return this.#kernel;
  }
  get rev(): number {
    return this.#rev;
  }
  /** true while a change waits for the kernel */
  get dirty(): boolean {
    return this.#inflight || Object.keys(this.#pending).length > 0;
  }

  get<K extends PrefKey>(key: K): Prefs[K] | undefined {
    return Object.hasOwn(this.#values, key) ? clone(this.#values[key]) : undefined;
  }
  values(): Prefs {
    return clone(this.#values);
  }

  /** LOCAL mode only: read the cache again (the page start: a value written after import is taken). */
  reload(): void {
    if (!this.#kernel) this.#values = readLegacy(this.#o.cache);
  }

  subscribe(fn: (keys: PrefKey[], source: PrefsSource) => void): () => void {
    this.#subs.add(fn);
    return () => void this.#subs.delete(fn);
  }

  /**
   * The auth result's `prefs` (undefined: the kernel sent none, so the page keeps the legacy store). Returns the
   * keys whose value changed.
   */
  applyAuth(prefs: unknown): PrefKey[] {
    if (prefs === undefined) {
      this.#kernel = false;
      this.#pending = {};
      this.#migrateLater = null;
      this.#cancel();
      return [];
    }
    this.#kernel = true;
    this.#staleRetry = null;
    const whole = validateAuthPrefs(prefs).length === 0;
    const p = isPlainObject(prefs) ? prefs : {};
    this.#rev = typeof p.rev === 'number' && Number.isSafeInteger(p.rev) && p.rev >= 0 ? p.rev : 0;
    const values = cleanPrefs(p.values);
    if (whole && this.#rev === 0 && Object.keys(values).length === 0 && !this.#migrated && Object.keys(this.#pending).length === 0) {
      // the kernel has nothing for this device: the legacy values of this origin move to it, once
      this.#migrated = true;
      const legacy = readLegacy(this.#o.cache);
      const { modelByFolder, ...rest } = legacy;
      if (Object.keys(rest).length) {
        this.#pending = rest;
        if (modelByFolder !== undefined) this.#migrateLater = { modelByFolder };
      } else if (modelByFolder !== undefined) this.#pending = { modelByFolder };
      const changed = this.#adopt(legacy, false);
      this.#schedule(0);
      return changed;
    }
    const changed = this.#adopt(values, true);
    if (Object.keys(this.#pending).length) this.#schedule(0); // a change made while the link was down
    return changed;
  }

  /** A followed `config.prefs` row (the wire event's envelope and its payload). True when it was applied. */
  applyRow(envelope: unknown, payload: unknown, gate: RowGate): boolean {
    if (!this.#kernel || !isPlainObject(envelope) || !isPlainObject(payload)) return false;
    if (envelope.kind !== CONFIG_PREFS_KIND) return false;
    if (typeof gate.kernelPrincipal !== 'string' || gate.kernelPrincipal === '' || envelope.principal !== gate.kernelPrincipal) return false;
    if (typeof gate.ownDeviceId !== 'string' || gate.ownDeviceId === '') return false;
    if (envelope.deviceId !== gate.ownDeviceId || payload.deviceId !== gate.ownDeviceId) return false; // never another device's values
    if (validateKindPayload(CONFIG_PREFS_KIND, payload).length) return false;
    const rev = payload.rev as number;
    if (rev <= this.#rev) return false;
    this.#rev = rev;
    this.#adopt(cleanPrefs(payload.prefs), true);
    return true;
  }

  /**
   * Change preferences (null = back to the default). Applied at once; a value outside its closed set and a value
   * that changes nothing are skipped. Returns the keys that changed.
   */
  set(patch: PrefsPatch): PrefKey[] {
    const changed: PrefKey[] = [];
    const next: Record<string, unknown> = { ...this.#values };
    for (const k of PREF_KEYS) {
      if (!Object.hasOwn(patch, k)) continue;
      const v = (patch as Record<string, unknown>)[k];
      if (v === undefined) continue;
      if (v !== null && !valid(k, v)) continue;
      const cur = Object.hasOwn(this.#values, k) ? this.#values[k] : undefined;
      if (canon(cur) === canon(v === null ? undefined : v)) continue; // a no-op writes nothing
      if (v === null) delete next[k];
      else next[k] = clone(v);
      changed.push(k);
    }
    if (!changed.length) return changed;
    if (validatePrefs(next).length) return []; // over the cap: nothing is applied
    this.#values = next as Prefs;
    for (const k of changed) {
      this.#cache(k);
      if (this.#kernel) (this.#pending as Record<string, unknown>)[k] = Object.hasOwn(next, k) ? clone(next[k]) : null;
    }
    if (this.#kernel) {
      const now = this.#now();
      this.#dirtyAt ??= now;
      this.#schedule(Math.min(this.#o.debounceMs ?? PREFS_DEBOUNCE_MS, Math.max(0, this.#dirtyAt + PREFS_MAX_WAIT_MS - now)));
    }
    this.#emit(changed, 'local');
    return changed;
  }

  /** Stop the timers (the page is going away). */
  dispose(): void {
    this.#cancel();
    this.#subs.clear();
  }

  #emit(keys: PrefKey[], source: PrefsSource): void {
    if (keys.length) for (const fn of [...this.#subs]) fn([...keys], source);
  }

  #cache(k: PrefKey): void {
    const c = LEGACY[k] as Codec<PrefKey> | undefined;
    const cache = this.#o.cache;
    if (!c || !cache) return;
    try {
      const v = Object.hasOwn(this.#values, k) ? this.#values[k] : undefined;
      if (v === undefined) cache.removeItem?.(c.storageKey);
      else cache.setItem(c.storageKey, c.serialize(v as never));
    } catch {
      /* a private window may refuse storage: the value still applies for this page */
    }
  }

  /** Take the kernel's whole object, with the changes still waiting laid over it. */
  #adopt(kernelValues: Prefs, emit: boolean): PrefKey[] {
    const next: Record<string, unknown> = { ...kernelValues };
    for (const [k, v] of Object.entries(this.#pending)) {
      if (v === null) delete next[k];
      else if (v !== undefined) next[k] = clone(v);
    }
    const changed = PREF_KEYS.filter((k) => canon(Object.hasOwn(this.#values, k) ? this.#values[k] : undefined) !== canon(Object.hasOwn(next, k) ? next[k] : undefined));
    this.#values = next as Prefs;
    for (const k of PREF_KEYS) this.#cache(k); // the kernel's value wins and overwrites the cache
    if (emit) this.#emit(changed, 'kernel');
    return changed;
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
  #cancel(): void {
    if (this.#timer !== null) (this.#o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.#timer);
    this.#timer = null;
  }
  #schedule(ms: number): void {
    this.#cancel();
    this.#timer = (this.#o.setTimer ?? ((fn, t) => setTimeout(fn, t)))(() => {
      this.#timer = null;
      this.#flush();
    }, Math.max(0, ms));
  }

  /** How long until the page's own budget allows another request (0 = now). */
  #wait(now: number): number {
    this.#sends = this.#sends.filter((t) => now - t < HOUR);
    const s = this.#sends;
    if (!s.length) return 0;
    const minute = s.filter((t) => now - t < MINUTE);
    const gap = s[s.length - 1]! + (this.#o.minGapMs ?? PREFS_MIN_GAP_MS) - now;
    const perMinute = minute.length >= SENDS_PER_MINUTE ? minute[minute.length - SENDS_PER_MINUTE]! + MINUTE - now : 0;
    const perHour = s.length >= SENDS_PER_HOUR ? s[s.length - SENDS_PER_HOUR]! + HOUR - now : 0;
    return Math.max(0, gap, perMinute, perHour);
  }

  #flush(): void {
    const send = this.#o.send;
    if (!this.#kernel || this.#inflight || !send) return;
    if (!Object.keys(this.#pending).length) {
      if (!this.#migrateLater) return;
      this.#pending = this.#migrateLater;
      this.#migrateLater = null;
    }
    const now = this.#now();
    const stale = this.#staleRetry;
    const wait = stale === null ? this.#wait(now) : 0; // the one stale-base retry goes at once
    if (wait > 0) return this.#schedule(wait);
    const sent = this.#pending;
    this.#pending = {};
    this.#dirtyAt = null;
    this.#staleRetry = null;
    this.#inflight = true;
    this.#sends.push(now);
    const back = (): void => void (this.#pending = { ...sent, ...this.#pending }); // a newer change of the same key wins
    let again: number | null = null;
    void send({ kind: CONFIG_PREFS_REQUEST, payload: { base: stale ?? this.#rev, set: sent } })
      .then(
        (reply) => {
          this.#rateRetried = false;
          if (validateAuthPrefs(isPlainObject(reply) ? { rev: reply.rev, values: reply.values } : null).length) return;
          const r = reply as { rev: number; values: Prefs };
          if (r.rev < this.#rev) return;
          this.#rev = r.rev;
          this.#adopt(cleanPrefs(r.values), true);
        },
        (err: unknown) => {
          const refusal = isPlainObject(err) || err instanceof Error ? (err as { refusal?: { code?: unknown; reason?: unknown; data?: unknown } }).refusal : undefined;
          const data = isPlainObject(refusal?.data) ? refusal.data : {};
          const reason = refusal?.reason;
          if (reason === 'stale-base' && stale === null && typeof data.rev === 'number' && Number.isSafeInteger(data.rev) && data.rev >= 0) {
            // another tab wrote first: take the kernel's rev and send the pending patch again, once
            back();
            this.#staleRetry = data.rev;
            again = 0;
          } else if (reason === 'rate-limited' && !this.#rateRetried) {
            back();
            this.#rateRetried = true;
            const ms = typeof data.retryAfterMs === 'number' && Number.isFinite(data.retryAfterMs) ? data.retryAfterMs : MINUTE;
            again = Math.min(RATE_RETRY_MAX_MS, Math.max(1_000, ms));
          } else if (refusal === undefined || refusal.code === 'CLOSED' || refusal.code === 'DELIVERY_UNKNOWN' || refusal.code === 'TIMEOUT') {
            back(); // the link is down: the change waits for the next auth
            again = -1;
          } else this.#rateRetried = false; // refused (bad-params, too-large, a second stale-base or rate-limited): dropped; it stays applied on this page
        },
      )
      .finally(() => {
        this.#inflight = false;
        if (again !== null && again >= 0) this.#schedule(again);
        else if (again === null && (Object.keys(this.#pending).length || this.#migrateLater)) this.#schedule(this.#o.debounceMs ?? PREFS_DEBOUNCE_MS);
      });
  }
}

/**
 * The legacy string keys over the store, for the modules that read and write `getItem` / `setItem` (the model
 * picker's memory, the standing offer's day): a preference key goes through the store (parsed and checked, so the
 * kernel holds it); any other key goes to `rest`.
 */
export function legacyStorage(store: PrefsStore, rest: PrefsCache | null = null): Required<PrefsCache> {
  return {
    getItem(k) {
      const key = KEY_OF_STORAGE.get(k);
      if (!key) return rest?.getItem(k) ?? null;
      const v = store.get(key);
      return v === undefined ? null : (LEGACY[key] as Codec<PrefKey>).serialize(v as never);
    },
    setItem(k, s) {
      const key = KEY_OF_STORAGE.get(k);
      if (!key) return void rest?.setItem(k, s);
      const v = (LEGACY[key] as Codec<PrefKey>).parse(s);
      if (valid(key, v)) store.set({ [key]: v } as PrefsPatch);
    },
    removeItem(k) {
      const key = KEY_OF_STORAGE.get(k);
      if (!key) return void rest?.removeItem?.(k);
      store.set({ [key]: null } as PrefsPatch);
    },
  };
}
