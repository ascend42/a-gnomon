/**
 * @symbol #app-host
 *
 * #app-link step 3, review 5, on the real daemon: with keepRunning on, a connected app keeps the daemon from its idle exit;
 * with it off (the default), the same connected app does not, and the daemon exits when idle. The rig's idle time is short.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DaemonRig } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
const ALL = { kind: 'all' };
const IDLE_MS = 400;
const WAIT_MS = 1500;

let r: DaemonRig | undefined;
afterEach(async () => {
  await r?.stop();
  r = undefined;
});

/** Whether the kernel has exited within `ms`. */
async function exitedWithin(rig: DaemonRig, ms: number): Promise<boolean> {
  const k = rig.kernel!.handle.exited.then(() => true);
  return Promise.race([k, new Promise<boolean>((res) => setTimeout(() => res(false), ms))]);
}

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: keepRunning holds the idle exit while an app is connected', () => {
  it('with keepRunning on, a connected app keeps the daemon running after the pages are gone; it exits once the app leaves', async () => {
    r = await DaemonRig.create({ idleMs: IDLE_MS });
    const main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.keep');
    expect((await r.settings(main, ALL, { keepRunning: 'on' })).error).toBeNull();
    // no page and no CLI client holds the daemon any more: only the connected app can
    main.close();
    await r.kernel!.client.close();
    expect(await exitedWithin(r, WAIT_MS)).toBe(false);
    conn.close();
    void app;
    expect(await exitedWithin(r, 4000)).toBe(true);
    r.kernel = null;
  });

  it('with keepRunning off (the default), the same connected app does not hold the daemon: it exits when idle', async () => {
    r = await DaemonRig.create({ idleMs: IDLE_MS });
    const main = await r.mainWindow();
    const { conn } = await r.pairedApp(main, 'com.example.keep');
    main.close();
    await r.kernel!.client.close();
    expect(await exitedWithin(r, 4000)).toBe(true);
    conn.close();
    r.kernel = null;
  });
});
