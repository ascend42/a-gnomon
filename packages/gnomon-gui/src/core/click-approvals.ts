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
import type { SettingRow } from './settings.js';

export interface ClickApprovalsView {
  /** the kernel reports click approvals at all (a macOS helper new enough) */
  available: boolean;
  off: boolean;
  armed: boolean;
  /** this page is the Gnomon app (an app-bound connection) */
  appBound: boolean;
  pendingCard: string | null;
}

const NONE: ClickApprovalsView = Object.freeze({ available: false, off: false, armed: false, appBound: false, pendingCard: null });

export function clickApprovalsOf(status: Record<string, unknown> | null | undefined): ClickApprovalsView {
  const c = status && typeof status.clickApprovals === 'object' && status.clickApprovals !== null ? (status.clickApprovals as Record<string, unknown>) : null;
  if (!c) return NONE;
  return { available: c.available === true, off: c.mode === 'off', armed: c.armed === true, appBound: c.appBound === true, pendingCard: typeof c.pendingCard === 'string' ? c.pendingCard : null };
}

/** The request a switch press or the arming ask sends (log.append). */
export function presenceModeRequest(op: 'off' | 'on' | 'arm'): { kind: 'request.presence.mode'; payload: { op: 'off' | 'on' | 'arm' } } {
  return { kind: 'request.presence.mode', payload: { op } };
}

/** The GUI command ids (core/commands.ts) the Settings rows run. */
export const CLICK_RUNS = Object.freeze({ off: 'approvals.touchid.off', on: 'approvals.touchid.on', arm: 'approvals.click.arm' });

/** The words the arming ask and the mark use (Luna/Mika: plain, one idea each). */
export const ARM_LABEL = 'Unlock click approvals for this launch';
export const MARK_TEXT = 'Touch ID off';
export const MARK_TITLE = 'Touch ID and password are off for approvals: approving a card in this app is one click. Installs, grants and other root actions still ask for your password. Turn it back on in Settings › Permissions.';

/** Should the app ask, now, for the one password of this launch? (the app only, Touch ID off, not yet armed) */
export function armNeeded(v: ClickApprovalsView): boolean {
  return v.available && v.off && v.appBound && !v.armed;
}

/** Settings › Permissions rows. */
export function clickApprovalRows(v: ClickApprovalsView): SettingRow[] {
  if (!v.available) return [];
  const rows: SettingRow[] = [];
  if (v.pendingCard) rows.push({ kind: 'readonly', id: 'touchid-approvals', label: 'Use Touch ID / password for approvals', value: 'on · waiting on its card in the stack', how: 'Approve the card with your password once to turn it off.' });
  else if (!v.off && !v.appBound) rows.push({ kind: 'readonly', id: 'touchid-approvals', label: 'Use Touch ID / password for approvals', value: 'on', how: 'Turn it off from the Gnomon app; a browser tab never approves by click.' });
  else rows.push({ kind: 'toggle', id: 'touchid-approvals', label: 'Use Touch ID / password for approvals', run: v.off ? CLICK_RUNS.on : CLICK_RUNS.off, on: !v.off, note: v.off ? 'Off: approving a card in the app is one click. Turning it back on needs no password.' : 'Turning it off asks for your password once. Root actions (installs, grants, API tokens, pairing, loop trust) always ask.' });
  if (v.off && v.appBound) {
    rows.push(v.armed ? { kind: 'readonly', id: 'click-armed', label: 'Click approvals', value: 'unlocked for this launch', how: 'Until you quit Gnomon. Locking the Mac pauses them until your next approval.' } : { kind: 'action', id: 'click-armed', label: 'Click approvals · locked for this launch', run: CLICK_RUNS.arm, note: ARM_LABEL });
  }
  return rows;
}
