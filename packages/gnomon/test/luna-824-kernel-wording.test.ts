/**
 * Luna 8.2.4 wording (kernel side): the taint card line (#session-taint 1b), the contained-check card (3a), the Bash
 * steer (3b), the Resume card's path cut (4) and the auto-work loosen line (§2).
 */
import { describe, expect, it } from 'vitest';
import { intakePhrase, localHmOf, taintCardLine, taintCauseSentence, taintConsequence, upfrontIntakeLine, withTaintLine } from '../src/kernel/supervisor/taint.js';
import { HELD_RESET_LINE, OUTSIDE_TEXT_VOICE_REFUSED, REWIND_WHY_WORDS, outsideTextAnnounce, outsideTextBody, outsideTextVoiceContinued } from '../src/kernel/supervisor/outside-choice.js';
import { checkCardLines, cutPaths, STEER_LINE } from '../src/kernel/supervisor/work-check-verb.js';
import { AUTO_WORK_LOOSEN_LINE, autoWorkLoosenLines } from '../src/kernel/broker/run-mode.js';
import { controlRig } from './run-mode-helpers.js';
import { checkStatusNumbers } from '../src/kernel/socket/status-numbers.js';

const at = '2026-11-30T14:06:00.000Z';
const hm = localHmOf(at)!;

describe('#session-taint card line (Luna 824 taint wording §0, §4c)', () => {
  const at2 = '2026-11-30T14:21:00.000Z';
  const hm2 = localHmOf(at2)!;
  it('one intake: the cause sentence; a changed card says what changed in 8.2.4\'s words and order', () => {
    expect(taintCardLine({ cause: 'web-fetch', at }, ['always', 'read'])).toBe(`This session read a web page at ${hm}, so this read asks first and Always takes Touch ID or your password.`);
    expect(taintCardLine({ cause: 'loop-origin', at }, ['always'])).toBe('A loop started this session, so Always takes Touch ID or your password.');
    // Aegis requirement 2: every card in a tainted session carries the line, naming the latest source
    expect(taintCardLine({ cause: 'web-fetch', at, host: 'docs.stripe.com', count: 1 }, [])).toBe(`This session read a web page from docs.stripe.com at ${hm}.`);
    expect(taintCardLine({ cause: 'web-fetch', at, host: 'docs.stripe.com', subagentType: 'Explore', count: 1 }, [])).toBe(`This session's Explore subagent read a web page from docs.stripe.com at ${hm}.`);
    expect(taintCardLine(null, ['always'])).toBeNull();
  });
  it('N intakes: the count since the first, most recently the latest source through its subagent (A6: no "latest of N")', () => {
    expect(taintCardLine({ cause: 'web-fetch', at: at2, firstAt: at, host: 'docs.example.com', subagentType: 'Explore', count: 3 }, ['read', 'always'])).toBe(`This session has read outside text 3 times since ${hm}, most recently a web page from docs.example.com at ${hm2} through its Explore subagent, so this read asks first and Always takes Touch ID or your password.`);
    expect(taintCardLine({ cause: 'web-fetch', at: at2, firstAt: at, count: 2 }, [])).not.toContain('latest of');
  });
  it('the steering edit names its file and goes last (Aegis 3g; Luna directions)', () => {
    expect(taintCardLine({ cause: 'web-search', at }, ['edit', 'always'], { editFile: 'CLAUDE.md' })).toBe(`This session read web search results at ${hm}, so Always takes Touch ID or your password and this edit asks first: CLAUDE.md is read by later sessions in this repo.`);
  });
  it('§0: one phrase per source; an unknown.invalid host is no host; kept sentences for peer, loop and inherited', () => {
    const P = (t: Parameters<typeof intakePhrase>[0]) => intakePhrase(t);
    expect(P({ cause: 'web-fetch', at, host: 'unknown.invalid' })).toBe('a web page');
    expect(P({ cause: 'web-search', at })).toBe('web search results');
    expect(P({ cause: 'bash-network', at, netClass: 'gh-read', host: 'github.com' })).toBe('text from GitHub through gh');
    expect(P({ cause: 'bash-network', at, netClass: 'http-client', host: 'api.example.com' })).toBe('a download from api.example.com');
    expect(P({ cause: 'bash-network', at, netClass: 'http-client' })).toBe('a download');
    expect(P({ cause: 'bash-network', at, netClass: 'git-remote', host: 'gitlab.com' })).toBe('a repo fetched from gitlab.com');
    expect(P({ cause: 'bash-network', at, netClass: 'pkg-registry', host: 'registry.npmjs.org' })).toBe('package details from registry.npmjs.org');
    expect(P({ cause: 'mcp-outside', at, server: 'browser' })).toBe('output from the browser MCP server');
    expect(P({ cause: 'mcp-outside', at })).toBe('output from an MCP server');
    expect(P({ cause: 'plugin-skill', at, plugin: 'acme', skill: 'scrape' })).toBe('the scrape skill from the acme plugin');
    expect(taintCauseSentence({ cause: 'inherited', at })).toBe('This session continues one that read outside text');
    expect(taintCauseSentence({ cause: 'loop-origin', at })).toBe('A loop started this session');
    expect(taintCauseSentence({ cause: 'peer-handoff', at, from: 'arky' })).toBe('This session took a message from arky');
    expect(taintCauseSentence({ cause: 'skill-template', at: 'nope' })).toBe("This session read a skill's text");
  });
  it('§1: the up-front line lists only the passes on now; MCP says why its output counts', () => {
    expect(upfrontIntakeLine({ cause: 'web-fetch', at, host: 'docs.stripe.com' }, 'ask')).toBe('Allowing this brings a web page from docs.stripe.com into this session. After that, for the rest of the session, Always takes Touch ID or your password, and reads outside this folder ask first.');
    expect(upfrontIntakeLine({ cause: 'mcp-outside', at, server: 'browser' }, 'auto-work')).toBe("Allowing this brings output from the browser MCP server into this session. browser isn't marked as only reading your machine, so its output counts as outside text. After that, for the rest of the session, Always takes Touch ID or your password, and contained checks and reads outside this folder ask first.");
    // 8.2.5 Luna S6: the shared contracts function, by run mode (S6a / S6b / S6c)
    expect(taintConsequence('manual')).toBe('Always takes Touch ID or your password');
    expect(taintConsequence('auto-edits')).toBe('Always takes Touch ID or your password, and reads outside this folder ask first');
    expect(taintConsequence('auto-work')).toBe('Always takes Touch ID or your password, and contained checks and reads outside this folder ask first');
  });
  it('§2, §9, §10: the outside-text card body, voice lines and the held-reset line', () => {
    expect(outsideTextBody('Always takes Touch ID or your password')).toEqual(['If you continue, this session keeps going under stricter rules for the rest of its life: Always takes Touch ID or your password.', "Claude's tool requests wait here until you choose."]);
    expect(outsideTextAnnounce('billing', 'gnomon', 2)).toBe('billing read outside text. Say “gnomon approve card 2” to continue. To rewind or restart, use the screen.');
    expect(outsideTextVoiceContinued('billing')).toBe('Continued billing. The stricter rules stay for this session.');
    expect(OUTSIDE_TEXT_VOICE_REFUSED).toBe('Rewind and restart need your hand on the screen.');
    expect(HELD_RESET_LINE).toBe("Not run: the human chose to restart this session without the outside text. Don't retry; Gnomon stops this session once the new one starts.");
    expect(REWIND_WHY_WORDS.off).toBe("this Claude Code can't start a conversation partway");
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
  it('G-MIR-02 the unasked-tool tripwire: unasked{ran, refused} only on a session that has any; a throwing source reports none; the numbers are declared (G-HON-03)', () => {
    const A = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
    const B = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
    const sessions = [{ hsid: A, repoKey: 'sha256:' + 'a'.repeat(64), cwd: '/w/a' }, { hsid: B, repoKey: 'sha256:' + 'a'.repeat(64), cwd: '/w/a' }];
    const r = controlRig({ sessions, unaskedOf: (h) => (h === A ? { ran: 1, refused: 12 } : null) });
    const ss = r.control.status().sessions as Array<Record<string, unknown>>;
    expect(ss.find((s) => s.hsid === A)!.unasked).toEqual({ ran: 1, refused: 12 });
    expect('unasked' in ss.find((s) => s.hsid === B)!).toBe(false);
    expect(checkStatusNumbers({ runModes: { sessions: [{ unasked: { ran: 1, refused: 12 } }] } })).toEqual([]);
    const t = controlRig({ sessions, unaskedOf: () => { throw new Error('x'); } });
    expect((t.control.status().sessions as Array<Record<string, unknown>>).some((s) => 'unasked' in s)).toBe(false);
  });
});
