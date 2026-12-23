/**
 * @symbol #intake
 * @symbol #session-taint
 * #intake (8.2.4 taint arc, arky-plan §1, §3b, §5; G-TNT-14): the pure half of the one intake entry point. The
 * supervisor's `#intake(s, cause, src)` marks the taint (taint.ts markTaint, synchronous), writes one `session.intake`
 * row per intake with the source this file extracts, freezes the rewind anchor at the first intake, and leaves the
 * outside-text choice hook (C5).
 *
 * What lives here:
 *   - source extraction: a web page is its host and a hash of its URL (never the URL, never page text); a search is
 *     its query (control characters and URLs taken out, capped) and the query's hash;
 *   - ChainTracker: the main chain's message uuids and a rolling chainDigest, each tool_use id mapped to the main-chain
 *     message just before the assistant message that carried it (a subagent's tool_use maps through its
 *     parent_tool_use_id to the Agent/Task call, whose input names the subagent_type: probe p-taint-sources d);
 *   - the ledger: the small status shape (status.runModes.sessions[].outside, validateSessionOutside) and the full
 *     ledger request.session.outside returns, folded from the same rows so it survives a kernel restart.
 */
import { createHash } from 'node:crypto';
import { canonicalJson, GIT_VERB_HOST_PATTERN, INTAKE_QUERY_MAX, OUTSIDE_FIRST_MAX, type IntakeSrcKind, type NetClass, type TaintCause } from '@a-company/gnomon-contracts';

const sha = (s: string): string => `sha256:${createHash('sha256').update(s).digest('hex')}`;

/* ── sources (session.intake{src}, closed by kind) ─────────────────────────────────────────────────────────────── */

export type IntakeSrc =
  | { kind: 'web'; host: string; urlHash: string }
  | { kind: 'search'; queryHash: string; query: string }
  | { kind: 'mcp'; server: string; tool: string }
  | { kind: 'bash'; class: NetClass; host?: string }
  | { kind: 'skill'; plugin: string; skill: string }
  | { kind: 'peer'; from: string }
  // #file-marks (8.2.4 D4): a read of a live mark — the mark's repo, repo-relative path and hash, how it was read, the writer
  | { kind: 'file'; repo: string; path: string; markHash: string; via: 'Read' | 'Grep' | 'Bash' | 'paradigm' | 'context'; fromHsid?: string }
  // 8.2.4 gaps: a read that named a live tainted Paradigm entry (no path or hash; op and id, as paradigm.reviewed names it)
  | { kind: 'file'; repo: string; op: string; id: string; via: 'paradigm'; fromHsid?: string };

/** A URL that has no host the contract accepts (an IPv6 literal, a bad URL) is named by this reserved host (RFC 2606). */
export const UNKNOWN_HOST = 'unknown.invalid';

/** The host of `raw` (lowercase DNS name or IPv4), or null. Never the path, query or credentials. */
export function hostOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return GIT_VERB_HOST_PATTERN.test(h) ? h : null;
  } catch {
    return null;
  }
}

/** A WebFetch input's source: the host and a hash of the URL (the full URL stays in the transcript). */
export function webSrcOf(input: unknown): IntakeSrc {
  const url = input !== null && typeof input === 'object' ? (input as Record<string, unknown>).url : undefined;
  const u = typeof url === 'string' ? url : '';
  return { kind: 'web', host: hostOf(u) ?? UNKNOWN_HOST, urlHash: sha(u) };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/**
 * A WebSearch input's source: the query (no control characters, no word with a `://`, at most INTAKE_QUERY_MAX UTF-16
 * units, the contract's count) and the raw query's hash. The query is the agent's and has no length limit: every step is
 * linear.
 */
export function searchSrcOf(input: unknown): IntakeSrc {
  const q = input !== null && typeof input === 'object' ? (input as Record<string, unknown>).query : undefined;
  const raw = typeof q === 'string' ? q : '';
  let shown = raw.replace(CONTROL, ' ').replace(/\S+/g, (word) => (word.includes('://') ? '<url>' : word)).replace(/\s+/g, ' ').trim();
  if (shown.length > INTAKE_QUERY_MAX) shown = `${shown.slice(0, INTAKE_QUERY_MAX - 1).replace(/[\ud800-\udbff]$/, '')}…`; // never half a pair
  return { kind: 'search', queryHash: sha(raw), query: shown || '(empty)' };
}

/** The source of a built-in web tool's call (WebFetch, WebSearch), from its tool_use input. */
export function webToolSrcOf(tool: string, input: unknown): IntakeSrc | null {
  if (tool === 'WebFetch') return webSrcOf(input);
  if (tool === 'WebSearch') return searchSrcOf(input);
  return null;
}

/* ── the chain (arky-plan §3b: anchor tracking, record only) ───────────────────────────────────────────────────── */

/** The digest before any main-chain line: sha256 of nothing. */
export const CHAIN_GENESIS = sha('');

/** One chain step: sha256(prev || canonical(message.content)). C7 recomputes it from the transcript with this. */
export function chainStep(prev: string, content: unknown): string {
  let c: string;
  try {
    c = canonicalJson(content ?? null);
  } catch {
    c = JSON.stringify(content ?? null) ?? 'null';
  }
  return sha(prev + c);
}

/** A clean point: the main-chain message (absent: the session start), the digest through it, and the turn. */
export interface ChainPoint {
  messageUuid?: string;
  chainDigest: string;
  turn: number;
}

/** Where one tool_use sits: the clean point before it, and the subagent it ran in (if any). */
export interface ToolPlace {
  point: ChainPoint;
  via: 'main' | 'subagent';
  subagentType?: string;
}

/** The tools whose input names a subagent (probe p-taint-sources d: `Agent`; older builds call it `Task`). */
export const SUBAGENT_TOOLS: readonly string[] = Object.freeze(['Agent', 'Task']);
const SUBAGENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Each map is bounded (oldest first out); an evicted tool_use falls back to the chain tip (a later point, never earlier). */
export const CHAIN_MAP_CAP = 4096;

function put<K, V>(m: Map<K, V>, k: K, v: V): void {
  m.delete(k);
  m.set(k, v);
  while (m.size > CHAIN_MAP_CAP) m.delete(m.keys().next().value as K);
}

export interface ChainLine {
  uuid?: string | null;
  parentToolUseId: string | null;
  messageId?: string | null;
  content?: unknown;
  toolUses?: ReadonlyArray<{ id: string | null; name: string; input: unknown }>;
}

export class ChainTracker {
  #tip: ChainPoint = { chainDigest: CHAIN_GENESIS, turn: 0 };
  /** assistant message id → the clean point just before its first line */
  readonly #msgStart = new Map<string, ChainPoint>();
  /** main-chain tool_use id → the clean point before its message */
  readonly #toolAt = new Map<string, ChainPoint>();
  /** subagent tool_use id → its parent_tool_use_id */
  readonly #parent = new Map<string, string>();
  /** Agent/Task tool_use id → the subagent_type its input named */
  readonly #agentType = new Map<string, string>();

  /**
   * #session-rewind (C7): a forked session starts where its anchor was (the fork's transcript holds that prefix), so a
   * later rewind of it recomputes the same digest. Only before any line was seen.
   */
  seed(p: ChainPoint): void {
    if (this.#tip.chainDigest === CHAIN_GENESIS && this.#tip.messageUuid === undefined) this.#tip = { ...p };
  }

  /** The clean point right now (the last main-chain line). */
  tip(): ChainPoint {
    return { ...this.#tip };
  }

  /** One stream line (an assistant or user line), in stream order. `turn` is the session's turn count. */
  onLine(l: ChainLine, turn: number): void {
    for (const t of l.toolUses ?? []) {
      if (t.id === null) continue;
      if (SUBAGENT_TOOLS.includes(t.name) && t.input !== null && typeof t.input === 'object') {
        const st = (t.input as Record<string, unknown>).subagent_type;
        if (typeof st === 'string' && SUBAGENT_TYPE.test(st)) put(this.#agentType, t.id, st);
      }
      if (l.parentToolUseId !== null) put(this.#parent, t.id, l.parentToolUseId);
    }
    if (l.parentToolUseId !== null) return; // a subagent's line is not on the main chain
    if (l.toolUses && l.messageId) {
      // an assistant message streams as one line per content block: the anchor is before its FIRST line
      if (!this.#msgStart.has(l.messageId)) put(this.#msgStart, l.messageId, { ...this.#tip });
      const before = this.#msgStart.get(l.messageId)!;
      for (const t of l.toolUses) if (t.id !== null) put(this.#toolAt, t.id, before);
    } else if (l.toolUses) {
      for (const t of l.toolUses) if (t.id !== null) put(this.#toolAt, t.id, { ...this.#tip });
    }
    const uuid = typeof l.uuid === 'string' && UUID.test(l.uuid) ? l.uuid : undefined;
    this.#tip = { ...(uuid ? { messageUuid: uuid } : {}), chainDigest: chainStep(this.#tip.chainDigest, l.content), turn };
  }

  /**
   * Where `toolUseId` ran: a main-chain call's own point, or (a subagent's) the point of the main-chain Agent call that
   * contained it, with the subagent type the nearest Agent call named. Unknown (evicted, or no id): the chain tip.
   */
  placeOf(toolUseId: string | null | undefined): ToolPlace {
    if (!toolUseId) return { point: this.tip(), via: 'main' };
    let id = toolUseId;
    let via: 'main' | 'subagent' = 'main';
    let subagentType: string | undefined;
    for (let hops = 0; hops < 64; hops++) {
      const up = this.#parent.get(id);
      if (up === undefined) break;
      via = 'subagent';
      subagentType ??= this.#agentType.get(up);
      id = up;
    }
    const point = this.#toolAt.get(id) ?? this.tip();
    return { point: { ...point }, via, ...(via === 'subagent' && subagentType ? { subagentType } : {}) };
  }
}

/* ── the ledger (arky-plan §5) ─────────────────────────────────────────────────────────────────────────────────── */

/** One session.intake row's payload. */
export interface IntakeRow {
  hsid: string;
  uuid: string;
  intakeId: string;
  cause: TaintCause;
  tool?: string;
  toolUseId?: string;
  at: string;
  via: 'main' | 'subagent';
  subagentType?: string;
  src: IntakeSrc;
}

/** The frozen rewind anchor (rewind.anchor's payload plus when it was frozen). */
export interface RewindAnchor {
  messageUuid?: string;
  chainDigest: string;
  turn: number;
  at: string;
  head?: string;
}

/** The in-memory intake rows a session keeps (the count keeps going past it; the log keeps every row). */
export const LEDGER_ROWS_CAP = 1000;

export interface OutsideLedgerState {
  rows: IntakeRow[];
  count: number;
  /** cards the taint changed (the taint line said what changed), by card kind */
  cardsChanged: Record<string, number>;
  /** the newest row (kept past the in-memory cap) */
  lastRow?: IntakeRow;
}

export function newLedger(): OutsideLedgerState {
  return { rows: [], count: 0, cardsChanged: {} };
}

export function ledgerAdd(l: OutsideLedgerState, row: IntakeRow): void {
  l.count++;
  if (l.rows.length < LEDGER_ROWS_CAP) l.rows.push(row);
  l.lastRow = row;
}

/** The display name of one intake's source in status (exactly one of host, server or class, or none). */
function firstSrc(src: IntakeSrc): Record<string, string> {
  if (src.kind === 'web') return { host: src.host };
  if (src.kind === 'mcp') return { server: src.server };
  if (src.kind === 'bash') return { class: src.class };
  return {};
}

/** The taint line's latest source (Aegis requirement 2: every card in a tainted session names it). */
export interface TaintView {
  cause: TaintCause;
  at: string;
  host?: string;
  server?: string;
  netClass?: string;
  plugin?: string;
  skill?: string;
  from?: string;
  /** inherited-file (Luna D9 A4): the file's path or the Paradigm id, and how it was read */
  path?: string;
  id?: string;
  via?: string;
  subagentType?: string;
  /** intakes so far (the card line's N-form past one) */
  count?: number;
  /** the first intake's time */
  firstAt?: string;
}

/** Luna §0 (A6): one intake row as the words' source (the src kind's names; never the query or a URL). */
export function viewOfRow(row: Pick<IntakeRow, 'cause' | 'at' | 'subagentType' | 'src'>): TaintView {
  const s = row.src;
  return {
    cause: row.cause, at: row.at,
    ...(s.kind === 'web' && s.host !== UNKNOWN_HOST ? { host: s.host } : s.kind === 'bash' && s.host ? { host: s.host } : {}),
    ...(s.kind === 'mcp' ? { server: s.server } : {}),
    ...(s.kind === 'bash' ? { netClass: s.class } : {}),
    ...(s.kind === 'skill' ? { plugin: s.plugin, skill: s.skill } : {}),
    ...(s.kind === 'peer' ? { from: s.from } : {}),
    ...(s.kind === 'file' ? { via: s.via, ...('id' in s ? { id: s.id } : { path: s.path }) } : {}),
    ...(row.subagentType ? { subagentType: row.subagentType } : {}),
  };
}

export function latestView(l: OutsideLedgerState, fallback: { cause: TaintCause; at: string } | null): TaintView | null {
  const row = l.lastRow;
  if (!row) return fallback ? { cause: fallback.cause, at: fallback.at } : null;
  const first = l.rows[0]?.at ?? fallback?.at;
  return { ...viewOfRow(row), count: l.count, ...(first ? { firstAt: first } : {}) };
}

/** Extra facts other chunks fill (C4 written/steers, C5 choice, C7 rewind); absent ⇒ the 8.2.4 C2 defaults. */
export interface OutsideExtras {
  written?: number;
  steers?: number;
  choice?: 'pending' | 'continue' | 'reset' | null;
  rewind?: 'available' | 'unavailable' | 'refused';
  /** #outside-text-choice (Luna A2): why rewind is unavailable or refused */
  rewindWhy?: 'off' | 'no-anchor' | 'transcript-changed';
  /** #outside-text-choice: requests held while the choice is pending or the net guard is arming (present only then) */
  held?: number;
  /** #net-guard (8.2.4 D3): the session's guard state (status.sessions[].outside.netGuard) */
  netGuard?: 'off' | 'arming' | 'on' | 'failed' | 'unavailable';
  /** 8.2.4 gaps: the live marks the session loaded as context at spawn (the spawn banner's count; n ≥ 1) */
  contextMarks?: { n: number };
}

/** status.runModes.sessions[].outside: the small shape (validateSessionOutside). Null for a clean session. */
export function smallOutside(l: OutsideLedgerState, taint: { at: string } | null, x: OutsideExtras = {}): Record<string, unknown> | null {
  if (!taint) return null;
  const since = l.rows[0]?.at ?? taint.at;
  return {
    since,
    intakes: l.count,
    first: l.rows.slice(0, OUTSIDE_FIRST_MAX).map((r) => ({ at: r.at, cause: r.cause, ...firstSrc(r.src), via: r.via })),
    cards: Object.values(l.cardsChanged).reduce((a, b) => a + b, 0),
    written: x.written ?? 0,
    steers: x.steers ?? 0,
    choice: x.choice ?? null,
    rewind: x.rewind ?? 'unavailable',
    ...(x.rewindWhy && x.rewind !== 'available' ? { rewindWhy: x.rewindWhy } : {}),
    ...((x.choice === 'pending' || x.netGuard === 'arming') && x.held !== undefined ? { held: x.held } : {}),
    ...(x.netGuard !== undefined ? { netGuard: x.netGuard } : {}),
    ...(x.contextMarks && x.contextMarks.n > 0 ? { contextMarks: { n: x.contextMarks.n } } : {}),
  };
}

/** request.session.outside's answer: every intake, the cards changed by kind, the anchor time, and the small facts. */
export function fullOutside(hsid: string, l: OutsideLedgerState, taint: { cause: string; at: string } | null, anchor: RewindAnchor | null, x: OutsideExtras = {}): Record<string, unknown> {
  return {
    hsid,
    tainted: taint ? { cause: taint.cause, at: taint.at } : null,
    intakes: l.rows.map((r) => ({ ...r, src: { ...r.src } })),
    count: l.count,
    cards: { total: Object.values(l.cardsChanged).reduce((a, b) => a + b, 0), byKind: { ...l.cardsChanged } },
    anchor: anchor ? { at: anchor.at, ...(anchor.messageUuid ? { messageUuid: anchor.messageUuid } : {}), ...(anchor.head ? { head: anchor.head } : {}) } : null,
    written: [],
    steers: [],
    choice: x.choice ?? null,
    rewind: x.rewind ?? 'unavailable',
    ...(x.rewindWhy && x.rewind !== 'available' ? { rewindWhy: x.rewindWhy } : {}),
    ...((x.choice === 'pending' || x.netGuard === 'arming') && x.held !== undefined ? { held: x.held } : {}),
    ...(x.netGuard !== undefined ? { netGuard: x.netGuard } : {}),
    ...(x.contextMarks && x.contextMarks.n > 0 ? { contextMarks: { n: x.contextMarks.n } } : {}),
  };
}

/** Rows read back from the log (a resume or an ended session): the intake rows and the anchor for one key. */
export interface FoldedOutside {
  ledger: OutsideLedgerState;
  anchor: RewindAnchor | null;
  taint: { cause: TaintCause; at: string } | null;
}

type LogRow = { kind: string; at?: string; payload: unknown };

/** Fold session.intake / rewind.anchor / session.tainted rows whose payload matches `key` (hsid or conversation uuid). */
export function foldOutside(rows: Iterable<LogRow>, key: { hsid?: string; uuid?: string }): FoldedOutside {
  const ledger = newLedger();
  let anchor: RewindAnchor | null = null;
  let taint: { cause: TaintCause; at: string } | null = null;
  /** hsid → its first intake's time: the anchor was frozen THEN; its own row follows two rows and a git read later */
  const firstAt = new Map<unknown, string>();
  const match = (p: Record<string, unknown>): boolean => (key.hsid !== undefined && p.hsid === key.hsid) || (key.uuid !== undefined && p.uuid === key.uuid);
  for (const r of rows) {
    const p = r.payload;
    if (p === null || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    if (!match(o)) continue;
    if (r.kind === 'session.intake' && typeof o.intakeId === 'string' && o.src && typeof o.src === 'object') {
      ledgerAdd(ledger, o as unknown as IntakeRow);
      if (typeof o.at === 'string' && !firstAt.has(o.hsid)) firstAt.set(o.hsid, o.at);
    } else if (r.kind === 'rewind.anchor' && anchor === null && typeof o.chainDigest === 'string') {
      anchor = { chainDigest: o.chainDigest, turn: 0, at: firstAt.get(o.hsid) ?? r.at ?? '', ...(typeof o.messageUuid === 'string' ? { messageUuid: o.messageUuid } : {}), ...(typeof o.head === 'string' ? { head: o.head } : {}) };
    } else if (r.kind === 'session.tainted' && taint === null && typeof o.cause === 'string') taint = { cause: o.cause as TaintCause, at: r.at ?? new Date(0).toISOString() };
  }
  return { ledger, anchor, taint };
}

/** The src kind a cause's intake row carries (spawn causes carry none: they are not intakes). */
export const INTAKE_KIND_OF: Readonly<Partial<Record<TaintCause, IntakeSrcKind>>> = Object.freeze({
  'web-fetch': 'web', 'web-search': 'search', 'peer-handoff': 'peer', 'bash-network': 'bash', 'mcp-outside': 'mcp', 'plugin-skill': 'skill', 'inherited-file': 'file',
});
