/**
 * The 8.2.4 C7 contract (rewind, arky-plan §3c–3d; Luna §7, A1), extending the unreleased 8.2.4:approvals reservation and
 * its one clientApiId move: EXACTLY this part, removed from a descriptor copy:
 *   - the kinds rewind.since and request.session.back (registry, reservations, payloads, optional keys),
 *   - outsideText.rewind{sinceRow, sinceKeys, sinceListMax, note} and outsideText.reset.back.
 * Removing it gives back the id as it stood after D4 (sha256:9a250707…), so this delta is C7 and nothing else. The taint
 * arc's own inverse (taint-824-delta.ts) strips C7 with the rest of the arc.
 */
export const C7_824_NEW_KINDS: readonly string[] = Object.freeze(['rewind.since', 'request.session.back']);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutC7824Delta(d: any): any {
  const rw = d.outsideText.rewind;
  delete rw.sinceRow;
  delete rw.sinceKeys;
  delete rw.sinceListMax;
  delete rw.note;
  delete d.outsideText.reset.back;
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (C7_824_NEW_KINDS.includes(k)) delete (o as Record<string, unknown>)[k];
      else if (Array.isArray(v) && v.some((x) => C7_824_NEW_KINDS.includes(x as string))) (o as Record<string, unknown>)[k] = v.filter((x) => !C7_824_NEW_KINDS.includes(x as string));
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.4:approvals clientApiId after D4 (36978cf5), before C7. */
export const CLIENT_API_ID_8_2_4_PRE_C7 = 'sha256:9a25070745acc4a5e23ef02a8728e27293c257bdcdc4b930a84effd8eb4079b8';
