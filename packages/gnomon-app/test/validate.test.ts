/**
 * S12: two readers of the same schemas. `validateMessage` is the strict check for a message an app writes (closed keys,
 * canonical base64, exact key and commit lengths, a well-formed protocol name). `readIncoming` is the tolerant reader for a
 * message Gnomon sends: an extra field is fine, and so is an agent it does not know. Both refuse what they read wrongly,
 * and an inherited name (constructor, toString) is never a known key.
 */
import { describe, expect, it } from 'vitest';
import { readIncoming, validateMessage } from '../src/validate.ts';

const SESSION = {
  alias: 's_00000000000000000000000001',
  project: { alias: 'p_00000000000000000000000001' },
  agent: 'claude',
  state: 'idle',
  changedAt: '2026-12-25T10:00:00.000Z',
};
const B64_65 = Buffer.alloc(65, 4).toString('base64'); // 0x04 first: a point's shape
const B64_32 = Buffer.alloc(32, 1).toString('base64');
const B64_64 = Buffer.alloc(64, 2).toString('base64');
const HELLO = { protocols: ['gnomon-app:v1'], mode: 'auth', commit: B64_32 };

describe('the strict check, for what an app writes', () => {
  it('accepts a well-formed hello', () => {
    expect(validateMessage('hello', HELLO)).toEqual([]);
  });

  it('refuses an extra field', () => {
    expect(validateMessage('hello', { ...HELLO, extra: 1 })).not.toEqual([]);
  });

  it('refuses a commit of the wrong length (32 bytes, canonical)', () => {
    expect(validateMessage('hello', { ...HELLO, commit: B64_32 + 'AAAA' })).not.toEqual([]);
    expect(validateMessage('hello', { ...HELLO, commit: Buffer.alloc(31, 1).toString('base64') })).not.toEqual([]);
  });

  it('refuses non-canonical base64: the same bytes with nonzero padding bits', () => {
    // 32 bytes end in two data characters and one '='. The third character's two low bits must be zero; setting one
    // keeps the same bytes for a lenient decoder, so only the re-encoding check refuses it.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const canonicalAt42 = alphabet.indexOf(B64_32[42]!);
    expect(canonicalAt42 % 4).toBe(0);
    const altered = B64_32.slice(0, 42) + alphabet[canonicalAt42 + 1] + '=';
    expect(Buffer.from(altered, 'base64').equals(Buffer.from(B64_32, 'base64'))).toBe(true);
    expect(validateMessage('hello', { ...HELLO, commit: altered })).not.toEqual([]);
  });

  it('refuses a malformed protocol name in hello', () => {
    expect(validateMessage('hello', { ...HELLO, protocols: ['Gnomon:v1'] })).not.toEqual([]);
    expect(validateMessage('hello', { ...HELLO, protocols: ['gnomon-app'] })).not.toEqual([]);
    expect(validateMessage('hello', { ...HELLO, protocols: ['gnomon-app:v1'] })).toEqual([]);
  });

  it('refuses a public key that is not 65 bytes', () => {
    expect(validateMessage('pairStep', { clientEphemeral: B64_65, sig: B64_64, publicKey: B64_32 })).not.toEqual([]);
    expect(validateMessage('pairStep', { clientEphemeral: B64_65, sig: B64_64, publicKey: B64_65 })).toEqual([]);
  });

  it('refuses an inherited name as an extra key (constructor is not a known key)', () => {
    const payload = JSON.parse('{"appId":"app:01HZZZZZZZZZZZZZZZZZZZZZZZ","constructor":1}') as Record<string, unknown>;
    expect(validateMessage('paired', payload)).not.toEqual([]);
    expect(readIncoming('paired', payload)).toEqual([]);
  });
});

describe('the tolerant reader, for what Gnomon sends', () => {
  it('accepts an extra field on a message and on a session', () => {
    expect(readIncoming('paired', { appId: 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ', later: true })).toEqual([]);
    expect(readIncoming('viewSnapshot', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [{ ...SESSION, newField: 'x' }] })).toEqual([]);
  });

  it('accepts an agent it does not know', () => {
    expect(readIncoming('viewSnapshot', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [{ ...SESSION, agent: 'codex' }] })).toEqual([]);
  });

  it('still refuses what it reads wrongly: a missing field, a bad state, a bad alias', () => {
    expect(readIncoming('viewSnapshot', { rev: 1, at: '2026-12-25T10:00:00.000Z', truncated: false, sessions: [{ ...SESSION, state: 'sleeping' }] })).not.toEqual([]);
    expect(readIncoming('show', { alias: 's_short' })).not.toEqual([]);
    expect(readIncoming('bye', {})).not.toEqual([]);
  });

  it('refuses a non-canonical base64 result field, as the channel does (R5)', () => {
    const result = { protocol: 'gnomon-app:v1', serverEphemeral: 'BB', serverKeyId: `gkey:v1:${'0'.repeat(64)}`, server: { publicKey: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----' }, serverSig: B64_64 };
    expect(readIncoming('result', result)).not.toEqual([]);
  });
});
