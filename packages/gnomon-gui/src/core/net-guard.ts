/**
 * @symbol #gui-net-guard
 *
 * #gui-net-guard (Gnomon 8.2.4 D9; Luna's luna-824-d9-wording.md §0, §1, §3, §5, §7, §8, §10, §11). PURE, no DOM. What a
 * session with outside text shows while Gnomon runs it without network:
 *
 *   - §1  the state words by status `outside.netGuard` (arming | on | failed | unavailable): the chat head key's face and
 *         title, the rail note, the transcript notes, the working key, the held step tails and the ledger lines
 *         (`network`, `with net`, `refused`).
 *   - §3  the Run with network card's face from its verified `{type:'net-run', detail}` node.
 *   - §5  the failed-restart card (op netguard-resume): three equal keys and a quiet Leave it stopped.
 *   - §7  the F8 line's in-text Review key.
 *   - §8  the spawn banner for a session that started with files written after outside text.
 *   - §10 the MCP re-pin card's key words by op.
 *   - §11 the highlight line on the next card after the session tried network and was refused.
 *
 * The kernel's word is status.runModes.sessions[].outside and the session's own rows (session.netguard, net.refused,
 * net.run). Display only: nothing here is a capability; the kernel decides. GUI copy never says taint, guard, proxy or
 * mark (§0). Never amber. Every time is LOCAL.
 */
import { cardContentHash } from './card-hash.js';
import { CARD_CONTINUATION, cardTextLines, FIELD_BODY_PREFIX, isCleanCardText, isEscapedFormOf } from './card-lines.js';
import { localHm } from './clock.js';
import { rewindLong, rewindNote, type LedgerLine } from './outside.js';

export type NetGuardState = 'off' | 'arming' | 'on' | 'failed' | 'unavailable';
export type NetGuardFailWhy = 'sweep-not-empty' | 'proxy-failed' | 'spawn-failed' | 'profile-mismatch' | 'no-init' | 'no-connect' | 'resume-changed';

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const ISO = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
const nat = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const KERNEL = /^p:[0-9a-z]{8}\/kernel$/;
const kernelRow = (p?: string): boolean => p === undefined || KERNEL.test(p);

/** Luna D9 §1c: why a restart without network failed (mirrors the kernel's NETGUARD_FAIL_WORDS). */
export const NETGUARD_FAIL_WORDS: Readonly<Record<NetGuardFailWhy, string>> = Object.freeze({
  'sweep-not-empty': 'a process from before the restart was still running',
  'proxy-failed': 'Claude’s connection to Anthropic couldn’t be set up',
  'spawn-failed': 'the restarted session didn’t start',
  'profile-mismatch': 'the restarted session didn’t have the no-network sandbox',
  'no-init': 'the restarted session didn’t answer within a minute',
  'no-connect': 'the restarted session didn’t reach Anthropic',
  'resume-changed': 'settings or the repo’s git state changed during the restart',
});
export const failWords = (why: string | null | undefined): string => (why && why in NETGUARD_FAIL_WORDS ? NETGUARD_FAIL_WORDS[why as NetGuardFailWhy] : 'the restart didn’t finish');

export const parseNetGuard = (v: unknown): NetGuardState | null => (v === 'off' || v === 'arming' || v === 'on' || v === 'failed' || v === 'unavailable' ? v : null);

/* ── the session's own rows ───────────────────────────────────────────────────────────────────────────────────── */

export interface RefusedHost {
  host: string;
  /** who tried: Claude's own fetch, or a command it ran */
  by: 'claude' | 'child';
  n: number;
  firstAt: string | null;
  lastAt: string | null;
}

export interface GuardFacts {
  /** the latest session.netguard state row */
  state: NetGuardState | null;
  armingAt: string | null;
  /** A1: the arming phase, when the kernel reports it */
  phase: 'stopping' | 'starting' | 'checking' | null;
  onAt: string | null;
  failedAt: string | null;
  failedWhy: string | null;
  refused: RefusedHost[];
  /** the latest net.refused row's time (the §11 highlight shows on cards raised after it) */
  lastRefusedAt: string | null;
  /** gnomon_run cards by outcome */
  runs: { ran: number; denied: number };
  /** net.run cardIds the session has asked (each card's own row) */
  runCards: Set<string>;
}

type Row = { kind: string; payload?: unknown; at?: string; principal?: string };

/** The guard facts of one session from its rows (kernel principal only). */
export function guardFactsOf(rows: readonly Row[]): GuardFacts {
  const f: GuardFacts = { state: null, armingAt: null, phase: null, onAt: null, failedAt: null, failedWhy: null, refused: [], lastRefusedAt: null, runs: { ran: 0, denied: 0 }, runCards: new Set() };
  const hosts = new Map<string, RefusedHost>();
  for (const r of rows) {
    if (!kernelRow(r.principal) || !isObj(r.payload)) continue;
    const p = r.payload;
    const at = ISO(r.at) ?? ISO(p.at);
    if (r.kind === 'session.netguard') {
      const s = parseNetGuard(p.state);
      if (!s) continue;
      f.state = s;
      if (s === 'arming') {
        if (!f.armingAt || f.onAt || f.failedAt) f.armingAt = at;
        f.phase = p.phase === 'stopping' || p.phase === 'starting' || p.phase === 'checking' ? p.phase : f.phase;
      }
      if (s === 'on') f.onAt = at;
      if (s === 'failed') {
        f.failedAt = at;
        f.failedWhy = typeof p.why === 'string' ? p.why.slice(0, 32) : null;
      }
    } else if (r.kind === 'net.refused') {
      const host = typeof p.host === 'string' && HOST.test(p.host) ? p.host : null;
      if (!host) continue;
      const by = p.by === 'claude' ? 'claude' : 'child';
      const key = `${by} ${host}`;
      const h = hosts.get(key) ?? { host, by, n: 0, firstAt: at, lastAt: at };
      h.n += Math.max(1, nat(p.count));
      h.lastAt = at ?? h.lastAt;
      hosts.set(key, h);
      f.lastRefusedAt = at ?? f.lastRefusedAt;
    } else if (r.kind === 'net.run') {
      if (typeof p.cardId === 'string') f.runCards.add(p.cardId);
      if (p.phase === 'ran' || p.phase === 'failed') f.runs.ran++;
      else if (p.phase === 'refused' && typeof p.cardId === 'string') f.runs.denied++;
    }
  }
  f.refused = [...hosts.values()];
  return f;
}

/** Distinct hosts, in first-seen order. */
export const refusedHostNames = (r: readonly RefusedHost[]): string[] => [...new Set(r.map((x) => x.host))];

/** Luna W§4b paths_cut for hosts: `github.com, registry.npmjs.org and 1 more`. */
export function hostsCut(hosts: readonly string[], max = 2): string {
  if (hosts.length <= max) return hosts.length <= 1 ? (hosts[0] ?? '') : `${hosts.slice(0, -1).join(', ')} and ${hosts[hosts.length - 1]}`;
  return `${hosts.slice(0, max).join(', ')} and ${hosts.length - max} more`;
}

/* ── §1 the state words ───────────────────────────────────────────────────────────────────────────────────────── */

export const NET_WORDS = Object.freeze({
  faceArming: 'outside text · restarting ▾',
  faceOn: 'outside text · no network ▾',
  nameArming: 'outside text, restarting without network',
  nameOn: 'outside text, no network',
  armingTitle: 'Gnomon is restarting this session without network. Claude’s tool requests wait until it’s back.',
  railArming: '◌ restarting',
  railArmingTitle: 'restarting without network · tool requests wait',
  railFailed: '◌ needs you',
  railFailedTitle: 'couldn’t restart without network · waiting for your choice',
  working: 'restarting without network',
  say: 'Restarting without network.',
  heldTail: ' · held while it restarts',
  notRunTail: ' · not run: restarted without network',
  armingNote: 'Restarting this session without network. The conversation carries on; commands still running stop.',
  stopped: ' · stopped',
});

const PHASE_WORDS: Readonly<Record<string, string>> = Object.freeze({ stopping: ' · stopping the old session', starting: ' · starting again', checking: ' · checking it has no network' });
/** Luna §1a: the working key while it restarts (one phase when the kernel names it). */
export const armingWorking = (phase: GuardFacts['phase']): string => `${NET_WORDS.working}${phase ? PHASE_WORDS[phase] : ''}`;

/** Luna §1: the chat head key's face, name and title by state (null ⇒ the plain `outside text ▾` key). */
export function headKey(state: NetGuardState | null, firstSentence: string | null, onAt: string | null): { face: string; name: string; title: string } | null {
  if (state === 'arming') return { face: NET_WORDS.faceArming, name: NET_WORDS.nameArming, title: NET_WORDS.armingTitle };
  if (state === 'on') {
    const hm = localHm(onAt);
    return { face: NET_WORDS.faceOn, name: NET_WORDS.nameOn, title: `${firstSentence ? `${firstSentence}. ` : ''}No network${hm ? ` since ${hm}` : ''}: Claude asks you before a command uses it. It stays for the rest of this session.` };
  }
  return null;
}

/** Luna §1: the rail's state note while it restarts or waits after a failed restart (null ⇒ as today). */
export function railNote(state: NetGuardState | null, live: boolean, cardWaiting: boolean): { text: string; title: string; need: boolean } | null {
  if (state === 'arming' && live) return { text: NET_WORDS.railArming, title: NET_WORDS.railArmingTitle, need: false };
  if (state === 'failed' && cardWaiting) return { text: NET_WORDS.railFailed, title: NET_WORDS.railFailedTitle, need: true };
  return null;
}

/** Luna §1b / §1c: the transcript notes. */
export const onNote = (at: string | null): string => `Restarted without network${localHm(at) ? ` at ${localHm(at)}` : ''}. Claude asks you when a command needs network.`;
export const failedNote = (why: string | null): string => `Gnomon couldn’t restart this session without network: ${failWords(why)}. It stopped the session so nothing runs with network. Choose how to go on in the card.`;

/**
 * Luna D9 §1 the transcript notes, one per kernel session.netguard state row, in log order. Mika S8: "Restarted
 * without network" is said only for an `on` row that an `arming` row precedes (a real restart); a session that started
 * without network gets no `on` note (the spawn banner already says it).
 */
export function guardNotesOf(rows: ReadonlyArray<{ seq: number; at: string | null; state: unknown; why?: unknown }>): Array<{ seq: number; text: string }> {
  const out: Array<{ seq: number; text: string }> = [];
  let arming = false;
  for (const r of rows) {
    let text: string | null = null;
    if (r.state === 'arming') {
      arming = true;
      text = NET_WORDS.armingNote;
    } else if (r.state === 'on') {
      if (arming) text = onNote(r.at);
      arming = false;
    } else if (r.state === 'failed') {
      arming = false;
      text = failedNote(typeof r.why === 'string' ? r.why : null);
    }
    if (text) out.push({ seq: r.seq, text });
  }
  return out;
}
export const resumedNote = (at: string | null): string => `Resumed with network${localHm(at) ? ` at ${localHm(at)}` : ''}. Tool requests ask you, and Always takes Touch ID or your password.`;

export const WITH_NET_TITLE = 'Commands you let run with network in this session.';
export const REFUSED_LABEL_TITLE = 'Hosts this session tried to reach without network. Gnomon refused them.';
export const UNAVAILABLE_TITLE = 'So the stricter rules stay: reads outside this folder, Paradigm reads and checks ask you.';

/**
 * Luna §1: the ledger's `network` line (placed right after `choice`) and, at `on`, `with net` and `refused` (each left
 * out at 0). `resumedAt`: the session resumed with network after a failed restart.
 */
export function networkLines(state: NetGuardState | null, f: GuardFacts, resumedAt: string | null): LedgerLine[] {
  const out: LedgerLine[] = [];
  if (state === 'arming') out.push({ kind: 'line', label: 'network', value: 'restarting without network · requests wait' });
  else if (state === 'on') {
    const hm = localHm(f.onAt);
    out.push({ kind: 'line', label: 'network', value: `off${hm ? ` since ${hm}` : ''} · Claude asks you for each command that needs it` });
  } else if (state === 'failed' && resumedAt) out.push({ kind: 'line', label: 'network', value: `on · resumed with network${localHm(resumedAt) ? ` at ${localHm(resumedAt)}` : ''} after the restart failed` });
  else if (state === 'failed') out.push({ kind: 'line', label: 'network', value: `couldn’t be turned off · ${failWords(f.failedWhy)}` });
  else if (state === 'unavailable') out.push({ kind: 'line', label: 'network', value: 'on · Gnomon can’t turn network off for a session on this computer yet', title: UNAVAILABLE_TITLE });
  if (state === 'on' || f.runs.ran + f.runs.denied > 0) {
    const parts = [...(f.runs.ran ? [`${f.runs.ran} ran`] : []), ...(f.runs.denied ? [`${f.runs.denied} denied`] : [])];
    if (parts.length) out.push({ kind: 'line', label: 'with net', value: parts.join(' · '), labelTitle: WITH_NET_TITLE });
  }
  if (f.refused.length) {
    const hosts = refusedHostNames(f.refused);
    const tries = f.refused.reduce((a, r) => a + r.n, 0);
    out.push({ kind: 'line', label: 'refused', value: `${hostsCut(hosts, 3)} · ${tries} ${tries === 1 ? 'try' : 'tries'}`, title: hosts.join('\n'), labelTitle: REFUSED_LABEL_TITLE });
  }
  return out;
}

/* ── §3 the Run with network card ─────────────────────────────────────────────────────────────────────────────── */

export interface NetRunFace {
  command: string;
  kLine: string;
  /** a folder whose name is long or not clean text, fenced as the kernel fences it, after the hosts in the body */
  folder?: string[];
  hosts: string;
  refused: string | null;
  /** the kernel's own lines about files not yet reviewed, right under the title (absent: the card has none) */
  marks?: string[];
  /** the fence of the names those lines say are below, last in the body */
  markNames?: string[];
}
const CLASS_NOUN: Readonly<Record<string, string>> = Object.freeze({ 'gh-read': 'gh read', 'http-client': 'download', 'git-remote': 'git fetch', 'pkg-registry': 'registry' });

/**
 * The folder as the face names it. One longer than 120 characters, or whose name is not clean text, leaves the line: the
 * kernel fenced it right under its own line (net-run-verb.ts netRunCardLines), and that fence is shown. When the
 * kernel's shorter form needed no fence (the session's own folder is the long or unclean part), the kernel's form stands.
 */
function netRunFolder(cwd: string, lines: readonly string[]): { words: string; fence: string[] } {
  if (isCleanCardText(cwd) && Array.from(cwd).length <= 120) return { words: cwd, fence: [] };
  const end = lines.findIndex((l, i) => i > 2 && l === '  └ end of folder');
  if (lines[1]?.endsWith(' · in (folder, shown below)') && lines[2] === 'folder:' && end > 0) return { words: '(folder, shown below)', fence: lines.slice(2, end + 1) };
  const more = lines.slice(2);
  const wraps = more.findIndex((l) => !l.startsWith(CARD_CONTINUATION));
  const line = [lines[1] ?? '', ...more.slice(0, wraps < 0 ? more.length : wraps).map((l) => l.slice(CARD_CONTINUATION.length))].join('');
  const said = / · in (.+)$/.exec(line)?.[1] ?? '';
  return { words: said && isCleanCardText(said) ? said : 'a folder whose name can’t be shown here', fence: [] };
}

/** Is this a Run with network card, whatever its face says: it holds a net-run node, or the kernel's title for one. */
export function isNetRunCard(kind: string, block: unknown): boolean {
  const kids = isObj(block) && Array.isArray(block.children) ? block.children : [];
  return kind === 'permission' && (kids.some((k) => isObj(k) && k.type === 'net-run') || cardTextLines(block)[0] === 'Run with network');
}

/** What the kernel writes on the card for the files it found and what it did not check (net-run-verb.ts netRunMarkNodes; the tests hold the two together). `rows` are the lines the card has for names: an unclean name is the row that is its escaped form, or null when there is none. */
export function netRunMarksOf(found: readonly string[], unchecked: boolean, rows: readonly string[]): { marks: string[]; markNames: string[] } | null {
  if (!found.length) return { marks: unchecked ? ['Gnomon could not check whether this command runs code written after outside text came in'] : [], markNames: [] };
  const shown = found.slice(0, 8);
  const more = found.length > shown.length ? ` and ${found.length - shown.length} more` : '';
  const says = (names: string): string => `this command may run code written after outside text came in, not yet reviewed: ${names}${more}`;
  const fence = (label: string, rows: string[]): string[] => [`${label}:`, ...rows.map((r) => `${FIELD_BODY_PREFIX}${r}`), `  └ end of ${label}`];
  const escaped = new Map<string, string>();
  for (const n of shown.filter((x) => !isCleanCardText(x))) {
    const row = rows.map((r) => r.slice(FIELD_BODY_PREFIX.length)).find((r) => isEscapedFormOf(r, n));
    if (row === undefined) return null;
    escaped.set(n, row);
  }
  const inLine = shown.map((n) => (isCleanCardText(n) ? n : '(file name, shown below)'));
  let line = says(inLine.length > 1 ? `${inLine.slice(0, -1).join(', ')} and ${inLine.at(-1)}` : inLine[0]!);
  let markNames = [...new Set(shown)].filter((n) => !isCleanCardText(n)).flatMap((n) => fence('file name', [escaped.get(n)!]));
  if (Array.from(line).length > 180) {
    const label = shown.length === 1 ? 'file name' : 'file names';
    line = says(`(${shown.length === 1 ? '' : `${shown.length} `}${label}, shown below)`);
    markNames = fence(label, shown.map((n) => escaped.get(n) ?? n));
  }
  return { marks: [line, ...(unchecked ? ['Gnomon could not check the other files this command names'] : [])], markNames };
}

/**
 * The kernel's lines about files not yet reviewed and the fence of their names, by the mark the kernel put on each node
 * (never by words: the command can hold the same sentence), or null when they are not exactly what the hashed detail
 * says: every name found, how many more, and what was not checked. A detail that says nothing of them fails too.
 */
function netRunMarks(kids: readonly unknown[], said: unknown): { marks?: string[]; markNames?: string[] } | null {
  if (!isObj(said) || !Array.isArray(said.found) || !said.found.every((x) => typeof x === 'string') || typeof said.unchecked !== 'boolean') return null;
  const nodes = kids.filter((k): k is Record<string, unknown> => isObj(k) && 'fileMarks' in k);
  const says = netRunMarksOf(said.found as string[], said.unchecked, nodes.flatMap((k) => (k.fileMarks === 'name' && typeof k.text === 'string' ? [k.text] : [])));
  if (!says) return null;
  const { marks, markNames } = says;
  const want = [...marks.map((text) => ({ text, mark: 'line' })), ...markNames.map((text) => ({ text, mark: 'name' }))];
  if (nodes.length !== want.length || !nodes.every((k, i) => k.type === 'Text' && k.text === want[i]!.text && k.fileMarks === want[i]!.mark)) return null;
  return { ...(marks.length ? { marks } : {}), ...(markNames.length ? { markNames } : {}) };
}

/** Said right under the title of a Run with network card whose face did not check out: the page's words, not the kernel's. */
export const NET_RUN_LOST = 'This card did not pass Gnomon’s check, so a warning may be missing from it. Deny it and let the session ask again.';

/** A card's verified `{type:'net-run', detail}` node as the face (null when the node is missing or malformed, or its marks are not what it says). */
export function netRunFaceOf(card: Record<string, unknown>, relCwd: (cwd: string) => string): NetRunFace | null {
  // Mika S16: the face comes ONLY from the card's ONE `{type:'net-run', detail}` node whose detail hashes to the card's
  // contentHash (as workCheckOf and gitVerbOf): the card promises exactly the bytes that run
  if (card.kind !== 'permission') return null;
  const block = card.block;
  const kids = isObj(block) && Array.isArray(block.children) ? block.children : [];
  const nodes = kids.filter((k) => isObj(k) && k.type === 'net-run');
  if (nodes.length !== 1) return null;
  const node = nodes[0];
  const d = isObj(node) && isObj(node.detail) ? node.detail : null;
  if (!d || typeof card.contentHash !== 'string' || cardContentHash(card, d) !== card.contentHash) return null;
  if (d.op !== 'net.run' || typeof d.command !== 'string' || !d.command) return null;
  const hosts = Array.isArray(d.hosts) ? d.hosts.filter((x): x is string => typeof x === 'string' && HOST.test(x)) : [];
  const cls = typeof d.netClass === 'string' ? (CLASS_NOUN[d.netClass] ?? null) : null;
  const refused = Array.isArray(d.refused) ? [...new Set(d.refused.filter((x): x is string => typeof x === 'string' && HOST.test(x)))] : [];
  const marks = netRunMarks(kids, d.fileMarks);
  if (!marks) return null;
  const folder = netRunFolder(typeof d.cwd === 'string' ? relCwd(d.cwd) : '.', cardTextLines(block));
  return {
    command: d.command,
    kLine: `runs outside this session’s no-network sandbox · in ${folder.words}`,
    ...(folder.fence.length ? { folder: folder.fence } : {}),
    hosts: hosts.length ? `reaches ${hostsCut(hosts, 3)}` : cls ? `reaches the network: ${cls}` : 'Gnomon can’t tell which hosts this reaches',
    refused: refused.length ? `this session tried ${hostsCut(refused, 3)} without network and was refused` : null,
    ...marks,
  };
}

export const NET_RUN_KEYS = Object.freeze({
  allowTouch: 'Allow · Touch ID',
  allowName: 'Allow running this command with network',
  deny: 'Deny',
  presenceTouch: 'Allow takes Touch ID or your password · never by voice or by another agent',
});
/** Luna §3 After: the step's working key. */
export const netRunWorking = (command: string): string => `running with network · ${command.length > 40 ? `${command.slice(0, 39)}…` : command}`;

/* ── §5 the failed-restart card ───────────────────────────────────────────────────────────────────────────────── */

export interface ResumeKey {
  decision: 'rewind' | 'checkpoint' | 'allow' | 'deny';
  text: string;
  name: string;
  note: string | null;
  /** S9d: the note's whole thought (title=) */
  long?: string;
}
export const RESUME_CARD = Object.freeze({
  body: 'Gnomon stopped the session so nothing would run with network after outside text came in. Nothing runs until you choose.',
  busy: { rewind: 'Rewinding…', checkpoint: 'Writing the checkpoint…', allow: 'Resuming…', deny: 'Leaving it stopped…' } as Readonly<Record<string, string>>,
  stamp: { rewind: 'REWOUND', checkpoint: 'RESTARTING', allow: 'RESUMED', deny: 'LEFT STOPPED' } as Readonly<Record<string, string>>,
});
export const resumeTitle = (name: string): string => `${name} couldn’t restart without network`;
export const resumeKLine = (at: string | null, why: string | null): string => `stopped${localHm(at) ? ` ${localHm(at)}` : ''} · ${failWords(why)}`;
export const resumeVoice = (name: string): string => `${name} couldn’t restart without network and has stopped. Choose on the screen.`;

/** Luna §5 (founder ruling): Rewind (when offered), Restart from a checkpoint, Resume with network, then Leave it stopped. */
export function resumeKeys(decisions: readonly string[], o: { anchorAt: string | null; before: string }): ResumeKey[] {
  const hm = localHm(o.anchorAt);
  const out: ResumeKey[] = [];
  if (decisions.includes('rewind')) out.push({ decision: 'rewind', text: 'Rewind to before it came in', name: hm ? `Rewind to before ${hm}` : 'Rewind to before it came in', note: rewindNote(o.before, false), long: rewindLong(o.before, false) /* Mika 824 S9: one line at 300px */ });
  if (decisions.includes('checkpoint')) out.push({ decision: 'checkpoint', text: 'Restart from a checkpoint', name: 'Restart from a checkpoint', note: 'Claude writes notes on the work · you read and edit them first' });
  if (decisions.includes('allow')) out.push({ decision: 'allow', text: 'Resume with network under the stricter rules', name: 'Resume with network', note: 'the same conversation, with network · tool requests ask you · Always takes Touch ID or your password' });
  if (decisions.includes('deny')) out.push({ decision: 'deny', text: 'Leave it stopped', name: 'Leave it stopped', note: null });
  return out;
}

/* ── §7 the F8 line ───────────────────────────────────────────────────────────────────────────────────────────── */

export const F8_LINE = /^(?:1 file written after outside text isn['’]t reviewed|[0-9]{1,6} files written after outside text aren['’]t reviewed)$/;
export const F8_TITLE = 'A session wrote code here after outside text came in. Running it from this session runs it with this session’s network. Review the files to clear this line.';
export const F8_KEY = 'Review';

/* ── §8 the spawn banner ──────────────────────────────────────────────────────────────────────────────────────── */

const pathsCut = (paths: readonly string[]): string => (paths.length <= 3 ? (paths.length <= 1 ? (paths[0] ?? '') : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`) : `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`);

/**
 * Luna §8: the first row of a session that started with files written after outside text. `waiting` = the paths not
 * yet reviewed; none left ⇒ the reviewed form (`reviewedAt` the latest review's time), with no key.
 */
export function spawnBanner(waiting: readonly string[], n: number, reviewedAt: string | null): { text: string; title: string; key: boolean } {
  if (n > 0 && waiting.length === 0 && reviewedAt) {
    const hm = localHm(reviewedAt);
    return { text: `◌ This session started with files written after outside text. You reviewed them${hm ? ` at ${hm}` : ''}: new sessions here start as usual. This one keeps no network.`, title: '', key: false };
  }
  const shown = waiting.length ? waiting : [];
  const many = (shown.length || n) !== 1;
  const list = shown.length ? `: ${pathsCut(shown)}` : '';
  return { text: `◌ This session started with ${many ? 'files' : 'a file'} written after outside text${list}. So it runs without network, and Claude asks you when a command needs it.`, title: shown.join('\n'), key: true };
}
export const SPAWN_BANNER_KEY = 'Review';

/* ── §10 the MCP re-pin card ──────────────────────────────────────────────────────────────────────────────────── */

export const REPIN_KEYS: Readonly<Record<string, string>> = Object.freeze({ allow: 'Use the new words', deny: 'Keep it out' });

/* ── §11 the highlight when the session tried network ─────────────────────────────────────────────────────────── */

/**
 * Luna §11: the highlight k-line on a card raised after a net.refused row, until the human decides one card that
 * showed it. `since`: only refusals at or after this time count (the last decided card that showed it), or null.
 */
export function refusedHighlight(refused: readonly RefusedHost[], since: string | null): { text: string; title: string } | null {
  const t0 = since ? Date.parse(since) : -Infinity;
  const fresh = refused.filter((r) => (r.lastAt ? Date.parse(r.lastAt) : Infinity) > t0);
  if (!fresh.length) return null;
  const hosts = refusedHostNames(fresh);
  const title = fresh.map((r) => `${r.host} · ${r.n} ${r.n === 1 ? 'try' : 'tries'} · by ${r.by === 'claude' ? 'Claude' : 'a command'}`).join('\n');
  if (hosts.length === 1) {
    const r = fresh[fresh.length - 1]!;
    const hm = localHm(r.lastAt);
    const who = fresh.every((x) => x.by === 'claude') ? 'Claude tried' : 'A command in this session tried';
    return { text: `${who} to reach ${r.host}${hm ? ` at ${hm}` : ''} and was refused: the session has no network.`, title };
  }
  const first = fresh.map((r) => r.firstAt).filter((x): x is string => !!x).sort()[0] ?? null;
  const hm = localHm(first);
  return { text: `This session tried to reach ${hosts.length} hosts without network${hm ? ` since ${hm}` : ''} and was refused: ${hostsCut(hosts)}.`, title };
}
export const REFUSED_NAME_TAIL = ', tried network and was refused';
