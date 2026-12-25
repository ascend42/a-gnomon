/**
 * 8.3:linked-sessions (TD-2026-12-15-790; the linked-sessions arc's ONE clientApiId move, contracts first): EXACTLY
 * this move, removed from a descriptor copy:
 *   - the reservation tag 8.3:linked-sessions,
 *   - (#messaging-closure) session.anomaly{why: messaging-open | messaging-refused | init-tool-unknown} with the
 *     fields toHash, recipientKind and tool (the reasons, the payload keys, their optional entries and reservation),
 *     and descriptor `messaging`,
 *   - (#repo-room) the kinds room.joined, room.left, room.status, room.lane, room.overlap, lease.taken, lease.renewed,
 *     lease.enforced, lease.released, lease.refused, request.lease.release and request.lease.enforce (registry, payload
 *     keys, optional entries), status.rooms, the refusal reasons leased, lease-conflict, lease-cap, lease-cooldown and
 *     bad-target, loop.land.waiting{reason:'leased'}, git.verb{why:'leased'}, the hello feature rooms, descriptor
 *     `rooms`, and the phase 2 names room.post, room.read and request.room.post (reserved only; 8.4:app-link retires them,
 *     and its inverse puts them back for this one to remove),
 *   - (#config-prefs) config.prefs's closed payload (payload keys and reservation), the hello feature prefs and
 *     descriptor `prefs`,
 *   - the voice liability acknowledgement: the kinds request.voice.liability.ack and voice.liability.ack,
 *     status.voice.liabilityAck and descriptor `voiceLiabilityAck`.
 * Removing it gives back the 8.2.5:auto-work id (sha256:acd79d92…), so this delta is the move and nothing else.
 * Every older inverse strips it first (withoutAutoWork825Delta, the innermost earlier inverse, calls it).
 */
import { withoutAppLinkDelta } from './app-link-delta.js';

const TAG = '8.3:linked-sessions';

export const LINKED_NEW_KINDS: readonly string[] = Object.freeze([
  'room.joined', 'room.left', 'room.status', 'room.lane', 'room.overlap',
  'lease.taken', 'lease.renewed', 'lease.enforced', 'lease.released', 'lease.refused',
  'request.lease.release', 'request.lease.enforce',
  'request.voice.liability.ack', 'voice.liability.ack',
  // names only, unserved
  'room.post', 'room.read', 'request.room.post',
]);
export const LINKED_NEW_ANOMALY_REASONS: readonly string[] = Object.freeze(['messaging-open', 'messaging-refused', 'init-tool-unknown']);
export const LINKED_NEW_ANOMALY_FIELDS: readonly string[] = Object.freeze(['toHash', 'recipientKind', 'tool']);
export const LINKED_NEW_REFUSAL_REASONS: readonly string[] = Object.freeze(['leased', 'lease-conflict', 'lease-cap', 'lease-cooldown', 'bad-target']);
export const LINKED_NEW_HELLO_FEATURES: readonly string[] = Object.freeze(['rooms', 'prefs']);
export const LINKED_NEW_STATUS_FIELDS: readonly string[] = Object.freeze(['rooms', 'voice.liabilityAck']);
export const LINKED_NEW_DESCRIPTOR_KEYS: readonly string[] = Object.freeze(['messaging', 'rooms', 'prefs', 'voiceLiabilityAck']);

const without = (xs: string[] | undefined, drop: readonly string[]): string[] | undefined => (xs ? xs.filter((x) => !drop.includes(x)) : xs);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutLinkedSessionsDelta(d: any): any {
  // 8.4:app-link is the newer move: its inverse goes first (and puts the phase 2 names back, which this one removes)
  withoutAppLinkDelta(d);
  // idempotent, and safe on a copy an earlier inverse already trimmed
  for (const k of LINKED_NEW_DESCRIPTOR_KEYS) delete d[k];
  const ev = d.schemas['event.v1.schema.json'];
  ev['x-gnomon-kinds'] = without(ev['x-gnomon-kinds'], LINKED_NEW_KINDS);
  const reserved = ev['x-gnomon-reserved-kinds'];
  const kp = ev['x-gnomon-kind-payloads'];
  const opt = d.desk.optionalPayloadKeys;
  for (const k of LINKED_NEW_KINDS) {
    delete reserved[k];
    delete kp[k];
    delete opt[k];
  }
  delete kp['config.prefs'];
  const rf = ev['x-gnomon-reserved-payload-fields'];
  delete rf['config.prefs'];
  if (rf['session.anomaly']) for (const f of LINKED_NEW_ANOMALY_FIELDS) delete rf['session.anomaly'][f];
  if (kp['session.anomaly']) kp['session.anomaly'] = without(kp['session.anomaly'], LINKED_NEW_ANOMALY_FIELDS);
  if (opt['session.anomaly']) opt['session.anomaly'] = without(opt['session.anomaly'], LINKED_NEW_ANOMALY_FIELDS);
  if (d.sessionAnomaly?.reasons) d.sessionAnomaly.reasons = without(d.sessionAnomaly.reasons, LINKED_NEW_ANOMALY_REASONS);
  // stripped from the two refusal-reason lists only (`leased` is also a git.verb why and a land wait reason, below)
  if (d.additiveEnums?.['refusal.reason']) d.additiveEnums['refusal.reason'] = without(d.additiveEnums['refusal.reason'], LINKED_NEW_REFUSAL_REASONS);
  const rs = d.schemas['refusal.v1.schema.json']?.properties?.data?.properties?.reason;
  if (rs?.enum) rs.enum = without(rs.enum, LINKED_NEW_REFUSAL_REASONS);
  if (d.gitVerbs?.reasons) d.gitVerbs.reasons = without(d.gitVerbs.reasons, ['leased']);
  if (d.loops?.landWaitReasons) d.loops.landWaitReasons = without(d.loops.landWaitReasons, ['leased']);
  if (d.helloFeatures?.reserved) d.helloFeatures.reserved = without(d.helloFeatures.reserved, LINKED_NEW_HELLO_FEATURES);
  if (d.statusFields) for (const k of LINKED_NEW_STATUS_FIELDS) delete d.statusFields[k];
  // the tag list is published wherever the descriptor carries it
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (Array.isArray(v) && v.includes(TAG)) (o as Record<string, unknown>)[k] = v.filter((x) => x !== TAG);
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.5:auto-work clientApiId, the id before the linked-sessions move. */
export const CLIENT_API_ID_8_2_5 = 'sha256:acd79d92c54c9a567686725bd27b0c72d6ce58b6830bd2764c4cf97dbd2631b0';
