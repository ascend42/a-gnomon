/**
 * #app-window, the launch's mark is kernel-set by its class (Aegis wiring finding 1, step 3 item 7): a show is always
 * minted marked opened by an app, and only a show may carry that mark. The person's own launches (the in-process
 * terminal and wrapper channel, and gui.open on the socket) are minted unmarked, and an app's show that does not
 * carry the mark is refused before any slot is taken.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UnprovisionedRootAuthority } from '../src/kernel/identity/index.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/index.js';
import { createKernelDispatcher, SocketAuthenticator } from '../src/kernel/socket/index.js';
import { createWebEndpointForTest } from '../src/kernel/testing.js';
import type { WebEndpoint } from '../src/kernel/web/index.js';
import { PKG_ROOT } from './helpers.js';
import { tempHome } from './daemon-helpers.js';

const CHILD = path.join(PKG_ROOT, 'dist', 'transport', 'gnomon-web.js');
const HUMAN = { connId: 'conn:01JTESTASKER0000000000000', phase: 'authenticated' as const, credential: 'device' as const, principalKind: 'human' as const, principal: 'p:00000000/founder', deviceId: 'dev:00000000/mac' };
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function endpoint(): WebEndpoint {
  const t = tempHome('show-mark-');
  cleanups.push(t.cleanup);
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const trust = new UnprovisionedRootAuthority();
  let ep!: WebEndpoint;
  ep = createWebEndpointForTest({
    home: t.home,
    kernelPublicKeyPem: kernel.publicKeyPem,
    scriptPath: CHILD,
    log: async () => undefined,
    dispatcher: (endpointPath, web) =>
      createKernelDispatcher({
        authenticator: new SocketAuthenticator({ home: t.home, endpointPath, kernelSigner: kernel, trust }),
        web,
        log: async () => undefined,
        status: { daemon: () => ({}), log: () => ({}), kernelKey: () => ({ keyId: kernel.keyId, custody: 'partial', source: 'test' }), root: () => ({ state: 'unprovisioned', rootKeyId: null }), web: () => ep.status() },
      }),
  } as never, {});
  cleanups.push(() => ep.stop('test'));
  return ep;
}

describe('#app-window: the launch mark follows the asker class', () => {
  it('a show is minted marked opened by an app, and the page it opens is marked so', async () => {
    const ep = endpoint();
    const grant = await ep.requestLaunch(HUMAN, 'show', { openedByApp: true });
    expect(ep.access.exchange(grant.launchToken, 'conn:page')).toMatchObject({ kind: 'fresh', binding: { openedByApp: true } });
  });

  it('a show with no mark is refused before a slot is taken: it would otherwise open the person\'s own page', async () => {
    const ep = endpoint();
    await expect(ep.requestLaunch(HUMAN, 'show')).rejects.toMatchObject({ reason: 'web-launch-refused' });
    await expect(ep.requestLaunch(HUMAN, 'show', { openedByApp: false })).rejects.toMatchObject({ reason: 'web-launch-refused' });
    expect(ep.launchCap.count()).toBe(0);
  });

  it('only a show carries the mark: the in-process launch and gui.open refuse it, and their own launches are unmarked', async () => {
    const ep = endpoint();
    await expect(ep.requestLaunch(HUMAN, 'in-process', { openedByApp: true })).rejects.toMatchObject({ reason: 'web-launch-refused' });
    await expect(ep.requestLaunch(HUMAN, 'socket', { openedByApp: true })).rejects.toMatchObject({ reason: 'web-launch-refused' });
    const own = await ep.requestLaunch(HUMAN, 'in-process');
    expect(ep.access.exchange(own.launchToken, 'conn:own')).toMatchObject({ kind: 'fresh', binding: { openedByApp: false } });
    const socket = await ep.requestLaunch(HUMAN, 'socket');
    expect(ep.access.exchange(socket.launchToken, 'conn:socket')).toMatchObject({ kind: 'fresh', binding: { openedByApp: false } });
  });
});

describe('#app-window: only the in-process show channel asks for the show class', () => {
  it('a launch asked with the show class is written in cli/launch-tty.ts alone, and nowhere else in src', () => {
    const SRC = path.join(PKG_ROOT, 'src');
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const found: string[] = [];
    for (const f of files(SRC)) {
      const code = fs.readFileSync(f, 'utf8').replace(/\/\*[^]*?\*\/|\/\/.*$/gm, '');
      if (/(requestWebLaunch|requestLaunch)\([^)]*'show'/.test(code) || /via === 'show'|'show', \{ openedByApp/.test(code)) found.push(path.relative(SRC, f).split(path.sep).join('/'));
    }
    expect(found.sort()).toEqual(['cli/launch-tty.ts', 'kernel/web/endpoint.ts']);
  });
});
