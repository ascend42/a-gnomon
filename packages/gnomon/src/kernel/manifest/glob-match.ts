/**
 * @symbol #shell-readonly
 * @symbol #loop-registry
 *
 * The one glob matcher of the kernel's own file walks: a Bash glob in the read-only classifier (shell-readonly.ts) and
 * a workspace pattern in the config closure (loops/hash.ts). Two pointers; on a mismatch it goes back to the last `*`
 * only, so a name costs at most its length squared, however many stars the pattern has (as a regex, ten stars and a
 * name of 250 letters did not end: aegis-freezes-2026-12-22 rows 1 and 2). Each caller parses its own syntax.
 */
/** `?`: exactly one character. */
export const GLOB_ANY = Symbol('?');
/** `*`: any number of characters. */
export const GLOB_STAR = Symbol('*');
/** A literal character, `?` or `*`. */
export type GlobPart = string | typeof GLOB_ANY | typeof GLOB_STAR;

export interface GlobRules {
  /** Is this character of the name the pattern's? Default: equal. */
  same?: (part: string, char: string) => boolean;
  /** May `?` and `*` take this character? Default: any. */
  wild?: (char: string) => boolean;
}

/** Does `parts` match the whole name? Both are split the same way (code points or UTF-16 units). */
export function matchGlob(parts: readonly GlobPart[], name: readonly string[], rules: GlobRules = {}): boolean {
  const same = rules.same ?? ((a, b) => a === b);
  const wild = rules.wild ?? (() => true);
  let p = 0;
  let n = 0;
  let star = -1;
  let from = 0; // where the last star's text ends
  while (n < name.length) {
    const part = parts[p];
    if (part === GLOB_STAR) {
      star = p++;
      from = n;
    } else if (part !== undefined && (part === GLOB_ANY ? wild(name[n]!) : same(part, name[n]!))) {
      p++;
      n++;
    } else {
      if (star < 0 || !wild(name[from]!)) return false;
      p = star + 1;
      n = ++from;
    }
  }
  while (parts[p] === GLOB_STAR) p++;
  return p === parts.length;
}
