/**
 * The packed package, for real: `npm pack` makes the tarball, its file list must match the allowlist (no build output of
 * the Swift package, no source of the repo), it installs into an empty folder outside the repo, a strict TypeScript file
 * compiles against its declarations (skipLibCheck off, no Node types), and the replay runs from the installed copy.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(PKG, '..', '..');
const TSC = path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc');

/** Every file the tarball may hold, by its path inside the tarball (the `package/` prefix is npm's). */
const ALLOWLIST: RegExp[] = [
  /^package\/package\.json$/,
  /^package\/README\.md$/,
  /^package\/dist\/[^/]+\.js$/,
  /^package\/dist\/[^/]+\.d\.ts$/,
  /^package\/dist\/types\/(gnomon|gnomon-app)\/.+\.d\.ts$/,
  /^package\/schemas\/[^/]+\.schema\.json$/,
  /^package\/schemas\/index\.json$/,
  /^package\/vectors\/[^/]+\.json$/,
  /^package\/fixtures\/[^/]+\.json$/,
  /^package\/swift\/Package\.swift$/,
  /^package\/swift\/Sources\/.+\.swift$/,
  /^package\/swift\/Tests\/.+\.swift$/,
];

describe('the packed package', () => {
  it('builds, packs with the allowlisted files only, installs outside the repo, and works', async () => {
    const packDir = mkdtempSync(path.join(tmpdir(), 'gapp-pack-'));
    const consumer = mkdtempSync(path.join(tmpdir(), 'gapp-consumer-'));
    try {
      // 1. the tarball and its file list
      // npm 11 keys its answer by package name
      const report = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', packDir], { cwd: PKG, encoding: 'utf8' })) as Record<string, { filename: string; files: Array<{ path: string }> }>;
      const packed = [Object.values(report)[0]!];
      const files = packed[0]!.files.map((f) => `package/${f.path}`);
      const stray = files.filter((f) => !ALLOWLIST.some((re) => re.test(f)));
      expect(stray, 'files outside the allowlist').toEqual([]);
      expect(files.some((f) => f.includes('.build'))).toBe(false);
      expect(files).toContain('package/dist/index.d.ts');
      expect(files).toContain('package/dist/index.js');

      // 2. install into an empty folder outside the repo (no dependencies: nothing is fetched)
      writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', version: '0.0.0', private: true, type: 'module' }));
      const tarball = path.join(packDir, packed[0]!.filename);
      execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball], { cwd: consumer, stdio: 'pipe' });
      const installed = path.join(consumer, 'node_modules', '@a-company', 'gnomon-app');
      expect(existsSync(path.join(installed, 'dist', 'index.js'))).toBe(true);
      expect(existsSync(path.join(consumer, 'node_modules', '.bin', 'gnomon-app-replay'))).toBe(true);

      // 3. a strict consumer compiles against the declarations: skipLibCheck off, no Node types, NodeNext resolution
      writeFileSync(
        path.join(consumer, 'consumer.ts'),
        [
          "import { AppClient, encodeRequest, parseFromGnomon, validateMessage, type AppMode, type HelloPayload, type ResultPayload, type SessionPayload } from '@a-company/gnomon-app';",
          "const mode: AppMode = 'pair';",
          "const agent: SessionPayload['agent'] = 'codex'; // an agent this version does not know still type-checks",
          "const hello: HelloPayload = { protocols: ['gnomon-app:v1'], mode, commit: 'AAAA' };",
          "const result: ResultPayload | undefined = undefined;",
          "const client = new AppClient({ mode, publicKey: 'AAAA', sign: (m: Uint8Array) => m });",
          "const line: string = encodeRequest(1, 'hello', { ...hello });",
          "const parsed = parseFromGnomon(line);",
          "void [client, parsed, result, validateMessage('waiting', { state: 'waiting' })];",
          '',
        ].join('\n'),
      );
      writeFileSync(
        path.join(consumer, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, skipLibCheck: false, noEmit: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', types: [] },
          files: ['consumer.ts'],
        }),
      );
      execFileSync(process.execPath, [TSC, '-p', path.join(consumer, 'tsconfig.json')], { cwd: consumer, stdio: 'pipe' });

      // 4. the replay from the installed copy, on a socket in a fresh folder
      const socketDir = mkdtempSync(path.join(tmpdir(), 'gapp-sock-'));
      const socket = path.join(socketDir, 'app.sock');
      // through the bin link npm made (M2): that is how a developer runs it, and its argv[1] is the link's path
      const bin = path.join(consumer, 'node_modules', '.bin', 'gnomon-app-replay');
      const child = spawn(process.execPath, [bin, '--socket', socket, '--fixture', path.join(installed, 'fixtures', 'pairing.json')]);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error('the installed replay did not listen'));
        }, 15_000);
        child.stdout.on('data', (chunk: Buffer) => {
          if (chunk.toString('utf8').includes('listening on')) {
            clearTimeout(timer);
            child.kill('SIGTERM');
            rmSync(socketDir, { recursive: true, force: true });
            resolve();
          }
        });
        child.on('exit', (code) => {
          if (code !== null && code !== 0) {
            clearTimeout(timer);
            reject(new Error(`the installed replay exited with ${code}`));
          }
        });
      });
    } finally {
      rmSync(packDir, { recursive: true, force: true });
      rmSync(consumer, { recursive: true, force: true });
    }
  }, 180_000);

  it('the package.json names one declaration file and no contract package', () => {
    const manifest = JSON.parse(readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { types: string; exports: Record<string, { types?: string }>; dependencies?: object; version: string; private?: boolean };
    expect(manifest.types).toBe('./dist/index.d.ts');
    expect(manifest.exports['.']!.types).toBe('./dist/index.d.ts');
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.version).toBe('1.0.0');
    expect(manifest.private).toBeUndefined();
  });
});
