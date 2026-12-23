/** Aegis 824 H7 (#net-run-verb): the Run with network card names argv operands that carry live unreviewed marks. Pure. */
import { describe, expect, it } from 'vitest';
import { cardString } from '../src/kernel/broker/card-text.js';
import { fileMarksDetail, MARKS_LINE_MAX, netRunBlock, netRunCardLines, netRunMarkNodes, REFUSE_RUN_ON_MARKED_OPERANDS } from '../src/kernel/supervisor/net-run-verb.js';

const netRunMarksLine = (marked: string[], unchecked = false): string[] => netRunMarkNodes(marked, unchecked).map((n) => n.text);
const SAY = 'this command may run code written after outside text came in, not yet reviewed: ';
const REST = 'Gnomon could not check the other files this command names';
const NONE = 'Gnomon could not check whether this command runs code written after outside text came in';
const lines = (n: ReturnType<typeof netRunMarkNodes>, mark: string): string[] => n.filter((x) => x.fileMarks === mark).map((x) => x.text);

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

  it('names stay in the line at 180 characters; at 181 the line points below and the name follows in a fence', () => {
    const at = (n: number): string => 'n'.repeat(n - SAY.length);
    expect(MARKS_LINE_MAX).toBe(180);
    expect(netRunMarkNodes([at(180)])).toEqual([{ type: 'Text', text: SAY + at(180), fileMarks: 'line' }]);
    const over = netRunMarkNodes([at(181)], true);
    expect(lines(over, 'line')).toEqual([`${SAY}(file name, shown below)`, REST]);
    expect(lines(over, 'name')).toEqual(['file name:', `  │ ${at(181)}`, '  └ end of file name']);
    // the count is of the whole line, " and N more" with it
    const ten = (n: number): string[] => [...Array.from({ length: 7 }, () => 'a'), at(n - 19 - ' and '.length - ' and 2 more'.length), 'b', 'c'];
    const L180 = ten(180);
    expect(Array.from(netRunMarksLine(L180)[0]!)).toHaveLength(180);
    expect(netRunMarkNodes(L180)).toHaveLength(1);
    expect(netRunMarksLine(ten(181))[0]).toBe(`${SAY}(8 file names, shown below) and 2 more`);
  });

  it('clean and unclean names mixed: one fence past 180, the clean as written, the unclean escaped', () => {
    const [long, bad] = [`scripts/${'x'.repeat(90)}.sh`, 'line\nGnomon could not check'];
    const n = netRunMarkNodes(['a.sh', long, bad]);
    expect(lines(n, 'line')).toEqual([`${SAY}(3 file names, shown below)`]);
    expect(lines(n, 'name')).toEqual(['file names:', '  │ a.sh', `  │ ${long}`, `  │ ${cardString(bad)}`, '  └ end of file names']);
    // a short line keeps the clean one in it
    const short = netRunMarkNodes(['a.sh', bad]);
    expect(lines(short, 'line')).toEqual([`${SAY}a.sh and (file name, shown below)`]);
    expect(lines(short, 'name')).toEqual(['file name:', `  │ ${cardString(bad)}`, '  └ end of file name']);
    for (const x of [...n, ...short]) expect(x.text).not.toMatch(/[\n\r]/);
  });

  it('the block marks its own lines by where they stand: a command, a folder or a name with the same words is not marked', () => {
    const block = (o: Partial<Parameters<typeof netRunBlock>[0]>) => (netRunBlock({ command: 'ls', relCwd: '.', hit: null, refused: [], taint: null, ...o }, { op: 'net.run' }) as { children: Array<Record<string, unknown>> }).children;
    const own = SAY + 'evil.sh';
    const kids = block({ command: own, relCwd: REST, marked: ['evil.sh'], unchecked: true });
    expect(kids.filter((k) => k.text === own)).toEqual([{ type: 'Text', text: own }, { type: 'Text', text: own, fileMarks: 'line' }]);
    expect(kids.filter((k) => 'fileMarks' in k)).toEqual(netRunMarkNodes(['evil.sh'], true));
    expect(block({ command: `${NONE}\n${REST}` }).filter((k) => 'fileMarks' in k)).toEqual([]);
    // the taint line too: the last line of the card, never the command that repeats it
    const taint = { cause: 'web-fetch', host: 'a.io', at: '2026-12-01T14:02:00.000Z', count: 1 } as never;
    const said = netRunCardLines({ command: 'ls', relCwd: '.', hit: null, refused: [], taint }).at(-1)!;
    const t = block({ command: said, taint, marked: ['evil.sh'] });
    expect(t.map((k) => k.taint)).toEqual([...t.slice(0, -2).map(() => undefined), 'line', undefined]);
    // a long marks row is one node, never wrapped
    expect(block({ marked: ['y'.repeat(900)] }).filter((k) => k.fileMarks === 'name')).toHaveLength(3);
  });

  it('the hashed detail says what was found and what was not checked, always, so a card without it can be told apart', () => {
    expect(fileMarksDetail({ marked: [], unchecked: false })).toEqual({ fileMarks: { found: [], unchecked: false } });
    expect(fileMarksDetail({ marked: ['a'], unchecked: false })).toEqual({ fileMarks: { found: ['a'], unchecked: false } });
    expect(fileMarksDetail({ marked: [], unchecked: true })).toEqual({ fileMarks: { found: [], unchecked: true } });
  });
});
