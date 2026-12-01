/** #gui-click-approvals, 8.2.4 C4 (Luna's brief §5): the click-armed row for the app-identity arm and the fallback reasons. */
import { describe, expect, it } from 'vitest';
import { WRAPPER_IDENTITY_REASONS } from '@a-company/gnomon-contracts';
import { APP_IDENTITY_HOW, clickApprovalRows, clickApprovalsOf, IDENTITY_REASON, identityWhyOf, UNLOCK_LASTS } from '../src/core/click-approvals.js';

const st = (o: Record<string, unknown>) => ({ clickApprovals: { available: true, mode: 'off', appBound: true, armed: true, ...o } });
const armedRow = (s: Record<string, unknown>, why: string | null = null) => clickApprovalRows(clickApprovalsOf(s, why)).find((r) => r.id === 'click-armed')!;

describe('G-GCA-01: Settings › Permissions, click approvals (Luna §5)', () => {
  it('armed via app-identity: the signed app was checked, no password', () => {
    expect(armedRow(st({ armedVia: 'app-identity' }))).toEqual({ kind: 'readonly', id: 'click-armed', label: 'One-click approving', value: 'on · signed Gnomon app checked', how: APP_IDENTITY_HOW });
  });
  it('armed by password: why the app was not checked', () => {
    expect(armedRow(st({ armedVia: 'arm' }), 'dev-identifier')).toMatchObject({ value: 'on until you quit Gnomon', how: `${UNLOCK_LASTS} Each launch asks for your password once: this is a dev build.` });
    expect(armedRow(st({ armedVia: 'arm' }))).toMatchObject({ how: UNLOCK_LASTS });
  });
  it('locked: the note names the reason, never the code', () => {
    const r = armedRow(st({ armed: false, armedVia: null }), 'helper-old');
    expect(r).toMatchObject({ kind: 'action', label: 'One-click approving · locked' });
    expect((r as { note: string }).note).toBe('Unlock with your password; lasts until you quit Gnomon · the Gnomon helper is out of date · next: update Gnomon');
  });
  it('every closed why has words; the latest wrapper.identity row is read', () => {
    for (const w of WRAPPER_IDENTITY_REASONS) expect(IDENTITY_REASON[w]).toBeTruthy();
    expect(identityWhyOf([{ kind: 'wrapper.identity', payload: { ok: false, why: 'ad-hoc' } }])).toBe('ad-hoc');
    expect(identityWhyOf([{ kind: 'wrapper.identity', payload: { ok: false, why: 'ad-hoc' } }, { kind: 'wrapper.identity', payload: { ok: true } }])).toBeNull();
  });
});
