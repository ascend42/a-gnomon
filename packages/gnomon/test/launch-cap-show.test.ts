/**
 * #web-endpoint launch cap, the `show` class (Aegis wiring finding 1): an app's show mints a small window's launch. It draws
 * only its own share, a person's launch waits for a show's mint and goes next, and a show never takes the person's slots.
 */
import { describe, expect, it } from 'vitest';
import { LaunchGrantCap, LAUNCH_GRANT_CAP, LAUNCH_GRANT_SHOW_SHARE, LAUNCH_GRANT_SOCKET_SHARE } from '../src/kernel/web/launch-cap.js';

const mint = async (): Promise<string> => 'g';
const capped = (e: unknown) => (e as { reason?: string }).reason === 'web-launch-capped';

describe('launch-cap: the show class', () => {
  it('a show flood draws only its share; the person keeps every slot the shares leave', async () => {
    let t = 1_000_000;
    const cap = new LaunchGrantCap(() => t);
    let showOk = 0;
    for (let i = 0; i < LAUNCH_GRANT_CAP; i++) if (await cap.run(mint, 'show').then(() => true, (e) => (expect(capped(e)).toBe(true), false))) showOk++;
    expect(showOk).toBe(LAUNCH_GRANT_SHOW_SHARE);
    // the person's launch still gets all of the remaining slots (cap minus the show share)
    for (let i = 0; i < LAUNCH_GRANT_CAP - LAUNCH_GRANT_SHOW_SHARE; i++) await expect(cap.run(mint, 'in-process')).resolves.toBe('g');
    await expect(cap.run(mint, 'in-process')).rejects.toThrow('in a minute');
    t += 60_001;
    expect(cap.count()).toBe(0);
  });

  it('a show and a socket gui.open together never leave the person with fewer than cap minus both shares', async () => {
    const cap = new LaunchGrantCap(() => 1_000_000);
    for (let i = 0; i < LAUNCH_GRANT_CAP; i++) await cap.run(mint, 'socket').catch(() => undefined);
    for (let i = 0; i < LAUNCH_GRANT_CAP; i++) await cap.run(mint, 'show').catch(() => undefined);
    expect(cap.count('socket')).toBe(LAUNCH_GRANT_SOCKET_SHARE);
    expect(cap.count('show')).toBe(LAUNCH_GRANT_SHOW_SHARE);
    const left = LAUNCH_GRANT_CAP - cap.count();
    expect(left).toBe(LAUNCH_GRANT_CAP - LAUNCH_GRANT_SOCKET_SHARE - LAUNCH_GRANT_SHOW_SHARE);
    for (let i = 0; i < left; i++) await expect(cap.run(mint, 'in-process')).resolves.toBe('g');
  });

  it('a person waiting for a show mint goes next, and a second show is refused busy while it waits', async () => {
    const cap = new LaunchGrantCap(() => 1_000_000);
    let release!: () => void;
    const show = cap.run(() => new Promise<string>((r) => (release = () => r('show'))), 'show');
    const human = cap.run(async () => 'human', 'in-process');
    await expect(cap.run(mint, 'show')).rejects.toThrow('a launch is already being minted');
    release();
    expect(await show).toBe('show');
    expect(await human).toBe('human');
  });

  it('a show asked while the person waits for a socket mint is refused busy (it cannot cut in front)', async () => {
    const cap = new LaunchGrantCap(() => 1_000_000);
    let release!: () => void;
    const socket = cap.run(() => new Promise<string>((r) => (release = () => r('socket'))), 'socket');
    const human = cap.run(async () => 'human', 'in-process');
    await expect(cap.run(mint, 'show')).rejects.toThrow('a launch is already being minted');
    release();
    await socket;
    expect(await human).toBe('human');
  });
});
