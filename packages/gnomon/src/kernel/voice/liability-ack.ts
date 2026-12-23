/**
 * @symbol #gnomon-voice
 *
 * The voice liability acknowledgement (spec §11.3 "The liability acknowledgement"; reservation 8.3:linked-sessions).
 * A CONSENT RECORD, not a preference: it is never in #config-prefs.
 *
 * Send word and Pieces are liability modes (anyone near the mic can send). The human reads VOICE_LIABILITY_ACK_TEXT
 * once and acknowledges it. The kernel holds that as a kernel-signed row, so it survives a kernel restart (the page's
 * origin, and so its localStorage, does not):
 *
 *   - `ack(asker, payload)` serves the human's `log.append{kind:'request.voice.liability.ack', payload:{textHash}}`.
 *     The dispatcher routes it from a first-party gui or device human connection only (refused here again for any
 *     other asker). `textHash` must equal VOICE_LIABILITY_ACK_HASH, the hash of the text this kernel shows; any other
 *     hash is BAD_REQUEST{bad-params, why:'text-changed'} and writes nothing. The kernel writes the request row
 *     `request.voice.liability.ack{textHash}` and then `voice.liability.ack{principal, textHash, at}`, both as the
 *     kernel principal (`voice.liability.ack` is the one kernel-owned kind in the voice namespace: the voice
 *     principal cannot append it). A repeat for the current text writes nothing and returns `changed:false`.
 *   - The fold keeps the latest `voice.liability.ack` row per principal, seeded from the log at boot and kept current
 *     on every commit. `ackFor(principal)` is `status.voice.liabilityAck{at}`: present only when that row is for the
 *     CURRENT text (a changed text asks again).
 *   - `acked(principal)` is what #gnomon-voice's attach check reads (voice-control.ts): a `word` or `pieces` attach
 *     that carries no hash passes when the kernel holds this human's acknowledgement.
 */
import { VOICE_LIABILITY_ACK_HASH, validateKindPayload } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';

export const VOICE_LIABILITY_ACK_REQUEST = 'request.voice.liability.ack' as const;
export const VOICE_LIABILITY_ACK_KIND = 'voice.liability.ack' as const;
/** The persistent rows the fold reads at boot (log.read kinds). */
export const VOICE_LIABILITY_ACK_SEED_KINDS: readonly string[] = Object.freeze([VOICE_LIABILITY_ACK_KIND]);
/** Bounded memory: the principals whose acknowledgement is held (the oldest falls out and is asked again). */
export const VOICE_LIABILITY_ACKS_CAP = 1024;

export interface LiabilityAckRow {
  kind: string;
  principal?: string;
  payload?: unknown;
}

export interface LiabilityAckAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
}

export interface VoiceLiabilityAcksOptions {
  kernelPrincipal: string;
  /** append one kernel row (as the kernel principal); resolves once it is committed */
  append: (kind: typeof VOICE_LIABILITY_ACK_REQUEST | typeof VOICE_LIABILITY_ACK_KIND, payload: Record<string, unknown>, ids: { connId: string }) => Promise<void>;
  /** Kernel clock (ms) for the row's `at`. Default Date.now. */
  now?: () => number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class VoiceLiabilityAcks {
  readonly #o: VoiceLiabilityAcksOptions;
  readonly #byPrincipal = new Map<string, { textHash: string; at: string }>();

  constructor(o: VoiceLiabilityAcksOptions) {
    this.#o = o;
  }

  /** Boot: fold the `voice.liability.ack` rows read from the log, in seq order. */
  seed(rows: Iterable<LiabilityAckRow>): void {
    for (const r of rows) this.observe(r);
  }

  /** One committed row. Only the kernel's own, well-formed rows count (the voice principal can never write one). */
  observe(e: LiabilityAckRow): void {
    if (e.kind !== VOICE_LIABILITY_ACK_KIND || e.principal !== this.#o.kernelPrincipal || !isObj(e.payload)) return;
    if (validateKindPayload(VOICE_LIABILITY_ACK_KIND, e.payload).length) return;
    const { principal, textHash, at } = e.payload as { principal: string; textHash: string; at: string };
    this.#byPrincipal.delete(principal);
    this.#byPrincipal.set(principal, { textHash, at });
    while (this.#byPrincipal.size > VOICE_LIABILITY_ACKS_CAP) this.#byPrincipal.delete(this.#byPrincipal.keys().next().value as string);
  }

  /** status.voice.liabilityAck: when this human acknowledged the CURRENT text, or null. */
  ackFor(principal: string | undefined): { at: string } | null {
    const cur = principal ? this.#byPrincipal.get(principal) : undefined;
    return cur && cur.textHash === VOICE_LIABILITY_ACK_HASH ? { at: cur.at } : null;
  }

  /** Does the kernel hold this human's acknowledgement of the current text? (the attach check) */
  acked(principal: string | undefined): boolean {
    return this.ackFor(principal) !== null;
  }

  /** request.voice.liability.ack{textHash} from the human (see the header). */
  async ack(asker: LiabilityAckAsker, payload: unknown): Promise<{ at: string; changed: boolean }> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      throw new RpcRefusal('FORBIDDEN', 'matrix', `${VOICE_LIABILITY_ACK_REQUEST} is the human's, on a gui or device connection`);
    }
    const errs = validateKindPayload(VOICE_LIABILITY_ACK_REQUEST, payload);
    if (errs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${VOICE_LIABILITY_ACK_REQUEST} takes {textHash} (${errs.slice(0, 3).join('; ')})`);
    const { textHash } = payload as { textHash: string };
    if (textHash !== VOICE_LIABILITY_ACK_HASH) {
      throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${VOICE_LIABILITY_ACK_REQUEST}: that is not the text this kernel shows; read it again`, { field: 'textHash', why: 'text-changed', ackHash: VOICE_LIABILITY_ACK_HASH });
    }
    const held = this.ackFor(asker.principal);
    if (held) return { at: held.at, changed: false };
    const row = { principal: asker.principal, textHash, at: new Date((this.#o.now ?? Date.now)()).toISOString() };
    const rowErrs = validateKindPayload(VOICE_LIABILITY_ACK_KIND, row);
    if (rowErrs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${VOICE_LIABILITY_ACK_KIND}: ${rowErrs.slice(0, 3).join('; ')}`);
    await this.#o.append(VOICE_LIABILITY_ACK_REQUEST, { textHash }, { connId: asker.connId });
    await this.#o.append(VOICE_LIABILITY_ACK_KIND, { ...row }, { connId: asker.connId });
    // the daemon's onCommit has folded the row already; a rig without it is folded here (the same row, the same result)
    this.observe({ kind: VOICE_LIABILITY_ACK_KIND, principal: this.#o.kernelPrincipal, payload: row });
    return { at: row.at, changed: true };
  }
}
