/**
 * The recorded fixtures say what the kernel does (packages/gnomon/src/kernel/apps/connection.ts), so an app that learns
 * from them learns the right thing. S4: the two retryable show refusals are UNAVAILABLE and retry, as the kernel sends
 * them (connection.ts:182 and 184). S5: a revoked or expired connection ends at its bye, and not-paired is the answer to
 * a sign-in. S7: a missed change asks for a snapshot only, with no reset.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Frame {
  reply?: { method: string; result: Record<string, unknown> };
  notify?: { method: string; params: Record<string, unknown> };
  error?: { code: string; reason: string; next: string; retryAfterMs?: number };
  to?: string;
}
interface Fixture {
  handshake: string;
  frames: Frame[];
  after: string;
}

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (name: string): Fixture => JSON.parse(readFileSync(path.join(PKG, 'fixtures', `${name}.json`), 'utf8')) as Fixture;

describe('show refusals in the fixture match the kernel', () => {
  const shows = load('show-and-refusals').frames.filter((f) => f.error !== undefined).map((f) => f.error!);

  it('in-use and password-open are UNAVAILABLE and retry (connection.ts:182, 184)', () => {
    const byReason = new Map(shows.map((e) => [e.reason, e]));
    expect(byReason.get('in-use')).toEqual({ code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' });
    expect(byReason.get('password-open')).toEqual({ code: 'UNAVAILABLE', reason: 'password-open', next: 'retry' });
  });

  it('the other refusals keep the kernel codes (connection.ts:179-186)', () => {
    const byReason = new Map(shows.map((e) => [e.reason, e]));
    expect(byReason.get('not-found')).toEqual({ code: 'NOT_FOUND', reason: 'not-found', next: 'none' });
    expect(byReason.get('not-allowed')).toEqual({ code: 'FORBIDDEN', reason: 'not-allowed', next: 'none' });
    expect(byReason.get('rate-limited')).toEqual({ code: 'RATE_LIMITED', reason: 'rate-limited', next: 'retry', retryAfterMs: 4000 });
    expect(byReason.get('no-window')).toEqual({ code: 'UNAVAILABLE', reason: 'no-window', next: 'retry' });
  });
});

describe('the end of a connection in the fixtures', () => {
  it.each(['revoked', 'expired'])('%s ends at its bye: nothing follows it on the connection (S5)', (name) => {
    const frames = load(name).frames;
    const last = frames[frames.length - 1]!;
    expect(last.notify?.method).toBe('bye');
    expect(frames.some((f) => f.notify?.method === 'not-paired')).toBe(false);
    expect(load(name).after).toBe('close');
  });

  it('a sign-in answered by an encrypted not-paired exists (S5)', () => {
    const f = load('not-paired-on-sign-in');
    expect(f.handshake).toBe('auth');
    expect(f.frames).toEqual([{ notify: { method: 'not-paired', params: {} } }]);
    expect(f.after).toBe('close');
  });

  it('a sign-in answered by a plain not-paired error, before step 4, exists (connection.ts:502)', () => {
    const f = load('unknown-app-on-sign-in');
    expect(f.frames).toEqual([{ error: { code: 'AUTH', reason: 'not-paired', next: 'pair' }, to: 'step' }]);
    expect(f.after).toBe('close');
  });

  it('a sign-in answered by bye paused, before any view, exists (connection.ts:566)', () => {
    const f = load('paused-on-sign-in');
    expect(f.frames).toEqual([{ notify: { method: 'bye', params: { why: 'paused' } } }]);
    expect(f.after).toBe('close');
  });

  it('a pairing refused by a plain error to hello exists (connection.ts:441-470)', () => {
    const f = load('pairing-closed');
    expect(f.handshake).toBe('pair');
    expect(f.frames).toEqual([{ error: { code: 'FORBIDDEN', reason: 'pairing-closed', next: 'pair' }, to: 'hello' }]);
  });
});

describe('a missed change (S7)', () => {
  it('asks for a snapshot only: no reset, and the snapshot answers the view request', () => {
    const frames = load('missed-change').frames;
    expect(frames.some((f) => f.notify?.method === 'view.reset')).toBe(false);
    const last = frames[frames.length - 1]!;
    expect(last.reply?.method).toBe('view');
    expect(last.reply?.result.rev).toBe(8);
  });
});

describe('the fixtures are on disk', () => {
  it('every fixture the tests name exists', () => {
    for (const name of ['not-paired-on-sign-in', 'unknown-app-on-sign-in', 'paused-on-sign-in', 'pairing-closed']) {
      expect(existsSync(path.join(PKG, 'fixtures', `${name}.json`)), name).toBe(true);
    }
  });
});
