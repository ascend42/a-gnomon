/**
 * @symbol #app-view-source
 *
 * #app-view-source (app key design 2.7, step 3; wiring for view.ts): the one place that reads what an app's view is built
 * from. The rows are the supervisor's and the local lane's viewRows, read now, each with the person's typed name and the
 * sidebar flag. The settings are the app's answers from the settings book (app-wide values and the per-repo answer, read
 * for this grant's identity and ceiling). The owner is the grant's `by`: a session of any other principal is foreign.
 *
 * Both readers go through inputs(): the connection's source (what each app is sent, AppViewSource) and the human's
 * request.app.view answer (appViewAnswer). So the two are built from the same rows, settings and aliases and cannot differ.
 *
 * Reading rows costs nothing while no app is connected: this file is called only by a connection (its tick, its refresh
 * and a view answer) or by the human's request. Nothing here logs, writes a row or touches the permission path.
 */
import type { LiveViewRow } from '../supervisor/local-session.js';
import type { AppGrant } from './grants.js';
import type { AppSettingsBook } from './settings.js';
import { AppAliases } from './alias.js';
import { appViewAnswer, type AppViewAnswer, type AppViewName, type AppViewRow, type AppViewSettings } from './view.js';
import type { AppViewSource } from './connection.js';

/** The log kinds that can change what a view sees (rows, typed names, the sidebar flag). The view also re-reads on its own tick. */
export const APP_VIEW_ROW_KINDS: ReadonlySet<string> = new Set([
  'session.open',
  'session.exited',
  'session.drained',
  'session.sandbox',
  'session.refused',
  'session.hidden',
  'session.renamed',
  'turn.sent',
  'permit.grant',
  'permit.reattributed',
  'approval.request',
  'approval.decide',
  'approval.expire',
]);

export interface AppViewSourceOptions {
  readonly now: () => number;
  /** the live rows now: the supervisor's viewRows and the local lane's, read by the caller (never cached here) */
  readonly liveRows: (now: number) => readonly LiveViewRow[];
  /** the person's typed names and sidebar flags (SessionNames) */
  readonly names: { nameOf(hsid: string): string | null; isHidden(hsid: string): boolean };
  /** the settings book, read when a view is built (a getter: the book is created after the view source) */
  readonly settings: () => AppSettingsBook;
  /** the alias key (alias.ts) */
  readonly aliasKey: Buffer;
}

/** Everything one app's view is built from, for one instant. */
export interface AppViewInputs {
  readonly now: number;
  readonly rows: AppViewRow[];
  readonly settings: AppViewSettings;
  readonly aliases: AppAliases;
}

export class AppViewSources {
  readonly #o: AppViewSourceOptions;

  constructor(o: AppViewSourceOptions) {
    this.#o = o;
  }

  /** The rows, settings and aliases for one grant now. The only reader of the view's inputs. */
  inputs(grant: AppGrant): AppViewInputs {
    const now = this.#o.now();
    const book = this.#o.settings();
    const identity = { teamId: grant.binding.teamId, identifier: grant.binding.identifier };
    const ceiling = { scopes: [...grant.scopes], names: [...grant.names] };
    const app = book.forApp(identity, ceiling);
    const rows: AppViewRow[] = this.#o.liveRows(now).map((r) => ({ ...r, typedName: this.#o.names.nameOf(r.hsid), removed: this.#o.names.isHidden(r.hsid) }));
    const settings: AppViewSettings = {
      principal: grant.by ?? '',
      includeRemoved: app.includeRemoved,
      maxSessions: app.maxSessions,
      batchMs: app.batchMs,
      forRepo: (repoKey: string) => {
        const r = book.forRepo(identity, ceiling, repoKey);
        return { shown: r.shown, names: r.names as AppViewName[], includeLoops: r.includeLoops, endedKeepMs: r.endedKeepMs };
      },
    };
    return { now, rows, settings, aliases: new AppAliases(this.#o.aliasKey, identity.teamId, identity.identifier) };
  }

  /** The view a connection is sent (AppConnection's view source). */
  get source(): AppViewSource {
    return (grant) => {
      const i = this.inputs(grant);
      return { rows: i.rows, settings: i.settings };
    };
  }

  /** request.app.view's answer for one grant: the same projection as the snapshot the app is sent. */
  answer(grant: AppGrant): AppViewAnswer {
    const i = this.inputs(grant);
    return appViewAnswer(i.rows, i.settings, i.now, i.aliases);
  }
}
