/**
 * @symbol #mod-host
 *
 * The host side of the `mod-abi:v1` wire (spec §12.3): JSON-RPC 2.0, one
 * object per line, on the mod child's stdin (host → mod) and stdout
 * (mod → host), framed by #socket's byte-safe NdjsonDecoder (1 MiB per frame
 * from a mod — a §12.2 block is ≤ 256 KiB, so anything larger is hostile).
 *
 * Requests run both ways: the host calls the mod (init, health, view.render,
 * …) and the mod calls the host (state.get, state.set, kernel.call), answered
 * by the `onRequest` handler. A malformed or oversize frame from the mod is
 * dropped and counted (`protocolErrors`); a response to an unknown id is
 * ignored. stderr is the mod's log, kept as a bounded tail for
 * `gnomon mod inspect` (§12.4). The channel never throws on child output.
 */
import type { ChildProcess } from 'node:child_process';
import { jsonRpcCodeFor, RefusedError, type Refusal } from '@a-company/gnomon-contracts';
import { encodeFrame, MAX_FRAME_BYTES, NdjsonDecoder } from '../socket/framing.js';
import { ModRefusal } from './refusal.js';

export const MOD_FRAME_MAX_BYTES = 1024 * 1024;
export const STDERR_TAIL_BYTES = 8 * 1024;
/** mod → host requests in flight at once; beyond this the mod is answered BAD_REQUEST (reviewer #3). */
export const MAX_MOD_INFLIGHT = 16;

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export class ModRpcError extends Error {
  constructor(readonly error: RpcErrorObject) {
    super(error.message);
  }
}

export type RequestHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Unread bytes in a mod's stdin above which notifications are dropped (bounded feed). */
export const MOD_NOTIFY_HIGH_WATER = 256 * 1024;

export class ModChannel {
  readonly #child: ChildProcess;
  readonly #decoder = new NdjsonDecoder(MOD_FRAME_MAX_BYTES);
  readonly #pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  #nextId = 1;
  #stderr = '';
  #closed = false;
  #inflight = 0;
  #paused = false;
  protocolErrors = 0;

  constructor(child: ChildProcess, onRequest: RequestHandler) {
    this.#child = child;
    child.stdin!.on('error', () => undefined);
    child.stderr!.on('data', (c: Buffer) => (this.#stderr = (this.#stderr + c.toString('utf8')).slice(-STDERR_TAIL_BYTES)));
    child.stdout!.on('data', (chunk: Buffer) => {
      for (const item of this.#decoder.push(chunk)) {
        if (item.kind !== 'frame') {
          this.protocolErrors++;
          continue;
        }
        this.#onFrame(item.value, onRequest);
      }
    });
    child.once('exit', () => this.close(new ModRefusal('CRASHED', 'the mod child exited with the call in flight')));
  }

  get stderrTail(): string {
    return this.#stderr;
  }

  /** `fallback`: this is the FRAME error reply standing in for a reply that did not encode (never replaced again). */
  #write(msg: Record<string, unknown>, fallback = false): void {
    if (this.#closed) return;
    let frame: Buffer;
    try {
      frame = encodeFrame({ jsonrpc: '2.0', ...msg });
    } catch (err) {
      // T-2026-11-26-003: a frame that cannot be encoded (over MAX_FRAME_BYTES, or not JSON) is never a silent drop:
      // a reply becomes a small error reply (the mod's call fails at once, not at its timeout); a host → mod request
      // is rejected here; a notification is counted. The error reply itself is a few hundred bytes, so it always encodes.
      this.protocolErrors++;
      const why = err instanceof RangeError ? 'too-large' : 'not-json';
      const refusal = new ModRefusal('FRAME', why === 'too-large' ? `the message is over the ${MAX_FRAME_BYTES}-byte mod frame: ask for less` : 'the message is not JSON-serialisable', { why, maxBytes: MAX_FRAME_BYTES });
      const id = msg.id;
      if (typeof msg.method === 'string') {
        if (typeof id === 'number') {
          const w = this.#pending.get(id);
          this.#pending.delete(id);
          w?.rej(refusal);
        }
        return;
      }
      if (!fallback && (typeof id === 'number' || typeof id === 'string')) this.#write({ id, error: errorObject(refusal) }, true);
      return;
    }
    try {
      // backpressure: while the mod is not draining its stdin, stop reading its stdout (it cannot flood the host's memory)
      if (!this.#child.stdin!.write(frame) && !this.#paused) {
        this.#paused = true; // one 'drain' listener at a time
        this.#child.stdout!.pause();
        this.#child.stdin!.once('drain', () => {
          this.#paused = false;
          this.#child.stdout!.resume();
        });
      }
    } catch {
      this.protocolErrors++;
    }
  }

  #onFrame(msg: Record<string, unknown>, onRequest: RequestHandler): void {
    if (typeof msg.method === 'string') {
      const id = msg.id;
      const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? (msg.params as Record<string, unknown>) : {};
      if (typeof id !== 'number' && typeof id !== 'string') return; // mod → host notifications: none in mod-abi:v1
      if (this.#inflight >= MAX_MOD_INFLIGHT) {
        this.#write({ id, error: errorObject(new ModRefusal('BUSY', `more than ${MAX_MOD_INFLIGHT} mod → host requests in flight`)) });
        return;
      }
      this.#inflight++;
      onRequest(msg.method, params)
        .then(
          (result) => this.#write({ id, result: result ?? {} }),
          (err: unknown) => this.#write({ id, error: errorObject(err) }),
        )
        .finally(() => this.#inflight--);
      return;
    }
    if (typeof msg.id !== 'number') {
      this.protocolErrors++;
      return;
    }
    const w = this.#pending.get(msg.id);
    if (!w) return;
    this.#pending.delete(msg.id);
    if (msg.error && typeof msg.error === 'object') w.rej(new ModRpcError(msg.error as RpcErrorObject));
    else w.res(msg.result);
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.#closed) return Promise.reject(new ModRefusal('NOT_RUNNING', 'the mod channel is closed'));
    const id = this.#nextId++;
    return new Promise((res, rej) => {
      this.#pending.set(id, { res, rej });
      this.#write({ id, method, params });
    });
  }

  /**
   * A host → mod notification. Bounded (M1.11 slice 3 review): while the
   * child's stdin already holds more than MOD_NOTIFY_HIGH_WATER unread bytes
   * the notification is DROPPED (counted in droppedNotifications), so a mod
   * that stops reading can never grow the kernel's memory. Requests are not
   * dropped (they are bounded by the per-mod call queue and timeouts).
   */
  notify(method: string, params: Record<string, unknown>): boolean {
    if (this.#closed) return false;
    if ((this.#child.stdin?.writableLength ?? 0) > MOD_NOTIFY_HIGH_WATER) {
      this.droppedNotifications++;
      return false;
    }
    this.#write({ method, params });
    return true;
  }

  droppedNotifications = 0;

  close(err: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const w of this.#pending.values()) w.rej(err);
    this.#pending.clear();
  }
}

function errorObject(err: unknown): RpcErrorObject {
  if (err instanceof ModRefusal) {
    const r: Refusal = err.refusal;
    return { code: jsonRpcCodeFor(r.code), message: err.message, data: r };
  }
  if (err instanceof RefusedError) {
    // a kernel-side refusal (e.g. the log's label-relaxed or anchor-failed for a mod append): the code and reason only —
    // its message and data may wrap host paths or an underlying error, which never reach a mod (Aegis low, round 3)
    const r: Refusal = err.refusal;
    const reason = typeof r.data?.reason === 'string' ? r.data.reason : undefined;
    return { code: jsonRpcCodeFor(r.code), message: `refused ${r.code}${reason ? ` (${reason})` : ''}`, data: { ...r, data: reason ? { reason } : {} } };
  }
  return { code: -32603, message: 'internal error' }; // never leak a host stack to a mod
}
