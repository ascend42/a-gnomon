/** Aegis 824 H7 (#net-run-verb): the Run with network card names argv operands that carry live unreviewed marks. Pure. */
import { describe, expect, it } from 'vitest';
import { netRunCardLines, netRunMarksLine, REFUSE_RUN_ON_MARKED_OPERANDS } from '../src/kernel/supervisor/net-run-verb.js';

describe('#net-run-verb marks line (Aegis 824 H7)', () => {
  it('names marked operands before the taint line; none = no line; refusing stays off pending the founder', () => {
    expect(REFUSE_RUN_ON_MARKED_OPERANDS).toBe(false);
    expect(netRunMarksLine([])).toEqual([]);
    const L = netRunCardLines({ command: 'node build.js', relCwd: '.', hit: null, refused: [], taint: null, marked: ['build.js'] });
    expect(L.at(-1)).toBe('this command may run code written after outside text came in, not yet reviewed: build.js');
    expect(netRunCardLines({ command: 'ls', relCwd: '.', hit: null, refused: [], taint: null })).not.toContainEqual(expect.stringContaining('not yet reviewed'));
    expect(netRunMarksLine(Array.from({ length: 10 }, (_, i) => `f${i}`))).toEqual([expect.stringMatching(/f7 and 2 more$/)]);
  });
});
