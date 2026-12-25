/**
 * 8.4:app-link (TD-2026-12-25-833; the arc's ONE clientApiId move, contracts first): EXACTLY this move, removed from a
 * descriptor copy:
 *   - the kinds grant.app, app.revoked, app.connected, app.refused, app.shown, app.settings, request.app.pair,
 *     request.app.revoke, request.app.settings and request.app.window (registry, payload keys, optional keys, reservation),
 *   - the refusal reasons app-not-client (socket route) and app-pairing-busy, app-limit, app-above-grant, app-unavailable
 *     and app-window (refusal enum and the reason list),
 *   - the card kind app-pair (card enum and the card kind list), and the principal kind app (principal list),
 *   - the access column `app` on all fifteen verbs (false everywhere),
 *   - the hello feature apps, status.apps, and descriptor key `apps` (the rows, asks, settings with both ranges, the
 *     reasons, the gui.show notification and the name gnomon-app:v1),
 *   - and the retirement of the five names of section 1.5 is UNDONE by this inverse: room.post, room.read,
 *     request.room.post (kinds, with their 8.3:linked-sessions reservation) and gnomon_room_post, gnomon_room_read
 *     (rooms.reserved), because the descriptor the inverse returns to is 8.3:linked-sessions's, which had them.
 * Removing it gives back the 8.3:linked-sessions id (sha256:ce3c510f…). Every older inverse strips this one first:
 * withoutLinkedSessionsDelta calls it before its own removals.
 */
export const APP_TAG = '8.4:app-link';

export const APP_NEW_KINDS: readonly string[] = Object.freeze([
  'grant.app', 'app.revoked', 'app.connected', 'app.refused', 'app.shown', 'app.settings',
  'request.app.pair', 'request.app.revoke', 'request.app.settings', 'request.app.window', 'request.app.notice',
]);
export const APP_NEW_OPTIONAL_KINDS: readonly string[] = Object.freeze(['app.connected', 'app.settings', 'request.app.pair', 'request.app.settings', 'request.app.window']);
export const APP_NEW_REFUSAL_REASONS: readonly string[] = Object.freeze(['app-not-client', 'app-pairing-busy', 'app-limit', 'app-above-grant', 'app-unavailable', 'app-window']);
export const APP_NEW_CARD_KIND = 'app-pair';
export const APP_NEW_PRINCIPAL_KIND = 'app';
export const APP_NEW_HELLO_FEATURE = 'apps';
export const APP_NEW_DESCRIPTOR_KEY = 'apps';
export const APP_NEW_STATUS_FIELD = 'apps';

/** The five names section 1.5 retires, as the 8.3:linked-sessions descriptor carried them. */
export const APP_RETIRED_KINDS: readonly string[] = Object.freeze(['room.post', 'room.read', 'request.room.post']);
export const APP_RETIRED_TOOLS: readonly string[] = Object.freeze(['gnomon_room_post', 'gnomon_room_read']);

const without = (xs: string[] | undefined, drop: readonly string[]): string[] | undefined => (xs ? xs.filter((x) => !drop.includes(x)) : xs);

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Removes this move, and puts back the five retired names as 8.3:linked-sessions had them. Idempotent. */
export function withoutAppLinkDelta(d: any): any {
  // idempotent: a copy with no `apps` key is already past this move (an older inverse runs it again)
  if (!(APP_NEW_DESCRIPTOR_KEY in d)) return d;
  delete d[APP_NEW_DESCRIPTOR_KEY];
  const ev = d.schemas['event.v1.schema.json'];
  const kp = ev['x-gnomon-kind-payloads'];
  const reserved = ev['x-gnomon-reserved-kinds'];
  const opt = d.desk.optionalPayloadKeys;
  for (const k of APP_NEW_KINDS) {
    delete kp[k];
    delete reserved[k];
  }
  for (const k of APP_NEW_OPTIONAL_KINDS) delete opt[k];
  // the kinds list is sorted (EVENT_KIND_NAMES): take the app kinds out, and put the retired kinds back in order
  const kinds = without(ev['x-gnomon-kinds'], APP_NEW_KINDS) ?? [];
  for (const k of APP_RETIRED_KINDS) if (!kinds.includes(k)) kinds.push(k);
  ev['x-gnomon-kinds'] = kinds.sort();
  for (const k of APP_RETIRED_KINDS) reserved[k] = '8.3:linked-sessions';
  // the 8.3 reservation of the retired kinds, and the retired tools in the rooms descriptor
  d.rooms.reserved = { kinds: [...APP_RETIRED_KINDS], tools: [...APP_RETIRED_TOOLS] };
  // refusal reasons: the socket's transport reason is also in the refusal enum (the additive list and the schema)
  d.additiveEnums['refusal.reason'] = without(d.additiveEnums['refusal.reason'], APP_NEW_REFUSAL_REASONS);
  const rs = d.schemas['refusal.v1.schema.json']?.properties?.data?.properties?.reason;
  if (rs?.enum) rs.enum = without(rs.enum, APP_NEW_REFUSAL_REASONS);
  d.additiveEnums['card.kind'] = without(d.additiveEnums['card.kind'], [APP_NEW_CARD_KIND]);
  const ck = d.schemas['card.v1.schema.json']?.properties?.kind;
  if (ck?.enum) ck.enum = without(ck.enum, [APP_NEW_CARD_KIND]);
  d.additiveEnums['principal.kind'] = without(d.additiveEnums['principal.kind'], [APP_NEW_PRINCIPAL_KIND]);
  d.helloFeatures.reserved = without(d.helloFeatures.reserved, [APP_NEW_HELLO_FEATURE]);
  delete d.statusFields[APP_NEW_STATUS_FIELD];
  for (const verb of d.verbs ?? []) delete verb.access.app;
  for (const verb of d.humanDeviceVerbs ?? []) delete verb.access.app;
  return d;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
