/**
 * #app-window (Aegis wiring finding 2, step 3 item 6): a real daemon start with the DEV-ONLY marker on disk still refuses to
 * widen. The kernel reads the development rule from its start options only (`gnomon dev up` passes it), never from the
 * marker file, so a plain page the person opened cannot open pairing from a home a same-user program has marked.
 * The real start is the e2e rig's (test/app-daemon-fixtures.ts): a provisioned home, the real daemon, the real web endpoint.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DEV_HOME_MARKER } from '../src/cli/dev-home.js';
import { DaemonRig } from './app-daemon-fixtures.js';

let rig: DaemonRig | null = null;
afterEach(async () => {
  if (rig) await rig.cleanup();
  rig = null;
});

// the rig pairs an app on the real daemon: the app link and its session profile are macOS only
describe.skipIf(!darwinFloor().ok)('#app-window: a real start with the DEV-ONLY marker present', () => {
  it('a plain page the person opened is refused app-window when it asks to open pairing, with the marker on disk', async () => {
    rig = await DaemonRig.create();
    fs.writeFileSync(path.join(rig.home, DEV_HOME_MARKER), JSON.stringify({ schema: 'gnomon-dev-home:v1' }));
    await rig.restart(); // a real start with the marker present
    const page = await rig.browserPage();
    const r = await page.request('request.app.pair', { op: 'open' });
    expect(r.ok).toBe(false);
    expect([r.code, r.reason]).toEqual(['FORBIDDEN', 'app-window']);
    expect(rig.rows('app.connected', 'grant.app')).toEqual([]);
  });
});
