/**
 * 8.2:session-panel (T-2026-11-29-005, folded into the unreleased 8.2.3 move): EXACTLY the session panel's part of the
 * move, removed from a descriptor copy: the reservation tag, session.open{branch}, budget.usage{input, output} and
 * status.sessions.list. Removing it gives back the 8.2:click clientApiId, so this delta is the panel and nothing else.
 */
const TAG = '8.2:session-panel';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutSessionPanelDelta(d: any): any {
  const drop = (xs: string[]): string[] => xs.filter((t) => t !== TAG);
  const ev = d.schemas['event.v1.schema.json'];
  const rf = ev['x-gnomon-reserved-payload-fields'];
  delete rf['session.open'].branch;
  delete rf['budget.usage'];
  delete d.statusFields['sessions.list'];
  // the tag list is published wherever the descriptor carries it (walk, so no copy of the layout is needed here)
  const walk = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (Array.isArray(v) && v.includes(TAG)) (o as Record<string, unknown>)[k] = drop(v as string[]);
      else walk(v);
    }
  };
  walk(d);
  return d;
}

/** The 8.2:click clientApiId (ec69d756), the id before the session panel's part of the one 8.2.3 move. */
export const CLIENT_API_ID_8_2_CLICK = 'sha256:b9d4e4ba81bedba11377f475643e50143537646eb1f9fc61d2caa948b4239065';
