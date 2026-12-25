/**
 * #app-channel (design §5 step 2b, §2.2, §2.3, R5): the handshake and frames of gnomon-app:v1 against the shared vectors
 * (packages/gnomon-app/vectors/app-channel-v1.json), which the Swift side must also pass. Pure: no sockets, no clock
 * but the one each test passes in.
 */
import { createECDH, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign as nodeSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_KEY_INFO, appKernelPin, appServerKeyId } from '@a-company/gnomon-contracts';
import {
  AppChannel,
  AppChannelError,
  AppClient,
  AppServer,
  type AppChannelReason,
  type AppServerIdentity,
  type AppServerShape,
} from '../src/kernel/apps/channel.js';

interface Vectors {
  inputs: {
    now: number;
    appId: string;
    appPublicKey: string;
    clientEphemeralPrivate: string;
    serverEphemeralPrivate: string;
    kernelEd25519Seed: string;
    kernelPublicKeyPem: string;
    certRow: Record<string, unknown>;
    certDomain: string;
    developmentPin: string;
    pin: string;
  };
  auth: VectorRun;
  pair: VectorRun;
  frames: Array<{ direction: string; mode?: string; counter: number; plain: string; line: string }>;
  zeroSecret: { clientEphemeralPrivate: string; sharedSecret: string; hello: { protocols: string[]; mode: 'auth' | 'pair'; commit: string }; result: VectorRun['result']; step: VectorRun['step']; code: string };
  development: { hello: { protocols: string[]; mode: 'auth' | 'pair'; commit: string }; result: VectorRun['result']; step: VectorRun['step']; code: string; expectedPin: string };
  accepted: Array<{ name: string; side: 'client'; mode: 'auth' | 'pair'; input: any; options: any; outcome: 'accepted' }>;
  refusals: Array<{ name: string; side: 'hello' | 'client' | 'server' | 'frame'; mode?: 'auth' | 'pair'; input: any; options?: any; reason: AppChannelReason }>;
}
interface VectorRun {
  hello: { protocols: string[]; mode: 'auth' | 'pair'; commit: string };
  result: { protocol: string; serverEphemeral: string; serverKeyId: string; server: AppServerShape; serverSig: string };
  step: { clientEphemeral: string; sig: string; appId?: string; publicKey?: string };
  code: string;
  serverPreimageS: string;
  clientPreimageA: string;
  salt: string;
  sharedSecret: string;
  keyAppToGnomon: string;
  keyGnomonToApp: string;
  commitCheck: string;
  pin: string;
  serverKeyId: string;
  subject: string;
}

const VECTORS_PATH = new URL('../../gnomon-app/vectors/app-channel-v1.json', import.meta.url);
const V = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as Vectors;
const NOW = V.inputs.now;
const hex = (s: string): Buffer => Buffer.from(s, 'hex');

/** The kernel identity the vectors were made with. */
function identityOf(server: AppServerShape = V.auth.result.server): AppServerIdentity {
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), hex(V.inputs.kernelEd25519Seed)]), format: 'der', type: 'pkcs8' });
  return { publicKey: V.inputs.kernelPublicKeyPem.replace(/\n+$/, ''), server, sign: (m) => nodeSign(null, m, priv) };
}

/** The app's P-256 key, from the scalar in the vectors. */
let appPrivateCache: ReturnType<typeof createPrivateKey> | undefined;
function appPrivate(): ReturnType<typeof createPrivateKey> {
  if (appPrivateCache) return appPrivateCache;
  const scalar = Buffer.from((V as unknown as { inputs: { appPrivateKey: string } }).inputs.appPrivateKey, 'hex');
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  appPrivateCache = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return appPrivateCache;
}
const appSign = (m: Uint8Array): Uint8Array => nodeSign('sha256', m, appPrivate());

function clientFor(run: 'auth' | 'pair', options: { now?: number; expectedPin?: string; allowKernelPin?: boolean } = {}): AppClient {
  return new AppClient({
    mode: run,
    appId: run === 'auth' ? V.inputs.appId : undefined,
    publicKey: run === 'pair' ? V.inputs.appPublicKey : undefined,
    sign: appSign,
    expectedPin: run === 'auth' ? (options.expectedPin ?? V.inputs.pin) : undefined,
    allowKernelPin: options.allowKernelPin,
    now: () => options.now ?? NOW,
    ephemeralPrivateKey: hex(V.inputs.clientEphemeralPrivate),
  });
}

function serverFor(identity: AppServerIdentity = identityOf()): AppServer {
  return new AppServer({ identity, ephemeralPrivateKey: hex(V.inputs.serverEphemeralPrivate) });
}

function reasonOf(fn: () => unknown): AppChannelReason | 'accepted' {
  try {
    fn();
    return 'accepted';
  } catch (err) {
    if (err instanceof AppChannelError) return err.reason;
    throw err;
  }
}

const lookup = (id: string): string | undefined => (id === V.inputs.appId ? V.inputs.appPublicKey : undefined);

describe('#app-channel: the shared vectors', () => {
  for (const mode of ['auth', 'pair'] as const) {
    it(`${mode}: every recorded value comes out byte for byte`, () => {
      const run = V[mode];
      const client = clientFor(mode);
      const hello = client.hello();
      expect(hello).toEqual(run.hello);
      const server = serverFor();
      const result = server.answer(hello);
      expect(result).toEqual(run.result);
      const step = client.respond(result);
      expect(step.clientEphemeral).toBe(run.step.clientEphemeral);
      expect(client.pairingCode).toBe(run.code);
      expect(client.pin).toBe(run.pin);
      const accepted = server.accept(step, lookup);
      expect(accepted.pairingCode).toBe(run.code);
      expect(accepted.subject).toBe(run.subject);
      expect(accepted.mode).toBe(mode);
    });

    it(`${mode}: the layout values agree with the recorded ones`, () => {
      const run = V[mode];
      expect(run.commitCheck).toBe(run.hello.commit);
      expect(run.serverKeyId).toBe(appServerKeyId(V.inputs.kernelPublicKeyPem));
      expect(run.pin).toBe(V.inputs.pin);
      expect(createHash('sha256').update(run.clientPreimageA, 'utf8').digest('hex')).toBe(run.salt);
      expect(APP_KEY_INFO.appToGnomon).toBe('gnomon:app-keys:v1\napp-to-gnomon');
      expect(hex(run.sharedSecret).length).toBe(32);
    });
  }

  it('the recorded frames open on the other side and seal to the same lines', () => {
    for (const f of V.frames) {
      const run = f.mode === 'pair' ? V.pair : V.auth;
      const toApp = f.direction === 'gnomon-to-app';
      // a direction uses one key: the sender seals with it, the receiver opens with the same one
      const key = hex(toApp ? run.keyGnomonToApp : run.keyAppToGnomon);
      const sender = new AppChannel({ sendKey: key, receiveKey: Buffer.alloc(32), sendMax: 1 << 20, receiveMax: 1 << 20 });
      const receiver = new AppChannel({ sendKey: Buffer.alloc(32), receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20 });
      // advance the sender to the recorded counter, then seal the recorded plaintext
      for (let i = 0; i < f.counter; i++) sender.seal('skip');
      expect(sender.seal(f.plain)).toBe(f.line);
      // the receiver must read frames in order: earlier ones first
      const sameDirection = V.frames.filter((x) => x.direction === f.direction && (x.mode ?? 'auth') === (f.mode ?? 'auth'));
      for (const earlier of sameDirection.filter((x) => x.counter < f.counter)) receiver.open(earlier.line.slice(0, -1));
      expect(receiver.open(f.line.slice(0, -1))).toBe(f.plain);
    }
  });
});

describe('#app-channel: every recorded refusal gives its reason', () => {
  for (const r of V.refusals) {
    it(r.name, () => {
      if (r.side === 'hello') {
        expect(reasonOf(() => serverFor().answer(r.input))).toBe(r.reason);
      } else if (r.side === 'client') {
        const client = clientFor(r.mode!, r.options ?? {});
        client.hello();
        expect(reasonOf(() => client.respond(r.input))).toBe(r.reason);
      } else if (r.side === 'server') {
        const server = serverFor();
        server.answer(V[r.mode!].hello);
        expect(reasonOf(() => server.accept(r.input, lookup))).toBe(r.reason);
      } else {
        const d = r.input.direction as string;
        const toApp = d === 'gnomon-to-app';
        const receiver = new AppChannel({
          sendKey: hex(toApp ? V.auth.keyAppToGnomon : V.auth.keyGnomonToApp),
          receiveKey: hex(toApp ? V.auth.keyGnomonToApp : V.auth.keyAppToGnomon),
          sendMax: 1 << 20,
          receiveMax: 1 << 22,
        });
        let got: AppChannelReason | 'accepted' = 'accepted';
        for (const line of r.input.lines as string[]) {
          got = reasonOf(() => receiver.open(line));
          if (got !== 'accepted') break;
        }
        expect(got).toBe(r.reason);
      }
    });
  }
});

describe('#app-channel: a changed bit anywhere is refused', () => {
  const result = V.auth.result as unknown as Record<string, unknown>;
  const flip = (b64: string, bit: number): string => {
    const b = Buffer.from(b64, 'base64');
    b[bit >> 3]! ^= 1 << (bit & 7);
    return b.toString('base64');
  };
  const sweep = (text: string, make: (t: string) => unknown, run: (m: unknown) => AppChannelReason | 'accepted'): void => {
    const bits = Buffer.from(text, 'base64').length * 8;
    for (let bit = 0; bit < bits; bit++) {
      expect(run(make(flip(text, bit)))).not.toBe('accepted');
    }
  };

  it('every bit of serverEphemeral, serverSig, certificate, certKey and cert sig', () => {
    const server = V.auth.result.server as { cert: string; sig: string; certKey: string };
    const withServer = (patch: Record<string, string>): unknown => ({ ...result, server: { ...server, ...patch } });
    sweep(V.auth.result.serverEphemeral, (t) => ({ ...result, serverEphemeral: t }), (m) => reasonOf(() => clientFor('auth').respond(m)));
    sweep(V.auth.result.serverSig, (t) => ({ ...result, serverSig: t }), (m) => reasonOf(() => clientFor('auth').respond(m)));
    sweep(server.cert, (t) => withServer({ cert: t }), (m) => reasonOf(() => clientFor('auth').respond(m)));
    sweep(server.certKey, (t) => withServer({ certKey: t }), (m) => reasonOf(() => clientFor('auth').respond(m)));
    sweep(server.sig, (t) => withServer({ sig: t }), (m) => reasonOf(() => clientFor('auth').respond(m)));
  });

  it('every bit of the app step and of the first frame', () => {
    const step = V.auth.step as { clientEphemeral: string; sig: string; appId: string };
    sweep(step.clientEphemeral, (t) => ({ ...step, clientEphemeral: t }), (m) => {
      const s = serverFor();
      s.answer(V.auth.hello);
      return reasonOf(() => s.accept(m, lookup));
    });
    sweep(step.sig, (t) => ({ ...step, sig: t }), (m) => {
      const s = serverFor();
      s.answer(V.auth.hello);
      return reasonOf(() => s.accept(m, lookup));
    });
    const line = V.frames[0]!.line.slice(0, -1);
    sweep(line, (t) => t, (t) => {
      const receiver = new AppChannel({ sendKey: Buffer.alloc(32), receiveKey: hex(V.auth.keyGnomonToApp), sendMax: 1 << 20, receiveMax: 1 << 22 });
      return reasonOf(() => receiver.open(t as string));
    });
  });
});

describe('#app-channel: the handshake in one process', () => {
  for (const mode of ['auth', 'pair'] as const) {
    it(`${mode}: both sides agree, then frames go both ways`, () => {
      const client = new AppClient({
        mode,
        appId: mode === 'auth' ? V.inputs.appId : undefined,
        publicKey: mode === 'pair' ? V.inputs.appPublicKey : undefined,
        sign: appSign,
        expectedPin: mode === 'auth' ? V.inputs.pin : undefined,
        now: () => NOW,
      });
      const server = new AppServer({ identity: identityOf() });
      const step = client.respond(server.answer(client.hello()));
      const accepted = server.accept(step, lookup);
      expect(client.pairingCode).toBe(accepted.pairingCode);
      expect(client.pairingCode).toMatch(/^\d{6}$/);
      // check B is the socket's: until it passes, the channel refuses to seal or open
      expect(reasonOf(() => accepted.channel.seal('x'))).toBe('wrong-state');
      accepted.channel.confirmCheckB();
      const toApp = accepted.channel.seal('{"state":"waiting"}');
      expect(client.channel!.open(toApp.slice(0, -1))).toBe('{"state":"waiting"}');
      const toGnomon = client.channel!.seal('{"show":"s_x"}');
      expect(accepted.channel.open(toGnomon.slice(0, -1))).toBe('{"show":"s_x"}');
    });
  }

  it('a relay in the middle of pairing gives different codes on the two sides', () => {
    // The relay is a pairing app toward Gnomon (its own key) and a server toward the app (its own kernel identity).
    const relayKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = relayKey.publicKey.export({ type: 'spki', format: 'der' });
    const relayPoint = Buffer.from(spki.subarray(spki.length - 65)).toString('base64');
    const relayApp = new AppClient({ mode: 'pair', publicKey: relayPoint, sign: (m) => nodeSign('sha256', m, relayKey.privateKey), now: () => NOW });
    const gnomon = new AppServer({ identity: identityOf() });
    const gnomonCode = gnomon.accept(relayApp.respond(gnomon.answer(relayApp.hello())), () => undefined).pairingCode;
    // The app, which talks to the relay as if it were Gnomon, with the relay's identity pinned by the opt-in.
    const fake = new AppServer({ identity: identityOf({ publicKey: V.inputs.kernelPublicKeyPem.replace(/\n+$/, '') } as AppServerShape) });
    const appSide = new AppClient({ mode: 'pair', publicKey: V.inputs.appPublicKey, sign: appSign, allowKernelPin: true, now: () => NOW });
    const appStep = appSide.respond(fake.answer(appSide.hello()));
    const relayCode = fake.accept(appStep, () => undefined).pairingCode;
    expect(appSide.pairingCode).toBe(relayCode);
    expect(appSide.pairingCode).not.toBe(gnomonCode);
  });
});

describe('#app-channel: the secret, the certificate and the development form', () => {
  it('a shared secret that starts with a zero byte still completes the handshake', () => {
    // Find a client scalar whose shared secret with the vectors' server key starts with 0.
    const serverPub = createECDH('prime256v1');
    serverPub.setPrivateKey(hex(V.inputs.serverEphemeralPrivate));
    const serverPoint = serverPub.getPublicKey();
    let scalar: Buffer | undefined;
    for (let i = 0; i < 20000 && !scalar; i++) {
      const c = createECDH('prime256v1');
      c.generateKeys();
      if (c.computeSecret(serverPoint)[0] === 0) scalar = Buffer.from(c.getPrivateKey());
    }
    expect(scalar).toBeDefined();
    const client = new AppClient({ mode: 'pair', publicKey: V.inputs.appPublicKey, sign: appSign, now: () => NOW, ephemeralPrivateKey: scalar });
    const server = serverFor();
    const step = client.respond(server.answer(client.hello()));
    const accepted = server.accept(step, lookup);
    expect(accepted.pairingCode).toBe(client.pairingCode);
  });

  it('a certificate is valid until its expiry, and not after', () => {
    const expires = Date.parse(V.inputs.certRow.expiresAt as string);
    const before = clientFor('auth', { now: expires - 1 });
    before.hello();
    expect(reasonOf(() => before.respond(V.auth.result))).toBe('accepted');
    const after = clientFor('auth', { now: expires });
    after.hello();
    expect(reasonOf(() => after.respond(V.auth.result))).toBe('expired');
  });

  it('the development form works only with the opt-in, and pins the kernel key', () => {
    const dev = identityOf({ publicKey: V.inputs.kernelPublicKeyPem.replace(/\n+$/, '') });
    const refused = clientFor('auth', { expectedPin: V.inputs.developmentPin });
    const serverA = serverFor(dev);
    expect(reasonOf(() => refused.respond(serverA.answer(refused.hello())))).toBe('no-certificate');
    const ok = clientFor('auth', { expectedPin: V.inputs.developmentPin, allowKernelPin: true });
    const server = serverFor(dev);
    const step = ok.respond(server.answer(ok.hello()));
    expect(server.accept(step, lookup).pairingCode).toBe(ok.pairingCode);
    expect(appKernelPin(appServerKeyId(V.inputs.kernelPublicKeyPem))).toBe(V.inputs.developmentPin);
  });

  it('the server refuses an identity whose certificate names another key', () => {
    const other = identityOf();
    expect(() => new AppServer({ identity: { ...other, publicKey: 'x' } })).toThrow(AppChannelError);
    const otherKey = V.inputs.kernelPublicKeyPem.replace(/\n+$/, '').replace(/[A-Za-z]/, (c) => (c === 'A' ? 'B' : 'A'));
    expect(() => new AppServer({ identity: { ...other, publicKey: otherKey } })).toThrow(AppChannelError);
  });
});

describe('#app-channel: the hello and the frames refuse and then stop', () => {
  it('a hello without our protocol, or with a bad mode or commit', () => {
    const s = serverFor();
    expect(reasonOf(() => s.answer({ protocols: ['gnomon-app:v9'], mode: 'auth', commit: V.auth.hello.commit }))).toBe('no-shared-protocol');
    expect(reasonOf(() => serverFor().answer({ protocols: ['gnomon-app:v1'], mode: 'sign', commit: V.auth.hello.commit }))).toBe('bad-message');
    expect(reasonOf(() => serverFor().answer({ protocols: ['gnomon-app:v1'], mode: 'auth', commit: 'AAAA' }))).toBe('bad-message');
  });

  it('a refused server step closes the object: a second step is wrong-state', () => {
    const s = serverFor();
    s.answer(V.auth.hello);
    expect(reasonOf(() => s.accept({ ...V.auth.step, sig: 'AAAA' }, lookup))).toBe('bad-client-sig');
    expect(reasonOf(() => s.accept(V.auth.step, lookup))).toBe('wrong-state');
  });

  it('a refused frame closes the channel: nothing more is opened or sealed', () => {
    const ch = new AppChannel({ sendKey: Buffer.alloc(32), receiveKey: hex(V.auth.keyGnomonToApp), sendMax: 1 << 20, receiveMax: 1 << 22 });
    const line = V.frames[0]!.line.slice(0, -1);
    expect(reasonOf(() => ch.open(line.replace(/A/, 'B')))).toBe('bad-frame');
    expect(ch.closed).toBe(true);
    expect(reasonOf(() => ch.open(line))).toBe('closed');
    expect(reasonOf(() => ch.seal('x'))).toBe('closed');
  });

  it('a skipped frame is refused at once: the counter moved on only on success', () => {
    const sender = new AppChannel({ sendKey: hex(V.auth.keyGnomonToApp), receiveKey: Buffer.alloc(32), sendMax: 1 << 20, receiveMax: 1 << 20 });
    const first = sender.seal('one');
    const second = sender.seal('two');
    const receiver = new AppChannel({ sendKey: Buffer.alloc(32), receiveKey: hex(V.auth.keyGnomonToApp), sendMax: 1 << 20, receiveMax: 1 << 20 });
    expect(reasonOf(() => receiver.open(second.slice(0, -1)))).toBe('bad-frame');
    expect(receiver.closed).toBe(true);
    void first;
  });

  it('the frame limit closes the channel', () => {
    const key = randomBytes(32);
    const sender = new AppChannel({ sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20, maxFrames: 2 });
    sender.seal('a');
    sender.seal('b');
    expect(reasonOf(() => sender.seal('c'))).toBe('exhausted');
    expect(sender.closed).toBe(true);
  });

  it('a line over the peer limit is refused before it is opened', () => {
    const key = randomBytes(32);
    const sender = new AppChannel({ sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20 });
    const line = sender.seal('x'.repeat(500));
    const small = new AppChannel({ sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 64 });
    expect(reasonOf(() => small.open(line.slice(0, -1)))).toBe('too-long');
    const tight = new AppChannel({ sendKey: key, receiveKey: key, sendMax: 16, receiveMax: 1 << 20 });
    expect(reasonOf(() => tight.seal('x'.repeat(500)))).toBe('too-long');
  });
});

describe('#app-channel: check B gates the channel, keys stay private', () => {
  it('a channel awaiting check B refuses to open a frame until confirmCheckB()', () => {
    const client = new AppClient({ mode: 'pair', publicKey: V.inputs.appPublicKey, sign: appSign, now: () => NOW });
    const server = serverFor();
    const step = client.respond(server.answer(client.hello()));
    const accepted = server.accept(step, lookup);
    const line = client.channel!.seal('{"state":"waiting"}');
    expect(reasonOf(() => accepted.channel.open(line.slice(0, -1)))).toBe('wrong-state');
    accepted.channel.confirmCheckB();
    expect(accepted.channel.open(line.slice(0, -1))).toBe('{"state":"waiting"}');
    expect(reasonOf(() => accepted.channel.confirmCheckB())).toBe('wrong-state');
  });

  it('serialising a client, a server or a channel shows no key', () => {
    const client = clientFor('auth');
    client.hello();
    const server = serverFor();
    const step = client.respond(server.answer(V.auth.hello));
    const accepted = server.accept(step, lookup);
    const secrets = [V.inputs.clientEphemeralPrivate, V.inputs.serverEphemeralPrivate, V.auth.keyAppToGnomon, V.auth.keyGnomonToApp, V.inputs.kernelEd25519Seed];
    for (const value of [client, server, accepted.channel, JSON.stringify(client), JSON.stringify(server), JSON.stringify(accepted.channel), String(client)]) {
      const text = typeof value === 'string' ? value : JSON.stringify(value) + ' ' + String(value);
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });

  it('an AppClient is one connection: a second hello is refused, and so is a second respond', () => {
    const client = clientFor('auth');
    client.hello();
    expect(reasonOf(() => client.hello())).toBe('wrong-state');
    const server = serverFor();
    client.respond(server.answer(V.auth.hello));
    expect(reasonOf(() => client.respond(V.auth.result))).toBe('wrong-state');
  });

  it('a protocol name that is not name:vN is refused', () => {
    expect(reasonOf(() => serverFor().answer({ ...V.auth.hello, protocols: ['gnomon app:v1'] }))).toBe('bad-message');
    expect(reasonOf(() => serverFor().answer({ ...V.auth.hello, protocols: ['gnomon-app:one'] }))).toBe('bad-message');
  });
});

describe('#app-channel: the four cases of C7', () => {
  it('the recorded accepted cases are accepted (boundary expiry and the development form)', () => {
    expect(V.accepted.length).toBeGreaterThanOrEqual(2);
    for (const a of V.accepted) {
      const client = clientFor(a.mode, a.options);
      client.hello();
      expect(reasonOf(() => client.respond(a.input)), a.name).toBe('accepted');
    }
  });

  it('a full pair handshake whose shared secret starts with a zero byte completes, with the recorded code', () => {
    const z = V.zeroSecret;
    expect(z.sharedSecret.slice(0, 2)).toBe('00');
    const client = new AppClient({ mode: 'pair', publicKey: V.inputs.appPublicKey, sign: appSign, now: () => NOW, ephemeralPrivateKey: hex(z.clientEphemeralPrivate) });
    const server = serverFor();
    expect(server.answer(client.hello())).toEqual(z.result);
    const step = client.respond(z.result);
    expect(step.clientEphemeral).toBe(z.step.clientEphemeral); // the sig is randomised: verified by the server below
    expect(client.pairingCode).toBe(z.code);
    expect(server.accept(step, lookup).pairingCode).toBe(z.code);
  });

  it('a pair step whose clientEphemeral is not the hello commit is refused', () => {
    const server = serverFor();
    server.answer(V.pair.hello);
    // the recorded pair step with its ephemeral swapped for one the hello did not commit to
    const stranger = createECDH('prime256v1');
    stranger.generateKeys();
    const swapped = { clientEphemeral: stranger.getPublicKey().toString('base64'), publicKey: V.inputs.appPublicKey, sig: (V.pair.step as { sig: string }).sig };
    expect(reasonOf(() => server.accept(swapped, lookup))).toBe('bad-commit');
  });

  it('a successful development handshake: a bare kernel key with the opt-in, with the recorded result and code', () => {
    const d = V.development;
    const dev = identityOf({ publicKey: V.inputs.kernelPublicKeyPem.replace(/\n+$/, '') });
    const server = serverFor(dev);
    expect(server.answer(d.hello)).toEqual(d.result);
    const client = clientFor('auth', { expectedPin: d.expectedPin, allowKernelPin: true });
    client.hello();
    expect(client.respond(d.result).clientEphemeral).toBe(d.step.clientEphemeral);
    expect(client.pairingCode).toBe(d.code);
    expect(client.pin).toBe(d.expectedPin);
  });
});

describe('#app-channel: a keychain that refuses to sign is its own reason (review kit minor)', () => {
  it('a sign() that throws is sign-failed, not bad-message, and the message names no key', () => {
    const client = new AppClient({
      mode: 'auth',
      appId: V.inputs.appId,
      sign: () => {
        throw new Error('the keychain item is locked: key 0xDEADBEEF');
      },
      expectedPin: V.inputs.pin,
      now: () => NOW,
      ephemeralPrivateKey: hex(V.inputs.clientEphemeralPrivate),
    });
    const result = serverFor().answer(client.hello());
    let thrown: unknown;
    try {
      client.respond(result);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppChannelError);
    expect((thrown as AppChannelError).reason).toBe('sign-failed');
    expect(String((thrown as Error).message)).not.toMatch(/DEADBEEF|locked/);
  });

  it('a sign() that answers with a Promise, or with no bytes, is sign-failed too: no empty signature is sent (review kit minor)', () => {
    for (const sign of [() => Promise.resolve(new Uint8Array(64)), () => new Uint8Array(0)]) {
      const client = new AppClient({
        mode: 'auth',
        appId: V.inputs.appId,
        sign: sign as never,
        expectedPin: V.inputs.pin,
        now: () => NOW,
        ephemeralPrivateKey: hex(V.inputs.clientEphemeralPrivate),
      });
      const result = serverFor().answer(client.hello());
      let thrown: unknown;
      try {
        client.respond(result);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(AppChannelError);
      expect((thrown as AppChannelError).reason).toBe('sign-failed');
    }
  });
});
