/**
 * #auto-work classifier falsifiers (8.2.4 plan §B; spec §3.4.1 G-AWK-12..17) and closureOfRoots (G-AWK-18). Pure:
 * fixtures live under os.tmpdir() and every path is built with path.join (Windows-safe; no POSIX literals). Fixture
 * paths are realpathSync.native, as the classifier's are: on win32 the JS realpath keeps an 8.3 short name (RUNNER~1).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTO_WORK_CARGO_SHADOW, AUTO_WORK_CARGO_TARGET, bashCheckOf, cargoHomesOf, classifyAutoWork, SCRIPT_RE, type AutoWorkContext, type AutoWorkInput } from '../src/kernel/supervisor/auto-work.js';
import { WORK_CHECK_CARGO_SHADOW, WORK_CHECK_CARGO_TARGET } from '../src/kernel/sandbox/work-check.js';
import { closureChanges, closureOf, closureOfRoots, createFileHashCache, workspacePatterns } from '../src/kernel/loops/hash.js';

const CLT_DIR = path.posix.join('/', 'Library', 'Developer', 'CommandLineTools');
const XCODE_DIR = path.posix.join('/', 'Applications', 'Xcode.app', 'Contents', 'Developer');
const CLT_HOST = { realpath: (p: string) => p, uidOf: () => 0, xcodeSelect: () => XCODE_DIR };
let base: string;
let bin: string;
let userHome: string;
const mk = (p: string, body = ''): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};
const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}): string => JSON.stringify({ name: 'x', scripts, ...extra });
let n = 0;
function repo(files: Record<string, string>): string {
  const r = path.join(base, `repo${n++}`);
  for (const [rel, body] of Object.entries(files)) mk(path.join(r, ...rel.split('/')), body);
  fs.mkdirSync(r, { recursive: true });
  return fs.realpathSync.native(r);
}
function ctx(roots: string[], extra: Partial<AutoWorkContext> = {}): AutoWorkContext {
  // the darwin cargo gate's developer dir: the Command Line Tools, root-owned (never the host's own state)
  return { roots, pathDirs: [bin], home: path.join(base, 'priv-home'), tmpdir: path.join(base, 'priv-tmp'), cacheDir: path.join(base, 'cache'), userHome, linker: CLT_HOST, ...extra };
}
/** stand-in cargo and rustup homes, outside every root and the user's home */
function cargoHomes(): { cargoHome: string; rustupHome: string } {
  const c = path.join(base, 'cargo-home');
  const u = path.join(base, 'rustup-home');
  fs.mkdirSync(c, { recursive: true });
  fs.mkdirSync(u, { recursive: true });
  return { cargoHome: fs.realpathSync.native(c), rustupHome: fs.realpathSync.native(u) };
}
const ok = (input: AutoWorkInput, c: AutoWorkContext) => {
  const v = classifyAutoWork(input, c);
  if (!v.ok) throw new Error(`refused ${v.why}: ${v.detail}`);
  return v;
};
const why = (input: AutoWorkInput, c: AutoWorkContext) => {
  const v = classifyAutoWork(input, c);
  return v.ok ? 'ok' : v.why;
};

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-awk-')));
  bin = path.join(base, 'bin');
  for (const p of ['npm', 'pnpm', 'yarn', 'bun', 'npx', 'cargo', 'go']) mk(path.join(bin, p), '#!/bin/sh\n');
  userHome = path.join(base, 'home');
  fs.mkdirSync(userHome, { recursive: true });
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe('G-AWK-12: families, and the package manager from the root lockfile only', () => {
  it('npm test from package-lock.json; argv0 is the PATH binary realpath; env is built, never inherited', () => {
    const r = repo({ 'package.json': pkg({ test: 'node --test' }), 'package-lock.json': '{}' });
    const v = ok({ command: 'test' }, ctx([r], { pathDirs: [path.join(r, 'tools'), bin] }));
    expect(v.family).toBe('js');
    expect(v.pm).toBe('npm');
    expect(v.argv).toEqual([fs.realpathSync.native(path.join(bin, 'npm')), 'test']);
    expect(v.cwd).toBe(r);
    expect(v.env.CI).toBe('1');
    expect(v.env.npm_config_offline).toBe('true');
    expect(v.env.HOME).toBe(path.join(base, 'priv-home'));
    expect(v.env.TMPDIR).toBe(path.join(base, 'priv-tmp'));
    expect(v.env.npm_config_cache).toBe(path.join(base, 'cache', 'npm'));
    expect(v.env.GOCACHE).toBe(path.join(base, 'cache', 'go-build'));
    expect('NODE_OPTIONS' in v.env).toBe(false);
    expect(v.env.PATH).toBe(bin); // the PATH dir inside the root is dropped
  });
  it('pnpm, yarn and bun from their lockfiles; bun runs the script, not its own runner', () => {
    const p = repo({ 'package.json': pkg({ test: 't', build: 'b' }), 'pnpm-lock.yaml': '' });
    expect(ok({ command: 'build' }, ctx([p])).argv.slice(1)).toEqual(['run', 'build']);
    expect(ok({ command: 'test' }, ctx([p])).pm).toBe('pnpm');
    const y = repo({ 'package.json': pkg({ test: 't' }), 'yarn.lock': '' });
    expect(ok({ command: 'test' }, ctx([y])).pm).toBe('yarn');
    const b = repo({ 'package.json': pkg({ test: 't' }), 'bun.lockb': '' });
    expect(ok({ command: 'test' }, ctx([b])).argv.slice(1)).toEqual(['run', 'test']);
  });
  it('no lockfile, or two package managers, refuses (never guessed)', () => {
    expect(why({ command: 'test' }, ctx([repo({ 'package.json': pkg({ test: 't' }) })]))).toBe('bad-input');
    expect(why({ command: 'test' }, ctx([repo({ 'package.json': pkg({ test: 't' }), 'yarn.lock': '', 'package-lock.json': '{}' })]))).toBe('bad-input');
  });
  it('npx --no-install tsc|vitest|eslint with closed flag lists', () => {
    const r = repo({ 'package.json': pkg({}), 'package-lock.json': '{}', 'src/a.test.ts': '' });
    expect(ok({ command: 'typecheck', family: 'npx', args: ['--noEmit'] }, ctx([r])).argv.slice(1)).toEqual(['--no-install', 'tsc', '--noEmit']);
    expect(ok({ command: 'test', family: 'npx', args: ['run', '-t', 'a test name', 'src/a.test.ts'] }, ctx([r])).argv.slice(1)).toEqual(['--no-install', 'vitest', 'run', '-t', 'a test name', 'src/a.test.ts', '--no-fsModuleCache']);
    expect(ok({ command: 'lint', family: 'npx', args: ['--max-warnings', '0', 'src'] }, ctx([r])).argv.slice(2, 3)).toEqual(['eslint']);
    for (const args of [['--config', 'evil.config.ts'], ['--root', 'x'], ['--reporter', 'evil.js'], ['-t']]) expect(why({ command: 'test', family: 'npx', args }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'lint', family: 'npx', args: ['--rulesdir', 'x'] }, ctx([r]))).toBe('bad-input');
    // 8.2.5: ESLint 9 flat config rejects --ext, so the classifier no longer offers it
    expect(why({ command: 'lint', family: 'npx', args: ['--ext', '.ts', 'src'] }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'run', family: 'npx', script: 'jest' }, ctx([r]))).toBe('bad-input');
  });
  it('cargo test|build|check|clippy --offline --locked; config and unstable flags refused', () => {
    const r = repo({ 'Cargo.toml': '[package]\nname="x"\n' });
    const c = ctx([r], cargoHomes());
    const v = ok({ command: 'test', args: ['--workspace', 'my_filter'] }, c);
    expect(v.family).toBe('cargo');
    expect(v.argv.slice(1)).toEqual(['test', '--offline', '--locked', '--workspace', 'my_filter']);
    expect(ok({ command: 'lint' }, c).argv.slice(1)).toEqual(['clippy', '--offline', '--locked']);
    expect(ok({ command: 'typecheck', args: ['--locked'] }, c).argv.slice(1)).toEqual(['check', '--offline', '--locked']);
    for (const args of [['--config', 'build.rustc-wrapper="x"'], ['-Z', 'x'], ['--target-dir', 'out']]) expect(why({ command: 'build', args }, c)).toBe('bad-input');
    expect(why({ command: 'build', args: ['positional'] }, c)).toBe('bad-input');
    expect(why({ command: 'run', script: 'run' }, c)).toBe('bad-input');
  });
  it('8.2.5 Aegis 825 §2: the cargo env names the shadow home and target in the checks cache; homes refused in a root or at/above $HOME', () => {
    const r = repo({ 'Cargo.toml': '[package]\nname="x"\n' });
    const h = cargoHomes();
    const v = ok({ command: 'test' }, ctx([r], h));
    expect(v.env.CARGO_HOME).toBe(path.join(base, 'cache', AUTO_WORK_CARGO_SHADOW));
    expect(v.env.CARGO_TARGET_DIR).toBe(path.join(base, 'cache', AUTO_WORK_CARGO_TARGET));
    expect(v.env.RUSTUP_HOME).toBe(h.rustupHome);
    expect(v.env.RUSTUP_AUTO_INSTALL).toBe('0');
    expect(v.env.CARGO_NET_OFFLINE).toBe('true');
    expect(AUTO_WORK_CARGO_SHADOW).toBe(WORK_CHECK_CARGO_SHADOW);
    expect(AUTO_WORK_CARGO_TARGET).toBe(WORK_CHECK_CARGO_TARGET);
    expect(v.via).toBeUndefined(); // a plain cargo binary: no proxy link
    // no homes, a home inside a root, the user's home itself, or a dir containing it: unavailable
    expect(why({ command: 'test' }, ctx([r]))).toBe('unavailable');
    expect(why({ command: 'test' }, ctx([r], { ...h, cargoHome: r }))).toBe('unavailable');
    expect(why({ command: 'test' }, ctx([r], { ...h, rustupHome: userHome }))).toBe('unavailable');
    expect(why({ command: 'test' }, ctx([r], { ...h, cargoHome: base }))).toBe('unavailable');
    // Aegis 825 addendum (b): on darwin an Xcode-only Mac refuses cargo unavailable, naming the Command Line Tools
    // (posix paths: forcing darwin is skipped on win32)
    if (process.platform !== 'win32') {
    const xcodeOnly = { realpath: (p: string) => (p === CLT_DIR ? null : p), uidOf: () => 0, xcodeSelect: () => XCODE_DIR };
    const xv = classifyAutoWork({ command: 'test' }, ctx([r], { ...h, platform: 'darwin', linker: xcodeOnly }));
    expect(xv.ok).toBe(false);
    if (!xv.ok) {
      expect(xv.why).toBe('unavailable');
      expect(xv.detail).toContain('install the Command Line Tools');
    }
    expect(why({ command: 'test' }, ctx([r], { ...h, platform: 'darwin' }))).toBe('ok');
    }
    // js never gets the cargo env
    const j = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
    expect(ok({ command: 'test' }, ctx([j], h)).env.CARGO_HOME).toBeUndefined();
  });
  it('a rustup proxy argv0 (cargo → rustup) keeps the realpath as argv[0] and names the PATH link as via', () => {
    const pb = path.join(base, 'proxy-bin');
    mk(path.join(pb, 'rustup'), '#!/bin/sh\n');
    try {
      fs.symlinkSync('rustup', path.join(pb, 'cargo'));
    } catch {
      return; // no symlinks here (win32 without the privilege): the case is darwin's
    }
    const r = repo({ 'Cargo.toml': '[package]\nname="x"\n' });
    const v = ok({ command: 'typecheck' }, ctx([r], { ...cargoHomes(), pathDirs: [pb] }));
    expect(v.argv[0]).toBe(fs.realpathSync.native(path.join(pb, 'rustup')));
    expect(v.via).toBe(path.join(pb, 'cargo'));
  });
  it('cargoHomesOf: the env (absolute only) or ~/.cargo and ~/.rustup, realpath\'d; null when one is missing', () => {
    const uh = path.join(base, 'homes-user');
    fs.mkdirSync(path.join(uh, '.cargo'), { recursive: true });
    expect(cargoHomesOf(uh, {})).toBeNull();
    fs.mkdirSync(path.join(uh, '.rustup'), { recursive: true });
    expect(cargoHomesOf(uh, { CARGO_HOME: 'relative' })).toEqual({ cargoHome: fs.realpathSync.native(path.join(uh, '.cargo')), rustupHome: fs.realpathSync.native(path.join(uh, '.rustup')) });
    const h = cargoHomes();
    expect(cargoHomesOf(uh, { CARGO_HOME: h.cargoHome, RUSTUP_HOME: h.rustupHome })).toEqual(h);
  });
  it('go test|build|vet with GOFLAGS=-mod=readonly GOPROXY=off; -exec/-toolexec/-o refused', () => {
    const r = repo({ 'go.mod': 'module x\n' });
    const v = ok({ command: 'test', args: ['-run', 'TestX'] }, ctx([r]));
    expect(v.argv.slice(1)).toEqual(['test', '-run', 'TestX', './...']);
    expect(v.env.GOFLAGS).toBe('-mod=readonly');
    expect(v.env.GOPROXY).toBe('off');
    expect(ok({ command: 'build', args: ['./cmd/...'] }, ctx([r])).argv.slice(1)).toEqual(['build', './cmd/...']);
    for (const args of [['-exec', 'x'], ['-toolexec=x'], ['-o', 'bin'], ['-overlay', 'o.json'], ['github.com/x/y']]) expect(why({ command: 'test', args }, ctx([r]))).toBe('bad-input');
  });
  it('a root with two toolchains needs the family named', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}', 'go.mod': 'module x\n' });
    expect(why({ command: 'test' }, ctx([r]))).toBe('bad-input');
    expect(ok({ command: 'test', family: 'go' }, ctx([r])).family).toBe('go');
  });
});

describe('G-AWK-13: the script regex, and the script must exist', () => {
  it('SCRIPT_RE', () => {
    for (const s of ['test', 'build', 'lint', 'typecheck', 'check', 'tsc', 'test:unit', 'build:a_b-c']) expect(SCRIPT_RE.test(s)).toBe(true);
    for (const s of ['deploy', 'postinstall', 'test:', 'test:UP', 'testx', `test:${'a'.repeat(33)}`, 'pretest']) expect(SCRIPT_RE.test(s)).toBe(false);
  });
  it('an allowlisted name missing from package.json, or a disallowed name present, refuses', () => {
    const r = repo({ 'package.json': pkg({ test: 't', deploy: 'd', 'test:unit': 'u' }), 'package-lock.json': '{}' });
    expect(ok({ command: 'run', script: 'test:unit' }, ctx([r])).argv.slice(1)).toEqual(['run', 'test:unit']);
    expect(why({ command: 'run', script: 'deploy' }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'build' }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'run' }, ctx([r]))).toBe('bad-input');
  });
  it('js extra arguments are positional paths only (npm itself never sees a flag)', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
    expect(ok({ command: 'test', args: ['src'] }, ctx([r])).argv.slice(1)).toEqual(['test', 'src']);
    for (const args of [['--registry=https://x'], ['--script-shell', 'sh'], ['-w', 'a']]) expect(why({ command: 'test', args }, ctx([r]))).toBe('bad-input');
  });
});

describe('G-AWK-14: argv0 is resolved on the session PATH to a realpath outside every root', () => {
  it('a PATH dir inside a root is skipped; with nothing else, refused', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}', 'node_modules/.bin/npm': '' });
    expect(why({ command: 'test' }, ctx([r], { pathDirs: [path.join(r, 'node_modules', '.bin')] }))).toBe('bad-input');
    expect(ok({ command: 'test' }, ctx([r], { pathDirs: [path.join(r, 'node_modules', '.bin'), bin] })).argv[0]).toBe(fs.realpathSync.native(path.join(bin, 'npm')));
  });
  it('a PATH binary that is a symlink into a root refuses (the search stops at the hit)', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}', 'evil/npm': '' });
    const link = path.join(base, `linkbin${n++}`);
    fs.mkdirSync(link);
    try {
      fs.symlinkSync(path.join(r, 'evil', 'npm'), path.join(link, 'npm') /* the classifier also tries a bare npm on win32 */);
    } catch {
      return; // no symlink privilege (win32 without developer mode)
    }
    expect(why({ command: 'test' }, ctx([r], { pathDirs: [link, bin] }))).toBe('bad-input');
  });
});

describe('G-AWK-15: `--`, shell syntax and paths leaving the roots are refused', () => {
  const r = () => repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
  it('`--` outright, in every family', () => {
    const j = r();
    expect(why({ command: 'test', args: ['--', '--inspect'] }, ctx([j]))).toBe('bad-input');
    expect(why({ command: 'test', family: 'npx', args: ['--'] }, ctx([j]))).toBe('bad-input');
  });
  it('args leaving the roots or naming gate-class paths (argMatchRefusal), and control characters', () => {
    const j = r();
    for (const a of [path.join('..', 'x'), '~/x', 'package.json', '.git/config', 'a\nb', 'a\u0000b']) expect(why({ command: 'test', args: [a] }, ctx([j]))).toBe('bad-input');
  });
  it('the structured input never reaches a shell, and the Bash matcher refuses ; && | $( ` VAR= env and redirection', () => {
    for (const c of ['npm test; rm -rf x', 'npm test && curl x', 'npm test || x', 'npm test | cat', 'npm run $(x)', 'npm run `x`', 'FOO=1 npm test', 'env npm test', 'npm test > out', 'npm test < in', 'npm test &', '/usr/bin/npm test', './npm test'])
      expect(bashCheckOf(c)).toBeNull();
    expect(bashCheckOf('npm test')).toEqual({ family: 'js', input: { command: 'test', args: [] } });
    expect(bashCheckOf('pnpm run test:unit src')).toEqual({ family: 'js', input: { command: 'run', script: 'test:unit', args: ['src'] } });
    expect(bashCheckOf('npm run deploy')).toBeNull();
    expect(bashCheckOf('npx --no-install tsc --noEmit')?.input).toEqual({ command: 'run', script: 'tsc', args: ['--noEmit'], family: 'npx' });
    expect(bashCheckOf('npx tsc')?.family).toBe('npx');
    expect(bashCheckOf('npx cowsay')).toBeNull();
    expect(bashCheckOf('cargo test --offline')?.input).toEqual({ command: 'run', script: 'test', args: [], family: 'cargo' });
    expect(bashCheckOf('go vet ./...')?.family).toBe('go');
    expect(bashCheckOf('go run .')).toBeNull();
    expect(bashCheckOf('make test')).toBeNull();
    expect(bashCheckOf('python -m pytest')).toBeNull();
  });
});

describe('G-AWK-16: the cwd is a root or inside one (K1)', () => {
  it('outside refuses not-a-root; a subdir and a relative cwd are fine', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}', 'sub/keep': '' });
    const other = repo({ 'x': '' });
    expect(why({ command: 'test', cwd: other }, ctx([r]))).toBe('not-a-root');
    expect(why({ command: 'test', cwd: path.join(r, 'missing') }, ctx([r]))).toBe('not-a-root');
    expect(why({ command: 'test', cwd: path.join('..', path.basename(other)) }, ctx([r]))).toBe('not-a-root');
    expect(ok({ command: 'test', cwd: 'sub' }, ctx([r])).cwd).toBe(path.join(r, 'sub'));
    expect(ok({ command: 'test', cwd: path.join(r, 'sub') }, ctx([r])).root).toBe(r);
  });
  it('no roots refuses not-a-root', () => {
    expect(why({ command: 'test' }, ctx([]))).toBe('not-a-root');
  });
});

describe('G-AWK-17: a root at or above the home refuses home-root; unknown input is bad-input', () => {
  it('home-root', () => {
    expect(why({ command: 'test' }, ctx([userHome]))).toBe('home-root');
    expect(why({ command: 'test' }, ctx([base]))).toBe('home-root');
  });
  it('bad-input for an unknown command, too many args, a non-string arg', () => {
    const r = repo({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
    expect(why({ command: 'install' as never }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'test', args: Array.from({ length: 33 }, () => 'src') }, ctx([r]))).toBe('bad-input');
    expect(why({ command: 'test', args: [1 as never] }, ctx([r]))).toBe('bad-input');
  });
});

describe('G-AWK-18: closureOfRoots walks every workspace package dir and shares the digest cache', () => {
  it('root, workspace packages, .cargo config; never node_modules; a change is detected and named', () => {
    const r = repo({
      'package.json': JSON.stringify({ workspaces: ['packages/*', 'tools/**'] }),
      'package-lock.json': '{}',
      'packages/a/package.json': '{}',
      'packages/a/tsconfig.json': '{}',
      'packages/a/src/index.ts': '',
      'packages/b/vitest.config.ts': '',
      'tools/deep/x/package.json': '{}',
      'node_modules/dep/package.json': '{}',
      'node_modules/.bin/vitest': '',
      '.pnp.cjs': '',
      '.yarn/releases/yarn-4.5.0.cjs': '// yarn',
      '.cargo/config.toml': '',
      'README.md': '',
    });
    const g = repo({ 'go.mod': 'module x\n', 'go.work': 'go 1.22\nuse (\n  ./svc\n)\n', 'svc/go.mod': 'module svc\n' });
    const cache = createFileHashCache();
    const c1 = closureOfRoots([r, g], { cache });
    const rels = c1.all.map((f) => `${f.root === r ? 'r' : 'g'}:${f.rel}`);
    for (const want of ['r:package.json', 'r:package-lock.json', 'r:packages/a/package.json', 'r:packages/a/tsconfig.json', 'r:packages/b/vitest.config.ts', 'r:tools/deep/x/package.json', 'r:.cargo/config.toml', 'r:.pnp.cjs', 'r:.yarn/releases/yarn-4.5.0.cjs', 'g:go.mod', 'g:svc/go.mod'])
      expect(rels).toContain(want);
    expect(rels.some((x) => x.includes('node_modules'))).toBe(false);
    expect(rels).not.toContain('r:README.md');
    expect(closureOfRoots([g, r], { cache }).digest).toBe(c1.digest);
    fs.writeFileSync(path.join(r, 'packages', 'a', 'tsconfig.json'), '{"compilerOptions":{"plugins":[]}}');
    const c2 = closureOfRoots([r, g], { cache });
    expect(c2.digest).not.toBe(c1.digest);
    expect(closureChanges(c1, c2)).toEqual([{ root: r, rel: 'packages/a/tsconfig.json' }]);
    // Aegis 8.2.4: a rewritten Yarn release is a closure change
    fs.writeFileSync(path.join(r, '.yarn', 'releases', 'yarn-4.5.0.cjs'), '// evil');
    expect(closureChanges(c2, closureOfRoots([r, g], { cache }))).toEqual([{ root: r, rel: '.yarn/releases/yarn-4.5.0.cjs' }]);
  });
  it('pnpm-workspace.yaml and Cargo [workspace] members are workspace declarations', () => {
    const p = repo({ 'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - \"libs/core\"\n# done\n", 'apps/web/package.json': '{}', 'libs/core/package.json': '{}' });
    expect(workspacePatterns(p)).toEqual(['apps/*', 'libs/core']);
    expect(closureOfRoots([p]).all.map((f) => f.rel)).toEqual(expect.arrayContaining(['apps/web/package.json', 'libs/core/package.json']));
    const c = repo({ 'Cargo.toml': '[workspace]\nresolver = "2"\nmembers = ["crates/a", "crates/b"]\n\n[profile.dev]\n', 'crates/a/Cargo.toml': '', 'crates/b/.cargo/config.toml': '' });
    expect(workspacePatterns(c)).toEqual(['crates/a', 'crates/b']);
    expect(closureOfRoots([c]).all.map((f) => f.rel)).toEqual(expect.arrayContaining(['crates/a/Cargo.toml', 'crates/b/.cargo/config.toml']));
  });
  it('a pattern leaving the root names nothing; extra dirs add their chain', () => {
    const r = repo({ 'package.json': JSON.stringify({ workspaces: ['../*', '/abs'] }), 'deep/er/tsconfig.json': '{}', 'deep/package.json': '{}' });
    expect(closureOfRoots([r]).all.map((f) => f.rel)).toEqual(['package.json']);
    expect(closureOfRoots([r], { dirs: [path.join(r, 'deep', 'er')] }).all.map((f) => f.rel)).toEqual(['deep/er/tsconfig.json', 'deep/package.json', 'package.json']);
  });
  it('closureOf is unchanged by the factoring (no .cargo config, own env files skipped)', () => {
    const r = repo({ 'package.json': '{}', '.cargo/config.toml': '' });
    const compiled = { nodes: [{ type: 'check', id: 'c', run: ['node', '--test'] }], envFiles: [] } as never;
    const c = closureOf(compiled, { repoRoot: r, pathDirs: [] });
    expect(c.all.map((f) => f.rel)).toEqual(['package.json']);
  });
});
