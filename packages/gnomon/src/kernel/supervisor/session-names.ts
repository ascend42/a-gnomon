/**
 * @symbol #session-names
 *
 * #session-names (8.0:session-rename, spec §3.3 "Session names"): the human renames a session. A fold over the
 * kernel-signed log, so a name survives a restart and a replay with no state of its own:
 *
 *   - `session.open{hsid, by}` (kernel principal) records who owns the hsid — the Claude lane and the local lane both
 *     write `by`. An hsid this fold never saw opened cannot be renamed (NOT_FOUND).
 *   - `session.renamed{hsid, name}` (kernel principal, validateKindPayload) sets the name; `''` clears it (the GUI
 *     shows the derived title again). The last row wins.
 *
 * `rename(asker, payload)` serves the human's `log.append{kind:'request.session.rename', payload:{hsid, name}}` (the
 * dispatcher routes it from a first-party gui/device human connection only; refused here again for any other
 * asker). The payload is closed to {hsid, name}; the name is normalised by contracts normalizeSessionName (the ONE
 * §4.5 sanitizer, whitespace folded, trimmed, ≤ SESSION_NAME_MAX code points; a control or format character is
 * refused, never dropped). The session must be one THIS human opened (live or ended: an ended session can be named
 * too). The kernel writes `request.session.rename` then `session.renamed`, both with the normalised name.
 *
 * A NAME IS DISPLAY TEXT, NOT A CAPABILITY: nothing in the kernel routes, grants, scopes or permits by it. It never
 * reaches a path (hsids carry ':' and names carry anything), a session child, a prompt or a mod.
 *
 * 8.2:session-hide (TD-2026-11-28-897, Aegis item 2 conditions 1-6): the human removes a session from the GUI sidebar.
 *   - `session.hidden{hsid, hidden}` (kernel principal, validateKindPayload) sets or clears the flag; the last row wins.
 *     A later kernel `session.open` on that hsid CLEARS it (a drain-and-resume or a respawn that reuses the hsid, and
 *     the race between the live check and the append): a running session is never hidden by an old row.
 *   - `hide(asker, payload)` serves `log.append{kind:'request.session.hide', payload:{hsid, hidden}}`: the human on a
 *     gui or device connection, a closed payload, owner only (anyone else NOT_FOUND). `hidden:true` on a LIVE session
 *     (the supervisor's own liveness, the `isLive` callback, never the GUI's view) is refused UNSUPPORTED `why:'live'` (the closed codes have no CONFLICT);
 *     the kernel never stops a session on its own. A repeat writes nothing and returns `changed:false`.
 *   - The hidden entry is bounded by the owners: it is only set for an owned hsid and is evicted WITH its owner at
 *     SESSION_NAMES_CAP (a session coming back is the safe direction). `hiddenFor` (status.sessionsHidden) is the
 *     human's own sessions only, and is the GUI's authority.
 *   A HIDDEN FLAG IS DISPLAY STATE, NOT A CAPABILITY: cards, counts, the board, attachments and the session itself are
 *   untouched by it, and it never reaches a mod (session.hidden is not in the mod feed).
 */
import { HSID_PATTERN, normalizeSessionName, SESSION_NAME_INPUT_MAX, SESSION_NAME_MAX, validateKindPayload } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';

/** Bounded memory: owners and names of the most recent sessions (an older hsid falls out and is refused NOT_FOUND). */
export const SESSION_NAMES_CAP = 8192;

/** The persistent rows the fold reads at boot (log.read kinds). */
export const SESSION_NAME_SEED_KINDS: readonly string[] = Object.freeze(['session.open', 'session.renamed', 'session.hidden']);

/**
 * 8.2:session-hide (Aegis condition 1): a session is live while the supervisor holds it starting (from before its
 * session.open row to its registration, Aegis I-1), running or stopping (Claude or local lane, SessionSupervisor.stateOf);
 * exited (its child gone, Aegis I-2), failed, orphaned (a previous boot's) and unknown are not.
 */
export function sessionLive(state: string | null | undefined): boolean {
  return state === 'running' || state === 'stopping' || state === 'starting';
}

export interface NameRow {
  kind: string;
  principal?: string;
  session?: string | null;
  payload?: unknown;
}

export interface RenameAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
}

export interface SessionNamesOptions {
  kernelPrincipal: string;
  /** append a kernel row (as the kernel principal); resolves once it is committed */
  append: (kind: string, payload: Record<string, unknown>, ids: { session: string; connId: string }) => Promise<void>;
  /**
   * 8.2:session-hide (Aegis condition 1): is the session live NOW (running or stopping), from the supervisor's own state.
   * Absent: every session counts as live, so nothing can be hidden (never trust an unknown).
   */
  isLive?: (hsid: string) => boolean;
  /** 8.2:session-hide (Aegis N-2): a failed take-back append (the race), names only; the daemon emits it */
  onError?: (event: 'hide.takeback-failed', data: { hsid: string }) => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Set k (most recent last) and evict the oldest past the cap; returns the evicted keys. */
function capSet<K, V>(m: Map<K, V>, k: K, v: V): K[] {
  m.delete(k); // re-insert: the most recent stays
  m.set(k, v);
  const out: K[] = [];
  while (m.size > SESSION_NAMES_CAP) {
    const old = m.keys().next().value as K;
    m.delete(old);
    out.push(old);
  }
  return out;
}

export class SessionNames {
  readonly #o: SessionNamesOptions;
  readonly #owners = new Map<string, string>();
  readonly #names = new Map<string, string>();
  /** 8.2:session-hide: the hidden hsids, insertion order = hide order; always a subset of #owners' keys */
  readonly #hidden = new Set<string>();

  constructor(o: SessionNamesOptions) {
    this.#o = o;
  }

  /** Boot: fold the persistent rows (SESSION_NAME_SEED_KINDS) read from the log, in seq order. */
  seed(rows: Iterable<NameRow>): void {
    for (const r of rows) this.observe(r);
  }

  /** One committed row. Only the kernel's own rows count; a malformed one is ignored (never invents a name). */
  observe(e: NameRow): void {
    if (e.principal !== this.#o.kernelPrincipal || !isObj(e.payload)) return;
    const p = e.payload;
    if (e.kind === 'session.open') {
      if (typeof p.hsid === 'string' && HSID_PATTERN.test(p.hsid) && typeof p.by === 'string' && p.by) {
        // Aegis condition 4: a hidden entry goes with its evicted owner
        for (const old of capSet(this.#owners, p.hsid, p.by)) this.#hidden.delete(old);
        // Aegis condition 2: a (re)open of the hsid is live, so it is never hidden by an older row
        this.#hidden.delete(p.hsid);
      }
    } else if (e.kind === 'session.hidden') {
      if (validateKindPayload('session.hidden', p).length) return;
      const hsid = p.hsid as string;
      if (p.hidden === true && this.#owners.has(hsid)) {
        this.#hidden.delete(hsid); // re-insert: the latest hide last
        this.#hidden.add(hsid);
      } else this.#hidden.delete(hsid);
    } else if (e.kind === 'session.renamed') {
      if (validateKindPayload('session.renamed', p).length) return;
      const hsid = p.hsid as string;
      const name = p.name as string;
      if (name) capSet(this.#names, hsid, name);
      else this.#names.delete(hsid);
    }
  }

  /** The human's name of a session, or null (the derived title shows). Display only. */
  nameOf(hsid: string): string | null {
    return this.#names.get(hsid) ?? null;
  }

  /** #intake (request.session.outside): the principal that opened `hsid`, or undefined (never seen, or fallen out) */
  ownerOf(hsid: string): string | undefined {
    return this.#owners.get(hsid);
  }

  /** status.sessionNames: the names of the sessions `principal` owns, newest rename last. */
  namesFor(principal: string): Array<{ hsid: string; name: string }> {
    return [...this.#names].filter(([h]) => this.#owners.get(h) === principal).map(([hsid, name]) => ({ hsid, name }));
  }

  /** 8.2:session-hide: is the session removed from the sidebar? Display only. */
  isHidden(hsid: string): boolean {
    return this.#hidden.has(hsid);
  }

  /** status.sessionsHidden: the hidden sessions `principal` owns, latest hide last (Aegis condition 5). */
  hiddenFor(principal: string): string[] {
    return [...this.#hidden].filter((h) => this.#owners.get(h) === principal);
  }

  /** request.session.hide{hsid, hidden} from the human (see the header). */
  async hide(asker: RenameAsker, payload: unknown): Promise<{ hsid: string; hidden: boolean; changed: boolean }> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      throw new RpcRefusal('FORBIDDEN', 'matrix', "request.session.hide is the human's, on a gui or device connection");
    }
    if (!isObj(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.hide takes {hsid, hidden}');
    const extra = Object.keys(payload).filter((k) => k !== 'hsid' && k !== 'hidden');
    if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.hide takes {hsid, hidden} (unknown: ${extra.slice(0, 4).join(', ')})`);
    const { hsid, hidden } = payload;
    if (typeof hsid !== 'string' || !HSID_PATTERN.test(hsid)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.hide needs an hsid', { field: 'hsid' });
    if (typeof hidden !== 'boolean') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.hide: hidden must be true or false', { field: 'hidden' });
    const owner = this.#owners.get(hsid);
    if (owner === undefined || owner !== asker.principal) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
    if (this.#hidden.has(hsid) === hidden) return { hsid, hidden, changed: false };
    const live = (): boolean => this.#o.isLive?.(hsid) ?? true;
    if (hidden && live()) {
      throw new RpcRefusal('UNSUPPORTED', 'live', 'the session is still running: stop it first (Stop and remove)', { why: 'live' });
    }
    const row = { hsid, hidden };
    // Aegis N-2: the committed rows are folded by the log's onCommit only (the daemon wires observe there), never here
    await this.#o.append('request.session.hide', { ...row }, { session: hsid, connId: asker.connId });
    await this.#o.append('session.hidden', { ...row }, { session: hsid, connId: asker.connId });
    // the race (Aegis condition 2): a resume between the check and the append is live again; take the hide back
    if (hidden && live()) {
      try {
        await this.#o.append('session.hidden', { hsid, hidden: false }, { session: hsid, connId: asker.connId });
      } catch {
        this.#o.onError?.('hide.takeback-failed', { hsid }); // the session.open of the resume clears it in the fold anyway
      }
      throw new RpcRefusal('UNSUPPORTED', 'live', 'the session started again: it stays in the sidebar', { why: 'live' });
    }
    return { hsid, hidden, changed: true };
  }

  /** request.session.rename{hsid, name} from the human (see the header). Returns the name now on record (null = reset). */
  async rename(asker: RenameAsker, payload: unknown): Promise<{ hsid: string; name: string | null; changed: boolean }> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      throw new RpcRefusal('FORBIDDEN', 'matrix', "request.session.rename is the human's, on a gui or device connection");
    }
    if (!isObj(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.rename takes {hsid, name}');
    const extra = Object.keys(payload).filter((k) => k !== 'hsid' && k !== 'name');
    if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.rename takes {hsid, name} (unknown: ${extra.slice(0, 4).join(', ')})`);
    const { hsid, name: raw } = payload;
    if (typeof hsid !== 'string' || !HSID_PATTERN.test(hsid)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.rename needs an hsid', { field: 'hsid' });
    const n = normalizeSessionName(raw);
    if (!n.ok) {
      const why = n.why === 'too-long' ? `at most ${SESSION_NAME_MAX} characters (${SESSION_NAME_INPUT_MAX} before trimming)` : n.why === 'not-a-string' ? 'a string' : `no ${n.why.replace('-', ' ')}`;
      throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.rename: the name must be ${why}`, { field: 'name', why: n.why });
    }
    const owner = this.#owners.get(hsid);
    if (owner === undefined || owner !== asker.principal) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
    const before = this.nameOf(hsid);
    const row = { hsid, name: n.name };
    for (const kind of ['request.session.rename', 'session.renamed']) {
      const errs = validateKindPayload(kind, row);
      if (errs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${kind}: ${errs.slice(0, 3).join('; ')}`);
    }
    await this.#o.append('request.session.rename', { ...row }, { session: hsid, connId: asker.connId });
    await this.#o.append('session.renamed', { ...row }, { session: hsid, connId: asker.connId });
    this.observe({ kind: 'session.renamed', principal: this.#o.kernelPrincipal, payload: row });
    return { hsid, name: n.name || null, changed: before !== (n.name || null) };
  }
}
