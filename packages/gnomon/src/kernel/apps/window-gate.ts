/**
 * @symbol #app-window-gate
 *
 * #app-window-gate (design 2.8, the last bullet: "a page an app opened can show its session, send text to it, stop it and
 * deny. Any other card decision or request gets app-window"): the one gate the dispatcher runs, before routing, for every
 * authenticated gui call whose connection is not marked `openedByApp: false` (an absent mark counts as opened by an app).
 *
 * The rule is an allowlist. A verb or a log kind that is not written in the tables below is refused app-window, so a verb
 * or kind added later is refused until someone classifies it here; test/app-window-gate.test.ts walks every verb and every
 * request kind the contracts register and fails on one that is not classified.
 *
 *   read      reads the page needs to draw its session (status, log.read, ref.resolve)
 *   session   session.send and session.stop, only for the session this window shows (the router's committed hsid)
 *   approve   approve: a non-approving decision (deny-direction or withdraw) always; an approving one only when the app's
 *             appWindowApprove is on now AND the card belongs to this window's session
 *   window    request.app.window (the router answers it)
 *   revoke    request.app.revoke (narrowing: no password)
 *   pair-close request.app.pair with op close (narrowing); op open is refused here as a widening
 *   refuse    everything else, including every settings change, new sessions, modes, presence, rules, leases, loops,
 *             mods, contracts, oracles, permits, daemon stop, and gui.open
 *
 * Pure: no sockets, no log, no permission path. The dispatcher hands it the router's and the broker's answers through
 * WindowGateDeps; nothing here imports the broker's decision code beyond its pure classes table.
 */
import { isNonApprovingDecision } from '../broker/classes.js';

export type WindowRule = 'read' | 'session' | 'approve' | 'window' | 'revoke' | 'pair-close' | 'refuse';

/** The verbs (contracts VERBS, HUMAN_DEVICE_VERBS and CLIENT_RELAYS) and the rule each gets for a page an app opened. */
export const WINDOW_VERB_RULES: Readonly<Record<string, WindowRule>> = Object.freeze({
  status: 'read',
  'log.read': 'read',
  'ref.resolve': 'read',
  'session.send': 'session',
  'session.stop': 'session',
  approve: 'approve',
  'log.append': 'refuse', // by kind below: WINDOW_KIND_RULES
  'session.open': 'refuse',
  'permit.reserve': 'refuse',
  'contract.register': 'refuse',
  'contract.claim': 'refuse',
  'oracle.run': 'refuse',
  'gui.open': 'refuse',
  'rules.revoke': 'refuse',
  'daemon.stop': 'refuse',
  'mod.view': 'refuse',
  'mod.command': 'refuse',
});

/** The request kinds a log.append may carry, classified. A kind in neither table is refused (see the walk test). */
export const WINDOW_KIND_RULES: Readonly<Record<string, WindowRule>> = Object.freeze({
  'request.app.window': 'window',
  'request.app.revoke': 'revoke',
  'request.app.pair': 'pair-close',
});

/**
 * Every other request kind the contracts register, refused for a page an app opened. Listed so that a new kind is a
 * conscious choice: the walk test fails until it is in WINDOW_KIND_RULES or here.
 */
export const WINDOW_REFUSED_KINDS: readonly string[] = Object.freeze([
  'request.app.notice',
  'request.app.settings',
  'request.brief.send',
  'request.cowork.allow',
  'request.file.marks',
  'request.file.review',
  'request.grant',
  'request.grant.standing',
  'request.grant.standing.revoke',
  'request.incident',
  'request.lease.enforce',
  'request.lease.release',
  'request.link.revoke',
  'request.loop.budget',
  'request.loop.delete',
  'request.loop.pause',
  'request.loop.resume',
  'request.loop.run',
  'request.loop.trust',
  'request.loop.untrust',
  'request.mcp.outside',
  'request.mod.install',
  'request.mode.set',
  'request.offer.decide',
  'request.offer.mute',
  'request.paradigm.review',
  'request.presence.mode',
  'request.session.back',
  'request.session.hide',
  'request.session.model',
  'request.session.outside',
  'request.session.rename',
  'request.session.reset',
  'request.session.restart',
  'request.strictness.set',
  'request.voice.arm',
  'request.voice.liability.ack',
  'request.voice.narrow',
]);

/** What the gate reads from the router and the broker (both answer for the connection and the card, read now). */
export interface WindowGateDeps {
  /** the session this connection's window shows (the router's committed hsid), or null */
  readonly sessionOf: (connId: string) => string | null;
  /** the app's appWindowApprove, read now, for this connection's window */
  readonly approveFor: (connId: string) => boolean;
  /** the card's session and kind, or undefined when there is no such card */
  readonly cardOf: (cardId: string) => { readonly hsid: string | undefined; readonly kind: string } | undefined;
}

/**
 * The refusal reason for one call from a page an app opened, or null when the call may go on. `deps` null (no router is
 * wired) allows reads only: the page can draw, and nothing else.
 */
export function windowGateRefusal(connId: string, method: string, params: unknown, deps: WindowGateDeps | null): string | null {
  const p = params !== null && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
  let rule: WindowRule;
  if (method === 'log.append') {
    const kind = typeof p.kind === 'string' ? p.kind : '';
    rule = WINDOW_KIND_RULES[kind] ?? 'refuse';
    if (rule === 'pair-close') {
      const payload = p.payload !== null && typeof p.payload === 'object' ? (p.payload as Record<string, unknown>) : {};
      if (payload.op !== 'close') return 'opening pairing widens: only Gnomon\'s own window may';
    }
  } else {
    rule = WINDOW_VERB_RULES[method] ?? 'refuse';
  }
  switch (rule) {
    case 'read':
    case 'window':
    case 'revoke':
    case 'pair-close':
      return null;
    case 'session': {
      if (deps === null) return 'no window is wired';
      const shown = deps.sessionOf(connId);
      return shown !== null && p.hsid === shown ? null : 'a window an app opened sends to and stops only its own session';
    }
    case 'approve': {
      if (deps === null) return 'no window is wired';
      const decision = typeof p.decision === 'string' ? p.decision : '';
      const card = typeof p.cardId === 'string' ? deps.cardOf(p.cardId) : undefined;
      if (card === undefined) return null; // the broker answers not-found; nothing approves
      if (isNonApprovingDecision(card.kind, decision)) return null;
      if (!deps.approveFor(connId)) return 'the person has not let an app-opened window approve';
      const shown = deps.sessionOf(connId);
      return shown !== null && card.hsid === shown ? null : 'an app-opened window approves only the cards of its own session';
    }
    case 'refuse':
      return 'a window an app opened makes only its session, deny and Open in Gnomon calls';
  }
}
