/**
 * @symbol #gui-launch
 *
 * The clocks of the launch limits (Aegis N3). A launch token's age is measured on two clocks, and it is expired when either
 * says more than its TTL has passed: the monotonic clock (a step of the wall clock cannot change it) and the wall clock (a
 * Mac that sleeps does not stop the monotonic one, so a token cannot stay valid across a night of sleep). The launch cap and
 * the attempt limit run on the monotonic clock alone. The shown expiresAt stays wall time. See web/launch.ts GuiAccess.
 */
import { describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/kernel/web/rules.js';
import { LaunchGrantCap, LAUNCH_GRANT_CAP, LAUNCH_GRANT_WINDOW_MS } from '../src/kernel/web/launch-cap.js';
import { GuiAccess, LAUNCH_TOKEN_TTL_MS } from '../src/kernel/web/launch.js';
import { monotonicMs } from '../src/kernel/web/clock.js';

const HOUR = 60 * 60 * 1000;
const HUMAN = 'p:abcdefgh/matt';
const BIND = { deviceId: 'dev-1', principal: HUMAN, askedBy: 'conn:a', openedByApp: false };

describe('the monotonic clock (web, Aegis N3)', () => {
  it('is a clock that does not go back', () => {
    const a = monotonicMs();
    const b = monotonicMs();
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

describe('a launch token is aged on two clocks (Aegis N3)', () => {
  it('a wall clock set back an hour neither kills a token nor extends it: its age is on the monotonic clock', () => {
    let wall = 10 * HOUR;
    let mono = 0;
    const g = new GuiAccess(() => wall, () => mono);
    const minted = g.mint(BIND);
    wall -= HOUR; // the Mac's clock is set back
    mono += 5_000; // five seconds of real time pass
    expect(g.exchange(minted.launchToken, 'conn:page')).toMatchObject({ kind: 'fresh' });
  });

  it('expired when the monotonic clock says the TTL has passed, even though the wall clock stood still', () => {
    let wall = 10 * HOUR;
    let mono = 0;
    const g = new GuiAccess(() => wall, () => mono);
    const minted = g.mint(BIND);
    mono += LAUNCH_TOKEN_TTL_MS + 1;
    expect(g.exchange(minted.launchToken, 'conn:page')).toEqual({ kind: 'expired' });
  });

  it('not valid when the wall clock says the TTL has passed, even though the monotonic clock stood still (a Mac that slept)', () => {
    let wall = 10 * HOUR;
    const mono = 0;
    const g = new GuiAccess(() => wall, () => mono);
    const minted = g.mint(BIND);
    wall += 8 * HOUR; // a night of sleep: the monotonic clock did not move; the record is pruned on the wall clock, so unknown
    expect(['expired', 'unknown']).toContain(g.exchange(minted.launchToken, 'conn:page').kind);
  });

  it('a replay of a consumed token is classed by the same two clocks: a theft inside the TTL, a replay after it', () => {
    let wall = 0;
    let mono = 0;
    const g = new GuiAccess(() => wall, () => mono);
    const minted = g.mint(BIND);
    expect(g.exchange(minted.launchToken, 'conn:W1').kind).toBe('fresh');
    mono += 1_000;
    expect(g.exchange(minted.launchToken, 'conn:W2')).toEqual({ kind: 'theft', consumedBy: 'conn:W1' });
    mono += LAUNCH_TOKEN_TTL_MS;
    expect(g.exchange(minted.launchToken, 'conn:W3')).toEqual({ kind: 'replay', consumedBy: 'conn:W1' });
  });
});

describe('the limits on the monotonic clock (Aegis N3)', () => {
  it('an attempt limit holds for one window of its clock, then frees: no restamping is needed on a clock that cannot step back', () => {
    let t = 10 * HOUR;
    const l = new AttemptLimiter(2, 60_000);
    expect(l.attempt(t)).toBe(true);
    expect(l.attempt(t)).toBe(true);
    expect(l.attempt(t)).toBe(false);
    t += 60_000;
    expect(l.attempt(t)).toBe(true);
  });

  it('a launch cap holds for one window of its clock, then frees', async () => {
    let t = 10 * HOUR;
    const cap = new LaunchGrantCap(() => t);
    const mint = async (): Promise<string> => 'g';
    for (let i = 0; i < LAUNCH_GRANT_CAP; i++) await cap.run(mint);
    await expect(cap.run(mint)).rejects.toThrow();
    t += LAUNCH_GRANT_WINDOW_MS + 1;
    await expect(cap.run(mint)).resolves.toBe('g');
  });
});
