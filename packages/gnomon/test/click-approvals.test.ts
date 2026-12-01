/**
 * S4 on macOS: click approvals, the "Touch ID off" switch (T-2026-11-29-010; TD-2026-11-29-496; Aegis click ruling
 * .paradigm/research/gnomon-approvals/aegis-click-ruling.md B1-B5, §2, §3, §5). Driven through the real broker, the real
 * HelperApprovalsKey and HardwareRootAuthority over the counting fake helper (whose click.open / click.sign / mode
 * follow ClickKey.swift and Mode.swift), and replay's checkDecisionSigs over the rows the broker wrote.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { CLICK_UNLOCK_LASTS, mintId, RefusedError } from '@a-company/gnomon-contracts';
import { readFileSync } from 'node:fs';
import { ApprovalBroker, type DecideContext } from '../src/kernel/broker/index.js';
import { CLICK_KINDS, MAC_CLICK_DECISIONS, macClickRefusal } from '../src/kernel/broker/classes.js';
import { CLICK_ARM_PROMPT, ClickMode, ClickModeRefusal, isAppBound, PresenceModeFold, PresenceModeRequests, presenceModeRow, presenceModeRowHashOf } from '../src/kernel/broker/click-mode.js';
import { CLICK_APPROVABLE_KINDS, CLICK_ROOT_KINDS, clickApproveMessage, clickKindOf, clickScopeDigest } from '../src/kernel/identity/decision-batch.js';
import { HelperApprovalsKey, HardwareRootAuthority } from '../src/kernel/identity/hardware.js';
import { KeyRing, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { checkDecisionSigs } from '../src/kernel/log/replay.js';
import { beginRootDecision } from '../src/kernel/manifest/grant-lock.js';
import { RuleBook, RULE_LEARN_PRESENCE, type RuleRow } from '../src/kernel/supervisor/rules.js';
import { GuiAccess } from '../src/kernel/web/launch.js';
import { contentSecurityPolicy } from '../src/kernel/web/rules.js';
import { serveWrapperChannel, type InProcessKernel } from '../src/cli/launch-tty.js';
import { FakeHelper } from './helper-fake.js';
import { readWrapperIdentity, WRAPPER_DEV_IDENTIFIER, WRAPPER_IDENTIFIER, type WrapperIdentityAnswer } from '../src/kernel/identity/helper.js';
import { validateKindPayload } from '@a-company/gnomon-contracts';

const GEN = 'test0001';
const HUMAN = 'p:abcdefgh/matt';
const AGENT = 'p:abcdefgh/s-01hzzzzz';
const KERNEL = 'p:abcdefgh/kernel';
const DEV = 'dev:abcdefgh/mac';
const A = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA';
const B = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZB';
const C = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZC';
const REPO = 'sha256:' + '0'.repeat(64);

/** The wrapper's app-bound GUI connection; `appBound: false` is a browser tab or gui.open; credential device is the CLI. */
const app = (connId = A): DecideContext => ({ connId, principal: HUMAN, principalClass: 'human', surface: 'wrapper', credential: 'gui', deviceId: DEV, appBound: true });
const tab = (connId = B): DecideContext => ({ connId, principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui', deviceId: DEV });
const cli = (connId = C): DecideContext => ({ connId, principal: HUMAN, principalClass: 'human', surface: 'cli', credential: 'device', deviceId: DEV });

const tmps: string[] = [];
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

type Row = { seq: number; kind: string; payload: Record<string, unknown> };

function rig(o: { mode?: ConstructorParameters<typeof FakeHelper>[1]['mode']; rows?: Row[]; version?: string; helper?: FakeHelper; identity?: WrapperIdentityAnswer } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-click-')));
  tmps.push(home);
  const helper = o.helper ?? new FakeHelper(GEN, { version: o.version ?? '1.11.1', ...(o.mode ? { mode: o.mode } : {}) });
  const approvals = new HelperApprovalsKey({ gen: GEN, approvalsPublicKeyPem: helper.publicPem('approvals') }, HUMAN, helper);
  /** #wrapper-identity: the fake port's answer (counted); absent = the real HelperApprovalsKey path over the fake helper */
  const asked = { identity: 0, presence: 0 };
  if (o.identity) {
    const answer = o.identity;
    approvals.wrapperIdentity = async () => (asked.identity++, answer);
  }
  const prove = approvals.provePresence.bind(approvals);
  approvals.provePresence = (...a: Parameters<typeof prove>) => (asked.presence++, prove(...a));
  const root = new HardwareRootAuthority({ gen: GEN, rootPublicKeyPem: helper.publicPem('root') }, { helper, once: () => { throw new Error('no once'); } });
  const rows: Row[] = o.rows ? [...o.rows] : [];
  const log = async (kind: string, payload: Record<string, unknown>) => void rows.push({ seq: rows.length + 1, kind, payload: structuredClone(payload) });
  const click = new ClickMode({
    helper: approvals,
    log,
    minVersionOk: async () => (o.version ?? '1.11.1') >= '1.11.1',
    findOffRow: (rowHash) => {
      const f = new PresenceModeFold();
      for (const r of rows) f.fold(r.kind, r.payload, r.seq);
      const l = f.live();
      return l && l.rowHash === rowHash ? { cardId: l.cardId } : null;
    },
  });
  const broker = new ApprovalBroker({ kernel: SoftwareEd25519Signer.generate('kernel'), kernelPrincipal: KERNEL, log, approvals, root, click, guiSessions: () => 1 });
  const requests = new PresenceModeRequests({ click, home, log, broker, beginRootDecision, mintCardId: () => mintId('card') });
  const ask = (ctx: DecideContext, op: string) => requests.request({ connId: ctx.connId, principal: ctx.principal, principalClass: ctx.principalClass, credential: ctx.credential, ...(ctx.deviceId ? { deviceId: ctx.deviceId } : {}), ...(ctx.appBound ? { appBound: true } : {}) }, { op });
  /** Touch ID off through the ONE root card (one password), then armed (one password): the founder's flow */
  /** decided on the app it also arms the launch (Aegis F5); decided from a tab it does not */
  const switchOff = async (decider: DecideContext = app()): Promise<string> => {
    const r = (await ask(app(), 'off')) as { cardId: string };
    await broker.approve(decider, { cardId: r.cardId, decision: 'allow' });
    return r.cardId;
  };
  const bash = (command: string, extra: Record<string, unknown> = {}) => broker.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool: 'Bash', input: command }, lines: [`Bash: ${command}`], tool: 'Bash', toolInput: { command }, ruleScope: { repoKey: REPO }, ...extra });
  const of = (kind: string) => rows.filter((r) => r.kind === kind);
  const decide = (cardId: string) => rows.filter((r) => r.kind === 'approval.decide' && r.payload.cardId === cardId).at(-1)!.payload;
  /** replay's decisionSig check over the rows as the log holds them */
  const replay = (rs: Row[] = rows) => {
    const ring = new KeyRing();
    const ak = ring.addP256(helper.publicPem('approvals'));
    return checkDecisionSigs(rs.map((r, i) => ({ seq: i + 1, kind: r.kind, envelope: JSON.stringify({ payload: r.payload }), hash: `h${i}` })), ring, { keyIdsFor: (p) => (p === HUMAN ? [ak] : []) }).divergences.map((d) => d.reason);
  };
  return { helper, approvals, click, broker, requests, rows, ask, switchOff, bash, of, decide, replay, home, asked };
}

async function refusal(p: Promise<unknown>): Promise<unknown> {
  return p.then(() => null, (e: unknown) => e);
}

describe('the macOS click table (TD-2026-11-29-496 (2)): inside the helper allowlist, wider list kept', () => {
  it('every kind in the table is in the helper allowlist (the outer bound); Windows CLICK_KINDS is untouched', () => {
    for (const k of Object.keys(MAC_CLICK_DECISIONS)) expect(CLICK_APPROVABLE_KINDS, k).toContain(k);
    expect(CLICK_KINDS).toEqual(['permission', 'ask-user', 'plan']);
  });
  it('FALSIFIER: no root kind is ever a click, whatever the decision', () => {
    for (const k of CLICK_ROOT_KINDS) for (const d of ['allow', 'deny', 'install', 'accept', 'always']) expect(macClickRefusal({ kind: k, decision: d, outer: CLICK_APPROVABLE_KINDS }), `${k} ${d}`).not.toBeNull();
    expect(clickKindOf({ kind: 'grant', detail: { action: 'presence.mode' } })).toBe('presence.mode'); // B4
    expect(clickKindOf({ kind: 'strictness', detail: { op: 'voice.enrol' } })).toBe('voice.enrol');
  });
  it("the founder's wider list: run-mode loosening, cloud fallback, peer shares, declassify", () => {
    const ok = (kind: string, decision: string, extra: Partial<Parameters<typeof macClickRefusal>[0]> = {}) => macClickRefusal({ kind, decision, outer: CLICK_APPROVABLE_KINDS, ...extra });
    expect(ok('strictness', 'allow', { op: 'mode.loosen', to: 'auto-edits' })).toBeNull();
    expect(ok('fallback', 'fallback-cloud')).toBeNull();
    expect(ok('voice-share', 'allow', { flags: ['peer'] })).toBeNull();
    expect(ok('handoff', 'accept', { flags: ['peer'] })).toBeNull();
    expect(ok('declassify', 'accept', { flags: ['peer'] })).toBeNull();
    // still presence
    expect(ok('strictness', 'allow', { op: 'voice.widen' })).not.toBeNull();
    expect(ok('strictness', 'allow', { op: 'rules.apply' })).not.toBeNull();
    expect(ok('gate-class', 'allow')).toBe('click-beyond-table');
    // Aegis 8.2.4 H2 (F2): loosening TO auto-work is never a click; an unnamed target fails closed; a deny stays a click
    expect(ok('strictness', 'allow', { op: 'mode.loosen', to: 'auto-work' })).toMatch(/auto-work is never a click/);
    expect(ok('strictness', 'allow', { op: 'mode.loosen' })).not.toBeNull();
    expect(ok('strictness', 'deny', { op: 'mode.loosen', to: 'auto-work' })).toBeNull();
    expect(ok('daemon-stop', 'accept')).toBe('click-beyond-table');
    expect(ok('voice-arm', 'allow')).toBe('outside the helper click allowlist');
    expect(ok('permission', 'allow', { flags: ['irreversible'] })).not.toBeNull();
    expect(ok('permission', 'deny', { flags: ['irreversible'] })).toBeNull();
    expect(ok('incident', 'accept', { flags: ['peer'] })).not.toBeNull();
    expect(ok('permission', 'always', { scopeKind: 'repo-edits' })).not.toBeNull();
  });
});

describe('the switch (Aegis §2): one root card off, a narrowing on, fail closed at start', () => {
  it('turning Touch ID off is ONE root card on the app only; the helper stores off by the exact row; B4 maps it', async () => {
    const r = rig();
    await r.click.start();
    expect(await refusal(r.ask(tab(), 'off'))).toBeInstanceOf(ClickModeRefusal);
    expect(await refusal(r.ask(cli(), 'off'))).toBeInstanceOf(ClickModeRefusal);
    const before = r.helper.evaluations;
    const cardId = await r.switchOff();
    expect(r.helper.evaluations - before).toBe(1); // one password
    expect(r.decide(cardId).rootKind).toBe('presence.mode');
    expect(r.helper.mode).toEqual({ mode: 'off', rowHash: presenceModeRowHashOf(presenceModeRow('off', cardId)) });
    expect(r.click.off).toBe(true);
    expect(r.of('approval.presence.mode').at(-1)!.payload).toMatchObject({ mode: 'off', cause: 'human', cardId });
    expect(r.replay()).toEqual([]);
  });
  it('turning Touch ID back on needs no presence, from the CLI too, and revokes every click key', async () => {
    const r = rig();
    await r.click.start();
    await r.switchOff();
    await r.ask(app(), 'arm');
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    const before = r.helper.evaluations;
    await r.ask(cli(), 'on');
    expect(r.helper.evaluations).toBe(before);
    expect(r.helper.mode).toEqual({ mode: 'on' });
    expect(r.helper.clicks.size).toBe(0);
    expect(r.of('approval.click.revoked').at(-1)!.payload.cause).toBe('mode-on');
    expect(r.of('approval.presence.mode').at(-1)!.payload).toMatchObject({ mode: 'on', cause: 'human' });
    expect(r.click.off).toBe(false);
  });
  it('kernel start: a helper off with no matching root-signed row in this log goes back on (fail closed)', async () => {
    const r = rig({ mode: { mode: 'off', rowHash: `sha256:${'9'.repeat(64)}` } });
    await r.click.start();
    expect(r.click.off).toBe(false);
    expect(r.helper.mode).toEqual({ mode: 'on' });
    expect(r.of('approval.presence.mode')[0]!.payload).toEqual({ mode: 'on', cause: 'row-missing' });
  });
  it('kernel start: an unreadable helper mode goes on; a too-old helper offers no clicks', async () => {
    const r = rig({ mode: 'unreadable' });
    await r.click.start();
    expect(r.of('approval.presence.mode')[0]!.payload).toEqual({ mode: 'on', cause: 'helper-unreadable' });
    const old = rig({ version: '1.11.0' });
    await old.click.start();
    expect(old.click.status().available).toBe(false);
  });
  it('kernel start: the off row survives a restart when the log holds the root-decided card (the mode persists)', async () => {
    const r = rig();
    await r.click.start();
    await r.switchOff();
    const again = rig({ mode: r.helper.mode as { mode: 'off'; rowHash: string }, rows: r.rows });
    await again.click.start();
    expect(again.click.off).toBe(true);
    expect(again.click.armed).toBe(false); // re-armed once per kernel start
  });
});

describe('arming (B1 interim, founder (1)): one password per kernel start, app-bound only', () => {
  it('FALSIFIER: a browser tab, gui.open or the CLI can never arm; the app arms with ONE password', async () => {
    const r = rig();
    await r.click.start();
    await r.switchOff(tab()); // F5: decided from a tab, the launch is not armed
    expect(await refusal(r.ask(tab(), 'arm'))).toBeInstanceOf(ClickModeRefusal);
    expect(await refusal(r.ask(cli(), 'arm'))).toBeInstanceOf(ClickModeRefusal);
    expect(isAppBound({ principalClass: 'human', credential: 'gui', deviceId: DEV })).toBe(false);
    const before = r.helper.evaluations;
    await r.ask(app(), 'arm');
    expect(r.helper.evaluations - before).toBe(1);
    expect(r.helper.prompts.at(-1)).toContain('Unlock click approvals for this launch');
    expect(r.click.armed).toBe(true);
  });
  it('before arming a decision on the app still takes presence', async () => {
    const r = rig();
    await r.click.start();
    await r.switchOff(tab());
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId).presence).not.toBe('click');
  });
  it('the wrapper channel mints app-bound tokens; the binding carries it to the consumer, gui.open never does', async () => {
    const g = new GuiAccess();
    const t = g.mint({ deviceId: DEV, principal: HUMAN, askedBy: C, appBound: true });
    expect(g.exchange(t.launchToken, A)).toMatchObject({ kind: 'fresh', binding: { appBound: true } });
    const u = g.mint({ deviceId: DEV, principal: HUMAN, askedBy: C });
    expect((g.exchange(u.launchToken, B) as { binding: Record<string, unknown> }).binding.appBound).toBeUndefined();
    const calls: string[] = [];
    let exit!: (r: string) => void;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const grant = { port: 1, launchToken: 'x', kernelPublicKey: 'k', bundleHash: 'b', expiresAt: 0, url: 'u' };
    const k = { handle: { exited: new Promise<string>((res) => (exit = res)) }, client: {}, launch: async () => (calls.push('launch'), grant), launchAppBound: async () => (calls.push('appBound'), grant), stop: async () => exit('quit') } as unknown as InProcessKernel;
    const done = serveWrapperChannel(k, { stdin, stdout, stderr } as never, { noun: 'gnomon', code: 'x', rows: [] } as never);
    stdin.write('launch\n');
    await new Promise((r) => setTimeout(r, 20));
    stdin.write('quit\n');
    await done;
    expect(calls).toEqual(['appBound']);
  });
});

describe('clicks: what is a click, and what never is', () => {
  async function armed() {
    const r = rig();
    await r.click.start();
    await r.switchOff();
    await r.ask(app(), 'arm');
    return r;
  }
  it('a permission allow on the armed app is a click: no prompt, one opened row, the decide row names key, kind and class', async () => {
    const r = await armed();
    const before = r.helper.evaluations;
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.helper.evaluations).toBe(before);
    const d = r.decide(card.cardId);
    expect(d).toMatchObject({ presence: 'click', cardKind: 'permission', cardClass: 'reversible' });
    const opened = r.of('approval.click.opened');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.payload).toMatchObject({ connId: A, deviceId: DEV, keyId: d.clickKeyId });
    // bound to the per-connection connId, never unlockKeyOf's udev: key (Aegis §3)
    expect(r.helper.clickOps.every((x) => x.connId === A)).toBe(true);
    expect(r.replay()).toEqual([]);
    expect(r.of('approval.suspect')).toEqual([]);
  });
  it('a fresh-class decision in the table (budget resume) is a click too, with no click-beyond-table suspicion', async () => {
    const r = await armed();
    const card = await r.broker.raise({ kind: 'budget', requestedBy: KERNEL, attended: true, detail: { why: 'cap' }, lines: ['budget'] });
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'resume' });
    expect(r.decide(card.cardId).presence).toBe('click');
    expect(r.of('approval.suspect')).toEqual([]);
  });
  it('FALSIFIER: a CLI decision, a browser tab and a root card are never clicks', async () => {
    const r = await armed();
    const c1 = await r.bash('ls');
    await r.broker.approve(cli(), { cardId: c1.cardId, decision: 'allow' });
    expect(r.decide(c1.cardId).presence).toBe('cli');
    // defence in depth: a CLI connection that somehow carried appBound still never clicks (the credential decides)
    const c1b = await r.bash('id');
    await r.broker.approve({ ...cli(), appBound: true }, { cardId: c1b.cardId, decision: 'allow' });
    expect(r.decide(c1b.cardId).presence).toBe('cli');
    const c2 = await r.bash('pwd');
    await r.broker.approve(tab(), { cardId: c2.cardId, decision: 'allow' });
    expect(r.decide(c2.cardId).presence).not.toBe('click');
    const g = await r.broker.raise({ kind: 'grant', requestedBy: HUMAN, attended: true, detail: { action: 'mod.config-x' }, lines: ['grant'], decisions: ['allow', 'deny'] });
    const before = r.helper.evaluations;
    await r.broker.approve(app(), { cardId: g.cardId, decision: 'allow' });
    expect(r.decide(g.cardId).presence).toBe('fresh');
    expect(r.helper.evaluations - before).toBe(1);
  });
  it('FALSIFIER: a repo-edits Always and an Always on a tainted or loop session (alwaysFresh) take presence', async () => {
    const r = await armed();
    const c1 = await r.bash('git status', { alwaysFresh: true });
    await r.broker.approve(app(), { cardId: c1.cardId, decision: 'always' });
    expect(r.decide(c1.cardId).presence).toBe('fresh');
    const e = await r.broker.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool: 'Edit', editScopes: ['file', 'repo-edits'], editPath: '/r/a.ts' }, lines: ['Edit a.ts'], tool: 'Edit', toolInput: { file_path: '/r/a.ts' }, ruleScope: { repoKey: REPO } });
    await r.broker.approve(app(), { cardId: e.cardId, decision: 'always', scope: { kind: 'repo-edits' } });
    expect(r.decide(e.cardId).presence).toBe('fresh');
  });
  it('a click Always binds its scope (B2): replay verifies it; a changed logged scope does not verify', async () => {
    const r = await armed();
    const card = await r.bash('git status');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'always', scope: { kind: 'prefix', prefix: ['git', 'status'] } });
    const d = r.decide(card.cardId);
    expect(d.presence).toBe('click');
    expect(r.of('approval.rule.learned').at(-1)!.payload).toMatchObject({ presence: 'click', clickKeyId: d.clickKeyId });
    expect(r.replay()).toEqual([]);
    const forged = r.rows.map((x) => (x.kind === 'approval.decide' && x.payload.cardId === card.cardId ? { ...x, payload: { ...x.payload, scope: { kind: 'prefix', prefix: ['git'] } } } : x));
    expect(r.replay(forged)).toContain('decision-sig-bad');
    const exact = r.rows.map((x) => (x.kind === 'approval.decide' && x.payload.cardId === card.cardId ? { ...x, payload: { ...x.payload, scope: undefined } } : x));
    expect(r.replay(exact)).toContain('decision-sig-bad');
  });
  it('a failed click falls back to presence (never a silent approval) and revokes the key', async () => {
    const r = await armed();
    const c0 = await r.bash('ls');
    await r.broker.approve(app(), { cardId: c0.cardId, decision: 'allow' });
    r.helper.opts = { ...r.helper.opts, clickSignFails: true };
    const card = await r.bash('pwd');
    const before = r.helper.evaluations;
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId).presence).not.toBe('click');
    expect(r.helper.evaluations - before).toBe(1);
    expect(r.of('approval.click.revoked').at(-1)!.payload.cause).toBe('sign-failed');
  });
  it('conn.close revokes the connection key (logged); a reconnect needs a new key', async () => {
    const r = await armed();
    const c0 = await r.bash('ls');
    await r.broker.approve(app(), { cardId: c0.cardId, decision: 'allow' });
    await r.broker.connectionClosed(A);
    expect(r.of('approval.click.revoked').at(-1)!.payload.cause).toBe('closed');
    expect(r.helper.clicks.has(A)).toBe(false);
    const c1 = await r.bash('pwd');
    await r.broker.approve(app('conn:01HZZZZZZZZZZZZZZZZZZZZZZD'), { cardId: c1.cardId, decision: 'allow' });
    expect(r.of('approval.click.opened')).toHaveLength(2);
    expect(r.replay()).toEqual([]);
  });
  it('a session event (lock) revokes every key; the next decision re-opens one with no presence', async () => {
    const r = await armed();
    const c0 = await r.bash('ls');
    await r.broker.approve(app(), { cardId: c0.cardId, decision: 'allow' });
    r.helper.sessionEvent('screen-lock');
    await r.broker.helperSessionEnded('screen-lock');
    expect(r.of('approval.click.revoked').at(-1)!.payload.cause).toBe('screen-lock');
    const before = r.helper.evaluations;
    const c1 = await r.bash('pwd');
    await r.broker.approve(app(), { cardId: c1.cardId, decision: 'allow' });
    expect(r.decide(c1.cardId).presence).toBe('click');
    expect(r.helper.evaluations).toBe(before);
    expect(r.replay()).toEqual([]);
  });
});

describe('replay (B3, Aegis §5): click keys register only from opened rows that cite a live mode-off row', () => {
  async function logged() {
    const r = rig();
    await r.click.start();
    await r.switchOff();
    await r.ask(app(), 'arm');
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    return { r, cardId: card.cardId };
  }
  const move = (rows: Row[], pred: (x: Row) => boolean, to: (rows: Row[]) => number): Row[] => {
    const i = rows.findIndex(pred);
    const out = [...rows];
    const [x] = out.splice(i, 1);
    out.splice(to(out), 0, x!);
    return out;
  };
  it('FALSIFIER: a click decision before its key opened row', async () => {
    const { r, cardId } = await logged();
    const isDecide = (x: Row) => x.kind === 'approval.decide' && x.payload.cardId === cardId;
    const rows = move(r.rows, isDecide, (o) => o.findIndex((x) => x.kind === 'approval.click.opened'));
    expect(r.replay(rows)).toContain('click-key-unopened');
  });
  it('FALSIFIER: a click decision after its key revoked row', async () => {
    const { r, cardId } = await logged();
    const keyId = r.decide(cardId).clickKeyId;
    const at = r.rows.findIndex((x) => x.kind === 'approval.click.opened');
    const rows = [...r.rows];
    rows.splice(at + 1, 0, { seq: 0, kind: 'approval.click.revoked', payload: { keyId, cause: 'closed' } });
    expect(r.replay(rows)).toContain('click-key-revoked');
  });
  it('FALSIFIER: a click decision after a mode-on row', async () => {
    const { r } = await logged();
    const at = r.rows.findIndex((x) => x.kind === 'approval.click.opened');
    const rows = [...r.rows];
    rows.splice(at + 1, 0, { seq: 0, kind: 'approval.presence.mode', payload: { mode: 'on', cause: 'human' } });
    expect(r.replay(rows)).toContain('click-after-mode-on');
  });
  it('FALSIFIER: an opened row with no live root-signed off row never registers its key', async () => {
    const { r } = await logged();
    const rows = r.rows.filter((x) => !(x.kind === 'approval.presence.mode' && x.payload.mode === 'off'));
    const d = r.replay(rows);
    expect(d).toContain('click-opened-unbacked');
    expect(d).toContain('click-key-unopened');
  });
  it('FALSIFIER: a click decision outside the table, or a non-deny on a peer card, diverges', async () => {
    const { r, cardId } = await logged();
    const asGate = r.rows.map((x) => (x.kind === 'approval.request' && (x.payload.card as Record<string, unknown>)?.cardId === cardId ? { ...x, payload: { ...x.payload, card: { ...(x.payload.card as object), kind: 'gate-class' } } } : x.kind === 'approval.decide' && x.payload.cardId === cardId ? { ...x, payload: { ...x.payload, cardKind: 'gate-class' } } : x));
    expect(r.replay(asGate)).toContain('click-beyond-table');
    const asPeer = r.rows.map((x) => (x.kind === 'approval.request' && (x.payload.card as Record<string, unknown>)?.cardId === cardId ? { ...x, payload: { ...x.payload, card: { ...(x.payload.card as object), flags: ['peer'] } } } : x));
    expect(r.replay(asPeer)).toContain('click-beyond-table');
    // Aegis 8.2.4 H2: a click allow on a loosen-to-auto-work card is flagged by replay
    const asLoosen = r.rows.map((x) => (x.kind === 'approval.request' && (x.payload.card as Record<string, unknown>)?.cardId === cardId ? { ...x, payload: { ...x.payload, card: { ...(x.payload.card as object), kind: 'strictness' }, op: 'mode.loosen', to: 'auto-work' } } : x.kind === 'approval.decide' && x.payload.cardId === cardId ? { ...x, payload: { ...x.payload, cardKind: 'strictness', decision: 'allow' } } : x));
    expect(r.replay(asLoosen)).toContain('click-beyond-table');
  });
});

describe('the rule fold (B5): click learns only with its clickKeyId', () => {
  it('RULE_LEARN_PRESENCE names click; a learned row without the decide row clickKeyId forms no rule', async () => {
    expect(RULE_LEARN_PRESENCE.has('click')).toBe(true);
    const r = rig();
    await r.click.start();
    await r.switchOff();
    await r.ask(app(), 'arm');
    const card = await r.bash('git status');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'always', scope: { kind: 'prefix', prefix: ['git', 'status'] } });
    const chain = (rows: Row[]): RuleRow[] => rows.map((x, i) => ({ seq: i + 1, at: new Date().toISOString(), kind: x.kind, principal: KERNEL, keyId: 'k', payload: x.payload }));
    const book = (rows: Row[]) => {
      const b = new RuleBook({ principal: KERNEL, isKernelKey: () => true });
      for (const x of chain(rows)) b.fold(x);
      return b;
    };
    expect(book(r.rows).list().map((x) => x.presence)).toEqual(['click']);
    const stripped = r.rows.map((x) => (x.kind === 'approval.rule.learned' ? { ...x, payload: { ...x.payload, clickKeyId: undefined } } : x));
    expect(book(stripped).list()).toEqual([]);
    const other = r.rows.map((x) => (x.kind === 'approval.rule.learned' ? { ...x, payload: { ...x.payload, clickKeyId: `click:${'f'.repeat(32)}` } } : x));
    expect(book(other).list()).toEqual([]);
  });
});

describe('defence in depth (Aegis §7 medium): in click mode a GUI XSS is approval authority, so the CSP forbids inline and eval', () => {
  it('script-src is self only: no unsafe-inline, no unsafe-eval, no wasm eval, no nonce or hash escape', () => {
    const csp = contentSecurityPolicy(4321);
    expect(csp).toContain("script-src 'self'");
    for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", "'unsafe-hashes'", 'nonce-', 'sha256-']) expect(csp).not.toContain(loose);
  });
});

describe('Aegis review fixes on #159 (F1-F5)', () => {
  it('F1: a successful arm is logged approval.click.armed{connId, modeRowHash, via:arm}; a refused arm logs none', async () => {
    const r = rig();
    await r.click.start();
    await r.ask(tab(), 'off').catch(() => undefined);
    const cardId = (await r.ask(app(), 'off')) as { cardId: string };
    await r.broker.approve(tab(), { cardId: cardId.cardId, decision: 'allow' }); // decided from a tab: off, NOT armed (F5)
    expect(r.click.off).toBe(true);
    expect(r.click.armed).toBe(false);
    await r.ask(tab(), 'arm').catch(() => undefined);
    expect(r.of('approval.click.armed')).toEqual([]);
    r.helper.opts = { ...r.helper.opts, touch: false };
    await r.ask(app(), 'arm').catch(() => undefined); // a declined password: no row
    expect(r.of('approval.click.armed')).toEqual([]);
    r.helper.opts = { ...r.helper.opts, touch: true };
    await r.ask(app(), 'arm');
    expect(r.of('approval.click.armed').map((x) => x.payload)).toEqual([{ connId: A, modeRowHash: r.helper.mode !== 'unreadable' ? r.helper.mode.rowHash : '', via: 'arm' }]);
  });
  it('F5: the off card decided on the app also arms this launch (one password in all), logged via off-card', async () => {
    const r = rig();
    await r.click.start();
    const before = r.helper.evaluations;
    await r.switchOff();
    expect(r.click.armed).toBe(true);
    expect(r.of('approval.click.armed').map((x) => x.payload.via)).toEqual(['off-card']);
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId).presence).toBe('click');
    expect(r.helper.evaluations - before).toBe(1);
    expect(r.replay()).toEqual([]);
  });
  it('F4: replay refuses a click decision whose connId is not its key opened row connId', async () => {
    const r = rig();
    await r.click.start();
    await r.switchOff();
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    const moved = r.rows.map((x) => (x.kind === 'approval.decide' && x.payload.cardId === card.cardId ? { ...x, payload: { ...x.payload, connId: B } } : x));
    expect(r.replay(moved)).toContain('click-conn-mismatch');
  });
  it('F2: the password dialog says exactly the one sentence the GUI shows', () => {
    expect(CLICK_ARM_PROMPT).toContain(CLICK_UNLOCK_LASTS);
    expect(CLICK_UNLOCK_LASTS).toBe('Clicks stay unlocked until you quit Gnomon. Locking the Mac pauses them; after you unlock the Mac, they resume without asking for your password again.');
  });
  it('F3: the golden field-7 vectors are exactly the kernel preimage of an exact and a prefix click Always', () => {
    const v = (JSON.parse(readFileSync(new URL('../../gnomon-contracts/test/fixtures/click-approve-vectors.json', import.meta.url), 'utf8')) as { vectors: Array<{ name: string; message: string; refused: string | null }> }).vectors;
    const at = (n: string) => v.find((x) => x.name === n)!;
    const m = (d: string) => clickApproveMessage({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ', cardKind: 'permission', cardClass: 'reversible', decision: 'always', contentHash: `sha256:${'a'.repeat(64)}`, approver: 'p:abcdefgh/matt', answerDigest: d }).toString('utf8');
    expect(clickScopeDigest(null)).toBe('sha256:8e524d809de47f260fd6162fadebdfc39b0f26717be718e7f3fa514cb556482e');
    expect(clickScopeDigest({ kind: 'prefix', prefix: ['git', 'status'] })).toBe('sha256:8d55a7cd57ac28f7af05e043d9ab4b35a250f3966bf0fa79dc924d7842ad0794');
    expect(at('golden field 7: an exact always binds {kind:exact}')).toEqual({ name: 'golden field 7: an exact always binds {kind:exact}', message: m(clickScopeDigest(null)), refused: null });
    expect(at('golden field 7: a prefix always binds its words').message).toBe(m(clickScopeDigest({ kind: 'prefix', prefix: ['git', 'status'] })));
  });
});

describe('RefusedError shape', () => {
  it('a refused approve is still a RefusedError (the click path adds none of its own)', async () => {
    const r = rig();
    await r.click.start();
    expect(await refusal(r.broker.approve(app(), { cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ', decision: 'allow' }))).toBeInstanceOf(RefusedError);
  });
});

/* ── #wrapper-identity (8.2.4, TD-2026-11-30-560): a verified Gnomon.app arms the launch with no password ─────────── */

const CDHASH = 'ab'.repeat(20);
const VERIFIED: WrapperIdentityAnswer = { ok: true, identifier: WRAPPER_IDENTIFIER, teamId: 'SW4BMQ8PNL', cdhash: CDHASH, pid: 4242 };

/** Touch ID turned off from a tab (no off-card arm), then the kernel restarts over the same log and helper. */
async function offThenRestart(o: { identity?: WrapperIdentityAnswer; version?: string } = {}) {
  const first = rig(o.version ? { version: o.version } : {});
  await first.click.start();
  await first.switchOff(tab());
  const r = rig({ helper: first.helper, rows: first.rows, ...(o.identity ? { identity: o.identity } : {}) });
  await r.click.start();
  expect(r.click.off).toBe(true);
  return r;
}

describe('wrapper identity (#wrapper-identity): the signed helper vouches for Gnomon.app, no password', () => {
  it('FALSIFIER: identity ok arms via app-identity and never calls provePresence; the first click is a click', async () => {
    const r = await offThenRestart({ identity: VERIFIED });
    expect(r.asked.identity).toBe(1);
    const id = r.of('wrapper.identity');
    expect(id.map((x) => x.payload)).toEqual([{ ok: true, identifier: WRAPPER_IDENTIFIER, teamId: 'SW4BMQ8PNL', cdhash: CDHASH, pid: 4242 }]);
    // the app's status reads armed (no password prompt in the GUI); a tab does not
    expect(r.requests.status(app())).toMatchObject({ armed: true, armedVia: 'app-identity' });
    expect(r.requests.status(tab())).toMatchObject({ armed: false, armedVia: null });
    const before = r.helper.evaluations;
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId)).toMatchObject({ presence: 'click' });
    expect(r.helper.evaluations).toBe(before);
    expect(r.asked.presence).toBe(0);
    const armed = r.of('approval.click.armed');
    expect(armed.map((x) => x.payload)).toEqual([{ connId: A, modeRowHash: r.helper.mode.rowHash, via: 'app-identity', wrapperCdhash: CDHASH }]);
    // the armed row lands before the click key opens, and every row is a valid closed payload
    expect(r.rows.findIndex((x) => x.kind === 'approval.click.armed')).toBeLessThan(r.rows.findIndex((x) => x.kind === 'approval.click.opened'));
    for (const x of [...id, ...armed]) expect(validateKindPayload(x.kind, x.payload)).toEqual([]);
    expect(r.click.status()).toMatchObject({ armed: true, armedVia: 'app-identity' });
    // an explicit arm from the app takes no password either
    expect(await r.ask(app(), 'arm')).toEqual({ armed: true });
    expect(r.asked.presence).toBe(0);
    expect(r.replay()).toEqual([]);
  });
  it('identity ok never arms a tab, gui.open or the CLI', async () => {
    const r = await offThenRestart({ identity: VERIFIED });
    expect(await refusal(r.ask(tab(), 'arm'))).toBeInstanceOf(ClickModeRefusal);
    expect(await refusal(r.ask(cli(), 'arm'))).toBeInstanceOf(ClickModeRefusal);
    const card = await r.bash('ls');
    await r.broker.approve(tab(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId).presence).not.toBe('click');
    expect(r.of('approval.click.armed')).toEqual([]);
  });
  it('a failed check logs wrapper.identity{ok:false, why} and arm() is the password, exactly as before', async () => {
    const r = await offThenRestart({ identity: { ok: false, why: 'requirement-failed' } });
    expect(r.of('wrapper.identity').map((x) => x.payload)).toEqual([{ ok: false, why: 'requirement-failed' }]);
    expect(r.requests.status(app())).toMatchObject({ armed: false, armedVia: null });
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.decide(card.cardId).presence).not.toBe('click');
    const before = r.helper.evaluations;
    await r.ask(app(), 'arm');
    expect(r.helper.evaluations - before).toBe(1);
    expect(r.asked.presence).toBe(1);
    expect(r.of('approval.click.armed').map((x) => x.payload.via)).toEqual(['arm']);
    expect(r.asked.identity).toBe(1); // asked once per helper life, never again on arm
  });
  it('a helper older than 1.12.0 is never asked the op: helper-old, then the password', async () => {
    const r = await offThenRestart({ version: '1.11.1' }); // the real HelperApprovalsKey path over the fake helper
    expect(r.of('wrapper.identity').map((x) => x.payload)).toEqual([{ ok: false, why: 'helper-old' }]);
    // the op itself never goes to an old helper
    const old = new FakeHelper(GEN, { version: '1.11.1' });
    const sent: string[] = [];
    const req = old.request.bind(old);
    old.request = (q: Record<string, unknown>, t?: number) => (sent.push(String(q.op)), req(q, t));
    const ak = new HelperApprovalsKey({ gen: GEN, approvalsPublicKeyPem: old.publicPem('approvals') }, HUMAN, old);
    expect(await ak.wrapperIdentity()).toEqual({ ok: false, why: 'helper-old' });
    expect(sent).not.toContain('wrapper.identity');
    const before = r.helper.evaluations;
    await r.ask(app(), 'arm');
    expect(r.helper.evaluations - before).toBe(1);
    expect(r.of('approval.click.armed').map((x) => x.payload.via)).toEqual(['arm']);
  });
  it('a 1.12.0 helper that refuses the op (caller-refused, or unknown) is helper-error, never a verified wrapper', async () => {
    const helper = new FakeHelper(GEN, { version: '1.12.0' });
    const ak = new HelperApprovalsKey({ gen: GEN, approvalsPublicKeyPem: helper.publicPem('approvals') }, HUMAN, helper);
    expect(await ak.wrapperIdentity()).toEqual({ ok: false, why: 'helper-error' });
  });
  it('Touch ID on: the kernel never asks for the wrapper identity', async () => {
    const r = rig({ identity: VERIFIED });
    await r.click.start();
    expect(r.click.off).toBe(false);
    const card = await r.bash('ls');
    await r.broker.approve(app(), { cardId: card.cardId, decision: 'allow' });
    expect(r.asked.identity).toBe(0);
    expect(r.of('wrapper.identity')).toEqual([]);
    expect(r.requests.status(app())).toMatchObject({ mode: 'on', armed: false, armedVia: null });
  });
  it('a helper exit disarms an identity arm; the respawned helper is asked again before the next click', async () => {
    const r = await offThenRestart({ identity: VERIFIED });
    const c1 = await r.bash('ls');
    await r.broker.approve(app(), { cardId: c1.cardId, decision: 'allow' });
    expect(r.click.armed).toBe(true);
    r.click.helperExited();
    expect(r.click.armed).toBe(false);
    expect(r.click.wrapperCdhash).toBeNull();
    const c2 = await r.bash('pwd');
    await r.broker.approve(app(), { cardId: c2.cardId, decision: 'allow' });
    expect(r.asked.identity).toBe(2);
    expect(r.decide(c2.cardId).presence).toBe('click');
    expect(r.asked.presence).toBe(0);
  });
  it('a password arm survives a helper exit (only the identity verdict dies with the helper)', async () => {
    const r = await offThenRestart({ identity: { ok: false, why: 'no-channel' } });
    await r.ask(app(), 'arm');
    r.click.helperExited();
    expect(r.click.status()).toMatchObject({ armed: true, armedVia: 'arm' });
  });
});

describe('readWrapperIdentity: the kernel holds the helper answer to its own pairing (F9)', () => {
  const ok = (identifier: string, teamId = 'SW4BMQ8PNL') => ({ identity: { ok: true, identifier, teamId, cdhash: CDHASH, pid: 77 } });
  it('a release kernel takes only gnomon.wrapper; a dev SEA kernel only gnomon.wrapper.dev', () => {
    expect(readWrapperIdentity(ok(WRAPPER_IDENTIFIER), null)).toMatchObject({ ok: true, identifier: WRAPPER_IDENTIFIER });
    expect(readWrapperIdentity(ok(WRAPPER_DEV_IDENTIFIER), null)).toEqual({ ok: false, why: 'dev-identifier' });
    expect(readWrapperIdentity(ok(WRAPPER_DEV_IDENTIFIER), 'dev')).toMatchObject({ ok: true, identifier: WRAPPER_DEV_IDENTIFIER });
    expect(readWrapperIdentity(ok(WRAPPER_IDENTIFIER), 'dev')).toEqual({ ok: false, why: 'requirement-failed' });
    expect(readWrapperIdentity(ok('gnomon.wrapper.probe'), null)).toEqual({ ok: false, why: 'requirement-failed' });
  });
  it('another team, a malformed answer or a helper-claimed helper-old fail closed', () => {
    expect(readWrapperIdentity(ok(WRAPPER_IDENTIFIER, 'ABCDE12345'), null)).toEqual({ ok: false, why: 'requirement-failed' });
    expect(readWrapperIdentity({ identity: { ok: true, identifier: WRAPPER_IDENTIFIER, teamId: 'SW4BMQ8PNL', cdhash: 'XYZ', pid: 77 } }, null)).toEqual({ ok: false, why: 'helper-error' });
    expect(readWrapperIdentity({ identity: { ok: true, identifier: WRAPPER_IDENTIFIER, teamId: 'SW4BMQ8PNL', cdhash: CDHASH, pid: 1 } }, null)).toEqual({ ok: false, why: 'helper-error' });
    expect(readWrapperIdentity({}, null)).toEqual({ ok: false, why: 'helper-error' });
    expect(readWrapperIdentity({ identity: { ok: false, why: 'pid-mismatch' } }, null)).toEqual({ ok: false, why: 'pid-mismatch' });
    expect(readWrapperIdentity({ identity: { ok: false, why: 'helper-old' } }, null)).toEqual({ ok: false, why: 'helper-error' });
    expect(readWrapperIdentity({ identity: { ok: false, why: 'made-up' } }, null)).toEqual({ ok: false, why: 'helper-error' });
  });
});
