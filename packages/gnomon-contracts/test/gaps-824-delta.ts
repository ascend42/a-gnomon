/**
 * The 8.2.4 gaps contract (the last 8.2.4 contract move: the kernel gaps D4–D7 left), extending the unreleased
 * 8.2.4:approvals reservation and its one clientApiId move: EXACTLY this part, removed from a descriptor copy:
 *   - approval.auto{guarded} (reserved payload field) and descriptor approvalAuto.guarded,
 *   - session.inject{toolUseId} (reserved payload field; a held-reset deny names its step) and
 *     outsideText.prompt.held.toolUseIdField,
 *   - session.anomaly{why:'sweep-timeout'} (SESSION_ANOMALY_REASONS),
 *   - (Aegis 8.2.4 Q1 (6), H2) session.anomaly{why:'sweep-kill', pid, startUs, killKind} and {why:'carve-link', removed,
 *     multiLinked}: the reasons, the payload keys, their reservation and descriptor sessionAnomaly.{fields, killKinds},
 *   - request.session.reset{reviewed} and checkpoint.reviewed{reviewed} (payload keys and their optional entries) and
 *     outsideText.checkpoint.reviewedTicks,
 *   - the card kinds file-review and netguard-resume (registry, voice rows) and outsideText.marks.{review,
 *     paradigmReview}.card, outsideText.netGuard.resumeCard,
 *   - session.intake{src:file{op, id}} (outsideText.marks.idSrcKeys),
 *   - status.sessions[].outside{contextMarks} (ledger optionalKeys and contextMarksKeys),
 *   - (founder rulings) outsideText.netGuard.resume{decisions, main, quiet} and outsideText.marks.paradigmText.
 *   - (Aegis 8.2.4 M6) net.run{orphans} (the payload key and its optional entry).
 *   - REFUSAL_REASONS gains changed-since-shown, seed-changed and unavailable (REVIEW_RESET_REFUSAL_REASONS: what the
 *     review, reset and rewind verbs send), in additiveEnums['refusal.reason'] and the refusal schema's reason enum.
 * Removing it gives back the id as it stood after C7 (sha256:7d061dec…), so this delta is the gaps and nothing else.
 * The taint arc's own inverse (taint-824-delta.ts) strips it first, with the rest of the arc.
 * The 8.2.5:auto-work move (auto-work-825-delta.ts) came after it, so this inverse strips that first.
 */
import { withoutAutoWork825Delta } from './auto-work-825-delta.js';

export const GAPS_824_NEW_CARD_KINDS: readonly string[] = Object.freeze(['file-review', 'netguard-resume']);
export const GAPS_824_NEW_ANOMALY_REASONS: readonly string[] = Object.freeze(['sweep-timeout', 'sweep-kill', 'carve-link']);
// stripped from the two refusal-reason lists only: `unavailable` is a legitimate value in other closed enums
export const GAPS_824_NEW_REFUSAL_REASONS: readonly string[] = Object.freeze(['changed-since-shown', 'seed-changed', 'unavailable']);
const NEW_VALUES = [...GAPS_824_NEW_CARD_KINDS, ...GAPS_824_NEW_ANOMALY_REASONS];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutGaps824Delta(d: any): any {
  withoutAutoWork825Delta(d);
  const ev = d.schemas['event.v1.schema.json'];
  const rf = ev['x-gnomon-reserved-payload-fields'];
  if (rf['approval.auto']) delete rf['approval.auto'].guarded;
  if (rf['session.inject']) delete rf['session.inject'].toolUseId;
  const kp = ev['x-gnomon-kind-payloads'];
  for (const k of ['checkpoint.reviewed', 'request.session.reset']) if (kp[k]) kp[k] = kp[k].filter((x: string) => x !== 'reviewed');
  // Aegis 8.2.4 M3 (folded into the gaps move): the Paradigm review binds the text as shown
  for (const k of ['paradigm.reviewed', 'request.paradigm.review']) if (kp[k]) kp[k] = kp[k].filter((x: string) => x !== 'shownHash');
  // Aegis 8.2.4 M6 (folded into the gaps move): net.run{orphans}
  if (kp['net.run']) kp['net.run'] = kp['net.run'].filter((x: string) => x !== 'orphans');
  // Aegis 8.2.4 Q1 (6), H2 (folded into the gaps move): session.anomaly's sweep-kill and carve-link fields
  if (rf['session.anomaly']) delete rf['session.anomaly'];
  if (kp['session.anomaly']) kp['session.anomaly'] = kp['session.anomaly'].filter((x: string) => x === 'hsid' || x === 'why');
  if (d.sessionAnomaly) {
    delete d.sessionAnomaly.fields;
    delete d.sessionAnomaly.killKinds;
  }
  const opt = d.desk.optionalPayloadKeys;
  delete opt['session.anomaly'];
  delete opt['checkpoint.reviewed'];
  if (opt['net.run']) opt['net.run'] = opt['net.run'].filter((x: string) => x !== 'orphans');
  if (opt['request.session.reset']) opt['request.session.reset'] = opt['request.session.reset'].filter((x: string) => x !== 'reviewed');
  if (d.approvalAuto) delete d.approvalAuto.guarded;
  // the review, reset and rewind verbs' refusal reasons (folded into the gaps move)
  const notNew = (x: string): boolean => !GAPS_824_NEW_REFUSAL_REASONS.includes(x);
  if (d.additiveEnums?.['refusal.reason']) d.additiveEnums['refusal.reason'] = d.additiveEnums['refusal.reason'].filter(notNew);
  const rs = d.schemas['refusal.v1.schema.json']?.properties?.data?.properties?.reason;
  if (rs?.enum) rs.enum = rs.enum.filter(notNew);
  // idempotent, and safe on a copy an earlier inverse already trimmed (the taint arc's inverse runs it again)
  const o = d.outsideText;
  if (o) {
    if (o.prompt?.held) delete o.prompt.held.toolUseIdField;
    if (o.prompt?.ledger) {
      o.prompt.ledger.optionalKeys = o.prompt.ledger.optionalKeys.filter((k: string) => k !== 'contextMarks');
      delete o.prompt.ledger.contextMarksKeys;
    }
    if (o.checkpoint) delete o.checkpoint.reviewedTicks;
    if (o.netGuard) {
      delete o.netGuard.resumeCard;
      delete o.netGuard.resume;
    }
    if (o.marks) {
      delete o.marks.review.card;
      delete o.marks.paradigmReview.card;
      delete o.marks.idSrcKeys;
      delete o.marks.paradigmText;
    }
  }
  const walk = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (GAPS_824_NEW_CARD_KINDS.includes(k)) delete (x as Record<string, unknown>)[k];
      else if (Array.isArray(v) && v.some((y) => NEW_VALUES.includes(y as string))) (x as Record<string, unknown>)[k] = v.filter((y) => !NEW_VALUES.includes(y as string));
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.4:approvals clientApiId after C7 (55cc9f83), before the gaps. */
export const CLIENT_API_ID_8_2_4_PRE_GAPS = 'sha256:7d061decb6a4c1d058eda38bbf6b3b0863de08469ed93d7862492a16d359d1b4';
