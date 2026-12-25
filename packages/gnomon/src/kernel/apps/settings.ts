/**
 * @symbol #app-link
 *
 * #app-link, the settings book (design §1.3 app.settings, §3, step 2c). The settings of the paired apps, DERIVED from
 * `app.settings` rows: one row holds the WHOLE object of one scope (`all`, one app's identity, or one repo). Pure: the
 * caller passes the context (identity, repo, grant ceiling); nothing here reads a clock, a socket or the disk.
 *
 *   rows       folded in log order (a row whose seq is not above the last one folded is ignored). A row must come from
 *              the kernel principal. A kernel-key row applies whole, and only when its rev is above the scope's rev.
 *              Any other key in the chain applies only the values that NARROW the scope's value, and never raises rev.
 *              A value that cannot be read, or is not in the setting's domain, counts as the narrowest value. A key the
 *              scope does not store is ignored. A row never carries null: an omitted key is unset.
 *   rev        per scope, the base for request.app.settings (stale-base). Starts at 0.
 *   classes    APP_SETTING_CLASS: `access` settings (what an app may see or do) take the narrower of the app and the
 *              repo, each falling back to global; `choice` settings (pace and window choices) take the most specific
 *              value; `global` settings have one scope. An app's `names` are the intersection of its candidates.
 *   ceiling    the live grant bounds an app's effective values: names inside the grant's names, and the show settings
 *              only when the grant has `show`. A null ceiling means no live grant, so the app gets nothing.
 *   widen      `widens` says whether a change gives more access than the scope held before it. The request may widen
 *              only from Gnomon's own window (step 3 passes widenAllowed; design R1).
 *
 * Narrowing is judged against the SCOPE-LEVEL value (the scope's stored value, else its fallback), at the point of the
 * row in the log. The combined effective value is for display and clamping only.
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
export type AppSettingClass = 'access' | 'choice' | 'global';

/**
 * Section 3's table, classed. `access`: what an app may see or do (narrower of app and repo, each falling back to
 * global). `choice`: pace and window choices (the most specific wins). `global`: one scope, no app or repo value.
 * pairLife is `access` because its app value may only shorten the pairing (the narrower of app and global).
 */
export const APP_SETTING_CLASS: Readonly<Record<string, AppSettingClass>> = Object.freeze({
  connect: 'access',
  repoShown: 'access',
  names: 'access',
  loopSessions: 'access',
  removedSessions: 'access',
  appShow: 'access',
  appWindowApprove: 'access',
  showKeyboard: 'access',
  endedKeep: 'access',
  sessionsMax: 'access',
  showRate: 'access',
  pairLife: 'access',
  showWindow: 'choice',
  pace: 'choice',
  showWait: 'choice',
  pairWindow: 'global',
  pairTries: 'global',
  appsMax: 'global',
  connsPerApp: 'global',
  signinTime: 'global',
  keepRunning: 'global',
  devBuilds: 'global',
  recordShow: 'global',
  recordConnections: 'global',
});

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
}

export interface AppSettingsPlanContext {
  /** the principal who asked: written as the row's `by` */
  by: string;
  /** the grant ceiling; required for an app scope (null or undefined = not paired: not-found) */
  ceiling?: AppSettingsCeiling | null;
  /** true only from Gnomon's own app window (R1): a change that widens is refused otherwise */
  widenAllowed: boolean;
}

export type AppSettingsPlan =
  | { ok: false; refusal: AppSettingsRefusal }
  | { ok: true; changed: false }
  | { ok: true; changed: true; row: { scope: AppSettingScope; rev: number; values: Record<string, unknown>; by: string } };

interface Stored {
  scope: AppSettingScope;
  rev: number;
  values: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const SHA256_KEY = /^sha256:[0-9a-f]{64}$/;
/** Settings whose global value caps every app, whatever an app or repo says. Only `connect`: the others fall back (R2). */
const GLOBAL_CAPS: ReadonlySet<string> = new Set(['connect']);
/** The forRepo and forApp answers are cached per book revision, up to this many entries. */
const CACHE_LIMIT = 512;
const DAY_MS = 24 * 60 * 60 * 1000;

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
 * The pairing's end for a pairLife value, as the grant's `until` (ISO, or null for no end). `until-disconnected` and
 * a day count reads as days from `nowMs`. (`never` is gone from the contract: it meant the same.)
 * An unreadable value counts as its narrowest: one day. Mapping to be confirmed by the coordinator.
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
    const current: Stored = this.#stored.get(key) ?? { scope, rev: 0, values: {} };
    const allowed = new Set(appSettingKeysFor(scope.kind));
    if (this.#trust.isKernelKey(row.keyId, row.seq)) {
      // a kernel row applies whole, and only when it is newer than what the scope holds
      if (typeof p.rev !== 'number' || !Number.isSafeInteger(p.rev) || p.rev <= current.rev) return;
      const values: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p.values)) {
        const setting = appSettingRow(k);
        if (!setting || !allowed.has(k) || v === null) continue;
        values[k] = appSettingAllowed(setting, v) ? copyValue(v) : narrowestOf(setting);
      }
      this.#keep(key, { scope, rev: p.rev, values });
      return;
    }
    // any other key in the chain: only narrowing values apply, and rev never rises
    const values = { ...current.values };
    for (const [k, v] of Object.entries(p.values)) {
      const setting = appSettingRow(k);
      if (!setting || !allowed.has(k)) continue;
      if (v === null) continue; // a row never carries null: an untrusted null is ignored, never a clear
      const candidate = appSettingAllowed(setting, v) ? copyValue(v) : narrowestOf(setting);
      if (!noWider(k, candidate, this.#scopeEffective(scope, k))) continue;
      values[k] = candidate;
    }
    this.#keep(key, { scope, rev: current.rev, values });
  }

  #keep(key: string, s: Stored): void {
    this.#version++;
    if (s.rev === 0 && Object.keys(s.values).length === 0) {
      this.#stored.delete(key);
      return;
    }
    this.#stored.set(key, s);
  }

  /** The book's revision: it changes whenever a stored value changes, so a caller can cache by it. */
  revision(): number {
    return this.#version;
  }

  /** The scope's rev (0 when it has none). */
  rev(scope: AppSettingScope): number {
    return this.#stored.get(appScopeKey(scope))?.rev ?? 0;
  }

  /** The scope's stored object (a copy; empty when it stores nothing). */
  values(scope: AppSettingScope): Record<string, unknown> {
    const v = this.#stored.get(appScopeKey(scope))?.values ?? {};
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyValue(x)]));
  }

  /** The stored scopes for status.settings: every scope with its rev (the descriptor's keys are scope and rev). */
  scopes(): AppsSettingsStatusRow[] {
    return [...this.#stored.values()].map((s) => ({ scope: { ...s.scope }, rev: s.rev }));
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

  /** The scope-level value: the scope's stored value, else its fallback. */
  #scopeEffective(scope: AppSettingScope, k: string): unknown {
    if (scope.kind !== 'all') {
      const own = this.#stored.get(appScopeKey(scope))?.values[k];
      if (own !== undefined) return own;
    }
    return this.#fallback(scope, k);
  }

  /** What a scope falls back to: the global value, else the default (every scope falls back the same way). */
  #fallback(_scope: AppSettingScope, k: string): unknown {
    const row = appSettingRow(k) as AppSettingRow;
    const global = this.#stored.get('all')?.values[k];
    return global !== undefined ? copyValue(global) : copyValue(row.default);
  }

  /** The effective value of each setting in a context (display and clamping; see the header). */
  effective(ctx: AppSettingsContext = {}): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const identity = ctx.identity ?? null;
    const repoKey = ctx.repoKey ?? null;
    const ceiling: AppSettingsCeiling | undefined = ctx.ceiling === null ? { scopes: [], names: [] } : ctx.ceiling;
    const appKey = identity ? `app:${identity.teamId}/${identity.identifier}` : null;
    const repoStoreKey = repoKey ? `repo:${repoKey}` : null;
    for (const row of APP_SETTINGS) {
      const k = row.key;
      const cls = APP_SETTING_CLASS[k] ?? 'global';
      const global = this.#fallback({ kind: 'all' }, k);
      let v: unknown;
      const appOwn = appKey && row.scopes.includes('app') ? this.#stored.get(appKey)?.values[k] : undefined;
      const repoOwn = repoStoreKey && row.scopes.includes('repo') ? this.#stored.get(repoStoreKey)?.values[k] : undefined;
      if (cls === 'access') {
        const candidates: unknown[] = [];
        if (GLOBAL_CAPS.has(k)) candidates.push(global); // global connect off cuts every app: an app's own on never beats it
        if (appKey && row.scopes.includes('app')) candidates.push(appOwn !== undefined ? appOwn : global);
        if (repoStoreKey && row.scopes.includes('repo')) candidates.push(repoOwn !== undefined ? repoOwn : global);
        v = candidates.length ? candidates.reduce((a, b) => narrowerOf(k, a, b)) : global;
      } else if (cls === 'choice') {
        v = repoOwn ?? appOwn ?? global;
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
   * Whether a change widens: for some key the new value gives more access than the scope held before it (a null clears
   * the key, which falls back). Judged against the scope-level value, as the fold judges a row.
   */
  widens(scope: AppSettingScope, set: Record<string, unknown>): boolean {
    const allowed = new Set(appSettingKeysFor(scope.kind));
    for (const [k, v] of Object.entries(set)) {
      if (!appSettingRow(k) || !allowed.has(k)) continue;
      const after = v === null ? this.#fallback(scope, k) : v;
      if (!noWider(k, after, this.#scopeEffective(scope, k))) return true;
    }
    return false;
  }

  /**
   * request.app.settings{scope, base, set}, judged and turned into the kernel row to write (the caller appends it and
   * folds it back; it must serialise plan and append, as config/prefs.ts does). Pure. Refusals, in order: a scope that
   * is not closed (bad-params); an app scope with no live grant (not-found); a stale base (stale-base, with the rev);
   * an empty set, or a key or value outside the scope's domain (bad-params; null is always allowed and clears); a value
   * above the grant (app-above-grant); a change that widens without Gnomon's own window (app-window). A change that
   * leaves the object as it is writes nothing.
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
    const stored = this.values(scope);
    const next: Record<string, unknown> = { ...stored };
    for (const [k, v] of Object.entries(set)) {
      if (v === null) delete next[k];
      else next[k] = copyValue(v);
    }
    if (canonicalJson(next) === canonicalJson(stored)) return { ok: true, changed: false };
    if (this.widens(scope, set) && !ctx.widenAllowed) return refuse('FORBIDDEN', 'app-window', { why: 'widen-needs-gnomon-window' });
    return { ok: true, changed: true, row: { scope, rev: rev + 1, values: next, by: ctx.by } };
  }
}

function copyValue(v: unknown): unknown {
  return Array.isArray(v) ? [...v] : v;
}

function refuse(code: AppSettingsRefusal['code'], reason: AppSettingsRefusal['reason'], data?: Record<string, unknown>): AppSettingsPlan {
  return { ok: false, refusal: data ? { code, reason, data } : { code, reason } };
}
