/**
 * Writes vectors/app-channel-v1.json: fixed test keys, the exact bytes of every value in design sections 2.2 and 2.3,
 * the encrypted frames both ways, and the refusals each side must make. The TypeScript channel (kernel apps/channel.ts)
 * drives the handshake, so every recorded value is one the shipped code produced. Each refusal must give its stated
 * reason or this script fails. The Swift implementation (swift/) must match the same file.
 *
 *   npx tsx packages/gnomon-app/scripts/make-vectors.ts
 *
 * ECDSA signatures are randomised, so the recorded step sig and certificate sig are only verified by the other side.
 * Everything else is exact.
 */
import { createECDH, createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_KEY_INFO,
  appCertPin,
  appClientPreimage,
  appCommit,
  appKernelPin,
  appPairingCode,
  appServerKeyId,
  appServerPreimage,
} from '@a-company/gnomon-contracts';
import {
  AppChannel,
  AppChannelError,
  AppClient,
  AppServer,
  type AppChannelReason,
  type AppServerIdentity,
  type AppStep,
} from '../../gnomon/src/kernel/apps/channel.ts';
import { encodeNotification, encodeRequest, encodeResult } from '../../gnomon/src/kernel/apps/protocol.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', 'vectors', 'app-channel-v1.json');

const NOW = Date.UTC(2027, 0, 1);
const EXPIRES = '2027-06-01T00:00:00.000Z';
const APP_ID = 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PROTOCOL = 'gnomon-app:v1';
const CERT_DOMAIN = 'gnomon:kernel-cert:v1\n';
const ED25519_PKCS8 = '302e020100300506032b657004220420';

const det = (label: string): Buffer => createHash('sha256').update(`gnomon-app vector ${label}`).digest();
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url');

/* ── fixed keys ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function p256(scalar: Buffer): { priv: ReturnType<typeof createPrivateKey>; pub: Buffer } {
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  const priv = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64url(scalar), x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33)) },
    format: 'jwk',
  });
  return { priv, pub };
}
const pointOf = (scalar: Buffer): Buffer => p256(scalar).pub;

const appKey = p256(det('app key'));
const otherAppKey = p256(det('other app key'));
const certKey = p256(det('cert key'));
const clientScalar = det('client ephemeral');
const serverScalar = det('server ephemeral');
const kernelSeed = det('kernel ed25519 seed');
const edPriv = createPrivateKey({ key: Buffer.concat([Buffer.from(ED25519_PKCS8, 'hex'), kernelSeed]), format: 'der', type: 'pkcs8' });
const edPem = createPublicKey(edPriv).export({ type: 'spki', format: 'pem' }).toString();
const edPubText = edPem.replace(/\n+$/, '');
const otherEdPem = createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from(ED25519_PKCS8, 'hex'), det('other kernel')]), format: 'der', type: 'pkcs8' }))
  .export({ type: 'spki', format: 'pem' })
  .toString()
  .replace(/\n+$/, '');
const appPub = appKey.pub.toString('base64');
const signApp = (m: Uint8Array): Uint8Array => sign('sha256', m, appKey.priv);

/* ── the certificate: the domain, then the canonical JSON of the cert row (contracts APP_SERVER_SHAPES) ──────────── */

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function certificateFor(row: Record<string, unknown>, key: ReturnType<typeof p256>): { cert: string; sig: string; certKey: string } {
  const signed = Buffer.from(CERT_DOMAIN + canonical(row), 'utf8');
  return { cert: signed.toString('base64'), sig: sign('sha256', signed, key.priv).toString('base64'), certKey: key.pub.toString('base64') };
}

const certRow = {
  boot: 'vector-boot',
  callerCdhash: '0'.repeat(40),
  expiresAt: EXPIRES,
  issuedAt: '2026-12-25T00:00:00.000Z',
  kernelKeyId: `sha256:${hex(det('kernel key id'))}`,
  logId: 'vector-log',
  pid: 4242,
  pidVersion: 1,
  pub: edPubText,
  schemaVersion: 'gnomon-kernel-cert:v1',
  startedAt: '2026-12-25T00:00:00.000Z',
};
const certServer = certificateFor(certRow, certKey);
const identity: AppServerIdentity = { publicKey: edPubText, server: certServer, sign: (m) => sign(null, m, edPriv) };
const PIN = appCertPin(certKey.pub);
const KERNEL_PIN = appKernelPin(appServerKeyId(edPubText));

/* ── the handshake, end to end on the shipped channel ───────────────────────────────────────────────────────────── */

interface Run {
  readonly hello: { protocols: string[]; mode: 'auth' | 'pair'; commit: string };
  readonly result: { protocol: string; serverEphemeral: string; serverKeyId: string; server: unknown; serverSig: string };
  readonly step: AppStep;
  readonly code: string;
  readonly gnomonChannel: AppChannel;
  readonly appChannel: AppChannel;
}

function handshake(mode: 'auth' | 'pair', scalar: Buffer = clientScalar, id: AppServerIdentity = identity, opts: { expectedPin?: string; allowKernelPin?: boolean } = {}): Run {
  const client = new AppClient({
    mode,
    appId: mode === 'auth' ? APP_ID : undefined,
    publicKey: mode === 'pair' ? appPub : undefined,
    sign: signApp,
    expectedPin: mode === 'auth' ? (opts.expectedPin ?? PIN) : undefined,
    allowKernelPin: opts.allowKernelPin,
    now: () => NOW,
    ephemeralPrivateKey: scalar,
  });
  const hello = client.hello();
  const server = new AppServer({ identity: id, ephemeralPrivateKey: serverScalar });
  const result = server.answer(hello);
  const step = client.respond(result);
  const accepted = server.accept(step, (id) => (id === APP_ID ? appPub : undefined));
  if (accepted.pairingCode !== client.pairingCode) throw new Error(`${mode}: the two sides disagree on the code`);
  accepted.channel.confirmCheckB(); // the socket does this after check B; the vectors stand in for it
  return {
    hello: hello as Run['hello'],
    result: result as unknown as Run['result'],
    step,
    code: accepted.pairingCode,
    gnomonChannel: accepted.channel,
    appChannel: client.channel!,
  };
}

/** Every value the layouts name, computed from the handshake's own messages, so a layout change shows here. */
function valuesOf(mode: 'auth' | 'pair', run: Run): Record<string, string> {
  const subject = mode === 'auth' ? APP_ID : appPub;
  const pin = 'cert' in (run.result.server as object) ? PIN : KERNEL_PIN;
  const S = appServerPreimage({ protocol: PROTOCOL, offered: [PROTOCOL], mode, commit: run.hello.commit, serverEphemeral: run.result.serverEphemeral, serverKeyId: run.result.serverKeyId, pin });
  const clientEphemeral = (run.step as { clientEphemeral: string }).clientEphemeral;
  const A = appClientPreimage(mode, S, clientEphemeral, subject);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(clientScalar);
  const secret = Buffer.from(ecdh.computeSecret(Buffer.from(run.result.serverEphemeral, 'base64')));
  const salt = createHash('sha256').update(A, 'utf8').digest();
  const hkdf = (info: string, n: number): Buffer => Buffer.from(hkdfSync('sha256', secret, salt, Buffer.from(info, 'utf8'), n));
  return {
    subject,
    commit: run.hello.commit,
    commitCheck: appCommit(mode, clientEphemeral, subject),
    pin,
    serverKeyId: run.result.serverKeyId,
    serverPreimageS: S,
    clientPreimageA: A,
    salt: hex(salt),
    sharedSecret: hex(secret),
    keyAppToGnomon: hex(hkdf(APP_KEY_INFO.appToGnomon, 32)),
    keyGnomonToApp: hex(hkdf(APP_KEY_INFO.gnomonToApp, 32)),
    code: appPairingCode(hkdf(APP_KEY_INFO.code, 8)),
  };
}

/* ── mutations ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function flipBit(b64: string, bit: number): string {
  const b = Buffer.from(b64, 'base64');
  b[bit >> 3]! ^= 1 << (bit & 7);
  return b.toString('base64');
}
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const stray = (s: string): string => `${s.slice(0, 4)}*${s.slice(4)}`;
const noPadding = (s: string): string => s.replace(/=+$/, '');
function spareBits(s: string): string {
  const at = s.endsWith('==') ? s.length - 3 : s.length - 2;
  const mask = s.endsWith('==') ? 0x0f : 0x03;
  const v = ALPHABET.indexOf(s[at]!);
  if ((v & mask) === mask) throw new Error('no spare bits to set');
  return s.slice(0, at) + ALPHABET[v | mask] + s.slice(at + 1);
}
function urlAlphabet(s: string): string {
  if (!/[+/]/.test(s)) throw new Error('the field has no + or / to change');
  return s.replace(/\+/g, '-').replace(/\//g, '_');
}

/* ── refusals ──────────────────────────────────────────────────────────────────────────────────────────────────── */

interface Refusal {
  name: string;
  side: 'hello' | 'client' | 'server' | 'frame';
  mode?: string;
  input: unknown;
  options?: Record<string, unknown>;
  reason: AppChannelReason;
}
const refusals: Refusal[] = [];

function mustRefuse(name: string, reason: AppChannelReason, fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    const got = err instanceof AppChannelError ? err.reason : String(err);
    if (got === reason) return;
    throw new Error(`refusal "${name}": expected ${reason}, got ${got}`);
  }
  throw new Error(`refusal "${name}": accepted, expected ${reason}`);
}

const auth = handshake('auth');
const pair = handshake('pair');
const authValues = valuesOf('auth', auth);
const pairValues = valuesOf('pair', pair);

function clientFor(mode: 'auth' | 'pair', options: { now?: number; expectedPin?: string; allowKernelPin?: boolean } = {}): AppClient {
  const client = new AppClient({
    mode,
    appId: mode === 'auth' ? APP_ID : undefined,
    publicKey: mode === 'pair' ? appPub : undefined,
    sign: signApp,
    expectedPin: mode === 'auth' ? (options.expectedPin ?? PIN) : undefined,
    allowKernelPin: options.allowKernelPin,
    now: () => options.now ?? NOW,
    ephemeralPrivateKey: clientScalar,
  });
  client.hello();
  return client;
}

function respondCase(name: string, mode: 'auth' | 'pair', result: unknown, reason: AppChannelReason, options: { now?: number; expectedPin?: string; allowKernelPin?: boolean } = {}): void {
  mustRefuse(name, reason, () => clientFor(mode, options).respond(result));
  refusals.push({ name, side: 'client', mode, input: result, options, reason });
}

/** A server that has answered the given run's hello, ready for a step. */
function acceptCase(name: string, mode: 'auth' | 'pair', step: unknown, reason: AppChannelReason): void {
  const run = mode === 'auth' ? auth : pair;
  const server = new AppServer({ identity, ephemeralPrivateKey: serverScalar });
  server.answer(run.hello);
  mustRefuse(name, reason, () => server.accept(step, (id) => (id === APP_ID ? appPub : undefined)));
  refusals.push({ name, side: 'server', mode, input: step, reason });
}

/** Refused hellos: the protocol names (name:vN) and the closed set Gnomon speaks. */
function helloCase(name: string, hello: unknown, reason: AppChannelReason): void {
  mustRefuse(name, reason, () => new AppServer({ identity, ephemeralPrivateKey: serverScalar }).answer(hello as never));
  refusals.push({ name, side: 'hello', input: hello, reason });
}
helloCase('hello: a protocol name with a space', { ...auth.hello, protocols: ['gnomon app:v1'] }, 'bad-message');
helloCase('hello: a version that is not vN', { ...auth.hello, protocols: ['gnomon-app:one'] }, 'bad-message');
helloCase('hello: a version Gnomon does not speak', { ...auth.hello, protocols: ['gnomon-app:v9'] }, 'no-shared-protocol');

const pointB64 = (scalar: Buffer): string => pointOf(scalar).toString('base64');
const authStep = auth.step as { clientEphemeral: string; sig: string; appId: string };
const pairStep = pair.step as { clientEphemeral: string; sig: string; publicKey: string };
const goodResult = auth.result as unknown as Record<string, unknown>;
const badPoint = (b64: string): string => flipBit(b64, 65 * 8 - 1);
const otherCertKey = p256(det('other cert key'));

respondCase('result: serverSig with one bit changed', 'auth', { ...goodResult, serverSig: flipBit(auth.result.serverSig, 0) }, 'bad-server-sig');
respondCase('result: serverEphemeral off the curve', 'auth', { ...goodResult, serverEphemeral: badPoint(auth.result.serverEphemeral) }, 'bad-point');
respondCase('result: serverKeyId of another key', 'auth', { ...goodResult, serverKeyId: appServerKeyId(otherEdPem) }, 'bad-server-key-id');
respondCase('result: certificate sig with one bit changed', 'auth', { ...goodResult, server: { ...certServer, sig: flipBit(certServer.sig, 3) } }, 'bad-certificate');
respondCase('result: certificate bytes changed', 'auth', { ...goodResult, server: { ...certServer, cert: Buffer.from(CERT_DOMAIN + canonical({ ...certRow, pid: 4243 }), 'utf8').toString('base64') } }, 'bad-certificate');
respondCase('result: certificate key is not the signer', 'auth', { ...goodResult, server: { ...certServer, certKey: otherCertKey.pub.toString('base64') } }, 'bad-certificate');
respondCase('result: pin differs from the stored pin', 'auth', goodResult, 'wrong-pin', { expectedPin: appCertPin(otherCertKey.pub) });
respondCase('result: certificate expired', 'auth', goodResult, 'expired', { now: Date.UTC(2028, 0, 1) });
respondCase('result: development form without the opt-in', 'auth', { ...goodResult, server: { publicKey: edPubText } }, 'no-certificate', { expectedPin: KERNEL_PIN });
respondCase('result: another protocol', 'auth', { ...goodResult, protocol: 'gnomon-app:v2' }, 'no-shared-protocol');
respondCase('result: serverSig with a stray character', 'auth', { ...goodResult, serverSig: stray(auth.result.serverSig) }, 'bad-message');
respondCase('result: serverSig without padding', 'auth', { ...goodResult, serverSig: noPadding(auth.result.serverSig) }, 'bad-message');
respondCase('result: serverSig with spare bits set', 'auth', { ...goodResult, serverSig: spareBits(auth.result.serverSig) }, 'bad-message');
respondCase('result: serverEphemeral in the URL alphabet', 'auth', { ...goodResult, serverEphemeral: urlAlphabet(auth.result.serverEphemeral) }, 'bad-message');
respondCase('result: an extra field', 'auth', { ...goodResult, extra: 1 }, 'bad-message');
respondCase('result: pair mode, certificate sig changed', 'pair', { ...goodResult, server: { ...certServer, sig: flipBit(certServer.sig, 9) } }, 'bad-certificate');

acceptCase('step: clientEphemeral off the curve', 'auth', { ...authStep, clientEphemeral: badPoint(authStep.clientEphemeral) }, 'bad-point');
acceptCase('step: clientEphemeral of another client (commit differs)', 'auth', { ...authStep, clientEphemeral: pointB64(det('other ephemeral')) }, 'bad-commit');
acceptCase('step: sig with one bit changed', 'auth', { ...authStep, sig: flipBit(authStep.sig, 40) }, 'bad-client-sig');
acceptCase('step: sig by another key', 'auth', {
  clientEphemeral: authStep.clientEphemeral,
  appId: APP_ID,
  sig: sign('sha256', Buffer.from(authValues.clientPreimageA!, 'utf8'), otherAppKey.priv).toString('base64'),
}, 'bad-client-sig');
acceptCase('step: an appId nobody registered', 'auth', { ...authStep, appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZY' }, 'unknown-app');
acceptCase('step: sig with a stray character', 'auth', { ...authStep, sig: stray(authStep.sig) }, 'bad-message');
acceptCase('step: an extra field', 'auth', { ...authStep, extra: true }, 'bad-message');
acceptCase('step: pair shape sent in auth mode', 'auth', { clientEphemeral: authStep.clientEphemeral, sig: authStep.sig, publicKey: appPub }, 'bad-message');
acceptCase('pair step: a publicKey off the curve', 'pair', { ...pairStep, publicKey: badPoint(pairStep.publicKey) }, 'bad-point');
acceptCase('step: sig without padding', 'auth', { ...authStep, sig: noPadding(authStep.sig) }, 'bad-message');
acceptCase('step: sig with spare bits set', 'auth', { ...authStep, sig: spareBits(authStep.sig) }, 'bad-message');
acceptCase('step: sig in the URL alphabet', 'auth', { ...authStep, sig: urlAlphabet(authStep.sig) }, 'bad-message');
acceptCase('pair step: publicKey with a stray character', 'pair', { ...pairStep, publicKey: stray(pairStep.publicKey) }, 'bad-message');

/* ── frames ────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** A frame line from a fresh sender at counter 0 whose text satisfies `want` (the four forms need these shapes). */
function sealedLine(want: (line: string) => boolean): string {
  for (let i = 0; i < 2000; i++) {
    const sender = new AppChannel({ sendKey: Buffer.from(authValues.keyGnomonToApp!, 'hex'), receiveKey: Buffer.alloc(32), sendMax: 1 << 20, receiveMax: 1 << 20 });
    const line = sender.seal(`frame probe ${i}`).slice(0, -1);
    if (want(line)) return line;
  }
  throw new Error('no frame line with the wanted shape');
}
const endsWithPadding = (l: string): boolean => l.endsWith('=');
const hasUrlCharacters = (l: string): boolean => /[+/]/.test(l);

const frames: Array<Record<string, unknown>> = [];
// The frame texts are the protocol's own JSON-RPC lines (protocol.ts), so the vectors carry real messages.
const ALIAS = 's_01hzzzzzzzzzzzzzzzzzzzzzzz';
const GNOMON_PLAIN = [
  encodeResult(1, 'pair', { state: 'waiting' }),
  encodeNotification('view.changed', { base: 1, rev: 2, truncated: false, set: [{ alias: ALIAS, project: { alias: 'p_00000000000000000000000001', label: 'naïve ✓' }, agent: 'claude', state: 'working', changedAt: '2026-12-25T10:00:00.000Z' }], gone: [] }),
];
GNOMON_PLAIN.forEach((plain, counter) => frames.push({ direction: 'gnomon-to-app', mode: 'auth', counter, plain, line: auth.gnomonChannel.seal(plain) }));
const APP_PLAIN = encodeRequest(3, 'show', { alias: ALIAS });
frames.push({ direction: 'app-to-gnomon', mode: 'auth', counter: 0, plain: APP_PLAIN, line: auth.appChannel.seal(APP_PLAIN) });
frames.push({ direction: 'gnomon-to-app', mode: 'pair', counter: 0, plain: GNOMON_PLAIN[0], line: pair.gnomonChannel.seal(GNOMON_PLAIN[0]!) });

/** Refused frames, each on a fresh receiver built from the recorded keys. The line is the one the sender produced. */
function frameCase(name: string, direction: 'gnomon-to-app' | 'app-to-gnomon', lines: string[], reason: AppChannelReason): void {
  const toApp = direction === 'gnomon-to-app';
  const receiveKey = Buffer.from(toApp ? authValues.keyGnomonToApp! : authValues.keyAppToGnomon!, 'hex');
  const sendKey = Buffer.from(toApp ? authValues.keyAppToGnomon! : authValues.keyGnomonToApp!, 'hex');
  const receiver = new AppChannel({ sendKey, receiveKey, sendMax: 1 << 20, receiveMax: 1 << 22 });
  let got: string = 'accepted';
  for (const line of lines) {
    try {
      receiver.open(line);
    } catch (err) {
      got = err instanceof AppChannelError ? err.reason : String(err);
      break;
    }
  }
  if (got !== reason) throw new Error(`frame refusal "${name}": expected ${reason}, got ${got}`);
  refusals.push({ name, side: 'frame', input: { direction, lines }, reason });
}

const g0 = (frames[0] as { line: string }).line.slice(0, -1);
const g1 = (frames[1] as { line: string }).line.slice(0, -1);
const a0 = (frames[2] as { line: string }).line.slice(0, -1);
frameCase('frame: one bit changed', 'gnomon-to-app', [flipBit(g0, 41)], 'bad-frame');
frameCase('frame: a repeated frame (counter reused)', 'gnomon-to-app', [g0, g0], 'bad-frame');
frameCase('frame: second frame first (counter skipped)', 'gnomon-to-app', [g1], 'bad-frame');
frameCase('frame: with its newline inside', 'gnomon-to-app', [`${g0}\n`], 'bad-frame');
frameCase('frame: the app frame turned back (wrong direction)', 'gnomon-to-app', [a0], 'bad-frame');
frameCase('frame: a stray character', 'gnomon-to-app', [stray(g0)], 'bad-frame');
frameCase('frame: no padding', 'gnomon-to-app', [noPadding(g0)], 'bad-frame');
frameCase('frame: spare bits set', 'gnomon-to-app', [spareBits(sealedLine(endsWithPadding))], 'bad-frame');
frameCase('frame: URL alphabet', 'gnomon-to-app', [urlAlphabet(sealedLine(hasUrlCharacters))], 'bad-frame');

/* ── the four cases the refusals did not cover (C7) ─────────────────────────────────────────────────────────────── */

// (a) a full handshake whose shared secret starts with a zero byte: the client scalar is the first that gives one
const serverPoint = pointOf(serverScalar);
function zeroSecretScalar(): Buffer {
  for (let i = 0; i < 200000; i++) {
    const scalar = det(`zero secret ${i}`);
    const e = createECDH('prime256v1');
    e.setPrivateKey(scalar);
    if (e.computeSecret(serverPoint)[0] === 0) return scalar;
  }
  throw new Error('no client scalar gives a zero-prefixed secret');
}
const zeroScalar = zeroSecretScalar();
const zeroRun = handshake('pair', zeroScalar);
const zeroEcdh = createECDH('prime256v1');
zeroEcdh.setPrivateKey(zeroScalar);
const zeroSecret = Buffer.from(zeroEcdh.computeSecret(serverPoint));
if (zeroSecret[0] !== 0) throw new Error('the zero-prefix case lost its zero byte');

// (d) a successful development form: a bare kernel key, pinned by its key id, with the app's opt-in
const devIdentity: AppServerIdentity = { publicKey: edPubText, server: { publicKey: edPubText }, sign: identity.sign };
const devRun = handshake('auth', clientScalar, devIdentity, { expectedPin: KERNEL_PIN, allowKernelPin: true });

/** Accepted outcomes: a call that must succeed, with the outcome written as `accepted`. */
interface Accepted {
  name: string;
  side: 'client';
  mode: 'auth' | 'pair';
  input: unknown;
  options: { now?: number; expectedPin?: string; allowKernelPin?: boolean };
  outcome: 'accepted';
}
const accepted: Accepted[] = [];
function acceptedCase(name: string, mode: 'auth' | 'pair', result: unknown, options: Accepted['options']): void {
  clientFor(mode, options).respond(result);
  accepted.push({ name, side: 'client', mode, input: result, options, outcome: 'accepted' });
}

const expiresMs = Date.parse(EXPIRES);
acceptedCase('certificate: at expiresAt minus 1 ms is accepted', 'auth', goodResult, { now: expiresMs - 1 });
respondCase('certificate: at expiresAt is expired', 'auth', goodResult, 'expired', { now: expiresMs });
respondCase('certificate: at expiresAt plus 1 ms is expired', 'auth', goodResult, 'expired', { now: expiresMs + 1 });
acceptedCase('development: a bare kernel key with the opt-in is accepted', 'auth', devRun.result, { expectedPin: KERNEL_PIN, allowKernelPin: true });
acceptCase('pair step: clientEphemeral is not the hello commit', 'pair', { ...pairStep, clientEphemeral: pointB64(det('other ephemeral')) }, 'bad-commit');

/* ── write ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

const body = {
  format: 'gnomon-app-vectors:v1',
  protocol: PROTOCOL,
  note: 'Generated by packages/gnomon-app/scripts/make-vectors.ts. The keys are fixed test keys, not secrets. ECDSA signatures are randomised: only verified.',
  inputs: {
    now: NOW,
    certExpiresAt: EXPIRES,
    appId: APP_ID,
    appPublicKey: appPub,
    appPrivateKey: hex(det('app key')),
    clientEphemeralPrivate: hex(clientScalar),
    serverEphemeralPrivate: hex(serverScalar),
    certKeyPrivate: hex(det('cert key')),
    kernelEd25519Seed: hex(kernelSeed),
    kernelPublicKeyPem: edPem,
    certRow,
    certDomain: CERT_DOMAIN,
    certKeyPublic: certServer.certKey,
    developmentPin: KERNEL_PIN,
    pin: PIN,
  },
  zeroSecret: {
    note: 'a pair handshake whose shared secret starts with a zero byte (ECDH x coordinate), completed in full',
    clientEphemeralPrivate: hex(zeroScalar),
    sharedSecret: hex(zeroSecret),
    hello: zeroRun.hello,
    result: zeroRun.result,
    step: zeroRun.step,
    code: zeroRun.code,
  },
  development: {
    note: 'a successful development form: no certificate, the kernel key pinned by its key id, with allowKernelPin on',
    hello: devRun.hello,
    result: devRun.result,
    step: devRun.step,
    code: devRun.code,
    expectedPin: KERNEL_PIN,
  },
  auth: { hello: auth.hello, result: auth.result, step: auth.step, code: auth.code, ...authValues },
  pair: { hello: pair.hello, result: pair.result, step: pair.step, code: pair.code, ...pairValues },
  frames,
  refusals,
  accepted,
};

writeFileSync(OUT, `${JSON.stringify(body, null, 2)}\n`);
process.stdout.write(`wrote ${OUT}: ${refusals.length} refusals, ${frames.length} frames\n`);
