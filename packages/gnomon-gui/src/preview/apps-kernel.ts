/**
 * @symbol #gui-connected-apps
 *
 * #gui-connected-apps DEV ONLY: a stand-in for the kernel's connected-apps books (K/apps/*), for the preview fixtures and
 * the screens' tests. It answers request.app.* in the contract's shapes and publishes status.apps; it signs nothing and
 * checks only what the screens must show (busy, limit, stale base, wrong window). Example names only. NOT in the bundle.
 */
import { appSettingRow, APP_GRANT_SCHEMA, APP_NAMES, APP_SETTINGS, appSettingNoWider, canonicalJson } from '@a-company/gnomon-contracts';
import { cardContentHash } from '../core/card-hash.js';

export type FakeScope = { kind: 'all' } | { kind: 'app'; teamId: string; identifier: string } | { kind: 'repo'; repoKey: string };
export interface FakeApp {
  appId: string;
  binding: { kind: 'code-signature'; teamId: string; identifier: string; profile: 'developer-id' | 'development' };
  scopes: string[];
  names: string[];
  until: string | null;
  pairedAt: string;
  lastSeenAt?: string;
  connected: boolean;
  lastRefused?: { at: string | null; why: string };
  revokePending?: true;
}
export interface FakeSession {
  repoKey: string;
  title: string | null;
  branch: string | null;
  agent: string;
  state: string;
  minutes: number;
  why?: 'loop' | 'removed';
}
/** What a scenario starts with. */
export interface AppsScenario {
  available?: unknown;
  apps?: FakeApp[];
  settings?: Array<{ scope: FakeScope; values: Record<string, unknown>; caps?: Record<string, unknown> }>;
  repos?: Array<{ repoKey: string; label: string }>;
  sessions?: FakeSession[];
  lastPairing?: { at: string; why: string; appId?: string } | null;
  /** status.apps.busy: 'attempts' (too many connection attempts) when the kernel's hello cap is refusing them */
  busy?: 'attempts';
  /** status.apps.notice: 'revokes-damaged' when Gnomon could not read its list of unfinished disconnects */
  notice?: 'revokes-damaged';
  /** open the wait at once; with a card when `card` is set */
  waiting?: boolean;
  card?: Partial<{ code: string | null; identifier: string; development: boolean; sameTeam: boolean; until: string | null; names: string[]; show: boolean; rowNames: string[] }>;
  appBound?: boolean;
  /** what happens next is refused in this way, once */
  refuse?: { kind: string; code: string; reason: string; message: string; data?: Record<string, unknown> } | 'silent';
}
export const EXAMPLE_TEAM = 'EX4MPLE123';
export const EXAMPLE_ID = 'com.example.tideboard';
export const repoKeyOf = (c: string): string => `sha256:${c.repeat(64).slice(0, 64)}`;
const ALIAS = '0123456789abcdefghjkmnpqrstvwxyz';
const aliasOf = (kind: 's' | 'p', i: number): string => `${kind}_${Array.from({ length: 26 }, (_, k) => ALIAS[(i * 7 + k * 5 + (kind === 'p' ? 3 : 0)) % ALIAS.length]).join('')}`;
export const fakeApp = (id: string, o: Partial<FakeApp> & { development?: boolean } = {}): FakeApp => {
  const { development, ...more } = o;
  return { appId: `app:01JPREV1EW${String([...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1e9, 7)).padStart(16, '0')}`, binding: { kind: 'code-signature', teamId: EXAMPLE_TEAM, identifier: id, profile: development ? 'development' : 'developer-id' }, scopes: ['show', 'view'], names: [...APP_NAMES], until: null, pairedAt: '2026-12-20T10:00:00.000Z', connected: true, ...more };
};
const keyOf = (s: FakeScope): string => canonicalJson(s);
const refusal = (code: string, reason: string, message: string, data: Record<string, unknown> = {}): { refusal: { code: string; reason: string; message: string; data: Record<string, unknown> } } => ({ refusal: { code, reason, message, data: { reason, ...data } } });

/** Thrown refusals carry `refusal`; the caller turns them into its transport's error. */
export class FakeApps {
  readonly apps: FakeApp[];
  readonly #s: AppsScenario;
  readonly #rows = new Map<string, { scope: FakeScope; rev: number; values: Record<string, unknown>; caps?: Record<string, unknown> }>();
  #pairing: { until: string; triesLeft: number; names: string[]; show: boolean; cardId?: string } | null = null;
  /** status.apps.notice: cleared by the person's "I checked" (request.app.notice) */
  #notice: AppsScenario['notice'];
  #last: AppsScenario['lastPairing'];
  #card: Record<string, unknown> | null = null;
  #cards = 0;
  /** every request, in order */
  readonly asked: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  refuseNext: AppsScenario['refuse'];
  onCard: ((card: Record<string, unknown>) => void) | null = null;
  onRow: ((kind: string, payload: Record<string, unknown>) => void) | null = null;
  now: () => number;

  constructor(s: AppsScenario, now: () => number = () => Date.now()) {
    this.#s = s;
    this.#notice = s.notice;
    this.now = now;
    this.apps = structuredClone(s.apps ?? []);
    this.#last = s.lastPairing ?? null;
    this.refuseNext = s.refuse;
    for (const x of s.settings ?? []) this.#rows.set(keyOf(x.scope), { scope: x.scope, rev: 1, values: { ...x.values }, ...(x.caps ? { caps: x.caps } : {}) });
    if (s.waiting) this.#open([...APP_NAMES], true);
  }
  status(): Record<string, unknown> {
    if (this.#pairing && Date.parse(this.#pairing.until) <= this.now()) this.end('expired');
    return {
      available: this.#s.available ?? true,
      pairing: this.#pairing ? { until: this.#pairing.until, triesLeft: this.#pairing.triesLeft, ...(this.#pairing.cardId ? { cardId: this.#pairing.cardId } : {}) } : null,
      apps: structuredClone(this.apps),
      settings: [...this.#rows.values()].map((r) => ({ scope: r.scope, rev: r.rev, values: r.values, ...(r.caps ? { caps: r.caps } : {}) })),
      ...(this.#last ? { lastPairing: this.#last } : {}),
      ...(this.#s.busy ? { busy: this.#s.busy } : {}),
      ...(this.#notice ? { notice: this.#notice } : {}),
    };
  }
  #value(key: string, scope?: FakeScope): unknown {
    const own = scope ? this.#rows.get(keyOf(scope))?.values[key] : undefined;
    return own ?? this.#rows.get(keyOf({ kind: 'all' }))?.values[key] ?? APP_SETTINGS.find((r) => r.key === key)!.default;
  }
  #open(names: string[], show: boolean): void {
    this.#pairing = { until: new Date(this.now() + (this.#value('pairWindow') as number) * 60_000).toISOString(), triesLeft: this.#value('pairTries') as number, names, show };
    if (this.#s.waiting && this.#s.card) this.raise();
  }
  /** The other app asks: the card, with the row its password signs. */
  raise(): Record<string, unknown> {
    const o = this.#s.card ?? {};
    const p = this.#pairing!;
    const cardId = `card:01JPREV1EWCARD0000000000${String(10 + ++this.#cards)}`;
    const binding = { kind: 'code-signature', teamId: EXAMPLE_TEAM, identifier: o.identifier ?? EXAMPLE_ID, profile: o.development ? 'development' : 'developer-id' };
    const names = o.names ?? p.names;
    const scopes = [...((o.show ?? p.show) ? ['show'] : []), 'view'];
    const until = o.until ?? null;
    const row = { schemaVersion: APP_GRANT_SCHEMA, cardId, binding, scopes, names: o.rowNames ?? names, until };
    const detail = { ...(o.code === null ? {} : { code: o.code ?? '481902' }), appIdentifier: binding.identifier, teamId: binding.teamId, sameTeam: o.sameTeam ?? false, profile: binding.profile, scopes, names, until, rootRows: [row], rootDecisions: ['accept'] };
    const base = { kind: 'app-pair', requestedBy: 'p:preview/kernel', hsid: null, flags: [] };
    this.#card = { schemaVersion: 'card:v1', cardId, kind: 'app-pair', requestedBy: base.requestedBy, attended: true, approverPolicy: { kind: 'self' }, block: { schemaVersion: 'display-block:v1', type: 'Box', children: [{ type: 'Text', text: 'connect an app' }, { type: 'root-rows', rootDecisions: ['accept'], detail }] }, contentHash: cardContentHash(base, detail), actions: [{ decision: 'accept' }, { decision: 'reject' }], state: 'pending' };
    p.cardId = cardId;
    this.onCard?.(this.#card);
    return this.#card;
  }
  /** The other app went away: its card is withdrawn, the wait goes on. */
  withdraw(): void {
    const id = this.#pairing?.cardId;
    if (!id) return;
    delete this.#pairing!.cardId;
    this.#card = null;
    this.#last = { at: new Date(this.now()).toISOString(), why: 'cancelled' };
    this.onRow?.('approval.expire', { cardId: id });
  }
  end(why: string, appId?: string): void {
    const id = this.#pairing?.cardId;
    this.#pairing = null;
    this.#card = null;
    this.#last = { at: new Date(this.now()).toISOString(), why, ...(appId ? { appId } : {}) };
    if (id && why !== 'connected') this.onRow?.('approval.expire', { cardId: id });
  }
  card(): Record<string, unknown> | null {
    return this.#card;
  }
  /** The kernel accepted the card (its password was entered). */
  accept(): void {
    const d = ((this.#card!.block as { children: Array<{ detail?: { rootRows: Array<Record<string, unknown>> } }> }).children[1]!.detail!.rootRows[0]) as { binding: FakeApp['binding']; scopes: string[]; names: string[]; until: string | null };
    const app = { ...fakeApp(d.binding.identifier), binding: d.binding, scopes: d.scopes, names: d.names, until: d.until };
    const at = this.apps.findIndex((a) => a.binding.identifier === app.binding.identifier);
    if (at >= 0) this.apps.splice(at, 1);
    this.apps.push(app);
    this.end('connected', app.appId);
  }
  /** Someone changed a setting in another window. */
  elsewhere(scope: FakeScope, values: Record<string, unknown>): void {
    const k = keyOf(scope);
    const cur = this.#rows.get(k) ?? { scope, rev: 0, values: {} };
    this.#rows.set(k, { scope, rev: cur.rev + 1, values: { ...cur.values, ...values } });
  }
  setting(scope: FakeScope, key: string): unknown {
    return this.#rows.get(keyOf(scope))?.values[key];
  }

  /** request.app.*: answers, or throws `{refusal}` (or a plain Error when nothing answers). */
  request(kind: string, payload: Record<string, unknown>): unknown {
    this.asked.push({ kind, payload: structuredClone(payload) });
    const no = this.refuseNext;
    if (no === 'silent') {
      this.refuseNext = undefined;
      throw new Error('no answer');
    }
    if (no && no.kind === kind) {
      this.refuseNext = undefined;
      throw refusal(no.code, no.reason, no.message, no.data);
    }
    if (kind === 'request.app.pair') {
      if (payload.op === 'close') {
        if (this.#pairing) this.end(this.#pairing.cardId ? 'declined' : 'cancelled');
        return { closed: true };
      }
      if (this.#s.appBound === false) throw refusal('FORBIDDEN', 'app-window', 'only the Gnomon app may open a pairing');
      if (this.#pairing) throw refusal('BAD_REQUEST', 'app-pairing-busy', 'a pairing is already open');
      if (this.apps.length >= (this.#value('appsMax') as number)) throw refusal('BAD_REQUEST', 'app-limit', 'no more apps may connect');
      this.#open(payload.names as string[], payload.show === true);
      return { pairing: this.status().pairing };
    }
    if (kind === 'request.app.revoke') {
      const at = this.apps.findIndex((a) => a.appId === payload.appId);
      if (at < 0) throw refusal('NOT_FOUND', 'not-found', 'no such app');
      this.apps.splice(at, 1);
      return { revoked: true };
    }
    if (kind === 'request.app.settings') {
      const scope = payload.scope as FakeScope;
      const k = keyOf(scope);
      const cur = this.#rows.get(k) ?? { scope, rev: 0, values: {} };
      if (payload.base !== cur.rev) throw refusal('BAD_REQUEST', 'stale-base', 'the settings changed meanwhile', { rev: cur.rev });
      const values = { ...cur.values };
      for (const [key, v] of Object.entries(payload.set as Record<string, unknown>)) {
        const to = v ?? (scope.kind === 'all' ? APP_SETTINGS.find((r) => r.key === key)!.default : this.#value(key));
        if (this.#s.appBound === false && !appSettingNoWider(key, to, this.#value(key, scope))) throw refusal('FORBIDDEN', 'app-window', 'only the Gnomon app may widen');
        // narrowing for every app clears the values of its own an app or a project has more of, unless they are kept
        if (scope.kind === 'all' && payload.keepWider !== true && appSettingNoWider(key, to, this.#value(key)) && appSettingRow(key)?.class === 'access')
          for (const x of this.#rows.values())
            if (x.scope.kind !== 'all' && x.values[key] !== undefined && !appSettingNoWider(key, x.values[key], to)) {
              x.rev++;
              x.values = Object.fromEntries(Object.entries(x.values).filter(([n]) => n !== key));
            }
        if (v === null) delete values[key];
        else values[key] = v;
      }
      const row = { scope, rev: cur.rev + 1, values };
      this.#rows.set(k, row);
      this.onRow?.('app.settings', { ...row, by: 'p:example/me' });
      return { rev: row.rev, changed: true };
    }
    if (kind === 'request.app.view') return this.view(String(payload.appId));
    if (kind === 'request.app.notice') {
      if (payload.seen !== 'revokes-damaged') throw refusal('BAD_REQUEST', 'unknown-notice', 'no such notice');
      this.#notice = undefined;
      return {};
    }
    throw refusal('BAD_REQUEST', 'unknown-kind', kind);
  }
  /** What one app receives, and beside it what is here and not sent (validateAppView's shape). */
  view(appId: string): Record<string, unknown> {
    const app = this.apps.find((a) => a.appId === appId);
    if (!app) throw refusal('NOT_FOUND', 'not-found', 'no such app');
    const scope: FakeScope = { kind: 'app', teamId: app.binding.teamId, identifier: app.binding.identifier };
    const max = this.#value('sessionsMax', scope) as number;
    const mine = (this.#value('names', scope) as string[]).filter((n) => app.names.includes(n));
    const repos = (this.#s.repos ?? []).map((r, i) => {
      const at: FakeScope = { kind: 'repo', repoKey: r.repoKey };
      return { ...r, alias: aliasOf('p', i), shown: this.#value('repoShown', at) === 'on', names: mine.filter((n) => (this.#value('names', at) as string[]).includes(n)) };
    });
    const sent: Array<Record<string, unknown>> = [];
    const all = (this.#s.sessions ?? []).map((s, i) => {
      const r = repos.find((x) => x.repoKey === s.repoKey)!;
      const why = s.why ?? (!r.shown ? 'repo-hidden' : sent.length >= max ? 'over-limit' : null);
      const alias = aliasOf('s', i);
      const changedAt = new Date(this.now() - s.minutes * 60_000).toISOString();
      const title = s.title === null ? {} : { title: s.title };
      const branch = s.branch === null ? {} : { branch: s.branch };
      if (!why) sent.push({ alias, project: { alias: r.alias, ...(r.names.includes('project') ? { label: r.label } : {}) }, agent: s.agent, state: s.state, changedAt, ...(r.names.includes('title') ? title : {}), ...(r.names.includes('branch') ? branch : {}) });
      return { ...(why ? {} : { alias }), project: r.repoKey, hsid: `hsid:v1:01JPREV1EW0000000000000${String(100 + i)}`, ...title, ...branch, state: s.state, changedAt, sent: !why, ...(why ? { why } : {}) };
    });
    return { view: { rev: 1, at: new Date(this.now()).toISOString(), truncated: all.some((s) => s.why === 'over-limit'), sessions: sent }, projects: repos.map(({ alias, ...r }) => ({ ...(r.shown ? { alias } : {}), ...r })), sessions: all };
  }
}

const SHOP = repoKeyOf('1');
const TOOLS = repoKeyOf('2');
const SITE = repoKeyOf('3');
export const EXAMPLE_REPOS = [
  { repoKey: SHOP, label: 'storefront' },
  { repoKey: SITE, label: 'field-notes' },
  { repoKey: TOOLS, label: 'ledger-tools' },
];
export const EXAMPLE_SESSIONS: FakeSession[] = [
  { repoKey: SHOP, title: 'Checkout rounding', branch: 'fix/rounding', agent: 'claude', state: 'working', minutes: 0 },
  { repoKey: SHOP, title: 'Import the winter price list and check every currency against the old one', branch: 'feat/winter-prices', agent: 'claude', state: 'waiting', minutes: 4 },
  { repoKey: SHOP, title: null, branch: 'main', agent: 'local', state: 'idle', minutes: 52 },
  { repoKey: SITE, title: 'Tide tables', branch: 'main', agent: 'claude', state: 'idle', minutes: 130 },
  { repoKey: SITE, title: 'Photo captions', branch: 'captions', agent: 'claude', state: 'ended', minutes: 41 },
  { repoKey: SITE, title: 'Nightly links', branch: 'main', agent: 'claude', state: 'idle', minutes: 9, why: 'loop' },
  { repoKey: TOOLS, title: 'Reconcile March', branch: 'main', agent: 'claude', state: 'idle', minutes: 20 },
];
const ALL: FakeScope = { kind: 'all' };
const hidden = { scope: { kind: 'repo', repoKey: TOOLS } as FakeScope, values: { repoShown: 'off' } };
const noNames = { scope: { kind: 'repo', repoKey: SITE } as FakeScope, values: { names: [] } };
const base: AppsScenario = { repos: EXAMPLE_REPOS, sessions: EXAMPLE_SESSIONS };
/** The preview's scenarios: `apps-<name>` fixtures. */
export const APPS_SCENARIOS: Readonly<Record<string, { title: string; s: AppsScenario; open?: 'stack' }>> = {
  none: { title: 'nothing connected', s: base },
  busy: { title: 'nothing connected, too many connection attempts right now', s: { ...base, busy: 'attempts' } },
  notice: { title: 'one app, and the list of unfinished disconnects could not be read', s: { ...base, apps: [fakeApp(EXAMPLE_ID)], notice: 'revokes-damaged' } },
  'slow-wait': { title: 'nothing connected, presses count after 900 ms', s: { ...base, settings: [{ scope: { kind: 'all' }, values: { showWait: 900 } }] }, open: 'stack' },
  'busy-bad': { title: 'nothing connected, a busy value the validator refuses', s: { ...base, busy: 'bogus' as never } },
  wait: { title: 'the wait', s: { ...base, waiting: true } },
  card: { title: 'the card, in Settings', s: { ...base, waiting: true, card: { sameTeam: true } } },
  'card-dev': { title: 'the card of a development build, long identifier, ends', s: { ...base, waiting: true, card: { development: true, until: '2026-11-06T14:06:00.000Z', names: [], show: false, identifier: 'com.example.a-very-long-company-name.internal-tools.tideboard-companion-for-desktops' } } },
  'card-nocode': { title: 'a card with no code', s: { ...base, waiting: true, card: { code: null } } },
  'card-stack': { title: 'the card, in the stack', s: { ...base, waiting: true, card: {} }, open: 'stack' },
  connected: { title: 'two apps, one open', s: { ...base, apps: [fakeApp(EXAMPLE_ID), fakeApp('com.example.lanternwatch', { connected: false, lastSeenAt: '2026-10-06T18:20:00.000Z', names: ['project'], scopes: ['view'], until: '2026-11-06T14:06:00.000Z' })], settings: [hidden, noNames] } },
  states: {
    title: 'every row state',
    s: {
      ...base,
      apps: [
        fakeApp(EXAMPLE_ID, { lastRefused: { at: '2026-10-07T13:52:00.000Z', why: 'wrong-program' } }),
        fakeApp('com.example.lanternwatch', { connected: false, lastSeenAt: '2026-10-06T18:20:00.000Z', development: true, lastRefused: { at: '2026-10-07T09:10:00.000Z', why: 'development' } }),
        fakeApp('com.example.quietharbor', { connected: false }),
        fakeApp('com.example.oldpier', { connected: false, until: '2026-10-01T10:00:00.000Z' }),
        fakeApp('com.example.driftnet', { connected: false, revokePending: true }),
      ],
      settings: [{ scope: { kind: 'app', teamId: EXAMPLE_TEAM, identifier: 'com.example.quietharbor' }, values: { connect: 'off' } }],
    },
  },
  limits: { title: 'limits and timing, one past the usual range', s: { ...base, apps: [fakeApp(EXAMPLE_ID)], settings: [{ scope: ALL, values: { showRate: 120, showKeyboard: 'on' } }] } },
  apart: { title: 'an app and a project set apart from what every app gets', s: { ...base, apps: [fakeApp(EXAMPLE_ID)], settings: [{ scope: { kind: 'all' }, values: { loopSessions: 'on', removedSessions: 'on' } }, { scope: { kind: 'app', teamId: EXAMPLE_TEAM, identifier: EXAMPLE_ID }, values: { removedSessions: 'on', names: ['branch', 'project', 'title'], sessionsMax: 512 } }, { scope: { kind: 'repo', repoKey: SHOP }, values: { loopSessions: 'on', names: ['project', 'title'] } }] } },
  unavailable: { title: 'can’t be offered', s: { ...base, available: { available: false, why: 'no-certificate' }, apps: [fakeApp(EXAMPLE_ID, { connected: false, lastSeenAt: '2026-10-06T18:20:00.000Z' })] } },
  browser: { title: 'not the Gnomon app’s own window', s: { ...base, appBound: false, apps: [fakeApp(EXAMPLE_ID)], settings: [hidden] } },
};
