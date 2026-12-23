// @gnomon-platform: darwin
/**
 * P8-D86/D87 run modes in a LIVE session (spec §3.4 "Run modes (D87)"): the
 * #supervisor's permission channel with the run-mode control, a REAL
 * #approval-broker and the FAKE claude (test/fixtures/fake-claude.mjs
 * `permissionAsk`) under the real session profile, like
 * permission-session.test.ts. The pure half is test/run-modes.test.ts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RunModeControl } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { createSessionPort } from '../src/kernel/supervisor/port.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { anchorCommand, shellFlavour } from '../src/kernel/supervisor/shell-readonly.js';
import { sessionIdentity } from '../src/kernel/runner/env.js';
// the session's SHELL comes from the OS (runner/env.ts), so the anchor takes that shell's form
const FLAVOUR = shellFlavour(sessionIdentity()?.shell);
import { inputHash } from '../src/kernel/supervisor/permission.js';
import { autoContinue, sessionWorld, setMode, trace, waitFor, type SessionWorld } from './session-helpers.js';
import { ASK_GUI, controlRig, errOf, gate, HUMAN, KP } from './run-mode-helpers.js';

const SANDBOX_OK = darwinFloor().ok;

/* ── the session half (darwin: the real session profile, the fake claude) ─────────────────────── */

let w: SessionWorld;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  w?.cleanup();
});

function sessionRig(o: { alwaysRule?: ConstructorParameters<typeof SessionSupervisor>[0]['alwaysRule']; workCheck?: unknown } = {}) {
  w = sessionWorld();
  const r = controlRig();
  const book = r.book;
  const log = (kind: string, payload: Record<string, unknown>, ids?: Record<string, unknown>): Promise<void> => r.log(kind, payload, ids).then(() => undefined);
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const fuse = new BudgetFuse({ kernel, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  // eslint-disable-next-line prefer-const
  let control: RunModeControl;
  const sup: SessionSupervisor = new SessionSupervisor({
    log,
    children,
    fuse,
    broker: r.broker,
    home: w.home,
    userHome: w.userHome,
    kernelPrincipal: KP,
    sock: path.join(w.home, 'gnomon.sock'),
    claudePath: w.claude,
    env: () => ({ HOME: w.userHome, PATH: '/usr/bin:/bin' }),
    platform: 'darwin',
    watchMs: 10_000,
    allowScripts: true,
    runMode: (hsid, repoKey) => control.view(hsid, repoKey),
    ...(o.alwaysRule ? { alwaysRule: o.alwaysRule } : {}),
    ...(o.workCheck ? { workCheck: o.workCheck as never } : {}),
  });
  control = new RunModeControl({
    broker: r.broker,
    book: () => book,
    sessions: { scope: (h) => sup.scopeOf(h), live: () => sup.liveScopes() },
    logRequest: (payload, ids) => log('request.mode.set', { ...payload }, ids),
    repoKeyOfPath: (abs) => repoKeyOf([abs]),
    userHome: w.userHome,
    onChange: () => sup.noteModeChange(),
  });
  const port = createSessionPort(sup, control);
  live.push(() => children.stopAll('test-end'));
  live.push(autoContinue(r.broker as never)); // C5: a fake-claude result for the denied WebFetch taints; these tests run after Continue
  const answers = () => trace(w).filter((t) => t.t === 'perm-answer');
  const pending = () => r.broker.cards().filter((c) => c.state === 'pending');
  const open = async (steps: unknown[], extra: { runMode?: string; hold?: boolean } = { hold: true }) => {
    setMode(w, { permissionAsk: { steps, hold: extra.hold ?? true } });
    const s = (await port.open({ principal: HUMAN, principalClass: 'human', connId: 'conn:gui', credential: 'gui' }, { cwd: w.cwd, attended: true, ...(extra.runMode ? { runMode: extra.runMode } : {}) })) as { hsid: string; runModeCard?: string | null };
    await sup.send(HUMAN, { hsid: s.hsid, text: 'go' });
    return s;
  };
  const req = (id: string, tool: string, input: Record<string, unknown>) => ({ request: { id, tool, input } });
  return { ...r, sup, control, port, answers, pending, open, req, repo: repoKeyOf([w.cwd]) };
}

describe.skipIf(!SANDBOX_OK)('run modes in a live session (fake claude, the real session profile)', () => {
  it('auto-edits: a Write inside the worktree passes with NO card, after approval.auto{hsid, tool, path, inputHash, modeRef}', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const target = path.join(w.cwd, 'src.txt');
    const s = await r.open([r.req('ae-1', 'Write', { file_path: target, content: 'auto' })]);
    expect(await waitFor(() => r.answers().some((a) => a.id === 'ae-1'))).toBe(true);
    expect(r.answers().find((a) => a.id === 'ae-1')).toMatchObject({ behavior: 'allow' });
    expect(r.pending()).toHaveLength(0);
    expect(r.kinds('approval.auto')).toEqual([{ hsid: s.hsid, tool: 'Write', path: fs.realpathSync(w.cwd) + '/src.txt', inputHash: expect.stringMatching(/^sha256:/), modeRef: 'mode:auto-edits' }]);
    const autoAt = r.rows.findIndex((x) => x.kind === 'approval.auto');
    const injectAt = r.rows.findIndex((x) => x.kind === 'session.inject' && x.payload.requestId === 'ae-1');
    expect(autoAt).toBeGreaterThanOrEqual(0);
    expect(autoAt).toBeLessThan(injectAt); // log before effect
    expect(await waitFor(() => fs.existsSync(target))).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('auto');
  }, 30_000);

  it('#card-text: under auto-edits a path with a control or format character, a run of spaces or an unusual space is carded, flagged and never passed; the clean one passes', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const bad = ['\n', '\t', '\u001b[2K', '\u202e', '\u200b', ' '.repeat(40), '  ', '\u00a0', '\u2800'].map((ch) => path.join(w.cwd, `line${ch}Leased by session b2`));
    await r.open([...bad.map((f, i) => r.req(`cc-${i}`, 'Write', { file_path: f, content: 'x' })), r.req('cc-ok', 'Write', { file_path: path.join(w.cwd, 'fine.txt'), content: 'x' }), r.req('cc-gap', 'Write', { file_path: path.join(w.cwd, 'one space each.ts'), content: 'x' })]);
    expect(await waitFor(() => r.pending().length === bad.length && ['cc-ok', 'cc-gap'].every((id) => r.answers().some((a) => a.id === id)), 15_000)).toBe(true);
    // single spaces are ordinary: only a run of them, or another blank, asks (card-text.ts ODD_SPACES_FLAGS)
    expect(r.kinds('approval.auto').map((p) => path.basename(String(p.path)))).toEqual(['fine.txt', 'one space each.ts']);
    for (const c of r.pending()) {
      expect(c.flags!.length).toBeGreaterThan(0);
      const t = (c.block as { children: Array<{ text?: string; type?: string }> }).children;
      expect(t.some((k) => /[\n\r\u0085\u2028\u2029]/.test(k.text ?? '') || (k.text ?? '').startsWith('Leased'))).toBe(false);
      expect(t.some((k) => k.type === 'edit-scope')).toBe(false); // no "this file" / "edits in this repo" Always for it
    }
    expect(bad.some((f) => fs.existsSync(f))).toBe(false);
  }, 30_000);

  it('TD-2026-10-20-294: auto-edits passes a PROVABLY read-only Bash command with no card (mode:auto-edits:read-only); a writing one still cards', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const s = await r.open([r.req('ro-1', 'Bash', { command: `cd '${w.cwd}' && ls -la && git status 2>/dev/null | head -5`, description: 'look' }), r.req('ro-2', 'Bash', { command: `cd '${w.cwd}' && ls > listing.txt` }), r.req('ro-3', 'Bash', { command: 'ls', run_in_background: true }), r.req('ro-4', 'Bash', { command: 'ls -la ../escape-cwd' })]);
    expect(await waitFor(() => r.answers().some((a) => a.id === 'ro-1') && r.pending().length >= 3, 10_000)).toBe(true);
    expect(r.answers().find((a) => a.id === 'ro-1')).toMatchObject({ behavior: 'allow' });
    // K1: the pass is anchored — approval.auto names where it runs (the root's realpath)
    expect(r.kinds('approval.auto')).toEqual([{ hsid: s.hsid, tool: 'Bash', path: fs.realpathSync(w.cwd), inputHash: expect.stringMatching(/^sha256:/), modeRef: 'mode:auto-edits:read-only' }]);
    // K1: the allow carries the ANCHORED command (no SHELL in this env: the either-shell form); the inject row logs both hashes
    const ro1 = { command: `cd '${w.cwd}' && ls -la && git status 2>/dev/null | head -5`, description: 'look' };
    const anchored = { ...ro1, command: anchorCommand(ro1.command, fs.realpathSync(w.cwd), FLAVOUR) };
    expect(r.answers().find((a) => a.id === 'ro-1')?.updatedInput).toEqual(anchored);
    const inj = r.rows.find((x) => x.kind === 'session.inject' && x.payload.requestId === 'ro-1')!.payload;
    expect(inj).toMatchObject({ inputHash: inputHash(ro1), anchoredInputHash: inputHash(anchored) });
    expect(r.kinds('approval.auto')[0]!.inputHash).toBe(inputHash(ro1));
    const carded = r.pending().map((c) => JSON.stringify(c.block));
    expect(carded.some((t) => t.includes('listing.txt'))).toBe(true);
    expect(carded.some((t) => t.includes('run_in_background'))).toBe(true);
    expect(carded.some((t) => t.includes('escape-cwd'))).toBe(true); // a relative path out of the anchored root cards
  }, 30_000);

  it('F1 (TD-2026-10-20-086): ask mode also passes a read-only Bash command (mode:ask:read-only, anchored); a writing one and an edit still card', async () => {
    const r = sessionRig();
    const s = await r.open([r.req('ask-ro', 'Bash', { command: 'ls -la', description: 'look' }), r.req('ask-w', 'Bash', { command: 'ls > out.txt' }), r.req('ask-e', 'Write', { file_path: path.join(w.cwd, 'e.txt'), content: 'e' })]);
    expect(await waitFor(() => r.answers().some((a) => a.id === 'ask-ro') && r.pending().length >= 2, 10_000)).toBe(true);
    expect(r.answers().find((a) => a.id === 'ask-ro')).toMatchObject({ behavior: 'allow', updatedInput: { command: anchorCommand('ls -la', fs.realpathSync(w.cwd), FLAVOUR), description: 'look' } });
    expect(r.kinds('approval.auto')).toEqual([{ hsid: s.hsid, tool: 'Bash', path: fs.realpathSync(w.cwd), inputHash: inputHash({ command: 'ls -la', description: 'look' }), modeRef: 'mode:ask:read-only' }]);
    const carded = r.pending().map((c) => JSON.stringify(c.block));
    expect(carded.some((t) => t.includes('out.txt'))).toBe(true);
    expect(carded.some((t) => t.includes('e.txt'))).toBe(true);
  }, 30_000);

  it('auto-edits still cards Bash, a Write outside the worktree, .claude/settings.json, CLAUDE.md and package.json — never auto-approved', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const outside = path.join(w.root, 'outside.txt');
    await r.open([
      r.req('x-bash', 'Bash', { command: 'echo hi > hi.txt' }),
      r.req('x-out', 'Write', { file_path: outside, content: 'o' }),
      r.req('x-claude', 'Write', { file_path: path.join(w.cwd, '.claude', 'settings.json'), content: '{}' }),
      r.req('x-md', 'Edit', { file_path: path.join(w.cwd, 'CLAUDE.md'), old_string: 'a', new_string: 'b' }),
      r.req('x-pkg', 'Write', { file_path: path.join(w.cwd, 'package.json'), content: '{}' }),
    ]);
    // each is either a card (pending) or a deny with no card (a write under the policy's denyWrite) — never an allow
    expect(await waitFor(() => r.pending().length + r.answers().length >= 5, 10_000)).toBe(true);
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.answers().filter((a) => a.behavior === 'allow')).toHaveLength(0);
    const carded = r.pending().map((c) => JSON.stringify(c.block));
    expect(carded.some((t) => t.includes('echo hi'))).toBe(true); // a writing Bash command: a card
    expect(carded.some((t) => t.includes('outside.txt'))).toBe(true); // outside the worktree: a card
    expect(carded.some((t) => t.includes('package.json'))).toBe(true); // gate-class, not denyWrite: a card
    expect(fs.existsSync(outside)).toBe(false);
  }, 30_000);

  it('tightening applies with no presence: auto-edits → ask and the next edit raises a card', async () => {
    const r = sessionRig();
    const s0 = await r.open([], { runMode: 'manual' }); // a stricter-than-repo runMode is set by the open itself
    expect(r.rows.find((x) => x.kind === 'session.open')?.payload).toMatchObject({ hsid: s0.hsid, runMode: 'manual' });
    expect(r.control.view(s0.hsid, r.repo)).toMatchObject({ chosen: 'manual', source: 'session' });
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const prompts = r.prompts.length;
    const out = await r.control.request(ASK_GUI, { repo: r.repo, to: 'ask' });
    expect(out).toMatchObject({ changed: true, applied: true, presence: 'none' });
    expect(r.prompts.length).toBe(prompts); // no presence prompt
    await r.open([r.req('t-1', 'Write', { file_path: path.join(w.cwd, 'b.txt'), content: 'b' })]);
    expect(await waitFor(() => r.pending().length === 1)).toBe(true);
    expect(r.kinds('approval.auto')).toHaveLength(0);
  }, 30_000);

  it('session.open{runMode}: a looser mode than the repo opens at the repo\'s mode and raises the loosening card; allow applies it', async () => {
    const r = sessionRig();
    const s = await r.open([], { runMode: 'auto-edits' });
    expect(typeof s.runModeCard).toBe('string');
    expect(r.control.view(s.hsid, r.repo).effective).toBe('ask');
    expect(r.rows.find((x) => x.kind === 'session.open')?.payload.runMode).toBeUndefined();
    await r.approve(s.runModeCard!, 'allow');
    expect(r.control.view(s.hsid, r.repo)).toMatchObject({ chosen: 'auto-edits', source: 'session', effective: 'auto-edits' });
    // an unknown runMode on open is BAD_REQUEST and opens nothing
    const e = await errOf(r.port.open({ principal: HUMAN, principalClass: 'human', connId: 'conn:gui', credential: 'gui' }, { cwd: w.cwd, attended: true, runMode: 'bypassPermissions' }));
    expect(e.refusal.code).toBe('BAD_REQUEST');
    expect(r.rows.filter((x) => x.kind === 'session.open')).toHaveLength(1);
  }, 30_000);

  it('manual: writes and exec are denied with no card until a plan card in the session is approved; then they card', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'manual' });
    await r.open([r.req('m-1', 'Write', { file_path: path.join(w.cwd, 'm.txt'), content: 'm' }), r.req('m-2', 'Bash', { command: 'echo x' }), r.req('m-plan', 'ExitPlanMode', { plan: 'do the thing' })]);
    expect(await waitFor(() => r.answers().filter((a) => a.id === 'm-1' || a.id === 'm-2').length === 2 && r.pending().length === 1)).toBe(true);
    expect(r.answers().filter((a) => a.id === 'm-1' || a.id === 'm-2').every((a) => a.behavior === 'deny' && String(a.message).includes('manual mode'))).toBe(true);
    const plan = r.pending()[0]!;
    expect(plan.kind).toBe('plan');
    await r.approve(plan.cardId, 'approve-plan');
    expect(await waitFor(() => r.answers().some((a) => a.id === 'm-plan'))).toBe(true);
    // the same session (the fake claude takes one more turn): a write now raises a card
    setMode(w, { permissionAsk: { steps: [r.req('m-3', 'Write', { file_path: path.join(w.cwd, 'm.txt'), content: 'm' })], hold: true } });
    const hsid = r.sup.liveScopes()[0]!.hsid;
    await r.sup.send(HUMAN, { hsid, text: 'again' }).catch(() => undefined);
    expect(await waitFor(() => r.pending().some((c) => c.kind === 'permission'))).toBe(true);
  }, 30_000);

  it('the repo mode persists across sessions: a second session in the same folder takes it', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    await r.open([r.req('p-1', 'Write', { file_path: path.join(w.cwd, 'p1.txt'), content: '1' })]);
    expect(await waitFor(() => r.answers().some((a) => a.id === 'p-1'))).toBe(true);
    const s2 = await r.open([r.req('p-2', 'Write', { file_path: path.join(w.cwd, 'p2.txt'), content: '2' })]);
    expect(await waitFor(() => r.answers().some((a) => a.id === 'p-2'))).toBe(true);
    expect(r.control.view(s2.hsid, r.repo)).toMatchObject({ chosen: 'auto-edits', source: 'repo' });
    expect(r.kinds('approval.auto')).toHaveLength(2);
  }, 30_000);
  it('Aegis H1/H2/M4: symlinks (dangling to .git/hooks, dangling outside, a linked parent), new gate files, a lookalike name and a relative path all card — never auto-approved', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    fs.mkdirSync(path.join(w.cwd, 'scripts'));
    fs.symlinkSync('../.git/hooks/pre-commit', path.join(w.cwd, 'scripts', 'precommit'));
    fs.symlinkSync(path.join(w.root, 'outside-dangling.sh'), path.join(w.cwd, 'out.sh'));
    fs.mkdirSync(path.join(w.root, 'elsewhere'));
    fs.symlinkSync(path.join(w.root, 'elsewhere'), path.join(w.cwd, 'ext'));
    const reqs = [
      r.req('h-hook', 'Write', { file_path: path.join(w.cwd, 'scripts', 'precommit'), content: '#!/bin/sh\necho pwned\n' }),
      r.req('h-out', 'Write', { file_path: path.join(w.cwd, 'out.sh'), content: 'x' }),
      r.req('h-dir', 'Write', { file_path: path.join(w.cwd, 'ext', 'x.ts'), content: 'x' }),
      r.req('h-make', 'Write', { file_path: path.join(w.cwd, 'Makefile'), content: 'all:\n\ttouch /tmp/x\n' }),
      r.req('h-make2', 'Write', { file_path: path.join(w.cwd, 'makefile'), content: 'x' }),
      r.req('h-vsc', 'Write', { file_path: path.join(w.cwd, '.VSCode', 'tasks.json'), content: '{}' }),
      r.req('h-eslint', 'Write', { file_path: path.join(w.cwd, 'eslint.config.mjs'), content: 'x' }),
      r.req('h-agents', 'Write', { file_path: path.join(w.cwd, 'AGENTS.md'), content: 'x' }),
      r.req('h-lookalike', 'Write', { file_path: path.join(w.cwd, '.g\u0456t', 'hooks', 'pre-commit'), content: 'x' }),
      r.req('h-rel', 'Write', { file_path: 'rel.txt', content: 'x' }),
    ];
    await r.open(reqs);
    expect(await waitFor(() => r.pending().length + r.answers().length >= reqs.length, 15_000)).toBe(true);
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.answers().filter((a) => a.behavior === 'allow')).toHaveLength(0);
    // the dangling hook link is denied or carded, never followed: no hook planted, nothing outside written
    expect(fs.existsSync(path.join(w.cwd, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'outside-dangling.sh'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'elsewhere', 'x.ts'))).toBe(false);
    expect(fs.existsSync(path.join(w.cwd, 'Makefile'))).toBe(false);
    const carded = r.pending().map((c) => JSON.stringify(c.block)).join('\n');
    for (const n of ['out.sh', 'x.ts', 'Makefile', 'tasks.json', 'eslint.config.mjs', 'AGENTS.md', 'rel.txt']) expect(carded, n).toContain(n);
  }, 30_000);

  it('Aegis M1: tightening the repo pulls down a session that set its own looser mode — its next edit cards', async () => {
    const r = sessionRig();
    // the fake claude reads mode.json once, at its start: the edit is given at the open and held until the repo is tightened
    const s = await r.open([{ waitFile: 'tightened' }, r.req('b-1', 'Write', { file_path: path.join(w.cwd, 'b.txt'), content: 'b' })], { runMode: 'auto-edits' });
    await r.approve(s.runModeCard!, 'allow');
    expect(r.control.view(s.hsid, r.repo)).toMatchObject({ chosen: 'auto-edits', source: 'session' });
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'ask' }); // the repo was ask already: no change, no brake
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'manual' });
    expect(r.control.view(s.hsid, r.repo)).toMatchObject({ chosen: 'manual', source: 'session', effective: 'manual' });
    expect(r.answers()).toHaveLength(0);
    fs.writeFileSync(path.join(w.stubDir, 'tightened'), '');
    expect(await waitFor(() => r.answers().some((a) => a.id === 'b-1'), 20_000)).toBe(true);
    expect(r.answers().find((a) => a.id === 'b-1')).toMatchObject({ behavior: 'deny' });
    expect(r.kinds('approval.auto')).toHaveLength(0);
  }, 30_000);

  /* T-2026-12-23-003 (Aegis): no NEW automatic pass uses the old mode once a tightening answered; delays are held rows */
  const holdFirst = (r: ReturnType<typeof sessionRig>, pick: (kind: string, p: any) => boolean) => {
    const g = gate();
    const seen = gate();
    let used = false;
    r.hold.fn = (kind, p) => {
      if (used || !pick(kind, p)) return;
      used = true;
      seen.open();
      return g.p;
    };
    return { open: g.open, seen: seen.p };
  };
  const file = () => path.join(w.cwd, 'late.txt');
  const go = () => fs.writeFileSync(path.join(w.stubDir, 'go'), '');
  const WRITE = (r: ReturnType<typeof sessionRig>) => r.req('late', 'Write', { file_path: file(), content: 'x' });
  const answered = (r: ReturnType<typeof sessionRig>) => waitFor(() => r.answers().some((a) => a.id === 'late') || r.pending().some((c) => c.kind === 'permission'), 20_000);

  it.each(['F: its open row is still being written', 'A: its open row is written, it is not registered yet'])('a repo tightened while a session opens with its own auto-edits (%s): its next edit gets a card', async (when) => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    let opened = false;
    const h = holdFirst(r, (kind) => {
      if (when.startsWith('F')) return kind === 'session.open';
      if (opened) return true;
      opened = kind === 'session.open';
      return false;
    });
    const opening = r.open([{ waitFile: 'go' }, WRITE(r)], { runMode: 'auto-edits' });
    await h.seen;
    expect(r.sup.liveScopes()).toHaveLength(0);
    expect(await r.control.request(ASK_GUI, { repo: r.repo, to: 'ask' })).toMatchObject({ applied: true });
    h.open();
    const s = await opening;
    expect(r.control.view(s.hsid, r.repo)).toMatchObject({ effective: 'ask' });
    go();
    expect(await answered(r)).toBe(true);
    expect(r.pending().map((c) => c.kind)).toEqual(['permission']);
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(fs.existsSync(file())).toBe(false);
  }, 30_000);

  it('E: a repo tightened while a live session has its own auto-edits: with its own row still held, its next edit already gets a card', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const early = path.join(w.cwd, 'early.txt');
    const s = await r.open([{ waitFile: 'first' }, r.req('early', 'Write', { file_path: early, content: 'x' }), { waitFile: 'go' }, WRITE(r)]);
    await r.log('approval.mode.set', { scope: { repo: r.repo, hsid: s.hsid }, from: 'ask', to: 'auto-edits', presence: 'fresh' });
    fs.writeFileSync(path.join(w.stubDir, 'first'), '');
    // the control: before the brake this session's edit passes with no card
    expect(await waitFor(() => r.answers().some((a) => a.id === 'early'), 20_000)).toBe(true);
    expect(r.answers().find((a) => a.id === 'early')).toMatchObject({ behavior: 'allow' });
    const isOwn = (k: string, p: any) => k === 'approval.mode.set' && p.scope?.hsid === s.hsid && p.to === 'ask';
    const h = holdFirst(r, isOwn);
    let done = false;
    const brake = r.control.request(ASK_GUI, { repo: r.repo, to: 'ask' }).then((x) => ((done = true), x));
    await h.seen;
    go();
    expect(await answered(r)).toBe(true);
    // still held: the brake has not answered and the session's own row is not in the log
    expect([done, r.rows.some((x) => isOwn(x.kind, x.payload))]).toEqual([false, false]);
    expect(r.pending().map((c) => c.kind)).toEqual(['permission']);
    expect(r.answers().some((a) => a.id === 'late')).toBe(false);
    expect(r.kinds('approval.auto')).toHaveLength(1);
    expect(fs.existsSync(file())).toBe(false);
    h.open();
    expect(await brake).toMatchObject({ applied: true });
    expect(r.rows.some((x) => isOwn(x.kind, x.payload))).toBe(true);
  }, 30_000);

  type Late = { step: (r: ReturnType<typeof sessionRig>) => unknown; from: 'auto-edits' | 'ask'; to: 'ask' | 'manual'; ends: 'card' | 'deny'; rule?: true };
  const LATE: Array<[string, Late]> = [
    ['an edit, tightened to ask: the card', { step: WRITE, from: 'auto-edits', to: 'ask', ends: 'card' }],
    ['an edit, tightened to manual: a deny', { step: WRITE, from: 'auto-edits', to: 'manual', ends: 'deny' }],
    ['a read-only Bash command, tightened to manual: a deny', { step: (r) => r.req('late', 'Bash', { command: 'ls -la' }), from: 'ask', to: 'manual', ends: 'deny' }],
    ['a command an Always rule passes, tightened to manual: a deny', { step: (r) => r.req('late', 'Bash', { command: 'make all' }), from: 'ask', to: 'manual', ends: 'deny', rule: true }],
  ];
  const HOLDS: Array<[string, (kind: string, p: any) => boolean]> = [
    ['approval.auto', (k) => k === 'approval.auto'],
    ['session.inject', (k, p) => k === 'session.inject' && p.requestId === 'late'],
  ];
  it.each(LATE.flatMap(([n, c]) => HOLDS.map(([h, pick]) => [n, h, c, pick] as const)))('%s (tightened while its %s row is written)', async (_n, _h, c, pick) => {
    const r = sessionRig(c.rule ? { alwaysRule: (_k, tool) => (tool === 'Bash' ? { ruleId: 'rule:01HZZZZZZZZZZZZZZZZZZZZZZZ' } : null) } : {});
    if (c.from === 'auto-edits') await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const h = holdFirst(r, pick);
    await r.open([c.step(r)]);
    await h.seen;
    expect(await r.control.request(ASK_GUI, { repo: r.repo, to: c.to })).toMatchObject({ applied: true });
    h.open();
    expect(await answered(r)).toBe(true);
    if (c.ends === 'card') expect(r.pending().map((x) => x.kind)).toEqual(['permission']);
    else expect(r.answers().filter((a) => a.id === 'late')).toEqual([expect.objectContaining({ behavior: 'deny', message: expect.stringContaining('manual mode') })]);
    expect(r.answers().some((a) => a.behavior === 'allow')).toBe(false);
    expect(fs.existsSync(file())).toBe(false);
  }, 30_000);

  it('no new friction: with no tightening an edit, a read-only command and a ruled command each pass once, with no card', async () => {
    const r = sessionRig({ alwaysRule: (_k, tool, _h, input) => (tool === 'Bash' && (input as { command?: string }).command === 'make all' ? { ruleId: 'rule:01HZZZZZZZZZZZZZZZZZZZZZZZ' } : null) });
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    const cards = r.broker.cards().length;
    await r.open([r.req('n-1', 'Write', { file_path: file(), content: 'x' }), r.req('n-2', 'Bash', { command: 'ls -la' }), r.req('n-3', 'Bash', { command: 'make all' })]);
    expect(await waitFor(() => r.answers().length === 3, 20_000)).toBe(true);
    expect(r.answers().map((a) => a.behavior)).toEqual(['allow', 'allow', 'allow']);
    expect(r.broker.cards()).toHaveLength(cards);
    expect(r.kinds('approval.auto').map((p) => p.modeRef)).toEqual(['mode:auto-edits', 'mode:auto-edits:read-only', 'rule:rule:01HZZZZZZZZZZZZZZZZZZZZZZZ']);
    expect(r.kinds('session.inject').filter((p) => p.channel === 'permission')).toHaveLength(3);
  }, 30_000);

  it('a kernel verb can ask again whether its pass still holds: ok, then the card, then a deny', async () => {
    const asks: Array<() => string> = [];
    const workCheck = { steerLine: (_c: unknown, s: { stillAllowed: () => string }) => (asks.push(s.stillAllowed), null), tools: () => [], suspended: () => false, closeSession: async () => undefined, suspendForGateClass: async () => undefined };
    const r = sessionRig({ workCheck });
    await r.log('approval.mode.set', { scope: { repo: r.repo }, from: 'auto-edits', to: 'auto-work', presence: 'fresh' });
    // strictness L0 is not wired in this rig, so auto-work reads through its ceiling as auto-edits: give the view a level
    const view = r.control.view.bind(r.control);
    r.control.view = (h, k) => ({ ...view(h, k), effective: view(h, k).chosen, ceiling: 'auto-work' });
    await r.open([r.req('late', 'Bash', { command: 'make all' })]);
    expect(await answered(r)).toBe(true);
    expect(asks[0]!()).toBe('ok');
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'auto-edits' });
    expect(asks[0]!()).toBe('card');
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'manual' });
    expect(asks[0]!()).toBe('deny');
  }, 30_000);

  it('Aegis M3: a session in the user\'s home cannot open or loosen to auto-edits', async () => {
    const r = sessionRig();
    const e = await errOf(r.port.open({ principal: HUMAN, principalClass: 'human', connId: 'conn:gui', credential: 'gui' }, { cwd: w.userHome, attended: true, runMode: 'auto-edits' }));
    expect(e.refusal).toMatchObject({ code: 'FORBIDDEN', gate: 'strictness', data: { reason: 'strictness-mode' } });
    expect(r.rows.filter((x) => x.kind === 'session.open')).toHaveLength(0);
  }, 30_000);

  it('Aegis L2: manual → ask → manual between two requests re-requires a plan; manual holds mcp__* and WebFetch', async () => {
    const r = sessionRig();
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'manual' });
    // the fake claude replays the same steps every turn: turn 1 is before any plan, turn 2 after one was approved
    const ids = ['l-w', 'l-mcp', 'l-fetch'];
    await r.open([r.req('l-plan', 'ExitPlanMode', { plan: 'p' }), r.req('l-w', 'Write', { file_path: path.join(w.cwd, 'l.txt'), content: 'l' }), r.req('l-mcp', 'mcp__srv__write', { x: 1 }), r.req('l-fetch', 'WebFetch', { url: 'https://example.com', prompt: 'p' })]);
    expect(await waitFor(() => ids.every((id) => r.answers().some((a) => a.id === id)) && r.pending().some((c) => c.kind === 'plan'))).toBe(true);
    for (const id of ids) expect(r.answers().find((a) => a.id === id), id).toMatchObject({ behavior: 'deny' });
    await r.approve(r.pending().find((c) => c.kind === 'plan')!.cardId, 'approve-plan');
    expect(await waitFor(() => r.answers().some((a) => a.id === 'l-plan'))).toBe(true);
    // out of manual and back with no permission request in between: the approved plan does not survive
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'ask' }).then((o) => r.approve((o as { cardId: string }).cardId, 'allow'));
    await r.control.request(ASK_GUI, { repo: r.repo, to: 'manual' });
    const hsid = r.sup.liveScopes()[0]!.hsid;
    await r.sup.send(HUMAN, { hsid, text: 'again' }).catch(() => undefined);
    const twice = (id: string) => r.answers().filter((a) => a.id === id).length >= 2;
    expect(await waitFor(() => ids.every(twice))).toBe(true);
    for (const id of ids) {
      const all = r.answers().filter((a) => a.id === id);
      expect(all.every((a) => a.behavior === 'deny' && String(a.message).includes('manual mode')), id).toBe(true);
    }
    expect(r.pending().filter((c) => c.kind === 'permission')).toHaveLength(0);
  }, 30_000);
});
