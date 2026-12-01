/**
 * @symbol #click-approvals
 *
 * #click-approvals (S4 on macOS; TD-2026-11-29-496, Aegis click ruling B1-B5): the kernel side of "Touch ID off".
 *
 *   mode     the helper's stored presence mode (its keychain item, Mode.swift) is the switch. At every kernel start
 *            the kernel reads it and, for off, looks for the root-decided presence.mode card in its OWN log whose
 *            signed row hashes to the helper's rowHash (findOffRow). Missing, mismatched or unreadable: it calls
 *            presence.mode.on and logs approval.presence.mode{mode:'on', cause}. Fail closed.
 *   arming   B1 interim (founder (1)): click mode is armed ONCE PER KERNEL START (not per connection) by one ordinary
 *            presence taken on an app-bound connection, logged approval.click.armed (Aegis F1). The off card's own
 *            password also arms the launch, only when it was decided on an app-bound connection (Aegis F5). App-bound = a GUI connection whose launch token was minted on the wrapper channel
 *            (cli/launch-tty.ts serveWrapperChannel, launchAppBound) and loaded with surface 'wrapper'. gui.open, the
 *            terminal and a browser tab are never app-bound, so they never arm and never hold a click key.
 *   keys     one helper click key per app-bound connection (the per-connection connId, never unlockKeyOf's `udev:`),
 *            opened on the next decision only (never in the background) and logged approval.click.opened; dropped
 *            on conn.close, a session event, the mode going on or a failed sign, logged approval.click.revoked.
 *   identity #wrapper-identity (8.2.4, TD-2026-11-30-560): with Touch ID off, the kernel asks the signed helper
 *            (>= 1.12.0) whether the process at the other end of the wrapper channel is Gnomon.app by code identity
 *            (wrapper.identity, no presence), at start() and again after every helper exit (the respawned helper takes
 *            the channel afresh). Verified: the first app-bound connection that clicks (or asks to arm) arms the launch
 *            with no password, logged approval.click.armed{via:'app-identity', connId, modeRowHash, wrapperCdhash}
 *            BEFORE its first click key opens (the row names the connection, as every armed row does). Not verified,
 *            or an older helper: wrapper.identity{ok:false, why} and arm() is exactly the password path. Touch ID on:
 *            never asked.
 *   on       turning Touch ID back on is a narrowing: no presence, any human principal (GUI or CLI).
 *
 * The kernel picks the click path (the broker asks macClickRefusal and this module); the GUI never asks for it. A
 * failed click falls back to the normal presence path, never a silent approval.
 */
import { canonicalJson, CLICK_UNLOCK_LASTS, type ClickArmedVia } from '@a-company/gnomon-contracts';
import { KeyRing, signaturePreimage } from '../log/signer.js';
import { presenceModeRowHash, PRESENCE_MODE_SCHEMA } from '../identity/decision-batch.js';
import type { PresenceBinding, PresencePurpose, PresenceToken } from '../identity/presence.js';
import type { WrapperIdentityAnswer } from '../identity/helper.js';

export type ClickLog = (kind: string, payload: Record<string, unknown>, ids?: { connId?: string }) => Promise<void>;

/** The helper ops click mode needs (identity/hardware.ts HelperApprovalsKey implements them). */
export interface ClickHelperPort {
  presenceMode(): Promise<{ mode: 'on' | 'off'; rowHash: string | null }>;
  presenceModeOn(): Promise<boolean>;
  clickOpen(connId: string, modeRowHash: string): Promise<{ keyId: string; publicKey: string; bounds: Record<string, unknown> }>;
  clickSign(connId: string, keyId: string, preimage: Buffer): Promise<string>;
  provePresence(purpose: PresencePurpose, binding: PresenceBinding, connId: string, prompt: string): Promise<PresenceToken>;
  /** #wrapper-identity (helper 1.12.0): never throws; a port without it is an older helper (helper-old) */
  wrapperIdentity?(): Promise<WrapperIdentityAnswer>;
}

/** What click mode reads off a connection. */
export interface ClickConn {
  connId: string;
  principalClass: string;
  credential: string;
  deviceId?: string;
  /** B1: a wrapper-channel launch token loaded by the wrapper (web/endpoint.ts), never gui.open / terminal / browser */
  appBound?: boolean;
}

export type ClickRevokeCause = 'closed' | 'mode-on' | 'screen-lock' | 'display-sleep' | 'system-sleep' | 'user-switch' | 'helper-exit' | 'sign-failed';

/** The plain words of the per-launch arming prompt (Mika/Luna: say what it does, once). */
export const CLICK_ARM_PROMPT = `Unlock click approvals for this launch. ${CLICK_UNLOCK_LASTS}`;

/** The presence.mode root row for a card: no createdAt, so the logged card's rootRows hash to the exact signed row. */
export function presenceModeRow(mode: 'on' | 'off', cardId: string): Record<string, unknown> {
  return { schemaVersion: PRESENCE_MODE_SCHEMA, mode, cardId };
}

/** The helper's row hash of a presence.mode row (sha256 of the exact row-sig preimage it signed). */
export function presenceModeRowHashOf(row: unknown): string {
  return presenceModeRowHash(signaturePreimage('row', canonicalJson(row)));
}

/** B1: is this connection app-bound (the human's wrapper GUI)? */
export function isAppBound(c: Pick<ClickConn, 'principalClass' | 'credential' | 'appBound' | 'deviceId'>): boolean {
  return c.principalClass === 'human' && c.credential === 'gui' && c.appBound === true && typeof c.deviceId === 'string' && c.deviceId.length > 0;
}

export class ClickModeRefusal extends Error {
  constructor(readonly why: string) {
    super(`#click-approvals: ${why}`);
    this.name = 'ClickModeRefusal';
  }
}

export interface ClickModeOptions {
  helper: ClickHelperPort | null;
  log: ClickLog;
  /** the root-decided off card whose signed row hashes to rowHash, with no mode-on row after it (the kernel's own log) */
  findOffRow: (rowHash: string) => { cardId: string } | null;
  /** the helper is new enough for click.sign (1.11.1); false = click approvals are not offered (fail closed) */
  minVersionOk?: () => Promise<boolean>;
}

export class ClickMode {
  readonly #o: ClickModeOptions;
  #mode: 'on' | 'off' = 'on';
  #rowHash: string | null = null;
  #cardId: string | null = null;
  #armed = false;
  #armedVia: ClickArmedVia | null = null;
  /** #wrapper-identity: the verified wrapper for THIS helper life (null = not verified) */
  #identity: { cdhash: string } | null = null;
  /** wrapper.identity was asked of this helper life (reset when the helper exits) */
  #identityAsked = false;
  #identityAsking: Promise<void> | null = null;
  #identityArming: Promise<boolean> | null = null;
  /** bumps on every helper exit: an answer from an earlier helper life is dropped */
  #helperLife = 0;
  readonly #keys = new Map<string, { keyId: string }>();
  readonly ring = new KeyRing();
  #started = false;
  #helperOk = true;

  get #helper(): ClickHelperPort | null {
    return this.#helperOk ? this.#o.helper : null;
  }

  constructor(o: ClickModeOptions) {
    this.#o = o;
  }

  /** status.clickApprovals: what the GUI's switch, "Touch ID off" mark and arming prompt read. */
  status(): { available: boolean; mode: 'on' | 'off'; armed: boolean; armedVia: ClickArmedVia | null; cardId: string | null } {
    // G-HON-03: no bare count here (the open keys are rows: approval.click.opened / revoked)
    return { available: this.#helper !== null, mode: this.#mode, armed: this.#armed, armedVia: this.#armed ? this.#armedVia : null, cardId: this.#cardId };
  }

  /**
   * status for ONE connection: an app-bound connection of a launch whose wrapper the helper verified reads armed
   * (via app-identity) even before its first click writes the armed row, so the GUI never shows the password prompt
   * there. keyFor / arm write approval.click.armed before any click key opens.
   */
  statusFor(c: ClickConn): ReturnType<ClickMode['status']> {
    const s = this.status();
    return !s.armed && this.#identityArmable(c) ? { ...s, armed: true, armedVia: 'app-identity' } : s;
  }

  /** The verified wrapper's cdhash for this helper life (null = not verified). */
  get wrapperCdhash(): string | null {
    return this.#identity?.cdhash ?? null;
  }

  get off(): boolean {
    return this.#mode === 'off';
  }

  get armed(): boolean {
    return this.#armed;
  }

  /** Kernel start: read the helper's mode and check it against the log (fail closed: anything off and unproved goes on). */
  async start(): Promise<void> {
    this.#started = true;
    if (this.#o.helper && this.#o.minVersionOk && !(await this.#o.minVersionOk().catch(() => false))) this.#helperOk = false;
    const h = this.#helper;
    if (!h) return;
    let m: { mode: 'on' | 'off'; rowHash: string | null };
    try {
      m = await h.presenceMode();
    } catch {
      await this.#forceOn('helper-unreadable');
      return;
    }
    if (m.mode !== 'off') return;
    const found = m.rowHash ? this.#o.findOffRow(m.rowHash) : null;
    if (!found || !m.rowHash) {
      await this.#forceOn('row-missing');
      return;
    }
    this.#mode = 'off';
    this.#rowHash = m.rowHash;
    this.#cardId = found.cardId;
    // #wrapper-identity: Touch ID is off, so ask now (the row lands at start, before any connection)
    await this.#askIdentity();
  }

  /**
   * Ask the helper (once per helper life, only while Touch ID is off) whether the wrapper is Gnomon.app by code
   * identity, and log wrapper.identity. Fail closed: only an ok answer whose row was written counts.
   */
  async #askIdentity(): Promise<void> {
    if (this.#mode !== 'off' || this.#identityAsked) return;
    const h = this.#helper;
    if (!h) return;
    if (this.#identityAsking) return this.#identityAsking;
    const life = this.#helperLife;
    this.#identityAsking = (async () => {
      const a: WrapperIdentityAnswer = typeof h.wrapperIdentity === 'function' ? await h.wrapperIdentity().catch((): WrapperIdentityAnswer => ({ ok: false, why: 'helper-error' })) : { ok: false, why: 'helper-old' };
      if (life !== this.#helperLife) return; // the helper exited mid-ask: the next life asks again
      this.#identityAsked = true;
      if (!a.ok) {
        await this.#o.log('wrapper.identity', { ok: false, why: a.why }).catch(() => undefined);
        return;
      }
      try {
        await this.#o.log('wrapper.identity', { ok: true, identifier: a.identifier, teamId: a.teamId, cdhash: a.cdhash, pid: a.pid });
      } catch {
        return; // unlogged: not verified
      }
      if (life === this.#helperLife) this.#identity = { cdhash: a.cdhash };
    })().finally(() => {
      this.#identityAsking = null;
    });
    return this.#identityAsking;
  }

  /** Could this connection be armed by the verified wrapper identity right now (no presence)? */
  #identityArmable(c: ClickConn): boolean {
    return this.#started && this.#helper !== null && this.#mode === 'off' && this.#rowHash !== null && this.#identity !== null && isAppBound(c);
  }

  /** Arm by the verified wrapper (no presence): the armed row is written first, then the launch is armed. */
  async #armByIdentity(c: ClickConn): Promise<boolean> {
    if (this.#armed) return true;
    if (!this.#identityArmable(c)) return false;
    if (this.#identityArming) return this.#identityArming;
    const cdhash = this.#identity!.cdhash;
    const rowHash = this.#rowHash!;
    this.#identityArming = (async () => {
      try {
        await this.#o.log('approval.click.armed', { connId: c.connId, modeRowHash: rowHash, via: 'app-identity', wrapperCdhash: cdhash }, { connId: c.connId });
      } catch {
        return false;
      }
      // still the same switch and the same verified wrapper (a mode change or a helper exit mid-write disarms nothing it did not arm)
      if (this.#mode !== 'off' || this.#rowHash !== rowHash || this.#identity?.cdhash !== cdhash) return false;
      this.#armed = true;
      this.#armedVia = 'app-identity';
      return true;
    })().finally(() => {
      this.#identityArming = null;
    });
    return this.#identityArming;
  }

  /**
   * The helper exited (§3.1): its verdict on the wrapper went with it. A launch armed by that verdict is disarmed until
   * the respawned helper (asked again on the next click or arm) verifies the wrapper afresh; a password arm stays.
   */
  helperExited(): void {
    this.#helperLife++;
    this.#identity = null;
    this.#identityAsked = false;
    if (this.#armedVia === 'app-identity') {
      this.#armed = false;
      this.#armedVia = null;
    }
  }

  async #forceOn(cause: 'row-missing' | 'helper-unreadable'): Promise<void> {
    await this.#o.helper?.presenceModeOn().catch(() => false);
    this.#mode = 'on';
    this.#rowHash = null;
    this.#armed = false;
    this.#armedVia = null;
    await this.#o.log('approval.presence.mode', { mode: 'on', cause }).catch(() => undefined);
  }

  /** The presence.mode card's effect (root-decided, one password): the helper stored off by exactly this row. */
  async setOff(cardId: string, rowHash: string, connId: string, appBound = false): Promise<void> {
    const h = this.#helper;
    if (!h) throw new ClickModeRefusal('no helper');
    const m = await h.presenceMode();
    if (m.mode !== 'off' || m.rowHash !== rowHash) throw new ClickModeRefusal('the helper did not store the switch this card signed');
    await this.#o.log('approval.presence.mode', { mode: 'off', cause: 'human', cardId, rowHash, connId }, { connId });
    this.#mode = 'off';
    this.#rowHash = rowHash;
    this.#cardId = cardId;
    // Aegis F5: the off card's root password also arms THIS launch, only when it was decided on an app-bound connection
    // (never a browser tab or the CLI, which cannot raise the card anyway)
    this.#armed = appBound;
    this.#armedVia = appBound ? 'off-card' : null;
    if (appBound) await this.#o.log('approval.click.armed', { connId, modeRowHash: rowHash, via: 'off-card' }, { connId });
  }

  /** Touch ID back on: a narrowing, no presence, any human principal. Every click key is revoked first. */
  async setOn(connId: string | null): Promise<{ mode: 'on' }> {
    await this.revokeAll('mode-on');
    const ok = (await this.#o.helper?.presenceModeOn().catch(() => false)) ?? true;
    if (!ok) throw new ClickModeRefusal('the helper could not store Touch ID on');
    this.#mode = 'on';
    this.#rowHash = null;
    this.#cardId = null;
    this.#armed = false;
    this.#armedVia = null;
    await this.#o.log('approval.presence.mode', { mode: 'on', cause: 'human', ...(connId ? { connId } : {}) }, connId ? { connId } : {});
    return { mode: 'on' };
  }

  /**
   * B1 interim (founder (1)): ONE ordinary presence taken on an app-bound connection arms click mode for this kernel
   * start (every app-bound connection of it, until the kernel stops), logged approval.click.armed (Aegis F1).
   * Refused on any other connection (gui.open, the terminal, a browser tab, the CLI, an agent).
   */
  async arm(c: ClickConn): Promise<{ armed: true }> {
    if (!isAppBound(c)) throw new ClickModeRefusal('click approvals are armed only from the Gnomon app (an app-bound connection)');
    if (this.#mode !== 'off') throw new ClickModeRefusal('Touch ID is on: there is nothing to arm');
    if (this.#armed) return { armed: true };
    const h = this.#helper;
    if (!h) throw new ClickModeRefusal('no helper');
    // #wrapper-identity: a verified Gnomon.app arms with no password; anything else is the password, exactly as before
    await this.#askIdentity();
    if (await this.#armByIdentity(c)) return { armed: true };
    await h.provePresence('click.arm', { action: 'click.arm', connId: c.connId, modeRowHash: this.#rowHash ?? '' }, c.connId, CLICK_ARM_PROMPT);
    this.#armed = true;
    this.#armedVia = 'arm';
    await this.#o.log('approval.click.armed', { connId: c.connId, modeRowHash: this.#rowHash!, via: 'arm' }, { connId: c.connId });
    return { armed: true };
  }

  /**
   * Is a click possible on this connection now (mode off, app-bound, and armed, or armable by the wrapper identity:
   * verified, or not yet asked of this helper life)? Opens nothing; keyFor asks and arms, or returns null.
   */
  ready(c: ClickConn): boolean {
    const mayArm = this.#armed || this.#identity !== null || (!this.#identityAsked && typeof this.#helper?.wrapperIdentity === 'function');
    return this.#started && this.#helper !== null && this.#mode === 'off' && mayArm && this.#rowHash !== null && isAppBound(c);
  }

  /** The connection's click key, opened now if it has none (the next decision only). null = no click possible. */
  async keyFor(c: ClickConn): Promise<string | null> {
    if (!this.ready(c)) return null;
    if (!this.#armed) {
      await this.#askIdentity();
      if (!(await this.#armByIdentity(c))) return null; // not verified: the presence path decides
    }
    const have = this.#keys.get(c.connId);
    if (have) return have.keyId;
    const h = this.#helper!;
    let k: { keyId: string; publicKey: string; bounds: Record<string, unknown> };
    try {
      k = await h.clickOpen(c.connId, this.#rowHash!);
    } catch {
      return null; // a locked session, a full helper, a mode mismatch: the presence path decides
    }
    this.ring.addClick(Buffer.from(k.publicKey, 'base64'));
    this.#keys.set(c.connId, { keyId: k.keyId });
    await this.#o.log('approval.click.opened', { connId: c.connId, deviceId: c.deviceId!, keyId: k.keyId, publicKey: k.publicKey, modeRowHash: this.#rowHash!, bounds: k.bounds }, { connId: c.connId });
    return k.keyId;
  }

  /**
   * Sign one approve:v2 preimage with the connection's click key; the signature is verified (through the click rule,
   * KeyRing.verify) before it is returned. Any failure revokes the key and throws: the caller falls back to presence.
   */
  async sign(c: ClickConn, keyId: string, preimage: Buffer): Promise<string> {
    const h = this.#o.helper!;
    try {
      const sig = await h.clickSign(c.connId, keyId, preimage);
      const domain = 'gnomon:approve:v2\n';
      const ok = this.ring.verify(keyId, 'approveClick', preimage.subarray(domain.length).toString('utf8'), Buffer.from(sig, 'base64'));
      if (ok !== 'ok') throw new ClickModeRefusal('the click signature does not verify');
      return sig;
    } catch (err) {
      await this.closed(c.connId, 'sign-failed');
      throw err;
    }
  }

  /** A connection closed (or its key failed): its click key is gone (the helper's conn.close drops it too). */
  async closed(connId: string, cause: ClickRevokeCause = 'closed'): Promise<void> {
    const k = this.#keys.get(connId);
    if (!k) return;
    this.#keys.delete(connId);
    await this.#o.log('approval.click.revoked', { keyId: k.keyId, cause }, { connId }).catch(() => undefined);
  }

  /** A session event, the helper's exit or the mode going on: every click key is gone (the helper drops them itself). */
  async revokeAll(cause: ClickRevokeCause): Promise<void> {
    for (const connId of [...this.#keys.keys()]) await this.closed(connId, cause);
  }
}

/* ── the mode fold: which signed off row is live (kernel start, replay) ─────────────────────────────────────── */

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Folds approval.request, approval.decide and approval.presence.mode rows, in seq order. An off row is LIVE only when
 * its card was logged as a grant{action:'presence.mode'} whose root-rows node shows exactly one mode row saying off
 * that hashes to the row's rowHash, the card was decided allow as a root decision (rowsDigest and rootSig on the
 * decide row) before it, and no mode-on row came after it. Pure: the daemon's start check and replay share it.
 */
export class PresenceModeFold {
  readonly #offCards = new Map<string, string>(); // cardId → the row hash its shown off row has
  readonly #rootAllowed = new Set<string>();
  #live: { rowHash: string; cardId: string; seq: number } | null = null;
  /** every mode-on row's seq, in order */
  readonly onSeqs: number[] = [];

  fold(kind: string, payload: unknown, seq: number): void {
    const p = obj(payload);
    if (!p) return;
    if (kind === 'approval.request') {
      const card = obj(p.card);
      if (!card || card.kind !== 'grant' || typeof card.cardId !== 'string') return;
      const kids = Array.isArray(obj(card.block)?.children) ? (obj(card.block)!.children as unknown[]) : [];
      const node = kids.map(obj).find((k) => k?.type === 'root-rows');
      const detail = obj(node?.detail);
      const rows = Array.isArray(detail?.rootRows) ? (detail!.rootRows as unknown[]) : [];
      const row = obj(rows[0]);
      if (detail?.action !== 'presence.mode' || rows.length !== 1 || !row || row.mode !== 'off' || row.cardId !== card.cardId || row.schemaVersion !== PRESENCE_MODE_SCHEMA) return;
      if (!this.#offCards.has(card.cardId)) this.#offCards.set(card.cardId, presenceModeRowHashOf(row));
    } else if (kind === 'approval.decide') {
      const rs = obj(p.rootSig);
      if (typeof p.cardId === 'string' && p.decision === 'allow' && typeof p.rowsDigest === 'string' && p.rootKind === 'presence.mode' && rs && typeof rs.sig === 'string') this.#rootAllowed.add(p.cardId);
    } else if (kind === 'approval.presence.mode') {
      if (p.mode === 'on') {
        this.#live = null;
        this.onSeqs.push(seq);
      } else if (p.mode === 'off' && typeof p.cardId === 'string' && typeof p.rowHash === 'string' && this.#rootAllowed.has(p.cardId) && this.#offCards.get(p.cardId) === p.rowHash) {
        this.#live = { rowHash: p.rowHash, cardId: p.cardId, seq };
      }
    }
  }

  /** The live off row (null = Touch ID is on by the log). */
  live(): { rowHash: string; cardId: string; seq: number } | null {
    return this.#live;
  }
}

/* ── request.presence.mode (the Settings switch and the arming prompt) ──────────────────────────────────────── */

export interface PresenceModeAsker extends ClickConn {
  principal: string | undefined;
}

export interface PresenceModeRequestDeps {
  click: ClickMode;
  home: string;
  log: ClickLog;
  broker: { raise(input: import('./broker.js').RaiseInput): Promise<{ cardId: string }>; rootTableReady(kind: string, detail: Record<string, unknown>): Promise<boolean> };
  beginRootDecision: (home: string) => () => void;
  mintCardId: () => string;
}

/** The lines of the ONE root card that turns Touch ID off (plain words; Luna/Mika review). */
export const PRESENCE_OFF_CARD_LINES: readonly string[] = Object.freeze([
  'Turn off Touch ID and password for approvals',
  'While this is off, approving a card in the Gnomon app is one click. Each time you open the app, Gnomon asks for your password once to unlock clicks for that launch.',
  'Installs, grants, API tokens, pairing, loop trust and this switch keep asking for your password. Commands from a terminal keep asking too.',
  'Turn it back on in Settings at any time; that needs no password.',
]);

export class PresenceModeRequests {
  readonly #d: PresenceModeRequestDeps;
  #open: string | null = null;

  constructor(d: PresenceModeRequestDeps) {
    this.#d = d;
  }

  status(c: ClickConn): Record<string, unknown> {
    return { ...this.#d.click.statusFor(c), appBound: isAppBound(c), pendingCard: this.#open };
  }

  async request(asker: PresenceModeAsker, payload: unknown): Promise<unknown> {
    const p = obj(payload);
    const op = p?.op;
    if (!p || Object.keys(p).length !== 1 || (op !== 'off' && op !== 'on' && op !== 'arm')) throw new ClickModeRefusal("request.presence.mode takes {op: 'off' | 'on' | 'arm'}");
    if (asker.principalClass !== 'human' || !asker.principal || (asker.credential !== 'gui' && asker.credential !== 'device')) throw new ClickModeRefusal('only the human changes the Touch ID switch');
    await this.#d.log('request.presence.mode', { op }, { connId: asker.connId });
    if (op === 'on') return this.#d.click.setOn(asker.connId); // a narrowing: any human principal, GUI or CLI
    if (op === 'arm') return this.#d.click.arm(asker);
    // off: the human on the app only (Aegis §2), ONE root card, one password
    if (!isAppBound(asker)) throw new ClickModeRefusal('Touch ID is turned off only from the Gnomon app');
    if (!this.#d.click.status().available) throw new ClickModeRefusal('this Gnomon helper has no click approvals (update the Gnomon app)');
    if (this.#d.click.off) return { mode: 'off' };
    if (this.#open) return { pending: true, cardId: this.#open };
    if (!(await this.#d.broker.rootTableReady('grant', { action: 'presence.mode' }))) throw new ClickModeRefusal('this Gnomon helper cannot sign the Touch ID switch (update the Gnomon app)');
    const cardId = this.#d.mintCardId();
    const row = presenceModeRow('off', cardId);
    const rowHash = presenceModeRowHashOf(row);
    this.#open = cardId;
    try {
      await this.#d.broker.raise({
        kind: 'grant',
        cardId,
        requestedBy: asker.principal,
        attended: true,
        detail: { action: 'presence.mode', mode: 'off', rootRows: [row] },
        lines: PRESENCE_OFF_CARD_LINES,
        decisions: ['allow', 'deny'],
        handOnly: true,
        timeoutMs: 10 * 60_000,
        // the signed row carries no createdAt: the logged card's rootRows are the exact row the helper hashed
        prepare: (decision: string) => (decision === 'allow' ? { rows: [{ ...row }], release: this.#d.beginRootDecision(this.#d.home) } : null),
        effect: async (decision, ctx) => {
          if (this.#open === cardId) this.#open = null;
          if (decision !== 'allow') return;
          await this.#d.click.setOff(cardId, rowHash, ctx.connId, ctx.appBound === true);
        },
      });
    } catch (err) {
      if (this.#open === cardId) this.#open = null;
      throw err;
    }
    return { pending: true, cardId };
  }
}
