/**
 * @symbol #gui-connected-apps
 *
 * #gui-connected-apps, the DOM of Settings › Connected apps and of the pairing card (the facts and words are
 * core/apps.ts; the presses and their outcomes are ui/apps-press.ts). Screens A to E and G of
 * connected-apps-screens-2026-12-25.md, drawn as its mock draws them.
 *
 *   - Built with core/render.ts `h()`: text nodes only. Identifiers, project names, titles and branches are untrusted
 *     text, each in its own direction-isolated span (`.ca-t`).
 *   - Every key is `data-lm-act="app:…"` with a value, so ui/settings-sheet.ts routes the press and keeps its focus over
 *     a repaint. A choice that may not be taken is aria-disabled (it keeps its place in the Tab order, and says why).
 *   - The pairing card is drawn by ONE function for Settings and for the stack. Its code is in the text of the card and
 *     in one spoken name, never in a title attribute. Neither key is filled; Not now is first.
 *   - paintAppClocks changes one text node and one custom property per clock and nothing else.
 */
import { appSettingNoWider, appSettingRow } from '@a-company/gnomon-contracts';
import {
  aboveShared,
  appLine,
  appScope,
  appValue,
  APP_LIMIT_KEYS,
  APPS_COPY,
  APPS_WHY,
  askFor,
  capital,
  clockWords,
  fmtNum,
  GROUPS,
  groupSummary,
  isWarned,
  NAME_LABEL,
  namesWords,
  narrowestOf,
  ownValue,
  pairRows,
  rangeWords,
  scopeValue,
  SETTING_WORDS,
  SHARED_KEYS,
  sharedValue,
  SHOW_KEYS,
  splitId,
  widens,
  widerThan,
  type AppEntry,
  type AppScope,
  type AppViewModel,
  type Ending,
  type GroupId,
  type PairRead,
  type Settings,
} from '../core/apps.js';
import type { SettingRow, SettingsSection } from '../core/settings.js';
import { h, renderBlock, type MiniDoc, type MiniEl } from '../core/render.js';

/** A scope as a key's value carries it: `all`, an appId or a repo key. */
export type ScopeId = string;
export interface Draft {
  text: string;
  /** ✕ what is allowed */
  error?: string;
  /** refused because it changed elsewhere: only Enter sends it again, leaving the field does not */
  stale?: boolean;
}
export interface CardUi {
  /** the 500 ms after the card appears here have passed */
  ready: boolean;
  busy: 'accept' | 'close' | null;
  result: Ending | null;
}
/** What the pairing card shows, in Settings and in the stack. */
export interface PairCard extends CardUi {
  cardId: string;
  contentHash: string;
  requestedBy: string;
  block: unknown;
  read: PairRead;
  /** the kernel's signature over `accept` checked out */
  verified: boolean;
  /** ms left, or null when the page doesn't know the window's end */
  left: number | null;
  now: number;
}
export interface AppsUi {
  /** a refused "I checked": the short failure text under the notice line */
  noticeFail: Ending | null;
  open: string | null;
  limits: boolean;
  appLimits: boolean;
  group: GroupId | null;
  all: boolean;
  ask: { sid: ScopeId; key: string; value: unknown } | null;
  /** `<sid>|<key>` → the typed text (a number field keeps it over every repaint) */
  drafts: ReadonlyMap<string, Draft>;
  notes: ReadonlyMap<string, Ending>;
  busy: ReadonlySet<string>;
  /** a pairing request is on its way */
  pairing: 'open' | 'close' | null;
  ending: Ending | null;
  waitNote: Ending | null;
  /** the wait's two choices; null = made in another window */
  choices: { names: boolean; show: boolean } | null;
  gone: ReadonlyArray<{ appId: string; identifier: string }>;
  failed: ReadonlyMap<string, Ending>;
  revoking: ReadonlySet<string>;
  /** settings whose exceptions a narrowing for every app will keep */
  keep: ReadonlySet<string>;
  /** apps and projects as the page names them */
  apart(scopes: readonly AppScope[]): string[];
  view: { appId: string; state: 'loading' | 'ok' | 'fail'; model: AppViewModel | null } | null;
}
/** Everything the section is drawn from. */
export interface AppsView {
  settings: Settings;
  /** this page is connected to the kernel */
  linked: boolean;
  /** this page is the Gnomon app's own window: only there may a setting be widened or a pairing opened */
  own: boolean;
  now: number;
  ui: AppsUi;
  card: PairCard | null;
}
/** Screen G: the focused folder's two switches. */
export interface AppsRepoView {
  settings: Settings;
  own: boolean;
  repoKey: string;
  notes: ReadonlyMap<string, Ending>;
  busy: ReadonlySet<string>;
}

const OWN_LINE = 'ca-own-line';
const setId = (el: MiniEl, id: string): MiniEl => (el.setAttribute('id', id), el);
const txt = (doc: MiniDoc, s: string, cls = ''): MiniEl => h(doc, 'span', { class: `ca-t${cls ? ` ${cls}` : ''}` }, s);
const strong = (doc: MiniDoc, s: string): MiniEl => h(doc, 'strong', null, s);
const meta = (doc: MiniDoc, ...c: Array<MiniEl | string | null>): MiniEl => h(doc, 'span', { class: 'meta' }, ...c);

interface KeyOpts {
  value?: string;
  cls?: string;
  label?: string;
  expanded?: boolean;
  off?: boolean;
  busy?: boolean;
  by?: string;
}
/** A key; aria-disabled (never `disabled`) when its press does nothing, so it keeps its focus and says why. */
export function appKey(doc: MiniDoc, act: string, text: string, o: KeyOpts = {}): MiniEl {
  return h(doc, 'button', { class: `key ${o.cls ?? 'quiet'}`.trim(), type: 'button', 'data-lm-act': `app:${act}`, ...(o.value !== undefined ? { 'data-lm-value': o.value } : {}), ...(o.label ? { 'aria-label': o.label } : {}), ...(o.expanded !== undefined ? { 'aria-expanded': String(o.expanded) } : {}), ...(o.off || o.busy ? { 'aria-disabled': 'true' } : {}), ...(o.busy ? { 'aria-busy': 'true' } : {}), ...(o.by ? { 'aria-describedby': o.by } : {}) }, text);
}

/**
 * status.apps.busy 'attempts': one amber line under Connect (◆ and words), gone when the field is absent. It has no live
 * region of its own: the page says it once, when it appears (AppsPress), so a repaint never says it again.
 */
export const BUSY_COPY = 'Too many connection attempts right now. An app may not be able to connect until they stop.';
export function busyLine(doc: MiniDoc, busy: 'attempts' | null): MiniEl | null {
  return busy === 'attempts' ? h(doc, 'p', { class: 'ca-warn' }, '◆ ', BUSY_COPY) : null;
}
/** status.apps.notice 'revokes-damaged': the first line of Connected apps, amber (◆ and words). Said once, as the busy line is. */
export const NOTICE_COPY = 'Gnomon couldn’t read its list of unfinished disconnects, so an app you disconnected may still be connected. Check the apps below and disconnect any you don’t want.';
/** said once, when the person has checked the list and the kernel took it */
export const NOTICE_SEEN_COPY = 'Checked. The notice is cleared.';
/** The "I checked" key under the notice: the person says the list is right (no password). A refusal stays under the line. */
export function noticeLine(doc: MiniDoc, notice: 'revokes-damaged' | null, fail: Ending | null = null): MiniEl | null {
  if (notice !== 'revokes-damaged') return null;
  return h(doc, 'div', { class: 'ca-notice' },
    h(doc, 'p', { class: 'ca-warn' }, '◆ ', NOTICE_COPY),
    h(doc, 'div', { class: 'sf-keys' }, appKey(doc, 'notice-seen', 'I checked', { cls: 'quiet' })),
    fail ? endingEl(doc, fail) : null);
}

export function endingEl(doc: MiniDoc, e: Ending): MiniEl {
  if (e.tone === 'warn') return h(doc, 'p', { class: 'ca-warn', role: 'alert' }, '◆ ', e.text);
  return h(doc, 'p', { class: `sf-result${e.tone === 'fail' ? ' fail' : ''}` }, strong(doc, e.lead), e.text, e.id ? txt(doc, e.id) : null, ...(e.names ? [...listOf(doc, e.names), '.'] : []), e.after ?? null);
}
/** "a, b and c", each name in its own direction. */
function listOf(doc: MiniDoc, names: readonly string[]): Array<MiniEl | string> {
  return names.flatMap((n, i) => [i === 0 ? '' : i === names.length - 1 ? ' and ' : ', ', txt(doc, n)]).filter((x) => x !== '');
}
/**
 * A setting for every app that some app or project has more of: what narrowing it will reset, said before the press, and
 * the way to keep them. The press itself needs no extra step. Null when nothing is set apart.
 */
function apartEl(doc: MiniDoc, c: SettingCtx, key: string): MiniEl | null {
  const row = appSettingRow(key)!;
  const now = sharedValue(c.s, key);
  if (c.scope.kind !== 'all' || now === undefined || c.ui.notes.has(`all|${key}`)) return null;
  const low = narrowestOf(row);
  const scopes = widerThan(c.s, key, low);
  if (!scopes.length) return null;
  const off = row.type === 'enum' ? (SETTING_WORDS[key]!.options!.find(([v]) => v === low)?.[1] ?? '') : '';
  const names = listOf(doc, c.ui.apart(scopes));
  const one = scopes.length === 1;
  if (appSettingNoWider(key, now, low)) return h(doc, 'span', { class: 'meta ca-wide' }, 'except ', ...names);
  const keep = c.ui.keep.has(key);
  const lead = row.type === 'enum' ? off : row.type === 'names' ? 'Fewer names' : row.type === 'int' ? 'A lower number' : 'A shorter time';
  const more = row.type === 'int' || row.type === 'lifetime';
  const link = (words: string): MiniEl => appKey(doc, 'keep', words, { value: key, cls: 'quiet in-text' });
  if (keep) return h(doc, 'span', { class: 'meta ca-wide' }, lead, ' here leaves ', ...names, one ? ' as it is · ' : ' as they are · ', link('apply it there too'));
  const only = !more ? [] : [one ? ', if it has more' : ', if they have more'];
  return h(doc, 'span', { class: 'meta ca-wide' }, lead, ' here applies to ', ...names, ' too', ...only, ' · ', link(one ? 'leave it as it is' : 'leave them as they are'));
}
/** An app's full verified identifier, its last part bold; it wraps and is never cut. */
export function idEl(doc: MiniDoc, tag: string, id: string, attrs: Record<string, string> = {}): MiniEl {
  const [head, last] = splitId(id);
  return h(doc, tag, { ...attrs, class: `ca-id ca-t${attrs.class ? ` ${attrs.class}` : ''}` }, head, strong(doc, last));
}

/* ── one setting ──────────────────────────────────────────────────────────────────────────────────────────────── */

interface Choice {
  value: string;
  label: string;
  on: boolean;
  off: boolean;
}
/** A radio group with one Tab stop: the pressed choice, else the first (arrows move focus, Space or Enter presses). */
function segEl(doc: MiniDoc, act: string, label: string, choices: readonly Choice[], o: { by?: string; asking?: string | null; busy?: boolean } = {}): MiniEl {
  const at = Math.max(0, choices.findIndex((c) => c.on));
  const seg = h(doc, 'span', { class: 'seg', role: 'radiogroup', 'aria-label': label, 'data-ca-radios': '' });
  choices.forEach((c, i) =>
    seg.appendChild(h(doc, 'button', { class: `key quiet seg-key${c.on ? ' current' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(c.on), tabindex: i === at ? '0' : '-1', 'data-lm-act': `app:${act}`, 'data-lm-value': c.value, ...(c.off ? { 'aria-disabled': 'true', ...(o.by ? { 'aria-describedby': o.by } : {}) } : {}), ...(o.busy ? { 'aria-busy': 'true' } : {}), ...(o.asking === c.value ? { 'aria-expanded': 'true' } : {}) }, c.label)),
  );
  return seg;
}
const sv = (sid: string, key: string, v: string): string => `${sid}|${key}|${v}`;
/** An element id for a scope and a key: letters, digits and dashes only. */
const eid = (sid: string, key: string): string => `ca-${sid.replace(/[^A-Za-z0-9]/g, '-')}-${key}`;
/** The line under an app's setting saying the app was connected without it (openEl's `again`). */
const grantId = (appId: string, key: 'names' | 'appShow'): string => `${eid(appId, key)}-grant`;

interface SettingCtx {
  s: Settings;
  own: boolean;
  scope: AppScope;
  sid: ScopeId;
  app?: AppEntry;
  ui: Pick<AppsUi, 'ask' | 'drafts' | 'notes' | 'busy' | 'keep' | 'apart'>;
}

/** The question a warned value asks, under its own row: the value in force stays pressed until the answer. */
function askEl(doc: MiniDoc, c: SettingCtx, key: string): MiniEl | null {
  const a = c.ui.ask;
  if (!a || a.sid !== c.sid || a.key !== key) return null;
  const q = askFor(key, a.value, scopeValue(c.s, c.scope, key));
  if (!q) return null;
  const id = `${eid(c.sid, key)}-ask`;
  return h(doc, 'div', { class: 'ca-ask', role: 'group', 'aria-labelledby': id }, setId(h(doc, 'p', null, h(doc, 'span', { class: 'mk' }, '◆'), ` ${q.text}`), id), h(doc, 'div', { class: 'sf-keys' }, appKey(doc, 'ask-yes', q.yes, { cls: '' }), appKey(doc, 'ask-no', q.no)));
}

/** One setting's row: its name, its control, then its error, outcome, warning, or range. */
export function settingEl(doc: MiniDoc, c: SettingCtx, key: string, o: { note?: string; label?: string } = {}): MiniEl {
  const row = appSettingRow(key)!;
  const w = SETTING_WORDS[key]!;
  const label = o.label ?? w.label;
  const at = `${c.sid}|${key}`;
  const now = c.app ? appValue(c.s, c.app, key) : scopeValue(c.s, c.scope, key);
  const own = c.scope.kind === 'all' ? null : ownValue(c.s, c.scope, key);
  const shared = sharedValue(c.s, key);
  const draft = c.ui.drafts.get(at);
  const note = c.ui.notes.get(at);
  const busy = c.ui.busy.has(at);
  const nid = `${eid(c.sid, key)}-note`;
  const noGrant = !!c.app && !c.app.show && SHOW_KEYS.includes(key);
  /** may this value be chosen here? the wider ones need the app's own window; an app's stay under the shared value */
  const shut = (v: unknown): boolean => noGrant || aboveShared(c.s, c.scope, key, v) || (!c.own && widens(c.s, c.scope, key, v));
  const byWindow = (v: unknown): boolean => !c.own && widens(c.s, c.scope, key, v);
  let control: MiniEl;
  let capped = false;
  if (row.type === 'names') {
    const cur = Array.isArray(now) ? (now as string[]) : [];
    control = h(doc, 'span', { class: 'seg', role: 'group', 'aria-label': label });
    for (const [n, word] of NAME_LABEL) {
      const on = cur.includes(n);
      const next = [...cur.filter((x) => x !== n), ...(on ? [] : [n])].sort();
      const over = aboveShared(c.s, c.scope, key, next) || (!!c.app && !c.app.names.includes(n));
      if (over && !on && (!c.app || c.app.names.includes(n))) capped = true;
      const off = !on && (over || byWindow(next) || now === undefined);
      control.appendChild(h(doc, 'button', { class: `key quiet seg-key${on ? ' current' : ''}`, type: 'button', 'aria-pressed': String(on), 'data-lm-act': 'app:name', 'data-lm-value': sv(c.sid, key, n), ...(off ? { 'aria-disabled': 'true', 'aria-describedby': c.app && !c.app.names.includes(n) ? grantId(c.app.appId, 'names') : over ? nid : OWN_LINE } : {}), ...(busy ? { 'aria-busy': 'true' } : {}) }, word));
    }
  } else if (row.type === 'enum') {
    const asking = c.ui.ask?.sid === c.sid && c.ui.ask.key === key ? sv(c.sid, key, String(c.ui.ask.value)) : null;
    const choices = w.options!.map(([v, l]) => ({ value: sv(c.sid, key, v), label: l, on: now === v, off: now !== v && shut(v) }));
    capped = !noGrant && w.options!.some(([v]) => now !== v && aboveShared(c.s, c.scope, key, v));
    control = segEl(doc, 'set', label, choices, { by: noGrant ? grantId(c.app!.appId, 'appShow') : w.options!.some(([v]) => now !== v && byWindow(v)) && !capped ? OWN_LINE : nid, asking, busy });
  } else {
    const text = draft?.text ?? (typeof now === 'number' ? fmtNum(now) : '');
    const unit = w.unit ? ` ${w.unit}` : '';
    const field = (): MiniEl => {
      const f = h(doc, 'input', { class: 'field', type: 'text', name: eid(c.sid, key), value: text, maxlength: '9', 'data-app-field': at, 'aria-label': `${label}${w.said ? `, ${w.said}` : ''}`, 'aria-describedby': nid, ...(draft?.error ? { 'aria-invalid': 'true' } : {}), ...(noGrant ? { 'aria-disabled': 'true' } : {}), ...(busy ? { 'aria-busy': 'true' } : {}) });
      f.setAttribute('autocomplete', 'off');
      if (noGrant) f.setAttribute('readonly', '');
      return f;
    };
    if (row.type === 'lifetime') {
      const days = draft !== undefined || typeof now === 'number';
      const open = 'until-disconnected';
      control = h(doc, 'span', { class: 'ca-life' }, segEl(doc, 'set', label, [{ value: sv(c.sid, key, open), label: 'Until you disconnect', on: !days && now === open, off: days && shut(open) }, { value: sv(c.sid, key, 'days'), label: 'Days', on: days, off: false }], { by: byWindow(open) ? OWN_LINE : nid, busy }), days ? field() : null);
    } else control = h(doc, 'span', null, field(), unit ? h(doc, 'span', { class: 'ca-unit' }, unit) : null);
  }
  // one note, the most pressing first
  const warned = isWarned(key, now) && !noGrant;
  let line: MiniEl | null;
  if (draft?.error) line = h(doc, 'span', { class: 'sf-err', role: 'alert' }, `✕ ${draft.error}`);
  else if (note) line = h(doc, 'span', { class: `sf-result${note.tone === 'fail' ? ' fail' : ''}` }, strong(doc, note.lead), note.text, ...(note.names ? [...listOf(doc, note.names), '.'] : []));
  else if (now === undefined) line = meta(doc, APPS_COPY.unread);
  else if (warned) {
    const back = own !== null && c.scope.kind !== 'all' ? 'use the shared one' : row.type === 'int' ? `back to ${fmtNum(row.default)}` : (w.back ?? 'put it back');
    const to = c.scope.kind === 'all' || own === null ? row.default : shared;
    const can = c.scope.kind === 'all' || own !== null;
    line = h(doc, 'span', { class: 'meta ca-past' }, `◆ ${row.type === 'int' ? `past the usual ${rangeWords(key)}` : (w.inForce ?? 'past the usual')}`, can ? ' · ' : ' · shared', can ? appKey(doc, 'clear', back, { value: at, cls: 'quiet in-text', off: !c.own && widens(c.s, c.scope, key, to) }) : null);
  } else if (c.scope.kind === 'app' && !noGrant && ((key !== 'names' && key !== 'appShow' && key !== 'connect') || (own !== null && aboveShared(c.s, c.scope, key, own)))) {
    line = own === null ? meta(doc, `shared${row.type === 'enum' ? '' : row.type === 'lifetime' ? ' · can only be shorter' : ` · ${rangeWords(key)}`}`) : meta(doc, 'only this app · ', appKey(doc, 'clear', 'use the shared one', { value: at, cls: 'quiet in-text', off: byWindow(shared) }));
  } else line = o.note ? meta(doc, o.note) : row.type === 'int' || (row.type === 'lifetime' && typeof now === 'number') ? meta(doc, rangeWords(key)) : null;
  if (capped && !draft?.error && !note && own === null && c.scope.kind === 'app') line = meta(doc, 'Off for every app, so it’s off here too.');
  if (line) setId(line, nid);
  return h(doc, 'div', { class: 'ca-set', 'data-ca-set': at }, h(doc, 'span', null, label), control, line, apartEl(doc, c, key), askEl(doc, c, key));
}

/* ── C. the card ──────────────────────────────────────────────────────────────────────────────────────────────── */

const say3 = (s: string): string => s.split('').join(' ');
/** The card's two keys, and the line under them; drawn alone too, so a press repaints nothing else. */
export function pairKeysEl(doc: MiniDoc, c: PairCard): MiniEl {
  const can = c.read.ok && c.verified;
  const waiting = c.busy === 'accept';
  return h(
    doc,
    'div',
    { class: 'ca-pair-foot' },
    h(
      doc,
      'div',
      { class: 'card-keys' },
      appKey(doc, 'not-now', 'Not now', { value: c.cardId, cls: 'key-words', off: !c.ready, busy: c.busy === 'close' }),
      can ? appKey(doc, 'accept', waiting ? 'Waiting for your password…' : 'The codes match · password', { value: c.cardId, cls: 'key-words', off: !c.ready || c.busy === 'close', busy: waiting }) : null,
    ),
    can ? null : h(doc, 'p', { class: 'ca-tell' }, !c.read.ok ? (c.read.why === 'code' ? APPS_COPY.noCode : APPS_COPY.noFacts) : APPS_COPY.noKey),
    c.result ? h(doc, 'p', { class: 'sf-result', role: 'status' }, strong(doc, c.result.lead), c.result.text) : null,
  );
}
/** Screen C, the same in Settings and in the stack. */
export function pairCardEl(doc: MiniDoc, c: PairCard): MiniEl {
  const f = c.read.ok ? c.read.facts : null;
  const digits = f ? f.code.split('') : [];
  return h(
    doc,
    'section',
    { class: 'card ca-pair kind-app-pair', role: 'group', tabindex: '-1', 'data-card-id': c.cardId, 'aria-label': f ? 'Connect an app. Compare the code.' : 'Connect an app. There is no code to compare.' },
    h(doc, 'header', { class: 'card-head k' }, h(doc, 'span', { class: 'fam' }, '⊙ gnomon'), ' · ', h(doc, 'span', { class: 'card-kind' }, 'connect an app'), ' ', h(doc, 'span', { class: 'chip' }, 'hand only')),
    h(doc, 'p', { class: 'card-title wraps' }, f ? 'Does the other app show this code?' : 'An app wants to connect'),
    f
      ? h(doc, 'div', { class: 'ca-code' }, h(doc, 'span', { class: 'sr-only' }, `Code: ${say3(f.code.slice(0, 3))}, ${say3(f.code.slice(3))}`), h(doc, 'div', { class: 'ca-code-n', 'aria-hidden': 'true' }, ...digits.slice(0, 3).map((d) => h(doc, 'span', null, d)), h(doc, 'span', { class: 'ca-code-gap' }), ...digits.slice(3).map((d) => h(doc, 'span', null, d))), h(doc, 'div', { class: 'ca-code-r', 'aria-hidden': 'true' }))
      : null,
    f ? h(doc, 'p', { class: 'ca-tell' }, 'If not, press Not now.') : null,
    f?.profile === 'development' ? h(doc, 'p', { class: 'ca-warn' }, '◆ Development build: other programs on this Mac can control it.') : null,
    f ? h(doc, 'dl', { class: 'ca-facts' }, h(doc, 'dt', null, 'app'), idEl(doc, 'dd', f.appIdentifier), ...pairRows(f, c.now).flatMap(([k, v]) => [h(doc, 'dt', null, k), h(doc, 'dd', null, v)])) : null,
    pairKeysEl(doc, c),
    f && c.verified ? h(doc, 'div', { class: 'lt-presence' }, ...(c.left !== null ? [h(doc, 'span', { class: 'ca-time', 'data-ca-clock': '' }, clockWords(c.left)), ' left · your Mac then asks for your password and names this app'] : ['Your Mac then asks for your password and names this app'])) : null,
    h(doc, 'small', { class: 'meta content-hash', title: `contentHash ${c.contentHash}` }, `contentHash ${c.contentHash.slice(0, 23)}…`),
    h(doc, 'details', { class: 'card-details' }, h(doc, 'summary', { class: 'meta' }, 'details'), h(doc, 'p', { class: 'meta card-who' }, `requested by ${c.requestedBy}`), h(doc, 'div', { class: 'card-body kernel-owned' }, renderBlock({ doc, cardLines: true }, c.block))),
    h(doc, 'span', { class: 'stamp', 'aria-hidden': 'true' }, ''),
  );
}

/* ── B. the wait ──────────────────────────────────────────────────────────────────────────────────────────────── */

function waitEl(doc: MiniDoc, v: AppsView): MiniEl {
  const p = v.settings.st!.pairing;
  const c = v.ui.choices;
  const busy = v.ui.pairing !== null;
  const sharedNames = sharedValue(v.settings, 'names');
  const namesOff = Array.isArray(sharedNames) && sharedNames.length === 0;
  const showOff = sharedValue(v.settings, 'appShow') === 'off';
  const two = (key: 'names' | 'show', label: string, note: string | null, shut: boolean): MiniEl => {
    const on = !!c?.[key] && !shut;
    const id = `ca-wait-${key}`;
    const by = shut ? id : OWN_LINE;
    return h(doc, 'div', { class: 'ca-set two' }, h(doc, 'span', null, label), segEl(doc, `wait-${key}`, label, [{ value: 'on', label: 'On', on, off: !on && (shut || !v.own) }, { value: 'off', label: 'Off', on: !on, off: on && !v.own }], { by, busy }), note ? setId(h(doc, 'p', { class: 'sf-note' }, note), id) : null);
  };
  const sent = Array.isArray(sharedNames) && !namesOff ? capital(namesWords(sharedNames as string[])) : 'Project, session and branch names';
  return h(
    doc,
    'div',
    { class: 'settings-row settings-form' },
    h(doc, 'span', { class: 'settings-label' }, 'Connect an app'),
    h(
      doc,
      'div',
      { class: 'set-form' },
      setId(h(doc, 'p', { class: 'ca-wait', tabindex: '-1' }, 'In the other app, choose Connect to Gnomon.'), 'ca-wait-lead'),
      h(doc, 'div', null, h(doc, 'div', { class: 'ca-wait-r', 'data-ca-edge': '', 'aria-hidden': 'true' }), h(doc, 'p', { class: 'sf-note ca-wait-t' }, ...(p ? [h(doc, 'span', { class: 'ca-time', 'data-ca-clock': '' }, clockWords(Date.parse(p.until) - v.now)), ' left · the code to compare shows here'] : ['The code to compare shows here']))),
      v.ui.waitNote ? endingEl(doc, v.ui.waitNote) : null,
      ...(c
        ? [
            two('names', 'Include names', namesOff ? 'Names are off for every app. Change that under Limits and timing.' : `${sent}. They can reveal client work; you can turn them off now or later.`, namesOff),
            two('show', 'Let it ask Gnomon to show a session', showOff ? 'Off for every app. Change that under Limits and timing.' : null, showOff),
          ]
        : [h(doc, 'p', { class: 'sf-note' }, 'What it may see was chosen in another window. The card will say it.')]),
      h(doc, 'div', { class: 'sf-keys' }, appKey(doc, 'cancel', 'Cancel', { busy: v.ui.pairing === 'close' })),
    ),
  );
}

/* ── E. what an app can see ───────────────────────────────────────────────────────────────────────────────────── */

const SHOWN = 12;
function listEls(doc: MiniDoc, v: AppsView, a: AppEntry): MiniEl[] {
  const paused = appValue(v.settings, a, 'connect') === 'off';
  if (paused) return [h(doc, 'h5', { class: 'ca-h' }, 'It sees nothing while it can’t connect')];
  const view = v.ui.view?.appId === a.appId ? v.ui.view : null;
  if (view?.state === 'fail') return [h(doc, 'h5', { class: 'ca-h' }, 'Couldn’t read what it sees.'), h(doc, 'div', { class: 'sf-keys' }, appKey(doc, 'view-again', 'Try again', { cls: '' }))];
  const m = view?.model;
  if (!m) return [h(doc, 'h5', { class: 'ca-h' }, 'Reading what it sees…')];
  const out: MiniEl[] = [];
  const s = (n: number): string => `${fmtNum(n)} session${n === 1 ? '' : 's'}`;
  if (m.sent) {
    out.push(h(doc, 'h5', { class: 'ca-h' }, `It ${a.connected ? 'sees' : 'would see'} ${s(m.sent)} now`));
    out.push(h(doc, 'p', { class: 'meta' }, `Ink is what the app gets. Grey is only for you.${v.settings.st!.apps.length > 1 ? ' Hiding a project hides it from every app.' : ''}`));
  } else {
    out.push(h(doc, 'h5', { class: 'ca-h' }, 'Nothing to show it now'));
    out.push(h(doc, 'p', { class: 'meta' }, m.any ? (m.projects.length ? 'None of your sessions is sent. The lines below say why.' : 'Every project with sessions is hidden.') : 'Sessions appear here as you start them.'));
  }
  const names = appValue(v.settings, a, 'names');
  const some = Array.isArray(names) && names.length > 0;
  let left = v.ui.all ? Infinity : SHOWN;
  const pk = (act: string, text: string, label: string, p: { repoKey: string }, key: string, to: unknown): MiniEl => {
    const off = !v.own && widens(v.settings, { kind: 'repo', repoKey: p.repoKey }, key, to);
    return appKey(doc, act, text, { value: p.repoKey, label, busy: v.ui.busy.has(`${p.repoKey}|${key}`), off, ...(off ? { by: OWN_LINE } : {}) });
  };
  const fail = (repoKey: string): MiniEl | null => {
    const n = v.ui.notes.get(`${repoKey}|repoShown`) ?? v.ui.notes.get(`${repoKey}|names`);
    return n ? endingEl(doc, n) : null;
  };
  for (const p of m.projects) {
    if (left <= 0) break;
    const none = p.names.length === 0;
    const why = none ? ' · names not sent' : !p.labelSent ? ' · project name not sent' : '';
    out.push(
      h(
        doc,
        'div',
        { class: 'ca-proj' },
        p.labelSent ? txt(doc, p.label) : h(doc, 'span', { class: 'ca-mine' }, h(doc, 'span', { class: 'sr-only' }, 'not sent: '), txt(doc, p.label), why),
        h(doc, 'span', { class: 'sf-keys' }, none ? (some ? pk('names-on', 'Send names', `Send the names in ${p.label}`, p, 'names', null) : null) : pk('names-off', 'Hide names', `Hide the names in ${p.label} from connected apps`, p, 'names', []), pk('hide', 'Hide', `Hide ${p.label} from connected apps`, p, 'repoShown', 'off')),
      ),
    );
    const f = fail(p.repoKey);
    if (f) out.push(f);
    for (const x of p.sessions) {
      if (left-- <= 0) break;
      const ink = [x.title, x.agent, x.branch].filter((t): t is string => t !== null);
      const mine = [x.mineTitle, x.mineBranch].filter((t): t is string => t !== null);
      const line = h(doc, 'span', null, ...ink.flatMap((t, i) => [i ? ' · ' : null, txt(doc, t)]));
      if (mine.length) {
        const g = h(doc, 'span', { class: 'ca-mine' }, ' ', h(doc, 'span', { class: 'sr-only' }, 'not sent: '), ...mine.flatMap((t) => ['· ', txt(doc, t), ' ']));
        line.appendChild(g);
      }
      if (x.unnamed) line.appendChild(h(doc, 'span', { class: 'ca-mine' }, ' · no name of its own, so none is sent'));
      out.push(h(doc, 'div', { class: 'ca-ses' }, h(doc, 'span', { 'aria-hidden': 'true' }, x.mark), txt(doc, x.state), line, h(doc, 'span', null, x.age)));
    }
    if (p.held) out.push(h(doc, 'div', { class: 'ca-ses' }, h(doc, 'span', null), h(doc, 'span', null), h(doc, 'span', { class: 'ca-mine' }, `Not sent: ${p.held}`), h(doc, 'span', null)));
  }
  if (!v.ui.all && m.sent > SHOWN) out.push(h(doc, 'div', { class: 'ca-more' }, appKey(doc, 'all', `Show all ${fmtNum(m.sent)}`)));
  if (m.truncated) out.push(h(doc, 'p', { class: 'meta ca-cut' }, `Only ${fmtNum(m.sent)} are sent. Change that under Limits for this app.`));
  for (const p of m.hidden) {
    out.push(h(doc, 'div', { class: 'ca-proj' }, h(doc, 'span', { class: 'ca-mine' }, 'Not sent: ', txt(doc, p.label)), h(doc, 'span', { class: 'sf-keys' }, pk('show', 'Show', `Show ${p.label} to connected apps`, p, 'repoShown', 'on'))));
    const f = fail(p.repoKey);
    if (f) out.push(f);
  }
  return out;
}

function openEl(doc: MiniDoc, v: AppsView, a: AppEntry): MiniEl {
  const c: SettingCtx = { s: v.settings, own: v.own, scope: appScope(a), sid: a.appId, app: a, ui: v.ui };
  const again = (what: 'names' | 'show', text: string): MiniEl => h(doc, 'div', { class: 'ca-set' }, h(doc, 'span', null), setId(h(doc, 'span', { class: 'meta ca-wide' }, text), grantId(a.appId, what === 'names' ? 'names' : 'appShow')), h(doc, 'span', { class: 'ca-ask' }, appKey(doc, 'again', 'Connect again · password', { value: `${a.appId}|${what}`, cls: '', label: `Connect ${a.identifier} again, with your password`, off: !v.own || v.ui.pairing !== null || !!v.settings.st!.pairing, ...(!v.own ? { by: OWN_LINE } : {}) })));
  const missing = ['project', 'title', 'branch'].filter((n) => !a.names.includes(n));
  return h(
    doc,
    'div',
    { class: 'ca-open', 'data-ca-open': '' },
    ...listEls(doc, v, a),
    h(doc, 'h5', { class: 'ca-h' }, 'What you let it have'),
    settingEl(doc, c, 'names'),
    missing.length ? again('names', `You connected it without ${a.names.length ? namesWords(missing) : 'names'}. To send them, connect it again; its settings stay.`) : null,
    settingEl(doc, c, 'appShow', { label: 'May ask to show a session' }),
    a.show ? null : again('show', 'You connected it without this. To allow it, connect it again; its settings stay.'),
    settingEl(doc, c, 'connect', { label: 'May connect', note: 'Off pauses it without disconnecting' }),
    h(doc, 'div', { class: 'ca-fold' }, appKey(doc, 'app-limits', `Limits for this app ${v.ui.appLimits ? '▾' : '▸'}`, { value: a.appId, expanded: v.ui.appLimits })),
    v.ui.appLimits ? h(doc, 'div', { class: 'ca-limits' }, ...APP_LIMIT_KEYS.filter((k) => a.show || !SHOW_KEYS.includes(k)).map((k) => settingEl(doc, c, k, SETTING_WORDS[k]!.appLabel ? { label: SETTING_WORDS[k]!.appLabel! } : {}))) : null,
  );
}

/* ── D. connected apps ────────────────────────────────────────────────────────────────────────────────────────── */

function appEl(doc: MiniDoc, v: AppsView, a: AppEntry, offered: boolean): MiniEl {
  const l = appLine(v.settings, a, v.now);
  const open = offered && v.ui.open === a.appId && l.state !== 'unsaved' && l.state !== 'expired';
  const busy = v.ui.revoking.has(a.appId);
  const cut = appKey(doc, 'revoke', 'Disconnect', { value: a.appId, label: `Disconnect ${a.identifier}`, busy });
  const keys = l.state === 'unsaved' ? [] : l.state === 'expired' ? [offered ? appKey(doc, 'again', 'Connect again · password', { value: `${a.appId}|same`, label: `Connect ${a.identifier} again, with your password`, off: !v.own || !!v.settings.st!.pairing, ...(!v.own ? { by: OWN_LINE } : {}) }) : null, cut] : [offered ? appKey(doc, 'open', `What it sees ${open ? '▾' : '▸'}`, { value: a.appId, label: `What ${a.identifier} sees`, expanded: open }) : null, cut];
  const fail = v.ui.failed.get(a.appId);
  return h(
    doc,
    'div',
    { class: 'ca-app', 'data-ca-app': a.appId },
    h(doc, 'span', { class: 'ca-app-m', 'aria-hidden': 'true' }, l.mark),
    idEl(doc, 'h4', a.identifier, { class: 'ca-app-n', tabindex: '-1', 'data-ca-name': a.appId }),
    h(doc, 'span', { class: 'ca-app-k' }, ...keys),
    h(doc, 'p', { class: 'meta' }, l.state === 'unsaved' ? strong(doc, 'Disconnected, not saved yet.') : null, l.text),
    l.refused ? h(doc, 'p', { class: 'ca-warn' }, '◆ ', l.refused) : null,
    fail ? endingEl(doc, fail) : null,
    open ? openEl(doc, v, a) : null,
  );
}

function limitsEl(doc: MiniDoc, v: AppsView): MiniEl {
  const c: SettingCtx = { s: v.settings, own: v.own, scope: { kind: 'all' }, sid: 'all', ui: v.ui };
  return h(
    doc,
    'div',
    { class: 'ca-shared', 'data-ca-limits': '' },
    h(doc, 'div', { class: 'ca-fold' }, appKey(doc, 'limits', `Limits and timing ${v.ui.limits ? '▾' : '▸'}`, { expanded: v.ui.limits })),
    ...(v.ui.limits
      ? [
          h(doc, 'p', { class: 'settings-intro' }, APPS_COPY.allLine),
          ...GROUPS.map((g) => {
            const open = v.ui.group === g.id;
            const sum = groupSummary(v.settings, g.id);
            const d = h(doc, 'details', { class: 'ca-grp' }, h(doc, 'summary', { 'data-lm-act': 'app:group', 'data-lm-value': g.id }, h(doc, 'span', null, g.title), h(doc, 'span', { class: 'meta' }, sum.text, sum.past ? ' · ' : null, sum.past ? h(doc, 'span', { class: 'ca-past' }, `◆ ${sum.past} past the usual range`) : null)), open ? h(doc, 'div', null, ...g.keys.map((k) => settingEl(doc, c, k))) : null);
            if (open) d.setAttribute('open', '');
            return d;
          }),
        ]
      : []),
  );
}

/** The whole section under its heading: screens A to E. */
export function appsEl(doc: MiniDoc, v: AppsView): MiniEl {
  const root = h(doc, 'div', { class: 'ca-root' });
  const add = (...els: Array<MiniEl | null>): void => els.forEach((e) => e && root.appendChild(e));
  const say = (text: string): MiniEl => h(doc, 'div', { class: 'settings-row settings-readonly' }, h(doc, 'span', { class: 'settings-label' }), h(doc, 'span', { class: 'settings-value' }, text));
  const st = v.settings.st;
  if (!v.linked) return add(say(APPS_COPY.offline)), root;
  if (!st) return add(say(APPS_COPY.older)), root;
  add(noticeLine(doc, st.notice, v.ui.noticeFail)); // the notice leads the section: a disconnect may not have been honoured
  const offered = st.why === null;
  const pairing = offered && (!!st.pairing || v.ui.pairing === 'open' || !!v.card);
  // the line every wider choice points at when this page is not the Gnomon app's own window
  if (offered && !v.own) add(setId(h(doc, 'p', { class: 'settings-intro' }, APPS_COPY.window), OWN_LINE));
  const connected = v.ui.ending?.lead.startsWith('Connected') ? v.ui.ending : null;
  if (connected) add(endingEl(doc, connected));
  for (const a of st.apps) add(appEl(doc, v, a, offered));
  for (const g of v.ui.gone) if (!st.apps.some((a) => a.appId === g.appId)) add(h(doc, 'div', { class: 'ca-app' }, h(doc, 'span', { class: 'ca-app-m' }), h(doc, 'p', { class: 'sf-result' }, strong(doc, 'Disconnected'), ' ', txt(doc, g.identifier), '. Connecting it again takes your password.')));
  if (!offered) return add(say(APPS_WHY[st.why!] ?? APPS_WHY.unknown!)), root;
  const off = sharedValue(v.settings, 'connect') === 'off';
  const max = sharedValue(v.settings, 'appsMax');
  const full = typeof max === 'number' && st.apps.filter((a) => !a.revokePending).length >= max;
  const ending = v.ui.ending && !connected ? endingEl(doc, v.ui.ending) : null;
  if (v.card) add(h(doc, 'div', { class: 'ca-pair-at' }, pairCardEl(doc, v.card)));
  else if (pairing) add(waitEl(doc, v));
  else if (off) add(say(APPS_COPY.off), ending);
  else if (!v.own) add(ending);
  else if (full) add(say(`${fmtNum(st.apps.length)} of ${fmtNum(max)} apps are connected. Disconnect one, or raise the limit under Limits and timing.`), ending);
  else if (st.apps.length) add(h(doc, 'div', { class: 'ca-app ca-connect' }, appKey(doc, 'connect', 'Connect another app', { cls: '' }), ending, busyLine(doc, st.busy)));
  else add(h(doc, 'div', { class: 'settings-row settings-form' }, h(doc, 'span', { class: 'settings-label' }), appKey(doc, 'connect', 'Connect an app', { cls: 'pri' }), ending, busyLine(doc, st.busy)));
  const c: SettingCtx = { s: v.settings, own: v.own, scope: { kind: 'all' }, sid: 'all', ui: v.ui };
  if (st.apps.length || off) {
    const NOTE: Record<string, string> = { connect: 'Off cuts every app at once and keeps them listed', repoShown: 'whether a new project appears by itself' };
    for (const k of SHARED_KEYS) add(settingEl(doc, c, k, { note: NOTE[k]! }));
  }
  add(limitsEl(doc, v));
  return root;
}
/** The intro shows until an app is listed. */
export const appsIntro = (v: AppsView): string | undefined => (v.linked && v.settings.st && v.settings.st.apps.length === 0 && !v.settings.st.pairing && !v.card ? APPS_COPY.intro : undefined);

/* ── G. in a project's settings ───────────────────────────────────────────────────────────────────────────────── */

export function appsRepoEls(doc: MiniDoc, v: AppsRepoView): MiniEl[] {
  const s = v.settings;
  const scope: AppScope = { kind: 'repo', repoKey: v.repoKey };
  const shown = scopeValue(s, scope, 'repoShown');
  const names = scopeValue(s, scope, 'names');
  const shared = sharedValue(s, 'names');
  const all = Array.isArray(names) && names.length === NAME_LABEL.length;
  const none = Array.isArray(names) && names.length === 0;
  const hidden = shown === 'off';
  const capped = Array.isArray(shared) && Array.isArray(names) && shared.length < NAME_LABEL.length && names.length === shared.length;
  const windowed = !v.own && ((shown === 'off' && widens(s, scope, 'repoShown', 'on')) || (!all && !capped && widens(s, scope, 'names', null)));
  const row = (key: string, label: string, note: string | null, a: Choice, b: Choice): MiniEl => {
    const id = `ca-repo-${key}`;
    const n = v.notes.get(`${v.repoKey}|${key}`);
    return h(doc, 'div', { class: 'settings-row', 'data-row': `apps-${key}` }, h(doc, 'span', { class: 'settings-label' }, label), segEl(doc, 'repo', label, [a, b], { by: id, busy: v.busy.has(`${v.repoKey}|${key}`) }), n ? endingEl(doc, n) : note ? setId(h(doc, 'p', { class: 'meta settings-note' }, note), id) : null);
  };
  const val = (key: string, x: string): string => sv(v.repoKey, key, x);
  const only = 'To send more, use the Gnomon app’s own window.';
  return [
    row('repoShown', 'Shown in connected apps', shown === undefined ? APPS_COPY.unread : windowed && hidden ? only : null, { value: val('repoShown', 'on'), label: 'On', on: shown === 'on', off: shown !== 'on' && !v.own && widens(s, scope, 'repoShown', 'on') }, { value: val('repoShown', 'off'), label: 'Off', on: shown === 'off', off: false }),
    row(
      'names',
      'Include names',
      names === undefined ? APPS_COPY.unread : hidden ? 'Hidden projects send nothing.' : none && capped ? 'Names are off for every app. Change that in Connected apps, under Limits and timing.' : !all && !none ? `${capital(namesWords(names as string[]))} only` : windowed ? only : 'Project, session and branch names, for every connected app',
      { value: val('names', 'on'), label: 'On', on: all && !hidden, off: hidden || (!all && (capped || (!v.own && widens(s, scope, 'names', null)))) },
      { value: val('names', 'off'), label: 'Off', on: none && !hidden, off: hidden },
    ),
  ];
}

/* ── the clocks ───────────────────────────────────────────────────────────────────────────────────────────────── */

/** One text node per clock and one custom property per edge; nothing is repainted (focus and typing stay). */
export function paintAppClocks(root: ParentNode, left: number, total: number, reduced: boolean): void {
  for (const n of root.querySelectorAll<HTMLElement>('[data-ca-clock]')) {
    const t = clockWords(left);
    if (n.firstChild && n.firstChild.nodeValue !== t) n.firstChild.nodeValue = t;
  }
  const step = reduced ? 10_000 : 1000;
  const part = Math.min(1, Math.max(0, (Math.ceil(left / step) * step) / Math.max(total, 1)));
  for (const n of root.querySelectorAll<HTMLElement>('[data-ca-edge]')) n.style.setProperty('--left', `${(part * 100).toFixed(2)}%`);
}

/** What the Settings sheet needs: the section, and screen G's rows for the focused folder. */
export function appsForSettings(v: AppsView, live: string, repo: AppsRepoView | null): { section: SettingsSection; folder: SettingRow | null } {
  const intro = appsIntro(v);
  return {
    section: { id: 'connected-apps', title: 'Connected apps', owner: '· kernel-owned', live, ...(intro ? { intro } : {}), rows: [{ kind: 'drawn', id: 'connected-apps', draw: (doc) => [appsEl(doc, v)] }] },
    folder: repo ? { kind: 'drawn', id: 'apps-folder', draw: (doc) => appsRepoEls(doc, repo) } : null,
  };
}
