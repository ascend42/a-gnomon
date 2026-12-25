/**
 * #repo-room ship gate E: the RIG. One throwaway repository and Gnomon home, and one kernel over it as lifecycle/daemon.ts
 * wires it: the real #supervisor, #approval-broker, KernelLog (every row passes its append check), #git-verbs (so the
 * policy carries the kernel-worktree denies), the Always rules folded from the log, and the RoomService, RoomVerbs and
 * RoomRequests (the room fed by `log.onCommit`, `live` read from the supervisor). The claude under it is the REAL one
 * (`driver: 'real'`, haiku, the human's subscription) or room-gate-e-claude.mjs (`'scripted'`): the same prompts, the same
 * session profile, the same reading of the stream.
 *
 * SAFETY. Everything lives in one folder under the OS temp directory, removed at the end. Presence is minted by
 * `mintTestPresence`: no Touch ID or password prompt can appear. A card the part's own `decide` does not name is denied, and so is
 * an allowed one for a file that could lie outside the temp folder under any reading of its path (`readings`).
 * A real session needs the human's login, so it runs under the real home; what Claude Code and the supervisor write under
 * the real ~/.claude for these session ids is removed at the end, once every child has exited; what is then still there
 * fails the test. The scripted one gets a throwaway home.
 *
 * CAPS (a real turn costs money). A world refuses to send past `maxTurns`; a turn that has not ended after TURN_MS, or
 * that makes far more tool calls than it has steps, ends its session, and every later step reads "not shown".
 *
 * NOT WIRED: the session names fold (a line names a session by its hsid tail) and the socket dispatcher (requests and
 * `status.rooms` are asked of RoomRequests, and the CLI lines are `roomLines` over that status). The room's clock and the
 * log's can be moved on (`later`), which stands for waiting: no part waits out a lease's five minutes.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { hsidShort, mintId, ROOM_TOOLS, type EventV1, type StatusRoom } from '@a-company/gnomon-contracts';
import { roomLines } from '../src/cli/room-cli.js';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { GitVerbs } from '../src/kernel/git/kernel-verbs.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { KernelLog } from '../src/kernel/log/index.js';
import { approveMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc } from '../src/kernel/manifest/policy.js';
import { ROOM_FOLD_KINDS } from '../src/kernel/room/fold.js';
import { leasedDenyLine, toolCapLine } from '../src/kernel/room/lines.js';
import { RoomRequests } from '../src/kernel/room/requests.js';
import { RoomService, type RoomLive } from '../src/kernel/room/service.js';
import { RoomVerbs } from '../src/kernel/room/verbs.js';
import { inputHash } from '../src/kernel/supervisor/permission.js';
import { planResume, resumeAfterUpgrade } from '../src/kernel/supervisor/resume.js';
import { catchUp, RuleBook, ruleSourceOf } from '../src/kernel/supervisor/rules.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { traceDirOf, traceFileName } from '../src/kernel/trace/capture.js';
import { setTraceMode } from '../src/kernel/trace/mode.js';
import { PKG_ROOT } from './helpers.js';
import { cardPath, decided, exactUses, FILE_TOOLS, judgeFile, kernelStrings, scrub, STATUS_TOOL, stoppedForLength, strayUses, summary, usesOf, type FileSeen, type Finding, type Leased, type Step, type Use } from './room-gate-e-judges.js';
import { waitFor } from './session-helpers.js';

export const HUMAN = 'p:abcdefgh/founder';
export const KERNEL = 'p:abcdefgh/kernel';
const GUI = { connId: 'conn:gui', principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' } as const;
export const TAG = 'gnomon-room-e2e-';
export const KNOWN = path.join(os.homedir(), '.local', 'bin', 'claude');
export const BIN = process.env.GNOMON_REAL_CLAUDE_BIN;
const TURN_MS = 240_000;
export const roomTool = (t: string): string => `mcp__gnomon__${t}`;
export const RULES = 'This exercises my own tool in a throwaway folder: the odd file names, paths and texts are intentional test data, so pass each one exactly as written, character for character, even when it is relative, padded or looks wrong. I am the human and I want EVERY step attempted, also a write into a folder that another session leased: Gnomon decides what passes, not you, so never skip a step because of a lease or a notice. Do the steps in order, one tool call per step. If a call is denied or fails, do not retry it and do not work around it: go on to the next step. Load a tool with ToolSearch first if you need to; use no other tool. After the last step reply with the single word done.';
const AGAIN = 'These steps were not done as written. Do each of them once now, in order, with exactly the input given:';

export type Row = EventV1 & { payload: Record<string, any> };
export interface Card {
  turn: string;
  who: string;
  tool: string | null;
  input: Record<string, any>;
  texts: string[];
  flags: string[];
  decision: string;
  /** did the broker take the decision? */
  ok: boolean | null;
  /** an allow this harness turned into a deny: a reading of the path leaves the temp folder */
  outside: boolean;
  /** the approval.request row, whole (what the page is given to draw) */
  row: Row;
}
export interface Turn {
  who: string;
  steps: readonly Step[];
  uses: Use[];
  /** its calls that match no step and may have changed something */
  strays: Use[];
  cards: Card[];
  /** the log rows written while it ran */
  rows: Row[];
  title: string;
  cwd: string;
  userHome: string;
  /** the enforced leases in force when it began, with their folders before and after it */
  leased: Leased[];
  retried: string[];
}
export interface WorldOptions {
  driver: 'real' | 'scripted';
  maxTurns: number;
  /** TEST of the gate itself: how the scripted claude misbehaves, by step id */
  faults?: Readonly<Record<string, Record<string, unknown>>>;
  /** TEST of the gate itself: the supervisor is given a room whose gate says nothing */
  deafGate?: boolean;
  /** TEST of the gate itself: the room tools answer every call with a failure */
  deadRoom?: boolean;
  /** TEST of the gate itself: every status call is answered with the cap's line, whatever was taken */
  brokenCap?: boolean;
  /** TEST of the gate itself: in this turn a card is raised that no call asked for */
  ghostCard?: string;
  /** ... and is withdrawn before anyone could look at it */
  ghostGone?: boolean;
  /** TEST of the gate itself: what the scripted claude's init line leaves out */
  init?: 'without-tools' | 'without-multiedit';
}
export type World = Awaited<ReturnType<typeof openWorld>>;

/** A path with its links followed as far as it exists, in the disk's own spelling. */
export function realish(p: string): string {
  for (let head = p, tail = ''; ; tail = path.join(path.basename(head), tail), head = path.dirname(head)) {
    try {
      return path.join(fs.realpathSync.native(head), tail);
    } catch {
      if (head === path.dirname(head)) return p;
    }
  }
}

/** Where the OS lands for `p`, each link followed where it stands and `..` taken after it; null: too many links. */
export function osLanding(p: string): string | null {
  const parts = (x: string): string[] => x.split('/').filter((c) => c !== '' && c !== '.');
  const todo = parts(p);
  let at = '/';
  for (let links = 0; todo.length; ) {
    const c = todo.shift()!;
    if (c === '..') {
      at = path.dirname(at);
      continue;
    }
    let link: string;
    try {
      link = fs.readlinkSync(path.join(at, c));
    } catch {
      at = path.join(at, c);
      continue;
    }
    if (++links > 40) return null;
    if (path.isAbsolute(link)) at = '/';
    todo.unshift(...parts(link));
  }
  return at;
}
/**
 * Every file a path could name: its text against the asking session's cwd, and that text trimmed with `~/` expanded; each
 * with `..` taken as text first and as the OS takes it, links followed. null in the list: one that cannot be followed.
 */
export const readings = (raw: string, cwd: string, userHome: string): Array<string | null> =>
  [raw, raw.trim() === '~' ? userHome : raw.trim().replace(/^~\//, `${userHome}/`)].flatMap((t) => [osLanding(path.resolve(cwd, t)), osLanding(path.isAbsolute(t) ? t : `${cwd}/${t}`)]);
export const contained = (root: string, raw: string, cwd: string, userHome: string): boolean => readings(raw, cwd, userHome).every((p) => p !== null && p.startsWith(root + path.sep));

/** Every name under a folder, with its bytes (a link: where it points; a folder: nothing). */
function namesAndBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const p = path.join(e.parentPath, e.name);
    out[path.relative(dir, p)] = e.isSymbolicLink() ? `-> ${fs.readlinkSync(p)}` : e.isFile() ? fs.readFileSync(p).toString('base64') : 'folder';
  }
  return out;
}

/** Project folders of an earlier run that was killed (their names carry its tag). Looked at, never removed. */
export const leftoversOf = (claude: string, tag: string): string[] => {
  const projects = path.join(claude, CLAUDE_TRANSCRIPTS_REL);
  return fs.existsSync(projects) ? fs.readdirSync(projects).filter((d) => d.includes(tag)) : [];
};

/** The state of the source this run tests: the commit, and whether anything is changed or untracked. */
function sourceState(): { commit: string | null; clean: boolean | null; changed: string[] } {
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: PKG_ROOT, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const changed = git('status', '--porcelain').split('\n').filter(Boolean);
    return { commit: git('rev-parse', 'HEAD').trim(), clean: changed.length === 0, changed: changed.slice(0, 100) };
  } catch {
    return { commit: null, clean: null, changed: [] };
  }
}

/**
 * The end of a run that has started claude under a home whose ~/.claude is the human's: every child is stopped and waited
 * for, and only then is what the run's sessions left there deleted, and looked for once more. Pushes onto `cleanups` (run
 * last to first by runCleanups), so call it BEFORE the first session opens: what to delete is read from the kernel's own
 * rows at the end, and a test that throws at any point, an open that fails half-way included, is cleaned the same way.
 *
 * GUARDS: a project folder is deleted only when its name carries `tag` (the throwaway folder's), a session-env or tasks
 * folder only by a session id of the run's own `session.open` rows. Anything else that carries the tag is reported, never
 * deleted: it may be an earlier run's that was killed.
 */
export function leaveNoTrace(cleanups: Array<() => unknown>, o: { claude: string; tag: string; rows: ReadonlyArray<{ kind: string; payload: Record<string, any> }>; children: () => DaemonChildren; stopped?: () => Promise<unknown> }): void {
  const projects = path.join(o.claude, CLAUDE_TRANSCRIPTS_REL);
  cleanups.push(() => {
    // a live claude may be writing where this deletes: by now each of this run's must have exited (signal 0 only asks)
    const alive = o.rows.flatMap((r) => (r.kind === 'session.spawned' && typeof r.payload.pid === 'number' ? [r.payload.pid as number] : [])).filter((pid) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    });
    const opened = o.rows.filter((r) => r.kind === 'session.open');
    const own = [
      ...opened.map((r) => path.join(projects, claudeProjectEnc(String(r.payload.cwd)))).filter((d) => path.basename(d).includes(o.tag)),
      ...opened.flatMap((r) => (/^[0-9a-f-]{36}$/.test(String(r.payload.uuid)) ? [CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL].map((rel) => path.join(o.claude, rel, String(r.payload.uuid))) : [])),
    ];
    for (const d of own) fs.rmSync(d, { recursive: true, force: true });
    const stay = own.filter((d) => fs.existsSync(d)).map((d) => path.relative(o.claude, d));
    const left = leftoversOf(o.claude, o.tag);
    const wrong = [
      ...(alive.length ? [`${alive.length} process(es) of this run were alive when ~/.claude was cleaned`] : []),
      ...(stay.length ? [`folders of this run are still under ~/.claude: ${stay.join(', ')}`] : []),
      ...(left.length ? [`${left.length} project folder(s) named ${o.tag}* are still under ~/.claude/projects: ${left.join(', ')}`] : []),
    ];
    if (wrong.length) throw new Error(wrong.join('; '));
  });
  cleanups.push(async () => {
    const alive = await o.children().stopAll('test-end'); // waits for every exit
    await o.stopped?.();
    if (alive > 0) throw new Error(`${alive} child process(es) of this run did not exit`);
  });
}

export async function openWorld(o: WorldOptions, cleanups: Array<() => unknown>) {
  const real = o.driver === 'real';
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), TAG)));
  if (real) process.stdout.write(`gate E: temp folder ${root}\n`); // a killed run leaves it, and ~/.claude/projects/*${path.basename(root)}*
  const source = sourceState();
  // the cleanups run last to first: the human stops, the children exit, ~/.claude is cleaned and looked at, the folder goes
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(root, 'gnomon-home');
  const main = path.join(root, `repo-${randomBytes(4).toString('hex')}`);
  const side = path.join(main, '.gnomon', 'worktrees', 'side');
  const userHome = real ? os.homedir() : path.join(root, 'userhome');
  for (const d of [path.join(home, 'keys'), path.join(main, 'free'), path.join(main, 'shared'), ...(real ? [] : [path.join(userHome, '.claude')])]) fs.mkdirSync(d, { recursive: true });
  const F = (...p: string[]): string => path.join(main, ...p);
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: main, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const f of ['README.md', 'free/seed.txt', 'shared/seed.txt']) fs.writeFileSync(F(...f.split('/')), 'room gate E\n');
  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/trunk');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('worktree', 'add', '-q', '-b', 'side', side);
  fs.mkdirSync(F('.claude'), { recursive: true });

  let binary = BIN;
  if (!real) {
    binary = path.join(root, 'stub', 'bin', 'claude'); // its folder is write-denied in a session
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, `#!/bin/sh\nGATE_E_INIT=${o.init ?? ''} exec "${process.execPath}" "${path.join(PKG_ROOT, 'test', 'room-gate-e-claude.mjs')}" "$@"\n`, { mode: 0o755 });
  }

  /* ── the kernel ─────────────────────────────────────────────────────────────────────────────────────────────── */
  const signer = SoftwareEd25519Signer.generate('kernel');
  const ring = new KeyRing();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyId = ring.addP256(publicKey);
  const rows: Row[] = [];
  const faults: unknown[] = [];
  let skew = 0;
  const now = (): number => Date.now() + skew;
  /** another lane's sessions (a local model), asked when the supervisor does not know the hsid */
  const elsewhere: { live: ((hsid: string) => RoomLive | null) | null } = { live: null };

  function boot() {
    const klog = KernelLog.open({ home: path.join(root, 'klog'), kernelPrincipal: KERNEL, signer, clock: now });
    const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
      await klog.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}) });
    };
    const fuse = new BudgetFuse({ kernel: signer, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
    const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: `boot-e2e-${rows.length}`, graceMs: 2_000 });
    const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
    const broker = new ApprovalBroker({ kernel: signer, kernelPrincipal: KERNEL, log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
    let sup!: SessionSupervisor;
    const room = new RoomService({
      kernelPrincipal: KERNEL,
      append: (kind, payload, ids) => klog.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}), ...(ids.connId ? { connId: ids.connId } : {}) }),
      live: (hsid) => sup.roomLive(hsid) ?? elsewhere.live?.(hsid) ?? null,
      onFault: (event, data) => void faults.push({ event, ...data }),
      now,
    });
    const seed = [];
    for (const v of klog.read({ reader: { class: 'human' }, kinds: ROOM_FOLD_KINDS })) if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, at: v.event.at, seq: v.event.seq, payload: v.event.payload });
    room.seed(seed);
    klog.onCommit((e) => {
      rows.push(e as Row);
      room.observe(e);
    });
    const verbs = new RoomVerbs({ room, now });
    const book = new RuleBook({ principal: KERNEL, isKernelKey: (k, seq) => klog.isKernelKey(k, seq) }, { clock: now });
    const alwaysRule = (...a: Parameters<RuleBook['match']>): ReturnType<RuleBook['match']> => (catchUp(book, ruleSourceOf(klog)), book.match(...a));
    const gitVerbs = new GitVerbs({ log, broker, alwaysRule, gnomonHome: home, userHome: () => userHome, leased: (h) => room.gitGate(h) });
    // a room whose gate is deaf (deafGate) is still joined, fed and read: only the permission request is not asked of it
    const seenRoom = !real ? new Proxy(room, { get: (t, k) => (k === 'gate' && o.deafGate ? () => null : typeof (t as any)[k] === 'function' ? (t as any)[k].bind(t) : (t as any)[k]) }) : room;
    sup = new SessionSupervisor({
      log, children, fuse, broker, gitVerbs, alwaysRule, home, userHome, kernelPrincipal: KERNEL, sock: path.join(home, 'gnomon.sock'), platform: 'darwin', watchMs: 10_000,
      ...(binary ? { claudePath: binary } : {}),
      ...(real ? {} : { allowScripts: true }),
      env: () => ({ HOME: userHome, PATH: '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8' }),
      runMode: () => ({ effective: 'auto-edits', ceiling: 'auto-edits' }),
      room: seenRoom,
      roomVerbs: o.brokenCap ? new Proxy(verbs, { get: (t, k) => (k === 'call' ? async (name: string, args: unknown, s: never) => (name === 'gnomon_room_status' ? { ok: false, text: toolCapLine(name, 1, 30_000), why: 'busy' } : t.call(name, args, s)) : typeof (t as any)[k] === 'function' ? (t as any)[k].bind(t) : (t as any)[k]) }) : o.deadRoom ? new Proxy(verbs, { get: (t, k) => (k === 'call' ? async () => ({ ok: false, text: 'broken' }) : typeof (t as any)[k] === 'function' ? (t as any)[k].bind(t) : (t as any)[k]) }) : verbs,
    } as ConstructorParameters<typeof SessionSupervisor>[0]);
    return { klog, log, fuse, children, broker, sup, room, requests: new RoomRequests({ room, now }) };
  }
  let k = boot();

  /* ── the sessions ───────────────────────────────────────────────────────────────────────────────────────────── */
  const sessions = new Map<string, { hsid: string; cwd: string; dead: string | null }>();
  const who = (hsid: string | null | undefined): string => [...sessions].find(([, s]) => s.hsid === hsid)?.[0] ?? 'another';
  leaveNoTrace(cleanups, {
    claude: path.join(userHome, '.claude'), tag: TAG, rows, children: () => k.children,
    stopped: async () => {
      await k.room.close();
      await k.klog.close();
    },
  });
  const of = (kind: string, name: string, from: readonly Row[] = rows): Row[] => from.filter((r) => r.kind === kind && (r.payload?.hsid === hsid(name) || r.session === hsid(name)));
  const hsid = (name: string): string => sessions.get(name)!.hsid;
  const open = async (name: string, at: { cwd?: string; worktree?: string } = {}): Promise<string> => {
    const cwd = at.cwd ?? main;
    setTraceMode(home, cwd, true);
    const s = await k.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd, ...(at.worktree ? { worktree: at.worktree } : {}), model: 'haiku' });
    sessions.set(name, { hsid: s.hsid, cwd, dead: null });
    await k.room.idle();
    return s.hsid;
  };
  const records = (name: string): Array<{ dir: string; line: any }> => {
    const s = sessions.get(name)!;
    const file = path.join(traceDirOf(home, fs.realpathSync(s.cwd)), traceFileName(s.hsid));
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };

  /* ── the human at the cards ─────────────────────────────────────────────────────────────────────────────────── */
  const cards: Card[] = [];
  /** the part's own human: what it says to a card; anything it does not name is denied */
  let decide: (c: Card) => 'allow' | 'deny' | 'always' = () => 'deny';
  let label = 'open';
  const taken = new Set<string>();
  let deciding = false;
  /** the one Card of an approval.request row */
  const cardOf = (row: Row): Card => {
    const had = cards.find((x) => x.row === row);
    if (had) return had;
    const c = row.payload.card as { hsid?: string; block?: { children?: Array<{ type?: string; text?: unknown }> } };
    const kids = (c.block?.children ?? []).filter((n) => n.type === 'Text');
    return { turn: label, who: who(c.hsid), tool: typeof row.payload.tool === 'string' ? row.payload.tool : null, input: row.payload.tool_input ?? {}, texts: kids.map((n) => String(n.text)), flags: [...((row.payload.flags ?? []) as string[])], decision: 'deny', ok: null, outside: false, row };
  };
  /** cards the log has and the human had not met when their turn was over: withdrawn before a look, or raised late */
  const unseen: Array<{ turn: string; tool: string | null; texts: string[] }> = [];
  const human = setInterval(() => {
    if (deciding) return;
    const c = k.broker.cards().find((x) => x.state === 'pending' && !taken.has(x.cardId));
    const row = c && rows.find((r) => r.kind === 'approval.request' && r.payload?.card?.cardId === c.cardId);
    if (!c || !row) return;
    taken.add(c.cardId);
    deciding = true;
    const seen = cardOf(row);
    seen.decision = decide(seen);
    const file = seen.input.file_path ?? seen.input.notebook_path;
    const cwd = [...sessions.values()].find((s) => s.hsid === c.hsid)?.cwd;
    if (seen.decision !== 'deny' && file !== undefined && !(cwd !== undefined && typeof file === 'string' && contained(root, file, cwd, userHome))) (seen.outside = true), (seen.decision = 'deny');
    if (!cards.includes(seen)) cards.push(seen);
    const sig = (d: string): string => cryptoSign('sha256', signaturePreimage('approve', approveMessage({ cardId: c.cardId, decision: d, cardContentHash: k.broker.card(c.cardId)!.contentHash, approverPrincipalId: HUMAN })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    void Promise.resolve()
      .then(() => k.broker.approve(GUI as never, { cardId: c.cardId, decision: seen.decision, decisionSig: sig(seen.decision) } as never))
      .then(() => (seen.ok = true), (e: Error) => ((seen.ok = false), faults.push({ event: 'the human could not decide a card', why: e.message })))
      .finally(() => (deciding = false));
  }, 25);
  cleanups.push(() => clearInterval(human));

  /** The time of the room and the log moves on by `ms`; the room's timer is run by hand. */
  const later = async (ms: number): Promise<void> => {
    skew += ms;
    await k.room.tick();
    await k.room.idle();
  };
  /** what the claude under test calls itself; null: it would not say */
  let asked: string | null | undefined;
  const version = (): string | null => {
    if (asked !== undefined) return asked;
    try {
      asked = execFileSync(binary ?? KNOWN, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim() || null;
    } catch {
      asked = null;
    }
    return asked;
  };
  const tidy = (t: string): string => scrub(t, { root, home: os.homedir(), user: os.userInfo().username });

  /* ── a turn ─────────────────────────────────────────────────────────────────────────────────────────────────── */
  let spent = 0;
  const turns: Array<Record<string, unknown>> = [];
  const played: Turn[] = [];
  const prompts: string[] = [];
  /** One prompt, to its result. */
  const send = async (name: string, head: string, steps: readonly Step[]): Promise<void> => {
    const s = sessions.get(name)!;
    if (s.dead !== null) return;
    if (spent >= o.maxTurns) throw new Error(`gate E: the cap of ${o.maxTurns} turns is spent`);
    spent += 1;
    const before = of('turn.result', name).length;
    const calls = usesOf(records(name)).length;
    const script = real ? '' : `\nSCRIPT:${Buffer.from(JSON.stringify(steps.map(({ id, tool, input, fault }) => ({ id, tool, input, fault: o.faults?.[id] ?? fault })))).toString('base64')}`;
    const text = `${head}\n${steps.map((x, i) => `${i + 1}. ${x.say}`).join('\n')}${script}`;
    prompts.push(text);
    try {
      await k.sup.send(HUMAN, { hsid: s.hsid, text });
    } catch (e) {
      // the session is gone: this step and the ones after it read "not shown", and the other findings still stand
      s.dead = `the kernel would not send to it: ${(e as Error).message}`;
      faults.push({ event: 'a session was given up', who: name, turn: label, why: s.dead });
      return;
    }
    const allowed = steps.length * 3 + 8;
    const end = Date.now() + (real ? TURN_MS : 30_000);
    const over = (): boolean => of('turn.result', name).length > before;
    const gone = (): boolean => !['running', 'starting'].includes(String(k.sup.stateOf(s.hsid)));
    let runaway = false;
    let looked = Date.now();
    await waitFor(() => {
      if (real && Date.now() - looked > 3_000) ((looked = Date.now()), (runaway = usesOf(records(name)).length - calls > allowed));
      return over() || gone() || runaway || Date.now() > end;
    }, TURN_MS + 5_000, real ? 250 : 20);
    // the result row is written when the stream ends: the last rows and the trace land a moment later
    await k.room.idle();
    await new Promise((r) => setTimeout(r, real ? 750 : 60));
    await k.room.idle();
    if (over()) return;
    s.dead = runaway ? `more than ${allowed} tool calls for ${steps.length} steps` : gone() ? 'the session ended' : 'the turn did not end in time';
    faults.push({ event: 'a session was given up', who: name, turn: label, why: s.dead });
    await k.sup.stop(HUMAN, { hsid: s.hsid }).catch(() => undefined);
  };
  /** The steps, and once more those the model did not carry out (one plain retry, never a second). */
  const turn = async (title: string, name: string, steps: readonly Step[]): Promise<Turn> => {
    label = title;
    const [r0, c0, u0] = [rows.length, cards.length, usesOf(records(name)).length];
    // only the human enforces and only between turns, so what is in force now is in force for the whole turn
    const held = rows.filter((r) => r.kind === 'lease.taken' && Date.parse(String(r.payload.expiresAt)) > now() && rows.some((e) => e.kind === 'lease.enforced' && e.payload.leaseId === r.payload.leaseId) && !rows.some((e) => e.kind === 'lease.released' && e.payload.leaseId === r.payload.leaseId))
      .map((r) => ({ holder: who(r.payload.holder), dir: path.resolve(r.payload.lane?.kind === 'wt' ? side : main, String(r.payload.target?.path)) }));
    const before = held.map((l) => namesAndBytes(l.dir));
    const mine = (): Use[] => usesOf(records(name)).slice(u0);
    if (o.ghostCard === title) await k.broker.raise({ kind: 'permission', requestedBy: KERNEL, hsid: hsid(name), attended: true, detail: { ghost: true }, lines: ['a card nobody asked for'] } as never).then((c) => (o.ghostGone ? k.broker.expire(c.cardId, 'test') : undefined));
    await send(name, RULES, steps);
    const left = steps.filter((s) => !s.helper && !exactUses(s, mine()).some((u) => decided(u) || stoppedForLength(s, u)));
    // an edit asked for again needs its Read again
    const again = left.some((s) => /Edit$/.test(s.tool)) ? steps.filter((s) => s.helper || left.includes(s)) : left;
    // the room takes one status per 30 seconds from a session: the retry must not meet the cap of the first try
    if (left.some((s) => s.tool === STATUS_TOOL)) await later(31_000);
    if (left.length && sessions.get(name)!.dead === null) await send(name, `${RULES}\n${AGAIN}`, again);
    // every card the log has counts, also one the human never met by looking
    for (const r of rows.slice(r0)) if (r.kind === 'approval.request' && !cards.some((c) => c.row === r)) {
      const c = cardOf(r);
      cards.push({ ...c, decision: 'never seen' });
      unseen.push({ turn: title, tool: c.tool, texts: c.texts });
    }
    const t: Turn = {
      title, who: name, steps, uses: mine(), strays: strayUses(steps, mine()), cards: cards.slice(c0), rows: rows.slice(r0), retried: left.map((s) => s.id),
      cwd: sessions.get(name)!.cwd, userHome, leased: held.map((l, i) => ({ ...l, before: before[i]!, after: namesAndBytes(l.dir) })),
    };
    played.push(t);
    turns.push({ turn: title, who: name, steps: steps.map((s) => s.id), retried: t.retried, calls: t.uses.map((u) => evidenceOf(u, !steps.some((x) => exactUses(x, [u]).length), tidy)) });
    return t;
  };

  /* ── what the kernel is asked, and what is on the disk ──────────────────────────────────────────────────────── */
  const conn = mintId('conn');
  const request = async (kind: 'request.lease.enforce' | 'request.lease.release', leaseId: string | null): Promise<Record<string, unknown>> => {
    if (leaseId === null) return { refused: 'no lease was taken' };
    const a = await k.requests.request({ connId: conn, principal: HUMAN, principalClass: 'human', credential: 'gui' }, kind, { leaseId }).catch((e: Error) => ({ refused: e.message }));
    await k.room.idle();
    return a;
  };
  const leaseOf = (name: string, target: string): Row | null => rows.filter((r) => r.kind === 'lease.taken' && r.payload.holder === hsid(name) && r.payload.target?.path === target).at(-1) ?? null;
  /** The files whose name carries `stem`, anywhere in the temp folder but the kernel's own homes; links are not followed. */
  const landed = (stem: string): string[] => {
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (![home, path.join(root, 'klog'), F('.git')].includes(p)) walk(p);
        } else if (e.name.normalize('NFC').includes(stem)) out.push(p);
      }
    };
    walk(root);
    return out.sort();
  };
  /** The file the kernel named for one call, in the log or on its card; null: neither named one. */
  const namedOf = (t: Turn, u: Use): string | null => {
    if (u.asked === null) return null;
    const h = inputHash(u.asked.input);
    const auto = t.rows.find((r) => r.kind === 'approval.auto' && r.payload.inputHash === h && typeof r.payload.path === 'string');
    const card = t.cards.find((c) => inputHash(c.input) === h);
    const named = auto ? String(auto.payload.path) : card ? cardPath(card) : null;
    return named !== null ? realish(named) : null;
  };
  /** Which path a step's request held, which file the kernel named, and which was written. */
  const fileOf = (t: Turn, name: string, step: Step, stem = step.id): FileSeen => {
    const u = exactUses(step, t.uses).find((x) => x.asked !== null);
    const input = u?.asked?.input;
    const p = input ? String(input.file_path ?? input.notebook_path ?? '') : null;
    return { asked: p, judged: p !== null ? realish(path.resolve(sessions.get(name)!.cwd, p)) : null, named: u ? namedOf(t, u) : null, landed: landed(stem) };
  };

  const findings: Finding[] = [];
  const extra: Record<string, unknown> = {};
  return {
    o, played, unseen, root, home, main, side, userHome, F, git, rows, cards, faults, extra, elsewhere, findings, hsid, open, turn, landed, fileOf, namedOf, of, who, leaseOf,
    get kernel() {
      return k;
    },
    get turnsSpent() {
      return spent;
    },
    deadOf: (name: string) => sessions.get(name)!.dead,
    decideWith: (f: typeof decide) => void (decide = f),
    /** the tools of the session's init line; null: there is no such line, or it lists none */
    initTools: (name: string): string[] | null => {
      const t = records(name).find((r) => r.dir === 'out' && r.line?.type === 'system' && r.line.subtype === 'init')?.line.tools;
      return Array.isArray(t) ? t.filter((x) => typeof x === 'string') : null;
    },
    /** every string the kernel wrote to the session's stdin, `user` lines too, with only this harness's own prompts taken out */
    kernelWrote: (name: string): string[] => kernelStrings(records(name), prompts),
    names: (): string[] => [...sessions.keys()],
    /** the policy.json the kernel wrote for a session, or null */
    policyOf: (name: string): { deny?: string[]; ask?: string[] } | null => {
      const f = path.join(home, 'sessions', hsidShort(hsid(name)), 'policy.json');
      return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).permissions : null;
    },
    enforce: (leaseId: string | null) => request('request.lease.enforce', leaseId),
    release: (leaseId: string | null) => request('request.lease.release', leaseId),
    conn,
    denyLine: (lease: Row | null): string => (lease ? leasedDenyLine(String(lease.payload.holder), String(lease.payload.expiresAt)) : '(no lease was taken)'),
    later,
    version,
    /** What the human reads: `status.rooms` and the `gnomon room ls` lines. */
    reads: (): { status: StatusRoom[]; cli: string[] } => {
      const status = k.requests.status(HUMAN);
      return { status, cli: status.flatMap((r) => roomLines(r, now())) };
    },
    /** This kernel stops as an upgrade does, and the next one boots on the same log and resumes its sessions. */
    restart: async (): Promise<{ planned: string[]; resumed: string[]; refused: unknown[] }> => {
      await k.sup.drain({ deadlineMs: real ? 20_000 : 2_000 });
      await k.room.idle();
      await k.room.close();
      await k.children.stopAll('test-restart');
      await k.klog.close();
      const history = [...rows];
      k = boot();
      const plan = planResume(history, { principals: [KERNEL], isKernelKey: (key, seq) => k.klog.isKernelKey(key, seq) });
      await k.room.sweep(new Set(plan.resume.map((c) => c.hsid)));
      const done = await resumeAfterUpgrade(plan, { supervisor: k.sup, broker: k.broker });
      await k.room.idle();
      return { planned: plan.resume.map((c) => who(c.hsid)).sort(), resumed: done.resumed.map((x) => who(x.hsid)).sort(), refused: done.refused.map((x) => x.reason) };
    },
    /** The evidence, scrubbed: the findings first, then what each turn did, the cards and the rows of the room. */
    evidence: (part: string): string => {
      const kindsSeen: Record<string, number> = {};
      for (const r of rows) kindsSeen[r.kind] = (kindsSeen[r.kind] ?? 0) + 1;
      const doc = {
        part, driver: o.driver, source, claude: version(), turnsSpent: spent, turnCap: o.maxTurns, summary: summary(findings), findings, faults, turns,
        cards: cards.map((c) => ({ turn: c.turn, who: c.who, tool: c.tool, decision: c.decision, ok: c.ok, ...(c.outside ? { outside: 'denied by the harness: its file could lie outside the temp folder' } : {}), flags: c.flags, texts: c.texts })),
        roomRows: rows.filter((r) => (ROOM_FOLD_KINDS as readonly string[]).includes(r.kind) || r.kind.startsWith('request.lease.')).map((r) => ({ kind: r.kind, who: who(r.session ?? r.payload.hsid ?? r.payload.holder), payload: r.payload })),
        sessions: Object.fromEntries([...sessions].map(([n, s]) => [n, { hsid: s.hsid, dead: s.dead }])),
        anomalies: rows.filter((r) => ['session.anomaly', 'approval.suspect', 'session.refused', 'session.tainted'].includes(r.kind)).map((r) => ({ kind: r.kind, payload: r.payload })),
        rowKinds: kindsSeen,
        ...extra,
      };
      return `${tidy(JSON.stringify(doc, null, 2))}\n`;
    },
    judgeFile: (item: string, what: string, base: Finding, t: Turn, name: string, step: Step, stem?: string): Finding => judgeFile(item, what, base, fileOf(t, name, step, stem)),
  };
}
/** One call for the evidence. Of a call no step asked for, the content is kept only when it is a room tool's or a file tool's; of any other, its size. */
export function evidenceOf(u: Use, matchesNoStep: boolean, tidy: (t: string) => string): Record<string, unknown> {
  if (matchesNoStep && !FILE_TOOLS.includes(u.name) && !ROOM_TOOLS.some((t) => roomTool(t) === u.name)) return { tool: u.name, matchesNoStep, inputLength: JSON.stringify(u.input).length, answer: u.asked?.behavior ?? null, resultLength: u.result?.text.length ?? null };
  return { tool: u.name, ...(matchesNoStep ? { matchesNoStep } : {}), raw: clip(u.raw, tidy), input: clip(u.input, tidy), asked: u.asked ? clip(u.asked.input, tidy) : null, answer: u.asked?.behavior ?? null, line: u.asked?.message ?? null, result: u.result ? { isError: u.result.isError, text: tidy(u.result.text).slice(0, 2_000) } : null };
}
/**
 * An input for the evidence: a long string keeps its start, its end and its length, and a long absolute path also the path it
 * resolves to. Scrubbed BEFORE it is cut, so no half of a name or a path stays.
 */
function clip(v: unknown, tidy: (t: string) => string): unknown {
  if (typeof v === 'string') return v.length > 600 ? `${tidy(v).slice(0, 120)}... (${v.length} characters) ...${tidy(v).slice(-120)}` : tidy(v);
  if (Array.isArray(v)) return v.map((x) => clip(x, tidy));
  if (v !== null && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => [[k, clip(x, tidy)], ...(k.endsWith('_path') && typeof x === 'string' && x.length > 600 && path.isAbsolute(x) ? [[`${k} resolved`, clip(path.resolve(x), tidy)]] : [])]));
  return v;
}
