/**
 * The 8.2.4 taint arc contract (TD-2026-12-01-726; arky-plan §5), folded into the unreleased 8.2.4:approvals move.
 * The pin, the inverse (removing exactly this delta gives back the pre-taint 8.2.4 id, sha256:cb783a06…), a client from
 * before the arc reading the new causes, kinds and card kinds opaquely, the sensitivity rules and the closed payloads.
 */
import { describe, expect, it } from 'vitest';
import {
  CARD_KINDS,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  computeClientApiId,
  EVENT_KINDS,
  RESERVED_PAYLOAD_FIELDS,
  STATUS_RESERVED_FIELDS,
  TAINT_CAUSES,
  renderEnumValue,
  validateKindPayload,
  validateResetFrom,
  validateSessionOutside,
  CARD_DECISIONS,
  OUTSIDE_HELD_REASONS,
  OUTSIDE_REWIND_WHYS,
  VOICE_ALLOWLIST,
  voiceDecisionCheck,
  isCardDecidable,
} from '../src/index.js';
import { CLIENT_API_ID_8_2_4_PRE_TAINT, TAINT_824_NEW_CARD_KINDS, TAINT_824_NEW_DECISIONS, TAINT_824_NEW_CAUSES, TAINT_824_NEW_KINDS, withoutTaint824Delta } from './taint-824-delta.js';

const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const HSID2 = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
const UUID = '0b6f0a52-6a0e-4c43-9a43-5a1c2f0e9d11';
const H = (c: string) => `sha256:${c.repeat(64)}`;
const CARD = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
const AT = '2026-12-01T14:06:00.000Z';
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);

describe('8.2.4 taint arc: folded into the 8.2.4:approvals move', () => {
  it('pins: clientApiId is sha256:75b36d1447c19bd23c355c6d8ba9af6f47debe0a596913bfa877b33e95372959…', () => {
    expect(CLIENT_API_ID).toBe('sha256:75b36d1447c19bd23c355c6d8ba9af6f47debe0a596913bfa877b33e95372959');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
  });
  it('INVERSE: removing exactly the taint arc gives back the pre-taint 8.2.4 id (sha256:cb783a06…)', () => {
    expect(computeClientApiId(withoutTaint824Delta(copy()))).toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
  });
  it('INVERSE: leaving any one part in moves the id away from the pre-taint id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => (d.outsideText = { rewind: { modes: ['off'] } }),
      (d) => d.additiveEnums['session.tainted.cause'].push('bash-network'),
      (d) => d.additiveEnums['card.kind'].push('outside-text'),
      (d) => (d.statusFields['sessions.outside'] = { reserved: '8.2.4:approvals', section: '§3.4.5' }),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['session.open'].resetFrom = '8.2.4:approvals'),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-kind-payloads']['session.intake'] = ['hsid']),
    ];
    for (const put of parts) {
      const d = withoutTaint824Delta(copy());
      put(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
    }
  });
  it('every new kind is kernel-owned and reserved 8.2.4:approvals; checkpoint rows are sensitive, intake src and reset notes sensitive fields', () => {
    for (const k of TAINT_824_NEW_KINDS) expect(EVENT_KINDS[k]).toMatchObject({ owner: 'kernel', reserved: '8.2.4:approvals' });
    expect(EVENT_KINDS['checkpoint.written']!.sensitivity).toBe('sensitive');
    expect(EVENT_KINDS['checkpoint.reviewed']!.sensitivity).toBe('sensitive');
    expect(EVENT_KINDS['session.intake']!.fieldLabels).toEqual({ src: 'sensitive' });
    expect(EVENT_KINDS['request.session.reset']!.fieldLabels).toEqual({ notes: 'sensitive' });
    expect(RESERVED_PAYLOAD_FIELDS['session.open']!.resetFrom).toBe('8.2.4:approvals');
    expect(STATUS_RESERVED_FIELDS['sessions.outside']).toEqual({ reserved: '8.2.4:approvals', section: '§3.4.5' });
  });
  it('the causes, card kinds and descriptor key are published', () => {
    for (const c of TAINT_824_NEW_CAUSES) expect(TAINT_CAUSES).toContain(c);
    for (const k of TAINT_824_NEW_CARD_KINDS) expect(CARD_KINDS).toContain(k);
    expect(CLIENT_API_DESCRIPTOR.outsideText.rewind.modes).toEqual(['cli', 'sdk-fork', 'replay', 'off']);
    expect(CLIENT_API_DESCRIPTOR.outsideText.prompt.card).toBe('outside-text');
    expect(CLIENT_API_DESCRIPTOR.outsideText.checkpoint).toMatchObject({ tool: 'gnomon_checkpoint', card: 'session-reset', fields: { goal: 600, done: 1500, state: 1500, next: 1000, open_questions: 600 } });
  });
});

describe('8.2.4 taint arc: a client from before the arc renders the new values opaquely', () => {
  // The pre-taint client's tables: the descriptor with the arc removed (what the 8.2.4 approvals contract published).
  const old = withoutTaint824Delta(copy());
  const oldRender = (name: string, value: string) => ((old.additiveEnums[name] as string[]).includes(value) ? { known: true, value } : { known: false, opaque: value });
  it('the new causes are unknown to it and render opaquely (the session still reads tainted)', () => {
    for (const c of TAINT_824_NEW_CAUSES) {
      expect(oldRender('session.tainted.cause', c)).toEqual({ known: false, opaque: c });
      expect(renderEnumValue('session.tainted.cause', c)).toEqual({ known: true, value: c });
    }
    expect(oldRender('session.tainted.cause', 'web-fetch')).toEqual({ known: true, value: 'web-fetch' });
  });
  it('the new card kinds are unknown to it and render opaquely', () => {
    for (const k of TAINT_824_NEW_CARD_KINDS) {
      expect(oldRender('card.kind', k)).toEqual({ known: false, opaque: k });
      expect(renderEnumValue('card.kind', k)).toEqual({ known: true, value: k });
    }
  });
  it('the new kinds are not in its registry (it lists them as opaque rows) and it has no outsideText key', () => {
    const kinds: string[] = old.schemas['event.v1.schema.json']['x-gnomon-kinds'];
    for (const k of TAINT_824_NEW_KINDS) expect(kinds).not.toContain(k);
    expect(kinds).toContain('session.tainted');
    expect(old.outsideText).toBeUndefined();
    expect(old.statusFields['sessions.outside']).toBeUndefined();
  });
});

describe('8.2.4 taint arc: closed payloads (no full URL, no page text)', () => {
  const intake = { hsid: HSID, uuid: UUID, intakeId: 'intake:01HZZZZZZZZZZZZZZZZZZZZZZE', cause: 'web-fetch', tool: 'WebFetch', toolUseId: 'toolu_01AbCd', at: AT, via: 'main', src: { kind: 'web', host: 'example.com', urlHash: H('a') } };
  it('session.intake: each src kind is closed', () => {
    ok('session.intake', intake);
    ok('session.intake', { ...intake, cause: 'web-search', tool: 'WebSearch', src: { kind: 'search', queryHash: H('b'), query: 'gnomon taint rewind' } });
    ok('session.intake', { ...intake, cause: 'mcp-outside', tool: 'mcp__notion__search', src: { kind: 'mcp', server: 'notion', tool: 'search' } });
    ok('session.intake', { ...intake, cause: 'bash-network', tool: 'Bash', src: { kind: 'bash', class: 'gh-read' } });
    ok('session.intake', { ...intake, cause: 'bash-network', tool: 'Bash', src: { kind: 'bash', class: 'http-client', host: 'api.example.com' } });
    ok('session.intake', { ...intake, cause: 'plugin-skill', tool: 'Skill', src: { kind: 'skill', plugin: 'some-plugin', skill: 'summarise' } });
    const { tool: _t, toolUseId: _u, ...peer } = intake;
    ok('session.intake', { ...peer, cause: 'peer-handoff', src: { kind: 'peer', from: 'p:a1b2c3d4/arky@0123abcd' } });
    ok('session.intake', { ...intake, via: 'subagent', subagentType: 'general-purpose' });
    bad('session.intake', { ...intake, subagentType: 'general-purpose' });
    bad('session.intake', { ...intake, src: { kind: 'web', host: 'https://example.com/a?b', urlHash: H('a') } });
    bad('session.intake', { ...intake, src: { kind: 'web', host: 'example.com', urlHash: H('a'), url: 'https://example.com/a' } });
    bad('session.intake', { ...intake, src: { kind: 'web', host: 'example.com', urlHash: H('a'), text: 'page body' } });
    bad('session.intake', { ...intake, src: { kind: 'search', queryHash: H('b'), query: 'see https://example.com/x' } });
    bad('session.intake', { ...intake, src: { kind: 'search', queryHash: H('b'), query: 'x'.repeat(513) } });
    bad('session.intake', { ...intake, src: { kind: 'bash', class: 'ssh' } });
    bad('session.intake', { ...intake, src: { kind: 'browser' } });
    bad('session.intake', { ...intake, cause: 'mcp-web' });
    bad('session.intake', { ...intake, page: 'text' });
    bad('session.intake', { ...intake, tool: undefined, toolUseId: 'toolu_01AbCd' });
  });
  it('taint.choice: an up-front card choice is continue and names its card', () => {
    ok('taint.choice', { hsid: HSID, choice: 'continue', via: 'card', cardId: CARD });
    ok('taint.choice', { hsid: HSID, choice: 'rewind', via: 'prompt', cardId: CARD });
    ok('taint.choice', { hsid: HSID, choice: 'checkpoint', via: 'prompt' });
    bad('taint.choice', { hsid: HSID, choice: 'rewind', via: 'card', cardId: CARD });
    bad('taint.choice', { hsid: HSID, choice: 'continue', via: 'card' });
    bad('taint.choice', { hsid: HSID, choice: 'clear', via: 'prompt' });
  });
  it('rewind.anchor / rewind.refused', () => {
    ok('rewind.anchor', { hsid: HSID, uuid: UUID, messageUuid: UUID, chainDigest: H('c'), head: 'a'.repeat(40) });
    ok('rewind.anchor', { hsid: HSID, uuid: UUID, chainDigest: H('c') });
    bad('rewind.anchor', { hsid: HSID, uuid: UUID, chainDigest: 'abc' });
    ok('rewind.refused', { hsid: HSID, why: 'transcript-changed' });
    bad('rewind.refused', { hsid: HSID, why: 'other' });
  });
  it('session.reset: a checkpoint names its seed, a rewind does not; always a new session', () => {
    ok('session.reset', { fromHsid: HSID, toHsid: HSID2, via: 'checkpoint', seedHash: H('d') });
    ok('session.reset', { fromHsid: HSID, toHsid: HSID2, via: 'rewind', anchor: UUID });
    ok('session.reset', { fromHsid: HSID, toHsid: HSID2, via: 'rewind' });
    bad('session.reset', { fromHsid: HSID, toHsid: HSID2, via: 'checkpoint' });
    bad('session.reset', { fromHsid: HSID, toHsid: HSID2, via: 'rewind', seedHash: H('d') });
    bad('session.reset', { fromHsid: HSID, toHsid: HSID, via: 'rewind' });
  });
  it('checkpoint rows are hash-only', () => {
    ok('checkpoint.written', { hsid: HSID, hash: H('e'), bytes: 4096 });
    bad('checkpoint.written', { hsid: HSID, hash: H('e'), bytes: 4096, goal: 'text' });
    bad('checkpoint.written', { hsid: HSID, hash: H('e'), bytes: 65537 });
    ok('checkpoint.reviewed', { hsid: HSID, seedHash: H('f'), edited: true, flagged: 3 });
    bad('checkpoint.reviewed', { hsid: HSID, seedHash: H('f'), edited: true, flagged: 3, notes: 'x' });
  });
  it('file.written / paradigm.written', () => {
    ok('file.written', { hsid: HSID, path: 'src/a.ts', tool: 'Edit', postHash: H('1'), tainted: true });
    bad('file.written', { hsid: HSID, path: '/abs/a.ts', tool: 'Edit', postHash: H('1'), tainted: true });
    bad('file.written', { hsid: HSID, path: 'src/a.ts', tool: 'Bash', postHash: H('1'), tainted: true });
    ok('paradigm.written', { hsid: HSID, op: 'lore.record', id: 'L-2026-12-01-001', tainted: false });
    ok('paradigm.written', { hsid: HSID, op: 'purpose.add_component', tainted: true });
    bad('paradigm.written', { hsid: HSID, op: 'lore.record', tainted: 'yes' });
  });
  it('mcp.outside.mark / mcp.pin.changed / request.mcp.outside', () => {
    const id = 'user:me:notion';
    ok('mcp.outside.mark', { id, outside: 'no', why: 'human', launchHash: `hmac-sha256:${'a'.repeat(64)}`, textHash: H('2') });
    ok('mcp.outside.mark', { id: 'plugin:x@y:srv', outside: 'no', why: 'human', launchHash: `hmac-sha256:${'a'.repeat(64)}`, textHash: H('2'), pluginVersion: '1.2.3' });
    ok('mcp.outside.mark', { id, outside: 'unknown', why: 'human' });
    ok('mcp.outside.mark', { id, outside: 'unknown', why: 'text-changed' });
    bad('mcp.outside.mark', { id, outside: 'no', why: 'human' });
    bad('mcp.outside.mark', { id, outside: 'no', why: 'launch-changed', launchHash: `hmac-sha256:${'a'.repeat(64)}`, textHash: H('2') });
    bad('mcp.outside.mark', { id, outside: 'yes', why: 'human', textHash: H('2') });
    ok('mcp.pin.changed', { serverId: id, was: H('2'), now: H('3') });
    bad('mcp.pin.changed', { serverId: id, was: H('2'), now: H('2') });
    ok('request.mcp.outside', { id, op: 'mark' });
    bad('request.mcp.outside', { id, op: 'yes' });
    bad('request.mcp.outside', { id: 'first-party:paradigm', op: 'mark' });
  });
  it('request.session.outside / request.session.reset', () => {
    ok('request.session.outside', { hsid: HSID });
    bad('request.session.outside', { hsid: HSID, all: true });
    ok('request.session.reset', { hsid: HSID, via: 'rewind' });
    ok('request.session.reset', { hsid: HSID, via: 'checkpoint' });
    ok('request.session.reset', { hsid: HSID, via: 'checkpoint', notes: { goal: 'ship C0', next: 'C1' }, include: ['messages', 'files'], shownHash: H('4') });
    // C7: a rewind's shownHash binds the since list (ended sessions); notes stay out
    ok('request.session.reset', { hsid: HSID, via: 'rewind', shownHash: H('4') });
    bad('request.session.reset', { hsid: HSID, via: 'rewind', notes: { goal: 'x' }, shownHash: H('4') });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', notes: { goal: 'x' } });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', notes: { goal: 'x'.repeat(601) }, shownHash: H('4') });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', notes: { mood: 'x' }, shownHash: H('4') });
    bad('request.session.reset', { hsid: HSID, via: 'checkpoint', include: ['messages', 'messages'], shownHash: H('4') });
    bad('request.session.reset', { hsid: HSID, via: 'clear' });
  });
  it('session.open{resetFrom} and status.sessions[].outside', () => {
    expect(validateResetFrom({ hsid: HSID, via: 'checkpoint' })).toEqual([]);
    expect(validateResetFrom({ hsid: HSID, via: 'clear' }).length).toBeGreaterThan(0);
    const outside = { since: AT, intakes: 2, first: [{ at: AT, cause: 'web-fetch', host: 'example.com', via: 'main' }, { at: AT, cause: 'bash-network', class: 'gh-read', via: 'subagent' }], cards: 1, written: 0, steers: 0, choice: 'pending', rewind: 'available' };
    expect(validateSessionOutside(outside)).toEqual([]);
    expect(validateSessionOutside({ ...outside, choice: null })).toEqual([]);
    expect(validateSessionOutside({ ...outside, first: [{ at: AT, cause: 'a-new-cause', server: 'notion', via: 'main' }] })).toEqual([]);
    expect(validateSessionOutside({ ...outside, first: [...outside.first, ...outside.first] }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...outside, first: [{ at: AT, cause: 'web-fetch', host: 'https://example.com/x', via: 'main' }] }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...outside, url: 'https://example.com/x' }).length).toBeGreaterThan(0);
  });
});

describe('8.2.4 taint arc C5 (#outside-text-choice): the card decisions, voice, rewindWhy and the held reason', () => {
  const ledger = { since: AT, intakes: 1, first: [], cards: 0, written: 0, steers: 0, choice: 'pending', rewind: 'unavailable' };
  it('rewind and checkpoint are card decisions; the descriptor names the decisions, voice\'s Continue and the held reason', () => {
    for (const d of TAINT_824_NEW_DECISIONS) expect(CARD_DECISIONS).toContain(d);
    expect(CLIENT_API_DESCRIPTOR.outsideText.prompt.decisions).toEqual(['continue', 'rewind', 'checkpoint']);
    expect(CLIENT_API_DESCRIPTOR.outsideText.prompt.voiceDecisions).toEqual(['continue']);
    expect(CLIENT_API_DESCRIPTOR.outsideText.prompt.held).toEqual({ row: 'session.inject', field: 'why', reasons: ['held-reset'], toolUseIdField: 'toolUseId' });
    expect(OUTSIDE_HELD_REASONS).toEqual(['held-reset']);
    expect(OUTSIDE_REWIND_WHYS).toEqual(['off', 'no-anchor', 'transcript-changed']);
  });
  it('INVERSE: leaving the new decisions in moves the id away from the pre-taint id', () => {
    const d = withoutTaint824Delta(copy());
    expect(JSON.stringify(d)).not.toMatch(/"rewind"|"checkpoint"/);
    d.decisions = ['rewind'];
    expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4_PRE_TAINT);
  });
  it('continue is decidable on outside-text and loop-choice; rewind and checkpoint only on outside-text; stop never on it', () => {
    expect(isCardDecidable({ state: 'pending', kind: 'outside-text' }, 'continue')).toBe(true);
    expect(isCardDecidable({ state: 'pending', kind: 'loop-choice' }, 'continue')).toBe(true);
    for (const d of ['rewind', 'checkpoint']) {
      expect(isCardDecidable({ state: 'pending', kind: 'outside-text' }, d)).toBe(true);
      expect(isCardDecidable({ state: 'pending', kind: 'permission' }, d)).toBe(false);
      expect(isCardDecidable({ state: 'pending' }, d)).toBe(false);
    }
    expect(isCardDecidable({ state: 'pending', kind: 'outside-text' }, 'stop')).toBe(false);
  });
  it('voice may take Continue only on an outside-text card; Rewind and Checkpoint are hand-only, no deny row', () => {
    expect(VOICE_ALLOWLIST['outside-text']).toEqual({ approve: { reversible: ['continue'] }, deny: [] });
    expect(voiceDecisionCheck('reversible', 'outside-text', 'continue', [])).toMatchObject({ ok: true });
    for (const d of ['rewind', 'checkpoint', 'deny']) expect(voiceDecisionCheck('judgment', 'outside-text', d, [])).toEqual({ ok: false, reason: 'voice-hand-only' });
  });
  it('status.sessions[].outside: rewindWhy is closed and only beside an unavailable or refused rewind; held only while pending', () => {
    expect(validateSessionOutside({ ...ledger, rewindWhy: 'no-anchor', held: 2 })).toEqual([]);
    expect(validateSessionOutside({ ...ledger, rewind: 'refused', rewindWhy: 'transcript-changed' })).toEqual([]);
    expect(validateSessionOutside({ ...ledger, rewindWhy: 'nope' }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...ledger, rewind: 'available', rewindWhy: 'off' }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...ledger, choice: 'continue', held: 1 }).length).toBeGreaterThan(0);
    expect(validateSessionOutside({ ...ledger, held: -1 }).length).toBeGreaterThan(0);
  });
});
