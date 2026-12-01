/**
 * @symbol #intake
 * @symbol #session-taint
 * request.session.outside{hsid} (8.2.4 taint arc §5, `#intake`'s ledger read): the human, on a gui or device
 * connection, reads the full outside-text ledger of a session they own: every intake (a web page's host and url hash,
 * a search's query: src is a sensitive field the human class reads), the cards taint changed by kind and the anchor
 * time. A live session answers from the supervisor; an ended one (or one from before a kernel restart) is folded from
 * the log's session.intake / rewind.anchor / session.tainted rows. Any other class or credential: FORBIDDEN; a session
 * the asker does not own: NOT_FOUND. The kernel writes the request row (kernel-signed) before answering.
 */
import { HSID_PATTERN, validateKindPayload } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';
import { fullOutside, type FoldedOutside } from './intake.js';

export interface OutsideAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
}

export interface OutsideRequestDeps {
  /** the principal that opened `hsid` (live or folded), or undefined */
  ownerOf(hsid: string): string | undefined;
  /** the live session's full ledger, or undefined when it is not live */
  live(hsid: string): Record<string, unknown> | undefined;
  /** the ledger folded from the log for `hsid` */
  fold(hsid: string): FoldedOutside;
  /** #session-reset: the ledger's written / steers lists, folded from file.written / paradigm.written (live or ended) */
  writes?(hsid: string): { written: unknown[]; steers: unknown[] };
  /** write the kernel-signed request row */
  append(kind: string, payload: Record<string, unknown>, ids: { session?: string; connId: string }): Promise<void>;
}

export async function sessionOutsideRequest(d: OutsideRequestDeps, asker: OutsideAsker, payload: unknown): Promise<Record<string, unknown>> {
  if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
    throw new RpcRefusal('FORBIDDEN', 'matrix', "request.session.outside is the human's, on a gui or device connection");
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.outside takes {hsid}');
  const p = payload as Record<string, unknown>;
  const extra = Object.keys(p).filter((k) => k !== 'hsid');
  if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.outside takes {hsid} (unknown: ${extra.slice(0, 4).join(', ')})`);
  const hsid = p.hsid;
  if (typeof hsid !== 'string' || !HSID_PATTERN.test(hsid)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.outside needs an hsid', { field: 'hsid' });
  const owner = d.ownerOf(hsid);
  if (owner === undefined || owner !== asker.principal) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
  const row = { hsid };
  if (validateKindPayload('request.session.outside', row).length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.outside needs an hsid');
  await d.append('request.session.outside', row, { session: hsid, connId: asker.connId });
  const w = d.writes?.(hsid);
  const lists = w ? { written: w.written, steers: w.steers } : {};
  const live = d.live(hsid);
  if (live) return { ...live, ...lists };
  const f = d.fold(hsid);
  return { ...fullOutside(hsid, f.ledger, f.taint, f.anchor), ...lists };
}
