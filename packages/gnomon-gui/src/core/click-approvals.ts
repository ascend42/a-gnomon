/**
 * @symbol #gui-click-approvals
 *
 * #gui-click-approvals (S4 on macOS, TD-2026-11-29-496): the page side of "Touch ID off". Pure model, no DOM.
 *
 *   - status.clickApprovals {available, mode, armed, appBound, pendingCard} is the kernel's word; the page never
 *     guesses it and never asks for a click: the kernel picks the click path per decision.
 *   - Settings › Permissions: "Use Touch ID / password for approvals" (a toggle). Turning it off raises ONE root card
 *     (a password); turning it back on is a narrowing (no password). Only the Gnomon app (an app-bound connection) can
 *     turn it off; a browser tab reads the state and can turn it back on.
 *   - the per-launch arming ask: once per kernel start, while Touch ID is off, the app asks once for a password to
 *     "Unlock click approvals for this launch" (request.presence.mode{op:'arm'}).
 *   - the persistent "Touch ID off" mark in the header's quiet kernel status while the switch is off.
 */
import { CLICK_UNLOCK_LASTS } from '@a-company/gnomon-contracts';
import type { SettingRow } from './settings.js';

export interface ClickApprovalsView {
  /** the kernel reports click approvals at all (a macOS helper new enough) */
  available: boolean;
  off: boolean;
  armed: boolean;
  /** this page is the Gnomon app (an app-bound connection) */
  appBound: boolean;
  pendingCard: string | null;
  /** status.clickApprovals.armedVia: `app-identity` (the signed app was checked: no password) or the password path */
  armedVia?: string | null;
  /** #wrapper-identity: the latest wrapper.identity{why} (why the app was not checked), or null */
  identityWhy?: string | null;
}

const NONE: ClickApprovalsView = Object.freeze({ available: false, off: false, armed: false, appBound: false, pendingCard: null, armedVia: null, identityWhy: null });

/** Luna 8.2.4 §5: wrapper.identity{why} as plain words (the code never shows). */
export const IDENTITY_REASON: Readonly<Record<string, string>> = Object.freeze({
  'no-channel': 'Gnomon wasn’t opened as the app',
  'helper-old': 'the Gnomon helper is out of date · next: update Gnomon',
  'dev-identifier': 'this is a dev build',
  'ad-hoc': 'this copy isn’t the signed Gnomon app',
  'requirement-failed': 'this copy isn’t the signed Gnomon app',
  'runtime-flags': 'this copy isn’t the signed Gnomon app',
  entitlements: 'this copy isn’t the signed Gnomon app',
  'pid-mismatch': 'the app that started Gnomon couldn’t be confirmed',
  orphaned: 'the app that started Gnomon couldn’t be confirmed',
  'ppid-changed': 'the app that started Gnomon couldn’t be confirmed',
  'helper-error': 'the Gnomon helper didn’t answer',
});
export function identityReason(why: string | null | undefined): string | null {
  return why ? (IDENTITY_REASON[why] ?? null) : null;
}

/** The latest wrapper.identity row's why (null when it verified, or none was written), from the kernel's rows. */
export function identityWhyOf(rows: ReadonlyArray<{ kind: string; payload?: unknown }>): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind !== 'wrapper.identity') continue;
    const p = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : {};
    return p.ok === true ? null : typeof p.why === 'string' ? p.why : null;
  }
  return null;
}

export const APP_IDENTITY_VALUE = 'on · signed Gnomon app checked';
export const APP_IDENTITY_HOW = 'Gnomon checks that this is the signed Gnomon app each time it starts, so approving is one click with no password. Locking the Mac pauses clicks; unlocking it resumes them.';

export function clickApprovalsOf(status: Record<string, unknown> | null | undefined, identityWhy: string | null = null): ClickApprovalsView {
  const c = status && typeof status.clickApprovals === 'object' && status.clickApprovals !== null ? (status.clickApprovals as Record<string, unknown>) : null;
  if (!c) return NONE;
  return { available: c.available === true, off: c.mode === 'off', armed: c.armed === true, appBound: c.appBound === true, pendingCard: typeof c.pendingCard === 'string' ? c.pendingCard : null, armedVia: typeof c.armedVia === 'string' ? c.armedVia : null, identityWhy };
}

/** The request a switch press or the arming ask sends (log.append). */
export function presenceModeRequest(op: 'off' | 'on' | 'arm'): { kind: 'request.presence.mode'; payload: { op: 'off' | 'on' | 'arm' } } {
  return { kind: 'request.presence.mode', payload: { op } };
}

/** The GUI command ids (core/commands.ts) the Settings rows run. */
export const CLICK_RUNS = Object.freeze({ off: 'approvals.touchid.off', on: 'approvals.touchid.on', arm: 'approvals.click.arm' });

/** The words the arming ask and the mark use (Mika review on #159: plain, one idea each). */
export const ARM_LABEL = 'Unlock click approvals for this launch';
/** the toast's key: short on the key, the full words in aria-label */
export const ARM_KEY_LABEL = 'Unlock with password';
export const ARM_KEY_ARIA = `${ARM_LABEL} (asks for your password once)`;
export const ARM_KEY_BUSY = 'Waiting for your password…';
export const ARM_TOAST_TEXT = 'Approvals still ask for your password. Unlock once and approving is one click until you quit Gnomon.';
/** Aegis F2: the one sentence (contracts CLICK_UNLOCK_LASTS), also in the helper's password dialog */
export const UNLOCK_LASTS = CLICK_UNLOCK_LASTS;
export const MARK_TEXT = 'Touch ID off';
export const MARK_TITLE = 'Touch ID and password are off for approvals: approving a card in this app is one click. Installs, grants and other Gnomon changes still ask for your password. Turn it back on in Settings › Permissions.';
/** the mark's title while Touch ID is off and clicks are not unlocked yet */
export const MARK_TITLE_LOCKED = 'Approvals still ask for your password until you unlock clicks for this launch (Settings › Permissions).';
/** the not-connected failure, per op */
export const NOT_CONNECTED = 'Not changed: Gnomon is not connected · next: try again once it is';
/** the success notices */
export const DONE_TEXT = Object.freeze({ off: 'Approve its card in the stack with your password to turn this off.', on: 'Approvals ask for Touch ID or your password again', arm: 'Approving is one click until you quit Gnomon' });

export function markTitle(v: ClickApprovalsView): string {
  return v.off && !v.armed ? MARK_TITLE_LOCKED : MARK_TITLE;
}

/** Should the app ask, now, for the one password of this launch? (the app only, Touch ID off, not yet armed) */
export function armNeeded(v: ClickApprovalsView): boolean {
  return v.available && v.off && v.appBound && !v.armed;
}

/** Settings › Permissions rows. */
export function clickApprovalRows(v: ClickApprovalsView): SettingRow[] {
  if (!v.available) return [];
  const rows: SettingRow[] = [];
  const label = 'Ask for Touch ID or password to approve';
  if (v.pendingCard) rows.push({ kind: 'readonly', id: 'touchid-approvals', label, value: 'on · waiting on its card in the stack', how: 'Approve its card in the stack with your password to turn this off.' });
  else if (!v.off && !v.appBound) rows.push({ kind: 'readonly', id: 'touchid-approvals', label, value: 'on', how: 'Turn it off from the Gnomon app; a browser tab never approves by click.' });
  else rows.push({ kind: 'toggle', id: 'touchid-approvals', label, run: v.off ? CLICK_RUNS.on : CLICK_RUNS.off, on: !v.off, note: v.off ? 'Off: in the Gnomon app, approving a card is one click. Turning it back on needs no password.' : 'Turning this off asks for your password once. Installs, grants, API tokens, pairing and loop trust always ask.' });
  if (v.off && v.appBound) {
    // Luna 8.2.4 §5: the app-identity arm says so; the password fallback names why the app was not checked
    const reason = identityReason(v.identityWhy);
    rows.push(
      v.armed && v.armedVia === 'app-identity'
        ? { kind: 'readonly', id: 'click-armed', label: 'One-click approving', value: APP_IDENTITY_VALUE, how: APP_IDENTITY_HOW }
        : v.armed
          ? { kind: 'readonly', id: 'click-armed', label: 'One-click approving', value: 'on until you quit Gnomon', how: reason ? `${UNLOCK_LASTS} Each launch asks for your password once: ${reason}.` : UNLOCK_LASTS }
          : { kind: 'action', id: 'click-armed', label: 'One-click approving · locked', run: CLICK_RUNS.arm, note: `Unlock with your password; lasts until you quit Gnomon${reason ? ` · ${reason}` : ''}` },
    );
  }
  return rows;
}
