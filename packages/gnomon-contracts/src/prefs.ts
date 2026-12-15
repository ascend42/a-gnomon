/**
 * #config-prefs (spec §11.3, T-2026-12-15-003; reservation 8.3:linked-sessions, the arc's ONE clientApiId move):
 * presentation preferences the kernel holds per device. The store is ONE closed object per device, at most
 * PREFS_MAX_BYTES of canonical JSON. Each change is a kernel-signed `config.prefs{principal, deviceId, connId, rev,
 * prefs}` row carrying the whole object; the latest row per device wins.
 *
 * This file is contracts only: the closed key set with one check per key, the cap, the row's payload check, the
 * dispatcher-only request `request.config.prefs{base, set}` (never a row) and the `auth` result field
 * `prefs{rev, values}`. The kernel builds the fold and the request in a later slice.
 *
 * Never in prefs: key material, a consent record, or anything a kernel check reads. The voice keys are a SELECTION
 * only: the kernel takes capture and send from the attach request, never from this object.
 *
 * Platform-neutral like the rest of the package (no node:*). It imports two function declarations from event.ts and
 * uses them only when called, so either file may load first.
 */
import { Checker, SHA256_TAGGED, canonicalJson, isPlainObject, utf8 } from './internal.js';
import { ID_PATTERNS } from './ids.js';
import { ANY_PRINCIPAL_PATTERN, DEVICE_ID_PATTERN } from './principal.js';
import { isClaudeModel } from './claude-model.js';
import { isInstallPath } from './event.js';

/** The hello feature a kernel that serves preferences advertises. */
export const PREFS_HELLO_FEATURE = 'prefs' as const;
/** The whole object's cap: bytes of its canonical JSON (UTF-8). */
export const PREFS_MAX_BYTES = 8192;
/** `layout`'s own cap: bytes of its canonical JSON (UTF-8). The closed shape below is always well under it. */
export const PREFS_LAYOUT_MAX_BYTES = 2048;
/**
 * `layout` is the GUI's closed Layout shape (pane and Workshop placement): {name, visible:{sessions, transcript,
 * stack, workshop}, stackWide, workshop}. The shape, the pane list and the Workshop places are the same as
 * packages/gnomon-gui/src/core/commands.ts (interface Layout, PANES, WORKSHOP_PLACES); they are written out again here
 * because this package never imports the GUI package. A change there needs the same change here (a clientApiId move).
 */
export const PREF_LAYOUT_KEYS = ['name', 'visible', 'stackWide', 'workshop'] as const;
export const PREF_LAYOUT_PANES = ['sessions', 'transcript', 'stack', 'workshop'] as const;
export const PREF_LAYOUT_WORKSHOP_PLACES = ['footer', 'right', 'left'] as const;
/** A layout's name: plain single-line display text of 1..40 code points, no control or format character. */
export const PREF_LAYOUT_NAME_MAX = 40;
export interface PrefLayout {
  name: string;
  visible: Record<(typeof PREF_LAYOUT_PANES)[number], boolean>;
  stackWide: boolean;
  workshop: (typeof PREF_LAYOUT_WORKSHOP_PLACES)[number];
}
/** The most entries of groupsCollapsed, pinnedLocations and modelByFolder. */
export const PREFS_LIST_MAX = 64;
/** The most request.config.prefs writes one connection makes per minute. */
export const PREFS_WRITES_PER_MINUTE = 30;

export const PREF_THEMES = ['day', 'night', 'auto'] as const;
export const PREF_MOTIONS = ['full', 'reduced', 'auto'] as const;
/** dictationDelayMs: a countdown in ms, or 'off' (no auto-send). */
export const PREF_DICTATION_DELAYS = [3000, 5000, 8000, 15000, 'off'] as const;
export const PREF_VOICE_PRESETS = ['talk', 'dictate', 'send-word', 'pieces'] as const;
export const PREF_VOICE_CAPTURES = ['open', 'toggle'] as const;
/** standingOfferedDay: a calendar day, YYYY-MM-DD. */
export const PREF_DAY_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/** The closed key set, in the spec table's order. */
export const PREF_KEYS = ['theme', 'motion', 'layout', 'pastOpen', 'groupsCollapsed', 'pinnedLocations', 'composerTall', 'modelLast', 'modelByFolder', 'standingOfferedDay', 'dictationDelayMs', 'voicePreset', 'voiceCapture'] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
/** Keys that are a selection only: restoring one opens no microphone, attaches nothing and starts no countdown. */
export const PREF_SELECTION_ONLY_KEYS = ['dictationDelayMs', 'voicePreset', 'voiceCapture'] as const;

export interface Prefs {
  theme?: (typeof PREF_THEMES)[number];
  motion?: (typeof PREF_MOTIONS)[number];
  /** the GUI's Layout (pane and Workshop placement), closed */
  layout?: PrefLayout;
  pastOpen?: boolean;
  /** location hashes (the repoId format), never paths */
  groupsCollapsed?: string[];
  pinnedLocations?: string[];
  composerTall?: boolean;
  modelLast?: string;
  /** absolute folder path → model id; a lookup key only, never opened or shown as kernel text */
  modelByFolder?: Record<string, string>;
  standingOfferedDay?: string;
  dictationDelayMs?: (typeof PREF_DICTATION_DELAYS)[number];
  voicePreset?: (typeof PREF_VOICE_PRESETS)[number];
  voiceCapture?: (typeof PREF_VOICE_CAPTURES)[number];
}

const bytesOf = (v: unknown): number => utf8(canonicalJson(v)).length;

const LAYOUT_NAME_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
function layoutProblem(v: unknown): string | null {
  if (!isPlainObject(v) || !sameKeys(v, PREF_LAYOUT_KEYS)) return `must be an object with exactly ${PREF_LAYOUT_KEYS.join(', ')}`;
  const name = v.name;
  if (typeof name !== 'string' || name.length === 0 || name.length > PREF_LAYOUT_NAME_MAX * 2 || [...name].length > PREF_LAYOUT_NAME_MAX || LAYOUT_NAME_UNSAFE.test(name)) {
    return `name must be plain text of 1..${PREF_LAYOUT_NAME_MAX} characters, no control or format character`;
  }
  const visible = v.visible;
  if (!isPlainObject(visible) || !sameKeys(visible, PREF_LAYOUT_PANES) || !PREF_LAYOUT_PANES.every((p) => typeof visible[p] === 'boolean')) return `visible must be a boolean for exactly ${PREF_LAYOUT_PANES.join(', ')}`;
  if (typeof v.stackWide !== 'boolean') return 'stackWide must be a boolean';
  if (!(PREF_LAYOUT_WORKSHOP_PLACES as readonly unknown[]).includes(v.workshop)) return `workshop must be one of ${PREF_LAYOUT_WORKSHOP_PLACES.join('|')}`;
  return bytesOf(v) <= PREFS_LAYOUT_MAX_BYTES ? null : `is at most ${PREFS_LAYOUT_MAX_BYTES} bytes of canonical JSON`;
}

function hashListProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'must be an array of location hashes';
  if (v.length > PREFS_LIST_MAX) return `holds at most ${PREFS_LIST_MAX} location hashes`;
  if (!v.every((x) => typeof x === 'string' && SHA256_TAGGED.test(x))) return 'holds location hashes (sha256:<hex>), never a path';
  if (new Set(v).size !== v.length) return 'names each location once';
  return null;
}

/** One check per key: null = valid, else why not (never echoes the value). */
export const PREF_VALIDATORS: Readonly<Record<PrefKey, (v: unknown) => string | null>> = Object.freeze({
  theme: (v) => ((PREF_THEMES as readonly unknown[]).includes(v) ? null : `must be one of ${PREF_THEMES.join('|')}`),
  motion: (v) => ((PREF_MOTIONS as readonly unknown[]).includes(v) ? null : `must be one of ${PREF_MOTIONS.join('|')}`),
  layout: layoutProblem,
  pastOpen: (v) => (typeof v === 'boolean' ? null : 'must be a boolean'),
  groupsCollapsed: hashListProblem,
  pinnedLocations: hashListProblem,
  composerTall: (v) => (typeof v === 'boolean' ? null : 'must be a boolean'),
  modelLast: (v) => (isClaudeModel(v) ? null : 'must be a Claude model alias or a strict claude-… id'),
  modelByFolder: (v) => {
    if (!isPlainObject(v)) return 'must be an object of folder path to model id';
    const keys = Object.keys(v);
    if (keys.length > PREFS_LIST_MAX) return `holds at most ${PREFS_LIST_MAX} folders`;
    for (const k of keys) {
      if (!isInstallPath(k)) return 'each folder is an absolute path with no control or format character';
      if (!isClaudeModel(v[k])) return 'each value is a Claude model alias or a strict claude-… id';
    }
    return null;
  },
  standingOfferedDay: (v) => (typeof v === 'string' && PREF_DAY_PATTERN.test(v) ? null : 'must be a date (YYYY-MM-DD)'),
  dictationDelayMs: (v) => ((PREF_DICTATION_DELAYS as readonly unknown[]).includes(v) ? null : `must be one of ${PREF_DICTATION_DELAYS.join('|')}`),
  voicePreset: (v) => ((PREF_VOICE_PRESETS as readonly unknown[]).includes(v) ? null : `must be one of ${PREF_VOICE_PRESETS.join('|')}`),
  voiceCapture: (v) => ((PREF_VOICE_CAPTURES as readonly unknown[]).includes(v) ? null : `must be one of ${PREF_VOICE_CAPTURES.join('|')}`),
});

export function isPrefKey(k: unknown): k is PrefKey {
  return typeof k === 'string' && (PREF_KEYS as readonly string[]).includes(k);
}

function checkPrefs(c: Checker, path: string, value: unknown): void {
  if (!c.obj(path, value)) return;
  for (const k of Object.keys(value)) {
    if (!isPrefKey(k)) {
      c.fail(path, 'unknown preference key');
      continue;
    }
    const why = PREF_VALIDATORS[k](value[k]);
    if (why) c.fail(path ? `${path}.${k}` : k, why);
  }
  if (c.errors.length === 0 && bytesOf(value) > PREFS_MAX_BYTES) c.fail(path, `is at most ${PREFS_MAX_BYTES} bytes of canonical JSON`);
}

/**
 * The whole preferences object: closed keys, each value in its closed set, at most PREFS_MAX_BYTES of canonical
 * JSON. Every key is optional (an absent key reads as its default). Returns errors; [] = valid. An unknown key is
 * refused in every mode: the object is closed, never additive.
 */
export function validatePrefs(value: unknown): string[] {
  const c = new Checker('strict');
  checkPrefs(c, '', value);
  return c.errors;
}

/** config.prefs{principal, deviceId, connId, rev, prefs}: the row's payload keys (all required). */
export const CONFIG_PREFS_KEYS = ['principal', 'deviceId', 'connId', 'rev', 'prefs'] as const;
/** The value checks of a config.prefs row (event.ts validateKindPayload has checked the closed, complete key set). */
export function checkConfigPrefsPayload(c: Checker, v: Record<string, unknown>): void {
  if ('principal' in v) c.str('principal', v.principal, ANY_PRINCIPAL_PATTERN, "a principal id (the connection's)");
  if ('deviceId' in v) c.str('deviceId', v.deviceId, DEVICE_ID_PATTERN, 'a device id');
  if ('connId' in v) c.str('connId', v.connId, ID_PATTERNS.conn, 'conn:<ULID>');
  if ('rev' in v) c.int('rev', v.rev, 1);
  if ('prefs' in v) checkPrefs(c, 'prefs', v.prefs);
}

/**
 * request.config.prefs{base, set}: dispatcher-only (the human on a gui or device credential; never a row, and not an
 * event kind). `base` is the rev the page last saw (0 before any write); `set` maps a key to a value, or to null (back
 * to the default). The kernel refuses BAD_REQUEST and writes nothing on an unknown key, a value outside its closed
 * set, a stale base or an object over the cap; the last two are the kernel's checks (they need the fold).
 */
export const CONFIG_PREFS_REQUEST = 'request.config.prefs' as const;
export const CONFIG_PREFS_REQUEST_KEYS = ['base', 'set'] as const;
export interface ConfigPrefsRequest {
  base: number;
  set: { [K in PrefKey]?: Prefs[K] | null };
}
export function validateConfigPrefsRequest(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, CONFIG_PREFS_REQUEST_KEYS);
  c.required('', value, CONFIG_PREFS_REQUEST_KEYS);
  if ('base' in value) c.int('base', value.base, 0);
  if ('set' in value && c.obj('set', value.set)) {
    const keys = Object.keys(value.set);
    if (keys.length === 0) c.fail('set', 'names at least one key');
    for (const k of keys) {
      if (!isPrefKey(k)) {
        c.fail('set', 'unknown preference key');
        continue;
      }
      const x = value.set[k];
      if (x === null) continue;
      const why = PREF_VALIDATORS[k](x);
      if (why) c.fail(`set.${k}`, why);
    }
  }
  return c.errors;
}

/** What a request does to the stored object: null removes a key, a value replaces it. The caller validates the result. */
export function applyPrefsSet(current: Prefs, set: ConfigPrefsRequest['set']): Prefs {
  const next: Record<string, unknown> = { ...current };
  for (const [k, x] of Object.entries(set)) {
    if (x === null) delete next[k];
    else if (x !== undefined) next[k] = x;
  }
  return next as Prefs;
}

/**
 * The `auth` result field `prefs{rev, values}` of a first-party GUI or device connection: the device's rev (0 when it
 * has never written) and its whole object. The page re-parses every value before it uses one.
 */
export const AUTH_PREFS_KEYS = ['rev', 'values'] as const;
export interface AuthPrefs {
  rev: number;
  values: Prefs;
}
export function validateAuthPrefs(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, AUTH_PREFS_KEYS);
  c.required('', value, AUTH_PREFS_KEYS);
  if ('rev' in value) c.int('rev', value.rev, 0);
  if ('values' in value) checkPrefs(c, 'values', value.values);
  return c.errors;
}

/**
 * What the client API descriptor publishes (client-api.ts `prefs`): the spec's `prefs{keys, maxBytes}` plus each
 * key's closed values, so a change to a key, a value set or a cap moves clientApiId.
 */
export const PREFS_DESCRIPTOR = Object.freeze({
  feature: PREFS_HELLO_FEATURE,
  keys: [...PREF_KEYS],
  maxBytes: PREFS_MAX_BYTES,
  values: {
    theme: [...PREF_THEMES],
    motion: [...PREF_MOTIONS],
    layout: { keys: [...PREF_LAYOUT_KEYS], nameMax: PREF_LAYOUT_NAME_MAX, visibleKeys: [...PREF_LAYOUT_PANES], workshopPlaces: [...PREF_LAYOUT_WORKSHOP_PLACES], maxBytes: PREFS_LAYOUT_MAX_BYTES },
    pastOpen: 'boolean',
    groupsCollapsed: { type: 'location-hashes', max: PREFS_LIST_MAX, pattern: SHA256_TAGGED.source },
    pinnedLocations: { type: 'location-hashes', max: PREFS_LIST_MAX, pattern: SHA256_TAGGED.source },
    composerTall: 'boolean',
    modelLast: 'claude-model',
    modelByFolder: { type: 'absolute-path-to-claude-model', max: PREFS_LIST_MAX },
    standingOfferedDay: PREF_DAY_PATTERN.source,
    dictationDelayMs: [...PREF_DICTATION_DELAYS],
    voicePreset: [...PREF_VOICE_PRESETS],
    voiceCapture: [...PREF_VOICE_CAPTURES],
  },
  selectionOnly: [...PREF_SELECTION_ONLY_KEYS],
  row: { kind: 'config.prefs', keys: [...CONFIG_PREFS_KEYS] },
  request: { kind: CONFIG_PREFS_REQUEST, keys: [...CONFIG_PREFS_REQUEST_KEYS], dispatcherOnly: true, unset: null, writesPerMinute: PREFS_WRITES_PER_MINUTE },
  authResult: { field: 'prefs', keys: [...AUTH_PREFS_KEYS] },
});
