/**
 * Shared rig of the run-mode tests (test/run-modes.test.ts, test/run-modes-session.test.ts): a REAL
 * #approval-broker with a software approvals key and a scripted presence provider, a RunModeBook folding the rig's
 * rows as kernel-signed, and the RunModeControl over them.
 */
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { expect } from 'vitest';
import { RefusedError } from '@a-company/gnomon-contracts';
import { ApprovalBroker, approvalsKeyFrom, PresenceDenied, RunModeBook, RunModeControl, type PresenceProvider } from '../src/kernel/broker/index.js';
import { decisionMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import { mintTestPresence } from '../src/kernel/testing.js';

export const HUMAN = 'p:abcdefgh/founder';
export const KP = 'p:abcdefgh/kernel';
const GUI = { connId: 'conn:gui', principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' } as const;
export const ASK_GUI = { connId: 'conn:gui', principal: HUMAN, principalClass: 'human', credential: 'gui' } as const;
export const HSID_A = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';

export const errOf = async (p: Promise<unknown>): Promise<RefusedError> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(RefusedError);
  return e as RefusedError;
};

/** A gate a test opens itself (an injected delay with no clock). */
export function gate(): { p: Promise<void>; open: () => void } {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}
/** Let everything that can run without the held row run (event-loop turns, never a time). */
export async function settle(turns = 50): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

/** The run-mode view over a rig's own rows, folded on every read (as the daemon's book over the log). */
export function modesOver(rows: () => ReadonlyArray<{ kind: string; payload: Record<string, unknown> }>, scope: (hsid: string) => { hsid: string; repoKey: string; cwd: string } | null, o: { configDefault?: () => 'auto-edits'; userHome?: string } = {}) {
  const book = new RunModeBook({ principal: KP, isKernelKey: () => true });
  let n = 0;
  const control = new RunModeControl({
    broker: {} as never,
    book: () => {
      for (const all = rows(); n < all.length; n++) book.fold({ seq: n + 1, kind: all[n]!.kind, principal: KP, keyId: 'k', payload: structuredClone(all[n]!.payload) });
      return book;
    },
    sessions: { scope: (h) => scope(h), live: () => [] },
    logRequest: async () => undefined,
    repoKeyOfPath: (abs) => repoKeyOf([abs]),
    userHome: o.userHome ?? '/nonexistent-home-for-tests',
    ...(o.configDefault ? { configDefault: o.configDefault } : {}),
  });
  return control;
}

/** A broker + run-mode control rig with no session (pure half). */
export function controlRig(o: { level?: (repo: string) => 'L0' | 'L1' | 'L2' | 'L3' | null; sessions?: Array<{ hsid: string; repoKey: string; cwd: string }>; userHome?: string; configDefault?: () => 'manual' | 'ask' | 'auto-edits' | null; autoWorkAvailable?: () => boolean; autoWorkWhy?: () => 'platform' | 'macos-version' | 'sip' | 'no-sandbox-exec' | 'home-root' | 'level' | null; taintOf?: (hsid: string) => { cause: string; at: string } | null; unaskedOf?: (hsid: string) => { ran: number; refused: number } | null } = {}) {
  const rows: Array<{ kind: string; payload: Record<string, unknown>; ids?: Record<string, unknown> }> = [];
  const book = new RunModeBook({ principal: KP, isKernelKey: (k) => k === 'kernel-key' });
  /** an injected fault or delay before a row is written: a promise holds it, a throw fails it */
  const hold: { fn?: (kind: string, payload: any) => Promise<void> | void; live?: () => void; book?: () => void } = {};
  const brakes: string[] = [];
  const log = async (kind: string, payload: Record<string, unknown>, ids?: Record<string, unknown>): Promise<number> => {
    await hold.fn?.(kind, payload);
    rows.push({ kind, payload, ...(ids ? { ids } : {}) });
    book.fold({ seq: rows.length, kind, principal: KP, keyId: 'kernel-key', payload: structuredClone(payload) });
    return rows.length;
  };
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ring = new KeyRing();
  const keyId = ring.addP256(publicKey);
  const gate = { deny: false };
  const prompts: string[] = [];
  const presence: PresenceProvider = {
    prove: async (req) => {
      prompts.push(req.prompt.text);
      if (gate.deny) throw new PresenceDenied('declined at the prompt');
      return mintTestPresence(req.purpose, { bind: req.binding });
    },
  };
  const broker = new ApprovalBroker({ kernel, kernelPrincipal: KP, log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
  const sessions = o.sessions ?? [];
  const changes = { n: 0 };
  const control = new RunModeControl({
    broker,
    book: () => (hold.book?.(), book),
    sessions: { scope: (h) => sessions.find((s) => s.hsid === h) ?? null, live: () => (hold.live?.(), sessions) },
    ...(o.level ? { level: o.level } : {}),
    logRequest: (payload, ids) => log('request.mode.set', { ...payload }, ids).then(() => undefined),
    onRepoTighten: (repo) => void brakes.push(repo),
    repoKeyOfPath: (abs) => repoKeyOf([abs]),
    userHome: o.userHome ?? '/nonexistent-home-for-tests',
    ...(o.configDefault ? { configDefault: o.configDefault } : {}),
    ...(o.autoWorkAvailable ? { autoWorkAvailable: o.autoWorkAvailable } : {}),
    ...(o.autoWorkWhy ? { autoWorkWhy: o.autoWorkWhy } : {}),
    ...(o.taintOf ? { taintOf: o.taintOf } : {}),
    ...(o.unaskedOf ? { unaskedOf: o.unaskedOf } : {}),
    onChange: () => {
      changes.n++;
    },
  });
  const sig = (cardId: string, decision: string) => cryptoSign('sha256', signaturePreimage('approve', decisionMessage({ cardId, decision, cardContentHash: broker.card(cardId)!.contentHash, approverPrincipalId: HUMAN })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const approve = (cardId: string, decision: string, ctx: Record<string, unknown> = GUI) => broker.approve(ctx as never, { cardId, decision, decisionSig: sig(cardId, decision) });
  const kinds = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.payload);
  return { rows, book, broker, control, approve, kinds, gate, prompts, changes, hold, brakes, log };
}

