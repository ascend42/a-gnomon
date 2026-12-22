/**
 * @symbol #approval-broker
 *
 * #approval-broker run modes (spec §3.4 "Run modes (D87)", D86/D87, §11.4–§11.5;
 * contracts RUN_MODES, `session.open{runMode}`, `request.mode.set`,
 * `approval.mode.set`, `approval.auto`). Kernel-owned, per repo and per session.
 *
 *   manual      the session acts only on the human's turn; writes, exec,
 *               WebFetch and every `mcp__*` tool (Bash, PowerShell, Edit,
 *               Write, MultiEdit, NotebookEdit; manualHolds) wait on an
 *               approved `plan` card in that session (the supervisor denies
 *               them with no card until one is approved). Re-entering manual
 *               — on ANY applied change, not only at a request — drops the
 *               approved plan (Aegis L2).
 *   ask         write and exec tools raise `permission` cards (Move 1's
 *               behaviour, the default).
 *   auto-edits  Edit / Write / MultiEdit / NotebookEdit of a path INSIDE the
 *               session's own roots (cwd, worktree), not gate-class (§15.7,
 *               manifest/layers.ts gateClassPathRule) and with no hidden or
 *               bidi characters on its card pass with no card, after
 *               `approval.auto{hsid, tool, path, inputHash, modeRef}`. A Bash
 *               command #shell-readonly PROVES read-only passes too, after
 *               `approval.auto{modeRef:'mode:auto-edits:read-only'}` (no path;
 *               TD-2026-10-20-294, supervisor/auto-edits.ts autoBashReadOnly);
 *               every other Bash command, network, every other tool and every
 *               other path still ask.
 *
 * HOME (Aegis M3): auto-edits is refused (FORBIDDEN{strictness,
 * strictness-mode}) at admission for a folder that is the user's home, an
 * ancestor of it, or `/`; autoEditPass refuses such a root again at each
 * request (a repo key named without a path is checked there only). A git
 * work tree is NOT required: non-git project folders may use auto-edits.
 *
 * SCOPE: a session takes its repo's mode unless one is set for it
 * (`session.open{runMode}` or `request.mode.set{hsid}`); a repo with no mode
 * set takes the ROOT-SIGNED config default `runModes.default`
 * (TD-2026-10-20-086 F3, `configDefault`; source 'config') when its folder
 * is known and is not the user's home, an ancestor of it or `/` (M3: those
 * are refused the default, and a repo named only by its key with no live
 * session takes none: fail safe), else `ask`. The ceiling still applies. The modes are FOLDED from kernel-signed rows only
 * (`approval.mode.set`, `session.open{runMode}`) — RunModeBook, like
 * #always-rules' RuleBook — so a repo's mode persists across sessions and
 * kernel restarts, and `gnomon replay` sees the same chain.
 *
 * CEILING: the effective mode is the stricter of the chosen mode and the
 * repo's strictness ceiling (L0/L1 auto-edits, L2 ask, L3 manual); a request
 * looser than the ceiling is refused FORBIDDEN gate `strictness`, reason
 * `strictness-mode`. The level comes from the `level` seam: the daemon wires
 * #strictness-levels (strictness.ts, M2.11-lite, folded from kernel-signed
 * approval.strictness.* rows, default L0). With no seam the ceiling permits
 * all three modes (status says `strictness: {built: false}`).
 *
 * CHANGING: `request.mode.set{repo, hsid, to}` from a human on a first-party
 * connection (the GUI launch-token session, or this home's human device —
 * `gnomon mode`). The kernel writes the request row, then
 *   - tightening (a stricter mode): `approval.mode.set{scope, from, to, by,
 *     presence:'none'}` at once — no presence, effective on the next
 *     permission request (the book is updated in-process). Tightening a REPO
 *     is the emergency brake (Aegis M1): every live session of it whose own
 *     mode is looser gets its own `approval.mode.set` down to the repo's new
 *     mode, and a pending card loosening it is withdrawn;
 *   - loosening: a `strictness` card (allow | deny; allow is fresh presence
 *     in classes.ts, so never a cached unlock and never `always`; it is never
 *     voice because gnomon-contracts' VOICE_ALLOWLIST — the authoritative
 *     hand-only list, spec §14.7, TD-2026-10-19-194 — names no approving row
 *     for `strictness`) whose first line names the scope and the step; on allow
 *     its effect re-checks the ceiling and writes `approval.mode.set{…,
 *     presence:'fresh'}`. One pending loosening card per scope: the same
 *     request gets the same card, a different one is refused until it is
 *     decided. Expiry (LOOSEN_TIMEOUT_MS) is deny: the mode stays.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { failSafeRunMode, HSID_PATTERN, RUN_MODES, type AutoWorkOffReason, type CardV1, type RunMode, type StrictnessLevel } from '@a-company/gnomon-contracts';
import type { KernelLog } from '../log/index.js';
import type { RuleRow, RuleSource } from '../supervisor/rules.js';
import { fail, type ApprovalBroker } from './broker.js';
import { agentText, cardLine, isCleanCardText, nameFlags } from './card-text.js';

/** Stricter first: a lower rank takes more away from the agents. */
/** 8.2.4:approvals: auto-work ranks above auto-edits (L0 ceiling only, opt-in per repo or session; never the config default). */
export const MODE_RANK: Readonly<Record<RunMode, number>> = Object.freeze({ manual: 0, ask: 1, 'auto-edits': 2, 'auto-work': 3 });
/** The repo default when no mode was ever set (Move 1's behaviour). */
export const DEFAULT_RUN_MODE: RunMode = 'ask';
/** The ⇧Tab cycle (§11.5): manual → ask → auto-edits → manual. */
export function nextRunMode(m: RunMode): RunMode {
  return m === 'manual' ? 'ask' : m === 'ask' ? 'auto-edits' : 'manual';
}
export function isRunMode(v: unknown): v is RunMode {
  return (RUN_MODES as readonly unknown[]).includes(v);
}
export function stricterMode(a: RunMode, b: RunMode): RunMode {
  return MODE_RANK[a] <= MODE_RANK[b] ? a : b;
}
/**
 * The loosest mode a strictness level allows (§3.4 table): L0 auto-work, L1 auto-edits, L2 ask, L3 manual. null =
 * strictness not built: every mode but auto-work (8.2.4 F2: auto-work needs a known L0; fail safe).
 */
export function ceilingOf(level: StrictnessLevel | null): RunMode {
  if (level === 'L3') return 'manual';
  if (level === 'L2') return 'ask';
  if (level === 'L0') return 'auto-work';
  return 'auto-edits';
}

/**
 * 8.2.4 F2: the one loosening step into auto-work is from auto-edits (a FRESH strictness card; a standing grant on
 * mode.loosen:auto-work may cover it). Any other jump into auto-work goes through auto-edits first.
 */
/** Luna 8.2.4 §2: the strictness card's line for entering auto-work. */
/** Mika M6 (card.approvals_824 loosen_auto_work): the loosen-to-auto-work card's lines. */
export function autoWorkLoosenLines(folder: string | null, session: boolean, from: RunMode): string[] {
  // a folder name that is not clean single-line text is left out of the title and fenced under the scope line (#card-text)
  const name = folder && isCleanCardText(folder) ? path.basename(folder) || folder : null;
  return [
    // Mika M6 (re-check): the verb first, the folder last, so a long folder name never cuts "to auto-work"
    name ? `Loosen to auto-work: ${name}` : 'Loosen this folder to auto-work',
    AUTO_WORK_LOOSEN_LINE,
    ...(folder ? cardLine`scope: ${session ? 'this session only' : 'every new session in this folder'} · in ${agentText('folder', folder)}` : [`scope: ${session ? 'this session only' : 'every new session in this folder'}`]),
    `Allow needs Touch ID; deny or no answer keeps ${from}`,
  ];
}
export const AUTO_WORK_LOOSEN_LINE = 'tests, builds, lint and type checks would run with no card, contained: no network, no changes to package.json or other protected files';

export function autoWorkStepRefusal(from: RunMode, to: RunMode): string | null {
  if (to !== 'auto-work' || from === 'auto-work' || from === 'auto-edits') return null;
  return `auto-work is entered from auto-edits only: loosen to auto-edits first (now ${from})`;
}

/** File-editing tools auto-edits may pass (with the path key their input names it under). */
export const AUTO_EDIT_TOOLS: Readonly<Record<string, string>> = Object.freeze({ Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' });
/** Writes and exec: what `manual` holds until a plan is approved. */
export const WRITE_EXEC_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** Aegis L2: manual also holds the network fetch and every MCP tool (an MCP server can write or run anything). */
export function manualHolds(tool: string): boolean {
  return WRITE_EXEC_TOOLS.has(tool) || tool === 'WebFetch' || tool.startsWith('mcp__');
}

const realOr = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/**
 * Aegis M3: is `dir` the user's home, an ancestor of it, or a filesystem root? Such a folder never takes auto-edits
 * (a session rooted there could auto-edit dotfiles, ~/Library, every repo). Compared at the realpaths, case-folded
 * on darwin and win32.
 */
export function isHomeOrAbove(dir: string, home: string = os.homedir(), platform: string = process.platform): boolean {
  const fold = platform === 'darwin' || platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s;
  const d = realOr(dir) ?? path.resolve(dir);
  if (d === path.parse(d).root) return true;
  const h = fold(realOr(home) ?? path.resolve(home));
  const fd = fold(d);
  return h === fd || h.startsWith(fd.endsWith(path.sep) ? fd : fd + path.sep);
}


/** A loosening card nobody decides expires into deny after this long; the mode stays. */
export const LOOSEN_TIMEOUT_MS = 2 * 60_000;
/** Sessions remembered by the book (oldest forgotten first; a forgotten session reads its repo's mode). */
export const MAX_TRACKED_SESSIONS = 4096;

export const MODE_KINDS = Object.freeze(['approval.mode.set', 'session.open'] as const);

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export interface KernelTrustLike {
  principal: string;
  isKernelKey: (keyId: string, seq?: number) => boolean;
}

/**
 * The run modes, DERIVED from kernel-signed rows (never stored elsewhere). A row from any other principal or key is
 * ignored. An unknown `to` from a newer kernel folds as `manual` (contracts failSafeRunMode: never a looser value).
 * A forgotten session (past MAX_TRACKED_SESSIONS) reads its repo's mode; sessions that old have exited.
 */
export class RunModeBook {
  readonly #trust: KernelTrustLike;
  readonly #repos = new Map<string, RunMode>();
  readonly #sessions = new Map<string, RunMode>();
  lastSeq = 0;

  constructor(trust: KernelTrustLike) {
    this.#trust = trust;
  }

  fold(r: RuleRow): void {
    if (typeof r.seq === 'number' && r.seq > this.lastSeq) this.lastSeq = r.seq;
    if (r.principal !== this.#trust.principal || typeof r.keyId !== 'string' || !this.#trust.isKernelKey(r.keyId, r.seq)) return;
    const p = obj(r.payload);
    if (!p) return;
    if (r.kind === 'approval.mode.set') {
      const scope = obj(p.scope);
      if (!scope || !('to' in p)) return;
      this.apply({ repo: typeof scope.repo === 'string' ? scope.repo : null, hsid: typeof scope.hsid === 'string' ? scope.hsid : null }, failSafeRunMode(p.to));
    } else if (r.kind === 'session.open') {
      if (typeof p.hsid === 'string' && 'runMode' in p && p.runMode !== null && p.runMode !== undefined) this.apply({ repo: null, hsid: p.hsid }, failSafeRunMode(p.runMode));
    }
  }

  /** Apply a change now (the writer calls this right after its row is written; the fold reaches the same state). */
  apply(scope: { repo: string | null; hsid: string | null }, to: RunMode): void {
    if (scope.hsid) {
      this.#sessions.delete(scope.hsid);
      this.#sessions.set(scope.hsid, to);
      while (this.#sessions.size > MAX_TRACKED_SESSIONS) this.#sessions.delete(this.#sessions.keys().next().value!);
    } else if (scope.repo) this.#repos.set(scope.repo, to);
  }

  repoMode(repoKey: string): RunMode | null {
    return this.#repos.get(repoKey) ?? null;
  }

  sessionMode(hsid: string): RunMode | null {
    return this.#sessions.get(hsid) ?? null;
  }

  repos(): Array<{ repo: string; mode: RunMode }> {
    return [...this.#repos.entries()].map(([repo, mode]) => ({ repo, mode }));
  }

  advanceTo(seq: number): void {
    if (seq > this.lastSeq) this.lastSeq = seq;
  }
}

/** The kernel log as a source of the mode rows (released head, full view), like rules.ts ruleSourceOf. */
export function modeSourceOf(log: Pick<KernelLog, 'releasedHead' | 'read'>): RuleSource {
  return {
    head: () => log.releasedHead(),
    read: function* (fromSeq, toSeq) {
      for (const v of log.read({ reader: { class: 'human' }, fromSeq, toSeq, kinds: MODE_KINDS })) {
        if (v.view === 'full') yield { seq: v.event.seq, kind: v.event.kind, principal: v.event.principal, keyId: v.event.keyId, payload: v.event.payload };
      }
    },
  };
}

/** What the supervisor and status read for one session. */
export interface RunModeView {
  /** the mode set for the session, else its repo's, else the default */
  chosen: RunMode;
  source: 'session' | 'repo' | 'config' | 'default';
  /** the repo's mode (or the default) — what the session falls back to */
  repoMode: RunMode;
  level: StrictnessLevel | null;
  ceiling: RunMode;
  /** stricter of chosen and ceiling: what the permission channel applies */
  effective: RunMode;
}

export interface ModeAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  /** only `gui` (the launch-token GUI session) and `device` (this home's human device) are first-party */
  credential: string | undefined;
}

export interface ModeSessionScope {
  hsid: string;
  repoKey: string;
  cwd: string;
}

export interface RunModeDeps {
  broker: Pick<ApprovalBroker, 'raise' | 'card' | 'modeSet'> & Partial<Pick<ApprovalBroker, 'expire'>>;
  /** the book, caught up with the chain */
  book: () => RunModeBook;
  /** a LIVE session's scope (null: unknown or exited) and every live session */
  sessions: { scope(hsid: string): ModeSessionScope | null; live(): ModeSessionScope[] };
  /** the repo's strictness level; absent or null ⇒ strictness not built (the ceiling permits every mode) */
  level?: (repoKey: string) => StrictnessLevel | null;
  /** write the kernel-signed request.mode.set row (must reject if it was not written) */
  logRequest: (payload: { repo: string; hsid: string | null; to: RunMode }, ids: { connId: string; session?: string }) => Promise<void>;
  /** Mika S6: a live session's taint (status.runModes.sessions[].tainted); absent ⇒ never reported */
  taintOf?: (hsid: string) => { cause: string; at: string } | null;
  /**
   * The unasked-tool tripwire (#supervisor unaskedOf): a live session's always-asked tool results that came with no
   * permission request (status.runModes.sessions[].unasked{ran, refused}); null or absent ⇒ never reported
   */
  unaskedOf?: (hsid: string) => { ran: number; refused: number } | null;
  /** #intake (8.2.4 taint arc §5): a live session's small outside-text ledger (validateSessionOutside), null when clean */
  outsideOf?: (hsid: string) => Record<string, unknown> | null;
  /** a repo key for an absolute path (repo-hooks.ts repoKeyOf([path])) */
  repoKeyOfPath: (abs: string) => string;
  timeoutMs?: number;
  /** the user's home (Aegis M3: auto-edits is refused for a folder that is it, above it, or `/`); default os.homedir() */
  userHome?: string;
  /** Aegis L2: told after every applied mode change (the supervisor records each live session's transition at once) */
  onChange?: () => void;
  /** TD-2026-10-20-086 F3: the root-signed config's runModes.default (null/absent: none, the built-in ask) */
  configDefault?: () => RunMode | null;
  /**
   * TD-2026-10-23-939 follow-up (Aegis): the repo's standing "edits in this repo" always rule (#always-rules), or null.
   * In ask mode status.runModes.sessions[] then carries editsByRule (its rule id) and the loosen card's ask line says it.
   */
  editRule?: (repoKey: string) => string | null;
  /** 8.2.4 #auto-work: is the work-check profile available here? Absent or false ⇒ auto-work is refused (FORBIDDEN). */
  autoWorkAvailable?: () => boolean;
  /**
   * 8.2.5:auto-work (arky-825 §2): the machine reason auto-work is off here (platform, macos-version, sip,
   * no-sandbox-exec), null when the profile runs. Absent ⇒ derived from autoWorkAvailable (false reads 'platform').
   */
  autoWorkWhy?: () => AutoWorkOffReason | null;
  /** M2.11-lite: a REPO was tightened (the emergency brake): the daemon pauses its running loops; a throw never undoes it */
  onRepoTighten?: (repo: string, to: RunMode) => Promise<unknown> | unknown;
}

export type ModeSetResult =
  | { changed: false; scope: { repo: string; hsid: string | null }; mode: RunMode; effective: RunMode }
  | { changed: true; applied: true; scope: { repo: string; hsid: string | null }; from: RunMode; to: RunMode; effective: RunMode; presence: 'none' }
  | { changed: false; pending: true; cardId: string; scope: { repo: string; hsid: string | null }; from: RunMode; to: RunMode };

const REPO_KEY = /^sha256:[0-9a-f]{64}$/;
const SHORT = (s: string): string => (s.length > 16 ? `…${s.slice(-10)}` : s);

export class RunModeControl {
  readonly #d: RunModeDeps;
  /** pending loosening cards by scope key */
  readonly #pending = new Map<string, { cardId: string; to: RunMode }>();
  /** one change at a time (two quick ⇧Tabs apply in order, each against the mode the last one left) */
  #queue: Promise<unknown> = Promise.resolve();
  /** 8.2.5:auto-work: isHomeOrAbove per session cwd (a realpath per status read is too many; a cwd's answer is stable) */
  readonly #homeRoot = new Map<string, boolean>();

  constructor(d: RunModeDeps) {
    this.#d = d;
  }

  #level(repoKey: string): StrictnessLevel | null {
    try {
      return this.#d.level?.(repoKey) ?? null;
    } catch {
      return 'L3'; // an unreadable level never loosens anything (fail safe: manual)
    }
  }

  /**
   * F3: the mode a repo with no mode of its own takes — the root-signed config default when its folder `cwd` is
   * known and is not home / above home / `/`; else DEFAULT_RUN_MODE. An unreadable config answers the built-in.
   */
  #defaultFor(repoKey: string, cwd: string | null): { mode: RunMode; source: 'config' | 'default' } {
    let cfg: RunMode | null = null;
    try {
      cfg = this.#d.configDefault?.() ?? null;
    } catch {
      cfg = null;
    }
    if (!cfg || cfg === DEFAULT_RUN_MODE) return { mode: DEFAULT_RUN_MODE, source: 'default' };
    // a STRICTER config default needs no folder check; a looser one needs a known folder that is not home-ish
    if (MODE_RANK[cfg] > MODE_RANK[DEFAULT_RUN_MODE]) {
      const dir = cwd ?? this.#d.sessions.live().find((s) => s.repoKey === repoKey)?.cwd ?? null;
      if (!dir || isHomeOrAbove(dir, this.#d.userHome ?? os.homedir())) return { mode: DEFAULT_RUN_MODE, source: 'default' };
    }
    return { mode: cfg, source: 'config' };
  }

  /** The repo's own mode, else its default (F3). */
  #repoMode(repoKey: string, cwd: string | null): { mode: RunMode; source: 'repo' | 'config' | 'default' } {
    const own = this.#d.book().repoMode(repoKey);
    return own ? { mode: own, source: 'repo' } : this.#defaultFor(repoKey, cwd);
  }

  repoView(repoKey: string, cwd: string | null = null): { mode: RunMode; level: StrictnessLevel | null; ceiling: RunMode; effective: RunMode } {
    const mode = this.#repoMode(repoKey, cwd).mode;
    const level = this.#level(repoKey);
    const ceiling = ceilingOf(level);
    return { mode, level, ceiling, effective: stricterMode(mode, ceiling) };
  }

  view(hsid: string, repoKey: string): RunModeView {
    const book = this.#d.book();
    const rm = this.#repoMode(repoKey, this.#d.sessions.scope(hsid)?.cwd ?? null);
    const repoMode = rm.mode;
    const own = book.sessionMode(hsid);
    const level = this.#level(repoKey);
    const ceiling = ceilingOf(level);
    const chosen = own ?? repoMode;
    return { chosen, source: own ? 'session' : rm.source, repoMode, level, ceiling, effective: stricterMode(chosen, ceiling) };
  }

  /**
   * session.open{runMode} admission (§3.4): an unknown mode is BAD_REQUEST, a mode over the ceiling is
   * FORBIDDEN{strictness-mode}; a mode no looser than the repo's is set by the open itself (`direct`, written on
   * session.open{runMode}); a looser one is NOT applied by the open — the session starts at its repo's mode and
   * `loosen` names the step the caller raises a card for (a looser mode always takes fresh presence).
   */
  admitOpen(cwd: string, runMode: unknown): { direct: RunMode | null; loosen: RunMode | null } {
    if (runMode === undefined) return { direct: null, loosen: null };
    if (!isRunMode(runMode)) throw fail('BAD_REQUEST', 'bad-params', `runMode is one of ${RUN_MODES.join(', ')}`);
    if (MODE_RANK[runMode] >= MODE_RANK['auto-edits']) this.#refuseHomeRoot(cwd, runMode);
    if (runMode === 'auto-work') this.#refuseUnavailable();
    const r = this.repoView(this.#d.repoKeyOfPath(cwd), cwd);
    if (MODE_RANK[runMode] > MODE_RANK[r.ceiling]) throw this.#overCeiling(runMode, r.ceiling, r.level);
    const step = autoWorkStepRefusal(r.mode, runMode);
    if (step) throw fail('FORBIDDEN', 'strictness-mode', step, { gate: 'strictness', from: r.mode, to: runMode });
    return MODE_RANK[runMode] <= MODE_RANK[r.mode] ? { direct: runMode, loosen: null } : { direct: null, loosen: runMode };
  }

  /** Aegis M3: auto-edits (and auto-work) never roots at the user's home, an ancestor of it, or `/` (FORBIDDEN{strictness, strictness-mode}). */
  #refuseHomeRoot(dir: string, mode: RunMode = 'auto-edits'): void {
    if (isHomeOrAbove(dir, this.#d.userHome ?? os.homedir())) {
      throw fail('FORBIDDEN', 'strictness-mode', `${mode} is not available for ${dir}: it is your home folder, above it, or the filesystem root — open the session in a project folder`, { gate: 'strictness', ceiling: 'ask', home: true });
    }
  }

  /** 8.2.4 #auto-work: no work-check profile here (linux, win32, below the darwin floor) ⇒ the mode is not offered. */
  #refuseUnavailable(): void {
    let ok = false;
    try {
      ok = this.#d.autoWorkAvailable?.() === true;
    } catch {
      ok = false;
    }
    if (!ok) throw fail('FORBIDDEN', 'strictness-mode', 'auto-work is not available on this machine (contained checks need the macOS work-check sandbox)', { gate: 'strictness', unavailable: true });
  }

  /**
   * 8.2.5:auto-work (arky-825 §2): why auto-work is not offered to a session (status.runModes.sessions[].autoWorkOff),
   * null when it is. Order: the machine reason first, then the session folder (home, above it or `/`: home-root), then a
   * ceiling below auto-work (level). Fail closed: a throwing source reads as off ('platform'). The same checks
   * #refuseUnavailable, #refuseHomeRoot and the ceiling apply at the request, so the offer never promises a refusal.
   */
  autoWorkOff(cwd: string, ceiling: RunMode): AutoWorkOffReason | null {
    let machine: AutoWorkOffReason | null;
    try {
      machine = this.#d.autoWorkWhy ? this.#d.autoWorkWhy() : this.#d.autoWorkAvailable?.() === true ? null : 'platform';
    } catch {
      machine = 'platform';
    }
    if (machine) return machine;
    let home = this.#homeRoot.get(cwd);
    if (home === undefined) {
      try {
        home = isHomeOrAbove(cwd, this.#d.userHome ?? os.homedir());
      } catch {
        home = true;
      }
      if (this.#homeRoot.size >= MAX_TRACKED_SESSIONS) this.#homeRoot.clear();
      this.#homeRoot.set(cwd, home);
    }
    if (home) return 'home-root';
    return ceiling === 'auto-work' ? null : 'level';
  }

  /** The applied change reaches the live sessions now (Aegis L2); a throwing listener never undoes the change. */
  #changed(): void {
    try {
      this.#d.onChange?.();
    } catch {
      /* the mode row is written; the next permission request re-reads it */
    }
  }

  #overCeiling(to: RunMode, ceiling: RunMode, level: StrictnessLevel | null): Error {
    return fail('FORBIDDEN', 'strictness-mode', `${to} is looser than the repo's ceiling ${ceiling}${level ? ` at ${level}` : ''}`, { gate: 'strictness', ceiling, ...(level ? { level } : {}) });
  }

  /** request.mode.set{repo?, hsid?, to} from a human on a first-party connection. */
  request(asker: ModeAsker, payload: unknown): Promise<ModeSetResult> {
    const run = this.#queue.then(() => this.#request(asker, payload));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #request(asker: ModeAsker, payload: unknown): Promise<ModeSetResult> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || typeof asker.principal !== 'string') {
      throw fail('FORBIDDEN', 'matrix', 'a run mode is set only by the human on a first-party connection (the GUI, or this home\'s human device)', { verb: 'log.append' });
    }
    const p = obj(payload);
    if (!p) throw fail('BAD_REQUEST', 'bad-params', 'request.mode.set takes payload {to, hsid?, repo?}');
    const extra = Object.keys(p).filter((k) => k !== 'repo' && k !== 'hsid' && k !== 'to');
    if (extra.length) throw fail('BAD_REQUEST', 'bad-params', `request.mode.set takes only {repo, hsid, to} (unknown: ${extra.slice(0, 4).join(', ')})`);
    if (!isRunMode(p.to)) throw fail('BAD_REQUEST', 'bad-params', `to is one of ${RUN_MODES.join(', ')}`);
    const to = p.to;
    let repo: string;
    let hsid: string | null = null;
    if (p.hsid !== undefined && p.hsid !== null) {
      if (typeof p.hsid !== 'string' || !HSID_PATTERN.test(p.hsid)) throw fail('BAD_REQUEST', 'bad-params', 'hsid must be a session id');
      const sc = this.#d.sessions.scope(p.hsid);
      if (!sc) throw fail('NOT_FOUND', 'not-found', `no live session ${p.hsid}`);
      hsid = sc.hsid;
      repo = sc.repoKey;
      if (p.repo !== undefined && p.repo !== null && p.repo !== repo) throw fail('BAD_REQUEST', 'bad-params', 'repo does not name this session\'s repo (send hsid alone for a session, repo alone for a repo)');
    } else if (typeof p.repo === 'string' && REPO_KEY.test(p.repo)) repo = p.repo;
    else if (typeof p.repo === 'string' && path.isAbsolute(p.repo) && p.repo.length <= 4096 && !p.repo.includes('\u0000')) repo = this.#d.repoKeyOfPath(p.repo);
    else throw fail('BAD_REQUEST', 'bad-params', 'name a session (hsid) or a repo (its repo key, or an absolute path)');

    const level = this.#level(repo);
    const ceiling = ceilingOf(level);
    const from = hsid ? this.view(hsid, repo).chosen : this.#repoMode(repo, typeof p.repo === 'string' && path.isAbsolute(p.repo) ? p.repo : null).mode;
    const scope = { repo, hsid };
    if (MODE_RANK[to] > MODE_RANK[ceiling]) throw this.#overCeiling(to, ceiling, level);
    if (MODE_RANK[to] >= MODE_RANK['auto-edits']) {
      // M3: a session in its home folder, or a repo named by a home-ish path, never loosens to auto-edits or auto-work
      if (hsid) this.#refuseHomeRoot(this.#d.sessions.scope(hsid)!.cwd, to);
      else if (typeof p.repo === 'string' && path.isAbsolute(p.repo)) this.#refuseHomeRoot(p.repo, to);
    }
    if (to === 'auto-work') {
      this.#refuseUnavailable();
      // 8.2.4 F2: opt-in per repo or session, never the config default; entered from auto-edits only
      const step = autoWorkStepRefusal(from, to);
      if (step) throw fail('FORBIDDEN', 'strictness-mode', step, { gate: 'strictness', from, to });
    }
    if (to === from) return { changed: false, scope, mode: to, effective: stricterMode(to, ceiling) };

    const key = `${repo}|${hsid ?? ''}`;
    const tighten = MODE_RANK[to] < MODE_RANK[from];
    if (!tighten) {
      // one pending loosening card per scope: the same request gets the same card; another waits until it is decided
      const still = this.#pending.get(key);
      const stillCard = still ? this.#d.broker.card(still.cardId) : undefined;
      if (still && stillCard?.state === 'pending') {
        if (still.to === to) return { changed: false, pending: true, cardId: still.cardId, scope, from, to };
        throw fail('BAD_REQUEST', 'bad-params', `a card loosening this ${hsid ? 'session' : 'repo'} to ${still.to} is pending; decide it first`, { cardId: still.cardId });
      }
      if (still) this.#pending.delete(key);
    }
    await this.#d.logRequest({ repo, hsid, to }, { connId: asker.connId, ...(hsid ? { session: hsid } : {}) });
    if (tighten) {
      // tightening: one gesture, no presence (D86/D87)
      await this.#d.broker.modeSet({ scope, from, to, by: { principal: asker.principal, connId: asker.connId, via: asker.credential === 'gui' ? 'gui' : 'cli' }, presence: 'none' }, { connId: asker.connId, ...(hsid ? { session: hsid } : {}) });
      this.#d.book().apply(scope, to);
      // Aegis M1: the emergency brake reaches every live session of the repo — one whose OWN mode is looser than the
      // repo's new mode is brought down to it (its own approval.mode.set, presence none); a stricter own mode stays
      if (!hsid) await this.#pullDown(asker, repo, to);
      this.#changed();
      if (!hsid) await Promise.resolve().then(() => this.#d.onRepoTighten?.(repo, to)).catch(() => undefined);
      return { changed: true, applied: true, scope, from, to, effective: stricterMode(to, ceiling), presence: 'none' };
    }
    // loosening: one gesture plus fresh presence, through a strictness card
    // Mika M6: the folder the card names (a session's cwd; a repo named by its path; else a live session's of that repo)
    const folder = hsid ? (this.#d.sessions.scope(hsid)?.cwd ?? null) : typeof p.repo === 'string' && path.isAbsolute(p.repo) ? p.repo : (this.#d.sessions.live().find((x) => x.repoKey === repo)?.cwd ?? null);
    const card = await this.#raiseLoosen(asker, scope, from, to, folder);
    this.#pending.set(key, { cardId: card.cardId, to });
    return { changed: false, pending: true, cardId: card.cardId, scope, from, to };
  }

  async #pullDown(asker: ModeAsker, repo: string, to: RunMode): Promise<void> {
    const book = this.#d.book();
    for (const sc of this.#d.sessions.live()) {
      if (sc.repoKey !== repo) continue;
      const own = book.sessionMode(sc.hsid);
      if (own === null || MODE_RANK[own] <= MODE_RANK[to]) continue;
      const scope = { repo, hsid: sc.hsid };
      await this.#d.broker.modeSet({ scope, from: own, to, by: { principal: asker.principal!, connId: asker.connId, via: asker.credential === 'gui' ? 'gui' : 'cli' }, presence: 'none' }, { connId: asker.connId, session: sc.hsid });
      book.apply(scope, to);
      // a pending card loosening this session would re-loosen it past the brake: it is withdrawn
      const k = `${repo}|${sc.hsid}`;
      const still = this.#pending.get(k);
      if (still) {
        this.#pending.delete(k);
        await this.#d.broker.expire?.(still.cardId, 'mode-tightened').catch(() => false);
      }
    }
  }

  /** The loosening card for a session opened with a looser runMode (admitOpen's `loosen`). */
  async loosenOpened(asker: ModeAsker, hsid: string, to: RunMode): Promise<ModeSetResult> {
    return this.request(asker, { hsid, to });
  }

  async #raiseLoosen(asker: ModeAsker, scope: { repo: string; hsid: string | null }, from: RunMode, to: RunMode, folder: string | null = null): Promise<CardV1> {
    const sc = scope.hsid ? this.#d.sessions.scope(scope.hsid) : null;
    const [title, ...folderFence] = scope.hsid && sc ? cardLine`Loosen run mode: session ${SHORT(scope.hsid)} (${agentText('folder', sc.cwd)}) ${from} → ${to}` : [`Loosen run mode: ${scope.hsid ? `session ${SHORT(scope.hsid)}` : `repo ${SHORT(scope.repo)}`} ${from} → ${to}`];
    const what =
      to === 'auto-work'
        ? AUTO_WORK_LOOSEN_LINE
        : to === 'auto-edits'
        ? 'auto-edits: Edit / Write / MultiEdit / NotebookEdit inside the session\'s own folder pass with no card (each logged approval.auto); Bash, network, edits outside it and gate-class paths (.claude, CLAUDE*.md, .git, package.json, …) still ask'
        : `ask: write and exec tools raise a permission card each time${this.#editRuleOf(scope.repo) ? ' (edits allowed by rule: an "edits in this repo" Always rule stands; revoke it in Rules)' : ''}`;
    return this.#d.broker.raise({
      kind: 'strictness',
      requestedBy: asker.principal!,
      ...(scope.hsid ? { hsid: scope.hsid } : {}),
      attended: true,
      detail: { op: 'mode.loosen', scope: { repo: scope.repo, hsid: scope.hsid }, from, to, connId: asker.connId },
      // Luna 8.2.4 §2, Mika M6: entering auto-work is titled by its folder's NAME (a title ellipsizes at its end, so a
      // full path lost "to auto-work"); the full path is on the scope line, which stays: the two scopes ask different consent
      lines: to === 'auto-work' ? autoWorkLoosenLines(folder, !!scope.hsid, from) : [title!, what, `scope: ${scope.hsid ? `this session only (repo ${SHORT(scope.repo)})` : 'every session of this repo that has no mode of its own'}`, ...folderFence, `Allow needs Touch ID; deny or no answer keeps ${from}`],
      flags: nameFlags(...(to === 'auto-work' ? [folder ?? ''] : sc ? [sc.cwd] : [])),
      decisions: ['allow', 'deny'],
      timeoutMs: this.#d.timeoutMs ?? LOOSEN_TIMEOUT_MS,
      effect: async (decision, ctx) => {
        if (decision !== 'allow') return;
        const level = this.#level(scope.repo);
        const ceiling = ceilingOf(level);
        if (MODE_RANK[to] > MODE_RANK[ceiling]) throw this.#overCeiling(to, ceiling, level); // the level rose while the card waited
        const cur = scope.hsid ? this.view(scope.hsid, scope.repo).chosen : this.#repoMode(scope.repo, null).mode;
        // Aegis L1 (TD-2026-10-20-086 F6): record the presence that really carried the allow (a standing grant's id, else fresh)
        // S4 (TD-2026-11-29-496 (2)): or a click (Touch ID off, the founder kept run-mode loosening on the click list)
        const presence = typeof ctx.presence === 'string' && ctx.presence.startsWith('standing:') ? (ctx.presence as `standing:${string}`) : ctx.presence === 'click' ? 'click' : 'fresh';
        await this.#d.broker.modeSet({ scope, from: cur, to, by: { principal: asker.principal!, connId: ctx.connId }, presence }, { connId: ctx.connId, ...(scope.hsid ? { session: scope.hsid } : {}) });
        this.#d.book().apply(scope, to);
        this.#changed();
      },
    });
  }

  /** status.runModes (human class): the default, whether strictness is built, every set repo and every live session. */
  status(): Record<string, unknown> {
    const live = this.#d.sessions.live();
    let configDefault: RunMode | null = null;
    try {
      configDefault = this.#d.configDefault?.() ?? null;
    } catch {
      configDefault = null;
    }
    return {
      default: DEFAULT_RUN_MODE,
      // F3: the root-signed default for repos with no mode of their own (never home, above it or /)
      configDefault,
      modes: [...RUN_MODES],
      strictness: { built: this.#d.level === undefined ? false : true, note: this.#d.level === undefined ? 'strictness levels are not wired: the ceiling permits every mode' : 'level per repo (M2.11-lite: set by the human, default L0)' },
      repos: this.#d.book().repos().map((r) => ({ repo: r.repo, ...this.repoView(r.repo) })),
      sessions: live.map((s) => {
        const v = this.view(s.hsid, s.repoKey);
        // Aegis H1: only where the ceiling allows auto-edits does a repo-edits rule apply, so only there does the chip say so
        const rule = v.effective === 'ask' && MODE_RANK[v.ceiling] >= MODE_RANK['auto-edits'] ? this.#editRuleOf(s.repoKey) : null;
        let tainted: { cause: string; at: string } | null = null;
        try {
          tainted = this.#d.taintOf?.(s.hsid) ?? null;
        } catch {
          tainted = null;
        }
        let outside: Record<string, unknown> | null = null;
        try {
          outside = tainted ? (this.#d.outsideOf?.(s.hsid) ?? null) : null;
        } catch {
          outside = null;
        }
        let unasked: { ran: number; refused: number } | null = null;
        try {
          unasked = this.#d.unaskedOf?.(s.hsid) ?? null;
        } catch {
          unasked = null;
        }
        return { hsid: s.hsid, repo: s.repoKey, cwd: s.cwd, ...v, autoWorkOff: this.autoWorkOff(s.cwd, v.ceiling), ...(rule ? { editsByRule: rule } : {}), ...(tainted ? { tainted } : {}), ...(outside ? { outside } : {}), ...(unasked ? { unasked: { ran: unasked.ran, refused: unasked.refused } } : {}), ...(this.#pendingFor(s.repoKey, s.hsid) ? { pendingCardId: this.#pendingFor(s.repoKey, s.hsid) } : {}) };
      }),
    };
  }

  /** an unreadable rule source shows no rule (display only: matching is the supervisor's) */
  #editRuleOf(repo: string): string | null {
    try {
      return this.#d.editRule?.(repo) ?? null;
    } catch {
      return null;
    }
  }

  #pendingFor(repo: string, hsid: string): string | null {
    const p = this.#pending.get(`${repo}|${hsid}`);
    return p && this.#d.broker.card(p.cardId)?.state === 'pending' ? p.cardId : null;
  }
}
