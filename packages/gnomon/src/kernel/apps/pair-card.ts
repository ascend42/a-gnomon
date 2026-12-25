/**
 * @symbol #app-pair
 *
 * #app-pair (app key design 1.1, 2.6; app-key build step 3): the `app-pair` card a pairing raises, on the approval
 * broker's root path. One password signs the decision and the exact grant row together (the broker's batch path, as
 * broker/install-card.ts does for an install), and the card's hashed detail carries the contract's closed detail keys
 * plus rootRows (the row the root signs, without its volatile createdAt) and rootDecisions (added by the broker).
 *
 *   accept   root class: prepare builds the grant row and holds the home's root decision lock (beginRootDecision); the
 *            broker signs the decision and the row in one touch, then the effect hands the row's signature to the host.
 *            A cancelled or wrong password, or a refused prepare (a root decision already in progress), leaves the card
 *            pending: the lock is released and the window keeps waiting, so Allow can be pressed again.
 *   reject   cached class: no row; the effect tells the host the card was declined.
 *   abandon  the host's own failure that can no longer succeed (the raise failed, or an accept came back without its
 *            row signature): the host ends the window as failed. It is never called for a password that was not entered.
 *
 * The six-digit code is a comparison value, not a secret: spec 3.11 puts it in the hashed detail, and the logged card
 * (the broker's approval.request row) is the proof of what was approved. The code stays out of every other row, event,
 * notice and error this kernel writes.
 */
import type { CardV1 } from '@a-company/gnomon-contracts';
import type { ApprovalBroker } from '../broker/broker.js';
import { intentOf } from '../identity/decision-batch.js';
import { beginRootDecision } from '../manifest/grant-lock.js';
import type { PairCardDetail, PairGrantRow } from './pairing.js';

/** What the host gives the card: its ids, what it shows, the row to sign and the three outcomes. */
export interface PairCardRaise {
  /** the home whose root decision lock an accept takes (beginRootDecision) */
  readonly home: string;
  readonly cardId: string;
  /** the principal the card is raised for (the kernel, for an app's request) */
  readonly requestedBy: string;
  readonly detail: PairCardDetail;
  /** the exact grant row the root signs (pairing.grantToSign) */
  readonly grant: PairGrantRow;
  /** the root signed the row: the host commits the pairing with that signature and the approver's principal */
  readonly onAccept: (sig: { signer: string; sig: string }, approver: string | null) => Promise<void>;
  readonly onReject: () => void;
  /** the accept can no longer succeed (its row came back without a signature): the host ends the pairing as failed */
  readonly onAbandon: () => void;
}

/** The lines the card shows: the code, the verified identity, the access and the end. Untrusted text is sanitized by the broker. */
export function pairCardLines(d: PairCardDetail): string[] {
  const access = d.scopes.includes('show') ? 'see sessions and ask to show one' : 'see sessions';
  const names = d.names.length > 0 ? `names: ${d.names.join(', ')}` : 'no names';
  const end = d.until === null ? 'until disconnected' : `until ${d.until}`;
  return [
    `Connect the app ${d.appIdentifier} (team ${d.teamId}, ${d.profile}${d.sameTeam ? ', same team as Gnomon' : ''}).`,
    `Accept only if the app shows this code: ${d.code}.`,
    `It can ${access}; ${names}; ${end}.`,
  ];
}

/** Raises the app-pair card through the broker. Resolves with the card; the decision arrives later through the effect. */
export async function raisePairCard(broker: ApprovalBroker, o: PairCardRaise): Promise<CardV1> {
  const rootRows = [intentOf(o.grant)];
  return broker.raise({
    kind: 'app-pair',
    cardId: o.cardId,
    requestedBy: o.requestedBy,
    attended: true,
    detail: { ...(o.detail as unknown as Record<string, unknown>), rootRows },
    lines: pairCardLines(o.detail),
    prepare: (decision) => {
      if (decision !== 'accept') return null;
      const release = beginRootDecision(o.home);
      let released = false;
      return {
        rows: [structuredClone(o.grant) as unknown as Record<string, unknown>],
        release: () => {
          if (released) return;
          released = true;
          release();
        },
      };
    },
    effect: async (decision, ctx) => {
      if (decision !== 'accept') {
        o.onReject();
        return;
      }
      const sig = ctx.rowSigs?.[0];
      if (sig === undefined) {
        o.onAbandon();
        return;
      }
      await o.onAccept(sig, ctx.approver ?? null);
    },
  });
}
