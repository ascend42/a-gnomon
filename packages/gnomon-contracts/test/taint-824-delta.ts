/**
 * The 8.2.4 taint arc contract (TD-2026-12-01-726: ships in 8.2.4, so it extends the unreleased 8.2.4:approvals
 * reservation and its one clientApiId move; arky-plan §5): EXACTLY this part, removed from a descriptor copy:
 *   - the taint causes bash-network, mcp-outside, plugin-skill (session.tainted.cause, additive),
 *   - the kinds session.intake, taint.choice, rewind.anchor, rewind.refused, session.reset, checkpoint.written,
 *     checkpoint.reviewed, file.written, paradigm.written, mcp.outside.mark, mcp.pin.changed and the request kinds
 *     request.session.outside, request.session.reset, request.mcp.outside (registry, payloads, labels),
 *   - the card kinds outside-text and session-reset,
 *   - session.open{resetFrom}, status.sessions[].outside and the outsideText descriptor key,
 *   - C5 (#outside-text-choice): the card decisions rewind and checkpoint (CARD_DECISIONS; continue already existed),
 *     outsideText.prompt{decisions, voiceDecisions, held, ledger.optionalKeys, ledger.rewindWhys} (inside outsideText),
 *   - D4 (arky-d4-plan §7): the cause inherited-file; the kinds session.netguard, net.refused, net.window, net.run,
 *     file.reviewed, paradigm.reviewed, file.mark.retired and the request kinds request.file.marks, request.file.review,
 *     request.paradigm.review; and, inside the arc's own keys (file.written, outsideText), file.written{repo, root,
 *     tool:'sweep'}, src kind file, ledger netGuard and outsideText{netGuard, marks}.
 *   - C7 (rewind): the kinds rewind.since and request.session.back (outsideText.rewind{sinceRow, …} and
 *     outsideText.reset.back go with outsideText).
 *   - the 8.2.4 gaps (gaps-824-delta.ts, stripped first): approval.auto{guarded}, session.inject{toolUseId}, the
 *     anomaly sweep-timeout, the reset's reviewed ticks, the card kinds file-review and netguard-resume, src{op, id}
 *     and the ledger's contextMarks.
 * Removing it gives back the 8.2.4:approvals id as it stood before the taint arc (sha256:cb783a06…), so this delta is
 * the taint arc and nothing else. withoutApprovals824Delta strips it first.
 */
import { withoutGaps824Delta } from './gaps-824-delta.js';

const NEW_KINDS = [
  'session.intake',
  'taint.choice',
  'rewind.anchor',
  'rewind.refused',
  'session.reset',
  'checkpoint.written',
  'checkpoint.reviewed',
  'file.written',
  'paradigm.written',
  'mcp.outside.mark',
  'mcp.pin.changed',
  'request.session.outside',
  'request.session.reset',
  'request.mcp.outside',
  // D4
  'session.netguard',
  'net.refused',
  'net.window',
  'net.run',
  'file.reviewed',
  'paradigm.reviewed',
  'file.mark.retired',
  'request.file.marks',
  'request.file.review',
  'request.paradigm.review',
  // C7
  'rewind.since',
  'request.session.back',
];
export const TAINT_824_NEW_KINDS: readonly string[] = Object.freeze([...NEW_KINDS]);
export const TAINT_824_NEW_CAUSES: readonly string[] = Object.freeze(['bash-network', 'mcp-outside', 'plugin-skill', 'inherited-file']);
export const TAINT_824_NEW_CARD_KINDS: readonly string[] = Object.freeze(['outside-text', 'session-reset']);
/** C5: the card decisions the arc added (array values only: other keys named rewind or checkpoint are not touched). */
export const TAINT_824_NEW_DECISIONS: readonly string[] = Object.freeze(['rewind', 'checkpoint']);
/** Values the arc added to existing lists (each string is new in this arc only). */
const NEW_VALUES = [...NEW_KINDS, ...TAINT_824_NEW_CAUSES, ...TAINT_824_NEW_CARD_KINDS];
/** Strings filtered from arrays only (never deleted as keys). */
const NEW_ARRAY_VALUES = [...NEW_VALUES, ...TAINT_824_NEW_DECISIONS];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutTaint824Delta(d: any): any {
  withoutGaps824Delta(d); // the 8.2.4 gaps (gaps-824-delta.ts) extend the arc's keys and some shared ones: strip them first
  delete d.outsideText;
  delete d.statusFields['sessions.outside'];
  const ev = d.schemas['event.v1.schema.json'];
  delete ev['x-gnomon-reserved-payload-fields']['session.open'].resetFrom;
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (NEW_VALUES.includes(k)) delete (o as Record<string, unknown>)[k];
      else if (Array.isArray(v) && v.some((x) => NEW_ARRAY_VALUES.includes(x as string))) (o as Record<string, unknown>)[k] = v.filter((x) => !NEW_ARRAY_VALUES.includes(x as string));
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.4:approvals clientApiId before the taint arc folded in (after Aegis H2's approval.request{to}). */
export const CLIENT_API_ID_8_2_4_PRE_TAINT = 'sha256:cb783a06f9b1c234a10828ba04be5ed8d01386d925b89f95a862841c503c3597';
