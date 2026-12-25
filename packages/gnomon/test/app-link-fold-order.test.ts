/**
 * @symbol #app-link
 *
 * #app-link step 3, review 2 and 3 (kernel/apps/grants.ts fold): the grant book folds the rows of its own kinds only, and
 * a row that lands late (an append that resolves after a later row was folded) still counts. `app.settings` and other
 * kinds never move the book's place, and the last seen and last refused times follow the row order, not the fold order.
 */
import { describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppGrantBook } from '../src/kernel/apps/grants.js';
import { LOG, T0, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';

function book(): AppGrantBook {
  return new AppGrantBook({
    logId: LOG,
    trust,
    root,
    revoke: { append: (() => Promise.resolve()) as never, schedule: () => undefined, retryBaseMs: 10, retryMaxMs: 100 },
  });
}

function grantRowAt(seq: number, g: ReturnType<typeof grantRow>) {
  return row(seq, 'grant.app', grantPayload(g));
}

function grantAt(seq: number, appId: string, cardId: string) {
  // a different identifier per app: only the newest grant of one identity is live
  return grantRowAt(seq, grantRow({ appId, cardId, identifier: `com.example.${cardId.slice(-6).toLowerCase()}` }));
}

const APP_A = mintId('app');
const APP_B = mintId('app');
const CARD_A = mintId('card');
const CARD_B = mintId('card');

describe('the grant book folds its own kinds, in whatever order they land', () => {
  it('an app.settings row folded before a grant does not hold the grant back', () => {
    const b = book();
    b.fold(row(6, 'app.settings', { scope: { kind: 'all' }, rev: 1, values: {} }));
    b.fold(grantAt(5, APP_A, CARD_A));
    expect(b.get(APP_A, T0 + 1000)?.appId).toBe(APP_A);
    expect(b.live(T0 + 1000).map((g) => g.appId)).toEqual([APP_A]);
  });

  it('two critical grant rows that land out of order are both live', () => {
    const b = book();
    b.fold(grantAt(7, APP_B, CARD_B));
    b.fold(grantAt(5, APP_A, CARD_A));
    expect(b.live(T0 + 1000).map((g) => g.appId).sort()).toEqual([APP_A, APP_B].sort());
  });

  it('a replayed row is still ignored: the same seq folded twice adds nothing', () => {
    const b = book();
    b.fold(grantAt(5, APP_A, CARD_A));
    b.fold(grantAt(5, APP_A, CARD_A));
    expect(b.live(T0 + 1000)).toHaveLength(1);
  });

  it('the last seen time follows the row order: an older connected row that lands late does not overwrite a newer one', () => {
    const b = book();
    const connected = (seq: number, at: string) => row(seq, 'app.connected', { appId: APP_A, cdhash: 'c'.repeat(64), version: '1' }, { at });
    b.fold(connected(9, ISO(9)));
    b.fold(connected(7, ISO(7)));
    expect(b.lastSeen(APP_A)).toBe(ISO(9));
  });

  it('the last refused row follows the row order too', () => {
    const b = book();
    const refused = (seq: number, why: string) => row(seq, 'app.refused', { appId: APP_A, why }, { at: ISO(seq) });
    b.fold(refused(9, 'wrong-program'));
    b.fold(refused(7, 'program-changed'));
    expect(b.lastRefused(APP_A)).toEqual({ at: ISO(9), why: 'wrong-program' });
  });
});

function ISO(seq: number): string {
  return new Date(T0 + seq * 1000).toISOString();
}
