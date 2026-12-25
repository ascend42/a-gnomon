/**
 * #app-window-gate (Aegis wiring finding 5): a press that waits on a password prompt is read again through the window gate
 * before it lands. The person's own page and a page that is not app-opened are not gated.
 */
import { describe, expect, it } from 'vitest';
import { windowStillAllows } from '../src/kernel/socket/dispatch.js';
import type { WindowGateDeps } from '../src/kernel/apps/window-gate.js';

const deps = (approve: boolean): WindowGateDeps => ({ sessionOf: () => 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV', approveFor: () => approve, cardOf: () => ({ hsid: 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV', kind: 'permission' }) });
const APP_PAGE = { connId: 'conn:app-page', credential: 'gui', openedByApp: true };
const PARAMS = { cardId: 'c1', decision: 'accept' };

describe('#app-window-gate: the approve press is read again after a password prompt', () => {
  it('an app-opened window whose approve was turned off before the prompt ended is no longer allowed', () => {
    expect(windowStillAllows(APP_PAGE, 'approve', PARAMS, deps(true))).toBe(true);
    expect(windowStillAllows(APP_PAGE, 'approve', PARAMS, deps(false))).toBe(false);
  });
  it('the person\'s own page is not gated, and neither is a page with no mark', () => {
    expect(windowStillAllows({ connId: 'conn:own', credential: 'gui', openedByApp: false }, 'approve', PARAMS, deps(false))).toBe(true);
    expect(windowStillAllows({ connId: 'conn:x', credential: 'device' }, 'approve', PARAMS, deps(false))).toBe(true);
  });
});
