/**
 * #manifest-loader path resolvers and their step budget (T-2026-12-22-002, Aegis N1): `realpathLoose` and
 * `realpathFollow` answer exactly as the resolvers they replace over generated trees, one request's path work has one
 * bound whatever links it goes through, and a request that spends it is denied, never passed as "under no root". Work is counted in file-system calls, not timed. The win32 half is resolve-steps-win32.test.ts.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionPolicy, realpathFollow, realpathHost, realpathLoose, RESOLVE_STEPS_MAX, ResolveSteps, UnresolvablePath, type PolicyPath } from '../src/kernel/manifest/policy.js';
import { UNRESOLVED_FORM } from '../src/kernel/room/gate.js';
import { answerWriteCheck, newWriteCheckTurn, WRITE_CHECK_REFUSED_LINE, WRITE_CHECK_TURN_STEPS, WRITE_CHECKS_PER_TURN } from '../src/kernel/supervisor/local-write-check.js';
import { composePermission, deniedWrite, formsUnresolved, PATH_UNRESOLVED_LINE, writeForms } from '../src/kernel/supervisor/permission.js';
import { countResolves } from './fs-count.js';
import { chainWorld } from './link-chain.js';
import { answer, oldRealpathFollow, oldRealpathLoose, seeded } from './old-resolvers.js';
import { HAVE_GIT, gitWorld, serviceRig } from './room-service-rig.js';

const POSIX = path.sep === '/'; // making a link needs a right a Windows runner may not have
const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnr-')));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) {
    const open = (p: string): void => {
      for (const e of fs.readdirSync(p, { withFileTypes: true }))
        if (e.isDirectory()) {
          fs.chmodSync(path.join(p, e.name), 0o700);
          open(path.join(p, e.name));
        }
    };
    open(d);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

/** The three resolvers against the old two, on one path. */
function same(p: string, what: string): void {
  const old = answer(() => oldRealpathLoose(p));
  expect(answer(() => realpathHost(p)), `${what} host ${p}`).toBe(old);
  expect(answer(() => realpathLoose(p, new ResolveSteps(1e9))), `${what} loose ${p}`).toBe(old);
  expect(answer(() => realpathFollow(p, new ResolveSteps(1e9))), `${what} follow ${p}`).toBe(answer(() => oldRealpathFollow(p)));
}

describe('the resolvers answer as the ones they replace', () => {
  it('no links: files, folders, missing tails, a file used as a folder, other letters, dots, the root, a relative path, an endless tail', () => {
    const t = tmp();
    fs.mkdirSync(path.join(t, 'Src', 'caf\u00e9'), { recursive: true });
    fs.writeFileSync(path.join(t, 'Src', 'A.ts'), '');
    const root = path.parse(t).root;
    for (const p of [t, root, '.', '', 'no/such/thing', path.join(root, 'no-such-top', 'x'), path.join(root, '.no-such-dot', 'x', 'y')]) same(p, 'plain');
    for (const rel of ['Src', 'src/a.ts', 'SRC/A.TS/', 'Src/cafe\u0301/new', 'src/CAF\u00c9', 'Src/A.ts/x/y', 'Src/../src/./A.ts', 'x/../../y', 'new/a/b/c.ts', 'b/'.repeat(1500), 'n'.repeat(300) + '/x', 'Src/nul\u0000/x']) same(`${t}/${rel}`, 'plain');
  });

  it.skipIf(!POSIX)('generated trees of folders, files and links of every kind', () => {
    const NAMES = ['a', 'B', 'c d', 'caf\u00e9', 'cafe\u0301', '\u00df', 'x\\y', 'longer-name.ts', '.dot'];
    let asked = 0;
    let linked = 0;
    let loops = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = seeded(seed);
      const t = tmp();
      const all: string[] = [t];
      const folders: string[] = [t];
      const shut: string[] = [];
      for (let i = 0; i < 40; i++) {
        const at = path.join(r.pick(folders), r.pick(NAMES));
        const kind = r.int(10);
        try {
          if (kind < 4) fs.mkdirSync(at);
          else if (kind < 5) fs.writeFileSync(at, '');
          else {
            const to = r.pick(all);
            const target = r.pick([to, path.relative(path.dirname(at), to) || '.', `${to}/`, `${to}/../${path.basename(to)}`, `./${r.pick(NAMES)}`, `${to}/none/../${r.pick(NAMES)}`, `../${r.pick(NAMES)}/${r.pick(NAMES)}`, path.basename(at), `/.nofollow${to}`, `/.NOFOLLOW${to}`, `/System/Volumes/Data${to}`, '/', '..//.././.']);
            fs.symlinkSync(target, at);
            linked++;
          }
        } catch {
          continue; // the name is taken
        }
        all.push(at);
        if (kind < 4) folders.push(at);
      }
      if (folders.length > 3) shut.push(folders.at(-1)!, folders[2]!);
      for (const d of shut) fs.chmodSync(d, r.pick([0o000, 0o600, 0o100]));
      for (let i = 0; i < 120; i++) {
        let p = r.pick(all);
        for (let k = r.int(5); k > 0; k--) p += `/${r.pick([...NAMES, 'new', 'new', '..'])}`;
        if (r.int(4) === 0) p = p.toUpperCase();
        if (r.int(5) === 0) p = r.pick(['/System/Volumes/Data', '/.nofollow', '/.NOFOLLOW', '/.NoFollow/.nofollow', '/.nofollow/.NOFOLLOW', '/.NOFOLLOW/SYSTEM/Volumes/Data', '/System/Volumes/Data/.NOFOLLOW', '/.nofollow/System/Volumes/Data', '/.resolve/1', '/.vol/1/2']) + p;
        if (answer(() => oldRealpathFollow(p)).startsWith('threw: too many')) loops++;
        same(p, `seed ${seed}`);
        asked++;
      }
      for (const d of [...shut].reverse()) fs.chmodSync(d, 0o700);
    }
    // the trees hold what they are for
    expect([asked, linked > 500, loops > 50]).toEqual([7200, true, true]);
  });

  it.skipIf(!POSIX)('chains around the most links realpath follows, a path only its links make openable, bytes that are no text', () => {
    const t = tmp();
    fs.mkdirSync(path.join(t, 'end', 'in'), { recursive: true });
    for (let i = 1; i <= 45; i++) fs.symlinkSync(i === 1 ? 'end' : `l${i - 1}`, path.join(t, `l${i}`));
    for (let i = 28; i <= 45; i++) for (const tail of ['', '/in', '/in/new/f', '/none/../in']) same(`${t}/l${i}${tail}`, 'chain');
    // many short links in a row, more than realpath follows, with folders that exist after them
    fs.symlinkSync('.', path.join(t, 'here'));
    for (const n of [5, 31, 32, 33, 40, 41, 60, 1200]) same(`${t}/${'here/'.repeat(n)}end/in/new`, 'here');
    try {
      fs.symlinkSync(Buffer.from([0x65, 0xff, 0x2f, 0x2e, 0x2e, 0x2f, 0x65, 0x6e, 0x64]), path.join(t, 'bytes'));
      fs.mkdirSync(Buffer.concat([Buffer.from(`${t}/e`), Buffer.from([0xff])]));
    } catch {
      /* APFS takes no such name */
    }
    same(`${t}/bytes/in/new`, 'bytes');
  });
});

describe('the work for one request is bounded', () => {
  let t = '';
  let short = '';
  let deep = '';
  beforeAll(() => {
    if (!POSIX) return;
    t = tmp();
    ({ short, deep } = chainWorld(t));
  });
  const policy: PolicyPath[] = [{ path: '/nowhere', match: 'subpath', class: 'git' }];
  const ask = (file: string, steps?: ResolveSteps) => composePermission({ requestId: 'q', toolName: 'Write', toolUseId: 't', input: { file_path: file, content: 'x' } }, { repo: t, cwd: t, denyWrite: policy, ...(steps ? { steps } : {}) });

  it.skipIf(!POSIX)('a missing tail of any length costs what its existing part costs', () => {
    const base = fs.realpathSync.native(os.tmpdir());
    const cost = (tail: string): number => countResolves(() => deniedWrite(`${base}/${tail}`, policy)).calls;
    const one = cost('none/x');
    expect(one).toBeLessThan(40);
    expect(cost(`none/${'b/'.repeat(1800)}x`)).toBe(one);
  });

  it.skipIf(!POSIX)('a tail behind a chain of long links: the deny and the room\'s forms together stay inside the budget, by every alias of the path', () => {
    const tail = '/b'.repeat(400);
    for (const p of [`${short}${tail}`, `${short}${'/b'.repeat(1900)}`, `/System/Volumes/Data${short}${tail}`, `/.nofollow/.nofollow/.nofollow/System/Volumes/Data${short}${tail}`, `/.NOFOLLOW${short}${tail}`]) {
      const steps = new ResolveSteps();
      const { value, calls } = countResolves(() => ({ plan: ask(p, steps), forms: writeForms('Write', { file_path: p }, t, null, steps) }));
      expect(calls, p.slice(0, 80)).toBeLessThanOrEqual(RESOLVE_STEPS_MAX);
      expect(value.plan, p.slice(0, 80)).toMatchObject({ kind: 'auto-deny', why: 'path-unresolved', message: PATH_UNRESOLVED_LINE });
      expect(value.forms).toContain(p);
      expect(value.forms!.at(-1)).toBe(UNRESOLVED_FORM);
    }
  });

  it.skipIf(!POSIX)('each entry point is bounded and denies with no budget given: the default is the agent\'s', () => {
    const p = `${short}/b`;
    for (const f of [() => deniedWrite(p, policy), () => deniedWrite(p, []), () => ask(p)]) {
      const { value, calls } = countResolves(f);
      expect(value).not.toBeNull();
      expect((value as { kind?: string }).kind).not.toBe('card');
      expect(calls).toBeLessThanOrEqual(RESOLVE_STEPS_MAX);
    }
    expect(() => realpathLoose(p)).toThrow(UnresolvablePath);
    expect(() => realpathFollow(p)).toThrow(UnresolvablePath);
    expect(writeForms('Write', { file_path: p }, t)).toEqual([p, UNRESOLVED_FORM]);
  });

  it.skipIf(!POSIX)('a spent budget stays spent, and the number leaves room for the deepest plain path the OS opens', () => {
    const steps = new ResolveSteps(3);
    expect(() => realpathLoose(short, steps)).toThrow(UnresolvablePath);
    expect([steps.spent, steps.used]).toEqual([true, 3]);
    expect(() => realpathFollow('/', new ResolveSteps(0))).not.toThrow(); // nothing to look at
    expect(() => realpathLoose('/', steps)).toThrow(UnresolvablePath);
    // the deepest folder this tree can hold: the whole request, both checks
    const whole = new ResolveSteps();
    expect(ask(`${deep}/new.ts`, whole).kind).toBe('card');
    expect(writeForms('Write', { file_path: `${deep}/new.ts` }, t, null, whole)).toEqual([`${deep}/new.ts`]);
    expect(whole.spent).toBe(false);
  });

  it('a file by inode is denied before any file-system call', () => {
    for (const p of ['/.vol/1/2/x', '/.nofollow/.vol/1/2', `${'/.nofollow'.repeat(5)}/x`]) {
      if (!POSIX) continue;
      const { value, calls } = countResolves(() => deniedWrite(p, policy, 'darwin'));
      expect([value?.class, calls], p).toEqual(['git', 0]);
    }
  });

  it.skipIf(!POSIX)('a policy built over such links does not fail and does not move: the host\'s own paths have no budget', () => {
    const cwd = path.join(t, 'repo');
    fs.mkdirSync(cwd);
    fs.symlinkSync(short, path.join(cwd, '.claude'));
    const got = buildSessionPolicy({ home: path.join(t, 'gh'), cwd, userClaudeDir: path.join(t, 'uh', '.claude'), userHome: path.join(t, 'uh'), managedSettingsPaths: [], linkedFolders: [path.join(short, 'linked')], endpointPort: null });
    const at = got.denyWrite.map((d) => d.path);
    expect(at).toContain(oldRealpathLoose(path.join(cwd, '.claude')));
    expect(at).toContain(oldRealpathLoose(path.join(short, 'linked')));
    expect(at).toContain(path.join(deep, 'z', 'linked'));
  });
});

describe.skipIf(!HAVE_GIT || !POSIX)('a spent budget is a deny of its own (spec \u00a73.10)', () => {
  it('the local lane: denied with its own line with no lease, with one in ANOTHER lane and with one in its own; a lease on a form that is known keeps its line; the gate itself claims no failed check', async () => {
    const g = gitWorld();
    const r = serviceRig();
    try {
      const a = await r.session(g.side);
      const c = await r.session(g.main);
      const b = await r.session(g.main);
      // the chain leads into the worktree's leased folder: another lane than the asker's
      fs.mkdirSync(path.join(g.side, 'shared'), { recursive: true });
      const { short } = chainWorld(tmp(), 30, path.join(g.side, 'shared'));
      fs.symlinkSync(short, path.join(g.main, 'way'));
      fs.mkdirSync(path.join(g.main, 'own'));
      fs.symlinkSync(short, path.join(g.main, 'own', 'way'));
      const enforce = async (hsid: string, target: string): Promise<void> => {
        const got = await r.call(hsid, 'gnomon_lease', { targets: [{ path: target }] });
        expect(got.fence!.json.granted, JSON.stringify(got)).toBeDefined();
        const lease = (got.fence!.json.granted as Array<{ leaseId: string }>)[0]!;
        for (const row of r.service.engine.enforce(lease.leaseId, 'conn:01JZ0000000000000000000001').rows) await r.kernelRow(row.kind, row.payload, row.session);
      };
      const local = (...rel: string[]) => {
        const line = JSON.stringify({ type: 'write_check', id: 'wc-1', toolCallId: 'c', tool: 'write_file', paths: rel.map((x) => path.join(g.main, x)) });
        return countResolves(() => answerWriteCheck(line, { hsid: b, cwd: g.main, roots: [g.main], turn: newWriteCheckTurn(), gate: (q) => r.service.gate(q) }));
      };
      const spent = { allow: false, line: PATH_UNRESOLVED_LINE, why: 'path-unresolved' };
      expect(local('way/f').value).toMatchObject(spent);
      await enforce(a, 'shared/');
      expect(local('way/f').value).toMatchObject(spent);
      const forms = writeForms('Write', { file_path: path.join(g.main, 'way/f') }, g.main);
      expect([formsUnresolved(forms), r.service.gate({ hsid: b, tool: 'Write', input: { file_path: path.join(g.main, 'way/f') }, paths: forms })]).toEqual([true, null]);
      await enforce(c, 'own/');
      // one budget for all the paths of a check
      const said = local('free.ts', 'way/f', 'way/g');
      expect(said.value).toMatchObject(spent);
      expect(said.calls).toBeLessThanOrEqual(RESOLVE_STEPS_MAX);
      expect(local('own/way/f').value).toMatchObject({ allow: false, line: expect.stringMatching(/^Leased by session /), why: 'room-lease' });
      expect(local('free.ts').value).toMatchObject({ allow: true });
    } finally {
      await r.cleanup();
      g.cleanup();
    }
  });
});

describe.skipIf(!POSIX)('a local turn is bounded as a whole', () => {
  it('its checks are refused once they took WRITE_CHECK_TURN_STEPS together; 256 honest checks of three deep paths are far below, and a new turn starts over', () => {
    const t = tmp();
    const { short } = chainWorld(t);
    let asked = 0;
    const o = (turn: ReturnType<typeof newWriteCheckTurn>) => ({ hsid: 'hs:x', cwd: t, roots: [t], turn, gate: () => (asked++, null) });
    const line = (i: number, ...paths: string[]) => JSON.stringify({ type: 'write_check', id: `wc-${i}`, toolCallId: 'c', tool: 'write_file', paths });
    const bad = newWriteCheckTurn();
    const { value, calls } = countResolves(() => Array.from({ length: WRITE_CHECKS_PER_TURN }, (_, i) => answerWriteCheck(line(i, `${short}/f`), o(bad))!.line));
    expect(calls).toBeLessThanOrEqual(WRITE_CHECK_TURN_STEPS + RESOLVE_STEPS_MAX);
    expect(value.filter((x) => x === PATH_UNRESOLVED_LINE)).toHaveLength(32);
    expect(value.slice(32).every((x) => x === WRITE_CHECK_REFUSED_LINE)).toBe(true);
    expect(asked).toBe(32);
    const far = path.join(t, 'packages', 'one', 'src', 'components', 'forms', 'fields', 'parts', 'deep');
    fs.mkdirSync(far, { recursive: true });
    const good = newWriteCheckTurn();
    for (let i = 0; i < WRITE_CHECKS_PER_TURN; i++) expect(answerWriteCheck(line(i, `${far}/a${i}`, `${far}/b${i}`, `${far}/c${i}`), o(good))!.allow, String(i)).toBe(true);
    expect(good.steps).toBeLessThan(WRITE_CHECK_TURN_STEPS / 2);
    expect(answerWriteCheck(line(0, `${far}/a`), o(newWriteCheckTurn()))!.allow).toBe(true);
  });
});
