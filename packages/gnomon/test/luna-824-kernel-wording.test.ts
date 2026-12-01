/**
 * Luna 8.2.4 wording (kernel side): the taint card line (#session-taint 1b), the contained-check card (3a), the Bash
 * steer (3b), the Resume card's path cut (4) and the auto-work loosen line (§2).
 */
import { describe, expect, it } from 'vitest';
import { localHmOf, taintCardLine, taintCauseSentence, withTaintLine } from '../src/kernel/supervisor/taint.js';
import { checkCardLines, cutPaths, STEER_LINE } from '../src/kernel/supervisor/work-check-verb.js';
import { AUTO_WORK_LOOSEN_LINE, autoWorkLoosenLines } from '../src/kernel/broker/run-mode.js';
import { controlRig } from './run-mode-helpers.js';

const at = '2026-11-30T14:06:00.000Z';
const hm = localHmOf(at)!;

describe('#session-taint card line (Luna 1b)', () => {
  it('says the cause and what changed, joined with and; nothing changed ⇒ no line', () => {
    expect(taintCardLine({ cause: 'web-fetch', at }, ['always', 'read'])).toBe(`This session read a web page at ${hm}, so this read asks first and Always takes Touch ID or your password.`);
    expect(taintCardLine({ cause: 'loop-origin', at }, ['always'])).toBe('A loop started this session, so Always takes Touch ID or your password.');
    // Aegis requirement 2 (8.2.4 taint arc): every card in a tainted session carries the line, naming the latest source
    expect(taintCardLine({ cause: 'web-fetch', at }, [])).toBe(`This session read a web page at ${hm}.`);
    expect(taintCardLine({ cause: 'web-fetch', at, host: 'docs.example.com', subagentType: 'Explore', count: 3 }, ['read'])).toBe(`This session read a web page from docs.example.com at ${hm} in subagent Explore, the latest of 3, so this read asks first.`);
    expect(taintCardLine(null, ['always'])).toBeNull();
  });
  it('every cause has its sentence; an unreadable time drops the clause', () => {
    expect(taintCauseSentence({ cause: 'inherited', at })).toBe('This session continues one that read outside text');
    expect(taintCauseSentence({ cause: 'skill-template', at: 'nope' })).toBe("This session read a skill's text");
  });
  it('puts the line right under the title node', () => {
    const b = withTaintLine({ type: 'Box', children: [{ type: 'Text', text: 'T' }, { type: 'Text', text: 'x' }] }, 'L');
    expect((b.children as Array<{ text: string }>).map((c) => c.text)).toEqual(['T', 'L', 'x']);
  });
});

describe('#auto-work card and steer words (Luna 3, 4, §2)', () => {
  it('the check card: title, k-line, why-it-asks; tainted ⇒ the taint line and no why line', () => {
    expect(checkCardLines({ mode: 'ask', loop: false }, 'npm test', '.', null)).toEqual(['Allow contained check npm test', "contained: no network, can't change protected files · in .", 'asks because run mode is ask']);
    expect(checkCardLines({ mode: 'auto-work', loop: false }, 'npm test', 'pkg', ['package.json'])[2]).toBe('asks because auto-work is paused: package.json changed');
    expect(checkCardLines({ mode: 'auto-work', loop: true }, 'npm test', '.', null)[2]).toBe('asks because a loop started this session');
    const t = checkCardLines({ mode: 'auto-work', loop: false, taint: { cause: 'web-search', at } }, 'npm test', '.', null);
    expect(t).toEqual(['Allow contained check npm test', `This session read web search results at ${hm}, so this check asks first.`, "contained: no network, can't change protected files · in ."]);
  });
  it('the steer names the command and the JSON; its first line reads to the person', () => {
    const s = STEER_LINE('npm run lint', { command: 'run', script: 'lint', args: [] });
    expect(s.split('\n')[0]).toBe('Use the gnomon_check tool for this: in auto-work it runs npm run lint contained, with no card. Bash was not used.');
    expect(s.split('\n')[1]).toBe('Call gnomon_check with {"command":"run","script":"lint"} instead, and don\'t run it through Bash again.');
  });
  it('paths: up to 3, then and N more', () => {
    expect(cutPaths(['package.json'])).toBe('package.json');
    expect(cutPaths(['a', 'b'])).toBe('a and b');
    expect(cutPaths(['package.json', 'tsconfig.json', 'a', 'b', 'c'])).toBe('package.json, tsconfig.json, a and 2 more');
  });
  it('the loosen line uses protected files, never gate-class', () => {
    expect(AUTO_WORK_LOOSEN_LINE).toContain('protected files');
    expect(AUTO_WORK_LOOSEN_LINE).not.toMatch(/gate-class|gnomon_check/);
  });
});

describe('Mika M6: the loosen-to-auto-work card', () => {
  it('names the folder, keeps the scope line (the two scopes ask different consent) and the full path', () => {
    expect(autoWorkLoosenLines('/Users/me/code/billing', true, 'auto-edits')).toEqual(['Loosen to auto-work: billing', AUTO_WORK_LOOSEN_LINE, 'scope: this session only · in /Users/me/code/billing', 'Allow needs Touch ID; deny or no answer keeps auto-edits']);
    expect(autoWorkLoosenLines('/Users/me/code/billing', false, 'auto-edits')[2]).toBe('scope: every new session in this folder · in /Users/me/code/billing');
    expect(autoWorkLoosenLines(null, false, 'auto-edits').slice(0, 3)).toEqual(['Loosen this folder to auto-work', AUTO_WORK_LOOSEN_LINE, 'scope: every new session in this folder']);
  });
});

describe('Mika S6: status.runModes.sessions[] carries a live session\'s taint', () => {
  it('tainted{cause, at} only on a tainted session; a throwing source reports none', () => {
    const A = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
    const B = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
    const at = '2026-11-30T14:06:00.000Z';
    const sessions = [{ hsid: A, repoKey: 'sha256:' + 'a'.repeat(64), cwd: '/w/a' }, { hsid: B, repoKey: 'sha256:' + 'a'.repeat(64), cwd: '/w/a' }];
    const r = controlRig({ sessions, taintOf: (h) => (h === A ? { cause: 'web-fetch', at } : null) });
    const ss = r.control.status().sessions as Array<Record<string, unknown>>;
    expect(ss.find((s) => s.hsid === A)!.tainted).toEqual({ cause: 'web-fetch', at });
    expect('tainted' in ss.find((s) => s.hsid === B)!).toBe(false);
    const t = controlRig({ sessions, taintOf: () => { throw new Error('x'); } });
    expect((t.control.status().sessions as Array<Record<string, unknown>>).some((s) => 'tainted' in s)).toBe(false);
  });
});
