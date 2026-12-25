/**
 * #app-window-gate (Aegis wiring finding 5, step 3 item 6): an approval whose window loses its right while the password
 * prompt is open does not complete. Through the real dispatcher and the real broker: the press passes the gate, the person
 * turns appWindowApprove off (or the window moves to another session) while the presence prompt waits, and when the prompt
 * ends the broker re-reads the window (the dispatcher's isLive) and refuses `gone`. The card stays pending; no decision row.
 */
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { approveMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { createKernelDispatcher } from '../src/kernel/socket/index.js';
import { mintTestPresence } from '../src/kernel/testing.js';

const HUMAN = 'p:abcdefgh/matt';
const AGENT = 'p:abcdefgh/s-01hzzzzz';
const KERNEL = 'p:abcdefgh/kernel';
const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER_HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAW';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function until(what: string, ok: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The real broker, with a presence prompt that waits for `gate`, a root key that signs decisions, and the rows it writes. */
function rigBroker(gate: Promise<void>) {
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const ring = new KeyRing();
  ring.addEd25519(kernel.publicKeyPem);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyId = ring.addP256(publicKey);
  const sig = (cardId: string, decision: string, contentHash: string) =>
    cryptoSign('sha256', signaturePreimage('approve', approveMessage({ cardId, decision, cardContentHash: contentHash, approverPrincipalId: HUMAN })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const presence: PresenceProvider = {
    prove: async (req) => {
      await gate; // the password prompt is on screen until the test releases it
      return mintTestPresence(req.purpose, { bind: req.binding });
    },
  };
  const rows: string[] = [];
  const now = Date.UTC(2026, 11, 25, 12);
  const broker = new ApprovalBroker({
    kernel,
    kernelPrincipal: KERNEL,
    log: async (kind) => void rows.push(kind),
    approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)),
    presence,
    clock: () => now,
    mono: () => now,
    guiSessions: () => 1,
  });
  return { broker, sig, rows };
}

describe('#app-window-gate: an approval whose window loses its right while the prompt is open does not complete', () => {
  it('appWindowApprove turned off during the password prompt: the press is refused gone, the card stays pending, no decision row', async () => {
    const release = deferred();
    const { broker, sig, rows } = rigBroker(release.promise);
    const card = await broker.raise({ kind: 'permission', requestedBy: AGENT, hsid: HSID, attended: true, detail: { tool: 'Bash', input: 'rm -rf build/' }, lines: ['Bash: rm -rf build/'], tool: 'Bash', toolInput: { command: 'rm -rf build/' }, ruleScope: { repoKey: 'sha256:' + '0'.repeat(64) } });
    let approve = true;
    const d = createKernelDispatcher({
      authenticator: {
        now: () => Date.now(),
        checkToken: () => ({ ok: true }),
        authenticate: (s: Record<string, unknown>) => {
          Object.assign(s, { phase: 'authenticated', principal: HUMAN, principalKind: 'human', deviceId: 'dev:abcdefgh/mac', credential: 'gui', openedByApp: true });
          return { ok: true, credential: 'gui', principal: HUMAN, deviceId: 'dev:abcdefgh/mac', via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
        },
      } as never,
      status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial', source: 'test' }), root: () => ({ state: 'dev-test', rootKeyId: null }) } as never,
      log: async () => undefined,
      approvals: { approve: (ctx: unknown, params: unknown) => broker.approve(ctx as never, params as never) } as never,
      requests: {
        appWindow: {
          request: async () => ({}),
          approveFor: () => approve,
          gateDeps: { sessionOf: () => HSID, approveFor: () => approve, cardOf: (cardId: string) => (cardId === card.cardId ? { hsid: HSID, kind: 'permission' } : undefined) },
        },
      } as never,
    } as never);
    const ctx = { connId: 'conn:app-window', closed: false, authed: 0, close() { ctx.closed = true; }, authenticated() { ctx.authed++; }, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
    d.onConnect(ctx as never);
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human', credential: 'gui' } } }, ctx as never);

    const params = { cardId: card.cardId, decision: 'allow', decisionSig: sig(card.cardId, 'allow', card.contentHash) };
    const press = d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method: 'approve', params }, ctx as never).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    await until('the password prompt is open', () => broker.presencePromptOpen());
    approve = false; // the person turns the app's approve off while the prompt waits
    release.resolve();
    const out = await press;
    expect(out.ok).toBe(false);
    const refusal = (out as { e: { refusal?: { code?: string; data?: { reason?: string } } } }).e.refusal;
    expect(refusal?.code).toBe('ENGINE');
    expect(refusal?.data?.reason).toBe('gone');
    expect((out as { e: { message?: string } }).e.message ?? '').toMatch(/window lost its right to approve/);
    expect(broker.card(card.cardId)?.state).toBe('pending');
    expect(rows.filter((k) => k === 'approval.decide')).toEqual([]);
  });

  it('the window moves to another session during the prompt: the press is refused gone, and nothing is decided', async () => {
    const release = deferred();
    const { broker, sig, rows } = rigBroker(release.promise);
    const card = await broker.raise({ kind: 'permission', requestedBy: AGENT, hsid: HSID, attended: true, detail: { tool: 'Bash', input: 'rm -rf build/' }, lines: ['Bash: rm -rf build/'], tool: 'Bash', toolInput: { command: 'rm -rf build/' }, ruleScope: { repoKey: 'sha256:' + '0'.repeat(64) } });
    let shown = HSID;
    const d = createKernelDispatcher({
      authenticator: {
        now: () => Date.now(),
        checkToken: () => ({ ok: true }),
        authenticate: (s: Record<string, unknown>) => {
          Object.assign(s, { phase: 'authenticated', principal: HUMAN, principalKind: 'human', deviceId: 'dev:abcdefgh/mac', credential: 'gui', openedByApp: true });
          return { ok: true, credential: 'gui', principal: HUMAN, deviceId: 'dev:abcdefgh/mac', via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
        },
      } as never,
      status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial', source: 'test' }), root: () => ({ state: 'dev-test', rootKeyId: null }) } as never,
      log: async () => undefined,
      approvals: { approve: (ctx: unknown, params: unknown) => broker.approve(ctx as never, params as never) } as never,
      requests: {
        appWindow: {
          request: async () => ({}),
          approveFor: () => true,
          gateDeps: { sessionOf: () => shown, approveFor: () => true, cardOf: (cardId: string) => (cardId === card.cardId ? { hsid: HSID, kind: 'permission' } : undefined) },
        },
      } as never,
    } as never);
    const ctx = { connId: 'conn:app-window-2', closed: false, authed: 0, close() { ctx.closed = true; }, authenticated() { ctx.authed++; }, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
    d.onConnect(ctx as never);
    await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who: { kind: 'human', credential: 'gui' } } }, ctx as never);
    const params = { cardId: card.cardId, decision: 'allow', decisionSig: sig(card.cardId, 'allow', card.contentHash) };
    const press = d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method: 'approve', params }, ctx as never).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    await until('the password prompt is open', () => broker.presencePromptOpen());
    shown = OTHER_HSID;
    release.resolve();
    const out = await press;
    expect(out.ok).toBe(false);
    expect((out as { e: { refusal?: { data?: { reason?: string } } } }).e.refusal?.data?.reason).toBe('gone');
    expect(broker.card(card.cardId)?.state).toBe('pending');
    expect(rows.filter((k) => k === 'approval.decide')).toEqual([]);
  });
});
