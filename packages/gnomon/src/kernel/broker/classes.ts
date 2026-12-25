/**
 * @symbol #approval-broker
 *
 * #approval-broker decision classes (spec §3.4 "Decision classes", D38,
 * S25-C2, P8-D86–D88). Pure data + one function: which decisions a card kind
 * takes, and the BASE presence class of each (kind, decision) pair.
 *
 *   fresh   fresh presence (the helper's prompt) for this one decision
 *   cached  the per-connection cached unlock may carry it (§3.1 approvals key)
 *   root    fresh presence AND the root key (install, use-api-token, peer-pair)
 *   none    no presence (`withdraw` on a held card, §14.7)
 *
 * Readings where the spec is silent (reported): a decision the spec does not
 * class explicitly takes `fresh` (the stricter class; fail closed); kinds
 * whose cards are raised only by later milestones (voice-arm, voice-share,
 * grant: Move 4; handoff, declassify, peer-pair: Move 2) are classed but the
 * broker raises none of them in M1.6. Strictness (base ⊓ level) is M2.10.
 */
import type { CardDecision, CardFlag, CardKind } from '@a-company/gnomon-contracts';

export type DecisionClass = 'fresh' | 'cached' | 'root' | 'none';

/** Valid decisions per kind with their base class. */
export const KIND_DECISIONS: Readonly<Record<CardKind, Readonly<Partial<Record<CardDecision, DecisionClass>>>>> = Object.freeze({
  // TD-2026-11-29-483 (8.2.3, amends S25-C2 / B8): a permission `always` is CACHED class on its base; the broker raises
  // it to fresh for a repo-edits scope or an alwaysFresh card (tainted, peer or loop session), irreversible cards are
  // fresh by flag (below) and a destructive tool always is root (RaiseInput.rootDecisions)
  permission: { allow: 'cached', deny: 'cached', always: 'cached' },
  budget: { resume: 'fresh', deny: 'fresh' },
  knot: { resolve: 'fresh', deny: 'fresh' },
  tend: { accept: 'fresh', reject: 'fresh' },
  verdict: { accept: 'fresh', reject: 'fresh' },
  'merge-conflict': { resolve: 'fresh', deny: 'fresh' },
  'gate-class': { allow: 'fresh', deny: 'fresh' },
  install: { install: 'root', deny: 'fresh' },
  fallback: { 'fallback-cloud': 'fresh', deny: 'fresh' },
  'ask-user': { answer: 'cached' },
  plan: { 'approve-plan': 'cached', reject: 'cached' },
  'api-token': { 'use-api-token': 'root', deny: 'fresh' },
  'voice-share': { allow: 'fresh', deny: 'fresh' },
  'voice-arm': { allow: 'fresh', deny: 'fresh' },
  grant: { allow: 'root', deny: 'fresh' },
  handoff: { accept: 'fresh', reject: 'cached' },
  declassify: { accept: 'fresh', reject: 'fresh' },
  'peer-pair': { accept: 'root', reject: 'fresh' },
  // #app-link (8.4): accepting a pairing writes the root-signed grant (one password); reject is cached presence (§1.1)
  'app-pair': { accept: 'root', reject: 'cached' },
  reconsider: { extend: 'fresh', restart: 'fresh', reject: 'cached' },
  // TD-2026-10-19-298 (Aegis V2a L2): a `strictness` card is raised for detail.op 'mode.loosen' (run-mode.ts) AND
  // 'voice.widen' (#gnomon-voice); a consumer that reads strictness cards must branch on detail.op — voice.widen is
  // not a strictness or run-mode change
  // TD-2026-10-20-514 (Aegis Q3): a voice.enrol strictness card raises allow to ROOT via RaiseInput.rootDecisions
  // (its effect uses the root key: never standing, never by voice); mode.loosen / voice.widen stay fresh
  strictness: { allow: 'fresh', deny: 'cached' },
  incident: { accept: 'cached', reject: 'cached' },
  // P8-D98 (TD-2026-10-19-528 F3): gnomon daemon stop raises a signed daemon-stop card decided with Touch ID (fresh).
  'daemon-stop': { accept: 'fresh', reject: 'fresh' },
  // ── 8.0:loops (docs/specs/gnomon-loops.md §3.1, §3.3) — loop rows live in THIS block only ─────────────────────
  // loop-trust: trusting a loop's content hash is root class like `grant` (fresh presence AND the root key, the
  //   loop.trusted row signed in the same touch); no `always` decision exists on it, it is in NEVER_STANDING_KINDS
  //   (standing-grant.ts) and voice never decides it (contracts VOICE_ALLOWLIST: hand-only, deny included).
  // loop-choice: a loop's decide card. `continue` lets the loop go on: fresh presence, hand-only (no voice);
  //   `stop` is deny-direction: the cached unlock carries it (voice-eligible in the spec, deferred to 8.1).
  'loop-trust': { allow: 'root', deny: 'fresh' },
  'loop-choice': { continue: 'fresh', stop: 'cached' },
  // ── 8.2.4 taint arc ─────────────────────────────────────────────────────────────────────────────────────────────
  // outside-text (#outside-text-choice, C5): Continue, Rewind to before it came in, Restart from a checkpoint. All three
  //   ride the cached unlock (TD-2026-12-01-726: a reset costs what Allow on a permission card costs); never standing
  //   (NEVER_STANDING_KINDS). Voice may take Continue only, through the broker's narrow voice path (contracts
  //   VOICE_ALLOWLIST); a reset is the human's hand on a gui or device connection.
  // session-reset (#session-reset, C6; ^session-reset-gate): `allow` is Restart, bound to seedHash in the detail and
  //   decided in place by request.session.reset with the asker's connection (Luna A4: one press); `deny` is Back on the
  //   review view's pile card (Luna A1). Both ride the cached unlock (a reset costs what Allow costs, TD-2026-12-01-726);
  //   never standing (NEVER_STANDING_KINDS), never voice (contracts VOICE_ALLOWLIST: hand-only).
  'outside-text': { continue: 'cached', rewind: 'cached', checkpoint: 'cached' },
  'session-reset': { allow: 'cached', deny: 'cached' },
  // 8.2.4 gaps (#file-review, ^file-review-gate): the review's confirm card, bound to the shownHash; `allow` commits the
  //   file.reviewed / paradigm.reviewed rows. #net-guard (§2h) netguard-resume: `allow` resumes the failed-guard session
  //   WITH network. Both ride the cached unlock, hand-only (contracts VOICE_ALLOWLIST), never standing.
  'file-review': { allow: 'cached', deny: 'cached' },
  // founder ruling: it also offers Rewind and Restart from a checkpoint (the GUI then runs the reset review)
  'netguard-resume': { allow: 'cached', rewind: 'cached', checkpoint: 'cached', deny: 'cached' },
});

/** Kinds the M1.6 broker raises (the rest are classed for their milestones, never raised here). */
/** P8-D92: the meter raises no `budget` card, so `budget` is not among them (it stays a spec card kind). */
export const M16_RAISABLE_KINDS: readonly CardKind[] = Object.freeze(['permission', 'gate-class', 'install', 'fallback', 'ask-user', 'plan', 'api-token'] as CardKind[]);

/**
 * W4 (Windows hybrid, TD-2026-10-22-278; Aegis W4-A L3): the ONLY kinds whose cached-class decisions may be a click
 * (no presence) on a click-class approvals key: tool permission allow/deny, an ask-user answer, a plan. Every other
 * cached-class decision (incident, handoff reject, reconsider reject, strictness deny) still takes presence.
 */
export const CLICK_KINDS: readonly string[] = Object.freeze(['permission', 'ask-user', 'plan']);

/**
 * S4 (TD-2026-11-29-496 (2), Aegis click ruling §1): the macOS CLICK table, keyed by (kind, decision). While Touch ID is
 * off, a decision listed here is a click (the helper's click key, no presence) on an app-bound connection; every other
 * decision keeps its presence path. The helper's own allowlist (decision-batch.ts CLICK_APPROVABLE_KINDS, mirror of
 * ClickKey.swift clickApprovableKinds) is the OUTER bound: every kind here is in it (tested). The founder kept
 * TD-2026-10-29-894's wider list on top of Aegis's table: run-mode loosening (strictness allow, op mode.loosen only),
 * cloud fallback, peer shares (voice-share allow, handoff accept) and declassify accept. Never here: a root kind,
 * voice-arm, gate-class allow, daemon-stop accept, strictness allow for any op but mode.loosen (voice.widen, voice.enrol).
 * Windows keeps CLICK_KINDS (above), untouched.
 */
export const MAC_CLICK_DECISIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  permission: Object.freeze(['allow', 'deny', 'always']),
  'ask-user': Object.freeze(['answer']),
  plan: Object.freeze(['approve-plan', 'reject']),
  incident: Object.freeze(['accept', 'reject']),
  reconsider: Object.freeze(['extend', 'restart', 'reject']),
  budget: Object.freeze(['resume', 'deny']),
  knot: Object.freeze(['resolve', 'deny']),
  tend: Object.freeze(['accept', 'reject']),
  verdict: Object.freeze(['accept', 'reject']),
  'merge-conflict': Object.freeze(['resolve', 'deny']),
  'loop-choice': Object.freeze(['continue', 'stop']),
  'gate-class': Object.freeze(['deny']),
  'daemon-stop': Object.freeze(['reject']),
  // TD-2026-11-29-496 (2): the wider list kept from TD-2026-10-29-894
  strictness: Object.freeze(['allow', 'deny']),
  fallback: Object.freeze(['fallback-cloud', 'deny']),
  'voice-share': Object.freeze(['allow', 'deny']),
  handoff: Object.freeze(['accept', 'reject']),
  declassify: Object.freeze(['accept', 'reject']),
});
/** The deny-direction decisions: a click even on a card flagged irreversible or peer (Aegis §1). */
export const CLICK_DENY_DECISIONS: readonly string[] = Object.freeze(['deny', 'reject', 'stop']);
/**
 * #app-window (design 2.8): a decision that does NOT approve a card: a deny-direction decision (CLICK_DENY_DECISIONS) or
 * a decision the table classes as `none` (withdraw, no presence). Everything else approves, and so does every unknown
 * (kind, decision) pair: a page an app opened may only make a decision this returns true for.
 */
export function isNonApprovingDecision(kind: string, decision: string): boolean {
  if (CLICK_DENY_DECISIONS.includes(decision)) return true;
  return baseClass(kind, decision) === 'none';
}
/** TD-2026-11-29-496 (2): the peer shares the founder kept as clicks, the only non-deny clicks on a peer-flagged card. */
const PEER_SHARE_CLICKS: Readonly<Record<string, string>> = Object.freeze({ handoff: 'accept', 'voice-share': 'allow', declassify: 'accept' });
/** The one strictness op whose allow is a click (run-mode loosening); voice.widen and voice.enrol keep presence. */
export const CLICK_STRICTNESS_OP = 'mode.loosen';
/** Aegis 8.2.4 H2 (F2): loosening TO auto-work is never a click; it takes fresh presence or the standing tuple. */
export const CLICK_REFUSED_LOOSEN_TO: readonly string[] = Object.freeze(['auto-work']);

/**
 * The (kind, decision) rule of the macOS click table, shared by the broker (decide) and replay (Aegis §5): null = the
 * table allows a click. `kind` is the click kind (decision-batch.ts clickKindOf, so a voice enrolment on a strictness
 * card is `voice.enrol` and never in the table). `outer` is the helper allowlist. The broker adds what replay cannot
 * see: the connection (app-bound, never the CLI), the class (never root) and alwaysClassOf (repo-edits, tainted, loop).
 */
export function macClickRefusal(o: { kind: string; decision: string; flags?: readonly string[]; op?: string | null; to?: string | null; scopeKind?: string | null; outer: readonly string[] }): string | null {
  if (!o.outer.includes(o.kind)) return 'outside the helper click allowlist';
  const allowed = MAC_CLICK_DECISIONS[o.kind];
  if (!allowed || !allowed.includes(o.decision)) return 'click-beyond-table';
  if (o.kind === 'strictness' && o.decision === 'allow' && o.op !== CLICK_STRICTNESS_OP) return 'a strictness allow is a click only for run-mode loosening';
  // Aegis 8.2.4 H2: entering auto-work takes FRESH presence (F2); an unknown target fails closed the same way
  if (o.kind === 'strictness' && o.decision === 'allow' && o.op === CLICK_STRICTNESS_OP && (typeof o.to !== 'string' || CLICK_REFUSED_LOOSEN_TO.includes(o.to))) return 'loosening to auto-work is never a click';
  const flags = o.flags ?? [];
  const deny = CLICK_DENY_DECISIONS.includes(o.decision);
  if (!deny && flags.includes('irreversible')) return 'a non-deny decision on an irreversible card is never a click';
  if (!deny && flags.includes('peer') && PEER_SHARE_CLICKS[o.kind] !== o.decision) return 'a non-deny decision on a peer card is never a click (peer shares aside)';
  if (o.decision === 'always' && o.scopeKind === 'repo-edits') return 'a repo-edits always is never a click';
  return null;
}

/**
 * Decisions that create a standing rule (B8 as amended by TD-2026-11-29-483: never under a voice arm; `install` never
 * under a cached unlock; a permission `always` on an exact, prefix, file or non-destructive tool scope may ride the
 * device's cached unlock, every other `always` takes fresh presence or the root key).
 */
export const STANDING_DECISIONS: readonly string[] = Object.freeze(['always', 'install']);

/**
 * TD-2026-11-29-483 (8.2.3; Aegis floor §3, §7): THE gate for a permission `always`'s class, given its base class
 * (baseClass or rootDecisions). A cached base stays cached only for an exact, prefix, file or non-destructive tool
 * scope on a card that is not alwaysFresh (a tainted, peer or loop session); a repo-edits scope (auto-edits by another
 * name) or an alwaysFresh card raises it to fresh. Irreversible cards are already fresh (baseClass) and a destructive
 * tool always is already root (rootDecisions), so neither base is lowered. Every other decision passes through.
 * Shared by the broker (decide) and any later presence path (slice B's click key) so the rule lives in one place.
 */
export function alwaysClassOf(base: DecisionClass, decision: string, o: { scopeKind?: string | null; alwaysFresh?: boolean }): DecisionClass {
  if (decision !== 'always' || base !== 'cached') return base;
  if (o.alwaysFresh === true || o.scopeKind === 'repo-edits') return 'fresh';
  return 'cached';
}

/**
 * #session-taint (8.2.4, ^session-taint-clamp; plan A, G-TNT-05): may a live standing grant stand in for presence on
 * this decision? Never for an `always` on an alwaysFresh card (a tainted, peer or loop session): that Always takes a
 * fresh prompt every time, and neither a click nor a standing grant replaces it. One-off decisions are unchanged.
 */
export function standingMayCover(decision: string, o: { alwaysFresh?: boolean }): boolean {
  return !(decision === 'always' && o.alwaysFresh === true);
}

export function validDecisions(kind: string): string[] {
  const t = (KIND_DECISIONS as Record<string, Record<string, DecisionClass>>)[kind];
  return t ? Object.keys(t) : [];
}

/** The base class of (kind, decision), raised by the card's flags; undefined = not a decision of this kind. */
export function baseClass(kind: string, decision: string, flags: readonly (CardFlag | string)[] = []): DecisionClass | undefined {
  if (decision === 'withdraw') return 'none';
  const c = (KIND_DECISIONS as Record<string, Record<string, DecisionClass>>)[kind]?.[decision];
  if (c === undefined) return undefined;
  // a card flagged irreversible is fresh-presence whatever its kind (§3.4); a peer-flagged cached decision takes presence (peer-presence)
  if (c === 'cached' && (flags.includes('irreversible') || flags.includes('peer'))) return 'fresh';
  return c;
}
