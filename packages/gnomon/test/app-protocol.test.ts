/**
 * #app-protocol (design 2.1, 2.2): the JSON-RPC 2.0 lines of gnomon-app:v1. The kernel's reading of an app is strict
 * (closed keys, known methods, value rules, the 16 KiB limit); the app's reading of Gnomon is tolerant of extra fields.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AppProtocolError,
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  parseFromGnomon,
  parseRequest,
} from '../src/kernel/apps/protocol.js';

const APP_ID = 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ';
const B64_65 = Buffer.alloc(65, 4).toString('base64');
const B64_64 = Buffer.alloc(64, 9).toString('base64');
const ALIAS = 's_00000000000000000000000001';
const ALL_HELLO = { protocols: ['gnomon-app:v1'], mode: 'auth', commit: Buffer.alloc(32, 1).toString('base64') };

function refusal(fn: () => unknown): string | 'accepted' {
  try {
    fn();
    return 'accepted';
  } catch (err) {
    if (err instanceof AppProtocolError) return err.reason;
    throw err;
  }
}

describe('#app-protocol: the app writes, Gnomon reads (strict)', () => {
  it('every request method round-trips through the encoder and the strict reader', () => {
    const hello = parseRequest(encodeRequest(1, 'hello', ALL_HELLO));
    expect(hello).toEqual({ id: 1, method: 'hello', params: ALL_HELLO });
    const auth = parseRequest(encodeRequest('a', 'auth', { clientEphemeral: B64_65, sig: B64_64, appId: APP_ID }));
    expect(auth.method).toBe('auth');
    const pair = parseRequest(encodeRequest(2, 'pair', { clientEphemeral: B64_65, sig: B64_64, publicKey: B64_65 }));
    expect(pair.method).toBe('pair');
    expect(parseRequest(encodeRequest(3, 'view', {})).method).toBe('view');
    expect(parseRequest(encodeRequest(4, 'show', { alias: ALIAS })).params).toEqual({ alias: ALIAS });
  });

  it('refuses an extra key at the top level and in the params', () => {
    const line = JSON.parse(encodeRequest(1, 'view', {}));
    expect(refusal(() => parseRequest(JSON.stringify({ ...line, extra: true })))).toBe('bad-envelope');
    expect(refusal(() => parseRequest(JSON.stringify({ ...line, method: 'show', params: { alias: ALIAS, extra: 1 } })))).toBe('bad-params');
  });

  it('refuses a wrong tag or version', () => {
    const line = JSON.parse(encodeRequest(1, 'view', {}));
    expect(refusal(() => parseRequest(JSON.stringify({ ...line, rpc: 'gnomon-app:v2' })))).toBe('bad-tag');
    expect(refusal(() => parseRequest(JSON.stringify({ ...line, jsonrpc: '1.0' })))).toBe('bad-envelope');
  });

  it('refuses an unknown method, a missing id, and a notification the app may not send', () => {
    const line = JSON.parse(encodeRequest(1, 'view', {}));
    expect(refusal(() => parseRequest(JSON.stringify({ ...line, method: 'delete' })))).toBe('unknown-method');
    expect(refusal(() => parseRequest(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', method: 'view', params: {} })))).toBe('bad-envelope');
    expect(refusal(() => parseRequest(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: 9, method: 'bye', params: { why: 'revoked' } })))).toBe('unknown-method');
  });

  it('refuses a bad value: a non-canonical base64 field, a malformed app id, an unknown mode', () => {
    expect(refusal(() => parseRequest(encodeRequest(1, 'hello', { ...ALL_HELLO, commit: 'QUJD*RA==' })))).toBe('bad-params');
    expect(refusal(() => parseRequest(encodeRequest(1, 'auth', { clientEphemeral: B64_65, sig: B64_64, appId: 'app:short' })))).toBe('bad-params');
    expect(refusal(() => parseRequest(encodeRequest(1, 'hello', { ...ALL_HELLO, mode: 'sign' })))).toBe('bad-params');
    expect(refusal(() => parseRequest(encodeRequest(1, 'show', { alias: 's_short' })))).toBe('bad-params');
  });

  it('refuses a line over 16 KiB', () => {
    const big = 'x'.repeat(16 * 1024);
    const line = JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', id: 1, method: 'hello', params: { ...ALL_HELLO, protocols: [big] } });
    expect(refusal(() => parseRequest(line))).toBe('too-long');
  });

  it('refuses broken JSON below the limit', () => {
    expect(refusal(() => parseRequest('{not json'))).toBe('bad-json');
  });

  it('the encoder refuses what the app may not write (closed keys)', () => {
    expect(refusal(() => encodeRequest(1, 'show', { alias: ALIAS, sneaky: true }))).toBe('bad-params');
    expect(refusal(() => encodeRequest(1, 'view', { extra: 1 }))).toBe('bad-params');
  });
});

describe('#app-protocol: Gnomon writes, the app reads (tolerant of extra fields)', () => {
  it('results, errors and notifications round-trip', () => {
    const authed = { appId: APP_ID, scopes: ['show', 'view'], names: ['branch'], limits: { batchMs: 250, showPerMinute: 6, maxSessions: 256 }, gnomonVersion: '8.3.0' };
    const r = parseFromGnomon(encodeResult(7, 'auth', authed));
    expect(r).toEqual({ kind: 'result', id: 7, result: authed });
    const n = parseFromGnomon(encodeNotification('paired', { appId: APP_ID }));
    expect(n).toEqual({ kind: 'notification', method: 'paired', params: { appId: APP_ID } });
    const e = parseFromGnomon(encodeError(null, { code: 'UNSUPPORTED', reason: 'no-shared-protocol', next: 'update-app', protocols: ['gnomon-app:v1'] }));
    expect(e).toEqual({ kind: 'error', id: null, error: { code: 'UNSUPPORTED', reason: 'no-shared-protocol', next: 'update-app', protocols: ['gnomon-app:v1'] } });
  });

  it('the error carries the closed code in message and data, and JSON-RPC code -32000', () => {
    const line = JSON.parse(encodeError(3, { code: 'RATE_LIMITED', reason: 'rate-limited', next: 'retry', retryAfterMs: 4000 }));
    expect(line.error.code).toBe(-32000);
    expect(line.error.message).toBe('RATE_LIMITED');
    expect(line.error.data.retryAfterMs).toBe(4000);
  });

  it('the app ignores extra fields it does not read, at every level', () => {
    const line = JSON.parse(encodeResult(1, 'pair', { state: 'waiting' }));
    const tolerant = parseFromGnomon(JSON.stringify({ ...line, futureField: 1, result: { state: 'waiting', newThing: [1] } }));
    expect(tolerant).toEqual({ kind: 'result', id: 1, result: { state: 'waiting', newThing: [1] } });
  });

  it('a notification without its required keys is refused, and an unknown method too', () => {
    expect(refusal(() => parseFromGnomon(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', method: 'paired', params: {} })))).toBe('bad-notification');
    expect(refusal(() => parseFromGnomon(JSON.stringify({ jsonrpc: '2.0', rpc: 'gnomon-app:v1', method: 'hello-again', params: {} })))).toBe('unknown-method');
  });

  it('the app reader keeps the shared envelope rule: exactly one of result, error and method (the kit and Swift read the same cases)', () => {
    const { cases } = JSON.parse(readFileSync(new URL('../../gnomon-app/vectors/envelope-shapes.json', import.meta.url), 'utf8')) as { cases: Array<{ name: string; ok: boolean; line: string }> };
    expect(cases.length).toBeGreaterThan(10);
    for (const c of cases) expect(refusal(() => parseFromGnomon(c.line)) === 'accepted', c.name).toBe(c.ok);
  });

  it('Gnomon refuses to write an unclosed result or a bad notification', () => {
    expect(refusal(() => encodeResult(1, 'view', { rev: 1, at: 'now', truncated: false, sessions: [], extra: 1 }))).toBe('bad-result');
    expect(refusal(() => encodeNotification('bye', { why: 'sleeping' }))).toBe('bad-notification');
    expect(refusal(() => encodeError(1, { code: 'NOPE' } as never))).toBe('bad-error');
  });

  it('Gnomon refuses to write a line over the 4 MiB limit toward the app', () => {
    const session = { alias: ALIAS, project: { alias: 'p_00000000000000000000000001' }, agent: 'claude', state: 'idle', changedAt: '2026-12-25T10:00:00.000Z' };
    const sessions = Array.from({ length: 4096 }, () => ({ ...session, title: 'y'.repeat(1000) }));
    expect(refusal(() => encodeResult(1, 'view', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions }))).toBe('too-long');
  });
  it('an agent this version does not know is accepted by the reader, and by the encoder', () => {
    const session = { alias: 's_00000000000000000000000001', project: { alias: 'p_00000000000000000000000001' }, agent: 'codex', state: 'working', changedAt: '2026-12-25T10:00:00.000Z' };
    const line = encodeResult(4, 'view', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [session] });
    const read = parseFromGnomon(line);
    expect(read).toEqual({ kind: 'result', id: 4, result: { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [session] } });
  });
  it('bye with paused is written and read, and pair.ended does not take it', () => {
    expect(parseFromGnomon(encodeNotification('bye', { why: 'paused' }))).toEqual({ kind: 'notification', method: 'bye', params: { why: 'paused' } });
    expect(refusal(() => encodeNotification('pair.ended', { why: 'paused' }))).toBe('bad-notification');
  });

  it('the app-limit refusal and every next value are written and read', () => {
    const app = parseFromGnomon(encodeError(5, { code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' }));
    expect(app).toEqual({ kind: 'error', id: 5, error: { code: 'BAD_REQUEST', reason: 'app-limit', next: 'none' } });
    for (const next of ['retry', 'pair', 'update-app', 'update-gnomon', 'none'] as const) {
      const read = parseFromGnomon(encodeError(6, { code: 'UNAVAILABLE', reason: 'unavailable', next }));
      expect(read).toEqual({ kind: 'error', id: 6, error: { code: 'UNAVAILABLE', reason: 'unavailable', next } });
    }
  });
});
