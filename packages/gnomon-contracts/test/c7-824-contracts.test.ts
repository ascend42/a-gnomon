/**
 * The 8.2.4 C7 contract (rewind): rewind.since and request.session.back, folded into the unreleased 8.2.4:approvals
 * move. The pin, the chained inverse (removing exactly C7 gives back the post-D4 id, sha256:9a250707…; D4's and the taint
 * arc's inverses still hold), and the closed payloads.
 */
import { describe, expect, it } from 'vitest';
import { CLIENT_API_DESCRIPTOR, CLIENT_API_ID, computeClientApiId, EVENT_KINDS, REWIND_SINCE_LIST_MAX, validateKindPayload } from '../src/index.js';
import { C7_824_NEW_KINDS, CLIENT_API_ID_8_2_4_PRE_C7, withoutC7824Delta } from './c7-824-delta.js';
import { withoutGaps824Delta } from './gaps-824-delta.js';
import { CLIENT_API_ID_8_2_4_PRE_D4, withoutD4824Delta } from './d4-824-delta.js';
import { CLIENT_API_ID_8_2_4_PRE_TAINT, withoutTaint824Delta } from './taint-824-delta.js';

const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const HSID2 = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
const UUID = '0b6f0a52-6a0e-4c43-9a43-5a1c2f0e9d11';
const H = (c: string) => `sha256:${c.repeat(64)}`;
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);

describe('8.2.4 C7 (rewind): folded into the 8.2.4:approvals move', () => {
  it('pins: clientApiId is sha256:35716875337c5a1f23135d6d7041351e2e493732d7ed3cbb270dac1bce56de0d…', () => {
    expect(CLIENT_API_ID).toBe('sha256:35716875337c5a1f23135d6d7041351e2e493732d7ed3cbb270dac1bce56de0d');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
  });
  it('INVERSE: removing exactly C7 gives back the post-D4 id (sha256:9a250707…); the chain below still holds', () => {
    expect(computeClientApiId(withoutC7824Delta(withoutGaps824Delta(copy())))).toBe(CLIENT_API_ID_8_2_4_PRE_C7);
    expect(computeClientApiId(withoutD4824Delta(withoutC7824Delta(withoutGaps824Delta(copy()))))).toBe(CLIENT_API_ID_8_2_4_PRE_D4);
    expect(computeClientApiId(withoutTaint824Delta(copy()))).toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
  });
  it('INVERSE: leaving any one part in moves the id away from the post-D4 id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => (d.outsideText.rewind.sinceRow = 'rewind.since'),
      (d) => (d.outsideText.rewind.note = { tag: 'gnomon-note' }),
      (d) => (d.outsideText.reset.back = 'request.session.back'),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['request.session.back'] = ['hsid']),
    ];
    for (const add of parts) {
      const d = withoutC7824Delta(withoutGaps824Delta(copy()));
      add(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_C7);
    }
  });
  it('registers the kinds under 8.2.4:approvals; rewind.since is sensitive', () => {
    for (const k of C7_824_NEW_KINDS) expect(EVENT_KINDS[k], k).toBeDefined();
    expect(EVENT_KINDS['rewind.since']!.sensitivity).toBe('sensitive');
    expect(CLIENT_API_DESCRIPTOR.outsideText.reset.back).toBe('request.session.back');
    expect(CLIENT_API_DESCRIPTOR.outsideText.rewind.note).toEqual({ tag: 'gnomon-note', kind: 'since-rewind', source: 'kernel' });
  });
  it('request.session.back{hsid} is closed', () => {
    ok('request.session.back', { hsid: HSID });
    bad('request.session.back', {});
    bad('request.session.back', { hsid: HSID, via: 'rewind' });
    bad('request.session.back', { hsid: 'nope' });
  });
  it('rewind.since: closed payload and note keys; the note belongs to the new session', () => {
    const row = { hsid: HSID2, fromHsid: HSID, anchor: UUID, anchorAt: '2026-12-01T14:06:00.000Z', note: { files: [{ path: { text: 'a.ts', spans: [], stripped: [] }, added: 1, removed: 0 }], filesMore: 0, commits: [], commitsMore: 0, commands: [], commandsMore: 0, paradigm: [], paradigmMore: 0, cards: 2 }, flagged: 0, sinceHash: H('a') };
    ok('rewind.since', row);
    const { anchor: _a, ...noAnchor } = row;
    ok('rewind.since', noAnchor);
    bad('rewind.since', { ...row, fromHsid: HSID2 });
    bad('rewind.since', { ...row, note: { ...row.note, extra: [] } });
    bad('rewind.since', { ...row, note: { ...row.note, cards: -1 } });
    bad('rewind.since', { ...row, note: { ...row.note, files: Array.from({ length: REWIND_SINCE_LIST_MAX + 1 }, () => ({})) } });
    bad('rewind.since', { ...row, text: 'x' });
  });
  it('request.session.reset{via:rewind} may carry shownHash (the since list shown), never notes or include', () => {
    ok('request.session.reset', { hsid: HSID, via: 'rewind' });
    ok('request.session.reset', { hsid: HSID, via: 'rewind', shownHash: H('b') });
    bad('request.session.reset', { hsid: HSID, via: 'rewind', notes: { goal: 'x' }, shownHash: H('b') });
    bad('request.session.reset', { hsid: HSID, via: 'rewind', include: ['files'], shownHash: H('b') });
  });
});
