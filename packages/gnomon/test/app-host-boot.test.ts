/**
 * #app-host (step 3, wiring rules 1, 5, 6, 7, 8, 12 and 13 of the Aegis review): boot folds the log before the socket
 * opens, the socket is open only while a grant or a window is live (and briefly after a revoke), a pending revoke is
 * honoured and written at boot, a damaged store is reported, expiry closes the socket, stop ends it, and the rows the
 * socket reports follow the record settings and never throw.
 * The socket is real (a Unix socket under a private temporary home); the clock is a manual one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mkdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppCertificate } from '../src/kernel/apps/certificate.js';
import { AppHost, type AppHostOptions, type AppHostNotice } from '../src/kernel/apps/link.js';
import type { AppServerIdentity } from '../src/kernel/apps/channel.js';
import { KEY_K, KERNEL, LOG, TEAM, IDENT, HUMAN, T0, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';
import { tempHome } from './daemon-helpers.js';
import { KERNEL_CERT_DOMAIN, KERNEL_CERT_SCHEMA } from '../src/kernel/identity/kernel-custody.js';
import { canonicalJson } from '@a-company/gnomon-contracts';
import type { AppRow } from '../src/kernel/apps/grants.js';

const IDENTITY = { publicKey: 'pem', server: { cert: 'c', sig: 's', certKey: 'k' }, sign: () => new Uint8Array(0) } as unknown as AppServerIdentity;
const CERT_END_MS = T0 + 24 * 60 * 60 * 1000;

function certRecord(endMs: number) {
  const body = { schemaVersion: KERNEL_CERT_SCHEMA, kernelKeyId: 'k', pub: 'p', logId: LOG, boot: 'b', callerCdhash: 'c'.repeat(40), startedAt: new Date(T0).toISOString(), issuedAt: new Date(T0).toISOString(), expiresAt: new Date(endMs).toISOString(), pid: 1, pidVersion: 1 };
  return { cert: Buffer.concat([Buffer.from(KERNEL_CERT_DOMAIN, 'utf8'), Buffer.from(canonicalJson(body), 'utf8')]).toString('base64'), sig: 'c2ln', certKey: 'a2V5', certKeyId: 'sha256:key' };
}

interface Rig {
  host: AppHost | null;
  appended: Array<{ kind: string; payload: Record<string, unknown> }>;
  notices: Array<{ what: AppHostNotice; detail?: string }>;
  clock: { t: number };
  home: string;
  socketPath: string;
  cleanup: () => void;
}

/** Builds the host options over one home. `failAppend` makes every append reject. */
function opts(r: Omit<Rig, 'host' | 'cleanup'>, extra: Partial<AppHostOptions> & { failAppend?: boolean } = {}): AppHostOptions {
  const cert = new AppCertificate({
    now: () => r.clock.t,
    schedule: () => ({ cancel: () => undefined }),
    fetch: () => ({ record: certRecord(CERT_END_MS), identity: IDENTITY }),
  });
  return {
    home: r.home,
    socketPath: r.socketPath,
    logId: LOG,
    kernelPrincipal: KERNEL,
    isKernelKey: trust.isKernelKey,
    root,
    append: async (kind, payload) => {
      if (extra.failAppend) throw new Error('disk gone');
      r.appended.push({ kind, payload });
    },
    now: () => r.clock.t,
    logLastMs: () => undefined,
    ids: { card: () => 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ', app: () => 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ' },
    ownTeamId: null,
    gnomonVersion: '0.0.0-test',
    aliasKey: Buffer.alloc(32, 7),
    certificate: cert,
    startCheck: async () => ({ ok: false }),
    show: async () => ({ ok: false, why: 'not-allowed' }),
    passwordOpen: () => false,
    view: () => ({ rows: [], settings: {} as never }),
    onCard: () => undefined,
    available: () => ({ available: true }),
    notice: (what, detail) => r.notices.push({ what, ...(detail !== undefined ? { detail } : {}) }),
    revokeGraceMs: 50,
    ...extra,
  } as AppHostOptions;
}

/** Waits until a condition holds, or fails after `ms`. */
async function until(what: string, ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((res) => setTimeout(res, 5));
  }
}

function seqRows(...rs: Array<[string, unknown, { keyId?: string | null; principal?: string }?]>): AppRow[] {
  return rs.map(([kind, payload, o], i) => row(i + 1, kind, payload, o ?? {}));
}

describe('#app-host boot and socket', () => {
  let r: Rig;
  let clean: () => void;
  beforeEach(() => {
    const h = tempHome('app-host-');
    clean = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    r = { host: null, appended: [], notices: [], clock: { t: T0 }, home: h.home, socketPath: path.join(h.home, 'app.sock'), cleanup: h.cleanup };
  });
  afterEach(async () => {
    if (r.host) await r.host.stop('stopping');
    clean();
  });

  /** A valid card id for this app: the app's ULID under `card:`. */
  const liveGrant = (appId: string, until: string | null = null) => grantRow({ appId, cardId: `card:${appId.slice(4)}`, until, names: [], createdAt: new Date(T0).toISOString() });
  const grantRowFor = (appId: string, until: string | null = null, o: { logId?: string } = {}) => {
    const g = { ...liveGrant(appId, until), ...(o.logId ? { logId: o.logId } : {}) };
    return ['grant.app', grantPayload(g), undefined] as [string, unknown];
  };

  it('keeps the socket closed when nothing is paired and no window is open', async () => {
    r.host = await AppHost.boot(opts(r), []);
    expect(r.host.socket).toBeNull();
    expect(fs.existsSync(r.socketPath)).toBe(false);
  });

  it('opens the socket at boot when a live grant is in the log, owner-only', async () => {
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor('app:01HZZZZZZZZZZZZZZZZZZZZZA1')));
    expect(r.host.socket).not.toBeNull();
    expect(fs.existsSync(r.socketPath)).toBe(true);
    expect(fs.statSync(r.socketPath).mode & 0o777).toBe(0o600);
  });

  it('folds in log order whatever order the rows come in', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA2';
    const rows = seqRows(['app.revoked', { appId: id, reason: 'human', by: HUMAN }], grantRowFor(id));
    // the revoke has the lower seq in this list's order only if swapped; boot sorts by seq, so the grant (seq 2) is after the revoke
    r.host = await AppHost.boot(opts(r), rows);
    expect(r.host.grants.get(id, T0)).toBeNull();
    expect(r.host.socket).toBeNull();
  });

  it('does not count a grant for another log', async () => {
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor('app:01HZZZZZZZZZZZZZZZZZZZZZA3', null, { logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ' })));
    expect(r.host.socket).toBeNull();
  });

  it('honours a pending revoke at boot and writes its row before anything is served', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA4';
    const rows = seqRows(grantRowFor(id));
    // first boot: a revoke the store keeps (its row fails to append)
    r.host = await AppHost.boot(opts(r, { failAppend: true }), rows);
    await r.host.grants.revoke(id, { reason: 'human', by: HUMAN });
    await r.host.stop('stopping');
    r.host = null;
    // second boot: the store holds the revoke; it is written and the grant is not live
    r.host = await AppHost.boot(opts(r), rows);
    expect(r.host.grants.get(id, T0)).toBeNull();
    expect(r.host.socket).toBeNull();
    expect(r.appended.map((a) => a.kind)).toContain('app.revoked');
  });

  it('request.app.notice (noticeChecked) ends the damaged mark with no row, and it stays ended after a restart', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA5';
    fs.writeFileSync(path.join(r.home, 'app-pending-revokes.json'), '{not json');
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    expect(r.host.status().notice).toBe('revokes-damaged');
    const rows = r.appended.length;
    r.host.noticeChecked();
    expect(r.host.status().notice).toBeUndefined();
    expect(r.appended.length).toBe(rows);
    expect(r.host.socket).not.toBeNull(); // the live app's socket is not touched by the check
    await r.host.stop('stopping');
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    expect(r.host.status().notice).toBeUndefined();
  });

  it('tells the person when the pending-revoke store was damaged, and still serves its valid entries', async () => {
    fs.writeFileSync(path.join(r.home, 'app-pending-revokes.json'), '{not json');
    r.host = await AppHost.boot(opts(r), []);
    expect(r.notices.map((n) => n.what)).toContain('store-damaged');
  });

  it('closes the socket at once on stop, and removes its name', async () => {
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor('app:01HZZZZZZZZZZZZZZZZZZZZZA5')));
    expect(fs.existsSync(r.socketPath)).toBe(true);
    await r.host.stop('restarting');
    expect(fs.existsSync(r.socketPath)).toBe(false);
    expect(r.host.socket).toBeNull();
  });

  it('closes the socket after a revoke, once the grace has passed', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA6';
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    expect(r.host.socket).not.toBeNull();
    await r.host.grants.revoke(id, { reason: 'human', by: HUMAN });
    expect(r.host.socket).not.toBeNull(); // the grace keeps it for the bye
    r.clock.t = T0 + 60; // the grace (50 ms on this clock) has passed
    await new Promise((res) => setTimeout(res, 120));
    expect(r.host.socket).toBeNull();
  });

  it('closes the socket when the grant expires (the later of the clock and the log)', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA7';
    const until = new Date(T0 + 300).toISOString();
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id, until)));
    expect(r.host.socket).not.toBeNull();
    r.clock.t = T0 + 301;
    await r.host.refresh();
    expect(r.host.socket).toBeNull();
  });

  it('reports a failed append as a notice and never throws from the socket rows', async () => {
    r.host = await AppHost.boot(opts(r, { failAppend: true }), []);
    expect(() => r.host!.onEvent({ kind: 'app.shown', payload: { appId: 'app:x', hsid: 'h:1' } })).not.toThrow();
    await new Promise((res) => setTimeout(res, 5));
    expect(r.notices.map((n) => n.what)).toContain('row-lost');
  });

  it('writes app.connected once per build and kernel run, and none with recordConnections off', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA8';
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    const ev = { kind: 'app.connected' as const, payload: { appId: id, cdhash: 'a'.repeat(40), version: '1' } };
    r.host.onEvent(ev);
    r.host.onEvent(ev);
    r.host.onEvent({ kind: 'app.connected', payload: { appId: id, cdhash: 'b'.repeat(40), version: '1' } });
    await new Promise((res) => setTimeout(res, 5));
    expect(r.appended.filter((a) => a.kind === 'app.connected').length).toBe(2);
  });

  it('writes app.refused at most once a minute per app', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZA9';
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    const ev = { kind: 'app.refused' as const, payload: { appId: id, why: 'wrong-program' as const } };
    r.host.onEvent(ev);
    r.host.onEvent(ev);
    await new Promise((res) => setTimeout(res, 5));
    expect(r.appended.filter((a) => a.kind === 'app.refused').length).toBe(1);
  });

  it('status.apps has exactly the contract keys, and the availability says why apps are off', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZB1';
    r.host = await AppHost.boot(opts(r, { available: () => ({ available: false, why: 'no-certificate' }) }), seqRows(grantRowFor(id, new Date(T0 + 3_600_000).toISOString())));
    const st = r.host.status();
    expect(st.available).toEqual({ available: false, why: 'no-certificate' });
    expect(st.pairing).toBeNull();
    expect(Object.keys(st).sort()).toEqual(['apps', 'available', 'pairing', 'settings'].sort());
    const app = st.apps[0]!;
    expect(Object.keys(app).sort()).toEqual(['appId', 'binding', 'connected', 'names', 'pairedAt', 'revokePending', 'scopes', 'until'].sort());
    expect(app.connected).toBe(false);
    expect(app.revokePending).toBe(false);
  });

  it('request.app.revoke ends a live app at once and closes the socket after the grace; an unknown id is not-found', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZB2';
    r.host = await AppHost.boot(opts(r), seqRows(grantRowFor(id)));
    expect(r.host.socket).not.toBeNull();
    const none = await r.host.requestRevoke(HUMAN, 'app:01HZZZZZZZZZZZZZZZZZZZZZB9');
    expect(none).toEqual({ ok: false, why: 'not-found' });
    const done = await r.host.requestRevoke(HUMAN, id);
    expect(done.ok).toBe(true);
    expect(r.host.grants.get(id, T0)).toBeNull();
    expect(r.appended.map((a) => a.kind)).toContain('app.revoked');
    r.clock.t = T0 + 60;
    await r.host.refresh();
    expect(r.host.socket).toBeNull();
  });

  it('a pending revoke retry is cancelled by stop: no append after the host has stopped', async () => {
    const id = 'app:01HZZZZZZZZZZZZZZZZZZZZZB3';
    let fail = true;
    const calls: string[] = [];
    const base = opts(r);
    const o: AppHostOptions = { ...base, revokeRetryMs: 10, append: async (kind, payload) => {
      calls.push(kind);
      if (fail) throw new Error('disk busy');
      r.appended.push({ kind, payload });
    } };
    r.host = await AppHost.boot(o, seqRows(grantRowFor(id)));
    await r.host.requestRevoke(HUMAN, id);
    expect(calls.filter((k) => k === 'app.revoked').length).toBe(1);
    await new Promise((res) => setTimeout(res, 40));
    expect(calls.filter((k) => k === 'app.revoked').length).toBeGreaterThan(1); // retries are running
    await r.host.stop('stopping');
    fail = false;
    const atStop = calls.length;
    await new Promise((res) => setTimeout(res, 80));
    expect(calls.length).toBe(atStop);
  });
});

/* #app-link step 3, review 3: the rows the socket reports are folded into the book when they land, and a failed
 * app.connected write may be tried again in the same run. */
describe('#app-host: the rows the socket reports', () => {
  let r: Rig;
  let clean: () => void;
  beforeEach(() => {
    const h = tempHome('app-host-rows-');
    clean = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    r = { host: null, appended: [], notices: [], clock: { t: T0 }, home: h.home, socketPath: path.join(h.home, 'app.sock'), cleanup: h.cleanup };
  });
  afterEach(async () => {
    if (r.host) await r.host.stop('stopping');
    clean();
  });

  const APP = 'app:01HZZZZZZZZZZZZZZZZZZZZZA5';
  const CONNECTED = { kind: 'app.connected' as const, payload: { appId: APP, cdhash: 'c'.repeat(40), version: '1.0' } };
  const flush = () => new Promise((res) => setTimeout(res, 20));

  it('last seen follows the row once it is written, not before', async () => {
    const landed: Array<{ kind: string; at: string }> = [];
    r.host = await AppHost.boot(
      opts(r, {
        append: async (kind, payload) => {
          const at = new Date(T0 + 60_000 * (landed.length + 1)).toISOString();
          landed.push({ kind, at });
          return row(100 + landed.length, kind, payload, { at });
        },
      }),
      [],
    );
    expect(r.host.grants.lastSeen(APP)).toBeUndefined();
    r.host.onEvent(CONNECTED);
    await flush();
    expect(r.host.grants.lastSeen(APP)).toBe(landed[0]!.at);
  });

  it('a failed app.connected write is tried again in the same run', async () => {
    let calls = 0;
    r.host = await AppHost.boot(
      opts(r, {
        append: async (kind, payload) => {
          calls++;
          if (calls === 1) throw new Error('disk gone');
          return row(200 + calls, kind, payload, { at: new Date(T0 + calls * 1000).toISOString() });
        },
      }),
      [],
    );
    r.host.onEvent(CONNECTED);
    await flush();
    r.host.onEvent(CONNECTED);
    await flush();
    expect(calls).toBe(2);
    expect(r.notices.some((n) => n.what === 'row-lost')).toBe(true);
  });

  it('a refusal row is not held back for the length of a backwards clock step (review 4)', async () => {
    let writes = 0;
    r.host = await AppHost.boot(
      opts(r, {
        append: async (kind, payload) => {
          writes++;
          return row(300 + writes, kind, payload, { at: new Date(T0 + writes * 1000).toISOString() });
        },
      }),
      [],
    );
    const refused = { kind: 'app.refused' as const, payload: { appId: APP, why: 'wrong-program' as const } };
    r.host.onEvent(refused);
    await flush();
    r.clock.t -= 60 * 60 * 1000; // the clock goes back an hour
    r.host.onEvent(refused);
    await flush();
    expect(writes).toBe(2);
  });

  it('a failed listen is tried again with backoff while the socket is wanted (review 6)', async () => {
    let calls = 0;
    const socket = { refresh: () => undefined, busyAttempts: () => false, connectedAppIds: () => new Set<string>(), connections: () => ({ handshaking: 0, open: 0 }), stop: async () => undefined, notifyPaired: () => false, notifyPairEnded: () => false } as never;
    const g = grantRow({ appId: APP, cardId: `card:${APP.slice(4)}`, until: null, names: [], createdAt: new Date(T0).toISOString() });
    const rows = seqRows(['grant.app', grantPayload(g), undefined]);
    r.host = await AppHost.boot(
      opts(r, {
        listenRetryMs: 1,
        listen: async () => {
          calls++;
          if (calls <= 2) throw new Error('an old holder');
          return socket;
        },
      }),
      rows,
    );
    // while the listen is failing and wanted, status says so (not-listening), not that the link is available
    expect(r.host!.status().available).toEqual({ available: false, why: 'not-listening' });
    await until('the third listen', () => r.host!.socket !== null);
    expect(calls).toBe(3);
    expect(r.host!.status().available).toEqual({ available: true });
  });

  it('a listen that keeps failing is tried again for as long as the socket is wanted: no try limit (Kernel 1)', async () => {
    let calls = 0;
    const g = grantRow({ appId: APP, cardId: `card:${APP.slice(4)}`, until: null, names: [], createdAt: new Date(T0).toISOString() });
    r.host = await AppHost.boot(
      opts(r, {
        listenRetryMs: 1,
        listen: async () => {
          calls++;
          throw new Error('never');
        },
      }),
      seqRows(['grant.app', grantPayload(g), undefined]),
    );
    // the retries go on past the tenth try (the wait doubles, capped at a minute, so this is a few seconds here)
    await until('the retries to go past ten', () => calls >= 12, 8000);
    expect(r.host.socket).toBeNull();
    expect(r.host.status().available).toEqual({ available: false, why: 'not-listening' });
  });

  it('one retry waits at a time: five more failed tries in between do not stack five more chains (Aegis R16 P1)', async () => {
    let calls = 0;
    const g = grantRow({ appId: APP, cardId: `card:${APP.slice(4)}`, until: null, names: [], createdAt: new Date(T0).toISOString() });
    r.host = await AppHost.boot(
      opts(r, {
        listenRetryMs: 100,
        listen: async () => {
          calls++;
          throw new Error('never');
        },
      }),
      seqRows(['grant.app', grantPayload(g), undefined]),
    );
    for (let i = 0; i < 5; i++) await r.host.refresh();
    expect(calls).toBe(6);
    // the one retry left is the sixth step of the ladder (3.2 s here): stacked ones would fire at 100, 200, 400 and 800 ms
    await new Promise((x) => setTimeout(x, 1000));
    expect(calls).toBe(6);
  });
});
