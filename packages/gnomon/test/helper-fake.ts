/**
 * An in-memory stand-in for the signed helper (`gnomon-helper:v2`, helper 1.6.0 arms + session push): software
 * P-256 keys play the Secure Enclave, `touch` plays the human. Tests only —
 * it behaves like packages/gnomon-helper/darwin (domain allowlist per key,
 * DER signatures, per-connId cached unlocks, no-unlock, presence-denied;
 * round 2: root signs rows only, a cached unlock signs decisions only,
 * key.list, key.create refuses another generation without a root-signed
 * rotate statement, key.delete takes presence unless this instance created
 * the gen, the helper's own prompt line).
 */
import { createHash, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { HelperRefusal, HelperUnavailableError, versionAtLeast, type HelperPush, type HelperReply, type HelperSessionCause, type HelperTransport } from '../src/kernel/identity/helper.js';
import { BatchRefusal, checkDecisionBatch, clickDecisionRefusal } from '../src/kernel/identity/decision-batch.js';
import { canonicalJson } from '@a-company/gnomon-contracts';
import { readBootSession } from '../src/kernel/log/boot.js';

const DOMAINS: Record<string, string[]> = { root: ['gnomon:row-sig:v1\n'], approvals: ['gnomon:approve:v1\n', 'gnomon:presence:v1\n'] };
const CACHED_DOMAINS = ['gnomon:approve:v1\n'];
const ARM_DOMAINS = ['gnomon:approve-voice:v1\n']; // G-BRK-06: in no other list
const d12 = (m: Buffer): string => createHash('sha256').update(m).digest('hex').slice(0, 12);

/** The helper's own prompt line, as packages/gnomon-helper/darwin/Sources/gnomon-helper/Protocol.swift helperLine builds it (Aegis MEDIUM-3). */
export function helperLine(key: string, msgs: readonly Buffer[]): string {
  const parts = [`Gnomon Helper: ${key} key signs ${msgs.length}: ${msgs.map(d12).join(' ')}`];
  for (const m of msgs) {
    const nl = m.indexOf(0x0a);
    if (nl < 0) continue;
    const domain = m.subarray(0, nl).toString();
    if (domain === 'gnomon:row-sig:v1') {
      let obj: Record<string, unknown> | null = null;
      try {
        obj = JSON.parse(m.subarray(nl + 1).toString()) as Record<string, unknown>;
      } catch {
        obj = null;
      }
      if (obj && typeof obj === 'object') {
        let what = typeof obj.schemaVersion === 'string' ? obj.schemaVersion : 'row';
        if (typeof obj.kind === 'string') what += ` ${obj.kind}`;
        if (typeof obj.cardId === 'string') what += ` card ${obj.cardId.slice(0, 40)}`;
        if (typeof obj.contentHash === 'string') what += ` ${obj.contentHash.slice(0, 19)}`;
        parts.push(`row ${what.slice(0, 160)}`);
      }
    } else if (domain === 'gnomon:approve:v1') {
      const f = m.subarray(nl + 1).toString().split('\n');
      // decisionSig v2 (P8-D98): a marker first line, then the v1 fields, then the answer digest
      const v2 = f[0] === 'gnomon:decision:v2';
      if (v2) f.shift();
      if (f.length >= 3) parts.push(`decision ${f[1]!.slice(0, 24)} on ${f[0]!.slice(0, 40)} ${f[2]!.slice(0, 19)}${v2 && f.length >= 5 ? ` answer ${f[4]!.slice(0, 19)}` : ''}`);
    }
  }
  return parts.join('; ');
}

export interface FakeHelperOptions {
  /** presence.available: false = no Touch ID / passcode on this Mac */
  touchId?: boolean;
  /** false = the human declines every prompt */
  touch?: boolean;
  /** sign with this key instead of the real one (an impostor / broken helper) */
  wrongKey?: boolean;
  /** refuse sign {mode:'click'} (a helper with no click class) */
  noClick?: boolean;
  /** the win32 shape (W4 phase B): a SEPARATE presence key signs a fresh sign's presence message (the 2nd) */
  presenceKey?: boolean;
  /** corrupt the n-th signature of a sign reply (0-based) */
  corruptSig?: number;
  /** the human approves this many prompts, then declines */
  touchesAllowed?: number;
  /** the helper process dies when it receives this op (e.g. 'key.create:approvals') */
  crashOn?: string;
  /** the `shown` field of a sign reply: undefined = the real line, null = dropped, a string = replaced */
  shown?: string | null;
  /** F4: helper 1.7.0 reports its unlock bounds on a kept fresh sign; undefined = a 1.6.0 helper (none) */
  bounds?: { idleSeconds: number; absoluteSeconds: number; maxSignatures: number };
  /** TD-2026-10-20-514: the helper version `info` reports; >= 1.8.0 takes decision.sign. Default 1.7.0 (the legacy path). */
  version?: string;
  /** called while a decision.sign prompt is "on screen" (tests: hold it, advance a clock) */
  duringPrompt?: () => void;
  /** S4: the stored presence mode at start (Mode.swift's keychain item); 'unreadable' = a malformed item */
  mode?: { mode: 'on' | 'off'; rowHash?: string } | 'unreadable';
  /** S4: click.sign refuses (no-click) once */
  clickSignFails?: boolean;
}

export class FakeHelper implements HelperTransport {
  readonly keys = new Map<string, { priv: KeyObject; pub: KeyObject }>();
  readonly unlocks = new Set<string>();
  /** helper 1.6.0: voice arms, a separate store keyed by armId */
  readonly arms = new Map<string, { human: string; voice: string }>();
  /** S4 (ClickKey.swift): one click key per connId; the stored mode (Mode.swift); a usable session */
  readonly clicks = new Map<string, { keyId: string; priv: KeyObject; x963: Buffer }>();
  mode: { mode: 'on' | 'off'; rowHash?: string } | 'unreadable' = { mode: 'on' };
  sessionUsable = true;
  clickOps: Array<{ op: string; connId: string }> = [];
  prompts: string[] = [];
  signs: Array<{ key: string; mode: string; connId?: string; n: number }> = [];
  #alive = true;
  readonly #exit: Array<() => void> = [];
  readonly #push: Array<(p: HelperPush) => void> = [];
  #seq = 0;

  onPush(cb: (p: HelperPush) => void): void {
    this.#push.push(cb);
  }

  /** The helper's session observer fires: every arm and unlock is invalidated, then one push goes out. */
  sessionEvent(cause: HelperSessionCause): HelperPush {
    const p: HelperPush = { push: 'session', cause, arms: [...this.arms.keys()].sort(), unlocks: this.unlocks.size, seq: ++this.#seq };
    this.arms.clear();
    this.unlocks.clear();
    this.clicks.clear();
    for (const cb of this.#push) cb(p);
    return p;
  }
  readonly #other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly createdHere = new Set<string>();
  /** every prompt as the helper would show it (caller text + the helper's own line) */
  shown: string[] = [];
  opts: FakeHelperOptions;

  /** `gen` = keys that already exist in this fake SE; null = an empty SE. */
  constructor(gen: string | null = 'test0001', opts: FakeHelperOptions = {}) {
    this.opts = opts;
    if (opts.mode !== undefined) this.mode = opts.mode;
    if (gen !== null) for (const k of ['root', 'approvals', ...(opts.presenceKey ? ['presence'] : [])]) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      this.keys.set(`${gen}.${k}`, { priv: privateKey, pub: publicKey });
    }
  }

  #certKeyPair: { priv: KeyObject; x963: Buffer } | null = null;
  /** The kernel-cert key: a P-256 key whose uncompressed point is the certKey (kernel-custody's shape). */
  #certKey(): { priv: KeyObject; x963: Buffer } {
    if (this.#certKeyPair === null) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      this.#certKeyPair = { priv: privateKey, x963: (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-65) };
    }
    return this.#certKeyPair;
  }

  get alive(): boolean {
    return this.#alive;
  }

  get version(): string {
    return this.opts.version ?? '1.7.0';
  }

  /** TD-2026-10-20-514: every FRESH presence evaluation this fake ran (sign fresh, decision.sign, arm.open, key.delete). */
  get evaluations(): number {
    return this.prompts.length;
  }

  onExit(cb: () => void): void {
    this.#exit.push(cb);
  }

  /** A fresh helper process over the same Secure Enclave: alive again, no unlocks, nothing created by it. */
  revive(): void {
    this.#alive = true;
    this.unlocks.clear();
    this.arms.clear();
    this.clicks.clear();
    this.createdHere.clear();
  }

  #touch(): boolean {
    if (this.opts.touch === false) return false;
    if (this.opts.touchesAllowed !== undefined) {
      if (this.opts.touchesAllowed <= 0) return false;
      this.opts.touchesAllowed--;
    }
    return true;
  }

  /** The helper process dies: unlocks gone, listeners told. */
  crash(): void {
    this.#alive = false;
    this.unlocks.clear();
    this.arms.clear();
    this.clicks.clear();
    for (const cb of this.#exit) cb();
  }

  async close(): Promise<void> {
    if (this.#alive) this.crash();
  }

  publicPem(key: 'root' | 'approvals' | 'presence', gen = 'test0001'): string {
    return this.keys.get(`${gen}.${key}`)!.pub.export({ type: 'spki', format: 'pem' }).toString();
  }

  x963(key: 'root' | 'approvals', gen = 'test0001'): string {
    const jwk = this.keys.get(`${gen}.${key}`)!.pub.export({ format: 'jwk' });
    return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64');
  }

  async request(req: Record<string, unknown>): Promise<HelperReply> {
    return this.handle(req);
  }

  /** Synchronous form (stands in for `gnomon-helper once`). */
  handle(req: Record<string, unknown>): HelperReply {
    if (!this.#alive) throw new HelperUnavailableError('exited', 'fake helper is down');
    if (this.opts.crashOn && this.opts.crashOn === `${String(req.op)}:${String(req.key)}`) {
      this.opts = { ...this.opts, crashOn: undefined }; // it dies once
      this.crash();
      throw new HelperUnavailableError('exited', 'fake helper died');
    }
    const k = this.keys.get(`${String(req.gen)}.${String(req.key)}`);
    switch (req.op) {
      case 'kernel.cert': {
        // the kernel certificate as KernelCert.swift issues it: the kernel key's PEM as `pub`, signed by a P-256 cert key
        // (the real boot session of this Mac, so requestKernelCert's boot check passes); the helper's own clock
        const ck = this.#certKey();
        const now = Date.now();
        const row = { schemaVersion: 'gnomon-kernel-cert:v1', kernelKeyId: req.kernelKeyId, pub: req.pub, logId: req.logId, boot: readBootSession(), pid: 1, pidVersion: 1, callerCdhash: 'ab'.repeat(20), startedAt: new Date(now - 1000).toISOString(), issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 24 * 3600_000).toISOString() };
        const msg = Buffer.from(`gnomon:kernel-cert:v1\n${canonicalJson(row)}`, 'utf8');
        return { cert: msg.toString('base64'), sig: cryptoSign('sha256', msg, { key: ck.priv, dsaEncoding: 'der' }).toString('base64'), certKey: ck.x963.toString('base64'), certKeyId: `sha256:${createHash('sha256').update(ck.x963).digest('hex')}`, boot: row.boot };
      }
      case 'info':
        return { ok: true, version: this.version, protocol: 'gnomon-helper:v2', pid: 1, unlocks: this.unlocks.size, arms: this.arms.size };
      case 'decision.sign': {
        if (!versionAtLeast(this.version, '1.8.0')) throw new HelperRefusal('bad-request', 'unknown op');
        if (req.keep !== undefined || req.mode !== undefined) throw new HelperRefusal('bad-request', 'decision.sign never keeps an unlock');
        const ak = this.keys.get(`${String(req.gen)}.approvals`);
        const rk = this.keys.get(`${String(req.gen)}.root`);
        if (!ak || !rk) throw new HelperRefusal('not-found', 'no key');
        const dec = (v: unknown): Buffer[] => (Array.isArray(v) ? v.map((m) => Buffer.from(String(m), 'base64')) : []);
        const approvals = dec(req.approvals);
        const root = dec(req.root);
        let line: string;
        try {
          if (typeof req.intent !== 'string') throw new BatchRefusal('bad-request', 'intent');
          line = checkDecisionBatch(approvals, root, Buffer.from(req.intent, 'base64')).line; // the helper's own rules (shared vectors)
        } catch (e) {
          if (e instanceof BatchRefusal) throw new HelperRefusal(e.code, e.why);
          throw e;
        }
        this.prompts.push(String(req.reason));
        this.shown.push(`${line}\n${String(req.reason)}`);
        this.opts.duringPrompt?.();
        if (!this.#touch()) throw new HelperRefusal('presence-denied', 'cancelled');
        this.signs.push({ key: 'decision', mode: 'fresh', n: approvals.length + root.length });
        // S4 (Mode.swift storedModeOf): a signed presence.mode batch stores its mode with the row hash of root[1]
        {
          const dRow = JSON.parse(root[0]!.subarray('gnomon:row-sig:v1\n'.length).toString('utf8')) as Record<string, unknown>;
          if (dRow.cardKind === 'presence.mode' && root.length === 2) {
            const mRow = JSON.parse(root[1]!.subarray('gnomon:row-sig:v1\n'.length).toString('utf8')) as Record<string, unknown>;
            const h = `sha256:${createHash('sha256').update(root[1]!).digest('hex')}`;
            if (mRow.mode === 'on') this.clicks.clear();
            this.mode = mRow.mode === 'off' ? { mode: 'off', rowHash: h } : { mode: 'on' };
          }
        }
        const signWith = (key: KeyObject, msgs: Buffer[], offset: number): string[] =>
          msgs.map((m, i) => cryptoSign('sha256', i + offset === this.opts.corruptSig ? Buffer.concat([m, Buffer.from('x')]) : m, { key: this.opts.wrongKey ? this.#other.privateKey : key, dsaEncoding: 'der' }).toString('base64'));
        return { ok: true, approvalSigs: signWith(ak.priv, approvals, 0), rootSigs: signWith(rk.priv, root, approvals.length), kept: false, ...(this.opts.shown === undefined ? { shown: line } : this.opts.shown === null ? {} : { shown: this.opts.shown }) };
      }
      case 'presence.available':
        return { available: this.opts.touchId !== false, biometrics: this.opts.touchId !== false };
      case 'key.list':
        return { ok: true, keys: [...this.keys.keys()].map((t) => ({ gen: t.split('.')[0], key: t.split('.')[1] })) };
      case 'key.create': {
        if (k) throw new HelperRefusal('exists', 'exists');
        const gen = String(req.gen);
        if ([...this.keys.keys()].some((t) => t.split('.')[0] !== gen)) this.#checkRotate(req, gen);
        this.createdHere.add(`${String(req.key)}.${gen}`); // round 3: the exact (key, gen) pair
        const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        this.keys.set(`${String(req.gen)}.${String(req.key)}`, { priv: privateKey, pub: publicKey });
        return { ok: true, publicKey: this.x963(req.key as 'root', String(req.gen)) };
      }
      case 'key.delete': {
        if (!this.createdHere.has(`${String(req.key)}.${String(req.gen)}`)) {
          this.prompts.push(String(req.reason));
          this.shown.push(`${String(req.reason)}\nGnomon Helper: DELETE the ${String(req.key)} key of generation ${String(req.gen)}`);
          if (!this.#touch()) throw new HelperRefusal('presence-denied', 'cancelled');
        }
        return { ok: true, deleted: this.keys.delete(`${String(req.gen)}.${String(req.key)}`), statement: 'eA==' };
      }
      case 'key.public':
        if (!k) throw new HelperRefusal('not-found', 'no key');
        return { ok: true, publicKey: this.x963(req.key as 'root', String(req.gen)) };
      case 'unlock.drop':
        return { ok: true, dropped: this.unlocks.delete(String(req.connId)) };
      case 'conn.close': {
        const c = String(req.connId);
        const closed = [...this.arms].filter(([, a]) => a.human === c || a.voice === c).map(([id]) => id);
        for (const id of closed) this.arms.delete(id);
        return { ok: true, dropped: this.unlocks.delete(c), arms: closed, click: this.clicks.delete(c) };
      }
      case 'presence.mode': {
        if (this.mode === 'unreadable') throw new HelperRefusal('mode-unreadable', 'the stored presence mode is malformed');
        return { ok: true, mode: this.mode.mode, ...(this.mode.rowHash ? { rowHash: this.mode.rowHash } : {}) };
      }
      case 'presence.mode.on':
        this.clicks.clear();
        this.mode = { mode: 'on' };
        return { ok: true, stored: true, mode: 'on' };
      case 'click.open': {
        const c = String(req.connId);
        this.clickOps.push({ op: 'open', connId: c });
        if (req.appBound !== true) throw new HelperRefusal('click-refused', 'a click key binds only an app-bound GUI connection');
        if (this.mode === 'unreadable' || this.mode.mode !== 'off' || this.mode.rowHash !== req.modeRowHash) throw new HelperRefusal('click-refused', 'Touch ID is not switched off by that signed row');
        if (!this.sessionUsable) throw new HelperRefusal('session-locked', 'locked');
        this.clicks.delete(c);
        if (this.clicks.size >= 8) throw new HelperRefusal('click-refused', 'full');
        const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const jwk = publicKey.export({ format: 'jwk' });
        const x963 = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
        const keyId = `click:${createHash('sha256').update(x963).digest('hex').slice(0, 32)}`;
        this.clicks.set(c, { keyId, priv: privateKey, x963 });
        return { ok: true, keyId, publicKey: x963.toString('base64'), bounds: { absoluteSeconds: 43200, maxSignatures: 512, perMinute: 60 } };
      }
      case 'click.sign': {
        const c = String(req.connId);
        this.clickOps.push({ op: 'sign', connId: c });
        const msgs = Array.isArray(req.messages) ? req.messages.map((m) => Buffer.from(String(m), 'base64')) : [];
        for (const m of msgs) {
          const why = clickDecisionRefusal(m);
          if (why) throw new HelperRefusal('domain-refused', why);
        }
        if (!this.sessionUsable) {
          this.clicks.clear();
          throw new HelperRefusal('no-click', 'locked');
        }
        const e = this.clicks.get(c);
        if (!e || e.keyId !== req.keyId) throw new HelperRefusal('no-click', 'no live click key with this id for this connection');
        if (this.opts.clickSignFails) {
          this.opts = { ...this.opts, clickSignFails: false };
          this.clicks.delete(c);
          throw new HelperRefusal('no-click', 'the click key no longer signs');
        }
        return { ok: true, keyId: e.keyId, sigs: msgs.map((m) => cryptoSign('sha256', m, { key: e.priv, dsaEncoding: 'der' }).toString('base64')) };
      }
      case 'arm.close':
        return { ok: true, closed: this.arms.delete(String(req.armId)) };
      case 'arm.close-all': {
        const n = this.arms.size;
        this.arms.clear();
        return { ok: true, closed: n };
      }
      case 'arm.open': {
        const k = this.keys.get(`${String(req.gen)}.approvals`); // arm ops always use the approvals key
        if (!k) throw new HelperRefusal('not-found', 'no key');
        if (this.arms.has(String(req.armId))) throw new HelperRefusal('arm-exists', 'live');
        const msgs = (req.messages as string[]).map((m) => Buffer.from(m, 'base64'));
        for (const m of msgs) if (!DOMAINS.approvals!.some((d) => m.subarray(0, d.length).toString() === d)) throw new HelperRefusal('domain-refused', 'domain');
        this.prompts.push(String(req.reason));
        if (!this.#touch()) throw new HelperRefusal('presence-denied', 'cancelled');
        this.arms.set(String(req.armId), { human: String(req.humanConnId), voice: String(req.voiceConnId) });
        return { ok: true, armId: req.armId, kept: true, shown: 'arm', sigs: msgs.map((m) => cryptoSign('sha256', m, { key: k.priv, dsaEncoding: 'der' }).toString('base64')) };
      }
      case 'arm.sign': {
        const k = this.keys.get(`${String(req.gen)}.approvals`); // arm ops always use the approvals key
        if (!k) throw new HelperRefusal('not-found', 'no key');
        const msgs = (req.messages as string[]).map((m) => Buffer.from(m, 'base64'));
        for (const m of msgs) if (!ARM_DOMAINS.some((d) => m.subarray(0, d.length).toString() === d)) throw new HelperRefusal('domain-refused', 'domain');
        const a = this.arms.get(String(req.armId));
        if (!a || a.human !== req.humanConnId || a.voice !== req.voiceConnId) throw new HelperRefusal('no-arm', 'no arm');
        return { ok: true, armId: req.armId, sigs: msgs.map((m) => cryptoSign('sha256', m, { key: k.priv, dsaEncoding: 'der' }).toString('base64')) };
      }
      case 'unlock.drop-all': {
        const n = this.unlocks.size;
        this.unlocks.clear();
        return { ok: true, dropped: n };
      }
      case 'sign': {
        if (!k) throw new HelperRefusal('not-found', 'no key');
        const msgs = (req.messages as string[]).map((m) => Buffer.from(m, 'base64'));
        if (req.keep !== undefined && typeof req.keep !== 'boolean') throw new HelperRefusal('bad-request', 'keep must be a boolean');
        // 'click' (the win32 helper, W4 phase A): the approvals key, decision messages only, no prompt, no unlock
        const allowed = req.mode === 'cached' || req.mode === 'click' ? CACHED_DOMAINS : DOMAINS[String(req.key)]!;
        for (const m of msgs) if (!allowed.some((d) => m.subarray(0, d.length).toString() === d)) throw new HelperRefusal('domain-refused', 'domain');
        const line = helperLine(String(req.key), msgs);
        const conn = typeof req.connId === 'string' ? req.connId : undefined;
        if (req.mode === 'click') {
          if (req.key !== 'approvals' || this.opts.noClick) throw new HelperRefusal('presence-unavailable', 'no click class here');
        } else if (req.mode === 'cached') {
          if (req.key !== 'approvals' || !conn || !this.unlocks.has(conn)) throw new HelperRefusal('no-unlock', 'no unlock');
        } else {
          this.prompts.push(String(req.reason));
          this.shown.push(`${String(req.reason)}\n${line}`);
          if (!this.#touch()) throw new HelperRefusal('presence-denied', 'cancelled');
        }
        let kept = req.mode === 'cached';
        if (req.mode === 'fresh' && req.keep === true && conn) {
          this.unlocks.add(conn);
          kept = true;
        }
        this.signs.push({ key: String(req.key), mode: String(req.mode), ...(conn ? { connId: conn } : {}), n: msgs.length });
        const priv = this.opts.wrongKey ? this.#other.privateKey : k.priv;
        const presence = this.opts.presenceKey && req.mode === 'fresh' ? this.keys.get(`${String(req.gen)}.presence`)!.priv : null;
        const sigs = msgs.map((m, i) => {
          const s = cryptoSign('sha256', i === this.opts.corruptSig ? Buffer.concat([m, Buffer.from('x')]) : m, { key: presence && i === 1 ? presence : priv, dsaEncoding: 'der' });
          return s.toString('base64');
        });
        // #first-run I1 falsifiers: a broken / impostor helper drops (null) or replaces its own prompt line
        return { ok: true, sigs, kept, ...(kept && req.mode === 'fresh' && this.opts.bounds ? { bounds: this.opts.bounds } : {}), ...(this.opts.shown === undefined ? { shown: line } : this.opts.shown === null ? {} : { shown: this.opts.shown }) };
      }
      default:
        throw new HelperRefusal('bad-request', 'unknown op');
    }
  }

  #checkRotate(req: Record<string, unknown>, toGen: string): void {
    const r = req.rotate as { fromGen?: unknown; statement?: unknown; sig?: unknown } | undefined;
    if (!r) throw new HelperRefusal('other-generation', 'keys of another generation exist');
    const root = this.keys.get(`${String(r.fromGen)}.root`);
    const st = Buffer.from(String(r.statement), 'base64');
    const prefix = 'gnomon:row-sig:v1\n';
    let obj: Record<string, unknown> = {};
    try {
      obj = JSON.parse(st.subarray(prefix.length).toString());
    } catch {
      /* refused below */
    }
    if (!st.subarray(0, prefix.length).equals(Buffer.from(prefix)) || obj.schemaVersion !== 'gnomon-root-rotate:v1' || obj.fromGen !== r.fromGen || obj.toGen !== toGen) throw new HelperRefusal('rotate-refused', 'statement');
    if (!root || !cryptoVerify('sha256', st, { key: root.pub, dsaEncoding: 'der' }, Buffer.from(String(r.sig), 'base64'))) throw new HelperRefusal('rotate-refused', 'signature');
  }
}

/**
 * TD-2026-10-20-514: a helper 1.8.0 fake that counts FRESH presence evaluations (`evaluations`). Software P-256 plays
 * both keys; decision.sign runs the helper's binding rules through the shared vectors' TS mirror.
 */
export class CountingFakeHelper extends FakeHelper {
  constructor(gen: string | null = 'test0001', opts: FakeHelperOptions = {}) {
    super(gen, { version: '1.8.0', ...opts });
  }
}
