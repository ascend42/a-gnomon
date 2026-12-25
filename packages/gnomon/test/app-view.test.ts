/**
 * #app-link (design §2.7, build step 2d): the session view an app receives, and the human's request.app.view answer.
 * Synthetic rows drive AppView directly, so the test needs no sandbox and no clock. The rows carry the secrets the view
 * must never send (first message, path, card text, model, error text); every serialised output is scanned for them. The
 * facts, the repo keys, the folder names and the branch run against real temporary git layouts.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_ALIAS_PATTERN, APP_PROJECT_ALIAS_PATTERN, APP_SESSION_FIELDS, APP_VIEW_KEYS, validateAppView } from '@a-company/gnomon-contracts';
import { AppView, appViewAnswer, cleanAppText, type AppViewRepoSettings, type AppViewRow, type AppViewSettings } from '../src/kernel/apps/view.js';
import { AppAliases } from '../src/kernel/apps/alias.js';
import { LiveViewFacts, liveViewStateOf, ulidTimeMs } from '../src/kernel/supervisor/local-session.js';

const OWNER = 'p:abcdefgh/founder';
const T0 = Date.parse('2026-12-25T10:00:00.000Z');
const MIN = 60_000;
const KEY = Buffer.alloc(32, 7);
const SECRET = 'SECRET-7f3a-do-not-send';

/** a valid hsid and repo key (the contract's formats), by index */
const H = (i: number): string => `hsid:v1:${String(i).padStart(26, '0')}`;
const RK = (c: string): string => `sha256:${c.repeat(64)}`;
const RA = RK('a');
const RB = RK('b');
const RC = RK('c');
const RD = RK('d');
const RE = RK('e');

const trash: string[] = [];
afterEach(() => {
  for (const d of trash.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function aliases(team = 'ABCDE12345', identifier = 'com.example.app'): AppAliases {
  return new AppAliases(KEY, team, identifier);
}

const BASE = {
  backend: 'claude' as const,
  owner: OWNER,
  loop: false,
  cwd: '/Users/someone/code/repo-a',
  gitRoot: '/Users/someone/code/repo-a',
  repoKey: RA,
  folder: 'repo-a',
  state: 'running' as const,
  turnInFlight: false,
  pendingCards: 0,
  typedName: null,
  removed: false,
};

/** A row from raw facts: the 2.7 state is derived, `at` is when it began. */
function row(n: number, over: Partial<AppViewRow> & { at?: number } = {}): AppViewRow {
  const { at, ...fields } = over;
  const r = { ...BASE, hsid: H(n), ...fields } as AppViewRow;
  return { ...r, viewState: over.viewState ?? liveViewStateOf(r), viewStateAt: at ?? T0 };
}

const REPO_DEFAULT: AppViewRepoSettings = { shown: true, names: ['project', 'title', 'branch'], includeLoops: false, endedKeepMs: 60 * MIN };

function settings(opts: { repos?: Record<string, Partial<AppViewRepoSettings>>; app?: Partial<Omit<AppViewSettings, 'forRepo'>> } = {}): AppViewSettings {
  return {
    principal: OWNER,
    includeRemoved: false,
    maxSessions: 256,
    batchMs: 250,
    ...opts.app,
    forRepo: (repoKey: string) => ({ ...REPO_DEFAULT, ...(opts.repos?.[repoKey] ?? {}) }),
  };
}

const SESSION_KEYS = new Set<string>([...APP_SESSION_FIELDS.required, ...APP_SESSION_FIELDS.optional]);

describe('#app-link view: the snapshot and its shape', () => {
  it('snapshot carries exactly the closed view keys and session keys', () => {
    const snap = new AppView(aliases()).snapshot([row(1, { typedName: 'Pricing' })], settings(), T0);
    expect(Object.keys(snap).sort()).toEqual([...APP_VIEW_KEYS.snapshot].sort());
    expect(snap.rev).toBe(1);
    expect(snap.at).toBe('2026-12-25T10:00:00.000Z');
    expect(snap.truncated).toBe(false);
    const s = snap.sessions[0]!;
    for (const k of Object.keys(s)) expect(SESSION_KEYS.has(k)).toBe(true);
    expect(s.agent).toBe('claude');
    expect(s.state).toBe('idle');
    expect(s.title).toBe('Pricing');
    expect(s.project).toEqual({ alias: expect.stringMatching(APP_PROJECT_ALIAS_PATTERN), label: 'repo-a' });
    expect(s.alias).toMatch(APP_ALIAS_PATTERN);
  });

  it('the 2.7 states follow the kernel facts', () => {
    expect(liveViewStateOf({ state: 'exited', turnInFlight: false, pendingCards: 0 })).toBe('ended');
    expect(liveViewStateOf({ state: 'running', turnInFlight: true, pendingCards: 1 })).toBe('waiting');
    expect(liveViewStateOf({ state: 'running', turnInFlight: true, pendingCards: 0 })).toBe('working');
    expect(liveViewStateOf({ state: 'stopping', turnInFlight: false, pendingCards: 0 })).toBe('working');
    expect(liveViewStateOf({ state: 'running', turnInFlight: false, pendingCards: 0 })).toBe('idle');
  });

  it('the order of sessions reveals only state and time: waiting first, then the newest change', () => {
    const snap = new AppView(aliases()).snapshot(
      [row(3, { at: T0 + 3 * MIN }), row(1, { pendingCards: 1, turnInFlight: true, at: T0 + 1 * MIN }), row(2, { turnInFlight: true, at: T0 + 2 * MIN })],
      settings(),
      T0 + 4 * MIN,
    );
    expect(snap.sessions.map((s) => s.state)).toEqual(['waiting', 'working', 'idle']);
  });
});

describe('#app-link view: names, per repo', () => {
  it('title is sent only when the person typed it, never a derived title', () => {
    const snap = new AppView(aliases()).snapshot([row(3)], settings(), T0);
    expect(snap.sessions[0]).not.toHaveProperty('title');
  });

  it('each name can be left out alone, missing rather than blank', () => {
    const rows = [row(4, { typedName: 'Named', gitRoot: '/nowhere-git' })];
    const at = (names: AppViewRepoSettings['names']) => new AppView(aliases()).snapshot(rows, settings({ repos: { [RA]: { names } } }), T0).sessions[0]!;
    const noProject = at(['title', 'branch']);
    expect(noProject.project).not.toHaveProperty('label');
    expect(noProject.title).toBe('Named');
    const noTitle = at(['project', 'branch']);
    expect(noTitle).not.toHaveProperty('title');
    expect(noTitle.project.label).toBe('repo-a');
    const none = at([]);
    expect(none).not.toHaveProperty('title');
    expect(none).not.toHaveProperty('branch');
    expect(none.project).not.toHaveProperty('label');
  });

  it('names are per repo: one repo sends a title and a label, another sends neither', () => {
    const rows = [row(1, { typedName: 'Alpha', repoKey: RA, folder: 'alpha-repo' }), row(2, { typedName: 'Beta', repoKey: RB, folder: 'beta-repo' })];
    const snap = new AppView(aliases()).snapshot(rows, settings({ repos: { [RB]: { names: [] } } }), T0);
    const a = snap.sessions.find((s) => s.project.label === 'alpha-repo')!;
    const b = snap.sessions.find((s) => s.title === undefined)!;
    expect(a.title).toBe('Alpha');
    expect(b.project).not.toHaveProperty('label');
    expect(JSON.stringify(snap)).not.toContain('beta-repo');
  });

  it('folder labels lose control and bidirectional characters and are cut to 80', () => {
    const messy = `evil\u202E\u2066name\u0007\u200B${'x'.repeat(120)}`;
    const label = new AppView(aliases()).snapshot([row(5, { folder: messy })], settings(), T0).sessions[0]!.project.label!;
    expect(label).toMatch(/^evilname/);
    expect([...label].length).toBe(80);
    expect(/[\p{Cc}\p{Cf}]/u.test(label)).toBe(false);
    expect(cleanAppText('a\u202Eb\u0000c', 80)).toBe('abc');
  });
});

describe('#app-link view: loops and ended sessions, per repo', () => {
  it('loop sessions are sent only for a repo that includes them', () => {
    const rows = [row(1, { loop: true, repoKey: RA }), row(2, { loop: true, repoKey: RB })];
    const snap = new AppView(aliases()).snapshot(rows, settings({ repos: { [RA]: { includeLoops: true } } }), T0);
    expect(snap.sessions).toHaveLength(1);
    expect(snap.sessions[0]!.project.alias).toBe(aliases().projectAlias(RA));
  });

  it('endedKeep is per repo: one repo drops an ended session, another keeps it', () => {
    const rows = [row(1, { state: 'exited', repoKey: RA, at: T0 }), row(2, { state: 'exited', repoKey: RB, at: T0 })];
    const v = new AppView(aliases());
    const cfg = settings({ repos: { [RA]: { endedKeepMs: 10 * MIN }, [RB]: { endedKeepMs: 60 * MIN } } });
    expect(v.snapshot(rows, cfg, T0 + 9 * MIN).sessions).toHaveLength(2);
    const out = v.next(rows, cfg, T0 + 11 * MIN, true);
    if (out?.kind !== 'changed') throw new Error('expected a change');
    expect(out.change.gone).toEqual([aliases().sessionAlias(H(1))]);
    expect(out.change.set).toEqual([]);
  });
});

describe('#app-link view: an ended session across a clock set back (review 4, Kernel 7, view.ts)', () => {
  it('an ended session stamped after the clock went back is kept, not dropped at the step (no flicker), until the clock is due', () => {
    const rows = [row(1, { state: 'exited', repoKey: RA, at: T0 + 60 * MIN })];
    const cfg = settings({ repos: { [RA]: { endedKeepMs: 60 * MIN } } });
    expect(new AppView(aliases()).snapshot(rows, cfg, T0).sessions).toHaveLength(1);
    expect(new AppView(aliases()).snapshot(rows, cfg, T0 + 120 * MIN).sessions).toHaveLength(0); // due: its stamp plus the keep period
  });
});

describe('#app-link view: the no-trace rules', () => {
  it('hidden sessions move no rev, no count and no truncated flag', () => {
    const v = new AppView(aliases());
    const visible = [row(1), row(2)];
    const snap = v.snapshot(visible, settings(), T0);
    expect(v.next([...visible, row(9, { removed: true })], settings(), T0 + MIN, true)).toBeNull();
    expect(v.next([...visible, row(9, { removed: true, turnInFlight: true, pendingCards: 2 })], settings(), T0 + 2 * MIN, true)).toBeNull();
    expect(snap.rev).toBe(1);
    expect(snap.sessions).toHaveLength(2);
  });

  it('a session removed from the sidebar is left out unless the app setting includes it', () => {
    expect(new AppView(aliases()).snapshot([row(1, { removed: true }), row(2)], settings(), T0).sessions).toHaveLength(1);
    expect(new AppView(aliases()).snapshot([row(1, { removed: true }), row(2)], settings({ app: { includeRemoved: true } }), T0).sessions).toHaveLength(2);
  });

  it('filtering comes before truncated and the session limit', () => {
    const rows = [...Array.from({ length: 20 }, (_, i) => row(100 + i)), ...Array.from({ length: 300 }, (_, i) => row(500 + i, { removed: true }))];
    const snap = new AppView(aliases()).snapshot(rows, settings({ app: { maxSessions: 16 } }), T0);
    expect(snap.truncated).toBe(true);
    expect(snap.sessions).toHaveLength(16);
    const fewer = new AppView(aliases()).snapshot(rows, settings({ app: { maxSessions: 32 } }), T0);
    expect(fewer.truncated).toBe(false);
    expect(fewer.sessions).toHaveLength(20);
  });

  it('a project whose sessions are all hidden is not sent, and its alias appears nowhere', () => {
    const rows = [row(1, { repoKey: RC }), row(2, { repoKey: RD })];
    const snap = new AppView(aliases()).snapshot(rows, settings({ repos: { [RC]: { shown: false } } }), T0);
    expect(snap.sessions).toHaveLength(1);
    expect(JSON.stringify(snap)).not.toContain(aliases().projectAlias(RC));
  });

  it('foreign sessions are left out', () => {
    const rows = [row(1, { owner: 'p:abcdefgh/someone-else' }), row(2)];
    expect(new AppView(aliases()).snapshot(rows, settings(), T0).sessions).toHaveLength(1);
  });
});

describe('#app-link view: reset, and when it is owed', () => {
  it('a name change for a repo in view is a reset, and nothing is sent until a new snapshot', () => {
    const v = new AppView(aliases());
    v.snapshot([row(1)], settings(), T0);
    const cfg = settings({ repos: { [RA]: { names: ['project'] } } });
    expect(v.next([row(1)], cfg, T0 + MIN, true)).toEqual({ kind: 'reset' });
    expect(v.next([row(1)], cfg, T0 + 2 * MIN, true)).toBeNull();
    const again = v.snapshot([row(1)], cfg, T0 + 2 * MIN);
    expect(again.rev).toBe(2);
    expect(again.sessions[0]).not.toHaveProperty('title');
  });

  it('a changed setting on a repo with no session in view sends nothing', () => {
    const v = new AppView(aliases());
    // repo C is off ("Show this repo's sessions"): its session is never in view, so nothing about it is sent
    const rows = [row(1), row(2, { repoKey: RC })];
    v.snapshot(rows, settings({ repos: { [RC]: { shown: false } } }), T0);
    expect(v.next(rows, settings({ repos: { [RC]: { shown: false, names: [] } } }), T0 + MIN, true)).toBeNull();
    // a repo with no session at all: nothing to send
    expect(v.next(rows, settings({ repos: { [RC]: { shown: false }, [RE]: { names: [] } } }), T0 + 2 * MIN, true)).toBeNull();
    // the same kind of change on a repo that is in view is a reset
    expect(v.next(rows, settings({ repos: { [RC]: { shown: false }, [RA]: { names: [] } } }), T0 + 3 * MIN, true)).toEqual({ kind: 'reset' });
  });

  it('turning a repo off that the app holds is a reset (the app saw its sessions)', () => {
    const v = new AppView(aliases());
    const rows = [row(1, { repoKey: RB })];
    v.snapshot(rows, settings(), T0);
    expect(v.next(rows, settings({ repos: { [RB]: { shown: false } } }), T0 + MIN, true)).toEqual({ kind: 'reset' });
  });

  it('a max-sessions change is a reset only where a session is in view', () => {
    const v = new AppView(aliases());
    v.snapshot([row(1)], settings(), T0);
    expect(v.next([row(1)], settings({ app: { maxSessions: 32 } }), T0 + MIN, true)).toEqual({ kind: 'reset' });
    const empty = new AppView(aliases());
    empty.snapshot([], settings(), T0);
    expect(empty.next([], settings({ app: { maxSessions: 32 } }), T0 + MIN, true)).toBeNull();
  });

  it('a pace change is not a reset', () => {
    const v = new AppView(aliases());
    v.snapshot([row(1)], settings(), T0);
    expect(v.next([row(1)], settings({ app: { batchMs: 500 } }), T0 + MIN, true)).toBeNull();
  });
});

describe('#app-link view: changes, pace and merging', () => {
  it('a change carries base and rev, and merges what happened while the reader was slow', () => {
    const v = new AppView(aliases());
    expect(v.snapshot([row(1)], settings(), T0).rev).toBe(1);
    expect(v.next([row(1, { turnInFlight: true })], settings(), T0 + 300, false)).toBeNull();
    expect(v.next([row(1, { turnInFlight: true, pendingCards: 1 })], settings(), T0 + 600, false)).toBeNull();
    // the reader is ready again: one change from the snapshot's rev, with the state that is true now (not the waiting one)
    const out = v.next([row(1, { turnInFlight: true, pendingCards: 0 })], settings(), T0 + 900, true);
    expect(out).toEqual({
      kind: 'changed',
      change: expect.objectContaining({ base: 1, rev: 2, set: [expect.objectContaining({ state: 'working' })], gone: [] }),
    });
  });

  it('nothing is sent inside the batch, and an unchanged list moves no rev', () => {
    const v = new AppView(aliases());
    const cfg = settings({ app: { batchMs: 500 } });
    v.snapshot([row(1)], cfg, T0);
    expect(v.next([row(1, { turnInFlight: true })], cfg, T0 + 100, true)).toBeNull();
    expect(v.next([row(1, { turnInFlight: true })], cfg, T0 + 600, true)?.kind).toBe('changed');
    expect(v.next([row(1, { turnInFlight: true })], cfg, T0 + 2000, true)).toBeNull();
  });

  it('changedAt is the time the facts carry, so two apps given the same facts agree', () => {
    const at = T0 + 5 * MIN;
    const a = new AppView(aliases()).snapshot([row(1, { turnInFlight: true, at })], settings(), T0 + 6 * MIN).sessions[0]!;
    const b = new AppView(aliases('ZYXWV98765', 'com.other')).snapshot([row(1, { turnInFlight: true, at })], settings(), T0 + 9 * MIN).sessions[0]!;
    expect(a.changedAt).toBe(new Date(at).toISOString());
    expect(b.changedAt).toBe(a.changedAt);
  });
});

describe('#app-link view: show and the alias reverse lookup', () => {
  it('a shown alias resolves to its session; hidden, foreign and made-up aliases get the same null', () => {
    const v = new AppView(aliases());
    const a = aliases();
    const rows = [row(1), row(2, { removed: true }), row(3, { owner: 'p:abcdefgh/someone-else' })];
    const snap = v.snapshot(rows, settings(), T0);
    expect(snap.sessions).toHaveLength(1);
    expect(v.resolve(snap.sessions[0]!.alias)).toBe(H(1));
    expect(v.resolve(a.sessionAlias(H(2)))).toBeNull();
    expect(v.resolve(a.sessionAlias(H(3)))).toBeNull();
    expect(v.resolve('s_0000000000000000000000000z')).toBeNull();
    expect(v.resolve('not an alias')).toBeNull();
    expect(v.resolve(a.projectAlias(RA))).toBeNull();
  });
});

describe('#app-link view: the human answer, request.app.view', () => {
  const mixed = (): AppViewRow[] => [
    row(1, { typedName: 'Visible' }),
    row(2, { repoKey: RB, folder: 'hidden-repo' }),
    row(3, { loop: true }),
    row(4, { removed: true }),
    row(5, { owner: 'p:abcdefgh/someone-else' }),
    row(6, { state: 'exited', at: T0 - 2 * 60 * MIN }),
    row(7, { state: 'exited', at: T0 - MIN, typedName: 'Recently ended' }),
  ];
  const cfg = () => settings({ repos: { [RB]: { shown: false } } });

  it('view equals a fresh snapshot for the same input', () => {
    const rows = mixed();
    const answer = appViewAnswer(rows, cfg(), T0, aliases());
    const fresh = new AppView(aliases()).snapshot(rows, cfg(), T0);
    expect(answer.view).toEqual(fresh);
  });

  it('the answer passes validateAppView', () => {
    const answer = appViewAnswer(mixed(), cfg(), T0, aliases());
    expect(validateAppView(answer)).toEqual([]);
  });

  it('left out entirely: another owner, and an ended session past its endedKeep; held ones carry their one reason', () => {
    const answer = appViewAnswer(mixed(), cfg(), T0, aliases());
    const hsids = answer.sessions.map((s) => s.hsid);
    expect(hsids).not.toContain(H(5));
    expect(hsids).not.toContain(H(6));
    const why = Object.fromEntries(answer.sessions.filter((s) => !s.sent).map((s) => [s.hsid, s.why]));
    expect(why).toEqual({ [H(2)]: 'repo-hidden', [H(3)]: 'loop', [H(4)]: 'removed' });
    expect(answer.sessions.filter((s) => s.sent).map((s) => s.hsid)).toEqual([H(1), H(7)]);
  });

  it('a project with only hidden sessions is listed, with shown false, and the hidden one comes last', () => {
    const answer = appViewAnswer(mixed(), cfg(), T0, aliases());
    expect(answer.projects.map((p) => [p.label, p.shown])).toEqual([
      ['repo-a', true],
      ['hidden-repo', false],
    ]);
    expect(answer.projects[1]!.alias).toMatch(APP_PROJECT_ALIAS_PATTERN);
  });

  it('a session held over the limit carries over-limit', () => {
    const rows = [row(1), row(2), row(3)];
    const answer = appViewAnswer(rows, settings({ app: { maxSessions: 2 } }), T0, aliases());
    expect(answer.view.truncated).toBe(true);
    expect(answer.sessions.filter((s) => !s.sent).map((s) => s.why)).toEqual(['over-limit']);
    expect(validateAppView(answer)).toEqual([]);
  });

  it('a connected app is not disturbed by the answer: its next is the same as without it', () => {
    const rows = mixed();
    const live = new AppView(aliases());
    const replica = new AppView(aliases());
    live.snapshot(rows, settings(), T0);
    replica.snapshot(rows, settings(), T0);
    appViewAnswer(rows, settings({ app: { maxSessions: 1 } }), T0 + MIN, aliases());
    const later = [row(1, { turnInFlight: true }), ...rows.slice(1)];
    expect(live.next(later, settings(), T0 + MIN, true)).toEqual(replica.next(later, settings(), T0 + MIN, true));
  });

  it('every session in the answer carries its typed name and branch, sent or held; never a derived title', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE(H(0), g.main), T0);
    const live = f.rows([{ hsid: H(0), state: 'running', turnInFlight: false, pendingCards: 0 }], T0).rows.map((r) => ({ ...r, typedName: 'Loop job', removed: false, loop: true }) as AppViewRow);
    const named = [...live, row(2, { typedName: null, gitRoot: g.plain })];
    const cfg = settings({ repos: { [live[0]!.repoKey]: { names: [], includeLoops: false } } });
    const answer = appViewAnswer(named, cfg, T0, aliases());
    const held = answer.sessions.find((s) => s.hsid === H(0))!;
    expect(held.sent).toBe(false);
    expect(held.why).toBe('loop');
    expect(held.title).toBe('Loop job');
    expect(held.branch).toBe('main');
    const unnamed = answer.sessions.find((s) => s.hsid === H(2))!;
    expect(unnamed).not.toHaveProperty('title');
    expect(validateAppView(answer)).toEqual([]);
  });

  it('past 256 projects, no session names an unlisted project, and the answer still validates', () => {
    const rows = Array.from({ length: 257 }, (_, i) => row(1000 + i, { repoKey: `sha256:${i.toString(16).padStart(64, '0')}`, folder: `repo-${String(i).padStart(3, '0')}` }));
    const answer = appViewAnswer(rows, settings(), T0, aliases());
    expect(answer.projects).toHaveLength(256);
    const listed = new Set(answer.projects.map((p) => p.repoKey));
    expect(answer.sessions.every((s) => listed.has(s.project))).toBe(true);
    expect(answer.sessions).toHaveLength(256);
    expect(validateAppView(answer)).toEqual([]);
  });

  it('works with no app connected, and a secret in the rows never appears in the answer', () => {
    const leaky = row(1, { typedName: 'Visible' }) as unknown as AppViewRow;
    (leaky as unknown as Record<string, unknown>).firstMessage = `${SECRET} first message`;
    (leaky as unknown as Record<string, unknown>).model = `${SECRET}-model`;
    expect(JSON.stringify(appViewAnswer([leaky], settings(), T0, aliases()))).not.toContain(SECRET);
  });
});

describe('#app-link view: nothing the app may not see leaks into what it receives', () => {
  it('a secret in the message, path, card, model or error text never appears in any output', () => {
    const v = new AppView(aliases());
    const leaky = (n: number, over: Partial<AppViewRow> = {}): AppViewRow =>
      ({
        ...row(n, over),
        firstMessage: `${SECRET} first message`,
        cwd: `/Users/${SECRET}/code/repo-b`,
        gitRoot: `/Users/${SECRET}/code/repo-b`,
        card: { detail: `${SECRET} card text` },
        model: `${SECRET}-model`,
        error: `${SECRET} error text`,
      }) as unknown as AppViewRow;
    const outputs: unknown[] = [];
    outputs.push(v.snapshot([leaky(1)], settings(), T0));
    outputs.push(v.next([leaky(1, { turnInFlight: true })], settings(), T0 + MIN, true));
    outputs.push(v.next([leaky(1, { state: 'exited', at: T0 + 2 * MIN })], settings(), T0 + 2 * MIN, true));
    for (const o of outputs) expect(JSON.stringify(o)).not.toContain(SECRET);
  });

  it('two apps get different aliases for one session; a restart gives the same', () => {
    const a = aliases('ABCDE12345', 'com.example.app');
    const b = aliases('ZYXWV98765', 'com.example.other');
    expect(a.sessionAlias(H(1))).not.toBe(b.sessionAlias(H(1)));
    expect(a.projectAlias(RA)).not.toBe(b.projectAlias(RA));
    expect(aliases().sessionAlias(H(1))).toBe(a.sessionAlias(H(1)));
    expect(a.sessionAlias(H(1))).toMatch(APP_ALIAS_PATTERN);
    expect(a.projectAlias(RA)).toMatch(APP_PROJECT_ALIAS_PATTERN);
    expect(a.sessionAlias(H(1))).not.toBe(a.projectAlias(RA));
  });

  it('two names cannot run together into the same alias', () => {
    const a = aliases();
    expect(a.sessionAlias('abc')).not.toBe(a.sessionAlias('ab'));
    const x = new AppAliases(KEY, 'ABCDE12345', 'com.a');
    const y = new AppAliases(KEY, 'ABCDE12345', 'com.ab');
    expect(x.sessionAlias('bc')).not.toBe(y.sessionAlias('c'));
  });
});

/** A real layout: a main checkout with a subfolder, a linked worktree of it, and a folder outside any repo. */
function gitLayout(): { main: string; sub: string; wt: string; plain: string } {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-view-')));
  trash.push(base);
  const main = path.join(base, 'main-repo');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const sub = path.join(main, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const wt = path.join(base, 'wt-folder');
  fs.mkdirSync(wt);
  const wtGit = path.join(wt, '.git');
  fs.writeFileSync(wtGit, `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`);
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt', 'gitdir'), `${wtGit}\n`);
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/feat/x\n');
  const plain = path.join(base, 'loose-folder');
  fs.mkdirSync(plain);
  return { main, sub, wt, plain };
}

const LIVE = (hsid: string, cwd: string, worktree?: string) => ({ hsid, backend: 'claude' as const, owner: OWNER, loop: false, cwd, ...(worktree ? { worktree } : {}) });
const RUNNING = (hsid: string) => ({ hsid, state: 'running' as const, turnInFlight: false, pendingCards: 0 });

describe('#app-link view: the list facts (LiveViewFacts)', () => {
  it('a root, a subfolder and a worktree of one repo give one project key and the repo folder name', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-root', g.main));
    f.register(LIVE('ses-sub', g.sub));
    f.register(LIVE('ses-wt', g.wt));
    f.register(LIVE('ses-plain', g.plain));
    const rows = f.rows(['ses-root', 'ses-sub', 'ses-wt', 'ses-plain'].map(RUNNING), T0).rows;
    const by = (h: string) => rows.find((r) => r.hsid === h)!;
    expect(by('ses-sub').repoKey).toBe(by('ses-root').repoKey);
    expect(by('ses-wt').repoKey).toBe(by('ses-root').repoKey);
    expect(by('ses-root').folder).toBe('main-repo');
    expect(by('ses-sub').folder).toBe('main-repo');
    expect(by('ses-wt').folder).toBe('main-repo');
    expect(by('ses-plain').folder).toBe('loose-folder');
    expect(by('ses-plain').repoKey).not.toBe(by('ses-root').repoKey);
    expect(by('ses-sub').gitRoot).toBe(g.main);
    expect(by('ses-wt').gitRoot).toBe(g.wt);
  });

  it('gen moves only when a session joins or leaves the list, or a listed state changes', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-v', g.plain));
    const live = (over: { turnInFlight?: boolean } = {}) => [{ ...RUNNING('ses-v'), ...over }];
    const a = f.rows(live(), T0);
    expect(a.rows).toHaveLength(1);
    expect(f.rows(live(), T0 + MIN).gen).toBe(a.gen);
    const c = f.rows(live({ turnInFlight: true }), T0 + 2 * MIN);
    expect(c.gen).toBe(a.gen + 1);
    const d = f.rows([], T0 + 3 * MIN);
    expect(d.rows).toHaveLength(0); // no exit was recorded and it left the live set: forgotten
    expect(d.gen).toBe(c.gen + 1);
  });

  it('idle since the open when a session never ran a turn, even when first listed an hour later', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-idle', g.plain), T0);
    const r = f.rows([{ hsid: 'ses-idle', state: 'running', turnInFlight: false, pendingCards: 0 }], T0 + 60 * MIN).rows[0]!;
    expect(r.viewState).toBe('idle');
    expect(r.viewStateAt).toBe(T0);
  });

  it('idle since the last turn ended, not since the first look', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-done', g.plain), T0);
    const r = f.rows([{ hsid: 'ses-done', state: 'running', turnInFlight: false, pendingCards: 0, lastTurnEndAt: T0 + 20 * MIN }], T0 + 60 * MIN).rows[0]!;
    expect(r.viewStateAt).toBe(T0 + 20 * MIN);
  });

  it('working since the turn started (its permit issue time), and waiting since the oldest pending card was raised', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-busy', g.plain), T0);
    const working = f.rows([{ hsid: 'ses-busy', state: 'running', turnInFlight: true, pendingCards: 0, turnStartedAt: T0 + 10 * MIN }], T0 + 60 * MIN).rows[0]!;
    expect(working.viewState).toBe('working');
    expect(working.viewStateAt).toBe(T0 + 10 * MIN);
    const waiting = f.rows([{ hsid: 'ses-busy', state: 'running', turnInFlight: true, pendingCards: 2, turnStartedAt: T0 + 10 * MIN, oldestCardAt: T0 + 30 * MIN }], T0 + 60 * MIN).rows[0]!;
    expect(waiting.viewState).toBe('waiting');
    expect(waiting.viewStateAt).toBe(T0 + 30 * MIN);
    // a card that comes and goes while the state is still waiting keeps the oldest one's time
    const later = f.rows([{ hsid: 'ses-busy', state: 'running', turnInFlight: true, pendingCards: 1, oldestCardAt: T0 + 40 * MIN }], T0 + 70 * MIN).rows[0]!;
    expect(later.viewStateAt).toBe(T0 + 40 * MIN);
  });

  it('a ULID card id carries its raise time; a non-ULID id gives none', () => {
    const ms = T0 + 5 * MIN;
    let t = '';
    let rest = ms;
    for (let i = 9; i >= 0; i -= 1) {
      const d = Math.floor(rest / 32 ** i) % 32;
      rest -= d * 32 ** i;
      t += '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[d];
    }
    expect(ulidTimeMs(`card:${t}0000000000000000`)).toBe(ms);
    expect(ulidTimeMs('card:not-a-ulid')).toBeNull();
  });

  it('an ended session is listed with its real end time, with no poll in between', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-x', g.plain));
    f.exited('ses-x', T0 + 4 * MIN);
    const later = f.rows([], T0 + 30 * MIN).rows;
    expect(later).toHaveLength(1);
    expect(later[0]!.viewState).toBe('ended');
    expect(later[0]!.viewStateAt).toBe(T0 + 4 * MIN);
  });

  it('a session that starts and ends between two list calls is listed by the first call after it', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    expect(f.rows([], T0).rows).toHaveLength(0);
    f.register(LIVE('ses-y', g.plain));
    f.exited('ses-y', T0 + 2 * MIN);
    const seen = f.rows([], T0 + 3 * MIN).rows;
    expect(seen.map((r) => [r.hsid, r.viewState, r.viewStateAt])).toEqual([['ses-y', 'ended', T0 + 2 * MIN]]);
  });

  it('a registered folder that is not a repo keeps its own name', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-z', g.plain));
    expect(f.rows([RUNNING('ses-z')], T0).rows[0]!.folder).toBe('loose-folder');
  });
});

describe('#app-link view: the branch, read from HEAD for visible sessions', () => {
  it('a branch shows, a switch shows as a change within the read window, and a detached HEAD sends none', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-br', g.main));
    const rowsNow = () => f.rows([RUNNING('ses-br')], T0).rows.map((r) => ({ ...r, typedName: null, removed: false }) as AppViewRow);
    const v = new AppView(aliases());
    expect(v.snapshot(rowsNow(), settings(), T0).sessions[0]!.branch).toBe('main');
    fs.writeFileSync(path.join(g.main, '.git', 'HEAD'), 'ref: refs/heads/feat/switched\n');
    const change = v.next(rowsNow(), settings(), T0 + 2000, true);
    if (change?.kind !== 'changed') throw new Error('expected a change');
    expect(change.change.set[0]!.branch).toBe('feat/switched');
    fs.writeFileSync(path.join(g.main, '.git', 'HEAD'), `${'a'.repeat(40)}\n`);
    const detached = v.next(rowsNow(), settings(), T0 + 4000, true);
    if (detached?.kind !== 'changed') throw new Error('expected a change');
    expect(detached.change.set[0]).not.toHaveProperty('branch');
  });

  it('a session outside any repo sends no branch, and a branch is not read when the repo does not send it', () => {
    const g = gitLayout();
    const f = new LiveViewFacts();
    f.register(LIVE('ses-plain-b', g.plain));
    const rows = f.rows([RUNNING('ses-plain-b')], T0).rows.map((r) => ({ ...r, typedName: null, removed: false }) as AppViewRow);
    expect(new AppView(aliases()).snapshot(rows, settings(), T0).sessions[0]).not.toHaveProperty('branch');
    const g2 = gitLayout();
    const f2 = new LiveViewFacts();
    f2.register(LIVE('ses-off', g2.main));
    const rows2 = f2.rows([RUNNING('ses-off')], T0).rows.map((r) => ({ ...r, typedName: null, removed: false }) as AppViewRow);
    expect(new AppView(aliases()).snapshot(rows2, settings({ repos: { [rows2[0]!.repoKey]: { names: ['project'] } } }), T0).sessions[0]).not.toHaveProperty('branch');
  });
});

describe('#app-link view: a clock set back is due (review 4)', () => {
  it('a change is not held for the length of a backwards step: the pace counts as passed', () => {
    const v = new AppView(aliases());
    v.snapshot([row(1)], settings(), T0 + 10 * MIN);
    // the clock moves back an hour: no view is held until the clock catches up
    expect(v.next([row(1, { turnInFlight: true })], settings(), T0 + 10 * MIN - 60 * MIN, true)).not.toBeNull();
  });
});
