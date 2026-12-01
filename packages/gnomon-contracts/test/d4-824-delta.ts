/**
 * The 8.2.4 D4 contract (arky-d4-plan §7: the net guard, file marks and review), extending the unreleased
 * 8.2.4:approvals reservation and its one clientApiId move: EXACTLY this part, removed from a descriptor copy:
 *   - the taint cause inherited-file (session.tainted.cause, additive),
 *   - the kinds session.netguard, net.refused, net.window, net.run, file.reviewed, paradigm.reviewed,
 *     file.mark.retired and the request kinds request.file.marks, request.file.review, request.paradigm.review
 *     (registry, reservations, payloads, optional keys),
 *   - file.written{repo?, root?} (payload keys and their optional entry),
 *   - session.intake{src.kind:'file'} (outsideText.prompt.srcKinds), status.sessions[].outside{netGuard?}
 *     (outsideText.prompt.ledger.optionalKeys), and outsideText{netGuard, marks}.
 * Removing it gives back the id as it stood after the outside-text choice (sha256:0bdfbda8…), so this delta is D4 and
 * nothing else. The taint arc's own inverse (taint-824-delta.ts) strips D4 with the rest of the arc.
 */
export const D4_824_NEW_KINDS: readonly string[] = Object.freeze([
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
]);
export const D4_824_NEW_CAUSES: readonly string[] = Object.freeze(['inherited-file']);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutD4824Delta(d: any): any {
  delete d.outsideText.netGuard;
  delete d.outsideText.marks;
  const p = d.outsideText.prompt;
  p.srcKinds = p.srcKinds.filter((k: string) => k !== 'file');
  p.ledger.optionalKeys = p.ledger.optionalKeys.filter((k: string) => k !== 'netGuard');
  const ev = d.schemas['event.v1.schema.json'];
  ev['x-gnomon-kind-payloads']['file.written'] = ev['x-gnomon-kind-payloads']['file.written'].filter((k: string) => k !== 'repo' && k !== 'root');
  delete d.desk.optionalPayloadKeys['file.written'];
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (D4_824_NEW_KINDS.includes(k)) delete (o as Record<string, unknown>)[k];
      else if (Array.isArray(v) && v.some((x) => D4_824_NEW_KINDS.includes(x as string) || D4_824_NEW_CAUSES.includes(x as string))) {
        (o as Record<string, unknown>)[k] = v.filter((x) => !D4_824_NEW_KINDS.includes(x as string) && !D4_824_NEW_CAUSES.includes(x as string));
      } else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.4:approvals clientApiId after the outside-text choice (a68d381f), before D4. */
export const CLIENT_API_ID_8_2_4_PRE_D4 = 'sha256:0bdfbda8ff001f209b68680eb9164bec7db41b1404ea1d06ffa6a0ec23d54b51';
