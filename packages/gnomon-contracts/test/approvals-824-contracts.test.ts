/**
 * 8.2.4:approvals (TD-2026-11-30-560; T-2026-11-29-009 auto-work, T-2026-11-29-011 taint, T-2026-11-30-001 wrapper
 * identity): the 8.2.4 batch's second clientApiId move. The pin, the inverse (removing exactly this delta gives back
 * the 8.2:rule-rekey id), an 8.2.3 client reading the new values opaquely, the F2 standing tuple, and the payloads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  computeClientApiId,
  EVENT_KINDS,
  failSafeRunMode,
  KIT_ID,
  RESERVATION_TAGS,
  RUN_MODES,
  STANDING_REPO_TUPLES,
  STANDING_TUPLES,
  TAINT_CAUSES,
  renderEnumValue,
  validateKindPayload,
} from '../src/index.js';
import { CLIENT_API_ID_8_2_REKEY, withoutApprovals824Delta } from './approvals-824-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const H = (c: string) => `sha256:${c.repeat(64)}`;
const CARD = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
const CONN = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZD';
const ok = (kind: string, v: unknown) => expect(validateKindPayload(kind, v)).toEqual([]);
const bad = (kind: string, v: unknown) => expect(validateKindPayload(kind, v).length).toBeGreaterThan(0);

describe('8.2.4:approvals: the one contract move', () => {
  it('pins: clientApiId is sha256:4adac1d9c2a91831396e6a329622df38f98c84cea575a07d2514138dd705bcd6…; kitId did not move; the ids file agrees', () => {
    expect(RESERVATION_TAGS).toContain('8.2.4:approvals');
    expect(CLIENT_API_ID).toBe('sha256:4adac1d9c2a91831396e6a329622df38f98c84cea575a07d2514138dd705bcd6');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('INVERSE: removing exactly the approvals delta gives back the 8.2:rule-rekey id', () => {
    expect(computeClientApiId(withoutApprovals824Delta(copy()))).toBe(CLIENT_API_ID_8_2_REKEY);
  });
  it('INVERSE: leaving any one part in moves the id away from the 8.2:rule-rekey id', () => {
    const parts: Array<(d: any) => void> = [
      (d) => (d.autoWork = { families: ['js'] }),
      (d) => d.additiveEnums['run.mode'].push('auto-work'),
      (d) => d.standingGrant.tuples.push('mode.loosen:auto-work'),
      (d) => d.clickApprovals.armedVia.push('app-identity'),
      (d) => (d.additiveEnums['session.tainted.cause'] = ['web-fetch']),
      (d) => (d.schemas['event.v1.schema.json']['x-gnomon-reserved-payload-fields']['approval.request'].to = '8.2.4:approvals'),
    ];
    for (const put of parts) {
      const d = withoutApprovals824Delta(copy());
      put(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_REKEY);
    }
  });
  it('the new kinds are kernel-owned and reserved 8.2.4:approvals; work.check is sensitive, suspended paths a sensitive field', () => {
    for (const k of ['auto-work.suspended', 'auto-work.resumed', 'work.check', 'wrapper.identity']) {
      expect(EVENT_KINDS[k]).toMatchObject({ owner: 'kernel', reserved: '8.2.4:approvals' });
    }
    expect(EVENT_KINDS['session.tainted']).toMatchObject({ owner: 'kernel' });
    expect(EVENT_KINDS['work.check']!.sensitivity).toBe('sensitive');
    expect(EVENT_KINDS['auto-work.suspended']!.fieldLabels).toEqual({ paths: 'sensitive' });
  });
});

describe('8.2.4:approvals: an 8.2.3 client reads the new values opaquely', () => {
  // The 8.2.3 client's tables: the descriptor with this move removed (what an 8.2.3 package published).
  const old = withoutApprovals824Delta(copy());
  it('run mode auto-work is unknown to it and reads as manual (fail-safe), never looser', () => {
    expect(old.additiveEnums['run.mode']).not.toContain('auto-work');
    expect(old.failSafe['run.mode']).toBe('manual');
    expect(RUN_MODES).toEqual(['manual', 'ask', 'auto-edits', 'auto-work']);
    expect(renderEnumValue('run.mode', 'auto-work')).toEqual({ known: true, value: 'auto-work' });
    expect(failSafeRunMode('auto-work-2')).toBe('manual');
  });
  it('the taint causes are an additive enum: new to an 8.2.3 client, rendered opaquely by a future one', () => {
    expect(old.additiveEnums['session.tainted.cause']).toBeUndefined();
    expect(TAINT_CAUSES).toEqual(['web-fetch', 'web-search', 'peer-handoff', 'loop-origin', 'inherited', 'local-tool-result', 'skill-template', 'bash-network', 'mcp-outside', 'plugin-skill', 'inherited-file']);
    expect(renderEnumValue('session.tainted.cause', 'web-fetch')).toEqual({ known: true, value: 'web-fetch' });
    expect(renderEnumValue('session.tainted.cause', 'mcp-web')).toEqual({ known: false, opaque: 'mcp-web' });
  });
  it('the new kinds are not in its registry (it lists them as opaque rows)', () => {
    const kinds: string[] = old.schemas['event.v1.schema.json']['x-gnomon-kinds'];
    for (const k of ['auto-work.suspended', 'auto-work.resumed', 'work.check', 'wrapper.identity']) expect(kinds).not.toContain(k);
    expect(kinds).toContain('session.tainted');
  });
});

describe('8.2.4:approvals F2: entering auto-work takes fresh presence', () => {
  it('mode.loosen:auto-work is a standing tuple, repo-scoped, and the descriptor publishes it', () => {
    expect(STANDING_TUPLES).toContain('mode.loosen:auto-work');
    expect(STANDING_REPO_TUPLES).toContain('mode.loosen:auto-work');
    expect(CLIENT_API_DESCRIPTOR.standingGrant.tuples).toContain('mode.loosen:auto-work');
    expect(CLIENT_API_DESCRIPTOR.standingGrant.repoTuples).toContain('mode.loosen:auto-work');
  });
  it('the descriptor carries autoWork and armedVia', () => {
    expect(CLIENT_API_DESCRIPTOR.autoWork.families).toEqual(['js', 'npx', 'cargo', 'go']);
    // 8.2.5:auto-work: the row's family adds 'unknown' (requested|refused only); the input families do not move
    expect(CLIENT_API_DESCRIPTOR.autoWork.rowFamilies).toEqual(['js', 'npx', 'cargo', 'go', 'unknown']);
    expect(CLIENT_API_DESCRIPTOR.autoWork.modeRefs).toEqual(['mode:auto-work:check']);
    expect(CLIENT_API_DESCRIPTOR.clickApprovals.armedVia).toEqual(['arm', 'off-card', 'app-identity']);
  });
});

describe('8.2.4:approvals: closed payloads', () => {
  it('session.tainted', () => {
    const base = { hsid: HSID, uuid: '0b6f0a52-6a0e-4c43-9a43-5a1c2f0e9d11', cause: 'web-fetch' };
    ok('session.tainted', base);
    ok('session.tainted', { ...base, tool: 'WebFetch', toolUseId: 'toolu_01AbCdEf' });
    bad('session.tainted', { ...base, toolUseId: 'toolu_01AbCdEf' });
    bad('session.tainted', { ...base, cause: 'web-browse' });
    bad('session.tainted', { ...base, page: 'text' });
    bad('session.tainted', { hsid: HSID, cause: 'web-fetch' });
  });
  it('auto-work.suspended / resumed', () => {
    const s = { hsid: HSID, why: 'gate-class-changed', paths: ['package.json', 'packages/a/package.json'], closureHash: H('a') };
    ok('auto-work.suspended', s);
    ok('auto-work.suspended', { ...s, why: 'gate-class-edit', paths: [] });
    bad('auto-work.suspended', { ...s, paths: ['/abs/package.json'] });
    bad('auto-work.suspended', { ...s, paths: ['../package.json'] });
    bad('auto-work.suspended', { ...s, paths: ['a\\b'] });
    bad('auto-work.suspended', { ...s, paths: Array.from({ length: 33 }, (_, i) => `p${i}`) });
    bad('auto-work.suspended', { ...s, why: 'other' });
    ok('auto-work.resumed', { hsid: HSID, cardId: CARD });
    bad('auto-work.resumed', { hsid: HSID });
  });
  it('work.check is hash-only with the git.verb phase rules', () => {
    const r = { phase: 'requested', hsid: HSID, family: 'js', argvHash: H('a'), closureHash: H('b'), profileHash: H('c') };
    ok('work.check', r);
    ok('work.check', { ...r, phase: 'ran', exitCode: 1, ms: 1200 });
    ok('work.check', { ...r, phase: 'refused', why: 'bad-input' });
    ok('work.check', { ...r, phase: 'failed', why: 'timeout', exitCode: -1, ms: 900000 });
    bad('work.check', { ...r, phase: 'ran' });
    bad('work.check', { ...r, phase: 'refused' });
    bad('work.check', { ...r, why: 'busy' });
    bad('work.check', { ...r, family: 'make' });
    // 8.2.5:auto-work: 'unknown' only on a check that never ran
    ok('work.check', { ...r, family: 'unknown' });
    ok('work.check', { ...r, family: 'unknown', phase: 'refused', why: 'bad-input' });
    bad('work.check', { ...r, family: 'unknown', phase: 'ran', exitCode: 0, ms: 10 });
    bad('work.check', { ...r, family: 'unknown', phase: 'failed', why: 'timeout', exitCode: -1, ms: 10 });
    bad('work.check', { ...r, argv: ['npm', 'test'] });
    bad('work.check', { ...r, phase: 'refused', why: 'bad-input', exitCode: 0 });
  });
  it('wrapper.identity: ok carries the identity, not ok carries why', () => {
    const id = { identifier: 'gnomon.wrapper', teamId: 'SW4BMQ8PNL', cdhash: 'a'.repeat(40), pid: 4242 };
    ok('wrapper.identity', { ok: true, ...id });
    ok('wrapper.identity', { ok: false, why: 'helper-old' });
    bad('wrapper.identity', { ok: true });
    bad('wrapper.identity', { ok: false, why: 'helper-old', pid: 4242 });
    bad('wrapper.identity', { ok: true, ...id, why: 'ad-hoc' });
    bad('wrapper.identity', { ok: true, ...id, teamId: 'short' });
  });
  it('approval.click.armed: app-identity carries wrapperCdhash, and only it does', () => {
    const a = { connId: CONN, modeRowHash: H('d') };
    ok('approval.click.armed', { ...a, via: 'arm' });
    ok('approval.click.armed', { ...a, via: 'app-identity', wrapperCdhash: 'b'.repeat(40) });
    bad('approval.click.armed', { ...a, via: 'app-identity' });
    bad('approval.click.armed', { ...a, via: 'arm', wrapperCdhash: 'b'.repeat(40) });
  });
});
