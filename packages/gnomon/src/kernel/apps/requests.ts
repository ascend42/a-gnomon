/**
 * @symbol #app-requests
 *
 * #app-requests (app key design 1.3, 1.4, 2.6, 3; app-key build step 3): the human's request.app.pair and
 * request.app.settings, turned into the host's calls. The dispatcher has already checked that the asker is a human on a
 * gui or device connection; this file checks the rest.
 *
 *   request.app.pair open    widens (opens pairing): only from Gnomon's own window (window-facts.ts). Takes the window's
 *                            length, tries, app limit, sign-in time and pairLife from the settings book, then opens the
 *                            host's window (one at a time). Names default to the global setting, `show` defaults to off.
 *   request.app.pair close   narrows: no password, no window check. "Not now" or "Cancel" (see AppHost.closePairing).
 *   request.app.settings     plans one change (SettingsBook.plan) and the host appends its rows. Refusals keep the
 *                            contract's codes (APP_REFUSAL_CODES) and the plan's own reasons: bad-params, stale-base,
 *                            not-found, app-above-grant, app-window.
 *
 * Nothing here reads a row, a card or a key: the host owns those. Nothing here logs.
 */
import { APP_REFUSAL_CODES } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';
import { AppSettingsWriteFailed, type AppHost } from './link.js';
import { appWindowFacts, appWindowMayWiden, type AppWindowConnection, type AppWindowHome } from './window-facts.js';
import { pairLifeUntil, type AppSettingsRefusal } from './settings.js';

/** The caller's facts, as the dispatcher passes them: who asked and which kind of window it is. */
export interface AppRequestAsker extends AppWindowConnection {
  readonly connId: string;
  readonly principal: string | undefined;
  readonly principalClass: string;
  readonly credential: string | undefined;
  readonly surface: string | null;
}

export interface AppRequests {
  pair(asker: AppRequestAsker, payload: unknown): Promise<unknown>;
  settings(asker: AppRequestAsker, payload: unknown): Promise<unknown>;
  notice(asker: AppRequestAsker, payload: unknown): Promise<unknown>;
}

const PAIR_KEYS = ['op', 'names', 'show', 'until'] as const;
const SETTINGS_KEYS = ['scope', 'base', 'set', 'keepWider'] as const;
const NOTICE_KEYS = ['seen'] as const;
/** The one notice the person can check: the pending-revoke store was damaged (contracts APP_NOTICE_VALUES). */
const NOTICE_SEEN = 'revokes-damaged';
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;

/** The payload as an object with only the closed keys, or bad-params. */
function bodyOf(payload: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', what);
  const extra = Object.keys(payload).filter((k) => !keys.includes(k));
  if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${what} (unknown: ${extra.slice(0, 4).join(', ')})`);
  return payload as Record<string, unknown>;
}

/** A contract refusal with its code from APP_REFUSAL_CODES (the reasons the human's side answers with). */
function refusalOf(reason: string, data?: Record<string, unknown>): RpcRefusal {
  const code = APP_REFUSAL_CODES[reason] ?? 'BAD_REQUEST';
  return new RpcRefusal(code, reason, reason, data as never);
}

/** The host's answer, or the link is off for this start. */
function hostOf(get: () => AppHost | null): AppHost {
  const h = get();
  if (h === null) throw refusalOf('app-unavailable', { why: 'platform' });
  return h;
}

export function createAppRequests(get: () => AppHost | null, now: () => number = Date.now, home: AppWindowHome = { developmentHome: false }): AppRequests {
  return {
    async pair(asker, payload) {
      const p = bodyOf(payload, PAIR_KEYS, 'request.app.pair takes {op, names?, show?, until?}');
      const h = hostOf(get);
      if (p.op === 'close') {
        h.closePairing();
        return {};
      }
      if (p.op !== 'open') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.app.pair takes op open or close');
      let avail = h.status().available;
      // a link whose listen failed is tried now, not at its next retry (Kernel 1): the pairing is refused only if it still fails
      if (avail.available === false && avail.why === 'not-listening') {
        await h.refresh();
        avail = h.status().available;
      }
      if (avail.available === false) throw refusalOf('app-unavailable', { why: avail.why });
      // R1: opening pairing widens what an app can do, so only Gnomon's own window may open it
      if (!appWindowMayWiden(appWindowFacts(asker), home)) throw refusalOf('app-window', { why: 'widen-needs-gnomon-window' });
      if (p.names !== undefined && !Array.isArray(p.names)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'names is a list');
      if (p.show !== undefined && typeof p.show !== 'boolean') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'show is true or false');
      if (p.until !== undefined && p.until !== null && typeof p.until !== 'string') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'until is an ISO time or null');
      const st = h.settings.effective({});
      const clock = now();
      const r = h.openPairing({
        lengthMs: Number(st.pairWindow) * MS_PER_MINUTE,
        triesLimit: Number(st.pairTries),
        appsMax: Number(st.appsMax),
        signinMs: Number(st.signinTime) * MS_PER_SECOND,
        names: p.names !== undefined ? (p.names as string[]) : ([...(st.names as string[])] as string[]),
        show: p.show === true,
        ...(p.until !== undefined ? { requestUntil: p.until as string | null } : {}),
        lifeUntil: pairLifeUntil(st.pairLife, clock),
      });
      if (!r.ok) {
        if (r.why === 'bad-params') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'the pairing window takes valid limits, names and until');
        throw refusalOf(r.why);
      }
      return {};
    },

    /**
     * request.app.notice{seen}: the person says they checked the damaged list. No row; the answer is {}. The mark ends
     * here or at the next disconnect of an app (AppHost.noticeChecked). Only the person's own gui or device page reaches it
     * (the dispatcher's window gate refuses a page an app opened).
     */
    async notice(_asker, payload) {
      const p = bodyOf(payload, NOTICE_KEYS, 'request.app.notice takes {seen}');
      if (p.seen !== NOTICE_SEEN) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.app.notice takes seen: ${NOTICE_SEEN}`);
      hostOf(get).noticeChecked();
      return {};
    },

    async settings(asker, payload) {
      const p = bodyOf(payload, SETTINGS_KEYS, 'request.app.settings takes {scope, base, set, keepWider?}');
      if (!('scope' in p) || !('base' in p) || !('set' in p)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.app.settings takes scope, base and set');
      const h = hostOf(get);
      if (asker.principal === undefined) throw new RpcRefusal('FORBIDDEN', 'matrix', 'a settings change needs a signed-in human');
      let plan;
      try {
        plan = await h.changeSettings(
          { scope: p.scope, base: p.base, set: p.set, ...(p.keepWider !== undefined ? { keepWider: p.keepWider } : {}) },
          { by: asker.principal, widenAllowed: appWindowMayWiden(appWindowFacts(asker), home) },
        );
      } catch (err) {
        if (!(err instanceof AppSettingsWriteFailed)) throw err;
        // an honest refusal with an existing code: earlier rows of this change may already be in the log
        throw new RpcRefusal('ENGINE', 'settings-write-failed', 'a settings row could not be written; part of the change may have been saved, so read the settings again', {
          saved: err.saved,
          partial: err.saved > 0,
        } as never);
      }
      if (!plan.ok) throw settingsRefusal(plan.refusal);
      return { changed: plan.changed };
    },
  };
}

/** A plan's refusal, with the contract's code for it. */
function settingsRefusal(r: AppSettingsRefusal): RpcRefusal {
  return new RpcRefusal(r.code, r.reason, r.reason, r.data as never);
}
