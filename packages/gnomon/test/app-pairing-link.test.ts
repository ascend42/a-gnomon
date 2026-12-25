/**
 * #app-pairing and #app-requests (app key build step 3): a pairing and a settings change, end to end, with the real host,
 * the real app socket and the packages/gnomon-app client (its channel and handshake). The check children are fakes (no
 * helper, no signed app), and the approval broker is replaced by a recorder of the card: the test plays the person's
 * decision by calling the card's outcome, with the root's signature over the exact row (the fixtures' root).
 *
 * Covered: pair, reconnect, replace (the older app's connection is told revoked), revoke while live, a narrowing setting
 * while live (connect off: paused), a restart of the host, and the other endings of a card (decline, a wrong password,
 * an append that fails, a window that cannot listen, a stopped host, an app that leaves). Plus the settings requests:
 * a stale base, an unknown scope, a clear with null, two requests at once, and a widening from a window an app opened.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mkdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { appCertPin, mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../../gnomon-app/src/index.js';
import { AppHost, type AppHostOptions } from '../src/kernel/apps/link.js';
import { AppCertificate, type AppCertificateGrant } from '../src/kernel/apps/certificate.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import { raisePairCard } from '../src/kernel/apps/pair-card.js';
import { AppSocket, type AppSocketOptions } from '../src/kernel/apps/socket.js';
import { appServerIdentity } from '../src/kernel/apps/server-identity.js';
import { createAppRequests, type AppRequestAsker, type AppRequests } from '../src/kernel/apps/requests.js';
import type { PairCardRaise } from '../src/kernel/apps/pair-card.js';
import type { AppRow } from '../src/kernel/apps/grants.js';
import { ApprovalBroker } from '../src/kernel/broker/index.js';
import { HardwareRootAuthority, HelperApprovalsKey } from '../src/kernel/identity/index.js';
import { beginRootDecision } from '../src/kernel/manifest/grant-lock.js';
import { FakeHelper } from './helper-fake.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { HUMAN, IDENT, KERNEL, KEY_K, LOG, T0, TEAM, ROOT, rootSig, root, trust } from './app-link-fixtures.js';
import { FakeCheck, PEER, Wire, makeAppKey, until, type AppKey } from './app-socket-fixtures.js';
import { tempHome } from './daemon-helpers.js';
import type { KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';
import { APP_SERVER_SHAPES, canonicalJson } from '@a-company/gnomon-contracts';
import * as crypto from 'node:crypto';

const HOUR = 60 * 60 * 1000;
const WINDOW: AppRequestAsker = { connId: 'c-own', principal: HUMAN, principalClass: 'human', credential: 'gui', surface: 'wrapper', appBound: true, openedByApp: false };
const APP_WINDOW: AppRequestAsker = { ...WINDOW, connId: 'c-app', openedByApp: true };

function certificateFor(signer: SoftwareEd25519Signer, endMs: number): KernelCertRecord {
  const certKp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const certKeyRaw = (certKp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-65);
  const now = new Date(T0).toISOString();
  const certRow = {
    boot: 'boot-test',
    callerCdhash: 'a'.repeat(40),
    expiresAt: new Date(endMs).toISOString(),
    issuedAt: now,
    kernelKeyId: signer.keyId,
    logId: LOG,
    pid: 2,
    pidVersion: 1,
    pub: signer.publicKeyPem.replace(/\n+$/, ''),
    schemaVersion: APP_SERVER_SHAPES.certRow.schemaVersion,
    startedAt: now,
  };
  const signed = Buffer.from(APP_SERVER_SHAPES.certRow.domain + canonicalJson(certRow), 'utf8');
  const sig = crypto.sign('sha256', signed, certKp.privateKey);
  return { cert: signed.toString('base64'), sig: sig.toString('base64'), certKey: certKeyRaw.toString('base64'), certKeyId: 'sha256:certkey' };
}

/** One kernel run over one home: the host, its log (rows appended and folded), the cards the broker was asked to raise. */
interface Rig {
  host: AppHost;
  opts: AppHostOptions;
  requests: AppRequests;
  /** every row appended, in log order */
  log: AppRow[];
  faults: Faults;
  cards: PairCardRaise[];
  expired: Array<{ cardId: string; why: string }>;
  notices: string[];
  pin: string;
  signer: SoftwareEd25519Signer;
  clock: { now: number };
  cleanup: () => void;
}

interface RigOptions {
  home: string;
  log?: AppRow[];
  /** make the next grant.app append fail (the row is not written) */
  failGrantAppend?: boolean;
  /** with failGrantAppend: the row lands in the log and the append still reports failure (the kernel log's anchor-failed) */
  grantLandsThenFails?: boolean;
  /** every app.revoked append fails: a revoke is kept in the pending store */
  refuseRevokeRows?: boolean;
  /** the grant.app append waits for this before it lands: the app can leave while the row is written */
  grantGate?: Promise<void>;
  /** make the socket's listen fail */
  failListen?: boolean;
  /** the socket's listen fails for this many calls, then works (a cause that clears) */
  listenFails?: number;
  /** the first wait after a failed listen (default: the host's) */
  listenRetryMs?: number;
  /** the grant.app append lands, but the row it returns is not one the book folds: the grant is not live after its commit */
  grantNotFolded?: boolean;
  /** the broker's expiry of a card: recorded */
  expired?: Array<{ cardId: string; why: string }>;
  /** the real approval broker (brokerRig): the cards go through it, and its root verifies the grant */
  broker?: BrokerRig;
}

/** Test seams for the log: fail the app.settings append after this many more successful ones (null = never). */
interface Faults {
  failSettingsAfter: number | null;
}

/** A listen that fails for its first `fails` calls, then is the real one (a cause that clears). */
function listenAfter(fails: number): (x: AppSocketOptions) => Promise<AppSocket> {
  let calls = 0;
  return async (x) => {
    calls += 1;
    if (calls <= fails) throw new Error('listen refused');
    return AppSocket.listen(x);
  };
}

async function rig(o: RigOptions, prior?: Rig): Promise<Rig> {
  const signer = prior?.signer ?? SoftwareEd25519Signer.generate('kernel');
  const record = certificateFor(signer, T0 + 24 * HOUR);
  const certificate = new AppCertificate({
    now: () => T0,
    schedule: () => ({ cancel: () => undefined }),
    fetch: (): AppCertificateGrant => ({ record, identity: appServerIdentity(signer, record) }),
  });
  mkdirSync(o.home, { recursive: true, mode: 0o700 });
  const log: AppRow[] = o.log ?? [];
  const cards: PairCardRaise[] = [];
  const expired = o.expired ?? [];
  const notices: string[] = [];
  const clock = { now: T0 };
  let failGrant = o.failGrantAppend === true;
  const faults: Faults = { failSettingsAfter: null };
  const opts: AppHostOptions = {
    home: o.home,
    socketPath: path.join(o.home, 'app.sock'),
    logId: LOG,
    kernelPrincipal: KERNEL,
    isKernelKey: trust.isKernelKey,
    root: o.broker?.root ?? root,
    append: async (kind, payload) => {
      if (kind === 'grant.app' && o.grantGate) await o.grantGate;
      if (kind === 'grant.app' && failGrant) {
        failGrant = false;
        if (o.grantLandsThenFails) log.push({ seq: log.length + 1, kind, principal: KERNEL, keyId: KEY_K, at: new Date(clock.now).toISOString(), payload });
        throw new Error('the log refused the row');
      }
      if (kind === 'app.revoked' && o.refuseRevokeRows) throw new Error('the log refused the revoke row');
      if (kind === 'app.settings' && faults.failSettingsAfter !== null) {
        if (faults.failSettingsAfter === 0) {
          faults.failSettingsAfter = null;
          throw new Error('the log refused the row');
        }
        faults.failSettingsAfter--;
      }
      const r: AppRow = { seq: log.length + 1, kind, principal: KERNEL, keyId: KEY_K, at: new Date(clock.now).toISOString(), payload };
      log.push(r);
      // the returned row is what the host folds: a row of another principal is not folded, so the grant is not live
      if (kind === 'grant.app' && o.grantNotFolded) return { ...r, principal: 'p:not-the-kernel' };
      return r;
    },
    now: () => clock.now,
    logLastMs: () => undefined,
    ids: { card: () => mintId('card'), app: () => mintId('app') },
    ownTeamId: null,
    gnomonVersion: 'test',
    aliasKey: Buffer.alloc(32, 9),
    certificate,
    startCheck: async (socket) => ({ ok: true, check: new FakeCheck(socket, { ok: true, peer: PEER }, { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion }) }),
    show: async () => ({ ok: false, why: 'not-allowed' }),
    passwordOpen: () => false,
    view: () => ({ rows: [], settings: {} as never }),
    onCard: () => undefined,
    available: () => ({ available: true }),
    notice: (what) => notices.push(what),
    pairCards: o.broker
      ? {
          raise: async (input) => {
            cards.push(input);
            await raisePairCard(o.broker!.broker, input);
          },
          expire: (cardId, why) => o.broker!.broker.expire(cardId, why),
        }
      : {
          raise: async (input) => {
            cards.push(input);
          },
          expire: async (cardId, why) => {
            expired.push({ cardId, why });
            return true;
          },
        },
    ...(o.failListen
      ? { listen: async () => Promise.reject(new Error('listen refused')) }
      : {}),
    ...(o.listenFails !== undefined ? { listen: listenAfter(o.listenFails) } : {}),
    ...(o.listenRetryMs !== undefined ? { listenRetryMs: o.listenRetryMs } : {}),
  };
  const host = await AppHost.boot(opts, log);
  return {
    host,
    opts,
    requests: createAppRequests(() => host, () => clock.now),
    log,
    faults,
    cards,
    expired,
    notices,
    pin: appCertPin(Buffer.from(record.certKey, 'base64')),
    signer,
    clock,
    cleanup: () => undefined,
  };
}

/** The app side of a pairing: connects, runs the handshake in `pair` mode and reads the encrypted `waiting`. */
async function connectToPair(r: Rig, key: AppKey): Promise<{ wire: Wire; client: AppClient }> {
  await until(() => r.host.socket !== null);
  const wire = new Wire(r.opts.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'pair', publicKey: key.pk, sign: key.sign });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  const step2 = parseFromGnomon((await wire.next(3_000))!);
  const step3 = client.respond((step2 as Extract<AppFromGnomon, { kind: 'result' }>).result);
  wire.write(encodeRequest(2, 'pair', { ...step3 } as Record<string, unknown>));
  const step4 = await wire.next(3_000);
  const waiting = parseFromGnomon(client.channel!.open(step4!));
  expect((waiting as Extract<AppFromGnomon, { kind: 'result' }>).result).toMatchObject({ state: 'waiting' });
  return { wire, client };
}

/** Reconnects an app with `auth` and reads the encrypted step 4. */
async function authenticate(r: Rig, appId: string, key: AppKey, pin: string): Promise<{ wire: Wire; client: AppClient; result: unknown }> {
  const wire = new Wire(r.opts.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: pin });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  const step2 = parseFromGnomon((await wire.next(3_000))!);
  const step3 = client.respond((step2 as Extract<AppFromGnomon, { kind: 'result' }>).result);
  wire.write(encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>));
  const step4 = await wire.next(3_000);
  const result = parseFromGnomon(client.channel!.open(step4!));
  return { wire, client, result: (result as Extract<AppFromGnomon, { kind: 'result' }>).result };
}

/** The next encrypted line from a connection, parsed (a notification or a result). */
async function nextFrame(w: { wire: Wire; client: AppClient }): Promise<AppFromGnomon> {
  const line = await w.wire.next(3_000);
  return parseFromGnomon(w.client.channel!.open(line!));
}

async function pairTo(r: Rig, key: AppKey): Promise<{ wire: Wire; client: AppClient; card: PairCardRaise }> {
  const opened = await r.requests.pair(WINDOW, { op: 'open' });
  expect(opened).toEqual({});
  const { wire, client } = await connectToPair(r, key);
  await until(() => r.cards.length > 0);
  const card = r.cards[r.cards.length - 1]!;
  return { wire, client, card };
}

/** The person accepts: the root signs exactly the prepared row, and the broker's outcome arrives at the host. */
async function accept(card: PairCardRaise): Promise<void> {
  await card.onAccept(rootSig(card.grant), HUMAN);
}

describe('#app-pairing: a pairing and its settings, end to end with the real socket and the gnomon-app client', () => {
  const homes: Array<() => void> = [];
  const hosts: Rig[] = [];
  afterEach(async () => {
    for (const r of hosts.splice(0)) await r.host.stop('stopping').catch(() => undefined);
    for (const c of homes.splice(0)) c();
  });
  function home(prefix: string): string {
    const h = tempHome(prefix);
    homes.push(h.cleanup);
    return h.home;
  }
  async function track(r: Rig): Promise<Rig> {
    hosts.push(r);
    return r;
  }

  it('pair, then reconnect with auth, then replace: the old app is told revoked and its grant ends', async () => {
    const r = await track(await rig({ home: home('app-pair-e2e-') }));
    const key1 = makeAppKey();
    const p1 = await pairTo(r, key1);
    // the card shows the code both sides worked out, and the grant row it will sign
    expect(p1.card.detail.code).toBe(p1.client.pairingCode);
    expect(p1.card.detail.teamId).toBe(PEER.teamId);
    expect(p1.card.grant).toMatchObject({ publicKey: key1.pk, binding: { kind: 'code-signature', teamId: TEAM, identifier: IDENT } });
    await accept(p1.card);
    const paired1 = await nextFrame(p1);
    expect(paired1).toMatchObject({ kind: 'notification', method: 'paired' });
    const appId1 = (paired1 as { params: { appId: string } }).params.appId;
    expect(appId1).toBe(p1.card.grant.appId);
    expect(r.host.grants.live(T0, undefined).map((g) => g.appId)).toEqual([appId1]);
    expect(r.log.map((x) => x.kind)).toEqual(['grant.app']);
    // the six-digit code is on the card only: no row the host writes carries it
    expect(JSON.stringify(r.log)).not.toContain(p1.client.pairingCode!);

    // reconnect: the stored id and pin authenticate, and the first view-ready result comes back
    const a1 = await authenticate(r, appId1, key1, r.pin);
    expect(a1.result).toMatchObject({ appId: appId1 });

    // replace: pairing the same app again ends the old grant, and the old connection is told revoked
    const key2 = makeAppKey();
    const p2 = await pairTo(r, key2);
    await accept(p2.card);
    const paired2 = await nextFrame(p2);
    const appId2 = (paired2 as { params: { appId: string } }).params.appId;
    expect(appId2).not.toBe(appId1);
    expect(await nextFrame(a1)).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'revoked' } });
    await until(() => r.log.some((x) => x.kind === 'app.revoked' && (x.payload as { appId: string }).appId === appId1));
    expect(r.log.find((x) => x.kind === 'app.revoked')!.payload).toMatchObject({ appId: appId1, reason: 'replaced', by: null });
    expect(r.host.grants.live(T0, undefined).map((g) => g.appId)).toEqual([appId2]);
    a1.wire.end();
    p1.wire.end();
    p2.wire.end();
  });

  it('revoke while live: the connection is told revoked at once, and the row is written', async () => {
    const r = await track(await rig({ home: home('app-revoke-live-') }));
    const key = makeAppKey();
    const p = await pairTo(r, key);
    await accept(p.card);
    const appId = ((await nextFrame(p)) as { params: { appId: string } }).params.appId;
    const a = await authenticate(r, appId, key, r.pin);
    expect(a.result).toMatchObject({ appId });
    const out = await r.host.requestRevoke(HUMAN, appId);
    expect(out).toEqual({ ok: true, pending: false });
    expect(await nextFrame(a)).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'revoked' } });
    expect(r.log.at(-1)).toMatchObject({ kind: 'app.revoked', payload: { appId, reason: 'human', by: HUMAN } });
    a.wire.end();
    p.wire.end();
  });

  it('a narrowing setting while live: connect off pauses the connection (no password, the app is told paused)', async () => {
    const r = await track(await rig({ home: home('app-narrow-live-') }));
    const key = makeAppKey();
    const p = await pairTo(r, key);
    await accept(p.card);
    const appId = ((await nextFrame(p)) as { params: { appId: string } }).params.appId;
    const a = await authenticate(r, appId, key, r.pin);
    expect(a.result).toMatchObject({ appId });
    // from an app's window: a narrowing is still allowed
    const plan = await r.host.changeSettings({ scope: { kind: 'all' }, base: 0, set: { connect: 'off' } }, { by: HUMAN, widenAllowed: false });
    expect(plan).toMatchObject({ ok: true, changed: true });
    expect(await nextFrame(a)).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'paused' } });
    // and widening it back needs Gnomon's own window
    const refused = await r.host.changeSettings({ scope: { kind: 'all' }, base: 1, set: { connect: 'on' } }, { by: HUMAN, widenAllowed: false });
    expect(refused).toMatchObject({ ok: false, refusal: { code: 'FORBIDDEN', reason: 'app-window' } });
    expect(r.log.filter((x) => x.kind === 'app.settings')).toHaveLength(1);
    a.wire.end();
    p.wire.end();
  });

  it('restart of the host: the grant and its id survive, and the app reconnects with the same pin', async () => {
    const h = home('app-restart-');
    const r1 = await track(await rig({ home: h }));
    const key = makeAppKey();
    const p = await pairTo(r1, key);
    await accept(p.card);
    const appId = ((await nextFrame(p)) as { params: { appId: string } }).params.appId;
    const a = await authenticate(r1, appId, key, r1.pin);
    expect(a.result).toMatchObject({ appId });
    await r1.host.stop('restarting');
    // the connection was told why
    expect(await nextFrame(a)).toMatchObject({ kind: 'notification', method: 'bye', params: { why: 'restarting' } });
    hosts.splice(hosts.indexOf(r1), 1);
    const r2 = await track(await rig({ home: h, log: r1.log }, r1));
    expect(r2.host.grants.live(T0, undefined).map((g) => g.appId)).toEqual([appId]);
    const again = await authenticate(r2, appId, key, r2.pin);
    expect(again.result).toMatchObject({ appId });
    again.wire.end();
    a.wire.end();
    p.wire.end();
  });

  it('decline ends the card and the window with declined, and nothing is granted', async () => {
    const r = await track(await rig({ home: home('app-decline-') }));
    const p = await pairTo(r, makeAppKey());
    await r.requests.pair(WINDOW, { op: 'close' });
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'declined' } });
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'declined' });
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    expect(r.expired.map((e) => e.cardId)).toEqual([p.card.cardId]);
    p.wire.end();
  });

  it('a root signature that does not verify ends the pairing as failed, with no grant', async () => {
    const r = await track(await rig({ home: home('app-badsig-') }));
    const p = await pairTo(r, makeAppKey());
    // a refused commit throws, so the broker records approval.effect.failed (Aegis wiring finding 4)
    await expect(p.card.onAccept({ signer: ROOT, sig: Buffer.from('not the row').toString('base64') }, HUMAN)).rejects.toThrow('was not committed');
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'failed' } });
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    expect(r.log).toEqual([]);
    p.wire.end();
  });

  it('an append that fails after the window connected: failed, no grant, and the app is told failed', async () => {
    const r = await track(await rig({ home: home('app-append-fail-'), failGrantAppend: true }));
    const p = await pairTo(r, makeAppKey());
    // a failed append throws (approval.effect.failed) and expires the card, so the card never reads accepted
    await expect(accept(p.card)).rejects.toThrow('did not land');
    expect(r.expired.map((e) => e.cardId)).toContain(p.card.cardId);
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'failed' } });
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    expect(r.log).toEqual([]);
    p.wire.end();
  });

  it('a grant row that landed though its append reported failure is ended at the next start, before the socket opens', async () => {
    const h = home('app-landed-fail-');
    const r1 = await track(await rig({ home: h, failGrantAppend: true, grantLandsThenFails: true, refuseRevokeRows: true }));
    const p = await pairTo(r1, makeAppKey());
    await expect(accept(p.card)).rejects.toThrow('did not land');
    const appId = (r1.log[0]!.payload as { appId: string }).appId;
    expect(r1.log.map((x) => x.kind)).toEqual(['grant.app']); // the row did land
    expect(r1.host.grants.live(T0, undefined)).toEqual([]); // and this process does not serve it
    expect(r1.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
    expect(JSON.parse(fs.readFileSync(path.join(h, 'app-pending-revokes.json'), 'utf8')).revokes).toEqual([{ appId, reason: 'not-delivered', by: null }]);
    p.wire.end();
    await r1.host.stop('stopping');
    hosts.splice(hosts.indexOf(r1), 1);
    const r2 = await track(await rig({ home: h, log: r1.log }, r1));
    expect(r2.host.grants.live(T0, undefined)).toEqual([]);
    expect(r2.host.socket).toBeNull();
    expect(r2.log.at(-1)).toMatchObject({ kind: 'app.revoked', payload: { appId, reason: 'not-delivered', by: null } });
  });

  it('the app leaves while its grant row is being written: the grant ends not-delivered, by nobody, and the window says failed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const r = await track(await rig({ home: home('app-left-mid-'), grantGate: gate }));
    const p = await pairTo(r, makeAppKey());
    const landed = accept(p.card);
    p.wire.end();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // between the commit and the grant row: no window and no grant, and the socket stays wanted while the accept runs
    expect(r.host.pairing.status()).toBeNull();
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    expect(r.host.wanted(T0)).toBe(true);
    release();
    await landed;
    expect(r.log.map((x) => x.kind)).toEqual(['grant.app', 'app.revoked']);
    expect(r.log.at(-1)).toMatchObject({ kind: 'app.revoked', payload: { reason: 'not-delivered', by: null } });
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
  });

  it('the grant row lands but is not live after its commit: the app is not told paired, the grant ends not-delivered (kept until the next start when the book does not hold it), and the window says failed (Aegis wiring rule)', async () => {
    const h = home('app-not-live-');
    const r1 = await track(await rig({ home: h, grantNotFolded: true }));
    const p = await pairTo(r1, makeAppKey());
    await accept(p.card);
    const appId = (r1.log[0]!.payload as { appId: string }).appId;
    expect(r1.log.map((x) => x.kind)).toEqual(['grant.app']);
    expect(r1.host.grants.live(T0, undefined)).toEqual([]);
    expect(r1.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
    // the book does not hold the grant, so the revoke is kept for the next start, and nothing serves it now
    expect(JSON.parse(fs.readFileSync(path.join(h, 'app-pending-revokes.json'), 'utf8')).revokes).toEqual([{ appId, reason: 'not-delivered', by: null }]);
    // what the app hears next is never `paired`
    const next = await p.wire.next(3_000);
    if (next !== null) expect(next.startsWith('{') ? next : p.client.channel!.open(next)).not.toMatch(/"paired"/);
    p.wire.end();
    await r1.host.stop('stopping');
    hosts.splice(hosts.indexOf(r1), 1);
    const r2 = await track(await rig({ home: h, log: r1.log }, r1));
    expect(r2.host.grants.live(T0, undefined)).toEqual([]);
    expect(r2.log.at(-1)).toMatchObject({ kind: 'app.revoked', payload: { appId, reason: 'not-delivered', by: null } });
  });

  it('a window whose socket cannot listen ends as failed, and the person is told', async () => {
    const r = await track(await rig({ home: home('app-listen-fail-'), failListen: true }));
    expect(await r.requests.pair(WINDOW, { op: 'open' })).toEqual({});
    await until(() => r.notices.includes('listen-failed'));
    expect(r.host.socket).toBeNull();
    expect(r.host.pairing.status()).toBeNull();
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'failed' });
  });

  it('pairing after a long failure: a link whose listen failed and whose retry is far away is brought up by the next pairing (Kernel 1)', async () => {
    const h = home('app-pair-after-fail-');
    const r1 = await track(await rig({ home: h }));
    const key = makeAppKey();
    const p = await pairTo(r1, key);
    await accept(p.card);
    p.wire.end();
    await r1.host.stop('restarting');
    hosts.splice(hosts.indexOf(r1), 1);
    // the next start: the grant is live, its listen fails once, and the retry is an hour away (the cause clears at once)
    const r2 = await track(await rig({ home: h, log: r1.log, listenFails: 1, listenRetryMs: 60 * 60 * 1000 }, r1));
    expect(r2.host.status().available).toEqual({ available: false, why: 'not-listening' });
    // a pairing tries the socket at once, so it is not refused app-unavailable
    expect(await r2.requests.pair(WINDOW, { op: 'open' })).toEqual({});
    expect(r2.host.socket).not.toBeNull();
    expect(r2.host.status().available).toEqual({ available: true });
  });

  it('a page that may not open a pairing is refused before anything is tried: the failed listen stays as it is (Aegis R16 P2)', async () => {
    const h = home('app-pair-gate-first-');
    const r1 = await track(await rig({ home: h }));
    const p = await pairTo(r1, makeAppKey());
    await accept(p.card);
    p.wire.end();
    await r1.host.stop('restarting');
    hosts.splice(hosts.indexOf(r1), 1);
    const r2 = await track(await rig({ home: h, log: r1.log, listenFails: 1, listenRetryMs: 60 * 60 * 1000 }, r1));
    const refused = await r2.requests.pair({ ...WINDOW, appBound: false }, { op: 'open' }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ refusal: { data: { reason: 'app-window' } } });
    await expect(r2.requests.pair(WINDOW, { op: 'open', names: 'all' })).rejects.toMatchObject({ refusal: { data: { reason: 'bad-params' } } });
    expect(r2.host.socket).toBeNull(); // a try would have worked: the cause has cleared
  });

  it('the window runs out with its card open: the card is told expired, and the broker card is ended', async () => {
    const r = await track(await rig({ home: home('app-timeout-') }));
    const p = await pairTo(r, makeAppKey());
    // the default pairing window is two minutes: the clock passes it, and the next sync ends the window
    r.clock.now = T0 + 3 * 60_000;
    await r.host.refresh();
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'expired' } });
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'expired' });
    expect(r.expired.map((e) => e.cardId)).toEqual([p.card.cardId]);
    expect(r.host.grants.live(r.clock.now, undefined)).toEqual([]);
    p.wire.end();
  });

  it('a stopped host ends an open card as failed before its socket closes', async () => {
    const r = await track(await rig({ home: home('app-stop-card-') }));
    const p = await pairTo(r, makeAppKey());
    const stopped = r.host.stop('stopping');
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'failed' } });
    await stopped;
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
  });

  it('an app that leaves while its card is open: the card is ended and the window keeps its time', async () => {
    const r = await track(await rig({ home: home('app-gone-') }));
    const p = await pairTo(r, makeAppKey());
    p.wire.end();
    await until(() => r.expired.length > 0);
    expect(r.expired[0]).toMatchObject({ cardId: p.card.cardId, why: 'app pairing cancelled' });
    expect(r.host.pairing.lastPairing()).toMatchObject({ why: 'cancelled' });
    expect(r.host.pairing.status()).not.toBeNull();
  });

  it('a window that opened from an app window is refused, and no window opens', async () => {
    const r = await track(await rig({ home: home('app-own-window-') }));
    await expect(r.requests.pair(APP_WINDOW, { op: 'open' })).rejects.toMatchObject({ refusal: { code: 'FORBIDDEN', data: { reason: 'app-window' } } });
    expect(r.host.pairing.status()).toBeNull();
    expect(r.host.socket).toBeNull();
  });

  it('settings: a stale base is refused, an unknown scope is bad-params, and a clear with null falls back', async () => {
    const r = await track(await rig({ home: home('app-settings-req-') }));
    await expect(r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 3, set: { pace: 400 } })).rejects.toMatchObject({ refusal: { code: 'BAD_REQUEST', data: { reason: 'stale-base' } } });
    await expect(r.requests.settings(WINDOW, { scope: { kind: 'nope' }, base: 0, set: { pace: 400 } })).rejects.toMatchObject({ refusal: { code: 'BAD_REQUEST', data: { reason: 'bad-params' } } });
    await r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 0, set: { pace: 400 } });
    expect(r.host.settings.effective({}).pace).toBe(400);
    await r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 1, set: { pace: null } });
    expect(r.host.settings.effective({}).pace).toBe(250);
    expect(r.log.map((x) => x.kind)).toEqual(['app.settings', 'app.settings']);
  });

  it('settings: when a later row cannot be written, the answer says part of the change may be saved, and the books say what landed', async () => {
    const r = await track(await rig({ home: home('app-settings-partial-') }));
    const key = makeAppKey();
    const p = await pairTo(r, key);
    await accept(p.card);
    await nextFrame(p);
    // the app's own value (64) is wider than the shared one this change sets (32): the change writes the global row, then clears the app's
    await r.requests.settings(WINDOW, { scope: { kind: 'app', teamId: TEAM, identifier: IDENT }, base: 0, set: { sessionsMax: 64 } });
    expect(r.host.settings.effective({ identity: { teamId: TEAM, identifier: IDENT } }).sessionsMax).toBe(64);
    r.faults.failSettingsAfter = 1;
    const err = await refusedOf(r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 0, set: { sessionsMax: 32 } }));
    expect(err).toMatchObject({ code: 'ENGINE', reason: 'settings-write-failed', saved: 1, partial: true });
    expect(r.host.settings.effective({}).sessionsMax).toBe(32);
    expect(r.host.settings.effective({ identity: { teamId: TEAM, identifier: IDENT } }).sessionsMax).toBe(64);
    p.wire.end();
  });

  it('settings: two requests at the same time are serialised, so the second one is judged on the first', async () => {
    const r = await track(await rig({ home: home('app-settings-serial-') }));
    const a = r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 0, set: { pace: 400 } });
    const b = r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 0, set: { pace: 500 } });
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('fulfilled');
    expect(rb).toMatchObject({ status: 'rejected', reason: { refusal: { code: 'BAD_REQUEST', data: { reason: 'stale-base' } } } });
    expect(r.host.settings.rev({ kind: 'all' })).toBe(1);
  });

  it('settings: a widening from a window an app opened is refused; a narrowing is not', async () => {
    const r = await track(await rig({ home: home('app-settings-widen-') }));
    await r.requests.settings(WINDOW, { scope: { kind: 'all' }, base: 0, set: { connect: 'off' } });
    await expect(r.requests.settings(APP_WINDOW, { scope: { kind: 'all' }, base: 1, set: { connect: 'on' } })).rejects.toMatchObject({ refusal: { code: 'FORBIDDEN', data: { reason: 'app-window' } } });
    await r.requests.settings(APP_WINDOW, { scope: { kind: 'all' }, base: 1, set: { pace: 1000 } });
    expect(r.host.settings.effective({}).pace).toBe(1000);
  });
});

/**
 * The real approval broker, with the helper fake at helper 1.13.0 (the app-pair row table) and a fake approvals key. A
 * card's prompt is the fake's touch: touches(n) allows n touches (0 = the person cancels), and hook runs while a prompt
 * is on screen. mono is the broker's presence clock (its cooldown).
 */
interface BrokerRig {
  helper: FakeHelper;
  broker: ApprovalBroker;
  root: HardwareRootAuthority;
  rows: Array<{ kind: string; payload: Record<string, unknown> }>;
  mono: { now: number };
  touches(n: number): void;
  hook: { fn: (() => void) | null };
}

function brokerRig(): BrokerRig {
  const hook: { fn: (() => void) | null } = { fn: null };
  const helper = new FakeHelper('test0001', { version: '1.13.0', touchesAllowed: 0, duringPrompt: () => hook.fn?.() });
  const approvals = new HelperApprovalsKey({ gen: 'test0001', approvalsPublicKeyPem: helper.publicPem('approvals') }, HUMAN, helper);
  const root = new HardwareRootAuthority({ gen: 'test0001', rootPublicKeyPem: helper.publicPem('root') }, { helper, once: () => { throw new Error('never the once seam'); } });
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const mono = { now: 0 };
  const broker = new ApprovalBroker({ kernel: SoftwareEd25519Signer.generate('kernel'), kernelPrincipal: KERNEL, log: async (kind, payload) => void rows.push({ kind, payload }), approvals, root, mono: () => mono.now });
  return {
    helper,
    broker,
    root,
    rows,
    mono,
    touches: (n) => {
      (helper as unknown as { opts: { touchesAllowed?: number } }).opts.touchesAllowed = n;
    },
    hook,
  };
}

const PERSON = { connId: 'conn:01HZZZZZZZZZZZZZZZZZZZZZZA', principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' };

async function brokerPair(r: Rig, b: BrokerRig, key: AppKey): Promise<{ wire: Wire; client: AppClient; cardId: string }> {
  expect(await r.requests.pair(WINDOW, { op: 'open' })).toEqual({});
  const { wire, client } = await connectToPair(r, key);
  await until(() => b.broker.cards().some((c) => c.kind === 'app-pair' && c.state === 'pending'));
  const cardId = b.broker.cards().find((c) => c.kind === 'app-pair')!.cardId;
  return { wire, client, cardId };
}

/** A decision the broker refused: its refusal's data, or the message. */
async function refusedOf(p: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await p;
  } catch (e) {
    const err = e as { refusal?: { code?: string; data?: Record<string, unknown> }; message?: string };
    return { code: err.refusal?.code, ...(err.refusal?.data ?? {}), message: err.message };
  }
  throw new Error('the decision was not refused');
}

describe('#app-pairing with the real approval broker: the password, its cancel, cooldown and window', () => {
  const homes: Array<() => void> = [];
  const hosts: Rig[] = [];
  afterEach(async () => {
    for (const r of hosts.splice(0)) await r.host.stop('stopping').catch(() => undefined);
    for (const c of homes.splice(0)) c();
  });
  async function make(prefix: string, b: BrokerRig): Promise<Rig> {
    const h = tempHome(prefix);
    homes.push(h.cleanup);
    const r = await rig({ home: h.home, broker: b, log: undefined });
    hosts.push(r);
    return r;
  }

  it('Allow with the password: one grant; the code is on the card and in the broker request row, and in no row the host writes', async () => {
    const b = brokerRig();
    const r = await make('app-broker-allow-', b);
    b.touches(1);
    const key = makeAppKey();
    const p = await brokerPair(r, b, key);
    const out = await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' });
    expect(out.state).toBe('decided');
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'paired' });
    expect(r.log.filter((x) => x.kind === 'grant.app')).toHaveLength(1);
    expect(r.host.grants.live(T0, undefined)).toHaveLength(1);
    const code = p.client.pairingCode!;
    expect(JSON.stringify(b.rows.filter((x) => x.kind === 'approval.request'))).toContain(code);
    expect(JSON.stringify(r.log)).not.toContain(code);
    p.wire.end();
  });

  it('cancelled password: the card stays pending and the window stays open; Allow then works on the same card and code', async () => {
    const b = brokerRig();
    const r = await make('app-broker-cancel-', b);
    const p = await brokerPair(r, b, makeAppKey());
    const code = p.client.pairingCode!;
    expect(await refusedOf(b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }))).toMatchObject({ code: 'FORBIDDEN' });
    expect(b.broker.card(p.cardId)!.state).toBe('pending');
    expect(r.host.pairing.status()).not.toBeNull();
    expect(r.host.pairing.lastPairing()).toBeNull();
    expect(r.log).toEqual([]);
    b.mono.now += 3_000;
    b.touches(1);
    expect((await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' })).state).toBe('decided');
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'paired' });
    expect(r.cards.find((c) => c.cardId === p.cardId)!.detail.code).toBe(code);
    expect(r.log.filter((x) => x.kind === 'grant.app')).toHaveLength(1);
    p.wire.end();
  });

  it('a prompt-cooldown refusal after a cancel, then success once the cooldown is over', async () => {
    const b = brokerRig();
    const r = await make('app-broker-cooldown-', b);
    const p = await brokerPair(r, b, makeAppKey());
    expect(await refusedOf(b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }))).toMatchObject({ code: 'FORBIDDEN' });
    expect(await refusedOf(b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }))).toMatchObject({ why: 'prompt-cooldown' });
    expect(r.log).toEqual([]);
    b.mono.now += 3_000;
    b.touches(1);
    expect((await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' })).state).toBe('decided');
    expect(r.log.filter((x) => x.kind === 'grant.app')).toHaveLength(1);
    p.wire.end();
  });

  it('the window ends while the prompt is open: no grant, even when the password is then entered', async () => {
    const b = brokerRig();
    const r = await make('app-broker-window-', b);
    const p = await brokerPair(r, b, makeAppKey());
    b.hook.fn = () => {
      b.hook.fn = null;
      r.clock.now = T0 + 3 * 60_000;
      void r.host.refresh();
    };
    b.touches(1);
    await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }).catch(() => undefined);
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'expired' } });
    expect(r.log.filter((x) => x.kind === 'grant.app')).toEqual([]);
    expect(r.host.grants.live(r.clock.now, undefined)).toEqual([]);
    p.wire.end();
  });

  it('Not now while the prompt is open: no grant, even when the password is then entered', async () => {
    const b = brokerRig();
    const r = await make('app-broker-decline-', b);
    const p = await brokerPair(r, b, makeAppKey());
    b.hook.fn = () => {
      b.hook.fn = null;
      r.host.closePairing();
    };
    b.touches(1);
    await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }).catch(() => undefined);
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'pair.ended', params: { why: 'declined' } });
    expect(r.log.filter((x) => x.kind === 'grant.app')).toEqual([]);
    expect(r.host.grants.live(T0, undefined)).toEqual([]);
    p.wire.end();
  });

  it('two quick Allow presses give one grant', async () => {
    const b = brokerRig();
    const r = await make('app-broker-double-', b);
    const p = await brokerPair(r, b, makeAppKey());
    b.touches(1);
    const results = await Promise.allSettled([b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }), b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' })]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.log.filter((x) => x.kind === 'grant.app')).toHaveLength(1);
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'paired' });
    p.wire.end();
  });

  it('a root decision already in progress refuses Allow at once; the card stays pending and Allow works when it ends', async () => {
    const b = brokerRig();
    const r = await make('app-broker-busy-', b);
    const p = await brokerPair(r, b, makeAppKey());
    const release = beginRootDecision(r.opts.home);
    b.touches(1);
    expect(await refusedOf(b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' }))).toMatchObject({ code: 'ENGINE' });
    expect(b.broker.card(p.cardId)!.state).toBe('pending');
    expect(r.host.pairing.status()).not.toBeNull();
    release();
    expect((await b.broker.approve(PERSON, { cardId: p.cardId, decision: 'accept' })).state).toBe('decided');
    expect(await nextFrame(p)).toMatchObject({ kind: 'notification', method: 'paired' });
    p.wire.end();
  });
});

