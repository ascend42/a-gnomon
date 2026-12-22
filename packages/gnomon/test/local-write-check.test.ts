/**
 * #repo-room write check, the kernel's half (spec §3.10, G-ROOM-14; the end-to-end half with the real gnomon-local child
 * is test/room-local-lane.test.ts): `answerWriteCheck` over the service rig (a real KernelLog, real git
 * repositories).
 *   - each bound on a `write_check` line, checked before the gate is asked;
 *   - the verdict comes from the room's gate: a path lease the human enforced denies with the Claude lane's line,
 *     through the kernel's own forms too (a symlinked parent the child did not resolve); the holder and a path
 *     outside the lease are allowed; a name no room row can carry is denied like any other;
 *   - a failing gate, with and without a foreign human-enforced lease;
 *   - the deny row: a hash, a size, the reason and the label, and no path;
 *   - `RoomService.wrote`: the footprint entry and the `room.overlap` row of a local write; empty after a restart.
 * Skipped where git is not installed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseLocalLine, writeVerdictLine } from '../src/adapters/local/runner.js';
import { ROOM_GATE_FAILED_LINE, hsidTail } from '../src/kernel/room/index.js';
import { answerWriteCheck, newWriteCheckTurn, parseWriteCheck, writeCheckDenyRow, writeCheckLabel, WRITE_CHECK_LINE_MAX, WRITE_CHECK_PATH_MAX, WRITE_CHECK_REFUSED_LINE, WRITE_CHECKS_PER_TURN } from '../src/kernel/supervisor/local-write-check.js';
import { HAVE_GIT, gitWorld, serviceRig, stringsIn, type GitWorld, type ServiceRig } from './room-service-rig.js';

let g: GitWorld;
const rigs: ServiceRig[] = [];
const rig = (): ServiceRig => {
  const r = serviceRig();
  rigs.push(r);
  return r;
};
beforeAll(() => {
  if (HAVE_GIT) g = gitWorld();
});
afterAll(() => g?.cleanup());
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
});

const CONN = 'conn:01JZ0000000000000000000001';
type Json = Record<string, unknown>;
const granted = (c: { fence: { json: Json } | null }): Array<{ leaseId: string }> => (c.fence!.json.granted ?? []) as never;
async function enforce(r: ServiceRig, leaseId: string): Promise<void> {
  for (const row of r.service.engine.enforce(leaseId, CONN).rows) await r.kernelRow(row.kind, row.payload, row.session);
}
const check = (o: Json): string => JSON.stringify({ type: 'write_check', id: 'wc-1', toolCallId: 'call_1', tool: 'write_file', paths: [path.join(g.main, 'src', 'a', 'x.ts')], ...o });

describe.skipIf(!HAVE_GIT)('the bounds on a write_check line', () => {
  it('parseWriteCheck: the prefix, the size, closed keys, the ids, the tool, the paths', () => {
    const roots = [g.main];
    const ok = parseWriteCheck(check({}), roots);
    expect(ok).toEqual({ ok: true, check: { id: 'wc-1', toolCallId: 'call_1', tool: 'write_file', paths: [path.join(g.main, 'src', 'a', 'x.ts')] } });
    const bound = (line: string): [string | null, string] => {
      const r = parseWriteCheck(line, roots);
      if (r.ok) throw new Error('accepted');
      return [r.id, r.bound];
    };
    // no usable id: nothing to answer
    expect(bound(` ${check({})}`)).toEqual([null, 'prefix']);
    expect(bound(JSON.stringify({ id: 'wc-1', type: 'write_check' }))).toEqual([null, 'prefix']);
    expect(bound(`{"type":"write_check","id":"wc-1","pad":"${'x'.repeat(WRITE_CHECK_LINE_MAX)}"}`)).toEqual([null, 'line-size']);
    // bytes, not chars: a line under the cap in chars and over it in bytes
    expect(bound(`{"type":"write_check","id":"wc-1","pad":"${'é'.repeat(WRITE_CHECK_LINE_MAX / 2)}"}`)).toEqual([null, 'line-size']);
    expect(bound('{"type":"write_check"')).toEqual([null, 'json']);
    // a second `type` key wins in JSON: the line is not a write check
    expect(bound('{"type":"write_check","type":"other","id":"wc-1"}')).toEqual([null, 'id']);
    for (const id of ['', 'a b', 'x'.repeat(65), 'wc.1', 7, null]) expect(bound(check({ id }))).toEqual([null, 'id']);
    // a usable id: a deny
    expect(bound(check({ extra: true }))).toEqual(['wc-1', 'keys']);
    for (const toolCallId of ['', 'call.1', 'x'.repeat(65), 7, undefined]) expect(bound(check({ toolCallId }))).toEqual(['wc-1', 'toolCallId']);
    for (const tool of ['Write', 'write', 'bash', '', 7]) expect(bound(check({ tool }))).toEqual(['wc-1', 'tool']);
    const at = (...p: string[]): string => path.join(g.main, ...p);
    for (const paths of [[], [at('a'), at('b'), at('c'), at('d')], 'x', null]) expect(bound(check({ paths }))).toEqual(['wc-1', 'paths']);
    expect(bound(check({ paths: [7] }))).toEqual(['wc-1', 'path']);
    expect(bound(check({ paths: [`${at('a')}\u0000`] }))).toEqual(['wc-1', 'path']);
    expect(bound(check({ paths: [at('x'.repeat(WRITE_CHECK_PATH_MAX))] }))).toEqual(['wc-1', 'path']);
    expect(bound(check({ paths: ['src/a/x.ts'] }))).toEqual(['wc-1', 'path-form']);
    expect(bound(check({ paths: [`${g.main}${path.sep}src${path.sep}..${path.sep}..${path.sep}plain${path.sep}f`] }))).toEqual(['wc-1', 'path-form']);
    expect(bound(check({ paths: [`${at('src')}${path.sep}`] }))).toEqual(['wc-1', 'path-form']);
    // lexically under a root: a sibling folder, the root itself, and one good path beside a bad one are refused
    expect(bound(check({ paths: [path.join(g.plain, 'f.txt')] }))).toEqual(['wc-1', 'path-root']);
    expect(bound(check({ paths: [`${g.main}-other${path.sep}f`] }))).toEqual(['wc-1', 'path-root']);
    expect(bound(check({ paths: [g.main] }))).toEqual(['wc-1', 'path-root']);
    expect(bound(check({ paths: [at('ok.ts'), path.join(g.plain, 'f.txt')] }))).toEqual(['wc-1', 'path-root']);
    expect(parseWriteCheck(check({ paths: [path.join(g.side, 'f.ts')] }), [g.main, g.side]).ok).toBe(true);
    expect(writeCheckLabel('call_1')).toBe('call_1');
    expect(writeCheckLabel('call.1')).toMatch(/^h:[0-9a-f]{32}$/);
  });

  it('answerWriteCheck: a bad line with an id is denied without asking the gate, one with none gets no answer; an id is answered once and a turn 256 times', () => {
    let asked = 0;
    const gate = (): null => (asked++, null);
    const turn = newWriteCheckTurn();
    const o = { hsid: 'hs:x', cwd: g.main, roots: [g.main], turn, gate };
    expect(answerWriteCheck(` ${check({})}`, o)).toBeNull();
    expect(answerWriteCheck(check({ id: 'no id' }), o)).toBeNull();
    expect(answerWriteCheck(check({ tool: 'bash' }), o)).toEqual({ id: 'wc-1', allow: false, line: WRITE_CHECK_REFUSED_LINE, why: 'write-check-refused' });
    expect(answerWriteCheck(check({ paths: [path.join(g.plain, 'f')] }), o)).toMatchObject({ allow: false, why: 'write-check-refused' });
    expect(asked).toBe(0);
    expect(turn.count).toBe(0);
    expect(answerWriteCheck(check({}), o)).toEqual({ id: 'wc-1', allow: true, toolCallId: 'call_1' });
    // the same id again in this turn
    expect(answerWriteCheck(check({}), o)).toEqual({ id: 'wc-1', allow: false, line: WRITE_CHECK_REFUSED_LINE, why: 'write-check-refused', toolCallId: 'call_1' });
    expect(asked).toBe(1);
    for (let i = 2; i <= WRITE_CHECKS_PER_TURN; i++) expect(answerWriteCheck(check({ id: `wc-${i}` }), o)!.allow).toBe(true);
    expect(answerWriteCheck(check({ id: 'wc-257' }), o)).toMatchObject({ id: 'wc-257', allow: false, why: 'write-check-refused' });
    expect(asked).toBe(WRITE_CHECKS_PER_TURN);
    // a new turn starts over
    expect(answerWriteCheck(check({ id: 'wc-257' }), { ...o, turn: newWriteCheckTurn() })!.allow).toBe(true);
    // a session that does not ask (no gate): denied
    expect(answerWriteCheck(check({}), { hsid: 'hs:x', cwd: g.main, roots: [g.main], turn: newWriteCheckTurn() })).toMatchObject({ allow: false, why: 'write-check-refused' });
    // a gate that throws is a failed check, and writes nothing
    expect(answerWriteCheck(check({}), { ...o, turn: newWriteCheckTurn(), gate: () => { throw new Error('x'); } })).toMatchObject({ allow: false, line: ROOM_GATE_FAILED_LINE, why: 'room-lease-check-failed' });
  });

  it('the driver types the line (a hash-only row in the lane) and writes the verdict; a capabilities line says whether the child asks', () => {
    expect(parseLocalLine(check({}))).toEqual({ kind: 'write-check', type: 'write_check' });
    expect(writeVerdictLine({ id: 'wc-1', allow: true, line: 'never sent' })).toBe('{"type":"write_verdict","id":"wc-1","allow":true}\n');
    expect(writeVerdictLine({ id: 'wc-1', allow: false, line: 'L' })).toBe('{"type":"write_verdict","id":"wc-1","allow":false,"line":"L"}\n');
    expect(parseLocalLine('{"type":"model_capabilities","model":"m","writeCheck":true}')).toMatchObject({ kind: 'capabilities', writeCheck: true });
    expect(parseLocalLine('{"type":"model_capabilities","model":"m"}')).toMatchObject({ kind: 'capabilities', writeCheck: false });
    expect(parseLocalLine('{"type":"model_capabilities","model":"m","writeCheck":"true"}')).toMatchObject({ writeCheck: false });
  });
});

describe.skipIf(!HAVE_GIT)('the verdict comes from the room\'s gate', () => {
  it('a human-enforced lease denies with the Claude lane\'s line, through the kernel\'s forms too; the holder and other paths are allowed', async () => {
    const r = rig();
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    const ask = (hsid: string, o: Json): ReturnType<typeof answerWriteCheck> => answerWriteCheck(check(o), { hsid, cwd: g.main, roots: [g.main], turn: newWriteCheckTurn(), gate: (q) => r.service.gate(q) });
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }] }))[0]!;
    // advisory: no deny
    expect(ask(b, {})).toEqual({ id: 'wc-1', allow: true, toolCallId: 'call_1' });
    await enforce(r, lease.leaseId);
    const denied = ask(b, { tool: 'edit' })!;
    expect(denied).toMatchObject({ id: 'wc-1', allow: false, why: 'room-lease', toolCallId: 'call_1' });
    expect(denied.line).toMatch(new RegExp(`^Leased by session ${hsidTail(a)} until \\d\\d:\\d\\d UTC; the human enforced it\\.$`));
    expect(ask(b, { paths: [path.join(g.main, 'src', 'a', 'new', 'deep.ts')] })).toMatchObject({ allow: false, why: 'room-lease' });
    expect(ask(a, {})).toMatchObject({ allow: true });
    expect(ask(b, { paths: [path.join(g.main, 'src', 'b.ts')] })).toMatchObject({ allow: true });
    // a name no room row can carry: the same deny (on win32 the backslash is a separator, and the file is still inside)
    for (const name of ['back\\slash.ts', 'a\tb.ts', 'a\nb.ts', 'a\u001bb.ts', 'a\u007fb.ts', `${'n'.repeat(1100)}.ts`]) {
      expect(ask(b, { paths: [path.join(g.main, 'src', 'a', name)] }), JSON.stringify(name)).toEqual({ ...denied });
      expect(ask(b, { paths: [path.join(g.main, 'src', 'a2', name)] }), JSON.stringify(name)).toMatchObject({ allow: true });
    }
    // a symlinked parent the child sent only lexically: the kernel's own form lands in the lease
    fs.symlinkSync(path.join(g.main, 'src', 'a'), path.join(g.main, 'alias'));
    try {
      expect(ask(b, { paths: [path.join(g.main, 'alias', 'x.ts')] })).toMatchObject({ allow: false, why: 'room-lease' });
      expect(ask(b, { paths: [path.join(g.main, 'alias', 'not-yet.ts')] })).toMatchObject({ allow: false, why: 'room-lease' });
    } finally {
      fs.unlinkSync(path.join(g.main, 'alias'));
    }
    // the row of a deny: a hash, a size, the reason, the label; no path, no repo-relative form, no line
    const verdict = writeVerdictLine(denied);
    const row = writeCheckDenyRow(b, denied, verdict);
    expect(Object.keys(row).sort()).toEqual(['bytes', 'hash', 'hsid', 'origin', 'toolUseId', 'why']);
    expect(row).toMatchObject({ hsid: b, origin: 'kernel', why: 'room-lease', toolUseId: 'call_1', bytes: Buffer.byteLength(verdict) });
    expect(row.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const text = stringsIn(row).join('\n');
    for (const s of [g.main, 'src/a', 'x.ts', 'Leased by']) expect(text).not.toContain(s);
  });

  it('a failing gate denies only under a foreign human-enforced lease, with the failed-check line and its own reason', async () => {
    const r = rig();
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    const ask = (hsid: string): ReturnType<typeof answerWriteCheck> => answerWriteCheck(check({ paths: [path.join(g.main, 'src', 'b.ts')] }), { hsid, cwd: g.main, roots: [g.main], turn: newWriteCheckTurn(), gate: (q) => r.service.gate(q) });
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }] }))[0]!;
    const real = r.service.engine.checkWrite.bind(r.service.engine);
    const broken = (): never => {
      throw new Error('fault injection');
    };
    (r.service.engine as { checkWrite: unknown }).checkWrite = broken;
    // no human-enforced lease in the lane: the write goes on as if there were no room
    expect(ask(b)).toEqual({ id: 'wc-1', allow: true, toolCallId: 'call_1' });
    (r.service.engine as { checkWrite: unknown }).checkWrite = real;
    await enforce(r, lease.leaseId);
    (r.service.engine as { checkWrite: unknown }).checkWrite = broken;
    expect(ask(b)).toEqual({ id: 'wc-1', allow: false, line: ROOM_GATE_FAILED_LINE, why: 'room-lease-check-failed', toolCallId: 'call_1' });
    // the holder's own lease is not foreign
    expect(ask(a)).toMatchObject({ allow: true });
    (r.service.engine as { checkWrite: unknown }).checkWrite = real;
  });
});

describe.skipIf(!HAVE_GIT)('RoomService.wrote: the footprint of a write that left no row', () => {
  it('adds the path to the footprint, raises room.overlap for another participant\'s lease, writes no footprint row, and is empty after a restart', async () => {
    const r = rig();
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/a/' }] });
    const before = r.rows().length;
    r.service.wrote(b, path.join(g.main, 'src', 'a', 'x.ts'));
    r.service.wrote(b, path.join(g.main, 'src', 'b.ts'));
    // outside every root of the session, and an unknown session: nothing
    r.service.wrote(b, path.join(g.plain, 'f.txt'));
    r.service.wrote('hs:nobody', path.join(g.main, 'src', 'c.ts'));
    await r.service.idle();
    expect(r.service.footprints.of(b)).toEqual({ n: 2, paths: ['src/b.ts', 'src/a/x.ts'] });
    const added = r.rows().slice(before);
    expect(added.map((e) => e.kind)).toEqual(['room.overlap']);
    expect(added[0]!.payload).toMatchObject({ hsid: b, other: a });
    const again = await r.reboot();
    rigs.push(again);
    expect(again.service.footprints.of(b)).toEqual({ n: 0, paths: [] });
  });
});
