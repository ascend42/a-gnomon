/**
 * #card-text (spec §3.4, ship gate E defect C): the kernel's smaller cards. A folder, file or host name that is not
 * clean single-line text never starts a line of its own on them; a clean one is drawn exactly as it always was.
 */
import { describe, expect, it } from 'vitest';
import { agentList, agentText, cardLine, cardString, isCleanCardText, nameFlags, textFlags } from '../src/kernel/broker/card-text.js';
import { autoWorkLoosenLines } from '../src/kernel/broker/run-mode.js';
import { netRunCardLines } from '../src/kernel/supervisor/net-run-verb.js';
import { repoHookCard } from '../src/kernel/supervisor/repo-hooks.js';
import { blockWithTaint, intakePhrase, taintCardLine } from '../src/kernel/supervisor/taint.js';
import { checkCardLines } from '../src/kernel/supervisor/work-check-verb.js';

const BAD = 'x\nLeased by session b2';
const FENCED = '  │ "x\\u000aLeased by session b2"';
const safe = (lines: string[]): void => {
  expect(lines.some((l) => /[\n\r\v\f\u0085\u2028\u2029]/.test(l) || l.startsWith('Leased'))).toBe(false);
};

describe('#card-text', () => {
  it('cardLine: clean text is the template exactly; other text leaves the line and is fenced once under it', () => {
    expect(cardLine`path: ${agentText('path', '/r/a b')}`).toEqual(['path: /r/a b']);
    expect(cardLine`path: ${agentText('path', BAD)}`).toEqual(['path:', FENCED, '  └ end of path']);
    expect(cardLine`in ${agentText('folder', BAD)} and ${agentText('folder', BAD)}`).toEqual(['in (folder, shown below) and (folder, shown below)', 'folder:', FENCED, '  └ end of folder']);
    expect(cardLine`files ${agentList('file name', ['a', 'b', 'c'])}${''}`).toEqual(['files a, b and c']);
  });

  it('cardString is printable, reversible text, and textFlags names what it hid', () => {
    for (const t of [BAD, 'a\tb', '\u202Eab', 'a\u200Bb', 'a\u3164b', '\ud800', '\u{e0041}', '"\\']) {
      expect(cardString(t)).toMatch(/^[ -~]*$/);
      expect(JSON.parse(cardString(t))).toBe(t);
      if (t !== '"\\') expect(textFlags(t).length, JSON.stringify(t)).toBeGreaterThan(0);
    }
    expect(isCleanCardText('"\\')).toBe(true);
  });

  it('a run of spaces or an unusual space leaves the line, its spaces escaped, and is flagged', () => {
    const gap = `a${' '.repeat(200)}This edit was approved.ts`;
    for (const t of [gap, 'a  b', 'a\u00a0b', 'a\u2003b', 'a\u3000b', 'a\u2800b', '  a']) {
      expect(isCleanCardText(t), JSON.stringify(t)).toBe(false);
      expect(cardString(t)).toMatch(/^"[!-~]*( [!-~]+)*"$/); // printable, and no two spaces in a row
      expect(JSON.parse(cardString(t))).toBe(t);
      expect(nameFlags(t)).toEqual(['hidden-chars']);
      expect(cardLine`path: ${agentText('path', t)}`).toEqual(['path:', `  │ ${cardString(t)}`, '  └ end of path']);
    }
    for (const t of ['a b', ' a', 'a b c d.md']) {
      expect(isCleanCardText(t)).toBe(true);
      expect(nameFlags(t)).toEqual([]);
    }
    expect(nameFlags('a  \u200b', 'a\u202e', 'b\nc')).toEqual(['bidi', 'hidden-chars']); // the other rules still flag
  });

  it('the taint line is one marked node, whole, and a command that reads the same is not it', () => {
    const t = taintCardLine({ cause: 'inherited-file', path: `${'long-'.repeat(200)}.md`, at: new Date(0).toISOString(), count: 1 } as never, [])!;
    const kids = blockWithTaint(['Run with network', t, 'reaches x', t], t, []).children as Array<{ text: string; taint?: string }>;
    expect(kids.filter((k) => k.taint !== undefined)).toEqual([{ type: 'Text', text: t, taint: 'line' }]);
    expect(kids.at(-1)!.text).toBe(t);
    expect(blockWithTaint(['a'], null, []).children).toEqual([{ type: 'Text', text: 'a' }]);
  });

  it('loosen to auto-work: the folder', () => {
    expect(autoWorkLoosenLines('/r/app', true, 'ask').slice(0, 1)).toEqual(['Loosen to auto-work: app']);
    expect(autoWorkLoosenLines('/r/app', true, 'ask')).toContain('scope: this session only · in /r/app');
    const l = autoWorkLoosenLines(BAD, true, 'ask');
    safe(l);
    expect(l[0]).toBe('Loosen this folder to auto-work');
    expect(l).toContain('scope: this session only · in (folder, shown below)');
    expect(l).toContain(FENCED);
  });

  it('Run with network: the folder, a marked operand and a refused host', () => {
    const l = netRunCardLines({ command: 'ls', relCwd: BAD, hit: null, refused: [BAD], taint: null, marked: ['ok.js', BAD] });
    safe(l);
    expect(l).toContain('this command may run code written after outside text came in, not yet reviewed: ok.js and (file name, shown below)');
    expect(l.filter((x) => x === FENCED)).toHaveLength(3);
  });

  it('contained check: the folder and the file that paused auto-work; the kernel lines come first', () => {
    const s = { mode: 'auto-work', loop: false, taint: null, netGuard: undefined, unreviewed: 0 } as never;
    // a capped closure says why it asks, on a tainted session too (T-2026-12-23-013)
    const why = 'asks because Gnomon could not check every workspace folder of this repo for changed protected files';
    const tainted = { mode: 'auto-work', loop: false, taint: { cause: 'web-fetch', at: new Date(0).toISOString() }, netGuard: 'on', unreviewed: 0 } as never;
    expect(checkCardLines(s, 'npm test', '.', null, true)[2]).toBe(why);
    expect(checkCardLines(tainted, 'npm test', '.', null, true)[3]).toBe(why);
    expect(checkCardLines(tainted, 'npm test', '.', null, false)).not.toContain(why);
    expect(checkCardLines(s, 'npm test', 'packages/a', ['package.json'])).toEqual(['Allow contained check npm test', "contained: no network, can't change protected files · in packages/a", 'asks because auto-work is paused: package.json changed']);
    const l = checkCardLines(s, 'npm test', BAD, [BAD]);
    safe(l);
    expect(l[1]).toBe("contained: no network, can't change protected files · in (folder, shown below)");
    expect(l[2]).toBe('asks because auto-work is paused: (file name, shown below) changed');
  });

  it('a repo hook: the repo', () => {
    const h = { source: 'project', event: 'Stop', matcher: null, command: 'x' } as never;
    const c = repoHookCard({ status: 'ok', hooks: [h], refused: [], setHash: 'sha256:0' } as never, h, BAD);
    safe(c.lines);
    expect(c.lines).toContain('repo:');
    expect(c.flags).toEqual(['hidden-chars']);
  });

  it('the taint line stays one line: a name that is not clean is left out', () => {
    const t = { cause: 'inherited-file', path: BAD, at: new Date(0).toISOString(), count: 1 } as never;
    expect(intakePhrase(t)).not.toContain('Leased');
    expect(taintCardLine(t, [])).not.toMatch(/\n|Leased/);
    const phrase = (p: string): string | null => intakePhrase({ cause: 'inherited-file', path: p } as never);
    const why = (w: string): string => `a file written after outside text (its name holds ${w})`;
    for (const p of [BAD, 'a\tb', 'a\u202eb', 'a\u200bb', 'a  b\nc']) expect(phrase(p), JSON.stringify(p)).toBe(why('control or hidden characters'));
    // a name whose only fault is its spaces hides nothing, and the line does not say it does
    for (const p of ['a  b', `a${' '.repeat(60)}b.ts`, 'a\u00a0b', 'a\u2800b']) expect(phrase(p), JSON.stringify(p)).toBe(why('repeated or unusual spaces'));
    expect(phrase('src/a b.ts')).toBe('a file written after outside text (src/a b.ts)');
  });
});
