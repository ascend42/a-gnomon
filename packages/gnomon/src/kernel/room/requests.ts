/**
 * @symbol #repo-room
 *
 * The human's surface of the room (spec §3.10 "Client API and GUI", RM3, `^lease-holder`; 8.3:linked-sessions slice
 * 12): `request.lease.release{leaseId}`, `request.lease.enforce{leaseId}` and `status.rooms`. The dispatcher routes
 * the two requests here for a human on a `gui` or `device` credential and this class checks the asker again; no
 * presence is asked. The room service writes the rows through its queue: the request row, then
 * `lease.released{reason:'human'}` or `lease.enforced{leaseId, gen, connId}`, each stamped with the asking connection.
 *
 * ANSWERS.
 *   release              → {leaseId, released: true}
 *   enforce, path lease  → {leaseId, gen, state: 'enforced', changed: true}; already enforced: changed false, no row
 *   enforce, known resource lease → {leaseId, gen, state, changed: false} and no row: `enforced` when the kernel
 *     enforced it at grant, `advisory` when its holder is tainted or in manual run mode (a request never enforces one)
 * REFUSALS.
 *   FORBIDDEN{matrix}       the asker is not a human on a gui or device credential
 *   BAD_REQUEST{bad-params} the payload is not exactly {leaseId} with a lease id
 *   BAD_REQUEST{rate-limited} more than LEASE_REQUESTS_PER_MINUTE requests on one connection in a minute
 *   NOT_FOUND{not-found}    no such lease now (unknown, or already released)
 *   BAD_REQUEST{bad-target} enforce on a lease of a resource nothing in the kernel reads
 *   ENGINE{engine}          a row could not be written
 */
import { LEASE_ID_PATTERN, isPlainObject, type StatusRoom } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';
import type { RoomService } from './service.js';

export type LeaseRequestKind = 'request.lease.release' | 'request.lease.enforce';
export interface LeaseAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
}
/** Lease requests one connection may send in a minute. */
export const LEASE_REQUESTS_PER_MINUTE = 60;
/** Connections whose request times are kept. */
const RATE_CONNS_MAX = 256;

export interface RoomRequestsOptions {
  room: Pick<RoomService, 'humanRelease' | 'humanEnforce' | 'humanRooms'>;
  /** the sessions this human hid (#session-names `hiddenFor`), read at each status */
  hiddenFor?: (principal: string) => readonly string[];
  /** kernel clock (ms); default Date.now */
  now?: () => number;
}

export class RoomRequests {
  readonly #o: RoomRequestsOptions;
  /** connId → the times of its requests inside the last minute */
  readonly #times = new Map<string, number[]>();

  constructor(o: RoomRequestsOptions) {
    this.#o = o;
  }

  async request(asker: LeaseAsker, kind: LeaseRequestKind, payload: unknown): Promise<Record<string, unknown>> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      throw new RpcRefusal('FORBIDDEN', 'matrix', `${kind} is the human's, on a gui or device connection`);
    }
    if (!isPlainObject(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${kind} takes {leaseId}`);
    const extra = Object.keys(payload).filter((k) => k !== 'leaseId');
    if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${kind} takes {leaseId} (unknown: ${extra.slice(0, 4).join(', ')})`);
    const leaseId = payload.leaseId;
    if (typeof leaseId !== 'string' || !LEASE_ID_PATTERN.test(leaseId)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${kind} needs a lease id`, { field: 'leaseId' });
    const now = (this.#o.now ?? Date.now)();
    const recent = (this.#times.get(asker.connId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= LEASE_REQUESTS_PER_MINUTE) {
      throw new RpcRefusal('BAD_REQUEST', 'rate-limited', `at most ${LEASE_REQUESTS_PER_MINUTE} lease requests a minute on one connection`, { why: 'rate-limited', retryAfterMs: Math.max(0, 60_000 - (now - recent[0]!)) });
    }
    recent.push(now);
    this.#times.delete(asker.connId);
    this.#times.set(asker.connId, recent);
    while (this.#times.size > RATE_CONNS_MAX) this.#times.delete(this.#times.keys().next().value as string);

    if (kind === 'request.lease.release') {
      const r = await this.#o.room.humanRelease(leaseId, asker.connId);
      if (r.ok) return { leaseId, released: true };
      if (r.why === 'not-found') throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such lease: it was released, or it never was', { leaseId });
      throw new RpcRefusal('ENGINE', 'engine', 'the lease could not be released: the row was not written', { leaseId });
    }
    const r = await this.#o.room.humanEnforce(leaseId, asker.connId);
    if (r.ok) return { leaseId, gen: r.gen, state: r.state, changed: r.changed };
    if (r.why === 'not-found') throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such lease: it was released, or it never was', { leaseId });
    if (r.why === 'bad-target') throw new RpcRefusal('BAD_REQUEST', 'bad-target', 'nothing in Gnomon reads that resource, so its lease cannot be enforced', { leaseId });
    throw new RpcRefusal('ENGINE', 'engine', 'the lease could not be enforced: the row was not written', { leaseId });
  }

  /** status.rooms for one human: a session that human hid is listed at `lane-leases`. */
  status(principal: string): StatusRoom[] {
    let hidden: ReadonlySet<string> | null;
    try {
      hidden = new Set(this.#o.hiddenFor?.(principal) ?? []);
    } catch {
      hidden = null; // an unreadable list shows less
    }
    return this.#o.room.humanRooms((hsid) => hidden === null || hidden.has(hsid));
  }
}
