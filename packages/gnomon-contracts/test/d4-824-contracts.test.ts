/**
 * The 8.2.4 D4 contract (arky-d4-plan §7): the net guard, file marks and review, folded into the unreleased
 * 8.2.4:approvals move. The pin, the inverse (removing exactly this delta gives back the post-choice id,
 * sha256:0bdfbda8…, and the taint arc's inverse still gives sha256:cb783a06…), an 8.2.4-early client reading the new
 * cause and kinds opaquely, the sensitivity rules and the closed payloads.
 */
import { describe, expect, it } from 'vitest';
import {
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  computeClientApiId,
  EVENT_KINDS,
  TAINT_CAUSES,
  renderEnumValue,
  validateKindPayload,
  validateSessionOutside,
} from '../src/index.js';
import { CLIENT_API_ID_8_2_4_PRE_D4, D4_824_NEW_CAUSES, D4_824_NEW_KINDS, withoutD4824Delta } from './d4-824-delta.js';
import { CLIENT_API_ID_8_2_4_PRE_TAINT, withoutTaint824Delta } from './taint-824-delta.js';
import { withoutC7824Delta } from './c7-824-delta.js';
import { withoutGaps824Delta } from './gaps-824-delta.js';

const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const HSID2 = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
const UUID = '0b6f0a52-6a0e-4c43-9a43-5a1c2f0e9d11';
const H = (c: string) => `sha256:${c.repeat(64)}`;
const CARD = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
const AT = '2026-12-01T14:06:00.000Z';
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);

describe('8.2.4 D4: folded into the 8.2.4:approvals move', () => {
  it('pins: clientApiId is sha256:75b36d1447c19bd23c355c6d8ba9af6f47debe0a596913bfa877b33e95372959…', () => {
    expect(CLIENT_API_ID).toBe('sha256:75b36d1447c19bd23c355c6d8ba9af6f47debe0a596913bfa877b33e95372959');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
  });
  it('INVERSE: removing exactly D4 gives back the post-choice 8.2.4 id (sha256:0bdfbda8…)', () => {
    expect(computeClientApiId(withoutD4824Delta(withoutC7824Delta(withoutGaps824Delta(copy()))))).toBe(CLIENT_API_ID_8_2_4_PRE_D4);
  });
  it('INVERSE (chained): the taint arc delta, which now holds D4, still gives back sha256:cb783a06…', () => {
    expect(computeClientApiId(withoutTaint824Delta(copy()))).toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
    expect(computeClientApiId(withoutTaint824Delta(withoutD4824Delta(withoutC7824Delta(withoutGaps824Delta(copy())))))).toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
  });
  it('INVERSE: leaving any one part in moves the id away from the pre-D4 id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => d.additiveEnums['session.tainted.cause'].push('inherited-file'),
      (d) => (d.outsideText.netGuard = { row: 'session.netguard' }),
      (d) => (d.outsideText.marks = { cause: 'inherited-file' }),
      (d) => d.outsideText.prompt.srcKinds.push('file'),
      (d) => d.outsideText.prompt.ledger.optionalKeys.push('netGuard'),
      (d) => d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['file.written'].push('repo'),
      (d) => (d.desk.optionalPayloadKeys['file.written'] = ['repo', 'root']),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['net.run'] = ['phase']),
    ];
    for (const add of parts) {
      const d = withoutD4824Delta(withoutC7824Delta(withoutGaps824Delta(copy())));
      add(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_D4);
    }
  });
});

describe('8.2.4 D4: an 8.2.4-early client renders the new values opaquely', () => {
  const old = withoutD4824Delta(withoutC7824Delta(withoutGaps824Delta(copy())));
  const oldRender = (name: string, value: string) => ((old.additiveEnums[name] as string[]).includes(value) ? { known: true, value } : { known: false, opaque: value });
  it('inherited-file is unknown to it and renders opaquely (the session still reads tainted)', () => {
    for (const c of D4_824_NEW_CAUSES) {
      expect(TAINT_CAUSES).toContain(c);
      expect(oldRender('session.tainted.cause', c)).toEqual({ known: false, opaque: c });
      expect(renderEnumValue('session.tainted.cause', c)).toEqual({ known: true, value: c });
    }
  });
  it('the new kinds are not in its registry, and it has no netGuard or marks key', () => {
    const kinds: string[] = old.schemas['event.v1.schema.json']['x-gnomon-kinds'];
    for (const k of D4_824_NEW_KINDS) {
      expect(kinds).not.toContain(k);
      expect(EVENT_KINDS[k]).toMatchObject({ owner: 'kernel', reserved: '8.2.4:approvals' });
    }
    expect(kinds).toContain('file.written');
    expect(old.outsideText.netGuard).toBeUndefined();
    expect(old.outsideText.marks).toBeUndefined();
    expect(CLIENT_API_DESCRIPTOR.outsideText.netGuard.states).toEqual(['off', 'arming', 'on', 'failed', 'unavailable']);
  });
});

describe('8.2.4 D4: sensitivity', () => {
  it('file paths and roots are sensitive fields; net hosts stay normal; net.run is a sensitive (hash-only) kind', () => {
    expect(EVENT_KINDS['file.written'].fieldLabels).toEqual({ path: 'sensitive', root: 'sensitive' });
    expect(EVENT_KINDS['file.reviewed'].fieldLabels).toEqual({ path: 'sensitive', root: 'sensitive' });
    expect(EVENT_KINDS['file.mark.retired'].fieldLabels).toEqual({ path: 'sensitive' });
    expect(EVENT_KINDS['request.file.review'].fieldLabels).toEqual({ items: 'sensitive' });
    expect(EVENT_KINDS['net.refused'].sensitivity).toBe('normal');
    expect(EVENT_KINDS['net.refused'].fieldLabels).toBeUndefined();
    expect(EVENT_KINDS['net.window'].fieldLabels).toBeUndefined();
    expect(EVENT_KINDS['net.run'].sensitivity).toBe('sensitive');
  });
});

describe('8.2.4 D4: closed payloads', () => {
  const REPO = H('a');
  it('session.intake src kind file: a repo key, a repo-relative path, the mark hash and a closed via', () => {
    const base = { hsid: HSID, uuid: UUID, intakeId: 'intake:01HZZZZZZZZZZZZZZZZZZZZZZD', cause: 'inherited-file', tool: 'Read', at: AT, via: 'main' };
    ok('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: 'src/a.ts', markHash: H('b'), via: 'Read', fromHsid: HSID2 } });
    ok('session.intake', { ...base, src: { kind: 'file', repo: 'memory:/Users/x/.claude/memory', path: 'notes.md', markHash: H('b'), via: 'context' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: '/etc/passwd', markHash: H('b'), via: 'Read' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: '../x', markHash: H('b'), via: 'Read' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: 'a.ts', markHash: H('b'), via: 'Glob' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: 'a.ts', markHash: H('b'), via: 'Read', text: 'page' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: 'not-a-key', path: 'a.ts', markHash: H('b'), via: 'Read' } });
    bad('session.intake', { ...base, src: { kind: 'file', repo: REPO, path: 'a.ts', via: 'Read' } });
  });
  it('file.written: the C4 writer\'s keys stay valid; repo, root and tool sweep are accepted and checked', () => {
    const c4 = { hsid: HSID, path: 'src/a.ts', tool: 'Write', postHash: H('c'), tainted: true };
    ok('file.written', c4);
    ok('file.written', { ...c4, tool: 'sweep', repo: REPO, root: '/Users/x/repo' });
    bad('file.written', { ...c4, root: 'relative/root' });
    bad('file.written', { ...c4, repo: 'nope' });
    bad('file.written', { ...c4, tool: 'Bash' });
  });
  it('session.netguard: on carries profileHash and proxyPort; failed names why; off says ended', () => {
    ok('session.netguard', { hsid: HSID, state: 'arming' });
    ok('session.netguard', { hsid: HSID, state: 'on', profileHash: H('d'), proxyPort: 51234 });
    ok('session.netguard', { hsid: HSID, state: 'failed', why: 'sweep-not-empty' });
    ok('session.netguard', { hsid: HSID, state: 'off' });
    ok('session.netguard', { hsid: HSID, state: 'off', why: 'ended' });
    bad('session.netguard', { hsid: HSID, state: 'on', profileHash: H('d') });
    bad('session.netguard', { hsid: HSID, state: 'failed' });
    bad('session.netguard', { hsid: HSID, state: 'failed', why: 'ended' });
    bad('session.netguard', { hsid: HSID, state: 'arming', proxyPort: 1 });
    bad('session.netguard', { hsid: HSID, state: 'unavailable' });
    bad('session.netguard', { hsid: HSID, state: 'on', profileHash: H('d'), proxyPort: 70000 });
  });
  it('net.refused and net.window: DNS names, never a URL', () => {
    ok('net.refused', { hsid: HSID, host: 'example.com', by: 'child', why: 'not-allowed', count: 3 });
    ok('net.refused', { hsid: HSID, host: 'example.com', by: 'child', why: 'peer-unknown', count: 1 });
    bad('net.refused', { hsid: HSID, host: 'https://example.com/x', by: 'child', why: 'not-allowed', count: 1 });
    bad('net.refused', { hsid: HSID, host: 'example.com', by: 'claude', why: 'peer-unknown', count: 1 });
    bad('net.refused', { hsid: HSID, host: 'example.com', by: 'child', why: 'not-allowed', count: 0 });
    ok('net.window', { hsid: HSID, toolUseId: 'toolu_01abc', host: 'example.com', phase: 'opened' });
    bad('net.window', { hsid: HSID, toolUseId: 'toolu_01abc', host: 'example.com', phase: 'opened', url: 'https://example.com' });
  });
  it('net.run: hash-only, ran names its card with exitCode and ms', () => {
    ok('net.run', { phase: 'requested', hsid: HSID, argvHash: H('e') });
    ok('net.run', { phase: 'ran', hsid: HSID, argvHash: H('e'), cardId: CARD, exitCode: 0, ms: 1200 });
    ok('net.run', { phase: 'refused', hsid: HSID, argvHash: H('e'), cardId: CARD });
    bad('net.run', { phase: 'ran', hsid: HSID, argvHash: H('e'), exitCode: 0, ms: 1 });
    bad('net.run', { phase: 'requested', hsid: HSID, argvHash: H('e'), cardId: CARD });
    bad('net.run', { phase: 'requested', hsid: HSID, argvHash: H('e'), command: 'curl x' });
  });
  it('net.run{orphans} (Aegis 8.2.4 M6): a count on a ran or failed row only', () => {
    ok('net.run', { phase: 'ran', hsid: HSID, argvHash: H('e'), cardId: CARD, exitCode: 0, ms: 1200, orphans: 1 });
    ok('net.run', { phase: 'failed', hsid: HSID, argvHash: H('e'), cardId: CARD, exitCode: -1, ms: 1200, orphans: 0 });
    for (const n of [-1, 1.5, 1025, '1']) bad('net.run', { phase: 'ran', hsid: HSID, argvHash: H('e'), cardId: CARD, exitCode: 0, ms: 1, orphans: n });
    bad('net.run', { phase: 'refused', hsid: HSID, argvHash: H('e'), cardId: CARD, orphans: 0 });
  });
  it('file.reviewed, paradigm.reviewed and file.mark.retired are closed', () => {
    ok('file.reviewed', { repo: REPO, root: '/Users/x/repo', path: 'src/a.ts', postHash: H('c'), by: 'p:a1b2c3d4/me', cardId: CARD, shownHash: H('f') });
    bad('file.reviewed', { repo: REPO, root: '/Users/x/repo', path: 'src/a.ts', postHash: H('c'), by: 'p:a1b2c3d4/me', cardId: CARD });
    bad('file.reviewed', { repo: REPO, root: '/Users/x/repo', path: 'src/a.ts', postHash: H('c'), by: 'p:a1b2c3d4/me@0123abcd', cardId: CARD, shownHash: H('f') });
    ok('paradigm.reviewed', { repo: REPO, op: 'lore.record', id: 'L-2026-12-01-ascend-1', by: 'p:a1b2c3d4/me', cardId: CARD, shownHash: `sha256:${'d'.repeat(64)}` });
    ok('file.mark.retired', { repo: REPO, path: 'src/a.ts', postHash: H('c'), why: 'reverted' });
    bad('file.mark.retired', { repo: REPO, path: 'src/a.ts', postHash: H('c'), why: 'edited' });
  });
  it('the review requests: 1..256 closed items, none twice; file review binds shownHash', () => {
    const item = { repo: REPO, root: '/Users/x/repo', path: 'src/a.ts', postHash: H('c') };
    ok('request.file.marks', {});
    ok('request.file.marks', { repo: REPO });
    ok('request.file.review', { items: [item], shownHash: H('f') });
    bad('request.file.review', { items: [item] });
    bad('request.file.review', { items: [], shownHash: H('f') });
    bad('request.file.review', { items: [item, item], shownHash: H('f') });
    bad('request.file.review', { items: [{ ...item, diff: 'x' }], shownHash: H('f') });
    bad('request.file.review', { items: Array.from({ length: 257 }, (_, i) => ({ ...item, path: `f${i}` })), shownHash: H('f') });
    bad('request.paradigm.review', { items: [{ repo: REPO, op: 'lore.record', id: 'L-1' }] }); // M3: shownHash required
    ok('request.paradigm.review', { items: [{ repo: REPO, op: 'lore.record', id: 'L-1' }], shownHash: `sha256:${'d'.repeat(64)}` });
    bad('request.paradigm.review', { items: [{ repo: REPO, op: 'lore.record', id: 'L-1' }], shownHash: 'nope' });
    bad('request.paradigm.review', { items: [{ repo: REPO, op: 'lore.record' }], shownHash: `sha256:${'d'.repeat(64)}` });
  });
  it('status.sessions[].outside{netGuard}: closed; an arming guard may hold requests after Continue', () => {
    const ledger = { since: AT, intakes: 1, first: [], cards: 0, written: 0, steers: 0, choice: 'continue', rewind: 'available' };
    expect(validateSessionOutside({ ...ledger, netGuard: 'on' })).toEqual([]);
    expect(validateSessionOutside({ ...ledger, netGuard: 'unavailable' })).toEqual([]);
    expect(validateSessionOutside({ ...ledger, netGuard: 'arming', held: 2 })).toEqual([]);
    expect(validateSessionOutside({ ...ledger, netGuard: 'on', held: 2 }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...ledger, netGuard: 'maybe' }).length).toBeGreaterThan(0);
  });
});
