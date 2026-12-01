/**
 * 8.2.4 D7 (arky-d4-plan §5; spec §3.4.8): the passes a tainted session gets back ONLY at netGuard `on`, and the two
 * egress gaps closed in the same release. Pure: #auto-work's steer, auto pass and card line, #always-rules, the
 * #mod-tool-bridge list rule. The supervisor's first-party read lift and the read clamp are the session tests in
 * net-run-session.test.ts (G-TNT-50).
 *   G-TNT-50 (plan G-TNT-38)  Tier A gnomon_check: steer and auto pass come back only at `on`; arming, failed,
 *            unavailable and absent keep the clamp; the check card drops `check` from its taint line at `on`
 *   G-TNT-51 (plan G-TNT-39)  a git.push Always rule never matches on a tainted session; a bridge tool whose mod holds
 *            network is flagged (the supervisor cards it on a tainted session)
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NetGuardState } from '../src/kernel/supervisor/net-guard.js';
import { inputHash } from '../src/kernel/supervisor/permission.js';
import { RuleBook, type RuleRow } from '../src/kernel/supervisor/rules.js';
import { checkCardLines, WorkCheckVerb, type WorkSession } from '../src/kernel/supervisor/work-check-verb.js';
import { modBridgeTools, type BridgeMod } from '../src/kernel/modhost/mcp-bridge.js';

const K = 'p:abcdefgh/kernel';
const KEY = 'kernel-key';
const REPO = `sha256:${'a'.repeat(64)}`;
const CARD = `card:01J${'1'.padStart(23, '0')}`;
const TAINT = { cause: 'web-fetch', at: '2026-12-01T10:00:00.000Z' };

function repo(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lifts-')));
  fs.mkdirSync(path.join(d, 'test'));
  fs.writeFileSync(path.join(d, 'package.json'), `${JSON.stringify({ name: 'aws', private: true, type: 'module', scripts: { test: 'node --test' } })}\n`);
  fs.writeFileSync(path.join(d, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
  fs.writeFileSync(path.join(d, 'test', 'a.test.mjs'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  return d;
}
const session = (cwd: string, netGuard: NetGuardState | undefined, tainted = true): WorkSession => ({
  hsid: 'hs:01HZZZZZZZZZZZZZZZZZZZZZZZ', principalId: 'p:abcdefgh/s-1', cwd, repoKey: REPO, mode: 'auto-work', planApproved: false, loop: false, tainted, taint: tainted ? TAINT : null,
  ...(netGuard ? { netGuard } : {}), worktreesGuarded: true, work: { pathDirs: (process.env.PATH ?? '').split(path.delimiter).filter(Boolean), denyWrite: [], permitted: true, sessionCache: fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lifts-cache-')) },
});

function verb(rows: Array<{ kind: string; payload: Record<string, unknown> }>, autos: string[]) {
  return new WorkCheckVerb({
    log: async (kind, payload) => void rows.push({ kind, payload }),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lifts-home-')),
    userHome: () => os.homedir(),
    available: () => true,
    broker: { raise: async () => ({ cardId: 'card:x' }) as never, decisionOf: async () => 'deny', auto: async (p: { modeRef: string; guarded?: true }) => void autos.push(p.guarded ? `${p.modeRef}+guarded` : p.modeRef) } as never,
    run: async () => ({ exitCode: 0, timedOut: false, ms: 1, stdout: 'ok', stderr: '', profileHash: `sha256:${'c'.repeat(64)}` }),
  });
}

describe('G-TNT-50: Tier A gnomon_check comes back on a tainted session only at netGuard `on`', () => {
  it('the steer applies at `on` and not at arming, failed, unavailable or absent', () => {
    const d = repo();
    const v = verb([], []);
    expect(v.steerLine('npm test', session(d, 'on'))).toMatch(/^Use the gnomon_check tool/);
    for (const g of ['arming', 'failed', 'unavailable', 'off', undefined] as const) expect(v.steerLine('npm test', session(d, g)), String(g)).toBeNull();
    // an untainted session is steered whatever the guard
    expect(v.steerLine('npm test', session(d, undefined, false))).not.toBeNull();
  });

  it('the auto pass (approval.auto mode:auto-work:check) runs at `on`; any other state gets the card', async () => {
    const d = repo();
    const autos: string[] = [];
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const v = verb(rows, autos);
    const on = await v.call('gnomon_check', { command: 'test' }, session(d, 'on'));
    expect(on.ok).toBe(true);
    // 8.2.4 gaps: the tainted session's pass row says approval.auto{guarded:true}
    expect(autos).toEqual(['mode:auto-work:check+guarded']);
    for (const g of ['arming', 'failed', 'unavailable', undefined] as const) {
      const r = await v.call('gnomon_check', { command: 'test' }, session(d, g));
      expect(r.text, String(g)).toBe('The human did not approve this check.');
    }
    expect(autos).toEqual(['mode:auto-work:check+guarded']);
    // an untainted session's pass carries no guarded flag
    const clean = await v.call('gnomon_check', { command: 'test' }, session(d, undefined, false));
    expect(clean.ok).toBe(true);
    expect(autos).toEqual(['mode:auto-work:check+guarded', 'mode:auto-work:check']);
  });

  it("the check card's taint line drops `check` at `on` (taint no longer changes the card)", () => {
    const off = checkCardLines({ mode: 'auto-work', loop: false, taint: TAINT, netGuard: 'failed' }, 'npm test', '.', null);
    const on = checkCardLines({ mode: 'auto-work', loop: false, taint: TAINT, netGuard: 'on' }, 'npm test', '.', null);
    expect(off.join('\n')).not.toBe(on.join('\n'));
    expect(on[0]).toBe('Allow contained check npm test');
  });
});

describe('G-TNT-51: the two egress gaps', () => {
  it('a git.push Always rule matches a clean session and never a tainted one', () => {
    const rule = { remote: 'origin', url: 'https://github.com/a/b.git', host: 'github.com' };
    const b = new RuleBook({ principal: K, isKernelKey: (k) => k === KEY });
    const rows: RuleRow[] = [
      { principal: K, keyId: KEY, kind: 'approval.request', payload: { card: { cardId: CARD, kind: 'permission' }, tool: 'gnomon_git_push', tool_input: rule } },
      { principal: K, keyId: KEY, kind: 'approval.decide', payload: { cardId: CARD, decision: 'always' } },
      { principal: K, keyId: KEY, kind: 'approval.rule.learned', payload: { cardId: CARD, tool: 'gnomon_git_push', matchExact: true, presence: 'fresh', repoKey: REPO } },
    ];
    rows.forEach((r, i) => b.fold({ ...r, seq: i + 1 }));
    const ctx = { prefixRules: true, roots: ['/x'] };
    expect(b.match(REPO, 'gnomon_git_push', inputHash(rule), rule, ctx)?.ruleId).toBe(CARD);
    expect(b.match(REPO, 'gnomon_git_push', inputHash(rule), rule, { ...ctx, tainted: false })?.ruleId).toBe(CARD);
    expect(b.match(REPO, 'gnomon_git_push', inputHash(rule), rule, { ...ctx, tainted: true })).toBeNull();
  });

  it('a bridge tool whose mod holds network (a network tool, or required egress) is flagged; others are not', () => {
    const SCHEMA = { type: 'object', description: 'a tool', properties: {} };
    const m = (tools: Array<{ name: string; effects: string[] }>, egress?: unknown[]): BridgeMod => ({ name: 'gnomon.probe', manifest: { publisher: 'gnomon', provides: { tools: tools.map((t) => ({ ...t, schema: SCHEMA })) }, ...(egress ? { requires: { egress } } : {}) }, packageHash: 'sha256:current', tier: 'first-party' });
    const list = (mod: BridgeMod) => modBridgeTools([mod], { 'gnomon.probe': ['t'] }, () => true);
    expect(list(m([{ name: 't', effects: ['read'] }]))[0]!.network).toBeUndefined();
    expect(list(m([{ name: 't', effects: ['read'] }, { name: 'u', effects: ['network'] }]))[0]!.network).toBe(true);
    expect(list(m([{ name: 't', effects: ['read'] }], [{ host: 'api.example.com' }]))[0]!.network).toBe(true);
    // the network tool itself is still never listed
    expect(modBridgeTools([m([{ name: 't', effects: ['network'] }])], { 'gnomon.probe': ['t'] }, () => true)).toEqual([]);
  });
});
