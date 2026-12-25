/**
 * The 8.2.4 gaps contract (the last 8.2.4 contract move), folded into the unreleased 8.2.4:approvals move. The pin, the
 * chained inverse (removing exactly the gaps gives back the post-C7 id, sha256:7d061dec…; C7's, D4's and the taint arc's
 * inverses still hold), and the closed payloads.
 */
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_AUTO_GUARDED_MODE_REFS,
  CARD_KINDS,
  isCardDecidable,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  computeClientApiId,
  FILE_REVIEW_MAX_ITEMS,
  RESERVED_PAYLOAD_FIELDS,
  SESSION_ANOMALY_REASONS,
  validateKindPayload,
  validateSessionOutside,
} from '../src/index.js';
import { VOICE_ALLOWLIST } from '../src/voice-allowlist.js';
import { CLIENT_API_ID_8_2_4_PRE_GAPS, GAPS_824_NEW_CARD_KINDS, withoutGaps824Delta } from './gaps-824-delta.js';
import { CLIENT_API_ID_8_2_4_PRE_C7, withoutC7824Delta } from './c7-824-delta.js';
import { CLIENT_API_ID_8_2_4_PRE_TAINT, withoutTaint824Delta } from './taint-824-delta.js';

const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const HSID2 = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
const UUID = '0b6f0a52-6a0e-4c43-9a43-5a1c2f0e9d11';
const H = (c: string) => `sha256:${c.repeat(64)}`;
const AT = '2026-12-01T14:06:00.000Z';
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);
const intake = (src: Record<string, unknown>) => ({ hsid: HSID, uuid: UUID, intakeId: 'intake:01HZZZZZZZZZZZZZZZZZZZZZZD', cause: 'inherited-file', at: AT, via: 'main', src });

describe('8.2.4 gaps: folded into the 8.2.4:approvals move', () => {
  it('pins: clientApiId is sha256:cb26b7629aff2efd71b83ad01af295566c948a103d0815133bca1e6271e39e01…', () => {
    expect(CLIENT_API_ID).toBe('sha256:cb26b7629aff2efd71b83ad01af295566c948a103d0815133bca1e6271e39e01');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
  });
  it('INVERSE: removing exactly the gaps gives back the post-C7 id (sha256:7d061dec…); the chain below still holds', () => {
    expect(computeClientApiId(withoutGaps824Delta(copy()))).toBe(CLIENT_API_ID_8_2_4_PRE_GAPS);
    expect(computeClientApiId(withoutC7824Delta(withoutGaps824Delta(copy())))).toBe(CLIENT_API_ID_8_2_4_PRE_C7);
    expect(computeClientApiId(withoutTaint824Delta(copy()))).toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
  });
  it('INVERSE: leaving any one part in moves the id away from the post-C7 id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['approval.auto'].guarded = '8.2.4:approvals'),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['session.inject'].toolUseId = '8.2.4:approvals'),
      (d) => d.sessionAnomaly.reasons.push('sweep-timeout'),
      (d) => d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['checkpoint.reviewed'].push('reviewed'),
      (d) => d.outsideText.prompt.ledger.optionalKeys.push('contextMarks'),
      (d) => (d.outsideText.netGuard.resumeCard = 'netguard-resume'),
      (d) => (d.outsideText.marks.idSrcKeys = ['op', 'id']),
    ];
    for (const add of parts) {
      const d = withoutGaps824Delta(copy());
      add(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_GAPS);
    }
  });
  it('approval.auto{guarded} is reserved under 8.2.4:approvals; the descriptor names the guarded passes', () => {
    expect(RESERVED_PAYLOAD_FIELDS['approval.auto']!.guarded).toBe('8.2.4:approvals');
    expect(CLIENT_API_DESCRIPTOR.approvalAuto.guarded).toEqual({ value: true, modeRefs: [...APPROVAL_AUTO_GUARDED_MODE_REFS] });
    expect(APPROVAL_AUTO_GUARDED_MODE_REFS).toEqual(['mode:ask:first-party-read', 'mode:auto-work:check']);
  });
  it('Aegis 824 Q1 (6), H2: session.anomaly{sweep-kill} names the process; {carve-link} counts; each field rides only its reason', () => {
    ok('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 4242, startUs: 1764600000000000, killKind: 'orphan' });
    ok('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 4242, startUs: 0, killKind: 'attributed' });
    ok('session.anomaly', { hsid: HSID, why: 'carve-link', removed: 2, multiLinked: 0 });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 4242, startUs: 1 });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 4242, startUs: 1, killKind: 'stray' });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 1, startUs: 1, killKind: 'orphan' });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-kill', pid: 4242, startUs: 1, killKind: 'orphan', removed: 0 });
    bad('session.anomaly', { hsid: HSID, why: 'carve-link', removed: 1 });
    bad('session.anomaly', { hsid: HSID, why: 'carve-link', removed: -1, multiLinked: 0 });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-timeout', pid: 4242 });
    bad('session.anomaly', { hsid: HSID, why: 'carve-link', removed: 1, multiLinked: 0, paths: ['/x'] });
    expect(RESERVED_PAYLOAD_FIELDS['session.anomaly']!.killKind).toBe('8.2.4:approvals');
    expect(CLIENT_API_DESCRIPTOR.sessionAnomaly.fields).toEqual({ 'sweep-kill': ['pid', 'startUs', 'killKind'], 'carve-link': ['removed', 'multiLinked'] });
  });
  it('INVERSE: leaving the sweep-kill or carve-link part in moves the id away from the post-C7 id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => d.sessionAnomaly.reasons.push('sweep-kill'),
      (d) => d.sessionAnomaly.reasons.push('carve-link'),
      (d) => (d.sessionAnomaly.killKinds = ['attributed', 'orphan']),
      (d) => d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['session.anomaly'].push('pid'),
      (d) => (d.desk.optionalPayloadKeys['session.anomaly'] = ['removed']),
    ];
    for (const add of parts) {
      const d = withoutGaps824Delta(copy());
      add(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_GAPS);
    }
  });
  it('session.anomaly{why:sweep-timeout} is closed and checked', () => {
    expect(SESSION_ANOMALY_REASONS).toContain('sweep-timeout');
    ok('session.anomaly', { hsid: HSID, why: 'sweep-timeout' });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-late' });
    bad('session.anomaly', { hsid: HSID, why: 'sweep-timeout', at: 'baseline' });
  });
  it('card kinds file-review and netguard-resume: registered, hand-only (empty voice rows), named by the descriptor', () => {
    for (const k of GAPS_824_NEW_CARD_KINDS) {
      expect(CARD_KINDS).toContain(k);
      expect(VOICE_ALLOWLIST[k as keyof typeof VOICE_ALLOWLIST]).toBeDefined();
    }
    expect(CLIENT_API_DESCRIPTOR.outsideText.marks.review.card).toBe('file-review');
    expect(CLIENT_API_DESCRIPTOR.outsideText.marks.paradigmReview.card).toBe('file-review');
    expect(CLIENT_API_DESCRIPTOR.outsideText.netGuard.resumeCard).toBe('netguard-resume');
  });
  it('session.intake{src:file}: a file hit (path, markHash) or a Paradigm-id hit (op, id, via paradigm), never both', () => {
    const repo = H('e');
    ok('session.intake', intake({ kind: 'file', repo, path: 'a.ts', markHash: H('a'), via: 'Read' }));
    ok('session.intake', intake({ kind: 'file', repo, path: '.paradigm/notes.md', markHash: H('a'), via: 'paradigm', fromHsid: HSID2 }));
    ok('session.intake', intake({ kind: 'file', repo, op: 'lore.record', id: 'L-2026-12-01-001', via: 'paradigm', fromHsid: HSID2 }));
    ok('session.intake', intake({ kind: 'file', repo, op: 'lore.record', id: HSID2, via: 'paradigm' }));
    bad('session.intake', intake({ kind: 'file', repo, op: 'lore.record', id: 'x', via: 'Read' }));
    bad('session.intake', intake({ kind: 'file', repo, id: 'x', via: 'paradigm' }));
    bad('session.intake', intake({ kind: 'file', repo, op: 'lore.record', id: 'x', path: 'a.ts', markHash: H('a'), via: 'paradigm' }));
    bad('session.intake', intake({ kind: 'file', repo, path: 'a.ts', via: 'Read' }));
    bad('session.intake', intake({ kind: 'file', repo, via: 'Read' }));
  });
  it('request.session.reset{reviewed}: a checkpoint\'s closed ticks; checkpoint.reviewed{reviewed} their count', () => {
    const tick = { repo: H('e'), root: '/Users/x/repo', path: 'a.ts', postHash: H('a') };
    ok('request.session.reset', { hsid: HSID, via: 'checkpoint', reviewed: [tick] });
    ok('request.session.reset', { hsid: HSID, via: 'checkpoint', shownHash: H('b'), notes: { goal: 'x' }, reviewed: [tick, { ...tick, path: 'b.ts' }] });
    bad('request.session.reset', { hsid: HSID, via: 'rewind', reviewed: [tick] });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', reviewed: [] });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', reviewed: [tick, tick] });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', reviewed: [{ ...tick, text: 'x' }] });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', reviewed: [{ ...tick, root: 'rel' }] });
    const row = { hsid: HSID, seedHash: H('c'), edited: false, flagged: 0 };
    ok('checkpoint.reviewed', row);
    ok('checkpoint.reviewed', { ...row, reviewed: 2 });
    bad('checkpoint.reviewed', { ...row, reviewed: 0 });
    bad('checkpoint.reviewed', { ...row, reviewed: FILE_REVIEW_MAX_ITEMS + 1 });
  });
  it('founder rulings: the netguard-resume card takes Resume (main), Rewind, Checkpoint and Leave it stopped; the review shows Paradigm text', () => {
    expect(CLIENT_API_DESCRIPTOR.outsideText.netGuard.resume).toEqual({ card: 'netguard-resume', decisions: ['allow', 'rewind', 'checkpoint', 'deny'], main: 'allow', quiet: 'deny' });
    for (const d of ['rewind', 'checkpoint']) {
      expect(isCardDecidable({ state: 'pending', kind: 'netguard-resume' }, d)).toBe(true);
      expect(isCardDecidable({ state: 'pending', kind: 'file-review' }, d)).toBe(false);
    }
    expect(CLIENT_API_DESCRIPTOR.outsideText.marks.paradigmText).toEqual({ field: 'text', frame: 'outside-text', maxChars: 8000, whys: ['not-found', 'id-unknown', 'unreadable'] });
  });
  it('session.inject{toolUseId} is reserved; the held descriptor names the field', () => {
    expect(RESERVED_PAYLOAD_FIELDS['session.inject']!.toolUseId).toBe('8.2.4:approvals');
    expect(CLIENT_API_DESCRIPTOR.outsideText.prompt.held).toMatchObject({ row: 'session.inject', field: 'why', reasons: ['held-reset'], toolUseIdField: 'toolUseId' });
  });
  it('status.sessions[].outside{contextMarks:{n}}: optional, closed, n ≥ 1', () => {
    const base = { since: AT, intakes: 1, first: [], cards: 0, written: 0, steers: 0, choice: null, rewind: 'unavailable', netGuard: 'on' };
    expect(validateSessionOutside(base)).toEqual([]);
    expect(validateSessionOutside({ ...base, contextMarks: { n: 2 } })).toEqual([]);
    expect(validateSessionOutside({ ...base, contextMarks: { n: 0 } }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...base, contextMarks: { n: 1, paths: [] } }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...base, contextMarks: 2 }).length).toBeGreaterThan(0);
  });
});
