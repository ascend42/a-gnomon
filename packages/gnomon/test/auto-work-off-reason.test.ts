/**
 * 8.2.5:auto-work kernel side (arky-825 §2, §3b): why auto-work is off, and the row family before classification.
 *   - workCheckAvailability(): the first machine reason (platform, then the darwin floor: macOS version, then SIP, then
 *     sandbox-exec missing); every value is in AUTO_WORK_OFF_REASONS;
 *   - WorkCheckVerb.status() carries `why` only when not available; a throwing probe reads as unavailable;
 *   - RunModeControl status.runModes.sessions[].autoWorkOff: machine reason first, then home-root (the folder is the
 *     home, above it or the root), then level (the ceiling stops below auto-work), else null. A sibling of the home
 *     (the /Users/Shared shape) is offered;
 *   - guessFamily: the input's own valid family, else 'unknown' (no guess from the script).
 * Pure: the platform and the probes are data, the folders are under os.tmpdir(), so it runs on every OS.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTO_WORK_OFF_REASONS, validateKindPayload } from '@a-company/gnomon-contracts';
import { workCheckAvailability } from '../src/kernel/sandbox/work-check.js';
import { guessFamily, WORK_CHECK_TOOL, WorkCheckVerb } from '../src/kernel/supervisor/work-check-verb.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import { controlRig } from './run-mode-helpers.js';

let work = '';
let home = '';
let shared = '';
let proj = '';
let sandboxExec = '';
beforeAll(() => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-awoff-')));
  home = path.join(work, 'Users', 'me');
  shared = path.join(work, 'Users', 'Shared');
  proj = path.join(home, 'proj');
  for (const d of [proj, shared]) fs.mkdirSync(d, { recursive: true });
  sandboxExec = path.join(work, 'sandbox-exec');
  fs.writeFileSync(sandboxExec, '');
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

describe('workCheckAvailability: the first machine reason', () => {
  const ok = () => 15;
  const sipOn = () => true;
  it('names platform, macos-version, sip and no-sandbox-exec in that order', () => {
    expect(workCheckAvailability('linux', ok, sipOn, sandboxExec)).toEqual({ available: false, why: 'platform' });
    expect(workCheckAvailability('win32', () => 10, () => false, path.join(work, 'none'))).toEqual({ available: false, why: 'platform' });
    expect(workCheckAvailability('darwin', () => 14, () => false, path.join(work, 'none'))).toEqual({ available: false, why: 'macos-version' });
    expect(workCheckAvailability('darwin', () => null, sipOn, sandboxExec)).toEqual({ available: false, why: 'macos-version' });
    expect(workCheckAvailability('darwin', ok, () => false, path.join(work, 'none'))).toEqual({ available: false, why: 'sip' });
    expect(workCheckAvailability('darwin', ok, () => null, sandboxExec)).toEqual({ available: false, why: 'sip' });
    expect(workCheckAvailability('darwin', ok, sipOn, path.join(work, 'none'))).toEqual({ available: false, why: 'no-sandbox-exec' });
    expect(workCheckAvailability('darwin', ok, sipOn, sandboxExec)).toEqual({ available: true });
  });
  it('fails closed on a throwing probe, and every reason is in the closed list', () => {
    expect(workCheckAvailability('darwin', () => { throw new Error('sw_vers'); }, sipOn, sandboxExec)).toEqual({ available: false, why: 'macos-version' });
    for (const r of [workCheckAvailability('linux'), workCheckAvailability('darwin', () => 1)]) if (!r.available) expect(AUTO_WORK_OFF_REASONS).toContain(r.why);
  });
});

describe('WorkCheckVerb.status(): why only when off', () => {
  const verb = (available: () => unknown) => new WorkCheckVerb({ log: async () => undefined, home: work, userHome: () => home, available: available as never });
  it('carries the machine reason, and none when available', () => {
    expect(verb(() => ({ available: false, why: 'sip' })).status()).toMatchObject({ available: false, why: 'sip', families: [], npx: [] });
    const on = verb(() => ({ available: true })).status();
    expect(on.available).toBe(true);
    expect('why' in on).toBe(false);
    expect(verb(() => true).status().available).toBe(true);
    expect(verb(() => false).status()).toMatchObject({ available: false, why: 'platform' });
    expect(verb(() => { throw new Error('probe'); }).status()).toMatchObject({ available: false, why: 'platform' });
  });
});

describe('status.runModes.sessions[].autoWorkOff', () => {
  const H = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
  const sess = (cwd: string) => [{ hsid: H, repoKey: repoKeyOf([cwd]), cwd }];
  const off = (o: Parameters<typeof controlRig>[0]): unknown => ((o && controlRig(o).control.status().sessions) as Array<Record<string, unknown>>)[0]!.autoWorkOff;
  it('machine reason first, then home-root, then level, else null', () => {
    expect(off({ sessions: sess(home), userHome: home, level: () => 'L1', autoWorkWhy: () => 'no-sandbox-exec' })).toBe('no-sandbox-exec');
    expect(off({ sessions: sess(home), userHome: home, level: () => 'L0', autoWorkWhy: () => null })).toBe('home-root');
    expect(off({ sessions: sess(path.dirname(home)), userHome: home, level: () => 'L0', autoWorkWhy: () => null })).toBe('home-root');
    expect(off({ sessions: sess(path.parse(work).root), userHome: home, level: () => 'L0', autoWorkWhy: () => null })).toBe('home-root');
    expect(off({ sessions: sess(proj), userHome: home, level: () => 'L1', autoWorkWhy: () => null })).toBe('level');
    expect(off({ sessions: sess(proj), userHome: home, autoWorkWhy: () => null })).toBe('level');
    expect(off({ sessions: sess(proj), userHome: home, level: () => 'L0', autoWorkWhy: () => null })).toBeNull();
  });
  it('a sibling of the home (the /Users/Shared shape) is offered', () => {
    expect(off({ sessions: sess(shared), userHome: home, level: () => 'L0', autoWorkWhy: () => null })).toBeNull();
  });
  it('without autoWorkWhy it follows autoWorkAvailable (false or absent reads platform); a throw reads platform', () => {
    expect(off({ sessions: sess(proj), userHome: home, level: () => 'L0', autoWorkAvailable: () => true })).toBeNull();
    expect(off({ sessions: sess(proj), userHome: home, level: () => 'L0' })).toBe('platform');
    expect(off({ sessions: sess(proj), userHome: home, level: () => 'L0', autoWorkWhy: () => { throw new Error('x'); } })).toBe('platform');
  });
  it('caches the folder answer by cwd (one realpath per folder)', () => {
    const r = controlRig({ sessions: sess(proj), userHome: home, level: () => 'L0', autoWorkWhy: () => null });
    expect(r.control.autoWorkOff(proj, 'auto-work')).toBeNull();
    const spy = fs.realpathSync.native;
    let calls = 0;
    (fs.realpathSync as unknown as { native: (p: string) => string }).native = (p: string) => {
      calls++;
      return spy(p);
    };
    try {
      expect(r.control.autoWorkOff(proj, 'auto-work')).toBeNull();
      expect(r.control.autoWorkOff(proj, 'auto-edits')).toBe('level');
    } finally {
      (fs.realpathSync as unknown as { native: typeof spy }).native = spy;
    }
    expect(calls).toBe(0);
  });
});

describe("guessFamily: the input's family, else 'unknown'", () => {
  it('never guesses from the script', () => {
    expect(guessFamily({ command: 'run', script: 'tsc' })).toBe('unknown');
    expect(guessFamily({ command: 'test' })).toBe('unknown');
    expect(guessFamily({ command: 'test', family: 'cargo' })).toBe('cargo');
    expect(guessFamily({ command: 'test', family: 'npx' })).toBe('npx');
    expect(guessFamily({ command: 'test', family: 'ruby' })).toBe('unknown');
    expect(guessFamily(null)).toBe('unknown');
    expect(guessFamily([{ family: 'js' }])).toBe('unknown');
    expect(guessFamily('npm test')).toBe('unknown');
  });
  it("a refused bad-input call writes valid rows with family 'unknown'", async () => {
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const v = new WorkCheckVerb({
      log: async (kind, payload) => {
        const bad = validateKindPayload(kind, payload);
        if (bad.length) throw new Error(`${kind}: ${bad.join('; ')}`);
        rows.push({ kind, payload });
      },
      home: work,
      userHome: () => home,
      available: () => true,
    });
    const s = { hsid: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA', principalId: 'p:abcdefgh/sess', cwd: proj, repoKey: repoKeyOf([proj]), mode: 'auto-work', planApproved: false, loop: false, tainted: false, worktreesGuarded: true } as never;
    const res = await v.call(WORK_CHECK_TOOL, { command: 'run', script: 'tsc', bogus: 1 }, s);
    expect(res.ok).toBe(false);
    expect(rows.map((r) => [r.payload.phase, r.payload.family, r.payload.why])).toEqual([['requested', 'unknown', undefined], ['refused', 'unknown', 'bad-input']]);
  });
});
