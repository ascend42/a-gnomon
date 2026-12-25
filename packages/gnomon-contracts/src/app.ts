/**
 * #app-link (spec §3.11, TD-2026-12-25-833; reservation 8.4:app-link, the arc's ONE clientApiId move, contracts first):
 * a paired local app sees Gnomon's live sessions and may ask Gnomon to show one. This file is contracts
 * only: the kernel-owned rows and the human's five asks, the closed settings table with its ranges and narrowing, the
 * closed refusal reasons, and the protocol gnomon-app:v1 (its messages, patterns, byte layouts and vectors).
 *
 *   - APP_API_ID is hashed from APP_API_DESCRIPTOR alone (`sha256:` + hex of canonicalJson), pinned in
 *     schemas/app-api.ids.json. Later protocol changes move that id, not clientApiId.
 *   - The byte layouts are pure functions returning strings or bytes. This package never calls node:crypto (ids.ts):
 *     the hashing it needs is internal.ts's sha256, and the ECDH, HKDF, AES and signatures live in the kernel and the
 *     app's channel code (design §2.4).
 *   - Nothing here serves a request: the kernel's app host (kernel/apps/link.ts) does; this file holds the shapes.
 *
 * Platform-neutral like the rest of the package: no node:*.
 */
import { Checker, ISO_DATE_TIME, SHA256_TAGGED, canonicalJson, hex, sha256, utf8 } from './internal.js';
import { HSID_PATTERN, ID_PATTERNS, ROOT_KEY_ID_PATTERN, ULID_PATTERN } from './ids.js';
import { isRoomBranch, isRoomText } from './room.js';
import { ANY_PRINCIPAL_PATTERN } from './principal.js';

/* ── names and ids ────────────────────────────────────────────────────────────────────────────────────────────── */

/** The protocol's name: the handshake's `protocols` entry, the descriptor's `protocol`, the client-API name. */
export const APP_PROTOCOL = 'gnomon-app:v1' as const;
/** The root-signed grant's schema name (closed keys, section 1.3). */
export const APP_GRANT_SCHEMA = 'gnomon-app-grant:v1' as const;
/** The hello feature a kernel that serves apps advertises (socket/auth.ts SERVER_FEATURES): status.apps to a human gui or device connection that negotiated it. */
export const APP_HELLO_FEATURE = 'apps' as const;
/** The kernel socket, relative to the Gnomon home (`~/.gnomon/app.sock`). */
export const APP_SOCKET_NAME = 'app.sock' as const;

export const APP_ID_PATTERN = ID_PATTERNS.app;
/** A session alias for the app: `s_` and 26 characters (design §2.7). The alphabet is this package's choice (lowercase Crockford, as hsid-short). */
export const APP_ALIAS_PATTERN = /^s_[0-9a-hjkmnp-tv-z]{26}$/;
export const APP_TEAM_PATTERN = /^[A-Z0-9]{10}$/;
export const APP_IDENTIFIER_PATTERN = /^[A-Za-z0-9.-]{1,128}$/;
/** A P-256 public key in X9.63 (65 bytes, 0x04 first), standard base64 with padding: 88 characters. */
export const APP_PUBLIC_KEY_BYTES = 65 as const;
export const APP_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9+/]{87}=$/;
/** A code directory hash: SHA-1 (40) or SHA-256 (64) lowercase hex. */
export const APP_CDHASH_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export const APP_PROFILES = ['developer-id', 'development'] as const;
export const APP_BINDING_KINDS = ['code-signature'] as const;
/** Reserved and refused until built (design §1.3). */
export const APP_RESERVED_BINDING_KINDS = ['hardware-key'] as const;
export const APP_TRANSPORTS = ['local'] as const;
/** Reserved and refused until built (design §1.3). */
export const APP_RESERVED_TRANSPORTS = ['bridge'] as const;
/** The gate name reserved for the hardware key path (refused until built, design §1.3). */
export const APP_RESERVED_GATES = ['^bridge-paired'] as const;

export const APP_NAMES = ['branch', 'project', 'title'] as const;
/** The grant's two scope lists, exactly (design §1.3). */
export const APP_GRANT_SCOPES = [['view'], ['show', 'view']] as const;

/** The three kinds of settings scope (section 1.3 `app.settings.scope`). */
export const APP_SCOPE_KINDS = ['all', 'app', 'repo'] as const;

/* ── the rows (section 1.3) ───────────────────────────────────────────────────────────────────────────────────── */

/** The kernel-owned rows of #app-link. `grant.app` is the row a pairing writes. */
export const APP_ROW_KINDS = ['grant.app', 'app.revoked', 'app.connected', 'app.refused', 'app.shown', 'app.settings'] as const;
/** The human's five asks (a gui or device credential, no presence). request.app.notice writes no row (see noticeAsk). */
export const APP_REQUEST_KINDS = ['request.app.pair', 'request.app.revoke', 'request.app.settings', 'request.app.window', 'request.app.notice'] as const;

/** human: the person revoked it; replaced: a re-pairing ended it (by null); not-delivered: its grant row landed but the app could not be told, so it is ended with by null, and nobody revoked it. */
export const APP_REVOKE_REASONS = ['human', 'replaced', 'not-delivered'] as const;
export const APP_REFUSED_WHYS = ['wrong-program', 'program-changed', 'development'] as const;
export const APP_PAIR_OPS = ['open', 'close'] as const;
export const APP_WINDOW_OPS = ['shown', 'in-use', 'open-main'] as const;
/** The ops that answer a show and so carry its showId. */
export const APP_WINDOW_ANSWER_OPS = ['shown', 'in-use'] as const;

/* ── the channel's limits (design §2.1, §2.3, §2.2 and the R-rules) ───────────────────────────────────────────── */

export const APP_LINE_LIMITS = Object.freeze({
  /** bytes per line sent to Gnomon */
  toGnomon: 16 * 1024,
  /** bytes per line sent to the app */
  toApp: 4 * 1024 * 1024,
  /** unsent bytes before Gnomon holds updates and later sends one merged change */
  unsentHold: 256 * 1024,
});
export const APP_FRAME = Object.freeze({
  /** nonce bytes: four zeros, then an 8-byte big-endian counter */
  nonceBytes: 12,
  counterBytes: 8,
  tagBytes: 16,
  /** reconnect at this many frames (R-rules: not 2^32) */
  maxFrames: 2 ** 24,
  /** reconnect at this many bytes (64 GiB) */
  maxBytes: 64 * 2 ** 30,
});

/* ── the settings table (section 3) ───────────────────────────────────────────────────────────────────────────── */

/**
 * One row of section 3's table. `scopes` says where the setting may be stored: `all` (global), `app` (per paired app)
 * and `repo` (per repository). `narrower` is the direction in which a setting gives less access: `low` or `high` for a
 * number, `order` for an enum (narrowest first), `subset` for the names set, `lifetime` for a pairing's length.
 */
export type AppScopeKind = (typeof APP_SCOPE_KINDS)[number];
/** A setting's class: access (narrower of app and repo, each falling back to global), choice (most specific wins), global (one scope). */
export type AppSettingClass = 'access' | 'choice' | 'global';
export type AppSettingRow =
  | {
      key: string;
      class: AppSettingClass;
      type: 'enum';
      scopes: readonly AppScopeKind[];
      default: string;
      order: readonly string[];
      /** the values in the normal range; the others below are warned */
      normal: readonly string[];
      warned: readonly string[];
    }
  | {
      key: string;
      class: AppSettingClass;
      type: 'int';
      scopes: readonly AppScopeKind[];
      default: number;
      /** the unit the values count in (documentation; the values are plain integers) */
      unit: 'ms' | 's' | 'min' | 'count';
      narrower: 'low' | 'high';
      normalMin: number;
      normalMax: number;
      /** the warned extension, outside the normal range; null when none */
      warnedMin: number | null;
      warnedMax: number | null;
    }
  | {
      key: string;
      class: AppSettingClass;
      type: 'names';
      scopes: readonly AppScopeKind[];
      default: readonly string[];
    }
  | {
      key: string;
      class: AppSettingClass;
      type: 'lifetime';
      scopes: readonly AppScopeKind[];
      default: 'until-disconnected';
    };

const ALL: readonly AppScopeKind[] = ['all'];
const ALL_APP: readonly AppScopeKind[] = ['all', 'app'];
const ALL_APP_REPO: readonly AppScopeKind[] = ['all', 'app', 'repo'];
const ALL_REPO: readonly AppScopeKind[] = ['all', 'repo'];

/**
 * Section 3's table, row by row. A value that is not in `normal` or the warned extension is refused by the contract.
 * `order` runs narrowest first, so `recordShow` lists `on` first (logging on is narrower).
 */
export const APP_SETTINGS: readonly AppSettingRow[] = Object.freeze([
  { key: 'connect', class: 'access', type: 'enum', scopes: ALL_APP, default: 'on', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'repoShown', class: 'access', type: 'enum', scopes: ALL_REPO, default: 'on', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'names', class: 'access', type: 'names', scopes: ALL_APP_REPO, default: ['branch', 'project', 'title'] },
  { key: 'loopSessions', class: 'access', type: 'enum', scopes: ALL_REPO, default: 'off', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'removedSessions', class: 'access', type: 'enum', scopes: ALL_APP, default: 'off', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'appShow', class: 'access', type: 'enum', scopes: ALL_APP, default: 'on', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'showWindow', class: 'choice', type: 'enum', scopes: ALL_APP, default: 'small', order: ['small', 'main'], normal: ['small'], warned: ['main'] },
  { key: 'showKeyboard', class: 'access', type: 'enum', scopes: ALL_APP, default: 'off', order: ['off', 'on'], normal: ['off'], warned: ['on'] },
  { key: 'appWindowApprove', class: 'access', type: 'enum', scopes: ALL_APP, default: 'off', order: ['off', 'on'], normal: ['off'], warned: ['on'] },
  { key: 'showWait', class: 'choice', type: 'int', scopes: ALL, default: 500, unit: 'ms', narrower: 'high', normalMin: 500, normalMax: 3000, warnedMin: 200, warnedMax: null },
  { key: 'showRate', class: 'access', type: 'int', scopes: ALL_APP, default: 6, unit: 'count', narrower: 'low', normalMin: 1, normalMax: 30, warnedMin: null, warnedMax: 600 },
  { key: 'endedKeep', class: 'access', type: 'int', scopes: ALL_APP_REPO, default: 60, unit: 'min', narrower: 'low', normalMin: 0, normalMax: 24 * 60, warnedMin: null, warnedMax: 7 * 24 * 60 },
  { key: 'pace', class: 'choice', type: 'int', scopes: ALL_APP, default: 250, unit: 'ms', narrower: 'high', normalMin: 100, normalMax: 5000, warnedMin: 16, warnedMax: null },
  { key: 'sessionsMax', class: 'access', type: 'int', scopes: ALL_APP, default: 256, unit: 'count', narrower: 'low', normalMin: 16, normalMax: 1024, warnedMin: null, warnedMax: 4096 },
  { key: 'pairLife', class: 'access', type: 'lifetime', scopes: ALL_APP, default: 'until-disconnected' },
  { key: 'pairWindow', class: 'global', type: 'int', scopes: ALL, default: 2, unit: 'min', narrower: 'low', normalMin: 1, normalMax: 10, warnedMin: null, warnedMax: 60 },
  { key: 'pairTries', class: 'global', type: 'int', scopes: ALL, default: 5, unit: 'count', narrower: 'low', normalMin: 1, normalMax: 10, warnedMin: null, warnedMax: null },
  { key: 'appsMax', class: 'global', type: 'int', scopes: ALL, default: 8, unit: 'count', narrower: 'low', normalMin: 1, normalMax: 32, warnedMin: null, warnedMax: 256 },
  { key: 'connsPerApp', class: 'global', type: 'int', scopes: ALL, default: 2, unit: 'count', narrower: 'low', normalMin: 1, normalMax: 8, warnedMin: null, warnedMax: 64 },
  { key: 'signinTime', class: 'global', type: 'int', scopes: ALL, default: 5, unit: 's', narrower: 'low', normalMin: 2, normalMax: 30, warnedMin: null, warnedMax: 120 },
  { key: 'keepRunning', class: 'global', type: 'enum', scopes: ALL, default: 'off', order: ['off', 'on'], normal: ['on', 'off'], warned: [] },
  { key: 'devBuilds', class: 'global', type: 'enum', scopes: ALL, default: 'off', order: ['off', 'on'], normal: ['off'], warned: ['on'] },
  { key: 'recordShow', class: 'global', type: 'enum', scopes: ALL, default: 'on', order: ['on', 'off'], normal: ['on'], warned: ['off'] },
  { key: 'recordConnections', class: 'global', type: 'enum', scopes: ALL, default: 'on', order: ['on', 'off'], normal: ['on'], warned: ['off'] },
]);

/** The setting keys, and the keys each scope may store (section 3's Global, App and Repo columns). */
export const APP_SETTING_KEYS: readonly string[] = Object.freeze(APP_SETTINGS.map((s) => s.key));
export function appSettingKeysFor(scope: AppScopeKind): readonly string[] {
  return APP_SETTINGS.filter((s) => s.scopes.includes(scope)).map((s) => s.key);
}
export function appSettingRow(key: string): AppSettingRow | undefined {
  return APP_SETTINGS.find((s) => s.key === key);
}
/** A setting's class (access, choice or global), or undefined for a key the table does not have. */
export function appSettingClassOf(key: string): AppSettingClass | undefined {
  return appSettingRow(key)?.class;
}
/** What each class means (the descriptor publishes the same text). */
export const APP_SETTING_CLASS_MEANING = Object.freeze({
  access: 'the narrower of app and repo, each falling back to the shared (global) value',
  choice: 'the most specific value wins (repo, then app, then global)',
  global: 'one scope only (all); no app or repo value',
});

/** pairLife's closed values: until-disconnected is the only one (no `never`: it meant the same; grant.until is a date or null). */
export const APP_PAIR_LIFE_VALUES = ['until-disconnected'] as const;
export const APP_PAIR_DAYS_MAX = 365 as const;

/** One enum or int value's allowed domain for a setting (normal and warned together). */
export function appSettingAllowed(row: AppSettingRow, value: unknown): boolean {
  switch (row.type) {
    case 'enum':
      return typeof value === 'string' && (row.normal.includes(value) || row.warned.includes(value));
    case 'int':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= (row.warnedMin ?? row.normalMin) && value <= (row.warnedMax ?? row.normalMax);
    case 'names':
      return isSortedNameSet(value);
    case 'lifetime':
      return isPairLife(value);
  }
}

/** Whether a value is in the warned extension (the screen states the risk and asks for one more press). */
export function appSettingWarned(row: AppSettingRow, value: unknown): boolean {
  switch (row.type) {
    case 'enum':
      return typeof value === 'string' && row.warned.includes(value);
    case 'int':
      return typeof value === 'number' && (value < row.normalMin || value > row.normalMax);
    case 'names':
    case 'lifetime':
      return false;
  }
}

function isSortedNameSet(v: unknown): v is string[] {
  if (!Array.isArray(v)) return false;
  if (!v.every((x) => typeof x === 'string' && (APP_NAMES as readonly string[]).includes(x))) return false;
  return [...v].sort().join(',') === v.join(',') && new Set(v).size === v.length;
}

function isPairLife(v: unknown): boolean {
  if (typeof v === 'string') return (APP_PAIR_LIFE_VALUES as readonly string[]).includes(v);
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= APP_PAIR_DAYS_MAX;
}

/**
 * Whether `a` gives no more access than `b` for this setting: the narrowing rule of section 1.3 ("less access, a
 * smaller number, a slower pace, a longer press delay, or logging on"). Equal values narrow each other.
 */
export function appSettingNoWider(key: string, a: unknown, b: unknown): boolean {
  const row = appSettingRow(key);
  if (!row) return false;
  switch (row.type) {
    case 'enum': {
      const ia = row.order.indexOf(String(a));
      const ib = row.order.indexOf(String(b));
      return ia >= 0 && ib >= 0 && ia <= ib;
    }
    case 'int':
      return typeof a === 'number' && typeof b === 'number' && (row.narrower === 'low' ? a <= b : a >= b);
    case 'names':
      return Array.isArray(a) && Array.isArray(b) && a.every((x) => b.includes(x));
    case 'lifetime': {
      const rank = (x: unknown): number => (typeof x === 'number' ? x : APP_PAIR_DAYS_MAX + 1);
      return rank(a) <= rank(b);
    }
  }
}

/* ── refusals (section 1.4 and the show and protocol reasons of sections 2.8 and 2.9) ─────────────────────────── */

/** Section 1.4: refusals on the human's side, with their codes. `bad-params`, `stale-base`, `not-found` and `matrix` cover the rest. */
export const APP_REFUSAL_CODES: Readonly<Record<string, 'BAD_REQUEST' | 'FORBIDDEN' | 'UNSUPPORTED'>> = Object.freeze({
  'app-pairing-busy': 'BAD_REQUEST',
  'app-limit': 'BAD_REQUEST',
  'app-above-grant': 'FORBIDDEN',
  'app-unavailable': 'UNSUPPORTED',
  'app-window': 'FORBIDDEN',
});
export const APP_REFUSAL_REASONS: readonly string[] = Object.freeze(Object.keys(APP_REFUSAL_CODES));
/** Section 2.8: what a show answers with on the app socket. */
export const APP_SHOW_REFUSALS = ['not-found', 'not-allowed', 'in-use', 'rate-limited', 'password-open', 'no-window'] as const;
/** Sections 2.6 and 2.9: the protocol's own reasons on the app socket. */
export const APP_PROTOCOL_REASONS = ['no-shared-protocol', 'identity-changed', 'development-off', 'not-paired', 'pairing-closed', 'busy', 'expired', 'refused', 'unavailable'] as const;
/** Every reason an error may carry: the union the encoder reads (kernel/apps/protocol.ts ERROR_REASONS). app-limit is in
 * APP_REFUSAL_REASONS. */
export const APP_ERROR_REASONS: readonly string[] = Object.freeze([...new Set([...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, ...APP_REFUSAL_REASONS])]);
/** no-shared-protocol's next: update-gnomon when every gnomon-app:vN the app offers is newer than the newest version Gnomon
 * speaks, else update-app (also when the app offers no gnomon-app entry). Pure: the caller passes both lists. */
export function appNoSharedProtocolNext(offered: readonly string[], spoken: readonly string[] = [APP_PROTOCOL]): 'update-gnomon' | 'update-app' {
  const version = (name: string): number | null => {
    const m = /^gnomon-app:v([0-9]+)$/.exec(name);
    return m ? Number(m[1]) : null;
  };
  const spokenMax = Math.max(-1, ...spoken.map((x) => version(x) ?? -1));
  const offeredVersions = offered.map(version).filter((v): v is number => v !== null);
  if (offeredVersions.length === 0) return 'update-app';
  return offeredVersions.every((v) => v > spokenMax) ? 'update-gnomon' : 'update-app';
}
/** The closed error codes of the protocol (section 2.9); each carries `reason` and `next`. */
export const APP_ERROR_CODES = ['BAD_REQUEST', 'UNSUPPORTED', 'AUTH', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'UNAVAILABLE'] as const;
export const APP_ERROR_NEXT = ['retry', 'pair', 'update-app', 'update-gnomon', 'none'] as const;
/** status.apps.available's why, when the link cannot be offered (section 1.3). `not-listening`: the socket could not open and is being tried again. */
export const APP_STATUS_WHYS = ['helper-too-old', 'no-root', 'no-certificate', 'platform', 'not-listening'] as const;
/** status.apps.lastPairing.why: how the last pairing ended. Optional in status: absent until one has ended. */
export const APP_LAST_PAIRING_WHYS = ['connected', 'expired', 'cancelled', 'declined', 'failed', 'tries'] as const;
/** request.app.view's answer: `view` is the snapshot the app gets; `projects` and `sessions` sit beside it, never inside. */
export const APP_VIEW_ANSWER_KEYS = ['view', 'projects', 'sessions'] as const;
/** Why a session the app would not get is held back (the person sees the reason). */
export const APP_HELD_WHYS = ['repo-hidden', 'loop', 'removed', 'over-limit'] as const;
/** Caps on the answer's lists. The sessions cap is the largest sessionsMax can be (warned range). */
export const APP_VIEW_LIMITS = Object.freeze({ projects: 256, sessions: 4096 });
export const APP_VIEW_PROJECT_KEYS = ['alias', 'repoKey', 'label', 'shown', 'names'] as const;
export const APP_VIEW_PROJECT_OPTIONAL = ['alias'] as const;
export const APP_VIEW_SESSION_KEYS = ['alias', 'project', 'hsid', 'title', 'branch', 'state', 'changedAt', 'sent', 'why'] as const;
export const APP_VIEW_SESSION_OPTIONAL = ['alias', 'title', 'branch', 'why'] as const;
/** The app-pair card's hashed detail: the kernel's facts. sameTeam is the kernel's own comparison, never the app's claim. */
export const APP_PAIR_DETAIL_KEYS = ['code', 'appIdentifier', 'teamId', 'sameTeam', 'profile', 'scopes', 'names', 'until'] as const;
/** A project alias: `p_` and 26 characters (the alphabet of APP_ALIAS_PATTERN). */
export const APP_PROJECT_ALIAS_PATTERN = /^p_[0-9a-hjkmnp-tv-z]{26}$/;
/** The `bye` and `pair.ended` closed values (sections 2.6, 2.9). */
export const APP_BYE_WHYS = ['stopping', 'restarting', 'revoked', 'expired', 'paused'] as const;
/** bye{why: paused}: the person turned connecting off (for all apps, or this one). The pairing stands; the app keeps its
 * key and id, says "Turned off in Gnomon", never asks to pair again, and retries at this slow pace (every 60 seconds). */
export const APP_PAUSED_RETRY_MS = 60_000 as const;
export const APP_PAIR_ENDED_WHYS = ['declined', 'cancelled', 'expired', 'failed'] as const;
/** Each `protocols` entry of hello has this form: name:vN (the channel refuses any other, channel.ts PROTOCOL_NAME). */
export const APP_PROTOCOL_NAME_PATTERN = /^[a-z][a-z0-9-]*:v[0-9]+$/;
/** The app's requests and Gnomon's notifications, by method name (the kernel's protocol.ts holds the same lists). */
export const APP_REQUEST_METHODS = ['hello', 'auth', 'pair', 'view', 'show'] as const;
export const APP_NOTIFICATION_METHODS = ['paired', 'pair.ended', 'view.changed', 'view.reset', 'bye', 'not-paired'] as const;
/** JSON-RPC's server-range code for an error; the closed error code rides in message and data.code. */
export const APP_RPC_ERROR_CODE = -32000 as const;
/** session.agent is open for readers: the kernel sends only these, and an app must accept any other value of at most APP_AGENT_MAX characters. */
export const APP_AGENT_KNOWN = ['claude', 'local'] as const;
export const APP_AGENT_MAX = 32 as const;
/** The windows a show opens (gui.show's window). */
export const APP_SHOW_WINDOWS = ['small', 'main'] as const;
/** The handshake's two modes (section 2.2). */
export const APP_PAIR_MODES = ['auth', 'pair'] as const;
export const APP_SERVER_PIN_PREFIX = 'cert:sha256:' as const;
export const APP_KERNEL_PIN_PREFIX = 'kernel:' as const;

/* ── the protocol's messages and patterns (section 2) ─────────────────────────────────────────────────────────── */

/** The domains that open each signed preimage and each key derivation (section 2.2, 2.3). */
export const APP_DOMAINS = Object.freeze({
  commit: 'gnomon:app-commit:v1',
  server: 'gnomon:app-server:v1',
  auth: 'gnomon:app-auth:v1',
  pair: 'gnomon:app-pair:v1',
  keys: 'gnomon:app-keys:v1',
});
/** HKDF info strings (section 2.3). */
export const APP_KEY_INFO = Object.freeze({
  appToGnomon: `${APP_DOMAINS.keys}\napp-to-gnomon`,
  gnomonToApp: `${APP_DOMAINS.keys}\ngnomon-to-app`,
  code: `${APP_DOMAINS.keys}\ncode`,
});

export const APP_MESSAGES = Object.freeze({
  // before step 4 (the handshake's result) every message is plain JSON, one line each
  hello: { from: 'app', encrypted: false, fields: ['protocols', 'mode', 'commit'] },
  result: { from: 'gnomon', encrypted: false, fields: ['protocol', 'serverEphemeral', 'serverKeyId', 'server', 'serverSig'] },
  authStep: { from: 'app', encrypted: false, fields: ['clientEphemeral', 'sig', 'appId'] },
  pairStep: { from: 'app', encrypted: false, fields: ['clientEphemeral', 'sig', 'publicKey'] },
  // from step 4 on, every message is an encrypted frame (section 2.3)
  authed: { from: 'gnomon', encrypted: true, fields: ['appId', 'scopes', 'names', 'limits', 'gnomonVersion'] },
  waiting: { from: 'gnomon', encrypted: true, fields: ['state'] },
  paired: { from: 'gnomon', encrypted: true, fields: ['appId'] },
  pairEnded: { from: 'gnomon', encrypted: true, fields: ['why'], whys: APP_PAIR_ENDED_WHYS },
  bye: { from: 'gnomon', encrypted: true, fields: ['why'], whys: APP_BYE_WHYS, pausedRetryMs: APP_PAUSED_RETRY_MS, pausedNote: 'Turned off in Gnomon; the pairing stands; the app keeps its key and id, never asks to pair again' },
  // only an encrypted not-paired counts: on it the app KEEPS its key and id until the person reconnects; it only stops retrying
  notPaired: { from: 'gnomon', encrypted: true, fields: [] as const, effect: 'keeps its key and id until the person reconnects; stops retrying' },
  view: { from: 'app', encrypted: true, fields: [] as const },
  viewSnapshot: { from: 'gnomon', encrypted: true, fields: ['rev', 'at', 'truncated', 'sessions'] },
  viewChanged: { from: 'gnomon', encrypted: true, fields: ['base', 'rev', 'truncated', 'set', 'gone'] },
  viewReset: { from: 'gnomon', encrypted: true, fields: [] as const },
  show: { from: 'app', encrypted: true, fields: ['alias'] },
  showed: { from: 'gnomon', encrypted: true, fields: ['shown'] },
  // errors are plain before step 4 (they prove nothing and change no stored state) and encrypted after it
  error: {
    from: 'gnomon',
    encrypted: 'from step 4 on; plain before',
    fields: ['code', 'reason', 'next'],
    optionalFields: { retryAfterMs: 'rate-limited', protocols: 'no-shared-protocol' },
  },
});

/** The app's view of one session (section 2.7). Titles, labels and branches are untrusted text. */
export const APP_SESSION_FIELDS = Object.freeze({
  required: ['alias', 'project', 'agent', 'state', 'changedAt'] as const,
  optional: ['title', 'branch'] as const,
  projectFields: ['alias', 'label'] as const,
  agents: ['claude', 'local'] as const,
  states: ['working', 'waiting', 'idle', 'ended'] as const,
  labelMax: 80,
});

/** The `view` snapshot's and change's closed keys. */
export const APP_VIEW_KEYS = Object.freeze({
  snapshot: ['rev', 'at', 'truncated', 'sessions'] as const,
  changed: ['base', 'rev', 'truncated', 'set', 'gone'] as const,
});

/** The limits an `auth` result carries (section 2.2 step 4). */
export const APP_AUTH_LIMIT_KEYS = Object.freeze(['batchMs', 'showPerMinute', 'maxSessions'] as const);

/**
 * The `server` field of the handshake's result (section 2.2), closed. The certificate form is the kernel's own
 * kernel.cert reply, recorded as kernel-custody.ts records it: `cert` is base64 of the signed bytes (the domain, then the
 * canonical JSON of the cert row), `sig` is base64 DER ECDSA P-256 with SHA-256 over those bytes, made by the cert key,
 * and `certKey` is base64 X9.63 (65 bytes, 0x04 first). The development form (no certificate) gives the kernel's Ed25519
 * public key PEM, the text serverKeyId hashes. The app checks serverSig with the key the cert row names (`pub`), or with
 * the development key.
 */
export const APP_SERVER_SHAPES = Object.freeze({
  certificate: { keys: ['cert', 'sig', 'certKey'] as const, cert: 'base64 of the signed bytes', sig: 'base64 DER ECDSA P-256 SHA-256', certKey: 'base64 X9.63 65 bytes' },
  development: { keys: ['publicKey'] as const, publicKey: 'the Ed25519 public key PEM, trailing newlines removed' },
  certRow: {
    domain: 'gnomon:kernel-cert:v1\n',
    schemaVersion: 'gnomon-kernel-cert:v1',
    keys: ['boot', 'callerCdhash', 'expiresAt', 'issuedAt', 'kernelKeyId', 'logId', 'pid', 'pidVersion', 'pub', 'schemaVersion', 'startedAt'] as const,
    canonical: 'canonical JSON, keys sorted, no whitespace',
  },
  serverKeyIdText: 'the Ed25519 public key PEM with trailing newlines removed, UTF-8 (the kernel ed25519KeyId text)',
  certPin: 'cert:sha256: and the hex SHA-256 of the 65 raw certKey bytes',
  kernelPin: 'kernel: and the serverKeyId, without a certificate',
});

/** The app's check of Gnomon (R5): the key id's prefix and the pin's prefix. */
export const APP_SERVER_KEY_ID_PREFIX = 'gkey:v1:' as const;

/** The fixed byte-layout vectors' inputs. Changing a layout changes these strings, so it moves APP_API_ID. */
const VECTOR_EPHEMERAL = 'BBBB';
const VECTOR_SERVER_EPHEMERAL = 'CCCC';
const VECTOR_APP_ID = 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ';
const VECTOR_HELLO_COMMIT = 'DDDD';

/* ── base64 (standard alphabet, padded) ───────────────────────────────────────────────────────────────────────── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 with padding. */
export function appBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : undefined;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : undefined;
    const n = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b1 === undefined ? '=' : B64[(n >> 6) & 63]!) + (b2 === undefined ? '=' : B64[n & 63]!);
  }
  return out;
}

/** Decodes standard padded base64, or undefined when the text is not well-formed. It does not require canonical bits. */
export function appUnbase64(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*(?:==|=)?$/.test(text)) return undefined;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (text[i + k] === '=' ? 0 : B64.indexOf(text[i + k]!)));
    const n = (v[0]! << 18) | (v[1]! << 12) | (v[2]! << 6) | v[3]!;
    const bytes = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    for (let k = 0; k < 3 && o < out.length; k++) out[o++] = bytes[k]!;
  }
  return out;
}

/**
 * R5: a base64 field is canonical when decoding and encoding it again gives the same text. Node accepts some
 * non-canonical forms that Swift refuses, so every field the protocol reads is checked this way.
 */
export function isCanonicalAppBase64(text: unknown): text is string {
  if (typeof text !== 'string') return false;
  const bytes = appUnbase64(text);
  return bytes !== undefined && appBase64(bytes) === text;
}

/* ── pure byte layouts (section 2.2 and 2.3) ──────────────────────────────────────────────────────────────────── */

export type AppMode = (typeof APP_PAIR_MODES)[number];

/** `commit`'s preimage: the domain, mode, clientEphemeral and subject, joined by "\n" with no final newline (section 2.2). */
export function appCommitPreimage(mode: AppMode, clientEphemeral: string, subject: string): string {
  return [APP_DOMAINS.commit, mode, clientEphemeral, subject].join('\n');
}
/** `commit`: base64 of SHA-256 of the preimage. */
export function appCommit(mode: AppMode, clientEphemeral: string, subject: string): string {
  return appBase64(sha256(appCommitPreimage(mode, clientEphemeral, subject)));
}

/** `pin` of a certificate: `cert:sha256:` and the hex of SHA-256 of the certificate key's 65 raw bytes (R5). */
export function appCertPin(certKeyRaw: Uint8Array): string {
  return `${APP_SERVER_PIN_PREFIX}${hex(sha256(certKeyRaw))}`;
}
/** `pin` without a certificate (a development home): `kernel:` and the server key id. */
export function appKernelPin(serverKeyId: string): string {
  return `${APP_KERNEL_PIN_PREFIX}${serverKeyId}`;
}
/**
 * `serverKeyId` (R5): `gkey:v1:` and the hex SHA-256 of the kernel's Ed25519 public key PEM with its trailing newlines
 * removed, UTF-8. The same text the kernel hashes in ed25519KeyId (log/signer.ts), so the two ids agree (tested there).
 */
export function appServerKeyId(publicKeyPem: string): string {
  return `${APP_SERVER_KEY_ID_PREFIX}${hex(sha256(utf8(publicKeyPem.replace(/\n+$/, ''))))}`;
}

/** `S`, the preimage Gnomon's `serverSig` signs (section 2.2): the fixed domain, then eight lines. */
export function appServerPreimage(p: { protocol: string; offered: readonly string[]; mode: AppMode; commit: string; serverEphemeral: string; serverKeyId: string; pin: string }): string {
  return [APP_DOMAINS.server, p.protocol, p.offered.join(','), p.mode, p.commit, p.serverEphemeral, p.serverKeyId, p.pin].join('\n');
}

/**
 * `A`, the preimage the app's `sig` signs: the auth or pair domain, the hex SHA-256 of `S`, the clientEphemeral and the
 * subject (the appId for auth, the base64 publicKey for pair).
 */
export function appClientPreimage(mode: AppMode, serverPreimage: string, clientEphemeral: string, subject: string): string {
  const domain = mode === 'pair' ? APP_DOMAINS.pair : APP_DOMAINS.auth;
  return [domain, hex(sha256(serverPreimage)), clientEphemeral, subject].join('\n');
}

/**
 * The pairing code (section 2.3): eight HKDF bytes read as a big-endian number, modulo 1,000,000, shown as six digits.
 * The HKDF output is the caller's; this only reads the bytes.
 */
export function appPairingCode(hkdfBytes: Uint8Array): string {
  if (hkdfBytes.length !== 8) throw new RangeError('the pairing code reads 8 HKDF bytes');
  let n = 0n;
  for (const b of hkdfBytes) n = (n << 8n) | BigInt(b);
  return (n % 1000000n).toString().padStart(6, '0');
}

/** The 12-byte nonce of frame `counter` (four zero bytes, then the counter as 8 big-endian bytes; never sent). */
export function appFrameNonce(counter: number): Uint8Array {
  if (!Number.isSafeInteger(counter) || counter < 0 || counter >= APP_FRAME.maxFrames) throw new RangeError('frame counter out of range');
  const out = new Uint8Array(APP_FRAME.nonceBytes);
  let n = BigInt(counter);
  for (let i = APP_FRAME.nonceBytes - 1; i >= 4; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/** One sealed frame on the wire: base64 of the ciphertext and its 16-byte tag, then a newline. */
export function appFrameLine(sealed: Uint8Array): string {
  if (sealed.length < APP_FRAME.tagBytes) throw new RangeError('a sealed frame holds at least its tag');
  return `${appBase64(sealed)}\n`;
}

/* ── row checks (section 1.3) ─────────────────────────────────────────────────────────────────────────────────── */

/** Payload keys of the app rows and the five asks (event.ts publishes both tables). */
export const APP_KIND_PAYLOADS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'grant.app': Object.freeze(['appId', 'grant', 'sig', 'by']),
  'app.revoked': Object.freeze(['appId', 'reason', 'by']),
  'app.connected': Object.freeze(['appId', 'cdhash', 'version']),
  'app.refused': Object.freeze(['appId', 'why']),
  'app.shown': Object.freeze(['appId', 'hsid']),
  'app.settings': Object.freeze(['scope', 'rev', 'values', 'by', 'caps']),
  'request.app.pair': Object.freeze(['op', 'names', 'show', 'until']),
  'request.app.revoke': Object.freeze(['appId']),
  'request.app.settings': Object.freeze(['scope', 'base', 'set', 'keepWider']),
  'request.app.window': Object.freeze(['op', 'hsid', 'showId', 'cardId']),
  'request.app.notice': Object.freeze(['seen']),
});
export const APP_KIND_PAYLOAD_OPTIONAL: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'app.connected': Object.freeze(['version']),
  'request.app.pair': Object.freeze(['names', 'show', 'until']),
  'app.settings': Object.freeze(['caps']),
  'request.app.settings': Object.freeze(['keepWider']),
  'request.app.window': Object.freeze(['showId', 'cardId']),
});

/** The grant's closed keys (section 1.3, plus R4's logId). */
/** The grant's `until`, exactly as the helper and the kernel read it (decision-batch.ts APP_UNTIL): UTC, at most milliseconds. */
export const APP_GRANT_UNTIL_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z$/;
export const APP_GRANT_KEYS = Object.freeze(['schemaVersion', 'appId', 'publicKey', 'binding', 'transport', 'scopes', 'names', 'until', 'cardId', 'createdAt', 'logId'] as const);
export const APP_BINDING_KEYS = Object.freeze(['kind', 'teamId', 'identifier', 'profile'] as const);
export const APP_SIG_KEYS = Object.freeze(['signer', 'sig'] as const);
export const APP_SCOPE_OBJECT_KEYS = Object.freeze({ all: [] as const, app: ['teamId', 'identifier'] as const, repo: ['repoKey'] as const });

/** A grant: the exact root-signed row. Checks shape and closed values; the signature is the caller's. */
export function checkAppGrant(c: Checker, p: string, g: unknown): void {
  if (!c.obj(p, g)) return;
  c.closed(p, g, APP_GRANT_KEYS);
  c.required(p, g, APP_GRANT_KEYS);
  if ('schemaVersion' in g) c.closedEnum(`${p}.schemaVersion`, g.schemaVersion, [APP_GRANT_SCHEMA]);
  if ('appId' in g) c.str(`${p}.appId`, g.appId, APP_ID_PATTERN, 'app:<ULID>');
  if ('publicKey' in g) checkAppPublicKey(c, `${p}.publicKey`, g.publicKey);
  if ('binding' in g) checkAppBinding(c, `${p}.binding`, g.binding);
  if ('transport' in g) {
    if (typeof g.transport === 'string' && (APP_RESERVED_TRANSPORTS as readonly string[]).includes(g.transport)) c.fail(`${p}.transport`, 'is reserved until built');
    else c.closedEnum(`${p}.transport`, g.transport, APP_TRANSPORTS);
  }
  if ('scopes' in g) {
    const ok = APP_GRANT_SCOPES.some((s) => JSON.stringify(s) === JSON.stringify(g.scopes));
    if (!ok) c.fail(`${p}.scopes`, 'is ["view"] or ["show","view"]');
  }
  if ('names' in g && c.arr(`${p}.names`, g.names)) {
    g.names.forEach((x, i) => c.closedEnum(`${p}.names[${i}]`, x, APP_NAMES));
    if (!isSortedNameSet(g.names)) c.fail(`${p}.names`, 'is a sorted set of branch, project and title');
  }
  if ('until' in g && g.until !== null) c.str(`${p}.until`, g.until, APP_GRANT_UNTIL_PATTERN, 'a UTC ISO time with at most milliseconds (ending Z), or null for never');
  if ('cardId' in g) c.str(`${p}.cardId`, g.cardId, ID_PATTERNS.card, 'card:<ULID>');
  if ('createdAt' in g) c.str(`${p}.createdAt`, g.createdAt, ISO_DATE_TIME, 'an ISO date-time');
  if ('logId' in g) c.str(`${p}.logId`, g.logId, ID_PATTERNS.log, 'log:<ULID> (the log the grant was made in)');
}

export function checkAppPublicKey(c: Checker, p: string, v: unknown): void {
  if (!c.str(p, v, APP_PUBLIC_KEY_PATTERN, 'a P-256 public key: 65 bytes, base64 (88 characters)')) return;
  const bytes = appUnbase64(v);
  if (!bytes || bytes.length !== APP_PUBLIC_KEY_BYTES || bytes[0] !== 0x04) c.fail(p, 'is an X9.63 uncompressed P-256 point (65 bytes, 0x04 first)');
  else if (!isCanonicalAppBase64(v)) c.fail(p, 'is canonical base64');
}

function checkAppBinding(c: Checker, p: string, b: unknown): void {
  if (!c.obj(p, b)) return;
  c.closed(p, b, APP_BINDING_KEYS);
  c.required(p, b, APP_BINDING_KEYS);
  if ('kind' in b) {
    if (typeof b.kind === 'string' && (APP_RESERVED_BINDING_KINDS as readonly string[]).includes(b.kind)) c.fail(`${p}.kind`, 'is reserved until built');
    else c.closedEnum(`${p}.kind`, b.kind, APP_BINDING_KINDS);
  }
  if ('teamId' in b) c.str(`${p}.teamId`, b.teamId, APP_TEAM_PATTERN, '10 characters of A-Z and 0-9');
  if ('identifier' in b) c.str(`${p}.identifier`, b.identifier, APP_IDENTIFIER_PATTERN, '1 to 128 of A-Z, a-z, 0-9, "." and "-"');
  if ('profile' in b) c.closedEnum(`${p}.profile`, b.profile, APP_PROFILES);
}

/** A settings scope: all, app {teamId, identifier} or repo {repoKey}. */
export function checkAppScope(c: Checker, p: string, s: unknown): void {
  if (!c.obj(p, s)) return;
  if (!('kind' in s)) {
    c.fail(`${p}.kind`, 'is required');
    return;
  }
  c.closedEnum(`${p}.kind`, s.kind, APP_SCOPE_KINDS);
  const kind = s.kind as AppScopeKind;
  if (!(APP_SCOPE_KINDS as readonly string[]).includes(kind)) return;
  const keys = ['kind', ...APP_SCOPE_OBJECT_KEYS[kind]];
  c.closed(p, s, keys);
  c.required(p, s, keys);
  if (kind === 'app') {
    if ('teamId' in s) c.str(`${p}.teamId`, s.teamId, APP_TEAM_PATTERN, '10 characters of A-Z and 0-9');
    if ('identifier' in s) c.str(`${p}.identifier`, s.identifier, APP_IDENTIFIER_PATTERN, '1 to 128 of A-Z, a-z, 0-9, "." and "-"');
  }
  if (kind === 'repo' && 'repoKey' in s) c.str(`${p}.repoKey`, s.repoKey, SHA256_TAGGED, 'sha256:<hex> (the repo key)');
}

/** A settings object (a scope's values): closed to the keys that scope may store; each value in its range. */
export function checkAppSettingValues(c: Checker, p: string, scope: AppScopeKind, values: unknown): void {
  if (!c.obj(p, values)) return;
  const allowed = appSettingKeysFor(scope);
  c.closed(p, values, allowed);
  for (const k of Object.keys(values)) {
    const row = appSettingRow(k);
    if (!row) continue;
    if (!appSettingAllowed(row, values[k])) c.fail(`${p}.${k}`, `is a value of ${k} in its normal or warned range`);
  }
}

/**
 * A request's `set` (request.app.settings only): each key the scope may store, with a value in its range or null. A null
 * puts the setting back to unset, so it falls back to global (the app.settings row never carries a null: an omitted key
 * is unset). An empty set is refused.
 */
function checkAppSetValues(c: Checker, p: string, scope: AppScopeKind, set: unknown): void {
  if (!c.obj(p, set)) return;
  if (Object.keys(set).length === 0) c.fail(p, 'is not empty (a request changes at least one setting)');
  c.closed(p, set, appSettingKeysFor(scope));
  for (const k of Object.keys(set)) {
    const row = appSettingRow(k);
    if (!row) continue;
    if (set[k] !== null && !appSettingAllowed(row, set[k])) c.fail(`${p}.${k}`, `is null (unset) or a value of ${k} in its normal or warned range`);
  }
}

/** The app's checks of one row or ask. Returns false for a kind that is not an app row. */
export function checkAppKindPayload(c: Checker, kind: string, v: Record<string, unknown>): boolean {
  switch (kind) {
    case 'grant.app':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      if ('grant' in v) checkAppGrant(c, 'grant', v.grant);
      if ('sig' in v && c.obj('sig', v.sig)) {
        c.closed('sig', v.sig, APP_SIG_KEYS);
        c.required('sig', v.sig, APP_SIG_KEYS);
        if ('signer' in v.sig) c.str('sig.signer', v.sig.signer, ROOT_KEY_ID_PATTERN, 'the root key id (gkey-p256:v1)');
        if ('sig' in v.sig && !isCanonicalAppBase64(v.sig.sig)) c.fail('sig.sig', 'is canonical base64');
      }
      if ('by' in v) c.str('by', v.by, ANY_PRINCIPAL_PATTERN, 'a principal id');
      return true;
    case 'app.revoked':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      if ('reason' in v) c.closedEnum('reason', v.reason, APP_REVOKE_REASONS);
      if ('by' in v) {
        if (v.reason === 'replaced' && v.by !== null) c.fail('by', 'is null when reason is replaced');
        else if (v.reason === 'not-delivered' && v.by !== null) c.fail('by', 'is null when reason is not-delivered');
        else if (v.reason === 'human') c.str('by', v.by, ANY_PRINCIPAL_PATTERN, 'a principal id');
        else if (v.by !== null) c.str('by', v.by, ANY_PRINCIPAL_PATTERN, 'a principal id, or null');
      }
      return true;
    case 'app.connected':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      if ('cdhash' in v) c.str('cdhash', v.cdhash, APP_CDHASH_PATTERN, 'a code directory hash (40 or 64 lowercase hex)');
      if ('version' in v && (typeof v.version !== 'string' || v.version.length === 0 || v.version.length > 64 || /[\u0000-\u001f\u007f]/.test(v.version))) {
        c.fail('version', 'is single-line text of 1 to 64 characters');
      }
      return true;
    case 'app.refused':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      if ('why' in v) c.closedEnum('why', v.why, APP_REFUSED_WHYS);
      return true;
    case 'app.shown':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      if ('hsid' in v) c.str('hsid', v.hsid, HSID_PATTERN, 'an hsid');
      return true;
    case 'app.settings':
      if ('scope' in v) checkAppScope(c, 'scope', v.scope);
      if ('rev' in v) c.int('rev', v.rev, 0);
      if ('values' in v && isScopeKind(v.scope)) checkAppSettingValues(c, 'values', v.scope.kind, v.values);
      if ('by' in v) c.str('by', v.by, ANY_PRINCIPAL_PATTERN, 'a principal id');
      // caps: the untrusted narrowing values still in force, carried forward by a trusted row; never the scope's own values
      if ('caps' in v) {
        if (!isNonEmptyObject(v.caps)) c.fail('caps', 'is absent when there are no caps (never null or empty)');
        else if (isScopeKind(v.scope)) checkAppSettingValues(c, 'caps', v.scope.kind, v.caps);
      }
      return true;
    case 'request.app.pair':
      if ('op' in v) c.closedEnum('op', v.op, APP_PAIR_OPS);
      if (v.op === 'close' && ('names' in v || 'show' in v || 'until' in v)) c.fail('op', 'close takes no names, show or until');
      if ('names' in v && c.arr('names', v.names)) {
        v.names.forEach((x, i) => c.closedEnum(`names[${i}]`, x, APP_NAMES));
        if (!isSortedNameSet(v.names)) c.fail('names', 'is a sorted set of branch, project and title');
      }
      if ('show' in v) c.bool('show', v.show);
      if ('until' in v && v.until !== null) c.str('until', v.until, ISO_DATE_TIME, 'an ISO date-time, or null for never');
      return true;
    case 'request.app.revoke':
      if ('appId' in v) c.str('appId', v.appId, APP_ID_PATTERN, 'app:<ULID>');
      return true;
    case 'request.app.notice':
      // the one value the person's check can name (APP_NOTICE_VALUES); the answer is {} and writes no row
      if ('seen' in v) c.closedEnum('seen', v.seen, APP_NOTICE_VALUES);
      return true;
    case 'request.app.settings':
      if ('scope' in v) checkAppScope(c, 'scope', v.scope);
      if ('base' in v) c.int('base', v.base, 0);
      if ('set' in v && isScopeKind(v.scope)) checkAppSetValues(c, 'set', v.scope.kind, v.set);
      // keepWider: only true; absent is the default; only at scope all (a narrowing at all clears the wider app and repo values unless this is set)
      if ('keepWider' in v) {
        if (v.keepWider !== true) c.fail('keepWider', 'is true (absent is the default)');
        else if (!(isScopeKind(v.scope) && v.scope.kind === 'all')) c.fail('keepWider', 'is only at scope all');
      }
      return true;
    case 'request.app.window':
      if ('op' in v) c.closedEnum('op', v.op, APP_WINDOW_OPS);
      if ('hsid' in v) c.str('hsid', v.hsid, HSID_PATTERN, 'an hsid');
      if (typeof v.op === 'string' && (APP_WINDOW_ANSWER_OPS as readonly string[]).includes(v.op) && !('showId' in v)) c.fail('showId', 'answers a show and names it');
      if (v.op === 'open-main' && 'showId' in v) c.fail('showId', 'is absent for open-main');
      if ('showId' in v) c.str('showId', v.showId, ULID_PATTERN, 'the showId of the gui.show notification (a ULID)');
      // open-main may name the card to focus on the main page (never its Allow); shown and in-use never do
      if ('cardId' in v) {
        if (v.op !== 'open-main') c.fail('cardId', 'is only for open-main');
        else c.str('cardId', v.cardId, ID_PATTERNS.card, 'card:<ULID>');
      }
      return true;
    default:
      return false;
  }
}

function isScopeKind(s: unknown): s is { kind: AppScopeKind } {
  return typeof s === 'object' && s !== null && (APP_SCOPE_KINDS as readonly string[]).includes((s as { kind?: string }).kind ?? '');
}

/* ── the protocol descriptor (APP_API_ID, pinned in schemas/app-api.ids.json) ─────────────────────────────────── */

/** Fixed inputs and the exact strings every layout produces for them. A changed layout changes these, so it moves APP_API_ID. */
const APP_VECTOR_PREIMAGE_HELLO = appCommitPreimage('auth', VECTOR_EPHEMERAL, VECTOR_APP_ID);
const APP_VECTOR_SERVER_PRE = appServerPreimage({
  protocol: APP_PROTOCOL,
  offered: [APP_PROTOCOL],
  mode: 'auth',
  commit: VECTOR_HELLO_COMMIT,
  serverEphemeral: VECTOR_SERVER_EPHEMERAL,
  serverKeyId: appServerKeyId('vector-key'),
  pin: appCertPin(new Uint8Array(APP_PUBLIC_KEY_BYTES).fill(7)),
});

export const APP_PROTOCOL_DESCRIPTOR = deepFreezeLocal({
  protocol: APP_PROTOCOL,
  transport: {
    socket: APP_SOCKET_NAME,
    socketMode: '0600',
    homeMode: '0700',
    framing: 'one JSON-RPC 2.0 object per line; every line carries "rpc": "gnomon-app:v1", the handshake, view, show and notifications alike (the encrypted ones in their plaintext)',
    methods: {
      requests: [...APP_REQUEST_METHODS],
      notifications: [...APP_NOTIFICATION_METHODS],
      error: { code: APP_RPC_ERROR_CODE, message: 'the closed error code (errors.codes)', data: { code: 'the closed error code', reason: 'the closed reason', next: 'the closed next (errors.next)' } },
    },
    frames: 'one encrypted frame per line after the handshake',
    lineLimits: APP_LINE_LIMITS,
    unsentHold: APP_LINE_LIMITS.unsentHold,
  },
  handshake: {
    steps: ['hello', 'result', 'auth-or-pair', 'check-b', 'result-encrypted'],
    protocolsEntry: { pattern: APP_PROTOCOL_NAME_PATTERN.source, example: APP_PROTOCOL },
    modes: [...APP_PAIR_MODES],
    commitDomain: APP_DOMAINS.commit,
    serverDomain: APP_DOMAINS.server,
    authDomain: APP_DOMAINS.auth,
    pairDomain: APP_DOMAINS.pair,
    keyInfo: APP_KEY_INFO,
    ecdh: 'P-256',
    ephemeralKeys: 'X9.63, standard base64 with padding; one new pair per side per connection',
    serverSignature: 'Ed25519 over S by the kernel key',
    clientSignature: 'ECDSA P-256 with SHA-256, DER, over A by the app key',
    hash: 'SHA-256',
    kdf: 'HKDF-SHA256',
    aead: 'AES-256-GCM',
    pinForms: [APP_SERVER_PIN_PREFIX, APP_KERNEL_PIN_PREFIX],
    server: APP_SERVER_SHAPES,
    serverKeyIdPrefix: APP_SERVER_KEY_ID_PREFIX,
    pairingCodeDigits: 6,
    pairingCodeBytes: 8,
    pairingCodeModulus: 1000000,
  },
  frame: { ...APP_FRAME, nonce: 'four zero bytes, then an 8-byte big-endian counter', noAad: true, nonceNeverSent: true },
  messages: APP_MESSAGES,
  patterns: {
    appId: APP_ID_PATTERN.source,
    alias: APP_ALIAS_PATTERN.source,
    protocolName: APP_PROTOCOL_NAME_PATTERN.source,
    projectAlias: APP_PROJECT_ALIAS_PATTERN.source,
    team: APP_TEAM_PATTERN.source,
    identifier: APP_IDENTIFIER_PATTERN.source,
    publicKey: APP_PUBLIC_KEY_PATTERN.source,
    cdhash: APP_CDHASH_PATTERN.source,
  },
  session: { agent: { known: [...APP_AGENT_KNOWN], maxLength: APP_AGENT_MAX, kernelSends: 'only the known values', readers: 'an app must accept any other value of at most 32 characters' }, fields: APP_SESSION_FIELDS, viewKeys: APP_VIEW_KEYS, authLimitKeys: APP_AUTH_LIMIT_KEYS },
  errors: { reasons: [...APP_ERROR_REASONS], noSharedProtocolNext: 'update-gnomon when every gnomon-app:vN the app offers is newer than the newest version Gnomon speaks, else update-app', encryption: { beforeStep4: 'plain: a line the app may show; it never changes stored state because of one', fromStep4: 'encrypted' }, optionalFields: APP_MESSAGES.error.optionalFields, codes: [...APP_ERROR_CODES], next: [...APP_ERROR_NEXT], byes: [...APP_BYE_WHYS], pairEnded: [...APP_PAIR_ENDED_WHYS], showRefusals: [...APP_SHOW_REFUSALS], protocolReasons: [...APP_PROTOCOL_REASONS] },
  vectors: {
    commit: { preimage: APP_VECTOR_PREIMAGE_HELLO, commit: appCommit('auth', VECTOR_EPHEMERAL, VECTOR_APP_ID) },
    server: { preimage: APP_VECTOR_SERVER_PRE },
    client: { preimage: appClientPreimage('auth', APP_VECTOR_SERVER_PRE, VECTOR_EPHEMERAL, VECTOR_APP_ID) },
    pairingCode: { hkdfBytes: [0, 0, 0, 0, 0, 0, 1, 2], code: appPairingCode(Uint8Array.from([0, 0, 0, 0, 0, 0, 1, 2])) },
    frameNonce: { counter: 5, nonce: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5] },
  },
});

/** The protocol's id: `sha256:` and the hex of SHA-256 over canonicalJson of the descriptor. */
export const APP_API_ID: string = `sha256:${hex(sha256(canonicalJson(APP_PROTOCOL_DESCRIPTOR)))}`;

/** gui.open's closed keys: the main page moves to the session and focuses the card; it approves nothing (validateGuiOpen). */
export const APP_GUI_OPEN_KEYS = ['hsid', 'cardId'] as const;
export function validateGuiOpen(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, APP_GUI_OPEN_KEYS);
  c.required('', value, ['hsid']);
  if ('hsid' in value) c.str('hsid', value.hsid, HSID_PATTERN, 'an hsid');
  if ('cardId' in value) c.str('cardId', value.cardId, ID_PATTERNS.card, 'card:<ULID>');
  return c.errors;
}
/** status.apps.busy's values: attempts, when the hello cap is refusing too many connection attempts. Absent otherwise. */
export const APP_BUSY_VALUES = ['attempts'] as const;
export function validateAppsBusy(value: unknown): string[] {
  const c = new Checker('strict');
  c.closedEnum('busy', value, APP_BUSY_VALUES);
  return c.errors;
}
/** status.apps.notice's values: revokes-damaged, when the pending-revoke store could not be read at a start, so a disconnect may have been forgotten. Absent otherwise, and while no app is paired. It clears when the person next disconnects an app, never by itself. */
export const APP_NOTICE_VALUES = ['revokes-damaged'] as const;
export function validateAppsNotice(value: unknown): string[] {
  const c = new Checker('strict');
  c.closedEnum('notice', value, APP_NOTICE_VALUES);
  return c.errors;
}
/** gui.show's closed keys (the page's values, see validateGuiShow). */
export const APP_GUI_SHOW_KEYS = ['showId', 'hsid', 'window', 'openedAt', 'keyboard', 'showWait', 'appWindowApprove', 'app'] as const;
export const APP_GUI_SHOW_APP_KEYS = ['appId', 'identifier'] as const;
/** What the client API descriptor publishes of #app-link (client-api.ts `apps`): the rows, asks, settings and reasons. */
export const APP_CLIENT_DESCRIPTOR = deepFreezeLocal({
  protocol: APP_PROTOCOL,
  feature: APP_HELLO_FEATURE,
  status: {
    field: 'status.apps',
    humanOnly: true,
    // available is true, or {available: false, why}
    available: { value: true, unavailable: { available: false, whys: [...APP_STATUS_WHYS] } },
    pairing: { nullWhenClosed: true, keys: ['until', 'triesLeft', 'cardId'], optional: ['cardId'] },
    apps: { keys: ['appId', 'binding', 'scopes', 'names', 'until', 'pairedAt', 'lastSeenAt', 'connected', 'lastRefused', 'revokePending'], optional: ['lastSeenAt', 'lastRefused', 'revokePending'] },
    settings: { keys: ['scope', 'rev', 'values', 'caps'], optional: ['caps'], every: 'every stored scope, with its rev; values are the trusted stored values (only keys that are set); caps are the untrusted narrowing values, absent when none', check: 'validateAppsSettings' },
    busy: { field: 'busy', optional: true, values: [...APP_BUSY_VALUES], meaning: 'too many connection attempts; new connections may be refused', check: 'validateAppsBusy' },
    notice: { field: 'notice', optional: true, values: [...APP_NOTICE_VALUES], meaning: 'the pending-revoke store was damaged: a disconnect may have been forgotten; it clears when the person says they checked the list (request.app.notice) or next disconnects an app', check: 'validateAppsNotice' },
    lastPairing: { optional: true, keys: ['at', 'why', 'appId'], optionalKeys: ['appId'], whys: [...APP_LAST_PAIRING_WHYS], check: 'validateAppLastPairing' },
  },
  card: { kind: 'app-pair', detailKeys: [...APP_PAIR_DETAIL_KEYS], detailCheck: 'validateAppPairDetail' },
  view: {
    request: 'request.app.view',
    routing: 'answered before any append, like request.local.probe and the folder picker (gui or device human only)',
    answerKeys: [...APP_VIEW_ANSWER_KEYS],
    snapshotKeys: [...APP_VIEW_KEYS.snapshot],
    projectKeys: [...APP_VIEW_PROJECT_KEYS],
    projectOptional: [...APP_VIEW_PROJECT_OPTIONAL],
    sessionKeys: [...APP_VIEW_SESSION_KEYS],
    sessionOptional: [...APP_VIEW_SESSION_OPTIONAL],
    heldWhys: [...APP_HELD_WHYS],
    limits: { ...APP_VIEW_LIMITS },
    writes: 'no row at all: a live read, like request.local.probe; the list is never written to the log',
    check: 'validateAppView',
  },
  rows: [...APP_ROW_KINDS],
  requests: [...APP_REQUEST_KINDS],
  payloadKeys: APP_KIND_PAYLOADS,
  optionalKeys: APP_KIND_PAYLOAD_OPTIONAL,
  grant: { schema: APP_GRANT_SCHEMA, keys: [...APP_GRANT_KEYS], bindingKeys: [...APP_BINDING_KEYS], bindingKinds: [...APP_BINDING_KINDS], reservedBindingKinds: [...APP_RESERVED_BINDING_KINDS], transports: [...APP_TRANSPORTS], reservedTransports: [...APP_RESERVED_TRANSPORTS], reservedGates: [...APP_RESERVED_GATES], profiles: [...APP_PROFILES], scopes: APP_GRANT_SCOPES.map((s) => [...s]), names: [...APP_NAMES] },
  revokeReasons: [...APP_REVOKE_REASONS],
  refusedWhys: [...APP_REFUSED_WHYS],
  pairOps: [...APP_PAIR_OPS],
  windowOps: [...APP_WINDOW_OPS],
  settings: {
    scopeKinds: [...APP_SCOPE_KINDS],
    rows: APP_SETTINGS.map((s) => ({ ...s, scopes: [...s.scopes] })),
    pairLife: { values: [...APP_PAIR_LIFE_VALUES], daysMax: APP_PAIR_DAYS_MAX },
    // the row's optional caps: the same shape and check as status.apps.settings (settings-table keys and domains, never empty or null)
    rowCaps: { key: 'caps', optional: true, check: 'checkAppSettingValues on the scope kind', meaning: 'untrusted narrowing values still in force, carried forward as caps by a trusted row; never the scope\'s own values' },
    // request.app.settings' keepWider: only true; absent is the default; refused at any scope but all. It names the exceptions the default clears.
    keepWider: { key: 'keepWider', value: true, scope: 'all', default: 'absent: a narrowing at scope all of a setting whose class is access also clears the app and repo values wider than the new shared value', effect: 'true keeps those exceptions', refusedAt: ['app', 'repo'], appliesTo: 'class access' },
    classes: { values: ['access', 'choice', 'global'], meaning: { ...APP_SETTING_CLASS_MEANING } },
    // request.app.settings has no answer shape in the contracts, so no list of cleared scopes is defined here
    answer: 'none: request.app.settings is an ask with no answer shape in the contracts; the cleared scopes are not published',
  },
  refusals: { codes: { ...APP_REFUSAL_CODES }, reasons: [...APP_REFUSAL_REASONS] },
  noticeAsk: {
    request: 'request.app.notice',
    seen: [...APP_NOTICE_VALUES],
    answer: {},
    writes: 'no row',
    refusedTo: 'an app, and a human page an app opened (the window gate)',
    clears: 'status.apps.notice is absent once the person says they checked the list (this ask) or the next time the person disconnects an app (a dropped connection does not clear it)',
  },
  openNotification: {
    method: 'gui.open',
    params: [...APP_GUI_OPEN_KEYS],
    optional: ['cardId'],
    check: 'validateGuiOpen',
    sentTo: "Gnomon's own main window only, after an open-main press",
    informs: 'the page moves to the session and focuses that card, never its approving key; it approves nothing',
  },
  notification: {
    method: 'gui.show',
    params: [...APP_GUI_SHOW_KEYS],
    app: [...APP_GUI_SHOW_APP_KEYS],
    check: 'validateGuiShow',
    sentTo: 'a small window right after it connects, and an already open window for a new show',
    informs: 'the page only: window, keyboard, showWait and appWindowApprove inform the page; the kernel enforces the mark (the opened-by-an-app launch). No cards ride this notification: the page gets cards from the feed as always.',
  },
});

/* ── the human's read and the other published shapes (checked, returning the errors) ─────────────────────────── */

function checkAppViewSnapshot(c: Checker, p: string, v: unknown): void {
  if (!c.obj(p, v)) return;
  c.closed(p, v, APP_VIEW_KEYS.snapshot);
  c.required(p, v, APP_VIEW_KEYS.snapshot);
  if ('rev' in v) c.int(`${p}.rev`, v.rev, 0);
  if ('at' in v) c.str(`${p}.at`, v.at, ISO_DATE_TIME, 'an ISO date-time');
  if ('truncated' in v) c.bool(`${p}.truncated`, v.truncated);
  if ('sessions' in v && c.arr(`${p}.sessions`, v.sessions)) {
    if (v.sessions.length > APP_VIEW_LIMITS.sessions) c.fail(`${p}.sessions`, `at most ${APP_VIEW_LIMITS.sessions}`);
    v.sessions.forEach((x, i) => checkAppSnapshotSession(c, `${p}.sessions[${i}]`, x));
  }
}

function checkAppSnapshotSession(c: Checker, p: string, x: unknown): void {
  if (!c.obj(p, x)) return;
  const keys = [...APP_SESSION_FIELDS.required, ...APP_SESSION_FIELDS.optional];
  c.closed(p, x, keys);
  c.required(p, x, [...APP_SESSION_FIELDS.required]);
  if ('alias' in x) c.str(`${p}.alias`, x.alias, APP_ALIAS_PATTERN, 's_ and 26 characters');
  if ('agent' in x) c.closedEnum(`${p}.agent`, x.agent, APP_SESSION_FIELDS.agents);
  if ('state' in x) c.closedEnum(`${p}.state`, x.state, APP_SESSION_FIELDS.states);
  if ('changedAt' in x) c.str(`${p}.changedAt`, x.changedAt, ISO_DATE_TIME, 'an ISO date-time');
  if ('title' in x && !isRoomText(x.title, 80)) c.fail(`${p}.title`, 'is single-line text of 1 to 80 characters');
  if ('branch' in x && !isRoomBranch(x.branch)) c.fail(`${p}.branch`, 'is a plain branch name');
  if ('project' in x && c.obj(`${p}.project`, x.project)) {
    c.closed(`${p}.project`, x.project, APP_SESSION_FIELDS.projectFields);
    c.required(`${p}.project`, x.project, ['alias']);
    if ('alias' in x.project) c.str(`${p}.project.alias`, x.project.alias, APP_PROJECT_ALIAS_PATTERN, 'p_ and 26 characters');
    if ('label' in x.project && !isRoomText(x.project.label, APP_SESSION_FIELDS.labelMax)) c.fail(`${p}.project.label`, 'is single-line text of 1 to 80 characters');
  }
}

/** request.app.view{appId}: the human's read. It is never an event kind and writes no row: like request.local.probe and the folder picker, the kernel answers it before any append (gui or device human only). */
export function validateAppViewRequest(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, ['appId']);
  c.required('', value, ['appId']);
  if ('appId' in value) c.str('appId', value.appId, APP_ID_PATTERN, 'app:<ULID>');
  return c.errors;
}

/** status.apps.settings: one entry per stored scope, { scope, rev, values, caps? }. values are the scope's trusted stored
 * values (only the keys that are set); caps are the untrusted narrowing values, absent when there are none. Both use the
 * settings table for keys and domains (no null: an unset key is absent). Returns the errors; [] = valid. */
export function validateAppsSettings(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.arr('', value)) return c.errors;
  value.forEach((x, i) => {
    const p = `[${i}]`;
    if (!c.obj(p, x)) return;
    c.closed(p, x, ['scope', 'rev', 'values', 'caps']);
    c.required(p, x, ['scope', 'rev', 'values']);
    if ('scope' in x) checkAppScope(c, `${p}.scope`, x.scope);
    if ('rev' in x) c.int(`${p}.rev`, x.rev, 0);
    const kind = isScopeKind(x.scope) ? x.scope.kind : null;
    if ('values' in x && kind) checkAppSettingValues(c, `${p}.values`, kind, x.values);
    if ('caps' in x) {
      if (!isNonEmptyObject(x.caps)) c.fail(`${p}.caps`, 'is absent when there are no caps (never null or empty)');
      else if (kind) checkAppSettingValues(c, `${p}.caps`, kind, x.caps);
    }
  });
  return c.errors;
}

function isNonEmptyObject(v: unknown): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length > 0;
}

/** gui.show{showId, hsid, window, openedAt, keyboard, showWait, appWindowApprove, app: {appId, identifier}}: the values
 * inform the page only; the kernel enforces the mark. Returns the errors; [] = valid. */
export function validateGuiShow(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, APP_GUI_SHOW_KEYS);
  c.required('', value, APP_GUI_SHOW_KEYS);
  if ('showId' in value) c.str('showId', value.showId, ULID_PATTERN, 'a ULID');
  if ('hsid' in value) c.str('hsid', value.hsid, HSID_PATTERN, 'an hsid');
  if ('window' in value) c.closedEnum('window', value.window, APP_SHOW_WINDOWS);
  if ('openedAt' in value) c.str('openedAt', value.openedAt, ISO_DATE_TIME, "the kernel's clock when the show was accepted (an ISO date-time)");
  if ('keyboard' in value) c.bool('keyboard', value.keyboard);
  if ('showWait' in value && !appSettingAllowed(appSettingRow('showWait')!, value.showWait)) c.fail('showWait', 'is a showWait value in its normal or warned range (ms)');
  if ('appWindowApprove' in value) c.bool('appWindowApprove', value.appWindowApprove);
  if ('app' in value && c.obj('app', value.app)) {
    c.closed('app', value.app, APP_GUI_SHOW_APP_KEYS);
    c.required('app', value.app, APP_GUI_SHOW_APP_KEYS);
    if ('appId' in value.app) c.str('app.appId', value.app.appId, APP_ID_PATTERN, 'app:<ULID>');
    if ('identifier' in value.app) c.str('app.identifier', value.app.identifier, APP_IDENTIFIER_PATTERN, 'the verified identifier from the grant');
  }
  return c.errors;
}

/** The `view` answer of request.app.view: { view, projects, sessions }, closed and checked. Returns the errors; [] = valid. */
export function validateAppView(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, APP_VIEW_ANSWER_KEYS);
  c.required('', value, APP_VIEW_ANSWER_KEYS);
  if ('view' in value) checkAppViewSnapshot(c, 'view', value.view);
  const repoKeys = new Set<string>();
  if ('projects' in value && c.arr('projects', value.projects)) {
    if (value.projects.length > APP_VIEW_LIMITS.projects) c.fail('projects', `at most ${APP_VIEW_LIMITS.projects}`);
    value.projects.forEach((x, i) => {
      const p = `projects[${i}]`;
      if (!c.obj(p, x)) return;
      c.closed(p, x, APP_VIEW_PROJECT_KEYS);
      c.required(p, x, APP_VIEW_PROJECT_KEYS.filter((k) => !(APP_VIEW_PROJECT_OPTIONAL as readonly string[]).includes(k)));
      if ('alias' in x) c.str(`${p}.alias`, x.alias, APP_PROJECT_ALIAS_PATTERN, 'p_ and 26 characters');
      if ('repoKey' in x) {
        c.str(`${p}.repoKey`, x.repoKey, SHA256_TAGGED, 'sha256:<hex> (the repo key)');
        if (typeof x.repoKey === 'string') repoKeys.add(x.repoKey);
      }
      if ('label' in x && !isRoomText(x.label, APP_SESSION_FIELDS.labelMax)) c.fail(`${p}.label`, 'is single-line text of 1 to 80 characters');
      if ('shown' in x) c.bool(`${p}.shown`, x.shown);
      if ('names' in x && c.arr(`${p}.names`, x.names)) {
        x.names.forEach((n, j) => c.closedEnum(`${p}.names[${j}]`, n, APP_NAMES));
        if (!isSortedNameSet(x.names)) c.fail(`${p}.names`, 'is a sorted set of branch, project and title');
      }
    });
  }
  if ('sessions' in value && c.arr('sessions', value.sessions)) {
    if (value.sessions.length > APP_VIEW_LIMITS.sessions) c.fail('sessions', `at most ${APP_VIEW_LIMITS.sessions}`);
    value.sessions.forEach((x, i) => {
      const p = `sessions[${i}]`;
      if (!c.obj(p, x)) return;
      c.closed(p, x, APP_VIEW_SESSION_KEYS);
      c.required(p, x, APP_VIEW_SESSION_KEYS.filter((k) => !(APP_VIEW_SESSION_OPTIONAL as readonly string[]).includes(k)));
      if ('alias' in x) c.str(`${p}.alias`, x.alias, APP_ALIAS_PATTERN, 's_ and 26 characters');
      if ('project' in x) {
        if (typeof x.project !== 'string' || !repoKeys.has(x.project)) c.fail(`${p}.project`, 'names a repoKey listed in projects');
      }
      if ('hsid' in x) c.str(`${p}.hsid`, x.hsid, HSID_PATTERN, 'an hsid');
      if ('title' in x && !isRoomText(x.title, 80)) c.fail(`${p}.title`, 'is single-line text of 1 to 80 characters');
      if ('branch' in x && !isRoomBranch(x.branch)) c.fail(`${p}.branch`, 'is a plain branch name');
      if ('state' in x) c.closedEnum(`${p}.state`, x.state, APP_SESSION_FIELDS.states);
      if ('changedAt' in x) c.str(`${p}.changedAt`, x.changedAt, ISO_DATE_TIME, 'an ISO date-time');
      if ('sent' in x) c.bool(`${p}.sent`, x.sent);
      // a session the app gets carries no why; a held one carries exactly one of the closed reasons
      if (x.sent === true && 'why' in x) c.fail(`${p}.why`, 'is absent when sent is true');
      if (x.sent === false) {
        if (!('why' in x)) c.fail(`${p}.why`, 'says why a session is held back');
        else c.closedEnum(`${p}.why`, x.why, APP_HELD_WHYS);
      }
    });
  }
  return c.errors;
}

/** status.apps.lastPairing (optional): { at, why, appId? }. Returns the errors; [] = valid. */
export function validateAppLastPairing(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, ['at', 'why', 'appId']);
  c.required('', value, ['at', 'why']);
  if ('at' in value) c.str('at', value.at, ISO_DATE_TIME, 'an ISO date-time');
  if ('why' in value) c.closedEnum('why', value.why, APP_LAST_PAIRING_WHYS);
  if ('appId' in value) c.str('appId', value.appId, APP_ID_PATTERN, 'app:<ULID>');
  return c.errors;
}

/** The app-pair card's hashed detail. Returns the errors; [] = valid. */
export function validateAppPairDetail(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.obj('', value)) return c.errors;
  c.closed('', value, APP_PAIR_DETAIL_KEYS);
  c.required('', value, APP_PAIR_DETAIL_KEYS);
  if ('code' in value) c.str('code', value.code, /^\d{6}$/, 'six digits');
  if ('appIdentifier' in value) c.str('appIdentifier', value.appIdentifier, APP_IDENTIFIER_PATTERN, '1 to 128 of A-Z, a-z, 0-9, "." and "-"');
  if ('teamId' in value) c.str('teamId', value.teamId, APP_TEAM_PATTERN, '10 characters of A-Z and 0-9');
  if ('sameTeam' in value) c.bool('sameTeam', value.sameTeam);
  if ('profile' in value) c.closedEnum('profile', value.profile, APP_PROFILES);
  if ('scopes' in value && !APP_GRANT_SCOPES.some((x) => JSON.stringify(x) === JSON.stringify(value.scopes))) c.fail('scopes', 'is ["view"] or ["show","view"]');
  if ('names' in value && c.arr('names', value.names)) {
    value.names.forEach((n, i) => c.closedEnum(`names[${i}]`, n, APP_NAMES));
    if (!isSortedNameSet(value.names)) c.fail('names', 'is a sorted set of branch, project and title');
  }
  if ('until' in value && value.until !== null) c.str('until', value.until, ISO_DATE_TIME, 'an ISO date-time, or null for never');
  return c.errors;
}

/** Deep-freezes a descriptor (the frozen clientApiId inputs). */
function deepFreezeLocal<T>(v: T): T {
  const seen = new Set<unknown>();
  const walk = (x: unknown): void => {
    if (!x || typeof x !== 'object' || seen.has(x)) return;
    seen.add(x);
    Object.freeze(x);
    for (const y of Object.values(x as Record<string, unknown>)) walk(y);
  };
  walk(v);
  return v;
}

