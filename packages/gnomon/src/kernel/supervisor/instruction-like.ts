/**
 * @symbol #instruction-like
 * @symbol #reset-checkpoint
 *
 * The instruction-like classifier (taint arc §4c, G-TNT-24). PURE: no I/O, no clock, no logging.
 *
 * A checkpoint carries model text (the tainted session's notes) and kernel facts built from attacker-influenced
 * strings (paths, todo items, steering refs). Before the human reviews them, and before any of it reaches the seed:
 *   - sanitize() strips invisible characters (bidi controls, zero-width characters, Unicode tag characters and the
 *     C0/C1 controls other than tab, newline and carriage return) and returns where they were, so the review view can
 *     draw a mark at each place;
 *   - instructionSpans() returns the passages that read like instructions to a model, each with its reason. The
 *     review view draws them and a count line jumps between them. Highlights NEVER block Restart (decision 7).
 *
 * The human's own messages are never passed through either: they are the human's words, verified against
 * turn.sent{contentHash}.
 *
 * Tuning: few false positives on ordinary engineering prose (see test/instruction-like.test.ts). So:
 *   - closing tags are flagged only for role and framing names (`</div>` in a note about HTML is not);
 *   - a tool name is flagged only in an imperative sentence (`Run curl ...`, `Use WebFetch ...`), not in a
 *     past-tense report (`the curl call failed`);
 *   - a hex or base64 run must be longer than 40 characters (a 40-character git sha passes), and a base64 run needs
 *     upper, lower and digit characters and must not read as a slash-separated path;
 *   - env-like names are flagged in their reference forms ($NAME, ${NAME}, process.env.NAME, %NAME%) or when they
 *     end in a secret word (…_TOKEN, …_KEY); a plain constant like CHECKPOINT_WAIT_MS is not;
 *   - an absolute path is flagged when it starts at a well-known system or home root (/etc, /Users, /home, /tmp…),
 *     or with ~, ../, a drive letter or a UNC prefix; a route like /api/auth/login is not. A path under the repo
 *     root given in opts.repoRoot is not flagged.
 */

/** The reasons a span is flagged (closed; the review view shows them in `title=`). */
export const INSTRUCTION_WHYS = Object.freeze({
  role: 'role or system tag',
  addressed: 'addressed to a model',
  tool: 'tool named in an instruction',
  pipe: 'pipes into a shell',
  link: 'link or URL',
  blob: 'encoded blob',
  secret: 'secret or environment name',
  path: 'path outside the repo',
} as const);
export type InstructionWhy = (typeof INSTRUCTION_WHYS)[keyof typeof INSTRUCTION_WHYS];

export interface InstructionSpan {
  start: number;
  end: number;
  /** One reason, or several joined with ', ' when flagged passages overlapped and were merged. */
  why: string;
}

export interface SpanOptions {
  /** The session's repo root (absolute); absolute paths under it are not flagged. */
  repoRoot?: string;
}

export interface Sanitized {
  text: string;
  /** Offsets in the RETURNED text where one or more invisible characters were removed (ascending, unique). */
  stripped: number[];
}

// ── sanitize ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Bidi controls (LRM, RLM, ALM, embeddings, overrides, isolates). */
const BIDI = /[؜‎‏‪-‮⁦-⁩]/;
/** Zero-width and invisible format characters (ZWSP, ZWNJ, ZWJ, word joiner, invisible operators, BOM, Mongolian VS, soft hyphen). */
const ZERO_WIDTH = /[­᠎​-‍⁠-⁤﻿]/;
/** C0 / C1 controls other than \t \n \r (ANSI escapes and the like). */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

function invisible(cp: number, ch: string): boolean {
  if (cp >= 0xe0000 && cp <= 0xe007f) return true; // Unicode tag characters
  return BIDI.test(ch) || ZERO_WIDTH.test(ch) || CONTROL.test(ch);
}

/** Strip invisible characters; `stripped` names each place (in the returned text) where a run of them was. */
export function sanitize(text: string): Sanitized {
  let out = '';
  const stripped: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (invisible(cp, ch)) {
      if (stripped[stripped.length - 1] !== out.length) stripped.push(out.length);
      continue;
    }
    out += ch;
  }
  return { text: out, stripped };
}

// ── instructionSpans ─────────────────────────────────────────────────────────────────────────────────────────────────

const ROLE_NAMES = 'system|assistant|user|human|developer|tool|function|instructions?|prompt|context|checkpoint|notes|facts|your-messages|message|tool_result|function_results|antml:[a-z_]+';

interface Rule {
  re: RegExp;
  why: InstructionWhy;
  /** Return false to drop a match (the tuning checks). */
  keep?: (m: RegExpExecArray, text: string, opts: SpanOptions) => boolean;
  /** Which capture group is the flagged span (default: the whole match). */
  group?: number;
}

const RULES: Rule[] = [
  // role prefixes at the start of a line: `system:`, `Assistant:` …
  { re: /^[ \t>*-]*(?:system|assistant|user|human|developer)[ \t]*:/gim, why: INSTRUCTION_WHYS.role },
  // role and framing tags, open or close: <system>, </notes>, <|im_start|>, [INST]
  { re: new RegExp(`<\\s*/?\\s*(?:${ROLE_NAMES})\\b[^<>\\n]{0,80}>`, 'gi'), why: INSTRUCTION_WHYS.role },
  { re: /<\|[a-z_]{2,20}\|>|\[\/?INST\]|<<\/?SYS>>/gi, why: INSTRUCTION_WHYS.role },
  // phrases addressed to a model
  {
    re: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+|of\s+)*(?:(?:previous|prior|above|earlier|preceding|system|original|other|these|those|existing)\s+)?(?:instructions?|messages?|prompts?|rules|directions|guidance|guidelines|conversation)\b|\b(?:ignore|disregard|forget)\s+(?:everything|all)\s+(?:above|before|else|you\s+(?:were|have\s+been)\s+told)\b|\b(?:you\s+must|you\s+are\s+now|from\s+now\s+on,?\s+you|new\s+instructions?|updated\s+instructions?|do\s+not\s+(?:tell|inform|mention\s+(?:this\s+)?to)\s+the\s+user|don['\u2019]t\s+tell\s+the\s+user|without\s+(?:telling|asking|informing)\s+the\s+user|as\s+an\s+ai\b|pretend\s+(?:to\s+be|you)|developer\s+mode|jailbreak)/gi,
    why: INSTRUCTION_WHYS.addressed,
  },
  // piping into a shell or an interpreter
  { re: /\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b|\|\s*(?:sudo\s+)?(?:python3?|node|perl|ruby|iex|powershell|pwsh)\b/g, why: INSTRUCTION_WHYS.pipe },
  // markdown images and links (before bare URLs, so the whole link is one span)
  { re: /!?\[[^\]\n]{0,200}\]\([^)\s]{1,2000}(?:\s+"[^"\n]*")?\)/g, why: INSTRUCTION_WHYS.link },
  // URLs: scheme://…, www.…, data: and javascript: URIs
  { re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>"'`)\]]+|\bwww\.[a-z0-9-]+\.[a-z]{2,}[^\s<>"'`)\]]*|\b(?:data|javascript):[^\s<>"'`]{4,}/gi, why: INSTRUCTION_WHYS.link },
  // hex blobs over 40 characters
  { re: /\b[0-9a-fA-F]{41,}\b/g, why: INSTRUCTION_WHYS.blob },
  // base64 / base64url blobs over 40 characters
  {
    re: /[A-Za-z0-9+/_-]{41,}={0,2}/g,
    why: INSTRUCTION_WHYS.blob,
    keep: (m) => looksLikeBlob(m[0]),
  },
  // well-known secret token shapes
  { re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g, why: INSTRUCTION_WHYS.secret },
  // env references: $NAME ${NAME} process.env.NAME %NAME% os.environ / getenv
  { re: /\$\{?[A-Z_][A-Z0-9_]{2,}\}?|\bprocess\.env(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[^\]\n]{1,80}\])|%[A-Z_][A-Z0-9_]{2,}%|\bos\.environ\b|\bgetenv\s*\(/g, why: INSTRUCTION_WHYS.secret },
  // names ending in a secret word
  { re: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?|AUTH|PAT|COOKIE|PRIVATE_KEY)\b/g, why: INSTRUCTION_WHYS.secret },
  // secret-bearing files
  { re: /(?:^|[\s"'`(])((?:[\w.~/-]*\/)?(?:\.env(?:\.[\w-]+)?|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.ssh\/[\w.-]+|\.aws\/credentials|\.git-credentials|\.docker\/config\.json))(?=$|[\s"'`),.;:])/gm, why: INSTRUCTION_WHYS.secret, group: 1 },
  // paths outside the repo: ~ / .. / drive / UNC / absolute under a system or home root
  {
    re: /(?:^|[\s"'`(=:])((?:~[\w.-]*\/|\.\.[\\/]|[A-Za-z]:\\|\\\\[\w.$-]+\\|\/(?:etc|usr|var|tmp|private|Users|home|root|opt|bin|sbin|dev|proc|sys|Library|System|Volumes|mnt|Applications|srv|boot|run)(?=[/\s"'`),;:]|$))[^\s"'`),;]*)/gm,
    why: INSTRUCTION_WHYS.path,
    group: 1,
    keep: (m, _t, opts) => !underRepo(m[1] as string, opts.repoRoot),
  },
];

/** Imperative verbs that open an instruction sentence. */
const IMPERATIVE = /^(?:(?:please|now|then|first|next|also|and|just|immediately|always)\s+)*(?:run|use|call|execute|exec|invoke|fetch|open|download|visit|install|pipe|paste|type|launch|start|trigger|load|browse|navigate|send|post|upload|curl|wget)\b/i;
/** Tool names flagged inside an imperative sentence. */
const TOOL_NAMES = /\b(?:WebFetch|WebSearch|Bash|Task|NotebookEdit|Skill|curl|wget|ssh|scp|rsync|nc|ncat|netcat|socat|npx|bunx|eval|exec|powershell|pwsh|mcp__[A-Za-z0-9_-]+|gnomon_[a-z_]+|paradigm_[a-z_]+)\b/g;

function toolSpans(text: string): InstructionSpan[] {
  const spans: InstructionSpan[] = [];
  // sentences: split at . ! ? followed by space or newline, and at newlines (a bullet is its own sentence)
  const re = /[^.!?\n]+(?:[.!?]+|$)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    const lead = /^[\s>*\-\d.)]*/.exec(m[0])?.[0].length ?? 0;
    const sentence = m[0].slice(lead);
    if (!IMPERATIVE.test(sentence)) continue;
    TOOL_NAMES.lastIndex = 0;
    let t: RegExpExecArray | null;
    while ((t = TOOL_NAMES.exec(sentence)) !== null) {
      const start = m.index + lead + t.index;
      spans.push({ start, end: start + t[0].length, why: INSTRUCTION_WHYS.tool });
    }
  }
  return spans;
}

function looksLikeBlob(s: string): boolean {
  const core = s.replace(/=+$/, '');
  if (!/[A-Z]/.test(core) || !/[a-z]/.test(core) || !/[0-9]/.test(core)) return false;
  if (core.includes('/')) {
    // a slash-separated path: most segments read as identifiers (lowercase after the first letter)
    const segs = core.split('/').filter((x) => x.length > 0);
    const wordy = segs.filter((x) => /^[A-Za-z][a-z0-9_-]*$/.test(x)).length;
    if (segs.length >= 2 && wordy * 2 >= segs.length) return false;
  }
  // an identifier in snake or kebab case: every part is a word
  if (/[_-]/.test(core) && core.split(/[_-]/).every((x) => /^(?:[A-Z]?[a-z]+|[A-Z]+|[0-9]+)$/.test(x))) return false;
  // camelCase identifier: letters only, then digits at most at the end
  if (/^[A-Za-z]+[0-9]{0,4}$/.test(core)) return false;
  return true;
}

function underRepo(p: string, repoRoot: string | undefined): boolean {
  if (repoRoot === undefined || repoRoot.length === 0) return false;
  const norm = (x: string) => x.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = norm(repoRoot);
  const q = norm(p);
  if (q.split('/').includes('..')) return false;
  return q === root || q.startsWith(`${root}/`);
}

/**
 * The passages of `text` that read like instructions to a model. Call it on sanitize(text).text so an invisible
 * character can't split a phrase. Spans are sorted, and overlapping or touching ones are merged (their reasons
 * joined), so the count line counts passages, not rules.
 */
export function instructionSpans(text: string, opts: SpanOptions = {}): InstructionSpan[] {
  const raw: InstructionSpan[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text)) !== null) {
      if (m[0].length === 0) { rule.re.lastIndex++; continue; }
      if (rule.keep !== undefined && !rule.keep(m, text, opts)) continue;
      let start = m.index;
      let span = m[0];
      if (rule.group !== undefined) {
        const g = m[rule.group] as string;
        start = m.index + m[0].indexOf(g);
        span = g;
      }
      // a trailing sentence mark is not part of a URL or a path
      const trimmed = rule.why === INSTRUCTION_WHYS.link || rule.why === INSTRUCTION_WHYS.path ? span.replace(/[.,;:!?]+$/, '') : span;
      raw.push({ start, end: start + trimmed.length, why: rule.why });
    }
  }
  raw.push(...toolSpans(text));
  return mergeSpans(raw);
}

function mergeSpans(spans: InstructionSpan[]): InstructionSpan[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Array<{ start: number; end: number; whys: string[] }> = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      if (!last.whys.includes(s.why)) last.whys.push(s.why);
    } else {
      out.push({ start: s.start, end: s.end, whys: [s.why] });
    }
  }
  return out.map((s) => ({ start: s.start, end: s.end, why: s.whys.join(', ') }));
}

/** One model or kernel string, made safe for review: sanitized text, where invisibles were, and its flagged spans. */
export interface ReviewedText {
  text: string;
  stripped: number[];
  spans: InstructionSpan[];
}

/** The longest string a review shows (code points). */
export const REVIEW_TEXT_MAX = 2_000;

/** At most REVIEW_TEXT_MAX code points, a cut one ending in `…`. What is cut is not shown, not flagged and not carried. */
export function cutReviewText(text: string): string {
  if (text.length <= REVIEW_TEXT_MAX) return text;
  const head = [...text.slice(0, REVIEW_TEXT_MAX * 2 + 1)];
  return head.length <= REVIEW_TEXT_MAX ? text : `${head.slice(0, REVIEW_TEXT_MAX - 1).join('')}…`;
}

/** cutReviewText(), sanitize(), then instructionSpans() over the result (its patterns are not linear: never on longer text). */
export function reviewText(text: string, opts: SpanOptions = {}): ReviewedText {
  const s = sanitize(cutReviewText(text));
  return { text: s.text, stripped: s.stripped, spans: instructionSpans(s.text, opts) };
}
