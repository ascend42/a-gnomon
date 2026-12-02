/**
 * @symbol #gui-session-flags
 *
 * #gui-session-flags (8.2.4 GUI chunk A2 + B4; Luna's wording brief luna-8.2.4-wording.md §1 and §4). PURE, no DOM.
 * What a session's kernel rows say about it that changes what passes there:
 *
 *   - TAINT (#session-taint): the session took in outside text. The kernel's word is `status` sessions[].tainted{cause,
 *     at} (Claude lane) and the `session.tainted{hsid, cause}` row (both lanes). Shown as the `outside text` header chip
 *     (T1, founder 2026-11-30), the session sheet row and ONE transcript note (it replaces C6'b2-2's local TAINT_LINE
 *     note, so a session never shows two). Not amber: taint raises protection.
 *   - AUTO-WORK PAUSED (#auto-work): the last `auto-work.suspended{why, paths}` with no `auto-work.resumed` after it.
 *     Shown on the run mode key (`auto-work · paused ▾`, T2 founder 2026-11-30), as the mode menu's top row (Resume)
 *     and as one transcript note per pause and per resume.
 *
 * Every time here is LOCAL (core/clock.ts localHm), never the UTC slice.
 */
import { TAINT_CAUSES, type RunMode, type TaintCause } from '@a-company/gnomon-contracts';
import { localHm } from './clock.js';
import { causeNoun, causeSentence, consequenceOf, parseOutsideSmall, type IntakeSrcView } from './outside.js';

export { TAINT_CAUSES, type TaintCause };

/* ── taint ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface SessionTaintView {
  /** a TAINT_CAUSES value, or another string (an unknown cause renders opaquely; the session is still tainted) */
  cause: string;
  /** ISO instant, or null when unknown */
  at: string | null;
  /** 8.2.4 C8 (Luna §0): the first intake's source (host, server, class, plugin, skill), when the kernel gives it */
  src?: IntakeSrcView;
  via?: string;
  subagentType?: string;
}

/**
 * Luna 824 §0 (A7): the one cause table (key title, card line, transcript note) and the sheet noun, from
 * core/outside.ts. `{t}` is ` at hh:mm`. With a source the sentence names it (`a web page from docs.stripe.com`).
 */
const sentenceWords = (c: TaintCause): string => causeSentence({ cause: c, at: null }) + (c === 'loop-origin' || c === 'inherited' ? '' : '{t}');
export const TAINT_CAUSE_WORDS: Readonly<Record<TaintCause, { sentence: string; noun: string }>> = Object.freeze(
  Object.fromEntries(TAINT_CAUSES.map((c) => [c, { sentence: sentenceWords(c), noun: causeNoun(c) }])) as Record<TaintCause, { sentence: string; noun: string }>,
);

export const TAINT_CHIP_TEXT = 'outside text';
export const TAINT_SHEET_LABEL = 'outside text';
const STAYS = 'It stays for the rest of this session.';

const known = (cause: string): boolean => (TAINT_CAUSES as readonly string[]).includes(cause);

/** The cause sentence, no full stop (` at hh:mm` in local time when the time is known). */
export function taintSentence(t: SessionTaintView): string {
  return causeSentence({ cause: known(t.cause) ? t.cause : 'unknown', at: t.at, ...(t.src ? { src: t.src } : {}), ...(t.via ? { via: t.via } : {}), ...(t.subagentType ? { subagentType: t.subagentType } : {}) });
}

/**
 * Luna 825 S6: this session's consequence in a run mode (contracts taintConsequence by mode; a local cause keeps S6d).
 * Named apart from the contracts' taintConsequence(mode), which it calls.
 */
export function sessionTaintConsequence(t: SessionTaintView, mode: RunMode): string {
  return consequenceOf(t.cause, mode);
}

/** The header chip (1a): face `outside text`, title and sr-only tail `<cause>. <consequence>. It stays …` (mode now). */
export function taintChip(t: SessionTaintView | null, mode: RunMode): { text: string; title: string } | null {
  if (!t) return null;
  return { text: TAINT_CHIP_TEXT, title: `${taintSentence(t)}. ${sessionTaintConsequence(t, mode)}. ${STAYS}` };
}

/**
 * The transcript note (1d): `<cause>. From now on in this session, <consequence>.` A record, frozen when written: the
 * consequence of the mode when the outside text came in (store.ts chatItems reads it from the mode rows around it).
 */
export function taintNote(t: SessionTaintView, modeAtIntake: RunMode): string {
  return `${taintSentence(t)}. From now on in this session, ${sessionTaintConsequence(t, modeAtIntake)}.`;
}

/** The session sheet readout (1c): `outside text` · `<noun> · <hh:mm>`, the full cause sentence in title=. */
export function taintSheetRow(t: SessionTaintView | null): { label: string; value: string; title: string } | null {
  if (!t) return null;
  const hm = t.cause !== 'loop-origin' && t.cause !== 'inherited' ? localHm(t.at) : '';
  return { label: TAINT_SHEET_LABEL, value: `${causeNoun(known(t.cause) ? t.cause : 'unknown', t.src)}${hm ? ` · ${hm}` : ''}`, title: `${taintSentence(t)}.` };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
/** only the kernel writes these rows; a row under any other principal is never read as one (Aegis: no forged note) */
const KERNEL_PRINCIPAL = /^p:[0-9a-z]{8}\/kernel$/;
type FlagRow = { kind: string; payload?: unknown; at?: string; principal?: string };
const kernelRow = (r: FlagRow): boolean => r.principal === undefined || KERNEL_PRINCIPAL.test(r.principal);

/**
 * A session's tainted{cause, at} from status, or null. Mika S6: the human status carries it on
 * status.runModes.sessions[] (the kernel's RunModeControl.status, every live session); a status.sessions[] or
 * status.history[] array is read too where a kernel sends one. The transcript's session.tainted row stays the fallback.
 */
export function statusTaintOf(status: unknown, hsid: string | null): SessionTaintView | null {
  if (!hsid || !isObj(status)) return null;
  const rm = isObj(status.runModes) ? status.runModes : {};
  for (const list of [rm.sessions, status.sessions, status.history]) {
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      if (!isObj(s) || s.hsid !== hsid || !isObj(s.tainted)) continue;
      const t = s.tainted;
      if (typeof t.cause !== 'string') continue;
      // 8.2.4 C8: the small ledger's first intake names the source (Luna §0)
      const f = isObj(s.outside) ? parseOutsideSmall(s.outside)?.first[0] : undefined;
      const src = f && f.cause === t.cause ? { ...(f.src ? { src: f.src } : {}), ...(f.via ? { via: f.via } : {}) } : {};
      return { cause: t.cause.slice(0, 40), at: typeof t.at === 'string' ? t.at : null, ...src };
    }
  }
  return null;
}

/** A `session.tainted` row as the taint it says (the FIRST such row is the session's cause), or null. */
export function taintRowOf(r: FlagRow): SessionTaintView | null {
  if (r.kind !== 'session.tainted' || !kernelRow(r)) return null;
  const p = isObj(r.payload) ? r.payload : {};
  return { cause: typeof p.cause === 'string' ? p.cause.slice(0, 40) : 'outside-text', at: typeof r.at === 'string' ? r.at : null };
}

/** The session's taint: the kernel's status first, else its first session.tainted row. */
export function sessionTaintOf(status: unknown, hsid: string | null, rows: ReadonlyArray<FlagRow>): SessionTaintView | null {
  const s = statusTaintOf(status, hsid);
  if (s) return s;
  for (const r of rows) {
    const t = taintRowOf(r);
    if (t) return t;
  }
  return null;
}

/* ── auto-work paused ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface AutoWorkPaused {
  why: 'gate-class-changed' | 'gate-class-edit' | string;
  /** repo-relative, as the kernel wrote them (≤ 32) */
  paths: string[];
  at: string | null;
}

/** Luna §4: up to 3 paths, then `and N more`; every path goes in the row's title=. */
export function cutPaths(paths: readonly string[]): string {
  if (paths.length <= 3) return paths.length <= 1 ? (paths[0] ?? '') : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
  return `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`;
}

/** An auto-work.suspended row's pause, or null. */
export function pausedRowOf(r: FlagRow): AutoWorkPaused | null {
  if (r.kind !== 'auto-work.suspended' || !kernelRow(r)) return null;
  const p = isObj(r.payload) ? r.payload : {};
  const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string').slice(0, 32).map((x) => x.slice(0, 256)) : [];
  return { why: typeof p.why === 'string' ? p.why : 'gate-class-changed', paths, at: typeof r.at === 'string' ? r.at : null };
}

/** The session's current pause: its last auto-work.suspended with no auto-work.resumed after it, or null. */
export function autoWorkPausedOf(rows: ReadonlyArray<FlagRow>): AutoWorkPaused | null {
  let cur: AutoWorkPaused | null = null;
  for (const r of rows) {
    if (r.kind === 'auto-work.resumed' && kernelRow(r)) cur = null;
    else cur = pausedRowOf(r) ?? cur;
  }
  return cur;
}

export const PAUSED_KEY = ' · paused';
/** the narrow (≤1040px) form, as `edits by rule`'s ✓: its words in title= and the accessible name */
export const PAUSED_KEY_NARROW = ' ‖';
export const PAUSED_KEY_NARROW_NAME = ' · paused';
export const RESUME_ROW_NAME = 'resume auto-work';
export const RESUME_ROW_BUSY = 'busy · card waiting';

/** The menu's top row (Luna §4): name, note and title (every path). */
export function resumeRow(p: AutoWorkPaused): { name: string; note: string; title: string } {
  const lead = p.why === 'gate-class-edit' && p.paths[0] ? `paused: an edit to ${p.paths[0]} asked for a card` : `paused: ${p.paths.length ? cutPaths(p.paths) : 'protected files'} changed`;
  return { name: RESUME_ROW_NAME, note: `${lead} · checks ask first until you resume`, title: p.paths.join('\n') };
}

/** The transcript notes (role-system, one per pause and one per resume). */
export function pausedNote(p: AutoWorkPaused): string {
  return `auto-work paused: ${p.paths.length ? cutPaths(p.paths) : 'protected files'} changed. Contained checks ask first until you resume (run mode menu).`;
}
export const RESUMED_NOTE = 'auto-work resumed. Checks pass with no card again.';
