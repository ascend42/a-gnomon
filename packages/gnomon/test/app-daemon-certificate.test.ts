// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 6: more than a day with one kernel. The kernel certificate lives 24 hours and is
 * renewed before it ends; a paired app's pin must hold across that. The daemon reads Date.now() and the global timers, so
 * vitest's fake clock moves it; the clock is faked before the kernel starts, and only in this file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DaemonRig, type App } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
const HOUR = 3_600_000;
let r: DaemonRig;
afterEach(async () => {
  vi.useRealTimers();
  await r?.cleanup();
});

const endOf = (app: App): number => Date.parse((JSON.parse(Buffer.from(app.certificate, 'base64').toString('utf8').split('\n')[1]!) as { expiresAt: string }).expiresAt);

/** Moves the clock in steps, letting real work (the helper call, sockets) finish in between. */
async function pass(ms: number): Promise<void> {
  const step = 10 * 60_000;
  for (let t = 0; t < ms; t += step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, ms - t));
    await new Promise((x) => setImmediate(x));
  }
}

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: the certificate over 25 hours', () => {
  it('it is renewed before it ends, and the app connects after 25 hours with the pin it stored', async () => {
    r = await DaemonRig.create();
    const { app, conn } = await r.pairedApp(await r.mainWindow(), 'com.example.one');
    conn.close();
    await r.stop();

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true, now: Date.now() });
    const t0 = Date.now();
    await r.start();
    (await r.connect(app)).close();
    const first = endOf(app);
    expect(first - t0).toBeGreaterThan(23 * HOUR);

    // 17 hours in, more than six are left: still the first one
    await pass(17 * HOUR);
    (await r.connect(app)).close();
    expect(endOf(app)).toBe(first);

    // 25 hours in, the first one has ended
    await pass(8 * HOUR);
    expect(Date.now()).toBeGreaterThan(first);
    const again = await r.connect(app);
    expect(endOf(app)).toBeGreaterThan(Date.now());
    expect(again.client.pin).toBe(app.pin);
    expect(await again.readView()).toMatchObject({ sessions: [] });
  });
});
