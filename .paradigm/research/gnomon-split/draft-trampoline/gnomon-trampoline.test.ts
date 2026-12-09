/**
 * DRAFT (a-gnomon step 6g, for Aegis in step 8; lands in a-paradigm as packages/paradigm/tests/gnomon-trampoline.test.ts
 * in step 10). #gnomon-shim as a trampoline (D5, gnomon-split cut plan v2 section 4.2): the static test (node: built-ins
 * only; exactly one dynamic import(), of the checked launcher path; launch gets argv only; no require; no spawn of
 * process.execPath) and the behaviour on fixture install trees (a fake gnomon whose launcher records its argv).
 * It finds the trampoline at ../bin/gnomon.js (its a-paradigm home) or beside this file (the draft folder).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRAMPOLINE = [path.resolve(HERE, '..', 'bin', 'gnomon.js'), path.join(HERE, 'gnomon.js')].find((p) => existsSync(p))!;
const SRC = readFileSync(TRAMPOLINE, 'utf8');
const PIN = '8.2.6';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('#gnomon-shim trampoline: static', () => {
  it('imports only node: built-ins', () => {
    const specs = [...SRC.matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((s) => !s.startsWith('node:'))).toEqual([]);
    expect(SRC).not.toMatch(/^\s*import\s*['"]/m);
  });

  it('has exactly one dynamic import(), whose argument is the checked launcher path', () => {
    const calls = [...SRC.matchAll(/\bimport\s*\(([^;]*?)\);/g)].map((m) => m[1]!.trim());
    expect(calls).toEqual(['pathToFileURL(found.launcher).href']);
    // found.launcher only ever comes from findLauncher, after its checks
    expect(SRC).toMatch(/const found = findLauncher\(\);/);
    expect([...SRC.matchAll(/\bfound\s*=/g)]).toHaveLength(1);
    expect(SRC).toMatch(/return \{ launcher \};/);
  });

  it('calls launch with argv only, once', () => {
    const calls = [...SRC.matchAll(/\.launch\(([^)]*\)?)\)/g)].map((m) => m[1]);
    expect(calls).toEqual(['process.argv.slice(2)']);
    expect(SRC).not.toMatch(/\brun\s*\(/);
  });

  it('no require, no eval, no child process, no process.execPath', () => {
    expect(SRC).not.toMatch(/\brequire\s*[(.]/);
    for (const m of SRC.matchAll(/\bcreateRequire\s*\(/g)) expect(SRC.slice(m.index)).toMatch(/^createRequire\s*\([^()]*\)\s*\.resolve\s*\(/);
    expect(SRC).not.toMatch(/\beval\s*\(|new\s+Function\s*\(|node:vm|node:child_process|process\.execPath/);
  });
});

/** paradigm (pin) at <root>/lib/node_modules/@a-company/paradigm with this trampoline, and optionally a fake gnomon. */
function tree(o: { pin?: string | null; gnomon?: string | null; api?: string; where?: 'nested' | 'hoisted' | 'higher'; launcher?: 'file' | 'missing' | 'symlink-out' } = {}): { root: string; bin: string; gnomon: string } {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-trampoline-')));
  dirs.push(root);
  const nm = path.join(root, 'lib', 'node_modules');
  const paradigm = path.join(nm, '@a-company', 'paradigm');
  mkdirSync(path.join(paradigm, 'bin'), { recursive: true });
  const pin = o.pin === undefined ? PIN : o.pin;
  writeFileSync(path.join(paradigm, 'package.json'), JSON.stringify({ name: '@a-company/paradigm', type: 'module', ...(pin ? { dependencies: { '@a-company/gnomon': pin } } : {}) }));
  copyFileSync(TRAMPOLINE, path.join(paradigm, 'bin', 'gnomon.js'));
  const base = o.where === 'hoisted' ? nm : o.where === 'higher' ? path.join(root, 'node_modules') : path.join(paradigm, 'node_modules');
  const gnomon = path.join(base, '@a-company', 'gnomon');
  const version = o.gnomon === undefined ? PIN : o.gnomon;
  if (version !== null) {
    mkdirSync(path.join(gnomon, 'launcher'), { recursive: true });
    writeFileSync(path.join(gnomon, 'package.json'), JSON.stringify({ name: '@a-company/gnomon', version, type: 'module' }));
    const body = `export const LAUNCHER_API = ${JSON.stringify(o.api ?? 'gnomon-launcher:v1')};\nexport async function launch(argv) { process.stdout.write(JSON.stringify({ argv, args: arguments.length })); return 5; }\n`;
    if (o.launcher === 'symlink-out') {
      const out = path.join(root, 'elsewhere.js');
      writeFileSync(out, body);
      symlinkSync(out, path.join(gnomon, 'launcher', 'launch.js'));
    } else if (o.launcher !== 'missing') writeFileSync(path.join(gnomon, 'launcher', 'launch.js'), body);
  }
  mkdirSync(path.join(root, 'bin'));
  symlinkSync(path.join(paradigm, 'bin', 'gnomon.js'), path.join(root, 'bin', 'gnomon'));
  return { root, bin: path.join(root, 'bin', 'gnomon'), gnomon };
}
const runBin = (bin: string, args: string[] = []) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

describe('#gnomon-shim trampoline: behaviour', () => {
  it('calls the pinned gnomon\'s launch(argv) in process and exits with its code (nested and hoisted)', () => {
    for (const where of ['nested', 'hoisted'] as const) {
      const r = runBin(tree({ where }).bin, ['identity', 'status']);
      expect(r.stderr).toBe('');
      expect(JSON.parse(r.stdout)).toEqual({ argv: ['identity', 'status'], args: 1 });
      expect(r.status).toBe(5);
    }
  });

  it('without gnomon: the REINSTALL line, exit 69', () => {
    const r = runBin(tree({ gnomon: null }).bin);
    expect(r.status).toBe(69);
    expect(r.stderr).toBe('Gnomon is not installed beside paradigm; reinstall with: npm i -g @a-company/paradigm\n');
  });

  it.each([
    ['no pin', { pin: null }, /pins no exact @a-company\/gnomon version/],
    ['a range, not a pin', { pin: '^8.2.6' }, /pins no exact @a-company\/gnomon version/],
    ['another gnomon version', { gnomon: '8.2.5' }, /is 8\.2\.5, but this paradigm needs 8\.2\.6/],
    ['a gnomon planted higher in the path', { where: 'higher' }, /outside this paradigm install; refused/],
    ['no launcher (a gnomon from before 8.2.6)', { launcher: 'missing' }, /has no launcher\/launch\.js/],
    ['a launcher symlinked out of the package', { launcher: 'symlink-out' }, /is not a regular file inside .*; refused/],
    ['an unknown launcher API', { api: 'gnomon-launcher:v9' }, /speaks launcher API gnomon-launcher:v9, not one this paradigm accepts/],
  ] as const)('refuses %s: one line, exit 69, nothing launched', (_n, o, want) => {
    const r = runBin(tree(o as Parameters<typeof tree>[0]).bin, ['up']);
    expect(r.status).toBe(69);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(want);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
  });
});
