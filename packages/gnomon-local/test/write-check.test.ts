/**
 * #repo-room write check (the child's half; #repo-room, spec §3.10): a session with `roomCheck` asks the kernel before
 * every write and writes only on an allow. Covered here: where the ask sits (before any mkdir, before the open), a
 * deny (bytes untouched, no directory, the kernel's line as given), silence (the fixed line, with an injected clock),
 * no asks without `roomCheck`, `roomCheck` with no hook, both write tools, the binding of the verdict to the file
 * that was opened (a parent swapped for a symlink after the verdict), and the closed verdict parser.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSessionConfig, parseWriteVerdict, rpcSession, runTool, writeCheckLabel, WriteChecker, WRITE_CHECK_DENIED_LINE, WRITE_CHECK_SILENT_LINE, WRITE_CHECK_TIMEOUT_MS, WRITE_VERDICT_LINE_MAX } from '../src/index.js';
import type { LeaseVerdict, ToolContext, WriteTool } from '../src/index.js';

let tmp: string | null = null;
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});
const scratch = (): string => (tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-wcheck-'))));

interface Ask {
  tool: WriteTool;
  paths: string[];
  /** what was on disk when the kernel was asked */
  dirExisted: boolean;
  bytes: string | null;
}
/** a context whose hook records each ask (and the disk at that moment) and answers with `verdict` */
function asking(cwd: string, verdict: (a: Ask) => LeaseVerdict | Promise<LeaseVerdict>, watch?: string): { ctx: ToolContext; asks: Ask[] } {
  const asks: Ask[] = [];
  const ctx: ToolContext = {
    cwd,
    roots: [cwd],
    roomCheck: true,
    leaseCheck: async (q) => {
      const a: Ask = { ...q, dirExisted: watch ? fs.existsSync(path.dirname(watch)) : false, bytes: watch && fs.existsSync(watch) ? fs.readFileSync(watch, 'utf8') : null };
      asks.push(a);
      return verdict(a);
    },
  };
  return { ctx, asks };
}
const LINE = 'Leased by session abc123 until 12:00 UTC; the human enforced it.';

describe('writeLocked asks the kernel first', () => {
  it('write_file asks before any directory is made and before the open; an allow then writes', async () => {
    const cwd = scratch();
    const target = path.join(cwd, 'new', 'deep', 'f.txt');
    const { ctx, asks } = asking(cwd, () => ({ allow: true }), target);
    const r = await runTool('write_file', { path: 'new/deep/f.txt', content: 'hello' }, ctx);
    expect(r.isError).toBe(false);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ tool: 'write_file', dirExisted: false, bytes: null });
    // the forms: the lexical path and the resolved target (here they are one path)
    expect(asks[0]!.paths).toEqual([target]);
    expect(fs.readFileSync(target, 'utf8')).toBe('hello');
  });

  it('a deny leaves the bytes untouched, makes no directory, and returns the kernel\'s line as given', async () => {
    const cwd = scratch();
    fs.writeFileSync(path.join(cwd, 'kept.txt'), 'precious');
    const { ctx, asks } = asking(cwd, () => ({ allow: false, line: LINE }));
    const over = await runTool('write_file', { path: 'kept.txt', content: 'pwn' }, ctx);
    expect(over).toEqual({ content: LINE, isError: true });
    expect(fs.readFileSync(path.join(cwd, 'kept.txt'), 'utf8')).toBe('precious');
    const fresh = await runTool('write_file', { path: 'a/b/c.txt', content: 'pwn' }, ctx);
    expect(fresh).toEqual({ content: LINE, isError: true });
    expect(fs.readdirSync(cwd)).toEqual(['kept.txt']);
    expect(asks.map((a) => a.tool)).toEqual(['write_file', 'write_file']);
    // a line of the longest size a verdict carries comes back whole (runTool cuts other errors at 500 chars)
    const long = 'x'.repeat(WRITE_VERDICT_LINE_MAX);
    const { ctx: c2 } = asking(cwd, () => ({ allow: false, line: long }));
    expect((await runTool('write_file', { path: 'kept.txt', content: 'pwn' }, c2)).content).toBe(long);
    // a deny with no line has the child's fixed one
    const { ctx: c3 } = asking(cwd, () => ({ allow: false }));
    expect((await runTool('write_file', { path: 'kept.txt', content: 'pwn' }, c3)).content).toBe(WRITE_CHECK_DENIED_LINE);
  });

  it('edit asks too: after it read and matched, before it writes; a deny leaves the file as it was', async () => {
    const cwd = scratch();
    const f = path.join(cwd, 'e.txt');
    fs.writeFileSync(f, 'one two three');
    const denied = asking(cwd, () => ({ allow: false, line: LINE }), f);
    expect(await runTool('edit', { path: 'e.txt', old: 'two', new: '2' }, denied.ctx)).toEqual({ content: LINE, isError: true });
    expect(denied.asks).toMatchObject([{ tool: 'edit', paths: [f], bytes: 'one two three' }]);
    expect(fs.readFileSync(f, 'utf8')).toBe('one two three');
    // an edit that fails on its own (no match) never asks
    expect((await runTool('edit', { path: 'e.txt', old: 'nine', new: '9' }, denied.ctx)).isError).toBe(true);
    expect(denied.asks).toHaveLength(1);
    const allowed = asking(cwd, () => ({ allow: true }), f);
    expect((await runTool('edit', { path: 'e.txt', old: 'two', new: '2' }, allowed.ctx)).isError).toBe(false);
    expect(allowed.asks).toHaveLength(1);
    expect(fs.readFileSync(f, 'utf8')).toBe('one 2 three');
  });

  it('without roomCheck nothing is asked; with roomCheck and no hook every write is refused', async () => {
    const cwd = scratch();
    let asked = 0;
    const plain: ToolContext = { cwd, roots: [cwd], leaseCheck: async () => (asked++, { allow: false, line: LINE }) };
    expect((await runTool('write_file', { path: 'p.txt', content: 'a' }, plain)).isError).toBe(false);
    expect((await runTool('edit', { path: 'p.txt', old: 'a', new: 'b' }, plain)).isError).toBe(false);
    expect(asked).toBe(0);
    expect(fs.readFileSync(path.join(cwd, 'p.txt'), 'utf8')).toBe('b');
    const noHook: ToolContext = { cwd, roots: [cwd], roomCheck: true };
    const w = await runTool('write_file', { path: 'd/q.txt', content: 'a' }, noHook);
    expect(w.isError).toBe(true);
    expect(w.content).toMatch(/must ask the Gnomon kernel before a write and has no way to ask/);
    expect(fs.existsSync(path.join(cwd, 'd'))).toBe(false);
    const e = await runTool('edit', { path: 'p.txt', old: 'b', new: 'c' }, noHook);
    expect(e.isError).toBe(true);
    expect(fs.readFileSync(path.join(cwd, 'p.txt'), 'utf8')).toBe('b');
  });

  it.skipIf(process.platform === 'win32')('the three forms: a symlinked parent sends the lexical path and where it lands', async () => {
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, 'real'));
    fs.symlinkSync(path.join(cwd, 'real'), path.join(cwd, 'link'));
    const { ctx, asks } = asking(cwd, () => ({ allow: true }));
    expect((await runTool('write_file', { path: 'link/f.txt', content: 'x' }, ctx)).isError).toBe(false);
    expect(asks[0]!.paths).toEqual([path.join(cwd, 'link', 'f.txt'), path.join(cwd, 'real', 'f.txt')]);
    expect(fs.readFileSync(path.join(cwd, 'real', 'f.txt'), 'utf8')).toBe('x');
  });

  it.skipIf(process.platform === 'win32')('a parent swapped for a symlink after the verdict is refused, and the file this call made is removed', async () => {
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, 'open'));
    fs.mkdirSync(path.join(cwd, 'leased'));
    fs.writeFileSync(path.join(cwd, 'leased', 'theirs.txt'), 'precious');
    const swap = (): LeaseVerdict => {
      // the kernel judged open/…; the directory then becomes a link into the leased tree
      fs.renameSync(path.join(cwd, 'open'), path.join(cwd, 'open-old'));
      fs.symlinkSync(path.join(cwd, 'leased'), path.join(cwd, 'open'));
      return { allow: true };
    };
    const made = asking(cwd, swap);
    const r = await runTool('write_file', { path: 'open/f.txt', content: 'pwn' }, made.ctx);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/not the one the kernel allowed/);
    expect(fs.readdirSync(path.join(cwd, 'leased'))).toEqual(['theirs.txt']);
    // the same swap onto a file that already exists there: its bytes stay
    fs.unlinkSync(path.join(cwd, 'open'));
    fs.renameSync(path.join(cwd, 'open-old'), path.join(cwd, 'open'));
    fs.writeFileSync(path.join(cwd, 'open', 'theirs.txt'), 'mine');
    const over = await runTool('write_file', { path: 'open/theirs.txt', content: 'pwn' }, asking(cwd, swap).ctx);
    expect(over.isError).toBe(true);
    expect(fs.readFileSync(path.join(cwd, 'leased', 'theirs.txt'), 'utf8')).toBe('precious');
  });
});

describe('WriteChecker: the wire, the wait and the abort', () => {
  /** a clock the test moves: timers fire only when `tick` passes their time */
  const clock = () => {
    let now = 0;
    const timers: Array<{ at: number; fn: () => void; off: boolean }> = [];
    return {
      setTimer: (fn: () => void, ms: number) => {
        const t = { at: now + ms, fn, off: false };
        timers.push(t);
        return () => {
          t.off = true;
        };
      },
      tick: (ms: number) => {
        now += ms;
        for (const t of timers) if (!t.off && t.at <= now) (t.off = true), t.fn();
      },
      armed: () => timers.filter((t) => !t.off).length,
    };
  };

  it('emits one write_check (type first, a label for the call id) and settles on its verdict', async () => {
    const out: Array<Record<string, unknown>> = [];
    const c = clock();
    const wc = new WriteChecker({ emit: (e) => out.push(e), setTimer: c.setTimer });
    const p = wc.check({ tool: 'edit', toolCallId: 'call_1', paths: ['/r/a.txt'] });
    expect(out).toEqual([{ type: 'write_check', id: 'wc-1', toolCallId: 'call_1', tool: 'edit', paths: ['/r/a.txt'] }]);
    expect(JSON.stringify(out[0]).startsWith('{"type":"write_check"')).toBe(true);
    expect(wc.verdict({ id: 'wc-9', allow: true })).toBe(false);
    expect(wc.open).toBe(1);
    expect(wc.verdict({ id: 'wc-1', allow: false, line: LINE })).toBe(true);
    expect(await p).toEqual({ allow: false, line: LINE });
    expect(c.armed()).toBe(0);
    // settled: a second verdict for the id is refused
    expect(wc.verdict({ id: 'wc-1', allow: true })).toBe(false);
    // a call id that does not fit the label travels hashed
    void wc.check({ tool: 'write_file', toolCallId: 'call.with.dots', paths: ['/r/a.txt'] });
    expect(out[1]!.toolCallId).toBe(writeCheckLabel('call.with.dots'));
    expect(out[1]!.toolCallId).toMatch(/^h:[0-9a-f]{32}$/);
  });

  it('no verdict within 5 s refuses with the one fixed line; a late verdict is refused', async () => {
    expect(WRITE_CHECK_TIMEOUT_MS).toBe(5_000);
    expect(WRITE_CHECK_SILENT_LINE).toBe('Refused: the Gnomon kernel did not answer the write check, so nothing was written. Retry the write.');
    const c = clock();
    const wc = new WriteChecker({ emit: () => undefined, setTimer: c.setTimer });
    let got: LeaseVerdict | null = null;
    void wc.check({ tool: 'write_file', toolCallId: 't', paths: ['/r/a.txt'] }).then((v) => (got = v));
    c.tick(4_999);
    await Promise.resolve();
    expect(got).toBeNull();
    c.tick(1);
    await Promise.resolve();
    expect(got).toEqual({ allow: false, line: WRITE_CHECK_SILENT_LINE });
    expect(wc.verdict({ id: 'wc-1', allow: true })).toBe(false);
  });

  it('silence through the tool: the write is refused with the fixed line and nothing is written', async () => {
    const cwd = scratch();
    const c = clock();
    const wc = new WriteChecker({ emit: () => queueMicrotask(() => c.tick(5_000)), setTimer: c.setTimer });
    const ctx: ToolContext = { cwd, roots: [cwd], roomCheck: true, leaseCheck: (q) => wc.check({ ...q, toolCallId: 't1' }) };
    expect(await runTool('write_file', { path: 'n/f.txt', content: 'x' }, ctx)).toEqual({ content: WRITE_CHECK_SILENT_LINE, isError: true });
    expect(fs.readdirSync(cwd)).toEqual([]);
  });

  it('the run\'s abort refuses with the same line, before and during the wait', async () => {
    const c = clock();
    const out: unknown[] = [];
    const wc = new WriteChecker({ emit: (e) => out.push(e), setTimer: c.setTimer });
    const ac = new AbortController();
    const p = wc.check({ tool: 'edit', toolCallId: 't', paths: ['/r/a.txt'] }, ac.signal);
    ac.abort();
    expect(await p).toEqual({ allow: false, line: WRITE_CHECK_SILENT_LINE });
    expect(c.armed()).toBe(0);
    expect(await wc.check({ tool: 'edit', toolCallId: 't', paths: ['/r/a.txt'] }, ac.signal)).toEqual({ allow: false, line: WRITE_CHECK_SILENT_LINE });
    expect(out).toHaveLength(1);
  });
});

describe('write_verdict is a closed command', () => {
  it('parseWriteVerdict: closed keys, a check id, a boolean, a bounded line without control characters', () => {
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: true })).toEqual({ id: 'wc-1', allow: true });
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: false, line: LINE })).toEqual({ id: 'wc-1', allow: false, line: LINE });
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: true, extra: 1 })).toEqual({ error: 'unknown field extra' });
    for (const id of ['tr-1', 'wc-0', 'wc-', 'wc-12345678901', 7, undefined]) expect(parseWriteVerdict({ type: 'write_verdict', id, allow: true })).toEqual({ error: 'id is not a write check id' });
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: 'yes' })).toEqual({ error: 'allow must be a boolean' });
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: false, line: 'x'.repeat(WRITE_VERDICT_LINE_MAX + 1) })).toEqual({ error: 'line must be text of at most 512 chars' });
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: false, line: 7 })).toEqual({ error: 'line must be text of at most 512 chars' });
    // control, format (bidi) and line-separator characters are removed
    expect(parseWriteVerdict({ type: 'write_verdict', id: 'wc-1', allow: false, line: 'a\nb\u0000c\u001b[31md‮e f' })).toEqual({ id: 'wc-1', allow: false, line: 'abc[31mdef' });
  });

  it('through the rpc line handler: an unknown id and a malformed verdict are refused; the capability and the config flag', () => {
    const cwd = scratch();
    const base = { schemaVersion: 'gnomon-local-session:v1', session: 'hs:test', cwd, endpoint: { base: 'http://127.0.0.1:9', model: 'm', compat: 'llama.cpp' }, capabilities: { tools: true, nCtx: 8192 } };
    expect(parseSessionConfig(JSON.stringify(base)).roomCheck).toBeUndefined();
    expect(parseSessionConfig(JSON.stringify({ ...base, roomCheck: false })).roomCheck).toBeUndefined();
    expect(() => parseSessionConfig(JSON.stringify({ ...base, roomCheck: 'yes' }))).toThrow(/roomCheck must be a boolean/);
    const cfg = parseSessionConfig(JSON.stringify({ ...base, roomCheck: true }));
    expect(cfg.roomCheck).toBe(true);
    const out: Array<Record<string, unknown>> = [];
    const { onLine, writeCheck } = rpcSession(cfg, (e) => out.push(e));
    expect(out[0]).toMatchObject({ type: 'model_capabilities', writeCheck: true });
    onLine(JSON.stringify({ type: 'write_verdict', id: 'wc-7', allow: true }));
    expect(out.at(-1)).toEqual({ type: 'response', id: 'wc-7', command: 'write_verdict', success: false, error: 'no open write check wc-7' });
    onLine(JSON.stringify({ type: 'write_verdict', id: 'wc-1', allow: true, path: '/x' }));
    expect(out.at(-1)).toMatchObject({ success: false, error: 'unknown field path' });
    const n = out.length;
    const p = writeCheck.check({ tool: 'write_file', toolCallId: 'c1', paths: [path.join(cwd, 'a.txt')] });
    onLine(JSON.stringify({ type: 'write_verdict', id: 'wc-1', allow: true }));
    // a verdict that settles a check is a reply: no ack
    expect(out.slice(n)).toEqual([{ type: 'write_check', id: 'wc-1', toolCallId: 'c1', tool: 'write_file', paths: [path.join(cwd, 'a.txt')] }]);
    return expect(p).resolves.toEqual({ allow: true });
  });
});
