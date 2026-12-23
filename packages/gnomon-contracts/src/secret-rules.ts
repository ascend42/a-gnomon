/**
 * @symbol #contract-secret-rules
 *
 * The secret pattern table, as data (S1.2, ruling O4). ONE table: the kernel's evidence scanner
 * (`gnomon/src/kernel/loops/secret-scan.ts`, G-LOOP-27) builds its redacting regexes from it, and the dimension
 * write validator (`dim.ts`) builds its detecting ones. It is not an input of the client API descriptor: a new
 * rule never moves `clientApiId`.
 *
 * Each rule is a regex `source` plus `flags` (every rule is global). `group` names the capture group that holds
 * the value when the rule also matches a visible key (`api_key=<value>`); without it the whole match is the value.
 * Order matters to a redactor (earlier rules replace first), so the list is ordered and frozen.
 *
 * MATCHING is `SECRET_MATCHERS`, never the regex of the table on its own (T-2026-12-23-006): three rules
 * (`generic-secret`, `url-password`, `jwt`) backtrack on hostile text, up to a minute for 16 KB, so they are matched by
 * hand in time that grows with the length of the text. The table stays the definition: a test holds that each hand
 * matcher finds exactly what its regex finds, and pins the regexes they were written from.
 *
 * Pure data and pure functions: no DOM, no node:*.
 */
import { deepFreeze } from './internal.js';

export interface SecretRule {
  /** the only thing ever reported about a match; never the matched text */
  kind: string;
  source: string;
  flags: string;
  /** replace or report only this capture group (the value), keeping the key visible */
  group?: number;
}

export const SECRET_RULES: readonly SecretRule[] = deepFreeze([
  { kind: 'private-key', source: String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)`, flags: 'g' },
  // a block whose BEGIN line fell outside a tail window: everything up to its END line
  { kind: 'private-key', source: String.raw`^[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----`, flags: 'g' },
  { kind: 'aws-access-key', source: String.raw`\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b`, flags: 'g' },
  { kind: 'aws-secret', source: String.raw`(aws_?secret_?access_?key|aws_?session_?token)(["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{16,})`, flags: 'gi', group: 3 },
  { kind: 'github-token', source: String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b`, flags: 'g' },
  { kind: 'slack-token', source: String.raw`\bxox[abposr]-[A-Za-z0-9-]{10,}\b`, flags: 'g' },
  { kind: 'anthropic-key', source: String.raw`\bsk-ant-[A-Za-z0-9_-]{20,}\b`, flags: 'g' },
  { kind: 'openai-key', source: String.raw`\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b`, flags: 'g' },
  { kind: 'jwt', source: String.raw`\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`, flags: 'g' },
  { kind: 'npm-token', source: String.raw`\bnpm_[A-Za-z0-9]{36}\b`, flags: 'g' },
  { kind: 'stripe-key', source: String.raw`\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b`, flags: 'g' },
  { kind: 'gitlab-token', source: String.raw`\bglpat-[A-Za-z0-9_-]{20,}\b`, flags: 'g' },
  { kind: 'url-password', source: String.raw`(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)`, flags: 'gi', group: 2 },
  { kind: 'google-api-key', source: String.raw`\bAIza[0-9A-Za-z_-]{35}\b`, flags: 'g' },
  { kind: 'bearer', source: String.raw`(\bAuthorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]{8,})`, flags: 'gi', group: 2 },
  { kind: 'generic-secret', source: String.raw`(\b[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|credential)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)([^\s"',;]{8,})`, flags: 'gi', group: 3 },
]);

/** Every rule kind once, in table order. */
export const SECRET_RULE_KINDS: readonly string[] = Object.freeze([...new Set(SECRET_RULES.map((r) => r.kind))]);

/** Fresh regexes for the table (a global regex carries `lastIndex`). To match text, use SECRET_MATCHERS. */
export function compileSecretRules(): Array<{ kind: string; re: RegExp; group?: number }> {
  return SECRET_RULES.map((r) => ({ kind: r.kind, re: new RegExp(r.source, r.flags), ...(r.group !== undefined ? { group: r.group } : {}) }));
}

/* ── matching ───────────────────────────────────────────────────────────── */

/** One match of a rule: `[start, end)` of the whole match, and of the value in it (the rule's `group`, else all of it). */
export interface SecretMatch {
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
}
export interface SecretMatcher {
  kind: string;
  /** every match in `text`, in order, none over another: what the rule's global regex matches */
  find: (text: string) => SecretMatch[];
}

/** `[A-Za-z0-9_-]` */
const inWord = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 45;
/** `[A-Za-z0-9_.-]` */
const inName = (c: number): boolean => inWord(c) || c === 46;
const isLetter = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);

/** `generic-secret`: a run of name characters that holds a keyword, then a separator and a value. */
function genericSecrets(t: string): SecretMatch[] {
  const word = /api[_-]?key|secret|token|passw(?:or)?d|credential/gi;
  const rest = /(["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/y;
  const out: SecretMatch[] = [];
  for (let from = 0; ; ) {
    word.lastIndex = from;
    const m = word.exec(t);
    if (!m) return out;
    let start = m.index;
    while (start > from && inName(t.charCodeAt(start - 1))) start--;
    while (t.charCodeAt(start) === 45 || t.charCodeAt(start) === 46) start++; // a match starts at a word character
    let end = m.index + m[0].length;
    while (end < t.length && inName(t.charCodeAt(end))) end++;
    rest.lastIndex = end; // the separator starts with no name character, so it follows the whole run
    const v = rest.exec(t);
    if (v) {
      out.push({ start, end: rest.lastIndex, valueStart: end + v[1]!.length, valueEnd: rest.lastIndex });
      end = rest.lastIndex;
    }
    from = end;
  }
}

/** `url-password`: `scheme://user:password@`. */
function urlPasswords(t: string): SecretMatch[] {
  const rest = /([^\s:/@]+:)[^\s@/]+@/y;
  const out: SecretMatch[] = [];
  for (let from = 0; ; ) {
    const i = t.indexOf('://', from);
    if (i < 0) return out;
    const after = i + 3;
    rest.lastIndex = after;
    const v = rest.exec(t);
    if (v) {
      let run = i;
      while (run > from && (inName(t.charCodeAt(run - 1)) ? t.charCodeAt(run - 1) !== 95 : t.charCodeAt(run - 1) === 43)) run--;
      // the first letter of the run that starts a word
      let start = run;
      while (start < i && !(isLetter(t.charCodeAt(start)) && (start === 0 || !/\w/.test(t[start - 1]!)))) start++;
      if (start < i) {
        out.push({ start, end: rest.lastIndex, valueStart: after + v[1]!.length, valueEnd: rest.lastIndex - 1 });
        from = rest.lastIndex;
        continue;
      }
    }
    from = after;
  }
}

/** `jwt`: three runs of word characters joined by dots, the first two starting `eyJ`. */
function jwts(t: string): SecretMatch[] {
  const out: SecretMatch[] = [];
  const runEnd = (i: number): number => {
    while (i < t.length && inWord(t.charCodeAt(i))) i++;
    return i;
  };
  for (let from = 0; ; ) {
    const start = t.indexOf('eyJ', from);
    if (start < 0) return out;
    if (start > 0 && /\w/.test(t[start - 1]!)) {
      from = start + 1;
      continue;
    }
    // the rest of the match does not depend on where in its run the first part starts, and a later start is shorter:
    // the first one that starts a word decides for the run
    const one = runEnd(start + 3);
    from = one;
    if (one - start < 11 || t[one] !== '.' || !t.startsWith('eyJ', one + 1)) continue;
    const two = runEnd(one + 4);
    if (two - one < 12 || t[two] !== '.') continue;
    const end = runEnd(two + 1);
    if (end - two < 9) continue;
    out.push({ start, end, valueStart: start, valueEnd: end });
    from = end;
  }
}

const BY_HAND: Readonly<Record<string, SecretMatcher['find']>> = { 'generic-secret': genericSecrets, 'url-password': urlPasswords, jwt: jwts };

function byRegex(re: RegExp, group: number | undefined): SecretMatcher['find'] {
  return (t) => {
    const out: SecretMatch[] = [];
    re.lastIndex = 0;
    for (let m = re.exec(t); m; m = re.exec(t)) {
      const end = m.index + m[0].length;
      if (group === undefined) out.push({ start: m.index, end, valueStart: m.index, valueEnd: end });
      else {
        // the groups of a rule follow each other from the start of its match
        let at = m.index;
        for (let i = 1; i < group; i++) at += m[i]!.length;
        out.push({ start: m.index, end, valueStart: at, valueEnd: at + m[group]!.length });
      }
      if (m[0] === '') re.lastIndex++;
    }
    return out;
  };
}

/** The table's matchers, one per rule, in its order. Their time grows with the length of the text, not its square. */
export const SECRET_MATCHERS: readonly SecretMatcher[] = Object.freeze(
  compileSecretRules().map((r) => Object.freeze({ kind: r.kind, find: BY_HAND[r.kind] ?? byRegex(r.re, r.group) })),
);

/**
 * The rule kinds that match `text`, each once, in table order. Detection only: nothing is redacted and the
 * matched text is never returned.
 */
export function secretKindsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of SECRET_MATCHERS) if (!out.includes(m.kind) && m.find(text).length > 0) out.push(m.kind);
  return out;
}
