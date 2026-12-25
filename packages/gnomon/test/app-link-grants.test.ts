/**
 * @symbol #app-link
 *
 * #app-link step 2c, the grant book (kernel/apps/grants.ts): a grant counts only when it is a kernel-key row whose
 * root signature covers exactly the grant and names this log; the first valid grant per app and each card count once;
 * a revoke is final whatever the row order and survives a restart; only the newest grant per identity is live; expiry
 * never runs backwards; a revoke drops listeners first and retries a failed write. Also the narrowing list.
 */
import { describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppGrantBook, appsStatus } from '../src/kernel/apps/grants.js';
import { anchorNow, isNarrowingRow } from '../src/kernel/log/narrowing.js';
import { HUMAN, IDENT, KEY_K, KEY_OTHER, LOG, ROOT, T0, TEAM, grantPayload, grantRow, root, row, rootSig, trust } from './app-link-fixtures.js';

const ISO = (ms: number): string => new Date(ms).toISOString();

function book(opts: { append?: (kind: string, p: unknown) => Promise<void>; schedule?: (fn: () => void, ms: number) => void } = {}): AppGrantBook {
  const append = opts.append ?? (() => Promise.resolve());
  return new AppGrantBook({
    logId: LOG,
    trust,
    root,
    revoke: { append: append as never, schedule: opts.schedule ?? (() => undefined), retryBaseMs: 10, retryMaxMs: 100 },
  });
}

/** A valid grant row for one app: its row seq and payload. */
function grantAt(seq: number, appId: string, cardId: string, o: Partial<Parameters<typeof grantRow>[0]> = {}) {
  const g = grantRow({ appId, cardId, ...o });
  return row(seq, 'grant.app', grantPayload(g));
}

const APP_A = mintId('app');
const APP_B = mintId('app');
const APP_C = mintId('app');

const CARD_A = mintId('card');
const CARD_B = mintId('card');
const CARD_C = mintId('card');

describe('grant.app: which grants count', () => {
  it('a valid kernel-key grant is live, listed and found by identity', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { names: ['project'], scopes: ['show', 'view'] }));
    const now = T0 + 1000;
    expect(b.live(now).map((g) => g.appId)).toEqual([APP_A]);
    expect(b.get(APP_A, now)?.names).toEqual(['project']);
    expect(b.liveFor(TEAM, IDENT, now)?.appId).toBe(APP_A);
    expect(b.listed(now).map((g) => g.appId)).toEqual([APP_A]);
  });

  it('a junk first row does not block the valid one', () => {
    const b = book();
    const bad = grantRow({ appId: APP_A, cardId: CARD_A });
    b.fold(row(1, 'grant.app', { appId: APP_A, grant: bad, sig: rootSig(bad, 'gkey-p256:v1:' + 'b'.repeat(64)), by: HUMAN })); // another signer
    b.fold(row(2, 'grant.app', { appId: APP_A, grant: bad, sig: { signer: ROOT, sig: Buffer.from('GOOD:tampered').toString('base64') }, by: HUMAN })); // not over this grant
    b.fold(row(3, 'grant.app', { appId: APP_A, grant: { ...bad, names: ['title'] }, sig: rootSig(bad), by: HUMAN })); // a changed grant
    b.fold(grantAt(4, APP_A, CARD_A));
    expect(b.live(T0)).toHaveLength(1);
  });

  it('a grant for another log does not count', () => {
    const b = book();
    const other = mintId('log');
    b.fold(row(1, 'grant.app', grantPayload(grantRow({ appId: APP_A, cardId: CARD_A, logId: other }))));
    expect(b.live(T0)).toHaveLength(0);
    b.fold(grantAt(2, APP_A, CARD_A));
    expect(b.live(T0)).toHaveLength(1);
  });

  it('a grant from a key that is not the kernel key does not count', () => {
    const b = book();
    b.fold(row(1, 'grant.app', grantPayload(grantRow({ appId: APP_A, cardId: CARD_A })), { keyId: KEY_OTHER }));
    b.fold(row(2, 'grant.app', grantPayload(grantRow({ appId: APP_B, cardId: CARD_B })), { principal: 'p:other/x' }));
    expect(b.live(T0)).toHaveLength(0);
  });

  it('the first valid grant per app counts; a second copy of the same grant adds nothing', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { names: ['title'] }));
    b.fold(grantAt(2, APP_A, CARD_B, { names: ['branch', 'project', 'title'] }));
    expect(b.live(T0)).toHaveLength(1);
    expect(b.get(APP_A, T0)?.names).toEqual(['title']);
  });

  it('each cardId works once: a reused card gives a second app nothing', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(grantAt(2, APP_B, CARD_A, { identifier: 'com.example.other' }));
    expect(b.live(T0).map((g) => g.appId)).toEqual([APP_A]);
  });

  it('a row is refused when its payload is not the closed grant shape', () => {
    const b = book();
    b.fold(row(1, 'grant.app', { appId: APP_A, grant: { ...grantRow({ appId: APP_A, cardId: CARD_A }), extra: 1 }, sig: { signer: ROOT, sig: 'x' }, by: HUMAN }));
    expect(b.live(T0)).toHaveLength(0);
  });

  it('a replayed row is idempotent', () => {
    const b = book();
    const r = grantAt(1, APP_A, CARD_A);
    b.fold(r);
    b.fold(r);
    expect(b.live(T0)).toHaveLength(1);
  });
});

describe('app.revoked: final, whatever the order, and across a restart', () => {
  it('a revoke row cuts a grant and the grant stays revoked after a restart (replay of the same rows)', () => {
    const rows = [grantAt(1, APP_A, CARD_A), row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN })];
    const first = book();
    rows.forEach((r) => first.fold(r));
    expect(first.live(T0)).toHaveLength(0);
    const restarted = book();
    rows.forEach((r) => restarted.fold(r));
    expect(restarted.live(T0)).toHaveLength(0);
    expect(restarted.wasRevoked(APP_A)).toBe('human');
  });

  it('the same grant again after its revoke is refused (a copy, a new seq, the same card)', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    b.fold(grantAt(3, APP_A, CARD_A));
    b.fold(grantAt(4, APP_A, CARD_B));
    expect(b.live(T0)).toHaveLength(0);
  });

  it('a revoke that comes before its grant still holds the grant back', () => {
    const b = book();
    b.fold(row(1, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    b.fold(grantAt(2, APP_A, CARD_A));
    expect(b.live(T0)).toHaveLength(0);
  });

  it('app.revoked counts from any key in the chain, but not from another principal', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }, { keyId: KEY_OTHER }));
    expect(b.live(T0)).toHaveLength(0);

    const c = book();
    c.fold(grantAt(1, APP_B, CARD_B));
    c.fold(row(2, 'app.revoked', { appId: APP_B, reason: 'human', by: HUMAN }, { principal: 'p:other/x' }));
    expect(c.live(T0)).toHaveLength(1);
  });

  it('a revoke with a malformed payload does not count', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'nope', by: HUMAN }, { keyId: KEY_OTHER }));
    expect(b.live(T0)).toHaveLength(1);
  });

  it('listeners hear a cut once, from a row or from a revoke', () => {
    const b = book();
    const heard: string[] = [];
    b.onRevoke((id, reason) => heard.push(`${id}:${reason}`));
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    b.fold(row(3, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    expect(heard).toEqual([`${APP_A}:human`]);
  });
});

describe('revoke: end in memory, tell listeners, then write; a failed write is retried', () => {
  it('tells listeners before the row is written, then writes it', async () => {
    const order: string[] = [];
    const b = book({
      append: async (kind) => {
        order.push(`write:${kind}`);
      },
    });
    b.onRevoke((id, reason) => order.push(`listener:${id}:${reason}`));
    b.fold(grantAt(1, APP_A, CARD_A));
    const r = await b.revoke(APP_A, { reason: 'human', by: HUMAN });
    expect(r).toEqual({ ok: true, pending: false, changed: true });
    expect(order).toEqual([`listener:${APP_A}:human`, 'write:app.revoked']);
    expect(b.live(T0)).toHaveLength(0);
  });

  it('the grant is cut in memory at once, even while the write is still failing', async () => {
    let calls = 0;
    const scheduled: Array<() => void> = [];
    const b = book({
      append: async () => {
        calls++;
        if (calls === 1) throw new Error('disk full');
      },
      schedule: (fn) => scheduled.push(fn),
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    const r = await b.revoke(APP_A, { reason: 'human', by: HUMAN });
    expect(r).toEqual({ ok: true, pending: true, changed: true });
    expect(b.live(T0)).toHaveLength(0);
    const shown = b.listed(T0).find((g) => g.appId === APP_A);
    expect(shown?.revokePending).toBe(true);
    expect(scheduled).toHaveLength(1);
    scheduled[0]!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toBe(2);
    expect(b.listed(T0)).toHaveLength(0);
  });

  it('a revoke of an unknown app is not-found; a second revoke changes nothing', async () => {
    const b = book();
    expect(await b.revoke(APP_C, { reason: 'human', by: HUMAN })).toEqual({ ok: false, why: 'not-found' });
    b.fold(grantAt(1, APP_A, CARD_A));
    await b.revoke(APP_A, { reason: 'human', by: HUMAN });
    expect(await b.revoke(APP_A, { reason: 'human', by: HUMAN })).toEqual({ ok: true, pending: false, changed: false });
  });
});

describe('a revoke whose append reports failure but whose row landed', () => {
  it('the landed row clears the pending revoke, and the retry writes nothing', async () => {
    let calls = 0;
    const scheduled: Array<() => void> = [];
    const b = book({
      append: async () => {
        calls++;
        throw new Error('reported failure');
      },
      schedule: (fn) => scheduled.push(fn),
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    expect(await b.revoke(APP_A, { reason: 'human', by: HUMAN })).toEqual({ ok: true, pending: true, changed: true });
    expect(b.listed(T0).find((g) => g.appId === APP_A)?.revokePending).toBe(true);
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    expect(b.listed(T0)).toHaveLength(0);
    scheduled.forEach((fn) => fn());
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toBe(1);
    expect(b.wasRevoked(APP_A)).toBe('human');
  });
});

describe('newest per identity: pairing again leaves one key', () => {
  it('only the newest valid grant for a team and identifier is live', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(grantAt(2, APP_B, CARD_B));
    expect(b.live(T0).map((g) => g.appId)).toEqual([APP_B]);
  });

  it('a newer grant keeps the older one dead even after the newer one is revoked', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(grantAt(2, APP_B, CARD_B));
    b.fold(row(3, 'app.revoked', { appId: APP_B, reason: 'human', by: HUMAN }));
    expect(b.live(T0)).toHaveLength(0);
  });

  it('the newest is the one with the higher log position, whatever order the rows arrive in (Aegis N2)', () => {
    const b = book();
    // the newer pairing's row lands first; the older one's row resolves later, so it must not take over
    b.fold(grantAt(2, APP_B, CARD_B));
    b.fold(grantAt(1, APP_A, CARD_A));
    expect(b.live(T0).map((g) => g.appId)).toEqual([APP_B]);
  });

  it('a different identifier is a different key', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(grantAt(2, APP_B, CARD_B, { identifier: 'com.example.other' }));
    expect(b.live(T0).map((g) => g.appId).sort()).toEqual([APP_A, APP_B].sort());
  });
});

describe('expiry: the later of the clock and the log', () => {
  it('a grant is live until its end, and not after', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { until: ISO(T0 + 3600_000) }));
    expect(b.live(T0 + 3599_000)).toHaveLength(1);
    expect(b.live(T0 + 3600_000)).toHaveLength(0);
  });

  it('turning the clock back does not revive an expired grant: the log time counts', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { until: ISO(T0 + 3600_000) }));
    expect(b.live(T0 + 60_000, T0 + 7200_000)).toHaveLength(0);
    expect(b.get(APP_A, T0 + 60_000, T0 + 7200_000)).toBeNull();
  });

  it('a grant with no end stays live', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { until: null }));
    expect(b.live(T0 + 10 * 365 * 86400_000)).toHaveLength(1);
  });
});

describe('status.apps (the design shape)', () => {
  it('lists live apps with the descriptor keys, the connected flag and the last refusal', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(row(2, 'app.connected', { appId: APP_A, cdhash: 'a'.repeat(40) }, { at: '2027-01-01T00:00:05.000Z' }));
    b.fold(row(3, 'app.refused', { appId: APP_A, why: 'wrong-program' }, { at: '2027-01-01T00:00:09.000Z' }));
    const s = appsStatus({
      available: { available: true },
      pairing: null,
      grants: b,
      settings: { scopes: () => [{ scope: { kind: 'all' }, rev: 2, values: { pace: 400 } }] },
      connected: new Set([APP_A]),
      now: T0,
    });
    expect(s.available).toEqual({ available: true });
    expect(s.pairing).toBeNull();
    expect(s.settings).toEqual([{ scope: { kind: 'all' }, rev: 2, values: { pace: 400 } }]);
    expect(s.apps).toHaveLength(1);
    const a = s.apps[0]!;
    expect(Object.keys(a).sort()).toEqual(['appId', 'binding', 'connected', 'lastRefused', 'lastSeenAt', 'names', 'pairedAt', 'revokePending', 'scopes', 'until'].sort());
    expect(a.connected).toBe(true);
    expect(a.lastSeenAt).toBe('2027-01-01T00:00:05.000Z');
    expect(a.lastRefused).toEqual({ at: '2027-01-01T00:00:09.000Z', why: 'wrong-program' });
    expect(a.binding).toEqual({ kind: 'code-signature', teamId: TEAM, identifier: IDENT, profile: 'developer-id' });
  });

  it('shows a closed app whose revoke is pending, and nothing superseded', () => {
    const b = book({ append: () => Promise.reject(new Error('down')) });
    b.fold(grantAt(1, APP_A, CARD_A));
    void b.revoke(APP_A, { reason: 'human', by: HUMAN });
    const s = appsStatus({ available: { available: false, why: 'no-root' }, pairing: { until: ISO(T0), triesLeft: 5 }, grants: b, settings: { scopes: () => [] }, connected: new Set(), now: T0 });
    expect(s.apps.map((a) => a.revokePending)).toEqual([true]);
    expect(s.available).toEqual({ available: false, why: 'no-root' });
  });
});

describe('narrowing list', () => {
  it('app.revoked narrows from any key and is anchored at once', () => {
    expect(isNarrowingRow('app.revoked', {})).toBe(true);
    expect(anchorNow('app.revoked')).toBe(true);
    expect(isNarrowingRow('grant.app', {})).toBe(false);
  });
});

void KEY_K;

describe('C3: known(appId) gives the key of any validly signed grant, without granting access', () => {
  it('a valid grant is known after it is live, revoked and expired; an unknown or junk id is not', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A, { until: ISO(T0 + 3600_000) }));
    const k = b.known(APP_A);
    expect(k).toEqual({ appId: APP_A, publicKey: expect.any(String) });
    expect(b.live(T0)).toHaveLength(1);
    expect(b.live(T0 + 7200_000)).toHaveLength(0);
    expect(b.known(APP_A)).toEqual(k);
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    expect(b.known(APP_A)).toEqual(k);
    expect(b.known(APP_C)).toBeNull();
    const junk = book();
    const bad = grantRow({ appId: APP_B, cardId: CARD_B });
    junk.fold(row(1, 'grant.app', { appId: APP_B, grant: bad, sig: rootSig(bad, 'gkey-p256:v1:' + 'b'.repeat(64)), by: HUMAN }));
    expect(junk.known(APP_B)).toBeNull();
  });

  it('a replaced grant stays known; the returned value is not an AppGrant (no state, no scopes)', () => {
    const b = book();
    b.fold(grantAt(1, APP_A, CARD_A));
    b.fold(grantAt(2, APP_B, CARD_B));
    expect(b.known(APP_A)).not.toBeNull();
    expect(b.live(T0).map((g) => g.appId)).toEqual([APP_B]);
    expect(Object.keys(b.known(APP_A) as object).sort()).toEqual(['appId', 'publicKey']);
  });
});

describe('pending revokes survive a stop: the store, honoured before anything is served', () => {
  function memStore(initial: Array<{ appId: string; reason: 'human' | 'replaced'; by: string | null }> = []) {
    let entries = [...initial];
    const saves: number[] = [];
    let failSave = false;
    return {
      store: {
        load: () => ({ entries: [...entries], damaged: false }),
        save: (next: typeof entries) => {
          if (failSave) throw new Error('disk full');
          entries = [...next];
          saves.push(next.length);
        },
      },
      entries: () => entries,
      saves,
      failSaves: (v: boolean) => {
        failSave = v;
      },
    };
  }

  it('a revoke pending at the last stop stays revoked: a grant folded after the start is not live, and shows as not saved', () => {
    const m = memStore([{ appId: APP_A, reason: 'human', by: HUMAN }]);
    const b = new AppGrantBook({ logId: LOG, trust, root, revoke: { append: () => Promise.resolve() }, pending: m.store });
    b.fold(grantAt(1, APP_A, CARD_A));
    expect(b.live(T0)).toHaveLength(0);
    expect(b.listed(T0).find((g) => g.appId === APP_A)?.revokePending).toBe(true);
  });

  it('resumePending writes the row; the landed row clears the store', async () => {
    const m = memStore([{ appId: APP_A, reason: 'human', by: HUMAN }]);
    const written: string[] = [];
    const b = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: { append: async (_k, p) => void written.push((p as { appId: string }).appId), schedule: () => undefined },
      pending: m.store,
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    await b.resumePending();
    expect(written).toEqual([APP_A]);
    expect(m.entries()).toEqual([]);
    expect(b.listed(T0)).toHaveLength(0);
  });

  it('a failed append saves the pending revoke at once; a failed save keeps it pending in status', async () => {
    const m = memStore();
    const b = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: { append: () => Promise.reject(new Error('log down')), schedule: () => undefined },
      pending: m.store,
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    expect(await b.revoke(APP_A, { reason: 'human', by: HUMAN })).toEqual({ ok: true, pending: true, changed: true });
    expect(m.entries()).toEqual([{ appId: APP_A, reason: 'human', by: HUMAN }]);
    m.failSaves(true);
    expect(await b.resumePending()).toBe(0);
    expect(b.listed(T0).find((g) => g.appId === APP_A)?.revokePending).toBe(true);
  });

  it('a row that lands by fold clears the store entry', async () => {
    const m = memStore();
    const b = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: { append: () => Promise.reject(new Error('reported failure')), schedule: () => undefined },
      pending: m.store,
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    await b.revoke(APP_A, { reason: 'human', by: HUMAN });
    expect(m.entries()).toEqual([{ appId: APP_A, reason: 'human', by: HUMAN }]);
    b.fold(row(2, 'app.revoked', { appId: APP_A, reason: 'human', by: HUMAN }));
    expect(m.entries()).toEqual([]);
  });
});


describe('the pending revoke is saved before the append (a stop during the write loses nothing)', () => {
  it('when the append runs, the store already holds the revoke', async () => {
    const saved: string[][] = [];
    let seenAtAppend: string[] = [];
    const b = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: {
        append: async (_kind, p) => {
          seenAtAppend = saved.at(-1) ?? [];
          void p;
        },
        schedule: () => undefined,
      },
      pending: {
        load: () => ({ entries: [], damaged: false }),
        save: (entries) => {
          saved.push(entries.map((e) => e.appId));
        },
      },
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    await b.revoke(APP_A, { reason: 'human', by: HUMAN });
    expect(seenAtAppend).toEqual([APP_A]);
  });

  it('a save that cannot land does not delay or block the revoke: the append still runs and the row lands', async () => {
    let appends = 0;
    const b = new AppGrantBook({
      logId: LOG,
      trust,
      root,
      revoke: {
        append: async () => {
          appends++;
        },
        schedule: () => undefined,
      },
      pending: {
        load: () => ({ entries: [], damaged: false }),
        save: () => {
          throw new Error('disk full');
        },
      },
    });
    b.fold(grantAt(1, APP_A, CARD_A));
    expect(await b.revoke(APP_A, { reason: 'human', by: HUMAN })).toEqual({ ok: true, pending: false, changed: true });
    expect(appends).toBe(1);
    expect(b.pendingSaved()).toBe(false);
  });
});
