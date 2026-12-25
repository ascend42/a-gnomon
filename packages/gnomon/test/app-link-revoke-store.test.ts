/**
 * @symbol #app-link
 *
 * #app-link step 2c (Aegis G1): the pending-revoke store. A revoke whose row cannot be written is saved in <home>, 0600,
 * written atomically; a restart honours it before anything is served; a missing file reads as none; a malformed file
 * reads as damaged and keeps its valid entries; a save that cannot land throws (the book keeps the revoke pending).
 */
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppGrantBook } from '../src/kernel/apps/grants.js';
import { fileRevokeStore, pendingRevokesPath } from '../src/kernel/apps/revoke-store.js';
import { HUMAN, LOG, T0, grantPayload, grantRow, root, row, trust } from './app-link-fixtures.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gnomon-app-revoke-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const APP_A = mintId('app');
const CARD_A = mintId('card');

describe('the file store', () => {
  it('round-trips the set, replaces it whole, and writes the file 0600', () => {
    const s = fileRevokeStore(home);
    expect(s.load()).toEqual({ entries: [], damaged: false });
    s.save([{ appId: APP_A, reason: 'human', by: HUMAN }]);
    expect(s.load()).toEqual({ entries: [{ appId: APP_A, reason: 'human', by: HUMAN }], damaged: false });
    expect(statSync(pendingRevokesPath(home)).mode & 0o777).toBe(0o600);
    s.save([]);
    expect(s.load()).toEqual({ entries: [], damaged: false });
  });

  it('a not-delivered revoke (by nobody) round-trips, and an appId the book does not know is accepted', () => {
    const s = fileRevokeStore(home);
    s.save([{ appId: APP_A, reason: 'not-delivered', by: null }]);
    expect(s.load()).toEqual({ entries: [{ appId: APP_A, reason: 'not-delivered', by: null }], damaged: false });
  });

  it('a malformed file is damaged; a bad entry beside good ones keeps the good ones', () => {
    writeFileSync(pendingRevokesPath(home), '{not json');
    expect(fileRevokeStore(home).load()).toEqual({ entries: [], damaged: true });
    writeFileSync(
      pendingRevokesPath(home),
      JSON.stringify({ format: 'gnomon-app-pending-revokes:v1', revokes: [{ appId: APP_A, reason: 'human', by: HUMAN }, { appId: 'nope', reason: 'human', by: null }] }),
    );
    expect(fileRevokeStore(home).load()).toEqual({ entries: [{ appId: APP_A, reason: 'human', by: HUMAN }], damaged: true });
  });

  it('a save that cannot land throws (the home is a regular file)', () => {
    const blocker = join(home, 'home-is-a-file');
    writeFileSync(blocker, 'x');
    expect(() => fileRevokeStore(blocker).save([{ appId: APP_A, reason: 'human', by: HUMAN }])).toThrow();
  });
});

describe('a revoke that is not in the log survives a stop', () => {
  it('a restart with the file honours the revoke before a grant is folded, and shows it as not saved', async () => {
    const failing = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: { append: () => Promise.reject(new Error('log down')), schedule: () => undefined },
      pending: fileRevokeStore(home),
    });
    failing.fold(row(1, 'grant.app', grantPayload(grantRow({ appId: APP_A, cardId: CARD_A }))));
    expect(await failing.revoke(APP_A, { reason: 'human', by: HUMAN })).toEqual({ ok: true, pending: true, changed: true });

    const restarted = new AppGrantBook({ logId: LOG, trust, root, revoke: { append: () => Promise.resolve(), schedule: () => undefined }, pending: fileRevokeStore(home) });
    expect(restarted.live(T0)).toHaveLength(0);
    restarted.fold(row(1, 'grant.app', grantPayload(grantRow({ appId: APP_A, cardId: CARD_A }))));
    expect(restarted.live(T0)).toHaveLength(0);
    expect(restarted.listed(T0).find((g) => g.appId === APP_A)?.revokePending).toBe(true);
    expect(await restarted.resumePending()).toBe(1);
    expect(fileRevokeStore(home).load().entries).toEqual([]);
    expect(restarted.listed(T0)).toHaveLength(0);
  });
});
