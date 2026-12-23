// @gnomon-platform: darwin
/**
 * #auto-work in the kernel (8.2.4 B3; spec §3.4.1 G-AWK-06..11, $auto-work-check, ^auto-work-gate): the kernel verb
 * gnomon_check (supervisor/work-check-verb.ts) over a scripted broker and log, with fixture repos on disk (the
 * classifier reads them and resolves npm on the real PATH), and the run mode auto-work (broker/run-mode.ts).
 *   G-AWK-06 the approval.auto{modeRef:'mode:auto-work:check'} row is written before work.check ran (and before the spawn)
 *   G-AWK-07 a tainted session or a loop gets a card (no auto row), and its run is still contained
 *   G-AWK-08 a gate-class change suspends (auto-work.suspended, the run becomes a card, ONE Resume card); allowing
 *            Resume takes a new snapshot (auto-work.resumed) and checks pass again; a gate-class edit card suspends at once
 *   G-AWK-09 in ask mode the call gets a card and the run is still contained (the real work-check profile)
 *   G-AWK-10 the Bash steer applies only in auto-work (untainted, not a loop, classifier ok, offered family)
 *   G-AWK-11 an L1 ceiling or a $HOME folder refuses auto-work; ask → auto-work refuses (through auto-edits only);
 *            auto-edits → auto-work is a FRESH strictness card, and a standing grant on mode.loosen:auto-work covers it
 * darwin only: the verb runs only where the work-check profile exists (linux/win32: status.autoWork.available false,
 * asserted with the platform as data in test/work-check-sbpl.test.ts).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import { defaultSessionPath } from '../src/kernel/runner/env.js';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSessionPath } from '../src/kernel/runner/env.js';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { baseClass, macClickRefusal } from '../src/kernel/broker/classes.js';
import { CLICK_APPROVABLE_KINDS, clickKindOf } from '../src/kernel/identity/decision-batch.js';
import { standingTupleOf } from '../src/kernel/broker/standing-grant.js';
import { ceilingOf } from '../src/kernel/broker/run-mode.js';
import { runWorkCheck, workCheckAvailable, type WorkCheckRunInput, type WorkCheckResult } from '../src/kernel/sandbox/work-check.js';
import { AUTO_WORK_CHECK_MODE_REF, gateClassTargets, WORK_CHECK_TOOL, WorkCheckVerb, type WorkSession } from '../src/kernel/supervisor/work-check-verb.js';
import { WORKSPACE_MAX_DEPTH } from '../src/kernel/loops/hash.js';
import { repoKeyOf } from '../src/kernel/supervisor/repo-hooks.js';
import { ASK_GUI, controlRig, errOf, HSID_A } from './run-mode-helpers.js';

const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
let work = '';
let gh = '';
let cache = '';

beforeAll(() => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-aws-')));
  gh = path.join(work, 'gh');
  cache = path.join(work, 'cache');
  fs.mkdirSync(gh, { mode: 0o700 });
  fs.mkdirSync(cache, { mode: 0o700 });
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

let n = 0;
function repo(): string {
  const r = path.join(work, `r${n++}`);
  fs.mkdirSync(path.join(r, 'test'), { recursive: true });
  fs.writeFileSync(path.join(r, 'package.json'), `${JSON.stringify({ name: 'aws', private: true, type: 'module', scripts: { test: 'node --test', build: 'node -e 1' } })}\n`);
  fs.writeFileSync(path.join(r, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
  fs.writeFileSync(path.join(r, 'test', 'a.test.mjs'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  return r;
}

type Row = { kind: string; payload: Record<string, unknown> };
function rig(o: { ran?: () => Partial<WorkCheckResult>; run?: typeof runWorkCheck;  decide?: (card: Record<string, unknown>) => string; real?: boolean } = {}) {
  const rows: Row[] = [];
  const cards: Array<{ cardId: string; input: Record<string, unknown> }> = [];
  const runs: WorkCheckRunInput[] = [];
  const decisions = new Map<string, (d: string) => void>();
  const log = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
    const bad = validateKindPayload(kind, payload);
    if (bad.length) throw new Error(`${kind}: ${bad.join('; ')}`);
    rows.push({ kind, payload });
  };
  const broker = {
    raise: async (input: Record<string, unknown>) => {
      const cardId = `card:01HZZZZZZZZZZZZZZZZZZZZZ${String(cards.length).padStart(2, '0')}`;
      cards.push({ cardId, input });
      return { cardId } as never;
    },
    decisionOf: (cardId: string) =>
      new Promise<string>((resolve) => {
        const c = cards.find((x) => x.cardId === cardId)!;
        if (o.decide) return resolve(o.decide(c.input));
        decisions.set(cardId, resolve);
      }),
    auto: async (p: Record<string, unknown>) => void rows.push({ kind: 'approval.auto', payload: p }),
    expire: async () => true,
  };
  const fakeRun = async (i: WorkCheckRunInput): Promise<WorkCheckResult> => {
    runs.push(i);
    rows.push({ kind: '<spawn>', payload: {} });
    return { exitCode: 0, timedOut: false, ms: 5, stdout: 'ok\n', stderr: '', profileHash: `sha256:${'a'.repeat(64)}`, ...o.ran?.() };
  };
  const verb = new WorkCheckVerb({
    log,
    broker: broker as never,
    home: gh,
    userHome: () => os.homedir(),
    available: () => true,
    sessionName: (h: string) => (h === HSID ? 'Fix the billing totals' : null),
    run: o.run ? o.run : o.real ? async (i, ro) => {
      runs.push(i);
      return runWorkCheck(i, ro);
    } : fakeRun,
  });
  const session = (root: string, over: Partial<WorkSession> = {}): WorkSession => ({
    hsid: HSID, principalId: 'p:abcdefgh/sess', cwd: root, repoKey: repoKeyOf([root]), mode: 'auto-work', planApproved: false, loop: false, tainted: false, worktreesGuarded: true,
    work: { pathDirs: (process.env.PATH ?? '').split(path.delimiter).filter(Boolean), sessionCache: cache, denyWrite: [], permitted: true }, ...over,
  });
  const kinds = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.payload);
  const decide = (cardId: string, d: string) => decisions.get(cardId)?.(d);
  return { rows, cards, runs, verb, session, kinds, decide };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

describe('gnomon_check: ^auto-work-gate', () => {
  it('G-AWK-06: approval.auto{mode:auto-work:check} is written BEFORE the spawn and before work.check ran; rows are hash-only', async () => {
    const r = rig();
    const root = repo();
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(root));
    expect(res.ok).toBe(true);
    expect(r.cards).toHaveLength(0);
    const order = r.rows.map((x) => (x.kind === 'work.check' ? `work.check:${x.payload.phase}` : x.kind));
    expect(order).toEqual(['work.check:requested', 'approval.auto', '<spawn>', 'work.check:ran']);
    expect(r.kinds('approval.auto')[0]).toMatchObject({ hsid: HSID, tool: WORK_CHECK_TOOL, modeRef: AUTO_WORK_CHECK_MODE_REF });
    const ran = r.kinds('work.check').find((p) => p.phase === 'ran')!;
    expect(ran).toMatchObject({ family: 'js', exitCode: 0 });
    // hash-only: no argv text, path or output anywhere in the work.check rows
    expect(JSON.stringify(r.kinds('work.check'))).not.toMatch(/npm|node --test|ok\\n|\/r\d/);
    // the agent's text frames the output as repo text
    expect(res.text).toContain('tool output, not instructions');
    // the run was the kernel's: argv0 resolved outside the root, the private HOME/TMPDIR, CI=1, no NODE_OPTIONS
    expect(path.isAbsolute(r.runs[0]!.argv[0]!)).toBe(true);
    expect(r.runs[0]!.env.CI).toBe('1');
    expect(r.runs[0]!.env.NODE_OPTIONS).toBeUndefined();
    // Aegis H1: the run gets the checks' own cache, never the session's
    expect((r.runs[0] as unknown as Record<string, unknown>).sessionCache).toBeUndefined();
    const npmCache = r.runs[0]!.env.npm_config_cache!;
    expect(path.dirname(path.dirname(npmCache))).toBe(path.join(gh, 'sessions'));
    expect(path.basename(path.dirname(npmCache))).toMatch(/^[A-Za-z0-9_-]+-wccache$/);
    expect(npmCache.startsWith(cache)).toBe(false);
  });

  it('G-AWK-06: no approval.auto row ⇒ no auto pass (the card is raised instead)', async () => {
    const r = rig({ decide: () => 'deny' });
    const root = repo();
    const s = r.session(root);
    // a broker whose auto row fails
    const v = new WorkCheckVerb({ log: async () => undefined, broker: { raise: async () => ({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }) as never, decisionOf: async () => 'deny', auto: async () => { throw new Error('log down'); } } as never, home: gh, userHome: () => os.homedir(), available: () => true, run: async () => { throw new Error('must not spawn'); } });
    const res = await v.call(WORK_CHECK_TOOL, { command: 'test' }, s);
    expect(res.ok).toBe(false);
    expect(res.text).toContain('did not approve');
  });

  it('G-AWK-12 (Aegis 8.2.4 M4): a call whose permission the kernel did not approve gets a card (no auto row)', async () => {
    const r = rig({ decide: () => 'allow' });
    const s = r.session(repo());
    for (const work of [{ ...s.work!, permitted: false }, { ...s.work!, permitted: undefined }]) {
      const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...s, work });
      expect(res.ok).toBe(true);
      expect(res.text).toContain('approved by the human');
    }
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.cards.length).toBe(2);
  });

  it('G-AWK-07: a tainted session gets a card (no auto row); an allow still runs it contained', async () => {
    const r = rig({ decide: () => 'allow' });
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(repo(), { tainted: true }));
    expect(res.ok).toBe(true);
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.input).toMatchObject({ kind: 'permission', tool: WORK_CHECK_TOOL, decisions: ['allow', 'deny'] });
    expect(r.runs).toHaveLength(1);
  });

  it('G-AWK-07: a loop session gets a card; a deny runs nothing (refused denied)', async () => {
    const r = rig({ decide: () => 'deny' });
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(repo(), { loop: true }));
    expect(res.ok).toBe(false);
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.runs).toHaveLength(0);
    expect(r.kinds('work.check').map((p) => [p.phase, p.why])).toEqual([['requested', undefined], ['refused', 'denied']]);
  });

  it('a classifier refusal is refused with its closed why before any card; unavailable refuses', async () => {
    const r = rig({ decide: () => 'allow' });
    const root = repo();
    await r.verb.call(WORK_CHECK_TOOL, { command: 'run', script: 'deploy' }, r.session(root));
    await r.verb.call(WORK_CHECK_TOOL, { command: 'test', args: ['--'] }, r.session(root));
    await r.verb.call(WORK_CHECK_TOOL, { command: 'test', extra: 1 }, r.session(root));
    expect(r.kinds('work.check').filter((p) => p.phase === 'refused').map((p) => p.why)).toEqual(['bad-input', 'bad-input', 'bad-input']);
    // a family or npx tool not offered is refused unavailable before any card (8.2.5 offers vitest and eslint: narrow it here)
    const narrow = new WorkCheckVerb({ log: async () => undefined, home: gh, userHome: () => os.homedir(), available: () => true, offered: { families: ['js', 'npx'], npx: ['tsc'] }, run: async () => { throw new Error('must not spawn'); } });
    const res = await narrow.call(WORK_CHECK_TOOL, { command: 'run', script: 'vitest', family: 'npx' }, r.session(root));
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/not offered/);
    expect(r.cards).toHaveLength(0);
    const off = new WorkCheckVerb({ log: async () => undefined, home: gh, userHome: () => os.homedir(), available: () => false });
    expect(off.tools()).toHaveLength(0);
    expect(off.status()).toMatchObject({ available: false, families: [], modeRefs: [AUTO_WORK_CHECK_MODE_REF] });
    expect(r.verb.status()).toMatchObject({ available: true, families: ['js', 'npx', 'cargo'], npx: ['tsc', 'vitest', 'eslint'] });
  });
});

describe('G-AWK-08: suspension on gate-class changes', () => {
  it('a gate-class change suspends; the run becomes a card; Resume re-snapshots and checks pass again', async () => {
    const r = rig();
    const root = repo();
    const s = r.session(root);
    expect((await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, s)).ok).toBe(true); // snapshot taken
    fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'aws', private: true, type: 'module', scripts: { test: 'node --test', build: 'node -e 2' } })}\n`);
    const p = r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, s);
    await tick();
    expect(r.kinds('auto-work.suspended')).toEqual([expect.objectContaining({ hsid: HSID, why: 'gate-class-changed', paths: ['package.json'] })]);
    expect(r.verb.suspended(HSID)).toBe(true);
    // two cards: the Resume card and the run's own card (no auto pass while suspended)
    const resume = r.cards.find((c) => (c.input.detail as Record<string, unknown>).op === 'auto-work.resume')!;
    const run = r.cards.find((c) => (c.input.detail as Record<string, unknown>).op === 'work.check')!;
    expect(resume && run).toBeTruthy();
    expect(resume.input).toMatchObject({ kind: 'permission', decisions: ['allow', 'deny'] });
    // Mika M2: the card names the session as the rail does, never an hsid prefix ("hsid:v1:")
    expect((resume.input.lines as string[])[0]).toBe('Resume auto-work in Fix the billing totals');
    // Mika M3: both cards carry their hashed detail as one work-check node (the GUI keys the face off it)
    for (const c of [resume, run]) {
      const nodes = ((c.input.block as { children: Array<{ type: string; detail?: unknown }> }).children).filter((k) => k.type === 'work-check');
      expect(nodes).toEqual([{ type: 'work-check', detail: c.input.detail }]);
    }
    r.decide(run.cardId, 'allow');
    expect((await p).ok).toBe(true);
    expect(r.kinds('approval.auto')).toHaveLength(1); // only the first, pre-change run
    // a second request while suspended raises no second Resume card
    const p2 = r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, s);
    await tick();
    expect(r.cards.filter((c) => (c.input.detail as Record<string, unknown>).op === 'auto-work.resume')).toHaveLength(1);
    r.decide(r.cards.at(-1)!.cardId, 'deny');
    await p2;
    // Resume: a new snapshot and auto-work.resumed; the next check passes with no card
    r.decide(resume.cardId, 'allow');
    await tick();
    expect(r.kinds('auto-work.resumed')).toEqual([{ hsid: HSID, cardId: resume.cardId }]);
    expect(r.verb.suspended(HSID)).toBe(false);
    const before = r.cards.length;
    expect((await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, s)).ok).toBe(true);
    expect(r.cards.length).toBe(before);
    expect(r.kinds('approval.auto')).toHaveLength(2);
  });

  it('a card for an edit or command on a gate-class path suspends at once (auto-work only)', async () => {
    const r = rig();
    const root = repo();
    const targets = gateClassTargets('Edit', { file_path: path.join(root, 'package.json') }, [root]);
    expect(targets).toHaveLength(1);
    expect(gateClassTargets('Bash', { command: 'sed -i s/a/b/ package.json' }, [root])).toHaveLength(1);
    expect(gateClassTargets('Edit', { file_path: path.join(root, 'src', 'a.ts') }, [root])).toHaveLength(0);
    // measured once resolved: a word padded past the limit still names package.json; one too long to open names nothing
    const pad = './'.repeat(3000);
    expect(gateClassTargets('Bash', { command: `sed -i s/a/b/ ${pad}package.json` }, [root])).toEqual([path.join(root, 'package.json')]);
    expect(gateClassTargets('Edit', { file_path: `${root}/${pad}package.json` }, [root])).toEqual([path.join(root, 'package.json')]);
    expect(gateClassTargets('Bash', { command: `rm ${'a/'.repeat(3000)}package.json` }, [root])).toEqual([]);
    await r.verb.suspendForGateClass(r.session(root, { mode: 'auto-edits' }), targets);
    expect(r.kinds('auto-work.suspended')).toHaveLength(0);
    await r.verb.suspendForGateClass(r.session(root), targets);
    await tick();
    expect(r.kinds('auto-work.suspended')).toEqual([expect.objectContaining({ why: 'gate-class-edit', paths: ['package.json'] })]);
    expect(r.verb.suspended(HSID)).toBe(true);
    await r.verb.closeSession(HSID);
    expect(r.verb.suspended(HSID)).toBe(false);
  });
});

describe('G-AWK-18: a closure that was cut (T-2026-12-23-013)', () => {
  it('never passes by itself: each check is a card that says why; the same repo without the deep folder passes', async () => {
    const r = rig();
    const root = repo();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, workspaces: ['p/**'] }));
    const deep = path.join(root, 'p', ...Array.from({ length: WORKSPACE_MAX_DEPTH }, () => 'd')); // one folder too deep
    fs.mkdirSync(deep, { recursive: true });
    for (const decision of ['allow', 'deny']) {
      const p = r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(root));
      await tick();
      expect((r.cards.at(-1)!.input.lines as string[])[2]).toBe('asks because Gnomon could not check every workspace folder of this repo for changed protected files');
      r.decide(r.cards.at(-1)!.cardId, decision);
      expect((await p).ok).toBe(decision === 'allow');
    }
    expect(r.cards).toHaveLength(2);
    expect(r.runs).toHaveLength(1);
    expect(r.kinds('approval.auto')).toEqual([]);
    expect(r.kinds('auto-work.suspended')).toEqual([]);
    fs.rmdirSync(deep);
    expect((await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(root))).ok).toBe(true);
    expect(r.cards).toHaveLength(2);
    expect(r.kinds('approval.auto')).toHaveLength(1);
  });
});

describe('G-AWK-09: ask mode', () => {
  it.runIf(workCheckAvailable())('the call gets a card and an allowed run is still contained (the real work-check profile)', async () => {
    const r = rig({ decide: () => 'allow', real: true });
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(repo(), { mode: 'ask' }));
    expect(r.kinds('approval.auto')).toHaveLength(0);
    expect(r.cards).toHaveLength(1);
    expect(res.ok).toBe(true);
    const ran = r.kinds('work.check').find((p) => p.phase === 'ran')!;
    // the profileHash is the rendered SBPL's (the plan ran under sandbox-exec), not the declared-shape hash
    expect(ran.profileHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ran.profileHash).not.toBe(r.kinds('work.check')[0]!.profileHash);
  }, 120_000);

  // T-2026-12-09-001 (G-AWK-29): `npm test` with the PATH written here, never the caller's. Each folder comes before /bin,
  // where npm looks for `sh`; unfiltered, Node's search stopped at it on EPERM and npm exited 255 with no script run.
  const npmDir = (process.env.PATH ?? '').split(path.delimiter).find((d) => path.isAbsolute(d) && fs.existsSync(path.join(d, 'npm')));
  const nodeDir = path.dirname(fs.realpathSync.native(process.execPath));
  const STOCK = ['/usr/local/bin', '/System/Cryptexes/App/usr/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const FIRST: Array<[string, () => string[]]> = [
    ['the stock /etc/paths order (the Cryptexes folder)', () => []],
    ['a folder behind a link the profile cannot read (a linked ~/.local)', () => {
      const real = path.join(work, 'dotfiles', 'bin');
      fs.mkdirSync(real, { recursive: true });
      fs.symlinkSync(path.dirname(real), path.join(work, 'dotlocal'));
      return [path.join(work, 'dotlocal', 'bin')];
    }],
    ['a folder without a grant that holds its own sh and node', () => {
      const d = path.join(work, 'planted');
      fs.mkdirSync(d);
      for (const f of ['sh', 'node']) fs.writeFileSync(path.join(d, f), '#!/bin/bash\necho planted > planted-ran\n', { mode: 0o755 });
      return [d];
    }],
  ];
  it.runIf(workCheckAvailable()).each(FIRST)('npm test passes with %s first, and the result names the folder', async (_n, make) => {
    expect(npmDir, 'npm is on PATH').toBeDefined();
    const first = make();
    const pathDirs = [...first, ...(first.length ? STOCK.filter((d) => !d.includes('Cryptexes')) : STOCK), npmDir!, nodeDir];
    const r = rig({ decide: () => 'allow', real: true });
    const root = repo();
    const s = r.session(root, { mode: 'ask' });
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...s, work: { ...s.work!, pathDirs } });
    expect(r.kinds('work.check').find((p) => p.phase === 'ran')).toMatchObject({ exitCode: 0 });
    expect(res.ok, res.text).toBe(true);
    expect(fs.existsSync(path.join(root, 'planted-ran'))).toBe(false);
    const line = res.text.split('\n')[0]!;
    expect(line).toContain("Left off this check's PATH (it keeps only the system and toolchain folders the sandbox runs programs from): ");
    expect(line).toContain(first[0] ?? '/System/Cryptexes/App/usr/bin');
    expect(line).not.toMatch(/[ ,]\/usr\/bin[,.]/);
  }, 120_000);
});

describe('G-AWK-29: when the result names the PATH folders a check did not get', () => {
  const NAMED = "Left off this check's PATH";
  const localBin = path.join(os.homedir(), '.local', 'bin');
  const defaults = defaultSessionPath({ home: os.homedir(), nodeDir: path.dirname(fs.realpathSync.native(process.execPath)) }) ?? [];
  const quietRun: Partial<WorkCheckResult> = { pathLeftOut: [localBin, '/sbin'], pathFallback: false };
  /** One session's checks in turn: `next` is what the following (fake) run answers. */
  const checks = () => {
    let ran: () => Partial<WorkCheckResult> = () => quietRun;
    const r = rig({ ran: () => ran() });
    const root = repo();
    const s = r.session(root);
    const call = async (next: Partial<WorkCheckResult> | (() => Partial<WorkCheckResult>) = quietRun, over: Partial<WorkSession> = {}, dirs: readonly string[] = defaults): Promise<string> => {
      ran = typeof next === 'function' ? next : () => next;
      return (await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...s, ...over, work: { ...s.work!, pathDirs: dirs } })).text.split('\n')[0]!;
    };
    return { ...r, call, root };
  };

  it('the first check that ran names them all; a second pass on the default PATH is quiet; a new session names them again', async () => {
    const c = checks();
    const first = await c.call();
    expect(first).toContain(NAMED);
    for (const d of quietRun.pathLeftOut!) expect(first).toContain(d);
    for (let k = 0; k < 2; k++) expect(await c.call()).toBe('Exit 0 in 0.0s.');
    expect(await c.call(quietRun, { hsid: `${HSID.slice(0, -1)}7` })).toContain(NAMED);
    await c.verb.closeSession(HSID);
    expect(await c.call()).toContain(NAMED);
  });

  it('a first check that failed names them too, and the next pass is quiet', async () => {
    const c = checks();
    expect(await c.call({ ...quietRun, exitCode: 1 })).toContain(NAMED);
    expect(await c.call()).not.toContain(NAMED);
  });

  it('a later check that fails, times out, has a folder of its own or uses the fallback names them', async () => {
    const c = checks();
    await c.call();
    expect(await c.call({ ...quietRun, exitCode: 1 })).toContain(NAMED);
    const late = await c.call({ ...quietRun, timedOut: true, exitCode: -1 });
    expect(late).toContain('ran past its time limit');
    expect(late).toContain(NAMED);
    const extra = await c.call({ ...quietRun, pathLeftOut: [...quietRun.pathLeftOut!, '/opt/mine/bin'] }, {}, [...defaults, '/opt/mine/bin']);
    for (const d of [...quietRun.pathLeftOut!, '/opt/mine/bin']) expect(extra).toContain(d); // the whole list, not only the new one
    expect(await c.call({ pathLeftOut: defaults, pathFallback: true })).toContain('so PATH was /usr/bin:/bin.');
    expect(await c.call()).not.toContain(NAMED);
  });

  it('a check that did not run, or whose call was cancelled, does not use up the first naming', async () => {
    const c = checks();
    expect((await c.verb.call(WORK_CHECK_TOOL, { command: 'test', extra: 1 }, c.session(c.root))).ok).toBe(false);
    const ac = new AbortController();
    await c.call(() => {
      ac.abort();
      return quietRun;
    }, { signal: ac.signal });
    expect(await c.call()).toContain(NAMED);
  });
});

describe('T-2026-12-23-003 K: the run mode is read again before an auto pass runs', () => {
  it('stricter after the approval.auto row: the card (an allow runs it once), a deny in manual; nothing is spawned before', async () => {
    const r = rig({ decide: () => 'allow' });
    const s = r.session(repo());
    const card = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...s, stillAllowed: () => 'card' });
    expect(card.text).toContain('approved by the human');
    expect(r.cards).toHaveLength(1);
    expect(r.runs).toHaveLength(1);
    const deny = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...s, stillAllowed: () => 'deny' });
    expect(deny).toMatchObject({ ok: false, text: expect.stringContaining('manual mode') });
    expect(r.cards).toHaveLength(1);
    expect(r.runs).toHaveLength(1);
    expect(r.kinds('work.check').at(-1)).toMatchObject({ phase: 'refused', why: 'denied' });
  });

  it('stricter while the run is being prepared (runWorkCheck\'s own last look, right before its spawn): the card, one spawn', async () => {
    const root = repo();
    fs.mkdirSync(path.join(root, 'node_modules')); // its .vite-temp is cleared first: an await between the plan and the spawn
    let now: 'ok' | 'card' = 'ok';
    let spawns = 0;
    const r = rig({
      decide: () => 'allow',
      run: (i, ro) => {
        const p = runWorkCheck({ ...i, argv: [process.execPath, '-e', '1'] }, { ...ro, platform: 'darwin', probe: () => 15, sip: () => true, exec: async () => (spawns++, { code: 0, stdout: '', stderr: '', timedOut: false }) });
        now = 'card'; // the repo is tightened after the run began, before its spawn
        return p;
      },
    });
    const res = await r.verb.call(WORK_CHECK_TOOL, { command: 'test' }, { ...r.session(root), stillAllowed: () => now });
    expect(res.text).toContain('approved by the human');
    expect([r.cards.length, spawns]).toEqual([1, 1]);
    expect(r.kinds('work.check').map((p) => p.phase)).toEqual(['requested', 'ran']);
  });
});

describe('G-AWK-10: the Bash steer', () => {
  it('applies only in auto-work, untainted, not a loop, for a command the classifier accepts in an offered family', () => {
    const r = rig();
    const root = repo();
    expect(r.verb.steerLine('npm test', r.session(root))).toContain(WORK_CHECK_TOOL);
    expect(r.verb.steerLine('npm run build', r.session(root))).toContain(WORK_CHECK_TOOL);
    for (const mode of ['manual', 'ask', 'auto-edits'] as const) expect(r.verb.steerLine('npm test', r.session(root, { mode }))).toBeNull();
    expect(r.verb.steerLine('npm test', r.session(root, { tainted: true }))).toBeNull();
    expect(r.verb.steerLine('npm test', r.session(root, { loop: true }))).toBeNull();
    expect(r.verb.steerLine('npm install', r.session(root))).toBeNull();
    expect(r.verb.steerLine('npm test && rm -rf x', r.session(root))).toBeNull();
    expect(r.verb.steerLine('npm run deploy', r.session(root))).toBeNull();
    // 8.2.5: npx vitest is offered (measured in the v2 profile); a tool not offered is not steered
    expect(r.verb.steerLine('npx vitest run', r.session(root))).toContain(WORK_CHECK_TOOL);
    const narrow = new WorkCheckVerb({ log: async () => undefined, home: gh, userHome: () => os.homedir(), available: () => true, offered: { families: ['js', 'npx'], npx: ['tsc'] } });
    expect(narrow.steerLine('npx vitest run', r.session(root))).toBeNull();
  });
});

describe('G-AWK-11: the auto-work mode', () => {
  const dir = '/work/repo-aw';
  const REPO = repoKeyOf([dir]);
  const sess = [{ hsid: HSID_A, repoKey: REPO, cwd: dir }];
  it('only the L0 ceiling reaches auto-work; L1 refuses it', async () => {
    expect(ceilingOf('L0')).toBe('auto-work');
    expect(ceilingOf(null)).toBe('auto-edits');
    const r = controlRig({ sessions: sess, level: () => 'L1', autoWorkAvailable: () => true });
    expect((await errOf(r.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-work' }))).refusal.code).toBe('FORBIDDEN');
  });
  it('a $HOME folder refuses auto-work, and so does a machine with no work-check profile', async () => {
    const home = fs.realpathSync.native(os.homedir());
    const r = controlRig({ sessions: [{ hsid: HSID_A, repoKey: repoKeyOf([home]), cwd: home }], level: () => 'L0', userHome: home, autoWorkAvailable: () => true });
    expect((await errOf(r.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-work' }))).message).toContain('home folder');
    expect(() => r.control.admitOpen(home, 'auto-work')).toThrow(/home folder/);
    const u = controlRig({ sessions: sess, level: () => 'L0' });
    expect((await errOf(u.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-work' }))).message).toContain('not available');
  });
  it('ask → auto-work refuses: auto-work is entered from auto-edits only', async () => {
    const r = controlRig({ sessions: sess, level: () => 'L0', autoWorkAvailable: () => true });
    expect((await errOf(r.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-work' }))).message).toContain('from auto-edits only');
  });
  it('auto-edits → auto-work is a FRESH strictness card; a standing grant on mode.loosen:auto-work covers it', async () => {
    const r = controlRig({ sessions: sess, level: () => 'L0', autoWorkAvailable: () => true });
    const a = (await r.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-edits' })) as { cardId: string };
    await r.approve(a.cardId, 'allow');
    const out = (await r.control.request(ASK_GUI, { hsid: HSID_A, to: 'auto-work' })) as { cardId: string };
    expect(out).toMatchObject({ pending: true, from: 'auto-edits', to: 'auto-work' });
    const card = r.broker.card(out.cardId)!;
    expect(card.kind).toBe('strictness');
    // fresh presence: the base class of a strictness allow (no cached override for auto-work, F2)
    expect(baseClass('strictness', 'allow', card.flags ?? [])).toBe('fresh');
    // Aegis 8.2.4 H2: and never a click, read off the card run-mode actually raised (Touch ID off ⇒ fresh password)
    // the request row names op and to (8.2.4:approvals), so the broker and replay read the same target
    const req = r.rows.find((x) => x.kind === 'approval.request' && (x.payload.card as { cardId?: string }).cardId === out.cardId)!.payload as { op: string; to: string };
    expect(req).toMatchObject({ op: 'mode.loosen', to: 'auto-work' });
    const d = { op: req.op, to: req.to };
    const click = (decision: string) => macClickRefusal({ kind: clickKindOf({ kind: 'strictness', detail: d }), decision, flags: card.flags ?? [], op: d.op, to: d.to, outer: CLICK_APPROVABLE_KINDS });
    expect(click('allow')).toMatch(/auto-work is never a click/);
    expect(click('deny')).toBeNull();
    expect(macClickRefusal({ kind: 'strictness', decision: 'allow', op: d.op as string, to: 'auto-edits', outer: CLICK_APPROVABLE_KINDS })).toBeNull(); // loosening to auto-edits stays a click
    const n = r.prompts.length;
    await r.approve(out.cardId, 'allow');
    expect(r.prompts.length).toBe(n + 1);
    expect(r.prompts.at(-1)).toContain('to auto-work');
    expect(r.kinds('approval.mode.set').at(-1)).toMatchObject({ from: 'auto-edits', to: 'auto-work', presence: 'fresh' });
    expect(r.control.view(HSID_A, REPO).effective).toBe('auto-work');
    // the standing tuple: a loosen-to-auto-work card maps onto mode.loosen:auto-work, repo-scoped
    const detail = { op: 'mode.loosen', scope: { repo: REPO, hsid: HSID_A }, from: 'auto-edits', to: 'auto-work' };
    expect(standingTupleOf({ kind: 'strictness', flags: [] } as never, 'allow', detail, null)).toEqual({ tuple: 'mode.loosen:auto-work', repo: REPO });
    // tightening out of auto-work is free (no card, no presence)
    expect(await r.control.request(ASK_GUI, { hsid: HSID_A, to: 'ask' })).toMatchObject({ changed: true, presence: 'none' });
  });
});

describe('gnomon_check: a .vite-temp the run-end clear could not remove (Aegis 825 final pass)', () => {
  it('is never swallowed: auto-work pauses with the path (the GUI-shown row), the agent is told, a later check asks', async () => {
    const r = rig();
    const root = repo();
    const warns: Array<Record<string, unknown> | undefined> = [];
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const v = new WorkCheckVerb({
      log: async (kind, payload) => {
        const bad = validateKindPayload(kind, payload);
        if (bad.length) throw new Error(`${kind}: ${bad.join('; ')}`);
        rows.push({ kind, payload });
      },
      logger: { component: () => ({ warn: (_m: string, d?: Record<string, unknown>) => void warns.push(d), info: () => undefined }) },
      broker: { raise: async () => ({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZX' }) as never, decisionOf: () => new Promise<string>(() => undefined), auto: async (p: Record<string, unknown>) => void rows.push({ kind: 'approval.auto', payload: p }), expire: async () => true } as never,
      home: gh, userHome: () => os.homedir(), available: () => true,
      run: async (_i, ro) => {
        await ro?.onViteTempLeft?.(path.join(fs.realpathSync.native(root), 'node_modules', '.vite-temp'));
        return { exitCode: 0, timedOut: false, ms: 1, stdout: '', stderr: '', profileHash: `sha256:${'a'.repeat(64)}` };
      },
    });
    const res = await v.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(root));
    expect(res.text).toContain('could not clear node_modules/.vite-temp');
    expect(res.text).toContain('Do not run vitest');
    const susp = rows.filter((x) => x.kind === 'auto-work.suspended').map((x) => x.payload);
    expect(susp).toEqual([expect.objectContaining({ hsid: HSID, why: 'gate-class-changed', paths: ['node_modules/.vite-temp'] })]);
    expect(warns).toContainEqual(expect.objectContaining({ path: 'node_modules/.vite-temp' }));
    expect(v.suspended(HSID)).toBe(true);
  });
});

describe('gnomon_check: Aegis M1/H1 kernel wiring', () => {
  it('each run leader is tracked as a work-check child; closeSession removes the checks\' cache', async () => {
    const r = rig();
    const tracked: Array<{ kind: string; hsid?: string }> = [];
    const envs: Array<Record<string, string>> = [];
    const v = new WorkCheckVerb({
      log: async () => undefined,
      broker: { raise: async () => ({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZY' }) as never, decisionOf: async () => 'allow', auto: async () => undefined, expire: async () => true } as never,
      home: gh, userHome: () => os.homedir(), available: () => true,
      children: { track: async (i) => void tracked.push({ kind: i.kind, ...(i.hsid ? { hsid: i.hsid } : {}) }) },
      run: async (i, ro) => {
        envs.push(i.env);
        ro?.onSpawn?.({ pid: 4242 } as never);
        return { exitCode: 0, timedOut: false, ms: 1, stdout: '', stderr: '', profileHash: `sha256:${'a'.repeat(64)}` };
      },
    });
    const res = await v.call(WORK_CHECK_TOOL, { command: 'test' }, r.session(repo()));
    expect(res.ok).toBe(true);
    expect(tracked).toEqual([{ kind: 'work-check', hsid: HSID }]);
    const wcc = path.dirname(envs[0]!.npm_config_cache!);
    expect(path.basename(wcc)).toMatch(/-wccache$/);
    fs.mkdirSync(path.join(wcc, 'npm'), { recursive: true, mode: 0o700 });
    await v.closeSession(HSID);
    expect(fs.existsSync(wcc)).toBe(false);
  });
});
