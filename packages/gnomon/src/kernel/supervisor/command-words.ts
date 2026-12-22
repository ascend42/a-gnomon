/**
 * @symbol #command-words
 *
 * The words of a shell command that may name a file, for callers that look each one up (Aegis S1). Pure, and every pass is
 * linear in the command's length. This is not a parser: it splits, and says when splitting cannot settle what the shell
 * would open, so the caller can say it could not check.
 */

/** A shell command split at blanks, operators and quotes (#work-check-verb's gate-class paths, #net-run-verb's marks). */
export function shellPieces(command: string): string[] {
  return command.split(/[\s;|&<>()'"`]+/).filter(Boolean);
}

export interface CommandWords {
  /** every text that may be a file's name, as written once quotes are dropped; in the command's order, none twice */
  names: string[];
  /** the command holds something these words do not settle: a file may be named that is not among them */
  unsettled: boolean;
}

/** Quotes that hold a blank, an operator or another quote, or that never close. */
function quotesUnsettled(command: string): boolean {
  let open = '';
  for (const ch of command) {
    if (open === '') {
      if (ch === '"' || ch === "'") open = ch;
    } else if (ch === open) open = '';
    else if (/[\s;|&<>()'"`]/.test(ch)) return true;
  }
  return open !== '';
}

const UNSETTLED: readonly RegExp[] = [
  /[$`\\*?[]/, // an expansion, a substitution, an escape, a glob
  /\{[^\s{}]*(?:,|\.\.)/, // a brace list or range
  /[^\s;|&<>()]\(|\)[^\s;|&<>()]/, // zsh: a group inside a word, a glob qualifier
  /<\d*-\d*>/, // zsh: a numeric glob
  /<</, // a here-document or here-string
  /(?:^|[\s;|&<>()'"=:])~/, // a home folder
  /(?:^|[\s;|&<>()'"])=[^\s=]/, // zsh: =name is a command's path
  /[^\S \t\n]/, // a blank to these patterns that the shell keeps in the word
];
/** A word that changes the folder the names are read from, or reads names or a script from elsewhere. */
const MOVES = /^(?:cd|chdir|pushd|popd|eval|xargs|parallel|-c|-C.*|--(?:cwd|chdir|directory|prefix)(?:=.*)?)$/;
const SHELL = /^(?:.*\/)?(?:ba|z|da|k|fi)?sh$/;
const SHELL_C = /^-[A-Za-z]*c[A-Za-z]*$/;

const isDots = (part: string): boolean => part === '' || part === '.' || part === '..';
/** `a/../b`: where it leads depends on what `a` is (a link's own parent), which its text does not say. */
function goesBack(word: string): boolean {
  const parts = word.split('/');
  const name = parts.findIndex((p) => !isDots(p));
  return name >= 0 && parts.indexOf('..', name) > 0;
}
/** `../b` (and `./../b`): read from the folder the command is in by then, which a tool's own flag may have changed. */
export function climbsOut(word: string): boolean {
  return word.split('/').find((p) => p !== '.') === '..';
}

export function commandWords(command: string): CommandWords {
  const bare = command.replace(/["']/g, '');
  const pieces = shellPieces(bare);
  const names = new Set<string>();
  const add = (w: string): void => {
    if (w) names.add(w); // a flag too: a file may be named like one
  };
  // with quotes dropped: split at blanks (a name may hold an operator), then at operators too; then split at the quotes
  for (const w of [...bare.split(/\s+/), ...pieces, ...shellPieces(command)]) {
    add(w);
    if (/^-[^-]./.test(w)) add(w.slice(2)); // -fname
    if (!/[=:,@]/.test(w)) continue;
    add(w.slice(w.indexOf('=') + 1)); // NAME=value, --flag=value
    for (const part of w.split(/[=:,@]/)) add(part); // --a=b=name, a:b, a,b, @name
  }
  const unsettled = UNSETTLED.some((re) => re.test(command)) || quotesUnsettled(command) || [...names].some(goesBack) || pieces.some((w) => MOVES.test(w)) || (pieces.some((w) => SHELL.test(w)) && pieces.some((w) => SHELL_C.test(w)));
  return { names: [...names], unsettled };
}
