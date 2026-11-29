/**
 * @symbol #gui-mods-panel
 *
 * #gui-mods-panel, the DOM side (the model is core/mods.ts). The sheet and its header key are created here (no
 * index.html change): the `Mods` key sits before the ⚙ Settings key, the sheet reuses the Settings sheet's overlay
 * and section styles. It opens from that key, from the ⌘K palette ("Mods…", `mods.open`) and from the Workshop
 * footer when the Workshop is not installed.
 *
 *   - Every key press must be a trusted user event (G-GUI-04): a script-made click changes nothing.
 *   - Every key sends ONE request through `requestMod` (log.append{kind:'request.mod.*'}); while it is in flight the
 *     key is busy (aria-busy, disabled), then the row shows what happened in words: the kernel's note on success, the
 *     refusal (code, reason, message, next steps) on failure. Nothing fails silently.
 *   - "Decide" on a pending card scrolls the stack to that card and focuses its default key (never decides).
 *   - Esc closes the sheet and focus returns to where it was.
 *   - #gui-folder-field (TD-2026-10-23-162, rule paths-are-chosen): Add from folder is the compact folder field (the
 *     kernel checks it holds gnomon-manifest.json; Add is disabled, with its reason, until it does) and Configure's
 *     command is the file variant (Choose file…; the kernel checks it is an executable file). No placeholder paths.
 *   - #gui-mod-setup (8.2 fixes item 1): a needs-config mod's main key is "Set up from your Claude Code config" (one
 *     request.mod.setup; the card in the stack is the review) with a quiet "Review first" beside it, which opens the
 *     form filled from the kernel's row (names only; a value the person types is the only value the GUI sends). A
 *     banner at the top sends every one-press mod on one grouped card.
 */
import { RpcError, type GnomonClient, type ShownRefusal } from '../core/client.js';
import { approveRequest, bannerKey, bannerText, configRequest, configurable, deskText, failureWords, folderPathError, installRequest, linkRequest, mcpText, modsViewOf, offerFacts, oneTapOffer, projectRowText, quoteArgs, pauseRequest, resultText, reviewOffers, setupBanner, SETUP_COPY, setupRequest, startRequest, stateText, uninstallRequest, type ConfigForm, type InstalledMod, type ModPending, type ModRequest, type ModsView } from '../core/mods.js';
import { h, type MiniDoc, type MiniEl } from '../core/render.js';
import { FolderField, fieldView, type FolderFieldView } from '../core/folder-field.js';
import { focusFolder, folderFieldEl, routeFolderPress } from './folder-field.js';
import type { StackCard } from '../core/store.js';

export interface ModsDeps {
  client: () => GnomonClient | null;
  status: () => unknown;
  cards: () => Iterable<StackCard>;
  refreshStatus: () => Promise<void>;
  focusCard: (cardId: string) => void;
}

export interface ModsPanel {
  /** Mika A4: with a mod name, the sheet scrolls to that row and focuses it */
  open(mod?: string): void;
  close(): void;
  isOpen(): boolean;
  repaint(): void;
}

/** What one request came to, in words (shown in its row). */
export interface ModResult {
  text: string;
  fail: boolean;
}

function refusalLine(r: ShownRefusal): string {
  return `${r.code}${r.reason ? ` ${r.reason}` : ''}: ${r.message}${r.next.length ? ` · next: ${r.next.join(' · ')}` : ''}`;
}

/** Send one mod request; never throws: the result is always words for the row (or the Workshop footer). */
export async function requestMod(client: GnomonClient | null, req: ModRequest): Promise<ModResult> {
  if (!client) return { text: 'not connected: nothing was sent', fail: true };
  try {
    return { text: resultText(req.kind, await client.call('log.append', req)), fail: false };
  } catch (err) {
    return { text: err instanceof RpcError ? refusalLine(err.refusal) : `the request was not sent (${err instanceof Error ? err.message.slice(0, 120) : 'failed'})`, fail: true };
  }
}

/** The panel's transient state (busy keys, results, the open Configure form, the folder field). */
export interface ModsUi {
  busy: ReadonlySet<string>;
  results: ReadonlyMap<string, ModResult>;
  configOpen: string | null;
  configError: string | null;
  /** Add from folder: the compact folder field as drawn, and why Add is disabled (null: enabled) */
  addView: FolderFieldView;
  addWhy: string | null;
  /** Configure: the command as the file variant of the folder field */
  cmdView: FolderFieldView;
  /** #gui-mod-setup: the mod whose "Review first" form is open, and the candidate picked in it */
  reviewOpen?: string | null;
  reviewPick?: string | null;
}

const blankView = (purpose: 'mod' | 'command'): FolderFieldView => fieldView(new FolderField({ purpose, call: () => Promise.reject(new Error('not connected')), changed: () => undefined }), 'compact');
export const emptyUi = (): ModsUi => ({ busy: new Set(), results: new Map(), configOpen: null, configError: null, addView: blankView('mod'), addWhy: 'choose a folder first', cmdView: blankView('command') });

const key = (doc: MiniDoc, act: string, label: string, attrs: Record<string, string>, ui: ModsUi, busyKey: string): MiniEl => {
  const busy = ui.busy.has(busyKey);
  const b = h(doc, 'button', { class: 'key', type: 'button', 'data-mod-act': act, ...attrs, ...(busy ? { 'aria-busy': 'true', 'aria-disabled': 'true' } : {}) }, busy ? (label.endsWith('…') ? label : `${label}…`) : label);
  if (busy) (b as unknown as { disabled: boolean }).disabled = true;
  return b;
};

/** A request's result line; focusable (tabindex -1) so focus can land on it after a send (Mika A3). */
function resultEl(doc: MiniDoc, r: ModResult | undefined, at = ''): MiniEl | null {
  return r ? h(doc, 'p', { class: `meta mod-result${r.fail ? ' fail' : ''}`, role: r.fail ? 'alert' : 'status', tabindex: '-1', 'data-result-for': at }, r.text) : null;
}

const PENDING_WORDS: Record<ModPending['what'], string> = { install: 'install card waiting', update: 'update card waiting', uninstall: 'uninstall card waiting', configure: 'launch-change card waiting' };

function pendingEls(doc: MiniDoc, pending: readonly ModPending[]): MiniEl[] {
  return pending.map((p) => h(doc, 'p', { class: 'meta mod-pending' }, h(doc, 'span', { class: 'chip warn flag' }, PENDING_WORDS[p.what]), ' ', h(doc, 'button', { class: 'key quiet', type: 'button', 'data-mod-act': 'decide', 'data-card-id': p.cardId, title: 'Show this card in the decision stack (deciding takes Touch ID there)' }, 'decide in the stack')));
}

function configForm(doc: MiniDoc, m: InstalledMod, ui: ModsUi): MiniEl {
  const c = m.mcp!.configurable;
  const f = h(doc, 'div', { class: 'mod-config', role: 'group', 'aria-label': `Configure ${m.name}`, 'data-config-for': m.name });
  f.appendChild(h(doc, 'p', { class: 'meta' }, `How ${m.mcp!.server} launches today: ${m.mcp!.command}${m.mcp!.args.length ? ` ${m.mcp!.args.join(' ')}` : ''}. Leave a field empty to keep it. The change takes effect only when you allow its card.`));
  if (c.command) f.appendChild(folderFieldEl(doc, ui.cmdView, 'mod-cmd', { text: 'command (the program it runs)', cls: 'meta' }));
  if (c.args) f.appendChild(h(doc, 'label', { class: 'meta mod-field' }, 'arguments (separate with spaces; quote one that holds a space)', h(doc, 'input', { class: 'field', type: 'text', name: 'args', 'aria-label': 'arguments', maxlength: '4096' })));
  for (const e of c.env.filter((x) => !c.secret.includes(x))) f.appendChild(h(doc, 'label', { class: 'meta mod-field' }, `env ${e}`, h(doc, 'input', { class: 'field', type: 'text', name: `env:${e}`, 'data-env': e, 'aria-label': `env ${e}`, maxlength: '4096' })));
  if (c.secret.length) f.appendChild(h(doc, 'p', { class: 'meta' }, `${c.secret.join(', ')} hold secrets and cannot be set here until Gnomon has a secret store.`));
  if (ui.configError) f.appendChild(h(doc, 'p', { class: 'meta mod-result fail', role: 'alert' }, ui.configError));
  f.appendChild(h(doc, 'div', { class: 'mod-keys' }, key(doc, 'config-send', 'Ask for the change', { 'data-mod-name': m.name }, ui, `config:${m.name}`), h(doc, 'button', { class: 'key quiet', type: 'button', 'data-mod-act': 'config-cancel' }, 'cancel')));
  return f;
}

/** #gui-mod-setup "Review first": the kernel's row for the picked candidate, a chooser when there are several. */
function reviewForm(doc: MiniDoc, m: InstalledMod, ui: ModsUi): MiniEl {
  const offers = reviewOffers(m);
  const pick = offers.find((o) => o.declId === ui.reviewPick) ?? offers.find((o) => o.preselected) ?? offers[0]!;
  const f = h(doc, 'div', { class: 'mod-config mod-review', role: 'group', 'aria-label': `Review the setup of ${m.name}`, 'data-review-for': m.name });
  f.appendChild(h(doc, 'p', { class: 'meta' }, `${m.mcp!.server} would launch the way your Claude Code runs it. Change a field only if you want it different; nothing runs until you allow its card.`));
  if (offers.length > 1) {
    const ch = h(doc, 'div', { class: 'mod-choose', role: 'group', 'aria-label': 'which of your servers' });
    for (const o of offers) ch.appendChild(h(doc, 'button', { class: 'key quiet', type: 'button', 'aria-pressed': o.declId === pick.declId ? 'true' : 'false', 'data-mod-act': 'review-pick', 'data-mod-name': m.name, 'data-decl': o.declId }, `${o.name} · ${o.source}`));
    f.appendChild(ch);
  }
  const argsShown = m.mcp!.configurable.args;
  const facts = offerFacts(pick, argsShown);
  // Mika A6: the scope note first, in warn ink
  if (facts.scope) f.appendChild(h(doc, 'p', { class: 'meta mod-scope-note' }, facts.scope));
  // Mika A7: source, command and env as one label/value group
  const grid = h(doc, 'div', { class: 'mod-review-facts', role: 'group', 'aria-label': 'what would be copied' });
  for (const [k, val] of facts.pairs) grid.appendChild(h(doc, 'div', { class: 'mod-fact' }, h(doc, 'span', { class: 'meta mod-fact-k' }, k), h(doc, 'span', { class: 'meta mod-fact-v' }, val)));
  f.appendChild(grid);
  for (const l of facts.notes) f.appendChild(h(doc, 'p', { class: 'meta mod-offer-line' }, l));
  // Aegis N6: quoted, so splitArgs gives the same list back (an untouched field sends nothing)
  if (argsShown) f.appendChild(h(doc, 'label', { class: 'meta mod-field mod-review-first-field' }, 'arguments (separate with spaces; quote one that holds a space)', h(doc, 'input', { class: 'field', type: 'text', name: 'review-args', 'aria-label': 'arguments', maxlength: '4096', value: quoteArgs(pick.args) })));
  for (const e of m.mcp!.configurable.env.filter((x) => !m.mcp!.configurable.secret.includes(x))) {
    const copied = pick.envNames.includes(e);
    f.appendChild(h(doc, 'label', { class: `meta mod-field${!argsShown ? ' mod-review-first-field' : ''}` }, `env ${e}`, h(doc, 'input', { class: 'field', type: 'text', name: `review-env:${e}`, 'data-env': e, 'aria-label': `env ${e}`, maxlength: '4096', ...(copied ? { placeholder: SETUP_COPY.copiedPlaceholder } : {}) })));
  }
  if (ui.configError) f.appendChild(h(doc, 'p', { class: 'meta mod-result fail', role: 'alert' }, ui.configError));
  f.appendChild(h(doc, 'div', { class: 'mod-keys' }, key(doc, 'review-send', SETUP_COPY.send, { 'data-mod-name': m.name, 'data-decl': pick.declId }, ui, `setup:${m.name}`), h(doc, 'button', { class: 'key quiet', type: 'button', 'data-mod-act': 'review-cancel', 'data-mod-name': m.name }, SETUP_COPY.cancel)));
  return f;
}

function installedEl(doc: MiniDoc, m: InstalledMod, ui: ModsUi): MiniEl {
  const row = h(doc, 'div', { class: `mod-row mod-state-${m.state}`, role: 'group', 'aria-label': m.name, 'data-mod': m.name, tabindex: '-1' });
  row.appendChild(
    h(
      doc,
      'p',
      { class: 'mod-head' },
      h(doc, 'strong', { class: 'mod-name' }, m.name),
      ` ${m.version ?? '?'} `,
      h(doc, 'span', { class: `chip mod-tier tier-${m.tier}` }, m.tier),
      m.dev ? h(doc, 'span', { class: 'chip warn mod-dev', title: 'dev-linked mod (tier local)' }, 'dev') : null,
      ' ',
      h(doc, 'span', { class: `mod-run state-${m.state}`, role: 'status' }, stateText(m)),
    ),
  );
  if (m.description) row.appendChild(h(doc, 'p', { class: 'meta mod-desc' }, m.description));
  row.appendChild(h(doc, 'p', { class: 'meta mod-facts' }, `publisher ${m.publisher} · ${m.source} · pin `, h(doc, 'code', { title: 'the pinned packageHash (prefix)' }, m.pin)));
  row.appendChild(h(doc, 'p', { class: 'meta mod-mcp' }, `MCP: ${mcpText(m)}`));
  // a repo's .mcp.json match is shown, disabled, with its reason (Aegis condition 3); never offered
  for (const o of (m.mcp?.launch === 'needs-config' ? m.mcp.setup : []).filter((x) => x.problem)) row.appendChild(h(doc, 'p', { class: 'meta mod-offer-off', 'aria-disabled': 'true' }, o.source === 'project' ? projectRowText(o.name) : `your ${o.name} server (${o.source}) can't be copied: ${o.problem}`));
  // #mod-mcp-relay: the kernel's own words for a server it refused to start (the setup card is raised again when it can be)
  if (m.mcp?.relayRefused) row.appendChild(h(doc, 'p', { class: 'meta mod-result fail', role: 'status' }, `not started: ${m.mcp.relayRefused}`));
  // T-2026-11-29-008: the kernel's cause of its last failed start ("can't write its vault folder", "exited (code 1)")
  else if (m.mcp?.relayFailed && !m.mcp.needsApproval) row.appendChild(h(doc, 'p', { class: 'meta mod-result fail', role: 'status' }, `last start: ${failureWords(m.mcp.relayFailed)}`));
  if (m.mcp?.setupSkipped) row.appendChild(h(doc, 'p', { class: 'meta mod-result fail', role: 'status' }, `the setup card skipped it: its server changed before you allowed it (card ${m.mcp.setupSkipped.cardId.slice(-6)})`));
  if (m.offers.length) row.appendChild(h(doc, 'p', { class: 'meta mod-offers' }, `offers: ${m.offers.map((o) => (o.title ? `${o.title} (${o.kind})` : o.kind)).join(' · ')}`));
  if (m.offers.length || m.desk.shown || m.desk.suppressed || m.desk.kept) row.appendChild(h(doc, 'p', { class: 'meta mod-desk', title: 'the Desk counts of gnomon desk stats' }, `Desk: ${deskText(m.desk)}`));
  for (const p of pendingEls(doc, m.pending)) row.appendChild(p);
  const keys = h(doc, 'div', { class: 'mod-keys' });
  const n = { 'data-mod-name': m.name };
  // Mika A9: the setup key first; Configure steps aside while a review is on offer
  const tap = oneTapOffer(m);
  const review = m.mcp?.launch === 'needs-config' && !m.mcp.setupPending && !m.pending.length && reviewOffers(m).length > 0;
  if (tap) keys.appendChild(key(doc, 'setup', SETUP_COPY.key, { ...n, 'data-decl': tap.declId }, ui, `setup:${m.name}`));
  // T-2026-11-29-008: a server that needs approval: one press raises its approval card (none while one waits)
  if (m.mcp?.needsApproval && !m.mcp.needsApproval.blocked && m.state !== 'paused' && !m.mcp.setupPending && !m.pending.length) keys.appendChild(key(doc, 'approve', SETUP_COPY.approve, n, ui, `approve:${m.name}`));
  if (review && ui.reviewOpen !== m.name) keys.appendChild(h(doc, 'button', { class: tap ? 'key quiet' : 'key', type: 'button', 'data-mod-act': 'review', ...n }, SETUP_COPY.review));
  if (m.state === 'paused') keys.appendChild(key(doc, 'start', 'Start', n, ui, `start:${m.name}`));
  else if (m.state !== 'error') keys.appendChild(key(doc, 'pause', 'Pause', n, ui, `pause:${m.name}`));
  if (configurable(m) && !review && ui.configOpen !== m.name) keys.appendChild(key(doc, 'configure', 'Configure', n, ui, `configure:${m.name}`));
  if (m.update && !m.pending.some((p) => p.what === 'update')) keys.appendChild(key(doc, 'update', `Update to ${m.update.version}`, { ...n, 'data-path': m.update.path }, ui, `update:${m.name}`));
  if (!m.uninstallRequested && !m.pending.some((p) => p.what === 'uninstall')) keys.appendChild(key(doc, 'uninstall', 'Uninstall', n, ui, `uninstall:${m.name}`));
  row.appendChild(keys);
  if (ui.configOpen === m.name && m.mcp) row.appendChild(configForm(doc, m, ui));
  if (ui.reviewOpen === m.name && m.mcp && reviewOffers(m).length) row.appendChild(reviewForm(doc, m, ui));
  const r = resultEl(doc, ui.results.get(m.name), m.name);
  if (r) row.appendChild(r);
  return row;
}

/** Paint the Mods sheet body (cleared first). Exported for tests over a fake document. */
export function paintMods(doc: MiniDoc, body: { firstChild: unknown; removeChild(c: unknown): unknown; appendChild(c: unknown): unknown }, v: ModsView, ui: ModsUi): void {
  while (body.firstChild) body.removeChild(body.firstChild);
  const sec = (id: string, title: string, note?: string): MiniEl => {
    const s = h(doc, 'section', { class: 'settings-sec mods-sec', 'data-section': id, 'aria-label': title }, h(doc, 'h3', { class: 'title settings-h' }, title));
    if (note) s.appendChild(h(doc, 'p', { class: 'meta' }, note));
    body.appendChild(s);
    return s;
  };
  if (v.unsupported) {
    sec('unsupported', 'Mods', 'This kernel does not list its mods to the GUI yet (it predates the Mods panel). Restart Gnomon on the new build, or use the terminal: gnomon mod list.');
    return;
  }
  if (v.error) sec('error', 'Mods', `The kernel could not read its mods: ${v.error}. The terminal form is gnomon mod list.`).setAttribute('role', 'alert');
  // #gui-mod-setup: the banner (every one-press mod on one grouped card)
  const b = setupBanner(v);
  if (b) {
    const s = h(doc, 'section', { class: 'settings-sec mods-sec mods-setup', 'data-section': 'setup', 'aria-label': 'Mod servers to set up' });
    s.appendChild(h(doc, 'p', { class: 'meta mods-setup-line', role: 'status' }, bannerText(b), ' ', b.oneTap.length ? key(doc, 'setup-all', bannerKey(b.oneTap), { 'data-items': JSON.stringify(b.oneTap) }, ui, 'setup-all') : null));
    const rb = resultEl(doc, ui.results.get('setup-all'), 'setup-all');
    if (rb) s.appendChild(rb);
    body.appendChild(s);
  }
  const inst = sec('installed', `Installed (${v.installed.length})`, v.installed.length ? undefined : 'No mod is installed yet. Install one below; the kernel raises its card in the stack and you allow it there with Touch ID.');
  for (const m of v.installed) inst.appendChild(installedEl(doc, m, ui));
  const avail = sec('available', 'Available', v.available.length ? 'First-party mods shipped with this Gnomon. Install raises the install card in the stack.' : v.catalogRoot ? 'Every first-party mod shipped with this Gnomon is installed.' : 'This kernel found no first-party mods beside it (the gnomon-mods folder). Add one from a folder below.');
  for (const a of v.available) {
    const row = h(doc, 'div', { class: 'mod-row', role: 'group', 'aria-label': a.name, 'data-mod': a.name }, h(doc, 'p', { class: 'mod-head' }, h(doc, 'strong', { class: 'mod-name' }, a.name), ` ${a.version} `, h(doc, 'span', { class: `chip mod-tier tier-${a.tier}` }, a.tier)));
    if (a.description) row.appendChild(h(doc, 'p', { class: 'meta mod-desc' }, a.description));
    for (const p of pendingEls(doc, a.pending)) row.appendChild(p);
    if (!a.pending.length) row.appendChild(h(doc, 'div', { class: 'mod-keys' }, key(doc, 'install', 'Install', { 'data-mod-name': a.name, 'data-path': a.path }, ui, `install:${a.name}`)));
    const r = resultEl(doc, ui.results.get(a.name));
    if (r) row.appendChild(r);
    avail.appendChild(row);
  }
  if (v.otherPending.length) {
    const s = sec('pending', 'Waiting on you');
    for (const p of v.otherPending) s.appendChild(h(doc, 'div', { class: 'mod-row', 'data-mod': p.name }, h(doc, 'p', { class: 'mod-head' }, h(doc, 'strong', { class: 'mod-name' }, p.name)), ...pendingEls(doc, [p])));
  }
  const add = sec('add', 'Add from folder', 'A mod you are writing or were given: the folder that holds its gnomon-manifest.json. It installs as a linked folder (tier local); edits re-pin through a card. Installing from a git URL lands later.');
  add.appendChild(folderFieldEl(doc, ui.addView, 'mod-add', { text: 'folder', cls: 'meta' }));
  const addKey = key(doc, 'link', 'Add', {}, ui, 'link');
  if (ui.addWhy !== null) (addKey as unknown as { disabled: boolean }).disabled = true;
  add.appendChild(h(doc, 'div', { class: 'mod-keys' }, addKey, ui.addWhy !== null && !ui.busy.has('link') ? h(doc, 'span', { class: 'why-off' }, ui.addWhy) : null));
  const r = resultEl(doc, ui.results.get('link'));
  if (r) add.appendChild(r);
  add.appendChild(h(doc, 'p', { class: 'meta settings-how' }, 'The terminal form of every key here: gnomon mod install | link | pause | start | uninstall | config.'));
}

/**
 * Split an arguments field on spaces, keeping "quoted" or 'quoted' runs whole. Adjacent pieces join into one arg,
 * shell-style (`"it's"'"'` is `it's"`), so every list quoteArgs writes reads back the same (T-2026-11-28-006). A quote
 * with no closing partner is a plain character.
 */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (/\s/.test(c)) {
      if (cur !== null) out.push(cur);
      cur = null;
      i++;
      continue;
    }
    const close = c === '"' || c === "'" ? s.indexOf(c, i + 1) : -1;
    if (close > i) {
      cur = (cur ?? '') + s.slice(i + 1, close);
      i = close + 1;
    } else {
      cur = (cur ?? '') + c;
      i++;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

export function mountMods(document: Document, d: ModsDeps): ModsPanel {
  // board header-5b: no header key; the sheet opens from the Gnomon menu, ⌘K → Mods… and the Workshop's Mods key
  const overlay = document.createElement('div');
  overlay.id = 'mods';
  overlay.className = 'overlay';
  overlay.hidden = true;
  const card = document.createElement('div');
  card.className = 'sheet-card settings-card mods-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'mods-title');
  const head = document.createElement('div');
  head.className = 'settings-head';
  const title = document.createElement('h2');
  title.id = 'mods-title';
  title.className = 'title';
  title.textContent = 'Mods';
  const sub = document.createElement('span');
  sub.className = 'meta';
  sub.textContent = 'every change is a card you decide in the stack';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'mods-close';
  closeBtn.className = 'key quiet';
  closeBtn.type = 'button';
  closeBtn.title = 'Close (Esc)';
  closeBtn.textContent = 'close';
  head.append(title, sub, closeBtn);
  const body = document.createElement('div');
  body.id = 'mods-body';
  body.className = 'settings-body mods-body';
  card.append(head, body);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const ui = { ...emptyUi(), reviewOpen: null, reviewPick: null } as { busy: Set<string>; results: Map<string, ModResult>; configOpen: string | null; configError: string | null; addView: FolderFieldView; addWhy: string | null; cmdView: FolderFieldView; reviewOpen: string | null; reviewPick: string | null };
  let back: HTMLElement | null = null;
  const call = (req: { kind: string; payload: Record<string, unknown> }): Promise<unknown> => {
    const c = d.client();
    return c ? c.call('log.append', req) : Promise.reject(new Error('not connected'));
  };
  // #gui-folder-field: the two chosen paths (Add from folder; Configure's command)
  const addField = new FolderField({ purpose: 'mod', call, changed: () => repaint() });
  const cmdField = new FolderField({ purpose: 'command', call, changed: () => repaint() });
  const fieldOf = (el: Element): FolderField | null => {
    const host = el.closest('[data-ff]') as HTMLElement | null;
    return host?.dataset.ff === 'mod-add' ? addField : host?.dataset.ff === 'mod-cmd' ? cmdField : null;
  };
  const repaint = (): void => {
    if (overlay.hidden) return;
    const active = document.activeElement as HTMLElement | null;
    const ffHost = active && body.contains(active) ? (active.closest('[data-ff]') as HTMLElement | null)?.dataset.ff : undefined;
    const keep = active && body.contains(active) ? { name: active.getAttribute('name'), act: active.dataset?.modAct, mod: active.dataset?.modName, row: active.dataset?.mod, result: active.dataset?.resultFor, ff: ffHost, ffAct: active.dataset?.ffAct, ffTyped: active.dataset?.ffTyped !== undefined } : null;
    ui.addView = fieldView(addField, 'compact');
    ui.addWhy = addField.whyOff();
    ui.cmdView = fieldView(cmdField, 'compact');
    paintMods(document as unknown as MiniDoc, body, modsViewOf(d.status(), d.cards()), ui);
    // keyboard: a repaint keeps focus on the same control
    if (keep?.ff) {
      const host = body.querySelector(`[data-ff="${CSS.escape(keep.ff)}"]`);
      (host?.querySelector(keep.ffTyped ? '[data-ff-typed]' : keep.ffAct ? `[data-ff-act="${CSS.escape(keep.ffAct)}"]` : '[data-ff-act]') as HTMLElement | null)?.focus();
    } else if (keep) {
      // Mika A3/A4: a focused row or result line keeps focus across a repaint too
      const sel = keep.row !== undefined ? `[data-mod="${CSS.escape(keep.row)}"]` : keep.result !== undefined ? `[data-result-for="${CSS.escape(keep.result)}"]` : keep.name ? `[name="${CSS.escape(keep.name)}"]` : keep.act ? `[data-mod-act="${CSS.escape(keep.act)}"]${keep.mod ? `[data-mod-name="${CSS.escape(keep.mod)}"]` : ''}` : null;
      const el = sel ? (body.querySelector(sel) as HTMLElement | null) : null;
      el?.focus();
    }
    for (const [id, f] of [['mod-add', addField], ['mod-cmd', cmdField]] as const) {
      const host = body.querySelector(`[data-ff="${id}"]`);
      if (host) focusFolder(host, f);
    }
  };
  const close = (): void => {
    if (overlay.hidden) return;
    overlay.hidden = true;
    addField.closed();
    cmdField.closed();
    back?.focus();
    back = null;
  };
  const focusRow = (mod: string): boolean => {
    const row = body.querySelector(`[data-mod="${CSS.escape(mod)}"]`) as HTMLElement | null;
    if (!row) return false;
    row.scrollIntoView({ block: 'center' });
    row.focus();
    return true;
  };
  const open = (mod?: string): void => {
    back = document.activeElement as HTMLElement | null;
    addField.setStatus(d.status());
    cmdField.setStatus(d.status());
    overlay.hidden = false;
    repaint();
    if (!mod || !focusRow(mod)) closeBtn.focus();
    void d.refreshStatus().then(repaint, () => undefined);
  };
  const send = async (busyKey: string, resultKey: string, req: ModRequest): Promise<void> => {
    if (ui.busy.has(busyKey)) return;
    ui.busy.add(busyKey);
    ui.results.delete(resultKey);
    repaint();
    const r = await requestMod(d.client(), req);
    ui.busy.delete(busyKey);
    ui.results.set(resultKey, r);
    if (!r.fail && req.kind === 'request.mod.config') ui.configOpen = null;
    if (!r.fail && req.kind === 'request.mod.setup') ui.reviewOpen = null;
    if (!r.fail && req.kind === 'request.mod.link') addField.clear();
    await d.refreshStatus().catch(() => undefined);
    repaint();
    // Mika A3: after a setup send, focus lands on its result (else the row), never lost to the body
    if (req.kind === 'request.mod.setup') {
      const res = body.querySelector(`[data-result-for="${CSS.escape(resultKey)}"]`) as HTMLElement | null;
      if (res) res.focus();
      else focusRow(resultKey);
    }
  };
  body.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.ffTyped !== undefined) fieldOf(t)?.typedInput(t.value);
  });
  body.addEventListener('keydown', (e) => {
    const t = e.target as HTMLInputElement;
    if (e.key === 'Enter' && t.dataset.ffTyped === 'mod-add') e.preventDefault(); // Add is its own key, enabled once checked
  });
  body.addEventListener('click', (e) => {
    if (!e.isTrusted) return; // G-GUI-04: only the human's own press
    const fb = (e.target as HTMLElement).closest('[data-ff-act]') as HTMLButtonElement | null;
    if (fb) {
      const f = fieldOf(fb);
      if (f && !fb.disabled) routeFolderPress(f, fb.dataset.ffAct!, fb.dataset.ffReal ?? null, e.isTrusted);
      return;
    }
    const b = (e.target as HTMLElement).closest('[data-mod-act]') as HTMLButtonElement | null;
    if (!b || b.disabled) return;
    const act = b.dataset.modAct!;
    const name = b.dataset.modName ?? '';
    if (act === 'decide') {
      close();
      return d.focusCard(b.dataset.cardId!);
    }
    if (act === 'pause') return void send(`pause:${name}`, name, pauseRequest(name));
    if (act === 'start') return void send(`start:${name}`, name, startRequest(name));
    if (act === 'uninstall') return void send(`uninstall:${name}`, name, uninstallRequest(name));
    if (act === 'install' || act === 'update') return void send(`${act}:${name}`, name, installRequest(b.dataset.path!));
    // #gui-mod-setup: one press = one request; the card in the stack is the review
    if (act === 'setup') return void send(`setup:${name}`, name, setupRequest([{ name, from: b.dataset.decl! }]));
    if (act === 'approve') return void send(`approve:${name}`, name, approveRequest(name));
    if (act === 'setup-all') {
      const items = JSON.parse(b.dataset.items ?? '[]') as Array<{ name: string; from: string }>;
      return void (items.length ? send('setup-all', 'setup-all', setupRequest(items)) : undefined);
    }
    if (act === 'review' || act === 'review-pick') {
      ui.reviewOpen = name;
      ui.reviewPick = act === 'review-pick' ? (b.dataset.decl ?? null) : null;
      ui.configOpen = null;
      ui.configError = null;
      repaint();
      return void (act === 'review' ? (body.querySelector(`[data-review-for="${CSS.escape(name)}"] input`) as HTMLElement | null)?.focus() : undefined);
    }
    if (act === 'review-cancel') {
      ui.reviewOpen = null;
      ui.configError = null;
      repaint();
      // Mika A3: focus goes back to the row's Review first key
      return void (body.querySelector(`[data-mod-act="review"][data-mod-name="${CSS.escape(name)}"]`) as HTMLElement | null)?.focus();
    }
    if (act === 'review-send') {
      const m = modsViewOf(d.status(), d.cards()).installed.find((x) => x.name === name);
      const form = body.querySelector(`[data-review-for="${CSS.escape(name)}"]`);
      const offer = m ? reviewOffers(m).find((o) => o.declId === b.dataset.decl) : undefined;
      if (!m?.mcp || !form || !offer) return;
      const argsEl = form.querySelector('[name="review-args"]') as HTMLInputElement | null;
      const typedArgs = argsEl ? splitArgs(argsEl.value) : null;
      // only what the person changed travels: the copied values stay in the kernel
      const args = typedArgs && JSON.stringify(typedArgs) !== JSON.stringify(offer.args) ? typedArgs : undefined;
      const env: Record<string, string> = {};
      for (const i of form.querySelectorAll<HTMLInputElement>('[data-env]')) if (i.value !== '') env[i.dataset.env!] = i.value;
      ui.configError = null;
      return void send(`setup:${name}`, name, setupRequest([{ name, from: offer.declId, ...(args ? { args } : {}), env }]));
    }
    if (act === 'configure') {
      ui.configOpen = name;
      ui.configError = null;
      cmdField.reset();
      cmdField.setStatus(d.status());
      repaint();
      return void (body.querySelector(`[data-config-for="${CSS.escape(name)}"] [data-ff-act], [data-config-for="${CSS.escape(name)}"] input`) as HTMLElement | null)?.focus();
    }
    if (act === 'config-cancel') {
      ui.configOpen = null;
      ui.configError = null;
      return repaint();
    }
    if (act === 'config-send') {
      const m = modsViewOf(d.status(), d.cards()).installed.find((x) => x.name === name);
      const form = body.querySelector(`[data-config-for="${CSS.escape(name)}"]`);
      if (!m?.mcp || !form) return;
      const val = (n: string): string => (form.querySelector(`[name="${CSS.escape(n)}"]`) as HTMLInputElement | null)?.value ?? '';
      const env = [...form.querySelectorAll<HTMLInputElement>('[data-env]')].filter((i) => i.value !== '').map((i) => `${i.dataset.env}=${i.value}`);
      const cs = cmdField.state();
      const cmdOff = cs.chosen || cs.typed.trim() ? cmdField.whyOff() : null;
      if (cmdOff) {
        ui.configError = `the command: ${cmdOff}`;
        return repaint();
      }
      const f: ConfigForm = { command: cmdField.value() ?? '', args: splitArgs(val('args')).join('\n'), env: env.join('\n') };
      const r = configRequest(name, m.mcp, f);
      if ('error' in r) {
        ui.configError = r.error;
        return repaint();
      }
      ui.configError = null;
      return void send(`config:${name}`, name, r.request);
    }
    if (act === 'link') {
      // #gui-folder-field: the kernel's checked real path (it holds gnomon-manifest.json); the same page check after
      const folder = addField.value();
      if (folder === null || folderPathError(folder)) return repaint();
      return void send('link', 'link', linkRequest(folder));
    }
  });
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close(); // a press on the scrim closes it
  });
  return { open, close, isOpen: () => !overlay.hidden, repaint };
}
