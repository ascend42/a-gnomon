/**
 * @symbol #app-view
 *
 * #app-link view (design §2.7, build step 2d): the session list one paired app receives. The caller passes the live
 * rows (the supervisor's and the local lane's `viewRows`, merged with the typed names and the sidebar flag), the app's
 * settings (app-wide values, and a per-repo answer), and the clock. The view yields the snapshot, then changes.
 *
 *   - `snapshot` is `view {}`: the whole list, with its `rev`.
 *   - `next` is the change after it: `{base, rev, truncated, set[], gone[]}`, or `reset` when a list-shaping value changed
 *     for a repo the app sees now or saw in its last view. A change is the difference between what the app holds and what
 *     is true now, so a reader that is not ready merges the changes, and nothing is sent before `batchMs` has passed.
 *   - `appViewAnswer` is the human's `request.app.view`: the same projection as the snapshot, with the projects and the
 *     held sessions (and why each is held) beside it. It is pure: it never changes a connection's rev, memo or sent state.
 *   - Filtering comes before `rev`, `truncated` and the session limit: a hidden, foreign, loop or excluded session moves none
 *     of them, a project whose sessions are all left out is not sent, and a changed setting on a repo with no session
 *     in view sends nothing.
 *   - Output carries no hsid, path, card, model, cost, transcript or error text (the human's answer carries the hsid and
 *     the repo key, which only the human reads). A title is sent only when the person typed it (the GUI's derived title is
 *     never passed in). The project label is the repo folder's name, cleaned and cut. The branch is read here (a bounded,
 *     cached read of HEAD, for visible sessions of a repo that sends it).
 *   - The order of `sessions[]` is sent. It reveals only each session's state and the time that state began; ties are
 *     broken by the alias, which is opaque.
 *   - `resolve` answers a show's alias for the sessions in the view and nothing else: a hidden, foreign or made-up alias is
 *     the same `null`, by the same path.
 *
 * Time is a number of milliseconds passed in, so a test can drive the view without a clock.
 */
import { APP_HELD_WHYS, APP_NAMES, APP_SESSION_FIELDS, APP_VIEW_LIMITS, SESSION_NAME_MAX, isRoomBranch } from '@a-company/gnomon-contracts';
import { gitBranch } from '../manifest/layers.js';
import type { LiveViewRow, LiveViewState } from '../supervisor/local-session.js';
import type { AppAliases } from './alias.js';

export type AppViewName = (typeof APP_NAMES)[number];
export type AppViewState = LiveViewState;
export type AppViewHeldWhy = (typeof APP_HELD_WHYS)[number];

/** One session as the view sees it: the list row, plus the person's typed name and the sidebar flag. */
export interface AppViewRow extends LiveViewRow {
  /** only a name the person typed (SessionNames.nameOf); never the GUI's derived title */
  typedName: string | null;
  /** removed from the GUI sidebar (SessionNames.isHidden) */
  removed: boolean;
}

/** One repo's answer, from the settings book (another builder's): "Show this repo's sessions", "Names sent", and so on. */
export interface AppViewRepoSettings {
  shown: boolean;
  names: readonly AppViewName[];
  includeLoops: boolean;
  /** "Keep ended sessions in view", in ms */
  endedKeepMs: number;
}

/** The app's effective settings for the list: app-wide values, and the per-repo answer. */
export interface AppViewSettings {
  /** the human principal whose sessions this app may see; any other owner is foreign */
  principal: string;
  /** "Include sessions removed from the sidebar" (app-wide) */
  includeRemoved: boolean;
  /** "Sessions sent at most" (app-wide) */
  maxSessions: number;
  /** "Update pace", in ms: at most one change per batch */
  batchMs: number;
  /** the per-repo answer for one project (by repo key) */
  forRepo: (repoKey: string) => AppViewRepoSettings;
}

export interface AppViewSession {
  alias: string;
  project: { alias: string; label?: string };
  title?: string;
  branch?: string;
  agent: string;
  state: AppViewState;
  changedAt: string;
}

export interface AppViewSnapshot {
  rev: number;
  at: string;
  truncated: boolean;
  sessions: AppViewSession[];
}

export interface AppViewChange {
  base: number;
  rev: number;
  truncated: boolean;
  set: AppViewSession[];
  gone: string[];
}

export type AppViewNext = { kind: 'changed'; change: AppViewChange } | { kind: 'reset' } | null;

/** request.app.view's answer (the contract's APP_VIEW_ANSWER_KEYS): the snapshot, the projects, and the sessions with why. */
export interface AppViewAnswer {
  view: AppViewSnapshot;
  projects: Array<{ alias: string; repoKey: string; label: string; shown: boolean; names: AppViewName[] }>;
  sessions: Array<{ alias?: string; project: string; hsid: string; title?: string; branch?: string; state: AppViewState; changedAt: string; sent: boolean; why?: AppViewHeldWhy }>;
}

/** Control, format, and line or paragraph separators: this covers the bidirectional controls too. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const RANK: Readonly<Record<AppViewState, number>> = Object.freeze({ waiting: 0, working: 1, idle: 2, ended: 3 });
/** A branch read is reused this long: a switch shows up within a few seconds. */
const BRANCH_TTL_MS = 1000;
const BRANCH_CACHE_MAX = 1024;

/** Clean untrusted text (a folder name, a typed name): no control or direction characters, cut to `max` code points. */
export function cleanAppText(v: string, max: number): string {
  return [...v.replace(UNSAFE, '').trim()].slice(0, max).join('');
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The branch of a git root, read with gitBranch (bounded; detached or outside a repo is null), reused for BRANCH_TTL_MS.
 * It runs only for a visible session of a repo that sends branch, while an app is connected, never on the permission path.
 */
export class BranchReader {
  readonly #seen = new Map<string, { branch: string | null; at: number }>();

  read(gitRoot: string, now: number): string | null {
    const hit = this.#seen.get(gitRoot);
    if (hit && now >= hit.at && now - hit.at < BRANCH_TTL_MS) return hit.branch;
    const branch = gitBranch(gitRoot);
    if (this.#seen.size >= BRANCH_CACHE_MAX) this.#seen.clear();
    this.#seen.set(gitRoot, { branch, at: now });
    return branch;
  }
}

/** One repo's shape: every value that shapes its part of the list, with the app-wide values that apply to it. */
function shapeOf(settings: AppViewSettings, repoKey: string): string {
  const r = settings.forRepo(repoKey);
  return JSON.stringify([settings.principal, settings.includeRemoved, Math.max(1, Math.floor(settings.maxSessions)), r.shown, [...new Set(r.names)].sort(), r.includeLoops, Math.max(0, r.endedKeepMs)]);
}

/** The projection both the snapshot and the answer are built from (one code path, so they cannot differ). */
interface Built {
  sessions: AppViewSession[];
  /** each session's serialised form, in the same order: what the app holds once it is sent */
  jsons: string[];
  /** each session's repo key and hsid, in the same order (internal, or the human's answer) */
  repos: string[];
  hsids: string[];
  truncated: boolean;
  /** the repos with a session in view before the limit */
  visibleRepos: Set<string>;
  /** alias to real id, for show */
  index: Map<string, string>;
  /** the rows left in view but not sent, and why: repo-hidden, loop, removed, over-limit */
  held: Array<{ r: AppViewRow; why: AppViewHeldWhy }>;
  /** every row the human sees in the answer: its owner is this principal and it is not past endedKeep */
  inAnswer: AppViewRow[];
  /** the rows of the sent sessions, in the same order as sessions[] */
  rows: AppViewRow[];
  /** the per-repo settings used, by repo key */
  repoSettings: Map<string, AppViewRepoSettings>;
}

function build(rows: readonly AppViewRow[], settings: AppViewSettings, now: number, aliases: AppAliases, branches: BranchReader): Built {
  const maxSessions = Math.max(1, Math.floor(settings.maxSessions));
  const repoSettings = new Map<string, AppViewRepoSettings>();
  const repoOf = (repo: string): AppViewRepoSettings => {
    let v = repoSettings.get(repo);
    if (!v) {
      v = settings.forRepo(repo);
      repoSettings.set(repo, v);
    }
    return v;
  };
  const passing: AppViewRow[] = [];
  const held: Array<{ r: AppViewRow; why: AppViewHeldWhy }> = [];
  const inAnswer: AppViewRow[] = [];
  for (const r of rows) {
    if (r.owner !== settings.principal) continue;
    const rs = repoOf(r.repoKey);
    // an ended row is dropped once the clock says its keep period has passed. A clock set back does not drop it at the step
    // (that made the list flicker): it is kept until the clock reaches its stamp plus the keep period (Kernel 7)
    const since = now - r.viewStateAt;
    if (r.viewState === 'ended' && since >= Math.max(0, rs.endedKeepMs)) continue;
    inAnswer.push(r);
    if (!rs.shown) held.push({ r, why: 'repo-hidden' });
    else if (r.loop && !rs.includeLoops) held.push({ r, why: 'loop' });
    else if (r.removed && !settings.includeRemoved) held.push({ r, why: 'removed' });
    else passing.push(r);
  }
  const visibleRepos = new Set(passing.map((r) => r.repoKey));
  const keyed = passing.map((r) => ({ r, alias: aliases.sessionAlias(r.hsid) }));
  // The order is sent (see the header): the state, the newest change first, then the opaque alias.
  keyed.sort((a, b) => RANK[a.r.viewState] - RANK[b.r.viewState] || b.r.viewStateAt - a.r.viewStateAt || (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0));
  const truncated = keyed.length > maxSessions;
  for (const k of keyed.slice(maxSessions)) held.push({ r: k.r, why: 'over-limit' });
  const index = new Map<string, string>();
  const sessions: AppViewSession[] = [];
  const jsons: string[] = [];
  const repos: string[] = [];
  const hsids: string[] = [];
  const sentRows: AppViewRow[] = [];
  for (const k of keyed.slice(0, maxSessions)) {
    sentRows.push(k.r);
    const s = session(k.r, k.alias, repoOf(k.r.repoKey).names, now, aliases, branches);
    index.set(s.alias, k.r.hsid);
    sessions.push(s);
    jsons.push(JSON.stringify(s));
    repos.push(k.r.repoKey);
    hsids.push(k.r.hsid);
  }
  return { sessions, jsons, repos, hsids, truncated, visibleRepos, index, held, inAnswer, rows: sentRows, repoSettings };
}

function session(r: AppViewRow, alias: string, names: readonly AppViewName[], now: number, aliases: AppAliases, branches: BranchReader): AppViewSession {
  const want = new Set<AppViewName>(names);
  const project: { alias: string; label?: string } = { alias: aliases.projectAlias(r.repoKey) };
  if (want.has('project')) {
    const label = cleanAppText(r.folder, APP_SESSION_FIELDS.labelMax);
    if (label) project.label = label;
  }
  const s: AppViewSession = { alias, project, agent: r.backend, state: r.viewState, changedAt: iso(r.viewStateAt) };
  if (want.has('title') && r.typedName) {
    const title = cleanAppText(r.typedName, SESSION_NAME_MAX);
    if (title) s.title = title;
  }
  if (want.has('branch')) {
    const branch = branches.read(r.gitRoot, now);
    if (branch && isRoomBranch(branch)) s.branch = branch;
  }
  return s;
}

export class AppView {
  readonly #aliases: AppAliases;
  readonly #branches = new BranchReader();
  #rev = 0;
  /** alias to what the app holds: the serialised session and its repo; null until a snapshot, and after a reset */
  #sent: Map<string, { json: string; repo: string }> | null = null;
  #sentTruncated = false;
  #sentAt = 0;
  /** repo to its shape as of the last emission: a reset is owed only where a shape moved for a repo in view */
  #shapes = new Map<string, string>();
  /** alias to real id, for the sessions in the view now (show's reverse lookup) */
  #index = new Map<string, string>();

  constructor(aliases: AppAliases) {
    this.#aliases = aliases;
  }

  /** `view {}`: the whole list now. It becomes the base the next change is relative to. */
  snapshot(rows: readonly AppViewRow[], settings: AppViewSettings, now: number): AppViewSnapshot {
    const b = build(rows, settings, now, this.#aliases, this.#branches);
    this.#index = b.index;
    this.#rev += 1;
    this.#sentAt = now;
    this.#sentTruncated = b.truncated;
    this.#sent = new Map(b.sessions.map((s, i) => [s.alias, { json: b.jsons[i]!, repo: b.repos[i]! }]));
    this.#recordShapes(rows, settings);
    return { rev: this.#rev, at: iso(now), truncated: b.truncated, sessions: b.sessions };
  }

  /**
   * The next message after the last snapshot: null (nothing to say, not ready, or inside the batch), `reset` when a
   * list-shaping value moved for a repo the app sees now or saw in its last view, or a change. `ready` is false while the
   * connection cannot take a write; the difference then keeps building up and goes out as one change.
   */
  next(rows: readonly AppViewRow[], settings: AppViewSettings, now: number, ready: boolean): AppViewNext {
    const b = build(rows, settings, now, this.#aliases, this.#branches);
    this.#index = b.index;
    const sent = this.#sent;
    if (sent === null || !ready) return null;
    const relevant = new Set<string>(b.visibleRepos);
    for (const v of sent.values()) relevant.add(v.repo);
    for (const repo of relevant) {
      const before = this.#shapes.get(repo);
      if (before !== undefined && before !== shapeOf(settings, repo)) {
        this.#sent = null;
        return { kind: 'reset' };
      }
    }
    // a clock set back counts as due: the pace is held only for a step forward that has not yet passed
    const sinceSent = now - this.#sentAt;
    if (sinceSent >= 0 && sinceSent < Math.max(0, settings.batchMs)) return null;
    const set: AppViewSession[] = [];
    const setJson: string[] = [];
    const setRepo: string[] = [];
    const present = new Set<string>();
    for (let i = 0; i < b.sessions.length; i += 1) {
      const s = b.sessions[i]!;
      present.add(s.alias);
      const held = sent.get(s.alias);
      if (!held || held.json !== b.jsons[i]) {
        set.push(s);
        setJson.push(b.jsons[i]!);
        setRepo.push(b.repos[i]!);
      }
    }
    const gone = [...sent.keys()].filter((alias) => !present.has(alias));
    if (set.length === 0 && gone.length === 0 && b.truncated === this.#sentTruncated) return null;
    const base = this.#rev;
    this.#rev += 1;
    this.#sentAt = now;
    this.#sentTruncated = b.truncated;
    for (const alias of gone) sent.delete(alias);
    set.forEach((s, i) => sent.set(s.alias, { json: setJson[i]!, repo: setRepo[i]! }));
    this.#recordShapes(rows, settings);
    return { kind: 'changed', change: { base, rev: this.#rev, truncated: b.truncated, set, gone } };
  }

  /** show's reverse lookup: the real id of a session in this app's view now, or null. Every other alias is null too. */
  resolve(alias: string): string | null {
    return this.#index.get(alias) ?? null;
  }

  #recordShapes(rows: readonly AppViewRow[], settings: AppViewSettings): void {
    const next = new Map<string, string>();
    for (const r of rows) if (!next.has(r.repoKey)) next.set(r.repoKey, shapeOf(settings, r.repoKey));
    this.#shapes = next;
  }
}

/**
 * The human's request.app.view answer for one app's settings, built from the same projection as that app's snapshot. It
 * works with no app connected, uses no connection's state, and changes nothing: `view` is the snapshot a fresh connection
 * would get at this instant, and is exactly what the app gets. The answer lists every session the human owns and has not
 * left past its endedKeep, sent or held (repo-hidden, loop, removed, over-limit), each with its typed name and branch
 * (the person's own view, shown in grey). A session whose project is past the projects limit is left out too, so the
 * answer always names only listed projects. Sessions of another owner, and ended ones past their endedKeep, are left out
 * entirely.
 */
export function appViewAnswer(rows: readonly AppViewRow[], settings: AppViewSettings, now: number, aliases: AppAliases): AppViewAnswer {
  const b = build(rows, settings, now, aliases, new BranchReader());
  const view: AppViewSnapshot = { rev: 1, at: iso(now), truncated: b.truncated, sessions: b.sessions };
  const branches = new BranchReader();
  const personal = (r: AppViewRow): { title?: string; branch?: string } => {
    const title = r.typedName ? cleanAppText(r.typedName, SESSION_NAME_MAX) : '';
    const branch = branches.read(r.gitRoot, now);
    return { ...(title ? { title } : {}), ...(branch && isRoomBranch(branch) ? { branch } : {}) };
  };
  // the sent ones in the view's order, then the held ones in the same order (state, newest change, alias)
  const sent: AppViewAnswer['sessions'] = b.sessions.map((s, i) => ({ alias: s.alias, project: b.repos[i]!, hsid: b.hsids[i]!, ...personal(b.rows[i]!), state: s.state, changedAt: s.changedAt, sent: true }));
  const heldRows = b.held.map((h) => ({ ...h, alias: aliases.sessionAlias(h.r.hsid) }));
  heldRows.sort((x, y) => RANK[x.r.viewState] - RANK[y.r.viewState] || y.r.viewStateAt - x.r.viewStateAt || (x.alias < y.alias ? -1 : x.alias > y.alias ? 1 : 0));
  const held: AppViewAnswer['sessions'] = heldRows.map((h) => ({ project: h.r.repoKey, hsid: h.r.hsid, ...personal(h.r), state: h.r.viewState, changedAt: iso(h.r.viewStateAt), sent: false, why: h.why }));
  // every project with a session the human sees; a project named by the folder of its first session
  const folders = new Map<string, string>();
  for (const r of b.inAnswer) if (!folders.has(r.repoKey)) folders.set(r.repoKey, r.folder);
  const projects = [...folders].map(([repoKey, folder]) => {
    const rs = b.repoSettings.get(repoKey) ?? settings.forRepo(repoKey);
    return { alias: aliases.projectAlias(repoKey), repoKey, label: cleanAppText(folder, APP_SESSION_FIELDS.labelMax) || 'untitled folder', shown: rs.shown, names: [...new Set(rs.names)].sort() as AppViewName[] };
  });
  projects.sort((x, y) => Number(y.shown) - Number(x.shown) || (x.label < y.label ? -1 : x.label > y.label ? 1 : 0) || (x.repoKey < y.repoKey ? -1 : x.repoKey > y.repoKey ? 1 : 0));
  const listed = projects.slice(0, APP_VIEW_LIMITS.projects);
  const listedRepos = new Set(listed.map((p) => p.repoKey));
  const sessions = [...sent, ...held].filter((x) => listedRepos.has(x.project)).slice(0, APP_VIEW_LIMITS.sessions);
  return { view, projects: listed, sessions };
}
