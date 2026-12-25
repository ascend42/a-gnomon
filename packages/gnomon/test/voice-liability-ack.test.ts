/**
 * The voice liability acknowledgement (spec §11.3; reservation 8.3:linked-sessions): a consent record the kernel holds
 * as a kernel-signed `voice.liability.ack{principal, textHash, at}` row. The request and the fold
 * (voice/liability-ack.ts), the dispatcher's caller gate, and #gnomon-voice's attach check: a `word` or `pieces` attach
 * passes with the hash it carries (as before) OR with no hash when the kernel holds the row. Pure (no daemon); the
 * status field and a real kernel restart are in test/socket-abi.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { RefusedError, VOICE_LIABILITY_ACK_HASH, kindOwner, validateKindPayload } from '@a-company/gnomon-contracts';
import { createKernelDispatcher, RpcRefusal } from '../src/kernel/socket/index.js';
import { VoiceControl, type VoiceAppendRow } from '../src/kernel/voice/voice-control.js';
import { VoiceLiabilityAcks, VOICE_LIABILITY_ACK_SEED_KINDS, VOICE_LIABILITY_ACKS_CAP, type LiabilityAckAsker, type LiabilityAckRow } from '../src/kernel/voice/liability-ack.js';

const KERNEL = 'p:abcdefgh/kernel';
const HUMAN = 'p:abcdefgh/founder';
const OTHER = 'p:abcdefgh/guest';
const VOICE = 'p:abcdefgh/voice';
const HSID = 'hs:01JAAAAAAAAAAAAAAAAAAAAAAA';
const OLD_HASH = `sha256:${'0'.repeat(64)}`;
const conn = (n: number): string => `conn:01J${'0'.repeat(21)}${String(n).padStart(2, '0')}`;
const gui = (principal: string | undefined = HUMAN, more: Partial<LiabilityAckAsker> = {}): LiabilityAckAsker => ({ connId: conn(1), principal, principalClass: 'human', credential: 'gui', ...more });

function rig(seed: LiabilityAckRow[] = []) {
  const clock = { t: Date.parse('2026-12-15T10:00:00.000Z') };
  const written: LiabilityAckRow[] = [];
  const acks = new VoiceLiabilityAcks({ kernelPrincipal: KERNEL, append: async (kind, payload) => void written.push({ kind, principal: KERNEL, payload }), now: () => clock.t });
  acks.seed(seed);
  return { acks, written, clock };
}
async function refusal(p: Promise<unknown>): Promise<Record<string, unknown>> {
  const e = await p.then(() => undefined, (x: unknown) => x);
  expect(e instanceof RefusedError || e instanceof RpcRefusal, String(e)).toBe(true);
  const r = (e as RefusedError).refusal;
  return { code: r.code, ...(r.data ?? {}) };
}

describe('voice.liability.ack: the request and the fold', () => {
  it('the right hash writes the request row and the kernel-signed row; ackFor shows when; a repeat writes nothing', async () => {
    const t = rig();
    expect(t.acks.ackFor(HUMAN)).toBeNull();
    expect(t.acks.acked(HUMAN)).toBe(false);
    expect(await t.acks.ack(gui(), { textHash: VOICE_LIABILITY_ACK_HASH })).toEqual({ at: '2026-12-15T10:00:00.000Z', changed: true });
    expect(t.written).toEqual([
      { kind: 'request.voice.liability.ack', principal: KERNEL, payload: { textHash: VOICE_LIABILITY_ACK_HASH } },
      { kind: 'voice.liability.ack', principal: KERNEL, payload: { principal: HUMAN, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T10:00:00.000Z' } },
    ]);
    for (const w of t.written) expect(validateKindPayload(w.kind, w.payload)).toEqual([]);
    expect(t.acks.ackFor(HUMAN)).toEqual({ at: '2026-12-15T10:00:00.000Z' });
    expect(t.acks.acked(HUMAN)).toBe(true);
    expect(t.acks.acked(OTHER)).toBe(false); // one human's acknowledgement is never another's
    expect(t.acks.acked(undefined)).toBe(false);
    t.clock.t += 5000;
    expect(await t.acks.ack(gui(HUMAN, { credential: 'device' }), { textHash: VOICE_LIABILITY_ACK_HASH })).toEqual({ at: '2026-12-15T10:00:00.000Z', changed: false });
    expect(t.written.length).toBe(2);
  });

  it('a wrong hash, a bad payload, and an agent, mod, voice, read-token or unnamed caller are refused and write nothing', async () => {
    const t = rig();
    expect(await refusal(t.acks.ack(gui(), { textHash: OLD_HASH }))).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params', why: 'text-changed', ackHash: VOICE_LIABILITY_ACK_HASH });
    for (const payload of [{}, { textHash: 'yes' }, { textHash: VOICE_LIABILITY_ACK_HASH, principal: OTHER }, { x: 1 }, null, 'ack']) {
      expect(await refusal(t.acks.ack(gui(), payload)), JSON.stringify(payload)).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params' });
    }
    for (const principalClass of ['agent', 'mod', 'voice', 'session']) {
      expect(await refusal(t.acks.ack(gui(HUMAN, { principalClass }), { textHash: VOICE_LIABILITY_ACK_HASH })), principalClass).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    }
    expect(await refusal(t.acks.ack(gui(HUMAN, { credential: 'read-token' }), { textHash: VOICE_LIABILITY_ACK_HASH }))).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    expect(await refusal(t.acks.ack(gui(HUMAN, { credential: undefined }), { textHash: VOICE_LIABILITY_ACK_HASH }))).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    expect(await refusal(t.acks.ack({ ...gui(), principal: undefined }, { textHash: VOICE_LIABILITY_ACK_HASH }))).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    expect(t.written).toEqual([]);
    expect(t.acks.acked(HUMAN)).toBe(false);
  });

  it('it survives a replay of the log; only the kernel\'s own well-formed rows count; an acknowledgement of an older text does not', async () => {
    const t = rig();
    await t.acks.ack(gui(), { textHash: VOICE_LIABILITY_ACK_HASH });
    const again = rig(t.written);
    expect(again.acks.ackFor(HUMAN)).toEqual({ at: '2026-12-15T10:00:00.000Z' });
    const row = { principal: OTHER, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T11:00:00.000Z' };
    const forged = rig([
      { kind: 'voice.liability.ack', principal: VOICE, payload: row }, // the voice principal's (it can never append one anyway)
      { kind: 'voice.liability.ack', principal: OTHER, payload: row },
      { kind: 'voice.liability.ack', principal: KERNEL, payload: { ...row, at: 'yesterday' } },
      { kind: 'voice.liability.ack', principal: KERNEL, payload: { principal: OTHER } },
      { kind: 'request.voice.liability.ack', principal: KERNEL, payload: { textHash: VOICE_LIABILITY_ACK_HASH } },
    ]);
    expect(forged.acks.acked(OTHER)).toBe(false);
    // the text changed since: the old row stands in the log, and the human is asked again
    const old = rig([{ kind: 'voice.liability.ack', principal: KERNEL, payload: { ...row, textHash: OLD_HASH } }]);
    expect(old.acks.ackFor(OTHER)).toBeNull();
    expect(await old.acks.ack(gui(OTHER), { textHash: VOICE_LIABILITY_ACK_HASH })).toMatchObject({ changed: true });
    expect(old.acks.acked(OTHER)).toBe(true);
    expect(VOICE_LIABILITY_ACK_SEED_KINDS).toEqual(['voice.liability.ack']);
    expect(VOICE_LIABILITY_ACKS_CAP).toBe(1024);
    // the row's kind is kernel-owned, the one such kind in the voice namespace
    expect(kindOwner('voice.liability.ack')).toBe('kernel');
    expect(kindOwner('request.voice.liability.ack')).toBe('kernel');
  });
});

describe('request.voice.liability.ack at the dispatcher', () => {
  type Who = { kind: 'human' | 'agent' | 'session' | 'mod' | 'voice'; credential?: 'device' | 'gui' } | { kind: 'readToken' };
  function dispatchRig() {
    const t = rig();
    const d = createKernelDispatcher({
      authenticator: {
        now: () => Date.now(),
        checkToken: () => ({ ok: true }),
        authenticate: (s: Record<string, unknown>, p: { who: Who }) => {
          s.phase = 'authenticated';
          s.principal = HUMAN;
          if (p.who.kind === 'readToken') {
            Object.assign(s, { credential: 'read-token', tokenId: 'rtk:T', tokenExpiresAtMs: Date.now() + 60_000 });
            return { ok: true, credential: 'read-token', principal: HUMAN, tokenId: 'rtk:T', expiresAt: new Date(Date.now() + 60_000).toISOString() };
          }
          Object.assign(s, { principalKind: p.who.kind, deviceId: 'dev:abcdefgh/mac-1', credential: p.who.credential ?? 'device' });
          if (p.who.credential === 'gui') Object.assign(s, { openedByApp: false }); // a page the person opened
          if (p.who.credential === 'gui') return { ok: true, credential: 'gui', principal: HUMAN, deviceId: 'dev:abcdefgh/mac-1', via: 'launch', guiToken: 'g', commit: () => undefined, abort: () => undefined };
          return { ok: true, credential: 'device', principal: HUMAN, principalKind: p.who.kind, deviceId: 'dev:abcdefgh/mac-1', keyId: 'k' };
        },
      } as never,
      status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: 'k', custody: 'partial', source: 'test' }), root: () => ({ state: 'dev-test', rootKeyId: null }) },
      log: async () => undefined,
      requests: { modeSet: async () => ({}), status: () => ({}), voiceLiabilityAck: { ack: (a, payload) => t.acks.ack(a, payload), ackFor: (p) => t.acks.ackFor(p) } },
    });
    let n = 0;
    const connect = async (who: Who) => {
      const ctx = { connId: conn(++n), closed: false, close() {}, authenticated() {}, notify: () => true, writableLength: () => 0, writeHighWater: 1 << 16 };
      d.onConnect(ctx as never);
      await d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 1, method: 'auth', params: { who } }, ctx as never);
      return { connId: ctx.connId, call: (method: string, params: unknown = {}) => d.handle({ jsonrpc: '2.0', rpc: 'gnomon-rpc:v1', id: 2, method, params }, ctx as never) as Promise<unknown> };
    };
    return { ...t, connect };
  }
  const ask = { kind: 'request.voice.liability.ack', payload: { textHash: VOICE_LIABILITY_ACK_HASH } };

  it('served for the human on gui or device only; agent, mod and voice are kernel-owned, session and a read token matrix; none of them writes', async () => {
    const r = dispatchRig();
    for (const kind of ['agent', 'mod', 'voice'] as const) {
      const c = await r.connect({ kind });
      expect(await refusal(c.call('log.append', ask)), kind).toMatchObject({ code: 'FORBIDDEN', reason: 'kernel-owned' });
      // and none of them can append the row itself
      expect(await refusal(c.call('log.append', { kind: 'voice.liability.ack', payload: { principal: HUMAN, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T10:00:00.000Z' } })), kind).toMatchObject({ code: 'FORBIDDEN', reason: 'kernel-owned' });
    }
    for (const who of [{ kind: 'session' }, { kind: 'readToken' }] as Who[]) {
      expect(await refusal((await r.connect(who)).call('log.append', ask)), who.kind).toMatchObject({ code: 'FORBIDDEN', reason: 'matrix' });
    }
    const h = await r.connect({ kind: 'human', credential: 'gui' });
    expect(await refusal(h.call('log.append', { kind: 'voice.liability.ack', payload: { principal: HUMAN, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T10:00:00.000Z' } }))).toMatchObject({ code: 'FORBIDDEN', reason: 'kernel-owned' });
    expect(await refusal(h.call('log.append', { ...ask, extra: 1 }))).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params' });
    expect(await refusal(h.call('log.append', { kind: ask.kind, payload: { textHash: OLD_HASH } }))).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad-params', why: 'text-changed' });
    expect(r.written).toEqual([]);
    expect(await h.call('log.append', ask)).toEqual({ at: '2026-12-15T10:00:00.000Z', changed: true });
    expect(r.written.map((w) => w.kind)).toEqual(['request.voice.liability.ack', 'voice.liability.ack']);
    expect((r.written[1]!.payload as { principal: string }).principal).toBe(HUMAN); // the connection's principal, never a parameter
    const dev = await r.connect({ kind: 'human', credential: 'device' });
    expect(await dev.call('log.append', ask)).toEqual({ at: '2026-12-15T10:00:00.000Z', changed: false });
  });
});

describe('#gnomon-voice attach: the carried hash and the kernel-held acknowledgement coexist', () => {
  function voiceRig(seed: LiabilityAckRow[] = [], wired = true) {
    const t = rig(seed);
    const rows: VoiceAppendRow[] = [];
    let cards = 0;
    const v = new VoiceControl({
      sessions: { ownerOf: (h) => (h === HSID ? HUMAN : undefined), send: async () => ({}), stop: async () => ({}) },
      append: async (row) => (rows.push(row), { seq: rows.length, hash: `h${rows.length}` }),
      enrolled: () => new Set<string>(),
      voiceConnections: () => ['conn:V'],
      now: () => t.clock.t,
      presence: async (req) => {
        cards++;
        await req.onAllow();
        return { cardId: `card:01HZZZZZZZZZZZZZZZZZZZZZ${cards}0` };
      },
      strictnessLevel: () => null,
      ...(wired ? { liabilityAcked: (principal: string) => t.acks.acked(principal) } : {}),
    });
    const human = { connId: 'conn:H1', principal: HUMAN, principalClass: 'human', credential: 'gui' };
    const attach = (send: 'word' | 'pieces', liabilityAck?: string) => v.humanAppend(human, 'voice.session.start', { hsid: HSID, mode: 'conversation', send, ...(liabilityAck !== undefined ? { liabilityAck } : {}) });
    const starts = () => rows.filter((x) => x.kind === 'voice.session.start').map((x) => x.payload as Record<string, unknown>);
    return { ...t, v, attach, starts, human, cards: () => cards };
  }
  const held: LiabilityAckRow[] = [{ kind: 'voice.liability.ack', principal: KERNEL, payload: { principal: HUMAN, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T09:00:00.000Z' } }];

  it('with neither the hash nor a held row, a word or pieces attach is refused exactly as before', async () => {
    const r = voiceRig();
    for (const send of ['word', 'pieces'] as const) {
      expect(await refusal(r.attach(send))).toEqual({ code: 'FORBIDDEN', reason: 'voice-off', send, cause: 'liability-ack', ackHash: VOICE_LIABILITY_ACK_HASH });
    }
    expect(r.starts()).toEqual([]);
    expect(r.cards()).toBe(0); // refused before any presence card
  });

  it('with the hash it passes as today, row or no row, wired or not', async () => {
    for (const r of [voiceRig(), voiceRig(held), voiceRig([], false)]) {
      for (const send of ['word', 'pieces'] as const) await r.attach(send, VOICE_LIABILITY_ACK_HASH);
      expect(r.starts().map((p) => [p.send, p.liabilityAck])).toEqual([
        ['word', { principal: HUMAN, ackHash: VOICE_LIABILITY_ACK_HASH }],
        ['pieces', { principal: HUMAN, ackHash: VOICE_LIABILITY_ACK_HASH }],
      ]);
    }
  });

  it('with no hash, a pieces or word attach passes only when the kernel holds the row for THIS human and the current text', async () => {
    const r = voiceRig(held);
    for (const send of ['word', 'pieces'] as const) await r.attach(send);
    expect(r.starts().map((p) => [p.send, p.liabilityAck])).toEqual([
      ['word', { principal: HUMAN, ackHash: VOICE_LIABILITY_ACK_HASH }],
      ['pieces', { principal: HUMAN, ackHash: VOICE_LIABILITY_ACK_HASH }],
    ]);
    expect(r.cards()).toBeGreaterThan(0); // the widen presence card is still raised: the acknowledgement replaces no presence
    // another human's row, or a row for an older text, is not this human's acknowledgement
    const others = voiceRig([{ kind: 'voice.liability.ack', principal: KERNEL, payload: { principal: OTHER, textHash: VOICE_LIABILITY_ACK_HASH, at: '2026-12-15T09:00:00.000Z' } }, { kind: 'voice.liability.ack', principal: KERNEL, payload: { principal: HUMAN, textHash: OLD_HASH, at: '2026-12-15T09:00:00.000Z' } }]);
    expect(await refusal(others.attach('pieces'))).toMatchObject({ reason: 'voice-off', cause: 'liability-ack' });
    // a control without the port: only the carried hash passes
    expect(await refusal(voiceRig(held, false).attach('pieces'))).toMatchObject({ reason: 'voice-off', cause: 'liability-ack' });
  });

  it('a wrong hash is refused even when the row is held; the request then the attach is the slice 6 path', async () => {
    const r = voiceRig(held);
    expect(await refusal(r.attach('word', OLD_HASH))).toMatchObject({ reason: 'voice-off', cause: 'liability-ack' });
    expect(await refusal(r.v.humanAppend(r.human, 'voice.session.start', { hsid: HSID, mode: 'conversation', liabilityAck: VOICE_LIABILITY_ACK_HASH }))).toMatchObject({ code: 'BAD_REQUEST' });
    const fresh = voiceRig();
    expect(await refusal(fresh.attach('pieces'))).toMatchObject({ cause: 'liability-ack' });
    await fresh.acks.ack({ connId: conn(1), principal: HUMAN, principalClass: 'human', credential: 'gui' }, { textHash: VOICE_LIABILITY_ACK_HASH });
    await fresh.attach('pieces');
    expect(fresh.starts()).toMatchObject([{ send: 'pieces', liabilityAck: { principal: HUMAN, ackHash: VOICE_LIABILITY_ACK_HASH } }]);
  });
});
