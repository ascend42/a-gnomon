/**
 * 8.2:click (TD-2026-11-29-496 (3), the founder's ONE batched clientApiId move): presence 'click', request.presence.mode
 * {op} and the kernel's rows approval.presence.mode, approval.click.opened, approval.click.revoked. The kinds, their
 * closed payloads, the descriptor entry, and the inverse test: dropping or changing any part of the move moves the id back.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ADDITIVE_ENUMS, CLIENT_API_DESCRIPTOR, CLIENT_API_ID, computeClientApiId, EVENT_KINDS, KIND_PAYLOADS, KIT_ID, kindOwner, PRESENCE_VALUES, RESERVATION_TAGS, validateKindPayload } from '../src/index.js';

import { CLIENT_API_ID_8_2_2, withoutClickDelta } from './click-delta.js';
import { CLIENT_API_ID_8_2_CLICK, withoutSessionPanelDelta } from './session-panel-delta.js';
import { withoutRuleRekeyDelta } from './rule-rekey-delta.js';
import { withoutApprovals824Delta } from './approvals-824-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const CARD = 'card:01J9Z8Y7X6W5V4T3S2R1Q0P9N8';
const CONN = 'conn:01J9Z8Y7X6W5V4T3S2R1Q0P9N8';
const H = `sha256:${'a'.repeat(64)}`;
const KEY = `click:${'b'.repeat(32)}`;
const PUB = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64');
const DEV = 'dev:abcdefgh/mac';

describe('8.2:click: the kinds', () => {
  it("presence 'click' is a contract value (additive: an older client renders it opaquely)", () => {
    expect(PRESENCE_VALUES).toContain('click');
    expect(ADDITIVE_ENUMS.presence).toContain('click');
  });
  it('every kind is kernel-owned and reserved 8.2:click', () => {
    expect(RESERVATION_TAGS).toContain('8.2:click');
    for (const k of ['request.presence.mode', 'approval.presence.mode', 'approval.click.opened', 'approval.click.revoked', 'approval.click.armed']) {
      expect(kindOwner(k)).toBe('kernel');
      expect(EVENT_KINDS[k]!.reserved).toBe('8.2:click');
      expect(KIND_PAYLOADS[k]).toBeDefined();
    }
  });
  it('request.presence.mode{op}: off | on | arm, nothing else', () => {
    for (const op of ['off', 'on', 'arm']) expect(validateKindPayload('request.presence.mode', { op })).toEqual([]);
    for (const bad of [{ op: 'maybe' }, {}, { op: 'off', mode: 'off' }]) expect(validateKindPayload('request.presence.mode', bad).length).toBeGreaterThan(0);
  });
  it('approval.presence.mode: an off row cites its card and row hash; an on row may not', () => {
    expect(validateKindPayload('approval.presence.mode', { mode: 'off', cause: 'human', cardId: CARD, rowHash: H })).toEqual([]);
    expect(validateKindPayload('approval.presence.mode', { mode: 'on', cause: 'row-missing' })).toEqual([]);
    expect(validateKindPayload('approval.presence.mode', { mode: 'on', cause: 'human', connId: CONN })).toEqual([]);
    expect(validateKindPayload('approval.presence.mode', { mode: 'off', cause: 'human' }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.presence.mode', { mode: 'off', cause: 'guess', cardId: CARD, rowHash: H }).length).toBeGreaterThan(0);
  });
  it('approval.click.opened / revoked are closed and shaped', () => {
    const opened = { connId: CONN, deviceId: DEV, keyId: KEY, publicKey: PUB, modeRowHash: H, bounds: { absoluteSeconds: 43200, maxSignatures: 512, perMinute: 60 } };
    expect(validateKindPayload('approval.click.opened', opened)).toEqual([]);
    expect(validateKindPayload('approval.click.opened', { ...opened, keyId: 'gkey:v1:x' }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.click.opened', { ...opened, extra: 1 }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.click.revoked', { keyId: KEY, cause: 'closed' })).toEqual([]);
    expect(validateKindPayload('approval.click.revoked', { keyId: KEY, cause: 'whim' }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.click.armed', { connId: CONN, modeRowHash: H, via: 'arm' })).toEqual([]);
    expect(validateKindPayload('approval.click.armed', { connId: CONN, modeRowHash: H, via: 'off-card' })).toEqual([]);
    expect(validateKindPayload('approval.click.armed', { connId: CONN, modeRowHash: H, via: 'cli' }).length).toBeGreaterThan(0);
  });
});

describe('8.2:click: the one clientApiId move', () => {
  it('the descriptor publishes the move', () => {
    const d = (CLIENT_API_DESCRIPTOR as any).clickApprovals;
    expect(d.presence).toBe('click');
    expect(d.request).toBe('request.presence.mode');
    expect(d.ops).toEqual(['off', 'on', 'arm']);
    expect([d.modeRow, d.opened, d.revoked]).toEqual(['approval.presence.mode', 'approval.click.opened', 'approval.click.revoked']);
  });
  it('pins: the click part of the 8.2.3 move is sha256:b9d4e4ba… (the session panel folded on top); kitId did not move; the ids file agrees', () => {
    expect(computeClientApiId(withoutSessionPanelDelta(withoutRuleRekeyDelta(withoutApprovals824Delta(copy()))))).toBe(CLIENT_API_ID_8_2_CLICK);
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('INVERSE: removing exactly the click delta gives back the 8.2.2 clientApiId', () => {
    expect(computeClientApiId(withoutClickDelta(withoutSessionPanelDelta(withoutRuleRekeyDelta(withoutApprovals824Delta(copy())))))).toBe(CLIENT_API_ID_8_2_2);
  });
  it("INVERSE: removing 'click' from the presence enum, or the descriptor entry, moves the id away from the pin", () => {
    const noEntry = copy();
    delete noEntry.clickApprovals;
    expect(computeClientApiId(noEntry)).not.toBe(CLIENT_API_ID);
    expect(computeClientApiId(withoutSessionPanelDelta(withoutRuleRekeyDelta(withoutApprovals824Delta(JSON.parse(JSON.stringify(noEntry))))))).not.toBe(CLIENT_API_ID_8_2_CLICK);
    const ops = copy();
    ops.clickApprovals.ops = ['off', 'on'];
    expect(computeClientApiId(ops)).not.toBe(CLIENT_API_ID);
    const str = JSON.stringify(copy());
    expect(str).toContain('"click"');
    const noClick = JSON.parse(str.replace(/"voice-armed","click"/g, '"voice-armed"'));
    expect(JSON.stringify(noClick)).not.toBe(str);
    expect(computeClientApiId(noClick)).not.toBe(CLIENT_API_ID);
    expect(computeClientApiId(copy())).toBe(CLIENT_API_ID);
  });
});
