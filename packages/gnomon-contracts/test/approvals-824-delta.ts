/**
 * 8.2.4:approvals (TD-2026-11-30-560; the 8.2.4 batch's SECOND clientApiId move, after 8.2:rule-rekey): EXACTLY the
 * approvals contract move, removed from a descriptor copy:
 *   - the new kinds auto-work.suspended, auto-work.resumed, work.check, wrapper.identity (registry, payloads, labels),
 *   - session.tainted's closed payload (the M1.1 `taint` reservation stays),
 *   - approval.click.armed{via:'app-identity', wrapperCdhash},
 *   - approval.request{to} (Aegis H2: a mode.loosen request row names its target, so replay refuses a click into auto-work),
 *   - run mode auto-work, the session.tainted.cause additive enum, the standing tuple mode.loosen:auto-work,
 *   - the autoWork / wrapperIdentity descriptor keys and the reservation tag.
 *   - the 8.2.4 taint arc (TD-2026-12-01-726), folded into this move: test/taint-824-delta.ts, stripped first.
 * Removing it gives back the 8.2:rule-rekey clientApiId, so this delta is the approvals move and nothing else.
 */
import { withoutTaint824Delta } from './taint-824-delta.js';

const TAG = '8.2.4:approvals';
const NEW_KINDS = ['auto-work.suspended', 'auto-work.resumed', 'work.check', 'wrapper.identity'];
/** Values the move added to existing closed or additive lists (each string is new in this move only). */
const NEW_VALUES = [TAG, ...NEW_KINDS, 'auto-work', 'app-identity', 'mode.loosen:auto-work'];
const TAINT_FIELDS_824 = ['hsid', 'uuid', 'cause', 'tool', 'toolUseId'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutApprovals824Delta(d: any): any {
  withoutTaint824Delta(d);
  delete d.autoWork;
  delete d.wrapperIdentity;
  delete d.additiveEnums['session.tainted.cause'];
  const ev = d.schemas['event.v1.schema.json'];
  const rf = ev['x-gnomon-reserved-payload-fields'];
  for (const k of TAINT_FIELDS_824) delete rf['session.tainted'][k];
  delete rf['approval.click.armed'];
  delete rf['approval.request'].to;
  delete ev['x-gnomon-kind-payloads']['session.tainted'];
  ev['x-gnomon-kind-payloads']['approval.click.armed'] = ev['x-gnomon-kind-payloads']['approval.click.armed'].filter((k: string) => k !== 'wrapperCdhash');
  const opt = d.desk.optionalPayloadKeys;
  delete opt['approval.click.armed'];
  delete opt['session.tainted'];
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (NEW_KINDS.includes(k)) delete (o as Record<string, unknown>)[k];
      else if (Array.isArray(v) && v.some((x) => NEW_VALUES.includes(x as string))) (o as Record<string, unknown>)[k] = v.filter((x) => !NEW_VALUES.includes(x as string));
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2:rule-rekey clientApiId (the batch's first move), the id before the approvals move. */
export const CLIENT_API_ID_8_2_REKEY = 'sha256:928d73d415d180b10ed56756e507e23e8889dddd2b593c534e2978071acf5003';
