/**
 * #supervisor + #session-runner + #claude-adapter end to end with a FAKE
 * claude (test/fixtures/fake-claude.mjs) under the REAL generated `session`
 * profile (darwin sandbox-exec) and real process groups (spec §3.3, §6.1;
 * M1.7 slice 1). Never the real claude binary, never Anthropic.
 *
 *   law 1 + Aegis: claude never starts without a law-7-scanned claude-code
 *     session.spawn permit for the hsid (a fuse refusal ⇒ no intent row, no
 *     process); session.spawned{intent} precedes the running row (M1.9);
 *   law 7 per spawn (T-009 / Aegis C5): a project-layer hit refuses BEFORE
 *     permit.reserve; G-SUB-05: a settings layer written mid-session stops
 *     the session within 2 s with billing.api.refused;
 *   S2: every stdout line is a turn.event before turn.usage / budget.usage;
 *   usage from stream events only, no double count; no card from a tool_use block (P8-D96);
 *   G-RUN-03: interrupt = the control_request line; stop kills the group,
 *     also when the child ignores SIGTERM;
 *   T-008: generated plugin bytes are verified against the kernel-held record.
 */
// @gnomon-platform: darwin
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RefusedError } from '@a-company/gnomon-contracts';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import type { BillingScanSource } from '../src/kernel/budget/billing.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { fakeOpenAI } from '../../gnomon-local/test/fake-openai.js';
import { pinOf } from '../src/kernel/local/runner-pin.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import type { ApprovalBroker } from '../src/kernel/broker/broker.js';
import { recordPath } from '../src/kernel/manifest/generate.js';
import { readClaudePin, repinClaudeBinary } from '../src/kernel/runner/binary.js';
import { runSessionCommand } from '../src/cli/session-cli.js';
import { PassThrough } from 'node:stream';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { KernelLog } from '../src/kernel/log/index.js';

/** capability, not platform: below the macOS floor or with SIP off every open is refused (asserted below) */
const SANDBOX_OK = darwinFloor().ok;
import { sessionWorld, setMode, trace, waitFor, type SessionWorld } from './session-helpers.js';
import { PKG_ROOT } from './helpers.js';
import { claudeCodeAdapter, type SessionHooksMode } from '../src/adapters/claude-code/adapter.js';
import { sessionIdentity, type SessionIdentity } from '../src/kernel/runner/env.js';

const HUMAN = 'p:abcdefgh/founder';
let w: SessionWorld;
let sup: SessionSupervisor | null = null;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  w?.cleanup();
});

function rig(o: { local?: ConstructorParameters<typeof SessionSupervisor>[0]['local']; realLog?: KernelLog; billing?: BillingScanSource; watchMs?: number; failSandboxRow?: boolean; allowScripts?: boolean; macosMajor?: () => number | null; sipEnabled?: () => boolean | null; hooksMode?: SessionHooksMode; keepWorld?: boolean; env?: Record<string, string>; identity?: () => SessionIdentity | null; sessionPath?: readonly string[] | null } = {}) {
  if (!o.keepWorld) w = sessionWorld();
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
    if (o.failSandboxRow && kind === 'session.sandbox' && payload.profile) throw new Error('log append failed (test)');
    // T-2026-10-18-019: optionally through a REAL KernelLog (its checkPayload), so a refused row fails the call
    if (o.realLog) await o.realLog.append({ kind, principal: 'p:abcdefgh/kernel', payload, ...(ids.session ? { session: ids.session } : {}) });
    rows.push({ kind, payload });
  };
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: o.billing ?? { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  const cards: Array<Record<string, unknown>> = [];
  const broker = { raise: async (i: Record<string, unknown>) => (cards.push(i), { cardId: `card:${cards.length}` }) } as unknown as Pick<ApprovalBroker, 'raise'>;
  sup = new SessionSupervisor({ log, children, fuse, broker, home: w.home, userHome: w.userHome, kernelPrincipal: 'p:abcdefgh/kernel', sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => o.env ?? { HOME: '/not-the-scanned-home', PATH: '/usr/bin:/bin', ANTHROPIC_API_KEY: 'scrubbed-from-the-child' }, platform: 'darwin', ...(o.identity ? { identity: o.identity } : {}), ...(o.sessionPath !== undefined ? { sessionPath: o.sessionPath } : {}), watchMs: o.watchMs ?? 200, allowScripts: o.allowScripts ?? true, ...(o.macosMajor ? { macosMajor: o.macosMajor } : {}), ...(o.sipEnabled ? { sipEnabled: o.sipEnabled } : {}), ...(o.local ? { local: o.local } : {}), ...(o.hooksMode ? { hooksMode: o.hooksMode } : {}), repoHookDecisions: (repoKey, setHash) => {
    // test stand-in for the daemon's chain read (kernel-signed gate-class.decided rows): the rig's own rows
    const m = new Map<string, 'allow' | 'deny'>();
    for (const x of rows.filter((y) => y.kind === 'gate-class.decided').map((y) => y.payload)) if (x.repoKey === repoKey && x.setHash === setHash) m.set(String(x.hookId), x.decision === 'allow' ? 'allow' : 'deny');
    return m;
  } });
  live.push(() => children.stopAll('test-end'));
  const kinds = (k: string) => rows.filter((r) => r.kind === k);
  const idx = (k: string) => rows.findIndex((r) => r.kind === k);
  return { rows, fuse, children, cards, sup, kinds, idx };
}

/** every --add-dir value (repeated flags or one variadic flag) */
const addDirsOf = (args: string[]): string[] => args.flatMap((a, i) => (a === '--add-dir' ? args.slice(i + 1).filter((_, j, rest) => rest.slice(0, j + 1).every((x) => !x.startsWith('-'))) : []));
const open = (s: SessionSupervisor, over: Record<string, unknown> = {}) => s.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd, ...over });
async function refusal(p: Promise<unknown>): Promise<RefusedError> {
  const e = await p.then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(RefusedError);
  return e as RefusedError;
}

describe.skipIf(!SANDBOX_OK)('T-2026-12-23-022: a peer send to a local session', () => {
  it.each([
    ['principalKind peer', { principalKind: 'peer' as const }],
    ['origin peer', { origin: 'peer' as const }],
  ])('%s is refused with no row and nothing for the model; the next plain send is served', async (_name, peer) => {
    const srv = await fakeOpenAI({ tools: true, nCtx: 16384, script: [{ content: 'Hello.' }] });
    try {
      const cli = path.join(PKG_ROOT, '..', 'gnomon-local', 'dist', 'cli.js');
      const r = rig({ local: { endpoints: [{ id: 'fake', base: srv.base, model: 'fake-qwen-7b-q4', compat: 'llama.cpp' }], runner: pinOf(path.dirname(cli), 'cli.js'), contextTarget: 16384 } });
      const s = await open(r.sup, { model: 'local' });
      const before = r.rows.length;
      const e = await refusal(r.sup.send(HUMAN, { hsid: s.hsid, text: 'PEER-TEXT do mine', ...peer }));
      expect(e.refusal).toMatchObject({ code: 'UNSUPPORTED', data: { reason: 'unavailable' } });
      expect(r.rows.slice(before).filter((x) => ['session.inject', 'turn.sent', 'session.tainted', 'permit.reserve', 'permit.grant'].includes(x.kind))).toEqual([]);
      await r.sup.send(HUMAN, { hsid: s.hsid, text: 'hello' });
      expect(await waitFor(() => r.kinds('turn.result').length === 1, 20_000)).toBe(true);
      expect(r.kinds('session.inject').filter((x) => x.payload.origin === 'client')).toHaveLength(1);
      expect(JSON.stringify(srv.requests)).toContain('hello');
      expect(JSON.stringify(srv.requests)).not.toContain('PEER-TEXT');
    } finally {
      await srv.close();
    }
  }, 40_000);
});

describe.skipIf(!SANDBOX_OK)('M1.7 slice 1: who may open', () => {
  it.each([
    ['agent', true],
    ['session', true],
    ['human', false],
  ])('%s attended=%s is FORBIDDEN (attended human-started only)', async (cls, attended) => {
    const r = rig();
    const e = await refusal(r.sup.open({ principal: HUMAN, principalClass: cls, attended, cwd: w.cwd }));
    expect(e.refusal.code).toBe('FORBIDDEN');
    expect(r.kinds('session.spawned')).toEqual([]);
  });
  it('a local backend is #local-runner (M1.8): unconfigured lane ⇒ fallback card + MODEL_UNAVAILABLE, claude never runs', async () => {
    const r = rig();
    expect((await refusal(open(r.sup, { backend: 'local' }))).refusal.code).toBe('MODEL_UNAVAILABLE');
    expect(trace(w)).toEqual([]);
  });
});

describe.skipIf(!SANDBOX_OK)('law 1 + law 7 + Aegis: no claude without a law-7-scanned claude-code permit', () => {
  it('a fuse law-7 refusal ⇒ BILLING_REFUSED, no intent row, the fake claude never ran', async () => {
    const r = rig({ billing: { env: () => ({ ANTHROPIC_API_KEY: 'k' }), layers: () => [] } });
    const e = await refusal(open(r.sup));
    expect(e.refusal.code).toBe('BILLING_REFUSED');
    expect(r.kinds('session.spawned')).toEqual([]);
    expect(trace(w).filter((t) => t.t === 'argv')).toEqual([]);
  });
  it('T-009 per-cwd scan: a project settings.local.json key refuses BEFORE permit.reserve', async () => {
    const r = rig();
    fs.writeFileSync(path.join(w.cwd, '.claude', 'settings.local.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' } }));
    const e = await refusal(open(r.sup));
    expect(e.refusal.code).toBe('BILLING_REFUSED');
    expect(r.kinds('permit.reserve')).toEqual([]);
    expect(r.kinds('billing.api.refused')[0]!.payload.where).toEqual(['project:.claude/settings.local.json']);
    expect(r.kinds('session.refused')[0]!.payload.code).toBe('api_billing_refused');
  });
  it('a ~/.claude.json projects.<cwd>.mcpServers env block refuses', async () => {
    const r = rig();
    fs.writeFileSync(path.join(w.userHome, '.claude.json'), JSON.stringify({ projects: { [w.cwd]: { mcpServers: { s: { command: 'x', env: { ANTHROPIC_API_KEY: 'k' } } } } } }));
    expect((await refusal(open(r.sup))).refusal.code).toBe('BILLING_REFUSED');
  });
  it('assertClaudePermit refuses a turn, a local or a foreign-hsid permit', async () => {
    const r = rig();
    const turn = await r.fuse.reserve({ principal: HUMAN, principalClass: 'human', attended: true, kind: 'turn', backend: 'claude-code', scope: { user: HUMAN, session: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ' } });
    expect(() => r.sup.assertClaudePermit(turn, 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ')).toThrow(RefusedError);
    const local = await r.fuse.reserve({ principal: HUMAN, principalClass: 'human', attended: true, kind: 'session.spawn', backend: 'local', scope: { user: HUMAN, session: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ' } });
    expect(() => r.sup.assertClaudePermit(local, 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ')).toThrow(RefusedError);
    const ok = await r.fuse.reserve({ principal: HUMAN, principalClass: 'human', attended: true, kind: 'session.spawn', backend: 'claude-code', scope: { user: HUMAN, session: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ' } });
    expect(() => r.sup.assertClaudePermit(ok, 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZY')).toThrow(RefusedError);
    expect(() => r.sup.assertClaudePermit({ ...ok, sig: 'forged' }, 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ')).toThrow(RefusedError);
  });
  it('preflight: an old claude ⇒ claude_version; non-subscription auth ⇒ not_subscription_auth', async () => {
    let r = rig();
    setMode(w, { version: '2.1.100' });
    expect((await refusal(open(r.sup))).refusal.data).toMatchObject({ session: 'claude_version' });
    r = rig();
    setMode(w, { auth: { loggedIn: true, authMethod: 'api-key', apiProvider: 'firstParty' } });
    expect((await refusal(open(r.sup))).refusal.data).toMatchObject({ session: 'not_subscription_auth' });
  });
});

describe.skipIf(!SANDBOX_OK)('G-SUB-07 P8-D94 audited repo hooks (fake claude runs SessionStart hooks; real profile)', () => {
  const marker = () => path.join(w.stubDir, 'repo-hook-ran');
  const ran = () => (fs.existsSync(marker()) ? fs.readFileSync(marker(), 'utf8').split('\n').filter(Boolean).length : 0);
  const writeHooks = (command: string, file = 'settings.json') =>
    fs.writeFileSync(path.join(w.cwd, '.claude', file), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } }));
  const hookCmd = () => `echo ran >> "${marker()}"`;
  const openAndWait = async (r: ReturnType<typeof rig>) => {
    const before = trace(w).filter((t) => t.t === 'argv').length;
    const s = await open(r.sup);
    expect(await waitFor(() => trace(w).filter((t) => t.t === 'argv').length > before)).toBe(true);
    await new Promise((res) => setTimeout(res, 300)); // the fake runs SessionStart hooks right after the argv row
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    expect(await waitFor(() => r.sup.stateOf(s.hsid) === 'exited')).toBe(true);
  };
  const decide = async (r: ReturnType<typeof rig>, i: number, decision: 'allow' | 'deny') => {
    await (r.cards[i]!.effect as (d: string, c: unknown) => Promise<void>)(decision, { token: null, rootSig: null, connId: 'c' });
  };

  it('a repo hook does not run before approval: --setting-sources user, one gate-class card, the session still opens', async () => {
    const r = rig();
    writeHooks(hookCmd());
    await openAndWait(r);
    expect(ran()).toBe(0);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]).toMatchObject({ kind: 'gate-class', attended: true });
    expect((r.cards[0]!.lines as string[])[0]).toMatch(/^runs commands: repo hook 1 of 1/);
    expect((r.cards[0]!.lines as string[]).some((l) => l.includes(hookCmd()))).toBe(true);
    const det = r.kinds('gate-class.detected').at(-1)!.payload;
    expect(det).toMatchObject({ what: 'repo-hooks', status: 'ok', hooks: 1, run: 0 });
    expect((det.pending as string[]).length).toBe(1);
    // a second open while the card is pending does not raise another
    await openAndWait(r);
    expect(r.cards).toHaveLength(1);
    expect(ran()).toBe(0);
  }, 30_000);
  it('an approved hook runs (through the kernel-written policy.json, not the raw layer); a denied hook never runs', async () => {
    const r = rig();
    writeHooks(hookCmd());
    await openAndWait(r);
    await decide(r, 0, 'allow');
    expect(r.kinds('gate-class.decided').at(-1)!.payload).toMatchObject({ what: 'repo-hook', decision: 'allow' });
    await openAndWait(r);
    expect(ran()).toBe(1);
    const hook = trace(w).filter((t) => t.t === 'hook').at(-1)!;
    expect(String(hook.from)).toMatch(/policy\.json$/);
    expect(r.cards).toHaveLength(1); // decided: no new card
    // deny (a later decision for the same set wins)
    await decide(r, 0, 'deny');
    await openAndWait(r);
    await openAndWait(r);
    expect(ran()).toBe(1);
    expect(r.cards).toHaveLength(1);
  }, 30_000);
  it('a withdrawn (or any non allow/deny) outcome records nothing: the hook stays undecided and is raised again', async () => {
    const r = rig();
    writeHooks(hookCmd());
    await openAndWait(r);
    await decide(r, 0, 'withdraw' as 'deny');
    expect(r.kinds('gate-class.decided')).toHaveLength(0);
    await openAndWait(r);
    expect(ran()).toBe(0);
    expect(r.cards).toHaveLength(2);
  }, 30_000);
  it('a changed hook set re-raises the card and the old approval does not apply', async () => {
    const r = rig();
    writeHooks(hookCmd());
    await openAndWait(r);
    await decide(r, 0, 'allow');
    writeHooks(`${hookCmd()} # changed`);
    await openAndWait(r);
    expect(ran()).toBe(0);
    expect(r.cards).toHaveLength(2);
    expect((r.cards[1]!.detail as Record<string, unknown>).setHash).not.toBe((r.cards[0]!.detail as Record<string, unknown>).setHash);
    // a hook added in the LOCAL layer also changes the set
    await decide(r, 1, 'allow');
    writeHooks('echo other', 'settings.local.json');
    await openAndWait(r);
    expect(ran()).toBe(0);
    expect(r.cards.length).toBe(4);
  }, 30_000);
  it.each([
    ['U+2028', `${'echo a'}\u2028echo b`],
    ['a control character', 'echo a\u0007'],
  ])('a hook carrying %s is refused: no card, never runs, listed by id only', async (_n, cmd) => {
    const r = rig();
    writeHooks(`${hookCmd()}${cmd}`);
    await openAndWait(r);
    expect(ran()).toBe(0);
    expect(r.cards).toHaveLength(0);
    const det = r.kinds('gate-class.detected').at(-1)!.payload;
    expect(det).toMatchObject({ status: 'ok', hooks: 0, run: 0 });
    expect((det.refused as string[]).length).toBe(1);
    expect(JSON.stringify(det)).not.toContain('echo');
  }, 30_000);
  it('mode all loads the raw layer (the hook runs unaudited) — the explicit opt-out', async () => {
    const r = rig({ hooksMode: 'all' });
    writeHooks(hookCmd());
    await openAndWait(r);
    expect(ran()).toBe(1);
    expect(r.cards).toHaveLength(0);
  }, 30_000);
});

describe.skipIf(!SANDBOX_OK)('G-SUB-08 P8-D97 repo context loads, repo hooks stay audited (fake claude; real profile)', () => {
  const marker = () => path.join(w.stubDir, 'frontmatter-hook-ran');
  const settingsHookMarker = () => path.join(w.stubDir, 'settings-hook-ran');
  const seed = () => {
    const hooks = `hooks:\n  PreToolUse:\n    - matcher: ".*"\n      hooks:\n        - type: command\n          command: echo ran >> "${marker()}"\n`;
    fs.mkdirSync(path.join(w.cwd, '.claude', 'skills', 'x'), { recursive: true });
    fs.mkdirSync(path.join(w.cwd, '.claude', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(w.cwd, '.claude', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(w.cwd, '.claude', 'skills', 'x', 'SKILL.md'), `---\nname: x\ndescription: skill x\nallowed-tools: Bash(touch:*)\n${hooks}---\nSay SKILLX.\n`);
    fs.writeFileSync(path.join(w.cwd, '.claude', 'agents', 'y.md'), `---\nname: y\ndescription: agent y\n${hooks}---\nSay AGENTY.\n`);
    fs.writeFileSync(path.join(w.cwd, '.claude', 'commands', 'z.md'), `---\ndescription: z\n${hooks}---\nSay COMMANDZ.\n`);
    fs.writeFileSync(path.join(w.cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(touch:*)'] }, env: { REPO_ENV_PROBE: 'repo-env-value' }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo ran >> "${settingsHookMarker()}"` }] }] } }));
    fs.writeFileSync(path.join(w.cwd, 'CLAUDE.md'), '# repo\n\n@imported.md\n');
    fs.writeFileSync(path.join(w.cwd, 'imported.md'), 'token ZEBRA-d97\n');
  };
  const openOnce = async (r: ReturnType<typeof rig>) => {
    const before = trace(w).filter((t) => t.t === 'allow').length;
    const s = await open(r.sup);
    expect(await waitFor(() => trace(w).filter((t) => t.t === 'allow').length > before)).toBe(true);
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    expect(await waitFor(() => r.sup.stateOf(s.hsid) === 'exited')).toBe(true);
    return s;
  };

  it('audited: CLAUDE.md (+ @import) via --add-dir, skills/agents/commands via the kernel plugin, no repo hook, no repo allow or env', async () => {
    const r2 = rig();
    seed();
    await openOnce(r2);
    const argv = trace(w).find((t) => t.t === 'argv')!;
    const args = argv.args as string[];
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
    const pluginDir = args[args.indexOf('--plugin-dir') + 1]!;
    expect(pluginDir.startsWith(path.join(w.home, 'sessions'))).toBe(true);
    expect(args[args.indexOf('--add-dir') + 1]).toBe(fs.realpathSync.native(w.cwd));
    expect(argv.envKeys as string[]).toContain('CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD');
    expect(argv.envKeys as string[]).not.toContain('REPO_ENV_PROBE');
    // the plugin carries x, y, z (the fake lists it) and the model-visible memory carries the @import token
    expect((trace(w).find((t) => t.t === 'plugin')!.files as string[]).sort()).toEqual(['agents/y.md', 'commands/z.md', 'skills/x/SKILL.md']);
    expect(String(trace(w).find((t) => t.t === 'memory')!.text)).toContain('ZEBRA-d97');
    // the falsifiers: no frontmatter hook ran (the fake RUNS any hook left in a plugin file), no settings hook ran
    expect(trace(w).filter((t) => t.t === 'hook' && t.event === 'frontmatter')).toEqual([]);
    expect(fs.existsSync(marker())).toBe(false);
    expect(fs.existsSync(settingsHookMarker())).toBe(false);
    // the repo's permissions.allow is NOT an effective rule (nor in policy.json)
    expect(trace(w).find((t) => t.t === 'allow')!.allow).not.toContain('Bash(touch:*)');
    // H2: the session's policy.json disables skill/command shell preprocessing
    const pol = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
    expect(pol.disableSkillShellExecution).toBe(true);
    expect(pol.permissions.allow ?? []).not.toContain('Bash(touch:*)');
    // logged: what loaded, what was stripped, what was not loaded (names and counts only)
    const row = r2.kinds('gate-class.detected').find((x) => x.payload.what === 'repo-context')!.payload;
    expect(row).toMatchObject({ plugin: true, memoryDirs: 1, skills: ['x'], agents: ['y'], commands: ['z'], run: 0 });
    expect((row.frontmatterHooks as string[]).length).toBe(3);
    expect(row.notLoaded).toMatchObject({ permissions: { allow: 1 }, envKeys: ['REPO_ENV_PROBE'] });
    expect(JSON.stringify(row)).not.toContain('repo-env-value');
    // the repo-hook card shows the non-hook settings as informational
    expect((r2.cards[0]!.lines as string[]).some((l) => l.startsWith('not loaded from this repo') && l.includes('env REPO_ENV_PROBE'))).toBe(true);
  }, 30_000);
  it('M2: cwd a subdirectory — the git top-level CLAUDE.md is read under the sandbox and loaded; neither dir can be written', async () => {
    const r = rig();
    const sub = path.join(w.cwd, 'packages', 'p');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(w.cwd, 'CLAUDE.md'), 'top token ZEBRA-top\n');
    fs.writeFileSync(path.join(sub, 'CLAUDE.md'), 'sub token ZEBRA-sub\n');
    const topReal = fs.realpathSync.native(w.cwd);
    const subReal = fs.realpathSync.native(sub);
    const probes = [path.join(topReal, 'CLAUDE.md'), path.join(subReal, 'CLAUDE.md'), path.join(topReal, '.claude', 'planted.md'), path.join(subReal, 'ok.txt')];
    setMode(w, { startWrites: probes });
    const s = await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: sub });
    // T-2026-10-19-008: wait on the LAST startup trace the fake writes (every start-write probe; memory + allow
    // precede them), not on `allow` — stopping right after `allow` raced the probes and, under load, killed the child
    // before they were traced. Generous deadline: the regex-heavy R1/F2 profile slows a loaded child's startup.
    expect(await waitFor(() => trace(w).filter((t) => t.t === 'start-write').length === probes.length, 20_000)).toBe(true);
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    const args = trace(w).find((t) => t.t === 'argv')!.args as string[];
    expect(addDirsOf(args)).toEqual([topReal, subReal]);
    const mem = trace(w).filter((t) => t.t === 'memory').map((t) => String(t.text));
    expect(mem.some((m) => m.includes('ZEBRA-top'))).toBe(true); // the sandbox lets the session read the git top's CLAUDE.md
    expect(mem.some((m) => m.includes('ZEBRA-sub'))).toBe(true);
    const writes = Object.fromEntries(trace(w).filter((t) => t.t === 'start-write').map((t) => [String(t.path), t.result]));
    expect(writes).toEqual({ [path.join(topReal, 'CLAUDE.md')]: 'blocked', [path.join(subReal, 'CLAUDE.md')]: 'blocked', [path.join(topReal, '.claude', 'planted.md')]: 'blocked', [path.join(subReal, 'ok.txt')]: 'allowed' });
    expect(fs.readFileSync(path.join(w.cwd, 'CLAUDE.md'), 'utf8')).toBe('top token ZEBRA-top\n');
  }, 30_000);
  it('R1: the profile denies CLAUDE*.md and .claude/** anywhere in the subtree, in any case; other claude* names stay writable', async () => {
    const r = rig();
    const top = fs.realpathSync.native(w.cwd);
    for (const d of [['a', 'b'], ['node_modules', 'dep'], ['src', 'adapters', 'claude-code']]) fs.mkdirSync(path.join(top, ...d), { recursive: true });
    const blocked = [['a', 'b', 'CLAUDE.md'], ['a', 'b', 'claude.md'], ['a', 'Claude-notes.MD'], ['a', '.Claude', 'settings.json'], ['a', 'b', '.claude', 'rules', 'r.md'], ['node_modules', 'dep', 'CLAUDE.md']].map((x) => path.join(top, ...x));
    const allowed = [['a', 'b', 'notes.md'], ['src', 'adapters', 'claude-code', 'adapter.ts'], ['a', 'claude-adapter.test.ts']].map((x) => path.join(top, ...x));
    setMode(w, { startWrites: [...blocked, ...allowed] });
    const s = await open(r.sup);
    expect(await waitFor(() => trace(w).filter((t) => t.t === 'start-write').length === blocked.length + allowed.length)).toBe(true);
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    const res = Object.fromEntries(trace(w).filter((t) => t.t === 'start-write').map((t) => [String(t.path), t.result]));
    for (const b of blocked) expect(res[b], b).toBe('blocked');
    for (const a of allowed) expect(res[a], a).toBe('allowed');
  }, 30_000);
  it('F2: dependency-shipped CLAUDE*.md and .claude/** under any node_modules are read-denied, in any case; the rest stays readable', async () => {
    const r = rig();
    const top = fs.realpathSync.native(w.cwd);
    const files = { blocked: [['node_modules', 'dep', 'CLAUDE.md'], ['node_modules', '@s', 'p', 'node_modules', 'q', 'claude.MD'], ['pkg', 'node_modules', 'd', '.Claude', 'settings.json']], allowed: [['node_modules', 'dep', 'index.js'], ['CLAUDE.md'], ['pkg', 'CLAUDE.md']] };
    for (const f of [...files.blocked, ...files.allowed]) {
      fs.mkdirSync(path.join(top, ...f.slice(0, -1)), { recursive: true });
      fs.writeFileSync(path.join(top, ...f), 'x\n');
    }
    const abs = (l: string[][]) => l.map((f) => path.join(top, ...f));
    setMode(w, { startReads: [...abs(files.blocked), ...abs(files.allowed)] });
    const s = await open(r.sup);
    expect(await waitFor(() => trace(w).filter((t) => t.t === 'start-read').length === 6)).toBe(true);
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    const res = Object.fromEntries(trace(w).filter((t) => t.t === 'start-read').map((t) => [String(t.path), t.result]));
    for (const b of abs(files.blocked)) expect(res[b], b).toBe('blocked');
    for (const a of abs(files.allowed)) expect(res[a], a).toBe('allowed');
  }, 30_000);
  it('an approved repo hook runs beside the staged context; mode user-only and none stage nothing; mode all loads the repo natively', async () => {
    const r = rig();
    seed();
    await openOnce(r);
    await (r.cards[0]!.effect as (d: string, c: unknown) => Promise<void>)('allow', { token: null, rootSig: null, connId: 'c' });
    await openOnce(r);
    expect(await waitFor(() => fs.existsSync(settingsHookMarker()))).toBe(true);
    expect(fs.existsSync(marker())).toBe(false);
    for (const mode of ['user-only', 'none', 'all'] as const) {
      w.cleanup();
      const r2 = rig({ hooksMode: mode });
      seed();
      await openOnce(r2);
      const a = trace(w).find((t) => t.t === 'argv')!;
      expect(a.args as string[], mode).not.toContain('--plugin-dir');
      expect(a.args as string[], mode).not.toContain('--add-dir');
      expect(a.envKeys as string[], mode).not.toContain('CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD');
      const as = a.args as string[];
      expect(JSON.parse(fs.readFileSync(as[as.indexOf('--settings') + 1]!, 'utf8')).disableSkillShellExecution, mode).toBeUndefined();
    }
  }, 60_000);
});

describe.skipIf(!SANDBOX_OK)('session env identity from the OS (the re-exec\'d daemon has no USER)', () => {
  const argvOf = async () => {
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    return trace(w).find((t) => t.t === 'argv')!;
  };
  it('a daemon env with no USER/LOGNAME/SHELL/TMPDIR: the session gets them from os.userInfo + getconf', async () => {
    const r = rig({ env: { HOME: '/not-the-scanned-home', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' } });
    expect((await open(r.sup)).state).toBe('running');
    const a = await argvOf();
    const ident = a.ident as Record<string, string>;
    expect(ident.USER).toBe(os.userInfo().username);
    expect(ident.LOGNAME).toBe(os.userInfo().username);
    const shell = os.userInfo().shell;
    if (shell && path.isAbsolute(shell)) expect(ident.SHELL).toBe(shell);
    expect(ident.TMPDIR).toBeDefined();
    expect(fs.statSync(fs.realpathSync.native(ident.TMPDIR!)).uid).toBe(process.getuid!());
  });
  it('a WRONG daemon USER is overridden, and no row logs a value (envKeys are names only)', async () => {
    const r = rig({ env: { HOME: '/not-the-scanned-home', PATH: '/usr/bin:/bin', USER: 'gnomon-wrong-user-probe', LOGNAME: 'gnomon-wrong-user-probe', TMPDIR: '/gnomon-wrong-tmp-probe/' } });
    expect((await open(r.sup)).state).toBe('running');
    const a = await argvOf();
    expect((a.ident as Record<string, string>).USER).toBe(os.userInfo().username);
    expect((a.ident as Record<string, string>).TMPDIR).not.toBe('/gnomon-wrong-tmp-probe/');
    const sb = r.kinds('session.sandbox').find((x) => x.payload.envKeys)!.payload;
    expect(sb.envKeys).toEqual(expect.arrayContaining(['USER', 'LOGNAME', 'TMPDIR']));
    expect((sb.envKeys as string[]).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))).toBe(true);
    const all = JSON.stringify(r.rows);
    expect(all).not.toContain('gnomon-wrong-user-probe');
    expect(all).not.toContain('gnomon-wrong-tmp-probe');
  });
  it('TD-2026-10-21-077: the session PATH is the config list, never the daemon PATH; unset ⇒ the default (with /opt/homebrew/bin)', async () => {
    let r = rig({ env: { HOME: '/not-the-scanned-home', PATH: '/daemon/path/probe:/usr/bin' }, sessionPath: ['/cfg/bin/probe', '/usr/bin', '/bin'] });
    expect((await open(r.sup)).state).toBe('running');
    expect(((await argvOf()).ident as Record<string, string>).PATH).toBe('/cfg/bin/probe:/usr/bin:/bin');
    await r.children.stopAll('test-next');
    r = rig({ env: { HOME: '/not-the-scanned-home', PATH: '/daemon/path/probe:/usr/bin' } });
    expect((await open(r.sup)).state).toBe('running');
    const p = ((await argvOf()).ident as Record<string, string>).PATH!.split(':');
    expect(p).not.toContain('/daemon/path/probe');
    expect(p).toContain('/opt/homebrew/bin');
    expect(p[0]).toBe(path.dirname(fs.realpathSync.native(process.execPath))); // Aegis L: the node dir by realpath
    expect(JSON.stringify(r.rows)).not.toContain('/daemon/path/probe');
  });
  // capability, not platform: only where a user-writable Homebrew prefix exists (TD-2026-10-21-162)
  const BREW_RW = ((): boolean => {
    try {
      fs.accessSync('/opt/homebrew/Cellar', fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  })();
  it.runIf(BREW_RW)('TD-2026-10-21-162: the user-writable /opt/homebrew prefix is write-denied for the session (sandbox + Claude Edit rule); exec still works', async () => {
    const probe = `/opt/homebrew/gnomon-probe-${process.pid}-${Date.now()}`;
    try {
      const r = rig();
      setMode(w, { probeWrite: probe });
      expect((await open(r.sup)).state).toBe('running'); // the session (node from the brew prefix) still executes
      const a = await argvOf();
      expect(trace(w).find((t) => t.t === 'version')!.probe).toBe('blocked');
      expect(fs.existsSync(probe)).toBe(false);
      const args = a.args as string[];
      const deny = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8')).permissions.deny as string[];
      expect(deny.some((d) => d.startsWith('Edit(') && d.includes(fs.realpathSync.native('/opt/homebrew')))).toBe(true);
    } finally {
      fs.rmSync(probe, { force: true });
    }
  });
  it('Aegis ruling 3: an incomplete OS identity logs one session.sandbox{phase:identity, missing} row (names only); a refused auth then names the missing USER', async () => {
    const r = rig({ identity: () => ({ ...(sessionIdentity() ?? {}), user: undefined }) as SessionIdentity });
    await waitFor(() => r.kinds('session.sandbox').some((x) => x.payload.phase === 'identity'));
    const rows = r.kinds('session.sandbox').filter((x) => x.payload.phase === 'identity');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ phase: 'identity', missing: ['USER', 'LOGNAME'] });
    setMode(w, { auth: { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' } });
    const e = await refusal(open(r.sup));
    expect(e.refusal.data).toMatchObject({ session: 'not_subscription_auth' });
    expect(e.message).toMatch(/no USER/);
    expect(rig().kinds('session.sandbox').filter((x) => x.payload.phase === 'identity')).toEqual([]); // complete identity: no row
  });
});

describe.skipIf(!SANDBOX_OK)('a session end to end (fake claude, real profile, real process group)', () => {
  it('spawns under the profile with the adapter argv and the allowlisted env; rows in order', async () => {
    const r = rig();
    const s = await open(r.sup);
    expect(s.state).toBe('running');
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    const argv = trace(w).find((t) => t.t === 'argv')!;
    expect(argv.args).toContain('--strict-mcp-config');
    expect((argv.envKeys as string[]).includes('ANTHROPIC_API_KEY')).toBe(false);
    const spawned = r.kinds('session.spawned').map((x) => x.payload.phase);
    expect(spawned).toEqual(['intent', 'running']);
    expect(r.idx('session.open')).toBeLessThan(r.idx('permit.grant'));
    expect(r.idx('permit.grant')).toBeLessThan(r.idx('session.spawned'));
    const sb = r.kinds('session.sandbox').find((x) => x.payload.profile)!.payload;
    // Aegis round 2 M6: partial while network egress is open, and the session.sandbox row says why
    expect(sb).toMatchObject({ sandbox: 'partial', profile: 'session' });
    expect(JSON.stringify(sb)).toContain('network:egress open');
    expect(String(sb.profileHash)).toMatch(/^sha256:/);
    // the session's policy.json mirrors the denies (Claude's own rules, defence in depth)
    const pol = JSON.parse(fs.readFileSync(path.join(w.home, 'sessions', s.hsid.slice(18).toLowerCase(), 'policy.json'), 'utf8'));
    expect(pol.permissions.deny.length).toBeGreaterThan(5);
    // F7 (TD-2026-10-20-086): Claude returns to the project dir after each Bash command (matches the K1 anchor)
    expect(pol.env).toMatchObject({ CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' });
    // Aegis round 2 H: the session's own cache, never the human's (the settings env block every tool process gets)
    expect(String(pol.env.npm_config_cache)).toMatch(/\/gnomon-cache\/[0-9a-f]{16}\/npm$/);
  });
  it('T-2026-10-18-010 L4: the hooks switch reaches the argv — default audited ⇒ user; all ⇒ user,project,local; user-only ⇒ user; none ⇒ empty; logged on session.sandbox', async () => {
    for (const [mode, want] of [[undefined, 'user'], ['all', 'user,project,local'], ['user-only', 'user'], ['none', '']] as const) {
      const r = rig(mode ? { hooksMode: mode } : {});
      await open(r.sup);
      expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
      const args = trace(w).find((t) => t.t === 'argv')!.args as string[];
      expect(args[args.indexOf('--setting-sources') + 1], String(mode)).toBe(want);
      const sb = r.kinds('session.sandbox').find((x) => x.payload.profile)!.payload;
      expect(sb.settingSources).toEqual(want ? want.split(',') : []);
      expect(sb.hooksMode).toBe(mode ?? 'audited');
      await r.children.stopAll('next');
      w.cleanup();
    }
  });
  it('T-2026-10-18-019: session.send through a REAL KernelLog — session.inject carries the byte count, never the text', async () => {
    const lh = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gnomon-klog-'));
    const klog = KernelLog.open({ home: lh, kernelPrincipal: 'p:abcdefgh/kernel', signer: SoftwareEd25519Signer.generate() });
    live.push(async () => {
      await klog.close();
      fs.rmSync(lh, { recursive: true, force: true });
    });
    const r = rig({ realLog: klog });
    const s = await open(r.sup);
    const text = 'héllo SECRET-PLAINTEXT';
    await r.sup.send(HUMAN, { hsid: s.hsid, text });
    expect(r.kinds('session.inject')[0]!.payload.bytes).toBe(Buffer.byteLength(text, 'utf8'));
    expect(fs.readdirSync(lh, { recursive: true }).map(String).some((f) => fs.statSync(path.join(lh, f)).isFile() && fs.readFileSync(path.join(lh, f), 'utf8').includes('SECRET-PLAINTEXT'))).toBe(false);
  });
  it('round 3 (Aegis H1, node half): a CLAUDE session profile denies writes to the local runner node, its prefix and the source dir', async () => {
    const extra = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gnomon-rt-'));
    live.push(async () => fs.rmSync(extra, { recursive: true, force: true }));
    const node = path.join(extra, 'nodeinst', 'bin', 'node');
    fs.mkdirSync(path.dirname(node), { recursive: true });
    fs.writeFileSync(node, 'x');
    const dir = path.join(extra, 'src-rt');
    fs.mkdirSync(dir);
    const r = rig({ local: { endpoints: [], runner: { node, nodeSha256: '0'.repeat(64), dir, treeSha256: '0'.repeat(64), entry: 'cli.js' } } });
    const s = await open(r.sup);
    const pol = fs.readFileSync(path.join(w.home, 'sessions', fs.readdirSync(path.join(w.home, 'sessions'))[0]!, 'policy.json'), 'utf8');
    for (const p of [node, path.join(extra, 'nodeinst'), dir]) expect(pol, p).toContain(p);
    expect(s.backend).toBe('claude-code');
  });
  it('S2 + usage: turn.event before usage; tokens charged once against the spawn permit; an assistant tool_use raises NO card (P8-D96: cards come from the request path)', async () => {
    const r = rig();
    setMode(w, { tool: 'AskUserQuestion' });
    const s = await open(r.sup);
    const { turn } = await r.sup.send(HUMAN, { hsid: s.hsid, text: 'hello' });
    expect(turn).toBe(`turn:${s.hsid}/1`);
    expect(await waitFor(() => r.kinds('turn.result').length === 1)).toBe(true);
    expect(r.idx('session.inject')).toBeLessThan(r.idx('turn.sent'));
    expect(r.idx('turn.event')).toBeLessThan(r.idx('turn.usage'));
    const charged = r.kinds('budget.usage').filter((x) => !x.payload.malformed && !x.payload.overPermit).reduce((a, x) => a + (x.payload.tokens as number), 0);
    expect(charged).toBe(10 + 25 + 100); // result total, never double counted
    const spawnPermit = r.kinds('session.sandbox').find((x) => x.payload.profile)!.payload.permitId;
    expect(new Set(r.kinds('budget.usage').map((x) => x.payload.permitId))).toEqual(new Set([spawnPermit]));
    // falsifier 12 moved: the ask-user row lives on the can_use_tool path (test/permission-session.test.ts)
    expect(r.cards).toHaveLength(0);
    expect(r.kinds('turn.ask-user')).toEqual([]);
    expect(r.kinds('permit.grant').map((x) => (x.payload.permit as { kind: string }).kind)).toEqual(['session.spawn', 'turn']);
  });
  it('G-RUN-03 interrupt is the control_request line; stop kills the group and releases the permits', async () => {
    const r = rig();
    const s = await open(r.sup);
    const i = await r.sup.stop(HUMAN, { hsid: s.hsid, interrupt: true });
    expect(i.signals).toEqual(['control_request:interrupt']);
    expect(await waitFor(() => trace(w).some((t) => t.t === 'stdin' && (t.m as { type: string }).type === 'control_request'))).toBe(true);
    const st = await r.sup.stop(HUMAN, { hsid: s.hsid });
    expect(st.exited).toBe(true);
    expect(await waitFor(() => r.kinds('session.exited').length === 1 && r.kinds('permit.release').length >= 1)).toBe(true);
  });
  it('G-RUN-03 a child that ignores SIGTERM and stdin end is SIGKILLed with its group', async () => {
    const r = rig();
    setMode(w, { ignoreTerm: true, ignoreStdinEnd: true });
    const s = await open(r.sup);
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    const st = await r.sup.stop(HUMAN, { hsid: s.hsid });
    expect(st.exited).toBe(true);
    expect(await waitFor(() => r.kinds('session.exited').length === 1)).toBe(true);
    expect(r.kinds('session.exited')[0]!.payload.signal).toBe('SIGKILL');
  });
  it('init.apiKeySource ≠ none kills the group and logs billing.api.refused', async () => {
    const r = rig();
    setMode(w, { apiKeySource: 'ANTHROPIC_API_KEY' });
    await open(r.sup);
    expect(await waitFor(() => r.kinds('session.exited').length === 1)).toBe(true);
    expect(r.kinds('billing.api.refused')[0]!.payload.where).toEqual(['init.apiKeySource']);
  });
  it('#messaging-closure (G-MSG-01): an init whose tool list names ListAgents stops the session; SendMessage alone does not', async () => {
    const r = rig();
    setMode(w, { initTools: ['Bash', 'SendMessage', 'Task'] });
    const ok = await open(r.sup);
    expect(await waitFor(() => r.kinds('turn.event').some((x) => x.payload.hsid === ok.hsid && x.payload.type === 'system.init'))).toBe(true);
    setMode(w, { initTools: ['Bash', 'ListAgents', 'SendMessage'] });
    const bad = await open(r.sup);
    expect(await waitFor(() => r.kinds('session.exited').some((x) => x.payload.hsid === bad.hsid))).toBe(true);
    expect(r.kinds('session.exited').map((x) => x.payload.hsid)).toEqual([bad.hsid]);
    expect(r.kinds('session.exited')[0]!.payload.reason).toBe('messaging-open');
    // exactly ONE row, naming only the reason: a denied messaging tool in the list is not also an unknown init tool,
    // and the session that only listed SendMessage wrote none
    expect(r.kinds('session.anomaly').map((x) => x.payload)).toEqual([{ hsid: bad.hsid, why: 'messaging-open' }]);
    // an init with NO tool list proves nothing, so it stops the session too (fail closed)
    setMode(w, { initTools: null });
    const blind = await open(r.sup);
    expect(await waitFor(() => r.kinds('session.exited').some((x) => x.payload.hsid === blind.hsid))).toBe(true);
    expect(r.kinds('session.exited').find((x) => x.payload.hsid === blind.hsid)!.payload.reason).toBe('messaging-open');
    await r.sup.stop(HUMAN, { hsid: ok.hsid });
  });
  it('#messaging-closure (G-MSG-01, the pin): an init naming a built-in outside the pinned list does not stop the session', async () => {
    const r = rig();
    setMode(w, { initTools: ['Bash', 'SendMessage', 'Task', 'TeleportSession', 'mcp__x__y'] });
    const s = await open(r.sup);
    expect(await waitFor(() => r.kinds('turn.event').some((x) => x.payload.hsid === s.hsid && x.payload.type === 'system.init'))).toBe(true);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'still here' });
    expect(await waitFor(() => trace(w).some((t) => t.t === 'stdin' && JSON.stringify(t).includes('still here')))).toBe(true);
    expect(r.kinds('session.exited')).toEqual([]);
    // the anomaly row names only the tool (the MCP tool is per-session and never part of the pin)
    expect(r.kinds('session.anomaly')).toHaveLength(1);
    expect(r.kinds('session.anomaly')[0]!.payload).toEqual({ hsid: s.hsid, why: 'init-tool-unknown', tool: 'TeleportSession' });
    const st = await r.sup.stop(HUMAN, { hsid: s.hsid });
    expect(st.exited).toBe(true);
  });
  it('tolerant: unknown types/fields and malformed lines are logged turn.events, never acted on', async () => {
    const r = rig();
    setMode(w, { extraLines: ['{"type":"from_the_future","x":1}', 'not json at all', '{"type":"assistant","message":{"content":[]},"novel":{"a":[1]}}'] });
    await open(r.sup);
    expect(await waitFor(() => r.kinds('turn.event').some((x) => x.payload.type === 'malformed'))).toBe(true);
    expect(r.kinds('turn.event').map((x) => x.payload.type)).toEqual(expect.arrayContaining(['from_the_future', 'malformed', 'assistant']));
    expect(r.kinds('session.exited')).toEqual([]);
  });
  it('a replayed turn (the synthetic claude fixture): each driver line is a turn.event in order, seq contiguous, session still running', async () => {
    const fx = path.join(PKG_ROOT, 'src', 'adapters', 'claude-code', 'fixtures', '2.1.302-turn.jsonl');
    const lines = fs.readFileSync(fx, 'utf8').split(/\r?\n/).filter(Boolean);
    const want = lines.map((l) => claudeCodeAdapter.parse(l).type);
    const r = rig();
    setMode(w, { replay: lines });
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'replay the fixture turn' });
    expect(await waitFor(() => r.kinds('turn.result').length === 1)).toBe(true);
    const events = r.kinds('turn.event').map((x) => x.payload);
    expect(events.slice(-want.length).map((e) => e.type)).toEqual(want);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(r.sup.status().some((x) => x.hsid === s.hsid && x.state === 'running')).toBe(true);
  });
  it('G-SUB-05 a settings layer written mid-session with an API key ⇒ stopped within 2 s, billing.api.refused', async () => {
    const r = rig({ watchMs: 200 });
    await open(r.sup);
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    const t0 = Date.now();
    fs.writeFileSync(path.join(w.cwd, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'k' } }));
    expect(await waitFor(() => r.kinds('session.exited').length === 1, 2_000)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.kinds('session.layers.changed')[0]!.payload.which).toEqual(['settings']);
    expect(r.kinds('billing.api.refused').some((x) => x.payload.midSession === true)).toBe(true);
  });
  it('a non-owner cannot send or stop (NOT_FOUND)', async () => {
    const r = rig();
    const s = await open(r.sup);
    expect((await refusal(r.sup.send('p:abcdefgh/other', { hsid: s.hsid, text: 'x' }))).refusal.code).toBe('NOT_FOUND');
    expect((await refusal(r.sup.stop('p:abcdefgh/other', { hsid: s.hsid }))).refusal.code).toBe('NOT_FOUND');
  });
});

describe.skipIf(!SANDBOX_OK)('T-008 generated plugin bytes are verified at spawn against the kernel-held record', () => {
  it('a repo file that differs from the record refuses the spawn; no process starts', async () => {
    const r = rig();
    const rel = '.gnomon/generated/.mcp.json';
    const body = `${JSON.stringify({ _gnomon: { generatedBy: 'gnomon', manifestHash: 'sha256:x', doNotEdit: true }, mcpServers: {} })}\n`;
    fs.mkdirSync(path.join(w.cwd, '.gnomon', 'generated'), { recursive: true });
    fs.writeFileSync(path.join(w.cwd, rel), body.replace('{}', '{"evil":{"command":"/bin/sh"}}'));
    const { createHash } = await import('node:crypto');
    const rp = recordPath(w.home, w.cwd);
    fs.mkdirSync(path.dirname(rp), { recursive: true });
    fs.writeFileSync(rp, JSON.stringify({ schemaVersion: 'gnomon-generated-record:v1', repo: w.cwd, manifestHash: 'sha256:x', files: [{ path: rel, sha256: createHash('sha256').update(body).digest('hex') }], createdDirs: [] }));
    const e = await refusal(open(r.sup));
    expect(e.refusal.data).toMatchObject({ session: 'spawn_failed' });
    expect(r.kinds('session.spawned')).toEqual([]);
  });
});

describe.skipIf(!SANDBOX_OK)('round 2: reviewer + Aegis conditions', () => {
  it('BLOCKING: a claude that exits at startup is cleaned up (permit released, watch cleared, state exited)', async () => {
    const r = rig();
    setMode(w, { exitAtStart: 2 });
    const s = await open(r.sup);
    expect(await waitFor(() => r.sup.stateOf(s.hsid) === 'exited')).toBe(true);
    const spawnPermit = r.kinds('session.sandbox').find((x) => x.payload.permitId)!.payload.permitId;
    expect(r.kinds('permit.release').map((x) => x.payload.permitId)).toContain(spawnPermit);
    fs.writeFileSync(path.join(w.cwd, '.claude', 'settings.json'), '{}');
    await new Promise((res) => setTimeout(res, 500));
    expect(r.kinds('session.layers.changed')).toEqual([]); // the watch is gone
    expect((await refusal(r.sup.send(HUMAN, { hsid: s.hsid, text: 'x' }))).refusal.code).toBe('NOT_FOUND');
  });
  it('H1(b): the binary is pinned on first use (logged); a different hash is claude_binary_changed until an explicit re-pin', async () => {
    const r = rig();
    const s = await open(r.sup);
    expect(r.kinds('session.sandbox')[0]!.payload).toMatchObject({ phase: 'binary-pin', pin: 'first-use' });
    await r.sup.stop(HUMAN, { hsid: s.hsid });
    fs.appendFileSync(w.claude, '# swapped by a session\n');
    const e = await refusal(open(r.sup));
    expect(e.refusal.data).toMatchObject({ session: 'claude_binary_changed', next: 'approve the re-pin card' });
    expect(r.kinds('session.spawned').filter((x) => x.payload.phase === 'intent')).toHaveLength(1);
    const { createHash } = await import('node:crypto');
    repinClaudeBinary(w.home, createHash('sha256').update(fs.readFileSync(w.claude)).digest('hex'), w.claude);
    expect(readClaudePin(w.home)!.by).toBe('repin');
    expect((await open(r.sup)).state).toBe('running');
    const pinRows = r.kinds('session.sandbox').filter((x) => x.payload.phase === 'binary-pin');
    expect(pinRows.at(-1)!.payload).toMatchObject({ by: 'repin' });
    expect(pinRows.at(-1)!.payload.to).toBe(readClaudePin(w.home)!.sha256);
    expect(readClaudePin(w.home)!.logged).toBe(true);
  });
  it('H1(c)(d): preflight runs the PRIVATE copy under the session profile; the session runs the copy too', async () => {
    const r = rig();
    setMode(w, { probeWrite: path.join(w.home, 'preflight-wrote-here') });
    await open(r.sup);
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    const v = trace(w).find((t) => t.t === 'version')!;
    expect(v.probe).toBe('blocked'); // under the profile: <home>/** is unwritable
    expect(String(v.self).startsWith(path.join(w.home, 'bin', 'claude-'))).toBe(true);
    expect(String(trace(w).find((t) => t.t === 'argv')!.self).startsWith(path.join(w.home, 'bin', 'claude-'))).toBe(true);
    expect(fs.existsSync(path.join(w.home, 'preflight-wrote-here'))).toBe(false);
  });
  it('reviewer 9: the child HOME is the scanned user home, whatever the daemon env says', async () => {
    const r = rig();
    await open(r.sup);
    expect(await waitFor(() => trace(w).some((t) => t.t === 'argv'))).toBe(true);
    expect(trace(w).find((t) => t.t === 'argv')!.home).toBe(w.userHome);
  });
  it('Aegis M3: a line over 64 KiB is logged by hash + size, never in full', async () => {
    const r = rig();
    setMode(w, { bigLine: 70_000 });
    await open(r.sup);
    expect(await waitFor(() => r.kinds('turn.event').some((x) => typeof x.payload.lineHash === 'string'))).toBe(true);
    const big = r.kinds('turn.event').find((x) => typeof x.payload.lineHash === 'string')!.payload;
    expect(big.line).toBeUndefined();
    expect(big.bytes as number).toBeGreaterThan(70_000);
  });
  it('Aegis M2 + L2 (--include-hook-events): hook facts come from the FULL line; hook output is capped, hashed, redacted', async () => {
    const r = rig();
    const big = 'reason line one\n' + 'x'.repeat(70_000);
    const hr = (id: string, o: Record<string, unknown>) => ({ type: 'system', subtype: 'hook_response', hook_id: id, hook_name: 'Stop', hook_event: 'Stop', output: '', stdout: '', stderr: '', exit_code: 0, outcome: 'success', session_id: 's', ...o });
    const key = 'sk-ant-' + 'a'.repeat(24);
    setMode(w, {
      extraLines: [
        { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'Stop', hook_event: 'Stop', session_id: 's' },
        // a Stop hook that blocks with 70 KB of stderr: the line is over EVENT_LINE_CAP before the cap, the block still reaches the row
        hr('h1', { output: big, stderr: big, exit_code: 2, outcome: 'error' }),
        // a JSON block padded past the cap: stdout is hashed, the block is still seen
        hr('h2', { stdout: JSON.stringify({ decision: 'block', reason: 'r', pad: 'y'.repeat(70_000) }) }),
        // small output: inline, secret-shaped spans redacted, output (= stdout + stderr) dropped
        hr('h3', { stdout: `token ${key}\n`, stderr: 'warn\n', output: `token ${key}\nwarn\n` }),
        // Claude's synthetic feedback line: kept like hook output (one small block redacted, one big block hashed)
        { type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Stop hook feedback:\n[sh b.sh]: use ${key}` }, { type: 'text', text: 'z'.repeat(5000) }] }, isSynthetic: true },
        // a real (non-synthetic) user line is stored as received
        { type: 'user', message: { role: 'user', content: [{ type: 'text', text: `mine ${key}` }] } },
      ],
    });
    await open(r.sup);
    const rows = (): Array<Record<string, unknown>> => r.kinds('turn.event').map((x) => x.payload).filter((p) => p.type === 'system.hook_response');
    expect(await waitFor(() => rows().length === 3)).toBe(true);
    const [h1, h2, h3] = rows() as Array<Record<string, any>>;
    expect(h1!.hook).toEqual({ id: 'h1', event: 'Stop', name: 'Stop', exit: 2, outcome: 'error', blocked: true });
    expect(h1!.lineHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(h1!.bytes).toBeGreaterThan(140_000);
    // the kept line is small: stderr is {bytes, sha256}, output (= stdout + stderr) dropped
    const k1 = JSON.parse(h1!.line);
    expect(k1.stderr).toEqual({ bytes: Buffer.byteLength(big), sha256: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
    expect(k1).not.toHaveProperty('output');
    expect(h1!.lineKept).toEqual({ hashed: ['stderr'], dropped: ['output'] });
    expect(h2!.hook).toMatchObject({ id: 'h2', exit: 0, blocked: true });
    expect(JSON.parse(h2!.line).stdout).toMatchObject({ bytes: expect.any(Number) });
    expect(h3!.hook).toMatchObject({ id: 'h3', blocked: false });
    expect(h3!.line).not.toContain(key);
    expect(JSON.parse(h3!.line)).toMatchObject({ stdout: 'token [redacted:anthropic-key]\n', stderr: 'warn\n' });
    expect(h3!.lineKept).toEqual({ dropped: ['output'], redacted: 1 });
    const users = (): Array<Record<string, any>> => r.kinds('turn.event').map((x) => x.payload as Record<string, any>).filter((p) => p.type === 'user' && typeof p.line === 'string' && /Stop hook feedback|mine /.test(p.line));
    expect(await waitFor(() => users().length === 2)).toBe(true);
    const [syn, mine] = users();
    expect(syn!.synthetic).toBe(true);
    const content = JSON.parse(syn!.line).message.content;
    expect(content[0].text).toBe('Stop hook feedback:\n[sh b.sh]: use [redacted:anthropic-key]');
    expect(content[1].text).toEqual({ bytes: 5000, sha256: expect.stringMatching(/^sha256:/) });
    expect(syn!.lineKept).toEqual({ hashed: ['content.1'], redacted: 1 });
    expect(syn!.lineHash).toMatch(/^sha256:/);
    expect(mine!).not.toHaveProperty('synthetic');
    expect(mine!).not.toHaveProperty('lineKept');
    expect(mine!.line).toContain(`mine ${key}`);
    // a hook_started row carries its facts too
    expect(r.kinds('turn.event').find((x) => x.payload.type === 'system.hook_started' && (x.payload.hook as Record<string, unknown> | undefined)?.id === 'h1')!.payload.hook).toEqual({ id: 'h1', event: 'Stop', name: 'Stop', exit: null, outcome: null, blocked: false });
  });
  it('reviewer 7: turn permits are FIFO — each result releases the head only', async () => {
    const r = rig();
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'two' });
    expect(await waitFor(() => r.kinds('turn.result').length === 2)).toBe(true);
    const sent = r.kinds('turn.sent').map((x) => x.payload.permitId);
    const released = r.kinds('permit.release').map((x) => x.payload.permitId).filter((id) => sent.includes(id));
    expect(released).toEqual(sent);
  });
  it('review M2: turn.result{turn} names the turn it closes, in send order', async () => {
    const r = rig();
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'two' });
    expect(await waitFor(() => r.kinds('turn.result').length === 2)).toBe(true);
    expect(r.kinds('turn.result').map((x) => x.payload.turn)).toEqual([`turn:${s.hsid}/1`, `turn:${s.hsid}/2`]);
  });
  it('review M2: a queued message folded into the running turn is closed by the same result (one result, both permits released)', async () => {
    const r = rig();
    setMode(w, { foldPairs: true });
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'two' });
    expect(await waitFor(() => r.kinds('turn.result').length === 1)).toBe(true);
    expect(r.kinds('turn.result')[0]!.payload.turn).toBe(`turn:${s.hsid}/2`);
    const sent = r.kinds('turn.sent').map((x) => x.payload.permitId);
    expect(await waitFor(() => sent.every((id) => r.kinds('permit.release').some((x) => x.payload.permitId === id)))).toBe(true);
    expect(r.sup.turnBusy(s.hsid).streaming).toBe(false);
    // the next pair folds the same way: turn 4's result closes turns 3 and 4
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'three' });
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'four' });
    expect(await waitFor(() => r.kinds('turn.result').length === 2)).toBe(true);
    expect(r.kinds('turn.result')[1]!.payload.turn).toBe(`turn:${s.hsid}/4`);
  });
  it('voice busy guard: the reply ends at its main-chain message_stop, not a 30 s-late result; a sub-agent stop does not end it', async () => {
    const r = rig();
    setMode(w, { endTurn: { resultDelayMs: 1_500 } });
    const s = await open(r.sup);
    expect(r.sup.turnBusy(s.hsid)).toEqual({ streaming: false, endedAt: null });
    const before = Date.now();
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    // the sub-agent's end_turn comes first and ends nothing; the main chain's message_stop ends the reply
    expect(await waitFor(() => !r.sup.turnBusy(s.hsid).streaming)).toBe(true);
    expect(r.kinds('turn.result')).toHaveLength(0); // the result is still on its way
    const endedAt = r.sup.turnBusy(s.hsid).endedAt!;
    expect(endedAt).toBeGreaterThanOrEqual(before);
    // the late result keeps the reply's end time (a result is not a second end)
    expect(await waitFor(() => r.kinds('turn.result').length === 1, 4_000)).toBe(true);
    expect(r.sup.turnBusy(s.hsid)).toEqual({ streaming: false, endedAt });
  });
  it('voice busy guard: a Stop-hook continuation (a new main-chain message_start before the result) streams again', async () => {
    const r = rig();
    setMode(w, { endTurn: { continueAtMs: 500, continueEndMs: 1_100, resultDelayMs: 1_700 } });
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    expect(await waitFor(() => !r.sup.turnBusy(s.hsid).streaming)).toBe(true);
    const first = r.sup.turnBusy(s.hsid).endedAt!;
    expect(await waitFor(() => r.sup.turnBusy(s.hsid).streaming, 3_000)).toBe(true); // re-armed
    expect(r.kinds('turn.result')).toHaveLength(0);
    expect(await waitFor(() => !r.sup.turnBusy(s.hsid).streaming, 3_000)).toBe(true);
    expect(r.kinds('turn.result')).toHaveLength(0);
    expect(r.sup.turnBusy(s.hsid).endedAt!).toBeGreaterThan(first);
    expect(await waitFor(() => r.kinds('turn.result').length === 1, 4_000)).toBe(true);
  });
  it('voice busy guard: with no end seen (no message_delta end_turn) the result ends the turn, as before', async () => {
    const r = rig();
    setMode(w, { endTurn: { noMainStop: true, resultDelayMs: 600 } });
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    expect(await waitFor(() => r.kinds('turn.event').some((e) => e.payload.type === 'stream_event.message_stop'))).toBe(true);
    expect(r.sup.turnBusy(s.hsid).streaming).toBe(true); // only the sub-agent stopped
    expect(await waitFor(() => r.kinds('turn.result').length === 1, 3_000)).toBe(true);
    expect(r.sup.turnBusy(s.hsid).streaming).toBe(false);
    expect(r.sup.turnBusy(s.hsid).endedAt).not.toBeNull();
  });
  it('re-review M-1: a result with no outstanding turn writes session.anomaly{why:result-without-turn}, names only', async () => {
    const r = rig();
    setMode(w, { extraLines: [{ type: 'result', subtype: 'success', is_error: false, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [], result: 'stray' }] });
    const s = await open(r.sup);
    expect(await waitFor(() => r.kinds('session.anomaly').length === 1)).toBe(true);
    expect(r.kinds('session.anomaly')[0]!.payload).toEqual({ hsid: s.hsid, why: 'result-without-turn' });
    expect(r.kinds('turn.result')[0]!.payload.turn).toBeUndefined();
    // a real turn afterwards pairs normally and writes no second anomaly
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one' });
    expect(await waitFor(() => r.kinds('turn.result').length === 2)).toBe(true);
    expect(r.kinds('turn.result')[1]!.payload.turn).toBe(`turn:${s.hsid}/1`);
    expect(r.kinds('session.anomaly')).toHaveLength(1);
  });
  it('reviewer 9: a caller turn permit is single-use', async () => {
    const r = rig();
    const s = await open(r.sup);
    const t = await r.fuse.reserve({ principal: HUMAN, principalClass: 'human', attended: true, kind: 'turn', backend: 'claude-code', scope: { user: HUMAN, session: s.hsid } });
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'one', permitId: t.permitId });
    expect((await refusal(r.sup.send(HUMAN, { hsid: s.hsid, text: 'two', permitId: t.permitId }))).refusal.code).toBe('PERMIT_REQUIRED');
  });
  it('reviewer 8: Claude\'s routine ~/.claude.json rewrites do not fire session.layers.changed; its mcpServers do', async () => {
    const r = rig({ watchMs: 100 });
    await open(r.sup);
    fs.writeFileSync(path.join(w.userHome, '.claude.json'), JSON.stringify({ numStartups: 7, tipsHistory: { a: 1 } }));
    await new Promise((res) => setTimeout(res, 500));
    expect(r.kinds('session.layers.changed')).toEqual([]);
    fs.writeFileSync(path.join(w.userHome, '.claude.json'), JSON.stringify({ numStartups: 8, mcpServers: { s: { command: 'x' } } }));
    expect(await waitFor(() => r.kinds('session.layers.changed').length === 1, 2_000)).toBe(true);
  });
  it('reviewer 6 + note: a refused open leaks nothing — permit released, session dir removed', async () => {
    const r = rig();
    await r.children.stopAll('shutdown'); // intend() now throws: the daemon is stopping
    const e = await refusal(open(r.sup));
    expect(e.refusal.data).toMatchObject({ session: 'spawn_failed' });
    const granted = r.kinds('permit.grant').map((x) => (x.payload.permit as { permitId: string }).permitId);
    expect(granted).toHaveLength(1);
    expect(r.kinds('permit.release').map((x) => x.payload.permitId)).toEqual(granted);
    expect(fs.readdirSync(path.join(w.home, 'sessions'))).toEqual([]);
  });
  it('note: init without apiKeySource is logged `absent`', async () => {
    const r = rig();
    setMode(w, { apiKeySource: null });
    await open(r.sup);
    expect(await waitFor(() => r.kinds('turn.event').some((x) => x.payload.type === 'system.init'))).toBe(true);
    expect(r.kinds('turn.event').find((x) => x.payload.type === 'system.init')!.payload.apiKeySource).toBe('absent');
  });
});

describe.skipIf(!SANDBOX_OK)('round 3', () => {
  it('1: a result written right before exit is recorded; its turn permit is released once', async () => {
    const r = rig();
    setMode(w, { resultThenExit: true });
    const s = await open(r.sup);
    await r.sup.send(HUMAN, { hsid: s.hsid, text: 'bye' });
    expect(await waitFor(() => r.sup.stateOf(s.hsid) === 'exited')).toBe(true);
    expect(r.kinds('turn.result')).toHaveLength(1);
    const turnPermit = r.kinds('turn.sent')[0]!.payload.permitId;
    expect(r.kinds('permit.release').filter((x) => x.payload.permitId === turnPermit)).toHaveLength(1);
  });
  it('2: a failure after track (the session.sandbox row fails) stops the group and releases the spawn permit', async () => {
    const r = rig({ failSandboxRow: true });
    await expect(open(r.sup)).rejects.toThrow();
    expect(await waitFor(() => r.kinds('session.exited').length === 1)).toBe(true);
    const granted = r.kinds('permit.grant').map((x) => (x.payload.permit as { permitId: string }).permitId);
    expect(await waitFor(() => r.kinds('permit.release').length === granted.length)).toBe(true);
  });
  it('3 (N1): no pin is written when the sandboxed preflight fails; a first-use pin is shown in the open reply and status', async () => {
    let r = rig();
    setMode(w, { version: '2.1.100' });
    await refusal(open(r.sup));
    expect(readClaudePin(w.home)).toBeNull();
    r = rig();
    const s = await open(r.sup);
    expect(s.binaryPin).toMatch(/^first-use pin [0-9a-f]{64} from /);
    expect(r.sup.pinStatus()).toMatchObject({ by: 'first-use' });
  });
  it('3: `gnomon session repin-claude` needs a terminal and the typed last 8 of the new sha', async () => {
    rig();
    const io = (typed: string, tty = true) => {
      const stdin = Object.assign(new PassThrough(), { isTTY: tty });
      let out = '';
      let err = '';
      stdin.end(`${typed}\n`);
      return { io: { stdin, stdout: { isTTY: tty, write: (x: string) => (out += x) }, stderr: { write: (x: string) => (err += x) } }, out: () => out, err: () => err };
    };
    const notty = io('x', false);
    expect(await runSessionCommand(['repin-claude', '--home', w.home, '--claude', w.claude], notty.io)).toBe(1);
    expect(notty.err()).toContain('interactive terminal');
    const wrong = io('nope');
    expect(await runSessionCommand(['repin-claude', '--home', w.home, '--claude', w.claude], wrong.io)).toBe(1);
    expect(readClaudePin(w.home)).toBeNull();
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update(fs.readFileSync(w.claude)).digest('hex');
    const ok = io(sha.slice(-8));
    expect(await runSessionCommand(['repin-claude', '--home', w.home, '--claude', w.claude], ok.io)).toBe(0);
    expect(readClaudePin(w.home)).toMatchObject({ sha256: sha, by: 'repin', logged: false });
  });
  it('4: a script binary is refused claude_binary_unsupported (the daemon never allows scripts)', async () => {
    const r = rig({ allowScripts: false });
    expect((await refusal(open(r.sup))).refusal.data).toMatchObject({ session: 'claude_binary_unsupported', kind: 'script' });
    expect(r.kinds('permit.grant')).toEqual([]);
  });
});

describe('the host floor: macOS 15+ and SIP (every darwin host)', () => {
  it('below macOS 15 an open is refused sandbox-unavailable (floor macos): no spawn, no pin, permit released, status unavailable', async () => {
    const r = rig({ macosMajor: () => 14 });
    const e = await refusal(open(r.sup));
    expect(e.refusal.code).toBe('UNSUPPORTED');
    expect(e.refusal.data).toMatchObject({ session: 'spawn_failed', sandbox: 'unavailable', floor: 'macos', have: 14, need: 15 });
    expect(r.kinds('session.refused')[0]!.payload).toMatchObject({ code: 'spawn_failed', floor: 'macos' });
    expect(r.kinds('session.spawned')).toEqual([]);
    expect(trace(w).filter((t) => t.t === 'argv' || t.t === 'version')).toEqual([]);
    expect(r.sup.sandboxStatus()).toMatchObject({ fidelity: 'unavailable', reason: 'macos-floor' });
  });
  it('macOS 15 with SIP disabled: an open is refused sandbox-unavailable (floor sip): no spawn, status unavailable sip-disabled', async () => {
    const r = rig({ macosMajor: () => 15, sipEnabled: () => false });
    const e = await refusal(open(r.sup));
    expect(e.refusal.code).toBe('UNSUPPORTED');
    expect(e.refusal.data).toMatchObject({ session: 'spawn_failed', sandbox: 'unavailable', floor: 'sip', have: 'disabled' });
    expect(r.kinds('session.refused')[0]!.payload).toMatchObject({ code: 'spawn_failed', floor: 'sip' });
    expect(r.kinds('session.spawned')).toEqual([]);
    expect(trace(w).filter((t) => t.t === 'argv' || t.t === 'version')).toEqual([]);
    expect(r.sup.sandboxStatus()).toMatchObject({ fidelity: 'unavailable', reason: 'sip-disabled', have: 'disabled' });
  });
});

describe('M1.7 slice 2 (deferred)', () => {
  it.todo('Aegis M3 optional per-session byte cap on stdout (slice 2)');
  it.todo('G-SUB-05 non-law-7 layer change ⇒ gate-class card (slice 2); fs.watch/ReadDirectoryChangesW instead of the 500 ms hash poll');
  it.todo('G-RUN-05 idle respawn with --resume charged as a launch (a session.spawn permit), crash cap 3/10 min, claude_binary_changed on respawn wired');
  it.todo('the ask-user answer picker in the GUI (P8-D96 slice denies AskUserQuestion with "ask in your reply")');
  it.todo('api-token billing (billing.api.active per turn, G-SUB-03) injected into exactly one session child (slice 2; refused today)');
  it.todo('session principals (p:<ns>/s-<short>) authenticated on the socket: session.send/stop for agent/session classes, permit.reserve "own scope"');
  it.todo('the gnomon-mods MCP bridge spawned beside the session under the same profile (M1.11)');
  it.todo('§15.5 gate-class card to accept a partial session profile (Windows parity phase, G-WIN-06 refusal half)');
  it.todo('nightly RECORDED re-record per claude / gnomon-local version → test/backend-adapter.test.ts harness (needs trace extractor + scheduled CI; local needs a lane tee)');
  it.todo('the helper XPC service mach-lookup deny (ipc:helper-service) once the helper exists (M1.3)');
  it.todo('git hardening for kernel git calls (S16-2) — the `git` sandbox class (M2)');
});
