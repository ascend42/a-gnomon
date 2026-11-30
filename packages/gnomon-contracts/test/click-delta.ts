/**
 * 8.2:click (TD-2026-11-29-496 (3)): EXACTLY the click move, removed from a descriptor copy. The inverse tests use it:
 * removing it gives back the 8.2.2 clientApiId, so the move is this delta and nothing else.
 */
const KINDS = ['request.presence.mode', 'approval.presence.mode', 'approval.click.opened', 'approval.click.revoked', 'approval.click.armed'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withoutClickDelta(d: any): any {
  delete d.clickApprovals;
  d.additiveEnums.presence = d.additiveEnums.presence.filter((v: string) => v !== 'click');
  const card = d.schemas['card.v1.schema.json'].properties.presence;
  card.enum = card.enum.filter((v: string) => v !== 'click');
  const ev = d.schemas['event.v1.schema.json'];
  ev['x-gnomon-kinds'] = ev['x-gnomon-kinds'].filter((k: string) => !KINDS.includes(k));
  for (const m of ['x-gnomon-reserved-kinds', 'x-gnomon-kind-payloads']) for (const k of KINDS) delete ev[m][k];
  const rf = ev['x-gnomon-reserved-payload-fields'];
  delete rf['approval.request'];
  delete rf['approval.rule.learned'].clickKeyId;
  for (const f of ['clickKeyId', 'cardKind', 'cardClass']) delete rf['approval.decide'][f];
  delete d.desk.optionalPayloadKeys['approval.presence.mode'];
  return d;
}

export const CLIENT_API_ID_8_2_2 = 'sha256:4fe6765bdaae3fbdbc983175d02fc25b0eb2c195f0819e05fa58fc9f5dc916da';
