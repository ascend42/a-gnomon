/**
 * @symbol #gui-preview
 *
 * DEV ONLY (#gui-preview): a fake kernel for the fixture preview. It is the
 * GUI client's `Transport` (core/client.ts): the real GnomonClient, the real
 * app.ts and the real core run over it unchanged, so the preview renders the
 * GUI the kernel serves. No kernel, no sessions, no Touch ID.
 *
 * It answers the gnomon-rpc:v1 methods app.ts calls (PREVIEW_METHODS) from a
 * fixture: `hello` with a real Ed25519 serverSig made by a key generated in
 * the page (WebCrypto, never stored), `auth`, `status`, `log.read` (one
 * backlog page, then the follow subscription), `approve` (the card leaves as
 * an approval.decide row), and `log.append` / `session.send` (accepted, no
 * effect), `mod.view` for the Paradigm Context mod (paradigm-context.ts), and `mod.command` for the dimension mod
 * when the page gave it one (dim-mod.ts: the mod's real checks and fold behind a stand-in of the host: the gesture
 * stamp is counted as the kernel counts it, the row is stamped and appended, and comes back on the followed log). `session.open` is refused in plain words. NOT part of the
 * kernel-served bundle (test/preview.test.ts).
 */
import { checkCap } from '@a-company/gnomon-contracts';
import { workshopBlock } from './workshop.js';
import { CLIENT_API_ID, authServerPreimage, utf8, type HelloResult, type LogRow } from '@a-company/gnomon-contracts';
import { GUI_FEATURES, RPC, type Transport } from '../core/client.js';
import { bytesToBase64Url, CARD_ACTION_DOMAIN, keyIdOfSpki } from '../core/server-sig.js';
import { HUMAN_PRINCIPAL, KERNEL_PRINCIPAL, PREVIEW_LOG_ID, type Fixture } from './fixtures.js';
import type { FakeApps } from './apps-kernel.js';
import { PREVIEW_DIM_REPO, type PreviewDimMod } from './dim-mod.js';
import { PARADIGM_CONTEXT_MOD, PARADIGM_CONTEXT_VIEW, paradigmContextView } from './paradigm-context.js';

/** A marker the bundle-exclusion test looks for in the embedded bundle (it must never be there). */
export const PREVIEW_MARKER = 'gnomon-preview:fake-kernel:v1';

/** Every method the preview kernel answers (test/preview.test.ts checks app.ts calls nothing else). */
export const PREVIEW_METHODS: readonly string[] = Object.freeze(['hello', 'auth', 'status', 'log.read', 'approve', 'log.append', 'session.send', 'session.open', 'session.stop', 'mod.view', 'mod.command', 'request.app.window']);

export interface PreviewKey {
  subtle: SubtleCrypto;
  privateKey: CryptoKey;
  /** base64url SPKI DER: the launch fragment's `k` */
  spki: string;
  keyId: string;
}

const b64 = (b: Uint8Array): string => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};

/** A fresh Ed25519 key for this page only (non-extractable private half). */
export async function previewKey(subtle: SubtleCrypto): Promise<PreviewKey> {
  const kp = (await subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const der = new Uint8Array(await subtle.exportKey('spki', kp.publicKey));
  return { subtle, privateKey: kp.privateKey, spki: bytesToBase64Url(der), keyId: keyIdOfSpki(der) };
}

async function sign(key: PreviewKey, msg: string): Promise<string> {
  return b64(new Uint8Array(await key.subtle.sign({ name: 'Ed25519' }, key.privateKey, utf8(msg).slice().buffer as ArrayBuffer)));
}

/** The fixture rows with every card action signed by `key`, as the broker signs them (gnomon:card-action:v1). */
export async function signRows(rows: readonly LogRow[], key: PreviewKey): Promise<LogRow[]> {
  const out = structuredClone(rows) as LogRow[];
  for (const r of out) {
    if (r.view !== 'full' || r.event.kind !== 'approval.request') continue;
    const card = (r.event.payload as { card?: { cardId: string; contentHash: string; actions: Array<Record<string, unknown>> } } | undefined)?.card;
    if (!card) continue;
    card.actions = await Promise.all(card.actions.map(async (a) => ({ decision: a.decision, keyId: key.keyId, sig: await sign(key, `${CARD_ACTION_DOMAIN}\n${card.cardId}\n${String(a.decision)}\n${card.contentHash}`) })));
  }
  return out;
}

/** Every `cap` on a Text node of a block (bounded depth). */
function capsOf(n: unknown, depth = 0, out: unknown[] = []): unknown[] {
  if (depth > 32 || !n || typeof n !== 'object') return out;
  const o = n as Record<string, unknown>;
  if (o.type === 'Text' && o.cap !== undefined) out.push(o.cap);
  if (Array.isArray(o.children)) for (const c of o.children) capsOf(c, depth + 1, out);
  return out;
}

const GESTURE_KINDS: readonly string[] = ['pointer', 'key', 'paste', 'menu'];
const PREVIEW_CONN = 'conn:01JAPREVX4K7Q2M9FBH3N8RTWC';

const refusal = (code: string, reason: string, message: string): { code: number; message: string; data: Record<string, unknown> } => ({ code: -32000, message, data: { schemaVersion: 'refusal:v1', code, message, data: { reason }, next: [] } });

export class FakeKernel implements Transport {
  onMessage: ((text: string) => void) | null = null;
  onClose: ((code: number) => void) | null = null;
  readonly rows: LogRow[];
  readonly #status: Record<string, unknown>;
  /** #paradigm-context-mod slices by hsid (the fixture stands in for the host's K3 join), null: the mod is not installed */
  readonly #paradigm: Readonly<Record<string, unknown>> | null;
  readonly #prefs: { rev: number; values: Record<string, unknown> } | null;
  readonly #key: PreviewKey;
  readonly #endpointPath: string;
  #open = true;
  #nonce = '';
  #following = false;
  readonly #rowListeners = new Set<(r: LogRow) => void>();
  /** the dimension mod this kernel relays to, when the page gave one (the board's live fixture) */
  dim: PreviewDimMod | null = null;
  /** #gui-connected-apps: the stand-in for the kernel's connected-apps books, when the fixture has one */
  apps: FakeApps | null = null;
  /** Raise a card after load, its actions signed as the broker signs them. */
  async raise(card: Record<string, unknown>, session?: string, scope?: Record<string, unknown>): Promise<void> {
    const c = card as { cardId: string; contentHash: string; actions: Array<Record<string, unknown>> };
    c.actions = await Promise.all(c.actions.map(async (a) => ({ decision: a.decision, keyId: this.#key.keyId, sig: await sign(this.#key, `${CARD_ACTION_DOMAIN}\n${c.cardId}\n${String(a.decision)}\n${c.contentHash}`) })));
    // a session's card carries its session and repo scope, as the kernel's rows do (the page files the card by its repo)
    this.append('approval.request', { card: c, flags: [] }, session, scope ? { scope } : {});
  }
  /** DEV test hook (boards S1.3 P4b-3): who the NEXT connection authenticates as (a test signs in as someone else after the link went). Preview only. */
  principal: string = HUMAN_PRINCIPAL;
  /** the gesture stamp last seen on this connection, and how many commands rode it (the kernel's own rule: fan-out 4) */
  #stamp = { n: 0, used: 0 };
  #conn = 0;
  /** Resolves once the page subscribed (log.read follow): the backlog is in the store. */
  readonly followed: Promise<void>;
  #resolveFollowed!: () => void;

  constructor(fx: Pick<Fixture, 'status'> & Partial<Pick<Fixture, 'paradigm' | 'prefs'>>, signedRows: readonly LogRow[], key: PreviewKey, endpointPath: string) {
    this.rows = [...signedRows];
    this.#status = fx.status;
    this.#paradigm = fx.paradigm ?? null;
    this.#prefs = fx.prefs ?? null;
    this.#key = key;
    this.#endpointPath = endpointPath;
    this.followed = new Promise((r) => (this.#resolveFollowed = r));
  }

  isOpen(): boolean {
    return this.#open;
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    queueMicrotask(() => this.onClose?.(1000));
  }

  /** DEV: the same kernel on a NEW connection (a reconnect): the stamp count starts again, nothing is followed yet. */
  reopen(): void {
    this.#open = true;
    this.#following = false;
    this.#stamp = { n: 0, used: 0 };
    this.#conn += 1;
    this.onMessage = null;
    this.onClose = null;
  }

  get connId(): string {
    return this.#conn === 0 ? PREVIEW_CONN : `${PREVIEW_CONN.slice(0, -1)}${this.#conn % 10}`;
  }

  /** Rows appended after load (a decided card), for the Workshop strip. */
  onRow(fn: (r: LogRow) => void): void {
    this.#rowListeners.add(fn);
  }

  /** DEV (the small window's tests): every request the page sent, in order */
  readonly sent: { method: string; params: Record<string, unknown> }[] = [];

  /** DEV (the small window's tests): a notification the kernel sends this page, e.g. gui.show */
  notify(method: string, params: unknown): void {
    this.#emit({ jsonrpc: '2.0', rpc: RPC, method, params });
  }

  send(text: string): void {
    let f: { id?: number; method?: string; params?: Record<string, unknown> };
    try {
      f = JSON.parse(text) as typeof f;
    } catch {
      return;
    }
    if (typeof f.method === 'string') this.sent.push({ method: f.method, params: f.params ?? {} });
    if (typeof f.method !== 'string' || typeof f.id !== 'number') return;
    const id = f.id;
    void this.#answer(f.method, f.params ?? {}).then(
      (result) => this.#emit({ jsonrpc: '2.0', rpc: RPC, id, result }),
      (error: unknown) => this.#emit({ jsonrpc: '2.0', rpc: RPC, id, error }),
    );
  }

  #emit(frame: Record<string, unknown>): void {
    if (this.#open) setTimeout(() => this.onMessage?.(JSON.stringify(frame)), 0);
  }

  /** Append a row as the kernel would and deliver it to the follow subscription. */
  /** #gui-session-hide: the hidden set the rows say (session.open clears it) */
  #hidden(): Set<string> {
    const out = new Set<string>();
    for (const r of this.rows) {
      if (r.view !== 'full') continue;
      const pl = r.event.payload as { hsid?: unknown; hidden?: unknown };
      if (typeof pl?.hsid !== 'string') continue;
      if (r.event.kind === 'session.hidden') pl.hidden === true ? out.add(pl.hsid) : out.delete(pl.hsid);
      else if (r.event.kind === 'session.open') out.delete(pl.hsid);
    }
    return out;
  }
  /** a session opened in the rows' last boot and not ended */
  #live(hsid: string): boolean {
    let live = false;
    for (const r of this.rows) {
      if (r.view !== 'full') continue;
      if (r.event.kind === 'daemon.start') live = false;
      else if (r.event.session === hsid || (r.event.payload as { hsid?: unknown })?.hsid === hsid) {
        if (r.event.kind === 'session.open') live = true;
        else if (['session.exited', 'session.orphaned', 'session.refused'].includes(r.event.kind)) live = false;
      }
    }
    return live;
  }

  append(kind: string, payload: Record<string, unknown>, session?: string, more: { principal?: string; scope?: Record<string, unknown>; at?: string } = {}): number {
    const head = this.rows.length ? this.rows[this.rows.length - 1]!.seq : 0;
    const row = { seq: head + 1, view: 'full', event: { schemaVersion: 'event:v1', log: PREVIEW_LOG_ID, seq: head + 1, at: more.at ?? new Date().toISOString(), principal: more.principal ?? KERNEL_PRINCIPAL, kind, payload, ...(session ? { session } : {}), ...(more.scope ? { scope: more.scope } : {}) } } as LogRow;
    this.rows.push(row);
    for (const fn of this.#rowListeners) fn(row);
    if (this.#following) this.#emit({ jsonrpc: '2.0', rpc: RPC, method: 'event', params: { row } });
    return head + 1;
  }

  /** `mod.command` for the dimension mod: the kernel's gesture check, the host's composed args and stamp, then the mod. */
  #dimCommand(p: Record<string, unknown>): unknown {
    const mod = this.dim;
    const args = (p.args && typeof p.args === 'object' ? p.args : {}) as Record<string, unknown>;
    const forbid = (why: string): never => {
      const r = refusal('FORBIDDEN', 'ungranted', 'a mod command needs a gesture stamp (preview)');
      Object.assign(r.data.data as Record<string, unknown>, { needs: 'gesture', why });
      throw r;
    };
    if (!mod || p.name !== 'gnomon.dimension') throw refusal('NOT_FOUND', 'not-found', 'no such mod in the preview');
    const g = args.gesture as { n?: unknown; kind?: unknown } | undefined;
    if (!g || typeof g !== 'object') return forbid('missing');
    if (Object.keys(g).length !== 2 || !Number.isSafeInteger(g.n) || (g.n as number) < 1) return forbid('malformed');
    if (typeof g.kind !== 'string' || !GESTURE_KINDS.includes(g.kind)) return forbid('kind');
    const n = g.n as number;
    if (n < this.#stamp.n) return forbid('replayed');
    if (n === this.#stamp.n && this.#stamp.used >= 4) return forbid('spent');
    this.#stamp = n === this.#stamp.n ? { n, used: this.#stamp.used + 1 } : { n, used: 1 };
    // the host composes: the stamp and the focus never reach the mod; hsid and repo are the host's
    const focus = args.focus as { hsid?: unknown } | undefined;
    const composed: Record<string, unknown> = {};
    for (const k of Object.keys(args)) if (!['gesture', 'focus', 'hsid', 'repo', 'paradigm'].includes(k)) composed[k] = args[k];
    if (focus && typeof focus.hsid === 'string') Object.assign(composed, { hsid: focus.hsid, repo: PREVIEW_DIM_REPO });
    const relayedFor = { principal: this.principal, connId: this.connId, surface: 'gui' };
    if (mod.silent && p.commandId === 'dim.op') return new Promise(() => undefined);
    const runIt = (): unknown => ({ result: mod.run(String(p.commandId), composed, relayedFor, (kind, payload) => this.append(kind, { ...payload, relayedFor }, undefined, { principal: `${HUMAN_PRINCIPAL.replace(/\/[^/]*$/, '')}/mod-gnomon.dimension`, scope: { repo: PREVIEW_DIM_REPO } })) });
    // DEV (P4b-3): held until the test releases it, then answered in the order it came
    if (mod.holding && p.commandId === 'dim.op') return new Promise((res) => void mod.waiting.push(() => res(runIt())));
    const result = mod.run(String(p.commandId), composed, relayedFor, (kind, payload) => this.append(kind, { ...payload, relayedFor }, undefined, { principal: `${HUMAN_PRINCIPAL.replace(/\/[^/]*$/, '')}/mod-gnomon.dimension`, scope: { repo: PREVIEW_DIM_REPO } }));
    return { result };
  }

  async #answer(method: string, p: Record<string, unknown>): Promise<unknown> {
    const head = this.rows.length ? this.rows[this.rows.length - 1]!.seq : 0;
    switch (method) {
      case 'hello': {
        const clientNonce = String(p.clientNonce ?? '');
        const offered = Array.isArray(p.features) ? p.features.filter((x): x is string => typeof x === 'string') : [];
        const features = offered.filter((x) => GUI_FEATURES.includes(x));
        this.#nonce = bytesToBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
        const serverSig = await sign(this.#key, authServerPreimage(this.#nonce, clientNonce, this.#endpointPath, { clientApi: RPC, features }));
        const hello: HelloResult = { clientApi: RPC, features, nonce: this.#nonce, clientNonce, serverKeyId: this.#key.keyId, serverSig, clientApiId: CLIENT_API_ID, kitId: 'kit:v1' };
        return hello;
      }
      case 'auth':
        // #gui-prefs: a fixture that names prefs is a kernel that holds this device's preferences (the auth result's `prefs`)
        return { guiToken: 'preview-gui-token', principal: this.principal, connId: this.connId, ...(this.#prefs ? { prefs: structuredClone(this.#prefs) } : {}) };
      case 'status':
        if (this.apps) return { ...structuredClone(this.#status), apps: this.apps.status() };
        // #gui-folder-field: the kernel opens the chooser (a shot sets __ffPreview.chooser false for no-chooser)
        // founder report 2026-10-23 (dictation at the caret): a shot may show live words (__vxPreview.capture: status.voice.capture)
        // #gui-session-hide: a fixture that names sessionsHidden gets the live set, as of the head (status.log.seq)
        if (Array.isArray(this.#status.sessionsHidden)) return { ...withCapture(structuredClone(this.#status)), sessionsHidden: [...this.#hidden()], log: { seq: this.rows.length ? this.rows[this.rows.length - 1]!.seq : 0 } };
        return { ...withCapture(structuredClone(this.#status)), folders: { chooser: previewFolders().chooser !== false }, ...(previewFolders().mods ? { mods: previewFolders().mods } : {}), ...(previewFolders().local ? { local: previewFolders().local } : {}) };
      case 'log.read': {
        if (p.follow === true) {
          this.#following = true;
          queueMicrotask(() => this.#resolveFollowed());
          return { subscription: 'sub:preview', since: head, logId: PREVIEW_LOG_ID, head };
        }
        // a resume reads on from its cursor (the live board's reconnect); the first read has none
        const since = p.since && typeof p.since === 'object' && Number.isSafeInteger((p.since as { seq?: unknown }).seq) ? ((p.since as { seq: number }).seq) : 0;
        return { rows: since > 0 ? this.rows.filter((r) => r.seq > since) : this.rows, next: head, cursor: { logId: PREVIEW_LOG_ID, seq: head }, head, caughtUp: true, logId: PREVIEW_LOG_ID };
      }
      case 'mod.command':
        return this.#dimCommand(p);
      case 'approve': {
        const cardId = String(p.cardId ?? '');
        const req = this.rows.find((r) => r.view === 'full' && r.event.kind === 'approval.request' && (r.event.payload as { card?: { cardId?: string } }).card?.cardId === cardId);
        if (!req || req.view !== 'full') throw refusal('NOT_FOUND', 'unknown-card', 'no pending card with that id (preview)');
        if (this.apps?.card()?.cardId === cardId) {
          await new Promise((r) => setTimeout(r, 700)); // the Mac asks for the password
          this.apps.accept();
        }
        this.append('approval.decide', { cardId, decision: String(p.decision ?? ''), presence: 'fresh', via: 'gui' }, req.event.session);
        return { cardId, decided: true };
      }
      case 'log.append': {
        if (this.apps && typeof p.kind === 'string' && p.kind.startsWith('request.app.')) {
          try {
            return this.apps.request(p.kind, (p.payload ?? {}) as Record<string, unknown>);
          } catch (e) {
            const r = (e as { refusal?: { code: string; reason: string; message: string; data: Record<string, unknown> } }).refusal;
            if (!r) return new Promise(() => undefined);
            const out = refusal(r.code, r.reason, r.message);
            Object.assign(out.data.data as Record<string, unknown>, r.data);
            throw out;
          }
        }
        // #gui-session-hide (8.2:session-hide): owner rules are the kernel's; the preview refuses a live session like it
        if (p.kind === 'request.session.hide') {
          const pl = (p.payload ?? {}) as { hsid?: unknown; hidden?: unknown };
          if (typeof pl.hsid !== 'string' || typeof pl.hidden !== 'boolean') throw refusal('BAD_REQUEST', 'bad-params', 'request.session.hide takes {hsid, hidden}');
          if (this.#hidden().has(pl.hsid) === pl.hidden) return { hsid: pl.hsid, hidden: pl.hidden, changed: false };
          if (pl.hidden && this.#live(pl.hsid)) throw Object.assign(refusal('UNSUPPORTED', 'live', 'the session is still running: stop it first (Stop and remove)'), {});
          this.append('request.session.hide', { hsid: pl.hsid, hidden: pl.hidden }, pl.hsid);
          this.append('session.hidden', { hsid: pl.hsid, hidden: pl.hidden }, pl.hsid);
          return { hsid: pl.hsid, hidden: pl.hidden, changed: true };
        }
        // #gui-room: the human releases or enforces a lease (the kernel's answers, socket room requests.ts); a browser
        // test reads what the page sent (it sets __previewLeaseAsks to an array first)
        if (p.kind === 'request.lease.release' || p.kind === 'request.lease.enforce') {
          const asks = (globalThis as { __previewLeaseAsks?: unknown[] }).__previewLeaseAsks;
          if (Array.isArray(asks)) asks.push(structuredClone(p));
          const id = (p.payload as { leaseId?: unknown } | undefined)?.leaseId;
          const rooms = (Array.isArray(this.#status.rooms) ? this.#status.rooms : []) as Array<{ leases: Array<Record<string, unknown>> }>;
          const room = rooms.find((r) => r.leases.some((l) => l.leaseId === id));
          const lease = room?.leases.find((l) => l.leaseId === id);
          if (!room || !lease) throw refusal('NOT_FOUND', 'not-found', 'no such lease: it was released, or it never was');
          if (p.kind === 'request.lease.release') {
            room.leases = room.leases.filter((l) => l !== lease);
            this.append('lease.released', { leaseId: id, gen: lease.gen, reason: 'human' }, lease.holder as string);
            return { leaseId: id, released: true };
          }
          if ('resource' in (lease.target as object)) return { leaseId: id, gen: lease.gen, state: lease.state, changed: false };
          if (lease.state === 'enforced') return { leaseId: id, gen: lease.gen, state: 'enforced', changed: false };
          lease.state = 'enforced';
          lease.gen = (lease.gen as number) + 1;
          this.append('lease.enforced', { leaseId: id, gen: lease.gen, connId: this.connId }, lease.holder as string);
          return { leaseId: id, gen: lease.gen, state: 'enforced', changed: true };
        }
        // #gui-folder-field: request.folder.* answered from the preview set (a shot may override it: __ffPreview)
        if (typeof p.kind === 'string' && p.kind.startsWith('request.folder.')) return previewFolderAnswer(p.kind, (p.payload ?? {}) as Record<string, unknown>);
        // #gui-offer-slip: the kernel decides the offer (offer.decided on the offer's own conversation)
        const pl = (p.payload ?? {}) as { offerId?: unknown; decision?: unknown };
        if (p.kind === 'request.offer.decide' && typeof pl.offerId === 'string') {
          const shown = this.rows.find((r) => r.view === 'full' && r.event.kind === 'offer.shown' && (r.event.payload as { offerId?: string }).offerId === pl.offerId);
          if (shown && shown.view === 'full') this.append('offer.decided', { offerId: pl.offerId, hsid: shown.event.session, decision: String(pl.decision) }, shown.event.session);
        }
        // #gui-mcp-servers: an enable raises a card (pending) unless a shot refuses it (__mcpPreview.refuse)
        if (typeof p.kind === 'string' && p.kind.startsWith('request.mcp.')) {
          const m = (globalThis as { __mcpPreview?: { refuse?: [string, string, string, Record<string, unknown>?] } }).__mcpPreview;
          if (m?.refuse) {
            const r = refusal(m.refuse[0], m.refuse[1], m.refuse[2]);
            Object.assign(r.data.data as Record<string, unknown>, m.refuse[3] ?? {});
            throw r;
          }
          // #batch-card: request.mcp.enable{servers} raises ONE card for every server (the kernel names them in ids)
          const servers = (p.payload as { servers?: Array<{ id?: unknown }> } | undefined)?.servers;
          if (p.kind === 'request.mcp.enable' && Array.isArray(servers)) return { pending: true, cardId: 'card:01JPREVIEWMCPCARD0000000001', id: servers[0]?.id, ids: servers.map((s) => s.id) };
          return p.kind === 'request.mcp.enable' && (p.payload as { id?: unknown } | undefined)?.id !== 'first-party:paradigm' ? { pending: true, cardId: 'card:01JPREVIEWMCPCARD0000000001', id: (p.payload as { id?: unknown }).id } : { ok: true };
        }
        // founder report 2026-10-23 (input selection): a shot may refuse the input change (__vxPreview.input)
        if (p.kind === 'request.voice.client' && (p.payload as { op?: unknown } | undefined)?.op === 'select-input' && previewVoice().input) throw previewVoice().input!;
        // #voice-reply-mode: the kernel keeps Speak and show | Show only (status.voice.replyMode)
        if (p.kind === 'request.voice.client' && (p.payload as { op?: unknown } | undefined)?.op === 'reply-mode') {
          const v = (this.#status.voice ??= {}) as Record<string, unknown>;
          v.replyMode = (p.payload as { mode?: unknown }).mode === 'show' ? 'show' : 'speak';
        }
        // #gui-prefs: a fixture whose status names the send ceiling (the voice-paused ones) follows a rung choice as the
        // kernel does: the ceiling comes from the attach request, Off detaches. Other fixtures keep their fixed status
        if (p.kind === 'voice.session.start' || p.kind === 'voice.session.end') {
          const v = this.#status.voice as Record<string, unknown> | undefined;
          if (v && typeof v === 'object' && 'send' in v) {
            const pl = (p.payload ?? {}) as { hsid?: unknown; mode?: unknown; send?: unknown };
            if (p.kind === 'voice.session.end') Object.assign(v, { attached: false, send: null });
            else Object.assign(v, { attached: true, hsid: pl.hsid, ceiling: pl.mode, send: pl.mode === 'conversation' ? (pl.send === 'word' || pl.send === 'pieces' ? pl.send : 'key') : null });
          }
        }
        return { ok: true };
      }
      case 'session.stop': {
        // #gui-session-hide "Stop and remove": the preview's session ends at once
        const hsid = String(p.hsid ?? '');
        if (this.#live(hsid)) setTimeout(() => this.append('session.exited', { hsid, reason: 'stopped', code: 0 }, hsid), 150);
        return { signals: ['control_request:interrupt', 'stdin:close'], exited: false };
      }
      case 'session.send':
        // founder report 2026-10-23: a shot may refuse the send the way the kernel refuses an unverified voice draft (__vxPreview.send)
        if (previewVoice().send) throw previewVoice().send!;
        return { ok: true };
      case 'request.app.window':
        // #gui-session-window: the small window's answer to a show, or its open-main (recorded in `sent`)
        return { ok: true };
      case 'mod.view': {
        if (this.#paradigm && p.name === PARADIGM_CONTEXT_MOD && p.viewId === PARADIGM_CONTEXT_VIEW) return paradigmContextView(this.#paradigm, p);
        // S5: the Workshop strip from the REAL mod model over these rows; every cap must pass the contracts check the
        // kernel gate runs (modhost/block.ts), else the preview refuses like the kernel would
        const views = ((this.#status.mods as { views?: Array<{ name: string; viewId: string }> } | undefined)?.views ?? []);
        if (!views.some((v) => v.name === p.name && v.viewId === p.viewId) || p.name !== 'gnomon.workshop') throw refusal('NOT_FOUND', 'not-running', `mod ${String(p.name)} is not running (preview)`);
        const block = workshopBlock(this.rows, { motion: 'full', theme: 'day' });
        const bad = capsOf(block).map(checkCap).find((c) => !c.ok);
        if (bad && !bad.ok) throw refusal('BAD_REQUEST', 'block', bad.why);
        return { label: 'mod:workshop', dev: false, block };
      }
      case 'session.open':
        // #gui-room: a browser test reads what the page asked for (it sets __previewOpens to an array first)
        if (Array.isArray((globalThis as { __previewOpens?: unknown[] }).__previewOpens)) (globalThis as { __previewOpens?: unknown[] }).__previewOpens!.push(structuredClone(p));
        throw refusal('UNAVAILABLE', 'preview', 'this is the GUI fixture preview: there is no kernel, so no session was opened');
      default:
        throw refusal('NOT_FOUND', 'unknown-method', `the preview kernel does not answer ${method}`);
    }
  }
}

/**
 * A WebSocket stand-in over a FakeKernel: the shape core/client.ts webSocketTransport uses (readyState, send,
 * close, onopen/onmessage/onclose/onerror). The page installs it as globalThis.WebSocket before app.ts connects.
 */
export function fakeWebSocketClass(make: (url: string) => FakeKernel): new (url: string) => unknown {
  return class FakeWebSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onerror: (() => void) | null = null;
    readonly #k: FakeKernel;
    /** the kernel's connection this socket is (a reconnect gives the SAME kernel a new one) */
    readonly #conn: string;
    constructor(url: string) {
      this.#k = make(url);
      this.#conn = this.#k.connId;
      this.#k.onMessage = (data) => this.onmessage?.({ data });
      this.#k.onClose = (code) => {
        this.readyState = 3;
        this.onclose?.({ code });
      };
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(s: string): void {
      this.#k.send(s);
    }
    close(): void {
      // a socket a reconnect replaced closes by itself: the kernel's live connection is another one (Aegis N1)
      if (this.#conn !== this.#k.connId) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        return void setTimeout(() => this.onclose?.({ code: 1000 }), 0);
      }
      this.#k.close();
    }
  };
}

/* ── #gui-folder-field (DEV ONLY): the folder requests over a preview set of folders ─────────────────────────────── */
interface FolderPreview {
  chooser?: boolean;
  recent?: Array<{ real: string; display: string; repoName: string; lastUsedAt: string }>;
  /** path → check answer (anything else: ok inside the home) */
  check?: Record<string, Record<string, unknown>>;
  /** the chooser's answer; 'hold' keeps it open */
  choose?: Record<string, unknown> | 'hold';
  /** a status.mods to show (Mods › Configure needs a configurable mod) */
  mods?: Record<string, unknown>;
  /** a status.local to show (Settings › Local model, for the runner field) */
  local?: Record<string, unknown>;
}
const PREVIEW_HOME = '/Users/you';
/** DEV ONLY: a screenshot script's voice overrides (refuse a send or an input change with this kernel refusal). */
interface VoicePreview { send?: ReturnType<typeof refusal>; input?: ReturnType<typeof refusal> }
function previewVoice(): VoicePreview {
  const o = (globalThis as { __vxPreview?: { send?: [string, string, string, Record<string, unknown>?]; input?: [string, string, string] } }).__vxPreview ?? {};
  const mk = (a?: [string, string, string, Record<string, unknown>?]) => {
    if (!a) return undefined;
    const r = refusal(a[0], a[1], a[2]);
    Object.assign(r.data.data as Record<string, unknown>, a[3] ?? {});
    return r;
  };
  return { send: mk(o.send), input: mk(o.input) };
}
/** DEV ONLY: a screenshot script's live capture (status.voice.capture), so the composer ghost can be shot. */
function withCapture(st: Record<string, unknown>): Record<string, unknown> {
  const c = (globalThis as { __vxPreview?: { capture?: Record<string, unknown> } }).__vxPreview?.capture;
  if (!c || !st.voice || typeof st.voice !== 'object') return st;
  return { ...st, voice: { ...(st.voice as Record<string, unknown>), capture: c } };
}
function previewFolders(): FolderPreview {
  return ((globalThis as { __ffPreview?: FolderPreview }).__ffPreview ?? {}) as FolderPreview;
}
const day = (d: number, hm: string): string => {
  const t = new Date();
  t.setDate(t.getDate() - d);
  const [h, m] = hm.split(':').map(Number);
  t.setHours(h!, m!, 0, 0);
  return t.toISOString();
};
export const PREVIEW_RECENTS = [
  { real: `${PREVIEW_HOME}/Documents/GitHub/a-paradigm`, display: '~/Documents/GitHub/a-paradigm', repoName: 'a-paradigm', lastUsedAt: day(0, '14:06') },
  { real: `${PREVIEW_HOME}/Documents/GitHub/a-atelier`, display: '~/Documents/GitHub/a-atelier', repoName: 'a-atelier', lastUsedAt: day(0, '11:40') },
  { real: `${PREVIEW_HOME}/Documents/GitHub/clients/northwind/billing-reconciliation-service-for-the-eu-subsidiaries-2026`, display: '~/Documents/GitHub/clients/northwind/billing-reconciliation-service-for-the-eu-subsidiaries-2026', repoName: 'billing-reconciliation-service-for-the-eu-subsidiaries-2026', lastUsedAt: day(1, '09:12') },
  { real: `${PREVIEW_HOME}/neurons`, display: '~/neurons', repoName: 'neurons', lastUsedAt: day(4, '10:00') },
  { real: '/Volumes/Work/client-site', display: '/Volumes/Work/client-site', repoName: 'client-site', lastUsedAt: day(6, '10:00') },
  { real: `${PREVIEW_HOME}/Documents/GitHub/warpline`, display: '~/Documents/GitHub/warpline', repoName: 'warpline', lastUsedAt: day(11, '10:00') },
];
function previewCheck(path: string): Record<string, unknown> {
  const over = previewFolders().check?.[path];
  if (over) return over;
  const real = path.startsWith('~/') ? `${PREVIEW_HOME}${path.slice(1)}` : path;
  const display = real.startsWith(`${PREVIEW_HOME}/`) ? `~${real.slice(PREVIEW_HOME.length)}` : real;
  const inside = real.startsWith(`${PREVIEW_HOME}/`);
  return { ok: true, why: inside ? 'ok' : 'outside-home', real, display, name: real.split('/').pop() ?? real, home: inside ? 'inside' : 'outside' };
}
function previewFolderAnswer(kind: string, payload: Record<string, unknown>): unknown {
  const f = previewFolders();
  if (kind === 'request.folder.recent') return { recent: f.recent ?? PREVIEW_RECENTS };
  if (kind === 'request.folder.check') return previewCheck(String(payload.path ?? ''));
  if (payload.cancel === true) return { cancelled: true, closed: true };
  if (f.choose === 'hold') return new Promise(() => undefined);
  return f.choose ?? { cancelled: true };
}
