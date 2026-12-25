/**
 * #app-view-source (step 3, Aegis 2d): what an app is sent and what the person is told are one projection. The answer of
 * request.app.view and a fresh snapshot built from the same inputs are equal, and the answer validates against the
 * contract. Foreign sessions never appear; a hidden repo, a removed session and a name switched off are held or stripped
 * the same way in both.
 */
import { describe, expect, it } from 'vitest';
import { validateAppView } from '@a-company/gnomon-contracts';
import { AppView } from '../src/kernel/apps/view.js';
import { AppAliases } from '../src/kernel/apps/alias.js';
import { AppSettingsBook } from '../src/kernel/apps/settings.js';
import { AppViewSources } from '../src/kernel/apps/view-source.js';
import type { AppGrant } from '../src/kernel/apps/grants.js';
import type { LiveViewRow } from '../src/kernel/supervisor/local-session.js';
import { liveViewStateOf } from '../src/kernel/supervisor/local-session.js';
import { HUMAN, IDENT, KERNEL, KEY_K, T0, TEAM, row, trust } from './app-link-fixtures.js';

const KEY = Buffer.alloc(32, 9);
const H = (n: number): string => `hsid:v1:${String(n).padStart(26, '0')}`;
const RK = (c: string): string => `sha256:${c.repeat(64)}`;
const RA = RK('a');
const RB = RK('b');
const RC = RK('c');

function live(n: number, repoKey: string, over: Partial<LiveViewRow> = {}): LiveViewRow {
  const cwd = `/nonexistent-gnomon-test/view-source/repo-${n}`;
  const facts = { state: 'running' as const, turnInFlight: false, pendingCards: 0 };
  return { hsid: H(n), backend: 'claude', owner: HUMAN, loop: false, cwd, gitRoot: cwd, repoKey, folder: `folder-${n}`, state: 'running', turnInFlight: false, pendingCards: 0, viewState: liveViewStateOf(facts), viewStateAt: T0, ...over };
}

/** The fields the view reads from a grant: its binding, scopes, names and the principal that accepted it. */
function grantOf(by: string | null = HUMAN): AppGrant {
  return { appId: 'app:01ARZ3NDEKTSV4RRFFQ69G5FAV', binding: { kind: 'code-signature', teamId: TEAM, identifier: IDENT, profile: 'developer-id' }, scopes: ['view'], names: ['branch', 'project', 'title'], by } as unknown as AppGrant;
}

function book(...rows: Array<[number, Record<string, unknown>, Record<string, unknown>]>): AppSettingsBook {
  const b = new AppSettingsBook(trust);
  rows.forEach(([seq, scope, values]) => b.fold(row(seq, 'app.settings', { scope, rev: seq, values, by: KERNEL }, { keyId: KEY_K }) as never));
  return b;
}

describe('#app-view-source: the answer and the snapshot are one projection', () => {
  it('request.app.view answers with the snapshot an app is sent (same rows, settings and aliases), and it validates', () => {
    const rows = [live(1, RA), live(2, RB), live(3, RA, { owner: 'p:abcdefgh/someone-else' })];
    const typed = new Map([[H(1), 'the typed name']]);
    const b = book();
    const sources = new AppViewSources({ now: () => T0, liveRows: () => rows, names: { nameOf: (h) => typed.get(h) ?? null, isHidden: () => false }, settings: () => b, aliasKey: KEY });
    const g = grantOf();
    const answer = sources.answer(g);
    const i = sources.inputs(g);
    const snapshot = new AppView(new AppAliases(KEY, TEAM, IDENT)).snapshot(i.rows, i.settings, T0);
    expect(answer.view).toEqual(snapshot);
    expect(validateAppView(answer)).toEqual([]);
    // the foreign session is in neither
    expect(answer.view.sessions.map((s) => s.alias)).toHaveLength(2);
    expect(answer.sessions.map((s) => s.hsid)).not.toContain(H(3));
    // the typed name is the only title
    expect(answer.view.sessions.find((s) => s.alias === new AppAliases(KEY, TEAM, IDENT).sessionAlias(H(1)))?.title).toBe('the typed name');
    expect(answer.view.sessions.find((s) => s.alias === new AppAliases(KEY, TEAM, IDENT).sessionAlias(H(2)))?.title).toBeUndefined();
  });

  it('a hidden repo is held in the answer and absent from the snapshot; a new repo arrives by itself on the next read', () => {
    const rows = [live(1, RA), live(2, RB)];
    const b = book([2, { kind: 'repo', repoKey: RB }, { repoShown: 'off' }]);
    const sources = new AppViewSources({ now: () => T0, liveRows: () => rows, names: { nameOf: () => null, isHidden: () => false }, settings: () => b, aliasKey: KEY });
    const g = grantOf();
    const answer = sources.answer(g);
    expect(answer.view.sessions.map((s) => s.alias)).toEqual([new AppAliases(KEY, TEAM, IDENT).sessionAlias(H(1))]);
    expect(answer.sessions.find((s) => s.hsid === H(2))).toMatchObject({ sent: false, why: 'repo-hidden' });
    rows.push(live(4, RC));
    expect(sources.inputs(g).rows.map((r) => r.hsid)).toEqual([H(1), H(2), H(4)]);
    expect(sources.answer(g).view.sessions.map((s) => s.alias)).toHaveLength(2);
  });

  it('a removed session is held as removed, and names switched off send no project label or title', () => {
    const rows = [live(1, RA)];
    const b = book([3, { kind: 'repo', repoKey: RA }, { names: [] }]);
    const removed = new Set([H(1)]);
    const sources = new AppViewSources({ now: () => T0, liveRows: () => rows, names: { nameOf: () => 'a name', isHidden: (h) => removed.has(h) }, settings: () => b, aliasKey: KEY });
    const g = grantOf();
    expect(sources.answer(g).sessions[0]).toMatchObject({ sent: false, why: 'removed' });
    removed.clear();
    const shown = sources.answer(g);
    expect(shown.view.sessions[0]!.title).toBeUndefined();
    expect(shown.view.sessions[0]!.project.label).toBeUndefined();
    expect(shown.projects[0]!.names).toEqual([]);
  });

  it('a grant with no accepting principal sees no session at all (fail closed)', () => {
    const rows = [live(1, RA)];
    const sources = new AppViewSources({ now: () => T0, liveRows: () => rows, names: { nameOf: () => null, isHidden: () => false }, settings: () => book(), aliasKey: KEY });
    expect(sources.answer(grantOf(null)).view.sessions).toEqual([]);
    expect(sources.inputs(grantOf(null)).settings.principal).toBe('');
  });
});
