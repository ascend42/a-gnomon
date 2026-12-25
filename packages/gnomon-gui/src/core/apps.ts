/**
 * @symbol #gui-connected-apps
 *
 * #gui-connected-apps, what Settings › Connected apps knows (screens: connected-apps-screens-2026-12-25.md; design
 * app-key-design-2026-12-25.md §1.3, §2.6, §3). PURE: no DOM, no clock of its own. ui/apps-panel.ts paints it and owns
 * its presses.
 *
 *   - status.apps is read field by field; a value that is not what the contract says is left out, never guessed. No
 *     status.apps (an older kernel) is one sentence and no control.
 *   - A setting's value has ONE source: status.apps.settings, each scope's whole stored object (validateAppsSettings).
 *     An entry that is not the contract's shape is UNKNOWN: no choice shows as pressed, never a default in its place.
 *   - Ranges, defaults and what counts as warned or wider come from the contract's table (APP_SETTINGS), never a copy.
 *   - The page only narrows what it shows: the kernel checks every request again (base rev, grant, window).
 *   - The pairing card's facts come only from its contentHash-verified detail, and only when the one row its password
 *     signs says the same (pairFactsOf). The app's own claimed name is never read.
 */
import {
  APP_GRANT_SCHEMA,
  APP_NAMES,
  APP_PAIR_DAYS_MAX,
  APP_REFUSED_WHYS,
  APP_SETTINGS,
  appSettingAllowed,
  appSettingNoWider,
  appSettingRow,
  appSettingWarned,
  canonicalJson,
  validateAppPairDetail,
  validateAppsBusy,
  validateAppsNotice,
  validateAppsSettings,
  validateAppView,
  type AppSettingRow,
} from '@a-company/gnomon-contracts';
import { cardContentHash } from './card-hash.js';
import { sheetClock } from './clock.js';

export const APPS_SECTION = 'connected-apps' as const;
/** The thin space between thousands. */
const THIN = '\u2009';
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
const names = (v: unknown): string[] => (Array.isArray(v) ? APP_NAMES.filter((n) => v.includes(n)) : []);
export const fmtNum = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, THIN);

/* ── status.apps ──────────────────────────────────────────────────────────────────────────────────────────────── */

export interface AppEntry {
  appId: string;
  identifier: string;
  teamId: string;
  development: boolean;
  show: boolean;
  names: string[];
  until: string | null;
  lastSeenAt: string | null;
  connected: boolean;
  refused: { at: string | null; why: string } | null;
  revokePending: boolean;
}
export interface PairingOpen {
  until: string;
  triesLeft: number | null;
  cardId: string | null;
}
export interface LastPairing {
  at: string;
  why: string;
  appId: string | null;
}
export interface AppsStatusView {
  /** null = offered; else the closed reason (an unknown reason reads as 'unknown') */
  why: string | null;
  pairing: PairingOpen | null;
  apps: AppEntry[];
  /** scope key → what it stores */
  settings: ReadonlyMap<string, ScopeValues>;
  /** status.apps.busy: 'attempts' when the hello cap refuses too many connection attempts; null otherwise or when the value fails validateAppsBusy */
  busy: 'attempts' | null;
  /** status.apps.notice: 'revokes-damaged' when Gnomon could not read its list of unfinished disconnects; null otherwise or when the value fails validateAppsNotice */
  notice: 'revokes-damaged' | null;
  last: LastPairing | null;
}

export type AppScope = { kind: 'all' } | { kind: 'app'; teamId: string; identifier: string } | { kind: 'repo'; repoKey: string };
export const scopeKey = (s: AppScope): string => (s.kind === 'all' ? 'all' : s.kind === 'app' ? `app:${s.teamId}/${s.identifier}` : `repo:${s.repoKey}`);
export const appScope = (a: Pick<AppEntry, 'teamId' | 'identifier'>): AppScope => ({ kind: 'app', teamId: a.teamId, identifier: a.identifier });
export const isRepoKey = (v: unknown): v is string => typeof v === 'string' && /^sha256:[0-9a-f]{64}$/.test(v);

function scopeOf(v: unknown): AppScope | null {
  const s = obj(v);
  if (s?.kind === 'all') return { kind: 'all' };
  if (s?.kind === 'app' && str(s.teamId) && str(s.identifier)) return { kind: 'app', teamId: s.teamId as string, identifier: s.identifier as string };
  if (s?.kind === 'repo' && isRepoKey(s.repoKey)) return { kind: 'repo', repoKey: s.repoKey };
  return null;
}

/** status.apps, or null when this kernel has none (or there is no status at all). */
export function appsStatusOf(status: unknown): AppsStatusView | null {
  const a = obj(obj(status)?.apps);
  if (!a) return null;
  const av = obj(a.available);
  const why = a.available === true || av?.available === true ? null : (str(av?.why) ?? 'unknown');
  const p = obj(a.pairing);
  const until = iso(p?.until);
  const apps: AppEntry[] = [];
  for (const x of Array.isArray(a.apps) ? a.apps : []) {
    const e = obj(x);
    const b = obj(e?.binding);
    const appId = str(e?.appId);
    const identifier = str(b?.identifier);
    if (!e || !b || !appId || !identifier) continue;
    const r = obj(e.lastRefused);
    apps.push({
      appId,
      identifier,
      teamId: str(b.teamId) ?? '?',
      development: b.profile === 'development',
      show: Array.isArray(e.scopes) && e.scopes.includes('show'),
      names: names(e.names),
      until: iso(e.until),
      lastSeenAt: iso(e.lastSeenAt),
      connected: e.connected === true,
      refused: r && (APP_REFUSED_WHYS as readonly unknown[]).includes(r.why) ? { at: iso(r.at), why: r.why as string } : null,
      revokePending: e.revokePending === true,
    });
  }
  const l = obj(a.lastPairing);
  return {
    why,
    pairing: until ? { until, triesLeft: Number.isSafeInteger(p!.triesLeft) ? (p!.triesLeft as number) : null, cardId: str(p!.cardId) } : null,
    apps,
    settings: storedOf(a.settings),
    busy: a.busy !== undefined && validateAppsBusy(a.busy).length === 0 && a.busy === 'attempts' ? 'attempts' : null,
    notice: a.notice !== undefined && validateAppsNotice(a.notice).length === 0 && a.notice === 'revokes-damaged' ? 'revokes-damaged' : null,
    last: l && iso(l.at) && str(l.why) ? { at: l.at as string, why: l.why as string, appId: str(l.appId) } : null,
  };
}

/** Why Gnomon can't offer it, one sentence each (screen A). */
export const APPS_WHY: Readonly<Record<string, string>> = Object.freeze({
  'helper-too-old': 'Update Gnomon to connect apps. Its helper is too old for this.',
  'no-root': 'Finish setting up Gnomon’s approval key first, then connect apps here.',
  'no-certificate': 'Gnomon can’t prove to other apps that it is Gnomon right now. Quit and reopen it, then try again.',
  'not-listening': 'Gnomon can’t accept app connections right now. It keeps trying.',
  platform: 'Connecting apps works on a Mac only, for now.',
  unknown: 'Gnomon can’t connect apps right now. Quit and reopen it, then try again.',
});
export const APPS_COPY = Object.freeze({
  intro: 'Let another app on this Mac see which sessions are running. It can’t read messages, send text or approve anything.',
  older: 'Update Gnomon to connect apps.',
  offline: 'Not connected to Gnomon. Reconnect to see your apps.',
  window: 'Here you can turn things off and disconnect apps. To connect one or allow more, use the Gnomon app’s own window.',
  off: 'Connections are off, so no app can connect.',
  allLine: 'For every app, unless you set one app or project differently.',
  noCode: 'This card has no code to compare, so it can’t be accepted. Press Not now and try again.',
  noFacts: 'What this card would sign isn’t what it shows, so it can’t be accepted. Press Not now and try again.',
  noKey: 'Gnomon’s signature on this card didn’t check out, so it can’t be accepted. Press Not now and try again.',
  cannot: 'Gnomon can’t connect apps right now. Quit and reopen it, then try again.',
  unread: 'Gnomon hasn’t told this page the value in force.',
});

/* ── the settings' values ─────────────────────────────────────────────────────────────────────────────────────── */

/** What a scope stores; values null = the entry was not the contract's shape, so this page doesn't know them. */
export interface ScopeValues {
  scope: AppScope;
  rev: number;
  values: Record<string, unknown> | null;
}
/**
 * status.apps.settings, per scope. A scope's `caps` (values an untrusted row may only narrow to) are folded into what it
 * holds, as the kernel applies them (K/apps/settings.ts): the narrower of the cap and the scope's own value or its base.
 */
function storedOf(v: unknown): Map<string, ScopeValues> {
  const out = new Map<string, ScopeValues>();
  const read = (Array.isArray(v) ? v : []).flatMap((e) => {
    const scope = scopeOf(obj(e)?.scope);
    const rev = obj(e)?.rev;
    return scope && Number.isSafeInteger(rev) ? [{ scope, rev: rev as number, e: e as { values: Record<string, unknown>; caps?: Record<string, unknown> }, ok: validateAppsSettings([e]).length === 0 }] : [];
  });
  read.sort((a, b) => Number(b.scope.kind === 'all') - Number(a.scope.kind === 'all')); // the shared values are the others' base
  for (const { scope, rev, e, ok } of read) {
    const values = ok ? { ...e.values } : null;
    const shared = scope.kind === 'all' ? null : out.get('all')?.values;
    if (values)
      for (const [k, cap] of Object.entries(e.caps ?? {})) {
        const base = values[k] ?? shared?.[k] ?? appSettingRow(k)!.default;
        values[k] = k === 'names' ? names(base).filter((n) => names(cap).includes(n)) : appSettingNoWider(k, cap, base) ? cap : base;
      }
    out.set(scopeKey(scope), { scope, rev, values });
  }
  return out;
}

/** The value a setting takes when it can't be read: its narrowest (K/apps/settings.ts narrowestOf). */
export function narrowestOf(row: AppSettingRow): unknown {
  if (row.type === 'enum') return row.order[0];
  if (row.type === 'int') return row.narrower === 'low' ? (row.warnedMin ?? row.normalMin) : (row.warnedMax ?? row.normalMax);
  return row.type === 'names' ? [] : 1;
}

/** The settings the grant's `show` scope covers. */
export const SHOW_KEYS: readonly string[] = ['appShow', 'showWindow', 'showKeyboard', 'appWindowApprove', 'showRate'];

export interface Settings {
  st: AppsStatusView | null;
}
export const scopeStored = (s: Settings, scope: AppScope): ScopeValues => s.st?.settings.get(scopeKey(scope)) ?? { scope, rev: 0, values: {} };
/** The value for every app: stored, else the default. undefined = not known. */
export function sharedValue(s: Settings, key: string): unknown {
  const v = scopeStored(s, { kind: 'all' }).values;
  return v ? (v[key] ?? appSettingRow(key)!.default) : undefined;
}
/** What a scope itself stores for the key: undefined = not known, null = nothing (it follows the shared value). */
export function ownValue(s: Settings, scope: AppScope, key: string): unknown {
  const v = scopeStored(s, scope).values;
  return v ? (v[key] ?? null) : undefined;
}
/** The value in force at the scope, before a grant is applied. undefined = not known. */
export function scopeValue(s: Settings, scope: AppScope, key: string): unknown {
  const shared = sharedValue(s, key);
  if (scope.kind === 'all') return shared;
  const own = ownValue(s, scope, key);
  if (own === undefined || shared === undefined) return undefined;
  if (own === null) return shared;
  // a scope's own value replaces the shared one, wider or not (K/apps/settings.ts effective); `connect` alone is capped
  if (key === 'connect') return appSettingNoWider(key, own, shared) ? own : shared;
  return own;
}
/** What one app gets: the value at its scope, inside its grant. */
export function appValue(s: Settings, a: AppEntry, key: string): unknown {
  const v = scopeValue(s, appScope(a), key);
  if (v === undefined) return undefined;
  if (key === 'names') return names(v).filter((n) => a.names.includes(n));
  return SHOW_KEYS.includes(key) && !a.show ? narrowestOf(appSettingRow(key)!) : v;
}
/** Whether `v` at this scope is wider than the shared value allows (the shared settings are the ceiling here). */
export function aboveShared(s: Settings, scope: AppScope, key: string, v: unknown): boolean {
  if (scope.kind === 'all' || appSettingRow(key)?.class !== 'access' || v === null) return false;
  if (scope.kind === 'repo' && key === 'repoShown') return false; // "New projects" is a start value, not a ceiling
  const shared = sharedValue(s, key);
  return shared !== undefined && !appSettingNoWider(key, v, shared);
}
/** Whether a change gives more than the scope has now (only the Gnomon app's own window may ask for it, R1). */
export function widens(s: Settings, scope: AppScope, key: string, v: unknown): boolean {
  const own = scope.kind === 'all' ? null : ownValue(s, scope, key);
  const shared = sharedValue(s, key);
  const now = own === null ? shared : own;
  const to = v === null ? (scope.kind === 'all' ? appSettingRow(key)!.default : shared) : v;
  if (now === undefined || to === undefined) return !appSettingNoWider(key, to ?? null, narrowestOf(appSettingRow(key)!));
  return !appSettingNoWider(key, to, now);
}

/**
 * The apps and projects whose OWN value of a setting is wider than `to`: narrowing it for every app to `to` clears them
 * too, unless the request keeps them. A choice of its own (pace, the window) is never cleared.
 */
export function widerThan(s: Settings, key: string, to: unknown): AppScope[] {
  if (appSettingRow(key)?.class !== 'access') return [];
  return [...(s.st?.settings.values() ?? [])].filter((e) => e.scope.kind !== 'all' && e.values?.[key] !== undefined && !appSettingNoWider(key, e.values[key], to)).map((e) => e.scope);
}
/** The value to send for a scope's own setting: null (no value of its own) when it is what every app has anyway. */
export function ownOrShared(s: Settings, scope: AppScope, key: string, v: unknown, granted?: readonly string[]): unknown {
  const shared = sharedValue(s, key);
  if (scope.kind === 'all' || shared === undefined) return v;
  const base = key === 'names' && granted ? names(shared).filter((n) => granted.includes(n)) : shared;
  return canonicalJson(v ?? null) === canonicalJson(base) ? null : v;
}

/* ── the settings' words (screen section 5) ───────────────────────────────────────────────────────────────────── */

export interface SettingWords {
  /** its name under one app's limits, where no group title says what "it" is */
  appLabel?: string;
  label: string;
  /** a switch's choices, in reading order */
  options?: ReadonlyArray<readonly [value: string, label: string]>;
  unit?: string;
  /** the unit as VoiceOver says it */
  said?: string;
  /** the question a warned value asks, and a switch's two answers */
  ask?: string;
  yes?: string;
  no?: string;
  /** "◆ on · turn it off": a warned switch in force, and the way back */
  inForce?: string;
  back?: string;
}
const ON_OFF = [['on', 'On'], ['off', 'Off']] as const;
const OFF_ON = [['off', 'Off'], ['on', 'On']] as const;
const TURN_ON = { yes: 'Turn it on anyway', no: 'Keep it off', inForce: 'on', back: 'turn it off' };
const STOP = { yes: 'Stop recording', no: 'Keep recording', inForce: 'off', back: 'turn it on' };
export const SETTING_WORDS: Readonly<Record<string, SettingWords>> = Object.freeze({
  connect: { label: 'Apps may connect', options: ON_OFF },
  repoShown: { label: 'New projects', options: [['on', 'Shown'], ['off', 'Hidden']] },
  names: { label: 'Names' },
  loopSessions: { label: 'Loop sessions', options: OFF_ON },
  removedSessions: { label: 'Sessions you removed from the sidebar', options: OFF_ON },
  endedKeep: { label: 'Ended sessions stay for', unit: 'min', said: 'minutes', ask: 'An app keeps seeing sessions that ended days ago.' },
  sessionsMax: { label: 'Sessions sent at most', ask: 'A very long list can slow Gnomon and the app.' },
  pace: { label: 'Time between updates', unit: 'ms', said: 'milliseconds', ask: 'Faster updates use more power.' },
  appShow: { label: 'Apps may ask to show one', options: ON_OFF },
  showWindow: { label: 'It opens in', appLabel: 'Sessions open in', options: [['small', 'Small window'], ['main', 'Main window']], ask: 'Allow works in the main window. An app could bring it up just as you press something.', yes: 'Use it anyway', no: 'Keep the small window', inForce: 'main window', back: 'use the small window' },
  showKeyboard: { label: 'It may take the keyboard', appLabel: 'Showing one may take the keyboard', options: OFF_ON, ask: 'What you’re typing in another app could land in Gnomon when a session is shown.', ...TURN_ON },
  appWindowApprove: { label: 'Approve in that window', appLabel: 'Approve in the small window', options: OFF_ON, ask: 'An app could draw its own picture over Allow. This saves you no press: the first one there only wakes the window.', ...TURN_ON },
  showWait: { label: 'Presses count after', unit: 'ms', said: 'milliseconds', ask: 'A press meant for something else could count here.' },
  showRate: { label: 'Requests a minute, each app', appLabel: 'Requests a minute', ask: 'An app could keep bringing windows up while you work.' },
  pairLife: { label: 'New connections last', appLabel: 'If you connect it again, it lasts', unit: 'days', said: 'days' },
  pairWindow: { label: 'Time to connect', unit: 'min', said: 'minutes', ask: 'For all that time any program on this Mac can ask to connect. You’d still compare a code.' },
  pairTries: { label: 'Tries each time' },
  appsMax: { label: 'Apps at most', ask: 'Each app is one more program that sees your sessions.' },
  connsPerApp: { label: 'Connections for each app', ask: 'One faulty app could slow Gnomon down.' },
  signinTime: { label: 'Time to sign in', unit: 's', said: 'seconds', ask: 'A program that says nothing can hold a connection open that long.' },
  devBuilds: { label: 'Development builds', options: OFF_ON, ask: 'Other programs on this Mac can control a development build and see what it sees.', ...TURN_ON },
  keepRunning: { label: 'Keep Gnomon running while an app is connected', options: OFF_ON },
  recordShow: { label: 'Each time an app shows a session', options: ON_OFF, ask: 'There will be no record of what an app opened.', ...STOP },
  recordConnections: { label: 'The first connection each day', options: ON_OFF, ask: 'There will be no record of when apps connected.', ...STOP },
});

export type GroupId = 'sent' | 'showing' | 'connecting' | 'recorded';
export const GROUPS: ReadonlyArray<{ id: GroupId; title: string; keys: readonly string[] }> = Object.freeze([
  { id: 'sent', title: 'What is sent', keys: ['names', 'loopSessions', 'removedSessions', 'endedKeep', 'sessionsMax', 'pace'] },
  { id: 'showing', title: 'Showing a session', keys: ['appShow', 'showWindow', 'showKeyboard', 'appWindowApprove', 'showWait', 'showRate'] },
  { id: 'connecting', title: 'Connecting', keys: ['pairLife', 'pairWindow', 'pairTries', 'appsMax', 'connsPerApp', 'signinTime', 'devBuilds', 'keepRunning'] },
  { id: 'recorded', title: 'What is recorded', keys: ['recordShow', 'recordConnections'] },
]);
/** The two shared settings that always show. */
export const SHARED_KEYS: readonly string[] = ['connect', 'repoShown'];
/** "Limits for this app": every setting an app may hold, less the ones screen E already shows as switches. */
export const APP_LIMIT_KEYS: readonly string[] = Object.freeze(GROUPS.flatMap((g) => g.keys).filter((k) => appSettingRow(k)!.scopes.includes('app') && k !== 'names' && k !== 'appShow'));

const NAME_ORDER = ['project', 'title', 'branch'] as const;
export const NAME_WORD: Readonly<Record<string, string>> = Object.freeze({ project: 'project', title: 'session', branch: 'branch' });
export const NAME_LABEL: ReadonlyArray<readonly [string, string]> = [['project', 'Project'], ['title', 'Session'], ['branch', 'Branch']];
export const joinWords = (w: string[]): string => (w.length < 2 ? (w[0] ?? '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);
/** "project, session and branch names"; '' for none. */
export function namesWords(n: readonly string[]): string {
  const w = NAME_ORDER.filter((x) => n.includes(x)).map((x) => NAME_WORD[x]!);
  return w.length ? `${joinWords(w)} names` : '';
}
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A value as its row shows it ("60 min", "Small window"). */
export function valueWords(key: string, v: unknown): string {
  const w = SETTING_WORDS[key]!;
  if (typeof v === 'number') return `${fmtNum(v)}${w.unit ? ` ${w.unit === 'days' && v === 1 ? 'day' : w.unit}` : ''}`;
  if (Array.isArray(v)) return v.length === APP_NAMES.length ? 'all names' : namesWords(v as string[]) || 'no names';
  if (v === 'until-disconnected') return 'until you disconnect';
  return w.options?.find(([x]) => x === v)?.[1] ?? '?';
}
const domainOf = (row: AppSettingRow, all: boolean): [number, number] | null => (row.type === 'int' ? [all ? (row.warnedMin ?? row.normalMin) : row.normalMin, all ? (row.warnedMax ?? row.normalMax) : row.normalMax] : row.type === 'lifetime' ? [1, APP_PAIR_DAYS_MAX] : null);
/** The usual range ("0 to 1 440"), or everything the contract allows. */
export function rangeWords(key: string, all = false): string {
  const row = appSettingRow(key)!;
  const d = domainOf(row, all);
  return d ? `${fmtNum(d[0])} to ${fmtNum(d[1])}` : '';
}
/** A typed number, or null when it is not one the setting takes. Spaces between thousands are fine. */
export function typedValue(key: string, text: string): number | null {
  const t = text.replace(/[\s\u2009\u202f]/g, '');
  if (!/^\d{1,7}$/.test(t)) return null;
  const n = Number(t);
  return appSettingAllowed(appSettingRow(key)!, n) ? n : null;
}

export interface Ask {
  text: string;
  yes: string;
  no: string;
}
/** The question a warned value opens, or null when the value applies on the first press. */
export function askFor(key: string, v: unknown, now: unknown): Ask | null {
  const row = appSettingRow(key)!;
  if (v === null || !appSettingWarned(row, v)) return null;
  const w = SETTING_WORDS[key]!;
  if (row.type === 'int') return { text: w.ask ?? 'This is past the usual range.', yes: `Use ${valueWords(key, v)}`, no: now === undefined ? 'Keep it as it is' : `Keep ${valueWords(key, now)}` };
  return { text: w.ask ?? 'This is past the usual range.', yes: w.yes ?? 'Use it anyway', no: w.no ?? 'Keep it as it is' };
}
export const isWarned = (key: string, v: unknown): boolean => v !== undefined && appSettingWarned(appSettingRow(key)!, v);

/** A closed fold's own line: its main values, and how many are past the usual range. */
export function groupSummary(s: Settings, id: GroupId): { text: string; past: number } {
  const v = (k: string): unknown => sharedValue(s, k);
  const n = (k: string): string => (v(k) === undefined ? '?' : fmtNum(v(k) as number));
  const past = GROUPS.find((g) => g.id === id)!.keys.filter((k) => isWarned(k, v(k))).length;
  if (v('names') === undefined) return { text: APPS_COPY.unread, past: 0 };
  const text =
    id === 'sent'
      ? `${valueWords('names', v('names'))} · ended ones stay ${n('endedKeep')} min · up to ${n('sessionsMax')} sessions`
      : id === 'showing'
        ? v('appShow') === 'off'
          ? 'apps may not ask'
          : `${v('showWindow') === 'main' ? 'main window' : 'small window'} · ${n('showRate')} a minute`
        : id === 'connecting'
          ? `${n('pairWindow')} min to connect · ${v('pairTries') === 1 ? '1 try' : `${n('pairTries')} tries`} · up to ${v('appsMax') === 1 ? '1 app' : `${n('appsMax')} apps`}`
          : `${v('recordShow') === 'on' ? 'each show' : 'shows not recorded'} · ${v('recordConnections') === 'on' ? 'daily connections' : 'connections not recorded'}`;
  return { text, past };
}

/** request.app.settings for one key: the scope, the rev it changes from, and the value (null puts it back to unset). */
export function settingsRequest(s: Settings, scope: AppScope, key: string, value: unknown, keepWider = false): { kind: string; payload: Record<string, unknown> } {
  return { kind: 'request.app.settings', payload: { scope, base: scopeStored(s, scope).rev, set: { [key]: value }, ...(keepWider && scope.kind === 'all' ? { keepWider: true } : {}) } };
}

/* ── one app's row (screen D) ─────────────────────────────────────────────────────────────────────────────────── */

/** `Jan 24` of an instant, or `14:06` when it is today. */
export function dayWords(at: string, now: number): string {
  return sheetClock(at, now).replace(/ \d\d:\d\d$/, '');
}
export const splitId = (id: string): [string, string] => {
  const i = id.lastIndexOf('.');
  return i < 0 || i === id.length - 1 ? ['', id] : [id.slice(0, i + 1), id.slice(i + 1)];
};
export interface AppLine {
  mark: '●' | '○';
  state: 'connected' | 'idle' | 'expired' | 'unsaved';
  text: string;
  refused: string | null;
}
export function appLine(s: Settings, a: AppEntry, now: number): AppLine {
  if (a.revokePending) return { mark: '○', state: 'unsaved', text: ' It can’t connect now. Gnomon keeps trying to save this; if Gnomon restarts first, check this list again.', refused: null };
  if (a.until && Date.parse(a.until) <= now) return { mark: '○', state: 'expired', text: `ended ${dayWords(a.until, now)}, as you set`, refused: null };
  const paused = scopeValue(s, appScope(a), 'connect') === 'off' && sharedValue(s, 'connect') !== 'off';
  const what = a.connected ? 'connected now' : paused ? 'paused' : a.lastSeenAt ? `last seen ${sheetClock(a.lastSeenAt, now)}` : 'not seen yet';
  const at = a.refused?.at ? ` at ${sheetClock(a.refused.at, now)}` : '';
  const refused = !a.refused
    ? null
    : a.refused.why === 'development'
      ? `A development build of this app tried to connect${at}. Those are off, so Gnomon refused it.`
      : `Another program tried to use this app’s connection${at}. Gnomon refused it. If you didn’t expect that, disconnect this app and connect it again.`;
  return { mark: a.connected ? '●' : '○', state: a.connected ? 'connected' : 'idle', text: `${what} · team ${a.teamId}${a.development ? ' · development build' : ''}${a.until ? ` · until ${dayWords(a.until, now)}` : ''}`, refused };
}

/* ── the live list (screen E): request.app.view ───────────────────────────────────────────────────────────────── */

export interface ViewSession {
  key: string;
  state: string;
  mark: string;
  age: string;
  agent: string;
  /** what the app gets */
  title: string | null;
  branch: string | null;
  /** only for you: what is there and not sent */
  mineTitle: string | null;
  mineBranch: string | null;
  unnamed: boolean;
}
export interface ViewProject {
  repoKey: string;
  label: string;
  labelSent: boolean;
  names: string[];
  sessions: ViewSession[];
  /** why others of this project are not in the list */
  held: string | null;
}
export interface AppViewModel {
  sent: number;
  truncated: boolean;
  projects: ViewProject[];
  hidden: Array<{ repoKey: string; label: string }>;
  any: boolean;
}

const STATE_MARK: Readonly<Record<string, string>> = Object.freeze({ working: '●', waiting: '◆', idle: '○', ended: '–' });
export function ageWords(at: unknown, now: number): string {
  const ms = now - Date.parse(String(at));
  if (!Number.isFinite(ms)) return '';
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}
/** An unknown state or agent is a newer kernel's word, shown as it is; everything else must be the contract's shape. */
const OPEN_FIELD = /^(view\.sessions|sessions)\[\d+\]\.(state|agent): /;

/** The answer of request.app.view as the page shows it, or null when it is not the contract's shape. */
export function appViewOf(answer: unknown, now: number): AppViewModel | null {
  const bad = validateAppView(answer).filter((e) => !OPEN_FIELD.test(e));
  if (bad.length) return null;
  const a = answer as { view: { truncated: boolean; sessions: Array<Record<string, unknown>> }; projects: Array<{ repoKey: string; label: string; shown: boolean; names: string[] }>; sessions: Array<Record<string, unknown>> };
  const word = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 40) : '?');
  const mine = new Map(a.sessions.filter((x) => typeof x.alias === 'string').map((x) => [x.alias as string, x]));
  const by = new Map<string, ViewProject>();
  for (const p of a.projects) if (p.shown) by.set(p.repoKey, { repoKey: p.repoKey, label: p.label, labelSent: p.names.includes('project'), names: p.names, sessions: [], held: null });
  let sent = 0;
  for (const s of a.view.sessions) {
    const m = mine.get(s.alias as string);
    const p = m ? by.get(m.project as string) : undefined;
    // every session the app gets must be on the page: one the answer does not place makes the whole list untrue
    if (!m || !p) return null;
    sent++;
    const title = str(s.title);
    const branch = str(s.branch);
    const state = word(s.state);
    if (str((s.project as Record<string, unknown>).label)) p.labelSent = true;
    p.sessions.push({ key: s.alias as string, state, mark: STATE_MARK[state] ?? '', age: ageWords(s.changedAt, now), agent: word(s.agent), title, branch, mineTitle: title ? null : str(m.title), mineBranch: branch ? null : str(m.branch), unnamed: !title && !str(m.title) && p.names.includes('title') });
  }
  const HELD: Record<string, (n: number) => string> = { loop: (n) => `${n} loop session${n === 1 ? '' : 's'}`, removed: (n) => `${n} you removed from the sidebar`, 'over-limit': (n) => `${n} over the limit` };
  for (const p of by.values()) {
    const parts = Object.keys(HELD).flatMap((w) => {
      const n = a.sessions.filter((x) => x.project === p.repoKey && x.sent === false && x.why === w).length;
      return n ? [HELD[w]!(n)] : [];
    });
    if (parts.length) p.held = parts.join(', ');
  }
  return { sent, truncated: a.view.truncated, projects: [...by.values()].filter((p) => p.sessions.length || p.held), hidden: a.projects.filter((p) => !p.shown).map((p) => ({ repoKey: p.repoKey, label: p.label })), any: a.sessions.length > 0 };
}

/* ── the pairing card (screen C) ──────────────────────────────────────────────────────────────────────────────── */

export interface PairFacts {
  code: string;
  appIdentifier: string;
  teamId: string;
  sameTeam: boolean;
  profile: string;
  scopes: string[];
  names: string[];
  until: string | null;
}
export type PairRead = { ok: true; facts: PairFacts } | { ok: false; why: 'code' | 'facts' };

/**
 * The card's facts from its ONE detail node, verified against contentHash. The kernel puts what the password signs in the
 * same hashed detail (rootRows: exactly one grant row); that row must name this card and say what the card shows.
 */
export function pairFactsOf(card: Record<string, unknown>): PairRead {
  const kids = obj(card.block)?.children;
  const nodes = (Array.isArray(kids) ? kids : []).filter((k) => obj(k)?.type === 'root-rows' || obj(k)?.type === 'app-pair').map((k) => obj(obj(k)!.detail));
  const detail = nodes.length === 1 ? nodes[0] : null;
  if (!detail || typeof card.contentHash !== 'string' || cardContentHash(card, detail) !== card.contentHash) return { ok: false, why: 'code' };
  const { rootRows, rootDecisions, ...facts } = detail;
  const errors = validateAppPairDetail(facts);
  if (typeof facts.code !== 'string' || !/^\d{6}$/.test(facts.code)) return { ok: false, why: 'code' };
  if (errors.length) return { ok: false, why: 'facts' };
  const row = Array.isArray(rootRows) && rootRows.length === 1 ? obj(rootRows[0]) : null;
  const b = obj(row?.binding);
  const f = facts as unknown as PairFacts;
  const same = !!row && !!b && row.schemaVersion === APP_GRANT_SCHEMA && row.cardId === card.cardId && b.identifier === f.appIdentifier && b.teamId === f.teamId && b.profile === f.profile && canonicalJson(row.scopes ?? null) === canonicalJson(f.scopes) && canonicalJson(row.names ?? null) === canonicalJson(f.names) && row.until === f.until;
  return same && (rootDecisions === undefined || (Array.isArray(rootDecisions) && rootDecisions.includes('accept'))) ? { ok: true, facts: f } : { ok: false, why: 'facts' };
}
/** The card's facts as its rows, label and value. */
export function pairRows(f: PairFacts, now: number): Array<[label: string, value: string]> {
  const n = namesWords(f.names);
  return [
    ['signed by', `team ${f.teamId}${f.sameTeam ? ', the same team as Gnomon' : ''}`],
    ['can see', `which sessions are running and their state, ${n ? `with ${n}` : 'without names'}`],
    ...(f.scopes.includes('show') ? [['can ask', 'Gnomon to show a session'] as [string, string]] : []),
    ['can’t', 'read messages, send text or approve anything'],
    ['lasts', f.until ? `until ${sheetClock(f.until, now)}` : 'until you disconnect it'],
  ];
}
/** `1:42` */
export function clockWords(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ── how a pairing ended (screen B) ───────────────────────────────────────────────────────────────────────────── */

export interface Ending {
  lead: string;
  text: string;
  tone: 'plain' | 'warn' | 'fail';
  /** an identifier, set apart in the text */
  id?: string;
  after?: string;
  /** apps and projects, each set apart, after the text */
  names?: string[];
}
export function endingOf(why: string, o: { hadCard: boolean; minutes: string; tries: string; id: string | null; again: boolean }): Ending {
  switch (why) {
    case 'connected':
      return o.again || !o.id ? { lead: o.again ? 'Connected again.' : 'Connected.', text: o.again ? ' Its settings are as you left them.' : ' You can hide any of what it sees.', tone: 'plain' } : { lead: 'Connected.', text: ' This is what ', id: o.id, after: ' sees now. You can hide any of it.', tone: 'plain' };
    case 'expired':
      return o.hadCard ? { lead: 'The code ran out.', text: ' Nothing changed.', tone: 'plain' } : { lead: 'No app connected', text: ` in ${o.minutes}. Nothing changed.`, tone: 'plain' };
    case 'cancelled':
      return { lead: 'Cancelled.', text: ' Nothing changed.', tone: 'plain' };
    case 'declined':
      return { lead: 'Not connected.', text: ' The app was told no.', tone: 'plain' };
    case 'tries':
      return { lead: '', text: `Stopped after ${o.tries}. If that wasn’t you, another program may be trying to connect. Nothing was connected.`, tone: 'warn' };
    default:
      return { lead: 'Not connected.', text: ' The connection stopped partway. Nothing changed; you can try again.', tone: 'plain' };
  }
}
export const STILL_WAITING: Ending = Object.freeze({ lead: 'The other app stopped.', text: ' Still waiting; choose Connect to Gnomon there again.', tone: 'plain' });

/** Every key of the contract's table has its words here (a new one fails test/connected-apps.test.ts, never silently). */
export const settingKeysWithoutWords = (): string[] => APP_SETTINGS.map((r) => r.key).filter((k) => !SETTING_WORDS[k]);
