/**
 * 8.2.5:auto-work (arky-825 §2 and §3b; the 8.2.5 batch's one clientApiId move): EXACTLY this move, removed from a
 * descriptor copy:
 *   - the reservation tag 8.2.5:auto-work,
 *   - autoWork{why, sessionOff, offReasons} (AUTO_WORK_OFF_REASONS: why auto-work is not offered),
 *   - autoWork.rowFamilies (WORK_CHECK_ROW_FAMILIES: work.check{family} on the row adds 'unknown').
 * Removing it gives back the released 8.2.4 id (sha256:2ee22b3b…), so this delta is the 8.2.5 move and nothing else.
 * Every older inverse strips it first (withoutGaps824Delta, the innermost 8.2.4 inverse, calls it).
 * The 8.3:linked-sessions move (linked-sessions-delta.ts) came after it, so this inverse strips that first.
 */
import { withoutLinkedSessionsDelta } from './linked-sessions-delta.js';

const TAG = '8.2.5:auto-work';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutAutoWork825Delta(d: any): any {
  withoutLinkedSessionsDelta(d);
  // idempotent, and safe on a copy an earlier inverse already trimmed (autoWork may be gone)
  if (d.autoWork) {
    delete d.autoWork.why;
    delete d.autoWork.sessionOff;
    delete d.autoWork.offReasons;
    delete d.autoWork.rowFamilies;
  }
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

/** The released 8.2.4 clientApiId (8.2.4:approvals with the taint arc, D4, C7 and the gaps folded in). */
export const CLIENT_API_ID_8_2_4 = 'sha256:2ee22b3bc0f5e856b00df6d0b0c6d7455fabf835715c62ede3a1189924f28fb1';
