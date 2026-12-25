/**
 * @symbol #app-link
 *
 * #app-link step 2c, the settings book (kernel/apps/settings.ts): a kernel-key row applies whole and only when newer;
 * another key in the chain applies only values that narrow, never raises rev, and an unreadable value counts as the
 * narrowest; a repo hidden without a certificate stays hidden after a certified start; access settings take the
 * narrower of app and repo; "no names" for one app holds even when the repo allows names; nothing exceeds the grant;
 * a change that widens needs Gnomon's own window, clearing included.
 */
import { describe, expect, it } from 'vitest';
import { APP_SETTINGS, appSettingNoWider, type AppSettingRow, validateAppsSettings } from '@a-company/gnomon-contracts';
import { AppSettingsBook, narrowestOf, pairLifeUntil, type AppSettingScope } from '../src/kernel/apps/settings.js';
import { KEY_K, KEY_OTHER, KERNEL, T0, TEAM, IDENT, row } from './app-link-fixtures.js';

const REPO_KEY = `sha256:${'a'.repeat(64)}`;
const REPO: AppSettingScope = { kind: 'repo', repoKey: REPO_KEY };
const APP: AppSettingScope = { kind: 'app', teamId: TEAM, identifier: IDENT };
const ALL: AppSettingScope = { kind: 'all' };
const ID = { teamId: TEAM, identifier: IDENT };
const ALL_NAMES = ['branch', 'project', 'title'];
const VIEW_ALL = { scopes: ['view'], names: ALL_NAMES };
const SHOW_ALL = { scopes: ['show', 'view'], names: ALL_NAMES };

function setting(seq: number, scope: AppSettingScope, values: Record<string, unknown>, o: { rev?: number; kernel?: boolean } = {}) {
  return row(seq, 'app.settings', { scope, rev: o.rev ?? 0, values, by: KERNEL }, { keyId: o.kernel === false ? KEY_OTHER : KEY_K });
}

function book(): AppSettingsBook {
  return new AppSettingsBook({ principal: KERNEL, isKernelKey: (k) => k === KEY_K });
}

describe('kernel rows apply whole, and only when newer', () => {
  it('a kernel row replaces the scope and sets its rev; an older or equal rev is ignored', () => {
    const b = book();
    b.fold(setting(1, ALL, { pace: 1000 }, { rev: 1 }));
    expect(b.rev(ALL)).toBe(1);
    expect(b.effective({}).pace).toBe(1000);
    b.fold(setting(2, ALL, { pace: 400 }, { rev: 1 }));
    expect(b.effective({}).pace).toBe(1000);
    b.fold(setting(3, ALL, {}, { rev: 2 }));
    expect(b.effective({}).pace).toBe(250);
    expect(b.rev(ALL)).toBe(2);
  });

  it('a duplicate or out-of-order row (not above the last seq) is ignored', () => {
    const b = book();
    b.fold(setting(5, ALL, { pace: 1000 }, { rev: 1 }));
    b.fold(setting(5, ALL, { pace: 2000 }, { rev: 2 }));
    b.fold(setting(4, ALL, { pace: 3000 }, { rev: 3 }));
    expect(b.effective({}).pace).toBe(1000);
  });

  it('a row from another principal is ignored', () => {
    const b = book();
    b.fold(row(1, 'app.settings', { scope: ALL, rev: 1, values: { pace: 1000 }, by: KERNEL }, { keyId: KEY_K, principal: 'p:other/x' }));
    expect(b.rev(ALL)).toBe(0);
    expect(b.effective({}).pace).toBe(250);
  });

  it('an invalid kernel value counts as its narrowest; an unknown key is dropped', () => {
    const b = book();
    b.fold(setting(1, APP, { sessionsMax: 999999, madeUp: 1 }, { rev: 1 }));
    expect(b.values(APP)).toEqual({ sessionsMax: 16 });
  });
});

describe('another key in the chain: narrowing only, rev never raised', () => {
  it('a huge rev from an untrusted key does not raise the rev', () => {
    const b = book();
    b.fold(setting(1, REPO, { repoShown: 'off' }, { rev: 1 }));
    b.fold(setting(2, REPO, { repoShown: 'off' }, { rev: 1_000_000_000, kernel: false }));
    expect(b.rev(REPO)).toBe(1);
  });

  it('an untrusted row cannot widen: turning logging off is refused, the stored value stays', () => {
    const b = book();
    b.fold(setting(1, ALL, { recordShow: 'on' }, { rev: 1 }));
    b.fold(setting(2, ALL, { recordShow: 'off' }, { rev: 1, kernel: false }));
    expect(b.effective({}).recordShow).toBe('on');
  });

  it('an untrusted narrowing value applies', () => {
    const b = book();
    b.fold(setting(1, ALL, { recordShow: 'on' }, { rev: 1 }));
    b.fold(setting(2, APP, { sessionsMax: 32 }, { kernel: false }));
    expect(b.effective({ identity: ID }).sessionsMax).toBe(32);
  });

  it('a value that cannot be read counts as the narrowest and applies', () => {
    const b = book();
    b.fold(setting(1, APP, { sessionsMax: 'bogus', connect: 'maybe' }, { kernel: false }));
    const e = b.effective({ identity: ID });
    expect(e.sessionsMax).toBe(16);
    expect(e.connect).toBe('off');
    expect(b.values(APP)).toEqual({});
  });

  it('a key the scope does not store is ignored', () => {
    const b = book();
    b.fold(setting(1, REPO, { connect: 'off', madeUp: 1 }, { kernel: false }));
    expect(b.values(REPO)).toEqual({});
  });

  it('a repo hidden without a certificate stays hidden after a certified start', () => {
    const b = book();
    b.fold(setting(1, REPO, { repoShown: 'off' }, { kernel: false }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('off');
    // the certified start: the kernel writes the whole object from what the person sees (hidden)
    b.fold(setting(2, REPO, { repoShown: 'off' }, { rev: 1 }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('off');
    expect(b.rev(REPO)).toBe(1);
  });

  it('a repo unhidden without a certificate stays hidden too', () => {
    const b = book();
    b.fold(setting(1, REPO, { repoShown: 'off' }, { rev: 1 }));
    b.fold(setting(2, REPO, { repoShown: 'on' }, { kernel: false }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('off');
  });

  it('a later kernel row that drops the hide does unhide it (the whole object is the kernel\'s to write)', () => {
    const b = book();
    b.fold(setting(1, REPO, { repoShown: 'off' }, { kernel: false }));
    b.fold(setting(2, REPO, {}, { rev: 1 }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('on');
  });

  it('order follows the log: a kernel row, then a narrowing row, then a newer kernel row', () => {
    const b = book();
    b.fold(setting(1, REPO, { repoShown: 'on' }, { rev: 1 }));
    b.fold(setting(2, REPO, { repoShown: 'off' }, { kernel: false }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('off');
    b.fold(setting(3, REPO, { repoShown: 'on' }, { rev: 2 }));
    expect(b.effective({ repoKey: REPO_KEY }).repoShown).toBe('on');
  });
});

describe('effective values: access narrower, choices most specific, nothing beyond the grant', () => {
  it('access: an app with its own value takes it (global is its fallback, R2), and a narrower app holds', () => {
    const b = book();
    b.fold(setting(1, ALL, { removedSessions: 'off' }, { rev: 1 }));
    b.fold(setting(2, APP, { removedSessions: 'on' }, { rev: 1 }));
    expect(b.effective({ identity: ID }).removedSessions).toBe('on');
    expect(b.effective({}).removedSessions).toBe('off');
    const c = book();
    c.fold(setting(1, ALL, { removedSessions: 'on' }, { rev: 1 }));
    c.fold(setting(2, APP, { removedSessions: 'off' }, { rev: 1 }));
    expect(c.effective({ identity: ID }).removedSessions).toBe('off');
    expect(c.effective({}).removedSessions).toBe('on');
  });

  it('access with app and repo: the narrower of the two applies', () => {
    const b = book();
    b.fold(setting(1, REPO, { endedKeep: 10 }, { rev: 1 }));
    b.fold(setting(2, APP, { endedKeep: 30 }, { rev: 1 }));
    expect(b.effective({ identity: ID, repoKey: REPO_KEY }).endedKeep).toBe(10);
  });

  it('no names for one app holds even when the repo allows names', () => {
    const b = book();
    b.fold(setting(1, REPO, { names: ALL_NAMES }, { rev: 1 }));
    b.fold(setting(2, APP, { names: [] }, { rev: 1 }));
    expect(b.effective({ identity: ID, repoKey: REPO_KEY, ceiling: SHOW_ALL }).names).toEqual([]);
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).names).toEqual([]);
    expect(b.effective({ repoKey: REPO_KEY, ceiling: SHOW_ALL }).names).toEqual(ALL_NAMES);
  });

  it('pace and window choices: the most specific value wins, the app over global', () => {
    const b = book();
    b.fold(setting(1, ALL, { pace: 500, showWindow: 'small' }, { rev: 1 }));
    b.fold(setting(2, APP, { pace: 1000 }, { rev: 1 }));
    expect(b.effective({ identity: ID }).pace).toBe(1000);
    expect(b.effective({}).pace).toBe(500);
    expect(b.effective({ identity: ID }).showWindow).toBe('small');
  });

  it('the grant is a ceiling: names inside the grant, show settings only with show', () => {
    const b = book();
    b.fold(setting(1, ALL, { appShow: 'on' }, { rev: 1 }));
    expect(b.effective({ identity: ID, ceiling: { scopes: ['view'], names: ['title'] } }).names).toEqual(['title']);
    expect(b.effective({ identity: ID, ceiling: VIEW_ALL }).appShow).toBe('off');
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).appShow).toBe('on');
  });

  it('no live grant (null ceiling) gives the app nothing: no names, no show', () => {
    const b = book();
    const e = b.effective({ identity: ID, ceiling: null });
    expect(e.names).toEqual([]);
    expect(e.appShow).toBe('off');
  });

  it('pairLife maps to the grant end: until-disconnected is no end; days count from now; `never` is gone (reads as one day)', () => {
    expect(pairLifeUntil('until-disconnected', T0)).toBeNull();
    expect(pairLifeUntil(2, T0)).toBe(new Date(T0 + 2 * 86400_000).toISOString());
    expect(pairLifeUntil('bogus', T0)).toBe(new Date(T0 + 86400_000).toISOString());
  });
});

describe('request.app.settings: plan', () => {
  const by = 'p:abcdefgh/matt';

  it('refuses a scope that is not closed, an app with no grant, and a stale base', () => {
    const b = book();
    expect(b.plan({ scope: { kind: 'app' }, base: 0, set: { names: [] } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { code: 'BAD_REQUEST', reason: 'bad-params' } });
    expect(b.plan({ scope: APP, base: 0, set: { names: [] } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { code: 'NOT_FOUND', reason: 'not-found' } });
    b.fold(setting(1, ALL, { pace: 300 }, { rev: 1 }));
    expect(b.plan({ scope: ALL, base: 0, set: { pace: 400 } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { reason: 'stale-base', data: { rev: 1 } } });
  });

  it('refuses an empty set, an unknown key, a key outside the scope, and an out-of-range value', () => {
    const b = book();
    expect(b.plan({ scope: ALL, base: 0, set: {} }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { reason: 'bad-params' } });
    expect(b.plan({ scope: ALL, base: 0, set: { madeUp: 1 } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { reason: 'bad-params' } });
    expect(b.plan({ scope: REPO, base: 0, set: { connect: 'off' } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { reason: 'bad-params' } });
    expect(b.plan({ scope: ALL, base: 0, set: { sessionsMax: 99999 } }, { by, widenAllowed: true })).toMatchObject({ ok: false, refusal: { reason: 'bad-params' } });
  });

  it('nothing exceeds the grant: names beyond it, and show settings on a view-only grant', () => {
    const b = book();
    expect(b.plan({ scope: APP, base: 0, set: { names: ['branch'] } }, { by, ceiling: { scopes: ['view'], names: ['title'] }, widenAllowed: true })).toMatchObject({
      ok: false,
      refusal: { code: 'FORBIDDEN', reason: 'app-above-grant' },
    });
    expect(b.plan({ scope: APP, base: 0, set: { appShow: 'on' } }, { by, ceiling: { scopes: ['view'], names: ALL_NAMES }, widenAllowed: true })).toMatchObject({
      ok: false,
      refusal: { reason: 'app-above-grant' },
    });
  });

  it('clearing a setting that would widen is refused without Gnomon\'s window, and allowed from it', () => {
    const b = book();
    b.fold(setting(1, APP, { names: [] }, { rev: 1 }));
    const clear = { scope: APP, base: 1, set: { names: null } };
    expect(b.widens(APP, { names: null })).toBe(true);
    expect(b.plan(clear, { by, ceiling: SHOW_ALL, widenAllowed: false })).toMatchObject({ ok: false, refusal: { code: 'FORBIDDEN', reason: 'app-window' } });
    const ok = b.plan(clear, { by, ceiling: SHOW_ALL, widenAllowed: true });
    expect(ok).toEqual({ ok: true, changed: true, rows: [{ scope: APP, rev: 2, values: {}, by }], cleared: [] });
  });

  it('narrowing needs no window; a change that leaves the object as it is writes nothing', () => {
    const b = book();
    expect(b.widens(APP, { names: ['title'] })).toBe(false);
    expect(b.plan({ scope: APP, base: 0, set: { names: ['title'] } }, { by, ceiling: SHOW_ALL, widenAllowed: false })).toEqual({
      ok: true,
      changed: true,
      rows: [{ scope: APP, rev: 1, values: { names: ['title'] }, by }],
      cleared: [],
    });
    b.fold(setting(1, APP, { names: [] }, { rev: 1 }));
    expect(b.plan({ scope: APP, base: 1, set: { names: [] } }, { by, ceiling: SHOW_ALL, widenAllowed: false })).toEqual({ ok: true, changed: false });
    expect(b.plan({ scope: APP, base: 1, set: { sessionsMax: null } }, { by, ceiling: SHOW_ALL, widenAllowed: false })).toEqual({ ok: true, changed: false });
  });

  it('a recordShow change off is a widen (logging off), and a change on is not', () => {
    const b = book();
    expect(b.widens(ALL, { recordShow: 'off' })).toBe(true);
    expect(b.widens(ALL, { recordShow: 'on' })).toBe(false);
    expect(b.plan({ scope: ALL, base: 0, set: { recordShow: 'off' } }, { by, widenAllowed: false })).toMatchObject({ ok: false, refusal: { reason: 'app-window' } });
  });
});

describe('connect: a global off caps every app; the other access settings keep the fallback (R2)', () => {
  it('global off cuts every app, even one whose own value is on', () => {
    const b = book();
    b.fold(setting(1, ALL, { connect: 'off' }, { rev: 1 }));
    b.fold(setting(2, APP, { connect: 'on' }, { rev: 1 }));
    expect(b.effective({ identity: ID }).connect).toBe('off');
    expect(b.effective({ identity: ID, repoKey: REPO_KEY }).connect).toBe('off');
    expect(b.effective({}).connect).toBe('off');
  });

  it('global on with an app off cuts that app; global on and app on connects', () => {
    const b = book();
    b.fold(setting(1, APP, { connect: 'off' }, { rev: 1 }));
    expect(b.effective({ identity: ID }).connect).toBe('off');
    const c = book();
    c.fold(setting(1, APP, { connect: 'on' }, { rev: 1 }));
    expect(c.effective({ identity: ID }).connect).toBe('on');
  });

  it('the other access settings keep the fallback: an app on beats a global off for removedSessions', () => {
    const b = book();
    b.fold(setting(1, ALL, { removedSessions: 'off' }, { rev: 1 }));
    b.fold(setting(2, APP, { removedSessions: 'on' }, { rev: 1 }));
    expect(b.effective({ identity: ID }).removedSessions).toBe('on');
  });

  it('an untrusted null is ignored, not a clear: an app off equal to global stays off through a later global widen', () => {
    const b = book();
    b.fold(setting(1, ALL, { removedSessions: 'off' }, { rev: 1 }));
    b.fold(setting(2, APP, { removedSessions: 'off' }, { rev: 1 }));
    b.fold(setting(3, APP, { removedSessions: null }, { kernel: false }));
    b.fold(setting(4, ALL, { removedSessions: 'on' }, { rev: 2 }));
    expect(b.values(APP)).toEqual({ removedSessions: 'off' });
    expect(b.effective({ identity: ID }).removedSessions).toBe('off');
  });

  it('a kernel row with a null key is also not a clear', () => {
    const b = book();
    b.fold(setting(1, APP, { sessionsMax: 64, pace: 400 }, { rev: 1 }));
    b.fold(setting(2, APP, { sessionsMax: null, pace: 400 }, { rev: 2 }));
    expect(b.values(APP)).toEqual({ pace: 400 });
  });
});

describe('forRepo and forApp: the view answers, cached per revision', () => {
  it('forRepo gives shown, names, loops and the ended time, and shown needs connect on and the repo on', () => {
    const b = book();
    b.fold(setting(1, REPO, { loopSessions: 'on', endedKeep: 10, names: ['project'] }, { rev: 1 }));
    expect(b.forRepo(ID, SHOW_ALL, REPO_KEY)).toEqual({ shown: true, names: ['project'], includeLoops: true, endedKeepMs: 10 * 60_000 });
    b.fold(setting(2, REPO, { repoShown: 'off' }, { rev: 2 }));
    expect(b.forRepo(ID, SHOW_ALL, REPO_KEY).shown).toBe(false);
    b.fold(setting(3, REPO, { repoShown: 'on' }, { rev: 3 }));
    b.fold(setting(4, ALL, { connect: 'off' }, { rev: 1 }));
    expect(b.forRepo(ID, SHOW_ALL, REPO_KEY).shown).toBe(false);
    expect(b.forRepo(ID, null, REPO_KEY).shown).toBe(false);
  });

  it('forRepo names are cut by the grant ceiling; no names for the app holds', () => {
    const b = book();
    b.fold(setting(1, REPO, { names: ALL_NAMES }, { rev: 1 }));
    b.fold(setting(2, APP, { names: [] }, { rev: 1 }));
    expect(b.forRepo(ID, SHOW_ALL, REPO_KEY).names).toEqual([]);
    expect(b.forRepo(ID, { scopes: ['view'], names: ['title'] }, REPO_KEY).names).toEqual([]);
  });

  it('forApp gives removed, the session cap and the pace, and a null ceiling shows nothing removed', () => {
    const b = book();
    b.fold(setting(1, ALL, { removedSessions: 'on', sessionsMax: 128, pace: 600 }, { rev: 1 }));
    expect(b.forApp(ID, SHOW_ALL)).toEqual({ includeRemoved: true, maxSessions: 128, batchMs: 600 });
    expect(b.forApp(ID, null).includeRemoved).toBe(false);
  });

  it('the answers follow the revision: a change shows at once, a read changes nothing', () => {
    const b = book();
    const r0 = b.revision();
    expect(b.forApp(ID, SHOW_ALL).batchMs).toBe(250);
    expect(b.forApp(ID, SHOW_ALL).batchMs).toBe(250);
    expect(b.revision()).toBe(r0);
    b.fold(setting(1, ALL, { pace: 900 }, { rev: 1 }));
    expect(b.revision()).toBeGreaterThan(r0);
    expect(b.forApp(ID, SHOW_ALL).batchMs).toBe(900);
  });
});

/** The scopes a key may be stored at, as closed scope objects. */
function scopesOf(r: AppSettingRow): AppSettingScope[] {
  const out: AppSettingScope[] = [];
  if (r.scopes.includes('all')) out.push(ALL);
  if (r.scopes.includes('app')) out.push(APP);
  if (r.scopes.includes('repo')) out.push(REPO);
  return out;
}

describe('S1: a clear is judged against the default at scope all, and every key at every scope', () => {
  it('for each key and scope: a clear that would widen is refused without widenAllowed; one that would not is allowed', () => {
    const by = 'p:abcdefgh/matt';
    for (const r of APP_SETTINGS) {
      for (const scope of scopesOf(r)) {
        const b = book();
        const narrow = narrowestOf(r);
        b.fold(setting(1, scope, { [r.key]: narrow }, { rev: 1 }));
        const widens = !appSettingNoWider(r.key, r.default, narrow);
        const where = `${r.key} at ${scope.kind}`;
        expect(b.widens(scope, { [r.key]: null }), where).toBe(widens);
        const input = { scope, base: 1, set: { [r.key]: null } };
        const ctx = scope.kind === 'app' ? { by, ceiling: SHOW_ALL, widenAllowed: false } : { by, widenAllowed: false };
        const refused = b.plan(input, ctx);
        if (widens) expect(refused, where).toMatchObject({ ok: false, refusal: { reason: 'app-window' } });
        else expect(refused, where).toMatchObject({ ok: true, changed: true });
      }
    }
  });

  it('a clear at scope all is judged against the default, not the stored global (a narrowed global cannot be cleared open)', () => {
    const b = book();
    b.fold(setting(1, ALL, { connect: 'off' }, { rev: 1 }));
    expect(b.widens(ALL, { connect: null })).toBe(true);
    expect(b.plan({ scope: ALL, base: 1, set: { connect: null } }, { by: 'p:abcdefgh/matt', widenAllowed: false })).toMatchObject({
      ok: false,
      refusal: { reason: 'app-window' },
    });
  });

  it('a change to one scope that raises an unseen app or project is a widen: global names with no app names of its own', () => {
    const b = book();
    b.fold(setting(1, ALL, { names: ['title'] }, { rev: 1 }));
    expect(b.widens(ALL, { names: ALL_NAMES })).toBe(true);
    expect(b.widens(REPO, { names: ALL_NAMES })).toBe(true);
  });
});

describe('S2: an untrusted narrowing value is a cap, combined with the result, never the scope\'s own value', () => {
  it('an untrusted appShow on is a cap: after a trusted global off, the app is cut (its own on never beats it)', () => {
    const b = book();
    b.fold(setting(1, APP, { appShow: 'on' }, { kernel: false }));
    b.fold(setting(2, ALL, { appShow: 'off' }, { rev: 1 }));
    expect(b.effective({ identity: ID }).appShow).toBe('off');
  });

  it('a cap combines with the scope\'s result: a later global value does not lift it', () => {
    const b = book();
    b.fold(setting(1, APP, { sessionsMax: 32 }, { kernel: false }));
    b.fold(setting(2, ALL, { sessionsMax: 512 }, { rev: 1 }));
    expect(b.effective({ identity: ID }).sessionsMax).toBe(32);
  });

  it('a later trusted row for that scope clears the cap', () => {
    const b = book();
    b.fold(setting(1, APP, { sessionsMax: 32 }, { kernel: false }));
    expect(b.effective({ identity: ID }).sessionsMax).toBe(32);
    b.fold(setting(2, APP, {}, { rev: 1 }));
    expect(b.effective({ identity: ID }).sessionsMax).toBe(256);
  });
});

describe('caps ride in the row\'s caps, never in its values; writing one key never loosens another', () => {
  const by = 'p:abcdefgh/matt';

  it('a cap on names, a browser turns appShow off (allowed); names stays narrowed; Gnomon\'s own window widens it again', () => {
    const b = book();
    b.fold(setting(1, APP, { names: ['title'] }, { kernel: false }));
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).names).toEqual(['title']);
    const off = b.plan({ scope: APP, base: 0, set: { appShow: 'off' } }, { by, ceiling: SHOW_ALL, widenAllowed: false });
    expect(off).toMatchObject({ ok: true, changed: true, rows: [{ rev: 1, values: { appShow: 'off' }, caps: { names: ['title'] } }] });
    if (!off.ok || !off.changed) throw new Error('not planned');
    expect(off.rows[0]!.values).not.toHaveProperty('names');
    b.fold(row(2, 'app.settings', { ...off.rows[0], keyId: undefined }, { keyId: KEY_K }));
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL })).toMatchObject({ appShow: 'off', names: ['title'] });
    expect(b.plan({ scope: APP, base: 1, set: { names: ALL_NAMES } }, { by, ceiling: SHOW_ALL, widenAllowed: false })).toMatchObject({
      ok: false,
      refusal: { reason: 'app-window' },
    });
    const wide = b.plan({ scope: APP, base: 1, set: { names: ALL_NAMES } }, { by, ceiling: SHOW_ALL, widenAllowed: true });
    expect(wide).toMatchObject({ ok: true, changed: true, rows: [{ rev: 2, values: { appShow: 'off', names: ALL_NAMES } }] });
    if (!wide.ok || !wide.changed) throw new Error('not planned');
    b.fold(row(3, 'app.settings', { ...wide.rows[0], keyId: undefined }, { keyId: KEY_K }));
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).names).toEqual(ALL_NAMES);
  });

  it('a cap on names, edit pace, then names off globally: the app is cut (the cap is not an own value)', () => {
    const b = book();
    b.fold(setting(1, APP, { names: ['title'] }, { kernel: false }));
    const edit = b.plan({ scope: APP, base: 0, set: { pace: 900 } }, { by, ceiling: SHOW_ALL, widenAllowed: false });
    if (!edit.ok || !edit.changed) throw new Error('not planned');
    b.fold(row(2, 'app.settings', { ...edit.rows[0], keyId: undefined }, { keyId: KEY_K }));
    const off = b.plan({ scope: ALL, base: 0, set: { names: [] } }, { by, widenAllowed: false });
    if (!off.ok || !off.changed) throw new Error('not planned');
    for (const r of off.rows) b.fold(row(3 + off.rows.indexOf(r), 'app.settings', { ...r, keyId: undefined }, { keyId: KEY_K }));
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).names).toEqual([]);
  });

  it('the same for a cap strictly narrower than the global: the app follows the global narrowing too', () => {
    const b = book();
    b.fold(setting(1, APP, { names: ['project'] }, { kernel: false }));
    const edit = b.plan({ scope: APP, base: 0, set: { pace: 900 } }, { by, ceiling: SHOW_ALL, widenAllowed: false });
    if (!edit.ok || !edit.changed) throw new Error('not planned');
    b.fold(row(2, 'app.settings', { ...edit.rows[0], keyId: undefined }, { keyId: KEY_K }));
    const g = b.plan({ scope: ALL, base: 0, set: { names: ['title'] } }, { by, widenAllowed: false });
    if (!g.ok || !g.changed) throw new Error('not planned');
    for (const r of g.rows) b.fold(row(3 + g.rows.indexOf(r), 'app.settings', { ...r, keyId: undefined }, { keyId: KEY_K }));
    expect(b.effective({ identity: ID, ceiling: SHOW_ALL }).names).toEqual([]);
  });
});

describe('off for all means all: a narrowing at scope all clears the wider app and repo values', () => {
  const by = 'p:abcdefgh/matt';

  function holders(b: AppSettingsBook): void {
    b.fold(setting(1, APP, { connect: 'on', sessionsMax: 300 }, { rev: 1 }));
    b.fold(setting(2, REPO, { repoShown: 'on' }, { rev: 1 }));
    b.fold(setting(3, ALL, { sessionsMax: 512 }, { rev: 1 }));
  }

  it('the rows: the global row first, then one clear per holder; the cleared scopes and keys are listed', () => {
    const b = book();
    holders(b);
    const p = b.plan({ scope: ALL, base: 1, set: { connect: 'off', repoShown: 'off', sessionsMax: 100 } }, { by, widenAllowed: false });
    if (!p.ok || !p.changed) throw new Error('not planned');
    expect(p.rows[0]).toMatchObject({ scope: ALL, rev: 2, values: { connect: 'off', repoShown: 'off', sessionsMax: 100 } });
    expect(p.cleared).toEqual([
      { scope: APP, keys: ['connect', 'sessionsMax'] },
      { scope: REPO, keys: ['repoShown'] },
    ]);
    expect(p.rows.slice(1).map((r) => r.scope)).toEqual([APP, REPO]);
  });

  it('the stop test: after the global row alone nothing is wider than before; after every row, all are narrower', () => {
    const b = book();
    holders(b);
    const before = b.effective({ identity: ID, repoKey: REPO_KEY });
    const p = b.plan({ scope: ALL, base: 1, set: { connect: 'off', repoShown: 'off', sessionsMax: 100 } }, { by, widenAllowed: false });
    if (!p.ok || !p.changed) throw new Error('not planned');
    let seq = 10;
    b.fold(row(seq++, 'app.settings', { ...p.rows[0], keyId: undefined }, { keyId: KEY_K }));
    const mid = b.effective({ identity: ID, repoKey: REPO_KEY });
    expect(mid.sessionsMax).toBe(300); // kept: not wider than before (300 before)
    expect(mid.sessionsMax as number).toBeLessThanOrEqual(before.sessionsMax as number);
    for (const r of p.rows.slice(1)) b.fold(row(seq++, 'app.settings', { ...r, keyId: undefined }, { keyId: KEY_K }));
    const after = b.effective({ identity: ID, repoKey: REPO_KEY });
    expect(after).toMatchObject({ connect: 'off', sessionsMax: 100, repoShown: 'off' });
  });

  it('keepWider: true keeps those values: one row, nothing cleared', () => {
    const b = book();
    holders(b);
    const p = b.plan({ scope: ALL, base: 1, set: { connect: 'off', sessionsMax: 100 }, keepWider: true }, { by, widenAllowed: false });
    if (!p.ok || !p.changed) throw new Error('not planned');
    expect(p.rows).toHaveLength(1);
    expect(p.cleared).toEqual([]);
  });

  it('a narrowing with its clears is still a narrowing: a browser may do it (no window)', () => {
    const b = book();
    holders(b);
    expect(b.plan({ scope: ALL, base: 1, set: { connect: 'off' } }, { by, widenAllowed: false })).toMatchObject({ ok: true, changed: true });
  });

  it('a clear at app scope writes null, not an own on: the app falls back to the shared value', () => {
    const b = book();
    holders(b);
    const back = b.plan({ scope: APP, base: 1, set: { connect: null } }, { by, ceiling: SHOW_ALL, widenAllowed: false });
    expect(back).toMatchObject({ ok: true, changed: true, rows: [{ scope: APP, rev: 2, values: { sessionsMax: 300 } }] });
    if (!back.ok || !back.changed) throw new Error('not planned');
    expect(back.rows[0]!.values).not.toHaveProperty('connect');
  });

  it('a widening at scope all clears nothing', () => {
    const b = book();
    holders(b);
    const p = b.plan({ scope: ALL, base: 1, set: { sessionsMax: 1000 } }, { by, widenAllowed: true });
    if (!p.ok || !p.changed) throw new Error('not planned');
    expect(p.cleared).toEqual([]);
  });
});

describe('scopes() is status.apps.settings: what the page shows as the value in force', () => {
  it('carries each scope\'s trusted values, and its caps only when it has any; it passes the contract; the answer is a copy', () => {
    const b = book();
    expect(b.scopes()).toEqual([]);
    b.fold(setting(1, ALL, { pace: 1000 }, { rev: 1 }));
    b.fold(setting(2, APP, { names: ['project', 'title'] }, { rev: 1 }));
    b.fold(setting(3, APP, { names: ['title'] }, { kernel: false })); // another key only narrows: a cap, never a value
    const got = b.scopes();
    expect(got).toEqual([
      { scope: ALL, rev: 1, values: { pace: 1000 } },
      { scope: APP, rev: 1, values: { names: ['project', 'title'] }, caps: { names: ['title'] } },
    ]);
    expect(validateAppsSettings(got)).toEqual([]);
    (got[1]!.values.names as string[]).length = 0;
    got[0]!.values.pace = 1;
    expect(b.scopes()[1]!.values).toEqual({ names: ['project', 'title'] });
    expect(b.effective({}).pace).toBe(1000);
  });

  it('a scope whose values were all put back keeps its rev and says so with empty values', () => {
    const b = book();
    b.fold(setting(1, ALL, { pace: 1000 }, { rev: 1 }));
    b.fold(setting(2, ALL, {}, { rev: 2 }));
    expect(b.scopes()).toEqual([{ scope: ALL, rev: 2, values: {} }]);
    expect(validateAppsSettings(b.scopes())).toEqual([]);
  });
});
