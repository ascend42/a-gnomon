/**
 * 8.2:rule-rekey (T-2026-11-29-011 item 1; the 8.2.4 batch's first clientApiId move): EXACTLY the rekey row's part of
 * the move, removed from a descriptor copy: the event kind approval.rule.rekeyed, its spec tag, its closed payload and
 * the reservation tag. Removing it gives back the 8.2.3 clientApiId, so this delta is the rekey row and nothing else.
 */
const TAG = '8.2:rule-rekey';
const KIND = 'approval.rule.rekeyed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutRuleRekeyDelta(d: any): any {
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k === KIND) delete (o as Record<string, unknown>)[k];
      else if (Array.isArray(v) && (v.includes(TAG) || v.includes(KIND))) (o as Record<string, unknown>)[k] = v.filter((t) => t !== TAG && t !== KIND);
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2.3 clientApiId, the id before the rekey row's part of the 8.2.4 move. */
export const CLIENT_API_ID_8_2_3 = 'sha256:61119c09c6495a86c81ce04f1962800ce879830e40c59231ec1a76b74a1ec4f3';
