/**
 * 8.2:session-panel (T-2026-11-29-005; founder: include both kernel fields in the unreleased 8.2.3 move): K1
 * session.open{branch}, K2 budget.usage{input, output} and status.sessions.list[]{hsid, usage}. The reservations, and
 * the inverse test: removing exactly this delta gives back the 8.2:click id; removing any one part moves the id.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CLIENT_API_DESCRIPTOR, CLIENT_API_ID, computeClientApiId, KIT_ID, RESERVATION_TAGS, RESERVED_PAYLOAD_FIELDS, STATUS_RESERVED_FIELDS } from '../src/index.js';

import { CLIENT_API_ID_8_2_CLICK, withoutSessionPanelDelta } from './session-panel-delta.js';
import { withoutRuleRekeyDelta } from './rule-rekey-delta.js';
import { withoutApprovals824Delta } from './approvals-824-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));

describe('8.2:session-panel: the reservations', () => {
  it('the tag, session.open{branch}, budget.usage{input, output} and status sessions.list are reserved 8.2:session-panel', () => {
    expect(RESERVATION_TAGS).toContain('8.2:session-panel');
    expect(RESERVED_PAYLOAD_FIELDS['session.open']!.branch).toBe('8.2:session-panel');
    expect(RESERVED_PAYLOAD_FIELDS['budget.usage']).toEqual({ input: '8.2:session-panel', output: '8.2:session-panel' });
    expect((STATUS_RESERVED_FIELDS as Record<string, { reserved: string }>)['sessions.list']!.reserved).toBe('8.2:session-panel');
  });
});

describe('8.2:session-panel: folded into the one 8.2.3 clientApiId move', () => {
  it('pins: clientApiId is sha256:61119c09…; kitId did not move; the ids file agrees', () => {
    expect(CLIENT_API_ID).toBe('sha256:0837e5bbaa8c91601739b57dc8352821535bccdaa861a8c8e6b84e43f084666b');
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('INVERSE: removing exactly the session panel delta gives back the 8.2:click clientApiId', () => {
    expect(computeClientApiId(withoutSessionPanelDelta(withoutRuleRekeyDelta(withoutApprovals824Delta(copy()))))).toBe(CLIENT_API_ID_8_2_CLICK);
  });
  it('INVERSE: leaving any one part of the delta in moves the id away from the 8.2:click id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['session.open'].branch = '8.2:session-panel'),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['budget.usage'] = { input: '8.2:session-panel', output: '8.2:session-panel' }),
      (d) => (d.statusFields['sessions.list'] = { reserved: '8.2:session-panel', section: '§5' }),
    ];
    for (const put of parts) {
      const d = withoutSessionPanelDelta(withoutRuleRekeyDelta(withoutApprovals824Delta(copy())));
      put(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_CLICK);
    }
    expect(computeClientApiId(copy())).toBe(CLIENT_API_ID);
  });
});
