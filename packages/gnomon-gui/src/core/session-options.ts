/**
 * @symbol #gui-session-options
 *
 * #gui-session-options (T-2026-11-29-005, 8.2.3; Luna option A, Mika's 12 fixes; founder 2026-11-29): everything about
 * one session and every verb on it, in a sheet hung from its rail row. PURE: the words, the head's state, the readout,
 * the actions by state, the focus rules and the placement. ui/session-options.ts mounts it; ui/app.ts acts.
 *
 *   - The row's one key is ⋯ ("Options for <title>", title "Session options (Control-click)").
 *   - Head: the title, then `■ <project> · <mark> <state>` (new, idle, streaming, stopping, ended, failed, orphaned;
 *     " · removed" for a removed session).
 *   - Readout: lower-case labels in a gutter, groups by space; a field the kernel did not give is left out.
 *   - Actions: the menu's rows; the danger pair last under a rule; ink, never vermilion. No confirm dialogs.
 *   - Stop and Stop and remove take no press in the sheet's first STOP_GUARD_MS (the turn strip's rule, Mika Q6).
 * Display only: nothing here is a capability; the kernel refuses what a caller may not do.
 */
import { taintSheetRow, type SessionTaintView } from './session-flags.js';
import { HELD, type LedgerLine, type OutsideVerb, type OutsideVerbId } from './outside.js';
import { stateWord } from './store.js';
import { sheetClock } from './clock.js';

/** Mika Q6: Stop and Stop and remove ignore a press this soon after the sheet opened. */
export const STOP_GUARD_MS = 500;
/** "copy" reads "copied" this long. */
export const COPIED_MS = 2000;
/** The sheet's widest, and its gaps (design-system components.session-options.placement). */
export const SHEET_W = 344;

export const ROW_KEY = {
  glyph: '⋯',
  aria: (title: string): string => `Options for ${title}`,
  title: 'Session options (Control-click)',
} as const;
export const CLOSE_KEY = { text: 'close', title: 'Close (Esc)' } as const;
export const COPY_WORDS = {
  key: 'copy',
  done: 'copied',
  aria: 'Copy the session id',
  said: 'Copied the session id',
  selected: 'Selected the session id: press ⌘C to copy it',
} as const;
/** Mika fix 11: what the person can do about a session the kernel lost track of (no verb here can stop it). */
export const ORPHAN_SENTENCE = 'May still be running. Gnomon lost track of it when it restarted, so it couldn’t stop it.';
/** Mika D: the orphan's next step, on its own line (never a pid). */
export const ORPHAN_NEXT = 'next: nothing here can stop it. If it’s still working, quit its claude process in Activity Monitor.';

export type ActionId = 'open-chat' | 'open-board' | 'tools' | 'rename' | 'stop' | 'stopping' | 'stop-remove' | 'remove' | 'restore' | OutsideVerbId;
export interface SheetAction {
  id: ActionId;
  name: string;
  note: string;
  /** S9d: the note's whole thought (title=), the outside-text Rewind's */
  long?: string;
  kbd?: string;
  /** the danger group (after the rule) */
  danger?: boolean;
  busy?: boolean;
  /** #gui-outside-ledger: shown, aria-disabled, its note says why */
  disabled?: boolean;
  /** #gui-outside-ledger: the outside-text verbs end with a rule before the sheet's usual actions */
  ruleAfter?: boolean;
}

/** #gui-outside-ledger (Luna 824 §4b–§4d, §7b): the ledger group, its verbs and the reset link, built in ui/app.ts. */
export interface SheetOutside {
  lines: LedgerLine[];
  verbs: OutsideVerb[];
  /** a choice waits (the session is held) */
  held: boolean;
}
export interface SheetLink {
  label: string;
  value: string;
  title: string;
  quiet?: string;
  hsid: string;
}

/** What the sheet knows of one session (ui/app.ts builds it from the store, status and the dim store, every paint). */
export interface SheetSession {
  hsid: string;
  title: string;
  fullTitle: string;
  project: string;
  hue: number;
  state: string;
  live: boolean;
  backend: string | null;
  hidden: boolean;
  orphanMaybeRunning: boolean;
  /** "Stop" was pressed (or Stop and remove waits) and the session has not ended yet */
  stopping: boolean;
  cwd: string | null;
  worktree: string | null;
  branch: string | null;
  model: string | null;
  endpoint: string | null;
  tier: number | null;
  runMode: string | null;
  openedAt: string | null;
  lastAt: string | null;
  turns: number | null;
  usage: { tokens: number; input: number; output: number } | null;
  /** the board "Open board" opens: the session's last dimension's title, or null (a new one) */
  boardTitle: string | null;
  /** a live local session the Tools and memory drawer serves */
  tools: boolean;
  /** #gui-session-flags (Luna 8.2.4 §1c): the session's taint, or null/absent when clean */
  taint?: SessionTaintView | null;
  /** #gui-outside-ledger: the ledger group (replaces the one-row taint readout), or null/absent when clean */
  outside?: SheetOutside | null;
  /** #gui-outside-ledger §7b: `from <name> · rewound|checkpoint` or `restarted <name>` */
  link?: SheetLink | null;
}

/** The head's state: its mark, its word and its tone (fail: --fail; warn: --warn-ink). */
export function headState(s: Pick<SheetSession, 'state' | 'live' | 'stopping' | 'hidden'> & { outside?: SheetOutside | null }): { mark: string; word: string; tone: 'plain' | 'fail' | 'warn' } {
  const removed = s.hidden ? ' · removed' : '';
  if (s.live && s.outside?.held) return { mark: '●', word: HELD.sheetState, tone: 'plain' }; // Luna 824 §3
  if (s.live && s.stopping) return { mark: '◐', word: 'stopping', tone: 'plain' }; // Mika fix 9: never "idle" over "Stopping…"
  if (s.state === 'open') return { mark: '◐', word: stateWord('open'), tone: 'plain' };
  if (s.live) return { mark: '●', word: stateWord(s.state), tone: 'plain' };
  if (s.state === 'failed') return { mark: '✕', word: `failed${removed}`, tone: 'fail' };
  if (s.state === 'orphaned') return { mark: '◆', word: `orphaned${removed}`, tone: 'warn' };
  return { mark: '○', word: `${s.state === 'stopped' ? 'ended' : stateWord(s.state)}${removed}`, tone: 'plain' };
}

/** The verbs by state (Luna "Actions by state", Mika fixes 2 and 12). Resume is not drawn until status.verbs offers one. */
export function actionsFor(s: SheetSession): SheetAction[] {
  const base = baseActions(s);
  const out = s.outside?.verbs ?? [];
  if (!out.length) return base;
  // Luna 824 §4d: the outside-text verbs sit right under the ledger, before the usual actions, set off by a rule
  return [...out.map((v, i): SheetAction => ({ id: v.id, name: v.name, note: v.note, ...(v.long ? { long: v.long } : {}), ...(v.disabled ? { disabled: true } : {}), ...(i === out.length - 1 ? { ruleAfter: true } : {}) })), ...base];
}
function baseActions(s: SheetSession): SheetAction[] {
  const chat: SheetAction = { id: 'open-chat', name: 'Open chat', note: 'show it in the centre' };
  const board: SheetAction = { id: 'open-board', name: 'Open board', note: s.boardTitle ? `opens ${s.boardTitle} › board` : 'starts a new dimension' };
  const tools: SheetAction = { id: 'tools', name: 'Tools and memory…', note: 'this local session’s tools, servers, pins and memory' };
  const rename: SheetAction = { id: 'rename', name: 'Rename', note: 'give it a name of your own', kbd: 'F2' };
  if (s.hidden) return [{ id: 'restore', name: 'Restore', note: 'puts it back in the sidebar' }, chat, rename];
  if (!s.live) return [chat, board, rename, { id: 'remove', name: 'Remove', note: 'takes it out of the sidebar · cards stay · Undo for 8 s', kbd: 'Delete', danger: true }];
  const fresh = s.state === 'open';
  const stop: SheetAction = s.stopping
    ? { id: 'stopping', name: 'Stopping…', note: 'waiting for the session to end', danger: true, busy: true }
    : { id: 'stop', name: 'Stop', note: fresh ? 'ends it before its first turn' : 'ends the run · the chat stays, under Past', danger: true };
  const stopRemove: SheetAction = { id: 'stop-remove', name: 'Stop and remove', note: 'ends the run, then takes it out of the sidebar · you can show it again', kbd: 'Delete', danger: true };
  return [chat, ...(fresh ? [] : [s.tools ? tools : board]), rename, stop, stopRemove];
}

/** The action Delete goes to inside the sheet (and that the sheet opens on from Delete). */
export function removeActionOf(actions: readonly SheetAction[]): ActionId | null {
  return actions.find((a) => a.id === 'stop-remove' || a.id === 'remove')?.id ?? null;
}

/**
 * Mika fix 4: when the focused action leaves (the session ended: Stop and remove becomes Remove; Stop became
 * Stopping… then Remove), focus moves to the one that took its slot, else the first action.
 */
export function focusAfter(was: ActionId | null, actions: readonly SheetAction[]): ActionId | null {
  if (was && actions.some((a) => a.id === was)) return was;
  const takes: Partial<Record<ActionId, ActionId[]>> = { 'stop-remove': ['remove'], stop: ['stopping', 'remove'], stopping: ['remove'], remove: ['stop-remove'], restore: ['open-chat'] };
  for (const t of (was && takes[was]) || []) if (actions.some((a) => a.id === t)) return t;
  return actions[0]?.id ?? null;
}

/** The hsid as the readout shows it: `hsid:v1:` + the ULID's first 8 and last 6 characters (the full id is copied). */
export function shortHsid(hsid: string): string {
  const m = /^(hsid:v1d?:)([0-9A-Z]{26})$/.exec(hsid);
  return m ? `${m[1]}${m[2]!.slice(0, 8)}…${m[2]!.slice(-6)}` : hsid;
}

/** A span of time as the readout says it: `38m`, `1h 12m`, `2d 3h`; under a minute `<1m`. */
export function spanWords(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
/** Mika C: the sheet's LOCAL clock lives in the leaf clock.ts (render.ts and store.ts use it too). */
export { sheetClock } from './clock.js';
const ago = (iso: string, now: number): string => {
  const ms = now - Date.parse(iso);
  return ms < 60_000 ? 'just now' : `${spanWords(ms)} ago`;
};
const n = (v: number): string => v.toLocaleString('en-US');

export interface ReadLine {
  label: string;
  value: string;
  /** the whole value, when the line may be cut */
  title?: string;
  /** the part of the value in --sec (after the main words) */
  quiet?: string;
  /** #gui-outside-ledger §7b: the value is a quiet in-text key that opens this session */
  link?: string;
}
/** The readout's groups (where · how it runs · when and how much); a line the kernel did not give is left out. */
export function readout(s: SheetSession, now: number): ReadLine[][] {
  const where: ReadLine[] = [];
  if (s.cwd) where.push({ label: 'folder', value: s.cwd, title: s.cwd });
  if (s.worktree && s.worktree !== s.cwd) where.push({ label: 'worktree', value: s.worktree, title: s.worktree });
  if (s.branch) where.push({ label: 'branch', value: s.branch, title: s.branch });
  const how: ReadLine[] = [];
  const backend = s.backend === 'local' ? 'local model' : 'claude';
  how.push({ label: 'model', value: s.model && s.model !== backend ? s.model : backend, ...(s.model && s.model !== backend ? { quiet: ` · ${backend}` } : {}) });
  if (s.endpoint) how.push({ label: 'endpoint', value: s.endpoint, title: s.endpoint });
  if (s.tier !== null) how.push({ label: 'tools', value: `tier ${s.tier}` });
  if (s.live && s.runMode) how.push({ label: 'run mode', value: s.runMode });
  // Luna §1c: `outside text` after run mode: `<noun> · <hh:mm>`, the full cause sentence in title=
  // (8.2.4 C8: the ledger group replaces this one row when the kernel gives the ledger)
  const tr = s.outside ? null : taintSheetRow(s.taint ?? null);
  if (tr) how.push({ label: tr.label, value: tr.value, title: tr.title });
  if (s.link) how.push({ label: s.link.label, value: s.link.value, title: s.link.title, ...(s.link.quiet ? { quiet: s.link.quiet } : {}), link: s.link.hsid });
  const when: ReadLine[] = [];
  if (s.openedAt) {
    const ran = !s.live && s.lastAt ? Date.parse(s.lastAt) - Date.parse(s.openedAt) : NaN;
    when.push({ label: 'started', value: sheetClock(s.openedAt, now), quiet: Number.isFinite(ran) ? ` · ran ${spanWords(ran)}` : ` · ${ago(s.openedAt, now)}` });
  }
  if (s.lastAt) when.push({ label: 'last', value: sheetClock(s.lastAt, now), quiet: ` · ${ago(s.lastAt, now)}` });
  if (s.turns !== null) when.push({ label: 'turns', value: String(s.turns) });
  if (s.usage) when.push({ label: 'tokens', value: n(s.usage.tokens), quiet: ` · in ${n(s.usage.input)} + out ${n(s.usage.output)}` });
  return [where, how, when].filter((g) => g.length);
}

/** K2: this session's totals from status.sessions.list (the kernel's fuse), or null (an older kernel, not listed). */
export function sessionUsageOf(status: unknown, hsid: string): SheetSession['usage'] {
  const list = (status as { sessions?: { list?: unknown } } | null)?.sessions?.list;
  if (!Array.isArray(list)) return null;
  const e = list.find((x) => x && typeof x === 'object' && (x as { hsid?: unknown }).hsid === hsid) as { usage?: Record<string, unknown> } | undefined;
  const u = e?.usage;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  return u && ok(u.tokens) && ok(u.input) && ok(u.output) ? { tokens: u.tokens, input: u.input, output: u.output } : null;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/**
 * Placement (Luna; Mika fix 1), in the desk's coordinates: left = the rail's right edge + 10; width at most SHEET_W and
 * never over the stack (centre.right − left − 10); top = row top − 12, never above the chat head's bottom + 8 (Mika A)
 * nor 8px inside the desk; the bottom clamped
 * 8px above the composer (the board precedent: the composer is never under a leaf), the body scrolls.
 * `tab`: where the row's 2px tab sits on the sheet's edge (null when the row is out of the sheet's height or unseen).
 */
export function placeSheet(o: { desk: Box; rail: Box; centre: Box; composerTop: number; headBottom?: number; row: Box | null; railView: Box; height: number }): { left: number; top: number; width: number; maxHeight: number; tab: { top: number; height: number } | null } {
  const left = o.rail.right - o.desk.left + 10;
  const width = Math.max(0, Math.min(SHEET_W, o.centre.right - o.desk.left - left - 10));
  const floor = o.composerTop - o.desk.top - 8;
  // Mika A: never over the chat head's keys (its bottom + 8), nor the desk's top 8px
  const ceil = Math.max(8, o.headBottom !== undefined ? o.headBottom - o.desk.top + 8 : 8);
  const maxHeight = Math.max(0, floor - ceil);
  const h = Math.min(o.height, maxHeight);
  const want = o.row ? o.row.top - o.desk.top - 12 : ceil;
  const top = Math.max(ceil, Math.min(want, floor - h));
  let tab: { top: number; height: number } | null = null;
  if (o.row && o.row.bottom > o.railView.top && o.row.top < o.railView.bottom) {
    const rt = o.row.top - o.desk.top - top;
    const rh = o.row.bottom - o.row.top;
    if (rt >= 0 && rt + rh <= h) tab = { top: rt, height: rh };
  }
  return { left, top, width, maxHeight, tab };
}

/**
 * Mika fix 3: a press outside the open sheet closes it and does nothing else (a macOS menu's dismissal). A press on
 * the same ⋯ closes it too; a press on another row's ⋯ closes this one only (a second press opens that one).
 */
export function outsidePress(inSheet: boolean): 'keep' | 'close-only' {
  return inSheet ? 'keep' : 'close-only';
}

/** Mika fix 4: focus goes back to the opener by hsid; when its row is gone, the next row in the last order, else the one before. */
export function returnTarget(hsid: string, lastOrder: readonly string[], present: (h: string) => boolean): string | null {
  if (present(hsid)) return hsid;
  const i = lastOrder.indexOf(hsid);
  if (i < 0) return null;
  for (let j = i + 1; j < lastOrder.length; j++) if (present(lastOrder[j]!)) return lastOrder[j]!;
  for (let j = i - 1; j >= 0; j--) if (present(lastOrder[j]!)) return lastOrder[j]!;
  return null;
}
