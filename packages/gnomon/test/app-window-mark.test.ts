/**
 * #app-window (design 2.8; Aegis R1): the opened-by-an-app mark. The mark is set at the launch (GuiAccess.mint and
 * exchange), carried through a resume record, read by the dispatcher's window mark, and checked by the broker on the
 * plain field it is handed. A record or a launch without the mark counts as opened by an app.
 */
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RefusedError } from '@a-company/gnomon-contracts';
import { appWindowFacts, appWindowMayWiden } from '../src/kernel/apps/window-facts.js';
import { windowMarkOf } from '../src/kernel/socket/dispatch.js';
import { GuiAccess } from '../src/kernel/web/launch.js';
import { ResumeGate, parseResumeRecord, resumeRecordOf, mintResumeToken, type ResumeRecord } from '../src/kernel/web/resume.js';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { approveMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { mintTestPresence } from '../src/kernel/testing.js';

const HUMAN = 'p:abcdefgh/matt';
const AGENT = 'p:abcdefgh/s-01hzzzzz';
const KERNEL = 'p:abcdefgh/kernel';
const CONN = 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA';
const HUMAN_GUI_OWN = { connId: CONN, principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui', openedByApp: false };
const HUMAN_GUI_APP = { connId: CONN, principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui', openedByApp: true };

function rigBroker() {
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const ring = new KeyRing();
  ring.addEd25519(kernel.publicKeyPem);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyId = ring.addP256(publicKey);
  const sig = (cardId: string, decision: string, contentHash: string, approver = HUMAN) =>
    cryptoSign('sha256', signaturePreimage('approve', approveMessage({ cardId, decision, cardContentHash: contentHash, approverPrincipalId: approver })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
  const now = Date.UTC(2026, 11, 25, 12);
  const broker = new ApprovalBroker({
    kernel,
    kernelPrincipal: KERNEL,
    log: async () => undefined,
    approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)),
    presence,
    clock: () => now,
    mono: () => now,
    guiSessions: () => 1,
  });
  return { broker, sig };
}

async function permissionCard(b: ApprovalBroker) {
  return b.raise({ kind: 'permission', requestedBy: AGENT, attended: true, detail: { tool: 'Bash', input: 'rm -rf build/' }, lines: ['Bash: rm -rf build/'], tool: 'Bash', toolInput: { command: 'rm -rf build/' }, ruleScope: { repoKey: 'sha256:' + '0'.repeat(64) } });
}

async function refusalOf(p: Promise<unknown>): Promise<{ code: string; reason?: string }> {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(RefusedError);
  const r = (e as RefusedError).refusal;
  return { code: r.code, reason: r.data?.reason as string | undefined };
}

describe('#app-window: the facts of a connection', () => {
  it('a page with no mark counts as opened by an app; only a mark of false is the person\'s own page', () => {
    expect(appWindowFacts({ credential: 'gui', surface: 'browser' })).toEqual({ ownWindow: false, openedByApp: true, known: false, landing: false });
    expect(appWindowFacts({ credential: 'gui', surface: 'browser', openedByApp: false })).toEqual({ ownWindow: false, openedByApp: false, known: true, landing: false });
    expect(appWindowFacts({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: false })).toEqual({ ownWindow: true, openedByApp: false, known: true, landing: true });
  });

  it('Gnomon\'s own window is app-bound and not opened by an app; an app-bound window with the app mark is not its own', () => {
    expect(appWindowFacts({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: true })).toEqual({ ownWindow: false, openedByApp: true, known: false, landing: false });
    expect(appWindowFacts({ credential: 'gui', surface: 'browser', appBound: true, openedByApp: false })).toEqual({ ownWindow: false, openedByApp: false, known: true, landing: false });
    expect(appWindowFacts({ credential: 'device', surface: 'cli' })).toEqual({ ownWindow: false, openedByApp: false, known: false, landing: false });
    expect(appWindowMayWiden(appWindowFacts({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: true }))).toBe(false);
    expect(appWindowMayWiden(appWindowFacts({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: false }))).toBe(true);
    expect(appWindowMayWiden(appWindowFacts({ credential: 'gui', surface: 'browser', openedByApp: false }))).toBe(false);
  });
});

describe('#app-window: the mark at the launch and in the resume record', () => {
  it('a launch carries the mark it was minted with, and a show\'s launch is marked', () => {
    const g = new GuiAccess(() => Date.UTC(2026, 11, 25));
    const shown = g.mint({ deviceId: 'dev-1', principal: HUMAN, askedBy: 'conn:a', openedByApp: true });
    const own = g.mint({ deviceId: 'dev-1', principal: HUMAN, askedBy: 'conn:a', openedByApp: false });
    const x1 = g.exchange(shown.launchToken, 'conn:page1');
    const x2 = g.exchange(own.launchToken, 'conn:page2');
    expect(x1).toMatchObject({ kind: 'fresh', binding: { openedByApp: true } });
    expect(x2).toMatchObject({ kind: 'fresh', binding: { openedByApp: false } });
  });

  it('a launch with no mark at all counts as opened by an app', () => {
    const g = new GuiAccess(() => Date.UTC(2026, 11, 25));
    const t = g.mint({ deviceId: 'dev-1', principal: HUMAN, askedBy: 'conn:a' });
    const x = g.exchange(t.launchToken, 'conn:page');
    expect(x.kind).toBe('fresh');
    if (x.kind === 'fresh') expect(appWindowFacts({ credential: 'gui', surface: 'browser', ...(x.binding.openedByApp !== undefined ? { openedByApp: x.binding.openedByApp } : {}) }).openedByApp).toBe(true);
  });

  it('a resume keeps the mark of the page it resumes; a record without the mark is not resumable at all', () => {
    const now = Date.UTC(2026, 11, 25, 12);
    const token = mintResumeToken();
    const marked = resumeRecordOf(token, { principal: HUMAN, deviceId: 'dev-1', ns: 'ns-1', openedByApp: true }, now);
    const gate = new ResumeGate({ record: marked, ns: 'ns-1', isHumanDevice: () => true, now: () => now });
    expect(gate.exchange(token)).toMatchObject({ kind: 'fresh', binding: { openedByApp: true } });
    const own = resumeRecordOf(token, { principal: HUMAN, deviceId: 'dev-1', ns: 'ns-1', openedByApp: false }, now);
    expect(new ResumeGate({ record: own, ns: 'ns-1', isHumanDevice: () => true, now: () => now }).exchange(token)).toMatchObject({ kind: 'fresh', binding: { openedByApp: false } });

    // a record an older Gnomon wrote (no mark) is refused when it is handed over: the page gets the unknown-token answer
    const unmarkedRaw = { schemaVersion: 'gnomon-gui-resume:v1', digest: marked.digest, principal: HUMAN, deviceId: 'dev-1', ns: 'ns-1', mintedAt: now, expiresAt: now + 1000 };
    expect(parseResumeRecord(unmarkedRaw, now)).toBeNull();
    const none = new ResumeGate({ record: parseResumeRecord(unmarkedRaw, now), ns: 'ns-1', isHumanDevice: () => true, now: () => now });
    expect(none.exchange(token)).toEqual({ kind: 'unknown' });
    // and a record that reaches the gate without a mark (a caller that skipped the parse) is still not resumed
    const bypass = new ResumeGate({ record: { ...unmarkedRaw, openedByApp: undefined } as unknown as ResumeRecord, ns: 'ns-1', isHumanDevice: () => true, now: () => now });
    expect(bypass.exchange(token)).toEqual({ kind: 'unknown' });
    expect(parseResumeRecord({ ...marked, openedByApp: 'yes' } as unknown as Record<string, unknown>, now)).toBeNull();
  });
});

describe('#app-window: the dispatcher hands the broker plain fields', () => {
  const appWin = { approveFor: (connId: string) => connId === 'conn:app-window' };

  it('a gui page opened by an app is marked, and its approval is allowed only when the app allows it', () => {
    expect(windowMarkOf({ connId: 'conn:app-window', credential: 'gui', openedByApp: true }, appWin)).toEqual({ openedByApp: true, appWindowApprove: true });
    expect(windowMarkOf({ connId: 'conn:page', credential: 'gui', openedByApp: true }, appWin)).toEqual({ openedByApp: true, appWindowApprove: false });
    expect(windowMarkOf({ connId: 'conn:page', credential: 'gui', openedByApp: undefined }, undefined)).toEqual({ openedByApp: true, appWindowApprove: false });
  });

  it('the person\'s own page, a device and a CLI carry no app-window mark that would refuse them', () => {
    expect(windowMarkOf({ connId: 'conn:own', credential: 'gui', openedByApp: false }, appWin)).toEqual({ openedByApp: false, appWindowApprove: false });
    expect(windowMarkOf({ connId: 'conn:dev', credential: 'device' }, appWin)).toEqual({});
    expect(windowMarkOf({ connId: 'conn:read', credential: 'read-token' }, appWin)).toEqual({});
  });
});

describe('#app-window: the broker refuses a marked page that approves', () => {
  const rig = rigBroker();

  it('a marked page may deny; every other decision is refused app-window while appWindowApprove is off', async () => {
    const card = await permissionCard(rig.broker);
    const x = await refusalOf(rig.broker.approve({ ...HUMAN_GUI_APP }, { cardId: card.cardId, decision: 'allow', decisionSig: rig.sig(card.cardId, 'allow', card.contentHash) }));
    expect(x).toMatchObject({ code: 'FORBIDDEN', reason: 'app-window' });
    const always = await refusalOf(rig.broker.approve({ ...HUMAN_GUI_APP }, { cardId: card.cardId, decision: 'always', decisionSig: rig.sig(card.cardId, 'always', card.contentHash) }));
    expect(always).toMatchObject({ code: 'FORBIDDEN', reason: 'app-window' });
    expect(rig.broker.card(card.cardId)!.state).toBe('pending');
    const denied = await rig.broker.approve({ ...HUMAN_GUI_APP }, { cardId: card.cardId, decision: 'deny', decisionSig: rig.sig(card.cardId, 'deny', card.contentHash) });
    expect(denied.state).toBe('decided');
  });

  it('with appWindowApprove on for that app, the marked page may approve (read at the press)', async () => {
    const card = await permissionCard(rig.broker);
    const ctx = { ...HUMAN_GUI_APP, appWindowApprove: true };
    const decided = await rig.broker.approve(ctx, { cardId: card.cardId, decision: 'allow', decisionSig: rig.sig(card.cardId, 'allow', card.contentHash) });
    expect(decided.state).toBe('decided');
  });

  it('the person\'s own page is not app-window refused', async () => {
    const card = await permissionCard(rig.broker);
    const x = await refusalOf(rig.broker.approve({ ...HUMAN_GUI_OWN }, { cardId: card.cardId, decision: 'allow', decisionSig: rig.sig(card.cardId, 'allow', card.contentHash) })).catch(() => ({ code: 'ok', reason: undefined }));
    expect(x.reason).not.toBe('app-window');
  });

  it('a presence prompt that is open is reported (a show waits for it)', () => {
    expect(rig.broker.presencePromptOpen()).toBe(false);
  });
});

describe('#app-window: which decisions a page an app opened may make (every kind, every decision)', () => {
  it('the walk: non-approving exactly where the table says deny-direction or withdraw; unknown kinds and decisions approve', async () => {
    const { KIND_DECISIONS, CLICK_DENY_DECISIONS, baseClass, isNonApprovingDecision } = await import('../src/kernel/broker/classes.js');
    const { CARD_DECISIONS } = await import('@a-company/gnomon-contracts');
    let checked = 0;
    for (const kind of Object.keys(KIND_DECISIONS)) {
      for (const decision of CARD_DECISIONS as readonly string[]) {
        const expected = CLICK_DENY_DECISIONS.includes(decision) || baseClass(kind, decision) === 'none';
        expect(isNonApprovingDecision(kind, decision), `${kind} ${decision}`).toBe(expected);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
    for (const decision of CARD_DECISIONS as readonly string[]) expect(isNonApprovingDecision('not-a-kind', decision), decision).toBe(CLICK_DENY_DECISIONS.includes(decision) || decision === 'withdraw');
    expect(isNonApprovingDecision('permission', 'allow')).toBe(false);
    expect(isNonApprovingDecision('permission', 'always')).toBe(false);
    expect(isNonApprovingDecision('permission', 'deny')).toBe(true);
    expect(isNonApprovingDecision('app-pair', 'accept')).toBe(false);
    expect(isNonApprovingDecision('app-pair', 'reject')).toBe(true);
    expect(isNonApprovingDecision('loop-choice', 'stop')).toBe(true);
    expect(isNonApprovingDecision('loop-choice', 'continue')).toBe(false);
    expect(isNonApprovingDecision('permission', 'withdraw')).toBe(true);
  });

  it('the broker: a marked page is refused app-window for each approving decision of a permission card, and never for a non-approving one', async () => {
    const { CARD_DECISIONS } = await import('@a-company/gnomon-contracts');
    const { isNonApprovingDecision } = await import('../src/kernel/broker/classes.js');
    const rig = rigBroker();
    const card = await permissionCard(rig.broker);
    for (const decision of CARD_DECISIONS as readonly string[]) {
      const out = await rig.broker.approve({ ...HUMAN_GUI_APP }, { cardId: card.cardId, decision, decisionSig: rig.sig(card.cardId, decision, card.contentHash) }).then(
        () => ({ reason: 'ok' }),
        (e: unknown) => ({ reason: (e as RefusedError).refusal.data?.reason as string | undefined }),
      );
      if (isNonApprovingDecision('permission', decision)) expect(out.reason, decision).not.toBe('app-window');
      else expect(out.reason, decision).toBe('app-window');
      if (decision === 'deny') break; // the card is decided: the walk ends with its one non-approving answer
    }
  });
});

describe('#app-window: who may widen, by home and by the page', () => {
  const page = (o: { credential?: string; surface?: string; appBound?: boolean; openedByApp?: boolean }) => appWindowFacts({ ...o, surface: o.surface ?? null });
  const cases: Array<[string, ReturnType<typeof page>, boolean, boolean]> = [
    // [name, facts, may widen in a normal home, may widen in a development home]
    ['own wrapper window (app-bound, not opened by an app)', page({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: false }), true, true],
    ['plain gui page known not opened by an app', page({ credential: 'gui', surface: 'browser', openedByApp: false }), false, true],
    ['page marked opened by an app', page({ credential: 'gui', surface: 'browser', openedByApp: true }), false, false],
    ['app-bound window marked opened by an app', page({ credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: true }), false, false],
    ['gui page of unknown origin (no mark)', page({ credential: 'gui', surface: 'browser' }), false, false],
    ['app-bound window of unknown origin (no mark)', page({ credential: 'gui', surface: 'wrapper', appBound: true }), false, false],
    ['device connection (not a page)', page({ credential: 'device', surface: 'cli', openedByApp: false }), false, false],
    ['read-token connection', page({ credential: 'read-token', openedByApp: false }), false, false],
  ];
  for (const [name, f, normal, dev] of cases) {
    it(`${name}: normal home ${normal}, development home ${dev}`, () => {
      expect(appWindowMayWiden(f)).toBe(normal);
      expect(appWindowMayWiden(f, { developmentHome: false })).toBe(normal);
      expect(appWindowMayWiden(f, { developmentHome: true })).toBe(dev);
    });
  }
});

describe('#app-window: the development rule comes only from the start options (Aegis wiring finding 2)', () => {
  it('the kernel never reads the marker file: a real start with the marker present refuses to widen, and only gnomon dev up passes developmentHome', async () => {
    const fs = await import('node:fs');
    const daemon = fs.readFileSync(new URL('../src/kernel/lifecycle/daemon.ts', import.meta.url), 'utf8');
    expect(daemon).not.toContain('DEV_HOME_MARKER_FILE');
    expect(daemon).not.toContain('existsSync(path.join(home, DEV');
    expect(daemon).toContain('createAppRequests(() => appHost, undefined, { developmentHome: opts.developmentHome === true })');
    expect(daemon).toMatch(/developmentHome\?: boolean/);
    const dev = fs.readFileSync(new URL('../src/cli/dev-cli.ts', import.meta.url), 'utf8');
    expect(dev).toContain('developmentHome: true');
  });
});
