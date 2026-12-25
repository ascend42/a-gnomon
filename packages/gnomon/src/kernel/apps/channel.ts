/**
 * @symbol #app-channel
 *
 * #app-channel (design §2.2, §2.3, §2.4 and R5): the handshake and the encrypted frames of gnomon-app:v1, as a pure
 * state machine. Both roles live here: AppServer is Gnomon's side and AppClient is an app's side. The npm package
 * @a-company/gnomon-app ships this same file (built, never copied), so the two sides cannot drift.
 *
 *   - Uses only node:crypto and the byte layouts of @a-company/gnomon-contracts (app.ts). No sockets, no grants, no
 *     clock of its own (the caller passes `now`), and no logging: the socket (step 2e) drives it.
 *   - Every failure throws AppChannelError. A frame that fails (its size, its count, its bytes) closes the channel; a refused
 *     answer() throws. The connection that holds the object answers the app with a plain error and closes it, so a
 *     refused object is never asked again. Nothing here answers a request.
 *   - The key the kernel signs with, the certificate, and the app's keychain signer are all injected.
 *
 * Which method the kernel socket calls, in order (step 2e):
 *   1. new AppServer({identity}) once per connection, then answer(hello) on the app's first line (step 2, plain).
 *   2. accept(step, keyFor) on the app's second line (step 3). It returns the channel and the pairing code, and
 *      the kernel then runs check B and sends step 4 through channel.seal(...).
 *   3. channel.seal(text) for each outgoing frame, channel.open(line) for each incoming frame (after step 3).
 * On the app side: new AppClient(options), hello(), then respond(result) on step 2, which returns step 3 and the
 * channel; channel.open and channel.seal in the same way.
 */
import { createCipheriv, createDecipheriv, createECDH, createHash, createPublicKey, hkdfSync, verify, type KeyObject } from 'node:crypto';
import {
  APP_FRAME,
  APP_ID_PATTERN,
  APP_KEY_INFO,
  APP_LINE_LIMITS,
  APP_PAIR_MODES,
  APP_PROTOCOL,
  APP_SERVER_SHAPES,
  appBase64,
  appCertPin,
  appClientPreimage,
  appCommit,
  appFrameLine,
  appFrameNonce,
  appKernelPin,
  appPairingCode,
  appServerKeyId,
  appServerPreimage,
} from '@a-company/gnomon-contracts';

/** A handshake's mode: `auth` for a paired app, `pair` for a new one (section 2.2). */
export type AppMode = 'auth' | 'pair';

/** Why a handshake step or a frame was refused. Each refusal closes the object that raised it. */
export type AppChannelReason =
  | 'bad-message'
  | 'sign-failed'
  | 'no-shared-protocol'
  | 'bad-point'
  | 'no-certificate'
  | 'bad-certificate'
  | 'expired'
  | 'wrong-pin'
  | 'bad-server-key-id'
  | 'bad-server-sig'
  | 'bad-commit'
  | 'unknown-app'
  | 'bad-client-sig'
  | 'bad-identity'
  | 'bad-frame'
  | 'too-long'
  | 'exhausted'
  | 'closed'
  | 'wrong-state';

export class AppChannelError extends Error {
  readonly reason: AppChannelReason;
  constructor(reason: AppChannelReason) {
    super(`gnomon-app channel refused: ${reason}`);
    this.name = 'AppChannelError';
    this.reason = reason;
  }
}

/** The app's first line (step 1). A type alias, so an object spread of it is a plain request params record. */
export type AppHello = {
  readonly protocols: readonly string[];
  readonly mode: AppMode;
  readonly commit: string;
};

/** The kernel's certificate form of `server` (step 2): base64 signed bytes, base64 DER signature, base64 X9.63 key. */
export interface AppCertificateShape {
  readonly cert: string;
  readonly sig: string;
  readonly certKey: string;
}
/** The development form of `server` (step 2): the kernel's Ed25519 public key PEM, trailing newlines removed. */
export interface AppDevelopmentShape {
  readonly publicKey: string;
}
export type AppServerShape = AppCertificateShape | AppDevelopmentShape;

/** Gnomon's answer to hello (step 2, plain). */
export interface AppServerResult {
  readonly protocol: string;
  readonly serverEphemeral: string;
  readonly serverKeyId: string;
  readonly server: AppServerShape;
  readonly serverSig: string;
}

/** The app's second line (step 3): one of the two forms, by mode. */
export type AppStep =
  | { readonly clientEphemeral: string; readonly sig: string; readonly appId: string }
  | { readonly clientEphemeral: string; readonly sig: string; readonly publicKey: string };

/** The kernel's identity for the handshake. `sign` is Ed25519 over the bytes of S; the key never leaves the kernel. */
export interface AppServerIdentity {
  readonly publicKey: string;
  readonly server: AppServerShape;
  readonly sign: (message: Uint8Array) => Uint8Array;
}

export interface AppServerOptions {
  readonly identity: AppServerIdentity;
  /** A 32-byte P-256 private key for this connection. Random when absent. Fixed keys are for vectors and replays. */
  readonly ephemeralPrivateKey?: Uint8Array;
}

/** What Gnomon has after step 3 verifies. */
export interface AppAccepted {
  readonly mode: AppMode;
  readonly subject: string;
  readonly appPublicKey: string;
  readonly pairingCode: string;
  readonly channel: AppChannel;
}

export interface AppClientOptions {
  readonly mode: AppMode;
  /** Required for `auth`: the app's id, `app:<ULID>`. */
  readonly appId?: string;
  /** Required for `pair`: the app's own X9.63 public key, base64 (65 bytes). */
  readonly publicKey?: string;
  /** P-256 ECDSA with SHA-256 over the bytes of A, DER encoded: the app's keychain signer. */
  readonly sign: (message: Uint8Array) => Uint8Array;
  /** The pin stored at pairing. Required for `auth`; on `pair` the app stores the pin it gets. */
  readonly expectedPin?: string;
  /** Accept the development form (no certificate, the kernel key pinned). Off by default. */
  readonly allowKernelPin?: boolean;
  /** Milliseconds since the epoch, for the certificate's expiry. */
  readonly now?: () => number;
  /** A 32-byte P-256 private key for this connection. Random when absent. Fixed keys are for vectors and replays. */
  readonly ephemeralPrivateKey?: Uint8Array;
}

/* ── private helpers ──────────────────────────────────────────────────────────────────────────────────────────── */

/** A protocol's name: lower-case words, a colon, and a version `vN` (design 5, C4). */
const PROTOCOL_NAME = /^[a-z][a-z0-9-]*:v[0-9]+$/;

/** R5 on Node's codec: decode, encode again, compare. The same rule as the contracts' isCanonicalAppBase64, and faster on a 4 MiB line. */
function canonicalText(text: unknown): text is string {
  return typeof text === 'string' && Buffer.from(text, 'base64').toString('base64') === text;
}

/** SubjectPublicKeyInfo header of an uncompressed P-256 point (65 bytes, 0x04 first). */
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const ED25519_PEM_TAIL = /\n+$/;

function fail(reason: AppChannelReason): never {
  throw new AppChannelError(reason);
}

/** Decodes canonical base64 (decode, encode again, compare: R5), with an optional exact byte length. */
function canonicalBytes(text: unknown, length?: number): Buffer {
  if (!canonicalText(text)) fail('bad-message');
  const bytes = Buffer.from(text, 'base64');
  if (length !== undefined && bytes.length !== length) fail('bad-message');
  return bytes;
}

/** A P-256 point, uncompressed and on the curve: the 65 bytes or a refusal. */
function pointKey(raw: Buffer): KeyObject {
  if (raw.length !== 65 || raw[0] !== 4) fail('bad-point');
  try {
    return createPublicKey({ key: Buffer.concat([P256_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  } catch {
    return fail('bad-point');
  }
}

/** An Ed25519 public key from its PEM text (trailing newlines removed, as the kernel stores it). */
function ed25519Key(pemText: string): KeyObject {
  if (typeof pemText !== 'string' || pemText.length === 0 || pemText.length > 512) fail('bad-identity');
  try {
    const key = createPublicKey(`${pemText.replace(ED25519_PEM_TAIL, '')}\n`);
    if (key.asymmetricKeyType !== 'ed25519') fail('bad-identity');
    return key;
  } catch {
    return fail('bad-identity');
  }
}

function ecdsaVerify(key: KeyObject, message: Uint8Array, sig: Buffer): boolean {
  try {
    return verify('sha256', message, key, sig);
  } catch {
    return false;
  }
}

function ed25519Verify(key: KeyObject, message: Uint8Array, sig: Buffer): boolean {
  try {
    return verify(null, message, key, sig);
  } catch {
    return false;
  }
}

function plainObject(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail('bad-message');
  const o = v as Record<string, unknown>;
  const have = Object.keys(o).sort();
  const want = [...keys].sort();
  if (have.length !== want.length || have.some((k, i) => k !== want[i])) fail('bad-message');
  return o;
}

function str(v: unknown): string {
  if (typeof v !== 'string') fail('bad-message');
  return v;
}

interface CertificateReading {
  readonly certKey: Buffer;
  readonly pub: string;
}

/**
 * The certificate form (R5 and the contracts' APP_SERVER_SHAPES.certificate): the signed bytes are the domain then the
 * cert row's canonical JSON. The signature is by certKey over those bytes. Expiry is checked when `nowMs` is given.
 */
function readCertificate(shape: AppCertificateShape, nowMs: number | undefined): CertificateReading {
  const certKeyRaw = canonicalBytes(shape.certKey, 65);
  const certKey = pointKey(certKeyRaw);
  const signed = canonicalBytes(shape.cert);
  const domain = Buffer.from(APP_SERVER_SHAPES.certRow.domain, 'utf8');
  if (signed.length <= domain.length || !signed.subarray(0, domain.length).equals(domain)) fail('bad-certificate');
  if (!ecdsaVerify(certKey, signed, canonicalBytes(shape.sig))) fail('bad-certificate');
  let row: Record<string, unknown>;
  try {
    row = plainObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(signed.subarray(domain.length))), APP_SERVER_SHAPES.certRow.keys);
  } catch {
    return fail('bad-certificate');
  }
  if (row.schemaVersion !== APP_SERVER_SHAPES.certRow.schemaVersion) fail('bad-certificate');
  const pub = str(row.pub);
  if (nowMs !== undefined) {
    const expires = Date.parse(str(row.expiresAt));
    if (!Number.isFinite(expires)) fail('bad-certificate');
    if (nowMs >= expires) fail('expired');
  }
  return { certKey: certKeyRaw, pub };
}

interface DerivedKeys {
  readonly appToGnomon: Buffer;
  readonly gnomonToApp: Buffer;
  readonly code: string;
}

/** The channel keys and the pairing code: P-256 ECDH, then HKDF with the salt SHA-256(A) (section 2.3). */
function deriveKeys(shared: Buffer, a: string): DerivedKeys {
  if (shared.length !== 32) fail('bad-point');
  // §2.3: the salt is the SHA-256 of A's text (the contracts no longer export appSalt).
  const salt = createHash('sha256').update(a, 'utf8').digest();
  const hkdf = (info: string, n: number): Buffer => Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(info, 'utf8'), n));
  return {
    appToGnomon: hkdf(APP_KEY_INFO.appToGnomon, 32),
    gnomonToApp: hkdf(APP_KEY_INFO.gnomonToApp, 32),
    code: appPairingCode(hkdf(APP_KEY_INFO.code, 8)),
  };
}

function newEcdh(priv: Uint8Array | undefined): ReturnType<typeof createECDH> {
  const ecdh = createECDH('prime256v1');
  if (priv === undefined) {
    ecdh.generateKeys();
  } else {
    if (priv.length !== 32) throw new RangeError('an ephemeral key is 32 bytes');
    ecdh.setPrivateKey(Buffer.from(priv));
  }
  return ecdh;
}

/* ── the encrypted frames (section 2.3) ───────────────────────────────────────────────────────────────────────── */

export interface AppChannelOptions {
  /** Key for frames this side sends. */
  readonly sendKey: Uint8Array;
  /** Key for frames this side receives. */
  readonly receiveKey: Uint8Array;
  /** Longest line this side sends, in base64 characters. The peer's receive limit (APP_LINE_LIMITS). */
  readonly sendMax: number;
  /** Longest line this side receives, in base64 characters. */
  readonly receiveMax: number;
  /** Reconnect at this many frames. Clamped to the contract's 2^24. */
  readonly maxFrames?: number;
  /** Reconnect at this many sealed bytes in each direction. Clamped to the contract's 64 GiB. */
  readonly maxBytes?: number;
  /** Gnomon's side: the channel seals and opens nothing until confirmCheckB() (design 2.5, check B). */
  readonly awaitingCheckB?: boolean;
}

/**
 * One encrypted channel. Counters start at 0 in each direction and advance only when a frame succeeds. Any failure
 * closes the channel for good: a reused, skipped, changed or oversized frame is refused and nothing more is read.
 */
export class AppChannel {
  readonly #sendKey: Buffer;
  readonly #receiveKey: Buffer;
  readonly #sendMax: number;
  readonly #receiveMax: number;
  readonly #maxFrames: number;
  readonly #maxBytes: number;
  #sendCount = 0;
  #receiveCount = 0;
  #sentBytes = 0;
  #receivedBytes = 0;
  #isClosed = false;
  #awaitingCheckB: boolean;

  constructor(options: AppChannelOptions) {
    this.#sendKey = Buffer.from(options.sendKey);
    this.#receiveKey = Buffer.from(options.receiveKey);
    this.#sendMax = options.sendMax;
    this.#receiveMax = options.receiveMax;
    this.#maxFrames = Math.min(options.maxFrames ?? APP_FRAME.maxFrames, APP_FRAME.maxFrames);
    this.#maxBytes = Math.min(options.maxBytes ?? APP_FRAME.maxBytes, APP_FRAME.maxBytes);
    this.#awaitingCheckB = options.awaitingCheckB === true;
  }

  get closed(): boolean {
    return this.#isClosed;
  }

  /** Stops the channel: every later call throws `closed`. */
  close(): void {
    this.#isClosed = true;
  }

  /** Seals one frame's text. Returns the line with its trailing newline. */
  seal(text: string): string {
    this.assertOpen();
    if (this.#sendCount >= this.#maxFrames || this.#sentBytes >= this.#maxBytes) this.failAndClose('exhausted');
    const counter = this.#sendCount;
    const cipher = createCipheriv('aes-256-gcm', this.#sendKey, Buffer.from(appFrameNonce(counter)));
    const sealed = Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final(), cipher.getAuthTag()]);
    const line = appFrameLine(sealed);
    if (line.length - 1 > this.#sendMax) this.failAndClose('too-long');
    this.#sendCount += 1;
    this.#sentBytes += sealed.length;
    return line;
  }

  /** Opens one frame's line (without its newline). Returns the plaintext text. */
  open(line: string): string {
    this.assertOpen();
    if (this.#receiveCount >= this.#maxFrames || this.#receivedBytes >= this.#maxBytes) this.failAndClose('exhausted');
    if (line.length > this.#receiveMax) this.failAndClose('too-long');
    if (/[\r\n]/.test(line) || !canonicalText(line)) this.failAndClose('bad-frame');
    const sealed = Buffer.from(line, 'base64');
    if (sealed.length < APP_FRAME.tagBytes) this.failAndClose('bad-frame');
    const decipher = createDecipheriv('aes-256-gcm', this.#receiveKey, Buffer.from(appFrameNonce(this.#receiveCount)));
    decipher.setAuthTag(sealed.subarray(sealed.length - APP_FRAME.tagBytes));
    let plain: Buffer;
    try {
      plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - APP_FRAME.tagBytes)), decipher.final()]);
    } catch {
      return this.failAndClose('bad-frame');
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
    } catch {
      return this.failAndClose('bad-frame');
    }
    this.#receiveCount += 1;
    this.#receivedBytes += sealed.length;
    return text;
  }

  /** Gnomon's side, after check B passes: the only call that lets the channel seal or open. */
  confirmCheckB(): void {
    if (this.#isClosed) fail('closed');
    if (!this.#awaitingCheckB) fail('wrong-state');
    this.#awaitingCheckB = false;
  }

  private assertOpen(): void {
    if (this.#isClosed) fail('closed');
    if (this.#awaitingCheckB) fail('wrong-state');
  }

  private failAndClose(reason: AppChannelReason): never {
    this.#isClosed = true;
    return fail(reason);
  }
}

/* ── Gnomon's side ────────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Gnomon's side of one connection. answer() takes the app's hello and returns step 2; accept() takes step 3 and
 * returns the channel once the signature, the commit and the point all check out. One object serves one connection.
 */
export class AppServer {
  readonly #identity: AppServerIdentity;
  #ecdh: ReturnType<typeof createECDH> | undefined;
  readonly #serverKeyId: string;
  readonly #pin: string;
  #state: 'new' | 'answered' | 'done' = 'new';
  #hello: AppHello | undefined;
  #serverEphemeral = '';
  #serverPreimage = '';

  constructor(options: AppServerOptions) {
    this.#identity = options.identity;
    this.#ecdh = newEcdh(options.ephemeralPrivateKey);
    // The identity must name its own key: the certificate's pub is the kernel key, and the form matches the key.
    ed25519Key(this.#identity.publicKey);
    const own = this.#identity.publicKey.replace(ED25519_PEM_TAIL, '');
    if ('cert' in this.#identity.server) {
      const reading = readCertificate(this.#identity.server, undefined);
      if (reading.pub.replace(ED25519_PEM_TAIL, '') !== own) fail('bad-identity');
      this.#pin = appCertPin(reading.certKey);
    } else {
      if (this.#identity.server.publicKey.replace(ED25519_PEM_TAIL, '') !== own) fail('bad-identity');
      this.#pin = appKernelPin(appServerKeyId(this.#identity.publicKey));
    }
    this.#serverKeyId = appServerKeyId(this.#identity.publicKey);
  }

  /** Step 2. Throws `no-shared-protocol` or `bad-message` for a hello it cannot answer. */
  answer(helloValue: unknown): AppServerResult {
    if (this.#state !== 'new') fail('wrong-state');
    const h = plainObject(helloValue, ['protocols', 'mode', 'commit']);
    if (!Array.isArray(h.protocols) || h.protocols.length < 1 || h.protocols.length > 8) fail('bad-message');
    const protocols = h.protocols.map(str);
    if (!protocols.every((p) => PROTOCOL_NAME.test(p))) fail('bad-message');
    if (!protocols.includes(APP_PROTOCOL)) fail('no-shared-protocol');
    const mode = h.mode;
    if (typeof mode !== 'string' || !(APP_PAIR_MODES as readonly string[]).includes(mode)) fail('bad-message');
    const commit = str(h.commit);
    canonicalBytes(commit, 32);
    this.#hello = { protocols, mode: mode as AppMode, commit };
    if (this.#ecdh === undefined) fail('wrong-state');
    this.#serverEphemeral = appBase64(new Uint8Array(this.#ecdh.getPublicKey()));
    this.#serverPreimage = appServerPreimage({
      protocol: APP_PROTOCOL,
      offered: protocols,
      mode: this.#hello.mode,
      commit,
      serverEphemeral: this.#serverEphemeral,
      serverKeyId: this.#serverKeyId,
      pin: this.#pin,
    });
    const serverSig = appBase64(this.#identity.sign(Buffer.from(this.#serverPreimage, 'utf8')));
    this.#state = 'answered';
    return { protocol: APP_PROTOCOL, serverEphemeral: this.#serverEphemeral, serverKeyId: this.#serverKeyId, server: this.#identity.server, serverSig };
  }

  /**
   * Step 3. `keyFor` gives the app's registered public key for an appId (auth); pair takes the key from the step. Any
   * failure refuses and closes this object.
   */
  accept(stepValue: unknown, keyFor: (appId: string) => string | undefined): AppAccepted {
    if (this.#state !== 'answered' || this.#hello === undefined) fail('wrong-state');
    const hello = this.#hello;
    try {
      const auth = hello.mode === 'auth';
      const s = plainObject(stepValue, auth ? ['clientEphemeral', 'sig', 'appId'] : ['clientEphemeral', 'sig', 'publicKey']);
      const clientEphemeral = str(s.clientEphemeral);
      const clientRaw = canonicalBytes(clientEphemeral, 65);
      pointKey(clientRaw);
      let subject: string;
      let appPublicKey: string;
      if (auth) {
        subject = str(s.appId);
        if (!APP_ID_PATTERN.test(subject)) fail('bad-message');
        const registered = keyFor(subject);
        if (registered === undefined) fail('unknown-app');
        appPublicKey = registered;
      } else {
        subject = str(s.publicKey);
        canonicalBytes(subject, 65);
        appPublicKey = subject;
      }
      const appKey = pointKey(canonicalBytes(appPublicKey, 65));
      const commit = appCommit(hello.mode, clientEphemeral, subject);
      if (commit !== hello.commit) fail('bad-commit');
      const a = appClientPreimage(hello.mode, this.#serverPreimage, clientEphemeral, subject);
      if (!ecdsaVerify(appKey, Buffer.from(a, 'utf8'), canonicalBytes(s.sig))) fail('bad-client-sig');
      if (this.#ecdh === undefined) fail('wrong-state');
      const shared = this.#ecdh.computeSecret(clientRaw);
      this.#ecdh = undefined; // the ECDH key is used once
      const keys = deriveKeys(shared, a);
      const channel = new AppChannel({
        sendKey: keys.gnomonToApp,
        receiveKey: keys.appToGnomon,
        sendMax: APP_LINE_LIMITS.toApp,
        receiveMax: APP_LINE_LIMITS.toGnomon,
        awaitingCheckB: true,
      });
      this.#state = 'done';
      return { mode: hello.mode, subject, appPublicKey, pairingCode: keys.code, channel };
    } catch (err) {
      this.#state = 'done';
      if (err instanceof AppChannelError) throw err;
      return fail('bad-message');
    }
  }
}

/* ── the app's side ───────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * An app's side of one connection: hello(), then respond(result) on step 2 (it checks Gnomon and returns step 3), then
 * the channel. The app's keychain signs through `sign`, and the key never enters this file.
 */
export class AppClient {
  readonly #options: AppClientOptions;
  #ecdh: ReturnType<typeof createECDH> | undefined;
  readonly #clientEphemeral: string;
  readonly #subject: string;
  readonly #now: () => number;
  readonly #helloMessage: AppHello;
  #state: 'new' | 'helloed' | 'responded' | 'done' = 'new';
  #channelValue: AppChannel | undefined;
  #codeValue: string | undefined;
  #pinValue: string | undefined;

  constructor(options: AppClientOptions) {
    // The private key is used once, to make the ECDH key below; the object keeps no copy of it.
    const { ephemeralPrivateKey: _ephemeral, ...rest } = options;
    void _ephemeral;
    this.#options = rest;
    if (!(APP_PAIR_MODES as readonly string[]).includes(options.mode)) throw new RangeError('mode is auth or pair');
    if (options.mode === 'auth') {
      if (options.appId === undefined || !APP_ID_PATTERN.test(options.appId)) throw new RangeError('auth needs an appId');
      if (options.expectedPin === undefined) throw new RangeError('auth needs the pin stored at pairing');
      this.#subject = options.appId;
    } else {
      if (options.publicKey === undefined) throw new RangeError('pair needs the app public key');
      canonicalBytes(options.publicKey, 65);
      this.#subject = options.publicKey;
    }
    this.#ecdh = newEcdh(options.ephemeralPrivateKey);
    this.#clientEphemeral = appBase64(new Uint8Array(this.#ecdh.getPublicKey()));
    this.#now = options.now ?? Date.now;
    const commit = appCommit(options.mode, this.#clientEphemeral, this.#subject);
    this.#helloMessage = { protocols: [APP_PROTOCOL], mode: options.mode, commit };
  }

  /** Step 1. */
  hello(): AppHello {
    if (this.#state !== 'new') fail('wrong-state');
    this.#state = 'helloed';
    return this.#helloMessage;
  }

  /** The six-digit pairing code. Known once respond() has succeeded. */
  get pairingCode(): string | undefined {
    return this.#codeValue;
  }

  /**
   * The pin Gnomon proved (cert:sha256:... or kernel:...). Known once respond() has succeeded; store it with the app id
   * after the encrypted `paired` notification (design 2.6), and pass it as expectedPin on every later auth.
   */
  get pin(): string | undefined {
    return this.#pinValue;
  }

  /** The channel once respond() has succeeded. */
  get channel(): AppChannel | undefined {
    return this.#channelValue;
  }

  /**
   * Step 2 in, step 3 out. Checks the certificate (signature, pin and expiry), serverKeyId, the point and serverSig.
   * Throws AppChannelError for any refusal. Nothing is sent to Gnomon until this returns.
   */
  respond(resultValue: unknown): AppStep {
    if (this.#state !== 'helloed') fail('wrong-state');
    try {
      const r = plainObject(resultValue, ['protocol', 'serverEphemeral', 'serverKeyId', 'server', 'serverSig']);
      if (r.protocol !== APP_PROTOCOL) fail('no-shared-protocol');
      const serverEphemeral = str(r.serverEphemeral);
      const serverRaw = canonicalBytes(serverEphemeral, 65);
      pointKey(serverRaw);
      const { publicKeyText, pin } = this.verifyIdentity(r.server, str(r.serverKeyId));
      if (this.#options.expectedPin !== undefined && pin !== this.#options.expectedPin) fail('wrong-pin');
      const serverSigBytes = canonicalBytes(r.serverSig, 64);
      const serverPreimage = appServerPreimage({
        protocol: APP_PROTOCOL,
        offered: this.#helloMessage.protocols,
        mode: this.#options.mode,
        commit: this.#helloMessage.commit,
        serverEphemeral,
        serverKeyId: appServerKeyId(publicKeyText),
        pin,
      });
      if (!ed25519Verify(ed25519Key(publicKeyText), Buffer.from(serverPreimage, 'utf8'), serverSigBytes)) fail('bad-server-sig');
      const a = appClientPreimage(this.#options.mode, serverPreimage, this.#clientEphemeral, this.#subject);
      let sigBytes: Uint8Array;
      try {
        sigBytes = this.#options.sign(Buffer.from(a, 'utf8'));
      } catch {
        // the app's keychain refused (locked, cancelled, no key): its own reason, with no detail of the key or the error
        fail('sign-failed');
      }
      // a signer that answers later (a Promise) or with no bytes is the same refusal: an empty signature is never sent
      const signed: unknown = sigBytes;
      if (signed instanceof Promise) {
        signed.catch(() => undefined);
        fail('sign-failed');
      }
      if (!(signed instanceof Uint8Array) || signed.length === 0) fail('sign-failed');
      if (this.#ecdh === undefined) fail('wrong-state');
      const shared = this.#ecdh.computeSecret(serverRaw);
      this.#ecdh = undefined; // the ECDH key is used once
      const keys = deriveKeys(shared, a);
      this.#channelValue = new AppChannel({
        sendKey: keys.appToGnomon,
        receiveKey: keys.gnomonToApp,
        sendMax: APP_LINE_LIMITS.toGnomon,
        receiveMax: APP_LINE_LIMITS.toApp,
      });
      this.#codeValue = keys.code;
      this.#pinValue = pin;
      this.#state = 'responded';
      const sig = appBase64(sigBytes);
      if (this.#options.mode === 'auth') return { clientEphemeral: this.#clientEphemeral, sig, appId: this.#subject };
      return { clientEphemeral: this.#clientEphemeral, sig, publicKey: this.#subject };
    } catch (err) {
      this.#state = 'done';
      if (err instanceof AppChannelError) throw err;
      return fail('bad-message');
    }
  }

  private verifyIdentity(server: unknown, serverKeyId: string): { publicKeyText: string; pin: string } {
    if (typeof server !== 'object' || server === null || Array.isArray(server)) fail('bad-message');
    const keys = Object.keys(server).sort().join(',');
    if (keys === [...APP_SERVER_SHAPES.certificate.keys].sort().join(',')) {
      const shape = server as AppCertificateShape;
      const reading = readCertificate(shape, this.#now());
      const publicKeyText = reading.pub;
      if (serverKeyId !== appServerKeyId(publicKeyText)) fail('bad-server-key-id');
      return { publicKeyText, pin: appCertPin(reading.certKey) };
    }
    if (keys === [...APP_SERVER_SHAPES.development.keys].sort().join(',')) {
      if (this.#options.allowKernelPin !== true) fail('no-certificate');
      const publicKeyText = str((server as AppDevelopmentShape).publicKey);
      if (serverKeyId !== appServerKeyId(publicKeyText)) fail('bad-server-key-id');
      return { publicKeyText, pin: appKernelPin(serverKeyId) };
    }
    return fail('bad-message');
  }
}
