/**
 * @symbol #app-link
 *
 * #app-link step 2c, the pairing window (kernel/apps/pairing.ts): one window at a time; a try is spent when a hello is
 * answered, and a busy, closed or app-limit answer spends nothing; one ticket in flight, freed by drop, by its sign-in
 * time, or by the admit; a window out of tries ends `tries` only when no card and no ticket holds it; a card stays
 * alive through busy answers; withdraw ends the card and keeps the window; the card's detail is the contract's closed
 * set; the signed grant row carries schemaVersion and passes both the helper mirror and the contract.
 */
import { describe, expect, it } from 'vitest';
import { APP_PAIR_DETAIL_KEYS, validateAppPairDetail, validateKindPayload, mintId } from '@a-company/gnomon-contracts';
import { AppGrantBook } from '../src/kernel/apps/grants.js';
import { PairingWindow, pairEndedOf, type PairOpenInput } from '../src/kernel/apps/pairing.js';
import { appGrantRowRefusal } from '../src/kernel/identity/decision-batch.js';
import { IDENT, LOG, T0, TEAM, grantPayload, grantRow, publicKey, root, row, rootSig, trust } from './app-link-fixtures.js';

const MIN = 60_000;
const binding = { kind: 'code-signature' as const, teamId: TEAM, identifier: IDENT, profile: 'developer-id' as const };
const CODE = '123456';

function setup(opts: { liveGrants?: Array<{ appId: string; identifier?: string }> } = {}) {
  let now = T0;
  let logLast: number | undefined;
  const grants = new AppGrantBook({ logId: LOG, trust, root, revoke: { append: () => Promise.resolve(), schedule: () => undefined } });
  (opts.liveGrants ?? []).forEach((g, i) => {
    grants.fold(row(i + 1, 'grant.app', grantPayload(grantRow({ appId: g.appId, cardId: mintId('card'), identifier: g.identifier ?? `com.example.pre${i}` }))));
  });
  const win = new PairingWindow({
    logId: LOG,
    grants,
    root,
    now: () => now,
    logLastMs: () => logLast ?? 0,
    ids: { card: () => mintId('card'), app: () => mintId('app') },
  });
  return {
    win,
    grants,
    tick: (ms: number) => {
      now += ms;
    },
    setLogLast: (t: number) => {
      logLast = t;
    },
  };
}

function open(win: PairingWindow, over: Partial<PairOpenInput> = {}) {
  return win.open({ lengthMs: 2 * MIN, triesLimit: 5, appsMax: 8, signinMs: 5000, names: ['project'], show: false, lifeUntil: null, ...over });
}

const admitInput = (over: { code?: string; pk?: string; identifier?: string; sameTeam?: boolean } = {}) => ({
  binding: { ...binding, ...(over.identifier ? { identifier: over.identifier } : {}) },
  publicKey: over.pk ?? publicKey(3),
  code: over.code ?? CODE,
  sameTeam: over.sameTeam ?? true,
});

/** A hello that must be answered; returns its ticket. */
function hello(win: PairingWindow): string {
  const r = win.answerHello();
  if (!r.ok) throw new Error(`hello refused: ${r.why}`);
  return r.ticket;
}

describe('the window: open, its length, and its endings', () => {
  it('opens for its length; a second open is busy', () => {
    const { win } = setup();
    expect(open(win)).toEqual({ ok: true, pairing: { until: new Date(T0 + 2 * MIN).toISOString(), triesLeft: 5 } });
    expect(open(win)).toEqual({ ok: false, why: 'app-pairing-busy' });
  });

  it('refuses bad parameters: length, tries, sign-in time, names, a request end in the past', () => {
    const { win } = setup();
    expect(open(win, { lengthMs: 0 })).toEqual({ ok: false, why: 'bad-params' });
    expect(open(win, { triesLimit: 0 })).toEqual({ ok: false, why: 'bad-params' });
    expect(open(win, { signinMs: 0 })).toEqual({ ok: false, why: 'bad-params' });
    expect(open(win, { names: ['nope'] })).toEqual({ ok: false, why: 'bad-params' });
    expect(open(win, { names: ['title', 'title'] })).toEqual({ ok: false, why: 'bad-params' });
    expect(open(win, { requestUntil: '2020-01-01T00:00:00.000Z' })).toEqual({ ok: false, why: 'bad-params' });
  });

  it('a hello with no open window gets pairing-closed and spends nothing', () => {
    const { win } = setup();
    expect(win.answerHello()).toEqual({ ok: false, why: 'pairing-closed' });
    expect(win.status()).toBeNull();
  });

  it('declined ends a card with no signature and records the app; cancelled frees the slot', () => {
    const { win } = setup();
    open(win);
    const t = hello(win);
    const a = win.admit(t, admitInput());
    if (!a.ok) throw new Error('no card');
    expect(win.close('declined')).toEqual({ ok: true, ended: 'declined', hadCard: true });
    expect(win.status()).toBeNull();
    expect(win.lastPairing()).toEqual({ at: new Date(T0).toISOString(), why: 'declined', appId: a.appId });
    expect(open(win).ok).toBe(true);
    expect(win.close('cancelled')).toEqual({ ok: true, ended: 'cancelled', hadCard: false });
    expect(win.close('cancelled')).toEqual({ ok: false, why: 'pairing-closed' });
  });

  it('expires with its length, measured from the clock; expire reports it once', () => {
    const t = setup();
    open(t.win);
    t.tick(2 * MIN);
    expect(t.win.answerHello()).toEqual({ ok: false, why: 'pairing-closed' });
    expect(t.win.expire()).toEqual({ why: 'expired', hadCard: false });
    expect(t.win.expire()).toBeNull();
    expect(t.win.lastPairing()?.why).toBe('expired');
  });

  it('a pending card ends with the window, and expire says it had one', () => {
    const t = setup();
    open(t.win);
    t.win.admit(hello(t.win), admitInput());
    t.tick(2 * MIN + 1);
    expect(t.win.expire()).toEqual({ why: 'expired', hadCard: true });
  });

  it('expiry uses the later of the clock and the log time: a log past the end closes the window', () => {
    const t = setup();
    open(t.win);
    t.setLogLast(T0 + 3 * MIN);
    expect(t.win.answerHello()).toEqual({ ok: false, why: 'pairing-closed' });
    expect(t.win.expire()).toEqual({ why: 'expired', hadCard: false });
  });
});

describe('hellos: a try is spent when answered; busy and refusals spend nothing', () => {
  it('a hello in flight makes the next hello busy, with no try spent', () => {
    const { win } = setup();
    open(win);
    hello(win);
    expect(win.answerHello()).toEqual({ ok: false, why: 'busy' });
    expect(win.status()?.triesLeft).toBe(4);
  });

  it('a card pending makes new hellos busy and keeps the card, with no try spent', () => {
    const { win } = setup();
    open(win);
    const a = win.admit(hello(win), admitInput());
    if (!a.ok) throw new Error('no card');
    for (let i = 0; i < 10; i++) expect(win.answerHello()).toEqual({ ok: false, why: 'busy' });
    expect(win.status()).toMatchObject({ triesLeft: 4, cardId: a.cardId });
  });

  it('the tries limit ends the window `tries` only once no card and no ticket is left', () => {
    const { win } = setup();
    open(win, { triesLimit: 2 });
    const t1 = hello(win);
    expect(win.drop(t1)).toEqual({ ok: true });
    const t2 = hello(win);
    expect(win.status()?.triesLeft).toBe(0);
    expect(win.drop(t2)).toEqual({ ok: true, ended: 'tries' });
    expect(win.status()).toBeNull();
    expect(win.lastPairing()?.why).toBe('tries');
    expect(pairEndedOf('tries')).toBe('failed');
  });

  it('with no tries left and a card pending, the window stays open and the card lives on', () => {
    const { win } = setup();
    open(win, { triesLimit: 1 });
    const a = win.admit(hello(win), admitInput());
    if (!a.ok) throw new Error('no card');
    expect(win.status()).toMatchObject({ triesLeft: 0, cardId: a.cardId });
    for (let i = 0; i < 5; i++) expect(win.answerHello()).toEqual({ ok: false, why: 'busy' });
    expect(win.grantToSign(a.cardId).ok).toBe(true);
  });

  it('withdraw ends the card, keeps the window, and ends `tries` when that leaves nothing', () => {
    const open1 = setup();
    open(open1.win);
    const a = open1.win.admit(hello(open1.win), admitInput());
    if (!a.ok) throw new Error('no card');
    expect(open1.win.withdraw(a.cardId)).toEqual({ ok: true, ended: 'cancelled' });
    expect(open1.win.status()).toMatchObject({ triesLeft: 4 });
    expect(open1.win.lastPairing()).toEqual({ at: new Date(T0).toISOString(), why: 'cancelled', appId: a.appId });
    expect(open1.win.withdraw(a.cardId)).toEqual({ ok: false, why: 'no-card' });

    const last = setup();
    open(last.win, { triesLimit: 1 });
    const b = last.win.admit(hello(last.win), admitInput());
    if (!b.ok) throw new Error('no card');
    expect(last.win.withdraw(b.cardId)).toEqual({ ok: true, ended: 'cancelled', windowEnded: 'tries' });
    expect(last.win.status()).toBeNull();
  });

  it('a stalled hello frees the slot after the sign-in time, without a drop', () => {
    const t = setup();
    open(t.win, { triesLimit: 3, signinMs: 5000 });
    hello(t.win);
    expect(t.win.answerHello()).toEqual({ ok: false, why: 'busy' });
    t.tick(5000);
    const next = t.win.answerHello();
    expect(next.ok).toBe(true);
    expect(t.win.status()?.triesLeft).toBe(1);
  });

  it('a stalled last hello, once its sign-in time runs out, ends the window `tries`', () => {
    const t = setup();
    open(t.win, { triesLimit: 1, signinMs: 5000 });
    hello(t.win);
    t.tick(5000);
    expect(t.win.status()).toBeNull();
    expect(t.win.expire()).toEqual({ why: 'tries', hadCard: false });
  });

  it('a ticket is never longer than the window', () => {
    const t = setup();
    open(t.win, { lengthMs: 2000, signinMs: 5000 });
    hello(t.win);
    t.tick(2000);
    expect(t.win.answerHello()).toEqual({ ok: false, why: 'pairing-closed' });
  });

  it('drop of a ticket that is not in flight is refused', () => {
    const { win } = setup();
    open(win);
    hello(win);
    expect(win.drop('ticket-999')).toEqual({ ok: false, why: 'no-ticket' });
  });
});

describe('admit, the card, and the detail the page sees', () => {
  it('admit with a wrong ticket is refused; bad input keeps the ticket for a retry', () => {
    const { win } = setup();
    open(win);
    const t = hello(win);
    expect(win.admit('ticket-999', admitInput())).toEqual({ ok: false, why: 'no-ticket' });
    expect(win.admit(t, admitInput({ code: '12345' }))).toEqual({ ok: false, why: 'bad-params' });
    expect(win.admit(t, { ...admitInput(), sameTeam: 'yes' as unknown as boolean })).toEqual({ ok: false, why: 'bad-params' });
    expect(win.admit(t, admitInput()).ok).toBe(true);
  });

  it('the detail is exactly the contract set, passes its checker, and holds no key or appId of the app', () => {
    const { win } = setup();
    open(win, { show: true, names: ['branch', 'title'] });
    const r = win.admit(hello(win), admitInput({ sameTeam: false }));
    if (!r.ok) throw new Error('no card');
    expect(Object.keys(r.detail).sort()).toEqual([...APP_PAIR_DETAIL_KEYS].sort());
    expect(validateAppPairDetail(r.detail)).toEqual([]);
    expect(r.detail).toEqual({
      code: CODE,
      appIdentifier: IDENT,
      teamId: TEAM,
      sameTeam: false,
      profile: 'developer-id',
      scopes: ['show', 'view'],
      names: ['branch', 'title'],
      until: null,
    });
    expect(JSON.stringify(r.detail)).not.toContain(publicKey(3));
    expect(JSON.stringify(r.detail)).not.toContain(r.appId);
  });

  it('the app and key stay bound to the card: the signed row names them, and a row with another key is refused', () => {
    const { win } = setup();
    open(win);
    const a = win.admit(hello(win), admitInput());
    if (!a.ok) throw new Error('no card');
    const prepared = win.grantToSign(a.cardId);
    if (!prepared.ok) throw new Error('no row');
    expect(prepared.grant).toMatchObject({ appId: a.appId, publicKey: publicKey(3), cardId: a.cardId });
    const forged = { ...prepared.grant, publicKey: publicKey(9) };
    expect(win.commit(a.cardId, rootSig(forged), null)).toEqual({ ok: false, why: 'bad-signature' });
    expect(win.status()?.cardId).toBe(a.cardId);
  });

  it('the app limit: at open, at hello (no try spent), and at admit (the ticket is freed)', () => {
    const t = setup({ liveGrants: [{ appId: mintId('app') }, { appId: mintId('app') }] });
    expect(open(t.win, { appsMax: 2 })).toEqual({ ok: false, why: 'app-limit' });
    expect(open(t.win, { appsMax: 3 }).ok).toBe(true);
    expect(t.win.answerHello().ok).toBe(true);
    expect(t.win.status()?.triesLeft).toBe(4);
    const late = setup({ liveGrants: [{ appId: mintId('app') }] });
    open(late.win, { appsMax: 2 });
    late.grants.fold(row(20, 'grant.app', grantPayload(grantRow({ appId: mintId('app'), cardId: mintId('card'), identifier: 'com.example.late' }))));
    expect(late.win.answerHello()).toEqual({ ok: false, why: 'app-limit' });
  });

  it('admit at the limit frees the ticket: a later hello is answered again', () => {
    const t = setup({ liveGrants: [{ appId: mintId('app') }] });
    open(t.win, { appsMax: 2 });
    const tk = hello(t.win);
    t.grants.fold(row(20, 'grant.app', grantPayload(grantRow({ appId: mintId('app'), cardId: mintId('card'), identifier: 'com.example.late' }))));
    expect(t.win.admit(tk, admitInput({ identifier: 'com.example.new' }))).toEqual({ ok: false, why: 'app-limit' });
    // the ticket is freed (no busy answer), and the try stays spent
    expect(t.win.answerHello()).toEqual({ ok: false, why: 'app-limit' });
    expect(t.win.status()?.triesLeft).toBe(4);
  });
});

describe('the grant row: fixed, with schemaVersion, and valid to the helper mirror and the contract', () => {
  it('grantToSign is fixed once and passes appGrantRowRefusal and the contract grant check', () => {
    const t = setup();
    open(t.win, { names: ['project'] });
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const first = t.win.grantToSign(a.cardId);
    if (!first.ok) throw new Error('no row');
    expect(first.grant.schemaVersion).toBe('gnomon-app-grant:v1');
    expect(first.grant).toMatchObject({
      appId: a.appId,
      publicKey: publicKey(3),
      binding: { kind: 'code-signature', teamId: TEAM, identifier: IDENT, profile: 'developer-id' },
      transport: 'local',
      scopes: ['view'],
      names: ['project'],
      until: null,
      cardId: a.cardId,
      logId: LOG,
    });
    expect(appGrantRowRefusal(first.grant as never)).toBeNull();
    expect(validateKindPayload('grant.app', { appId: a.appId, grant: first.grant, sig: rootSig(first.grant), by: 'p:abcdefgh/matt' })).toEqual([]);
    t.tick(MIN);
    expect(t.win.grantToSign(a.cardId)).toEqual(first);
    expect(t.win.grantToSign(mintId('card'))).toEqual({ ok: false, why: 'no-card' });
  });

  it('commit with the root signature over exactly the row connects, and the book folds it live', () => {
    const t = setup();
    open(t.win);
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const prepared = t.win.grantToSign(a.cardId);
    if (!prepared.ok) throw new Error('no row');
    const c = t.win.commit(a.cardId, rootSig(prepared.grant), 'p:abcdefgh/matt');
    expect(c).toEqual({
      ok: true,
      payload: { appId: a.appId, grant: prepared.grant, sig: rootSig(prepared.grant), by: 'p:abcdefgh/matt' },
      replaces: [],
      ended: 'connected',
    });
    expect(t.win.status()).toBeNull();
    expect(t.win.lastPairing()).toEqual({ at: new Date(T0).toISOString(), why: 'connected', appId: a.appId });
    t.grants.fold(row(10, 'grant.app', grantPayload(prepared.grant as Record<string, unknown>)));
    expect(t.grants.live(T0).map((g) => g.appId)).toEqual([a.appId]);
  });

  it('a signature that is not the root, or covers other bytes, is refused and the card stays', () => {
    const t = setup();
    open(t.win);
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const prepared = t.win.grantToSign(a.cardId);
    if (!prepared.ok) throw new Error('no row');
    expect(t.win.commit(a.cardId, rootSig(prepared.grant, 'gkey-p256:v1:' + 'c'.repeat(64)), null)).toEqual({ ok: false, why: 'bad-signature' });
    expect(t.win.commit(a.cardId, rootSig({ ...prepared.grant, names: ['title'] }), null)).toEqual({ ok: false, why: 'bad-signature' });
    expect(t.win.status()?.cardId).toBe(a.cardId);
    expect(t.win.commit(mintId('card'), rootSig(prepared.grant), null)).toEqual({ ok: false, why: 'no-card' });
  });

  it('a paired identity that pairs again replaces the older grant: its appId is returned', () => {
    const OLD = mintId('app');
    const t = setup({ liveGrants: [{ appId: OLD, identifier: IDENT }] });
    expect(open(t.win, { appsMax: 8 })).toMatchObject({ ok: true });
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const prepared = t.win.grantToSign(a.cardId);
    if (!prepared.ok) throw new Error('no row');
    expect(t.win.commit(a.cardId, rootSig(prepared.grant), null)).toMatchObject({ ok: true, replaces: [OLD] });
  });
});

describe('the grant until: the request shortens, the pairLife end is the most', () => {
  const LIFE = new Date(T0 + 24 * 60 * MIN).toISOString();
  const HOUR = new Date(T0 + 60 * MIN).toISOString();

  function untilOf(over: Partial<PairOpenInput>): unknown {
    const t = setup();
    open(t.win, over);
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const p = t.win.grantToSign(a.cardId);
    if (!p.ok) throw new Error('no row');
    return p.grant.until;
  }

  it('the request asks for less: its end', () => {
    expect(untilOf({ lifeUntil: LIFE, requestUntil: HOUR })).toBe(HOUR);
  });

  it('the request asks for more, or for no end: the pairLife end', () => {
    expect(untilOf({ lifeUntil: HOUR, requestUntil: LIFE })).toBe(HOUR);
    expect(untilOf({ lifeUntil: HOUR, requestUntil: null })).toBe(HOUR);
  });

  it('no request and no pairLife end: no end; no request: the pairLife end', () => {
    expect(untilOf({ lifeUntil: null })).toBeNull();
    expect(untilOf({ lifeUntil: LIFE })).toBe(LIFE);
  });
});

describe('P1: an offset request until is normalised to UTC ISO', () => {
  it('the grant until is the UTC instant of the request', () => {
    const t = setup();
    // the same instant written with a -05:00 offset (local wall time, not Z)
    const instant = T0 + 60 * MIN;
    const offset = `${new Date(instant - 5 * 3600_000).toISOString().slice(0, 23)}-05:00`;
    expect(Date.parse(offset)).toBe(instant);
    open(t.win, { requestUntil: offset, lifeUntil: null });
    const a = t.win.admit(hello(t.win), admitInput());
    if (!a.ok) throw new Error('no card');
    const p = t.win.grantToSign(a.cardId);
    if (!p.ok) throw new Error('no row');
    expect(p.grant.until).toBe(new Date(T0 + 60 * MIN).toISOString());
    expect(String(p.grant.until).endsWith('Z')).toBe(true);
  });
});

