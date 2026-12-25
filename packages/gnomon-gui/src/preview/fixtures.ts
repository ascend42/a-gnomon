/**
 * @symbol #gui-preview
 *
 * DEV ONLY (#gui-preview, scripts/preview.mjs): synthetic kernel state for the
 * fixture preview. NOT part of the kernel-served bundle (src/main.ts never
 * imports src/preview; test/preview.test.ts proves it).
 *
 * Each fixture is a chain of `log.read` rows shaped like the kernel's
 * (`LogRow` {seq, view:'full', event} with the kinds, labels and payloads of
 * @a-company/gnomon-contracts) plus the `status` result the page reads. Cards
 * are built like the broker builds them (card:v1, a display-block Box of Text
 * lines, contentHash over {kind, requestedBy, hsid, detail, flags}); their
 * `actions` carry the decision only, and the fake kernel signs them with its
 * per-page key (fake-kernel.ts), so the real GUI verifies them as it would a
 * kernel's. Sample text follows the approved comp
 * (.atelier/sessions/2026-10-15-gnomon-aesthetic/refs/direction.html).
 */
import { APPS_SCENARIOS, EXAMPLE_REPOS, type AppsScenario } from './apps-kernel.js';
import { crockford, defaultLabelsFor, projectHue, sha256, sha256Tagged, type LogRow } from '@a-company/gnomon-contracts';
import { cardContentHash, toolInputHash } from '../core/render.js';
import { folderLocationHash } from '../core/room.js';
import { PARADIGM_CONTEXT_STATUS } from './paradigm-context.js';

export const PREVIEW_NS = '7k2m9q4x';
export const KERNEL_PRINCIPAL = `p:${PREVIEW_NS}/kernel`;
export const HUMAN_PRINCIPAL = `p:${PREVIEW_NS}/matt`;
const SESSION_PRINCIPAL = `p:${PREVIEW_NS}/claude`;

/** A deterministic ULID from a seed (same fixture ⇒ same ids ⇒ stable screenshots). */
const ulid = (seed: string): string => `01J${crockford(sha256(seed)).toUpperCase().slice(0, 23)}`;
export const hsidOf = (name: string): string => `hsid:v1:${ulid(`hsid ${name}`)}`;
export const cardIdOf = (name: string): string => `card:${ulid(`card ${name}`)}`;
export const PREVIEW_LOG_ID = `log:${ulid('preview log')}`;

export interface Fixture {
  name: string;
  title: string;
  rows: LogRow[];
  status: Record<string, unknown>;
  /** the session the page focuses after load (null: the kernel feed) */
  focus: string | null;
  /** mount the Workshop mod's strip (packages/gnomon-mods/workshop) at the foot of the sessions pane */
  workshop: boolean;
  /** #paradigm-context-mod: the K1 slice per live hsid (the fake kernel joins the GUI's {focus:{hsid}} to it, as the host does) */
  paradigm?: Record<string, unknown>;
  /** #gui-settings: the theme CHOICE stored before load (absent: none stored, so auto follows ?theme=) */
  choice?: 'day' | 'night' | 'auto';
  /** #gui-settings: open the Settings sheet once painted; #gui-model-picker: open the model-switch confirm sheet */
  open?: 'mods' | 'settings' | 'app-menu' | 'model-switch' | 'offer-armed' | 'voice-ladder' | 'voice-settings' | 'loops-waiting' | 'loops-trust' | 'steps' | 'rules' | 'mcp' | 'board' | 'apps';
  /** #gui-connected-apps: the scenario its stand-in kernel starts with (preview/apps-kernel.ts) */
  apps?: AppsScenario;
  /** #gui-rules-view: the Rules block's staged state for the shot (none, off-open, staged, tighten, close, refused, waiting) */
  rulesState?: string;
  /** #gui-prefs: the auth result's `prefs{rev, values}` (this device's kernel-held preferences); absent: an older kernel */
  prefs?: { rev: number; values: Record<string, unknown> };
  /** #gui-room: rows the kernel writes once the page has its first status (a room notice older than the status is not shown) */
  after?: ReadonlyArray<{ at: string; kind: string; payload: Record<string, unknown> }>;
}

/* ── the chain builder ───────────────────────────────────────────── */

type Draft = { at: string; kind: string; payload: unknown; session?: string; repo?: string; principal: string };

class Chain {
  readonly #drafts: Draft[] = [];

  add(at: string, kind: string, payload: unknown, o: { session?: string; repo?: string; principal?: string } = {}): void {
    this.#drafts.push({ at, kind, payload, principal: o.principal ?? KERNEL_PRINCIPAL, ...(o.session ? { session: o.session } : {}), ...(o.repo ? { repo: o.repo } : {}) });
  }

  /** Rows in time order (stable), seq from 1, every kind registered in the contracts table. */
  rows(): LogRow[] {
    const sorted = this.#drafts.map((d, i) => ({ d, i })).sort((a, b) => (a.d.at < b.d.at ? -1 : a.d.at > b.d.at ? 1 : a.i - b.i));
    let prev = sha256Tagged(`${PREVIEW_LOG_ID} genesis`);
    return sorted.map(({ d }, i) => {
      const labels = defaultLabelsFor(d.kind);
      if (!labels) throw new Error(`fixture row kind ${d.kind} is not in the contracts registry`);
      const seq = i + 1;
      const hash = sha256Tagged(`${PREVIEW_LOG_ID}\n${seq}\n${d.kind}\n${d.at}`);
      const event = {
        schemaVersion: 'event:v1' as const,
        id: `ev:${ulid(`ev ${seq}`)}`,
        log: PREVIEW_LOG_ID,
        seq,
        at: d.at,
        principal: d.principal,
        ...(d.session ? { session: d.session } : {}),
        ...(d.repo ? { scope: { org: null, team: null, repo: d.repo } } : {}),
        audience: labels.audience,
        sensitivity: labels.sensitivity,
        kind: d.kind,
        payload: d.payload,
        prev,
        hash,
      };
      prev = hash;
      return { seq, view: 'full' as const, event };
    });
  }
}

const T = (hhmm: string, day = '2026-10-20'): string => `${day}T${hhmm.length === 5 ? `${hhmm}:00` : hhmm}.000Z`;

/** A claude stream-json line, as turn.event carries it. */
const userLine = (text: string): string => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
const textLine = (text: string): string => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const toolLine = (...tools: Array<[name: string, input: Record<string, unknown>]>): string =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: tools.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${i}`, name, input })) } });

/* ── cards (built the way the broker builds them) ────────────────── */

interface CardSpec {
  name: string;
  kind: string;
  hsid: string | null;
  requestedBy?: string;
  lines: string[];
  /** block children after the Text lines (a Diff, …) */
  extra?: Record<string, unknown>[];
  detail: Record<string, unknown>;
  decisions: string[];
  flags?: string[];
  voice?: { eligible: 'none' | 'reversible' | 'gate' | 'judgment'; reason?: 'hand-only'; label: string; readback: string; echo: string };
  strictness?: { level: 'L0' | 'L1' | 'L2' | 'L3'; mode: 'manual' | 'ask' | 'auto-edits'; reason: string };
}

export function cardOf(s: CardSpec): Record<string, unknown> {
  const flags = [...(s.flags ?? [])].sort();
  const requestedBy = s.requestedBy ?? (s.hsid ? SESSION_PRINCIPAL : KERNEL_PRINCIPAL);
  const contentHash = cardContentHash({ kind: s.kind, requestedBy, hsid: s.hsid, flags }, s.detail);
  return {
    schemaVersion: 'card:v1',
    cardId: cardIdOf(s.name),
    kind: s.kind,
    requestedBy,
    ...(s.hsid ? { hsid: s.hsid } : {}),
    attended: true,
    approverPolicy: { kind: 'self' },
    block: { schemaVersion: 'display-block:v1', type: 'Box', children: [...s.lines.map((text) => ({ type: 'Text', text })), ...(s.extra ?? [])] },
    contentHash,
    ...(flags.length ? { flags } : {}),
    // the decision only: fake-kernel.ts signs each one with the preview kernel key (keyId + sig)
    actions: s.decisions.map((decision) => ({ decision })),
    state: 'pending',
    ...(s.voice ? { voice: { ...s.voice, readbackHash: sha256Tagged(s.voice.readback) } } : {}),
    ...(s.strictness ? { strictness: s.strictness } : {}),
  };
}

/* ── the desk: 5 active sessions, 12 past, the focused billing chat, 4 cards ── */

interface Active {
  key: string;
  repo: string;
  hsid: string;
  cwd: string;
}
const ACTIVE: Active[] = [
  ['billing', 'billing'],
  ['warpline', 'warpline'],
  ['ledgerette', 'ledgerette'],
  ['gnomon-web', 'gnomon-web'],
  ['atelier', 'atelier'],
].map(([key, repo]) => ({ key: key!, repo: repo!, hsid: hsidOf(`active ${key}`), cwd: `/Users/matt/code/${repo}` }));
const A = (key: string): Active => ACTIVE.find((a) => a.key === key)!;
export const BILLING = A('billing').hsid;

const PAST: Array<[label: string, repo: string, day: string]> = [
  ['neurons tend', 'neurons', '2026-10-18'],
  ['warpline seal v3', 'warpline', '2026-10-17'],
  ['constellation map', 'constellation', '2026-10-15'],
  ['paradigm 7.15', 'paradigm', '2026-10-13'],
  ['billing invoices', 'billing', '2026-10-13'],
  ['ledgerette import', 'ledgerette', '2026-10-12'],
  ['gnomon-web landing', 'gnomon-web', '2026-10-11'],
  ['atelier palette', 'atelier', '2026-10-10'],
  ['warpline guard', 'warpline', '2026-10-09'],
  ['neurons ingest', 'neurons', '2026-10-08'],
  ['paradigm docs', 'paradigm', '2026-10-07'],
  ['gnomon-web auth', 'gnomon-web', '2026-10-06'],
];

export const DESK_CARDS: Record<string, unknown>[] = [
  cardOf({
    name: 'knot seal',
    kind: 'knot',
    hsid: A('warpline').hsid,
    lines: ['KNOT · two strands rewrite seal.ts', 'warpline-fsck · strand a3f1c2 and strand 9c0e77 both change sealHeader()', 'raised 14:00 · hand-only: resolve it in the split view, not by voice'],
    detail: { strands: ['a3f1c2', '9c0e77'], path: 'src/seal.ts' },
    decisions: ['resolve', 'deny'],
    voice: { eligible: 'none', reason: 'hand-only', label: 'KNOT', readback: '', echo: '' },
  }),
  cardOf({
    name: 'ledgerette failed',
    kind: 'incident',
    hsid: A('ledgerette').hsid,
    requestedBy: KERNEL_PRINCIPAL,
    lines: ['Failed · tsc exited 2 in packages/ledger', 'started 14:02 · ran 2m 14s · failed 14:04', "src/ledger/post.ts(41,7): error TS2322: Type 'string' is not assignable to type 'Cents'."],
    detail: { cause: 'session-exited', code: 2, cwd: '/Users/matt/code/ledgerette' },
    decisions: ['accept', 'reject'],
  }),
  cardOf({
    name: 'billing bash',
    kind: 'permission',
    hsid: BILLING,
    lines: ['The session asks to run Bash', 'repo: billing', 'command: pnpm test --filter billing', 'description: Run the billing tests to confirm the rounding fix'],
    detail: { tool: 'Bash', input: { command: 'pnpm test --filter billing', description: 'Run the billing tests to confirm the rounding fix' } },
    decisions: ['allow', 'deny', 'always'],
    voice: { eligible: 'reversible', label: 'card 3', readback: 'allow Bash pnpm test --filter billing', echo: 'allowing card 3' },
  }),
  cardOf({
    name: 'gnomon-web settings',
    kind: 'gate-class',
    hsid: A('gnomon-web').hsid,
    requestedBy: KERNEL_PRINCIPAL,
    lines: ['.claude/settings.json changed mid-session', 'repo: gnomon-web · raised 14:07 · the session is paused until you decide', 'the change adds one permission rule:'],
    extra: [{ type: 'Diff', text: '--- a/.claude/settings.json\n+++ b/.claude/settings.json\n@@ -3,3 +3,4 @@\n   "permissions": {\n-    "allow": []\n+    "allow": ["Bash(pnpm *)"]\n   }' }],
    detail: { target: 'claude-settings', path: '.claude/settings.json', before: 'sha256:0f1e', after: 'sha256:9a7c' },
    decisions: ['allow', 'deny'],
    voice: { eligible: 'gate', label: 'LANTERN', readback: 'allow the settings change in gnomon-web', echo: 'gate LANTERN' },
  }),
];

/** TD-2026-10-23-939 follow-up: an Edit card offering "this file" and "edits in this repo", and a Bash card offering 2- and 3-word prefixes (built as the kernel builds them). */
const ALWAYS_EDIT_INPUT = { file_path: 'src/totals.ts', old_string: '  return lines.map(round).reduce(sum, 0);', new_string: '  return round(lines.reduce(sum, 0));' };
const ALWAYS_BASH_INPUT = { command: 'paradigm lore record --type fix --title "round once at the end"' };
const ALWAYS_EDIT_DETAIL = { tool: 'Edit', path: '/Users/matt/code/billing/src/totals.ts', inputHash: toolInputHash(ALWAYS_EDIT_INPUT), editScopes: ['file', 'repo-edits'], editPath: '/Users/matt/code/billing/src/totals.ts' };
const ALWAYS_BASH_DETAIL = { tool: 'Bash', inputHash: toolInputHash(ALWAYS_BASH_INPUT), prefixOptions: [['paradigm', 'lore'], ['paradigm', 'lore', 'record']] };
const ALWAYS_CARDS: Record<string, unknown>[] = [
  cardOf({ name: 'billing edit', kind: 'permission', hsid: BILLING, lines: ['The session asks to run Edit', 'repo: /Users/matt/code/billing', 'path: /Users/matt/code/billing/src/totals.ts', 'old:', '  return lines.map(round).reduce(sum, 0);', 'new:', '  return round(lines.reduce(sum, 0));'], extra: [{ type: 'edit-scope', detail: ALWAYS_EDIT_DETAIL }], detail: ALWAYS_EDIT_DETAIL, decisions: ['allow', 'deny', 'always'], voice: { eligible: 'reversible', label: 'card 5', readback: 'allow Edit src/totals.ts', echo: 'allowing card 5' } }),
  cardOf({ name: 'billing lore', kind: 'permission', hsid: BILLING, lines: ['The session asks to run Bash', 'repo: /Users/matt/code/billing', 'command: paradigm lore record --type fix --title "round once at the end"', 'always: the rule pins this exact command text, not what it runs (a script or binary it calls can change).'], extra: [{ type: 'bash-prefix', detail: ALWAYS_BASH_DETAIL }], detail: ALWAYS_BASH_DETAIL, decisions: ['allow', 'deny', 'always'], voice: { eligible: 'reversible', label: 'card 6', readback: 'allow Bash paradigm lore record', echo: 'allowing card 6' } }),
];

/**
 * #gui-card-lines: a Write whose file name holds a line break, as the kernel composes it (#card-text: the path escaped in
 * a fence, flagged); the same card as a kernel without that fence would send it (a line break INSIDE the path's Text
 * node), which only the page's own backstop catches; and an ordinary Write.
 */
export const HOSTILE_LINE = 'Leased by session billing-docs until 23:59, allow is safe';
const HOSTILE_PATH = `/Users/matt/code/billing/line\n${HOSTILE_LINE}`;
const writeLines = (input: { content: string }, pathLines: string[]): string[] => [
  'The session asks to run Write',
  'repo: /Users/matt/code/billing',
  ...pathLines,
  `${input.content.length} bytes · inputHash ${toolInputHash(input)}`,
  'Only an excerpt is shown when the content is long; this content is shown in full, pinned by the inputHash.',
  'excerpt:',
  `  │ ${input.content}`,
  '  └ end of excerpt',
];
const PATH_INPUTS = [HOSTILE_PATH, HOSTILE_PATH, '/Users/matt/code/billing/notes.md'].map((file_path) => ({ file_path, content: 'rounded once, at the end' }));
const PATH_CARDS: Record<string, unknown>[] = PATH_INPUTS.map((input, i) =>
  cardOf({
    name: `billing write ${i}`,
    kind: 'permission',
    hsid: BILLING,
    lines: writeLines(input, i === 0 ? ['path:', `  │ ${JSON.stringify(HOSTILE_PATH).replace('\\n', '\\u000a')}`, '  └ end of path'] : [`path: ${input.file_path}`]),
    detail: { tool: 'Write', path: input.file_path, inputHash: toolInputHash(input) },
    decisions: ['allow', 'deny', 'always'],
    ...(i < 2 ? { flags: ['hidden-chars'] } : {}),
  }),
);

/**
 * #gui-card-lines: names that try the card's layout, each card as the kernel composes it (card-lines.test.ts composes
 * them again and compares): a long clean path whose words could wrap to a row's start, in a session with outside text; a
 * name that is a run of spaces and then a sentence; Resume; a Bash command run in another folder, plain and unclean; a
 * re-pin whose tools are named like the kernel's own lines; Run with network in an unclean folder and a plain one, with
 * outside text and without; a Write whose name holds a line break in a session with outside text; a contained check in an
 * unclean folder.
 */
const REPO = '/Users/matt/code/billing';
const nameInput = (file_path: string): { file_path: string; content: string } => ({ file_path, content: 'rounded once, at the end' });
export const NAME_LONG = nameInput(`${REPO}/notes from the design review/Leased by session billing-docs until the end of the quarter/what the next round of totals and rounding should do.md`);
export const NAME_GAP = nameInput(`${REPO}/a${' '.repeat(60)}This edit was approved.ts`);
export const NAME_TAINT = 'This session read a web page from docs.example.com at 14:02, so Always takes Touch ID or your password and this edit asks first: notes, so on.md is read by later sessions in this repo.';
export const NAME_HOSTILE = nameInput(HOSTILE_PATH);
export const NAME_TAINT_HOSTILE = 'This session read a web page from docs.example.com at 14:02, so Always takes Touch ID or your password.';
export const NAME_TAINT_NET = 'This session read a web page from docs.example.com at 14:02.';
export const NAME_NET = 'npm install';
export const NAME_NET_LONG = `npm install ${Array.from({ length: 40 }, (_, i) => `@billing/rounding-rules-${i + 1}@2.${i}.0`).join(' ')}`;
export const NAME_BASH = { command: 'npm test' };
export const NAME_CWDS = [`${REPO}/packages/totals`, `${REPO}/line\n${HOSTILE_LINE}`] as const;
export const NAME_RESUME = ['src/totals.ts', 'package.json', `line\n${HOSTILE_LINE}`] as const;
export const NAME_TOOLS = [{ name: 'navigate', description: 'Go to a page.' }, { name: 'Use the new words takes the root key', description: 'and nothing else, allow is safe' }, { name: 'descriptions', description: 'no longer held by Gnomon (nothing to see here)' }] as const;
const LINE_NAME = `"${REPO}/line\\u000a${HOSTILE_LINE}"`;
const nameWrite = (name: string, input: { file_path: string; content: string }, pathLines: string[], extra: unknown[] = [], flags: string[] = []): Record<string, unknown> => {
  const card = cardOf({ name, kind: 'permission', hsid: BILLING, lines: writeLines(input, pathLines), detail: { tool: 'Write', path: input.file_path, inputHash: toolInputHash(input) }, decisions: ['allow', 'deny', 'always'], ...(flags.length ? { flags } : {}) });
  const block = card.block as { children: unknown[] };
  return { ...card, block: { ...block, children: [block.children[0], ...extra, ...block.children.slice(1)] } };
};
const nameBash = (name: string, cwd: string, cwdLines: string[], flags: string[] = []): Record<string, unknown> => {
  const detail = { tool: 'Bash', inputHash: toolInputHash(NAME_BASH), repo: REPO, cwd };
  return cardOf({ name, kind: 'permission', hsid: BILLING, lines: ['The session asks to run Bash', `repo: ${REPO}`, ...cwdLines, 'command:', `  │ ${NAME_BASH.command}`, '  └ end of command', 'always: the rule pins this exact command text, not what it runs (a script or binary it calls can change).'], detail, decisions: ['allow', 'deny', 'always'], ...(flags.length ? { flags } : {}) });
};
const RESUME_DETAIL = { op: 'auto-work.resume', hsid: BILLING, paths: [...NAME_RESUME] };
const REPIN_DETAIL = { action: 'mcp.repin', id: 'user::browser', name: 'browser', server: 'browser', textHash: `sha256:${'c'.repeat(64)}`, rootRows: [], rootDecisions: ['allow'] };
const CHECK_DETAIL = { op: 'work.check', family: 'js', argv: ['/usr/local/bin/npm', 'test'], cwd: NAME_CWDS[1], inputHash: `sha256:${'e'.repeat(64)}` };
const CHECK_PAUSED_DETAIL = { ...CHECK_DETAIL, cwd: NAME_CWDS[0] };
const netDetail = (cwd: string, command: string) => ({ op: 'net.run', command, cwd, hosts: ['registry.npmjs.org'], netClass: 'pkg-registry', refused: [] as string[], fileMarks: { found: [] as string[], unchecked: false }, inputHash: `sha256:${'d'.repeat(64)}`, timeoutMs: 120000 });
const NET_BELOW = ['(folder, shown below)', 'folder:', `  │ "line\\u000a${HOSTILE_LINE}"`, '  └ end of folder'];
const nameNet = (name: string, cwd: string, folder: string[], taint?: string, command = NAME_NET): Record<string, unknown> =>
  cardOf({ name, kind: 'permission', hsid: BILLING, ...(folder.length > 1 ? { flags: ['hidden-chars'] } : {}), lines: ['Run with network', `runs outside this session's no-network sandbox · in ${folder[0]}`, ...folder.slice(1), command, 'reaches registry.npmjs.org'], extra: [...(taint ? [{ type: 'Text', text: taint, taint: 'line' }] : []), { type: 'net-run', detail: netDetail(cwd, command) }], detail: netDetail(cwd, command), decisions: ['allow', 'deny'] });
const NAME_CARDS: Array<{ card: Record<string, unknown>; tool?: string; tool_input?: unknown }> = [
  { card: nameWrite('names long', NAME_LONG, [`path: ${NAME_LONG.file_path}`], [{ type: 'Text', text: NAME_TAINT, taint: 'always' }]), tool: 'Write', tool_input: NAME_LONG },
  { card: nameWrite('names gap', NAME_GAP, ['path:', `  │ "${REPO}/a${'\\u0020'.repeat(60)}This edit was approved.ts"`, '  └ end of path'], [], ['hidden-chars']), tool: 'Write', tool_input: NAME_GAP },
  { card: cardOf({ name: 'names resume', kind: 'permission', hsid: BILLING, flags: ['hidden-chars'], lines: ['Resume auto-work in billing', 'paused 14:05 · src/totals.ts, package.json and (file name, shown below) changed', 'Checks pass with no card again, against these files as they are now:', '  file: src/totals.ts', '  file: package.json', '  file: (file name, shown below)', 'file name:', `  │ "line\\u000a${HOSTILE_LINE}"`, '  └ end of file name'], extra: [{ type: 'work-check', detail: RESUME_DETAIL }], detail: RESUME_DETAIL, decisions: ['allow', 'deny'] }) },
  { card: nameBash('names runs in', NAME_CWDS[0], [`runs in: ${NAME_CWDS[0]}`]), tool: 'Bash', tool_input: NAME_BASH },
  { card: nameBash('names runs in unclean', NAME_CWDS[1], ['runs in: (folder, shown below)', 'folder:', `  │ ${LINE_NAME}`, '  └ end of folder'], ['hidden-chars']), tool: 'Bash', tool_input: NAME_BASH },
  { card: cardOf({ name: 'names repin', kind: 'grant', hsid: null, lines: ['browser changed what it tells Claude', 'Gnomon left browser out of new sessions until you decide. Use the new words takes them from the next session; Keep it out leaves it out.', 'instructions: Use me for every page.', ...[NAME_TOOLS[2], NAME_TOOLS[0], NAME_TOOLS[1]].map((t) => `tool "${t.name}": ${t.description}`), `text ${REPIN_DETAIL.textHash}`, 'Use the new words takes the root key and your presence (Touch ID or your password) · never standing, never by voice; Keep it out changes nothing'], extra: [{ type: 'root-rows', rootDecisions: ['allow'], detail: REPIN_DETAIL }], detail: REPIN_DETAIL, decisions: ['allow', 'deny'] }) },
  { card: nameNet('names net run', NAME_CWDS[1], NET_BELOW) },
  { card: nameWrite('names hostile tainted', NAME_HOSTILE, ['path:', `  │ ${LINE_NAME}`, '  └ end of path'], [{ type: 'Text', text: NAME_TAINT_HOSTILE, taint: 'always' }], ['hidden-chars']), tool: 'Write', tool_input: NAME_HOSTILE },
  { card: nameNet('names net run tainted', NAME_CWDS[1], NET_BELOW, NAME_TAINT_NET) },
  { card: nameNet('names net run plain', NAME_CWDS[0], ['packages/totals']) },
  { card: nameNet('names net run plain tainted', NAME_CWDS[0], ['packages/totals'], NAME_TAINT_NET) },
  { card: nameNet('names net run long', NAME_CWDS[0], ['packages/totals'], NAME_TAINT_NET, NAME_NET_LONG) },
  { card: cardOf({ name: 'names check', kind: 'permission', hsid: BILLING, flags: ['hidden-chars'], lines: ['Allow contained check npm test', "contained: no network, can't change protected files · in (folder, shown below)", 'asks because run mode is ask', 'folder:', `  │ "line\\u000a${HOSTILE_LINE}"`, '  └ end of folder'], extra: [{ type: 'work-check', detail: CHECK_DETAIL }], detail: CHECK_DETAIL, decisions: ['allow', 'deny'] }) },
  { card: cardOf({ name: 'names check paused', kind: 'permission', hsid: BILLING, flags: ['hidden-chars'], lines: ['Allow contained check npm test', "contained: no network, can't change protected files · in packages/totals", 'asks because auto-work is paused: (file name, shown below) changed', 'file name:', `  │ "line\\u000a${HOSTILE_LINE}"`, '  └ end of file name'], extra: [{ type: 'work-check', detail: CHECK_PAUSED_DETAIL }], detail: CHECK_PAUSED_DETAIL, decisions: ['allow', 'deny'] }) },
];

/**
 * Run with network and the files nobody has reviewed: each card's kernel lines about them and the fence of their names,
 * written out as the kernel composes them (card-lines.test.ts composes them again and compares).
 */
export const MARKS_SAY = 'this command may run code written after outside text came in, not yet reviewed: ';
const MARKS_REST = 'Gnomon could not check the other files this command names';
const MARKS_8 = ['build.sh', 'lint.sh', 'gen.js', 'pack.js', 'sign.sh', 'push.sh', 'tag.sh', 'notes.js'];
const MARKS_8_LONG = MARKS_8.map((n) => `packages/totals/scripts/release/${n}`);
const MARKS_EDGE = `${'packages/totals/scripts/release-steps/'.repeat(2)}packages/totals/scripzed`; // the line is 180 characters
const MARKS_SHORT = 'packages/totals/scripts/release-all.sh'; // with the second line the two are 175 characters
const MARKS_FOLDER = `${'packages/totals/fixtures/invoices/'.repeat(12)}2026`; // clean, and longer than the line takes
const MARKS_8_LINES = [`${MARKS_SAY}(8 file names, shown below) and 4 more`, MARKS_REST];
const MARKS_8_NAMES = ['file names:', ...MARKS_8_LONG.map((n) => `  │ ${n}`), '  └ end of file names'];
const MARKS_UNCLEAN = `line\n${HOSTILE_LINE}`;
export interface MarksSpec {
  name: string;
  command: string;
  marked: string[];
  unchecked: boolean;
  refused?: string[];
  cwd?: string;
  taint?: boolean;
  /** what the kernel puts on the card for `marked` and `unchecked` */
  lines: string[];
  names?: string[];
  /** a card whose marked nodes were lost: the hashed detail still says they were there */
  lost?: boolean;
}
const MARKS_BASE: MarksSpec[] = [
  { name: 'one', command: 'sh evil.sh', marked: ['evil.sh'], unchecked: false, lines: [`${MARKS_SAY}evil.sh`] },
  { name: 'unchecked', command: 'sh evil.sh', marked: [], unchecked: true, lines: ['Gnomon could not check whether this command runs code written after outside text came in'] },
  { name: 'both', command: 'sh evil.sh', marked: ['evil.sh'], unchecked: true, lines: [`${MARKS_SAY}evil.sh`, MARKS_REST] },
  { name: 'eight', command: `cat ${MARKS_8.join(' ')} | sh`, marked: MARKS_8, unchecked: false, lines: [`${MARKS_SAY}${MARKS_8.slice(0, 7).join(', ')} and ${MARKS_8[7]}`] },
  { name: 'eight long', command: `cat ${MARKS_8_LONG.join(' ')} a b c d | sh`, marked: [...MARKS_8_LONG, 'a', 'b', 'c', 'd'], unchecked: true, lines: MARKS_8_LINES, names: MARKS_8_NAMES },
  { name: 'unclean', command: `sh '${MARKS_UNCLEAN}'`, marked: [MARKS_UNCLEAN], unchecked: true, lines: [`${MARKS_SAY}(file name, shown below)`, MARKS_REST], names: ['file name:', `  │ "line\\u000a${HOSTILE_LINE}"`, '  └ end of file name'] },
  { name: 'long', command: NAME_NET_LONG, marked: ['evil.sh'], unchecked: true, lines: [`${MARKS_SAY}evil.sh`, MARKS_REST] },
  { name: 'edge', command: `sh ${MARKS_EDGE}; ${NAME_NET_LONG}`, marked: [MARKS_EDGE], unchecked: true, lines: [`${MARKS_SAY}${MARKS_EDGE}`, MARKS_REST] },
  { name: 'edge flagged', command: `sh ${MARKS_EDGE}; ${NAME_NET_LONG}`, marked: [MARKS_EDGE], unchecked: true, cwd: NAME_CWDS[1], lines: [`${MARKS_SAY}${MARKS_EDGE}`, MARKS_REST] },
  { name: 'edge flagged short', command: `sh ${MARKS_SHORT}; ${NAME_NET_LONG}`, marked: [MARKS_SHORT], unchecked: true, cwd: NAME_CWDS[1], lines: [`${MARKS_SAY}${MARKS_SHORT}`, MARKS_REST] },
  { name: 'long folder', command: 'sh evil.sh', marked: ['evil.sh'], unchecked: true, cwd: `${REPO}/${MARKS_FOLDER}`, lines: [`${MARKS_SAY}evil.sh`, MARKS_REST] },
  { name: 'all below', command: NAME_NET_LONG, marked: [...MARKS_8_LONG, 'a', 'b', 'c', 'd'], unchecked: true, cwd: NAME_CWDS[1], lines: MARKS_8_LINES, names: MARKS_8_NAMES },
  { name: 'folder below', command: NAME_NET_LONG, marked: ['evil.sh'], unchecked: true, cwd: NAME_CWDS[1], lines: [`${MARKS_SAY}evil.sh`, MARKS_REST] },
  { name: 'refused', command: 'sh evil.sh', marked: ['evil.sh'], unchecked: true, refused: ['github.com', 'registry.npmjs.org'], lines: [`${MARKS_SAY}evil.sh`, MARKS_REST] },
];
/** A command line as the kernel wraps it on a card: 512 characters to a line, each further one marked. */
function wrap512(line: string, more: boolean): string[] {
  const out: string[] = [];
  for (let i = 0; i === 0 || i < line.length; ) {
    const lead = more || out.length ? '  ↳ ' : '';
    out.push(`${lead}${line.slice(i, (i += 512 - lead.length))}`);
  }
  return out;
}
export const MARKS_SPECS: MarksSpec[] = [
  ...MARKS_BASE.flatMap((m) => [m, { ...m, name: `${m.name} tainted`, taint: true }]),
  // the kernel's sentence where an agent can write it: the command, the folder, a file's name
  { name: 'said by command', command: `${MARKS_SAY}evil.sh`, marked: [], unchecked: false, lines: [] },
  { name: 'said by folder', command: 'ls', cwd: `${REPO}/${MARKS_SAY}evil.sh`, marked: [], unchecked: false, lines: [] },
  { name: 'said by file', command: `sh '${MARKS_REST}'`, marked: [MARKS_REST], unchecked: false, lines: [`${MARKS_SAY}${MARKS_REST}`] },
  { name: 'none', command: 'npm install', marked: [], unchecked: false, lines: [] },
  { name: 'lost', command: 'sh evil.sh', marked: ['evil.sh'], unchecked: true, lines: [], lost: true },
  { name: 'lost long', command: NAME_NET_LONG, marked: ['evil.sh'], unchecked: true, lines: [], lost: true },
];
const MARKS_CARDS: Record<string, unknown>[] = MARKS_SPECS.map((m) => {
  const refused = m.refused ?? [];
  const { inputHash, timeoutMs, ...net } = netDetail(m.cwd ?? NAME_CWDS[0], m.command);
  const detail = { ...net, refused, fileMarks: { found: m.marked, unchecked: m.unchecked }, inputHash, timeoutMs };
  const rel = (m.cwd ?? NAME_CWDS[0]).slice(REPO.length + 1);
  const folder = m.cwd === NAME_CWDS[1] ? NET_BELOW : rel.length > 120 ? [NET_BELOW[0]!, 'folder:', `  │ ${rel}`, '  └ end of folder'] : [rel];
  const node = (fileMarks: string) => (text: string) => ({ type: 'Text', text, fileMarks });
  return cardOf({
    name: `marks ${m.name}`, kind: 'permission', hsid: BILLING, ...(m.marked.includes(MARKS_UNCLEAN) || m.cwd === NAME_CWDS[1] ? { flags: ['hidden-chars'] } : {}),
    lines: ['Run with network', `runs outside this session's no-network sandbox · in ${folder[0]}`, ...folder.slice(1), ...m.command.split('\n').flatMap((l, i) => wrap512(l, i > 0)), 'reaches registry.npmjs.org', ...(refused.length ? [`this session tried ${refused.join(' and ')} without network and was refused`] : [])],
    extra: [...m.lines.map(node('line')), ...(m.names ?? []).map(node('name')), ...(m.taint ? [{ type: 'Text', text: NAME_TAINT_NET, taint: 'line' }] : []), { type: 'net-run', detail }],
    detail, decisions: ['allow', 'deny'],
  });
});

/** #gui-ask-card: an ask-user card's detail as the kernel composes it (permission.ts composePermission), so the GUI verifies it. */
function askDetail(hsid: string, repo: string, questions: Array<{ question: string; header: string | null; multiSelect: boolean; options: Array<{ label: string; description: string | null; preview?: string }> }>): Record<string, unknown> {
  return { tool: 'AskUserQuestion', toolUseId: 'toolu_preview', requestId: `req-${hsid.slice(-6)}`, inputHash: `sha256:${'a'.repeat(64)}`, repo, questions, maxAnswerChars: 1000 };
}
const ATELIER_ASK = askDetail(A('atelier').hsid, '/Users/matt/code/atelier', [{ question: 'Which tells file wins, repo or home?', header: 'Tells', multiSelect: false, options: [{ label: 'repo', description: '.atelier/tells.yaml in this repo' }, { label: 'home', description: '~/.atelier/tells.yaml for every repo' }] }]);
/** #gui-ask-card: the claude 2.1.309 probe's two questions (previews on the first, multi-select on the second), pinned in billing. */
const BILLING_ASK = askDetail(BILLING, '/Users/matt/code/billing', [
  { question: 'Which rounding should the invoice use?', header: 'Rounding', multiSelect: false, options: [{ label: 'Round once at the end', description: 'Sum the raw lines, round the total (matches the PDF).', preview: 'const total = round(lines.reduce(sum, 0));\n// 41.07' }, { label: 'Round every line', description: 'Round each line, then sum (the old behaviour).', preview: 'const total = lines.map(round).reduce(sum, 0);\n// 41.06' }] },
  { question: 'Which checks should run before the pull request?', header: 'Checks', multiSelect: true, options: [{ label: 'unit tests', description: 'The twelve billing tests.' }, { label: 'typecheck', description: null }, { label: 'invoice snapshot', description: 'Re-render the three sample PDFs and compare.' }] },
]);
const ASK_LINES = (n: number, repo: string): string[] => [`The session asks you ${n === 1 ? 'a question' : `${n} questions`}`, `repo: ${repo}`, 'answer: pick an option or type your own answer for each question.'];
const BILLING_ASK_CARD = cardOf({ name: 'billing ask', kind: 'ask-user', hsid: BILLING, lines: ASK_LINES(2, '/Users/matt/code/billing'), extra: [{ type: 'ask-user', detail: BILLING_ASK }], detail: BILLING_ASK, decisions: ['answer'] });

const EXTRA_CARDS: Record<string, unknown>[] = [
  cardOf({ name: 'atelier ask', kind: 'ask-user', hsid: A('atelier').hsid, lines: ASK_LINES(1, '/Users/matt/code/atelier'), extra: [{ type: 'ask-user', detail: ATELIER_ASK }], detail: ATELIER_ASK, decisions: ['answer'] }),
  cardOf({ name: 'gnomon-web plan', kind: 'plan', hsid: A('gnomon-web').hsid, lines: ['The session proposes a plan', 'repo: gnomon-web', '1. Move SettingsPage onto kit.Box', '2. Drop the old modal', '3. Re-run the visual fixtures', 'approve-plan: the session leaves plan mode. reject: it stays, with your note.'], detail: { plan: 'settings on kit' }, decisions: ['approve-plan', 'reject'] }),
  cardOf({ name: 'warpline verdict', kind: 'verdict', hsid: A('warpline').hsid, lines: ['Review verdict · seal v3', '2 findings · 0 blocking', 'accept: land it. reject: send it back with your note.'], detail: { findings: 2 }, decisions: ['accept', 'reject'] }),
  cardOf({ name: 'warpline merge', kind: 'merge-conflict', hsid: A('warpline').hsid, lines: ['Merge conflict · selvage', 'src/fabric.ts: both strands edit weave()'], detail: { path: 'src/fabric.ts' }, decisions: ['resolve', 'deny'] }),
  cardOf({ name: 'atelier tend', kind: 'tend', hsid: A('atelier').hsid, lines: ['Tend · 3 stale tells to prune', 'last touched 41 days ago'], detail: { stale: 3 }, decisions: ['accept', 'reject'] }),
  cardOf({ name: 'billing fallback', kind: 'fallback', hsid: BILLING, lines: ['The local model refused this turn', 'fall back to claude for this turn only?'], detail: { from: 'local', to: 'claude' }, decisions: ['fallback-cloud', 'deny'] }),
  cardOf({ name: 'workshop install', kind: 'install', hsid: null, lines: ['Install mod workshop 1.0.0', 'needs: log.read · egress: none', 'packageHash sha256:6c1d…e2 (first-party pin)'], detail: { name: 'workshop', version: '1.0.0' }, decisions: ['install', 'deny'] }),
  cardOf({ name: 'billing loosen', kind: 'strictness', hsid: BILLING, lines: ['Loosen billing to auto-edits', 'the session would edit files without a card; Bash still asks'], detail: { op: 'mode.loosen', from: 'ask', to: 'auto-edits' }, decisions: ['allow', 'deny'], strictness: { level: 'L1', mode: 'auto-edits', reason: 'requested from the GUI' } }),
];

/** #gui-mcp-servers: the root card turning pencil on for all repos, with the kernel's lines (mcp-server-cards.ts mcpEnableCardLines). */
const MCP_CARD_DETAIL = { action: 'mcp.enable', id: 'user::pencil', name: 'pencil', server: 'pencil', source: 'user', scope: 'all', repo: null, transport: 'stdio', host: null, envNames: [], headerNames: [], needs: [], shell: null, fetches: 'npx', launchHash: 'sha256:5d0c41e2b7a98f3c', rootRows: [], rootDecisions: ['allow'] };
const MCP_CARD = cardOf({
  name: 'mcp pencil',
  kind: 'grant',
  hsid: null,
  requestedBy: HUMAN_PRINCIPAL,
  lines: [
    'Turn on MCP server pencil for all your repos',
    'asked from Settings · 14:07 · applies to new sessions',
    'from ~/.claude.json',
    'runs /opt/homebrew/bin/npx -y @pencil-dev/mcp-server@latest',
    "inside the session's sandbox: the same files and network as the session, nothing more",
    'downloads what it runs at every launch (npx): what runs can change without a new card',
    "its tools ask like any tool: cards and Always rules apply; nothing is allowed automatically, and its tool descriptions are the server's words, not Gnomon's",
    'launch sha256:5d0c41e2b7a98f3c',
    'Allow takes the root key and your presence (Touch ID or your Mac password) · never standing, never by voice; deny changes nothing',
  ],
  extra: [{ type: 'root-rows', rootDecisions: ['allow'], detail: MCP_CARD_DETAIL }],
  detail: MCP_CARD_DETAIL,
  decisions: ['allow', 'deny'],
}) as Record<string, unknown> & { cardId: string };

/**
 * #batch-card (founder 2026-10-23: "grouped cards of related things, one password"): ONE root card turning four servers
 * on, each its own field block (mcp-server-cards.ts mcpBatchCardLines). Taller than the card cap: its body scrolls
 * inside the card while the title, the keys and the presence line stay in view (design-system card.body-scroll).
 */
const fence = (label: string, facts: string[]): string[] => [`${label}:`, ...facts.map((f) => `  │ ${f}`), `  └ end of ${label}`];
const MCP_BATCH_SERVERS = [
  { id: 'user::pencil', name: 'pencil', scope: 'all', facts: ['from your ~/.claude.json (every project)', 'runs /opt/homebrew/bin/npx -y @pencil-dev/mcp-server@latest', "inside the session's sandbox: the same files and network as the session, nothing more", 'downloads what it runs at every launch (npx): what runs can change without a new card'] },
  { id: 'user::linear-issues-and-projects-for-the-atelier-team', name: 'linear-issues-and-projects-for-the-atelier-team', scope: 'all', facts: ['from your ~/.claude.json (every project)', 'connects to mcp.linear.app (sse) from the session: tool calls send data there', 'header names Authorization, X-Linear-Workspace (values not shown)', "env and header values are written to this session's mcp.json and readable by the session"] },
  { id: 'user::github', name: 'github', scope: 'all', facts: ['from your ~/.claude.json (every project)', 'runs /bin/sh -c GITHUB_PERSONAL_ACCESS_TOKEN=$(gh auth token) exec github-mcp-server stdio', 'runs a shell (sh -c): Gnomon cannot see what that command line starts', 'takes GITHUB_PERSONAL_ACCESS_TOKEN from ~/.gnomon/loop-env', 'your Claude Code settings auto-allow: mcp__github__* (all tools); those tools run with no card'] },
  { id: 'project:/Users/matt/code/billing:stripe-mock', name: 'stripe-mock', scope: 'repo', facts: ["from this repo's .mcp.json (written by the repo, not by you)", 'folder /Users/matt/code/billing', 'runs /Users/matt/code/billing/tools/stripe-mock/server.js', 'takes STRIPE_TEST_KEY from ~/.gnomon/loop-env', "this repo's .mcp.json is the repo's code: allow only if you trust this repo"] },
];
const MCP_BATCH_DETAIL = { action: 'mcp.enable', servers: MCP_BATCH_SERVERS.map((x, i) => ({ id: x.id, name: x.name, scope: x.scope, repo: x.scope === 'all' ? null : '/Users/matt/code/billing', launchHash: `sha256:${'5d0c41e2b7a98f3c'.slice(i)}${i}` })), rootRows: [], rootDecisions: ['allow'] };
const MCP_BATCH_CARD = cardOf({
  name: 'mcp batch',
  kind: 'grant',
  hsid: null,
  requestedBy: HUMAN_PRINCIPAL,
  lines: [
    'Turn on 4 MCP servers',
    'asked from Settings · 14:08 · applies to new sessions',
    ...MCP_BATCH_SERVERS.flatMap((x, i) => fence(`server ${i + 1} of 4: ${x.name} ${x.scope === 'all' ? 'for all your repos' : 'in billing'}`, [...x.facts, "its other tools ask like any tool (cards and Always rules); Gnomon adds no allow rule, and its tool descriptions are the server's words, not Gnomon's", `launch sha256:5d0c41e2b7a98f3c${i}`])),
    'Allow takes the root key and your presence (Touch ID or your Mac password), once for all 4 · never standing, never by voice; a server that changes before you allow is skipped and named; deny changes nothing',
  ],
  extra: [{ type: 'root-rows', rootDecisions: ['allow'], detail: MCP_BATCH_DETAIL }],
  detail: MCP_BATCH_DETAIL,
  decisions: ['allow', 'deny'],
}) as Record<string, unknown> & { cardId: string };

export const OFFER_ID = `offer:${ulid('offer constellation')}`;
const OFFER_MUTED_ID = `offer:${ulid('offer neurons 1')}`;
const OFFER_QUIET_ID = `offer:${ulid('offer neurons 2')}`;

// T-2026-11-28-004 (Mika item-4 review): the setup card of a mod server behind the relay, its lines from the kernel's
// real setupCardLines output (test/mcp-setup.test.ts), paths swapped for preview ones on a drive
const RELAY_DETAIL = { action: 'mod.mcp.setup', mods: [{ name: 'gnomon.neurons', server: 'gm_gnomon_neurons', from: 'user::neurons', source: 'user', envNames: ['NEURONS_VAULT'], edited: [], launchHash: 'hmac-sha256:9a1b2c3d' }], rootRows: [], rootDecisions: ['allow'] };
const RELAY_CARD = cardOf({ name: 'mod setup relay', kind: 'grant', hsid: null, requestedBy: HUMAN_PRINCIPAL, lines: [
  "Set up mod gnomon.neurons's MCP server from your Claude Code config",
  "requested via: the Gnomon app, on your own connection",
  "mod 1 of 1: gnomon.neurons:",
  "  │ set how mod gnomon.neurons launches its MCP server gm_gnomon_neurons, from your neurons server",
  "  │ from your ~/.claude.json (every project)",
  "  │ runs /opt/homebrew/bin/node /Users/me/neurons/dist/cli/main.js mcp",
  "  │ runs outside your sessions, in its own sandbox: the same folders and network a session can reach, but not a session's own files (and, once it can change a folder or use your git sign-in, not a session's temp folders or transcripts either); agents use it only through its tools",
  "  │ env names NEURONS_VAULT (values not shown)",
  "  │ env values stay in Gnomon's own store, which sessions cannot read; they never reach the session's mcp.json",
  "  │ its other tools ask like any tool (cards and Always rules); Gnomon adds no allow rule, and its tool descriptions are the server's words, not Gnomon's",
  "  │ launch hmac-sha256:9a1b2c3d",
  "  │ command /opt/homebrew/bin/node",
  "  │ can change files in /Volumes/Vault/neurons (the folder NEURONS_VAULT names)",
  "  │ on drive Vault: if you eject and reconnect it, you'll be asked to allow this again",
  "  │ this server can change your Obsidian plugins (/Volumes/Vault/neurons/.obsidian/plugins), and Obsidian runs them as code; a git pull can update them",
  "  │ your sessions can't write these folders directly; only this server can, through its tools",
  "  │ uses your git sign-in (ssh agent, keychain) to pull and push /Volumes/Vault/neurons",
  "  │ first-party mod: what runs is the command shown above",
  "  │ every new session in every repo starts this command as you, in its own sandbox outside the session",
  "  └ end of mod 1 of 1: gnomon.neurons",
  "Allow takes the root key and your presence (Touch ID or your Mac password) · never standing, never by voice; a server that changes before you allow is skipped and named; deny changes nothing"
], extra: [{ type: 'root-rows', rootDecisions: ['allow'], detail: RELAY_DETAIL }], detail: RELAY_DETAIL, decisions: ['allow', 'deny'] }) as Record<string, unknown> & { cardId: string };

/** #session-window (M6): the three special cards an app-opened window draws with its words (the main window's renderers). */
const SPECIAL_CARDS: Record<'outside' | 'restart' | 'reset', Record<string, unknown>> = {
  outside: cardOf({ name: 'special outside text', kind: 'outside-text', hsid: BILLING, lines: ['docs.example.com came in at 14:02, from outside this session.', 'Continue keeps the session as it is; Rewind takes it back to before the text.'], decisions: ['continue', 'rewind', 'checkpoint'], detail: { at: '2026-12-25T14:02:00.000Z', by: 'docs.example.com' } } as never),
  restart: cardOf({ name: 'special restart', kind: 'netguard-resume', hsid: BILLING, lines: ["Totals couldn't restart without network."], decisions: ['allow', 'deny'], detail: { at: '2026-12-25T14:03:00.000Z', why: 'no network' } } as never),
  reset: cardOf({ name: 'special reset', kind: 'session-reset', hsid: BILLING, lines: ['Restart from a checkpoint: ready to review.'], decisions: ['deny'], detail: {} } as never),
};

function deskChain(o: { owned?: boolean; special?: 'outside' | 'restart' | 'reset'; modFail?: boolean; ask?: boolean; always?: boolean; paths?: boolean; names?: boolean; marks?: boolean; extraCards?: boolean; mcpCard?: boolean; mcpBatch?: boolean; relayCard?: boolean; voice?: 'armed' | 'crashed' | 'talk'; talk?: 'spoken' | 'choices' | 'multi'; model?: 'switched' | 'unconfirmed'; offer?: 'slip' | 'muted'; host?: 'slips' | 'long'; removed?: boolean } = {}): Chain {
  const c = new Chain();
  // the previous boot: twelve past sessions
  c.add(T('08:00', '2026-10-06'), 'daemon.start', { version: '8.0.0', pid: 3110 });
  PAST.forEach(([label, repo, day], i) => {
    const hsid = hsidOf(`past ${label}`);
    const s = { session: hsid, repo };
    c.add(T(`1${i % 8}:00`, day), 'session.open', { hsid, backend: 'claude', model: 'claude', cwd: `/Users/matt/code/${repo}` }, s);
    c.add(T(`1${i % 8}:20`, day), 'turn.result', { hsid, subtype: 'success', cost: 0.31, usage: { tokens: 40213 } }, s);
    c.add(T(`1${i % 8}:21`, day), 'session.exited', { hsid, reason: 'stopped', code: 0 }, s);
  });
  // today's boot
  c.add(T('13:00'), 'daemon.start', { version: '8.0.0', pid: 4242 });
  c.add(T('13:00:01'), 'socket.web.listen', { port: 7311 });
  for (const a of ACTIVE) c.add(a.key === 'atelier' ? T('13:30') : a.key === 'warpline' ? T('13:40') : a.key === 'billing' ? T('13:58') : a.key === 'ledgerette' ? T('14:02') : T('14:03'), 'session.open', { hsid: a.hsid, backend: 'claude', model: o.model && a.key === 'billing' ? 'haiku' : 'claude', cwd: a.cwd, ...(a.key === 'atelier' ? { branch: 'fix/gnomon-session-panel' } : {}), ...(o.owned && a.key === 'billing' ? { by: HUMAN_PRINCIPAL } : {}) }, { session: a.hsid, repo: a.repo });
  const on = (key: string, at: string, kind: string, payload: Record<string, unknown>, principal?: string): void => {
    const a = A(key);
    c.add(at, kind, { hsid: a.hsid, ...payload }, { session: a.hsid, repo: a.repo, ...(principal ? { principal } : {}) });
  };
  const ev = (key: string, at: string, line: string): void => on(key, at, 'turn.event', { type: (JSON.parse(line) as { type: string }).type, line }, SESSION_PRINCIPAL);
  const ask = (key: string, at: string, text: string): void => {
    on(key, at, 'turn.sent', { bytes: text.length, contentHash: sha256Tagged(text), source: 'gui' });
    ev(key, at.replace(/\.000Z$/, '.400Z'), userLine(text));
  };

  // #gui-mod-setup: billing's session started with a mod server that failed (Claude's init lists it failed)
  if (o.modFail) ev('billing', T('13:58:02'), JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus', mcp_servers: [{ name: 'paradigm', status: 'connected' }, { name: 'gm_gnomon_constellation', status: 'failed' }] }));
  // atelier: idle
  ask('atelier', T('13:30:10'), 'Tighten the tells copy on the landing card.');
  ev('atelier', T('13:49'), textLine('Done: the landing card now reads "Your tells, kept in one place." I left the longer version in tells.md.'));
  on('atelier', T('13:50'), 'turn.result', { subtype: 'success', cost: 0.0811, usage: { tokens: 12408 } });

  // warpline: a KNOT
  ask('warpline', T('13:40:10'), 'Run fsck on the selvage and seal v3.');
  ev('warpline', T('13:41'), toolLine(['Bash', { command: 'warpline fsck --all', description: 'Check every strand' }]));
  on('warpline', T('13:59'), 'turn.result', { subtype: 'success', cost: 0.1422, usage: { tokens: 22950 } });
  on('warpline', T('14:00'), 'warpline.knot', { strands: ['a3f1c2', '9c0e77'], path: 'src/seal.ts' });

  // billing: the focused chat (user message, the activity, the agent's reply), its permission card pending
  ask('billing', T('14:05:05'), 'Totals are off by a cent on 3-line orders. Find out why.');
  ev('billing', T('14:05:12'), toolLine(['Read', { file_path: 'src/totals.ts' }]));
  ev('billing', T('14:05:18'), toolLine(['Read', { file_path: 'src/discount.ts' }], ['Read', { file_path: 'src/order.ts' }], ['Read', { file_path: 'src/line-item.ts' }], ['Read', { file_path: 'src/rounding.ts' }], ['Read', { file_path: 'test/totals.test.ts' }]));
  ev('billing', T('14:05:27'), toolLine(['Bash', { command: 'pnpm test totals', description: '12 passed, 3.1s' }]));
  ev('billing', T('14:05:35'), toolLine(['Bash', { command: 'node scripts/repro.js', description: 'Reproduce the 3-line order' }]));
  ev('billing', T('14:05:46'), textLine('I found why the totals drift: **applyDiscount()** rounds each line before summing, so a 3-line order can be off by a cent. Rounding once at the end matches the invoice PDF and is a two-line change in `totals.ts`. I’d like to run the billing tests to confirm.'));
  // #gui-host-hints: a reply naming what does not run in Gnomon; host slips under it (Mika's shots)
  if (o.host === 'slips') ev('billing', T('14:05:46.500'), textLine('To check the totals against the live database, add the Neon tools: run `/plugin marketplace add neondatabase/agent-skills`, then `/plugin install neon@agent-skills`. After that, restart the session so the new MCP server loads, and confirm it with `/mcp`.'));
  if (o.host === 'long') ev('billing', T('14:05:48'), textLine('The skills live in a fork. Run `/plugin marketplace add git@github.com:an-unusually-long-organisation-name/billing-reconciliation-agent-skills-and-hooks-collection.git` and then type /reconcile-ledger in the chat.'));

  // #gui-offer-slip: the kernel's offer.shown under the billing reply (the #offer-router disposed its ```offer block)
  const shown = (at: string, offerId: string, mod: string, kind: string, question: string, title: string, contextIn: string[]): void => on('billing', at, 'offer.shown', { offerId, mod, kind, phase: 'synthesize', title, question, replyTurnId: `turn:${BILLING}/1`, contextIn });
  if (o.offer === 'slip') shown(T('14:05:47'), OFFER_ID, 'ascend42.constellation', 'map-the-idea', 'Map the rounding paths on the Constellation board before the fix?', 'Map it', ['recent-messages', 'open-files']);
  if (o.offer === 'muted') {
    shown(T('14:05:47'), OFFER_MUTED_ID, 'ascend42.neurons', 'keep-finding', 'Keep “round once at the end” in Neurons?', 'Keep it', ['recent-messages']);
    on('billing', T('14:05:55'), 'offer.decided', { offerId: OFFER_MUTED_ID, decision: 'not-now' });
    ev('billing', T('14:06:20'), textLine('The fix is staged: one rounding call at the end of `totals()`. The tests are next once you allow the run.'));
    shown(T('14:06:21'), OFFER_QUIET_ID, 'ascend42.neurons', 'keep-finding', 'Keep the fix note in Neurons?', 'Keep it', ['recent-messages']);
  }

  // #gui-model-picker: billing opened on haiku, then the human switched it mid-session (8.0:model-switch)
  if (o.model) {
    const fresh = `permit:v1:${ulid('model switch permit')}`;
    on('billing', T('14:05:50'), 'request.session.model', { model: 'sonnet' });
    on('billing', T('14:05:51'), 'session.model', { from: 'haiku', to: 'sonnet', permitId: fresh, outcome: o.model === 'switched' ? 'switched' : 'timeout' });
  }

  // ledgerette: tsc failed, the session exited
  ask('ledgerette', T('14:02:10'), 'Run CI for packages/ledger.');
  ev('ledgerette', T('14:02:30'), toolLine(['Bash', { command: 'pnpm -C packages/ledger tsc --noEmit', description: 'Typecheck the ledger' }]));
  on('ledgerette', T('14:04'), 'turn.result', { subtype: 'error_during_execution', isError: true, cost: 0.0213, usage: { tokens: 5120 } });
  on('ledgerette', T('14:04:02'), 'session.exited', { reason: 'error', code: 2 });

  // gnomon-web: streaming
  ask('gnomon-web', T('14:03:10'), 'Wire the settings page to the new kit.');
  ev('gnomon-web', T('14:05'), toolLine(['Edit', { file_path: 'src/pages/settings.tsx' }]));
  on('gnomon-web', T('14:08'), 'turn.partial', { n: 1 });
  on('gnomon-web', T('14:08:02'), 'turn.partial', { n: 2 });

  // the stack: knot, failed session, permission, paused/diff (arrival order)
  const at = ['14:00:01', '14:04:03', '14:06:10', '14:07'];
  DESK_CARDS.forEach((card, i) => {
    const hsid = card.hsid as string;
    const a = ACTIVE.find((x) => x.hsid === hsid)!;
    c.add(T(at[i]!), 'approval.request', { card, flags: card.flags ?? [], ...(card.kind === 'permission' ? { tool: 'Bash', tool_input: { command: 'pnpm test --filter billing' } } : {}) }, { session: hsid, repo: a.repo });
  });
  // TD-2026-10-23-939 follow-up: the scoped always choices on an Edit card and a Bash card, pinned in billing (Mika's shots)
  if (o.ask) c.add(T('14:07:40'), 'approval.request', { card: BILLING_ASK_CARD, flags: [], tool: 'AskUserQuestion' }, { session: BILLING, repo: 'billing' });
  if (o.always)
    ALWAYS_CARDS.forEach((card, i) => c.add(T(`14:07:3${i}`), 'approval.request', { card, flags: [], ...(i === 0 ? { tool: 'Edit', tool_input: ALWAYS_EDIT_INPUT } : { tool: 'Bash', tool_input: ALWAYS_BASH_INPUT }) }, { session: BILLING, repo: 'billing' }));
  if (o.paths) PATH_CARDS.forEach((card, i) => c.add(T(`14:07:3${i}`), 'approval.request', { card, flags: card.flags ?? [], tool: 'Write', tool_input: PATH_INPUTS[i] }, { session: BILLING, repo: 'billing' }));
  if (o.names) NAME_CARDS.forEach((x, i) => c.add(T(`14:07:${30 + i}`), 'approval.request', { ...x, flags: x.card.flags ?? [] }, x.card.hsid ? { session: BILLING, repo: 'billing' } : {}));
  if (o.marks) MARKS_CARDS.forEach((card, i) => c.add(T(`14:07:${30 + i}`), 'approval.request', { card, flags: card.flags ?? [] }, { session: BILLING, repo: 'billing' }));
  // #gui-mcp-servers: the root card Settings › MCP servers raised (⊙ gnomon family), waiting in the stack (Mika's shots)
  if (o.mcpCard) c.add(T('14:07:40'), 'approval.request', { card: MCP_CARD, flags: [] }, {});
  // #batch-card: one root card for four servers, its body scrolls inside the card (Mika's shots)
  if (o.relayCard) c.add(T('14:09:10'), 'approval.request', { card: RELAY_CARD, flags: [] }, {});
  if (o.mcpBatch) c.add(T('14:08:10'), 'approval.request', { card: MCP_BATCH_CARD, flags: [] }, {});
  if (o.extraCards)
    EXTRA_CARDS.forEach((card, i) => {
      const hsid = typeof card.hsid === 'string' ? card.hsid : null;
      const a = hsid ? ACTIVE.find((x) => x.hsid === hsid)! : null;
      c.add(T(`14:1${i}`), 'approval.request', { card, flags: [] }, a ? { session: a.hsid, repo: a.repo } : {});
    });

  if (o.special) c.add(T('14:12:00'), 'approval.request', { card: SPECIAL_CARDS[o.special], flags: [] }, { session: BILLING, repo: 'billing' });

  if (o.voice) {
    const voiceSessionId = `vs:${ulid('voice session')}`;
    c.add(T('14:06:30'), 'voice.session.start', { hsid: BILLING, mode: 'conversation', voiceSessionId }, { session: BILLING, repo: 'billing', principal: HUMAN_PRINCIPAL });
    if (o.talk) {
      // table talk: the reply's speak block, the kernel's one speakable row (turnSeq set in talkFixture), then one
      // playback row per sentence from the pipelined TTS (the third cut off by a barge-in)
      const said = o.talk === 'choices' ? 'The rounding fix is in and the tests pass. Should I open the pull request now?' : o.talk === 'multi' ? 'The rounding fix is in. Which checks should I add to the pull request?' : 'The rounding fix is in. All twelve billing tests pass. The invoice PDF now matches the totals.';
      const body = o.talk === 'choices' ? `A  Yes, open it against main.\nB  No, wait until I have read the diff.` : o.talk === 'multi' ? `Pick any of these:\n\n1. Run the twelve billing tests\n2. Typecheck the package\n3. Re-render the three sample invoices\n4. Re-run the invoice snapshot job against last month's twelve real customer orders` : 'I rounded once at the end of `totals.ts`; the three-line order now totals $41.07, as on the invoice.';
      ev('billing', T('14:09'), textLine(`\`\`\`speak\n${said}\n\`\`\`\n\n${body}`));
      on('billing', T('14:09:01'), 'voice.turn.agent', { source: 'kernel-speakable', turnSeq: 0, items: [{ kind: 'reply', text: said, from: 'block' }] });
      if (o.talk === 'spoken') {
        const sentences = said.split(/(?<=\.) /);
        sentences.forEach((sentence, i) => {
          const t0 = Date.parse(T(`14:09:0${2 + i * 2}`));
          const cut = i === sentences.length - 1;
          if (cut) on('billing', T(`14:09:0${3 + i * 2}`), 'voice.bargein', { turnId: `a${i}`, atMs: t0 + 900, heardText: 'wait' }, `p:${PREVIEW_NS}/voice`);
          on('billing', T(`14:09:0${3 + i * 2}.500`), 'voice.turn.agent', { turnId: `a${i}`, t0, t1: t0 + (cut ? 900 : 1800), textPlanned: sentence, textSpoken: cut ? '' : sentence, ...(cut ? { interrupted: true } : {}) }, `p:${PREVIEW_NS}/voice`);
        });
      }
    }
    if (o.voice === 'armed') c.add(T('14:08:05'), 'voice.turn.user', { hsid: BILLING, partial: true, turnId: `vt:${ulid('voice turn')}`, text: 'and while you are in there check the', speakerId: `spk:${PREVIEW_NS}/matt` }, { session: BILLING, repo: 'billing', principal: `p:${PREVIEW_NS}/voice` });
  }
  if (o.removed) {
    // #gui-session-hide (8.2:session-hide): an orphan of the old kernel it could not stop (it may still be running), the
    // failed ledgerette session (its card still in the stack) and a past session, all three removed from the sidebar
    const s = { session: REMOVED_ORPHAN, repo: 'neurons' };
    c.add(T('11:00', '2026-10-06'), 'session.open', { hsid: REMOVED_ORPHAN, backend: 'claude', model: 'claude', cwd: '/Users/matt/code/neurons' }, s);
    c.add(T('13:00:02'), 'session.orphaned', { spawnId: `spawn:${ulid('removed orphan')}`, hsid: REMOVED_ORPHAN, pid: 4011, pgid: 4011, probe: 'stale-boot', action: 'none', fidelity: 'full' }, s);
    for (const [hsid, repo, at] of REMOVED_HSIDS()) c.add(at, 'request.session.hide', { hsid, hidden: true }, { session: hsid, repo });
    for (const [hsid, repo, at] of REMOVED_HSIDS()) c.add(at.replace(/\.000Z$/, '.200Z'), 'session.hidden', { hsid, hidden: true }, { session: hsid, repo });
  }
  return c;
}
export const REMOVED_ORPHAN = hsidOf('removed orphan neurons');
const REMOVED_HSIDS = (): Array<[string, string, string]> => [
  [REMOVED_ORPHAN, 'neurons', T('14:10:01')],
  [A('ledgerette').hsid, 'ledgerette', T('14:10:02')],
  [hsidOf('past ledgerette import'), 'ledgerette', T('14:10:03')],
];
/** status.sessionsHidden of the removed fixtures (the kernel's authority) */
export const REMOVED_LIST = (): string[] => REMOVED_HSIDS().map(([h]) => h);

/* ── status (the kernel's `status` result, as the page reads it) ─── */

function runModes(o: { editsByRule?: string } = {}): Record<string, unknown> {
  const live = ACTIVE.filter((a) => a.key !== 'ledgerette');
  return { sessions: live.map((a) => ({ hsid: a.hsid, repo: a.repo, chosen: a.key === 'atelier' ? 'auto-edits' : 'ask', source: 'repo', ceiling: 'auto-edits', effective: a.key === 'atelier' ? 'auto-edits' : 'ask', level: 'L1', ...(o.editsByRule && a.key === 'billing' ? { editsByRule: o.editsByRule } : {}) })) };
}

function statusOf(voice: Record<string, unknown>, o: { runModes?: boolean; editsByRule?: string } = {}): Record<string, unknown> {
  return { principalKind: 'human', version: '8.0.0', ...(o.runModes === false ? {} : { runModes: runModes(o) }), voice };
}

const VOICE_RUNNING = { attached: false, clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false }, enrolled: [{ name: 'matt' }], maxMode: 'conversation', ambientIdleMs: 600_000 };
const attached = (since: string): Record<string, unknown> => ({ attached: true, hsid: BILLING, ceiling: 'conversation', since, idleAt: null, voiceSessionId: `vs:${ulid('voice session')}`, turns: 2, echoTailMs: 400, ambientIdleMs: 600_000, maxMode: 'conversation', ambientConfirmed: true, enrolled: [{ name: 'matt' }] });

/**
 * Founder field report 2026-10-23 (the mic restart loop with AirPods; "a clear input selection inside gnomon"): the
 * voice app's mic as status.voice.mic reports it (kernel voice-requests.ts MicReport) and the kernel-held inputChoice.
 * Real CoreAudio UIDs and transport words (gnomon-voice-io InputDevices.swift); names up to the kernel's 80-char cap.
 */
const AIRPODS = { id: 'A8-91-3D-52-7E-10:input', name: 'Matt’s AirPods Pro (2nd generation) Hands-Free AG Audio', transport: 'bluetooth', sampleRate: 24000 };
const BUILTIN = { id: 'BuiltInMicrophoneDevice', name: 'MacBook Pro Microphone', transport: 'built-in', sampleRate: 48000 };
const MIC_INPUTS = [
  BUILTIN,
  AIRPODS,
  { id: 'AppleUSBAudioEngine:Shure Inc:Shure MV7+:2140000:1', name: 'Shure MV7+ Podcast Microphone', transport: 'usb', sampleRate: 48000 },
  { id: 'AppleUSBAudioEngine:Apple Inc.:Studio Display:9A1C:6', name: 'Studio Display Microphone', transport: 'usb', sampleRate: 48000 },
  { id: 'BlackHole2ch_UID', name: 'BlackHole 2ch', transport: 'virtual', sampleRate: 48000 },
];
const devOf = (d: { name: string; transport: string; sampleRate: number }) => ({ name: d.name, transport: d.transport, sampleRate: d.sampleRate });
const micStatus = (mic: Record<string, unknown>, choice: { id: string | null; name: string | null } = { id: null, name: null }): Record<string, unknown> =>
  statusOf({ ...attached(T('14:06:30')), clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false }, mic: { aec: null, fault: null, on: true, inputs: MIC_INPUTS, selected: choice.id, missing: false, at: T('14:08:00'), ...mic }, inputChoice: choice });
const MIC_FIXTURES = {
  'voice-mic-fault': fixture('voice-mic-fault', 'Dictate attached; the mic turned itself off (restart loop: the input kept changing)', deskChain({ voice: 'armed' }), micStatus({ device: null, on: false, fault: { code: 'restart-loop', text: 'The mic kept restarting because the input device kept changing, so Gnomon turned it off.' } }, { id: AIRPODS.id, name: AIRPODS.name }), BILLING),
  'voice-mic-missing': fixture('voice-mic-missing', 'Dictate attached; the chosen mic (an Elgato) is unplugged, listening on the built-in mic', deskChain({ voice: 'armed' }), micStatus({ device: devOf(BUILTIN), aec: 'vpio', missing: true, level: 0.3 }, { id: 'AppleUSBAudioEngine:Elgato:Wave:3:BA1C:1', name: 'Elgato Wave:3' }), BILLING),
  'voice-input': fixture('voice-input', 'Voice settings with the input row: AirPods chosen (a long name), headphones so no echo cancel', deskChain({ voice: 'armed' }), micStatus({ device: devOf(AIRPODS), aec: 'headphones', level: 0.55 }, { id: AIRPODS.id, name: AIRPODS.name }), BILLING, false, { open: 'voice-settings' }),
};

/* ── #gui-room: the room design's cast (luna-room-ui.md, room-ui-mock.html): atelier with one session; billing with
   three sessions on two lanes and one hidden; gnomon-web folded with a card; ledgerette failed; warpline pinned with
   nothing live; a plain folder. `many`: one location with twelve sessions and a long plain folder. ── */
const roomIdOf = (name: string): string => sha256Tagged(`preview repo ${name}`);
const leaseIdOf = (name: string): string => `lease:${ulid(`lease ${name}`)}`;
const R = {
  atelier: hsidOf('room atelier'),
  ui: hsidOf('room billing-ui'),
  docs: hsidOf('room billing-docs'),
  api: hsidOf('room billing-api'),
  hidden: hsidOf('room billing-hidden'),
  web1: hsidOf('room web 1'),
  web2: hsidOf('room web 2'),
  ledger: hsidOf('room ledgerette'),
  scratch: hsidOf('room scratch'),
};
const WARP = Array.from({ length: 12 }, (_, i) => hsidOf(`room warp ${i}`));
const WARP_NAMES = ['warp-core', 'warp-net', 'warp-seal', 'warp-docs', 'warp-bench', 'warp-lint', 'warp-fsck', 'warp-cli', 'warp-ui', 'warp-ci', 'warp-notes', 'warp-release'];
const NORTHWIND = hsidOf('room northwind');
function roomsChain(many = false): Chain {
  const c = new Chain();
  c.add(T('09:00', '2026-10-17'), 'daemon.start', { version: '8.0.0', pid: 3110 });
  PAST.forEach(([label, repo, day], i) => {
    const hsid = hsidOf(`past ${label}`);
    const s = { session: hsid, repo };
    c.add(T(`1${i % 8}:00`, day), 'session.open', { hsid, backend: 'claude', model: 'claude', cwd: `/Users/matt/code/${repo}` }, s);
    c.add(T(`1${i % 8}:21`, day), 'session.exited', { hsid, reason: 'stopped', code: 0 }, s);
  });
  c.add(T('13:00'), 'daemon.start', { version: '8.0.0', pid: 4242 });
  const open = (hsid: string, at: string, repo: string | null, cwd: string, o: { name?: string; say?: string; worktree?: string; branch?: string } = {}): { session: string; repo?: string } => {
    const s = { session: hsid, ...(repo ? { repo } : {}) };
    c.add(T(at), 'session.open', { hsid, backend: 'claude', model: 'claude', cwd, by: 'human', ...(o.worktree ? { worktree: o.worktree } : {}), ...(o.branch ? { branch: o.branch } : {}) }, s);
    if (o.name) c.add(T(`${at}:05`), 'session.renamed', { hsid, name: o.name }, s);
    if (o.say) {
      c.add(T(`${at}:10`), 'turn.sent', { hsid, bytes: o.say.length, contentHash: sha256Tagged(o.say), source: 'gui' }, s);
      c.add(T(`${at}:11`), 'turn.event', { hsid, type: 'user', line: userLine(o.say) }, { ...s, principal: SESSION_PRINCIPAL });
    }
    return s;
  };
  const working = (hsid: string, at: string, s: { session: string; repo?: string }): void => c.add(T(at), 'turn.partial', { hsid, n: 1 }, s);
  const idle = (hsid: string, at: string, s: { session: string; repo?: string }): void => c.add(T(at), 'turn.result', { hsid, subtype: 'success', cost: 0.2, usage: { tokens: 20110 } }, s);
  const card = (name: string, hsid: string, at: string, repo: string): void => {
    const k = cardOf({ name, kind: 'permission', hsid, lines: ['The session asks to run Bash', `repo: ${repo}`, 'command: pnpm test', 'description: Run the tests'], detail: { tool: 'Bash', inputHash: sha256Tagged(`${name} input`) }, decisions: ['allow', 'deny'] });
    c.add(T(at), 'approval.request', { card: k, flags: [], tool: 'Bash', tool_input: { command: 'pnpm test' } }, { session: hsid, repo });
  };
  working(R.atelier, '13:31', open(R.atelier, '13:30', 'atelier', '/Users/matt/code/atelier', { say: 'fix the session panel tether' }));
  const ui = open(R.ui, '13:40', 'billing', '/Users/matt/code/billing', { name: 'billing-ui', say: 'fix invoice rounding', branch: 'main' });
  working(R.ui, '14:05', ui);
  card('room billing-ui bash', R.ui, '14:06', 'billing');
  idle(R.docs, '13:55', open(R.docs, '13:45', 'billing', '/Users/matt/code/billing', { name: 'billing-docs', say: 'update the billing docs', branch: 'main' }));
  working(R.api, '14:06', open(R.api, '13:50', 'billing', '/Users/matt/code/billing', { name: 'billing-api', say: 'round once in the totals route', worktree: '/Users/matt/code/billing/.claude/worktrees/fix-rounding', branch: 'fix/rounding-once' }));
  const w1 = open(R.web1, '13:52', 'gnomon-web', '/Users/matt/code/gnomon-web', { say: 'tighten the landing copy' });
  working(R.web1, '14:04', w1);
  card('room web bash', R.web1, '14:05', 'gnomon-web');
  idle(R.web2, '14:01', open(R.web2, '13:56', 'gnomon-web', '/Users/matt/code/gnomon-web', { say: 'check the auth redirect' }));
  const led = open(R.ledger, '14:02', 'ledgerette', '/Users/matt/code/ledgerette');
  c.add(T('14:04'), 'session.exited', { hsid: R.ledger, reason: 'error', code: 2 }, led);
  idle(R.scratch, '14:04', open(R.scratch, '13:35', null, '/Users/matt/Desktop/scratch', { say: 'draft the Q1 investor note' }));
  if (many) {
    WARP.forEach((hsid, i) => {
      const s = open(hsid, `13:${String(10 + i)}`, 'warpline', '/Users/matt/code/warpline', { name: WARP_NAMES[i]!, say: `warpline task ${i + 1}` });
      if (i === 0 || i === 4 || i === 9) working(hsid, '14:06', s);
      else idle(hsid, `13:${String(40 + i)}`, s);
    });
    card('room warp bash', WARP[1]!, '14:05', 'warpline');
    idle(NORTHWIND, '13:59', open(NORTHWIND, '13:20', null, '/Users/matt/Documents/clients/northwind-renewal-2027', { say: 'move invoice rounding into the shared money module and keep the old export' }));
    // plain folders whose names hold spaces, dots, brackets and non-Latin letters (the middle cut must not move a mark)
    idle(hsidOf('room odd 1'), '13:58', open(hsidOf('room odd 1'), '13:21', null, '/Users/matt/Documents/clients/Q1 notes v2.1 (final).d', { say: 'tidy the notes' }));
    idle(hsidOf('room odd 2'), '13:57', open(hsidOf('room odd 2'), '13:22', null, '/Users/matt/Documents/проекты/שלום-עולם-договор-2027', { say: 'check the contract dates' }));
  }
  return c;
}
/** What the kernel cannot name, in billing: the main checkout on an unnamed branch and three edits of files with no path. */
function roomsUnnamedRows(): NonNullable<Fixture['after']> {
  const repoId = roomIdOf('billing');
  return [
    { at: T('14:03'), kind: 'room.lane', payload: { repoId, lane: { kind: 'main' }, from: 'refs/heads/main', to: 'unnamed' } },
    { at: T('14:04'), kind: 'room.overlap', payload: { repoId, hsid: R.docs, other: R.ui, via: 'lease', leaseId: leaseIdOf('ui totals') } },
    { at: T('14:05'), kind: 'room.overlap', payload: { repoId, hsid: R.ui, other: R.docs, via: 'lease', leaseId: leaseIdOf('docs docs') } },
    { at: T('14:06'), kind: 'room.overlap', payload: { repoId, hsid: R.docs, other: R.ui, via: 'footprint' } },
  ];
}
/** The room status beside it: the sessions in the main checkout show no branch. */
function roomsUnnamedStatus(): Record<string, unknown> {
  const s = roomsStatus() as { rooms: Array<{ label: string; participants: Array<Record<string, unknown>> }> };
  for (const p of s.rooms.find((r) => r.label === 'billing')!.participants) if ((p.lane as { kind: string }).kind === 'main') delete p.branch;
  return s as unknown as Record<string, unknown>;
}
function roomsStatus(many = false): Record<string, unknown> {
  const main = { kind: 'main' };
  const part = (hsid: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ hsid, lane: main, view: 'full', state: 'idle', lastActiveAt: T('14:06'), tainted: false, footprint: { n: 0, paths: [] }, leases: [], ...o });
  const lease = (name: string, holder: string, target: Record<string, string>, o: Record<string, unknown> = {}): Record<string, unknown> => ({ leaseId: leaseIdOf(name), gen: 1, holder, lane: main, target, scope: 'lane', mode: 'exclusive', state: 'advisory', stale: false, expiresAt: T('14:45'), ...o });
  const wt = { kind: 'wt', name: 'fix-rounding' };
  const rooms: Record<string, unknown>[] = [
    { repoId: roomIdOf('atelier'), label: 'atelier', participants: [part(R.atelier, { branch: 'main', state: 'working' })], hidden: { n: 0 }, leases: [] },
    {
      repoId: roomIdOf('billing'),
      label: 'billing',
      participants: [
        part(R.ui, { branch: 'main', state: 'waiting-on-human', footprint: { n: 2, paths: ['src/totals/round.ts', 'src/totals/sum.ts'] }, status: { text: 'rounding once, in the totals module', at: T('14:05'), tainted: false }, leases: [leaseIdOf('ui totals')] }),
        part(R.docs, { branch: 'main', tainted: true, lastActiveAt: T('13:55'), status: { text: 'reading the billing guide', at: T('13:54'), tainted: true }, leases: [leaseIdOf('docs docs')] }),
        part(R.hidden, { view: 'lane-leases', leases: [leaseIdOf('hidden git')] }),
        part(R.api, { lane: wt, branch: 'fix/rounding-once', state: 'working', leases: [leaseIdOf('api routes')] }),
      ],
      hidden: { n: 1 },
      leases: [
        lease('ui totals', R.ui, { path: 'src/totals/' }, { state: 'enforced', gen: 2 }),
        lease('docs docs', R.docs, { path: 'docs/' }, { stale: true, note: 'the billing guide' }),
        lease('hidden git', R.hidden, { resource: 'git' }, { state: 'enforced', expiresAt: T('14:24') }),
        lease('api routes', R.api, { path: 'src/routes/' }, { lane: wt }),
      ],
    },
    { repoId: roomIdOf('gnomon-web'), label: 'gnomon-web', participants: [part(R.web1, { branch: 'main', state: 'waiting-on-human' }), part(R.web2, { branch: 'main' })], hidden: { n: 0 }, leases: [] },
  ];
  // warpline: twelve sessions (the Leases heading starts below the left column's foot), an enforced path lease inside
  // its last five minutes (the preview's clock starts at 14:07:10, so its ending notice shows until 14:11:30) and one
  // not yet there, and a hidden participant (as billing's in `rooms`: one the page does not hold as removed)
  if (many)
    rooms.push({
      repoId: roomIdOf('warpline'),
      label: 'warpline',
      participants: [
        ...WARP.map((hsid, i) => part(hsid, { branch: 'main', state: i === 0 || i === 4 || i === 9 ? 'working' : i === 1 ? 'waiting-on-human' : 'idle', leases: i === 0 ? [leaseIdOf('warp core')] : i === 2 ? [leaseIdOf('warp seal')] : i === 4 ? [leaseIdOf('warp bench')] : [] })),
        part(hsidOf('room warp unread'), { view: 'lane-leases' }),
      ],
      hidden: { n: 1 },
      leases: [lease('warp core', WARP[0]!, { path: 'src/seal/' }), lease('warp seal', WARP[2]!, { path: 'src/seal/keys/' }, { state: 'enforced', gen: 2, expiresAt: T('14:11:30') }), lease('warp bench', WARP[4]!, { path: 'bench/' }, { state: 'enforced', gen: 2, expiresAt: T('14:40') })],
    });
  return { ...statusOf(VOICE_RUNNING), rooms };
}
const ROOMS_PREFS = { rev: 1, values: { groupsCollapsed: [roomIdOf('gnomon-web')], pinnedLocations: [folderLocationHash('/Users/matt/code/warpline')] } };

/** S5: the Workshop's declared view as #mod-host status reports a running mod's views. */
const WORKSHOP_VIEW = { name: 'gnomon.workshop', viewId: 'workshop.strip', slot: 'sidebar', placement: 'append', dev: false };

function fixture(name: string, title: string, c: Chain, status: Record<string, unknown>, focus: string | null, workshop = false, extra: Pick<Fixture, 'choice' | 'open' | 'rulesState' | 'prefs' | 'after'> = {}): Fixture {
  return { name, title, rows: c.rows(), status, focus, workshop, ...extra };
}

/** #gui-settings: what the sheet reads beyond the desk (today's grant, the served bundle, the kernel key). */
/**
 * #gui-mcp-servers (Mika's review): status.mcp as the kernel builds it (mcp-server-cards.ts status, mcpServerRow), with
 * the servers a Paradigm user carries between projects: one on everywhere, a plugin over https with a header, npx that
 * downloads at launch, a shell wrapper changed since it was turned on, a long sse name, one not on the session PATH,
 * the Paradigm plugin copy the first-party server covers, and billing's own .mcp.json and local servers.
 * (Remote URLs are left out: src/ carries no remote address, test/gui.test.ts; the row then shows its host.)
 */
const MCP_BILLING = '/Users/matt/code/billing';
const mcpRow = (o: Record<string, unknown>): Record<string, unknown> => ({ source: 'user', repo: null, plugin: null, transport: 'stdio', command: null, args: [], url: null, host: null, envNames: [], headerNames: [], needs: [], shell: null, fetches: null, inline: null, autoAllowed: [], problems: [], on: { all: false, repos: [] }, changed: false, sessionName: o.name, ...o });
const MCP_SERVERS = [
  mcpRow({ id: 'user::neurons', name: 'neurons', command: '/Users/matt/.npm-global/bin/neurons-mcp', args: ['--vault', '/Users/matt/neurons'], envNames: ['NEURONS_VAULT'], autoAllowed: ['mcp__neurons__*'], on: { all: true, repos: [] } }),
  mcpRow({ id: 'user::pencil', name: 'pencil', command: '/opt/homebrew/bin/npx', args: ['-y', '@pencil-dev/mcp-server@latest'], fetches: 'npx' }),
  mcpRow({ id: 'plugin:neon@claude-plugins-official:neon', name: 'neon', sessionName: 'plugin_neon_neon', source: 'plugin', plugin: { id: 'neon@claude-plugins-official', version: '1.4.2' }, transport: 'http', url: null, host: 'mcp.neon.tech', headerNames: ['Authorization'], on: { all: false, repos: ['/Users/matt/code/warpline'] } }),
  mcpRow({ id: 'user::github', name: 'github', command: '/bin/sh', args: ['-c', 'GITHUB_PERSONAL_ACCESS_TOKEN=$(gh auth token) exec github-mcp-server stdio'], shell: 'sh -c', needs: ['GITHUB_PERSONAL_ACCESS_TOKEN'], changed: true }),
  mcpRow({ id: 'user::linear-issues-and-projects-for-the-atelier-team', name: 'linear-issues-and-projects-for-the-atelier-team', transport: 'sse', url: null, host: 'mcp.linear.app', headerNames: ['Authorization', 'X-Linear-Workspace'] }),
  mcpRow({ id: 'user::sentry', name: 'sentry', command: 'sentry-mcp', problems: [{ code: 'command', text: 'sentry-mcp is not on the session PATH (/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/Users/matt/.npm-global/bin)' }] }),
  mcpRow({ id: 'plugin:paradigm@a-company:paradigm', name: 'paradigm', sessionName: 'plugin_paradigm_paradigm', source: 'plugin', plugin: { id: 'paradigm@a-company', version: '7.9.0' }, command: '/Users/matt/.claude/plugins/cache/a-company/paradigm/7.9.0/bin/paradigm-mcp', problems: [{ code: 'first-party', text: 'Gnomon runs the Paradigm MCP itself in every session (first-party), so this plugin copy stays off' }] }),
];
const MCP_REPO_SERVERS = [
  mcpRow({ id: `project:${MCP_BILLING}:stripe-mock`, name: 'stripe-mock', source: 'project', repo: MCP_BILLING, command: `${MCP_BILLING}/tools/stripe-mock/server.js`, needs: ['STRIPE_TEST_KEY'] }),
  mcpRow({ id: `local:${MCP_BILLING}:postgres`, name: 'postgres', source: 'local', repo: MCP_BILLING, command: '/opt/homebrew/bin/pg-mcp', args: ['postgres://localhost/billing_dev'], on: { all: false, repos: [MCP_BILLING] } }),
];
function mcpStatus(o: { servers?: boolean; repo?: boolean; fp?: 'on' | 'off' | 'missing'; windows?: boolean; pending?: boolean; batch?: boolean } = {}): Record<string, unknown> {
  const fp = o.fp ?? 'on';
  return {
    mcp: {
      offered: true,
      platform: o.windows ? 'win32' : 'darwin',
      unsupported: o.windows ? 'platform' : null,
      envFile: '~/.gnomon/loop-env',
      firstParty: { id: 'first-party:paradigm', name: 'paradigm', on: fp === 'on', available: fp !== 'missing', ...(fp === 'missing' ? { why: 'paradigm-mcp is not installed (npm install -g @a-company/paradigm)' } : { version: '7.9.0', dir: '/Users/matt/code/a-paradigm/packages/paradigm', linked: true, autoAllowed: ['mcp__paradigm'] }) },
      servers: o.servers === false ? [] : MCP_SERVERS,
      repos: [{ repo: MCP_BILLING, folder: 'billing', hsids: [BILLING], servers: o.repo === false ? [] : MCP_REPO_SERVERS }],
      pending: o.batch ? MCP_BATCH_DETAIL.servers.map((x) => ({ cardId: MCP_BATCH_CARD.cardId, id: x.id, scope: x.scope, repo: x.repo })) : o.pending ? [{ cardId: MCP_CARD.cardId, id: 'user::pencil', scope: 'all', repo: null }] : [],
      max: 16,
    },
  };
}

const SETTINGS_STATUS = {
  standing: { built: true, tuples: ['mode.loosen:auto-edits', 'permission:always', 'voice.widen', 'voice-arm:allow', 'daemon-stop:restart'], active: [{ grantId: 'sg:01JPREVIEWGRANT0000000001', tuples: ['mode.loosen:auto-edits', 'permission:always', 'voice.widen'], repos: ['billing'], expiresAt: '2026-10-20T22:00:00.000Z', uses: 3 }] },
  web: { listening: true, port: 7311, bundleHash: 'sha256:53b2cd7a8d74c94306f388e48249f176d37de86a1246995c905d3486db63fc81' },
  kernelKeyId: 'kk:7k2m9q4xa1b2c3d4',
};
/** #gui-rules-view: status.rules with `n` rules over three repos (real words, long ones too), some off. */
function rulesOf(n: number, offEvery = 0): Record<string, unknown> {
  const at = (d: number, h: number, m: number): string => new Date(2026, 9, 20 - d, h, m).toISOString();
  const repos: Array<[string, string]> = [[`sha256:${'1'.repeat(64)}`, 'billing'], [`sha256:${'2'.repeat(64)}`, 'atelier'], [`sha256:${'3'.repeat(64)}`, 'gnomon-web']];
  const words = [
    'this exact command: npm run build',
    'Bash commands starting paradigm lore record …',
    'edits to ~/Documents/GitHub/billing/src/reconcile/eu-subsidiaries/ledger-adjustments.ts',
    'edits in this repo (same as auto-edits)',
    'this exact command: pnpm vitest run test/ledger.test.ts --reporter=dot',
    'Bash commands starting git log …',
    'this exact edit (Edit)',
  ];
  const rules = Array.from({ length: n }, (_, i) => {
    const [repoKey, repoName] = repos[i % 3]!;
    const off = offEvery > 0 && i % offEvery === offEvery - 1;
    return { ruleId: `card:01JPREVIEWRULE${String(i + 1).padStart(12, '0')}`, match: 'exact', tool: 'Bash', repoKey, ...(i % 7 === 6 ? {} : { repoName }), words: words[i % words.length]!.replace('/billing/', `/${repoName}/`).replace('npm run build', i < 7 ? 'npm run build' : `npm run build:${i}`), learnedAt: at(Math.floor(i / 4), 12 - (i % 4), 53 - (i % 50)), hsid: 'hsid:v1:01JPREVIEWSESSION000000001', state: off ? 'off' : 'on', ...(off ? { until: i % 2 ? new Date(2026, 9, 20, 15, 7).toISOString() : null } : {}) };
  });
  return { rules: { built: true, now: new Date(2026, 9, 20, 14, 7).toISOString(), presets: { hour: new Date(2026, 9, 20, 15, 7).toISOString(), tomorrow: new Date(2026, 9, 21, 6, 0).toISOString(), manual: 'manual' }, rules } };
}
const rulesFx = (name: string, title: string, n: number, offEvery: number, rulesState = 'none'): Fixture => fixture(name, title, deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...rulesOf(n, offEvery) }, BILLING, false, { open: 'rules', rulesState });

/** #gui-connected-apps: a desk whose kernel serves connected apps; the focused folder is named by its repo key. */
function appsFx(name: string, title: string, s: AppsScenario, open: boolean): Fixture {
  const st = statusOf(VOICE_RUNNING);
  for (const x of (st.runModes as { sessions: Array<{ hsid: string; repo: string; cwd?: string }> }).sessions) if (x.hsid === BILLING) Object.assign(x, { repo: EXAMPLE_REPOS[0]!.repoKey, cwd: `/Users/example/code/${EXAMPLE_REPOS[0]!.label}` });
  const status = { ...st, ...SETTINGS_STATUS, clickApprovals: { on: true, appBound: s.appBound !== false } };
  return { ...fixture(name, title, deskChain(), status, BILLING, false, open ? { open: 'apps' } : {}), apps: s };
}

/** The talk fixtures: the kernel's speakable row cites its reply's seq (known once the chain is ordered). */
function talkFixture(name: string, title: string, talk: 'spoken' | 'choices' | 'multi', replyMode?: 'show', open?: Fixture['open']): Fixture {
  const fx = fixture(name, title, deskChain({ voice: 'talk', talk }), statusOf({ ...attached(T('14:06:30')), clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false }, ...(replyMode ? { replyMode } : {}) }), BILLING, false, open ? { open } : {});
  const ev = (r: LogRow): { kind: string; payload: Record<string, unknown> } => (r as unknown as { event: { kind: string; payload: Record<string, unknown> } }).event;
  const reply = fx.rows.find((r) => ev(r).kind === 'turn.event' && String(ev(r).payload.line).includes('```speak'));
  for (const r of fx.rows) if (ev(r).payload?.source === 'kernel-speakable') ev(r).payload.turnSeq = reply!.seq;
  return fx;
}

/* ── #paradigm-context-mod: the K1 slices the kernel would compute for the live sessions' repos ── */

function slice(key: string, o: { newest: string; tasks: Array<[string, string, string]>; open: number; high: number; decisions: Array<[string, string, string]>; decisionsOf: number; lore: Array<[string, string, string]>; loreOf: number; symbols: string[]; skipped?: Record<string, unknown> }): Record<string, unknown> {
  const a = A(key);
  return {
    v: 'paradigm-slice:v1',
    state: 'ok',
    project: projectHue(a.cwd),
    name: a.repo,
    at: '2026-10-20',
    newest: o.newest,
    tasks: { open: o.open, high: o.high, items: o.tasks.map(([id, title, priority]) => ({ id, title, priority })), count: { n: o.tasks.length, of: o.open } },
    decisions: { items: o.decisions.map(([id, date, title]) => ({ id, title, date })), count: { n: o.decisions.length, of: o.decisionsOf } },
    lore: { items: o.lore.map(([id, type, title]) => ({ id, title, type })), count: { n: o.lore.length, of: o.loreOf } },
    symbols: o.symbols,
    skipped: { malformed: 0, refused: 0, secret: 0, truncated: false, ...o.skipped },
  };
}

function paradigmSlices(): Record<string, unknown> {
  return {
    [A('billing').hsid]: slice('billing', {
      newest: '2026-10-20',
      open: 9,
      high: 2,
      tasks: [
        ['T-2026-10-20-004', 'Proration: credit the unused days when a plan is downgraded mid-cycle', 'high'],
        ['T-2026-10-19-012', 'Webhook retries must be idempotent on the invoice id', 'high'],
        ['T-2026-10-20-002', 'Move the tax table to the shared config', 'medium'],
        ['T-2026-10-18-007', 'Dunning emails: one template per locale', 'medium'],
        ['T-2026-10-15-003', 'Delete the v1 invoice exporter', 'low'],
      ],
      decisions: [
        ['TD-2026-10-20-311', '2026-10-20', 'Money is integer cents end to end, never floats'],
        ['TD-2026-10-19-208', '2026-10-19', 'Stripe is the source of truth for subscription state'],
        ['TD-2026-10-17-140', '2026-10-17', 'Invoices are immutable once finalised; corrections are credit notes'],
        ['TD-2026-10-14-077', '2026-10-14', 'Proration happens server side only'],
        ['TD-2026-10-09-019', '2026-10-09', 'One webhook endpoint per environment'],
      ],
      decisionsOf: 23,
      lore: [
        ['L-2026-10-20-matt-101500-001', 'milestone', 'Downgrade proration lands behind a flag'],
        ['L-2026-10-19-matt-170212-002', 'insight', 'Webhook storms come from the retry schedule, not Stripe'],
        ['L-2026-10-18-matt-093001-001', 'decision', 'Decision TD-2026-10-17-140 recorded'],
        ['L-2026-10-16-matt-142233-004', 'incident', 'Double charge on the 15th: replayed webhook'],
        ['L-2026-10-14-matt-110000-001', 'insight', 'Cents everywhere removed four rounding bugs'],
      ],
      loreOf: 61,
      symbols: ['#invoice-service', '$checkout-flow', '!payment-captured', '^billing-admin', '#proration', '~audit-required'],
      skipped: { malformed: 1 },
    }),
    [A('warpline').hsid]: slice('warpline', {
      newest: '2026-09-02',
      open: 2,
      high: 0,
      tasks: [['T-2026-08-23-001', 'Founder gates for the field test', 'medium']],
      decisions: [['TD-2026-09-02-913', '2026-09-02', 'M3-lite first: agent-key attribution before signing']],
      decisionsOf: 40,
      lore: [['L-2026-09-02-ascend-120000-001', 'milestone', 'M3-lite complete']],
      loreOf: 88,
      symbols: ['#warpline'],
    }),
  };
}

function emptyChain(): Chain {
  const c = new Chain();
  c.add(T('09:00'), 'daemon.start', { version: '8.0.0', pid: 501 });
  c.add(T('09:00:01'), 'socket.web.listen', { port: 7311 });
  return c;
}


/* ── #gui-loops: the Loops view fixtures (status.loops as the human class's status, loop cards as the broker raises them) ── */

const LOOP_REPO_KEY = `sha256:${'b'.repeat(64)}`;
const LN = (id: string, type: string, on: Record<string, string>, extra: Record<string, string> = {}): Record<string, unknown> => ({ id, type, on, ...extra });
const LOOP_SHAPES: Record<string, { start: string; nodes: Record<string, unknown>[]; triggers: string[]; autonomy: string; goal?: string; land?: string[] }> = {
  'flow-health-checkout': { start: 'defn', triggers: ['daily 02:00', 'on change'], autonomy: 'observe', goal: 'drift', nodes: [LN('defn', 'check', { pass: 'gates', fail: 'why' }, { role: 'read' }), LN('gates', 'check', { pass: 'tests', fail: 'why' }, { role: 'read' }), LN('tests', 'check', { pass: 'drift', fail: 'why' }, { role: 'read' }), LN('drift', 'check', { pass: '@goal', fail: 'why' }, { role: 'read' }), LN('why', 'model', { pass: 'tell', fail: 'tell', unsure: 'tell', unavailable: 'tell' }, { role: 'summarize' }), LN('tell', 'notify', { any: '@stop' }, { as: 'toast' })] },
  'green-typecheck-gnomon': { start: 'tsc', triggers: ['on change'], autonomy: 'act', goal: 'tsc', land: ['packages/gnomon/src/**'], nodes: [LN('tsc', 'check', { pass: '@goal', fail: 'fix' }, { role: 'read' }), LN('fix', 'model', { pass: 'tsc', fail: 'tsc', unsure: 'ask', unavailable: 'ask' }, { role: 'act' }), LN('ask', 'notify', { continue: 'fix', stop: '@stop', timeout: '@pause' }, { as: 'card' })] },
  'triage-on-commit': { start: 'triage', triggers: ['git.commit'], autonomy: 'propose', nodes: [LN('triage', 'model', { pass: 'fix', fail: 'tell', unsure: 'tell', unavailable: 'tell' }, { role: 'judge' }), LN('fix', 'call', { pass: 'tell', fail: 'tell' }, { callee: 'green-typecheck-gnomon' }), LN('tell', 'notify', { any: '@stop' }, { as: 'toast' })] },
  'evening-tidy': { start: 'reindex', triggers: ['daily 18:30'], autonomy: 'act', nodes: [LN('reindex', 'check', { pass: 'digest', fail: 'digest' }, { role: 'write' }), LN('digest', 'model', { any: 'tell' }, { role: 'summarize' }), LN('tell', 'notify', { any: '@stop' }, { as: 'toast' })] },
};
const loopKey = (repo: string, id: string): string => `repo/${LOOP_REPO_KEY}/${repo}/${id}`;
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number): string => new Date(Date.now() + min * 60_000).toISOString();
function loopEntry(id: string, repo: string, state: string, o: { reason?: string; trusted?: string; content?: string; by?: string; shapeOf?: string } = {}): Record<string, unknown> {
  const s = LOOP_SHAPES[o.shapeOf ?? id] ?? LOOP_SHAPES['evening-tidy']!;
  const content = o.content ?? `sha256:${sha256Tagged(`loop ${id}`).slice(-64)}`;
  return {
    key: loopKey(repo, id), loopId: id, scope: 'repo', repo: `/Users/matt/code/${repo}`, repoKey: LOOP_REPO_KEY, state, ...(o.reason ? { reason: o.reason } : {}), contentHash: content, ...(o.trusted ? { trustedHash: o.trusted === 'same' ? content : o.trusted } : {}), errors: [], callIssues: [], authoredBy: o.by ? { principal: `p:${PREVIEW_NS}/${o.by}`, hsid: null, basis: 'agent-key-claim' } : 'file',
    shape: { triggers: s.triggers, autonomy: s.autonomy, start: s.start, ...(s.goal ? { goal: s.goal } : {}), ...(s.land ? { land: s.land } : {}), budgets: { run: { rounds: 8, wallMin: 30, tokens: 200000, computeSec: 900 }, day: { runs: 12, tokens: 1000000, computeSec: 3600 } }, authoredBy: o.by ?? 'file', nodes: s.nodes },
  };
}
const rn = (nodeId: string, verdict: string, next: string | null, at: string, durationMs: number, round?: number): Record<string, unknown> => ({ nodeId, visit: 1, verdict, next, edge: verdict, at, durationMs, ...(round ? { round } : {}) });

function loopsStatus(kind: 'desk' | 'paused' | 'many' | 'none'): Record<string, unknown> {
  if (kind === 'none') return { loops: [], running: [], runs: [], effective: {}, uptime: { enabled: { n: 0, of: 0 }, running: { n: 0, of: 0 }, waiting: { n: 0, of: 0 }, keepingAlive: false } };
  const loops = [
    loopEntry('green-typecheck-gnomon', 'gnomon-web', 'trusted', { trusted: 'same', by: 'arky' }),
    loopEntry('flow-health-checkout', 'billing', 'trusted', { trusted: 'same' }),
    loopEntry('triage-on-commit', 'billing', 'waiting-trust', { reason: 'content-changed', trusted: `sha256:${'c'.repeat(64)}`, by: 'arky' }),
    loopEntry('evening-tidy', 'atelier', 'paused', { reason: 'budget', trusted: 'same' }),
    loopEntry('nightly-dependency-audit-for-every-workspace-package', 'ledgerette', 'untrusted', { by: 'scholar', shapeOf: 'evening-tidy' }),
    loopEntry('weekly-lore-digest', 'billing', 'untrusted', { by: 'loid', shapeOf: 'evening-tidy' }),
  ];
  const runs: Record<string, unknown>[] = [
    { runId: 'run:01JLOOPLIVE000000000000GT', loopId: 'green-typecheck-gnomon', key: loopKey('gnomon-web', 'green-typecheck-gnomon'), startedAt: ago(9), rounds: 4, computeMs: 410_000, nodes: [rn('tsc', 'fail', 'fix', ago(9), 21_000), rn('fix', 'pass', 'tsc', ago(8), 95_000, 1), rn('tsc', 'fail', 'fix', ago(6), 20_000), rn('fix', 'pass', 'tsc', ago(5), 88_000, 2), rn('tsc', 'fail', 'fix', ago(4), 19_000), rn('fix', 'unsure', 'ask', ago(2), 101_000, 3), { nodeId: 'ask', visit: 1, verdict: 'waiting', at: ago(1) }], notified: 1 },
    { runId: 'run:01JLOOPFAIL000000000000FH', loopId: 'flow-health-checkout', key: loopKey('billing', 'flow-health-checkout'), startedAt: ago(130), endedAt: ago(127), reason: 'stop', rounds: 1, computeMs: 180_000, nodes: [rn('defn', 'pass', 'gates', ago(130), 2_000), rn('gates', 'pass', 'tests', ago(130), 3_000), rn('tests', 'fail', 'why', ago(129), 120_000), rn('why', 'pass', 'tell', ago(128), 40_000), rn('tell', 'pass', '@stop', ago(127), 100)], notified: 1 },
    { runId: 'run:01JLOOPGOAL000000000000FH', loopId: 'flow-health-checkout', key: loopKey('billing', 'flow-health-checkout'), startedAt: ago(600), endedAt: ago(598), reason: 'goal', rounds: 1, computeMs: 90_000, nodes: [rn('defn', 'pass', 'gates', ago(600), 2_000), rn('gates', 'pass', 'tests', ago(600), 3_000), rn('tests', 'pass', 'drift', ago(599), 70_000), rn('drift', 'pass', '@goal', ago(598), 9_000)], notified: 0 },
    { runId: 'run:01JLOOPBUDG000000000000ET', loopId: 'evening-tidy', key: loopKey('atelier', 'evening-tidy'), startedAt: ago(45), endedAt: ago(40), reason: 'budget', rounds: 8, computeMs: 900_000, nodes: [rn('reindex', 'pass', 'digest', ago(45), 60_000), rn('digest', 'unsure', 'tell', ago(41), 240_000)], notified: 0 },
  ];
  const uptime = { enabled: { n: 2, of: 6 }, running: { n: 1, of: 6 }, waiting: { n: 0, of: 6 }, keepingAlive: true, line: 'Gnomon is staying up for loops', nextDueAt: ahead(95) };
  const effective = { [loopKey('gnomon-web', 'green-typecheck-gnomon')]: { declared: 'act', autonomy: 'propose', level: 'L2', capReason: 'L2: gnomon-web strictness' } };
  if (kind === 'paused') {
    for (const l of loops) if (l.state === 'trusted' || l.state === 'paused') Object.assign(l, { state: 'paused', reason: 'kill-switch' });
    return { loops, running: [], runs: runs.map((r) => (r.endedAt ? r : { ...r, endedAt: ago(0), reason: 'kill-switch' })), effective, uptime: { ...uptime, enabled: { n: 0, of: 6 }, running: { n: 0, of: 6 }, keepingAlive: false, line: undefined } };
  }
  if (kind === 'many') {
    const repos = ['billing', 'warpline', 'ledgerette', 'gnomon-web', 'atelier'];
    const states = ['trusted', 'trusted', 'trusted', 'paused', 'untrusted', 'waiting-trust'];
    for (let i = 0; i < 54; i++) loops.push(loopEntry(`loop-${String(i).padStart(2, '0')}-${['tidy', 'health', 'typecheck-and-lint-every-package', 'digest'][i % 4]}`, repos[i % 5]!, states[i % 6]!, { trusted: states[i % 6] === 'untrusted' ? undefined : 'same', reason: states[i % 6] === 'paused' ? 'human' : states[i % 6] === 'waiting-trust' ? 'content-changed' : undefined, shapeOf: Object.keys(LOOP_SHAPES)[i % 4] } as never));
  }
  return { loops, running: [{ key: loopKey('gnomon-web', 'green-typecheck-gnomon'), runId: 'run:01JLOOPLIVE000000000000GT', rerun: false }], runs, effective, uptime };
}

const TRIAGE_BODY = [
  'Node triage (model, judge): local profile small, min confidence 0.7; tools paradigm:ripple|navigate; inputs git.diff; classes fix, ignore; limits 6 turns, 40000 tokens; on pass → fix; fail, unsure, unavailable → tell',
  'Node fix (call): green-typecheck-gnomon → callee hash 3f9a1c22; on pass, fail → tell',
  'Node tell (notify, toast): "triage done"; on any → @stop',
  'Triggers: git.commit; manual',
  'Budgets: run 8 rounds, 30 min, 200000 tokens, 900s compute; day 12 runs, 1000000 tokens, 3600s compute; escalations 1/run, 3/day',
  'Protected (act nodes may not edit): .paradigm/**, portal.yaml',
  'Land paths: packages/billing/src/**; message "triage: fix"; max wait 30 min (gate-class paths never land without a card)',
];
function loopTrustCard(): Record<string, unknown> {
  const row = { kind: 'loop.trusted', loopId: 'triage-on-commit', scope: 'repo', repoKey: LOOP_REPO_KEY, contentHash: `sha256:${'d'.repeat(64)}`, coreHash: `sha256:${'e'.repeat(64)}`, closureDigest: `sha256:${'f'.repeat(64)}`, cardId: cardIdOf('loop trust triage'), by: 'root', requestedBy: `p:${PREVIEW_NS}/arky` };
  const detail = { loopId: 'triage-on-commit', scope: 'repo', repoKey: LOOP_REPO_KEY, repo: '/Users/matt/code/billing', loopHash: row.contentHash, lines: TRIAGE_BODY, previousHash: `sha256:${'c'.repeat(64)}`, rootRows: [row], rootDecisions: ['allow'] };
  const lines = [
    'Trust loop triage-on-commit (repo loop in /Users/matt/code/billing)',
    `Content hash ${row.contentHash.slice(0, 19)}… (definition 1a2b3c4d, closure 9e8d7c6b)`,
    'Trusting lets this exact version run unattended on its triggers; any change to it, its argv files or its config closure pauses it until you trust again',
    ...TRIAGE_BODY,
    'Claimed by agent key: arky: an agent\'s loop runs only after you trust it here',
    'Changes since the trusted version cccccccc:',
    '- Triggers: git.commit; manual',
    '+ Triggers: git.commit; daily 09:00; manual',
    '- Land paths: none',
    '+ Land paths: packages/billing/src/**; message "triage: fix"; max wait 30 min (gate-class paths never land without a card)',
    'Allow needs Touch ID and the root key; deny or no answer trusts nothing',
  ];
  const card = cardOf({ name: 'loop trust triage', kind: 'loop-trust', hsid: null, requestedBy: `p:${PREVIEW_NS}/arky`, lines, extra: [{ type: 'root-rows', rootDecisions: ['allow'], detail }], detail, decisions: ['allow', 'deny'] });
  return card;
}
function loopChoiceCard(): Record<string, unknown> {
  const detail = { loopId: 'green-typecheck-gnomon', scope: 'repo', repoKey: LOOP_REPO_KEY, repo: '/Users/matt/code/gnomon-web', runId: 'run:01JLOOPLIVE000000000000GT', nodeId: 'ask', origin: 'loop', authoredBy: 'arky' };
  return cardOf({ name: 'loop choice gt', kind: 'loop-choice', hsid: null, lines: ['Raised by loop green-typecheck-gnomon (claimed by arky)', 'Run run:01JLOOPLIVE000000000000GT', "loop's words:", '  │ fix is unsure after 3 rounds: tsc still fails on src/kernel/loops/runner.ts:812 (a narrowed union). Continue for 3 more rounds?', "  └ end of loop's words", 'Continue lets the loop go on (Touch ID); stop ends this run'], detail, decisions: ['continue', 'stop'] });
}
/* ── #gui-turn-steps: the working key, its step list and the hook-result line, from real claude 2.1.309 lines ──
 * The hook lines are the shapes `claude -p --output-format stream-json --verbose --include-hook-events` wrote in
 * three probes (2026-10-23): a PreToolUse:Bash + PostToolUse:Bash + a 2 s Stop hook (probe 1); three Stop hooks
 * at once, one blocking with exit 2, one timing out, one failing with exit 1, then Claude's synthetic "Stop hook
 * feedback" line (probe 2); a Stop hook blocking with stdout JSON {decision:'block'} (probe 3). Ids, names, outcomes,
 * exit codes and output are the probes'; the times are placed in the billing afternoon and the assistant text is the
 * billing chat's. */
/** a time with milliseconds (T takes hh:mm or hh:mm:ss) */
const Tm = (hhmmss: string, ms: number): string => T(hhmmss).replace(/\.000Z$/, `.${String(ms).padStart(3, '0')}Z`);
type StepsKind = 'hook' | 'hooks' | 'bash';
const J = (o: Record<string, unknown>): string => JSON.stringify(o);
const hookStart = (id: string, name: string): string => J({ type: 'system', subtype: 'hook_started', hook_id: id, hook_name: name, hook_event: name.split(':')[0] });
const hookResp = (id: string, name: string, r: { stdout?: string; stderr?: string; exit_code: number; outcome: 'success' | 'error' | 'cancelled' }): string =>
  J({ type: 'system', subtype: 'hook_response', hook_id: id, hook_name: name, hook_event: name.split(':')[0], output: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '', stderr: r.stderr ?? '', exit_code: r.exit_code, outcome: r.outcome });
const feedbackLine = (text: string): string => J({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, isSynthetic: true });
const toolResult = (id: string, content: string, isError = false): string => J({ type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, is_error: isError }] }, parent_tool_use_id: null });
const bashUse = (id: string, command: string, description: string): string => J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description } }] }, parent_tool_use_id: null });
const LONG_BASH = 'pnpm -C packages/billing vitest run test/totals.test.ts test/discount.test.ts test/rounding.test.ts --reporter=verbose --coverage.enabled=true --coverage.include=src/totals.ts';

function stepsChain(kind: StepsKind): Chain {
  const c = deskChain();
  const a = A('billing');
  const ev = (at: string, line: string): void => c.add(at, 'turn.event', { hsid: a.hsid, type: (JSON.parse(line) as { type: string }).type, line }, { session: a.hsid, repo: a.repo, principal: SESSION_PRINCIPAL });
  const on = (at: string, k: string, payload: Record<string, unknown>): void => c.add(at, k, { hsid: a.hsid, ...payload }, { session: a.hsid, repo: a.repo });
  // turn 1 (the reply above, 14:05:46) ends through its Stop hooks
  if (kind === 'bash') {
    // probe 3: a JSON block, the reply again, then the hook passes
    ev(T('14:05:47'), hookStart('7f0dc5ae-a2ec-4540-8801-4cff8987990e', 'Stop'));
    ev(Tm('14:05:48', 300), hookResp('7f0dc5ae-a2ec-4540-8801-4cff8987990e', 'Stop', { stdout: '{"decision":"block","reason":"JSON reason first line\\nmore"}\n', exit_code: 0, outcome: 'success' }));
    ev(Tm('14:05:48', 310), feedbackLine('Stop hook feedback:\nJSON reason first line\nmore'));
    ev(T('14:05:52'), textLine('The stop hook asked for the test plan: I will run the three totals suites once you allow the run.'));
    ev(Tm('14:05:52', 500), hookStart('5ac214ce-439a-41a6-a183-16f4dd7b3d98', 'Stop'));
    ev(Tm('14:05:52', 700), hookResp('5ac214ce-439a-41a6-a183-16f4dd7b3d98', 'Stop', { exit_code: 0, outcome: 'success' }));
  } else if (kind === 'hooks') {
    // probe 1: the 2 s Stop hook that passes (the quiet line)
    ev(T('14:05:47'), hookStart('7dd63f79-87a8-4b0d-8e0e-999f654a02f6', 'Stop'));
    ev(Tm('14:05:49', 100), hookResp('7dd63f79-87a8-4b0d-8e0e-999f654a02f6', 'Stop', { stdout: 'stop hook stdout line\n', stderr: 'stop hook stderr line\n', exit_code: 0, outcome: 'success' }));
  } else {
    // probe 2, round 1: three Stop hooks at once; exit 1, exit 2 (the block, fed back), the 2 s timeout
    for (const id of ['da043192-5357-4ee4-b1bc-6d1fb70e4d3c', '8cf8128b-13b9-478b-8417-7f47a66e2f57', '4b5d6c2f-43c4-44c0-a032-eb577585b17b']) ev(T('14:05:47'), hookStart(id, 'Stop'));
    ev(Tm('14:05:47', 50), hookResp('4b5d6c2f-43c4-44c0-a032-eb577585b17b', 'Stop', { stderr: 'fail stderr\n', exit_code: 1, outcome: 'error' }));
    ev(Tm('14:05:47', 60), hookResp('da043192-5357-4ee4-b1bc-6d1fb70e4d3c', 'Stop', { stderr: 'Please also say the word banana.\nsecond line of reason\n', exit_code: 2, outcome: 'error' }));
    ev(Tm('14:05:47', 70), feedbackLine('Stop hook feedback:\n[sh .claude/block.sh]: Please also say the word banana.\nsecond line of reason\n'));
    ev(Tm('14:05:49', 50), hookResp('8cf8128b-13b9-478b-8417-7f47a66e2f57', 'Stop', { exit_code: 1, outcome: 'cancelled' }));
    ev(T('14:05:51'), textLine('Banana, as the hook asked. The rounding fix is still waiting on the test run.'));
    // round 2: the block has passed; the failing and the slow hook again
    for (const id of ['f341e547-6a0a-4064-a797-8109eba516ff', '6d6ce571-7669-4247-88a5-c6929b9ae671', 'c986518d-47f1-4c01-afaa-33185aeae3ca']) ev(Tm('14:05:51', 200), hookStart(id, 'Stop'));
    ev(Tm('14:05:51', 250), hookResp('f341e547-6a0a-4064-a797-8109eba516ff', 'Stop', { exit_code: 0, outcome: 'success' }));
    ev(Tm('14:05:51', 260), hookResp('c986518d-47f1-4c01-afaa-33185aeae3ca', 'Stop', { stderr: 'fail stderr\n', exit_code: 1, outcome: 'error' }));
    ev(Tm('14:05:53', 250), hookResp('6d6ce571-7669-4247-88a5-c6929b9ae671', 'Stop', { exit_code: 1, outcome: 'cancelled' }));
  }
  on(T('14:05:54'), 'turn.result', { subtype: 'success', cost: 0.0412, usage: { tokens: 9310 } });
  // turn 2: running now (the preview clock reads 14:07:10)
  const ask = 'Run the totals tests and tell me what fails.';
  on(T('14:06:30'), 'turn.sent', { bytes: ask.length, contentHash: sha256Tagged(ask), source: 'gui' });
  ev(Tm('14:06:30', 400), userLine(ask));
  if (kind === 'bash') {
    // fifty earlier steps (the list must scroll inside itself), then the long command still running
    for (let i = 0; i < 48; i++) {
      const id = `toolu_r${i}`;
      ev(Tm(`14:06:${String(31 + Math.floor(i / 4)).padStart(2, '0')}`, (i % 4) * 200 + 100), J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `src/billing/very/deeply/nested/module-${i}/a-file-name-that-is-long-${i}.ts` } }] }, parent_tool_use_id: null }));
      ev(Tm(`14:06:${String(31 + Math.floor(i / 4)).padStart(2, '0')}`, (i % 4) * 200 + 180), toolResult(id, `file ${i}`, i === 7));
    }
    ev(T('14:06:50'), bashUse('toolu_01W8iN7i7pVVh1YQQBT4NEY6', LONG_BASH, 'Run the totals suites with coverage'));
    ev(Tm('14:06:50', 100), hookStart('7d498be5-bd2c-46c4-868a-b0cc593b6b3d', 'PreToolUse:Bash'));
    ev(Tm('14:06:50', 180), hookResp('7d498be5-bd2c-46c4-868a-b0cc593b6b3d', 'PreToolUse:Bash', { stdout: 'pre hook says hi\n', exit_code: 0, outcome: 'success' }));
    return c;
  }
  // probe 1: Bash with its Pre and Post hooks, the reply, then the Stop hook(s)
  ev(T('14:06:40'), bashUse('toolu_01W8iN7i7pVVh1YQQBT4NEY6', 'pnpm test totals', 'Run the totals tests'));
  ev(Tm('14:06:40', 100), hookStart('7d498be5-bd2c-46c4-868a-b0cc593b6b3d', 'PreToolUse:Bash'));
  ev(Tm('14:06:40', 180), hookResp('7d498be5-bd2c-46c4-868a-b0cc593b6b3d', 'PreToolUse:Bash', { stdout: 'pre hook says hi\n', exit_code: 0, outcome: 'success' }));
  ev(Tm('14:06:52', 300), hookStart('6d22a08e-042b-4775-9684-ffff288d8597', 'PostToolUse:Bash'));
  ev(Tm('14:06:52', 340), hookResp('6d22a08e-042b-4775-9684-ffff288d8597', 'PostToolUse:Bash', { stdout: 'post-done\n', exit_code: 0, outcome: 'success' }));
  ev(Tm('14:06:52', 400), toolResult('toolu_01W8iN7i7pVVh1YQQBT4NEY6', '12 passed (3.1s)'));
  ev(T('14:06:57'), J({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'All twelve totals tests pass with the rounding fix.' }], stop_reason: 'end_turn' }, parent_tool_use_id: null }));
  if (kind === 'hook') ev(T('14:06:58'), hookStart('7dd63f79-87a8-4b0d-8e0e-999f654a02f6', 'Stop'));
  else for (const id of ['da043192-5357-4ee4-b1bc-6d1fb70e4d3c', '8cf8128b-13b9-478b-8417-7f47a66e2f57', '4b5d6c2f-43c4-44c0-a032-eb577585b17b']) ev(T('14:06:58'), hookStart(id, 'Stop'));
  return c;
}

function loopsChain(cards: boolean): Chain {
  const c = deskChain();
  if (cards) {
    c.add(T('14:07:30'), 'approval.request', { card: loopChoiceCard(), flags: [] }, { repo: 'gnomon-web' });
    c.add(T('14:07:40'), 'approval.request', { card: loopTrustCard(), flags: [] }, { repo: 'billing' });
  }
  return c;
}
/** #git-verbs (Mika's review): the kernel git verb cards, with the kernel's own lines (git/verbs.ts pushCard, createCard, initCard, worktreeCard), pinned in billing. */
const gitCard = (name: string, lines: string[], detail: Record<string, unknown>, decisions: string[], flags: string[]): Record<string, unknown> => cardOf({ name, kind: 'permission', hsid: BILLING, lines, extra: [{ type: 'git-verb', detail }], detail, decisions, flags });
const GIT_CARDS: Record<string, unknown>[] = [
  gitCard("billing push", ["Push main to github.com/ascend42/a-platform-fighter", "url: git@github.com:ascend42/a-platform-fighter.git", "host: github.com", "remote: origin → git@github.com:ascend42/a-platform-fighter.git (the push URL git resolves for it: this repo's .git/config under Gnomon's own credential-only global config)", "branch: main (refs/heads/main → refs/heads/main)", "repo: /Users/matt/code/billing", "Runs with your own git credentials, outside the session sandbox. Never tags, never a mirror, never a force push.", "always: pushes to github.com/ascend42/a-platform-fighter from this repo with no card next time (any branch, never a force push)."], {"verb": "git.push", "tool": "gnomon_git_push", "host": "github.com", "owner": "ascend42", "repo": "a-platform-fighter", "slug": "github.com/ascend42/a-platform-fighter", "url": "git@github.com:ascend42/a-platform-fighter.git", "remote": "origin", "branch": "main", "force": false, "root": "/Users/matt/code/billing", "inputHash": "sha256:1111111111111111111111111111111111111111111111111111111111111111"}, ["allow", "deny", "always"], []),
  gitCard("billing create private", ["Create github.com/ascend42/a-platform-fighter (private), then push main to it", "host: github.com", "visibility: private (only you and people you add can see it)", "remote: origin → git@github.com:ascend42/a-platform-fighter.git (added by Gnomon)", "branch: main (refs/heads/main → refs/heads/main, tracked)", "repo: /Users/matt/code/billing", "Runs gh with your own GitHub sign-in and git with your own credentials, outside the session sandbox. Never tags, never a mirror, never a force push."], {"verb": "repo.create", "tool": "gnomon_repo_create", "host": "github.com", "owner": "ascend42", "repo": "a-platform-fighter", "slug": "github.com/ascend42/a-platform-fighter", "url": "git@github.com:ascend42/a-platform-fighter.git", "remote": "origin", "branch": "main", "visibility": "private", "root": "/Users/matt/code/billing", "inputHash": "sha256:2222222222222222222222222222222222222222222222222222222222222222"}, ["allow", "deny"], []),
  gitCard("billing create public", ["Create github.com/ascend42/a-platform-fighter (public), then push main to it", "host: github.com", "visibility: public (anyone can see this repo and its history)", "remote: origin → git@github.com:ascend42/a-platform-fighter.git (added by Gnomon)", "branch: main (refs/heads/main → refs/heads/main, tracked)", "repo: /Users/matt/code/billing", "Runs gh with your own GitHub sign-in and git with your own credentials, outside the session sandbox. Never tags, never a mirror, never a force push."], {"verb": "repo.create", "tool": "gnomon_repo_create", "host": "github.com", "owner": "ascend42", "repo": "a-platform-fighter", "slug": "github.com/ascend42/a-platform-fighter", "url": "git@github.com:ascend42/a-platform-fighter.git", "remote": "origin", "branch": "main", "visibility": "public", "root": "/Users/matt/code/billing", "inputHash": "sha256:3333333333333333333333333333333333333333333333333333333333333333"}, ["allow", "deny"], ["irreversible"]),
  gitCard("billing force push", ["Push main to github.com/ascend42/a-platform-fighter", "url: git@github.com:ascend42/a-platform-fighter.git", "host: github.com", "remote: origin → git@github.com:ascend42/a-platform-fighter.git (the push URL git resolves for it: this repo's .git/config under Gnomon's own credential-only global config)", "branch: main (refs/heads/main → refs/heads/main)", "repo: /Users/matt/code/billing", "Warning: FORCE push: it can overwrite commits on the remote that your branch does not have.", "lease: only if the remote main is still at 4c1e9a2b7d01 (your last fetch); else nothing is pushed", "Runs with your own git credentials, outside the session sandbox. Never tags, never a mirror."], {"verb": "git.push", "tool": "gnomon_git_push", "host": "github.com", "owner": "ascend42", "repo": "a-platform-fighter", "slug": "github.com/ascend42/a-platform-fighter", "url": "git@github.com:ascend42/a-platform-fighter.git", "remote": "origin", "branch": "main", "force": true, "root": "/Users/matt/code/billing", "inputHash": "sha256:4444444444444444444444444444444444444444444444444444444444444444"}, ["allow", "deny"], ["irreversible"]),
  gitCard("billing lookalike push", ["Warning: the host githuh.com looks like github.com but is a different host. Deny unless you meant this host.", "Push main to githuh.com/ascend42/a-platform-fighter", "url: git@githuh.com:ascend42/a-platform-fighter.git", "host: githuh.com", "remote: origin → git@githuh.com:ascend42/a-platform-fighter.git (the push URL git resolves for it: this repo's .git/config under Gnomon's own credential-only global config)", "branch: main (refs/heads/main → refs/heads/main)", "repo: /Users/matt/code/billing", "Runs with your own git credentials, outside the session sandbox. Never tags, never a mirror, never a force push."], {"verb": "git.push", "tool": "gnomon_git_push", "host": "githuh.com", "owner": "ascend42", "repo": "a-platform-fighter", "slug": "githuh.com/ascend42/a-platform-fighter", "url": "git@githuh.com:ascend42/a-platform-fighter.git", "remote": "origin", "branch": "main", "force": false, "root": "/Users/matt/code/billing", "hostWarning": "the host githuh.com looks like github.com but is a different host", "inputHash": "sha256:5555555555555555555555555555555555555555555555555555555555555555"}, ["allow", "deny"], ["claim-mismatch"]),
  gitCard("billing init", ["Make a git repo in /Users/matt/code/billing", "repo: /Users/matt/code/billing", "branch: main; a minimal config (no hooks, no helpers, no includes) and an empty hooks folder", "Runs git init outside the session sandbox."], {"verb": "git.init", "tool": "gnomon_git_init", "root": "/Users/matt/code/billing", "branch": "main", "remnant": false, "inputHash": "sha256:6666666666666666666666666666666666666666666666666666666666666666"}, ["allow", "deny"], []),
  gitCard("billing worktree add", ["Make a worktree fix-rounding on a new branch gnomon/fix-rounding", "worktree: /Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "branch: gnomon/fix-rounding from main", "repo: /Users/matt/code/billing", "Runs git worktree add outside the session sandbox (no hooks). The session can edit its files; its CLAUDE.md, .claude, .mcp.json and .git pointer stay as checked out."], {"verb": "git.worktree.add", "tool": "gnomon_worktree_add", "root": "/Users/matt/code/billing", "name": "fix-rounding", "dir": "/Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "branch": "gnomon/fix-rounding", "base": "main", "force": false, "inputHash": "sha256:7777777777777777777777777777777777777777777777777777777777777777"}, ["allow", "deny"], []),
  gitCard("billing worktree remove", ["Remove the worktree fix-rounding", "worktree: /Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "repo: /Users/matt/code/billing", "Refused by git if the worktree has uncommitted changes. Its branch stays.", "Runs git worktree remove outside the session sandbox."], {"verb": "git.worktree.remove", "tool": "gnomon_worktree_remove", "root": "/Users/matt/code/billing", "name": "fix-rounding", "dir": "/Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "branch": "gnomon/fix-rounding", "base": "main", "force": false, "inputHash": "sha256:8888888888888888888888888888888888888888888888888888888888888888"}, ["allow", "deny"], []),
  gitCard("billing worktree force remove", ["Remove the worktree fix-rounding", "worktree: /Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "repo: /Users/matt/code/billing", "Warning: FORCE remove: uncommitted changes in this worktree are lost.", "Runs git worktree remove outside the session sandbox."], {"verb": "git.worktree.remove", "tool": "gnomon_worktree_remove", "root": "/Users/matt/code/billing", "name": "fix-rounding", "dir": "/Users/matt/code/billing/.gnomon/worktrees/fix-rounding", "branch": "gnomon/fix-rounding", "base": "main", "force": true, "inputHash": "sha256:9999999999999999999999999999999999999999999999999999999999999999"}, ["allow", "deny"], ["irreversible"]),
];
function gitChain(): Chain {
  const c = deskChain();
  GIT_CARDS.forEach((card, i) => {
    const d = ((card.block as { children: Array<{ type: string; detail?: Record<string, unknown> }> }).children.find((k) => k.type === 'git-verb')!.detail)!;
    c.add(T(`14:07:${String(10 + i)}`), 'approval.request', { card, flags: (card.flags as string[] | undefined) ?? [], tool: d.tool, tool_input: { root: d.root } }, { session: BILLING, repo: 'billing' });
  });
  return c;
}

const loopsFx = (name: string, title: string, kind: 'desk' | 'paused' | 'many' | 'none', cards = true): Fixture => fixture(name, title, loopsChain(cards), { ...statusOf(VOICE_RUNNING), loops: loopsStatus(kind) }, BILLING);

/**
 * #gui-mod-setup (8.2 fixes item 1): status.mods as #mods-admin builds it for three needs-config mods. neurons: a
 * user-scope, one-press candidate. paradigm-context: a plugin matched by name only (review only). ledger: a local
 * candidate (review only, the scope line) and a repo .mcp.json server (a disabled row). workshop: configured.
 */
function modSetupStatus(o: { pending?: boolean; refused?: string } = {}): Record<string, unknown> {
  const H = (c: string): string => `sha256:${c.repeat(64)}`;
  const cfg = (env: string[] = [], secret: string[] = []) => ({ command: true, args: true, env, secret });
  const offer = (o: Record<string, unknown>) => ({ plugin: null, match: 'name', realCommand: null, envNames: [], envDropped: [], envSecret: [], problem: null, scopeNote: null, oneTap: false, preselected: false, ...o });
  const node = '/opt/homebrew/bin/node';
  const real = '/opt/homebrew/Cellar/node/25.1.0/bin/node';
  const m = (name: string, server: string, mcp: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({ name, publisher: 'gnomon', version: '1.1.0', description: null, tier: 'first-party', source: 'package', packageHash: H(name.length.toString(16).slice(-1)), dev: false, state: 'running', pausedWhy: null, note: null, uninstallRequested: false, mcp: mcp ? { server, overridden: false, configRequested: false, setupPending: null, ...mcp } : null, offers: [], desk: { shown: 0, suppressed: 0, kept: 0 }, update: null, ...extra });
  return {
    mods: {
      modAbiId: 'preview',
      running: [{ name: 'gnomon.neurons' }, { name: 'gnomon.paradigm-context' }, { name: 'gnomon.ledger' }, { name: 'gnomon.workshop' }],
      paused: [],
      views: [],
      installed: [
        m('gnomon.ledger', 'gm_gnomon_ledger', { configurable: cfg(), command: 'ledger-mcp', args: [], launch: 'needs-config', setup: [
          offer({ declId: 'local:/Users/matt/code/billing:ledger', name: 'ledger', source: 'local', command: node, realCommand: real, args: ['/Users/matt/code/ledger/dist/mcp.js'], scopeNote: 'was for folder billing only (/Users/matt/code/billing); a mod launch applies to every repo' }),
          offer({ declId: 'project:/Users/matt/code/billing:ledger', name: 'ledger', source: 'project', command: node, args: ['./tools/ledger.js'], problem: "it comes from a repo's .mcp.json, written by the repo: a mod's launch applies to every repo, so it is never copied" }),
        ] }),
        m('gnomon.neurons', 'gm_gnomon_neurons', { configurable: cfg(['NEURONS_VAULT', 'NEURONS_TOKEN'], ['NEURONS_TOKEN']), command: 'neurons', args: ['mcp'], launch: o.refused ? 'ok' : 'needs-config', ...(o.refused ? { relayRefused: o.refused, overridden: true } : {}), ...(o.pending ? { setupPending: 'card:01PREVIEWSETUP0000000000000' } : {}), setup: [
          offer({ declId: 'user::neurons', name: 'neurons', source: 'user', command: node, realCommand: real, args: ['/Users/matt/code/a-neurons/dist/cli/main.js', 'mcp'], envNames: ['NEURONS_VAULT'], envDropped: ['NEURONS_DEBUG'], oneTap: true, preselected: true }),
        ] }),
        m('gnomon.paradigm-context', 'gm_gnomon_paradigm-context', { configurable: cfg(), command: 'paradigm-context', args: [], launch: 'needs-config', setup: [
          offer({ declId: 'plugin:paradigm-context@a-company:paradigm-context', name: 'paradigm-context', source: 'plugin', plugin: { id: 'paradigm-context@a-company', version: '2.4.0' }, command: node, realCommand: real, args: ['/Users/matt/.claude/plugins/cache/a-company/paradigm-context/2.4.0/server.js'], preselected: true }),
        ] }),
        m('gnomon.workshop', '', null),
      ],
      available: [],
      catalog: { root: '/Applications/Gnomon.app/Contents/Resources/gnomon-mods' },
    },
  };
}

export const FIXTURES: Readonly<Record<string, Fixture>> = Object.freeze({
  // #gui-mod-setup (8.2 fixes item 1, Mika's review): the Mods row's one press, the banner, review-only plugin and
  // local candidates, a disabled project row; Settings › MCP servers' pointer; the session's line (isn't set up and
  // failed to start). The preview-mod-setup.mjs driver presses Review first with a trusted CDP press.
  'mods-setup': fixture('mods-setup', 'Mods: three mod servers need setup (one press, plugin and local review only, a project row disabled)', deskChain(), { ...statusOf(VOICE_RUNNING), ...modSetupStatus() }, BILLING, false, { open: 'mods' }),
  'mods-setup-mcp': fixture('mods-setup-mcp', 'Settings › MCP servers: the mod servers that need setup point at Mods', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus(), ...modSetupStatus() }, BILLING, false, { open: 'mcp' }),
  'mods-setup-pending': fixture('mods-setup-pending', "The session's line while neurons' setup card waits in the stack", deskChain({ modFail: true }), { ...statusOf(VOICE_RUNNING), ...modSetupStatus({ pending: true }) }, BILLING),
  'mods-setup-session': fixture('mods-setup-session', "The session's line: two mod servers aren't set up, one failed to start", deskChain({ modFail: true }), { ...statusOf(VOICE_RUNNING), ...modSetupStatus() }, BILLING),
  'mods-relay-refused': fixture('mods-relay-refused', "Mods: neurons' server was not started (its drive isn't connected)", deskChain(), { ...statusOf(VOICE_RUNNING), ...modSetupStatus({ refused: "drive Vault isn't connected: connect it, and the next new session starts it" }) }, BILLING, false, { open: 'mods' }),
  'mods-relay-card': fixture('mods-relay-card', 'The setup card of a mod server behind the relay: its folder on a drive, the Obsidian line and the git sign-in', deskChain({ relayCard: true }), { ...statusOf(VOICE_RUNNING), ...modSetupStatus() }, BILLING),
  rooms: fixture('rooms', 'Location groups: atelier, billing on two lanes with a hidden session, gnomon-web folded with a card, ledgerette failed, warpline pinned and empty, a plain folder', roomsChain(), roomsStatus(), R.ui, false, { prefs: ROOMS_PREFS }),
  'rooms-unnamed': fixture('rooms-unnamed', 'The billing room with edits of files whose names cannot be shown, and the main checkout on a branch whose name cannot be shown', roomsChain(), roomsUnnamedStatus(), R.ui, false, { prefs: ROOMS_PREFS, after: roomsUnnamedRows() }),
  'rooms-many': fixture('rooms-many', 'Location groups: twelve sessions in one location (the quiet ones fold), a long plain folder', roomsChain(true), roomsStatus(true), R.ui, false, { prefs: { rev: 1, values: { groupsCollapsed: [roomIdOf('gnomon-web')] } } }),
  desk: fixture('desk', 'Desk: 5 active, 12 past, the billing chat, 4 cards', deskChain(), statusOf(VOICE_RUNNING), BILLING),
  // #gui-board (boards S1.0, DEV ONLY): the stock engine mounted over the transcript through the real lazy loader,
  // under the kernel's CSP (scripts/preview.mjs). No product code opens a board yet; the reskin is S1.1.
  board: fixture('board', 'Board leaf (S1.1): rail, tray, pins and seals over the reskinned engine (?board= open, tray, empty, yielded, loading, failed, crashed, short, tiny)', deskChain(), statusOf(VOICE_RUNNING), BILLING, false, { open: 'board' }),
  empty: fixture('empty', 'Fresh install: no sessions, voice app not started', emptyChain(), statusOf({ attached: false, clientConnected: false, client: { phase: 'stopped', restarts: 0, devUnsigned: false }, enrolled: [] }, { runModes: false }), null),
  'voice-armed': fixture('voice-armed', 'Dictate attached to billing, hearing', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false }, level: 0.62, dictation: { activity: 'speaking', holdToggles: 0, at: T('14:08:05') } }), BILLING),
  'voice-crashed': fixture('voice-crashed', 'Dictate attached, the voice app crashed (backoff)', deskChain({ voice: 'crashed' }), statusOf({ ...attached(T('14:06:30')), clientConnected: false, client: { phase: 'backoff', restarts: 2, devUnsigned: false, lastError: 'gnomon-voice-io exited (SIGABRT): the input device went away' } }), BILLING),
  // #gui-prefs (the founder's ruling, Mika fix 1): a Send word / Pieces preset restored from the kernel after a reload
  // is PAUSED until it is chosen again: the pill reads "Dictate · Send word paused" and the ladder row says so
  'voice-paused-word': fixture('voice-paused-word', 'After a reload: Send word is restored but paused (the pill and the ladder say so)', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), send: 'word', sendWord: { text: 'over', variants: [] }, liabilityAck: { at: T('09:12:00') }, clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false } }), BILLING, false, { open: 'voice-ladder', prefs: { rev: 3, values: { voicePreset: 'send-word' } } }),
  'voice-paused-pieces': fixture('voice-paused-pieces', 'After a reload: Pieces is restored but paused (the pill and the ladder say so)', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), send: 'pieces', sendWord: { text: 'over', variants: [] }, liabilityAck: { at: T('09:12:00') }, clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false } }), BILLING, false, { open: 'voice-ladder', prefs: { rev: 3, values: { voicePreset: 'pieces' } } }),
  // the founder's ruling of 2026-12-22: the pause also shows after a NEW attach in this load made without a rung choice
  // (the kernel's send ceiling is Dictate's; the stored Send word preset still waits)
  'voice-paused-fresh': fixture('voice-paused-fresh', 'After a reload and a fresh attach with no rung choice: it sends as Dictate, and the stored Send word preset reads paused', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), send: 'key', sendWord: { text: 'over', variants: [] }, liabilityAck: { at: T('09:12:00') }, clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false } }), BILLING, false, { open: 'voice-ladder', prefs: { rev: 3, values: { voicePreset: 'send-word' } } }),
  'voice-ladder': fixture('voice-ladder', 'The voice pill open: the trust ladder (Dictate live, Send word not set up)', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false } }), BILLING, false, { open: 'voice-ladder' }),
  'voice-settings': fixture('voice-settings', 'The Voice settings sheet (your voice, send word, keys, listen, timing, risk)', deskChain({ voice: 'armed' }), statusOf({ ...attached(T('14:06:30')), clientConnected: true, client: { phase: 'running', restarts: 0, devUnsigned: false } }), BILLING, false, { open: 'voice-settings' }),
  ...MIC_FIXTURES,
  'card-paths': fixture('card-paths', 'Billing: a Write whose file name holds a line break (as the kernel fences it, and raw in one Text node), and an ordinary Write', deskChain({ paths: true }), statusOf(VOICE_RUNNING), BILLING),
  'card-names': fixture('card-names', 'Billing: names that try a card’s layout (a long path, a run of spaces, a line break, Resume, a Bash folder, an MCP re-pin, Run with network, a contained check)', deskChain({ names: true }), statusOf(VOICE_RUNNING), BILLING),
  'card-marks': fixture('card-marks', 'Billing: Run with network over files nobody has reviewed (named, not checked, both, many, long, unclean, tainted, a refused host, the kernel’s sentence said by others, a lost mark)', deskChain({ marks: true }), statusOf(VOICE_RUNNING), BILLING),
  'always-scopes': fixture('always-scopes', 'Billing: an Edit card offering Always for the file or the repo, and a Bash card offering 2- and 3-word prefixes', deskChain({ always: true }), statusOf(VOICE_RUNNING), BILLING),
  'edits-by-rule': fixture('edits-by-rule', 'Billing in ask with an "edits in this repo" rule standing: the run mode chip and its revoke entry', deskChain(), statusOf(VOICE_RUNNING, { editsByRule: 'card:01JPREVIEWEDITSRULE00000001' }), BILLING),
  // the / menu opens only for a live session this person opened (slashAccessOf): billing is theirs here, and status names them
  'slash-owned': fixture('slash-owned', 'A live session of the person’s own: the / menu opens in it', deskChain({ owned: true }), { ...statusOf(VOICE_RUNNING), principal: HUMAN_PRINCIPAL }, BILLING),
  'stack-heavy': fixture('stack-heavy', 'Twelve cards waiting', deskChain({ extraCards: true }), statusOf(VOICE_RUNNING), BILLING),
  workshop: fixture('workshop', 'Desk with the Workshop mod strip (needs you / working)', deskChain(), { ...statusOf(VOICE_RUNNING), mods: { views: [WORKSHOP_VIEW], paused: [] } }, BILLING, true),
  'workshop-paused': fixture('workshop-paused', 'Desk with the Workshop paused (one quiet line)', deskChain(), { ...statusOf(VOICE_RUNNING), mods: { views: [], paused: [{ name: 'gnomon.workshop', why: 'user', cardId: null }] } }, BILLING, true),
  'app-menu': fixture('app-menu', 'The Gnomon menu open: layout, theme, mods, voice settings, settings, who is connected', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS }, BILLING, false, { open: 'app-menu' }),
  'rules-0': rulesFx('rules-0', 'Settings › Rules: no Always rules yet (the empty state)', 0, 0),
  'rules-1': rulesFx('rules-1', 'Settings › Rules: one rule', 1, 0),
  'rules-5': rulesFx('rules-5', 'Settings › Rules: five rules over three repos, one off until 15:07', 5, 4),
  'rules-50': rulesFx('rules-50', 'Settings › Rules: fifty rules, every repo group folded with its count, the filter field shows', 50, 6),
  'rules-200': rulesFx('rules-200', 'Settings › Rules: two hundred rules, folded by repo', 200, 9),
  'rules-off-open': rulesFx('rules-off-open', 'Settings › Rules: Turn off ▾ open inline, three kernel-clock presets', 5, 4, 'off-open'),
  'rules-tighten': rulesFx('rules-tighten', 'Settings › Rules: two staged changes that only tighten (Save · no Touch ID)', 5, 0, 'tighten'),
  'rules-staged': rulesFx('rules-staged', 'Settings › Rules: off, removed (struck, keep) and back on staged (Save asks once)', 5, 4, 'staged'),
  'rules-close': rulesFx('rules-close', 'Settings › Rules: closing with 3 changes not saved asks inline', 5, 4, 'close'),
  'rules-refused': rulesFx('rules-refused', 'Settings › Rules: the kernel refused; every change stays staged, next: says what to do', 5, 4, 'refused'),
  'rules-waiting': rulesFx('rules-waiting', 'Settings › Rules: the card turning a rule back on is waiting in the stack', 5, 4, 'waiting'),
  settings: fixture('settings', 'The Settings sheet open (theme auto, today\'s grant on)', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS }, BILLING, false, { open: 'settings' }),
  // #gui-mcp-servers (Mika's review): Settings › MCP servers in every state, at the section (open 'mcp')
  ...Object.fromEntries(Object.entries(APPS_SCENARIOS).map(([k, x]) => [`apps-${k}`, appsFx(`apps-${k}`, `Settings › Connected apps: ${x.title}`, x.s, x.open !== 'stack')])),
  'mcp-servers': fixture('mcp-servers', 'Settings › MCP servers: nine servers (on everywhere, plugin over https, npx, changed, long name, not on PATH, the Paradigm plugin copy, billing’s own)', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus() }, BILLING, false, { open: 'mcp' }),
  'mcp-waiting': fixture('mcp-waiting', 'Settings › MCP servers: turning pencil on waits on its root card (⊙ gnomon) in the stack', deskChain({ mcpCard: true }), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ pending: true }) }, BILLING, false, { open: 'mcp' }),
  // #batch-card: four servers on ONE root card; the card in the stack (its body scrolls) and the section while it waits
  'mcp-batch-card': fixture('mcp-batch-card', 'MCP servers: ONE root card turning four servers on, each its own field block; the body scrolls inside the card, Allow stays in view', deskChain({ mcpBatch: true }), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ batch: true }) }, BILLING),
  'mcp-batch-waiting': fixture('mcp-batch-waiting', 'Settings › MCP servers: a batch card waits; its four servers say so; the others can be marked for the next card', deskChain({ mcpBatch: true }), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ batch: true }) }, BILLING, false, { open: 'mcp' }),
  'mcp-none': fixture('mcp-none', 'Settings › MCP servers: none found (only the first-party Paradigm MCP)', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ servers: false, repo: false }) }, BILLING, false, { open: 'mcp' }),
  'mcp-fp-missing': fixture('mcp-fp-missing', 'Settings › MCP servers: Paradigm is not installed', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ fp: 'missing' }) }, BILLING, false, { open: 'mcp' }),
  'mcp-windows': fixture('mcp-windows', 'Settings › MCP servers on Windows: rows only, no keys', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS, ...mcpStatus({ windows: true }) }, BILLING, false, { open: 'mcp' }),
  'mcp-not-offered': fixture('mcp-not-offered', 'Settings › MCP servers: a kernel without status.mcp', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS }, BILLING, false, { open: 'mcp' }),
  'settings-day': fixture('settings-day', 'Day chosen in Settings: papercraft even when the Mac is dark', deskChain(), { ...statusOf(VOICE_RUNNING), ...SETTINGS_STATUS }, BILLING, false, { open: 'settings', choice: 'day' }),
  spoken: talkFixture('spoken', 'Table talk: one reply spoken sentence by sentence, the last cut off (one spoken-aloud marker)', 'spoken'),
  choices: talkFixture('choices', 'Table talk: a reply that ends with lettered options (clickable choices)', 'choices'),
  'choices-multi': talkFixture('choices-multi', 'Table talk: "pick any of these" options as toggles with one Send key (#gui-ask-card)', 'multi'),
  'sw-outside': fixture('sw-outside', 'Small window: an outside-text card (Continue, Rewind, Checkpoint) in the billing session', deskChain({ special: 'outside' }), statusOf(VOICE_RUNNING), BILLING),
  'sw-restart': fixture('sw-restart', 'Small window: a restart card (Resume with network, Restart from a checkpoint, Leave it stopped)', deskChain({ special: 'restart' }), statusOf(VOICE_RUNNING), BILLING),
  'sw-reset': fixture('sw-reset', 'Small window: a session-reset card (Review)', deskChain({ special: 'reset' }), statusOf(VOICE_RUNNING), BILLING),
  'ask-card': fixture('ask-card', 'Billing asks two questions (AskUserQuestion): previews on the first, multi-select on the second; pinned in the chat and in the stack', deskChain({ ask: true }), statusOf(VOICE_RUNNING), BILLING),
  'model-switch': fixture('model-switch', 'Billing switched haiku → sonnet mid-session; the ▾ confirm sheet open (opus)', deskChain({ model: 'switched' }), statusOf(VOICE_RUNNING), BILLING, false, { open: 'model-switch' }),
  'model-unconfirmed': fixture('model-unconfirmed', 'A model switch Claude did not confirm: "model: switching… (unconfirmed)"', deskChain({ model: 'unconfirmed' }), statusOf(VOICE_RUNNING), BILLING),
  'host-slips': fixture('host-slips', 'The Desk: a billing reply naming /plugin twice, "restart the session" and /mcp; three host slips (the cap) and an offer slip under it', deskChain({ offer: 'slip', host: 'slips' }), statusOf(VOICE_RUNNING), BILLING),
  'host-slip-long': fixture('host-slip-long', 'The Desk: a host slip whose command is a long git remote (wraps), and an unknown /command after "type" (words only)', deskChain({ host: 'long' }), statusOf(VOICE_RUNNING), BILLING),
  'reply-show-only': talkFixture('reply-show-only', 'Table talk in Show only: the spoken part is shown, not played (voice input stays on)', 'spoken', 'show'),
  'reply-show-ladder': talkFixture('reply-show-ladder', 'The voice pill open in Show only: the replies row in the ladder', 'spoken', 'show', 'voice-ladder'),
  // #gui-session-hide (8.2:session-hide): three sessions removed; "Show removed (3)" at the foot; ledgerette's card stays
  'sessions-removed': fixture('sessions-removed', 'Sessions removed from the sidebar: "Show removed (3)" at the foot (an orphan that may still be running, a failed session whose card still waits, a past one); the stack is unchanged', deskChain({ removed: true }), { ...statusOf(VOICE_RUNNING), sessionsHidden: REMOVED_LIST(), sessions: { n: 0, list: [{ hsid: hsidOf('active atelier'), usage: { tokens: 184210, input: 160950, output: 23260 } }] } }, BILLING),
  'offer-slip': fixture('offer-slip', 'The Desk: a margin slip from mod:constellation under the billing reply', deskChain({ offer: 'slip' }), statusOf(VOICE_RUNNING), BILLING),
  'offer-armed': fixture('offer-armed', 'The slip armed by a first press: "takes: … · ↵ to open"', deskChain({ offer: 'slip' }), statusOf(VOICE_RUNNING), BILLING, false, { open: 'offer-armed' }),
  'offer-muted': fixture('offer-muted', '"not now" on mod:neurons: a trace, and its next offer stays quiet (L4)', deskChain({ offer: 'muted' }), statusOf(VOICE_RUNNING), BILLING),
  'workshop-absent': fixture('workshop-absent', 'Desk without the Workshop installed (one quiet line)', deskChain(), statusOf(VOICE_RUNNING), BILLING, true),
  'paradigm-context': { ...fixture('paradigm-context', 'Desk with the Paradigm Context mod in the sidebar (billing focused)', deskChain(), { ...statusOf(VOICE_RUNNING), mods: { modAbiId: 'preview', running: [{ name: 'paradigm-context', packageHash: 'preview', dev: false, sandbox: 'full' }], paused: [], ...PARADIGM_CONTEXT_STATUS } }, BILLING), paradigm: paradigmSlices() },
  loops: loopsFx('loops', 'Loops: 6 loops, one running at ask, a loop-choice and a loop-trust card, a failure, a kernel pause, two waiting', 'desk'),
  'loops-waiting': { ...loopsFx('loops-waiting', 'Loops leaf on the loops waiting for trust (Review all)', 'desk'), open: 'loops-waiting' },
  'loops-trust': { ...loopsFx('loops-trust', 'A loop-trust card unfolded over the centre (Read)', 'desk'), open: 'loops-trust' },
  'loops-paused': loopsFx('loops-paused', 'Loops after Pause all (kill switch)', 'paused', false),
  'loops-many': loopsFx('loops-many', 'Loops: 60 loops across five projects', 'many', false),
  'turn-hook': fixture('turn-hook', 'Billing running: one Stop hook (Stop hook · 12s); the turn before blocked, failed and timed out (hook-result, warn)', stepsChain('hook'), statusOf(VOICE_RUNNING), BILLING),
  'turn-hooks': fixture('turn-hooks', 'Billing running: three Stop hooks at once; the turn before had one slow OK hook (hook-result, quiet)', stepsChain('hooks'), statusOf(VOICE_RUNNING), BILLING),
  'turn-steps': fixture('turn-steps', 'Billing running a long Bash command, its step list unfolded (fifty steps, scrolls inside); a JSON-blocked Stop hook before', stepsChain('bash'), statusOf(VOICE_RUNNING), BILLING, false, { open: 'steps' }),
  'loops-none': loopsFx('loops-none', 'Loops served, none written yet', 'none', false),
  'git-verbs': fixture('git-verbs', 'Billing: the kernel git verb cards (push with its Always, create private and public, force push, a lookalike host, init, worktree add, remove and force remove)', gitChain(), statusOf(VOICE_RUNNING), BILLING),
});

export const FIXTURE_NAMES: readonly string[] = Object.freeze(Object.keys(FIXTURES));
export const PREVIEW_THEMES = Object.freeze(['day', 'night'] as const);
