/**
 * gnomon-app-replay: plays a fixture to an app over the real encrypted handshake, as Gnomon would. It makes throwaway
 * keys (an Ed25519 kernel key, a P-256 certificate key and a 24-hour certificate), so nothing it sends is signed by a
 * real Gnomon. It listens on the socket path you give it and never touches ~/.gnomon.
 *
 *   gnomon-app-replay --socket <path> --fixture <file.json> [--seed <text>]
 *
 * Every line it writes is encoded by the protocol's own encoders (#app-protocol), so a fixture that the encoders refuse
 * is refused here too. Exit status 1 for a usage or fixture problem; otherwise it runs until SIGINT or SIGTERM.
 */
import { existsSync, readFileSync, realpathSync, rmSync, chmodSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createECDH, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as nodeSign, type KeyObject } from 'node:crypto';
import { appCertPin, appKernelPin, appServerKeyId } from '@a-company/gnomon-contracts';
import {
  AppChannel,
  AppChannelError,
  AppProtocolError,
  AppServer,
  encodeError,
  encodeNotification,
  encodeResult,
  parseRequest,
  type AppErrorData,
  type AppNotificationMethod,
  type AppRequest,
  type AppRequestMethod,
  type AppServerIdentity,
  type AppServerShape,
} from './index.js';

/** One step of a fixture, in the order the replay plays it. */
export type ReplayFrame =
  | { readonly reply: { readonly method: Exclude<AppRequestMethod, 'hello'>; readonly result: Record<string, unknown> } }
  | { readonly notify: { readonly method: AppNotificationMethod; readonly params: Record<string, unknown> } }
  | { readonly error: AppErrorData; readonly to: 'hello' | 'step' | 'answer' | 'next' };

export interface ReplayFixture {
  readonly situation: string;
  readonly description: string;
  readonly handshake: 'auth' | 'pair';
  readonly appId?: string;
  readonly appPublicKey?: string;
  readonly frames: readonly ReplayFrame[];
  /** keep: stay open after the frames; close: close; crash: destroy without a word. */
  readonly after: 'keep' | 'close' | 'crash';
}

/**
 * Throwaway kernel identity: a new Ed25519 key, and a P-256 certificate over its key, valid for 24 hours. With a seed
 * (tests only) the keys are derived from it, so a second process can compute the same pin; they are still throwaway.
 */
export function throwawayIdentity(now: number = Date.now(), seed?: string): AppServerIdentity {
  const seeded = (label: string): Buffer => createHash('sha256').update(`gnomon-app replay ${label} ${seed ?? ''}`).digest();
  const kernel = seed === undefined ? generateKeyPairSync('ed25519') : ed25519Pair(seeded('kernel'));
  const kernelPublic = kernel.publicKey;
  const kernelPrivate = kernel.privateKey;
  const pem = kernelPublic.export({ type: 'spki', format: 'pem' }).toString().replace(/\n+$/, '');
  const certKeys = seed === undefined ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : p256Keys(seeded('cert'));
  const certPoint = certKeys.publicKey.export({ type: 'spki', format: 'der' });
  const row = {
    boot: 'replay',
    callerCdhash: '0'.repeat(40),
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    issuedAt: new Date(now).toISOString(),
    kernelKeyId: `sha256:${'0'.repeat(64)}`,
    logId: 'replay',
    pid: 1,
    pidVersion: 1,
    pub: pem,
    schemaVersion: 'gnomon-kernel-cert:v1',
    startedAt: new Date(now).toISOString(),
  };
  const canonical = `{${Object.keys(row)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${JSON.stringify((row as Record<string, unknown>)[k])}`)
    .join(',')}}`;
  const signed = Buffer.from(`gnomon:kernel-cert:v1\n${canonical}`, 'utf8');
  const server: AppServerShape = {
    cert: signed.toString('base64'),
    sig: nodeSign('sha256', signed, certKeys.privateKey).toString('base64'),
    certKey: certPoint.subarray(certPoint.length - 65).toString('base64'),
  };
  return { publicKey: pem, server, sign: (m) => nodeSign(null, m, kernelPrivate) };
}

/** An Ed25519 key pair from a 32-byte seed. */
function ed25519Pair(seed: Buffer): { publicKey: KeyObject; privateKey: KeyObject } {
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  return { publicKey: createPublicKey(privateKey), privateKey };
}

/** A P-256 key pair from a 32-byte seed (the scalar is the digest, reduced by the curve library). */
function p256Keys(scalar: Buffer): { publicKey: KeyObject; privateKey: KeyObject } {
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  const privateKey = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return { publicKey: createPublicKey(privateKey), privateKey };
}

function parseArgs(argv: string[]): { socket: string; fixture: string; seed?: string } | string {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const socket = get('--socket');
  const fixture = get('--fixture');
  if (!socket || !fixture) return 'usage: gnomon-app-replay --socket <path> --fixture <file.json> [--seed <text>]';
  const seed = get('--seed');
  return seed === undefined ? { socket, fixture } : { socket, fixture, seed };
}

/**
 * The real path of `p`: the deepest existing ancestor resolved (symlinks and letter case as the file system has them),
 * then the rest appended. A path that names ~/.gnomon through a symlink or another case is the same path.
 */
export function realPathOf(p: string): string {
  const abs = path.resolve(p);
  let existing = abs;
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  return path.join(realpathSync.native(existing), ...rest);
}

/** A socket path under the real Gnomon home is refused (compared resolved and case-insensitively), and so is one that exists. */
export function checkSocketPath(socket: string): string | undefined {
  const real = realPathOf(socket).toLowerCase();
  const home = realPathOf(path.join(homedir(), '.gnomon')).toLowerCase();
  if (real === home || real.startsWith(home + path.sep)) return 'the replay never uses ~/.gnomon';
  if (existsSync(path.resolve(socket))) return `${path.resolve(socket)} already exists`;
  return undefined;
}

/**
 * The pin an app stores for this identity: cert:sha256: of the certificate key, or kernel: without one. The replay prints
 * it when it listens, so an app that pins it can sign in to the replay.
 */
export function replayPin(identity: AppServerIdentity): string {
  return 'cert' in identity.server ? appCertPin(Buffer.from(identity.server.certKey, 'base64')) : appKernelPin(appServerKeyId(identity.publicKey));
}

/**
 * Checks each fixture step by encoding it: the protocol's encoders are the judge. Returns the fixture or the problems.
 * A plain error that answers hello or step 3 (`to`) is the first frame only: before step 4 nothing else can come.
 */
export function loadFixture(file: string): ReplayFixture | string {
  const fixture = JSON.parse(readFileSync(file, 'utf8')) as ReplayFixture;
  if (fixture.handshake !== 'auth' && fixture.handshake !== 'pair') return 'fixture.handshake is auth or pair';
  const problems: string[] = [];
  fixture.frames.forEach((f, i) => {
    if ('error' in f && (f.to === 'hello' || f.to === 'step' || f.to === 'answer') && i !== 0) problems.push(`frames[${i}]: a ${f.to} error is the first frame only`);
    try {
      if ('reply' in f) encodeResult(1, f.reply.method, f.reply.result);
      else if ('notify' in f) encodeNotification(f.notify.method, f.notify.params);
      else encodeError(1, f.error);
    } catch (err) {
      problems.push(`frames[${i}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return problems.length > 0 ? problems.join('\n') : fixture;
}

/** One connection: the handshake, then the frames in order. */
function play(conn: Socket, fixture: ReplayFixture, identity: AppServerIdentity): void {
  const lines = readline.createInterface({ input: conn });
  const queued: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  lines.on('line', (line) => {
    const w = waiting.shift();
    if (w) w(line);
    else queued.push(line);
  });
  const nextLine = (): Promise<string> => (queued.length > 0 ? Promise.resolve(queued.shift()!) : new Promise((resolve) => waiting.push(resolve)));
  const write = (line: string): void => {
    conn.write(`${line}\n`);
  };
  const refuse = (id: AppRequest['id'] | null, data: AppErrorData): void => {
    write(encodeError(id, data));
    conn.end();
  };

  void (async () => {
    const server = new AppServer({ identity });
    const first = fixture.frames[0];
    const helloRequest = parseRequest(await nextLine());
    if (helloRequest.method !== 'hello') return refuse(helloRequest.id, { code: 'BAD_REQUEST', reason: 'refused', next: 'none' });
    if (first && 'error' in first && first.to === 'hello') return refuse(helloRequest.id, first.error);
    write(encodeResult(helloRequest.id, 'hello', server.answer(helloRequest.params) as unknown as Record<string, unknown>));

    const stepRequest = parseRequest(await nextLine());
    if (stepRequest.method !== 'auth' && stepRequest.method !== 'pair') return refuse(stepRequest.id, { code: 'BAD_REQUEST', reason: 'refused', next: 'none' });
    // a plain error in answer to step 3 (an app Gnomon does not know, say): plain, and the connection ends
    if (first && 'error' in first && first.to === 'step') return refuse(stepRequest.id, first.error);
    const accepted = server.accept(stepRequest.params as never, (id) => (id === fixture.appId ? fixture.appPublicKey : undefined));
    const channel: AppChannel = accepted.channel;
    channel.confirmCheckB(); // the replay stands in for check B: it has nothing to check, and says so
    const sendSealed = (envelope: string): void => write(channel.seal(envelope).slice(0, -1));

    // The next request of a method on the encrypted channel: the app's view or show.
    const nextRequest = async (method: AppRequestMethod): Promise<AppRequest> => {
      const request = parseRequest(channel.open(await nextLine()));
      if (request.method !== method) throw new AppProtocolError('unknown-method');
      return request;
    };

    let stepAnswered = false;
    for (const frame of fixture.frames) {
      if ('error' in frame && (frame.to === 'hello' || frame.to === 'step')) continue;
      if ('reply' in frame) {
        if (frame.reply.method === 'auth' || frame.reply.method === 'pair') {
          if (stepAnswered) continue;
          stepAnswered = true;
          sendSealed(encodeResult(stepRequest.id, stepRequest.method, frame.reply.result));
        } else {
          const request = await nextRequest(frame.reply.method);
          sendSealed(encodeResult(request.id, request.method, frame.reply.result));
        }
      } else if ('notify' in frame) {
        sendSealed(encodeNotification(frame.notify.method, frame.notify.params));
      } else if (frame.to === 'answer') {
        // an encrypted error in answer to step 3 (after check B): identity-changed, development-off
        sendSealed(encodeError(stepRequest.id, frame.error));
      } else {
        const request = parseRequest(channel.open(await nextLine()));
        sendSealed(encodeError(request.id, frame.error));
      }
    }
    if (fixture.after === 'close') conn.end();
    if (fixture.after === 'crash') conn.destroy();
  })().catch((err: unknown) => {
    const reason = err instanceof AppChannelError || err instanceof AppProtocolError ? err.reason : 'bad-message';
    process.stdout.write(`refused: ${reason}\n`);
    conn.destroy();
  });
}

function serve(socket: string, fixture: ReplayFixture, identity: AppServerIdentity): void {
  const server = createServer((conn: Socket) => {
    conn.on('error', () => undefined);
    play(conn, fixture, identity);
  });
  server.listen(socket, () => {
    chmodSync(socket, 0o600);
    // the pin an app stores, and the app it expects: a developer copies these to the app under test (README, "The replay")
    process.stdout.write(`listening on ${socket} for ${fixture.situation}\npin ${replayPin(identity)}\napp ${fixture.appId ?? '(none)'}\n`);
  });
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    process.stderr.write(`${args}\n`);
    return 1;
  }
  const bad = checkSocketPath(args.socket);
  if (bad) {
    process.stderr.write(`${bad}\n`);
    return 1;
  }
  const loaded = loadFixture(args.fixture);
  if (typeof loaded === 'string') {
    process.stderr.write(`${loaded}\n`);
    return 1;
  }
  serve(args.socket, loaded, throwawayIdentity(Date.now(), args.seed));
  const cleanup = (): void => {
    if (existsSync(args.socket)) rmSync(args.socket);
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  return 0;
}

/**
 * Run when executed as the command, not when imported by tests. npm links the bin to dist/replay.js, so argv[1] is the
 * link's path, not this file's: both are resolved to their real paths before they are compared (M2).
 */
function runAsCommand(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (runAsCommand()) {
  const code = main(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
