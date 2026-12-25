/**
 * 8.2.5:auto-work (arky-825 §2, §3b; the 8.2.5 batch's one clientApiId move): why auto-work is off, and work.check's row
 * family 'unknown'. The pin, the inverse (removing exactly this delta gives back the released 8.2.4 id), an 8.2.4
 * client reading the new values, and the payload rule.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AUTO_WORK_OFF_REASONS,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  computeClientApiId,
  KIT_ID,
  RESERVATION_TAGS,
  WORK_CHECK_FAMILIES,
  WORK_CHECK_ROW_FAMILIES,
  validateKindPayload,
} from '../src/index.js';
import { CLIENT_API_ID_8_2_4, withoutAutoWork825Delta } from './auto-work-825-delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copy = (): any => JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const H = (c: string) => `sha256:${c.repeat(64)}`;

describe('8.2.5:auto-work: the one contract move', () => {
  it('pins: clientApiId is sha256:4adac1d9c2a91831396e6a329622df38f98c84cea575a07d2514138dd705bcd6…; kitId did not move; the ids file agrees', () => {
    expect(RESERVATION_TAGS).toContain('8.2.5:auto-work');
    expect(CLIENT_API_ID).toBe('sha256:4adac1d9c2a91831396e6a329622df38f98c84cea575a07d2514138dd705bcd6');
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
    expect(KIT_ID).toBe('sha256:3d3f917de8f745846f4e7216583bdb6bdef4a966aff62a152c26d730dccecf9a');
    expect(JSON.parse(fs.readFileSync(path.join(here, '..', 'schemas', 'client-api.ids.json'), 'utf8'))).toEqual({ kitId: KIT_ID, clientApiId: CLIENT_API_ID });
  });
  it('INVERSE: removing exactly the 8.2.5 delta gives back the released 8.2.4 id', () => {
    expect(CLIENT_API_ID).not.toBe(CLIENT_API_ID_8_2_4);
    expect(computeClientApiId(withoutAutoWork825Delta(copy()))).toBe(CLIENT_API_ID_8_2_4);
    // idempotent: running it twice (an older inverse runs it again) changes nothing
    expect(computeClientApiId(withoutAutoWork825Delta(withoutAutoWork825Delta(copy())))).toBe(CLIENT_API_ID_8_2_4);
  });
  it('INVERSE: leaving any one part in moves the id away from the 8.2.4 id', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts: Array<(d: any) => void> = [
      (d) => (d.autoWork.why = 'status.autoWork.why'),
      (d) => (d.autoWork.sessionOff = 'status.runModes.sessions[].autoWorkOff'),
      (d) => (d.autoWork.offReasons = ['platform']),
      (d) => (d.autoWork.rowFamilies = ['js', 'unknown']),
    ];
    for (const put of parts) {
      const d = withoutAutoWork825Delta(copy());
      put(d);
      expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID_8_2_4);
    }
  });
});

describe('8.2.5:auto-work: why auto-work is off', () => {
  it('the closed list, in order: machine reasons first, then the per-session ones', () => {
    expect(AUTO_WORK_OFF_REASONS).toEqual(['platform', 'macos-version', 'sip', 'no-sandbox-exec', 'home-root', 'level']);
  });
  it('the descriptor names where the kernel puts them', () => {
    expect(CLIENT_API_DESCRIPTOR.autoWork.why).toBe('status.autoWork.why');
    expect(CLIENT_API_DESCRIPTOR.autoWork.sessionOff).toBe('status.runModes.sessions[].autoWorkOff');
    expect(CLIENT_API_DESCRIPTOR.autoWork.offReasons).toEqual([...AUTO_WORK_OFF_REASONS]);
    expect(CLIENT_API_DESCRIPTOR.autoWork.available).toEqual({ status: 'status.autoWork.available', platforms: ['darwin'] });
  });
  it('an 8.2.4 client has none of it (a missing field reads as hidden, never offered)', () => {
    const old = withoutAutoWork825Delta(copy());
    for (const k of ['why', 'sessionOff', 'offReasons', 'rowFamilies']) expect(old.autoWork[k]).toBeUndefined();
    expect(old.autoWork.families).toEqual(['js', 'npx', 'cargo', 'go']);
  });
});

describe("8.2.5:auto-work: work.check{family} 'unknown'", () => {
  const r = { phase: 'requested', hsid: HSID, family: 'unknown', argvHash: H('a'), closureHash: H('b'), profileHash: H('c') };
  const ok = (v: unknown) => expect(validateKindPayload('work.check', v)).toEqual([]);
  const bad = (v: unknown) => expect(validateKindPayload('work.check', v).length).toBeGreaterThan(0);
  it('the row families are the input families plus unknown; the input families did not move', () => {
    expect(WORK_CHECK_FAMILIES).toEqual(['js', 'npx', 'cargo', 'go']);
    expect(WORK_CHECK_ROW_FAMILIES).toEqual(['js', 'npx', 'cargo', 'go', 'unknown']);
    expect(CLIENT_API_DESCRIPTOR.autoWork.families).toEqual([...WORK_CHECK_FAMILIES]);
    expect(CLIENT_API_DESCRIPTOR.autoWork.rowFamilies).toEqual([...WORK_CHECK_ROW_FAMILIES]);
  });
  it('requested and refused rows may say unknown', () => {
    ok(r);
    ok({ ...r, phase: 'refused', why: 'bad-input' });
    ok({ ...r, phase: 'refused', why: 'unavailable' });
  });
  it('ran and failed rows never do', () => {
    bad({ ...r, phase: 'ran', exitCode: 0, ms: 5 });
    bad({ ...r, phase: 'failed', why: 'spawn-failed', exitCode: -1, ms: 5 });
  });
  it('anything else stays closed', () => {
    bad({ ...r, family: 'Unknown' });
    bad({ ...r, family: 'make' });
    bad({ ...r, family: '' });
  });
});
