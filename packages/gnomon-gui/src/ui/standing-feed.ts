/**
 * @symbol #gui
 *
 * #gui standing-grant feed, the DOM side (TD-2026-10-20-086 F6; decisions in core/standing.ts). Kept apart from
 * app.ts so the page's chrome can be restyled without touching it: app.ts mounts it once and forwards live rows
 * and status reads. Shows an info toast for each `grant.standing.used` row (#gui-toast, board gnomon-notices: the
 * page's one toast region, no bottom-right toasts of its own; a window joining the unlock is a warn), a list of
 * today's uses with Revoke, and the offer as a persistent toast with one key, "Make it standing": it files
 * log.append request.grant.standing and then focuses the grant card in the stack, the way Restart now focuses the
 * upgrade card. The toast never decides the card (founder decision with Aegis): the person accepts it there, with
 * one password. Its close key reads "Not today". Every request is sent only on a trusted user event (G-GUI-04).
 * luna 825 (toast.standing_825, variant standing-offer): where the focused session's folder could run auto-work, the
 * offer carries ONE more quiet key on its own second line, "Also auto-work in <folder>", bound to the repo its face
 * names when it is painted (never focusRepo() read at the press); a focus change repaints it. The run mode menu's
 * auto-work grant row files through the same request() (both file request.grant.standing and focus the grant card;
 * neither decides it). Several live grants show as ONE "Today's grant" (content.todays_grant): uses summed, the
 * earliest end, Revoke ends every one. Folders are named, never repo keys.
 * Styled by classes in styles.css only (#gui-settings: the CSP's style-src 'self' refuses a style attribute, so the
 * inline styles this module once set never applied).
 */
import { autoWorkAvailable, autoWorkOffer, type SessionModeView } from '../core/modes.js';
import { AUTO_WORK_TUPLE, cutFolder, dayKey, feedItemOf, folderMapOf, folderName, grantRequest, holdsAutoWork, isKernelPrincipal, OFFER_LEAD, revokeOutcome, revokeRequest, shouldOffer, STANDING_ROW_KINDS, standingStatusOf, todaysGrantOf, type FeedItem } from '../core/standing.js';
import type { ToastKind } from '../core/toasts.js';
import type { ToastHandle, ToastKey, ToastOptions } from './toasts.js';

const OFFER_DAY_KEY = 'gnomon.standing.offeredDay';
const MAX_ITEMS = 50;
const OFFER_TEXT = `${OFFER_LEAD} ` + 'One password now: mode switches, "always" rules, voice and same-build restarts then notify you instead of asking, until the screen locks';
const OFFER_TITLE = 'One password now; mode switches, "always" rules, voice and same-build restarts then just notify you until the screen locks';
/** G3 (luna 825): the opt-in key's title, after the whole folder path. */
const offerAutoWorkTitle = (path: string, folder: string): string => `${path}\nOne password now, as Make it standing, and switching ${folder} to auto-work then notifies you instead of asking, until the screen locks. It doesn’t switch it now. Auto-work stays contained: no network, no changes to package.json or other protected files.`;
/** G11 (luna 825): a refused request that asked for auto-work. */
export const GRANT_REFUSED_AUTO_WORK = "today's grant was not requested; switching to auto-work still asks for your password";
const GRANT_REFUSED = "today's grant was not requested; each decision still asks";

/** A grant request either entry files (core/standing.ts grantRequest / autoWorkGrantRequest). */
export interface GrantReq {
  kind: 'request.grant.standing';
  payload: { tuples: string[]; repos: string[] };
}

interface Caller {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface StandingFeedDeps {
  client: () => Caller | null;
  status: () => unknown;
  refresh: () => Promise<void>;
  /** the kinds of the cards pending now (the page's store) */
  pendingKinds: () => Iterable<string>;
  /** the focused session's repo key (the grant's repo), or null */
  focusRepo: () => string | null;
  /** luna 825: the focused session's run mode view (modes.ts sessionModeOf), for the opt-in key's eligibility and folder */
  focusMode: () => SessionModeView | null;
  /** luna 825: a request started or ended (the run mode menu repaints its asking row) */
  onBusy?: () => void;
  notice: (msg: string | null, kind?: ToastKind) => void;
  /** scroll to a card and focus its key (app.ts focusCard; never decides) */
  focusCard: (cardId: string) => void;
  /** #gui-prefs: where the offer's day is kept (the page passes the kernel-held preferences; default: localStorage) */
  storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  /** the page's toast region (ui/toasts.ts) */
  toast: (text: string, opts?: ToastOptions) => ToastHandle;
  /** Aegis L1: the kernel principal of the connected home (core/standing.ts kernelPrincipalOf), or null */
  kernelPrincipal: () => string | null;
}

export interface StandingFeed {
  row(r: { seq?: unknown; kind?: unknown; payload?: unknown; principal?: unknown }): void;
  repaint(): void;
  /**
   * luna 825: file a grant request on a trusted press and focus the grant card it raises (never decides it). Resolves
   * once the kernel answered (true when a card is in the stack to decide).
   */
  request(req: GrantReq, trusted: boolean): Promise<boolean>;
  /** a request is in flight (the menu row reads 'asking…') */
  asking(): boolean;
}

export function mountStandingFeed(doc: Document, d: StandingFeedDeps): StandingFeed {
  const root = doc.createElement('aside');
  root.id = 'standing-feed';
  root.className = 'standing-feed kernel-owned';
  root.setAttribute('aria-label', "Today's grant");
  const panel = doc.createElement('details');
  panel.className = 'standing-list';
  panel.hidden = true;
  const summary = doc.createElement('summary');
  const list = doc.createElement('ul');
  list.className = 'standing-items';
  const revoke = doc.createElement('button');
  revoke.type = 'button';
  revoke.className = 'key quiet standing-revoke';
  revoke.textContent = 'Revoke';
  panel.append(summary, list, revoke);
  root.append(panel);
  doc.body.appendChild(root);

  const items: FeedItem[] = [];
  let busy = false;
  const storage = (): { getItem(k: string): string | null; setItem(k: string, v: string): void } | null => {
    try {
      return d.storage ?? doc.defaultView?.localStorage ?? null;
    } catch {
      return null;
    }
  };

  let offer: ToastHandle | null = null;
  /** the repo and path the opt-in key is bound to now ('' = no key) */
  let offerKey2For = '';
  /** grants seen holding auto-work (from status and minted rows), so their end line says auto-work stays on */
  const heldAutoWork = new Set<string>();

  /** The opt-in key for the focused session, bound to ITS repo now, or null when its folder can't run auto-work. */
  function offerKey2(): { bind: string; key: ToastKey } | null {
    const status = d.status();
    const v = d.focusMode();
    if (!v || !v.repo || !v.cwd || !standingStatusOf(status).built || autoWorkOffer(v, autoWorkAvailable(status)).kind !== 'shown') return null;
    const repo = v.repo;
    const whole = folderName(v.cwd);
    return {
      bind: `${repo}\n${v.cwd}`,
      key: { label: `Also auto-work in ${cutFolder(whole)}`, ariaLabel: `Make it standing, also auto-work in ${whole}`, title: offerAutoWorkTitle(v.cwd, whole), onPress: (e) => void request(grantRequest(repo, { autoWork: true }), e.isTrusted) },
    };
  }

  function repaint(): void {
    const v = standingStatusOf(d.status());
    for (const g of v.active) if (holdsAutoWork(g)) heldAutoWork.add(g.grantId);
    // content.todays_grant: ONE "Today's grant" over every live grant (uses summed, the earliest end, Revoke ends all)
    const live = todaysGrantOf(v);
    panel.hidden = !live && items.length === 0;
    summary.textContent = live ? `Today's grant · ${live.uses} use${live.uses === 1 ? '' : 's'} · until ${new Date(live.expiresAt).toLocaleTimeString()} or the screen locks` : "Today's grant · off";
    revoke.hidden = !live;
    revoke.dataset.grantIds = live ? live.grantIds.join(' ') : '';
    list.replaceChildren(
      ...items
        .slice(-MAX_ITEMS)
        .reverse()
        .map((i) => {
          const li = doc.createElement('li');
          li.textContent = i.text;
          return li;
        }),
    );
    const today = dayKey(new Date());
    const wanted = !busy && shouldOffer(d.pendingKinds(), v, storage()?.getItem(OFFER_DAY_KEY) ?? null, today);
    if (!wanted && offer?.present) offer.dismiss();
    const k2 = wanted ? offerKey2() : null;
    if (wanted && !offer?.present) {
      offer = d.toast(OFFER_TEXT, { kind: 'info', persistent: true, variant: 'standing-offer', key: { label: 'Make it standing', title: OFFER_TITLE, onPress: makeStanding }, ...(k2 ? { key2: k2.key } : {}), closeLabel: 'Not today', onClose: notToday });
      offerKey2For = k2?.bind ?? '';
    } else if (wanted && offer && (k2?.bind ?? '') !== offerKey2For) {
      // Mika binding: focus moved; another eligible folder renames the key, an ineligible one removes it
      offer.setKey2(k2?.key ?? null);
      offerKey2For = k2?.bind ?? '';
    }
  }

  /** closing the offer is "not today": it is not offered again until tomorrow */
  function notToday(): void {
    storage()?.setItem(OFFER_DAY_KEY, dayKey(new Date()));
  }

  function makeStanding(e: MouseEvent): void {
    if (!e.isTrusted || busy) return;
    void request(grantRequest(d.focusRepo()), true);
  }

  /** Both entries (the offer's keys, the run mode menu's row) file here; the grant card in the stack decides. */
  async function request(req: GrantReq, trusted: boolean): Promise<boolean> {
    if (!trusted || busy) return false;
    const c = d.client();
    if (!c) {
      d.notice('not connected: no grant was made', 'fail');
      return false;
    }
    storage()?.setItem(OFFER_DAY_KEY, dayKey(new Date()));
    busy = true;
    offer?.dismiss();
    d.onBusy?.();
    try {
      const r = await c.call<Record<string, unknown>>('log.append', req);
      // the toast files the request; the grant card in the stack decides it (one password there), never the toast
      if (r.pending === true && typeof r.cardId === 'string') {
        d.focusCard(r.cardId);
        return true;
      }
      return false;
    } catch {
      d.notice(req.payload.tuples.includes(AUTO_WORK_TUPLE) ? GRANT_REFUSED_AUTO_WORK : GRANT_REFUSED, 'fail');
      return false;
    } finally {
      busy = false;
      d.onBusy?.();
      await d.refresh();
    }
  }

  revoke.addEventListener('click', (e) => {
    const ids = (revoke.dataset.grantIds ?? '').split(' ').filter(Boolean);
    if (!e.isTrusted || !ids.length) return;
    const c = d.client();
    if (!c) return;
    // content.todays_grant: Revoke ends every live grant (each a tighten, no presence)
    // Mika 825: allSettled, so a partial failure says how many ended instead of 'not revoked'
    void Promise.allSettled(ids.map((id) => c.call('log.append', revokeRequest(id))))
      .then((rs) => {
        const msg = revokeOutcome(rs.length, rs.filter((r) => r.status === 'rejected').length);
        if (msg) d.notice(msg, 'fail');
      })
      .finally(() => void d.refresh());
  });

  return {
    row(r) {
      // luna 825: folders, never repo keys; a grant that held auto-work says auto-work stays on when it ends
      const p = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : {};
      if (r.kind === 'grant.standing' && typeof p.grantId === 'string' && Array.isArray(p.tuples) && p.tuples.includes(AUTO_WORK_TUPLE) && isKernelPrincipal(r.principal, d.kernelPrincipal())) heldAutoWork.add(p.grantId);
      const i = feedItemOf(r, d.kernelPrincipal(), { folders: folderMapOf(d.status()), heldAutoWork: (id) => heldAutoWork.has(id) });
      if (!i) return;
      items.push(i);
      if (items.length > MAX_ITEMS) items.shift();
      // a use is a confirmation (info); another window joining the unlock is a warn; both leave by themselves
      if (i.toast) d.toast(i.text, { kind: i.kind === 'joined' ? 'warn' : 'info' });
      if (typeof r.kind === 'string' && STANDING_ROW_KINDS.has(r.kind)) void d.refresh();
      repaint();
    },
    repaint,
    request,
    asking: () => busy,
  };
}
