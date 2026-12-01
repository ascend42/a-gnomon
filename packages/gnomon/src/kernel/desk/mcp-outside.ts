/**
 * @symbol #mcp-outside
 *
 * Taint arc §1b (cause `mcp-outside`): does an MCP server bring outside text into a Claude session? One mark per server,
 * `outside: 'yes' | 'no' | 'unknown'`, kept in KERNEL-signed `mcp.outside.mark` rows and folded like #trust-book's
 * TrustBook (a row not signed by the kernel's principal and one of its keys is ignored; a narrowing row back to
 * unknown is honoured from any key of the kernel principal).
 *
 *   default    unknown. unknown and yes both taint on a result; only a live `no` (local-only) does not.
 *   no         the human's `This server only reads my machine` (request.mcp.outside{op:'mark'}: a grant card, root key and
 *              FRESH presence, hand-only, never standing). It binds {id, launchHash, pluginVersion, textHash}: a launch,
 *              plugin version or text (#mcp-instructions-pin textHash) that differs drops it (fail closed). The kernel
 *              writes the drop row (outside unknown, why launch-changed | plugin-changed | text-changed) once, and hides
 *              the mark at once (before or without its row).
 *   no listing a `no` mark whose text cannot be checked (no kernel listing of this launch) answers unknown, not dropped.
 *   remote     http and sse servers can NEVER be marked `no` (founder ruling): refused at the request, and a `no` row
 *              for one answers unknown.
 *   clear      request.mcp.outside{op:'clear'}: back to unknown, no card and no presence (it only narrows).
 *   exempt     by construction, never asked of the book: the first-party Paradigm server (FIRST_PARTY_PARADIGM, founder:
 *              first-party is Paradigm only), the kernel verb tools (`gnomon`) and the mod bridge (`gnomon-mods`).
 *              Mod servers (gm_/gx_) answer by their network as launched (Aegis 824 M1, ModNetwork): `no` only for a
 *              relayed server with no egress grant (no network at all), `yes` with granted egress, `unknown` when it
 *              runs unrelayed with the session's network. A mod with network is never `no`.
 *
 * The supervisor asks through a daemon port, mcpOutsideOf(hsid, sessionName) (mcpOutsidePort): a tool named
 * `mcp__<sessionName>__<tool>` is resolved against what THIS session was composed with; an unresolvable name is unknown.
 */
import { MCP_SERVER_ID_PATTERN, PLUGIN_VERSION_PATTERN, TOOL_TRUST_LAUNCH_PATTERN } from '@a-company/gnomon-contracts';
import type { KernelLog } from '../log/index.js';
import { catchUp, type RuleRow, type RuleSource } from '../supervisor/rules.js';
import type { KernelSigner } from '../local/trust-book.js';
import { FIRST_PARTY_PARADIGM, FIRST_PARTY_PARADIGM_NAME, type McpTransport } from './mcp-servers.js';

export const OUTSIDE_KINDS: readonly string[] = Object.freeze(['mcp.outside.mark']);
/** At most this many marked servers are tracked (oldest dropped first: it only narrows). */
export const OUTSIDE_MAX = 512;
/** The kernel verb tools' server name in a session's mcp.json (`mcp__gnomon__<tool>`). */
export const KERNEL_VERB_SERVER = 'gnomon';
/** The mod bridge's SDK server name (`mcp__gnomon-mods__<tool>`). */
export const MOD_BRIDGE_SERVER = 'gnomon-mods';
/** How long a server's facts (its declaration, re-read from disk) are reused between results. */
export const OUTSIDE_FACTS_TTL_MS = 5_000;

export type OutsideAnswer = 'yes' | 'no' | 'unknown';
export type OutsideDropWhy = 'launch-changed' | 'plugin-changed' | 'text-changed';
const SHA = /^sha256:[0-9a-f]{64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One server's live mark, as the last kernel-signed row holds it (unknown is the absence of an entry). */
export interface OutsideEntry {
  id: string;
  outside: 'yes' | 'no';
  launchHash: string | null;
  textHash: string | null;
  pluginVersion: string | null;
  seq: number;
  /** the row's kernel time (8.2.4 gaps: the desk status shows it); null when the row carried none */
  at: string | null;
}
/** The kernel's latest drop of a server's `no` mark (launch, plugin or text changed), for the desk status. */
export interface OutsideDrop {
  why: OutsideDropWhy;
  at: string | null;
  seq: number;
}

/** What the kernel knows of a server NOW: its current declaration and its newest listing at that launch. */
export interface OutsideFacts {
  id: string;
  transport: McpTransport;
  launchHash: string;
  pluginVersion: string | null;
  /** textHash of the kernel's newest listing at THIS launch (null: none in this daemon run) */
  textHash: string | null;
}

/** The marks, DERIVED from kernel-signed mcp.outside.mark rows only. */
export class OutsideBook {
  readonly #k: KernelSigner;
  readonly #m = new Map<string, OutsideEntry>();
  readonly #drops = new Map<string, OutsideDrop>();
  lastSeq = 0;

  constructor(k: KernelSigner) {
    this.#k = k;
  }

  fold(r: RuleRow): void {
    if (typeof r.seq === 'number' && r.seq > this.lastSeq) this.lastSeq = r.seq;
    if (r.kind !== 'mcp.outside.mark' || r.principal !== this.#k.principal || typeof r.keyId !== 'string') return;
    const p = isObj(r.payload) ? r.payload : null;
    if (!p || typeof p.id !== 'string' || !MCP_SERVER_ID_PATTERN.test(p.id)) return;
    // back to unknown only narrows: honoured from any key of the kernel principal
    const seq = typeof r.seq === 'number' ? r.seq : 0;
    const at = typeof r.at === 'string' ? r.at : null;
    if (p.outside === 'unknown') {
      this.#m.delete(p.id);
      // 8.2.4 gaps: a kernel drop names why (the desk status shows it); a human clear forgets the last drop
      if (p.why === 'launch-changed' || p.why === 'plugin-changed' || p.why === 'text-changed') this.#drops.set(p.id, { why: p.why, at, seq });
      else this.#drops.delete(p.id);
      while (this.#drops.size > OUTSIDE_MAX) this.#drops.delete(this.#drops.keys().next().value!);
      return;
    }
    if (!this.#k.isKernelKey(r.keyId, r.seq) || p.why !== 'human') return;
    this.#drops.delete(p.id);
    if (p.outside === 'yes') {
      this.#set({ id: p.id, outside: 'yes', launchHash: null, textHash: null, pluginVersion: null, seq, at });
    } else if (p.outside === 'no') {
      if (typeof p.launchHash !== 'string' || !TOOL_TRUST_LAUNCH_PATTERN.test(p.launchHash) || typeof p.textHash !== 'string' || !SHA.test(p.textHash)) return;
      if (p.pluginVersion !== undefined && (typeof p.pluginVersion !== 'string' || !PLUGIN_VERSION_PATTERN.test(p.pluginVersion))) return;
      this.#set({ id: p.id, outside: 'no', launchHash: p.launchHash, textHash: p.textHash, pluginVersion: typeof p.pluginVersion === 'string' ? p.pluginVersion : null, seq, at });
    }
  }

  #set(e: OutsideEntry): void {
    this.#m.delete(e.id);
    this.#m.set(e.id, e);
    while (this.#m.size > OUTSIDE_MAX) this.#m.delete(this.#m.keys().next().value!);
  }

  advanceTo(seq: number): void {
    if (seq > this.lastSeq) this.lastSeq = seq;
  }

  of(id: string): OutsideEntry | null {
    const e = this.#m.get(id);
    return e ? { ...e } : null;
  }

  /** The kernel's last drop of this server's mark (none after a later mark or a human clear). */
  dropOf(id: string): OutsideDrop | null {
    const d = this.#drops.get(id);
    return d ? { ...d } : null;
  }

  all(): OutsideEntry[] {
    return [...this.#m.values()].map((e) => ({ ...e }));
  }
}

/**
 * The answer for one mark against the server's facts now, and the drop it calls for. Pure.
 *   no mark → unknown; yes → yes; no → no only while launch, plugin version and text all match and the server is stdio.
 */
export function outsideVerdict(e: OutsideEntry | null, f: OutsideFacts | null): { outside: OutsideAnswer; drop?: OutsideDropWhy } {
  if (!e) return { outside: 'unknown' };
  if (e.outside === 'yes') return { outside: 'yes' };
  if (!f) return { outside: 'unknown' }; // not in the config now: nothing to check against
  if (f.transport !== 'stdio') return { outside: 'unknown', drop: 'launch-changed' };
  if (f.launchHash !== e.launchHash) return { outside: 'unknown', drop: 'launch-changed' };
  if (f.pluginVersion !== e.pluginVersion) return { outside: 'unknown', drop: 'plugin-changed' };
  if (f.textHash === null) return { outside: 'unknown' }; // no listing: the text cannot be checked
  if (f.textHash !== e.textHash) return { outside: 'unknown', drop: 'text-changed' };
  return { outside: 'no' };
}

/** The kernel log as the source of mcp.outside.mark rows (released head, full view), like trustSourceOf. */
export function outsideSourceOf(log: Pick<KernelLog, 'releasedHead' | 'read'>): RuleSource {
  return {
    head: () => log.releasedHead(),
    read: function* (fromSeq, toSeq) {
      for (const v of log.read({ reader: { class: 'human' }, fromSeq, toSeq, kinds: [...OUTSIDE_KINDS] })) {
        if (v.view === 'full') yield { seq: v.event.seq, at: v.event.at, kind: v.event.kind, principal: v.event.principal, keyId: v.event.keyId, payload: v.event.payload };
      }
    },
  };
}

export interface McpOutsideOptions extends KernelSigner {
  source: RuleSource;
  /** writes a kernel-signed row (rejects when it was not written) */
  append: (kind: string, payload: Record<string, unknown>) => Promise<void>;
  /** the server's facts now (#mcp-servers outsideFacts); null: not in the config now */
  facts: (id: string) => OutsideFacts | null;
  /** a session name → its server, when asked by name (absent: a name is unknown) */
  resolve?: (sessionName: string) => SessionServer;
  /** told when a row could not be written (names only) */
  onError?: (op: string, id: string) => void;
  clock?: () => number;
}

/** The kernel's one OutsideBook and its writer. Every read catches the book up first. */
export class McpOutside {
  readonly book: OutsideBook;
  readonly #o: McpOutsideOptions;
  /** id → the seq of the mark a drop was asked for: hidden at once (fail closed), even before or without its row */
  readonly #hidden = new Map<string, number>();
  readonly #dropping = new Set<string>();
  readonly #facts = new Map<string, { at: number; f: OutsideFacts | null }>();

  constructor(o: McpOutsideOptions) {
    this.#o = o;
    this.book = new OutsideBook(o);
  }

  sync(): void {
    catchUp(this.book, this.#o.source);
  }

  #factsOf(id: string): OutsideFacts | null {
    const now = (this.#o.clock ?? Date.now)();
    const c = this.#facts.get(id);
    if (c && now - c.at < OUTSIDE_FACTS_TTL_MS) return c.f;
    const f = this.#o.facts(id);
    this.#facts.set(id, { at: now, f });
    if (this.#facts.size > OUTSIDE_MAX) this.#facts.delete(this.#facts.keys().next().value!);
    return f;
  }

  /** Forget the cached facts (a mark, a clear, a re-pin: the next answer reads the declaration again). */
  forget(id?: string): void {
    if (id === undefined) this.#facts.clear();
    else this.#facts.delete(id);
  }

  /** The live mark of a server id (a hidden or mismatched `no` is not live). */
  markOf(id: string): OutsideEntry | null {
    this.sync();
    const e = this.book.of(id);
    return e && this.#hidden.get(id) !== e.seq ? e : null;
  }

  /**
   * Does this server bring outside text in? `ref` is a desk server id (<source>:<owner>:<name>), FIRST_PARTY_PARADIGM,
   * or a session name (resolved through `resolve`; unresolvable: unknown). A mismatched `no` is dropped here.
   */
  outsideOf(ref: string): OutsideAnswer {
    if (ref === FIRST_PARTY_PARADIGM) return 'no';
    if (!MCP_SERVER_ID_PATTERN.test(ref)) return sessionOutside(this.#o.resolve?.(ref) ?? null, this);
    const e = this.markOf(ref);
    const v = outsideVerdict(e, e && e.outside === 'no' ? this.#factsOf(ref) : null);
    if (v.drop && e) this.#drop(e, v.drop);
    return v.outside;
  }

  /**
   * The desk status of a server's mark (8.2.4 gaps): the live answer, why (human on a live mark; the kernel's drop why
   * when the last `no` was dropped) and at (that row's time).
   */
  statusOf(id: string): { mark: OutsideAnswer; why?: string; at?: string } {
    const mark = this.outsideOf(id);
    const e = this.markOf(id);
    if (mark !== 'unknown' && e) return { mark, why: 'human', ...(e.at ? { at: e.at } : {}) };
    const d = this.book.dropOf(id);
    if (d) return { mark, why: d.why, ...(d.at ? { at: d.at } : {}) };
    return { mark };
  }

  #drop(e: OutsideEntry, why: OutsideDropWhy): void {
    this.#hidden.set(e.id, e.seq);
    const k = `${e.id}|${e.seq}`;
    if (this.#dropping.has(k)) return;
    this.#dropping.add(k);
    void this.#o
      .append('mcp.outside.mark', { id: e.id, outside: 'unknown', why })
      .then(() => this.sync())
      .catch(() => this.#o.onError?.('dropped', e.id))
      .finally(() => this.#dropping.delete(k));
  }

  /** The human's allowed mark card: one `no` row bound to the facts the card showed. */
  async mark(b: { id: string; launchHash: string; textHash: string; pluginVersion: string | null }): Promise<void> {
    await this.#o.append('mcp.outside.mark', { id: b.id, outside: 'no', why: 'human', launchHash: b.launchHash, textHash: b.textHash, ...(b.pluginVersion !== null ? { pluginVersion: b.pluginVersion } : {}) });
    this.#hidden.delete(b.id);
    this.forget(b.id);
    this.sync();
  }

  /** The human's clear: one unknown row (false when the server had no live mark). */
  async clear(id: string): Promise<boolean> {
    const e = this.markOf(id);
    if (!e) return false;
    await this.#o.append('mcp.outside.mark', { id, outside: 'unknown', why: 'human' });
    this.forget(id);
    this.sync();
    return true;
  }
}

/**
 * A mod server's network as the kernel launched it for THIS session (Aegis 824 M1): `none` only when the kernel relayed
 * it under the mod-mcp profile with no egress grant (no network at all); `egress` when it has granted hosts (through its
 * mod EgressProxy); `open` when it runs any other way (no relay on this platform: a stdio child under the session
 * profile, which has the session's network).
 */
export type ModNetwork = 'none' | 'egress' | 'open';

/** What a session's server name is, as the daemon resolves it for one session. */
export type SessionServer = { kind: 'first-party' } | { kind: 'kernel' } | { kind: 'mod'; network: ModNetwork } | { kind: 'third-party'; id: string } | null;

/** The answer for a resolved session server: exempt ones never ask the book. A mod with any network is never `no`. */
export function sessionOutside(s: SessionServer, book: Pick<McpOutside, 'outsideOf'>): OutsideAnswer {
  if (!s) return 'unknown';
  if (s.kind === 'first-party' || s.kind === 'kernel') return 'no';
  if (s.kind === 'mod') return s.network === 'none' ? 'no' : s.network === 'egress' ? 'yes' : 'unknown';
  return book.outsideOf(s.id);
}

export interface McpOutsidePortDeps {
  outside: Pick<McpOutside, 'outsideOf'>;
  /** did THIS session get the kernel's own first-party Paradigm server under its name? (#mcp-servers firstPartyServed) */
  firstPartyServed: (hsid: string) => boolean;
  /** the third-party desk server id THIS session was composed with under that name (#mcp-servers servedId) */
  servedId: (hsid: string, sessionName: string) => string | null;
  /** a mod server's name → its network as launched for THIS session (null: not a mod server); see ModNetwork */
  modNetwork: (hsid: string, sessionName: string) => ModNetwork | null;
}

/**
 * The daemon port the supervisor calls on an MCP tool result: mcpOutsideOf(hsid, sessionName) for a tool named
 * `mcp__<sessionName>__<tool>`. Kernel verbs and the mod bridge first (their names are reserved), then the session's own
 * first-party Paradigm, then its composed third-party servers, then mod servers; anything else is unknown.
 */
export function mcpOutsidePort(d: McpOutsidePortDeps): (hsid: string, sessionName: string) => OutsideAnswer {
  return (hsid, sessionName) => {
    if (sessionName === KERNEL_VERB_SERVER || sessionName === MOD_BRIDGE_SERVER) return sessionOutside({ kind: 'kernel' }, d.outside);
    if (sessionName === FIRST_PARTY_PARADIGM_NAME && d.firstPartyServed(hsid)) return sessionOutside({ kind: 'first-party' }, d.outside);
    const id = d.servedId(hsid, sessionName);
    if (id) return sessionOutside({ kind: 'third-party', id }, d.outside);
    const network = d.modNetwork(hsid, sessionName);
    if (network !== null) return sessionOutside({ kind: 'mod', network }, d.outside);
    return 'unknown';
  };
}
