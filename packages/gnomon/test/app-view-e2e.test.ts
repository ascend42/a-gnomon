/**
 * #app-view end to end (step 3, Aegis 2d): a host built the way the daemon builds it, a real app socket, the fake check
 * child, and the app's own client (AppClient from the gnomon-app package's channel) doing the handshake. It asks for its
 * first view, then sees: a change arrive, a hidden repo stay out, names switched off, a new repo arrive by itself, and a new
 * repo arrive with its setting off. The live rows are synthetic (the supervisor's viewRows is not in this path); the
 * socket, the host, the settings book and the view are the real ones.
 */
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { mkdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_SERVER_SHAPES, appCertPin, canonicalJson, mintId, validateAppView } from '@a-company/gnomon-contracts';
import { AppHost, type AppHostOptions } from '../src/kernel/apps/link.js';
import { AppCertificate, type AppCertificateGrant } from '../src/kernel/apps/certificate.js';
// the app's own client: the @a-company/gnomon-app package (its channel and protocol are this kernel file, bundled)
import { AppClient, encodeRequest, parseFromGnomon, type AppFromGnomon } from '../../gnomon-app/src/index.ts';
import { appServerIdentity } from '../src/kernel/apps/server-identity.js';
import { AppViewSources } from '../src/kernel/apps/view-source.js';
import { AppAliases } from '../src/kernel/apps/alias.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import type { LiveViewRow } from '../src/kernel/supervisor/local-session.js';
import { liveViewStateOf } from '../src/kernel/supervisor/local-session.js';
import { HUMAN, IDENT, KERNEL, KEY_K, LOG, T0, TEAM, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';
import { FakeCheck, PEER, Wire, makeAppKey, type AppKey } from './app-socket-fixtures.js';
import { tempHome } from './daemon-helpers.js';
import type { KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';

const HOUR = 60 * 60 * 1000;
const ALIAS_KEY = Buffer.alloc(32, 9);

const H = (n: number): string => `hsid:v1:${String(n).padStart(26, '0')}`;
const RK = (c: string): string => `sha256:${c.repeat(64)}`;
const RA = RK('a');
const RB = RK('b');
const RC = RK('c');
const RD = RK('d');

/** A certificate the way the helper signs it (the same construction as app-host-handshake.test.ts). */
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

/** A live session row as the supervisor's viewRows gives it (the state and the repo are what the test moves). */
function liveRow(n: number, repoKey: string, state: 'running' | 'exited' = 'running'): LiveViewRow {
  const cwd = `/nonexistent-gnomon-test/app-view/repo-${n}`;
  const facts = { state, turnInFlight: false, pendingCards: 0 } as const;
  return {
    hsid: H(n),
    backend: 'claude',
    owner: HUMAN,
    loop: false,
    cwd,
    gitRoot: cwd,
    repoKey,
    folder: `folder-${n}`,
    state: state === 'exited' ? 'exited' : 'running',
    turnInFlight: false,
    pendingCards: 0,
    viewState: liveViewStateOf(facts),
    // an ended row is stamped on the real clock the connection reads (the pace test's clock), a second back: a stamp after it
    // would read as a clock set back and be dropped (view.ts)
    viewStateAt: state === 'exited' ? Date.now() - 1000 : T0,
  };
}

/** A settings row for one scope, folded in log order (seq). */
function settingsRow(seq: number, scope: Record<string, unknown>, values: Record<string, unknown>) {
  return row(seq, 'app.settings', { scope, rev: seq, values, by: KERNEL }, { keyId: KEY_K });
}

describe('#app-view end to end: an app sees its list, its changes, and the settings it is given', () => {
  let cleanup: (() => void) | undefined;
  let host: AppHost | null = null;
  afterEach(async () => {
    if (host) await host.stop('stopping');
    host = null;
    cleanup?.();
    cleanup = undefined;
  });

  it('first view, a change, a hidden repo out, names off, a new repo by itself, and a new repo with its setting off', async () => {
    const h = tempHome('app-view-e2e-');
    cleanup = h.cleanup;
    mkdirSync(h.home, { recursive: true, mode: 0o700 });
    const signer = SoftwareEd25519Signer.generate('kernel');
    const record = certificateFor(signer, T0 + 24 * HOUR);
    const certificate = new AppCertificate({
      now: () => T0,
      schedule: () => ({ cancel: () => undefined }),
      fetch: (): AppCertificateGrant => ({ record, identity: appServerIdentity(signer, record) }),
    });
    const key: AppKey = makeAppKey();
    const appId = mintId('app');
    const grant = grantRow({ appId, cardId: `card:${appId.slice(4)}`, pk: key.pk, names: ['branch', 'project', 'title'], createdAt: new Date(T0).toISOString() });
    const rows = [row(1, 'grant.app', grantPayload(grant), { keyId: KEY_K, principal: KERNEL })];

    // the live rows the test moves: two repos to begin with
    const live: LiveViewRow[] = [liveRow(1, RA), liveRow(2, RB)];
    const names = new Map<string, string>([[H(1), 'first typed name']]);
    // the fixture's clock (the host's too): the rows are stamped from T0, so the view must not read a real clock behind it
    const views = new AppViewSources({
      now: () => T0,
      liveRows: () => live,
      names: { nameOf: (hsid) => names.get(hsid) ?? null, isHidden: () => false },
      settings: () => host!.settings,
      aliasKey: ALIAS_KEY,
    });

    const opts: AppHostOptions = {
      home: h.home,
      socketPath: path.join(h.home, 'app.sock'),
      logId: LOG,
      kernelPrincipal: KERNEL,
      isKernelKey: trust.isKernelKey,
      root,
      append: async () => undefined,
      now: () => Date.now(), // the real clock: the pace between views is measured on it
      logLastMs: () => undefined,
      ids: { card: () => mintId('card'), app: () => mintId('app') },
      ownTeamId: null,
      gnomonVersion: 'test',
      aliasKey: ALIAS_KEY,
      certificate,
      startCheck: async (socket) => ({ ok: true, check: new FakeCheck(socket, { ok: true, peer: PEER }, { ok: true, pid: PEER.pid, pidVersion: PEER.pidVersion }) }),
      show: async () => ({ ok: false, why: 'not-allowed' }),
      passwordOpen: () => false,
      view: views.source,
      onCard: () => undefined,
      available: () => ({ available: true }),
      notice: () => undefined,
    };
    host = await AppHost.boot(opts, rows as never);
    expect(host.socket).not.toBeNull();

    // the app's handshake, as in app-host-handshake.test.ts
    const wire = new Wire(opts.socketPath);
    await wire.connected();
    const client = new AppClient({ mode: 'auth', appId, sign: key.sign, expectedPin: appCertPin(Buffer.from(record.certKey, 'base64')) });
    wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
    const step2 = parseFromGnomon((await wire.next(3_000))!);
    expect(step2.kind).toBe('result');
    const step3 = client.respond((step2 as Extract<AppFromGnomon, { kind: 'result' }>).result);
    wire.write(encodeRequest(2, 'auth', { ...step3 } as Record<string, unknown>));
    const step4 = await wire.next(3_000);
    expect(step4).not.toBeNull();
    expect((parseFromGnomon(client.channel!.open(step4!)) as { kind: string }).kind).toBe('result');

    // the next message, or null when none arrives in time (a quiet socket is an answer too)
    const read = async (ms = 3_000): Promise<AppFromGnomon | null> => {
      const line = await wire.next(ms).catch(() => null);
      return line === null ? null : parseFromGnomon(client.channel!.open(line));
    };
    const viewOf = async (id: number): Promise<{ rev: number; sessions: Array<Record<string, any>> }> => {
      wire.write(client.channel!.seal(encodeRequest(id, 'view', {})));
      let msg = await read();
      // a change may be queued ahead of the answer; the answer is the one with this id
      while (msg !== null && msg.kind === 'notification') msg = await read();
      expect(msg).not.toBeNull();
      expect(msg!.kind).toBe('result');
      const result = (msg as Extract<AppFromGnomon, { kind: 'result' }>).result as { rev: number; sessions: Array<Record<string, any>> };
      return result;
    };
    const sessionFor = (sessions: Array<Record<string, any>>, n: number) => sessions.find((s) => s.alias === aliasOf(n));
    // the alias the app holds for a session: the same derivation the view uses (AppAliases, the grant's team and identifier)
    const aliasOf = (n: number): string => new AppAliases(ALIAS_KEY, TEAM, IDENT).sessionAlias(H(n));

    // 1. the first view: both sessions, the typed name, and nothing that identifies a session
    const first = await viewOf(3);
    expect(first.sessions.map((s) => s.alias).sort()).toEqual([aliasOf(1), aliasOf(2)].sort());
    expect(JSON.stringify(first)).not.toMatch(/hsid:v1|nonexistent-gnomon-test/); // no hsid and no path (the folder name is the project label, sent by design)
    expect(sessionFor(first.sessions, 1)!.title).toBe('first typed name');

    // 2. a change arrives: session 1 ends, and the app is told of it
    live[0] = liveRow(1, RA, 'exited');
    host.viewChanged();
    const change1 = await read();
    expect(change1).toMatchObject({ kind: 'notification', method: 'view.changed' });
    const set1 = (change1 as Extract<AppFromGnomon, { kind: 'notification' }>).params as { set: Array<{ alias: string; state: string }> };
    expect(set1.set.map((s) => [s.alias, s.state])).toEqual([[aliasOf(1), 'ended']]);

    // 3. a hidden repo stays out: repo B is hidden for this app, so the app is told the list changed (reset) and its
    //    next view has no session of repo B, and a new session of repo B is never sent
    host.fold(settingsRow(2, { kind: 'repo', repoKey: RB }, { repoShown: 'off' }));
    await host.refresh();
    expect(await read()).toMatchObject({ kind: 'notification', method: 'view.reset' });
    const afterHide = await viewOf(4);
    expect(afterHide.sessions.map((s) => s.alias)).toEqual([aliasOf(1)]);
    live.push(liveRow(5, RB));
    host.viewChanged();
    expect(await read(1_000)).toBeNull();

    // 4. names off: repo A sends no names, so its session carries no project label and no title
    host.fold(settingsRow(7, { kind: 'repo', repoKey: RA }, { names: [] }));
    await host.refresh();
    expect(await read()).toMatchObject({ kind: 'notification', method: 'view.reset' });
    const namesOff = await viewOf(8);
    const repoA = sessionFor(namesOff.sessions, 1)!;
    expect(repoA.title).toBeUndefined();
    expect(repoA.project.label).toBeUndefined();
    expect(repoA.branch).toBeUndefined();

    // 5. a new repo arrives by itself: repo C has no setting, so it is shown with the defaults
    live.push(liveRow(9, RC));
    host.viewChanged();
    const change2 = await read();
    expect(change2).toMatchObject({ kind: 'notification', method: 'view.changed' });
    const set2 = (change2 as Extract<AppFromGnomon, { kind: 'notification' }>).params as { set: Array<{ alias: string }> };
    expect(set2.set.map((s) => s.alias)).toEqual([aliasOf(9)]);

    // 6. a new repo arrives with its setting off: repo D is hidden before its session exists, so nothing is sent
    host.fold(settingsRow(10, { kind: 'repo', repoKey: RD }, { repoShown: 'off' }));
    await host.refresh();
    expect(await read(500)).toBeNull(); // no reset: repo D was never in the app's view
    live.push(liveRow(11, RD));
    host.viewChanged();
    expect(await read(1_000)).toBeNull();

    // the human's read of the same app: the held sessions say why they are held
    const answer = views.answer(host.grants.get(appId, Date.now())!);
    expect(validateAppView(answer)).toEqual([]);
    const held = answer.sessions.filter((s) => !s.sent).map((s) => [s.hsid, s.why]);
    expect(held).toEqual(expect.arrayContaining([[H(5), 'repo-hidden'], [H(11), 'repo-hidden']]));
    wire.end();
  });
});
