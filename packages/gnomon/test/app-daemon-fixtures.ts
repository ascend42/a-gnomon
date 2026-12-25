/**
 * Fixtures for the app link end to end (test/app-daemon-*.test.ts): the REAL daemon on a temporary home, started the way
 * `gnomon up --wrapper` starts it (identity init, startUpKernel, serveWrapperChannel), with its real log, broker,
 * dispatcher, sandboxed web child, app socket and show router. The pages are raw WebSockets with a real launch token, and
 * the app is the packages/gnomon-app client on the home's own app.sock.
 *
 * Fake, and nothing else: the signed helper (helper-fake.ts, in memory), the app check child (FakeCheck), the claude
 * binary (test/fixtures/fake-claude.mjs) and the wrapper's end of its stdio channel. No signed app, no Secure Enclave, no
 * network, no browser. Every wait is on a condition with a limit; there is no fixed sleep in this file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { APP_CLIENT_DESCRIPTOR, validateAppLastPairing, validateAppsBusy, validateAppsNotice, validateAppsSettings } from '@a-company/gnomon-contracts';
import { AppClient, encodeRequest, parseFromGnomon, type AppFromGnomon } from '../../gnomon-app/src/index.js';
import { runIdentityCommand } from '../src/cli/identity-cli.js';
import { serveWrapperChannel } from '../src/cli/launch-tty.js';
import { startUpKernel, type UpKernel } from '../src/cli/up-cli.js';
import type { AppPeer } from '../src/kernel/identity/app-identity.js';
import { acceptUnsignedHelperForTests, DEV_TEST_HELPER_ACK, type HelperTransport } from '../src/kernel/identity/index.js';
import type { DaemonEvent, DaemonOptions } from '../src/kernel/lifecycle/index.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { startDaemonForTest } from '../src/kernel/testing.js';
import { FakeCheck, PEER, Wire, makeAppKey, type AppKey } from './app-socket-fixtures.js';
import { privateTmpRoot } from './daemon-helpers.js';
import { FakeHelper } from './helper-fake.js';
import { E2E_SUPERVISOR_SEAMS, sessionWorld, setMode, trace, type SessionWorld } from './session-helpers.js';
import { GOOD, HELLO, rpc, wsConnect, type RawWs } from './web-helpers.js';

const DEV = acceptUnsignedHelperForTests(DEV_TEST_HELPER_ACK);
/** The helper version the app link needs (HELPER_OP_MIN['app-check']). */
const HELPER_VERSION = '1.13.0';
/** Far above any test's length: the kernel never leaves because it is idle. */
const NEVER_IDLE_MS = 2 ** 31 - 1;

export type Json = Record<string, unknown>;

/** Polls until `get` gives something other than undefined, null or false; throws with `what` after `ms`. */
export async function eventually<T>(what: string, get: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v !== undefined && v !== null && v !== false) return v as T;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A promise a test opens later. */
export function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** A refusal as the pages see it: the code and the reason of the kernel's error, or null for an answer. */
export interface Reply {
  ok: boolean;
  result: Json;
  code: string | null;
  reason: string | null;
  error: Json | null;
}

/* ── a page ───────────────────────────────────────────────────────────────────────────────────────────────────── */

export class Page {
  readonly ws: RawWs;
  connId = '';
  principal = '';
  /** every notification received, in order, from the auth reply on */
  readonly notes: Array<{ method: string; params: Json }> = [];
  /**
   * Like the real client (core/client.ts: no queue for notifications), a notification that arrives before the auth reply
   * has no listener and is dropped. The names are kept so `open` fails the test.
   */
  readonly dropped: string[] = [];
  #listening = false;
  readonly #waiting = new Map<number, { method: string; resolve: (f: Json) => void }>();
  #id = 0;

  private constructor(ws: RawWs) {
    this.ws = ws;
    const drain = (): void => {
      for (let i = 0; i < ws.frames.length; ) {
        const f = ws.frames[i]!;
        if (f.op !== 0x1) {
          i++;
          continue;
        }
        ws.frames.splice(i, 1);
        const m = JSON.parse(f.payload.toString('utf8')) as Json;
        if (typeof m.id === 'number' && this.#waiting.has(m.id)) {
          const w = this.#waiting.get(m.id)!;
          this.#waiting.delete(m.id);
          if (w.method === 'auth') this.#listening = true; // the page's listener is set when the auth reply is read
          w.resolve(m);
        } else if (typeof m.method === 'string') {
          if (this.#listening) this.notes.push({ method: m.method, params: (m.params ?? {}) as Json });
          else this.dropped.push(m.method);
        }
      }
    };
    ws.socket.on('data', drain);
    drain();
  }

  /** Connects and authenticates with a launch token or a resume token. */
  static async open(port: number, auth: Json, surface: 'browser' | 'wrapper'): Promise<Page> {
    const p = new Page(await wsConnect(port, GOOD(port)));
    const hello = await p.call('hello', { ...HELLO(surface), features: ['apps'] });
    if (!hello.ok) throw new Error(`hello refused: ${JSON.stringify(hello.error)}`);
    const a = await p.call('auth', auth);
    if (!a.ok) throw new Error(`auth refused: ${JSON.stringify(a.error)}`);
    if (p.dropped.length > 0) throw new Error(`notifications arrived before the auth reply and were dropped: ${p.dropped.join(', ')}`);
    p.connId = String(a.result.connId);
    p.principal = String(a.result.principal);
    return p;
  }

  async call(method: string, params: unknown = {}, ms = 20_000): Promise<Reply> {
    const id = ++this.#id;
    const frame = await new Promise<Json>((resolve, reject) => {
      const t = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`no answer to ${method} within ${ms} ms`));
      }, ms);
      this.#waiting.set(id, {
        method,
        resolve: (f) => {
          clearTimeout(t);
          resolve(f);
        },
      });
      this.ws.sendJson(rpc(id, method, params));
    });
    return replyOf(frame);
  }

  /** A request the kernel takes through log.append (`request.app.pair` and the others). */
  request(kind: string, payload: Json): Promise<Reply> {
    return this.call('log.append', { kind, payload });
  }

  /** status.apps, as this page sees it. Every reading is held to the contract, so no test can pass on a status it breaks. */
  async apps(): Promise<Json> {
    const s = await this.call('status');
    const apps = s.result.apps as Json;
    const broken = statusProblems(apps);
    if (broken.length > 0) throw new Error(`status.apps breaks its contract: ${broken.join('; ')}`);
    return apps;
  }

  note(method: string, match: (p: Json) => boolean = () => true): Json | undefined {
    return this.notes.find((n) => n.method === method && match(n.params))?.params;
  }

  close(): void {
    this.ws.end();
  }
}

/** What of a real status.apps does not match the client API descriptor (APP_CLIENT_DESCRIPTOR.status) and its checks. */
function statusProblems(a: Json): string[] {
  const d = APP_CLIENT_DESCRIPTOR.status;
  const keys = (at: string, x: Json, allowed: readonly string[], optional: readonly string[]): string[] => [
    ...Object.keys(x).filter((k) => !allowed.includes(k)).map((k) => `${at}.${k} is not in the contract`),
    ...allowed.filter((k) => !optional.includes(k) && !(k in x)).map((k) => `${at}.${k} is missing`),
  ];
  return [
    ...keys('apps', a, ['available', 'pairing', 'apps', 'settings', 'busy', 'notice', 'lastPairing'], ['busy', 'notice', 'lastPairing']),
    ...(a.pairing === null ? [] : keys('pairing', a.pairing, d.pairing.keys, d.pairing.optional)),
    ...(a.apps as Json[]).flatMap((x, i) => keys(`apps[${i}]`, x, d.apps.keys, d.apps.optional)),
    ...validateAppsSettings(a.settings).map((e) => `settings${e}`),
    ...('busy' in a ? validateAppsBusy(a.busy) : []),
    ...('notice' in a ? validateAppsNotice(a.notice) : []),
    ...('lastPairing' in a ? validateAppLastPairing(a.lastPairing) : []),
  ];
}

/** The detail object a card's block carries (a root card's rows node), or undefined. */
function detailIn(block: unknown): Json | undefined {
  if (block === null || typeof block !== 'object') return undefined;
  const b = block as Json;
  if (b.detail !== null && typeof b.detail === 'object') return b.detail as Json;
  for (const c of Array.isArray(b.children) ? b.children : []) {
    const d = detailIn(c);
    if (d !== undefined) return d;
  }
  return undefined;
}

export function replyOf(frame: Json): Reply {
  const e = frame.error as Json | undefined;
  if (e === undefined) return { ok: true, result: (frame.result ?? {}) as Json, code: null, reason: null, error: null };
  const data = (e.data ?? {}) as Json;
  const inner = (data.data ?? {}) as Json;
  return { ok: false, result: {}, code: String(data.code ?? e.message), reason: String(inner.reason ?? data.reason ?? ''), error: e };
}

/* ── the app ──────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface ViewSession {
  alias: string;
  project: { alias: string; label?: string };
  title?: string;
  branch?: string;
  agent: string;
  state: string;
  changedAt: string;
}

/** request.app.view's answer: what the app is sent, and beside it the projects and the sessions with why one is held. */
export interface ViewAnswer {
  view: { rev: number; at: string; truncated: boolean; sessions: ViewSession[] };
  projects: Array<{ alias: string; repoKey: string; label: string; shown: boolean; names: string[] }>;
  sessions: Array<{ alias?: string; project: string; hsid: string; state: string; sent: boolean; why?: string }>;
}

/** One app: its key, its identity (what the fake check reports) and what it stored at pairing. */
export class App {
  readonly key: AppKey = makeAppKey();
  readonly peer: AppPeer;
  appId = '';
  /** the kernel certificate of the last handshake (base64), as the app got it */
  certificate = '';
  pin = '';

  constructor(identifier: string) {
    this.peer = { ...PEER, identifier };
  }
}

/** One connection of an app, with the view it holds (the snapshot, then each change applied on its base). */
export class AppConn {
  readonly notes: Array<{ method: string; params: Json }> = [];
  /** what the app holds now; null before the first view and after a reset */
  view: { rev: number; truncated: boolean; sessions: Map<string, ViewSession> } | null = null;
  /** a change whose base was not the rev held (a missed change) */
  gaps = 0;
  /** how many view.changed arrived */
  changes = 0;
  ended = false;
  readonly #waiting = new Map<number, (f: AppFromGnomon) => void>();
  #id = 10;

  constructor(
    readonly app: App,
    readonly wire: Wire,
    readonly client: AppClient,
  ) {}

  /** Reads the encrypted lines until the connection ends. */
  run(): this {
    void (async () => {
      for (;;) {
        const line = await this.wire.next(2 ** 31 - 1);
        if (line === null) break;
        this.#take(parseFromGnomon(this.client.channel!.open(line)));
      }
      this.ended = true;
    })();
    return this;
  }

  #take(m: AppFromGnomon): void {
    if (m.kind === 'notification') {
      this.notes.push({ method: m.method, params: m.params });
      if (m.method === 'view.changed') this.#change(m.params);
      if (m.method === 'view.reset') {
        this.view = null;
        void this.readView().catch(() => undefined);
      }
      return;
    }
    const w = typeof m.id === 'number' ? this.#waiting.get(m.id) : undefined;
    if (w === undefined) return;
    this.#waiting.delete(m.id as number);
    w(m);
  }

  #change(p: Json): void {
    if (this.view === null || p.base !== this.view.rev) {
      this.gaps++;
      return;
    }
    this.changes++;
    for (const s of p.set as ViewSession[]) this.view.sessions.set(s.alias, s);
    for (const a of p.gone as string[]) this.view.sessions.delete(a);
    this.view.rev = p.rev as number;
    this.view.truncated = p.truncated as boolean;
  }

  #ask(method: 'view' | 'show', params: Json, ms: number): Promise<AppFromGnomon> {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`the app got no answer to ${method} within ${ms} ms`)), ms);
      this.#waiting.set(id, (f) => {
        clearTimeout(t);
        resolve(f);
      });
      this.wire.write(this.client.channel!.seal(encodeRequest(id, method, params)));
    });
  }

  /** `view {}`: the snapshot, which this connection then keeps up to date. */
  async readView(): Promise<Json> {
    const m = await this.#ask('view', {}, 10_000);
    if (m.kind !== 'result') throw new Error(`view refused: ${JSON.stringify(m)}`);
    const v = m.result;
    this.view = { rev: v.rev as number, truncated: v.truncated as boolean, sessions: new Map((v.sessions as ViewSession[]).map((s) => [s.alias, s])) };
    return v;
  }

  /** `show {alias}`: 'shown', or the reason it was refused with. */
  async show(alias: string): Promise<string> {
    const m = await this.#ask('show', { alias }, 20_000);
    if (m.kind === 'result') return 'shown';
    return m.kind === 'error' ? m.error.reason : 'unexpected';
  }

  list(): ViewSession[] {
    return this.view === null ? [] : [...this.view.sessions.values()];
  }

  note(method: string): Json | undefined {
    return this.notes.find((n) => n.method === method)?.params;
  }

  close(): void {
    this.wire.end();
  }
}

/* ── the kernel, its wrapper and its world ────────────────────────────────────────────────────────────────────── */

export interface RigOptions {
  /** more options for the daemon (they win over startUpKernel's) */
  daemon?: Partial<DaemonOptions>;
  /** the idle exit in ms (default: never, so a test's own holds are the only thing that matters) */
  idleMs?: number;
}

export class DaemonRig {
  readonly fake = new FakeHelper(null, { version: HELPER_VERSION });
  readonly world: SessionWorld;
  readonly home: string;
  readonly #userHome: string;
  readonly #helperExe: string;
  readonly events: DaemonEvent[] = [];
  /** the wrapper's record: every line the kernel wrote to it */
  readonly lines: Json[] = [];
  /** set: every fresh presence prompt waits for it (the password dialog is on screen) */
  promptGate: Promise<void> | null = null;
  /** prompts that are waiting or have been asked */
  promptsAsked = 0;
  kernel: UpKernel | null = null;
  #stdin: PassThrough | null = null;
  #served: Promise<number> | null = null;
  readonly #peers: AppPeer[] = [];
  #connecting: Promise<unknown> = Promise.resolve();
  readonly #closers: Array<() => void> = [];
  /** the wrapper answers a raise with this; null = it does not answer */
  raiseAnswer: boolean | null = true;
  readonly #o: RigOptions;

  private constructor(o: RigOptions) {
    this.#o = o;
    this.world = sessionWorld();
    this.#userHome = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'ad-')));
    this.home = path.join(this.#userHome, '.gnomon');
    this.#helperExe = path.join(this.#userHome, 'gnomon-helper');
  }

  /** A provisioned home (gnomon identity init over the fake helper) and a running kernel with its wrapper. */
  static async create(o: RigOptions = {}): Promise<DaemonRig> {
    const r = new DaemonRig(o);
    fs.writeFileSync(r.#helperExe, `#!${process.execPath}\n`, { mode: 0o755 });
    const out: string[] = [];
    const sink = { write: (s: string) => (out.push(String(s)), true) };
    const code = await runIdentityCommand(['init', '--home', r.home, '--helper', r.#helperExe, '--name', 'person', '--host', 'mac'], { stdin: new PassThrough(), stdout: sink, stderr: sink } as never, {
      env: {},
      verifier: DEV,
      handleSignals: false,
      start: () => (r.fake.revive(), r.#transport()),
      once: () => (req) => r.fake.handle(req),
    });
    if (code !== 0) throw new Error(`identity init failed: ${out.join('')}`);
    r.claude({});
    await r.start();
    return r;
  }

  /** The kernel's side of the helper: the fake, with a prompt that can be held on screen. */
  #transport(): HelperTransport {
    const { fake } = this;
    return {
      request: async (q) => {
        const asks = q.op === 'decision.sign' || (q.op === 'sign' && q.mode === 'fresh');
        if (asks) {
          this.promptsAsked++;
          if (this.promptGate !== null) await this.promptGate;
        }
        return fake.request(q);
      },
      get alive() {
        return fake.alive;
      },
      get version() {
        return fake.version;
      },
      onExit: (cb: () => void) => fake.onExit(cb),
      close: async () => undefined,
    } as HelperTransport;
  }

  async start(more: Partial<DaemonOptions> = {}): Promise<void> {
    const { world: w } = this;
    this.kernel = await startUpKernel(fs.realpathSync.native(this.home), {
      userHome: this.#userHome,
      verifier: DEV,
      startHelper: () => (this.fake.revive(), this.#transport()),
      idleMs: this.#o.idleMs ?? NEVER_IDLE_MS,
      start: (d) =>
        startDaemonForTest(
          { ...d, custodySea: true, childGraceMs: 200, onEvent: (e) => void this.events.push(e), ...this.#o.daemon, ...more },
          {
            supervisor: { claudePath: w.claude, allowScripts: true, userHome: w.userHome, env: () => ({ HOME: w.userHome, PATH: '/usr/bin:/bin' }), ...E2E_SUPERVISOR_SEAMS },
            billing: { env: () => ({}), layers: () => [] },
            appStartCheck: async (socket) => {
              const peer = this.#peers.shift();
              return peer === undefined ? { ok: false } : { ok: true, check: new FakeCheck(socket, { ok: true, peer }, { ok: true, pid: peer.pid, pidVersion: peer.pidVersion }) };
            },
          },
        ),
    });
    this.#attachWrapper(this.kernel);
  }

  /** The fake wrapper on the real channel (cli/launch-tty.ts serveWrapperChannel): it records lines and answers raises. */
  #attachWrapper(k: UpKernel): void {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    this.#stdin = stdin;
    let buf = '';
    stdout.setEncoding('utf8');
    stdout.on('data', (d: string) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const m = JSON.parse(buf.slice(0, i)) as Json;
        buf = buf.slice(i + 1);
        this.lines.push(m);
        if (m.t === 'raise' && typeof m.showId === 'string' && this.raiseAnswer !== null) this.say({ t: 'raised', window: m.window, showId: m.showId, ok: this.raiseAnswer });
      }
    });
    this.#served = serveWrapperChannel(k, { stdin, stdout, stderr: { write: () => true } } as never, { code: 'up', noun: 'kernel', rows: [], keysHint: '' });
  }

  /** One JSON line from the wrapper to the kernel. */
  say(line: Json): void {
    this.#stdin!.write(`${JSON.stringify({ v: 1, ...line })}\n`);
  }

  /** The wrapper process is gone: its end of the channel closes. */
  wrapperGone(): void {
    this.#stdin!.end();
  }

  get handle(): UpKernel['handle'] {
    return this.kernel!.handle;
  }

  get appSocket(): string {
    return path.join(fs.realpathSync.native(this.home), 'app.sock');
  }

  /** Stops the kernel the way the wrapper does (`quit`), and waits until it is down. */
  async stop(): Promise<void> {
    if (this.kernel === null) return;
    const k = this.kernel;
    this.kernel = null;
    if (!this.#stdin!.writableEnded) this.#stdin!.write('quit\n');
    await this.#served;
    await k.handle.exited;
  }

  async restart(more: Partial<DaemonOptions> = {}): Promise<void> {
    await this.stop();
    await this.start(more);
  }

  async cleanup(): Promise<void> {
    this.promptGate = null;
    for (const c of this.#closers.splice(0)) c();
    await this.stop();
    this.world.cleanup();
    removeTree(this.#userHome);
  }

  /** The rows of one kind in the kernel's log. */
  rows(...kinds: string[]): Array<{ kind: string; payload: Json }> {
    return [...this.handle.log.read({ reader: { class: 'human' }, kinds })].flatMap((v) => (v.view === 'full' ? [{ kind: v.event.kind, payload: v.event.payload as Json }] : []));
  }

  /* pages */

  /** Gnomon's own window: the wrapper asks for a launch on its channel and loads the page with it (app-bound). */
  async mainWindow(): Promise<Page> {
    const l = await this.mainLaunch();
    return this.keep(await Page.open(l.port as number, { launchToken: l.launchToken }, 'wrapper'));
  }

  /** The wrapper's launch line for Gnomon's own window, for a test that loads the page itself (a real browser). */
  async mainLaunch(): Promise<Json> {
    const from = this.lines.length;
    this.#stdin!.write('launch\n');
    const l = await eventually('a launch line', () => this.lines.slice(from).find((x) => x.t === 'launch' || x.t === 'launch-failed'));
    if (l.t !== 'launch') throw new Error(`no launch: ${String(l.message)}`);
    return l;
  }

  /** A page the person opened in a browser: not app-bound. */
  async browserPage(): Promise<Page> {
    const g = await this.kernel!.launch();
    return this.keep(await Page.open(g.port, { launchToken: g.launchToken }, 'browser'));
  }

  /** The page of a `show` line that carries a launch (a small window an app opened). */
  async smallWindow(line: Json): Promise<Page> {
    const p = this.keep(await Page.open(line.port as number, { launchToken: line.launchToken }, 'wrapper'));
    this.say({ t: 'window', window: 'small', open: true });
    return p;
  }

  keep<T extends { close(): void }>(x: T): T {
    this.#closers.push(() => x.close());
    return x;
  }

  /* apps */

  /** One connection at a time runs its handshake, so the fake check gives each one its own app's identity. */
  async #handshake(app: App, mode: 'pair' | 'auth'): Promise<{ conn: AppConn; answer: AppFromGnomon }> {
    const run = async (): Promise<{ conn: AppConn; answer: AppFromGnomon }> => {
      await eventually('app.sock', () => fs.existsSync(this.appSocket));
      const wire = new Wire(this.appSocket);
      this.#closers.push(() => wire.end());
      await wire.connected();
      const client = mode === 'pair' ? new AppClient({ mode, publicKey: app.key.pk, sign: app.key.sign }) : new AppClient({ mode, appId: app.appId, sign: app.key.sign, expectedPin: app.pin });
      this.#peers.push(app.peer);
      wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
      const two = await wire.next(10_000);
      if (two === null) throw new Error('the kernel closed the connection at hello');
      const step2 = parseFromGnomon(two);
      if (step2.kind !== 'result') {
        // refused at hello (busy): no check ran, so this app's identity is not left for the next connection
        const i = this.#peers.lastIndexOf(app.peer);
        if (i >= 0) this.#peers.splice(i, 1);
        return { conn: new AppConn(app, wire, client), answer: step2 };
      }
      app.certificate = String((step2.result as unknown as { server: { cert?: string } }).server.cert ?? '');
      wire.write(encodeRequest(2, mode, { ...client.respond(step2.result) } as Json));
      const four = await wire.next(10_000);
      if (four === null) throw new Error('the kernel closed the connection before step 4');
      return { conn: new AppConn(app, wire, client), answer: parseFromGnomon(four.startsWith('{') ? four : client.channel!.open(four)) };
    };
    const next = this.#connecting.then(run, run);
    this.#connecting = next.catch(() => undefined);
    return next;
  }

  /** The app asks to pair: it now shows its code (client.pairingCode) and waits. */
  async askToPair(app: App): Promise<AppConn> {
    const { conn, answer } = await this.#handshake(app, 'pair');
    if (answer.kind !== 'result') throw new Error(`pairing refused: ${JSON.stringify(answer)}`);
    return conn.run();
  }

  /** The app connects with what it stored. */
  async connect(app: App): Promise<AppConn> {
    const { conn, answer } = await this.#handshake(app, 'auth');
    if (answer.kind !== 'result') throw new Error(`auth refused: ${answer.kind === 'error' ? answer.error.reason : 'unexpected'}`);
    return conn.run();
  }

  /** `n` paired apps, connected and holding a view. The kernel takes ten hellos a second: a busy one is tried again. */
  async pairedApps(page: Page, n: number): Promise<Array<{ app: App; conn: AppConn }>> {
    const out: Array<{ app: App; conn: AppConn }> = [];
    for (let i = 0; i < n; i++) {
      const app = new App(`com.example.app${i}`);
      const paired = await this.#untilNotBusy(() => this.pairedApp(page, app.peer.identifier), page);
      out.push(paired);
    }
    return out;
  }

  async #untilNotBusy<T>(f: () => Promise<T>, page: Page): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await f();
      } catch (e) {
        if (i > 40 || !String(e).includes('busy')) throw e;
        await page.request('request.app.pair', { op: 'close' });
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  /** The app tries to connect and is refused: the reason. */
  async refusedConnect(app: App): Promise<string> {
    const { answer, conn } = await this.#handshake(app, 'auth');
    conn.close();
    if (answer.kind === 'error') return answer.error.reason;
    return answer.kind === 'result' ? 'connected' : `${answer.method}${answer.params.why === undefined ? '' : ` ${String(answer.params.why)}`}`;
  }

  /** The whole pairing: the window opens, the app asks, the person allows it with the password. */
  async pair(page: Page, app: App, o: { show?: boolean; names?: string[] } = {}): Promise<void> {
    const opened = await page.request('request.app.pair', { op: 'open', ...(o.show !== undefined ? { show: o.show } : {}), ...(o.names !== undefined ? { names: o.names } : {}) });
    if (!opened.ok) throw new Error(`pairing did not open: ${JSON.stringify(opened.error)}`);
    const c = await this.askToPair(app);
    const card = await eventually('the pairing card', () => this.pairCards().find((x) => x.detail.code === c.client.pairingCode));
    const ok = await page.call('approve', { cardId: card.cardId, decision: 'accept' });
    if (!ok.ok) throw new Error(`the card was not accepted: ${JSON.stringify(ok.error)}`);
    const paired = await eventually('paired', () => c.note('paired'));
    app.appId = String(paired.appId);
    app.pin = c.client.pin!;
    c.close();
  }

  /** A paired app, connected, holding its first view. */
  async pairedApp(page: Page, identifier: string, o: { show?: boolean; names?: string[] } = {}): Promise<{ app: App; conn: AppConn }> {
    const app = new App(identifier);
    await this.pair(page, app, o);
    const conn = await this.connect(app);
    await conn.readView();
    return { app, conn };
  }

  /** request.app.settings on the scope's rev as status.apps gives it now. */
  async settings(page: Page, scope: Json, set: Json): Promise<Reply> {
    return page.request('request.app.settings', { scope, base: await this.baseOf(page, scope), set });
  }

  async baseOf(page: Page, scope: Json): Promise<number> {
    const rows = (await page.apps()).settings as Array<{ scope: Json; rev: number }>;
    const same = (a: Json): boolean => Object.keys({ ...a, ...scope }).every((k) => a[k] === scope[k]);
    return rows.find((x) => same(x.scope))?.rev ?? 0;
  }

  /**
   * The small window comes up for an app's show: the wrapper gets the show line, its page connects, is told gui.show and
   * answers shown, and the wrapper raises it. Gives the page.
   */
  async showInNewSmallWindow(conn: AppConn, hsid: string): Promise<Page> {
    const from = this.lines.length;
    const shown = conn.show(await this.aliasOf(conn, hsid));
    const line = await Promise.race([eventually('a show line', () => this.lines.slice(from).find((x) => x.t === 'show')), shown.then((x) => Promise.reject(new Error(`the show ended first: ${x}`)))]);
    const page = await this.smallWindow(line);
    await this.answerShow(page, 'shown');
    const out = await shown;
    if (out !== 'shown') throw new Error(`the show was refused: ${out}`);
    return page;
  }

  /** The page answers the newest gui.show it got. */
  async answerShow(page: Page, op: 'shown' | 'in-use', after = 0, ms = 15_000): Promise<{ note: Json; reply: Reply }> {
    const note = await eventually('gui.show', () => page.notes.slice(after).filter((n) => n.method === 'gui.show').at(-1)?.params, ms);
    return { note, reply: await page.request('request.app.window', { op, showId: note.showId, hsid: note.hsid }) };
  }

  /** The alias the app holds for a session, found through the person's own answer (which carries both). */
  async aliasOf(conn: AppConn, hsid: string): Promise<string> {
    const grantOwner = await this.view(conn.app);
    const alias = grantOwner.sessions.find((x) => x.hsid === hsid)?.alias;
    if (alias === undefined) throw new Error('the session has no alias in the answer');
    await eventually('the session in the app view', () => conn.view?.sessions.has(alias));
    return alias;
  }

  /** request.app.view, asked on the CLI's own device connection (any human page gets the same answer). */
  async view(app: App): Promise<ViewAnswer> {
    return (await this.kernel!.client.call('log.append', { kind: 'request.app.view', payload: { appId: app.appId } })) as unknown as ViewAnswer;
  }

  /** The app-pair cards the log shows were raised. */
  pairCards(): Array<{ cardId: string; detail: Json }> {
    return this.cards('app-pair');
  }

  /** Raised cards of one kind, newest last. */
  cards(kind: string, hsid?: string): Array<{ cardId: string; detail: Json }> {
    return this.rows('approval.request').flatMap(({ payload }) => {
      const c = payload.card as Json;
      return c.kind === kind && (hsid === undefined || c.hsid === hsid) ? [{ cardId: String(c.cardId), detail: detailIn(c.block) ?? {} }] : [];
    });
  }

  /* sessions (the fake claude) */

  /** A folder with its own git root, on a branch. */
  repo(name: string, branch = 'main'): string {
    const dir = path.join(this.world.root, name);
    fs.mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]\n');
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
    return dir;
  }

  async openSession(page: Page, cwd: string): Promise<string> {
    const r = await page.call('session.open', { cwd, attended: true });
    if (!r.ok) throw new Error(`session.open refused: ${JSON.stringify(r.error)}`);
    return String(r.result.hsid);
  }

  send(page: Page, hsid: string, text: string): Promise<Reply> {
    return page.call('session.send', { hsid, content: [{ text }] });
  }

  /** What the fake claude does on its next turns (read again at each one). */
  claude(mode: Json): void {
    setMode(this.world, { reloadPerTurn: true, ...mode });
  }

  /** The next turn asks for a plan and waits: a card the person decides. */
  claudeAsks(id: string): void {
    this.claude({ permissionAsk: { steps: [{ request: { id, tool: 'ExitPlanMode', input: { plan: `1. ${id}` } } }] } });
  }

  /** The next turn works until `finish(name)`. */
  claudeWorks(name: string): void {
    this.claude({ permissionAsk: { steps: [{ waitFile: name }] } });
  }

  finish(name: string): void {
    fs.writeFileSync(path.join(this.world.stubDir, name), '');
  }

  /** Sends a message that makes a card, and gives the card. */
  async raiseCard(page: Page, hsid: string, id: string): Promise<{ cardId: string; kind: string }> {
    this.claudeAsks(id);
    const before = this.cards('plan', hsid).length;
    const s = await this.send(page, hsid, `plan ${id}`);
    if (!s.ok) throw new Error(`send refused: ${JSON.stringify(s.error)}`);
    const c = await eventually(`a card in the session (${id})`, () => this.cards('plan', hsid)[before]).catch((e: unknown) => {
      // which side it stopped on: the message never sent, never read by the fake claude, or asked for and not raised
      const seen = trace(this.world).filter((x) => x.t === 'turn-start' || x.t === 'bad-mode');
      const raised = this.rows('approval.request').map((x) => [(x.payload.card as Json)?.hsid, (x.payload.card as Json)?.kind]);
      throw new Error(`${(e as Error).message}; session ${hsid}; sent ${JSON.stringify(this.rows('turn.sent').map((x) => x.payload.hsid))}; fake claude ${JSON.stringify(seen)}; raised ${JSON.stringify(raised)}`);
    });
    return { cardId: c.cardId, kind: 'plan' };
  }
}
