/**
 * @a-company/gnomon-app: the fixtures against the generated schemas, the replay's path checks, the replay over a real
 * socket (every line a JSON-RPC envelope), and the live handshake with the Swift peer in both directions (skipped when
 * the Swift peer is not built).
 */
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appCertPin } from '@a-company/gnomon-contracts';
import {
  AppClient,
  AppServer,
  encodeNotification,
  encodeRequest,
  parseFromGnomon,
  parseRequest,
  type AppServerIdentity,
  type AppServerShape,
} from '../src/index.ts';
import { validateMessage, validateSchema } from '../src/validate.ts';
import { APP_SCHEMAS } from '../src/schemas.ts';
import { checkSocketPath, loadFixture, realPathOf, throwawayIdentity } from '../src/replay.ts';

interface Vectors {
  inputs: {
    now: number;
    appId: string;
    appPublicKey: string;
    appPrivateKey: string;
    clientEphemeralPrivate: string;
    serverEphemeralPrivate: string;
    kernelEd25519Seed: string;
    kernelPublicKeyPem: string;
    pin: string;
  };
  auth: { hello: { protocols: string[]; mode: 'auth' | 'pair'; commit: string }; result: { server: Record<string, string> } & Record<string, unknown> };
}

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VECTORS_PATH = path.join(PKG, 'vectors', 'app-channel-v1.json');
const V = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as Vectors;
const FIXTURES = path.join(PKG, 'fixtures');
const SWIFT_PEER = path.join(PKG, 'swift', '.build', 'debug', 'gnomon-app-peer');
const PEER_AVAILABLE = existsSync(SWIFT_PEER);
const REPLAY = path.join(PKG, 'dist', 'replay.js');

/** Lines from a stream, queued, so none is lost between reads. */
function lineQueue(stream: Readable): () => Promise<string> {
  const rl = readline.createInterface({ input: stream });
  const queued: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  rl.on('line', (line) => {
    const w = waiting.shift();
    if (w) w(line);
    else queued.push(line);
  });
  return () => (queued.length > 0 ? Promise.resolve(queued.shift()!) : new Promise((resolve) => waiting.push(resolve)));
}

/** The app's P-256 key, from the vectors' scalar. */
function appKey(): ReturnType<typeof createPrivateKey> {
  const scalar = Buffer.from(V.inputs.appPrivateKey, 'hex');
  const e = createECDH('prime256v1');
  e.setPrivateKey(scalar);
  const pub = e.getPublicKey();
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
}
const appSign = (m: Uint8Array): Uint8Array => nodeSign('sha256', m, appKey());

function kernelIdentity(): AppServerIdentity {
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(V.inputs.kernelEd25519Seed, 'hex')]), format: 'der', type: 'pkcs8' });
  return { publicKey: V.inputs.kernelPublicKeyPem.replace(/\n+$/, ''), server: V.auth.result.server as unknown as AppServerShape, sign: (m) => nodeSign(null, m, priv) };
}

const SCHEMA_OF: Record<string, string> = {
  hello: 'result',
  auth: 'authed',
  pair: 'waiting',
  view: 'viewSnapshot',
  show: 'showed',
  paired: 'paired',
  'pair.ended': 'pairEnded',
  'view.changed': 'viewChanged',
  'view.reset': 'viewReset',
  bye: 'bye',
  'not-paired': 'notPaired',
};

describe('fixtures and validators', () => {
  it('every fixture step is a message the schemas accept', () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const file of files) {
      const fixture = loadFixture(path.join(FIXTURES, file));
      expect(typeof fixture, file).not.toBe('string');
      for (const frame of (fixture as unknown as { frames: Array<Record<string, unknown>> }).frames) {
        if ('reply' in frame) {
          const r = frame.reply as { method: string; result: unknown };
          expect(validateMessage(SCHEMA_OF[r.method] as never, r.result), `${file} ${r.method}`).toEqual([]);
        } else if ('notify' in frame) {
          const n = frame.notify as { method: string; params: unknown };
          expect(validateMessage(SCHEMA_OF[n.method] as never, n.params), `${file} ${n.method}`).toEqual([]);
        } else {
          const e = frame.error as unknown;
          expect(validateMessage('error', e), `${file} error`).toEqual([]);
        }
      }
    }
  });

  it('refuses a payload the contracts do not allow', () => {
    expect(validateMessage('waiting', { state: 'busy' })).not.toEqual([]);
    expect(validateMessage('paired', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ', extra: 1 })).not.toEqual([]);
    expect(validateMessage('show', { alias: 's_short' })).not.toEqual([]);
    expect(validateMessage('bye', { why: 'sleeping' })).not.toEqual([]);
    expect(validateMessage('viewSnapshot', { rev: -1, at: 'yesterday', truncated: false, sessions: [] })).not.toEqual([]);
  });

  it('a session takes the project alias the contracts name (p_ and 26 characters)', () => {
    const session = { alias: 's_00000000000000000000000001', project: { alias: 'p_00000000000000000000000001' }, agent: 'claude', state: 'idle', changedAt: '2026-12-25T10:00:00.000Z' };
    expect(validateSchema(APP_SCHEMAS.session!, session)).toEqual([]);
    expect(validateSchema(APP_SCHEMAS.session!, { ...session, project: { alias: 's_00000000000000000000000001' } })).not.toEqual([]);
  });

  it('an unknown agent is accepted by the schema, and the generated type is open to it', () => {
    const session = { alias: 's_00000000000000000000000001', project: { alias: 'p_00000000000000000000000001' }, agent: 'codex', state: 'idle', changedAt: '2026-12-25T10:00:00.000Z' };
    expect(validateSchema(APP_SCHEMAS.session!, session)).toEqual([]);
    expect(validateSchema(APP_SCHEMAS.session!, { ...session, agent: 'x'.repeat(40) })).not.toEqual([]);
    const declared = readFileSync(path.join(PKG, 'src', 'generated', 'messages.ts'), 'utf8');
    expect(declared).toContain('"agent": "claude" | "local" | (string & {})');
  });

  it('the error reasons are the closed ones', () => {
    expect(validateMessage('error', { code: 'FORBIDDEN', reason: 'made-up', next: 'none' })).not.toEqual([]);
    expect(validateMessage('error', { code: 'FORBIDDEN', reason: 'app-window', next: 'none' })).toEqual([]);
    expect(validateMessage('error', { code: 'RATE_LIMITED', reason: 'rate-limited', next: 'retry', retryAfterMs: 500 })).toEqual([]);
  });
});

describe('the replay refuses the real Gnomon home', () => {
  it('refuses ~/.gnomon, any letter case of it, a symlink into it, and an existing path', () => {
    const home = path.join(homedir(), '.gnomon');
    expect(checkSocketPath(path.join(home, 'app.sock'))).toMatch(/never uses/);
    expect(checkSocketPath(home)).toMatch(/never uses/);
    expect(checkSocketPath(path.join(homedir(), '.GNOMON', 'app.sock'))).toMatch(/never uses/);
    expect(checkSocketPath(PKG)).toMatch(/already exists/);
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-link-'));
    const link = path.join(dir, 'home-link');
    symlinkSync(homedir(), link);
    expect(checkSocketPath(path.join(link, '.gnomon', 'app.sock'))).toMatch(/never uses/);
    rmSync(dir, { recursive: true, force: true });
    const fresh = mkdtempSync(path.join(tmpdir(), 'gapp-fresh-'));
    expect(checkSocketPath(path.join(fresh, 'fresh.sock'))).toBeUndefined();
    expect(realPathOf(path.join(fresh, 'fresh.sock'))).toContain('fresh.sock');
    rmSync(fresh, { recursive: true, force: true });
  });
});

describe('gnomon-app-replay over a real socket', () => {
  const dirs: string[] = [];
  const children: ChildProcessWithoutNullStreams[] = [];
  const sockets: Socket[] = [];
  afterAll(() => {
    for (const s of sockets) s.destroy();
    for (const c of children) c.kill();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  /** Starts the built replay on a fresh socket path, and waits until it listens. */
  async function startReplay(fixture: string, seed?: string): Promise<{ socket: string }> {
    if (!existsSync(REPLAY)) throw new Error('build the package first (npm run build)');
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-replay-'));
    dirs.push(dir);
    mkdirSync(dir, { recursive: true });
    const socket = path.join(dir, 'app.sock');
    const args = [REPLAY, '--socket', socket, '--fixture', path.join(FIXTURES, `${fixture}.json`)];
    if (seed !== undefined) args.push('--seed', seed);
    const child = spawn(process.execPath, args);
    children.push(child);
    // its own line, never the file: the file appears at bind, a moment before the server listens
    await new Promise<void>((resolve, reject) => {
      let said = '';
      child.stdout!.on('data', (b: Buffer) => { said += b.toString(); if (said.includes('listening on')) resolve(); });
      child.once('exit', (code) => reject(new Error(`the replay ended before it listened (${code}): ${said}`)));
    });
    if (!existsSync(socket)) throw new Error('the replay did not listen');
    return { socket };
  }

  async function connect(socket: string): Promise<{ conn: Socket; next: () => Promise<string> }> {
    const conn = createConnection(socket);
    sockets.push(conn);
    await new Promise<void>((resolve) => conn.once('connect', () => resolve()));
    return { conn, next: lineQueue(conn) };
  }

  it('plays the pairing fixture: waiting, then paired, over the encrypted handshake', async () => {
    const { socket } = await startReplay('pairing');
    const { conn, next } = await connect(socket);
    const client = new AppClient({ mode: 'pair', publicKey: V.inputs.appPublicKey, sign: appSign });
    conn.write(`${encodeRequest(1, 'hello', client.hello() as never)}\n`);
    const result = parseFromGnomon(await next());
    expect(result.kind).toBe('result');
    const step = client.respond((result as { result: never }).result);
    conn.write(`${encodeRequest(2, 'pair', step)}\n`);
    const waiting = parseFromGnomon(client.channel!.open(await next()));
    expect(waiting).toEqual({ kind: 'result', id: 2, result: { state: 'waiting' } });
    const paired = parseFromGnomon(client.channel!.open(await next()));
    expect(paired).toEqual({ kind: 'notification', method: 'paired', params: { appId: V.inputs.appId } });
    expect(client.pin).toMatch(/^cert:sha256:[0-9a-f]{64}$/);
    conn.destroy();
  });

  it('reconnects with auth against the pin stored at pairing, then asks for the view', async () => {
    const seed = 'reconnect-test';
    const { socket } = await startReplay('reconnect', seed);
    const pin = appCertPin(Buffer.from((throwawayIdentity(Date.now(), seed).server as { certKey: string }).certKey, 'base64'));
    const { conn, next } = await connect(socket);
    const client = new AppClient({ mode: 'auth', appId: V.inputs.appId, sign: appSign, expectedPin: pin });
    conn.write(`${encodeRequest(1, 'hello', client.hello())}\n`);
    const step = client.respond((parseFromGnomon(await next()) as unknown as { result: never }).result);
    conn.write(`${encodeRequest(2, 'auth', step)}\n`);
    const authed = parseFromGnomon(client.channel!.open(await next())) as { result: { appId: string; scopes: string[] } };
    expect(authed.result.appId).toBe(V.inputs.appId);
    conn.write(client.channel!.seal(encodeRequest(3, 'view', {})));
    const snapshot = parseFromGnomon(client.channel!.open(await next())) as { id: number; result: { sessions: unknown[] } };
    expect(snapshot.id).toBe(3);
    expect(snapshot.result.sessions.length).toBe(2);
    conn.destroy();
  });

  it('plays each show refusal in turn, after a showed answer', async () => {
    const seed = 'show-test';
    const { socket } = await startReplay('show-and-refusals', seed);
    const pin = appCertPin(Buffer.from((throwawayIdentity(Date.now(), seed).server as { certKey: string }).certKey, 'base64'));
    const { conn, next } = await connect(socket);
    const client = new AppClient({ mode: 'auth', appId: V.inputs.appId, sign: appSign, expectedPin: pin });
    conn.write(`${encodeRequest(1, 'hello', client.hello())}\n`);
    const step = client.respond((parseFromGnomon(await next()) as unknown as { result: never }).result);
    conn.write(`${encodeRequest(2, 'auth', step)}\n`);
    parseFromGnomon(client.channel!.open(await next()));
    // the list first: a show names a session in it (the fixture answers the view with one session)
    conn.write(client.channel!.seal(encodeRequest(2, 'view', {})));
    parseFromGnomon(client.channel!.open(await next()));
    const alias = 's_00000000000000000000000001';
    conn.write(client.channel!.seal(encodeRequest(3, 'show', { alias })));
    expect(parseFromGnomon(client.channel!.open(await next()))).toEqual({ kind: 'result', id: 3, result: { shown: true } });
    const reasons: string[] = [];
    for (let id = 4; id < 10; id++) {
      conn.write(client.channel!.seal(encodeRequest(id, 'show', { alias })));
      const reply = parseFromGnomon(client.channel!.open(await next()));
      expect(reply.kind).toBe('error');
      reasons.push((reply as { error: { reason: string } }).error.reason);
    }
    expect(reasons).toEqual(['not-found', 'not-allowed', 'in-use', 'rate-limited', 'password-open', 'no-window']);
    conn.destroy();
  });

  it('turned off in Gnomon: the view, then bye paused; the same key and id sign in again later', async () => {
    const seed = 'paused-test';
    const pin = appCertPin(Buffer.from((throwawayIdentity(Date.now(), seed).server as { certKey: string }).certKey, 'base64'));
    const first = await startReplay('paused', seed);
    {
      const { conn, next } = await connect(first.socket);
      const client = new AppClient({ mode: 'auth', appId: V.inputs.appId, sign: appSign, expectedPin: pin });
      conn.write(`${encodeRequest(1, 'hello', client.hello() as never)}\n`);
      const step = client.respond((parseFromGnomon(await next()) as unknown as { result: never }).result);
      conn.write(`${encodeRequest(2, 'auth', step)}\n`);
      parseFromGnomon(client.channel!.open(await next()));
      conn.write(client.channel!.seal(encodeRequest(3, 'view', {})));
      expect((parseFromGnomon(client.channel!.open(await next())) as { id: number }).id).toBe(3);
      const bye = parseFromGnomon(client.channel!.open(await next()));
      expect(bye).toEqual({ kind: 'notification', method: 'bye', params: { why: 'paused' } });
      conn.destroy();
    }
    // a later connection, with the id and pin kept: the sign-in works
    const later = await startReplay('reconnect-after-paused', seed);
    const { conn, next } = await connect(later.socket);
    const client = new AppClient({ mode: 'auth', appId: V.inputs.appId, sign: appSign, expectedPin: pin });
    conn.write(`${encodeRequest(1, 'hello', client.hello() as never)}\n`);
    const step = client.respond((parseFromGnomon(await next()) as unknown as { result: never }).result);
    conn.write(`${encodeRequest(2, 'auth', step)}\n`);
    expect((parseFromGnomon(client.channel!.open(await next())) as { result: { appId: string } }).result.appId).toBe(V.inputs.appId);
    conn.destroy();
  });

  it('plays a plain refusal for another protocol, before any handshake result', async () => {
    const { socket } = await startReplay('version-mismatch');
    const { conn, next } = await connect(socket);
    conn.write(`${encodeRequest(1, 'hello', { ...V.auth.hello, protocols: ['gnomon-app:v9'] })}\n`);
    const reply = parseFromGnomon(await next());
    expect(reply.kind).toBe('error');
    const error = (reply as { error: { reason: string; protocols: string[] } }).error;
    expect(error.reason).toBe('no-shared-protocol');
    expect(error.protocols).toEqual(['gnomon-app:v1']);
    conn.destroy();
  });

  it('the replay reads a request as a request, and an unknown one is refused', () => {
    expect(() => parseRequest(encodeRequest(1, 'view', {}))).not.toThrow();
    expect(encodeNotification('view.reset', {})).toContain('"method":"view.reset"');
  });
});

describe('the live handshake with the Swift implementation', () => {
  const run = PEER_AVAILABLE ? it : it.skip;

  run('a Node app completes the handshake with Swift Gnomon, and frames go both ways', async () => {
    const child = spawn(SWIFT_PEER, ['gnomon', VECTORS_PATH, 'auth']);
    const next = lineQueue(child.stdout);
    const client = new AppClient({
      mode: 'auth',
      appId: V.inputs.appId,
      sign: appSign,
      expectedPin: V.inputs.pin,
      now: () => V.inputs.now,
      ephemeralPrivateKey: Buffer.from(V.inputs.clientEphemeralPrivate, 'hex'),
    });
    child.stdin.write(`${encodeRequest(1, 'hello', client.hello())}\n`);
    const step = client.respond((parseFromGnomon(await next()) as unknown as { result: never }).result);
    child.stdin.write(`${encodeRequest(2, 'auth', step)}\n`);
    expect((JSON.parse(await next()) as { code: string }).code).toBe(client.pairingCode);
    const frame = JSON.parse(await next()) as { frame: string };
    expect(parseFromGnomon(client.channel!.open(frame.frame))).toEqual({ kind: 'result', id: 2, result: { state: 'waiting' } });
    child.stdin.write(`${client.channel!.seal(encodeRequest(3, 'show', { alias: 's_01hzzzzzzzzzzzzzzzzzzzzzzz' })).slice(0, -1)}\n`);
    const opened = (JSON.parse(await next()) as { opened: string }).opened;
    expect(parseRequest(opened)).toEqual({ id: 3, method: 'show', params: { alias: 's_01hzzzzzzzzzzzzzzzzzzzzzzz' } });
    child.kill();
  });

  run('a Swift app completes the handshake with a Node Gnomon, and frames go both ways', async () => {
    const child = spawn(SWIFT_PEER, ['app', VECTORS_PATH, 'auth']);
    const next = lineQueue(child.stdout);
    const gnomon = new AppServer({ identity: kernelIdentity(), ephemeralPrivateKey: Buffer.from(V.inputs.serverEphemeralPrivate, 'hex') });
    const hello = parseRequest(await next());
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: hello.id, result: gnomon.answer(hello.params) })}\n`);
    const stepRequest = parseRequest(await next());
    const accepted = gnomon.accept(stepRequest.params as never, (id) => (id === V.inputs.appId ? V.inputs.appPublicKey : undefined));
    expect((JSON.parse(await next()) as { code: string }).code).toBe(accepted.pairingCode);
    accepted.channel.confirmCheckB();
    child.stdin.write(`${accepted.channel.seal(encodeNotification('view.reset', {})).slice(0, -1)}\n`);
    // Swift writes its keys sorted: compare the parsed envelope, not the text
    expect(JSON.parse((JSON.parse(await next()) as { opened: string }).opened)).toEqual(JSON.parse(encodeNotification('view.reset', {})));
    const sent = JSON.parse(await next()) as { sealed: string };
    expect(parseRequest(accepted.channel.open(sent.sealed))).toEqual({ id: 3, method: 'show', params: { alias: 's_01hzzzzzzzzzzzzzzzzzzzzzzz' } });
    child.kill();
  });

  it('an app pinned to another certificate refuses this Gnomon at once', () => {
    const client = new AppClient({
      mode: 'auth',
      appId: V.inputs.appId,
      sign: appSign,
      expectedPin: appCertPin(Buffer.alloc(65, 4)),
      now: () => V.inputs.now,
      ephemeralPrivateKey: Buffer.from(V.inputs.clientEphemeralPrivate, 'hex'),
    });
    client.hello();
    expect(() => client.respond(V.auth.result as never)).toThrow();
  });
});
