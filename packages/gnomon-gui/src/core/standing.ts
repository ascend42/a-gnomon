/**
 * @symbol #gui
 *
 * #gui standing-grant feed (TD-2026-10-20-086 F6; spec §3.4 "Standing grant", §11.5). PURE.
 *
 *   - The feed's state comes ONLY from the kernel: `status.standing` (the live grants) and the kernel-signed rows
 *     `grant.standing` (minted), `grant.standing.used` (each use: the notify row, shown as a toast and in the list)
 *     and `grant.standing.revoked`. Never from a mod or the page's own guess.
 *   - `shouldOffer` decides when to show "Let Gnomon handle today's approvals?": a pending card a grant could cover, no
 *     live grant, and not offered yet today (the day is the kernel-held preference `standingOfferedDay`, core/prefs.ts).
 *   - The requests are `log.append{kind:'request.grant.standing', payload:{tuples, repos}}` (the kernel raises one
 *     `grant` card the same gesture approves; one presence) and `{kind:'request.grant.standing.revoke',
 *     payload:{grantId}}` (a tighten, no presence).
 */
import { STANDING_REPO_TUPLES, STANDING_TUPLES, type StandingTuple } from '@a-company/gnomon-contracts';

export { STANDING_TUPLES, type StandingTuple };

export const STANDING_TUPLE_TEXT: Readonly<Record<StandingTuple, string>> = Object.freeze({
  'mode.loosen:auto-edits': 'switched a folder to auto-edits',
  'permission:always': 'made an "always" rule',
  'voice.widen': 'opened the mic past Talk (Dictate, Send word, Pieces)',
  'voice-arm:allow': 'armed voice approvals',
  'daemon-stop:restart': 'restarted Gnomon (same build)',
  'mode.loosen:auto-work': 'switched a folder to auto-work',
});
/**
 * Aegis 8.2.4 M5: the default "today's grant" bundle leaves out mode.loosen:auto-work. Pre-approving auto-work entry is
 * a deliberate act (F2), so it is added only when the human opts in (`grantRequest(repo, { autoWork: true })`).
 */
export const AUTO_WORK_TUPLE: StandingTuple = 'mode.loosen:auto-work';
const OFFERED_TUPLES: readonly StandingTuple[] = Object.freeze(STANDING_TUPLES.filter((t) => t !== AUTO_WORK_TUPLE));

/** Card kinds a standing grant can cover (the kernel decides exactly; this only chooses when to offer). */
export const OFFER_KINDS: ReadonlySet<string> = new Set(['strictness', 'permission', 'voice-arm', 'daemon-stop']);

export interface StandingGrantView {
  grantId: string;
  tuples: string[];
  repos: string[];
  expiresAt: string;
  uses: number;
}

export interface StandingView {
  built: boolean;
  active: StandingGrantView[];
  pendingCardId: string | null;
}

/** status.standing, fail-safe: anything unreadable reads as "no grant" (never as a live one). */
export function standingStatusOf(status: unknown): StandingView {
  const none: StandingView = { built: false, active: [], pendingCardId: null };
  if (!status || typeof status !== 'object') return none;
  const s = (status as { standing?: unknown }).standing;
  if (!s || typeof s !== 'object') return none;
  const o = s as Record<string, unknown>;
  const active = Array.isArray(o.active)
    ? o.active.flatMap((g): StandingGrantView[] => {
        if (!g || typeof g !== 'object') return [];
        const x = g as Record<string, unknown>;
        if (typeof x.grantId !== 'string' || typeof x.expiresAt !== 'string') return [];
        return [{ grantId: x.grantId, tuples: Array.isArray(x.tuples) ? x.tuples.filter((t): t is string => typeof t === 'string') : [], repos: Array.isArray(x.repos) ? x.repos.filter((t): t is string => typeof t === 'string') : [], expiresAt: x.expiresAt, uses: typeof x.uses === 'number' ? x.uses : 0 }];
      })
    : [];
  return { built: o.built === true, active, pendingCardId: typeof o.pendingCardId === 'string' ? o.pendingCardId : null };
}

export interface FeedItem {
  seq: number;
  kind: 'minted' | 'used' | 'revoked' | 'joined';
  grantId: string;
  text: string;
  /** a use is a toast too */
  toast: boolean;
}

const short = (s: string): string => (s.length > 16 ? `…${s.slice(-8)}` : s);

/** The kernel principal shape (as store.ts checks kernel-speakable rows): only kernel rows feed the standing feed. */
export const KERNEL_PRINCIPAL = /^p:[0-9a-z]{8}\/kernel$/;

/** Aegis L1 (#gui-settings): the kernel principal of the home this page connected to (`p:<ns>/kernel` of its own principal's ns), or null. */
export function kernelPrincipalOf(principal: string | null | undefined): string | null {
  const m = typeof principal === 'string' ? /^p:([0-9a-z]{8})\//.exec(principal) : null;
  return m ? `p:${m[1]}/kernel` : null;
}

/**
 * A row principal is the kernel's: the pattern, AND (Aegis L1) exactly the kernel of the connected home when the page
 * knows it (`kernel` a string); `null` (not connected) accepts none; omitted checks the pattern only (pure tests).
 */
export function isKernelPrincipal(principal: unknown, kernel?: string | null): boolean {
  if (typeof principal !== 'string' || !KERNEL_PRINCIPAL.test(principal)) return false;
  return kernel === undefined ? true : kernel !== null && principal === kernel;
}

/* ── folders, never repo keys (luna 825, content.todays_grant.names; S14) ─────────────────────────────── */

/** toast.standing_825 folder: the last path segment is cut at this many characters, ending in … */
export const FOLDER_CUT = 22;
/** What a repo the page can't map to a folder is called. */
export const A_FOLDER = 'a folder';
/** The once-a-day offer toast's first words (G14 in Settings quotes them exactly). */
export const OFFER_LEAD = "Let Gnomon handle today's approvals?";

/** The last segment of a folder path (either separator; trailing ones ignored), or the path itself when it has none. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((x) => x !== '');
  return parts.length ? parts[parts.length - 1]! : path;
}

/** A folder name cut at FOLDER_CUT characters with … (the whole name goes in title= or the accessible name). */
export function cutFolder(name: string, n = FOLDER_CUT): string {
  const cs = [...name];
  return cs.length > n ? `${cs.slice(0, n - 1).join('')}…` : name;
}

/** repo → folder path, from status.runModes.sessions[] (repo, cwd); the first session that names both wins. */
export function folderMapOf(status: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const rm = status && typeof status === 'object' ? (status as { runModes?: unknown }).runModes : null;
  const list = rm && typeof rm === 'object' ? (rm as { sessions?: unknown }).sessions : null;
  if (!Array.isArray(list)) return out;
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    if (typeof o.repo === 'string' && typeof o.cwd === 'string' && o.cwd !== '' && !out.has(o.repo)) out.set(o.repo, o.cwd);
  }
  return out;
}

/** A repo named by its folder (cut), else `a folder`. Never the repo key. */
export function folderOfRepo(repo: unknown, folders: ReadonlyMap<string, string>): string {
  const p = typeof repo === 'string' ? folders.get(repo) : undefined;
  return p ? cutFolder(folderName(p)) : A_FOLDER;
}

const REPO_TUPLES: ReadonlySet<string> = new Set(STANDING_REPO_TUPLES);
/** A repo tuple's words with the folder named (`switched a folder to auto-work` → `switched app to auto-work`). */
function tupleTextIn(tuple: string, folder: string): string | null {
  const t = (STANDING_TUPLE_TEXT as Record<string, string>)[tuple];
  if (!t) return null;
  return REPO_TUPLES.has(tuple) ? t.replace(A_FOLDER, folder) : t;
}

/** A repo tuple's covers item: the folder in its words, or ` in <folder>` after them (`made an "always" rule in app`). */
function coverTextIn(tuple: string, folder: string): string {
  const t = (STANDING_TUPLE_TEXT as Record<string, string>)[tuple] ?? tuple;
  if (t.includes(A_FOLDER)) return t.replace(A_FOLDER, folder);
  return folder === A_FOLDER ? t : `${t} in ${folder}`;
}

/**
 * Mika 825: Revoke ends every live grant, one request each; the result says what happened. All ended ⇒ null (no
 * notice); none ⇒ `the grant was not revoked` (or the kernel's reason); some ⇒ how many ended and how many are still on.
 */
export function revokeOutcome(total: number, failed: number, why?: string | null): string | null {
  if (failed <= 0) return null;
  if (failed >= total) return why || 'the grant was not revoked';
  return `revoked ${total - failed} of ${total} grants; ${failed} still on${why ? `: ${why}` : ''}`;
}

/** G13: what ended today's grant, in words (grant.standing.revoked{reason}, STANDING_REVOKE_REASONS). */
export const GRANT_END_WORDS: Readonly<Record<string, string>> = Object.freeze({
  human: 'you revoked it',
  'screen-lock': 'the screen locked',
  'display-sleep': 'the display slept',
  'system-sleep': 'the Mac slept',
  'user-switch': 'you switched users',
  'helper-exit': 'Gnomon’s helper stopped',
});
/** G13: a grant that held auto-work ended; auto-work itself stays on (the grant only spared the password). */
export const GRANT_END_AUTO_WORK = ' · auto-work stays on where it is; switching to it again asks for your password';

/** What feedItemOf may know besides the row: repo → folder, and whether a grant held auto-work (for its end line). */
export interface FeedContext {
  folders?: ReadonlyMap<string, string>;
  heldAutoWork?: (grantId: string) => boolean;
}

/** A feed line for a standing or unlock row WRITTEN BY THE KERNEL, or null (Aegis #12: any other principal is ignored). */
export function feedItemOf(row: { seq?: unknown; kind?: unknown; payload?: unknown; principal?: unknown }, kernel?: string | null, ctx: FeedContext = {}): FeedItem | null {
  if (typeof row.seq !== 'number' || typeof row.kind !== 'string' || !row.payload || typeof row.payload !== 'object') return null;
  if (!isKernelPrincipal(row.principal, kernel)) return null;
  const p = row.payload as Record<string, unknown>;
  const folders = ctx.folders ?? new Map<string, string>();
  // Aegis M1: a new window of this device joined the cached unlock
  if (row.kind === 'approval.unlock.joined') return { seq: row.seq, kind: 'joined', grantId: '', text: `Another Gnomon window joined your unlock${typeof p.connId === 'string' ? ` (${short(p.connId)})` : ''}`, toast: true };
  if (typeof p.grantId !== 'string') return null;
  if (row.kind === 'grant.standing.used') {
    // G10u: a repo tuple names the folder (status.runModes.sessions[] repo → cwd, else `a folder`), never the repo key
    const what = tupleTextIn(String(p.tuple), folderOfRepo(p.repo, folders)) ?? `decided ${String(p.decision ?? '?')}`;
    return { seq: row.seq, kind: 'used', grantId: p.grantId, text: `Gnomon ${what} · no password: today's grant`, toast: true };
  }
  if (row.kind === 'grant.standing') {
    const tuples = Array.isArray(p.tuples) ? p.tuples : [];
    const repos = Array.isArray(p.repos) ? p.repos : [];
    // G10: minted with auto-work names the folder it covers
    const aw = tuples.includes(AUTO_WORK_TUPLE) ? `, auto-work in ${repos.length ? repos.map((r) => folderOfRepo(r, folders)).join(', ') : A_FOLDER} included` : '';
    return { seq: row.seq, kind: 'minted', grantId: p.grantId, text: `Today's grant is on (${tuples.length} kinds${aw}) until the screen locks`, toast: aw !== '' }; // Mika 825: auto-work's grant landed: say so
  }
  if (row.kind === 'grant.standing.revoked') {
    const why = GRANT_END_WORDS[String(p.reason)] ?? 'it was revoked';
    return { seq: row.seq, kind: 'revoked', grantId: p.grantId, text: `Today's grant ended: ${why}${ctx.heldAutoWork?.(p.grantId) ? GRANT_END_AUTO_WORK : ''}`, toast: false };
  }
  return null;
}

/** Rows whose arrival changes status.standing (the page re-reads status on them). */
export const STANDING_ROW_KINDS: ReadonlySet<string> = new Set(['grant.standing', 'grant.standing.used', 'grant.standing.revoked', 'approval.unlock.joined']);

/** The local calendar day of `now` (the "today" of the offer). */
export function dayKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Offer "Let Gnomon handle today's approvals?" at the first presence-needing card of the day with no live grant. */
export function shouldOffer(pendingKinds: Iterable<string>, view: StandingView, offeredDay: string | null, today: string): boolean {
  if (!view.built || view.active.length > 0 || view.pendingCardId || offeredDay === today) return false;
  for (const k of pendingKinds) if (OFFER_KINDS.has(k)) return true;
  return false;
}

/* ── today's grant: one view over every live grant (content.todays_grant.one_view) ──────────────────── */

export interface TodaysGrant {
  /** every live grant (Revoke ends all of them: one request each) */
  grantIds: string[];
  /** the union of what they cover, in STANDING_TUPLES order (unknown tuples after, as given) */
  tuples: string[];
  /** per tuple, the union of the repos it covers in (a repo tuple covers only the repos its grant names) */
  reposByTuple: Map<string, string[]>;
  /** the union of every grant's repos */
  repos: string[];
  /** summed */
  uses: number;
  /** the earliest end: something ends then */
  expiresAt: string;
}

/** Today's grant as ONE: the union of what the live grants cover, uses summed, the earliest end; null when none is live. */
export function todaysGrantOf(view: StandingView): TodaysGrant | null {
  if (!view.active.length) return null;
  const reposByTuple = new Map<string, string[]>();
  const repos: string[] = [];
  let uses = 0;
  let expiresAt = view.active[0]!.expiresAt;
  for (const g of view.active) {
    uses += g.uses;
    if (Date.parse(g.expiresAt) < Date.parse(expiresAt)) expiresAt = g.expiresAt;
    for (const r of g.repos) if (!repos.includes(r)) repos.push(r);
    for (const t of g.tuples) {
      const at = reposByTuple.get(t) ?? [];
      for (const r of g.repos) if (!at.includes(r)) at.push(r);
      reposByTuple.set(t, at);
    }
  }
  const order = (t: string): number => {
    const i = (STANDING_TUPLES as readonly string[]).indexOf(t);
    return i < 0 ? STANDING_TUPLES.length : i;
  };
  const tuples = [...reposByTuple.keys()].sort((a, b) => order(a) - order(b));
  return { grantIds: view.active.map((g) => g.grantId), tuples, reposByTuple, repos, uses, expiresAt };
}

/**
 * The tuples the live grants cover for this repo: a repo tuple (STANDING_REPO_TUPLES) only where its grant names the
 * repo (a session with no repo is never covered); any other tuple wherever it is live.
 */
export function grantCoversFor(view: StandingView, repo: string | null): Set<string> {
  const out = new Set<string>();
  for (const g of view.active) for (const t of g.tuples) if (!REPO_TUPLES.has(t) || (repo !== null && g.repos.includes(repo))) out.add(t);
  return out;
}

/** Whether a live grant with this id holds mode.loosen:auto-work (its end line says auto-work stays on). */
export function holdsAutoWork(g: Pick<StandingGrantView, 'tuples'>): boolean {
  return g.tuples.includes(AUTO_WORK_TUPLE);
}

/** Today's grant's covers line items (G12: one `switched <folder> to auto-work` per granted repo; folders, never keys). */
export function todaysGrantCovers(t: TodaysGrant, folders: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const tuple of t.tuples) {
    const repos = t.reposByTuple.get(tuple) ?? [];
    // Mika 825: every repo tuple names its folder (one item per repo), so the line needs no trailing `· in <folder>`
    if (REPO_TUPLES.has(tuple)) {
      for (const r of repos.length ? repos : [null]) out.push(coverTextIn(tuple, folderOfRepo(r, folders)));
    } else out.push((STANDING_TUPLE_TEXT as Record<string, string>)[tuple] ?? tuple);
  }
  return out;
}

export function grantRequest(repo: string | null, o: { autoWork?: boolean } = {}): { kind: 'request.grant.standing'; payload: { tuples: StandingTuple[]; repos: string[] } } {
  return { kind: 'request.grant.standing', payload: { tuples: [...OFFERED_TUPLES, ...(o.autoWork === true ? [AUTO_WORK_TUPLE] : [])], repos: repo ? [repo] : [] } };
}

/**
 * luna 825 (menu run_mode_825.auto_work_grant, 'add auto-work to today’s grant…'): a grant is live without auto-work,
 * so the add-on asks for that one tuple in this repo only, never a second copy of the whole bundle.
 */
export function autoWorkGrantRequest(repo: string): { kind: 'request.grant.standing'; payload: { tuples: StandingTuple[]; repos: string[] } } {
  return { kind: 'request.grant.standing', payload: { tuples: [AUTO_WORK_TUPLE], repos: [repo] } };
}

export function revokeRequest(grantId: string): { kind: 'request.grant.standing.revoke'; payload: { grantId: string } } {
  return { kind: 'request.grant.standing.revoke', payload: { grantId } };
}
