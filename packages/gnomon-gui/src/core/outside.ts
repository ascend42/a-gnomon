/**
 * @symbol #gui-outside-ledger
 *
 * #gui-outside-ledger (8.2.4 taint arc C8; Luna's luna-824-taint-wording.md §0, §2–§5, §7b; founder TD-2026-12-01-787
 * and TD-2026-12-01-726). PURE, no DOM. What a session that took in outside text shows about it:
 *
 *   - §0  the one cause table: the phrase (what came in) and the sheet noun, by cause and source.
 *   - §4a the `outside text ▾` key's face and title (it replaced the 8.2.4 chip).
 *   - §4b the ledger group in the session sheet: up to 3 intake rows (time in the gutter), `and N more · Show all`,
 *         what changed (asks, Always, cards), where it went (written, steers) and the choice line.
 *   - §4d the verbs: Show what came in, Rewind to before it came in, Restart from a checkpoint.
 *   - §2  the outside-text card's keys and notes, and its variants (rewind to the start, unavailable, refused).
 *   - §3  the held state's words (rail, sheet head, working key, #turn-say).
 *   - §5  the ◌ mark (rail, steps, the collapsed activity summary).
 *   - §7b the links between a session and the one a reset started (continues / restarted as).
 *
 * The kernel's word is status.runModes.sessions[].outside (the small ledger, validateSessionOutside) and the answer of
 * request.session.outside{hsid} (the full ledger). Display only: nothing here is a capability; the kernel decides.
 * Never amber: outside text raises protection. GUI copy says "outside text", never "taint". Every time is LOCAL.
 */
import { taintConsequence, type RunMode } from '@a-company/gnomon-contracts';
import { localHm } from './clock.js';

/* ── §0 the shared words ───────────────────────────────────────────────────────────────────────────────────────── */

/** One intake's source as the GUI reads it (a status first[] row or a session.intake src); every field optional. */
export interface IntakeSrcView {
  kind?: string;
  host?: string;
  server?: string;
  tool?: string;
  class?: string;
  query?: string;
  plugin?: string;
  skill?: string;
  from?: string;
  path?: string;
  /** 8.2.4 gaps: a Paradigm-id intake (src kind file, via paradigm) names the entry's id, never a path */
  id?: string;
  /** inherited-file (Luna D9 §9): how it was read (Read | Grep | Bash | paradigm | context) and the session that wrote it */
  via?: string;
  fromHsid?: string;
}

/** An intake as the words need it. */
export interface IntakeView {
  cause: string;
  at: string | null;
  src?: IntakeSrcView;
  via?: 'main' | 'subagent' | string;
  subagentType?: string;
  /** the transcript step it came in with, when the kernel names it */
  toolUseId?: string;
  /** the tool that brought it in (`WebFetch`, `mcp__browser__navigate`), when the kernel names it */
  tool?: string;
}

const cleanHost = (h: string | undefined): string | null => (h && h !== 'unknown.invalid' && /^[A-Za-z0-9.-]{1,253}$/.test(h) ? h : null);
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const cleanName = (s: string | undefined): string | null => (s && NAME.test(s) ? s : null);

/** Luna §0: the bash classes' phrase (with or without a host) and sheet noun. */
const BASH_WORDS: Readonly<Record<string, { phrase: (host: string | null) => string; noun: string }>> = Object.freeze({
  'gh-read': { phrase: () => 'text from GitHub through gh', noun: 'gh read' },
  'http-client': { phrase: (h) => (h ? `a download from ${h}` : 'a download'), noun: 'download' },
  'git-remote': { phrase: (h) => (h ? `a repo fetched from ${h}` : 'a repo fetched'), noun: 'git fetch' },
  'pkg-registry': { phrase: (h) => (h ? `package details from ${h}` : 'package details'), noun: 'registry' },
});

/**
 * Luna §0: the phrase (what came in), or null for the causes whose sentence is kept whole (peer-handoff, loop-origin,
 * inherited). The search query never goes in a phrase: it shows only in the ledger row, which only the human reads.
 */
export function causePhrase(cause: string, src: IntakeSrcView = {}): string | null {
  const host = cleanHost(src.host);
  switch (cause) {
    case 'web-fetch':
      return host ? `a web page from ${host}` : 'a web page';
    case 'web-search':
      return 'web search results';
    case 'bash-network': {
      const w = src.class ? BASH_WORDS[src.class] : undefined;
      return w ? w.phrase(host) : host ? `a download from ${host}` : 'a download';
    }
    case 'mcp-outside': {
      const s = cleanName(src.server);
      return s ? `output from the ${s} MCP server` : 'output from an MCP server';
    }
    case 'plugin-skill': {
      const p = cleanName(src.plugin);
      const k = cleanName(src.skill);
      return k && p ? `the ${k} skill from the ${p} plugin` : k ? `the ${k} skill` : 'a plugin’s skill';
    }
    case 'local-tool-result':
      return 'a tool’s output';
    case 'skill-template':
      return 'a skill’s text';
    case 'inherited-file':
      // Luna D9 §9
      if (src.id) return `an entry written after outside text (${src.id})`;
      return src.path ? `a file written after outside text (${src.path})` : 'a file written after outside text';
    case 'peer-handoff':
    case 'loop-origin':
    case 'inherited':
      return null;
    default:
      return 'outside text';
  }
}

/** Luna §0: the ledger's kind column. */
export function causeNoun(cause: string, src: IntakeSrcView = {}): string {
  switch (cause) {
    case 'web-fetch':
      return 'web page';
    case 'web-search':
      return 'web search';
    case 'bash-network':
      return (src.class && BASH_WORDS[src.class]?.noun) || 'download';
    case 'mcp-outside':
      return 'MCP tool';
    case 'plugin-skill':
      return 'plugin skill';
    case 'peer-handoff':
      return 'agent message';
    case 'loop-origin':
      return 'loop start';
    case 'inherited':
      return 'earlier session';
    case 'local-tool-result':
      return 'tool output';
    case 'skill-template':
      return 'skill text';
    case 'inherited-file':
      return src.id ? 'Paradigm entry' : 'file';
    default:
      return 'outside text';
  }
}

/** Plural of a sheet noun for the activity summary (`◌ 2 web pages`, `◌ 1 MCP tool`, `◌ 3 downloads`). */
export function nounCount(noun: string, n: number): string {
  if (n === 1) return `1 ${noun}`;
  const irregular: Record<string, string> = { 'Paradigm entry': 'Paradigm entries', 'web search': 'web searches', 'git fetch': 'git fetches', registry: 'registry reads', 'gh read': 'gh reads', 'outside text': 'outside texts' };
  return `${n} ${irregular[noun] ?? `${noun}s`}`;
}

const subWho = (v: IntakeView): string | null => (v.via === 'subagent' ? (cleanName(v.subagentType) ?? 'a') : null);

/**
 * Luna §0 / §2 / §4c: the cause sentence, no full stop. `This session read <phrase> at <hh:mm>`; from a subagent
 * `This session's Explore subagent read …`; the kept sentences for peer-handoff, loop-origin and inherited.
 */
export function causeSentence(v: IntakeView): string {
  const hm = localHm(v.at);
  const t = hm ? ` at ${hm}` : '';
  if (v.cause === 'loop-origin') return 'A loop started this session';
  if (v.cause === 'inherited') return 'This session continues one that read outside text';
  if (v.cause === 'peer-handoff') {
    const from = v.src?.from && v.src.from.length <= 80 ? v.src.from : 'another agent';
    return `This session took a message from ${from}${t}`;
  }
  const phrase = causePhrase(v.cause, v.src ?? {})!;
  // Luna D9 §9: a file in the starting context was never read by a tool
  if (v.cause === 'inherited-file' && v.src?.via === 'context') return `This session started with ${phrase}`;
  const sub = subWho(v);
  const who = sub === 'a' ? 'One of this session’s subagents' : sub ? `This session’s ${sub} subagent` : 'This session';
  return `${who} read ${phrase}${t}`;
}

/* ── the consequence (Luna §1 and 8.2.4) ───────────────────────────────────────────────────────────────────────── */

export const LOCAL_CAUSES: ReadonlySet<string> = new Set(['local-tool-result', 'skill-template']);
/** S6d (Luna): the local causes' consequence, not run-mode dependent; it stays in the GUI. */
export const LOCAL_CONSEQUENCE = 'Always rules for tools that can’t be undone are paused for the model; your / runs are not affected';
/**
 * Luna 825 S6: the consequence follows the run mode (contracts taintConsequence, the kernel's own function, so the two
 * can't drift): manual S6a, ask and auto-edits S6b, auto-work (paused too) S6c. Local causes keep S6d.
 */
export const consequenceOf = (cause: string, mode: RunMode): string => (LOCAL_CAUSES.has(cause) ? LOCAL_CONSEQUENCE : taintConsequence(mode));
export const STAYS = 'It stays for the rest of this session.';

/* ── the small and full ledgers ────────────────────────────────────────────────────────────────────────────────── */

export interface OutsideSmall {
  since: string | null;
  intakes: number;
  first: IntakeView[];
  cards: number;
  written: number;
  steers: number;
  choice: 'pending' | 'continue' | 'reset' | null;
  rewind: 'available' | 'unavailable' | 'refused';
  rewindWhy: 'off' | 'no-anchor' | 'transcript-changed' | null;
  held: number | null;
  /** #gui-net-guard (D9): the session's no-network state, when the kernel reports it */
  netGuard: 'off' | 'arming' | 'on' | 'failed' | 'unavailable' | null;
  /** #gui-file-review (D9 §8): files written after outside text in the starting context */
  contextMarks: number;
}

export interface OutsideFull {
  intakes: IntakeView[];
  count: number;
  cardsByKind: Record<string, number>;
  written: string[];
  steers: Array<{ kind: string; ref: string }>;
  anchorAt: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 512): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
const nat = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const ISO = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

function srcOf(v: unknown): IntakeSrcView {
  if (!isObj(v)) return {};
  const out: IntakeSrcView = {};
  for (const k of ['kind', 'host', 'server', 'tool', 'class', 'query', 'plugin', 'skill', 'from', 'path', 'id', 'via', 'fromHsid'] as const) {
    const s = str(v[k], k === 'query' ? 512 : 256);
    if (s !== undefined) out[k] = s;
  }
  return out;
}

function intakeOf(r: unknown): IntakeView | null {
  if (!isObj(r) || typeof r.cause !== 'string') return null;
  const src = isObj(r.src) ? srcOf(r.src) : srcOf(r); // a first[] row carries host | server | class flat
  return { cause: r.cause.slice(0, 64), at: ISO(r.at), src, via: r.via === 'subagent' ? 'subagent' : 'main', ...(str(r.subagentType, 64) ? { subagentType: str(r.subagentType, 64)! } : {}), ...(str(r.toolUseId, 128) ? { toolUseId: str(r.toolUseId, 128)! } : {}), ...(str(r.tool, 128) ? { tool: str(r.tool, 128)! } : {}) };
}

/** A small ledger (status sessions[].outside) as the GUI reads it, or null (clean, or not an object). */
export function parseOutsideSmall(v: unknown): OutsideSmall | null {
  if (!isObj(v)) return null;
  const choice = v.choice === 'pending' || v.choice === 'continue' || v.choice === 'reset' ? v.choice : null;
  const rewind = v.rewind === 'available' || v.rewind === 'refused' ? v.rewind : 'unavailable';
  const why = v.rewindWhy === 'off' || v.rewindWhy === 'no-anchor' || v.rewindWhy === 'transcript-changed' ? v.rewindWhy : null;
  return {
    since: ISO(v.since),
    intakes: nat(v.intakes),
    first: Array.isArray(v.first) ? v.first.slice(0, 3).map(intakeOf).filter((x): x is IntakeView => x !== null) : [],
    cards: nat(v.cards),
    written: nat(v.written),
    steers: nat(v.steers),
    choice,
    rewind,
    rewindWhy: rewind === 'available' ? null : why,
    held: (choice === 'pending' || v.netGuard === 'arming') && typeof v.held === 'number' ? nat(v.held) : null,
    netGuard: v.netGuard === 'off' || v.netGuard === 'arming' || v.netGuard === 'on' || v.netGuard === 'failed' || v.netGuard === 'unavailable' ? v.netGuard : null,
    contextMarks: isObj(v.contextMarks) ? nat(v.contextMarks.n) : 0,
  };
}

/** The focused session's small ledger from status (runModes.sessions[], then sessions[] / history[]), or null. */
export function outsideOf(status: unknown, hsid: string | null): OutsideSmall | null {
  if (!hsid || !isObj(status)) return null;
  const rm = isObj(status.runModes) ? status.runModes : {};
  for (const list of [rm.sessions, status.sessions, status.history]) {
    if (!Array.isArray(list)) continue;
    for (const s of list) if (isObj(s) && s.hsid === hsid && isObj(s.outside)) return parseOutsideSmall(s.outside);
  }
  return null;
}

/** request.session.outside's answer as the GUI reads it, or null. */
export function parseOutsideFull(v: unknown): OutsideFull | null {
  if (!isObj(v) || !Array.isArray(v.intakes)) return null;
  const intakes = v.intakes.slice(0, 500).map(intakeOf).filter((x): x is IntakeView => x !== null);
  const cards = isObj(v.cards) && isObj(v.cards.byKind) ? v.cards.byKind : {};
  const byKind: Record<string, number> = {};
  for (const [k, n] of Object.entries(cards)) if (/^[a-z-]{1,24}$/.test(k) && nat(n) > 0) byKind[k] = nat(n);
  const written = Array.isArray(v.written) ? v.written.map((r) => (isObj(r) ? str(r.path, 1024) : str(r, 1024))).filter((x): x is string => !!x) : [];
  const steers = Array.isArray(v.steers) ? v.steers.filter(isObj).map((r) => ({ kind: str(r.kind, 24) ?? 'file', ref: str(r.ref, 256) ?? '' })).filter((r) => r.ref) : [];
  return { intakes, count: Math.max(nat(v.count), intakes.length), cardsByKind: byKind, written: [...new Set(written)], steers, anchorAt: isObj(v.anchor) ? ISO(v.anchor.at) : null };
}

/* ── §4a the key ───────────────────────────────────────────────────────────────────────────────────────────────── */

export const OUTSIDE_KEY_TEXT = 'outside text ▾';
export const OUTSIDE_KEY_NAME = 'outside text';

/**
 * The key's title= (also its aria-describedby): `<cause sentence of the first intake>. <consequence>. It stays …`. The
 * consequence follows the run mode NOW (S6: it repaints on mode rows).
 */
export function outsideKeyTitle(first: IntakeView, mode: RunMode): string {
  return `${causeSentence(first)}. ${consequenceOf(first.cause, mode)}. ${STAYS}`;
}

/* ── §4b the ledger group ──────────────────────────────────────────────────────────────────────────────────────── */

export const SEARCH_CUT = 40;
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Luna §4b: one intake row's source and its title=. */
export function intakeSource(v: IntakeView): { shown: string; title: string } {
  const s = v.src ?? {};
  const host = cleanHost(s.host);
  switch (s.kind ?? kindOfCause(v.cause)) {
    case 'web':
      return { shown: host ?? 'a web page', title: host ?? 'a web page' };
    case 'search':
      return s.query ? { shown: cut(s.query, SEARCH_CUT), title: s.query } : { shown: 'a search', title: 'a search' };
    case 'mcp': {
      const t = [cleanName(s.server) ?? 'an MCP server', ...(cleanName(s.tool) ? [s.tool!] : [])].join(' · ');
      return { shown: t, title: t };
    }
    case 'bash': {
      // Mika 824 S15: no host, nothing after the noun (`gh read`, never `gh read gh`)
      const noun = causeNoun('bash-network', s);
      return { shown: host ?? '', title: `${noun}${host ? ` · ${host}` : ''}` };
    }
    case 'skill': {
      const t = `${cleanName(s.plugin) ?? 'a plugin'}:${cleanName(s.skill) ?? 'a skill'}`;
      return { shown: t, title: t };
    }
    case 'peer':
      return { shown: `from ${cut(s.from ?? 'another agent', 40)}`, title: `from ${s.from ?? 'another agent'}` };
    case 'file':
      if (s.id) return { shown: cut(s.id, 48), title: `Paradigm entry ${s.id}` };
      return { shown: cut(s.path ?? 'a file', 48), title: s.path ?? 'a file' };
    default:
      return { shown: '', title: '' };
  }
}
const kindOfCause = (c: string): string => ({ 'web-fetch': 'web', 'web-search': 'search', 'mcp-outside': 'mcp', 'bash-network': 'bash', 'plugin-skill': 'skill', 'peer-handoff': 'peer', 'inherited-file': 'file' })[c] ?? '';

export type LedgerLine =
  | { kind: 'intake'; index: number; time: string; noun: string; source: string; sourceTitle: string; via: string; name: string; at: string | null }
  | { kind: 'more'; more: number; open: boolean; busy: boolean }
  | { kind: 'line'; label: string; value: string; title?: string; labelTitle?: string; quiet?: string; review?: boolean };

export const LEDGER_LABEL = 'outside text';
export const SHOW_ALL = { closed: 'Show all', open: 'Show fewer', busy: 'Showing…' } as const;
export const WRITTEN_TITLE = 'Written by this session after outside text came in, by Claude’s edits or by commands. Gnomon can’t tell whether the outside text shaped them. Files git ignores aren’t listed.';
/** Luna D9 §6a: the quiet key after the `written` line that opens the review view */
export const WRITTEN_REVIEW = 'Review…';
export const STEERS_TITLE = 'Written after outside text came in, and read by later sessions in this repo.';
export const CARDS_TITLE = 'Cards that asked, or cost more, because of the outside text.';

/** Luna §4b: paths cut (up to 3, then `and N more`). */
export function pathsCut(paths: readonly string[]): string {
  if (paths.length <= 3) return paths.length <= 1 ? (paths[0] ?? '') : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
  return `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`;
}

/** Luna §4b steers: `CLAUDE.md · .purpose (2) · 1 lore entry · 1 decision · MEMORY.md`. */
export function steersWords(steers: ReadonlyArray<{ kind: string; ref: string }>): string {
  const files = new Map<string, number>();
  const ids = new Map<string, number>();
  for (const s of steers) {
    if (s.kind === 'paradigm') {
      const k = /^L-/.test(s.ref) ? 'lore entry' : /^TD-/.test(s.ref) ? 'decision' : /^T-/.test(s.ref) ? 'task' : 'Paradigm entry';
      ids.set(k, (ids.get(k) ?? 0) + 1);
    } else {
      const base = s.ref.split('/').pop() ?? s.ref;
      files.set(base, (files.get(base) ?? 0) + 1);
    }
  }
  const out = [...files].map(([f, n]) => (n > 1 ? `${f} (${n})` : f));
  for (const [k, n] of ids) out.push(n === 1 ? `1 ${k}` : `${n} ${k === 'lore entry' ? 'lore entries' : `${k}s`}`);
  return out.join(' · ');
}

/** cards by kind, in Luna's order and words (`reads`, `checks`, `Always`, `tools`). */
export function cardsWords(total: number, byKind: Readonly<Record<string, number>>): string {
  const words: Array<[string, string, string]> = [['read', 'read', 'reads'], ['check', 'check', 'checks'], ['always', 'Always', 'Always'], ['tool', 'tool', 'tools']];
  const parts = words.filter(([k]) => byKind[k]).map(([k, one, many]) => `${byKind[k]} ${byKind[k] === 1 ? one : many}`);
  return `${total} changed${parts.length ? ` · ${parts.join(', ')}` : ''}`;
}

export interface ChoiceSeen {
  choice: 'continue' | 'rewind' | 'checkpoint';
  /** card = up front (the intake's own permission card); prompt = the outside-text card */
  via: 'card' | 'prompt';
  at: string | null;
  voice?: boolean;
  /** the up-front card's tool (`WebFetch`), when known */
  tool?: string;
}

export interface LedgerOpts {
  full: OutsideFull | null;
  showAll: boolean;
  loading: boolean;
  /** the session's lane: the Always line differs */
  local: boolean;
  /** run mode now (for `asks`): auto-work adds `checks in auto-work`; manual has no read pass to lose */
  runMode: string | null;
  /** the session's taint.choice row, when there is one */
  choiceSeen: ChoiceSeen | null;
  /** a loop's session or an earlier one's: no choice was asked */
  noChoice: boolean;
  /** the first-party Paradigm MCP is on: its reads pass (outside manual) now asks (`Paradigm reads`) */
  paradigmReads?: boolean;
  /** an Always rule on a whole tool (tool scope) is on for this session's repo: it no longer matches (`tools set to Always`) */
  toolAlways?: boolean;
  /** #gui-net-guard (D9 §1): the `network`, `with net` and `refused` lines, placed right after `choice` */
  network?: LedgerLine[];
  /** D9 §9: a session's name by hsid (`written by <name>` on a file intake row) */
  nameOf?: (hsid: string) => string;
  /** D9 §6a: the repo has files waiting for review (the `written` line's quiet Review…) */
  reviewable?: boolean;
}

/** Luna §4b: the group's lines, in order. A line with nothing to say is left out. */
export function ledgerGroup(o: OutsideSmall, x: LedgerOpts): LedgerLine[] {
  const all = x.full && x.showAll ? x.full.intakes : o.first;
  const rows = x.showAll ? all : all.slice(0, 3);
  const out: LedgerLine[] = rows.map((v, index) => {
    const s = intakeSource(v);
    const noun = causeNoun(v.cause, v.src);
    const sub = v.via === 'subagent' ? ` · ${cleanName(v.subagentType) ?? 'a'} subagent` : '';
    const time = localHm(v.at);
    const f = v.cause === 'inherited-file' ? fileVia(v, x.nameOf) : null;
    return { kind: 'intake', index, time, noun, source: s.shown, sourceTitle: f ? f.title : s.title, via: f ? f.via : sub, name: `${noun}${s.shown ? ` ${s.shown}` : ''}${time ? ` at ${time}` : ''}, show what came in`, at: v.at };
  });
  const total = Math.max(o.intakes, x.full?.count ?? 0, o.first.length);
  if (total > Math.min(3, rows.length) && (total > 3 || rows.length < total)) {
    const open = x.showAll && !!x.full;
    out.push({ kind: 'more', more: Math.max(0, total - rows.length), open, busy: x.loading });
  }
  const asks: string[] = [];
  // Luna D9 §1b: at no network, the Paradigm read pass and the auto-work check pass come back and leave the list
  const noNet = o.netGuard === 'on';
  if (!x.local) {
    if (x.runMode === 'auto-work' && !noNet) asks.push('checks in auto-work');
    if (x.runMode && x.runMode !== 'manual') asks.push('reads outside this folder');
    // Luna 824 §4b: the first-party read pass runs where the outside-read pass does (not in manual); tool-scope Always
    // rules never match on a session with outside text (Aegis 8.2.4 H3), in any mode
    if (x.runMode && x.runMode !== 'manual' && x.paradigmReads && !noNet) asks.push('Paradigm reads');
    if (x.toolAlways) asks.push('tools set to Always');
  }
  if (asks.length) out.push({ kind: 'line', label: 'asks', value: asks.join(' · ') });
  out.push({ kind: 'line', label: 'Always', value: x.local ? 'tools that can’t be undone are paused for the model' : 'Touch ID or your password' });
  const cardsTotal = Math.max(o.cards, x.full ? Object.values(x.full.cardsByKind).reduce((a, b) => a + b, 0) : 0);
  if (cardsTotal > 0) out.push({ kind: 'line', label: 'cards', value: cardsWords(cardsTotal, x.full?.cardsByKind ?? {}), title: CARDS_TITLE });
  const rv = x.reviewable ? { review: true } : {};
  if (x.full?.written.length) out.push({ kind: 'line', label: 'written', value: pathsCut(x.full.written), title: x.full.written.join('\n'), labelTitle: WRITTEN_TITLE, ...rv });
  else if (o.written > 0) out.push({ kind: 'line', label: 'written', value: `${o.written} ${o.written === 1 ? 'file' : 'files'}`, labelTitle: WRITTEN_TITLE, ...rv });
  if (x.full?.steers.length) out.push({ kind: 'line', label: 'steers', value: steersWords(x.full.steers), labelTitle: STEERS_TITLE });
  else if (o.steers > 0) out.push({ kind: 'line', label: 'steers', value: `${o.steers} ${o.steers === 1 ? 'write' : 'writes'}`, labelTitle: STEERS_TITLE });
  const c = choiceLine(o, x);
  if (c) out.push({ kind: 'line', label: 'choice', value: c });
  if (x.network?.length) out.push(...x.network);
  return out;
}

/** Luna D9 §9: a file intake row's tail (`· written by <name>` or `· at start`) and its title. */
function fileVia(v: IntakeView, nameOf?: (hsid: string) => string): { via: string; title: string } {
  const s = v.src ?? {};
  const name = s.fromHsid && nameOf ? nameOf(s.fromHsid) : null;
  const how = s.via === 'Read' || s.via === 'Grep' ? s.via : s.via === 'Bash' ? 'a command' : s.via === 'paradigm' ? 'Paradigm' : null;
  const hm = localHm(v.at);
  const what = s.id ? 'an entry written after outside text' : 'a file written after outside text';
  const title = `${what}${name ? `, by ${name}` : ''}${s.via === 'context' ? '; in this session’s starting context' : `; read here${hm ? ` at ${hm}` : ''}${how ? ` with ${how}` : ''}`}`;
  return { via: s.via === 'context' ? ' · at start' : name ? ` · written by ${name}` : '', title };
}

/** Luna §4b: the choice line, or null (a loop's session or an earlier one's: no choice was asked). */
export function choiceLine(o: OutsideSmall, x: Pick<LedgerOpts, 'choiceSeen' | 'noChoice'>): string | null {
  if (o.choice === 'pending') return 'waiting for your choice · Claude’s tool requests wait';
  if (x.noChoice) return null;
  const c = x.choiceSeen;
  if (!c) return o.choice === 'continue' ? 'continued' : o.choice === 'reset' ? 'restarting' : null;
  const hm = localHm(c.at);
  if (c.choice !== 'continue') return `${c.choice === 'rewind' ? 'rewound' : 'restarting from a checkpoint'}${hm ? ` ${hm}` : ''}`;
  if (c.via === 'card') return `continued${hm ? ` ${hm}` : ''} · when you allowed the ${c.tool ?? 'first'} card`;
  return `continued${hm ? ` ${hm}` : ''} · by ${c.voice ? 'voice' : 'you'}`;
}

/** A taint.choice row (kernel principal only) as a ChoiceSeen, or null. */
export function choiceRowOf(r: { kind: string; payload?: unknown; at?: string; principal?: string }): ChoiceSeen | null {
  if (r.kind !== 'taint.choice' || (r.principal !== undefined && !/^p:[0-9a-z]{8}\/kernel$/.test(r.principal))) return null;
  const p = isObj(r.payload) ? r.payload : {};
  const choice = p.choice === 'continue' || p.choice === 'rewind' || p.choice === 'checkpoint' ? p.choice : null;
  if (!choice) return null;
  return { choice, via: p.via === 'card' ? 'card' : 'prompt', at: ISO(r.at), ...(p.voice === true || p.by === 'voice' ? { voice: true } : {}), ...(str(p.tool, 64) ? { tool: str(p.tool, 64)! } : {}) };
}

/* ── §4d the verbs ─────────────────────────────────────────────────────────────────────────────────────────────── */

export type OutsideVerbId = 'outside-show' | 'outside-rewind' | 'outside-checkpoint';
export interface OutsideVerb {
  id: OutsideVerbId;
  name: string;
  note: string;
  /** S9d: the note's whole thought (title=) */
  long?: string;
  disabled?: boolean;
}

/**
 * Mika 824 S9 (luna 825, Mika's ruling): the rewind note's face, one line at 300px, the same three forms on the
 * outside-text card, the failed-restart card and the session sheet. `before` is the local hh:mm of the last row before
 * the outside text, or ''.
 */
export function rewindNote(before: string, atStart: boolean): string {
  if (atStart) return 'back to the start · files stay';
  return before ? `back to ${before} · files stay as they are` : 'back to before it · files stay';
}
/** S9d: the note's whole thought, in title= (the face line stays short). */
export function rewindLong(before: string, atStart: boolean): string {
  const from = atStart ? 'with your first message in the composer' : before ? `from just before ${before}` : 'from just before the outside text came in';
  return `Starts a new session ${from}. Your files stay as they are.`;
}

/** Luna §2's table, after `Rewind isn't available here: ` (and in the sheet after `isn't available here: `). */
export function rewindWhyWords(why: OutsideSmall['rewindWhy'], since: string | null): string {
  if (why === 'off') return 'this Claude Code can’t start a conversation partway';
  if (why === 'transcript-changed') {
    const hm = localHm(since);
    return hm ? `the saved conversation changed after ${hm}` : 'the saved conversation changed after the outside text came in';
  }
  return 'Gnomon didn’t record where the outside text began';
}

export interface VerbOpts {
  live: boolean;
  /** the session ended or was restarted (founder: Rewind and Restart are offered on an ended session too) */
  restarted: boolean;
  /** the first intake's step is on the page */
  stepFound: boolean;
  /** the local time of the last row before the first intake (`back to 14:05`), or '' */
  before: string;
  /** the anchor is the session start (rewind to the start) */
  atStart: boolean;
}

/**
 * Luna §4d (founder ruling 2026-12-01: an ended session also offers Rewind and Restart from a checkpoint; a session a
 * reset already replaced does not). While a choice waits the reset verbs decide the waiting card.
 */
export function outsideVerbs(o: OutsideSmall, x: VerbOpts): OutsideVerb[] {
  const firstHm = localHm(o.first[0]?.at ?? o.since);
  const out: OutsideVerb[] = [{ id: 'outside-show', name: 'Show what came in', note: x.stepFound ? `opens the ${firstHm || 'first'} step` : 'that step isn’t on this page any more', ...(x.stepFound ? {} : { disabled: true }) }];
  if (x.restarted) return out;
  if (o.rewind === 'available') out.push({ id: 'outside-rewind', name: x.atStart ? 'Rewind to the start' : 'Rewind to before it came in', note: rewindNote(x.before, x.atStart), long: rewindLong(x.before, x.atStart) });
  else out.push({ id: 'outside-rewind', name: 'Rewind to before it came in', note: `isn’t available here: ${rewindWhyWords(o.rewindWhy, o.since)}`, disabled: true });
  out.push({ id: 'outside-checkpoint', name: 'Restart from a checkpoint', note: 'you read and edit Claude’s notes first' });
  return out;
}

/* ── §2 the outside-text card ──────────────────────────────────────────────────────────────────────────────────── */

export const OUTSIDE_CARD = Object.freeze({
  continue: 'Continue',
  group: 'or start again without it:',
  rewind: 'Rewind to before it came in',
  rewindStart: 'Rewind to the start',
  checkpoint: 'Restart from a checkpoint',
  checkpointNote: 'Claude writes notes on the work · you read and edit them first',
  voiceTag: 'Continue only',
  busy: { continue: 'Continuing…', rewind: 'Rewinding…', checkpoint: 'Writing the checkpoint…' } as Readonly<Record<string, string>>,
  stamp: { continue: 'CONTINUED', rewind: 'REWOUND', checkpoint: 'RESTARTING' } as Readonly<Record<string, string>>,
});

export interface OutsideCardKey {
  decision: 'continue' | 'rewind' | 'checkpoint';
  text: string;
  name: string;
  note: string | null;
  /** S9d: the note's whole thought (title=) */
  long?: string;
  pri: boolean;
}

/**
 * Luna §2: the card's keys (Continue primary; the two reset choices always in view, never folded) from the verified
 * decisions. Rewind left out ⇒ one `Rewind isn't available here: <why>.` line in its row (`rewindGone`).
 */
export function outsideCardKeys(decisions: readonly string[], o: { at: string | null; before: string; atStart: boolean; rewindWhy: OutsideSmall['rewindWhy']; since: string | null }): { keys: OutsideCardKey[]; rewindGone: string | null } {
  const hm = localHm(o.at);
  const keys: OutsideCardKey[] = [];
  if (decisions.includes('continue')) keys.push({ decision: 'continue', text: OUTSIDE_CARD.continue, name: 'Continue with the outside text', note: null, pri: true });
  let rewindGone: string | null = null;
  if (decisions.includes('rewind')) {
    keys.push(o.atStart
      ? { decision: 'rewind', text: OUTSIDE_CARD.rewindStart, name: 'Rewind to the start', note: rewindNote('', true), long: rewindLong('', true), pri: false }
      : { decision: 'rewind', text: OUTSIDE_CARD.rewind, name: hm ? `Rewind to before ${hm}` : OUTSIDE_CARD.rewind, note: rewindNote(o.before, false), long: rewindLong(o.before, false) /* Mika 824 S9: one line at 300px */, pri: false });
  } else rewindGone = `Rewind isn’t available here: ${rewindWhyWords(o.rewindWhy, o.since ?? o.at)}.`;
  if (decisions.includes('checkpoint')) keys.push({ decision: 'checkpoint', text: OUTSIDE_CARD.checkpoint, name: OUTSIDE_CARD.checkpoint, note: OUTSIDE_CARD.checkpointNote, pri: false });
  return { keys, rewindGone };
}

/** Luna §2 refused variant: the first body line and its next step, when the last rewind was refused. */
export function rewindRefusedLines(at: string | null): string[] {
  const hm = localHm(at);
  return [`Rewind didn’t run: the saved conversation changed after ${hm || 'the outside text came in'}, so Gnomon can’t tell what a rewind would bring back.`, 'next: Restart from a checkpoint, or Continue.'];
}

/** Luna §2: the raised line `raised 14:06 · 2 requests waiting` (no count at zero). */
export function outsideRaised(at: string | null, held: number | null): string {
  const hm = localHm(at);
  const n = held ?? 0;
  return `${hm ? `raised ${hm}` : 'raised'}${n > 0 ? ` · ${n} ${n === 1 ? 'request' : 'requests'} waiting` : ''}`;
}

/* ── §3 the held state ─────────────────────────────────────────────────────────────────────────────────────────── */

export const HELD = Object.freeze({
  railNote: 'needs you',
  railTitle: (hm: string) => `outside text since ${hm} · waiting for your choice: continue, rewind or restart`,
  sheetState: 'waiting for your choice',
  working: 'waiting for your choice · outside text',
  workingTitle: 'Claude’s tool requests wait until you choose on the outside text card.',
  say: 'Claude is waiting for your choice on the outside text card.',
  stepTail: ' · held for your choice',
  resetTail: ' · not run: restarting',
});

/** Luna §3: the transcript note on Continue. */
export function continuedNote(at: string | null, voice: boolean): string {
  const hm = localHm(at);
  return `You continued${voice ? ' by voice' : ''}${hm ? ` at ${hm}` : ''}. The stricter rules stay for the rest of this session.`;
}

/* ── §5 the ◌ mark ─────────────────────────────────────────────────────────────────────────────────────────────── */

export const MARK = '◌';
export const MARK_STEP_TITLE = 'outside text came in with this step';

/** Luna §5: the rail's ◌ (before the state note, live and past) and its title / accessible tail. */
export function railMark(o: OutsideSmall | null, sinceFallback: string | null = null): { mark: string; title: string; name: string; held: boolean } | null {
  if (!o) return null;
  const hm = localHm(o.since ?? sinceFallback);
  const since = `outside text since ${hm || 'earlier'}`;
  const held = o.choice === 'pending';
  return { mark: MARK, title: held ? HELD.railTitle(hm || 'earlier') : since, name: `, ${since}`, held };
}

/** Luna §5: the collapsed activity summary's intake part (`◌ 2 web pages`, nouns in first-seen order). */
export function intakeSummary(intakes: ReadonlyArray<Pick<IntakeView, 'cause' | 'src'>>): string {
  const counts = new Map<string, number>();
  for (const v of intakes) {
    const n = causeNoun(v.cause, v.src);
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return [...counts].map(([n, c]) => `${MARK} ${nounCount(n, c)}`).join(' · ');
}

/** A session.intake row (kernel principal only) as an intake, or null. */
export function intakeRowOf(r: { kind: string; payload?: unknown; at?: string; principal?: string }): IntakeView | null {
  if (r.kind !== 'session.intake' || (r.principal !== undefined && !/^p:[0-9a-z]{8}\/kernel$/.test(r.principal))) return null;
  const v = intakeOf({ ...(isObj(r.payload) ? r.payload : {}), at: isObj(r.payload) && typeof r.payload.at === 'string' ? r.payload.at : r.at });
  return v;
}

/* ── §7b the links between sessions ────────────────────────────────────────────────────────────────────────────── */

export const LINK_CUT = 32;
export interface ResetLinks {
  /** this session replaced another (session.open.resetFrom) */
  from: { hsid: string; via: 'rewind' | 'checkpoint' } | null;
  /** a reset replaced this session (session.reset{fromHsid: this}) */
  to: { hsid: string; via: 'rewind' | 'checkpoint'; at: string | null } | null;
}

/** The session's links from its rows (session.open{resetFrom}) and every session.reset row (kernel principal only). */
export function resetLinksOf(hsid: string, own: ReadonlyArray<{ kind: string; payload?: unknown; principal?: string }>, resets: ReadonlyArray<{ kind: string; payload?: unknown; at?: string; principal?: string; session?: string }>): ResetLinks {
  const kernel = (p?: string): boolean => p === undefined || /^p:[0-9a-z]{8}\/kernel$/.test(p);
  const via = (v: unknown): 'rewind' | 'checkpoint' | null => (v === 'rewind' || v === 'checkpoint' ? v : null);
  let from: ResetLinks['from'] = null;
  for (const r of own) {
    if (r.kind !== 'session.open' || !kernel(r.principal) || !isObj(r.payload) || !isObj(r.payload.resetFrom)) continue;
    const rf = r.payload.resetFrom;
    if (typeof rf.hsid === 'string' && via(rf.via)) from = { hsid: rf.hsid, via: via(rf.via)! };
  }
  if (!from) {
    for (const r of resets) if (r.kind === 'session.reset' && kernel(r.principal) && isObj(r.payload) && r.payload.toHsid === hsid && typeof r.payload.fromHsid === 'string' && via(r.payload.via)) from = { hsid: r.payload.fromHsid, via: via(r.payload.via)! };
  }
  let to: ResetLinks['to'] = null;
  // Mika 824 M2: the new session's open row names this one in resetFrom (the kernel writes it on the NEW session's scope)
  for (const r of resets) {
    if (r.kind !== 'session.open' || !kernel(r.principal) || !isObj(r.payload) || !isObj(r.payload.resetFrom)) continue;
    const rf = r.payload.resetFrom;
    const toHsid = typeof r.session === 'string' ? r.session : typeof r.payload.hsid === 'string' ? r.payload.hsid : null;
    if (rf.hsid === hsid && toHsid && toHsid !== hsid && via(rf.via)) to = { hsid: toHsid, via: via(rf.via)!, at: ISO(r.at) };
  }
  for (const r of resets) if (r.kind === 'session.reset' && kernel(r.principal) && isObj(r.payload) && r.payload.fromHsid === hsid && typeof r.payload.toHsid === 'string' && via(r.payload.via)) to = { hsid: r.payload.toHsid, via: via(r.payload.via)!, at: ISO(r.at) };
  return { from, to };
}

const nameCut = (name: string): string => (name.length > LINK_CUT ? `${name.slice(0, LINK_CUT - 1)}…` : name);

/** Luna §7b: the chat head meta's link (`· continues <name>` / `· restarted as <name>`), the name cut at 32ch. */
export function headLink(l: ResetLinks, nameOf: (hsid: string) => string): { lead: string; name: string; title: string; hsid: string } | null {
  if (l.to) return { lead: ' · restarted as ', name: nameCut(nameOf(l.to.hsid)), title: nameOf(l.to.hsid), hsid: l.to.hsid };
  if (l.from) return { lead: ' · continues ', name: nameCut(nameOf(l.from.hsid)), title: nameOf(l.from.hsid), hsid: l.from.hsid };
  return null;
}

/** One link note in parts: the words before the name, the name (a quiet in-text key that opens `hsid`), the words after. */
export interface LinkNote {
  before: string;
  name: string;
  title: string;
  after: string;
  hsid: string;
}

/** Luna §7b: the transcript notes in parts (the old session's last, the new one's first), so the name can be a key. */
export function linkNoteParts(l: ResetLinks, nameOf: (hsid: string) => string, anchorAt: string | null): { first: LinkNote | null; last: LinkNote | null } {
  const first: LinkNote | null = l.from
    ? { before: 'Continues ', name: nameCut(nameOf(l.from.hsid)), title: nameOf(l.from.hsid), after: l.from.via === 'rewind' ? ` from before ${localHm(anchorAt) || 'the outside text came in'} · without the outside text.` : ' from a checkpoint you reviewed · without the outside text.', hsid: l.from.hsid }
    : null;
  const last: LinkNote | null = l.to ? { before: `Restarted${localHm(l.to.at) ? ` at ${localHm(l.to.at)}` : ''} as `, name: nameCut(nameOf(l.to.hsid)), title: nameOf(l.to.hsid), after: ', without the outside text. This session has stopped.', hsid: l.to.hsid } : null;
  return { first, last };
}

/** Luna §7b: the transcript notes (the old session's last, the new one's first), as text. */
export function linkNotes(l: ResetLinks, nameOf: (hsid: string) => string, anchorAt: string | null): { first: string | null; last: string | null } {
  const p = linkNoteParts(l, nameOf, anchorAt);
  const text = (n: LinkNote | null): string | null => (n ? `${n.before}${n.name}${n.after}` : null);
  return { first: text(p.first), last: text(p.last) };
}

/** Luna §7b: the session sheet's readout line (`restarted  <name>` or `from  <name> · rewound|checkpoint`). */
export function linkSheetLine(l: ResetLinks, nameOf: (hsid: string) => string): { label: string; value: string; title: string; quiet?: string; hsid: string } | null {
  if (l.to) return { label: 'restarted', value: nameCut(nameOf(l.to.hsid)), title: nameOf(l.to.hsid), hsid: l.to.hsid };
  if (l.from) return { label: 'from', value: nameCut(nameOf(l.from.hsid)), title: nameOf(l.from.hsid), quiet: l.from.via === 'rewind' ? ' · rewound' : ' · checkpoint', hsid: l.from.hsid };
  return null;
}

/** Luna §7b: the rail note of a session a reset replaced. */
export const RESTARTED_NOTE = 'restarted';

/**
 * Luna §5: which transcript tool lines an intake came in with. Display only: the tool line whose name is the intake's
 * tool, the latest at or before the intake's time and not taken by another intake (the kernel writes the intake row
 * when the result arrives, after the call). An intake with no tool marks nothing. Returns item key → intake.
 */
export function markIntakeItems(items: ReadonlyArray<{ key: string; role: string; text: string; at?: string }>, intakes: readonly IntakeView[]): Map<string, IntakeView> {
  const out = new Map<string, IntakeView>();
  const tools = items.filter((i) => i.role === 'tool');
  for (const v of intakes) {
    if (!v.tool) continue;
    const t = v.at ? Date.parse(v.at) : Infinity;
    let best: string | null = null;
    for (const i of tools) {
      if (out.has(i.key) || (i.text.split(' · ')[0] ?? '') !== v.tool) continue;
      const it = i.at ? Date.parse(i.at) : NaN;
      if (Number.isFinite(it) && it > t) break;
      best = i.key;
    }
    if (best) out.set(best, v);
  }
  return out;
}

/* ── §7a after a rewind: the divider, the since note, the earlier history (C7: rewind.since) ─────────────────────── */

const txt = (v: unknown): string => (typeof v === 'string' ? v : isObj(v) && typeof v.text === 'string' ? v.text : '');
const more = (n: unknown): string => (nat(n) ? ` and ${nat(n)} more` : '');

/** A piece of a since-note line; `why` marks a flagged item (the kernel's #instruction-like spans, their reasons). */
export interface SincePart {
  text: string;
  why?: string;
}
export interface SinceLine {
  label: string;
  /** the line as text (the parts joined) */
  value: string;
  parts: SincePart[];
}
/** A kernel ReviewedText's reasons when it was flagged (its spans), joined; undefined when it was not. */
const whyOf = (v: unknown): string | undefined => {
  if (!isObj(v) || !Array.isArray(v.spans) || v.spans.length === 0) return undefined;
  const whys = [...new Set(v.spans.filter(isObj).map((x) => (typeof x.why === 'string' ? x.why.slice(0, 64) : '')).filter(Boolean))];
  return whys.length ? whys.join(', ') : 'reads like instructions';
};
const part = (text: string, why?: string): SincePart => (why ? { text, why } : { text });
/** items joined by `sep`, then `and N more` (N = the items past `max` plus the kernel's own count past its cap) */
function joinParts(items: SincePart[][], max: number, sep: string, extra: number, last?: string): SincePart[] {
  const shown = items.slice(0, max);
  const n = items.length - shown.length + extra;
  const out: SincePart[] = [];
  shown.forEach((it, i) => {
    if (i > 0) out.push(part(last !== undefined && i === shown.length - 1 && n === 0 ? last : sep));
    out.push(...it);
  });
  if (n > 0) out.push(part(last !== undefined ? ` and ${n} more` : `${sep}and ${n} more`));
  return out;
}
const line = (label: string, parts: SincePart[]): SinceLine => {
  // neighbouring plain parts merge (a flagged item stays its own part)
  const merged: SincePart[] = [];
  for (const p of parts) {
    if (!p.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && !prev.why && !p.why) prev.text += p.text;
    else merged.push({ ...p });
  }
  return { label, value: merged.map((p) => p.text).join(''), parts: merged };
};

/**
 * A kernel rewind.since row as the divider and the since note's lines (Luna 824 §7a: a `dl`; a line with nothing to
 * say is left out). Each flagged item (its ReviewedText has spans) is its own part with its reasons, for the corner-tick
 * mark; a Paradigm id is counted, so a flagged one marks the Paradigm words.
 */
export function sinceNoteOf(r: { kind: string; payload?: unknown; principal?: string }): { fromHsid: string; anchor: string | null; anchorAt: string | null; divider: string; head: string; lines: SinceLine[]; flagged: number; tail: string } | null {
  if (r.kind !== 'rewind.since' || (r.principal !== undefined && !/^p:[0-9a-z]{8}\/kernel$/.test(r.principal)) || !isObj(r.payload)) return null;
  const p = r.payload;
  if (typeof p.fromHsid !== 'string') return null;
  const anchorAt = ISO(p.anchorAt);
  const hm = localHm(anchorAt);
  const n = isObj(p.note) ? p.note : {};
  const arr = (k: string): Record<string, unknown>[] => (Array.isArray(n[k]) ? (n[k] as unknown[]).filter(isObj) : []);
  const lines: SinceLine[] = [];
  const files = arr('files').map((f) => [part(txt(f.path), whyOf(f.path)), part(typeof f.added === 'number' ? ` +${f.added} −${nat(f.removed)}` : f.untracked ? ' new file' : '')]);
  if (files.length) lines.push(line('files', [...joinParts(files, 3, ', ', nat(n.filesMore), ' and '), part(' · not undone')]));
  const commits = arr('commits').map((c) => [part(`${txt(c.sha)} `), part(txt(c.subject), whyOf(c.subject))]);
  if (commits.length) lines.push(line('commits', joinParts(commits, 3, ' · ', nat(n.commitsMore))));
  const cmds = arr('commands').map((c) => [part(txt(c.text), whyOf(c.text))]);
  if (cmds.length) lines.push(line('commands', joinParts(cmds, 2, ' · ', nat(n.commandsMore))));
  const par = arr('paradigm').map((x) => ({ id: txt(x.id), why: whyOf(x.id) })).filter((x) => x.id);
  if (par.length) {
    const why = [...new Set(par.map((x) => x.why).filter((x): x is string => !!x))].join(', ');
    lines.push(line('Paradigm', [part(steersWords(par.map((x) => ({ kind: 'paradigm', ref: x.id }))), why || undefined), part(more(n.paradigmMore))]));
  }
  if (nat(n.cards)) lines.push(line('cards', [part(`${nat(n.cards)} decided`)]));
  const flagged = nat(p.flagged);
  return {
    fromHsid: p.fromHsid,
    anchor: typeof p.anchor === 'string' ? p.anchor : null,
    anchorAt,
    divider: `rewound to before ${hm || 'the outside text came in'} · the outside text and everything after it are left out`,
    head: `since ${hm || 'then'}, in the earlier session`,
    lines,
    flagged,
    tail: 'Claude sees this list with your next message.',
  };
}

/** Luna §7a: the since note's count of flagged items (`2 passages read like instructions`), or null at 0. */
export const sinceFlaggedLine = (n: number): string | null => (n > 0 ? `${n} ${n === 1 ? 'passage reads' : 'passages read'} like instructions` : null);

/** The earlier session's rows shown above the divider: its turn.event rows up to and including the anchor's uuid. */
export function earlierRows<R extends { kind: string; payload?: unknown }>(rows: readonly R[], anchor: string | null): R[] {
  if (!anchor) return [];
  const out: R[] = [];
  for (const r of rows) {
    if (r.kind !== 'turn.event') continue;
    out.push(r);
    const p = isObj(r.payload) ? r.payload : {};
    const line = typeof p.line === 'string' ? p.line : '';
    if (p.uuid === anchor || (isObj(p.event) && p.event.uuid === anchor) || line.includes(`"uuid":"${anchor}"`)) return out;
  }
  return out; // the anchor was not found: everything the log holds (the kernel froze it before the intake)
}
