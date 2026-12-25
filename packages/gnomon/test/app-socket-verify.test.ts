// @gnomon-platform: darwin, linux
/**
 * @symbol #app-identity
 *
 * #app-identity, the asynchronous start of the app check child (AppCheck.startAsync): the child is verified before it is
 * returned, so check A can only be asked after it; a failed verification, an abort, and a verification that times out all
 * end the child and answer unavailable. A fake spawn and a fake verifier stand in for the helper and codesign.
 */
import { EventEmitter } from 'node:events';
import type * as net from 'node:net';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AppCheck, type AppCheckStartAsyncOptions } from '../src/kernel/identity/app-identity.js';
import { HELPER_OP_MIN, type PinnedHelper } from '../src/kernel/identity/helper.js';

/** A child process as the start sees it: its pid, its three streams, and the signals it was sent. */
class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: string[] = [];

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal);
    this.signalCode = signal;
    this.emit('exit', null, signal);
    return true;
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The start's options over a fake spawn, a fake socket and a fake verifier. */
function startOptions(verify: (pid: number, signal: AbortSignal | undefined) => Promise<void>, extra: Partial<AppCheckStartAsyncOptions> = {}) {
  const children: FakeChild[] = [];
  const spawnFn = (() => {
    const c = new FakeChild();
    children.push(c);
    return c;
  }) as unknown as NonNullable<AppCheckStartAsyncOptions['spawnFn']>;
  const pin = {
    exe: '/nonexistent/helper',
    recheck: () => undefined,
    verifier: {
      verifyRunning: () => undefined,
      verifyRunningAsync: (pid: number, o: { timeoutMs: number; signal?: AbortSignal }) => verify(pid, o.signal),
    },
  } as unknown as PinnedHelper;
  const socket = { resume: () => undefined } as unknown as net.Socket;
  const opts: AppCheckStartAsyncOptions = {
    pin,
    helperVersion: HELPER_OP_MIN['app-check'] as string,
    socket,
    spawnFn,
    ...extra,
  };
  return { opts, children };
}

describe('#app-identity startAsync: the child is verified before check A can be asked', () => {
  it('ordering: the start does not resolve until the verification passes, and then it is a check', async () => {
    const gate = deferred<void>();
    const { opts, children } = startOptions(() => gate.promise);
    const started = AppCheck.startAsync(opts);
    let settled = false;
    void started.then(() => {
      settled = true;
    });
    await sleep(40);
    expect(children).toHaveLength(1);
    expect(settled).toBe(false);
    gate.resolve();
    const r = await started;
    expect(r.ok).toBe(true);
    if (r.ok) r.check.close();
    expect(children[0]!.signals).toContain('SIGKILL');
  });

  it('failure: a verification that refuses answers unavailable and kills the child', async () => {
    const { opts, children } = startOptions(() => Promise.reject(new Error('unsigned')));
    const r = await AppCheck.startAsync(opts);
    expect(r).toEqual({ ok: false, kind: 'unavailable', why: 'helper-unavailable' });
    expect(children[0]!.signals).toContain('SIGKILL');
  });

  it('close during verification: aborting the start kills the child, and the verification is told to stop', async () => {
    let seen: AbortSignal | undefined;
    const never = deferred<void>();
    const ac = new AbortController();
    const { opts, children } = startOptions((_pid, signal) => {
      seen = signal;
      return new Promise<void>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        void never;
      });
    }, { signal: ac.signal });
    const started = AppCheck.startAsync(opts);
    await sleep(20);
    ac.abort();
    const r = await started;
    expect(r).toEqual({ ok: false, kind: 'unavailable', why: 'helper-unavailable' });
    expect(seen?.aborted).toBe(true);
    expect(children[0]!.signals).toContain('SIGKILL');
  });

  it('timeout: a verification that never answers is ended at the verify limit, and the child is killed', async () => {
    const { opts, children } = startOptions(() => new Promise<void>(() => undefined), { verifyTimeoutMs: 50 });
    const t0 = Date.now();
    const r = await AppCheck.startAsync(opts);
    expect(r).toEqual({ ok: false, kind: 'unavailable', why: 'helper-unavailable' });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(children[0]!.signals).toContain('SIGKILL');
  });
});

/** A child whose spawn failed: no pid, and its error arrives on the next tick (EAGAIN, EMFILE, ENOENT). */
class NoPidChild extends EventEmitter {
  pid: number | undefined = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  kill(): boolean {
    return true;
  }
}

/** A child that had already exited when it was handed back. */
class ExitedChild extends FakeChild {
  override exitCode = 1;
}

describe('R1, R4: a failed spawn is refused as spawn, and an exited child as exited', () => {
  it('R1: a child with no pid that emits error on the next tick is refused as spawn, with no uncaught error', async () => {
    const { opts } = startOptions(() => Promise.resolve());
    const spawnFn = (() => {
      const c = new NoPidChild();
      process.nextTick(() => c.emit('error', new Error('spawn EAGAIN')));
      return c;
    }) as unknown as NonNullable<AppCheckStartAsyncOptions['spawnFn']>;
    expect(AppCheck.start({ ...opts, spawnFn })).toEqual({ ok: false, kind: 'unavailable', why: 'spawn' });
    expect(await AppCheck.startAsync({ ...opts, spawnFn })).toEqual({ ok: false, kind: 'unavailable', why: 'spawn' });
    await sleep(20);
  });

  it('R4: a child that has already exited is answered unavailable exited, before any check is built', async () => {
    const { opts } = startOptions(() => Promise.resolve());
    const spawnFn = (() => new ExitedChild()) as unknown as NonNullable<AppCheckStartAsyncOptions['spawnFn']>;
    expect(AppCheck.start({ ...opts, spawnFn })).toEqual({ ok: false, kind: 'unavailable', why: 'exited' });
    expect(await AppCheck.startAsync({ ...opts, spawnFn })).toEqual({ ok: false, kind: 'unavailable', why: 'exited' });
  });
});
