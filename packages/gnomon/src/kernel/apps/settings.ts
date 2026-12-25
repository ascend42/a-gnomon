/**
 * @symbol #app-link
 *
 * #app-link, the settings book (design §1.3 app.settings, §3, step 2c). The settings of the paired apps, DERIVED from
 * `app.settings` rows: one row holds the WHOLE object of one scope (`all`, one app's identity, or one repo). Pure: the
 * caller passes the context (identity, repo, grant ceiling); nothing here reads a clock, a socket or the disk.
 *
 *   rows       folded in log order (a row whose seq is not above the last one folded is ignored). A row must come from
 *              the kernel principal. A kernel-key row is trusted: it replaces the scope's values whole, only when its rev
 *              is above the scope's rev, and it clears the scope's caps. Any other key in the chain adds CAPS only:
 *              a value that narrows the scope's result at that log position, never raising rev, never stored as the
 *              scope's own value. A row never carries null (an untrusted null is ignored). A value that cannot be read,
 *              or is not in the setting's domain, counts as the narrowest value.
 *   caps       an untrusted narrowing value is combined with the scope's result for as long as no trusted row for that
 *              scope arrives. So a later trusted change at the global level still cuts an app, and an app's own on never
 *              beats a global off that came after a cap.
 *   rev        per scope, the base for request.app.settings (stale-base). Starts at 0.
 *   classes    APP_SETTING_CLASS: `access` settings (what an app may see or do) take the narrower of the app and the
 *              repo, each falling back to global (R2). `connect` alone is also capped by global: a global off cuts every
 *              app, and an app's own on never beats it. `choice` settings (pace and window choices) take the most
 *              specific value. `global` settings have one scope. An app's `names` are the intersection of its candidates.
 *   ceiling    the live grant bounds an app's effective values: names inside the grant's names, and the show settings
 *              only when the grant has `show`. A null ceiling means no live grant, so the app gets nothing.
 *   widen      a change widens when, for some key, what any app or project sees could rise. It is judged per key against
 *              the scope's own result: the new value, or on a clear the DEFAULT at scope all and the global value at an
 *              app or repo. A change judges only the keys it touches. plan() carries the scope's untouched caps in the row's
 *              `caps` (never in its values), so writing one key never loosens another. An app key cleared at scope all
 *              falls back to the shared value; see plan() for the row order.
 *              The request may widen only from Gnomon's own window (step 3 passes widenAllowed; design R1).
 *
 * The combined effective value is for display and clamping. Narrowing of an untrusted row is judged against the scope's
 * result at that log position.
 */
import {
  APP_IDENTIFIER_PATTERN,
  APP_NAMES,
  APP_PAIR_DAYS_MAX,
  APP_SETTINGS,
  APP_TEAM_PATTERN,
  appSettingAllowed,
  appSettingKeysFor,
  appSettingNoWider,
  appSettingRow,
  canonicalJson,
  type AppSettingRow,
} from '@a-company/gnomon-contracts';
import type { AppKernelTrust, AppRow, AppsSettingsStatusRow } from './grants.js';

export type AppSettingScope = { kind: 'all' } | { kind: 'app'; teamId: string; identifier: string } | { kind: 'repo'; repoKey: string };
export type AppSettingClass = AppSettingRow['class'];

/**
 * Each setting's class, read from the contract's APP_SETTINGS rows (the `class` field): access (narrower of app and repo,
 * each falling back to global), choice (most specific wins), global (one scope). Kept as an exported name for the callers
 * that already import it; the contract is the only table.
 */
export const APP_SETTING_CLASS: Readonly<Record<string, AppSettingClass>> = Object.freeze(Object.fromEntries(APP_SETTINGS.map((r) => [r.key, r.class])));

/** The show settings: with a grant that has no `show` scope they read as narrowest. */
export const APP_SHOW_SETTINGS: readonly string[] = Object.freeze(['appShow', 'showWindow', 'showKeyboard', 'appWindowApprove', 'showRate']);

/** What a live grant allows an app to hold: its scopes and names. */
export interface AppSettingsCeiling {
  scopes: readonly string[];
  names: readonly string[];
}

export interface AppSettingsContext {
  /** the app's identity (team and identifier), when the view is for one app */
  identity?: { teamId: string; identifier: string } | null;
  /** the repo key, when the view is for one repo */
  repoKey?: string | null;
  /** the grant ceiling: undefined = not applicable (no clamp), null = no live grant (nothing is allowed) */
  ceiling?: AppSettingsCeiling | null;
}

export interface AppSettingsRefusal {
  code: 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND';
  reason: 'bad-params' | 'stale-base' | 'app-above-grant' | 'app-window' | 'not-found';
  data?: Record<string, unknown>;
}

export interface AppSettingsPlanInput {
  scope: unknown;
  base: unknown;
  /** key → value, or null to clear the key (fall back). An empty set is refused. */
  set: unknown;
  /** true keeps the app and repo values a narrowing at scope all would otherwise clear (only at scope all) */
  keepWider?: unknown;
}

/** One kernel app.settings row to append (values; caps only when there are some). Append in the order returned. */
export interface AppSettingsRow {
  scope: AppSettingScope;
  rev: number;
  values: Record<string, unknown>;
  caps?: Record<string, unknown>;
  by: string;
}

export interface AppSettingsPlanContext {
  /** the principal who asked: written as the row's `by` */
  by: string;
  /** the grant ceiling; required for an app scope (null or undefined = not paired: not-found) */
  ceiling?: AppSettingsCeiling | null;
  /** true only from Gnomon's own app window (R1): a change that widens is refused otherwise */
  widenAllowed: boolean;
}

/**
 * plan's answer. `rows` are appended in order: the change's own row first, then (for a narrowing at scope all, unless
 * keepWider) one row per app or repo scope that its wider values were cleared from. The global row goes FIRST: a clear
 * falls back to the global value of that moment, which can be wider than a kept app value, so clearing first could widen
 * for a moment. Writing the global row first never widens anything; a stop after it leaves every app as it was, and the
 * clears follow. `cleared` lists those scopes and their keys (the screen says what was cut).
 */
export type AppSettingsPlan =
  | { ok: false; refusal: AppSettingsRefusal }
  | { ok: true; changed: false }
  | { ok: true; changed: true; rows: AppSettingsRow[]; cleared: Array<{ scope: AppSettingScope; keys: string[] }> };

interface Stored {
  scope: AppSettingScope;
  rev: number;
  /** the trusted values: the last kernel row's whole object */
  values: Record<string, unknown>;
  /** the untrusted narrowing values, combined with the result until a trusted row for this scope arrives */
  caps: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const SHA256_KEY = /^sha256:[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Settings whose global value caps every app, whatever an app or repo says. Only `connect`: the others fall back (R2). */
const GLOBAL_CAPS: ReadonlySet<string> = new Set(['connect']);
/** The forRepo and forApp answers are cached per book revision, up to this many entries. */
const CACHE_LIMIT = 512;

/** The scope in its closed form, or null. */
export function normalizeScope(s: unknown): AppSettingScope | null {
  if (!isObj(s)) return null;
  if (s.kind === 'all') return { kind: 'all' };
  if (s.kind === 'app' && typeof s.teamId === 'string' && APP_TEAM_PATTERN.test(s.teamId) && typeof s.identifier === 'string' && APP_IDENTIFIER_PATTERN.test(s.identifier)) {
    return { kind: 'app', teamId: s.teamId, identifier: s.identifier };
  }
  if (s.kind === 'repo' && typeof s.repoKey === 'string' && SHA256_KEY.test(s.repoKey)) return { kind: 'repo', repoKey: s.repoKey };
  return null;
}

/** The map key of a closed scope. */
export function appScopeKey(scope: AppSettingScope): string {
  if (scope.kind === 'all') return 'all';
  if (scope.kind === 'app') return `app:${scope.teamId}/${scope.identifier}`;
  return `repo:${scope.repoKey}`;
}

/** The value a setting takes when it reads as narrowest: an unknown or unreadable value counts as this. */
export function narrowestOf(row: AppSettingRow): unknown {
  switch (row.type) {
    case 'enum':
      return row.order[0];
    case 'int':
      return row.narrower === 'low' ? (row.warnedMin ?? row.normalMin) : (row.warnedMax ?? row.normalMax);
    case 'names':
      return [];
    case 'lifetime':
      return 1;
  }
}

function intersectNames(a: unknown, b: unknown): string[] {
  const x = Array.isArray(a) ? a : [];
  const y = Array.isArray(b) ? b : [];
  return APP_NAMES.filter((n) => x.includes(n) && y.includes(n));
}

/** The narrower of two values of one setting (names: their intersection). */
function narrowerOf(key: string, a: unknown, b: unknown): unknown {
  if (key === 'names') return intersectNames(a, b);
  return appSettingNoWider(key, a, b) ? a : b;
}

/** Whether `a` gives no more access than `b` for the key (names: a is a subset of b). */
function noWider(key: string, a: unknown, b: unknown): boolean {
  return appSettingNoWider(key, a, b);
}

/**
 * The pairing's end for a pairLife value, as the grant's `until` (ISO, or null for no end). `until-disconnected` is no
 * end; a day count reads as days from `nowMs`. An unreadable value counts as its narrowest: one day.
 */
export function pairLifeUntil(value: unknown, nowMs: number): string | null {
  if (value === 'until-disconnected') return null;
  const days = typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= APP_PAIR_DAYS_MAX ? value : 1;
  return new Date(nowMs + days * DAY_MS).toISOString();
}

export class AppSettingsBook {
  readonly #trust: AppKernelTrust;
  readonly #stored = new Map<string, Stored>();
  #lastSeq = 0;
  /** bumped on every change to the stored values: the cache's revision */
  #version = 0;
  readonly #cache = new Map<string, { version: number; value: unknown }>();

  constructor(trust: AppKernelTrust) {
    this.#trust = trust;
  }

  /** Fold one committed row (only `app.settings` rows count here). */
  fold(row: AppRow): void {
    if (row.kind !== 'app.settings') return;
    if (typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq) || row.seq <= this.#lastSeq) return;
    this.#lastSeq = row.seq;
    if (row.principal !== this.#trust.principal || typeof row.keyId !== 'string' || !isObj(row.payload)) return;
    const p = row.payload;
    const scope = normalizeScope(p.scope);
    if (!scope || !isObj(p.values)) return;
    const key = appScopeKey(scope);
    const current: Stored = this.#stored.get(key) ?? { scope, rev: 0, values: {}, caps: {} };
    const allowed = new Set(appSettingKeysFor(scope.kind));
    if (this.#trust.isKernelKey(row.keyId, row.seq)) {
      // a trusted row replaces the scope's values whole (only when newer) and clears its caps
      if (typeof p.rev !== 'number' || !Number.isSafeInteger(p.rev) || p.rev <= current.rev) return;
      const values: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p.values)) {
        const setting = appSettingRow(k);
        if (!setting || !allowed.has(k) || v === null) continue;
        values[k] = appSettingAllowed(setting, v) ? copyValue(v) : narrowestOf(setting);
      }
      // the row's optional caps are restored as caps (never as values); a key the row's values set keeps no stale cap
      const caps: Record<string, unknown> = {};
      if (isObj(p.caps)) {
        for (const [k, v] of Object.entries(p.caps)) {
          const setting = appSettingRow(k);
          if (!setting || !allowed.has(k) || v === null || values[k] !== undefined) continue;
          caps[k] = appSettingAllowed(setting, v) ? copyValue(v) : narrowestOf(setting);
        }
      }
      this.#keep(key, { scope, rev: p.rev, values, caps });
      return;
    }
    // any other key in the chain: a narrowing cap, never the scope's own value; rev never rises
    const caps = { ...current.caps };
    for (const [k, v] of Object.entries(p.values)) {
      const setting = appSettingRow(k);
      if (!setting || !allowed.has(k)) continue;
      if (v === null) continue; // a row never carries null: an untrusted null is ignored, never a clear
      const candidate = appSettingAllowed(setting, v) ? copyValue(v) : narrowestOf(setting);
      if (!noWider(k, candidate, this.#scopeEffective(scope, k))) continue;
      caps[k] = caps[k] === undefined ? candidate : narrowerOf(k, caps[k], candidate);
    }
    this.#keep(key, { scope, rev: current.rev, values: current.values, caps });
  }

  #keep(key: string, s: Stored): void {
    this.#version++;
    if (s.rev === 0 && Object.keys(s.values).length === 0 && Object.keys(s.caps).length === 0) {
      this.#stored.delete(key);
      return;
    }
    this.#stored.set(key, s);
  }

  /** The book's revision: it changes whenever a stored value or cap changes, so a caller can cache by it. */
  revision(): number {
    return this.#version;
  }

  /** The scope's rev (0 when it has none). */
  rev(scope: AppSettingScope): number {
    return this.#stored.get(appScopeKey(scope))?.rev ?? 0;
  }

  /** The scope's trusted values (a copy; empty when it stores nothing). Caps are not included. */
  values(scope: AppSettingScope): Record<string, unknown> {
    const v = this.#stored.get(appScopeKey(scope))?.values ?? {};
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyValue(x)]));
  }

  /**
   * The stored scopes for status.apps.settings (validateAppsSettings): every scope with its rev, its trusted values and, when
   * it has any, its caps. The page has no other source for the value in force. Copies: a reader cannot change the book.
   */
  scopes(): AppsSettingsStatusRow[] {
    const copyOf = (v: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyValue(x)]));
    return [...this.#stored.values()].map((s) => ({ scope: { ...s.scope }, rev: s.rev, values: copyOf(s.values), ...(Object.keys(s.caps).length > 0 ? { caps: copyOf(s.caps) } : {}) }));
  }

  /** The scope's value if its own (trusted) value were absent: the default at scope all, else the global result. */
  #baseOf(scope: AppSettingScope, k: string): unknown {
    if (scope.kind === 'all') return copyValue((appSettingRow(k) as AppSettingRow).default);
    return this.#scopeEffective({ kind: 'all' }, k);
  }

  /** The scope's result: its trusted value (else its base), combined with its cap. */
  #scopeEffective(scope: AppSettingScope, k: string): unknown {
    const st = this.#stored.get(appScopeKey(scope));
    const own = st?.values[k];
    const cap = st?.caps[k];
    const base = own !== undefined ? own : this.#baseOf(scope, k);
    return cap !== undefined ? narrowerOf(k, base, cap) : base;
  }

  #hasOwn(scope: AppSettingScope, k: string): boolean {
    const st = this.#stored.get(appScopeKey(scope));
    return st !== undefined && (st.values[k] !== undefined || st.caps[k] !== undefined);
  }

  /**
   * The view's answer for one repo, for one app: whether its sessions are shown, the names sent, whether loop sessions
   * are included, and how long ended sessions stay (ms). `shown` is false when apps may not connect, or the grant is
   * gone. Cached per book revision, so it is cheap to call on every update.
   */
  forRepo(identity: { teamId: string; identifier: string }, ceiling: AppSettingsCeiling | null, repoKey: string): { shown: boolean; names: string[]; includeLoops: boolean; endedKeepMs: number } {
    return this.#cached(['repo', identity, ceiling, repoKey], () => {
      const e = this.effective({ identity, repoKey, ceiling });
      return {
        shown: ceiling !== null && e.connect === 'on' && e.repoShown === 'on',
        names: [...(e.names as string[])],
        includeLoops: e.loopSessions === 'on',
        endedKeepMs: (e.endedKeep as number) * 60_000,
      };
    });
  }

  /** The view's app-wide answer for one app: removed sessions, the session cap, and the update pace (ms). Cached per revision. */
  forApp(identity: { teamId: string; identifier: string }, ceiling: AppSettingsCeiling | null): { includeRemoved: boolean; maxSessions: number; batchMs: number } {
    return this.#cached(['app', identity, ceiling], () => {
      const e = this.effective({ identity, ceiling });
      return {
        includeRemoved: ceiling !== null && e.removedSessions === 'on',
        maxSessions: e.sessionsMax as number,
        batchMs: e.pace as number,
      };
    });
  }

  #cached<T>(parts: unknown[], make: () => T): T {
    const key = canonicalJson(parts);
    const hit = this.#cache.get(key);
    if (hit && hit.version === this.#version) return structuredClone(hit.value) as T;
    const value = make();
    if (this.#cache.size >= CACHE_LIMIT) this.#cache.clear();
    this.#cache.set(key, { version: this.#version, value: structuredClone(value) });
    return value;
  }

  /** The effective value of each setting in a context (display and clamping; see the header). */
  effective(ctx: AppSettingsContext = {}): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const identity = ctx.identity ?? null;
    const repoKey = ctx.repoKey ?? null;
    const ceiling: AppSettingsCeiling | undefined = ctx.ceiling === null ? { scopes: [], names: [] } : ctx.ceiling;
    const appScope: AppSettingScope | null = identity ? { kind: 'app', teamId: identity.teamId, identifier: identity.identifier } : null;
    const repoScope: AppSettingScope | null = repoKey ? { kind: 'repo', repoKey } : null;
    for (const row of APP_SETTINGS) {
      const k = row.key;
      const cls = APP_SETTING_CLASS[k] ?? 'global';
      const global = this.#scopeEffective({ kind: 'all' }, k);
      const appApplies = appScope !== null && row.scopes.includes('app');
      const repoApplies = repoScope !== null && row.scopes.includes('repo');
      let v: unknown;
      if (cls === 'access') {
        const candidates: unknown[] = [];
        if (GLOBAL_CAPS.has(k)) candidates.push(global); // global connect off cuts every app: an app's own on never beats it
        if (appApplies) candidates.push(this.#scopeEffective(appScope, k));
        if (repoApplies) candidates.push(this.#scopeEffective(repoScope, k));
        v = candidates.length ? candidates.reduce((a, b) => narrowerOf(k, a, b)) : global;
      } else if (cls === 'choice') {
        if (repoApplies && this.#hasOwn(repoScope, k)) v = this.#scopeEffective(repoScope, k);
        else if (appApplies && this.#hasOwn(appScope, k)) v = this.#scopeEffective(appScope, k);
        else v = global;
      } else {
        v = global;
      }
      if (ceiling) {
        if (k === 'names') v = intersectNames(v, ceiling.names);
        if (APP_SHOW_SETTINGS.includes(k) && !ceiling.scopes.includes('show')) v = narrowestOf(row);
      }
      out[k] = copyValue(v);
    }
    return out;
  }

  /**
   * Whether a change widens, judged per key the change TOUCHES: the result after it (the new trusted value, or on a clear
   * the base: the default at scope all, else the global result) against the result before it. A key the change does not
   * touch is carried forward by plan() at its current result, so it cannot widen.
   */
  widens(scope: AppSettingScope, set: Record<string, unknown>): boolean {
    const allowed = new Set(appSettingKeysFor(scope.kind));
    for (const [k, v] of Object.entries(set)) {
      if (!allowed.has(k) || appSettingRow(k) === undefined) continue;
      const before = this.#scopeEffective(scope, k);
      const after = v !== null ? copyValue(v) : this.#baseOf(scope, k);
      if (!noWider(k, after, before)) return true;
    }
    return false;
  }

  /**
   * request.app.settings{scope, base, set}, judged and turned into the kernel row to write (the caller appends it and
   * folds it back; it must serialise plan and append, as config/prefs.ts does). Pure. Refusals, in order: a scope that
   * is not closed (bad-params); an app scope with no live grant (not-found); a stale base (stale-base, with the rev);
   * an empty set, or a key or value outside the scope's domain (bad-params; null is always allowed and clears); a value
   * above the grant (app-above-grant); a change that widens a key it touches without Gnomon's own window (app-window).
   * The row carries every capped key the change does not touch at its current result, so writing one key never loosens
   * another; the row itself clears the caps, and the carried values keep the narrowing. A change that leaves the object
   * as it is, with no caps, writes nothing.
   */
  plan(input: AppSettingsPlanInput, ctx: AppSettingsPlanContext): AppSettingsPlan {
    const scope = normalizeScope(input.scope);
    if (!scope) return refuse('BAD_REQUEST', 'bad-params', { field: 'scope' });
    if (scope.kind === 'app' && ctx.ceiling == null) return refuse('NOT_FOUND', 'not-found');
    const rev = this.rev(scope);
    if (typeof input.base !== 'number' || !Number.isSafeInteger(input.base) || input.base !== rev) {
      return refuse('BAD_REQUEST', 'stale-base', { rev });
    }
    if (!isObj(input.set) || Object.keys(input.set).length === 0) return refuse('BAD_REQUEST', 'bad-params', { field: 'set' });
    // keepWider is only true, and only at scope all (the contract's rule)
    if (input.keepWider !== undefined && (input.keepWider !== true || scope.kind !== 'all')) return refuse('BAD_REQUEST', 'bad-params', { field: 'keepWider' });
    const set = input.set;
    const allowed = new Set(appSettingKeysFor(scope.kind));
    for (const [k, v] of Object.entries(set)) {
      const row = appSettingRow(k);
      if (!row || !allowed.has(k)) return refuse('BAD_REQUEST', 'bad-params', { field: `set.${k}` });
      if (v !== null && !appSettingAllowed(row, v)) return refuse('BAD_REQUEST', 'bad-params', { field: `set.${k}` });
    }
    if (scope.kind === 'app') {
      const grant = ctx.ceiling as AppSettingsCeiling;
      for (const [k, v] of Object.entries(set)) {
        if (v === null) continue;
        if (k === 'names' && !(v as string[]).every((n) => grant.names.includes(n))) return refuse('FORBIDDEN', 'app-above-grant', { field: `set.${k}` });
        if (APP_SHOW_SETTINGS.includes(k) && !grant.scopes.includes('show') && !noWider(k, v, narrowestOf(appSettingRow(k) as AppSettingRow))) {
          return refuse('FORBIDDEN', 'app-above-grant', { field: `set.${k}` });
        }
      }
    }
    // this scope's row: the change's keys set or cleared; every capped key it does not touch is carried, cap and all
    const st = this.#stored.get(appScopeKey(scope));
    const storedValues = this.values(scope);
    const storedCaps: Record<string, unknown> = { ...(st?.caps ?? {}) };
    const next: Record<string, unknown> = { ...storedValues };
    const nextCaps: Record<string, unknown> = { ...storedCaps };
    for (const [k, v] of Object.entries(set)) {
      delete nextCaps[k];
      if (v === null) delete next[k];
      else next[k] = copyValue(v);
    }
    if (canonicalJson(next) === canonicalJson(storedValues) && canonicalJson(nextCaps) === canonicalJson(storedCaps)) return { ok: true, changed: false };
    if (this.widens(scope, set) && !ctx.widenAllowed) return refuse('FORBIDDEN', 'app-window', { why: 'widen-needs-gnomon-window' });
    const rows: AppSettingsRow[] = [rowOf(scope, rev + 1, next, nextCaps, ctx.by)];
    const cleared: Array<{ scope: AppSettingScope; keys: string[] }> = [];
    if (scope.kind === 'all' && input.keepWider !== true) {
      // "off for all means all": a narrowing at scope all clears the access keys that app and repo scopes hold wider
      const narrowed = new Map<string, unknown>();
      for (const [k, v] of Object.entries(set)) {
        const row = appSettingRow(k) as AppSettingRow;
        if ((APP_SETTING_CLASS[k] ?? 'global') !== 'access') continue;
        const after = v === null ? copyValue(row.default) : copyValue(v);
        const before = this.#scopeEffective(scope, k);
        if (!canonEqual(after, before) && noWider(k, after, before)) narrowed.set(k, after);
      }
      if (narrowed.size > 0) {
        const holders = [...this.#stored.values()].filter((h) => h.scope.kind !== 'all').sort((a, b) => appScopeKey(a.scope).localeCompare(appScopeKey(b.scope)));
        for (const h of holders) {
          const keys: string[] = [];
          for (const [k, shared] of narrowed) {
            if (!appSettingKeysFor(h.scope.kind).includes(k) || h.values[k] === undefined) continue;
            const result = h.caps[k] !== undefined ? narrowerOf(k, h.values[k], h.caps[k]) : h.values[k];
            if (!noWider(k, result, shared)) keys.push(k);
          }
          if (keys.length === 0) continue;
          const vals: Record<string, unknown> = { ...h.values };
          const caps: Record<string, unknown> = { ...h.caps };
          for (const k of keys) {
            delete vals[k];
            delete caps[k];
          }
          rows.push(rowOf(h.scope, h.rev + 1, vals, caps, ctx.by));
          cleared.push({ scope: h.scope, keys });
        }
      }
    }
    return { ok: true, changed: true, rows, cleared };
  }
}

/** A kernel app.settings row's payload: caps only when there are some (the contract never takes an empty caps). */
function rowOf(scope: AppSettingScope, rev: number, values: Record<string, unknown>, caps: Record<string, unknown>, by: string): AppSettingsRow {
  return Object.keys(caps).length > 0 ? { scope, rev, values, caps: { ...caps }, by } : { scope, rev, values, by };
}

function canonEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function copyValue(v: unknown): unknown {
  return Array.isArray(v) ? [...v] : v;
}

function refuse(code: AppSettingsRefusal['code'], reason: AppSettingsRefusal['reason'], data?: Record<string, unknown>): AppSettingsPlan {
  return { ok: false, refusal: data ? { code, reason, data } : { code, reason } };
}
