/**
 * 8.2:session-hide (TD-2026-11-28-897, the founder's sign-off on ONE clientApiId move): request.session.hide{hsid,
 * hidden} → session.hidden{hsid, hidden}. Display state, never a capability. The kinds, their closed payloads, the
 * descriptor entry, and the pinned id it moves.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CLIENT_API_DESCRIPTOR, CLIENT_API_ID, REFUSAL_REASONS, computeClientApiId, defaultLabelsFor, EVENT_KINDS, KIND_PAYLOADS, KIT_ID, kindOwner, RESERVATION_TAGS, validateKindPayload } from '../src/index.js';

const HSID = 'hsid:v1:01J9Z8Y7X6W5V4T3S2R1Q0P9N8';
const here = path.dirname(fileURLToPath(import.meta.url));
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));

describe('8.2:session-hide: the kinds', () => {
  it('request.session.hide and session.hidden are kernel-owned, private and normal, closed {hsid, hidden}', () => {
    expect(RESERVATION_TAGS).toContain('8.2:session-hide');
    for (const k of ['request.session.hide', 'session.hidden']) {
      expect(kindOwner(k)).toBe('kernel');
      expect(KIND_PAYLOADS[k]).toEqual(['hsid', 'hidden']);
      expect(EVENT_KINDS[k]!.reserved).toBe('8.2:session-hide');
      expect(EVENT_KINDS[k]!.fieldLabels).toBeUndefined();
      expect(defaultLabelsFor(k)).toEqual({ audience: 'private', sensitivity: 'normal' });
    }
  });
  it('validateKindPayload: an hsid and a boolean, both required, nothing else', () => {
    for (const k of ['request.session.hide', 'session.hidden']) {
      expect(validateKindPayload(k, { hsid: HSID, hidden: true })).toEqual([]);
      expect(validateKindPayload(k, { hsid: HSID, hidden: false })).toEqual([]);
      for (const bad of [{ hsid: HSID, hidden: 'true' }, { hsid: HSID, hidden: 1 }, { hsid: HSID }, { hidden: true }, { hsid: 'nope', hidden: true }, { hsid: HSID, hidden: true, by: 'x' }, null, []]) {
        expect(validateKindPayload(k, bad).length, `${k} ${JSON.stringify(bad)}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('8.2:session-hide: the one clientApiId move', () => {
  it("the live refusal's reason is registered (the refusal schema, so the id covers it)", () => {
    expect(REFUSAL_REASONS).toContain('live');
  });
  it('the descriptor publishes the pair, its keys and the live refusal', () => {
    expect((CLIENT_API_DESCRIPTOR as any).sessionHide).toEqual({ request: 'request.session.hide', row: 'session.hidden', keys: ['hsid', 'hidden'], liveRefusal: { code: 'UNSUPPORTED', reason: 'live', why: 'live' } });
  });
  it('pins: clientApiId moved once (from the 8.2.0 sha256:e21ffbb2…); kitId did not move; the ids file agrees', () => {
    expect(CLIENT_API_ID).toBe('sha256:cb783a06f9b1c234a10828ba04be5ed8d01386d925b89f95a862841c503c3597');
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('the entry is an input of the id: dropping or changing it moves the id', () => {
    const d = copy();
    delete d.sessionHide;
    expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID);
    const other = copy();
    other.sessionHide.liveRefusal.why = 'running';
    expect(computeClientApiId(other)).not.toBe(CLIENT_API_ID);
    expect(computeClientApiId(copy())).toBe(CLIENT_API_ID);
  });
});
