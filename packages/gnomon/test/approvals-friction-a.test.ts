/**
 * TD-2026-11-29-483 (8.2.3 approvals-friction slice A; Aegis floor .paradigm/research/gnomon-approvals/aegis-floor.md):
 *   - a permission Always on an exact / prefix / file / non-destructive tool scope is CACHED class (G-BRK-05 rebaselined:
 *     destructive, repo-edits and alwaysFresh Always stay fresh);
 *   - learned rows record presence 'cached'; the RuleBook folds them, lapses them after 30 days unused;
 *   - rules key on the git common dir (worktree ⇄ main checkout), old root-set keys still match;
 *   - first-party Paradigm MCP read ops and allowlisted outside reads auto-pass; lookalikes and ~/.ssh do not;
 *   - the claude-binary repin auto-passes only for a same-team, strictly newer, same-channel update.
 * Platform-free apart from `git` (worktree linkage), which every dev and CI box has.
 */
// @gnomon-platform: darwin, linux, win32
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RefusedError } from '@a-company/gnomon-contracts';
import { ApprovalBroker, approvalsKeyFrom, PresenceDenied, type PresenceProvider } from '../src/kernel/broker/index.js';
import { alwaysClassOf, baseClass } from '../src/kernel/broker/classes.js';
import { approveMessage, decisionMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { scopeDigest } from '@a-company/gnomon-contracts';
import { CACHED_RULE_LAPSE_MS, presenceKindOf, rekeyRuleOnLegacyMatch, RULE_LEARN_PRESENCE, RuleBook, ruleWords, type RuleRow } from '../src/kernel/supervisor/rules.js';
import { createHash } from 'node:crypto';
import { inputHash } from '../src/kernel/supervisor/permission.js';
import { gitCommonDirOf, legacyRepoKeyOf, repoKeyV823Of, ruleRepoKeyOf, ruleRepoKeysOf } from '../src/kernel/supervisor/repo-identity.js';
import { ccToolAlwaysOffer, firstPartyReadPass, nodePrefixDirs, outsideReadPass } from '../src/kernel/supervisor/first-party-reads.js';
import { commitPin, prepareClaude, readClaudePin } from '../src/kernel/runner/binary.js';
import { ClaudeRepinCards, REPIN_AUTO_MODE_REF, REPIN_REVERT_MODE_REF, sameChannel, versionGreater } from '../src/kernel/runner/repin-card.js';
import { CLAUDE_EXPECTED_TEAM, type PlatformClaudeVerifier } from '../src/platform/claude-verifier.js';

const HUMAN = 'p:abcdefgh/matt';
const AGENT = 'p:abcdefgh/s-01hzzzzz';
const KERNEL = 'p:abcdefgh/kernel';
const A = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA';
const B = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZB';
const REPO = 'sha256:' + '0'.repeat(64);
const H = (connId = A) => ({ connId, principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' });

const tmps: string[] = [];
const tmp = (p = 'gnomon-fa-'): string => {
  // win32: .native expands 8.3 short names (RUNNER~1), as the code under test does
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  tmps.push(d);
  return d;
};
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

function rig() {
  let touch = true;
  const presence: PresenceProvider = { prove: async (req) => (touch ? mintTestPresence(req.purpose, { bind: req.binding }) : Promise.reject(new PresenceDenied('declined'))) };
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ring = new KeyRing();
  const keyId = ring.addP256(publicKey);
  const now = { t: Date.UTC(2026, 10, 29, 12) };
  const broker = new ApprovalBroker({
    kernel: SoftwareEd25519Signer.generate('kernel'),
    kernelPrincipal: KERNEL,
    log: async (kind, payload) => void rows.push({ kind, payload }),
    approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)),
    presence,
    clock: () => now.t,
    mono: () => now.t,
    guiSessions: () => 1,
  });
  const sign = (m: string) => cryptoSign('sha256', signaturePreimage('approve', m), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const sig = (cardId: string, decision: string, contentHash: string) => sign(approveMessage({ cardId, decision, cardContentHash: contentHash, approverPrincipalId: HUMAN }));
  const scopedSig = (cardId: string, contentHash: string, scope: Parameters<typeof scopeDigest>[0]) => sign(decisionMessage({ cardId, decision: 'always', cardContentHash: contentHash, approverPrincipalId: HUMAN, scopeDigest: scopeDigest(scope) }));
  /** the broker's rows as kernel-signed chain rows, for a RuleBook */
  const chain = (): RuleRow[] => rows.map((r, i) => ({ seq: i + 1, at: new Date(now.t).toISOString(), kind: r.kind, principal: KERNEL, keyId: 'k', payload: r.payload }));
  const book = (clock?: () => number) => {
    const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true }, clock ? { clock } : { clock: () => now.t });
    for (const r of chain()) b.fold(r);
    return b;
  };
  return { broker, rows, sig, scopedSig, now, book, setTouch: (v: boolean) => (touch = v), kinds: () => rows.map((r) => r.kind) };
}

const bash = (b: ApprovalBroker, command: string, extra: Record<string, unknown> = {}) =>
  b.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool: 'Bash', input: command }, lines: [`Bash: ${command}`], tool: 'Bash', toolInput: { command }, ruleScope: { repoKey: REPO }, ...extra });

async function refused(p: Promise<unknown>): Promise<{ code: string; reason: unknown }> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(RefusedError);
  return { code: (e as RefusedError).refusal.code, reason: (e as RefusedError).refusal.data?.reason };
}

describe('item 1: Always becomes cached class (G-BRK-05 rebaselined: destructive Always stays fresh)', () => {
  it('the class table: permission always is cached on its base; an irreversible card raises it to fresh', () => {
    expect(baseClass('permission', 'always')).toBe('cached');
    expect(baseClass('permission', 'always', ['irreversible'])).toBe('fresh');
    expect(baseClass('install', 'install')).toBe('root');
  });

  it('alwaysClassOf is the one gate: repo-edits and alwaysFresh raise a cached always to fresh; nothing is lowered', () => {
    for (const k of [null, 'exact', 'prefix', 'file', 'tool']) expect(alwaysClassOf('cached', 'always', { scopeKind: k })).toBe('cached');
    expect(alwaysClassOf('cached', 'always', { scopeKind: 'repo-edits' })).toBe('fresh');
    expect(alwaysClassOf('cached', 'always', { scopeKind: 'exact', alwaysFresh: true })).toBe('fresh');
    expect(alwaysClassOf('fresh', 'always', {})).toBe('fresh');
    expect(alwaysClassOf('root', 'always', {})).toBe('root');
    expect(alwaysClassOf('cached', 'allow', { alwaysFresh: true })).toBe('cached');
  });

  it('the fold\'s presence allowlist is a closed set (slice B adds click, checked with its clickKeyId)', () => {
    expect([...RULE_LEARN_PRESENCE].sort()).toEqual(['cached', 'cli', 'click', 'fresh', 'standing']);
    expect(presenceKindOf('standing:card:01HZZZZZZZZZZZZZZZZZZZZZZC')).toBe('standing');
    expect(RULE_LEARN_PRESENCE.has(presenceKindOf('voice-armed'))).toBe(false);
  });

  it('a cached Always learns a rule (presence cached) and the next match auto-passes; revert: no unlock ⇒ a prompt', async () => {
    const r = rig();
    const c1 = await bash(r.broker, 'ls build');
    await r.broker.approve(H(), { cardId: c1.cardId, decision: 'allow', decisionSig: r.sig(c1.cardId, 'allow', c1.contentHash) }); // opens the unlock
    r.setTouch(false);
    const c2 = await bash(r.broker, 'make lint');
    expect(await r.broker.approve(H(), { cardId: c2.cardId, decision: 'always', decisionSig: r.sig(c2.cardId, 'always', c2.contentHash) })).toMatchObject({ presence: 'cached' });
    expect(r.rows.find((x) => x.kind === 'approval.rule.learned')!.payload).toMatchObject({ cardId: c2.cardId, matchExact: true, presence: 'cached', repoKey: REPO });
    const rule = r.book().match([REPO], 'Bash', inputHash({ command: 'make lint' }), { command: 'make lint' }, { prefixRules: true, roots: ['/r'] });
    expect(rule?.ruleId).toBe(c2.cardId);
    expect(rule?.presence).toBe('cached');
    // revert check: from another connection there is no unlock, and a declined prompt refuses the always
    const c3 = await bash(r.broker, 'make test');
    expect(await refused(r.broker.approve(H(B), { cardId: c3.cardId, decision: 'always', decisionSig: r.sig(c3.cardId, 'always', c3.contentHash) }))).toMatchObject({ code: 'FORBIDDEN', reason: 'presence' });
  });

  it('a prefix Always that passes the prefix policy is cached too', async () => {
    const r = rig();
    const c1 = await bash(r.broker, 'ls');
    await r.broker.approve(H(), { cardId: c1.cardId, decision: 'allow', decisionSig: r.sig(c1.cardId, 'allow', c1.contentHash) });
    r.setTouch(false);
    const c = await bash(r.broker, 'git log --oneline -3');
    const scope = { kind: 'prefix' as const, prefix: ['git', 'log'] };
    expect(await r.broker.approve(H(), { cardId: c.cardId, decision: 'always', scope, decisionSig: r.scopedSig(c.cardId, c.contentHash, scope) })).toMatchObject({ presence: 'cached' });
    expect(r.book().list()).toHaveLength(1);
  });

  it('repo-edits Always stays FRESH under the unlock; an irreversible (destructive) card\'s Always stays FRESH; a cached learned row for either never folds', async () => {
    const r = rig();
    const c0 = await bash(r.broker, 'ls');
    await r.broker.approve(H(), { cardId: c0.cardId, decision: 'allow', decisionSig: r.sig(c0.cardId, 'allow', c0.contentHash) });
    r.setTouch(false);
    const edit = await r.broker.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool: 'Write', editScopes: ['file', 'repo-edits'], editPath: '/r/a.txt' }, lines: ['Write /r/a.txt'], tool: 'Write', toolInput: { file_path: '/r/a.txt', content: 'x' }, ruleScope: { repoKey: REPO } });
    const re = { kind: 'repo-edits' as const };
    expect(await refused(r.broker.approve(H(), { cardId: edit.cardId, decision: 'always', scope: re, decisionSig: r.scopedSig(edit.cardId, edit.contentHash, re) }))).toMatchObject({ code: 'FORBIDDEN' });
    // the file scope on the same card is cached
    const fileScope = { kind: 'file' as const };
    expect(await r.broker.approve(H(), { cardId: edit.cardId, decision: 'always', scope: fileScope, decisionSig: r.scopedSig(edit.cardId, edit.contentHash, fileScope) })).toMatchObject({ presence: 'cached' });
    const irr = await bash(r.broker, 'rm -rf dist', { flags: ['irreversible'] });
    r.now.t += 4000; // past the declined prompt's cooldown
    expect(await refused(r.broker.approve(H(), { cardId: irr.cardId, decision: 'always', decisionSig: r.sig(irr.cardId, 'always', irr.contentHash) }))).toMatchObject({ code: 'FORBIDDEN' });
    // the fold: a cached repo-edits learned row and a cached destructive tool rule never form a rule
    const by = { principal: KERNEL, keyId: 'k' };
    const book = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
    const C = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    const D = 'card:01HZZZZZZZZZZZZZZZZZZZZZZD';
    const bh = 'sha256:' + 'b'.repeat(64);
    for (const row of [
      { ...by, kind: 'approval.request', payload: { card: { cardId: C, kind: 'permission' }, tool: 'Write', tool_input: { file_path: '/r/a', content: 'x' } } },
      { ...by, kind: 'approval.decide', payload: { cardId: C, decision: 'always', presence: 'cached', scope: { kind: 'repo-edits' } } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: C, tool: 'Write', match: 'repo-edits', presence: 'cached', repoKey: REPO } },
      { ...by, kind: 'approval.request', payload: { card: { cardId: D, kind: 'permission' }, tool: 'mcp:srv/drop', tool_input: {}, bindHash: bh, flags: ['irreversible'] } },
      { ...by, kind: 'approval.decide', payload: { cardId: D, decision: 'always', presence: 'cached', scope: { kind: 'tool' } } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: D, tool: 'mcp:srv/drop', match: 'tool', bindHash: bh, presence: 'cached', repoKey: REPO } },
    ] as RuleRow[]) book.fold(row);
    expect(book.list()).toEqual([]);
  });

  it('a tainted / loop session (alwaysFresh) gets no cached Always: it takes fresh presence, and a declined prompt refuses it', async () => {
    const r = rig();
    const c0 = await bash(r.broker, 'ls');
    await r.broker.approve(H(), { cardId: c0.cardId, decision: 'allow', decisionSig: r.sig(c0.cardId, 'allow', c0.contentHash) });
    r.setTouch(false);
    const t = await bash(r.broker, 'make lint', { alwaysFresh: true });
    expect(await refused(r.broker.approve(H(), { cardId: t.cardId, decision: 'always', decisionSig: r.sig(t.cardId, 'always', t.contentHash) }))).toMatchObject({ code: 'FORBIDDEN', reason: 'presence' });
    r.setTouch(true);
    r.now.t += 4000;
    expect(await r.broker.approve(H(), { cardId: t.cardId, decision: 'always', decisionSig: r.sig(t.cardId, 'always', t.contentHash) })).toMatchObject({ presence: 'fresh' });
  });

  it('a learned row claiming cached whose decide row was fresh never folds (and click never does)', () => {
    const by = { principal: KERNEL, keyId: 'k' };
    const C = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    const rows = (decide: string, learned: string): RuleRow[] => [
      { ...by, kind: 'approval.request', payload: { card: { cardId: C, kind: 'permission' }, tool: 'Bash', tool_input: { command: 'make' } } },
      { ...by, kind: 'approval.decide', payload: { cardId: C, decision: 'always', presence: decide } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: C, tool: 'Bash', matchExact: true, presence: learned, repoKey: REPO } },
    ];
    const fold = (rs: RuleRow[]) => {
      const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
      for (const x of rs) b.fold(x);
      return b.list().length;
    };
    expect(fold(rows('fresh', 'cached'))).toBe(0);
    expect(fold(rows('click', 'click'))).toBe(0);
    expect(fold(rows('cached', 'cached'))).toBe(1);
  });

  it('a rule made under cached presence lapses after 30 days unused; a use keeps it; a fresh-made rule never lapses', () => {
    const by = { principal: KERNEL, keyId: 'k' };
    const T0 = Date.UTC(2026, 10, 1);
    const mk = (cardId: string, presence: string, cmd: string): RuleRow[] => [
      { ...by, at: new Date(T0).toISOString(), kind: 'approval.request', payload: { card: { cardId, kind: 'permission' }, tool: 'Bash', tool_input: { command: cmd } } },
      { ...by, at: new Date(T0).toISOString(), kind: 'approval.decide', payload: { cardId, decision: 'always', presence } },
      { ...by, at: new Date(T0).toISOString(), kind: 'approval.rule.learned', payload: { cardId, tool: 'Bash', matchExact: true, presence, repoKey: REPO } },
    ];
    const C1 = 'card:01HZZZZZZZZZZZZZZZZZZZZZZ1';
    const C2 = 'card:01HZZZZZZZZZZZZZZZZZZZZZZ2';
    const C3 = 'card:01HZZZZZZZZZZZZZZZZZZZZZZ3';
    const clock = { t: T0 + CACHED_RULE_LAPSE_MS + 1 };
    const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true }, { clock: () => clock.t });
    for (const x of [...mk(C1, 'cached', 'a'), ...mk(C2, 'cached', 'b'), ...mk(C3, 'fresh', 'c')]) b.fold(x);
    // C2 used 10 days in
    b.fold({ ...by, at: new Date(T0 + 10 * 86_400_000).toISOString(), kind: 'approval.auto', payload: { hsid: 'x', tool: 'Bash', inputHash: 'h', modeRef: `rule:${C2}` } });
    expect(b.list().map((r) => r.ruleId).sort()).toEqual([C2, C3].sort());
    expect(b.match(REPO, 'Bash', inputHash({ command: 'a' }), { command: 'a' })).toBeNull();
    expect(b.match(REPO, 'Bash', inputHash({ command: 'b' }), { command: 'b' })?.ruleId).toBe(C2);
    clock.t = T0 + 10 * 86_400_000 + CACHED_RULE_LAPSE_MS + 1;
    expect(b.match(REPO, 'Bash', inputHash({ command: 'b' }), { command: 'b' })).toBeNull();
    expect(b.match(REPO, 'Bash', inputHash({ command: 'c' }), { command: 'c' })?.ruleId).toBe(C3);
  });
});

describe('item 1: the per-tool Always for Claude Code MCP tools (first-party, non-destructive, keyed on tool + op)', () => {
  it('Aegis #158 M1: offered only on the verified first-party server and a (tool, op) in the closed allowlist', () => {
    expect(ccToolAlwaysOffer('mcp__paradigm__paradigm_lore', { op: 'record' }, true)).toEqual({ server: 'paradigm', tool: 'paradigm_lore', op: 'record' });
    for (const [t, op] of [['paradigm_task', 'create'], ['paradigm_task', 'update'], ['paradigm_decision', 'record'], ['paradigm_session', 'checkpoint'], ['paradigm_wisdom', 'context']] as const) {
      expect(ccToolAlwaysOffer(`mcp__paradigm__${t}`, { op }, true), `${t} ${op}`).not.toBeNull();
    }
    expect(ccToolAlwaysOffer('mcp__paradigm__paradigm_lore', { op: 'record' }, false)).toBeNull(); // a lookalike
    expect(ccToolAlwaysOffer('mcp__other__thing', {}, true)).toBeNull(); // a user server: no trusted annotation
    // never anything that changes enforcement or the tool surface, and never an op nobody listed
    for (const [t, op] of [['paradigm_task', 'delete'], ['paradigm_override', null], ['paradigm_propose_block', null], ['paradigm_optout_register', null], ['paradigm_tool_activate', null], ['paradigm_shift', null], ['paradigm_reindex', null], ['paradigm_hooks', 'install'], ['paradigm_config', 'set'], ['paradigm_agent', 'bench'], ['paradigm_lore', 'reindex'], ['paradigm_session', 'handoff']] as const) {
      expect(ccToolAlwaysOffer(`mcp__paradigm__${t}`, op === null ? {} : { op }, true), `${t} ${op}`).toBeNull();
    }
  });

  it('a cached tool Always learns a rule for that tool AND op; another op or an untrusted server still cards', async () => {
    const r = rig();
    const c0 = await bash(r.broker, 'ls');
    await r.broker.approve(H(), { cardId: c0.cardId, decision: 'allow', decisionSig: r.sig(c0.cardId, 'allow', c0.contentHash) });
    r.setTouch(false);
    const tool = 'mcp__paradigm__paradigm_lore';
    const input = { op: 'record', title: 'x' };
    const c = await r.broker.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool, ccTool: { server: 'paradigm', tool: 'paradigm_lore', op: 'record' }, toolScopes: ['tool'] }, lines: [`${tool}`], tool, toolInput: input, ruleScope: { repoKey: REPO } });
    const scope = { kind: 'tool' as const };
    expect(await r.broker.approve(H(), { cardId: c.cardId, decision: 'always', scope, decisionSig: r.scopedSig(c.cardId, c.contentHash, scope) })).toMatchObject({ presence: 'cached' });
    const learned = r.rows.find((x) => x.kind === 'approval.rule.learned')!.payload;
    expect(learned).toMatchObject({ match: 'tool', presence: 'cached' });
    expect(learned).not.toHaveProperty('bindHash');
    const book = r.book();
    const ctx = { prefixRules: true, roots: ['/r'], ccMcpTrusted: true };
    const rule = book.match([REPO], tool, inputHash({ op: 'record', title: 'other' }), { op: 'record', title: 'other' }, ctx);
    expect(rule?.ruleId).toBe(c.cardId);
    expect(ruleWords(rule!)).toBe('any call of paradigm_lore op record on the paradigm MCP server (any other arguments)');
    expect(book.match([REPO], tool, inputHash({ op: 'delete' }), { op: 'delete' }, ctx)).toBeNull();
    expect(book.match([REPO], tool, inputHash({ op: 'record', title: 'other' }), { op: 'record', title: 'other' }, { ...ctx, ccMcpTrusted: false })).toBeNull();
    // G-TNT-08 (Aegis 8.2.4 H3, F6 carve-out): a tool-scope rule never matches on a tainted session
    expect(book.match([REPO], tool, inputHash({ op: 'record', title: 'other' }), { op: 'record', title: 'other' }, { ...ctx, tainted: true })).toBeNull();
    expect(book.match([REPO], tool, inputHash({ op: 'record', title: 'other' }), { op: 'record', title: 'other' }, { ...ctx, tainted: false })?.ruleId).toBe(c.cardId);
    // the tool scope on a card the supervisor did not offer it on is refused
    const bare = await r.broker.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool }, lines: [tool], tool, toolInput: input, ruleScope: { repoKey: REPO } });
    expect(await refused(r.broker.approve(H(), { cardId: bare.cardId, decision: 'always', scope, decisionSig: r.scopedSig(bare.cardId, bare.contentHash, scope) }))).toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('item 3: rules key on the git common dir', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'ignore' });
  function repoWithWorktree() {
    const root = tmp();
    const main = path.join(root, 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q');
    fs.writeFileSync(path.join(main, 'f'), 'x');
    git(main, 'add', 'f');
    git(main, 'commit', '-qm', 'x');
    const wt = path.join(root, 'wt');
    git(main, 'worktree', 'add', '-q', wt);
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    git(other, 'init', '-q');
    return { root, main, wt, other };
  }

  it('a rule learned in a worktree matches in the main checkout of the same repo, and not in another repo', () => {
    const { main, wt, other } = repoWithWorktree();
    expect(gitCommonDirOf(wt)).toBe(fs.realpathSync.native(path.join(main, '.git')));
    expect(ruleRepoKeyOf([wt])).toBe(ruleRepoKeyOf([main]));
    expect(ruleRepoKeyOf([path.join(main)])).toBe(ruleRepoKeyOf([main, wt])); // cwd + worktree of one repo: one key
    expect(ruleRepoKeyOf([other])).not.toBe(ruleRepoKeyOf([main]));
    const by = { principal: KERNEL, keyId: 'k' };
    const C = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
    for (const x of [
      { ...by, kind: 'approval.request', payload: { card: { cardId: C, kind: 'permission' }, tool: 'Bash', tool_input: { command: 'make' } } },
      { ...by, kind: 'approval.decide', payload: { cardId: C, decision: 'always', presence: 'cached' } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: C, tool: 'Bash', matchExact: true, presence: 'cached', repoKey: ruleRepoKeysOf([wt])[0] } },
    ] as RuleRow[]) b.fold(x);
    const h = inputHash({ command: 'make' });
    expect(b.match(ruleRepoKeysOf([main]), 'Bash', h, { command: 'make' })?.ruleId).toBe(C);
    expect(b.match(ruleRepoKeysOf([other]), 'Bash', h, { command: 'make' })).toBeNull();
  });

  it('old-key rules still match (match either key: the session\'s legacy root-set key)', () => {
    const { wt } = repoWithWorktree();
    const keys = ruleRepoKeysOf([wt]);
    expect(keys).toHaveLength(3); // T-2026-11-29-011: the repo key, the 8.2.3 bare-path key, the root-set key
    expect(keys[1]).toBe(repoKeyV823Of([wt]));
    expect(keys[2]).toBe(legacyRepoKeyOf([wt]));
    const by = { principal: KERNEL, keyId: 'k' };
    const C = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
    for (const x of [
      { ...by, kind: 'approval.request', payload: { card: { cardId: C, kind: 'permission' }, tool: 'Bash', tool_input: { command: 'make' } } },
      { ...by, kind: 'approval.decide', payload: { cardId: C, decision: 'always', presence: 'fresh' } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: C, tool: 'Bash', matchExact: true, presence: 'fresh', repoKey: legacyRepoKeyOf([wt]) } },
    ] as RuleRow[]) b.fold(x);
    expect(b.match(keys, 'Bash', inputHash({ command: 'make' }), { command: 'make' })?.ruleId).toBe(C);
  });

  it('T-2026-11-29-011 items 2-3: the key is domain-separated and changes when the repo is deleted and re-cloned at the same path', () => {
    const { main } = repoWithWorktree();
    const common = fs.realpathSync.native(path.join(main, '.git'));
    const before = ruleRepoKeyOf([main]);
    expect(before).not.toBe(`sha256:${createHash('sha256').update(common, 'utf8').digest('hex')}`); // not the bare-path hash
    expect(before).toBe(ruleRepoKeyOf([main])); // stable
    fs.renameSync(path.join(main, '.git'), path.join(path.dirname(main), 'old-git')); // keep the old inode alive
    git(main, 'init', '-q');
    expect(gitCommonDirOf(main)).toBe(common); // same path
    expect(ruleRepoKeyOf([main])).not.toBe(before); // another repo: new key, the old rules do not carry over
  });

  it('T-2026-11-29-011 item 1: a legacy-key match writes approval.rule.rekeyed once; folded, the rule matches through the new key only', async () => {
    const { main, other } = repoWithWorktree();
    const keys = ruleRepoKeysOf([main]);
    const by = { principal: KERNEL, keyId: 'k' };
    const C = 'card:01HZZZZZZZZZZZZZZZZZZZZZZC';
    const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
    for (const x of [
      { ...by, kind: 'approval.request', payload: { card: { cardId: C, kind: 'permission' }, tool: 'Bash', tool_input: { command: 'make' } } },
      { ...by, kind: 'approval.decide', payload: { cardId: C, decision: 'always', presence: 'fresh' } },
      { ...by, kind: 'approval.rule.learned', payload: { cardId: C, tool: 'Bash', matchExact: true, presence: 'fresh', repoKey: repoKeyV823Of([main]) } },
    ] as RuleRow[]) b.fold(x);
    const h = inputHash({ command: 'make' });
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let release!: () => void;
    const landed = new Promise<void>((r) => (release = r));
    const inFlight = new Set<string>();
    const append = (kind: string, payload: Record<string, unknown>) => (rows.push({ kind, payload }), landed);
    expect(rekeyRuleOnLegacyMatch(b, inFlight, append, keys, 'Bash', h, { command: 'make' })?.ruleId).toBe(C);
    expect(rekeyRuleOnLegacyMatch(b, inFlight, append, keys, 'Bash', h, { command: 'make' })?.ruleId).toBe(C); // in flight: no second row
    expect(rows).toEqual([{ kind: 'approval.rule.rekeyed', payload: { ruleId: C, from: repoKeyV823Of([main]), to: keys[0] } }]);
    release();
    await landed;
    // an untrusted row moves nothing; the kernel row moves it
    new RuleBook({ principal: KERNEL, isKernelKey: () => false }).fold({ ...by, kind: 'approval.rule.rekeyed', payload: rows[0]!.payload });
    b.fold({ ...by, kind: 'approval.rule.rekeyed', payload: rows[0]!.payload });
    expect(b.get(C)?.repoKey).toBe(keys[0]);
    expect(b.match([repoKeyV823Of([main])!], 'Bash', h, { command: 'make' })).toBeNull(); // the legacy key no longer matches
    expect(b.matchKeyed(keys, 'Bash', h, { command: 'make' })?.key).toBe(keys[0]);
    expect(b.match(ruleRepoKeysOf([other]), 'Bash', h, { command: 'make' })).toBeNull();
    // a stale replay (from no longer the rule's key) moves nothing
    b.fold({ ...by, kind: 'approval.rule.rekeyed', payload: { ruleId: C, from: repoKeyV823Of([main]), to: legacyRepoKeyOf([other]) } });
    expect(b.get(C)?.repoKey).toBe(keys[0]);
  });

  it('Aegis #158 H1: a forged worktree link (gitdir in the tree, back link, commondir at a real repo) gets its own key', () => {
    const { main } = repoWithWorktree();
    const y = path.join(tmp(), 'Y');
    fs.mkdirSync(path.join(y, '.x'), { recursive: true });
    fs.writeFileSync(path.join(y, '.git'), `gitdir: ${path.join(y, '.x')}\n`);
    fs.writeFileSync(path.join(y, '.x', 'gitdir'), `${path.join(y, '.git')}\n`);
    fs.writeFileSync(path.join(y, '.x', 'commondir'), `${path.join(main, '.git')}\n`);
    expect(gitCommonDirOf(y)).toBeNull();
    expect(ruleRepoKeyOf([y])).toBe(legacyRepoKeyOf([y]));
    expect(ruleRepoKeyOf([y])).not.toBe(ruleRepoKeyOf([main]));
  });

  it('Aegis #158 H1: a link into a repo INSIDE the session roots (writable worktrees dir) never borrows that repo\'s key', () => {
    const { main } = repoWithWorktree();
    // the session root is the PARENT of main: it can write main/.git/worktrees/evil itself
    const parent = path.dirname(main);
    const y = path.join(parent, 'Y');
    fs.mkdirSync(y);
    const evil = path.join(main, '.git', 'worktrees', 'evil');
    fs.mkdirSync(evil, { recursive: true });
    fs.writeFileSync(path.join(y, '.git'), `gitdir: ${evil}\n`);
    fs.writeFileSync(path.join(evil, 'gitdir'), `${path.join(y, '.git')}\n`);
    fs.writeFileSync(path.join(evil, 'commondir'), '../..\n');
    // seen from a session rooted at Y alone, the link is git's own shape: it resolves (the link files lie outside Y)
    expect(gitCommonDirOf(y)).toBe(fs.realpathSync.native(path.join(main, '.git')));
    // a session whose roots include the parent (so it could have written the link) gets its own key
    expect(gitCommonDirOf(y, [y, parent])).toBeNull();
    expect(ruleRepoKeyOf([y, parent])).toBe(legacyRepoKeyOf([y, parent]));
  });

  it('a stray .git file with no back link (a downloaded tree naming another repo\'s worktree) keeps the legacy key', () => {
    const { main, wt } = repoWithWorktree();
    const stray = path.join(tmp(), 'tarball');
    fs.mkdirSync(stray);
    const gitdirLine = fs.readFileSync(path.join(wt, '.git'), 'utf8');
    fs.writeFileSync(path.join(stray, '.git'), gitdirLine);
    expect(gitCommonDirOf(stray)).toBeNull();
    expect(ruleRepoKeyOf([stray])).toBe(legacyRepoKeyOf([stray]));
    expect(ruleRepoKeyOf([stray])).not.toBe(ruleRepoKeyOf([main]));
  });
});

describe('item 4: auto-pass allowlists', () => {
  it('first-party Paradigm MCP: a read op passes, a write op gets a card, a lookalike server is refused', () => {
    expect(firstPartyReadPass('mcp__paradigm__paradigm_status', {}, true)).toBe(true);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_navigate', { intent: 'context', target: 'x' }, true)).toBe(true);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_wisdom', { op: 'context', symbols: ['#x'] }, true)).toBe(true);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_lore', { op: 'search' }, true)).toBe(true);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_lore', { op: 'get', id: 'L-1' }, true)).toBe(true);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_session', { op: 'recover' }, true)).toBe(true);
    // writes
    expect(firstPartyReadPass('mcp__paradigm__paradigm_lore', { op: 'record' }, true)).toBe(false);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_task', { op: 'create' }, true)).toBe(false);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_reindex', {}, true)).toBe(false);
    expect(firstPartyReadPass('mcp__paradigm__paradigm_status', { op: 'reindex' }, true)).toBe(false); // an op the tool does not take
    expect(firstPartyReadPass('mcp__paradigm__paradigm_lore', {}, true)).toBe(false); // the family default op is not assumed
    // lookalikes
    expect(firstPartyReadPass('mcp__paradigm__paradigm_status', {}, false)).toBe(false);
    expect(firstPartyReadPass('mcp__paradigm2__paradigm_status', {}, true)).toBe(false);
    expect(firstPartyReadPass('mcp__plugin_paradigm_paradigm__paradigm_status', {}, true)).toBe(false);
  });

  // the toolchain place: the node prefix found on PATH, per platform layout (POSIX bin/node + lib/node_modules; win32
  // node.exe with node_modules beside it). Each runs on its own platform, never weakening the other.
  it.runIf(process.platform !== 'win32')('outside reads (darwin, linux): the node prefix found on PATH is a system place', () => {
    const pre = tmp('gnomon-fa-node-');
    fs.mkdirSync(path.join(pre, 'bin'));
    fs.writeFileSync(path.join(pre, 'bin', 'node'), 'n');
    fs.mkdirSync(path.join(pre, 'lib', 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(pre, 'lib', 'node_modules', 'pkg', 'index.js'), 'x');
    expect(nodePrefixDirs(path.join(pre, 'bin'))).toEqual([path.join(pre, 'lib', 'node_modules')]);
    const home = tmp('gnomon-fa-home-');
    expect(outsideReadPass('Grep', { pattern: 'x', path: path.join(pre, 'lib', 'node_modules', 'pkg') }, { home, repoRoots: [], pathEnv: path.join(pre, 'bin') })).toBe(true);
  });
  it.runIf(process.platform === 'win32')('outside reads (win32): the node prefix (node.exe, node_modules beside it) is a system place; /usr is not a place', () => {
    const pre = tmp('gnomon-fa-node-');
    fs.writeFileSync(path.join(pre, 'node.exe'), 'n');
    fs.mkdirSync(path.join(pre, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(pre, 'node_modules', 'pkg', 'index.js'), 'x');
    expect(nodePrefixDirs(pre)).toEqual([path.join(pre, 'node_modules')]);
    const home = tmp('gnomon-fa-home-');
    expect(outsideReadPass('Grep', { pattern: 'x', path: path.join(pre, 'node_modules', 'pkg') }, { home, repoRoots: [], pathEnv: pre })).toBe(true);
    expect(outsideReadPass('Read', { file_path: path.join(pre, 'node_modules', 'pkg', 'index.js') }, { home, repoRoots: [], pathEnv: pre })).toBe(true);
    expect(outsideReadPass('Read', { file_path: path.join(home, '.ssh') }, { home, repoRoots: [], pathEnv: pre })).toBe(false);
    // the glob escapes are refused under the win32 system place too
    const nm = path.join(pre, 'node_modules');
    expect(outsideReadPass('Glob', { pattern: `${home}/.ssh/*`, path: nm }, { home, repoRoots: [], pathEnv: pre })).toBe(false);
    expect(outsideReadPass('Glob', { pattern: '../../.ssh/*', path: nm }, { home, repoRoots: [], pathEnv: pre })).toBe(false);
  });

  it('outside reads: an allowlisted place passes; ~/.ssh, dotfiles, .env and absolute globs get a card', () => {
    const home = tmp('gnomon-fa-home-');
    fs.mkdirSync(path.join(home, '.ssh'));
    fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'k');
    fs.mkdirSync(path.join(home, '.claude', 'plans'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'plans', 'p.md'), 'plan');
    const repo = path.join(home, 'code', 'other');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'a');
    fs.writeFileSync(path.join(repo, '.env'), 'SECRET=1');
    const ctx = { home, repoRoots: [repo] };
    expect(outsideReadPass('Read', { file_path: path.join(repo, 'src', 'a.ts') }, ctx)).toBe(true);
    expect(outsideReadPass('Read', { file_path: path.join(home, '.claude', 'plans', 'p.md') }, ctx)).toBe(true);
    // the POSIX system dirs exist on darwin and linux only (win32: its sibling test below)
    if (process.platform !== 'win32') expect(outsideReadPass('Read', { file_path: '/usr/bin' }, ctx)).toBe(true);
    expect(outsideReadPass('Read', { file_path: path.join(home, '.ssh', 'id_ed25519') }, ctx)).toBe(false);
    expect(outsideReadPass('Read', { file_path: path.join(repo, '.env') }, ctx)).toBe(false);
    expect(outsideReadPass('Grep', { pattern: 'x', path: path.join(home, '.ssh') }, ctx)).toBe(false);
    // Aegis #158 M2(3): another repo root gets Read of ONE file only: no Glob, no Grep, no directory Read
    expect(outsideReadPass('Glob', { pattern: '**/*.ts', path: repo }, ctx)).toBe(false);
    expect(outsideReadPass('Grep', { pattern: 'x', path: repo }, ctx)).toBe(false);
    expect(outsideReadPass('Grep', { pattern: 'x', path: path.join(repo, 'src', 'a.ts') }, ctx)).toBe(false); // a file target too
    expect(outsideReadPass('Read', { file_path: path.join(repo, 'src') }, ctx)).toBe(false);
    expect(outsideReadPass('Glob', { pattern: '*.h', path: '/usr/include' }, ctx)).toBe(fs.existsSync('/usr/include'));
    if (process.platform !== 'win32') expect(outsideReadPass('Grep', { pattern: 'x', path: '/usr/lib' }, ctx)).toBe(true); // win32: its sibling test
    expect(outsideReadPass('Glob', { pattern: `${home}/.ssh/*`, path: '/usr/lib' }, ctx)).toBe(false);
    expect(outsideReadPass('Glob', { pattern: '../../.ssh/*', path: '/usr/lib' }, ctx)).toBe(false);
    // a symlink into ~/.ssh from an allowed place is resolved first
    fs.symlinkSync(path.join(home, '.ssh', 'id_ed25519'), path.join(repo, 'src', 'link'));
    expect(outsideReadPass('Read', { file_path: path.join(repo, 'src', 'link') }, ctx)).toBe(false);
    // Aegis #158 M2(1): a dot component below ANY place is refused, not only under $HOME (a repo on /Volumes)
    const vol = path.join(tmp('gnomon-fa-vol-'), 'repo');
    fs.mkdirSync(path.join(vol, '.git'), { recursive: true });
    fs.writeFileSync(path.join(vol, '.git', 'config'), '[remote]');
    fs.writeFileSync(path.join(vol, 'a.ts'), 'a');
    expect(outsideReadPass('Read', { file_path: path.join(vol, 'a.ts') }, { home, repoRoots: [vol] })).toBe(true);
    expect(outsideReadPass('Read', { file_path: path.join(vol, '.git', 'config') }, { home, repoRoots: [vol] })).toBe(false);
    // Aegis #158 M2(2): var/ and etc/ under the toolchain prefixes are never auto-read
    for (const d of ['/opt/homebrew/etc', '/opt/homebrew/var', '/usr/local/etc', '/usr/local/var']) {
      if (fs.existsSync(d)) expect(outsideReadPass('Grep', { pattern: 'x', path: d }, ctx), d).toBe(false);
    }
    // the home itself is never a "repo root" that allows everything
    expect(outsideReadPass('Read', { file_path: path.join(repo, 'src', 'a.ts') }, { home, repoRoots: [home] })).toBe(false);
  });
});

describe('item 5: the claude-binary repin auto-passes only for a same-team, strictly newer, same-channel update', () => {
  const signed: PlatformClaudeVerifier = { kind: 'codesign', why: 'x', check: () => ({ verified: true, team: CLAUDE_EXPECTED_TEAM }) };
  const otherTeam: PlatformClaudeVerifier = { kind: 'codesign', why: 'x', check: () => ({ verified: true, team: 'ZZZZZZZZZZ' }) };
  const bin = (p: string) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.concat([Buffer.from('cffaedfe', 'hex'), randomBytes(2048)]));
  };
  async function world(nextVersion: string, verifier: PlatformClaudeVerifier = signed, channelDir = 'versions') {
    const root = tmp('gnomon-fa-repin-');
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { mode: 0o700 });
    const first = path.join(root, 'versions', '2.1.304');
    bin(first);
    const p = await prepareClaude(home, first);
    commitPin(home, p);
    const next = path.join(root, channelDir, nextVersion);
    bin(next);
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const ring = new KeyRing();
    const broker = new ApprovalBroker({ kernel: SoftwareEd25519Signer.generate('kernel'), kernelPrincipal: KERNEL, log: async (kind, payload) => void rows.push({ kind, payload }), approvals: approvalsKeyFrom(ring, () => undefined), guiSessions: () => 1 });
    const repin = new ClaudeRepinCards({ home, broker, requestedBy: KERNEL, verifier, source: () => next });
    return { home, first, next, rows, repin, before: readClaudePin(home)!.sha256 };
  }

  it('the helpers: strictly greater, same versions directory', () => {
    expect(versionGreater('2.1.305', '2.1.304')).toBe(true);
    expect(versionGreater('2.1.304', '2.1.304')).toBe(false);
    expect(versionGreater('2.1.303', '2.1.304')).toBe(false);
    expect(versionGreater('2.10.0', '2.9.9')).toBe(true);
    expect(versionGreater(null, '2.1.304')).toBe(false);
    expect(sameChannel('/a/versions/2.1.305', '/a/versions/2.1.304')).toBe(true);
    expect(sameChannel('/a/beta/2.1.305', '/a/versions/2.1.304')).toBe(false);
  });

  it('a same-team newer version re-pins with a notify row BEFORE the pin and no card', async () => {
    const w = await world('2.1.305');
    expect(await w.repin.poll()).toBeNull();
    const pin = readClaudePin(w.home)!;
    expect(pin.sha256).not.toBe(w.before);
    expect(pin.auto).toMatchObject({ modeRef: REPIN_AUTO_MODE_REF, version: '2.1.305', previousVersion: '2.1.304', team: CLAUDE_EXPECTED_TEAM });
    expect(w.rows.map((r) => r.kind)).toEqual(['approval.auto']);
    expect(w.rows[0]!.payload).toEqual({ tool: 'claude-binary', path: w.next, inputHash: `sha256:${pin.sha256}`, modeRef: REPIN_AUTO_MODE_REF });
  });

  it('Aegis #158: the one-click revert re-pins the previous copy (still on disk), row first, and the reverted sha is not re-pinned', async () => {
    const w = await world('2.1.305');
    await w.repin.poll();
    const auto = readClaudePin(w.home)!;
    expect(auto.auto?.previous?.sha256).toBe(w.before);
    // refusals first: another sha, and a payload of the wrong shape
    await expect(w.repin.revertAuto({ to: 'a'.repeat(64) })).rejects.toThrow(/not that automatic re-pin/);
    await expect(w.repin.revertAuto({ to: auto.sha256, extra: 1 })).rejects.toThrow(/payload/);
    expect(await w.repin.revertAuto({ to: auto.sha256 })).toEqual({ reverted: true, to: w.before, from: auto.sha256 });
    const back = readClaudePin(w.home)!;
    expect(back.sha256).toBe(w.before);
    expect(back.auto).toBeUndefined();
    expect(w.rows.map((r) => r.payload.modeRef)).toEqual([REPIN_AUTO_MODE_REF, REPIN_REVERT_MODE_REF]);
    // a later poll sees the same newer binary again: suppressed, so no auto re-pin and no card
    fs.utimesSync(w.next, new Date(), new Date(Date.now() + 5000));
    expect(await w.repin.poll()).toBeNull();
    expect(readClaudePin(w.home)!.sha256).toBe(w.before);
    // a second revert has nothing to revert
    await expect(w.repin.revertAuto({ to: auto.sha256 })).rejects.toThrow(/not that automatic re-pin/);
  });

  it('Aegis #158 follow-up: the revert is PERSISTED (pin.revertedFrom); after a kernel restart the poll raises the card for that sha, never auto-passes it', async () => {
    const w = await world('2.1.305');
    await w.repin.poll();
    const auto = readClaudePin(w.home)!;
    await w.repin.revertAuto({ to: auto.sha256 });
    expect(readClaudePin(w.home)!.revertedFrom).toBe(auto.sha256);
    // a NEW kernel: a fresh ClaudeRepinCards (its in-memory suppression is empty), the same home and the same binary
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const broker = new ApprovalBroker({ kernel: SoftwareEd25519Signer.generate('kernel'), kernelPrincipal: KERNEL, log: async (kind, payload) => void rows.push({ kind, payload }), approvals: approvalsKeyFrom(new KeyRing(), () => undefined), guiSessions: () => 1 });
    const again = new ClaudeRepinCards({ home: w.home, broker, requestedBy: KERNEL, verifier: signed, source: () => w.next });
    const card = await again.poll();
    expect(card).not.toBeNull();
    expect(readClaudePin(w.home)!.sha256).toBe(w.before);
    expect(rows.map((r) => r.kind)).toEqual(['approval.request']);
    expect(rows.some((r) => r.payload.modeRef === REPIN_AUTO_MODE_REF)).toBe(false);
  });

  it('Aegis #158: the revert refuses when the previous copy no longer hashes to its pin', async () => {
    const w = await world('2.1.305');
    await w.repin.poll();
    const auto = readClaudePin(w.home)!;
    const prevCopy = auto.auto!.previous!.copy!.path;
    fs.chmodSync(prevCopy, 0o700);
    fs.appendFileSync(prevCopy, 'tampered');
    await expect(w.repin.revertAuto({ to: auto.sha256 })).rejects.toThrow(/no longer on disk/);
    expect(readClaudePin(w.home)!.sha256).toBe(auto.sha256);
  });

  it('a downgrade, an equal version, a different team or another channel keeps its card', async () => {
    for (const [v, ver, dir] of [['2.1.303', signed, 'versions'], ['2.1.304', signed, 'versions'], ['2.1.305', otherTeam, 'versions'], ['2.1.305', signed, 'beta']] as const) {
      const w = await world(v, ver, dir);
      if (v === '2.1.304') fs.writeFileSync(w.next, Buffer.concat([Buffer.from('cffaedfe', 'hex'), randomBytes(2048)])); // new bytes, same version
      const c = await w.repin.poll();
      expect(c, `${v} ${dir}`).not.toBeNull();
      expect(readClaudePin(w.home)!.sha256).toBe(w.before);
      expect(w.rows.some((r) => r.kind === 'approval.auto')).toBe(false);
    }
  });
});
