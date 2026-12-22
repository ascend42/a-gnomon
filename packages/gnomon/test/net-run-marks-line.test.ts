/** Aegis 824 H7 (#net-run-verb): the Run with network card names argv operands that carry live unreviewed marks. Pure. */
import { describe, expect, it } from 'vitest';
import { netRunCardLines, netRunMarksLine, REFUSE_RUN_ON_MARKED_OPERANDS } from '../src/kernel/supervisor/net-run-verb.js';

describe('#net-run-verb marks line (Aegis 824 H7)', () => {
  it('names marked operands before the taint line; none = no line; refusing stays off pending the founder', () => {
    expect(REFUSE_RUN_ON_MARKED_OPERANDS).toBe(false);
    expect(netRunMarksLine([])).toEqual([]);
    expect(netRunMarksLine([], true)).toEqual(['Gnomon could not check whether this command runs code written after outside text came in']);
    // some found, others not checked: both lines, the names first
    expect(netRunMarksLine(['evil.sh'], true)).toEqual(['this command may run code written after outside text came in, not yet reviewed: evil.sh', 'Gnomon could not check the other files this command names']);
    expect(netRunCardLines({ command: 'sh evil.sh', relCwd: '.', hit: null, refused: [], taint: null, marked: ['evil.sh'], unchecked: true }).slice(-2)).toEqual(netRunMarksLine(['evil.sh'], true));
    const L = netRunCardLines({ command: 'node build.js', relCwd: '.', hit: null, refused: [], taint: null, marked: ['build.js'] });
    expect(L.at(-1)).toBe('this command may run code written after outside text came in, not yet reviewed: build.js');
    expect(netRunCardLines({ command: 'ls', relCwd: '.', hit: null, refused: [], taint: null })).not.toContainEqual(expect.stringContaining('not yet reviewed'));
    expect(netRunMarksLine(Array.from({ length: 10 }, (_, i) => `f${i}`))).toEqual([expect.stringMatching(/f7 and 2 more$/)]);
  });
});
