/**
 * The envelope's shape, judged the same way by the TypeScript reader and the Swift reader (round 4, B1). Both read
 * vectors/envelope-shapes.json: each case's verdict must be the same in both. A line with `error: null` and a result, or with
 * an error object and a result, or with a result and a method, is refused by both.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeError, encodeResult, envelopeShapeProblem, readGnomonLine, AppProtocolError } from '../src/index.ts';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VECTOR = JSON.parse(readFileSync(path.join(PKG, 'vectors', 'envelope-shapes.json'), 'utf8')) as {
  cases: Array<{ name: string; ok: boolean; line: string }>;
};

describe('the envelope shape, from the shared vector (TypeScript side)', () => {
  it.each(VECTOR.cases)('$name: the verdict is $ok', ({ line, ok }) => {
    expect(envelopeShapeProblem(line) === undefined).toBe(ok);
  });

  it('a grant that also says error is null is refused at step 3, as the vector says', () => {
    const b1 = VECTOR.cases.find((c) => c.name.startsWith('error null with a result'))!.line;
    expect(() => readGnomonLine(b1, 'step')).toThrow(AppProtocolError);
  });

  it('a plain error that also carries a result is refused at step 3, not read as the error', () => {
    const both = VECTOR.cases.find((c) => c.name === 'an error object with a result')!.line;
    expect(() => readGnomonLine(both, 'step')).toThrow(AppProtocolError);
  });

  it('a well-formed plain error at step 3 is still read', () => {
    expect(readGnomonLine(encodeError(2, { code: 'AUTH', reason: 'not-paired', next: 'pair' }), 'step')).toMatchObject({ kind: 'error', authenticated: false });
  });

  it('a well-formed plain result at hello is still read', () => {
    expect(readGnomonLine(encodeResult(1, 'hello', { protocol: 'gnomon-app:v1', serverEphemeral: 'AAAA', serverKeyId: 'gkey:v1:00', server: { publicKey: 'k' }, serverSig: 'AAAA' }), 'hello')).toMatchObject({ kind: 'result' });
  });
});
