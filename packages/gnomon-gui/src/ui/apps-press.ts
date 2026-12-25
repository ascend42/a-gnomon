/**
 * @symbol #gui-connected-apps
 *
 * #gui-connected-apps, the press path of Settings › Connected apps and of the pairing card (drawn by ui/apps-panel.ts,
 * its facts in core/apps.ts). No DOM of its own: the page hands it focus, paint and the kernel's calls.
 *
 *   - G-GUI-04: a press that is not the person's own (isTrusted) does nothing.
 *   - The wait is status.apps.pairing, never page memory: this only remembers what was on screen, to say how it ended.
 *   - The card: 500 ms before a press counts, Not now closes without a password, and accept is one `approve` call for
 *     THIS cardId. Its code reaches no title, toast, live line or log: nothing here reads it.
 *   - A clock tick changes a text node and a custom property (d.clocks), never a repaint.
 *   - The live list is asked for only while its row, the sheet and the page are all on show; one read at a time.
 *   - A typed number is kept here until it is saved, cancelled or the row's setting takes another value.
 */
import { appSettingRow } from '@a-company/gnomon-contracts';
import {
  aboveShared,
  appScope,
  APPS_COPY,
  appsStatusOf,
  appValue,
  appViewOf,
  askFor,
  capital,
  endingOf,
  fmtNum,
  isRepoKey,
  joinWords,
  ownOrShared,
  ownValue,
  pairFactsOf,
  rangeWords,
  scopeKey,
  scopeValue,
  SETTING_WORDS,
  settingsRequest,
  sharedValue,
  STILL_WAITING,
  typedValue,
  valueWords,
  widerThan,
  widens,
  type AppEntry,
  type AppScope,
  type AppsStatusView,
  type Ending,
  type GroupId,
  type PairingOpen,
  type Settings,
} from '../core/apps.js';
import { RpcError } from '../core/client.js';
import { approveParamsOf } from '../core/render.js';
import { BUSY_COPY, NOTICE_COPY, NOTICE_SEEN_COPY, type AppsRepoView, type AppsUi, type AppsView, type Draft, type PairCard } from './apps-panel.js';

export const CARD_ARM_MS = 500;
export const VIEW_EVERY_MS = 5000;
export const PAIR_POLL_MS = 3000;
export const IDLE_POLL_MS = 10_000;
const SPOKEN_AT_MS = 30_000;

/** The pending pairing card as the page holds it. */
export interface HeldCard {
  cardId: string;
  card: Record<string, unknown>;
  /** kernel-signed decisions of the card that checked out; null while the check runs */
  verified: readonly string[] | null;
}
export interface AppsPressDeps {
  call(method: 'log.append' | 'approve', params: Record<string, unknown>): Promise<unknown>;
  status(): unknown;
  linked(): boolean;
  /** this page is the Gnomon app's own window (status.clickApprovals.appBound) */
  own(): boolean;
  /** a project's folder name, when the page knows it */
  repoName(repoKey: string): string | null;
  feed(): ReadonlyArray<{ kind: string; at?: string; principal?: string; payload?: unknown }>;
  card(): HeldCard | null;
  now(): number;
  /** read status; the page calls statusChanged with the answer before this resolves */
  refreshStatus(): Promise<unknown>;
  /** the Settings sheet */
  repaint(): void;
  sheetOpen(): boolean;
  openSheet(): void;
  pageVisible(): boolean;
  /** where focus is now */
  focusIn(): 'section' | 'sheet' | 'elsewhere';
  /** focus the first match in the section; false when there is none */
  focus(selector: string): boolean;
  /** redraw only the card's keys, in Settings and the stack, keeping their focus */
  paintKeys(c: PairCard): void;
  clocks(leftMs: number, totalMs: number): void;
  /** put words in the section's one polite line without a repaint */
  say(text: string): void;
  /** stamp and fade the accepted card; true when Settings must hold its paint until `settled` */
  stamp(cardId: string): boolean;
  toast(text: string, o: { kind: 'info' | 'warn'; persistent: boolean; key?: { label: string; press: () => void } }): void;
}

const CONNECT = '[data-lm-act="app:connect"]';
const HEADING = 'h3';
const q = (s: string): string => s.replace(/["\\]/g, '\\$&');
const plain = (lead: string, text: string, fail = false): Ending => ({ lead, text, tone: fail ? 'fail' : 'plain' });
/** The why of a call that failed: the kernel's words, or that nothing answered. */
const whyText = (err: unknown): string => (err instanceof RpcError ? ` ${err.refusal.message}` : ' Gnomon didn’t answer. Try again.');
const setSel = (at: string): string => ['input', '[tabindex="0"]', '[aria-pressed]'].map((x) => `[data-ca-set="${q(at)}"] ${x}`).join(', ');
const split = (at: string): [string, string, string | undefined] => {
  const [a = '', b = '', c] = at.split('|');
  return [a, b, c];
};

export class AppsPress {
  readonly #d: AppsPressDeps;
  #st: AppsStatusView | null = null;
  #open: string | null = null;
  #limits = false;
  #appLimits = false;
  #group: GroupId | null = null;
  #all = false;
  #ask: AppsUi['ask'] = null;
  readonly #drafts = new Map<string, Draft>();
  readonly #notes = new Map<string, Ending>();
  #noticeFail: Ending | null = null;
  readonly #busy = new Set<string>();
  #pairing: AppsUi['pairing'] = null;
  #ending: Ending | null = null;
  #waitNote: Ending | null = null;
  #choices: AppsUi['choices'] = null;
  readonly #gone = new Map<string, string>();
  readonly #failed = new Map<string, Ending>();
  readonly #revoking = new Set<string>();
  #view: AppsUi['view'] = null;
  #live = '';
  #headline = false;
  /** where focus goes after the next paint: the first of these that is there */
  #next: string[] | null = null;
  #hold = false;
  /** the accepted card held the focus: the ending may place it although the card dropped it */
  #fromCard = false;
  /* the wait as last seen */
  #was: PairingOpen | null = null;
  #hadCard = false;
  #lastAt: string | null = null;
  readonly #known = new Set<string>();
  #total = 0;
  #spoken = false;
  /** closing to open again with another choice */
  #switching = false;
  /** the names the open wait was asked for (F8): a change of its other choice reopens the wait with these */
  #waitNames: string[] | null = null;
  /* the card */
  #cardId: string | null = null;
  #ready = false;
  #cardBusy: PairCard['busy'] = null;
  #cardResult: Ending | null = null;
  #armT: ReturnType<typeof setTimeout> | null = null;
  #tickT: ReturnType<typeof setInterval> | null = null;
  #pollT: ReturnType<typeof setTimeout> | null = null;
  /* the live list */
  #viewT: ReturnType<typeof setTimeout> | null = null;
  #viewGen = 0;
  #viewBusy = false;
  #viewOwed = false;
  #afterView: string[] | null = null;
  /* one status read at a time */
  #reading: Promise<void> | null = null;
  #readAgain = false;

  constructor(d: AppsPressDeps) {
    this.#d = d;
  }

  /* ── what the panel draws ── */

  #settings(): Settings {
    return { st: this.#st };
  }
  view(): AppsView {
    const settings = this.#settings();
    const ui: AppsUi = {
      noticeFail: this.#noticeFail,
      open: this.#open,
      limits: this.#limits,
      appLimits: this.#appLimits,
      group: this.#group,
      all: this.#all,
      ask: this.#ask,
      drafts: this.#drafts,
      notes: this.#notes,
      busy: this.#busy,
      pairing: this.#pairing,
      ending: this.#ending,
      waitNote: this.#waitNote,
      choices: this.#choices ?? this.#choicesSeen(),
      gone: [...this.#gone].map(([appId, identifier]) => ({ appId, identifier })),
      failed: this.#failed,
      revoking: this.#revoking,
      view: this.#view,
      keep: this.#keep,
      apart: (scopes) => this.#names(scopes),
    };
    return { settings, linked: this.#d.linked(), own: this.#d.own(), now: this.#d.now(), ui, card: this.pairCard() };
  }
  /** Screen G, or null when there is nothing to offer for this folder. */
  repoView(repoKey: string | null): AppsRepoView | null {
    if (!isRepoKey(repoKey) || !this.#d.linked() || !this.#st || this.#st.why !== null) return null;
    return { settings: this.#settings(), own: this.#d.own(), repoKey, notes: this.#notes, busy: this.#busy };
  }
  live(): string {
    return this.#live;
  }
  /** the sheet's head line: a card is waiting further down */
  headline(): boolean {
    return this.#headline && this.#d.card() !== null;
  }
  /** the accepted card is still fading in Settings, or its decision came before the answer to the press: the sheet waits
   * with its repaint, so the card is there to be stamped */
  holding(): boolean {
    return this.#hold || (this.#cardBusy === 'accept' && this.#d.card() === null);
  }
  pairCard(): PairCard | null {
    const c = this.#d.card();
    if (!c) return null;
    return {
      cardId: c.cardId,
      contentHash: String(c.card.contentHash ?? ''),
      requestedBy: String(c.card.requestedBy ?? '?'),
      block: c.card.block,
      read: pairFactsOf(c.card),
      verified: c.verified?.includes('accept') ?? false,
      left: this.#left(),
      now: this.#d.now(),
      ready: this.#ready && this.#cardId === c.cardId && c.verified !== null,
      busy: this.#cardBusy,
      result: this.#cardResult,
    };
  }
  /** The two choices of a wait this page did not open: the newest open request in the log. */
  #choicesSeen(): AppsUi['choices'] {
    const p = this.#st?.pairing;
    if (!p) return null;
    const feed = this.#d.feed();
    for (let i = feed.length - 1; i >= 0; i--) {
      const r = feed[i]!;
      if (r.kind !== 'request.app.pair') continue;
      const v = r.payload as { op?: unknown; names?: unknown; show?: unknown } | undefined;
      if (v?.op !== 'open') continue;
      return { names: Array.isArray(v.names) && v.names.length > 0, show: v.show === true };
    }
    return null;
  }

  /* ── the kernel's news ── */

  /** A new status was read, or the link went. Called before the sheet repaints. */
  statusChanged(): void {
    const st = this.#d.linked() ? appsStatusOf(this.#d.status()) : null;
    const was = this.#was;
    const first = this.#st === null;
    // the lines that are said once, when they appear: a repaint of the same line says nothing (the line itself is not live)
    const wasBusy = this.#st?.busy ?? null;
    const wasNotice = this.#st?.notice ?? null;
    this.#st = st;
    if (st?.busy === 'attempts' && wasBusy !== 'attempts') this.#say(BUSY_COPY);
    if (st?.notice === 'revokes-damaged' && wasNotice !== 'revokes-damaged') this.#say(NOTICE_COPY);
    if (!st) {
      this.#was = null;
      this.#hadCard = false;
      this.#choices = null;
      return this.#timers();
    }
    const now = st.pairing;
    if (now) {
      if (!was) {
        this.#lastAt = st.last?.at ?? null;
        this.#spoken = false;
        this.#total = 0;
        this.#hadCard = false;
      }
      if (now.cardId) this.#hadCard = true;
      else if (was?.cardId) {
        this.#hadCard = false;
        this.#lastAt = st.last?.at ?? this.#lastAt; // the withdrawn card's own ending: the wait goes on
        this.#waitNote = STILL_WAITING;
        this.#say(`${STILL_WAITING.lead}${STILL_WAITING.text}`);
        this.#go('#ca-wait-lead', HEADING);
      }
      const minutes = sharedValue(this.#settings(), 'pairWindow');
      this.#total = Math.max(this.#total, typeof minutes === 'number' ? minutes * 60_000 : 0, Date.parse(now.until) - this.#d.now());
      this.#was = now;
    } else if (!this.#switching) {
      if (was) this.#ended(st);
      else if (first) this.#lastAt = st.last?.at ?? null;
      this.#was = null;
    }
    for (const a of st.apps) this.#known.add(scopeKey(appScope(a)));
    if (this.#open && !st.apps.some((a) => a.appId === this.#open)) this.#closeRow();
    this.cardChanged();
    this.#timers();
    // F6: a read that ended with the link (or with the row closed) starts again now that the status says it may
    this.wake();
  }

  #ended(st: AppsStatusView): void {
    const last = st.last && st.last.at !== this.#lastAt ? st.last : null;
    const s = this.#settings();
    const minutes = sharedValue(s, 'pairWindow');
    const tries = sharedValue(s, 'pairTries');
    const why = last?.why ?? (Date.parse(this.#was!.until) <= this.#d.now() ? 'expired' : 'failed');
    const app = last?.appId ? this.#app(last.appId) : null;
    const key = app ? scopeKey(appScope(app)) : null;
    const again = !!key && (this.#known.has(key) || st.settings.has(key));
    const e = endingOf(why, { hadCard: this.#hadCard, minutes: typeof minutes === 'number' ? `${fmtNum(minutes)} minute${minutes === 1 ? '' : 's'}` : 'time', tries: typeof tries === 'number' ? `${fmtNum(tries)} ${tries === 1 ? 'try' : 'tries'}` : 'too many tries', id: app?.identifier ?? null, again });
    this.#choices = null;
    this.#waitNote = null;
    this.#hadCard = false;
    this.#lastAt = st.last?.at ?? null;
    if (app) for (const [id, name] of this.#gone) if (name === app.identifier) this.#gone.delete(id);
    if (!this.#d.sheetOpen()) {
      if (why === 'connected' && app) this.#d.toast(`Connected ${app.identifier}`, { kind: 'info', persistent: false, key: { label: 'See what it sees', press: () => this.showApp(app.appId) } });
      if (why === 'tries') this.#d.toast(e.text, { kind: 'warn', persistent: true });
      return;
    }
    this.#ending = e;
    if (e.tone !== 'warn') this.#say(`${e.lead}${e.text}${e.id ?? ''}${e.after ?? ''}`); // the warning is an alert of its own
    if (why === 'connected' && app) {
      this.#openRow(app.appId);
      this.#go(`[data-ca-name="${q(app.appId)}"]`);
    } else this.#go(CONNECT, HEADING);
  }
  /** Settings at this section with one app's row open. */
  showApp(appId: string): void {
    this.#d.openSheet();
    this.#openRow(appId);
    this.#next = [`[data-ca-name="${q(appId)}"]`, HEADING];
    this.#d.repaint();
  }

  /** The pairing card came, went, or its signatures were checked. */
  cardChanged(): void {
    const c = this.#d.card();
    if (!c) {
      if (this.#cardBusy === 'accept') return; // the answer to the press settles it
      this.#cardId = null;
      this.#ready = false;
      this.#cardBusy = null;
      this.#cardResult = null;
      this.#headline = false;
      if (this.#armT) clearTimeout(this.#armT);
      this.#armT = null;
      return;
    }
    if (c.cardId === this.#cardId) return;
    this.#cardId = c.cardId;
    this.#cardBusy = null;
    this.#cardResult = null;
    this.#waitNote = null;
    this.#ending = null;
    this.#hadCard = true;
    this.#arm();
    if (this.#d.sheetOpen()) {
      this.#say('An app wants to connect. Compare the code.');
      if (this.#d.focusIn() === 'section') this.#next = [`.ca-pair[data-card-id="${q(c.cardId)}"]`];
      else this.#headline = true;
      this.#d.repaint();
    }
  }
  /** Both keys wait 500 ms, so a press meant for something else can't land on them. */
  #arm(): void {
    this.#ready = false;
    if (this.#armT) clearTimeout(this.#armT);
    this.#armT = setTimeout(() => {
      this.#armT = null;
      this.#ready = true;
      this.#keys();
    }, CARD_ARM_MS);
  }
  #keys(): void {
    const c = this.pairCard();
    if (c) this.#d.paintKeys(c);
  }
  /** The accepted card finished fading. */
  settled(): void {
    if (!this.#hold) return;
    this.#hold = false;
    this.#d.repaint();
  }

  /* ── presses ── */

  press(act: string, value: string | null, trusted: boolean): void {
    if (!trusted) return;
    const v = value ?? '';
    if (act === 'app:accept') return void this.#accept(v);
    if (act === 'app:not-now') return void this.#notNow(v);
    if (act === 'app:notice-seen') return void this.#seen();
    if (act === 'app:compare') {
      this.#headline = false;
      this.#next = ['.ca-pair', HEADING];
      return this.#d.repaint();
    }
    this.#ending = null;
    this.#waitNote = null;
    this.#notes.clear();
    this.#failed.clear();
    this.#say('');
    switch (act) {
      case 'app:connect':
        return void this.#connect(null);
      case 'app:again':
        return void this.#connect(v);
      case 'app:cancel':
        return void this.#cancel();
      case 'app:wait-names':
      case 'app:wait-show':
        return void this.#switch(act === 'app:wait-names' ? 'names' : 'show', v === 'on');
      case 'app:open':
        if (this.#open === v) this.#closeRow();
        else this.#openRow(v);
        return this.#d.repaint();
      case 'app:app-limits':
        this.#appLimits = !this.#appLimits;
        this.#ask = null;
        return this.#d.repaint();
      case 'app:limits':
        this.#limits = !this.#limits;
        this.#ask = null;
        return this.#d.repaint();
      case 'app:group':
        this.#group = this.#group === v ? null : (v as GroupId);
        this.#ask = null;
        return this.#d.repaint();
      case 'app:all':
        this.#all = true;
        this.#next = ['[data-ca-open] .ca-proj button'];
        return this.#d.repaint();
      case 'app:view-again':
        this.#view = this.#open ? { appId: this.#open, state: 'loading', model: null } : null;
        this.#next = [`[data-lm-act="app:open"][data-lm-value="${q(this.#open ?? '')}"]`];
        this.#d.repaint();
        return void this.#read();
      case 'app:revoke':
        return void this.#revoke(v);
      case 'app:hide':
      case 'app:show':
        return void this.#repo(v, 'repoShown', ownOrShared(this.#settings(), { kind: 'repo', repoKey: v }, 'repoShown', act === 'app:show' ? 'on' : 'off'), act === 'app:show' ? 'app:hide' : 'app:show');
      case 'app:names-off':
      case 'app:names-on':
        return void this.#repo(v, 'names', act === 'app:names-on' ? null : [], act === 'app:names-on' ? 'app:names-off' : 'app:names-on');
      case 'app:repo': {
        const [repoKey, key, to] = split(v);
        if (!isRepoKey(repoKey) || (key !== 'names' && key !== 'repoShown') || (to !== 'on' && to !== 'off')) return;
        return void this.#set({ kind: 'repo', repoKey }, repoKey, key, key === 'names' ? (to === 'on' ? null : []) : ownOrShared(this.#settings(), { kind: 'repo', repoKey }, key, to), []);
      }
      case 'app:name':
      case 'app:set':
        return this.#choose(v, act === 'app:name');
      case 'app:clear': {
        const [sid, key] = split(v);
        const scope = this.#scope(sid);
        this.#drafts.delete(v);
        this.#ask = null;
        if (scope) void this.#set(scope, sid, key, null);
        return;
      }
      case 'app:keep':
        if (!this.#keep.delete(v)) this.#keep.add(v);
        return this.#d.repaint();
      case 'app:ask-yes':
      case 'app:ask-no': {
        const a = this.#ask;
        if (!a) return;
        const at = `${a.sid}|${a.key}`;
        const scope = this.#scope(a.sid);
        this.#ask = null;
        if (act === 'app:ask-no' || !scope) {
          this.#drafts.delete(at);
          this.#next = [setSel(at)];
          return this.#d.repaint();
        }
        return void this.#set(scope, a.sid, a.key, a.value);
      }
    }
  }

  #scope(sid: string): AppScope | null {
    if (sid === 'all') return { kind: 'all' };
    if (isRepoKey(sid)) return { kind: 'repo', repoKey: sid };
    const a = this.#app(sid);
    return a ? appScope(a) : null;
  }
  #app(appId: string): AppEntry | null {
    return this.#st?.apps.find((a) => a.appId === appId) ?? null;
  }
  #value(s: Settings, scope: AppScope, sid: string, key: string): unknown {
    const app = scope.kind === 'app' ? this.#app(sid) : null;
    return app ? appValue(s, app, key) : scopeValue(s, scope, key);
  }

  /** A press on a choice: apply it, or open the question a warned one asks. */
  #choose(v: string, name: boolean): void {
    const [sid, key, to] = split(v);
    const scope = this.#scope(sid);
    const row = appSettingRow(key);
    if (!scope || !row || to === undefined) return;
    const at = `${sid}|${key}`;
    const s = this.#settings();
    const now = this.#value(s, scope, sid, key);
    this.#ask = null;
    let value: unknown = to;
    if (name) {
      if (!Array.isArray(now)) return;
      const cur = now as string[];
      value = (cur.includes(to) ? cur.filter((x) => x !== to) : [...cur, to]).sort();
    } else if (row.type === 'lifetime' && to === 'days') {
      // the field opens empty; nothing is saved until a number is
      if (typeof now !== 'number' && !this.#drafts.has(at)) this.#drafts.set(at, { text: '' });
      this.#next = [`[data-ca-set="${q(at)}"] input`];
      return this.#d.repaint();
    } else if (now === to) {
      this.#drafts.delete(at);
      return this.#d.repaint();
    }
    this.#drafts.delete(at);
    value = ownOrShared(s, scope, key, value, scope.kind === 'app' ? this.#app(sid)?.names : undefined); // never a copy of the shared value
    // the page's own limits; the kernel checks them all again
    if (aboveShared(s, scope, key, value) || (!this.#d.own() && widens(s, scope, key, value))) return this.#d.repaint();
    if (askFor(key, value, now)) {
      this.#ask = { sid, key, value };
      this.#next = ['[data-lm-act="app:ask-no"]'];
      return this.#d.repaint();
    }
    void this.#set(scope, sid, key, value, []);
  }

  /** One settings request. The values this page then shows are the kernel's: its row, or what it just accepted. */
  async #set(scope: AppScope, sid: string, key: string, value: unknown, next?: string[]): Promise<boolean> {
    const at = `${sid}|${key}`;
    if (this.#busy.has(at)) return false;
    this.#busy.add(at);
    this.#next = next ?? [setSel(at)];
    this.#d.repaint();
    // one change at a time: a number left by pressing another key is two changes, and the second's base is the first's rev
    const before = this.#sending;
    let sent!: () => void;
    this.#sending = new Promise<void>((done) => (sent = done));
    await before;
    const s = this.#settings();
    // narrowing for every app also resets the apps and projects that have more, unless they are kept
    const apart = scope.kind === 'all' && !widens(s, scope, key, value) ? widerThan(s, key, value ?? appSettingRow(key)!.default) : [];
    const keep = apart.length > 0 && this.#keep.has(key);
    const req = settingsRequest(s, scope, key, value, keep);
    let ok = false;
    try {
      await this.#d.call('log.append', req);
      ok = true;
      this.#drafts.delete(at);
      this.#keep.delete(key);
    } catch (err) {
      const note = this.#why(err);
      this.#notes.set(at, note);
      const d = this.#drafts.get(at);
      if (d && err instanceof RpcError && err.refusal.reason === 'stale-base') this.#drafts.set(at, { text: d.text, stale: true });
      this.#say(`${note.lead}${note.text}`);
    }
    await this.#refresh(); // the value in force is what status says now
    sent();
    this.#busy.delete(at);
    if (ok) {
      const after = this.#settings();
      const now = this.#value(after, scope, sid, key);
      const words = now === undefined ? 'changed' : valueWords(key, now);
      const w = SETTING_WORDS[key];
      this.#say(`Saved. ${(scope.kind === 'app' ? w?.appLabel : null) ?? w?.label ?? 'Setting'}: ${words}.`);
      // what really happened to those set apart, by what status says of them now
      const reset = apart.filter((x) => (ownValue(after, x, key) ?? null) === null);
      if (apart.length) {
        const note: Ending = { lead: `${capital(words)} for every app.`, text: reset.length ? ' This now applies to ' : ' Still as they were: ', names: this.#names(reset.length ? reset : apart), tone: 'plain' };
        this.#notes.set(at, note);
        this.#say(`${note.lead}${note.text}${joinWords(note.names!)}.`);
      }
    }
    if (ok && this.#open) void this.#read();
    this.#d.repaint();
    return ok;
  }
  /** Apps by identifier, projects by the name this page knows; the rest are counted. */
  #names(scopes: readonly AppScope[]): string[] {
    const out: string[] = [];
    let more = 0;
    for (const x of scopes) {
      const n = x.kind === 'app' ? x.identifier : x.kind === 'repo' ? (this.#labels.get(x.repoKey) ?? this.#d.repoName(x.repoKey)) : null;
      if (n) out.push(n);
      else more++;
    }
    if (more) out.push(`${out.length ? `${more} other` : more} project${more === 1 ? '' : 's'}`);
    return out;
  }
  #why(err: unknown): Ending {
    if (!(err instanceof RpcError)) return plain('Not saved.', whyText(err), true);
    const r = err.refusal;
    if (r.reason === 'stale-base') return plain('Not saved.', ' It changed in another window; this is the current value.', true); // status is read again after this
    if (r.reason === 'app-window') return plain('Not saved.', ' Only the Gnomon app’s own window can allow more.', true);
    if (r.reason === 'app-above-grant') return plain('Not saved.', ' You connected it without this. To allow it, connect it again.', true);
    if (r.reason === 'not-found') return plain('Not saved.', ' This app is no longer connected.', true);
    return plain('Not saved.', whyText(err), true);
  }
  async #repo(repoKey: string, key: string, value: unknown, then: string): Promise<void> {
    if (!isRepoKey(repoKey)) return;
    const here = `[data-lm-value="${repoKey}"]`;
    // the list moves the project: its key where it now stands takes the focus once the new list is in
    this.#afterView = null;
    const inside = this.#d.focusIn() === 'section';
    const p = this.#set({ kind: 'repo', repoKey }, repoKey, key, value, []);
    if (inside) this.#afterViewOnce = [`[data-lm-act="${then}"]${here}`, here];
    if (!(await p)) this.#afterViewOnce = null;
  }
  /** repoKey → its project's name, from every list the kernel has answered with */
  readonly #labels = new Map<string, string>();
  /** settled once the last change sent is answered and status is read again */
  #sending: Promise<void> = Promise.resolve();
  /** settings whose exceptions the next narrowing for every app keeps */
  readonly #keep = new Set<string>();
  /** becomes #afterView with the first list read after the save */
  #afterViewOnce: string[] | null = null;

  /* ── numbers ── */

  input(at: string, text: string): void {
    const was = this.#drafts.get(at);
    this.#drafts.set(at, { text, ...(was?.stale ? { stale: true } : {}) });
  }
  /** Enter, or the field was left. A number that changed elsewhere is sent again only by Enter. */
  commit(at: string, enter: boolean): void {
    const d = this.#drafts.get(at);
    const [sid, key] = split(at);
    const scope = this.#scope(sid);
    if (!d || !scope || this.#busy.has(at) || (d.stale && !enter)) return;
    const s = this.#settings();
    const now = this.#value(s, scope, sid, key);
    const n = typedValue(key, d.text);
    if (this.#ask && `${this.#ask.sid}|${this.#ask.key}` === at) {
      if (this.#ask.value === n && !enter) return; // its question is open: leaving the field answers nothing
      this.#ask = null;
    }
    if (d.text.trim() === '' || n === now) {
      this.#drafts.delete(at);
      this.#notes.delete(at);
      return this.#d.repaint();
    }
    const bad = (error: string): void => {
      this.#drafts.set(at, { text: d.text, error });
      this.#notes.delete(at);
      this.#d.repaint();
    };
    if (n === null) return bad(rangeWords(key, true));
    if (aboveShared(s, scope, key, n)) {
      const shared = sharedValue(s, key);
      const row = appSettingRow(key)!;
      return bad(`${row.type === 'int' && row.narrower === 'high' ? 'at least' : 'at most'} ${valueWords(key, shared)}, as for every app`);
    }
    if (!this.#d.own() && widens(s, scope, key, n)) return bad('Only the Gnomon app’s own window can allow more');
    this.#drafts.set(at, { text: d.text });
    this.#notes.delete(at);
    if (askFor(key, n, now)) {
      this.#ask = { sid, key, value: n };
      this.#next = enter ? ['[data-lm-act="app:ask-no"]'] : null;
      return this.#d.repaint();
    }
    void this.#set(scope, sid, key, ownOrShared(s, scope, key, n), []);
  }

  /** Esc in the sheet: the typed number, the question, the open row or fold; false = nothing of ours is open. */
  escape(field: string | null): boolean {
    if (this.#ask) {
      const at = `${this.#ask.sid}|${this.#ask.key}`;
      this.#ask = null;
      this.#drafts.delete(at);
      this.#next = [setSel(at)];
      this.#d.repaint();
      return true;
    }
    if (field && this.#drafts.has(field)) {
      this.#drafts.delete(field);
      this.#notes.delete(field);
      this.#next = [setSel(field)];
      this.#d.repaint();
      return true;
    }
    if (this.#d.focusIn() !== 'section' || this.#st?.pairing) return false;
    if (this.#open) {
      this.#next = [`[data-lm-act="app:open"][data-lm-value="${q(this.#open)}"]`, HEADING];
      this.#closeRow();
    } else if (this.#limits && this.#group) {
      this.#next = [`[data-lm-act="app:group"][data-lm-value="${this.#group}"]`];
      this.#group = null;
    } else if (this.#limits) {
      this.#limits = false;
      this.#next = ['[data-lm-act="app:limits"]'];
    } else return false;
    this.#d.repaint();
    return true;
  }

  /* ── connect ── */

  /** The names a new connection may have: every one the shared setting allows. */
  #allNames(): string[] {
    const v = sharedValue(this.#settings(), 'names');
    return Array.isArray(v) ? [...(v as string[])].sort() : [];
  }
  /** Open the wait; `again` = `<appId>|names|show|same`: what that app already has, plus what is asked for. */
  async #connect(again: string | null): Promise<void> {
    if (!this.#d.own() || this.#pairing || this.#st?.pairing) return this.#d.repaint();
    let names = this.#allNames();
    let show = sharedValue(this.#settings(), 'appShow') !== 'off';
    if (again) {
      const [appId, what] = split(again);
      const a = this.#app(appId);
      if (!a) return;
      if (what !== 'names') names = [...a.names].sort();
      if (what !== 'show') show = a.show;
      this.#closeRow();
    }
    this.#choices = { names: names.length > 0, show };
    this.#pairing = 'open';
    this.#next = ['#ca-wait-lead'];
    this.#d.repaint();
    await this.#openWait(names, show);
  }
  async #openWait(names: string[], show: boolean): Promise<void> {
    this.#waitNames = names;
    let failed: Ending | null = null;
    try {
      await this.#d.call('log.append', { kind: 'request.app.pair', payload: { op: 'open', names, show } });
    } catch (err) {
      failed = this.#pairWhy(err);
      this.#choices = null;
    }
    this.#switching = false;
    await this.#refresh();
    this.#pairing = null;
    if (failed) {
      this.#ending = failed;
      this.#say(`${failed.lead}${failed.text}`);
      this.#go(this.#st?.pairing ? '#ca-wait-lead' : CONNECT, HEADING);
    }
    this.#timers();
    this.#d.repaint();
  }
  #pairWhy(err: unknown): Ending {
    const reason = err instanceof RpcError ? err.refusal.reason : null;
    if (reason === 'app-pairing-busy') return plain('Not started.', ' Another connection is already waiting.', true);
    if (reason === 'app-limit') return plain('Not started.', ' No more apps can connect. Disconnect one, or raise the limit under Limits and timing.', true);
    if (reason === 'app-window') return plain('Not started.', ' Only the Gnomon app’s own window can connect an app.', true);
    if (reason === 'app-unavailable') return plain('Not started.', ` ${APPS_COPY.cannot}`, true);
    return plain('Not started.', whyText(err), true);
  }
  /** A choice of the wait: the window closes and opens again with it, so its time starts again. */
  async #switch(which: 'names' | 'show', on: boolean): Promise<void> {
    const c = this.#choices ?? this.#choicesSeen();
    if (!c || this.#pairing || !this.#st?.pairing || this.#d.card() || c[which] === on || !this.#d.own()) return this.#d.repaint();
    const next = { ...c, [which]: on };
    this.#choices = next;
    this.#switching = true;
    this.#pairing = 'open';
    this.#d.repaint();
    try {
      await this.#d.call('log.append', { kind: 'request.app.pair', payload: { op: 'close' } });
    } catch (err) {
      this.#switching = false;
      this.#pairing = null;
      this.#choices = c;
      this.#waitNote = plain('Not changed.', whyText(err), true);
      return this.#d.repaint();
    }
    this.#was = null; // this end is the page's own: it is not said
    // F8: a change of “Let it ask” keeps the names this wait was opened with (a limited “Connect again” stays limited)
    const names = which === 'names' ? (on ? this.#allNames() : []) : (this.#waitNames ?? (next.names ? this.#allNames() : []));
    await this.#openWait(names, next.show);
  }
  async #cancel(): Promise<void> {
    if (this.#pairing) return;
    this.#pairing = 'close';
    this.#d.repaint();
    try {
      await this.#d.call('log.append', { kind: 'request.app.pair', payload: { op: 'close' } });
    } catch (err) {
      this.#waitNote = plain('Not cancelled.', whyText(err), true);
    }
    this.#pairing = null;
    await this.#refresh();
    this.#d.repaint();
  }

  /* ── the card's two keys ── */

  async #notNow(cardId: string): Promise<void> {
    const c = this.pairCard();
    if (!c || c.cardId !== cardId || !c.ready || c.busy) return;
    this.#cardBusy = 'close';
    this.#cardResult = null;
    this.#keys();
    try {
      await this.#d.call('log.append', { kind: 'request.app.pair', payload: { op: 'close' } });
    } catch (err) {
      this.#cardResult = plain('Not sent.', whyText(err), true);
    }
    this.#cardBusy = null;
    this.#keys();
    await this.#refresh();
    this.#d.repaint();
  }
  /** Enter on the accept key accepts nothing; the card says what does. */
  enter(cardId: string): void {
    const c = this.pairCard();
    if (!c || c.cardId !== cardId || !c.ready || c.busy) return;
    this.#cardResult = plain('Not accepted.', ' Enter doesn’t accept this card. Press Space or click the key.');
    this.#keys();
  }
  async #accept(cardId: string): Promise<void> {
    const c = this.pairCard();
    if (!c || c.cardId !== cardId || !c.ready || c.busy || !c.read.ok || !c.verified) return;
    this.#cardBusy = 'accept';
    this.#cardResult = null;
    this.#keys();
    try {
      await this.#d.call('approve', approveParamsOf(cardId, 'accept', null, null) as unknown as Record<string, unknown>);
      this.#fromCard = this.#d.focusIn() === 'section';
      this.#hold = this.#d.stamp(cardId);
      if (this.#cardId === cardId) this.#cardBusy = null;
    } catch (err) {
      if (this.#cardId === cardId) {
        this.#cardBusy = null;
        this.#cardResult = acceptWhy(err);
        this.#keys();
      }
    }
    this.cardChanged();
    await this.#refresh();
    this.#fromCard = false;
    this.#d.repaint();
  }

  /* ── disconnect ── */

  async #revoke(appId: string): Promise<void> {
    const a = this.#app(appId);
    if (!a || this.#revoking.has(appId)) return;
    this.#revoking.add(appId);
    this.#d.repaint();
    const list = this.#st!.apps;
    const at = list.findIndex((x) => x.appId === appId);
    const order = [...list.slice(at + 1), ...list.slice(0, at)].map((x) => `[data-lm-act="app:open"][data-lm-value="${q(x.appId)}"]`);
    let done = false;
    try {
      await this.#d.call('log.append', { kind: 'request.app.revoke', payload: { appId } });
      done = true;
      this.#gone.set(appId, a.identifier);
      if (this.#open === appId) this.#closeRow();
      this.#say(`Disconnected ${a.identifier}.`);
    } catch (err) {
      const note = plain('Not disconnected.', whyText(err), true);
      this.#failed.set(appId, note);
      this.#say(`${note.lead}${note.text}`);
    }
    const inside = this.#d.focusIn() === 'section';
    await this.#refresh();
    this.#revoking.delete(appId);
    if (done && inside) this.#next = [...order, CONNECT, HEADING];
    this.#d.repaint();
  }

  /* ── the live list ── */

  #openRow(appId: string): void {
    this.#closeRow();
    this.#open = appId;
    this.#view = { appId, state: 'loading', model: null };
    void this.#read();
  }
  #closeRow(): void {
    this.#open = null;
    this.#ask = null;
    this.#appLimits = false;
    this.#all = false;
    this.#view = null;
    this.#viewGen++;
    this.#viewBusy = false;
    this.#viewOwed = false;
    if (this.#viewT) clearTimeout(this.#viewT);
    this.#viewT = null;
  }
  #wantsView(): AppEntry | null {
    const a = this.#open ? this.#app(this.#open) : null;
    if (!a || a.revokePending || this.#st?.why !== null || !this.#d.linked() || !this.#d.sheetOpen() || !this.#d.pageVisible()) return null;
    return appValue(this.#settings(), a, 'connect') === 'off' ? null : a;
  }
  async #read(): Promise<void> {
    if (this.#viewT) clearTimeout(this.#viewT);
    this.#viewT = null;
    const a = this.#wantsView();
    if (!a) return;
    if (this.#viewBusy) return void (this.#viewOwed = true);
    this.#viewBusy = true;
    this.#viewOwed = false;
    if (this.#afterViewOnce && !this.#busy.size) {
      this.#afterView = this.#afterViewOnce;
      this.#afterViewOnce = null;
    }
    const gen = this.#viewGen;
    let next: AppsUi['view'];
    try {
      const model = appViewOf(await this.#d.call('log.append', { kind: 'request.app.view', payload: { appId: a.appId } }), this.#d.now());
      next = model ? { appId: a.appId, state: 'ok', model } : { appId: a.appId, state: 'fail', model: null };
    } catch {
      next = { appId: a.appId, state: 'fail', model: null };
    }
    if (gen !== this.#viewGen) return; // the row closed or another opened meanwhile
    this.#viewBusy = false;
    if (this.#viewOwed) return void this.#read();
    const changed = JSON.stringify(next) !== JSON.stringify(this.#view);
    this.#view = next;
    if (next?.model) for (const p of [...next.model.projects, ...next.model.hidden]) this.#labels.set(p.repoKey, p.label);
    const after = this.#afterView;
    this.#afterView = null;
    if (after) this.#next = after;
    if (changed || after) this.#d.repaint();
    if (this.#wantsView()) this.#viewT = setTimeout(() => void this.#read(), VIEW_EVERY_MS);
  }
  /** The page came back into view. */
  wake(): void {
    if (this.#open && !this.#viewT && !this.#viewBusy) void this.#read();
  }
  /** A live kernel row about connected apps: read status again. */
  row(r: { kind: string }): void {
    if (r.kind.startsWith('app.')) void this.#refresh();
  }

  /* ── the sheet ── */

  sheetOpened(): void {
    // a kernel that serves no connected apps has nothing newer to tell this section
    const st = this.#d.status();
    if (!st || appsStatusOf(st)) void this.#refresh();
    this.#timers();
  }
  sheetClosed(): void {
    this.#ending = null;
    this.#waitNote = null;
    this.#next = null;
    this.#headline = false;
    this.#live = '';
    this.#drafts.clear();
    this.#notes.clear();
    this.#failed.clear();
    this.#gone.clear();
    this.#keep.clear();
    this.#closeRow();
    this.#limits = false;
    this.#group = null;
    this.#hold = false;
    // the card in the stack comes out from under the sheet: a press on its way there must not land on it
    if (this.#d.card()) {
      this.#arm();
      this.#keys();
    }
    this.#timers();
  }
  /** After a paint: move focus where the last press or ending asked, then draw the clocks. */
  afterPaint(): void {
    const next = this.#next;
    this.#next = null;
    if (next) for (const s of next) if (this.#d.focus(s)) break;
    this.#clock();
  }
  /** Ask for focus after the next paint, only when it is in this section now (or left with the accepted card). */
  #go(...sel: string[]): void {
    if (this.#fromCard || this.#d.focusIn() === 'section') this.#next = sel;
  }
  /** "I checked": one log.append, no password. The line goes when status stops carrying the notice; focus goes to the heading. */
  async #seen(): Promise<void> {
    this.#noticeFail = null;
    try {
      await this.#d.call('log.append', { kind: 'request.app.notice', payload: { seen: 'revokes-damaged' } });
      this.#say(NOTICE_SEEN_COPY);
    } catch (err) {
      const note = this.#why(err);
      this.#noticeFail = note;
      this.#say(`${note.lead}${note.text}`); // a refusal is said too: the same words the line shows
    }
    await this.#refresh();
    // a refusal keeps the person on the key they pressed; a kept line is where focus can go, else the heading
    this.#next = this.#noticeFail ? ['[data-lm-act="app:notice-seen"]', HEADING] : [HEADING];
    this.#d.repaint();
  }
  #say(text: string): void {
    if (this.#live === text) return;
    this.#live = text;
    this.#d.say(text);
  }

  /* ── clocks and polls ── */

  #left(): number | null {
    const p = this.#st?.pairing;
    return p ? Math.max(0, Date.parse(p.until) - this.#d.now()) : null;
  }
  #clock(): number | null {
    const left = this.#left();
    if (left !== null) this.#d.clocks(left, this.#total);
    return left;
  }
  #tick(): void {
    const left = this.#clock();
    if (left === null) return;
    if (left <= SPOKEN_AT_MS && left > 0 && !this.#spoken) {
      this.#spoken = true;
      if (this.#d.sheetOpen()) this.#say('30 seconds left');
    }
    if (left === 0) void this.#refresh();
  }
  #timers(): void {
    const on = this.#d.linked() && !!this.#st && this.#st.why === null;
    const pairing = on && !!this.#st!.pairing;
    if (pairing && !this.#tickT) this.#tickT = setInterval(() => this.#tick(), 1000);
    if (!pairing && this.#tickT) {
      clearInterval(this.#tickT);
      this.#tickT = null;
    }
    // A3: while Gnomon cannot accept connections (not-listening) an open Settings keeps asking, with or without apps, so the
    // reason and Connect come back on their own; otherwise the idle poll runs only with apps listed
    const notListening = this.#d.linked() && this.#st?.why === 'not-listening' && this.#d.sheetOpen();
    const every = pairing ? PAIR_POLL_MS : (on && this.#d.sheetOpen() && this.#st!.apps.length) || notListening ? IDLE_POLL_MS : null;
    if (this.#pollT) clearTimeout(this.#pollT);
    this.#pollT = every === null ? null : setTimeout(() => void this.#refresh(), every);
  }
  /** One status read at a time; asked for again meanwhile, it reads once more (what came first may be older). */
  #refresh(): Promise<void> {
    if (this.#reading) {
      this.#readAgain = true;
      return this.#reading;
    }
    this.#reading = (async () => {
      do {
        this.#readAgain = false;
        await this.#d.refreshStatus().catch(() => undefined);
      } while (this.#readAgain);
      this.#reading = null;
    })();
    return this.#reading;
  }
}

/** Why the accept did not go through, in the card's words. */
export function acceptWhy(err: unknown): Ending {
  if (err instanceof RpcError && err.refusal.reason === 'presence' && err.refusal.code === 'FORBIDDEN') {
    const why = err.refusal.data?.why;
    if (why === 'prompt-cooldown') return plain('Not connected yet.', ' The password wasn’t entered. Wait a few seconds, then try again.');
    if (why === 'prompt-outstanding') return plain('Not connected yet.', ' Your Mac is already asking for a password. Answer that first.');
    return plain('Not connected yet.', ' The password wasn’t entered.');
  }
  return plain('Not connected yet.', whyText(err), true);
}
