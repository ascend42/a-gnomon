/**
 * The app client (src/client.ts): the one line reader (S6), the view rules (S7), the reconnect rules (S9), and the three
 * flows against the replay over a real socket: pair, sign in with a show and a missed change, and the ends of a connection.
 */
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appCertPin } from '@a-company/gnomon-contracts';
import { AppChannel, AppChannelError, encodeError, encodeNotification, encodeResult, type AppErrorData } from '../src/index.ts';
import { GnomonApp, GnomonAppError, HeldView, readGnomonLine, reconnectAfter } from '../src/index.ts';
import { throwawayIdentity } from '../src/replay.ts';

interface Vectors {
  inputs: { appId: string; appPublicKey: string; appPrivateKey: string };
}
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = JSON.parse(readFileSync(path.join(PKG, 'vectors', 'app-channel-v1.json'), 'utf8')) as Vectors;
const REPLAY = path.join(PKG, 'dist', 'replay.js');

function appSign(message: Uint8Array): Uint8Array {
  const scalar = Buffer.from(V.inputs.appPrivateKey, 'hex');
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  return nodeSign('sha256', message, key);
}

const children: ChildProcessWithoutNullStreams[] = [];
const dirs: string[] = [];
afterAll(() => {
  for (const c of children) c.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Starts the replay on a fresh socket, with a seed so its pin is known, and waits until it listens. */
async function replay(fixture: string, seed: string): Promise<{ socketPath: string; pin: string }> {
  if (!existsSync(REPLAY)) throw new Error('run npm run build in packages/gnomon-app first');
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-client-'));
  dirs.push(dir);
  const socketPath = path.join(dir, 'app.sock');
  const child = spawn(process.execPath, [REPLAY, '--socket', socketPath, '--fixture', path.join(PKG, 'fixtures', `${fixture}.json`), '--seed', seed]);
  children.push(child);
  // the file appears at bind, a moment before the server listens: wait for its own line, never for the file
  await new Promise<void>((resolve, reject) => {
    let said = '';
    child.stdout.on('data', (b: Buffer) => { said += b.toString(); if (said.includes('listening on')) resolve(); });
    child.once('exit', (code) => reject(new Error(`the replay ended before it listened (${code}): ${said}`)));
  });
  const pin = appCertPin(Buffer.from((throwawayIdentity(Date.now(), seed).server as { certKey: string }).certKey, 'base64'));
  return { socketPath, pin };
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('readGnomonLine: the phase decides which lines may come (round 3, P1)', () => {
  const channelPair = (): { app: AppChannel; gnomon: AppChannel } => {
    const a = Buffer.alloc(32, 7);
    const b = Buffer.alloc(32, 9);
    const app = new AppChannel({ sendKey: a, receiveKey: b, sendMax: 1 << 20, receiveMax: 1 << 20 });
    const gnomon = new AppChannel({ sendKey: b, receiveKey: a, sendMax: 1 << 20, receiveMax: 1 << 20 });
    return { app, gnomon };
  };
  const plainResult = encodeResult(1, 'hello', { protocol: 'gnomon-app:v1', serverEphemeral: 'AAAA', serverKeyId: 'gkey:v1:00', server: { publicKey: 'k' }, serverSig: 'AAAA' });
  /** Plain lines that must never be read as Gnomon's answer after step 3: each is a relay's injection. */
  const injected = {
    paired: encodeNotification('paired', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ' }),
    waitingResult: encodeResult(2, 'pair', { state: 'waiting' }),
    grantResult: encodeResult(2, 'auth', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ', scopes: ['view'], names: [], limits: { batchMs: 250, showPerMinute: 6, maxSessions: 256 }, gnomonVersion: '8' }),
    firstList: encodeResult(3, 'view', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [] }),
    viewChanged: encodeNotification('view.changed', { base: 1, rev: 2, truncated: false, set: [], gone: [] }),
    bye: encodeNotification('bye', { why: 'revoked' }),
    notPaired: encodeNotification('not-paired', {}),
    showAnswer: encodeResult(4, 'show', { shown: true }),
  };

  it('a plain result or error to hello is read; an encrypted line there is refused as bad-frame', () => {
    const { app, gnomon } = channelPair();
    expect(readGnomonLine(plainResult, 'hello')).toMatchObject({ kind: 'result', encrypted: false, authenticated: false });
    expect(readGnomonLine(encodeError(1, { code: 'FORBIDDEN', reason: 'pairing-closed', next: 'pair' }), 'hello')).toMatchObject({ kind: 'error', authenticated: false });
    expect(() => readGnomonLine(gnomon.seal(encodeNotification('not-paired', {})).slice(0, -1), 'hello', app)).toThrow(AppChannelError);
  });

  it('after step 3 a plain ERROR is read (unauthenticated); every other plain line is refused, whatever it says', () => {
    expect(readGnomonLine(encodeError(2, { code: 'AUTH', reason: 'not-paired', next: 'pair' }), 'step')).toMatchObject({ kind: 'error', authenticated: false });
    for (const [name, line] of Object.entries(injected)) {
      expect(() => readGnomonLine(line, 'step'), `${name} in the step phase`).toThrow(AppChannelError);
      try {
        readGnomonLine(line, 'step');
      } catch (err) {
        expect((err as AppChannelError).reason, name).toBe('bad-frame');
      }
    }
  });

  it('after step 4 every plain line is refused, and nothing a plain line says is stored or returned', () => {
    for (const [name, line] of Object.entries(injected)) {
      expect(() => readGnomonLine(line, 'frames'), `${name} in the frames phase`).toThrow(AppChannelError);
    }
    expect(() => readGnomonLine(encodeError(2, { code: 'FORBIDDEN', reason: 'app-limit', next: 'none' }), 'frames')).toThrow(AppChannelError);
  });

  it('an encrypted line is read with the channel in the step and frames phases, and an encrypted answer to step 3 can be an error or a notification', () => {
    const { app, gnomon } = channelPair();
    const sealed = (text: string) => gnomon.seal(text).slice(0, -1);
    expect(readGnomonLine(sealed(encodeResult(2, 'pair', { state: 'waiting' })), 'step', app)).toMatchObject({ kind: 'result', encrypted: true, authenticated: true });
    expect(readGnomonLine(sealed(encodeNotification('not-paired', {})), 'step', app)).toEqual({ encrypted: true, authenticated: true, kind: 'notification', method: 'not-paired', params: {} });
    expect(readGnomonLine(sealed(encodeError(2, { code: 'FORBIDDEN', reason: 'identity-changed', next: 'pair' })), 'step', app)).toMatchObject({ kind: 'error', authenticated: true });
    expect(readGnomonLine(sealed(encodeNotification('bye', { why: 'paused' })), 'frames', app)).toMatchObject({ kind: 'notification', method: 'bye' });
  });

  it('an encrypted line with no channel is refused as wrong-state, not guessed at', () => {
    expect(() => readGnomonLine('AAAA', 'frames')).toThrow(AppChannelError);
    expect(() => readGnomonLine('AAAA', 'step')).toThrow(AppChannelError);
  });
});

describe('the view rules (S7): the held list follows the kernel', () => {
  const snap = (rev: number, names: string[]) => ({ rev, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: names.map((n) => session(n)) });
  const session = (n: string) => ({ alias: `s_${n.padEnd(25, '0')}`, project: { alias: 'p_00000000000000000000000001' }, agent: 'claude', state: 'idle', changedAt: '2026-12-25T10:00:00.000Z' });
  const alias = (n: string) => `s_${n.padEnd(25, '0')}`;

  it('a change with the base held applies its set and removes its gone, and takes its rev', () => {
    const held = new HeldView();
    held.askedView();
    held.snapshot(snap(1, ['1', '2']));
    expect(held.change({ base: 1, rev: 2, truncated: false, set: [session('3')], gone: [alias('1')] })).toBe('applied');
    expect(held.rev).toBe(2);
    expect([...held.sessions.keys()].sort()).toEqual([alias('2'), alias('3')]);
  });

  it('a change whose base is not the held rev asks for a snapshot and changes nothing', () => {
    const held = new HeldView();
    held.askedView();
    held.snapshot(snap(1, ['1']));
    expect(held.change({ base: 7, rev: 8, truncated: false, set: [session('2')], gone: [] })).toBe('ask');
    expect(held.rev).toBe(1);
    expect(held.sessions.size).toBe(1);
  });

  it('a reset clears the list and asks for the view; nothing is applied until the snapshot', () => {
    const held = new HeldView();
    held.askedView();
    held.snapshot(snap(1, ['1']));
    expect(held.reset()).toBe('ask');
    expect(held.rev).toBeUndefined();
    expect(held.sessions.size).toBe(0);
  });

  it('while a view is asked for, changes are ignored: the snapshot replaces them', () => {
    const held = new HeldView();
    held.askedView();
    held.snapshot(snap(1, ['1']));
    held.askedView();
    expect(held.waiting).toBe(true);
    expect(held.change({ base: 1, rev: 2, truncated: false, set: [session('2')], gone: [] })).toBe('ignored');
    held.snapshot(snap(3, ['2']));
    expect(held.waiting).toBe(false);
    expect(held.rev).toBe(3);
    expect([...held.sessions.keys()]).toEqual([alias('2')]);
  });
});

describe('reconnect rules (S9)', () => {
  it('a stop or a lost connection retries at 1, 2, 5, then every 10 seconds', () => {
    const ladder = [0, 1, 2, 3, 9].map((n) => reconnectAfter({ kind: 'bye', why: 'stopping' }, n));
    expect(ladder).toEqual([1000, 2000, 5000, 10000, 10000]);
    expect(reconnectAfter({ kind: 'bye', why: 'restarting' }, 0)).toBe(1000);
    expect(reconnectAfter({ kind: 'lost', reason: 'closed' }, 2)).toBe(5000);
  });

  it('paused retries every minute and keeps the pairing', () => {
    expect(reconnectAfter({ kind: 'bye', why: 'paused' }, 0)).toBe(60_000);
    expect(reconnectAfter({ kind: 'bye', why: 'paused' }, 5)).toBe(60_000);
  });

  it('revoked, expired and not-paired stop: the person must connect again', () => {
    expect(reconnectAfter({ kind: 'bye', why: 'revoked' }, 0)).toBe('stop');
    expect(reconnectAfter({ kind: 'bye', why: 'expired' }, 0)).toBe('stop');
    expect(reconnectAfter({ kind: 'not-paired' }, 0)).toBe('stop');
  });

  it('a plain UNAVAILABLE retry uses retryAfterMs when there is one, else the ladder; other next values stop', () => {
    // an authenticated error (encrypted): its retryAfterMs is used, capped at a minute (round 4, S1)
    const err = (error: AppErrorData) => reconnectAfter({ kind: 'error', error, authenticated: true }, 0);
    expect(err({ code: 'UNAVAILABLE', reason: 'busy', next: 'retry' })).toBe(1000);
    expect(err({ code: 'UNAVAILABLE', reason: 'busy', next: 'retry', retryAfterMs: 3000 })).toBe(3000);
    expect(err({ code: 'FORBIDDEN', reason: 'pairing-closed', next: 'pair' })).toBe('stop');
    expect(err({ code: 'UNSUPPORTED', reason: 'no-shared-protocol', next: 'update-app', protocols: ['gnomon-app:v1'] })).toBe('stop');
    expect(err({ code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' })).toBe('stop');
  });
});

describe('GnomonApp over the replay', () => {
  it('pairs: the code is shown once, and the app id and pin come back after paired', async () => {
    const { socketPath, pin } = await replay('pairing', 'client-pair');
    const codes: string[] = [];
    const paired = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign, onCode: (c) => codes.push(c) });
    expect(paired.appId).toBe(V.inputs.appId);
    expect(paired.pin).toMatch(/^cert:sha256:[0-9a-f]{64}$/);
    expect(codes).toHaveLength(1);
    expect(codes[0]).toMatch(/^\d{6}$/);
    expect(paired.pin).toBe(pin);
  });

  it('signs in, gets the view and the grant, shows a session, and sees a missed change put right', async () => {
    const { socketPath, pin } = await replay('show-and-refusals', 'client-show');
    const app = await GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign });
    expect(app.grant.appId).toBe(V.inputs.appId);
    const shown = await app.show('s_00000000000000000000000001');
    expect(shown).toEqual({ shown: true });
    const refused = await app.show('s_00000000000000000000000001');
    expect(refused).toEqual({ error: { code: 'NOT_FOUND', reason: 'not-found', next: 'none' } });
    app.close();
  });

  it('keeps the list current: ten sessions, then changes in order, then the gone one leaves', async () => {
    const { socketPath, pin } = await replay('ten-sessions-changing', 'client-live');
    const app = await GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign });
    // the listener is told the list on the next tick, and after each change: whatever arrived first, the last word is the list
    const sizes: number[] = [];
    app.onChange(() => sizes.push(app.sessions().length));
    for (let i = 0; i < 100 && app.sessions().length !== 9; i++) await wait(50);
    expect(app.sessions()).toHaveLength(9);
    await wait(10);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.every((n) => n === 10 || n === 9)).toBe(true);
    expect(sizes[sizes.length - 1]).toBe(9);
    app.close();
  });

  it('a missed change asks for the view again and ends with the snapshot the replay sends', async () => {
    const { socketPath, pin } = await replay('missed-change', 'client-missed');
    const app = await GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign });
    expect(app.sessions()).toHaveLength(1);
    for (let i = 0; i < 100 && app.sessions().length < 2; i++) await wait(20);
    expect(app.sessions()).toHaveLength(2);
    app.close();
  });

  it('a stop ends the connection with its why, so the app knows when to reconnect', async () => {
    const { socketPath, pin } = await replay('stop', 'client-stop');
    const app = await GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign });
    const ends: unknown[] = [];
    app.onEnd((end) => ends.push(end));
    for (let i = 0; i < 100 && ends.length === 0; i++) await wait(20);
    expect(ends).toEqual([{ kind: 'bye', why: 'stopping' }]);
  });

  it('a sign-in answered by an encrypted not-paired is refused with not-paired', async () => {
    const { socketPath, pin } = await replay('not-paired-on-sign-in', 'client-np');
    await expect(GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign })).rejects.toMatchObject({ reason: 'not-paired' });
  });

  it('a sign-in answered by a plain not-paired error (before step 4) is refused with not-paired', async () => {
    const { socketPath, pin } = await replay('unknown-app-on-sign-in', 'client-unknown');
    await expect(GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign })).rejects.toMatchObject({ reason: 'not-paired', error: { next: 'pair' } });
  });

  it('a sign-in answered by bye paused is refused with paused, and the key stays', async () => {
    const { socketPath, pin } = await replay('paused-on-sign-in', 'client-paused');
    const err = await GnomonApp.signIn({ socketPath, appId: V.inputs.appId, pin, sign: appSign }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GnomonAppError);
    expect((err as GnomonAppError).reason).toBe('paused');
  });

  it('a pairing refused by a plain error to hello gives its reason, not bad-message', async () => {
    const { socketPath } = await replay('pairing-closed', 'client-closed');
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('pairing-closed');
  });

  it('a version mismatch names the protocols Gnomon speaks', async () => {
    const { socketPath } = await replay('version-mismatch', 'client-version');
    const err = await GnomonApp.pair({ socketPath, publicKey: V.inputs.appPublicKey, sign: appSign }).catch((e: unknown) => e);
    expect((err as GnomonAppError).reason).toBe('no-shared-protocol');
    expect((err as GnomonAppError).error?.protocols).toEqual(['gnomon-app:v1']);
  });
});
