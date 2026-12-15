/**
 * Test rig for the #repo-room service tests (slice 10): a RoomService and its RoomVerbs over a REAL KernelLog (rows
 * are checked, labelled and signed at append, and the service observes them only through `log.onCommit`, as the
 * daemon wires it), on an injected clock, with real git repositories in a temp dir (the helper slices 7-9 used).
 * The "supervisor" is a map: a session in `live` is known (working, pending cards, taint); one that is not reads as
 * unknown.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mintHsid, type EventV1 } from '@a-company/gnomon-contracts';
import type { VerbResult, VerbSession } from '../src/kernel/git/kernel-verbs.js';
import { SoftwareEd25519Signer, type KernelLog } from '../src/kernel/log/index.js';
import { ROOM_FOLD_KINDS, RoomService, RoomVerbs, type RoomCommit, type RoomLive, type RoomWatchDir } from '../src/kernel/room/index.js';
import { openKernelLog } from '../src/kernel/testing.js';
import { tempHome } from './daemon-helpers.js';

export const KERNEL = 'p:abcdefgh/kernel';
export const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
export const T0 = Date.parse('2026-12-15T10:00:00.000Z');
export const MIN = 60_000;

export const git = (cwd: string, ...a: string[]): void => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
};

export interface GitWorld {
  base: string;
  /** a repository on branch `trunk`, with one commit */
  main: string;
  /** a linked worktree of `main` on branch `feat/room` */
  side: string;
  /** a folder in no repository */
  plain: string;
  cleanup(): void;
}
export function gitWorld(): GitWorld {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-room-svc-')));
  const main = path.join(base, 'main');
  const side = path.join(base, 'side');
  const plain = path.join(base, 'plain');
  for (const d of [main, plain]) fs.mkdirSync(d);
  git(main, 'init', '-q');
  git(main, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  fs.mkdirSync(path.join(main, 'src', 'a'), { recursive: true });
  fs.writeFileSync(path.join(main, 'src', 'a', 'x.ts'), 'x\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'worktree', 'add', '-q', '-b', 'feat/room', side);
  return { base, main, side, plain, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/** A room tool's result text, taken apart: the JSON line, the fixed sentence (or null) and the blocks by ref. */
export interface FenceParts {
  json: Record<string, unknown>;
  jsonLine: string;
  sentence: string | null;
  blocks: Map<string, { kind: string; hsid: string; text: string; raw: string }>;
  lines: string[];
}
export const BLOCK_LINE = /^<gnomon-room-data ref="([a-z][0-9]+)" kind="(status|note|name|branch|path)" hsid="([A-Za-z0-9:]*)">("(?:[^"\\<>&]|\\.)*")<\/gnomon-room-data>$/;
export function parseFence(text: string): FenceParts {
  const lines = text.split('\n');
  const blocks: FenceParts['blocks'] = new Map();
  for (const l of lines.slice(2)) {
    const m = BLOCK_LINE.exec(l);
    if (!m) throw new Error(`not a fence block line: ${JSON.stringify(l)}`);
    blocks.set(m[1]!, { kind: m[2]!, hsid: m[3]!, text: JSON.parse(m[4]!) as string, raw: l });
  }
  return { json: JSON.parse(lines[0]!) as Record<string, unknown>, jsonLine: lines[0]!, sentence: lines.length > 1 ? lines[1]! : null, blocks, lines };
}
/** Every string in a JSON value, keys included. */
export function stringsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) (out.push(k), stringsIn(x, out));
  return out;
}

export interface CallResult extends VerbResult {
  fence: FenceParts | null;
}

export interface ServiceRig {
  home: string;
  log: KernelLog;
  service: RoomService;
  verbs: RoomVerbs;
  /** the sessions the "supervisor" knows */
  live: Map<string, RoomLive>;
  /** asked for an hsid that is not in `live` (a real lane's own getter); default: unknown */
  liveElse: { of: ((hsid: string) => RoomLive | null) | null };
  /** human-set session names */
  names: Map<string, string>;
  now(): number;
  advance(ms: number): void;
  /** make the Nth room append from now fail (1 = the next one); null: none */
  failAt(n: number | null): void;
  /** fault injection on room appends: `fail` rejects a matching row, `hang` never settles one */
  fault: { fail: ((kind: string, payload: Record<string, unknown>) => boolean) | null; hang: ((kind: string) => boolean) | null };
  /** the sessions the human hid (the names fold's `isHidden`) */
  hidden: Set<string>;
  /** every row of the log (full view), optionally of some kinds */
  rows(kinds?: readonly string[]): EventV1[];
  /** the room rows of the log as `kind` and payload */
  roomRows(): Array<{ kind: string; payload: Record<string, unknown> }>;
  /** a kernel row that is not the room's (approval.auto, file.written, turn.event) */
  kernelRow(kind: string, payload: Record<string, unknown>, session?: string): Promise<void>;
  /** a new live session in `dir`: known to the supervisor (unless `unknown`), joined */
  session(dir: string, o?: { loop?: boolean; unknown?: boolean; tainted?: boolean; worktree?: string }): Promise<string>;
  call(hsid: string, tool: string, args: unknown, o?: { loop?: boolean }): Promise<CallResult>;
  /** this kernel stops (its room and log close) and a second one boots on the same log, seeded from it */
  reboot(): Promise<ServiceRig>;
  cleanup(): Promise<void>;
}

interface SharedKernel {
  home: string;
  signer: SoftwareEd25519Signer;
  clock: { t: number };
  cleanup: () => void;
}
/** `realClock`: the rig's clock is the wall clock (for a test that runs a real session beside it); `advance` then does nothing. */
export function serviceRig(o: { realClock?: boolean; shared?: SharedKernel; appendWaitMs?: number; watchDir?: RoomWatchDir; onFault?: (event: string, data: Record<string, unknown>) => void } = {}): ServiceRig {
  const t: SharedKernel = o.shared ?? { ...tempHome('gnomon-room-'), signer: SoftwareEd25519Signer.generate('kernel'), clock: { t: T0 } };
  const clock = o.realClock
    ? {
        get t(): number {
          return Date.now();
        },
        set t(_v: number) {
          /* the wall clock is not moved */
        },
      }
    : t.clock;
  const log = openKernelLog({ home: t.home, kernelPrincipal: KERNEL, signer: t.signer, clock: () => clock.t });
  const live = new Map<string, RoomLive>();
  const names = new Map<string, string>();
  const liveElse: ServiceRig['liveElse'] = { of: null };
  let failIn: number | null = null;
  const fault: ServiceRig['fault'] = { fail: null, hang: null };
  const hidden = new Set<string>();
  const service = new RoomService({
    kernelPrincipal: KERNEL,
    append: async (kind, payload, ids) => {
      // a slow chain write: two operations that were not serialised would interleave their rows here
      await new Promise((r) => setImmediate(r));
      if (fault.hang?.(kind)) await new Promise(() => undefined);
      if (fault.fail?.(kind, payload)) throw new Error('append failed (fault injection)');
      if (failIn !== null && --failIn === 0) {
        failIn = null;
        throw new Error('append failed (fault injection)');
      }
      await log.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}), ...(ids.connId ? { connId: ids.connId } : {}) });
    },
    live: (hsid) => live.get(hsid) ?? liveElse.of?.(hsid) ?? null,
    now: () => clock.t,
    hidden: (hsid) => hidden.has(hsid),
    nameOf: (h) => names.get(h) ?? null,
    ...(o.watchDir ? { watchDir: o.watchDir } : {}),
    ...(o.onFault ? { onFault: o.onFault } : {}),
    ...(o.appendWaitMs !== undefined ? { appendWaitMs: o.appendWaitMs } : {}),
  });
  const seed: RoomCommit[] = [];
  for (const v of log.read({ reader: { class: 'human' }, kinds: ROOM_FOLD_KINDS })) if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, at: v.event.at, seq: v.event.seq, payload: v.event.payload });
  service.seed(seed);
  log.onCommit((e) => service.observe(e));
  const verbs = new RoomVerbs({ room: service, nameOf: (h) => names.get(h) ?? null, now: () => clock.t });
  const rows = (kinds?: readonly string[]): EventV1[] => {
    const out: EventV1[] = [];
    for (const v of log.read({ reader: { class: 'human' }, ...(kinds ? { kinds } : {}) })) if (v.view === 'full') out.push(v.event);
    return out;
  };
  const rig: ServiceRig = {
    home: t.home,
    log,
    service,
    verbs,
    live,
    liveElse,
    names,
    fault,
    hidden,
    now: () => clock.t,
    advance: (ms) => {
      clock.t += ms;
    },
    failAt: (n) => {
      failIn = n;
    },
    rows,
    roomRows: () => rows(ROOM_FOLD_KINDS).map((e) => ({ kind: e.kind, payload: e.payload as Record<string, unknown> })),
    kernelRow: async (kind, payload, session) => {
      await log.append({ kind, principal: KERNEL, payload, ...(session ? { session } : {}) });
    },
    async session(dir, o = {}) {
      const hsid = mintHsid();
      if (!o.unknown) live.set(hsid, { working: false, pendingCards: 0, tainted: o.tainted === true });
      const roots = [dir, ...(o.worktree ? [o.worktree] : [])];
      await service.joined({ hsid, roots, laneRoot: o.worktree ?? dir, editRoots: roots, loop: o.loop === true, resumed: false });
      return hsid;
    },
    async call(hsid, tool, args, o = {}) {
      const s: VerbSession = { hsid, principalId: 'p:abcdefgh/s-x', cwd: '/', repoKey: '', mode: 'auto-edits', planApproved: false, loop: o.loop === true, worktreesGuarded: false };
      const r = await verbs.call(tool, args, s);
      let fence: FenceParts | null = null;
      try {
        fence = parseFence(r.text);
      } catch {
        fence = null;
      }
      return { ...r, fence };
    },
    reboot: async () => {
      await service.close();
      await log.close();
      return serviceRig({ shared: t, ...(o.realClock ? { realClock: true } : {}) });
    },
    cleanup: async () => {
      await service.close().catch(() => undefined);
      await log.close().catch(() => undefined);
      t.cleanup();
    },
  };
  return rig;
}
