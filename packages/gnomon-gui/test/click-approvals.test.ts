/**
 * S4 (#gui-click-approvals, TD-2026-11-29-496): the page side of "Touch ID off". The page reads status.clickApprovals,
 * never guesses it, and never asks for a click; only the app may turn it off or arm; turning on is offered anywhere.
 */
import { describe, expect, it } from 'vitest';
import { CLICK_UNLOCK_LASTS } from '@a-company/gnomon-contracts';
import { armNeeded, markTitle, CLICK_RUNS, clickApprovalRows, clickApprovalsOf, presenceModeRequest } from '../src/core/click-approvals.js';
import { GUI_COMMANDS } from '../src/core/commands.js';
import { MADE_TEXT } from '../src/core/rules.js';
import { SETTINGS_RUNS } from '../src/core/settings.js';

const st = (c: Record<string, unknown> | null) => (c ? { clickApprovals: c } : {});

describe('#gui-click-approvals', () => {
  it('no status.clickApprovals: nothing shown, nothing armed', () => {
    const v = clickApprovalsOf(st(null));
    expect(v.available).toBe(false);
    expect(clickApprovalRows(v)).toEqual([]);
    expect(armNeeded(v)).toBe(false);
  });
  it('on, in the app: a toggle that turns it off (one password, the kernel raises the card)', () => {
    const rows = clickApprovalRows(clickApprovalsOf(st({ available: true, mode: 'on', armed: false, appBound: true })));
    expect(rows[0]).toMatchObject({ kind: 'toggle', label: 'Ask for Touch ID or password to approve', on: true, run: CLICK_RUNS.off });
  });
  it('on, in a browser tab: read-only (only the app turns it off)', () => {
    const rows = clickApprovalRows(clickApprovalsOf(st({ available: true, mode: 'on', appBound: false })));
    expect(rows[0]!.kind).toBe('readonly');
  });
  it('off: a toggle back on from anywhere; the app is asked to arm once', () => {
    const tab = clickApprovalsOf(st({ available: true, mode: 'off', armed: false, appBound: false }));
    expect(clickApprovalRows(tab)[0]).toMatchObject({ kind: 'toggle', on: false, run: CLICK_RUNS.on });
    expect(armNeeded(tab)).toBe(false);
    const app = clickApprovalsOf(st({ available: true, mode: 'off', armed: false, appBound: true }));
    expect(armNeeded(app)).toBe(true);
    expect(clickApprovalRows(app)[1]).toMatchObject({ kind: 'action', label: 'One-click approving · locked', run: CLICK_RUNS.arm, note: 'Unlock with your password; lasts until you quit Gnomon' });
    const armed = clickApprovalsOf(st({ available: true, mode: 'off', armed: true, appBound: true }));
    expect(armNeeded(armed)).toBe(false);
    expect(clickApprovalRows(armed)[1]).toMatchObject({ kind: 'readonly', value: 'on until you quit Gnomon', how: CLICK_UNLOCK_LASTS });
    expect(markTitle(app)).toBe('Approvals still ask for your password until you unlock clicks for this launch (Settings › Permissions).');
    expect(markTitle(armed)).not.toContain('root actions');
  });
  it('the requests and the runs are real commands the Settings sheet may run', () => {
    expect(presenceModeRequest('arm')).toEqual({ kind: 'request.presence.mode', payload: { op: 'arm' } });
    for (const id of Object.values(CLICK_RUNS)) {
      expect(GUI_COMMANDS.some((c) => c.id === id)).toBe(true);
      expect(SETTINGS_RUNS.has(id)).toBe(true);
    }
  });
  it('the Rules view marks a click-made rule', () => {
    expect(MADE_TEXT.click).toBe('made with a click, Touch ID off');
  });
});
