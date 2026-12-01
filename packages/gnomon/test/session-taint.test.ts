/**
 * #session-taint (8.2.4, T-2026-11-29-011, TD-2026-11-30-560 F5-F7): the pure pieces. Which tool results taint, the
 * one-row-per-cause marker, the inheritance fold, and the standing-grant gate (^session-taint-clamp). No platform
 * marker: no paths, no keys.
 */
import { describe, expect, it } from 'vitest';
import { TAINT_CAUSES, validateKindPayload } from '@a-company/gnomon-contracts';
import { standingMayCover } from '../src/kernel/broker/classes.js';
import { markTaint, resultTaints, TAINT_TOOLS, taintCauseOf, taintedUuidsOf, type TaintHolder } from '../src/kernel/supervisor/taint.js';

describe('#session-taint: taintCauseOf (F5: only WebFetch and WebSearch)', () => {
  it('the table', () => {
    expect([...TAINT_TOOLS]).toEqual(['WebFetch', 'WebSearch']);
    expect(taintCauseOf('WebFetch')).toBe('web-fetch');
    expect(taintCauseOf('WebSearch')).toBe('web-search');
    // exact names only: no prefix, no case fold, no MCP web tool (a residual, F5), no subagent wrapper
    for (const t of ['webfetch', 'WebFetchX', 'mcp__web__fetch', 'mcp__paradigm__paradigm_status', 'Task', 'Agent', 'Read', 'Bash', '', null, undefined]) expect(taintCauseOf(t as string), String(t)).toBeNull();
    for (const c of ['web-fetch', 'web-search', 'loop-origin', 'peer-handoff', 'inherited', 'local-tool-result', 'skill-template']) expect(TAINT_CAUSES).toContain(c);
  });

  it('a rejected call carries no content; an accepted, an unreported or an error result taints', () => {
    expect(resultTaints('WebFetch', 'reject')).toBe(false);
    expect(resultTaints('WebFetch', 'accept')).toBe(true);
    expect(resultTaints('WebSearch', null)).toBe(true);
    expect(resultTaints('Read', 'accept')).toBe(false);
  });
});

describe('#session-taint: markTaint (sync flag, one row per cause, the first cause stands)', () => {
  it('sets the flag at once; a second occurrence of a cause wants no row; a later cause gets its own row but never replaces the first', () => {
    const h: TaintHolder = { taint: null };
    expect(markTaint(h, 'web-fetch', '2026-11-30T00:00:00.000Z')).toBe(true);
    expect(h.taint).toEqual({ cause: 'web-fetch', at: '2026-11-30T00:00:00.000Z' });
    expect(markTaint(h, 'web-fetch')).toBe(false);
    expect(markTaint(h, 'web-search')).toBe(true);
    expect(h.taint).toEqual({ cause: 'web-fetch', at: '2026-11-30T00:00:00.000Z' });
    expect([...h.taintRows!]).toEqual(['web-fetch', 'web-search']);
  });

  it('the row the kernel writes is a valid closed session.tainted payload (names and ids only)', () => {
    const hsid = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
    const uuid = '0b6c1c5e-8f3a-4d2e-9a77-2f1d3c4b5a69';
    expect(validateKindPayload('session.tainted', { hsid, uuid, cause: 'web-fetch', tool: 'WebFetch', toolUseId: 'toolu_01Tyj6ZhRX86f6uXTXKjit9A' })).toEqual([]);
    expect(validateKindPayload('session.tainted', { hsid, uuid, cause: 'loop-origin' })).toEqual([]);
    expect(validateKindPayload('session.tainted', { hsid, uuid, cause: 'web-fetch', page: 'text' }).length).toBeGreaterThan(0);
  });
});

describe('#session-taint: the inheritance fold', () => {
  it('collects every full session.tainted row\'s uuid; a stub view is skipped', () => {
    const rows = [
      { view: 'full', event: { kind: 'session.tainted', payload: { uuid: 'u-1', cause: 'web-fetch' } } },
      { view: 'stub', event: { kind: 'session.tainted', payload: { uuid: 'u-2' } } },
      { view: 'full', event: { kind: 'session.tainted', payload: { cause: 'web-fetch' } } },
    ];
    let asked: readonly string[] | undefined;
    const log = { read: (o: { kinds?: readonly string[] }) => ((asked = o.kinds), rows[Symbol.iterator]()) };
    expect([...taintedUuidsOf(log as never)]).toEqual(['u-1']);
    expect(asked).toEqual(['session.tainted']);
  });
});

describe('^session-taint-clamp: a standing grant never covers an alwaysFresh Always', () => {
  it('the gate', () => {
    expect(standingMayCover('always', { alwaysFresh: true })).toBe(false);
    expect(standingMayCover('always', {})).toBe(true);
    expect(standingMayCover('allow', { alwaysFresh: true })).toBe(true); // one-off cards are unchanged
  });
});
