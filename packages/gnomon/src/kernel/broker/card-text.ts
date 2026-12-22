/**
 * @symbol #card-text
 *
 * #card-text (spec §3.4 "Agent text on a card line"; ship gate E defect C): how text an agent, a repo or a server
 * chose is put on a kernel card. Pure: no clock, no file system.
 *
 *   cardLine      one kernel line whose agent-influenced parts are marked with `agentText`. Clean single-line text
 *                 (isCleanCardText) stays in the line, as written. Any other text leaves the line: the line keeps the
 *                 kernel's words, and the text follows as an escaped string in a fence (fieldLines), so it can never
 *                 start a card line, hide, or reorder the kernel's words.
 *   fieldLines    a multi-line field: a kernel label line, every body line behind FIELD_BODY_PREFIX, an end marker.
 *   displayLines  the backstop under every kernel card (card.ts blockOf, install.ts wrappedBlock): one logical line as
 *                 sanitized display lines split at EVERY line break, so no Text node of a card holds one. The callers
 *                 mark each line after the first with CARD_CONTINUATION.
 */
import { HIDDEN_STRIP_RANGES, isRoomText, sanitizeDisplayText, type CardFlag } from '@a-company/gnomon-contracts';
import { fenceString } from '../room/fence.js';

/** The prefix of every line of a field body: field text never begins a card line (Aegis L4). */
export const FIELD_BODY_PREFIX = '  │ ';
/** The prefix of a display line that continues the logical line above it (a wrap, or a line break inside it). */
export const CARD_CONTINUATION = '  ↳ ';

/** Every line break: LF, CR, CRLF (one break), VT, FF, NEL, U+2028, U+2029. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const LINE_BREAKS = new RegExp(LINE_BREAK.source, 'g');

/**
 * Aegis L4: a multi-line field as a kernel-owned label line, every body line fenced with FIELD_BODY_PREFIX, and an end
 * marker. Text inside a field can therefore never start a card line, nor look like the line after the field. Aegis L2
 * (2026-10-23 batch review): split on every line break, so no line escapes the fence.
 */
export function fieldLines(label: string, text: string): string[] {
  return [`${label}:`, ...text.split(LINE_BREAK).map((l) => `${FIELD_BODY_PREFIX}${l}`), `  └ end of ${label}`];
}

/** Two spaces in a row, or a blank other than U+0020 (the braille blank too): a wide enough gap puts the words after it at the start of a painted row. */
const ODD_SPACES = /(?! )[\p{Zs}\u2800]| {2,}/gu;
const hasOddSpaces = (text: string): boolean => text.search(ODD_SPACES) >= 0;
/**
 * May this text share a card line with kernel words? Single-line, no control or format character (a tab included), no
 * lone surrogate, shown by the §4.5 sanitizer exactly as written, and no run of spaces or unusual space. No length limit
 * (a long line wraps, it is never cut).
 */
export function isCleanCardText(text: string): boolean {
  return isPlainCardText(text) && !hasOddSpaces(text);
}
/** isCleanCardText without the rule on spaces: the text hides and reorders nothing. */
export function isPlainCardText(text: string): boolean {
  if (text === '') return true;
  if (!isRoomText(text, Infinity)) return false;
  const s = sanitizeDisplayText(text);
  return s.text === text && s.flags.length === 0;
}

const HIDDEN = new RegExp(`[${HIDDEN_STRIP_RANGES.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('')}\\u{fe00}-\\u{fe0f}]`, 'gu');
/** Such a text as a card shows it: a quoted string (room/fence.ts fenceString) in which nothing the sanitizer would strip or change is left raw. */
export function cardString(text: string): string {
  const escape = (run: string): string => Array.from({ length: run.length }, (_, i) => `\\u${run.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');
  return fenceString(text).replace(HIDDEN, escape).replace(ODD_SPACES, escape);
}

/**
 * What a name whose ONLY fault is its spaces raises: nothing, so it is fenced on a card but auto-edits still passes it.
 * The one place that decides this: with `['hidden-chars']` here such a name is flagged and auto-edits asks.
 */
const ODD_SPACES_FLAGS: readonly CardFlag[] = [];
/** The flags a card carries for a text it shows escaped: the sanitizer's own, and `hidden-chars` for what it keeps or drops silently (LF, CR, tab). */
export function textFlags(text: string): CardFlag[] {
  if (isPlainCardText(text)) return hasOddSpaces(text) ? [...ODD_SPACES_FLAGS] : [];
  const { flags } = sanitizeDisplayText(text);
  return flags.length ? flags : ['hidden-chars'];
}
/**
 * The `flags` of a card whose lines name these texts: every caller of `agentText` that raises a card passes them, since
 * the escaped form on the card shows the broker nothing to flag (test/card-text.test.ts checks each such file).
 */
export function nameFlags(...names: readonly string[]): CardFlag[] {
  return [...new Set(names.flatMap(textFlags))].sort();
}

/** A text an agent, a repo or a server influenced, and the kernel's name for it (the label of its fence). */
export interface AgentText {
  readonly label: string;
  readonly text: string;
}
/** One part of a card line: the kernel's own words, or a text it did not write. */
export type CardPart = string | number | AgentText;
export const agentText = (label: string, text: string): AgentText => ({ label, text });

/**
 * A kernel card line as a template: a plain value is the kernel's own, an `agentText` value (or each one in a list of
 * parts) is not. With only clean text it is ONE line, exactly the template. Otherwise each unclean text is replaced:
 * `path: <text>` becomes the fence labelled `path:`, and inside a longer line the words `(<label>, shown below)` stand
 * for it, the fence under the line.
 */
export function cardLine(strings: TemplateStringsArray, ...values: ReadonlyArray<CardPart | readonly CardPart[]>): string[] {
  const parts: CardPart[] = strings.flatMap((k, i) => [k, ...(i < values.length ? [values[i]!].flat() as CardPart[] : [])]);
  const isUnclean = (v: AgentText): boolean => !isCleanCardText(v.text);
  const fence = (v: AgentText): string[] => fieldLines(v.label, cardString(v.text));
  const unclean = parts.filter((v): v is AgentText => typeof v === 'object' && isUnclean(v));
  const [lead, only, tail] = parts;
  if (parts.length === 3 && typeof only === 'object' && isUnclean(only) && lead === `${only.label}: ` && tail === '') return fence(only);
  const line = parts.map((v) => (typeof v !== 'object' ? String(v) : isUnclean(v) ? `(${v.label}, shown below)` : v.text)).join('');
  const once = [...new Map(unclean.map((v) => [`${v.label}\0${v.text}`, v])).values()];
  return [line, ...once.flatMap(fence)];
}

/** `a, b and c` as the parts of a card line, each item a text of `label`. */
export function agentList(label: string, items: readonly string[]): CardPart[] {
  return items.flatMap((x, i) => [...(i === 0 ? [] : [i === items.length - 1 ? ' and ' : ', ']), agentText(label, x)]);
}

/**
 * One logical line as sanitized display lines (§4.5), split at every line break: none of them holds one. The flags are
 * those of the text as given.
 */
export function displayLines(text: string): { lines: string[]; flags: CardFlag[] } {
  const raw = String(text);
  return { lines: sanitizeDisplayText(raw.replace(LINE_BREAKS, '\n')).text.split('\n'), flags: sanitizeDisplayText(raw).flags };
}
