/**
 * #approval-broker #voiceOutsideText (Aegis 824 L1): voice may answer Continue on an outside-text card, except when
 * the card is hand-only (refused voice-hand-only, the card stays pending); and the decide row records the real
 * presence (none: voice proves no presence), never `voice-armed` (no voice arm exists). Platform-independent.
 */
import { describe, expect, it } from 'vitest';
import { ApprovalBroker, type PresenceProvider } from '../src/kernel/broker/index.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';

const HUMAN = 'p:abcdefgh/matt';
const VOICE = { connId: 'conn:v', principal: 'p:abcdefgh/voice', principalClass: 'voice', surface: 'wrapper', credential: 'device' } as const;
const noPresence: PresenceProvider = { prove: async () => Promise.reject(new Error('voice never proves presence')) };

function rig() {
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const effects: Array<{ decision: string; presence: unknown }> = [];
  const broker = new ApprovalBroker({
    kernel: SoftwareEd25519Signer.generate('kernel'),
    kernelPrincipal: 'p:abcdefgh/kernel',
    log: async (kind, payload) => {
      rows.push({ kind, payload });
    },
    presence: noPresence,
  });
  const raise = (handOnly: boolean) =>
    broker.raise({
      kind: 'outside-text' as never,
      requestedBy: `${HUMAN.split('/')[0]}/s-01hzzzzz`,
      attended: true,
      detail: { hsid: 's-01hzzzzz' },
      lines: ['outside text arrived'],
      decisions: ['continue', 'rewind', 'checkpoint'] as never,
      ...(handOnly ? { handOnly: true } : {}),
      effect: async (decision: string, ctx: { presence?: unknown }) => {
        effects.push({ decision, presence: ctx.presence });
      },
    } as never);
  return { broker, rows, effects, raise };
}

const refusalOf = (p: Promise<unknown>): Promise<Record<string, unknown> | null> =>
  p.then(
    () => null,
    (e: { refusal?: { data?: Record<string, unknown>; code?: string }; data?: Record<string, unknown>; code?: string }) => ({ code: e.refusal?.code ?? e.code, ...(e.refusal?.data ?? e.data ?? {}) }),
  );

describe('Aegis 824 L1: voice Continue on an outside-text card', () => {
  it('a hand-only outside-text card is refused by voice (voice-hand-only); the card stays pending, no row, no effect', async () => {
    const r = rig();
    const { cardId } = await r.raise(true);
    expect(await refusalOf(r.broker.approve(VOICE as never, { cardId, decision: 'continue' } as never))).toMatchObject({ code: 'FORBIDDEN', reason: 'voice-hand-only' });
    expect(r.broker.card(cardId)?.state).toBe('pending');
    expect(r.rows.filter((x) => x.kind === 'approval.decide')).toEqual([]);
    expect(r.effects).toEqual([]);
  });

  it('a plain outside-text card takes voice Continue; the row, the card and the effect record presence none', async () => {
    const r = rig();
    const { cardId } = await r.raise(false);
    const decided = (await r.broker.approve(VOICE as never, { cardId, decision: 'continue' } as never)) as { state?: string; presence?: string; via?: string };
    expect(decided).toMatchObject({ state: 'decided', presence: 'none', via: 'voice' });
    expect(r.rows.find((x) => x.kind === 'approval.decide')?.payload).toMatchObject({ cardId, decision: 'continue', via: 'voice', presence: 'none', decisionSig: '' });
    expect(r.effects).toEqual([{ decision: 'continue', presence: 'none' }]);
    expect(JSON.stringify(r.rows)).not.toContain('voice-armed');
  });
});
