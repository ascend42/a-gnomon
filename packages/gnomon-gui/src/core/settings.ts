/**
 * @symbol #gui-settings
 *
 * #gui-settings: the theme choice and the Settings sheet (the Gnomon menu, ⌘, and the palette's "Settings…"). PURE.
 * The founder's UI-first rule: every setting the GUI already has gets a guided control here; nothing is new to the
 * kernel. The sheet only gathers what exists.
 *
 *   - Every actionable control names an EXISTING GUI command id (core/commands.ts GUI_COMMANDS) that the page
 *     runs through its one `run()` path, or the standing-grant Revoke (core/standing.ts revokeRequest). The
 *     closed list is SETTINGS_RUNS; test/settings.test.ts proves every control is in it. No new kernel verb.
 *   - Kernel-owned values (the mode ceiling, the cached unlock and its bounds, the connection, the bundle pin, the
 *     rung in force) render READ-ONLY with a `how` line: how to change it, never a terminal-only path.
 *   - The Layout rows are the presets and the pane toggles only: a kernel-owned region (the voice pill, the
 *     extension-risk badge, the connection readout, the mode control, the status line) is never a row here.
 *   - Theme and in-app motion persist per device: the kernel holds them (#config-prefs, core/prefs.ts); THEME_KEY /
 *     MOTION_KEY are the legacy localStorage keys, now the same-origin cache (and the whole store on an older kernel).
 *   - The cached unlock has no status field today, so its state is folded from the kernel-signed rows the page
 *     already reads (`approval.unlock`, `approval.unlock.dropped`, `daemon.start`), read-only.
 */
import { clickApprovalRows, clickApprovalsOf } from './click-approvals.js';
import type { FolderFieldView } from './folder-field.js';
import { CLIENT_API_ID, type VoicePreset } from '@a-company/gnomon-contracts';
import { GUI_COMMANDS, PRESETS, WORKSHOP_PLACES, resolveMotion, resolveTheme, type Layout, type ThemeChoice } from './commands.js';
import { autoWorkStepOff, defaultScope, MODE_HELP, planFor, RUN_MODES, type AutoWorkOffer, type SessionModeView } from './modes.js';
import { cutFolder, folderMapOf, folderName, isKernelPrincipal, OFFER_LEAD, standingStatusOf, todaysGrantCovers, todaysGrantOf } from './standing.js';
import { clientBusy, clientOf } from './voice-client.js';
import { canAttach, voiceStatusOf } from './voice.js';
import { rungOf, RUNG_NAME } from './voice-ladder.js';
import { emptyLocalUi, localSection, type LocalUi } from './local-model.js';
import type { RulesBlockView } from './rules.js';
import type { MiniDoc, MiniEl } from './render.js';
import { emptyMcpUi, mcpSection, type McpUi } from './mcp-servers.js';
import { keptRows, type KeptUi } from './tools-drawer.js';

export const THEME_KEY = 'gnomon.gui.theme';
export const MOTION_KEY = 'gnomon.gui.motion';
export const THEME_CHOICES: readonly ThemeChoice[] = Object.freeze(['day', 'night', 'auto'] as const);

/** A stored theme choice; anything else (nothing stored, a private window, a stale value) is auto. */
export function parseTheme(v: string | null | undefined): ThemeChoice {
  return v === 'day' || v === 'night' || v === 'auto' ? v : 'auto';
}
export function parseMotion(v: string | null | undefined): 'reduce' | 'system' {
  return v === 'reduce' ? 'reduce' : 'system';
}

export interface ThemeSwitchEntry {
  choice: ThemeChoice;
  run: string;
  glyph: string;
  label: string;
  current: boolean;
  title: string;
}

/** The Day / Night / Auto choice (the Gnomon menu's theme row, the sheet): which is chosen, and what auto resolves to now. */
export function themeSwitchEntries(choice: ThemeChoice, prefersDark: boolean): ThemeSwitchEntry[] {
  const now = resolveTheme('auto', prefersDark);
  return [
    { choice: 'day', run: 'theme.day', glyph: '☀', label: 'Day', current: choice === 'day', title: 'Day: papercraft, whatever the Mac is set to' },
    { choice: 'night', run: 'theme.night', glyph: '☾', label: 'Night', current: choice === 'night', title: 'Night: phosphor, whatever the Mac is set to' },
    { choice: 'auto', run: 'theme.auto', glyph: '◐', label: 'Auto', current: choice === 'auto', title: `Auto: follow the Mac's appearance (${now} now)` },
  ];
}

/* ── the sheet's model ───────────────────────────────────────────── */

export interface SettingOption {
  run: string;
  label: string;
  current: boolean;
  disabled?: boolean;
  note?: string;
}
/**
 * A key of a row kind with its own press path (component settings-form: form and request rows). `act` names the press
 * (ui/settings-sheet.ts data-lm-act); it never runs through SETTINGS_RUNS.
 */
export interface FormKey {
  act: string;
  label: string;
  pri?: boolean;
  quiet?: boolean;
  disabled?: boolean;
  busy?: boolean;
  /** aria-expanded on a key that opens a form under its row */
  expanded?: boolean;
  /** a seg option's value */
  value?: string;
  title?: string;
  /** the submit key of a form */
  submit?: boolean;
  /** C5'b: aria-disabled (it keeps its focus and its place in the Tab order; its press path ignores it) */
  ariaDisabled?: boolean;
  /** C6'b1: a toggle key's aria-pressed (Pin / Unpin) */
  pressed?: boolean;
  /** C6'b1: the id of the visible line that says why the key is aria-disabled (aria-describedby; never a tooltip only) */
  describedBy?: string;
}
/** A result line (role=status, or alert when it fails): the outcome word in 600, then the rest. */
export interface ResultView {
  lead?: string;
  text: string;
  fail?: boolean;
}
/** One field of a settings-form: label over control over note (or the ✕ error that replaces the note). */
export type FieldView =
  | { kind: 'seg'; name: string; label: string; options: FormKey[]; note: string }
  | { kind: 'text'; name: string; label: string; value: string; width: 'w-addr' | 'w-model' | 'w-name' | 'w-path'; note: string; error?: string; placeholder?: string }
  | { kind: 'value'; name: string; label: string; value: string }
  /** #gui-folder-field compact (the Local model runner): chosen, not typed (rule paths-are-chosen) */
  | { kind: 'folder'; name: string; label: string; view: FolderFieldView; note: string };
export interface FormView {
  /** the form's accessible name ("Set up a local model" | "Change the local model") */
  label: string;
  lead: string;
  result?: ResultView;
  fields: FieldView[];
  advanced: { open: boolean; label: string; fields: FieldView[] };
  /** the "changes:" line of a change */
  changes?: string;
  keys: FormKey[];
  /** why the submit key is disabled, beside it ("no change") */
  whyOff?: string;
  foot: string;
}
export type SettingRow =
  | { kind: 'choice'; id: string; label: string; options: SettingOption[]; note?: string }
  | { kind: 'toggle'; id: string; label: string; run: string; on: boolean; note?: string }
  | { kind: 'action'; id: string; label: string; run: string; note?: string }
  // luna 825: today's grant is ONE over every live grant; Revoke ends all of them (one request per id)
  | { kind: 'revoke'; id: string; label: string; grantIds: string[]; note?: string }
  // `how` may be '' (no how line); mark (✓ ✕ ?) leads the value in 600; grp starts a group by space; live = polite
  | { kind: 'readonly'; id: string; label: string; value: string; how: string; howId?: string; slot?: string; mark?: string; grp?: boolean; live?: boolean; keys?: FormKey[]; title?: string; chip?: { text: string; ink?: boolean } }
  // component settings-form (session 2026-10-22-gnomon-local-model): closed = its keys; open = the form
  | { kind: 'form'; id: string; label: string; keys: FormKey[]; form?: FormView; confirm?: { label: string; text: string; keys: FormKey[]; lines?: string[]; list?: string[]; after?: string[]; result?: ResultView }; result?: ResultView }
  | { kind: 'request'; id: string; label: string; chip: string; line: string; keys: FormKey[]; how: string }
  | { kind: 'term'; id: string; text: string; code: string }
  // #gui-rules-view (8.0:rules-view): the Rules block (rule-row + rules-save-bar); its keys have their own press path
  | { kind: 'rules'; id: string; view: RulesBlockView }
  // #gui-connected-apps: rows its own panel draws (ui/apps-panel.ts); its `app:` keys have their own press path
  | { kind: 'drawn'; id: string; draw: (doc: MiniDoc) => MiniEl[] };

export type SectionId = 'appearance' | 'layout' | 'voice' | 'local-model' | 'mcp-servers' | 'connected-apps' | 'permissions' | 'rules' | 'about';
export interface SettingsSection {
  id: SectionId;
  title: string;
  rows: SettingRow[];
  /** a section the kernel owns says so once in its heading ("· kernel-owned"); its rows drop the per-row suffix */
  owner?: string;
  intro?: string;
  /** C5'b: the section's one persistent polite line (aria-live; empty when idle; the sheet keeps its node across repaints) */
  live?: string;
}

/** The run ids a Settings control may name: existing GUI commands only (plus the standing Revoke, a kind of its own). */
export const SETTINGS_RUNS: ReadonlySet<string> = new Set(
  GUI_COMMANDS.map((c) => c.id).filter(
    (id) =>
      id.startsWith('theme.') ||
      id.startsWith('motion.') ||
      id.startsWith('layout.') ||
      id === 'pane.sessions.toggle' ||
      id === 'pane.stack.toggle' ||
      id === 'pane.workshop.toggle' ||
      id.startsWith('workshop.') ||
      id.startsWith('mode.repo.') ||
      id === 'voice.client.start' ||
      id === 'voice.client.stop' ||
      id === 'voice.settings.open' ||
      id.startsWith('approvals.'),
  ),
);

/** The cached unlock as this page last saw it logged (kernel rows only). */
export interface UnlockSeen {
  state: 'none' | 'open' | 'ended';
  at: string | null;
  reason: string | null;
}

/**
 * Fold the kernel feed's unlock rows (oldest first): `approval.unlock` opens, `approval.unlock.dropped` ends,
 * `daemon.start` clears (a new kernel holds no unlock). Only kernel-principal rows for this connection or this
 * device (scope 'device') count; anything else is ignored. Never a guess of "unlocked" from anything else.
 */
export function unlockSeenOf(rows: Iterable<{ kind: string; at?: string; principal?: string; payload?: unknown }>, connId: string | null, kernel?: string | null): UnlockSeen {
  let out: UnlockSeen = { state: 'none', at: null, reason: null };
  for (const r of rows) {
    if (r.kind === 'daemon.start') {
      out = { state: 'none', at: null, reason: null };
      continue;
    }
    if (r.kind !== 'approval.unlock' && r.kind !== 'approval.unlock.dropped') continue;
    if (!isKernelPrincipal(r.principal, kernel)) continue; // Aegis L1: the connected home's kernel only
    const p = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : {};
    if (!(p.scope === 'device' || (connId !== null && p.connId === connId))) continue;
    out = r.kind === 'approval.unlock' ? { state: 'open', at: r.at ?? null, reason: null } : { state: 'ended', at: r.at ?? null, reason: typeof p.reason === 'string' ? p.reason : null };
  }
  return out;
}

/** The bounds the kernel enforces on a cached unlock (unlock.ts, F4/F5): shown as text, never configurable here. */
export const UNLOCK_BOUNDS_TEXT = 'It ends when the screen locks, the Mac sleeps or you switch user, and at the latest after 12 h or 512 signatures (an older Touch ID helper ends it sooner: 15 min idle, 60 min, 64).';

export interface SettingsInput {
  /** #gui-connected-apps: the section and the focused folder's rows, drawn by ui/apps-panel.ts */
  apps?: { section: SettingsSection; folder: SettingRow | null };
  theme: ThemeChoice;
  motion: 'reduce' | 'system';
  prefersDark: boolean;
  prefersReduced: boolean;
  layout: Layout;
  status: Record<string, unknown> | null;
  /** the focused session's run mode (status.runModes), or null */
  mode: SessionModeView | null;
  /** #wrapper-identity (Luna 8.2.4 §5): the latest wrapper.identity{why}, or null */
  identityWhy?: string | null;
  /** 8.2.4: whether auto-work is offered here (modes.ts autoWorkOffer; absent ⇒ hidden, as in the run mode menu) */
  autoWork?: AutoWorkOffer;
  /** the page's voice preset (core/voice-presets.ts), for the rung readout on an older kernel; absent = dictate */
  voicePreset?: VoicePreset;
  /** #gui-model-picker: the focused session's model text (core/model-picker.ts sessionModelText); absent = no row */
  sessionModel?: string;
  /** this page's connection, or null when not connected */
  connection: { principal: string; connId: string; surface: string; clientApiDrift: boolean } | null;
  gui: { name: string; version: string };
  unlock: UnlockSeen;
  /** a clock for "until 18:00" (tests pass a fixed formatter) */
  time?: (iso: string) => string;
  /** #gui-local-model: the Local model section's transient state (ui/local-model.ts) and the loops that use it */
  local?: { ui: LocalUi; loopsUsing: readonly string[] };
  /** #gui-rules-view: the Rules block's view (core/rules.ts rulesBlock); absent = the block is not shown */
  rules?: RulesBlockView;
  /** #gui-mcp-servers: the MCP servers section's transient state (ui/mcp-servers.ts) and the focused session */
  mcp?: { ui: McpUi; hsid: string | null };
  /** #gui-capability-browser (C6'b1): the ended sessions that keep working memory (Local model › Kept memory) */
  kept?: KeptUi;
}

/** C6'b1: Local model gets "Kept memory · N sessions" (each with Open and Delete) before its terminal line. */
function withKept(sec: SettingsSection, kept: KeptUi | undefined): SettingsSection {
  const rows = kept ? keptRows(kept) : [];
  if (!rows.length) return sec;
  const at = sec.rows.findIndex((r) => r.id === 'local-term');
  return { ...sec, rows: at < 0 ? [...sec.rows, ...rows] : [...sec.rows.slice(0, at), ...rows, ...sec.rows.slice(at)] };
}

const short = (s: string, n = 12): string => (s.length > n + 4 ? `${s.slice(0, n)}…${s.slice(-4)}` : s);
const timeOf = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

/**
 * G14 (luna 825): Settings › Today's grant, off: how it is offered, and where auto-work is asked for (never here).
 * `<folder>` is the focused session's folder name, else `a folder`.
 */
export const TODAYS_GRANT_HOW = (cwd: string | null): string => `Offered as “${OFFER_LEAD}” at the first card of the day that needs your password. Auto-work is in it only when you ask: “Also auto-work in ${cwd ? cutFolder(folderName(cwd)) : 'a folder'}” on that offer, or run mode ▾ › auto-work with today’s grant.`;

export function settingsModel(i: SettingsInput): SettingsSection[] {
  const fmt = i.time ?? timeOf;
  const s = i.status;
  const look = resolveTheme(i.theme, i.prefersDark);
  const appearance: SettingRow[] = [
    {
      kind: 'choice',
      id: 'theme',
      label: 'Theme',
      options: themeSwitchEntries(i.theme, i.prefersDark).map((e) => ({ run: e.run, label: e.label, current: e.current, note: e.title })),
      note: `showing ${look === 'day' ? 'day (papercraft)' : 'night (phosphor)'}${i.theme === 'auto' ? `: the Mac is in ${i.prefersDark ? 'dark' : 'light'} mode` : ''} · kept by Gnomon for this Mac`,
    },
    {
      kind: 'choice',
      id: 'motion',
      label: 'Motion',
      options: [
        { run: 'motion.system', label: 'Follow the Mac', current: i.motion === 'system' },
        { run: 'motion.reduce', label: 'Reduce', current: i.motion === 'reduce' },
      ],
      note: resolveMotion(i.motion, i.prefersReduced) === 'reduced' ? `reduced${i.motion === 'system' ? ' (the Mac asks for it)' : ''}: stamps and fades are instant` : 'full: cards stamp and fade out',
    },
    {
      kind: 'choice',
      id: 'workshop-place',
      label: 'Workshop placement',
      options: WORKSHOP_PLACES.map((p) => ({ run: `workshop.${p}`, label: p === 'footer' ? 'Footer strip' : p === 'right' ? 'Right column' : 'Left column', current: i.layout.visible.workshop && i.layout.workshop === p })),
      note: i.layout.visible.workshop ? 'under 900 px wide it is always the footer' : 'hidden now: a placement shows it again',
    },
  ];

  const layout: SettingRow[] = [
    {
      kind: 'choice',
      id: 'preset',
      label: 'Preset',
      options: Object.keys(PRESETS).map((n) => ({ run: `layout.${n}`, label: n === 'desk' ? 'Desk' : n === 'focus' ? 'Focus' : n === 'decide' ? 'Decide' : n, current: i.layout.name === n, note: n === 'desk' ? 'sessions · chat · stack' : n === 'focus' ? 'the chat only' : 'the stack wide' })),
      note: i.layout.name === 'custom' ? 'custom: you changed a pane' : 'kept by Gnomon for this Mac',
    },
    { kind: 'toggle', id: 'pane-sessions', label: 'Sessions pane', run: 'pane.sessions.toggle', on: i.layout.visible.sessions },
    { kind: 'toggle', id: 'pane-stack', label: 'Decision stack', run: 'pane.stack.toggle', on: i.layout.visible.stack },
    { kind: 'toggle', id: 'pane-workshop', label: 'Workshop', run: 'pane.workshop.toggle', on: i.layout.visible.workshop },
    { kind: 'readonly', id: 'kernel-regions', label: 'Always shown', value: 'the voice pill, the run-mode control, the connection readout, the browser risk chip (and the chat itself)', how: 'Kernel-owned: no preset, pane switch or mod can hide them; the chat is the page itself.' },
  ];

  const voice: SettingRow[] = [];
  const human = canAttach(s);
  const c = clientOf(s);
  const v = voiceStatusOf(s);
  if (!s) voice.push({ kind: 'readonly', id: 'voice-app', label: 'Voice app', value: 'not connected', how: 'Reconnect (⌘K, then “Reconnect”) to see and change voice.' });
  else if (!human || !c.known) voice.push({ kind: 'readonly', id: 'voice-app', label: 'Voice app', value: !human ? 'not offered on this connection' : 'this kernel does not report a voice app', how: !human ? 'Only the Gnomon window you opened yourself controls voice.' : 'Update Gnomon to a build with voice; nothing to set here until then.' });
  else {
    const phase = c.phase === 'running' ? 'running' : c.phase === 'crashed' ? `stopped after a crash${c.backoff ? ' (restarting)' : ''}` : c.phase === 'unavailable' ? `unavailable${c.unavailable ? `: ${c.unavailable}` : ''}` : c.phase === 'idle' ? 'not running' : c.phase;
    voice.push(
      clientBusy(c)
        ? { kind: 'action', id: 'voice-app', label: `Voice app · ${phase}`, run: 'voice.client.stop', note: 'Stop voice: quit the voice app; the mic closes' }
        : c.phase === 'unavailable'
          ? { kind: 'readonly', id: 'voice-app', label: 'Voice app', value: phase, how: 'The voice app cannot run on this Mac as installed; the mic pill says why.' }
          : { kind: 'action', id: 'voice-app', label: `Voice app · ${phase}`, run: 'voice.client.start', note: c.phase === 'crashed' ? 'Restart voice' : 'Start voice' },
    );
    // Atelier 2026-10-21 (#gui-voice-settings, Luna #2): everything voice configures lives in ONE Voice settings sheet;
    // General Settings only starts/stops the voice app, links the sheet and reads out the rung in force
    voice.push({ kind: 'action', id: 'voice-settings', label: 'Your voice, send word, keys, listening, timing, risk', run: 'voice.settings.open', note: 'Voice settings…' });
  }
  if (s && human) {
    const rung = rungOf(v, i.voicePreset ?? 'dictate');
    voice.push({ kind: 'readonly', id: 'voice-rung', label: 'Voice', value: rung === 'off' ? `${RUNG_NAME.off}: no session has the mic` : `${RUNG_NAME[rung]} on ${v.hsid ? v.hsid.slice(-10) : 'a session'}`, how: 'Chosen live from the voice pill in the header (Off, Talk, Dictate, Send word, Pieces).' });
  }

  const permissions: SettingRow[] = [];
  const m = i.mode;
  if (!m) permissions.push({ kind: 'readonly', id: 'folder-mode', label: 'Folder run mode', value: 'no live session focused', how: 'Open or focus a session on the left: its folder’s run mode shows here and in the chat header (mode ▾).' });
  else if (!m.repo) permissions.push({ kind: 'readonly', id: 'folder-mode', label: 'Run mode', value: `${m.chosen} (this session; it has no folder)`, how: 'Change it from the chat header’s mode ▾ or ⇧Tab in the composer.' });
  else {
    const own = defaultScope(m) === 'session';
    permissions.push({
      kind: 'choice',
      id: 'folder-mode',
      label: `Run mode · this folder (${short(m.repo, 16)})`,
      // 8.2.4 (Luna §2, T3): auto-work as the run mode menu shows it: hidden unless offered, disabled with its reason
      options: RUN_MODES.filter((mode) => mode !== 'auto-work' || (i.autoWork ?? { kind: 'hidden' }).kind !== 'hidden' || m.repoMode === 'auto-work').map((mode) => {
        const p = planFor(m, mode, 'repo');
        const off = mode === 'auto-work' && p.kind !== 'same' ? (i.autoWork?.kind === 'disabled' ? i.autoWork.note : autoWorkStepOff(m.repoMode)) : null;
        return { run: `mode.repo.${mode}`, label: mode, current: p.kind === 'same', disabled: off !== null || p.kind === 'blocked', note: off ?? (p.kind === 'blocked' ? p.reason : p.kind === 'loosen' ? `${MODE_HELP[mode]} · needs Touch ID` : MODE_HELP[mode]) };
      }),
      note: own ? `this session runs its own mode (${m.chosen}); the folder’s applies to new sessions here` : `new sessions in this folder start in it${m.source === 'config' ? ' · now the signed default' : ''}`,
    });
    permissions.push({ kind: 'readonly', id: 'mode-ceiling', label: 'Mode ceiling', value: `${m.ceiling}${m.level ? ` at ${m.level}` : ''}`, how: 'Kernel-owned (§3.4 strictness): strictness levels are not built yet, so the ceiling allows all three modes. A choice above it shows disabled with its reason.' });
  }
  // #gui-connected-apps, screen G: the folder's own two switches, straight under its run mode
  const folderMode = permissions.findIndex((r) => r.id === 'folder-mode');
  if (i.apps?.folder && m?.repo) permissions.splice(folderMode + 1, 0, i.apps.folder);
  if (i.sessionModel !== undefined) {
    // #gui-model-picker: read-only here (the slot repaints live); the switch is the chat header's model ▾
    permissions.push({ kind: 'readonly', id: 'session-model', label: 'Session model', value: i.sessionModel, how: 'Switch it from the chat header’s model ▾: the conversation continues, the prompt cache restarts. Claude Code checks the model; a running turn finishes first.', slot: 'session-model' });
  }
  const st = standingStatusOf(s);
  // content.todays_grant (luna 825): ONE "Today's grant" over every live grant: the union of what they cover, uses
  // summed, the earliest end, Revoke ends all; folders are named (status.runModes.sessions[]), never repo keys
  const g = todaysGrantOf(st);
  const folders = folderMapOf(s);
  if (!st.built) permissions.push({ kind: 'readonly', id: 'standing', label: 'Today’s grant', value: 'not offered by this kernel', how: 'Each decision asks on its own; nothing to set.' });
  else if (g)
    permissions.push({
      kind: 'revoke',
      id: 'standing',
      label: `Today’s grant · on · ${g.uses} use${g.uses === 1 ? '' : 's'} · until ${fmt(g.expiresAt)} or the screen locks`,
      grantIds: g.grantIds,
      note: `covers: ${todaysGrantCovers(g, folders).join('; ')}`, // Mika 825: each repo tuple names its folder
    });
  else permissions.push({ kind: 'readonly', id: 'standing', label: 'Today’s grant', value: st.pendingCardId ? 'waiting on its card in the stack' : 'off', how: st.pendingCardId ? 'Decide its grant card in the stack.' : TODAYS_GRANT_HOW(i.mode?.cwd ?? null) });
  // S4 (#gui-click-approvals): the Touch ID switch and this launch's click unlock (status.clickApprovals only)
  permissions.push(...clickApprovalRows(clickApprovalsOf(s, i.identityWhy ?? null)));
  const u = i.unlock;
  permissions.push({
    kind: 'readonly',
    id: 'unlock',
    label: 'Touch ID unlock',
    value: u.state === 'open' ? `active since ${u.at ? fmt(u.at) : 'this login'}, until the screen locks` : u.state === 'ended' ? `ended${u.at ? ` ${fmt(u.at)}` : ''}${u.reason ? ` (${u.reason})` : ''}` : 'no unlock seen since this page connected', // Aegis M1: never a claim about the next card
    how: `Kernel-owned. ${UNLOCK_BOUNDS_TEXT} Lock the screen to end it now.`,
  });

  const web = s && typeof s.web === 'object' && s.web ? (s.web as Record<string, unknown>) : null;
  const kApi = s && typeof s.clientApiId === 'string' ? s.clientApiId : null;
  const about: SettingRow[] = [
    { kind: 'readonly', id: 'build', label: 'GUI build', value: `${i.gui.name} ${i.gui.version}${web && typeof web.bundleHash === 'string' ? ` · bundle ${short(web.bundleHash, 15)}` : ''}`, how: 'The kernel serves this bundle pinned by its hash; a Gnomon update brings a new one.' },
    { kind: 'readonly', id: 'client-api', label: 'clientApiId', value: `${short(CLIENT_API_ID, 15)}${kApi && kApi !== CLIENT_API_ID ? ` · the kernel speaks ${short(kApi, 15)}` : ''}`, how: kApi && kApi !== CLIENT_API_ID ? 'The kernel and this page differ (additive drift): restarting Gnomon reloads the matching page.' : 'This page and the kernel agree.' },
    i.connection
      ? { kind: 'readonly', id: 'connection', label: 'Kernel connection', value: `${i.connection.principal} · ${i.connection.connId.slice(-8)} · ${i.connection.surface === 'wrapper' ? 'Gnomon.app' : 'browser'}${s && typeof s.kernelKeyId === 'string' ? ` · key ${short(s.kernelKeyId, 10)}` : ''}`, how: 'Kernel-owned. It ends when this window closes; Reconnect (⌘K) asks for your presence.' }
      : { kind: 'readonly', id: 'connection', label: 'Kernel connection', value: 'not connected', how: 'Use the Reconnect button on the page (or ⌘K, then “Reconnect”).' },
  ];

  return [
    { id: 'appearance', title: 'Appearance', rows: appearance },
    { id: 'layout', title: 'Layout', rows: layout },
    { id: 'voice', title: 'Voice', rows: voice },
    // #gui-local-model (session 2026-10-22-gnomon-local-model): between Voice and Permissions, kernel-owned
    withKept(localSection({ status: s, ui: i.local?.ui ?? emptyLocalUi(), loopsUsing: i.local?.loopsUsing ?? [], time: fmt }), i.kept),
    // #gui-mcp-servers (T-2026-10-23-003): the human's own MCP servers and the first-party Paradigm MCP, kernel-owned
    mcpSection({ status: s, ui: i.mcp?.ui ?? emptyMcpUi(), hsid: i.mcp?.hsid ?? null }),
    // #gui-connected-apps: which other apps may see the sessions, and what they get
    ...(i.apps ? [i.apps.section] : []),
    { id: 'permissions', title: 'Permissions', rows: permissions },
    // #gui-rules-view (Mika C1): Settings › Permissions › Rules, its own focusable heading for "Rules…" and the mode menu
    ...(i.rules ? [{ id: 'rules' as const, title: 'Permissions › Rules', owner: '· kernel-owned', intro: 'Every Always rule: what it allows, where and since when. Turn one off for a time, back on, or remove it; changes wait for one Save.', rows: [{ kind: 'rules' as const, id: 'rules', view: i.rules }] }] : []),
    { id: 'about', title: 'About', rows: about },
  ];
}
