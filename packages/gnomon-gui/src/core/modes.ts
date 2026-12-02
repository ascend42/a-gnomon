/**
 * @symbol #gui
 *
 * #gui run-mode control (spec §11.4 "Strictness and run-mode control", §11.5
 * `⇧Tab`, §3.4 run modes; P8-D86/D87). PURE.
 *
 *   - The control's state comes ONLY from the kernel: `status.runModes`
 *     (per live session: chosen, source, ceiling, effective, a pending
 *     loosening card) — never from a mod or the page's own guess. The page
 *     re-reads status when an `approval.mode.set`, `request.mode.set` or
 *     `session.open` row arrives (motion-on-events: no polling).
 *   - `planChange` says what a choice does before it is sent: `same`,
 *     `tighten` (applies on the click, no presence), `loosen` (the kernel
 *     raises a strictness card the page decides in the same gesture, which
 *     takes Touch ID) or `blocked` (over the ceiling: shown disabled with its
 *     reason, `ceiling ask at L2`).
 *   - `⇧Tab` cycles manual → ask → auto-edits → manual (`nextRunMode`).
 *   - The request is `log.append{kind:'request.mode.set', payload:{hsid, to}}`
 *     (focused session) or `{repo, to}` (its repo, the palette's `mode.repo.*`).
 *   - SCOPE (TD-2026-10-20-086 F2): the switch and ⇧Tab default to the FOLDER
 *     (the repo, labelled "this folder"), so a new session in the same folder
 *     starts in the mode already chosen there (repo modes persist: the kernel
 *     folds them from kernel-signed rows). "This session only" stays as the
 *     secondary choice; a session that already has its own mode keeps
 *     session scope (`defaultScope`), so the switch always moves what the
 *     session actually runs under.
 */
import { AUTO_WORK_OFF_REASONS, RUN_MODES, type AutoWorkOffReason, type RunMode } from '@a-company/gnomon-contracts';

export { RUN_MODES, type RunMode };

const RANK: Readonly<Record<RunMode, number>> = Object.freeze({ manual: 0, ask: 1, 'auto-edits': 2, 'auto-work': 3 });
/**
 * 8.2.4 GUI chunk (Luna §2): auto-work is the menu's fourth entry, after auto-edits, only when the kernel offers it
 * (`autoWorkOffer`); it is never in the ⇧Tab cycle (nextRunMode), so a keystroke never lands on it.
 */
const MENU_MODES: readonly RunMode[] = RUN_MODES;

export function isRunMode(v: unknown): v is RunMode {
  return (RUN_MODES as readonly unknown[]).includes(v);
}

/** The ⇧Tab cycle, as in Claude Code: manual → ask → auto-edits → manual. */
export function nextRunMode(m: RunMode): RunMode {
  return m === 'manual' ? 'ask' : m === 'ask' ? 'auto-edits' : 'manual';
}

export interface SessionModeView {
  hsid: string;
  repo: string | null;
  chosen: RunMode;
  source: string;
  /** the folder's (repo's) mode, or the default — what a folder-scope choice changes (F2) */
  repoMode: RunMode;
  ceiling: RunMode;
  effective: RunMode;
  level: string | null;
  pendingCardId: string | null;
  /** TD-2026-10-23-939 follow-up: in ask, the id of the repo's standing "edits in this repo" always rule (revocable), else null */
  editsByRule?: string | null;
  /** the session's folder (status.runModes.sessions[].cwd), when the kernel says it */
  cwd?: string | null;
  /**
   * 8.2.5:auto-work (arky-825 §2): why the kernel does not offer auto-work to this session
   * (status.runModes.sessions[].autoWorkOff): null when it is offered, a closed reason when not, absent on an older
   * kernel (and on a reason this page does not know: both read as "not offered", fail safe).
   */
  autoWorkOff?: AutoWorkOffReason | null;
}

/** The focused session's mode from `status.runModes.sessions[]`, or null (unknown session, older kernel, no status). */
export function sessionModeOf(status: unknown, hsid: string | null): SessionModeView | null {
  if (!hsid || !status || typeof status !== 'object') return null;
  const rm = (status as { runModes?: unknown }).runModes;
  if (!rm || typeof rm !== 'object') return null;
  const list = (rm as { sessions?: unknown }).sessions;
  if (!Array.isArray(list)) return null;
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    if (o.hsid !== hsid) continue;
    // fail safe: an unknown value reads as manual (contracts failSafeRunMode), never a looser one
    const m = (v: unknown): RunMode => (isRunMode(v) ? v : 'manual');
    return {
      hsid,
      repo: typeof o.repo === 'string' ? o.repo : null,
      chosen: m(o.chosen),
      source: typeof o.source === 'string' ? o.source : '?',
      repoMode: isRunMode(o.repoMode) ? o.repoMode : m(o.chosen),
      ceiling: m(o.ceiling),
      effective: m(o.effective),
      level: typeof o.level === 'string' ? o.level : null,
      pendingCardId: typeof o.pendingCardId === 'string' ? o.pendingCardId : null,
      ...(typeof o.editsByRule === 'string' ? { editsByRule: o.editsByRule } : {}),
      ...(typeof o.cwd === 'string' ? { cwd: o.cwd } : {}),
      ...(o.autoWorkOff === null ? { autoWorkOff: null } : (AUTO_WORK_OFF_REASONS as readonly unknown[]).includes(o.autoWorkOff) ? { autoWorkOff: o.autoWorkOff as AutoWorkOffReason } : {}),
    };
  }
  return null;
}

export type ModeChange = { kind: 'same' } | { kind: 'tighten' } | { kind: 'loosen' } | { kind: 'blocked'; reason: string };

/** What choosing `to` does from this view (the menu labels and the ⇧Tab step use it). */
export function planChange(v: Pick<SessionModeView, 'chosen' | 'ceiling' | 'level'>, to: RunMode): ModeChange {
  if (RANK[to] > RANK[v.ceiling]) return { kind: 'blocked', reason: `ceiling ${v.ceiling}${v.level ? ` at ${v.level}` : ''}` };
  if (to === v.chosen) return { kind: 'same' };
  return RANK[to] < RANK[v.chosen] ? { kind: 'tighten' } : { kind: 'loosen' };
}

/** The header control's label: `mode: ask ▾`, with the effective mode when the ceiling clamps the chosen one. */
export function modeLabel(v: SessionModeView | null): string {
  if (!v) return 'mode: not set';
  const clamp = v.effective !== v.chosen ? ` → ${v.effective} (ceiling)` : '';
  // F3 (TD-2026-10-20-086): the folder runs the root-signed default because no mode was chosen for it
  const dflt = v.source === 'config' ? ' (default)' : '';
  // TD-2026-10-23-939 follow-up: ask with an "edits in this repo" always rule standing reads as what it is
  const byRule = v.effective === 'ask' && v.editsByRule ? ' · edits allowed by rule' : '';
  return `mode: ${v.chosen}${dflt}${clamp}${byRule}${v.pendingCardId ? ' · Touch ID pending' : ''} ▾`;
}

/**
 * fidelity 2: the compact run-mode chip in the chat header (`ask ▾`): modeLabel without its `mode: ` prefix, so a
 * clamp, a config default or a pending Touch ID still shows (kernel-owned: never shortened past what is true).
 */
export function modeChip(v: SessionModeView | null): string {
  // Mika 2026-10-23: the chip says "edits by rule" (the whole "edits allowed by rule" is in its title and the menu)
  return v ? modeLabel(v).replace(/^mode: /, '').replace(' · edits allowed by rule', EDITS_BY_RULE_CHIP) : 'mode';
}

/**
 * The chip's rule words, and their narrow form at ≤1040px (the loops-word / risk-long idiom), so the chat header keeps
 * its model key at 1024 (Mika 2026-10-23: "ask · edits allowed by rule ▾" and even "ask · edits ✓ ▾" pushed
 * "default ▾" out of the header there; "ask ✓ ▾" fits, its full words are in the title, the name and the menu).
 */
export const EDITS_BY_RULE_CHIP = ' · edits by rule';
export const EDITS_BY_RULE_NARROW = ' ✓';
/** What the narrow ✓ says to a screen reader (the wide words are hidden then). */
export const EDITS_BY_RULE_NARROW_NAME = ' · edits allowed by rule';

/**
 * The mode menu's revoke entry while an "edits in this repo" rule stands (tightening: no Touch ID), in the menu's
 * name + note anatomy like its siblings (Mika 2026-10-23).
 */
export const EDIT_RULE_REVOKE_LABEL = 'stop edits by rule';
export const EDIT_RULE_REVOKE_NOTE = 'removes the Always rule “edits in this repo”; every edit here raises a card again · no Touch ID';

/** ask's menu line while an "edits in this repo" Always rule stands (Mika 2026-10-23). */
export const ASK_WITH_EDIT_RULE_HELP = 'commands raise a card; edits in this repo pass by your Always rule';

/** One line per mode for the menu: what it does, and why it is disabled when it is. */
export const MODE_HELP: Readonly<Record<RunMode, string>> = Object.freeze({
  manual: 'writes and commands wait on an approved plan',
  ask: 'every write and command raises a card',
  'auto-edits': 'file edits in this folder pass with no card; commands, network and protected files still ask',
  // Luna 8.2.4 §2
  'auto-work': 'as auto-edits, and tests, builds, lint and type checks run with no card · contained: no network, can’t change package.json or other protected files',
});

/** status.autoWork as the menu reads it (fail safe: anything unreadable is "not available"). */
export function autoWorkAvailable(status: unknown): boolean {
  if (!status || typeof status !== 'object') return false;
  const a = (status as { autoWork?: unknown }).autoWork;
  return !!a && typeof a === 'object' && (a as { available?: unknown }).available === true;
}

export type AutoWorkOffer = { kind: 'hidden' } | { kind: 'shown' } | { kind: 'disabled'; note: string };

/**
 * T3 (still open with the founder; built Luna's recommended way). ONE isolated branch, so it is easy to flip. The
 * kernel says why (8.2.5:auto-work, status.runModes.sessions[].autoWorkOff; the GUI no longer guesses from the path's
 * shape, so /Users/Shared is offered like any folder): null is offered; `home-root` and `level` are shown DISABLED with
 * their reason; a machine reason (platform, macos-version, sip, no-sandbox-exec), a reason this page does not know, or
 * no field at all (an older kernel) keep the row hidden (fail safe). Flip T3_DISABLED_WITH_REASON to false to hide the
 * two folder reasons too.
 */
export const T3_DISABLED_WITH_REASON = true;
/** luna 825: the kernel's home-root reason (the session folder is the home folder, above it, or /). */
export const AUTO_WORK_OFF_HOME = 'off in your home folder or above it';
export const autoWorkOffL0 = (level: string | null): string => `only at strictness L0 · this folder is at ${level ?? 'no level yet'}`;
export function autoWorkOffer(v: Pick<SessionModeView, 'autoWorkOff' | 'level'>, available: boolean): AutoWorkOffer {
  if (!available) return { kind: 'hidden' };
  if (v.autoWorkOff === null) return { kind: 'shown' };
  const why = v.autoWorkOff === 'home-root' ? AUTO_WORK_OFF_HOME : v.autoWorkOff === 'level' ? autoWorkOffL0(v.level) : null;
  return why !== null && T3_DISABLED_WITH_REASON ? { kind: 'disabled', note: why } : { kind: 'hidden' };
}

/**
 * Mika M5 (menu.run_mode_824 auto_work_disabled): the kernel enters auto-work from auto-edits only (run-mode.ts
 * autoWorkStepRefusal, measured from the scope's own chosen mode), so from manual or ask the row is disabled and says
 * why; it is never offered as a loosen the kernel always refuses. The T3 reasons (home, level) come first.
 */
export const AUTO_WORK_FROM_AUTO_EDITS = 'from auto-edits only · choose auto-edits first';
export function autoWorkStepOff(from: RunMode): string | null {
  return from === 'manual' || from === 'ask' ? AUTO_WORK_FROM_AUTO_EDITS : null;
}

/** Luna §2: a loosen note when today's standing grant already covers the step. */
export const GRANT_COVERS = 'today’s grant covers it';

export interface MenuOpts {
  /** autoWorkOffer for this session (absent ⇒ hidden) */
  autoWork?: AutoWorkOffer;
  /** the loosening steps a live standing grant covers for this folder (e.g. `mode.loosen:auto-work`) */
  grantCovers?: ReadonlySet<string>;
}

export function menuEntries(v: SessionModeView, scope: ModeScope = defaultScope(v), o: MenuOpts = {}): Array<{ mode: RunMode; current: boolean; disabled: boolean; note: string }> {
  const aw = o.autoWork ?? { kind: 'hidden' };
  return MENU_MODES.filter((m) => m !== 'auto-work' || aw.kind !== 'hidden' || v.chosen === 'auto-work').map((mode) => {
    const c = planFor(v, mode, scope);
    // T3: the folder rules auto-work out (home, above L0): its own reason, not the ceiling's
    const off = mode === 'auto-work' && c.kind !== 'same' ? (aw.kind === 'disabled' ? aw.note : autoWorkStepOff(scope === 'repo' ? v.repoMode : v.chosen)) : null;
    const covered = c.kind === 'loosen' && o.grantCovers?.has(`mode.loosen:${mode}`) === true;
    return {
      mode,
      current: c.kind === 'same',
      disabled: off !== null || c.kind === 'blocked',
      // Mika 2026-10-23: while an "edits in this repo" rule stands, ask's line says so (else it claims every write asks)
      note: off ?? (c.kind === 'blocked' ? c.reason : c.kind === 'loosen' ? `${MODE_HELP[mode]} · ${covered ? GRANT_COVERS : 'needs Touch ID'}` : mode === 'ask' && v.effective === 'ask' && v.editsByRule ? ASK_WITH_EDIT_RULE_HELP : MODE_HELP[mode]),
    };
  });
}

/* ── luna 825: auto-work in today's grant, the run mode menu's row (menu.run_mode_825.auto_work_grant) ───── */

export const AUTO_WORK_GRANT_NAME = 'auto-work with today’s grant…';
export const AUTO_WORK_GRANT_ADD_NAME = 'add auto-work to today’s grant…';
/** G4n / G5n, by the switch's scope (Luna 825 addendum): the folder, or a session that runs its own mode. */
export function autoWorkGrantNote(addOn: boolean, scope: ModeScope): string {
  const what = scope === 'repo' ? 'this folder' : 'this session';
  return addOn ? `one password now · switching ${what} to auto-work then just notifies you until the screen locks` : `one password now · switching ${what} to auto-work, and the rest of today’s grant, then just notify you until the screen locks`;
}
export const AUTO_WORK_GRANT_ASKING = 'asking…';
export const AUTO_WORK_GRANT_WAITING = 'card waiting in the stack';

/** What the live grants say, as the row reads it (core/standing.ts StandingView and grantCoversFor). */
export interface GrantRowStanding {
  built: boolean;
  /** some grant is live on this device (then the row asks for the add-on: the auto-work tuple only) */
  anyLive: boolean;
  /** the tuples the live grants cover for this session's repo */
  covers: ReadonlySet<string>;
  pendingCardId: string | null;
}

export type AutoWorkGrantRow =
  | { kind: 'hidden' }
  | { kind: 'offered' | 'asking'; addOn: boolean; name: string; note: string }
  | { kind: 'waiting'; addOn: boolean; name: string; note: string; cardId: string };

/**
 * luna 825: the secondary row under auto-work. Shown ONLY while the auto-work row is enabled and its note ends
 * '· needs Touch ID' (offered here, from auto-edits, no live grant covering mode.loosen:auto-work for this repo), with a
 * repo and a kernel that builds grants. Unavailable is hidden, never disabled: the auto-work row already says why.
 * Asking: aria-disabled, still focusable. Card waiting: a press focuses that card (no new request).
 */
export function autoWorkGrantRow(v: SessionModeView, available: boolean, st: GrantRowStanding, asking: boolean, scope: ModeScope = defaultScope(v)): AutoWorkGrantRow {
  if (!st.built || !v.repo) return { kind: 'hidden' };
  const aw = menuEntries(v, scope, { autoWork: autoWorkOffer(v, available), grantCovers: st.covers }).find((e) => e.mode === 'auto-work');
  if (!aw || aw.disabled || !aw.note.endsWith('· needs Touch ID')) return { kind: 'hidden' };
  const addOn = st.anyLive;
  const name = addOn ? AUTO_WORK_GRANT_ADD_NAME : AUTO_WORK_GRANT_NAME;
  if (asking) return { kind: 'asking', addOn, name, note: AUTO_WORK_GRANT_ASKING };
  if (st.pendingCardId) return { kind: 'waiting', addOn, name, note: AUTO_WORK_GRANT_WAITING, cardId: st.pendingCardId };
  return { kind: 'offered', addOn, name, note: autoWorkGrantNote(addOn, scope) };
}

export type ModeScope = 'session' | 'repo';

/** What each scope is called in the switch (F2: the folder is the default and first). */
export const SCOPE_LABEL: Readonly<Record<ModeScope, string>> = Object.freeze({ repo: 'this folder', session: 'this session only' });

/**
 * F2 (TD-2026-10-20-086): the switch's scope. The folder (repo) unless the session has no repo, or already runs
 * under a mode of its own (then a folder choice would not move it, so the switch stays on the session).
 */
export function defaultScope(v: Pick<SessionModeView, 'repo' | 'source'> | null): ModeScope {
  return v && v.repo && v.source !== 'session' ? 'repo' : 'session';
}

/** planChange for a scope: a folder choice is measured from the folder's mode, a session one from the session's. */
export function planFor(v: Pick<SessionModeView, 'chosen' | 'repoMode' | 'ceiling' | 'level'>, to: RunMode, scope: ModeScope): ModeChange {
  return planChange(scope === 'repo' ? { ...v, chosen: v.repoMode } : v, to);
}

/** The `log.append` params of a mode request: the session's own mode, or (scope repo, the default when it has one) its folder's. */
export function modeRequest(v: Pick<SessionModeView, 'hsid' | 'repo'>, to: RunMode, scope: ModeScope = v.repo ? 'repo' : 'session'): { kind: 'request.mode.set'; payload: { hsid: string; to: RunMode } | { repo: string; to: RunMode } } | null {
  if (scope === 'repo') return v.repo ? { kind: 'request.mode.set', payload: { repo: v.repo, to } } : null;
  return { kind: 'request.mode.set', payload: { hsid: v.hsid, to } };
}

/** The menu's scope line and its secondary entry (F2): which scope the choices apply to, and the other one. */
export function scopeEntries(v: SessionModeView): { heading: string; other: { scope: ModeScope; label: string } | null } {
  const scope = defaultScope(v);
  const heading = scope === 'repo' ? `for ${SCOPE_LABEL.repo} (new sessions here start in it)` : v.repo ? `for ${SCOPE_LABEL.session} (it has its own mode)` : `for ${SCOPE_LABEL.session}`;
  const other: ModeScope | null = scope === 'repo' ? 'session' : v.repo ? 'repo' : null;
  return { heading, other: other ? { scope: other, label: `set for ${SCOPE_LABEL[other]} instead…` } : null };
}

/** Rows whose arrival changes what status.runModes says (the page re-reads status on them). */
// 8.2.4: a pause, a resume and a taint change the run mode key and the `outside text` chip
export const MODE_ROW_KINDS: ReadonlySet<string> = new Set(['approval.mode.set', 'request.mode.set', 'session.open', 'session.exited', 'auto-work.suspended', 'auto-work.resumed', 'session.tainted']);
