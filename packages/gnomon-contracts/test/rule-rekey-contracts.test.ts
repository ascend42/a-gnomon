/**
 * 8.2:rule-rekey (T-2026-11-29-011 item 1): approval.rule.rekeyed{ruleId, from, to}, closed, kernel-signed. The 8.2.4
 * batch's first clientApiId move: the pin, the inverse (removing exactly this delta gives back the 8.2.3 id) and the
 * payload validator.
 */
import { describe, expect, it } from 'vitest';
import { CLIENT_API_DESCRIPTOR, CLIENT_API_ID, computeClientApiId, RESERVATION_TAGS, validateKindPayload } from '../src/index.js';
import { CLIENT_API_ID_8_2_3, withoutRuleRekeyDelta } from './rule-rekey-delta.js';
import { CLIENT_API_ID_8_2_REKEY, withoutApprovals824Delta } from './approvals-824-delta.js';

const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const K = (c: string) => `sha256:${c.repeat(64)}`;

describe('8.2:rule-rekey', () => {
  it('pins: the rekey move gave sha256:928d73d4… (approvals 8.2.4 on top); removing exactly the rekey delta gives back the 8.2.3 id', () => {
    expect(RESERVATION_TAGS).toContain('8.2:rule-rekey');
    // 8.2.4:approvals (the batch's second move) sits on top: strip it first
    expect(CLIENT_API_ID_8_2_REKEY).toBe('sha256:928d73d415d180b10ed56756e507e23e8889dddd2b593c534e2978071acf5003');
    expect(computeClientApiId(withoutApprovals824Delta(copy()))).toBe(CLIENT_API_ID_8_2_REKEY);
    expect(computeClientApiId(withoutRuleRekeyDelta(withoutApprovals824Delta(copy())))).toBe(CLIENT_API_ID_8_2_3);
  });
  it('the payload is closed: a card ruleId and two different repo keys', () => {
    const ruleId = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    expect(validateKindPayload('approval.rule.rekeyed', { ruleId, from: K('a'), to: K('b') })).toEqual([]);
    expect(validateKindPayload('approval.rule.rekeyed', { ruleId, from: K('a'), to: K('a') }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.rule.rekeyed', { ruleId, from: K('a') }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.rule.rekeyed', { ruleId, from: K('a'), to: K('b'), extra: 1 }).length).toBeGreaterThan(0);
    expect(validateKindPayload('approval.rule.rekeyed', { ruleId, from: '/a/path', to: K('b') }).length).toBeGreaterThan(0);
  });
});
