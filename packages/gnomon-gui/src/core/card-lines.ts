/**
 * @symbol #gui-card-lines
 *
 * #gui-card-lines (spec §3.4 "Agent text on a card line"): the lines of a kernel card's Text nodes. The kernel never
 * puts a line break in one (its #card-text splits and marks them), so this is the page's own backstop: should a node
 * hold one, only its first piece is a card line, and every later piece carries the continuation mark. Text an agent
 * chose can then never read as a line the kernel wrote, nor be found as one by its first words.
 */
import { isRoomText, sanitizeDisplayText } from '@a-company/gnomon-contracts';

/** The kernel's mark of a line that continues the one above it (broker/card-text.ts CARD_CONTINUATION). */
export const CARD_CONTINUATION = '  ↳ ';
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/** One Text node's text as card lines: the first as it is, each further one marked. */
export function textNodeLines(text: string): string[] {
  return text.split(LINE_BREAK).map((l, i) => (i === 0 ? l : `${CARD_CONTINUATION}${l}`));
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const kidsOf = (block: unknown): unknown[] => (isObj(block) && Array.isArray(block.children) ? block.children : []);

/** The lines of a card block's top-level Text nodes, in order. */
export function cardTextLines(block: unknown): string[] {
  return kidsOf(block).flatMap((k) => (isObj(k) && k.type === 'Text' && typeof k.text === 'string' ? textNodeLines(k.text) : []));
}

/** The block with one Text node per line, so what is drawn is what cardTextLines reads. The same object when nothing splits. */
export function oneLinePerText(block: unknown): unknown {
  const splits = (k: unknown): k is Obj & { text: string } => isObj(k) && k.type === 'Text' && typeof k.text === 'string' && LINE_BREAK.test(k.text);
  const kids = kidsOf(block);
  if (!kids.some(splits)) return block;
  return { ...(block as Obj), children: kids.flatMap((k) => (splits(k) ? textNodeLines(k.text).map((text) => ({ ...k, text })) : [k])) };
}

/** The kernel's prefix of a field body line (broker/card-text.ts FIELD_BODY_PREFIX). */
export const FIELD_BODY_PREFIX = '  │ ';

const ODD_SPACES = /(?! )[\p{Zs}\u2800]| {2,}/gu;
/** May this text stand in a composed title or a card line as it is? The kernel's own test (broker/card-text.ts isCleanCardText). */
export function isCleanCardText(text: string): boolean {
  if (text === '') return true;
  if (text.search(ODD_SPACES) >= 0) return false;
  if (!isRoomText(text, Infinity)) return false;
  const s = sanitizeDisplayText(text);
  return s.text === text && s.flags.length === 0;
}

/** Is this the kernel's escaped form of the text (broker/card-text.ts cardString)? It is one clean line, and reads back as the text. */
export function isEscapedFormOf(row: string, text: string): boolean {
  if (!row.startsWith('"') || !isCleanCardText(row)) return false;
  try {
    return JSON.parse(row) === text;
  } catch {
    return false;
  }
}
