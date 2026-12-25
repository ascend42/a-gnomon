/**
 * #app-window-gate (design 2.8, last bullet): the gate the dispatcher runs for a page an app opened. The walk fails when a
 * verb or a request kind the contracts register is not classified; the behaviour cases name what the page may and may not
 * call, with the router's and the broker's answers as the fake deps.
 */
import { describe, expect, it } from 'vitest';
import * as contracts from '@a-company/gnomon-contracts';
import { isNonApprovingDecision } from '../src/kernel/broker/classes.js';
import { WINDOW_KIND_RULES, WINDOW_REFUSED_KINDS, WINDOW_VERB_RULES, windowGateRefusal, type WindowGateDeps } from '../src/kernel/apps/window-gate.js';

const CONN = 'conn:page-small';
const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAX';

function deps(o: { shown?: string | null; approve?: boolean; cards?: Record<string, { hsid: string | undefined; kind: string }> } = {}): WindowGateDeps {
  return {
    sessionOf: (c) => (c === CONN ? (o.shown === undefined ? HSID : o.shown) : null),
    approveFor: () => o.approve === true,
    cardOf: (id) => o.cards?.[id],
  };
}

const registeredVerbs = (): string[] => [
  ...(contracts.VERBS as ReadonlyArray<{ verb: string }>).map((v) => v.verb),
  ...(contracts.HUMAN_DEVICE_VERBS as ReadonlyArray<{ verb: string }>).map((v) => v.verb),
  ...(contracts.CLIENT_RELAYS as ReadonlyArray<{ relay: string }>).map((r) => r.relay),
];

/** Every request kind the contracts register: EVENT_KINDS, and every exported list of request kinds. */
function registeredRequestKinds(): string[] {
  const out = new Set<string>(Object.keys(contracts.EVENT_KINDS).filter((k) => k.startsWith('request.')));
  for (const v of Object.values(contracts)) {
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x.startsWith('request.')) out.add(x);
  }
  return [...out].sort();
}

describe('#app-window-gate: every verb and every request kind is classified', () => {
  it('each registered verb and relay has a rule (a new verb fails here until it is classified)', () => {
    const unclassified = registeredVerbs().filter((v) => !(v in WINDOW_VERB_RULES));
    expect(unclassified).toEqual([]);
    expect(registeredVerbs().length).toBeGreaterThan(15);
  });

  it('each registered request kind is in the allowed table or the refused list (a new kind fails here)', () => {
    const kinds = registeredRequestKinds();
    const unclassified = kinds.filter((k) => !(k in WINDOW_KIND_RULES) && !WINDOW_REFUSED_KINDS.includes(k));
    expect(unclassified).toEqual([]);
    expect(kinds.length).toBeGreaterThan(30);
  });

  it('no kind is both allowed and refused, and every refused kind is really registered (no stale entries)', () => {
    const kinds = new Set(registeredRequestKinds());
    for (const k of Object.keys(WINDOW_KIND_RULES)) expect(WINDOW_REFUSED_KINDS.includes(k), k).toBe(false);
    for (const k of WINDOW_REFUSED_KINDS) expect(kinds.has(k), `stale ${k}`).toBe(true);
  });
});

describe('#app-window-gate: what the page may call', () => {
  const d = deps();

  it('reads the page needs to draw its session are allowed', () => {
    for (const verb of ['status', 'log.read', 'ref.resolve']) expect(windowGateRefusal(CONN, verb, {}, d), verb).toBeNull();
  });

  it('sends to and stops only the session the window shows', () => {
    expect(windowGateRefusal(CONN, 'session.send', { hsid: HSID, content: [] }, d)).toBeNull();
    expect(windowGateRefusal(CONN, 'session.stop', { hsid: HSID }, d)).toBeNull();
    expect(windowGateRefusal(CONN, 'session.send', { hsid: OTHER, content: [] }, d)).not.toBeNull();
    expect(windowGateRefusal(CONN, 'session.stop', { hsid: OTHER }, d)).not.toBeNull();
    expect(windowGateRefusal('conn:other', 'session.send', { hsid: HSID }, d)).not.toBeNull();
  });

  it('a non-approving decision is allowed on any card (deny, reject, stop, withdraw)', () => {
    const cards = { c1: { hsid: OTHER, kind: 'permission' }, c2: { hsid: HSID, kind: 'app-pair' } };
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'c1', decision: 'deny' }, deps({ cards }))).toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'c2', decision: 'reject' }, deps({ cards }))).toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'c1', decision: 'withdraw' }, deps({ cards }))).toBeNull();
  });

  it('an approving decision is refused unless appWindowApprove is on AND the card is in the window\'s session', () => {
    const cards = { mine: { hsid: HSID, kind: 'permission' }, other: { hsid: OTHER, kind: 'permission' } };
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'mine', decision: 'allow' }, deps({ cards }))).not.toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'mine', decision: 'always' }, deps({ cards, approve: true }))).toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'other', decision: 'allow' }, deps({ cards, approve: true }))).not.toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'mine', decision: 'allow' }, deps({ cards, approve: false }))).not.toBeNull();
  });

  it('request.app.window, request.app.revoke and request.app.pair close are allowed; pair open is refused', () => {
    expect(windowGateRefusal(CONN, 'log.append', { kind: 'request.app.window', payload: {} }, d)).toBeNull();
    expect(windowGateRefusal(CONN, 'log.append', { kind: 'request.app.revoke', payload: {} }, d)).toBeNull();
    expect(windowGateRefusal(CONN, 'log.append', { kind: 'request.app.pair', payload: { op: 'close' } }, d)).toBeNull();
    expect(windowGateRefusal(CONN, 'log.append', { kind: 'request.app.pair', payload: { op: 'open' } }, d)).not.toBeNull();
  });

  it('every other call is refused: settings, new sessions, modes, presence, rules, leases, loops, mods, contracts, gui.open, daemon stop', () => {
    const refused: Array<[string, unknown]> = [
      ['log.append', { kind: 'request.app.settings', payload: {} }],
      ['log.append', { kind: 'request.session.reset', payload: {} }],
      ['log.append', { kind: 'request.mode.set', payload: {} }],
      ['log.append', { kind: 'request.presence.mode', payload: {} }],
      ['log.append', { kind: 'request.grant.standing', payload: {} }],
      ['log.append', { kind: 'request.session.rename', payload: {} }],
      ['log.append', { kind: 'request.lease.release', payload: {} }],
      ['log.append', { kind: 'request.loop.run', payload: {} }],
      ['log.append', { kind: 'request.never-heard-of-it', payload: {} }],
      ['log.append', { payload: {} }],
      ['session.open', {}],
      ['permit.reserve', {}],
      ['contract.register', {}],
      ['oracle.run', {}],
      ['gui.open', {}],
      ['rules.revoke', {}],
      ['daemon.stop', {}],
      ['mod.view', {}],
      ['mod.command', {}],
    ];
    for (const [m, p] of refused) expect(windowGateRefusal(CONN, m, p, d), `${m} ${JSON.stringify(p)}`).not.toBeNull();
  });

  it('without a router wired, the page reads and nothing else', () => {
    expect(windowGateRefusal(CONN, 'status', {}, null)).toBeNull();
    expect(windowGateRefusal(CONN, 'session.send', { hsid: HSID }, null)).not.toBeNull();
    expect(windowGateRefusal(CONN, 'approve', { cardId: 'x', decision: 'deny' }, null)).not.toBeNull();
    expect(windowGateRefusal(CONN, 'log.append', { kind: 'request.app.window', payload: {} }, null)).toBeNull();
  });

  it('the decision table the gate uses is the broker\'s: deny-direction and withdraw only', () => {
    expect(isNonApprovingDecision('permission', 'deny')).toBe(true);
    expect(isNonApprovingDecision('permission', 'allow')).toBe(false);
  });
});
