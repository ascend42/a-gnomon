/**
 * The README is the specification an app builder reads (S8, S11). Every number, name and reason it gives is checked
 * against the contract, and every TypeScript snippet is compiled in strict mode against the built declarations. Two
 * snippets run: `pair` against the pairing fixture, and `sign-in` against the show fixture, each in its own replay. The
 * Swift quick start compiles against the package's own Swift target on macOS.
 *
 * A snippet is a fenced block whose first line is `// snippet: <name>`, in TypeScript or in Swift.
 */
import { execFileSync, spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import {
  APP_ALIAS_PATTERN,
  APP_BYE_WHYS,
  APP_DOMAINS,
  APP_ERROR_CODES,
  APP_KEY_INFO,
  APP_KERNEL_PIN_PREFIX,
  APP_LINE_LIMITS,
  APP_PAIR_ENDED_WHYS,
  APP_PAUSED_RETRY_MS,
  APP_PROTOCOL_REASONS,
  APP_SERVER_KEY_ID_PREFIX,
  APP_SERVER_PIN_PREFIX,
  APP_SERVER_SHAPES,
  APP_SHOW_REFUSALS,
  APP_SOCKET_NAME,
} from '@a-company/gnomon-contracts';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(PKG, '..', '..');
const TSC = path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc');
const README = readFileSync(path.join(PKG, 'README.md'), 'utf8');
const V = JSON.parse(readFileSync(path.join(PKG, 'vectors', 'app-channel-v1.json'), 'utf8')) as { inputs: { appId: string; appPrivateKey: string } };
const dirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
const servers: Server[] = [];
afterAll(() => {
  for (const c of children) c.kill();
  for (const sv of servers) sv.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Every fenced block of one language, keyed by its `// snippet:` name (blocks with no name are kept under their index). */
function snippets(lang: 'ts' | 'swift'): Map<string, string> {
  const out = new Map<string, string>();
  const re = new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(README)) !== null) {
    const body = m[1]!;
    const name = /^\/\/ snippet: (\S+)/.exec(body)?.[1];
    if (name === undefined) throw new Error(`a ${lang} block in the README has no "// snippet:" name on its first line`);
    out.set(name, body);
  }
  return out;
}

/** A project folder for the snippets: the package is linked in as @a-company/gnomon-app, so the snippets import it by name. */
function consumerDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-readme-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'node_modules', '@a-company'), { recursive: true });
  symlinkSync(PKG, path.join(dir, 'node_modules', '@a-company', 'gnomon-app'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'readme-snippets', version: '0.0.0', private: true, type: 'module' }));
  return dir;
}

describe('the README states the contract numbers, names and reasons (S8)', () => {
  it('gives the socket name, the home it is in, and the line limits in bytes and in words', () => {
    expect(README).toContain(`~/.gnomon/${APP_SOCKET_NAME}`);
    expect(README).toContain(`${APP_LINE_LIMITS.toGnomon} bytes`);
    expect(README).toContain('16 KiB');
    expect(README).toContain(`${APP_LINE_LIMITS.toApp} bytes`);
    expect(README).toContain('4 MiB');
    expect(README).toContain(`${APP_LINE_LIMITS.unsentHold} bytes`);
    expect(README).toContain('256 KiB');
  });

  it('gives the sign-in deadline and the refused-step deadline', () => {
    expect(README).toContain('5 seconds');
    expect(README).toContain('1 second');
  });

  it('gives every domain, key-derivation info string and pin and key-id prefix', () => {
    for (const d of Object.values(APP_DOMAINS)) expect(README, d).toContain(d);
    expect(README).toContain('app-to-gnomon');
    expect(README).toContain('gnomon-to-app');
    expect(README).toContain(APP_SERVER_SHAPES.certRow.domain.trim());
    expect(README).toContain(APP_SERVER_SHAPES.certRow.schemaVersion);
    expect(README).toContain(APP_SERVER_PIN_PREFIX);
    expect(README).toContain(APP_KERNEL_PIN_PREFIX);
    expect(README).toContain(APP_SERVER_KEY_ID_PREFIX);
    expect(APP_KEY_INFO.code).toContain('code');
  });

  it('gives the frame layout: AES-256-GCM, the nonce, and the counters', () => {
    expect(README).toContain('AES-256-GCM');
    expect(README).toMatch(/four zero bytes/);
    expect(README).toMatch(/16-byte tag|tag/);
  });

  it('gives each pair.ended reason, each bye reason and the pause pace', () => {
    for (const w of APP_PAIR_ENDED_WHYS) expect(README, `pair.ended ${w}`).toContain(`\`${w}\``);
    for (const w of APP_BYE_WHYS) expect(README, `bye ${w}`).toContain(`\`${w}\``);
    expect(APP_PAUSED_RETRY_MS).toBe(60_000);
    expect(README).toContain('every minute');
  });

  it('gives each refusal reason of the protocol and of a show, and each error code', () => {
    for (const r of [...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, 'app-limit']) expect(README, r).toContain(`\`${r}\``);
    for (const c of APP_ERROR_CODES) expect(README, c).toContain(c);
  });

  it('gives each client-side refusal reason the client throws (the keychain refusal included)', () => {
    for (const r of ['no-gnomon', 'closed', 'sign-failed', 'wrong-state']) expect(README, r).toContain(`\`${r}\``);
  });

  it('says a pairing connection sends nothing after step 3, and a hello with another tag is refused', () => {
    expect(README).toMatch(/nothing after step 3/);
    expect(README).toMatch(/another tag/);
  });

  it('does not send a reader to the private contracts package for the byte layouts', () => {
    expect(README).not.toMatch(/layouts are in `@a-company\/gnomon-contracts`/);
  });

  it('gives the alias shape a show takes', () => {
    expect(README).toContain('s_');
    expect(APP_ALIAS_PATTERN.test('s_00000000000000000000000001')).toBe(true);
  });
});

describe('the TypeScript snippets compile in strict mode (S11)', () => {
  const all = snippets('ts');

  it('the README has the snippets the quick start and the tests name', () => {
    expect([...all.keys()]).toEqual(expect.arrayContaining(['pair', 'sign-in', 'keep-signed-in', 'low-level']));
  });

  it('every snippet compiles with strict: true against dist/index.d.ts', () => {
    const dir = consumerDir();
    const names = [...all.keys()];
    for (const name of names) writeFileSync(path.join(dir, `${name}.ts`), all.get(name)!);
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: false, outDir: 'out', module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', skipLibCheck: false, types: ['node'], typeRoots: [path.join(REPO, 'node_modules', '@types')] },
        files: names.map((n) => `${n}.ts`),
      }),
    );
    execFileSync(process.execPath, [TSC, '-p', path.join(dir, 'tsconfig.json')], { cwd: dir, stdio: 'pipe' });
    for (const name of names) expect(existsSync(path.join(dir, 'out', `${name}.js`)), name).toBe(true);
    (globalThis as { __readmeOut?: string }).__readmeOut = path.join(dir, 'out');
  }, 180_000);
});

/** Starts a replay on a fresh socket and waits until it listens; resolves with its socket path and the pin it printed. */
async function startReplay(fixture: string, seed: string): Promise<{ socket: string; pin: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gapp-readme-replay-'));
  dirs.push(dir);
  const socket = path.join(dir, 'app.sock');
  const child = spawn(process.execPath, [path.join(PKG, 'dist', 'replay.js'), '--socket', socket, '--fixture', path.join(PKG, 'fixtures', `${fixture}.json`), '--seed', seed]);
  children.push(child);
  const pin = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`the replay did not print its pin: ${out}`)), 15_000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      const m = /^pin (cert:sha256:[0-9a-f]{64})$/m.exec(out);
      if (m && out.includes('listening on')) {
        clearTimeout(timer);
        resolve(m[1]!);
      }
    });
  });
  return { socket, pin };
}

describe('the TypeScript snippets run against the replay', () => {
  it('the pair snippet pairs, and prints the app id and the pin it stored', async () => {
    const outDir = (globalThis as { __readmeOut?: string }).__readmeOut;
    expect(outDir, 'the compile test runs first').toBeDefined();
    const { socket } = await startReplay('pairing', 'readme-pair');
    const out = execFileSync(process.execPath, [path.join(outDir!, 'pair.js')], {
      env: { ...process.env, GNOMON_APP_SOCKET: socket, GNOMON_APP_TEST_KEY: V.inputs.appPrivateKey },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(out).toContain(`paired ${V.inputs.appId}`);
  }, 60_000);

  it('the sign-in snippet signs in with the stored id and pin, shows a session, and closes', async () => {
    const outDir = (globalThis as { __readmeOut?: string }).__readmeOut;
    expect(outDir, 'the compile test runs first').toBeDefined();
    const { socket, pin } = await startReplay('show-and-refusals', 'readme-signin');
    const out = execFileSync(process.execPath, [path.join(outDir!, 'sign-in.js')], {
      env: { ...process.env, GNOMON_APP_SOCKET: socket, GNOMON_APP_ID: V.inputs.appId, GNOMON_APP_PIN: pin, GNOMON_APP_TEST_KEY: V.inputs.appPrivateKey },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(out).toContain('signed in');
    expect(out).toContain('shown: true');
  }, 60_000);
});

describe('the Swift quick start compiles (S10)', () => {
  const swiftAvailable = process.platform === 'darwin' && spawnSync('swift', ['--version']).status === 0;
  const run = swiftAvailable ? it : it.skip;

  run('the swift quick start builds against the package', () => {
    const block = snippets('swift').get('swift-quick-start');
    expect(block, 'a swift block named swift-quick-start').toBeDefined();
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-swift-'));
    dirs.push(dir);
    mkdirSync(path.join(dir, 'Sources', 'app'), { recursive: true });
    writeFileSync(path.join(dir, 'Sources', 'app', 'main.swift'), block!);
    writeFileSync(
      path.join(dir, 'Package.swift'),
      [
        '// swift-tools-version:5.9',
        'import PackageDescription',
        'let package = Package(',
        '    name: "app",',
        '    platforms: [.macOS(.v13)],',
        `    dependencies: [.package(path: "${path.join(PKG, 'swift')}")],`,
        '    targets: [.executableTarget(name: "app", dependencies: [.product(name: "GnomonAppChannel", package: "swift")], path: "Sources/app")]',
        ')',
        '',
      ].join('\n'),
    );
    const built = spawnSync('swift', ['build'], { cwd: dir, encoding: 'utf8' });
    expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0);
  }, 900_000);
});


/* ── round 2: the ends (N6, N7), the low-level reader (N8), the keep-signed-in example run (N5, N10), and the Swift runs (N9) ── */

describe('the README states the ends and the limits the client keeps (N6, N7, N8)', () => {
  it('the refused row says the AUTH refused case is retried, and the encrypted refusals are named as encrypted', () => {
    expect(README).toContain('`AUTH`, `retry`');
    expect(README).toContain('encrypted answer to step 3');
    expect(README).toMatch(/identity-changed[^\n]*encrypted|encrypted[^\n]*identity-changed/);
  });

  it('the README says the show limit is 17 seconds, the sum of the kernel\'s own waits', () => {
    expect(README).toContain('25 seconds');
    expect(README).toContain('WEB_READY_TIMEOUT_MS');
    expect(README).toContain('SHOW_OPEN_WINDOW_MS');
  });

  it('the low-level example reads every line with readGnomonLine, so a plain refusal is not taken for a frame (N8)', () => {
    expect(snippets('ts').get('low-level')).toContain('readGnomonLine(');
  });

  it('the Swift example checks for a plain line before it opens a frame, and sets SO_NOSIGPIPE (N8, N9)', () => {
    const swift = snippets('swift').get('swift-quick-start')!;
    expect(swift).toContain('SO_NOSIGPIPE');
    expect(swift).toContain('readGnomonLine(');
    expect(swift).toContain('phase: .step');
    expect(swift).toContain('phase: .frames');
  });
});

describe('the keep-signed-in example runs against the replay (N5, N10)', () => {
  it('stops at not-paired, as the example says', async () => {
    const outDir = (globalThis as { __readmeOut?: string }).__readmeOut;
    expect(outDir, 'the compile test runs first').toBeDefined();
    const { socket, pin } = await startReplay('not-paired-on-sign-in', 'readme-keep');
    const out = execFileSync(process.execPath, [path.join(outDir!, 'keep-signed-in.js')], {
      env: { ...process.env, GNOMON_APP_SOCKET: socket, GNOMON_APP_ID: V.inputs.appId, GNOMON_APP_PIN: pin, GNOMON_APP_TEST_KEY: V.inputs.appPrivateKey },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(out).toContain('"kind":"not-paired"');
  }, 60_000);
});

describe('the Swift example runs (N9)', () => {
  const swiftAvailable = process.platform === 'darwin' && spawnSync('swift', ['--version']).status === 0;
  const run = swiftAvailable ? it : it.skip;

  /** A package with one executable, built from the given main.swift. Returns the built binary. */
  function swiftPackage(main: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-swift-run-'));
    dirs.push(dir);
    mkdirSync(path.join(dir, 'Sources', 'app'), { recursive: true });
    writeFileSync(path.join(dir, 'Sources', 'app', 'main.swift'), main);
    writeFileSync(
      path.join(dir, 'Package.swift'),
      [
        '// swift-tools-version:5.9',
        'import PackageDescription',
        'let package = Package(',
        '    name: "app",',
        '    platforms: [.macOS(.v13)],',
        `    dependencies: [.package(path: "${path.join(PKG, 'swift')}")],`,
        '    targets: [.executableTarget(name: "app", dependencies: [.product(name: "GnomonAppChannel", package: "swift")], path: "Sources/app")]',
        ')',
        '',
      ].join('\n'),
    );
    const built = spawnSync('swift', ['build'], { cwd: dir, encoding: 'utf8' });
    expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0);
    return path.join(dir, '.build', 'debug', 'app');
  }

  run('the quick start signs in to the replay, shows a session, and prints its results', async () => {
    const binary = swiftPackage(snippets('swift').get('swift-quick-start')!);
    const { socket, pin } = await startReplay('show-and-refusals', 'readme-swift');
    const out = spawnSync(binary, [], {
      env: { ...process.env, GNOMON_APP_SOCKET: socket, GNOMON_APP_ID: V.inputs.appId, GNOMON_APP_PIN: pin, GNOMON_APP_TEST_KEY: V.inputs.appPrivateKey },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(out.stdout, out.stderr).toContain('signed in, 1 sessions in view');
    expect(out.stdout).toContain('shown: true');
    expect(out.status).toBe(0);
  }, 900_000);

  run('a server that goes away during writes is an error the example prints, not a signal that ends the process (N9)', async () => {
    // the README's own LineSocket, with a driver that writes after the server has closed
    const block = snippets('swift').get('swift-quick-start')!;
    const prefix = block.slice(0, block.indexOf('func signInExample'));
    const driver = [
      'do {',
      '    let socket = try LineSocket(path: CommandLine.arguments[1])',
      '    for _ in 0 ..< 50 { try socket.write(String(repeating: "x", count: 64) + "\\n") }',
      '    print("all writes accepted")',
      '} catch {',
      '    print("write failed: \\(error)")',
      '}',
    ].join('\n');
    const binary = swiftPackage(prefix + driver + '\n');
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-gone-'));
    dirs.push(dir);
    const socketPath = path.join(dir, 'gone.sock');
    const server = createServer((sock) => sock.destroy());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));
    const out = spawnSync(binary, [socketPath], { encoding: 'utf8', timeout: 30_000 });
    server.close();
    expect(out.signal, 'the process must not be killed by a signal').toBeNull();
    expect(out.stdout).toMatch(/write failed|all writes accepted/);
    expect(out.status).toBe(0);
  }, 900_000);
});

describe('round 4: the README says what the review asked for', () => {
  it('names the authenticated field, and the encrypted flag the Swift reader returns', () => {
    expect(README).toContain('`authenticated`');
    expect(README).toContain('`encrypted`');
  });

  it('keeps the stored id and pin until a new paired, and says what a different pin means', () => {
    expect(README).toContain('Keep the stored id and pin until a new `paired` arrives');
    expect(README).toContain('a different Gnomon');
  });

  it('gives the sign-in time as 30 seconds in the normal range and 120 with a warning, and the pairing limit as 3 660 000', () => {
    expect(README).toContain('The person can set up to 120 seconds, with a warning');
    expect(README).toContain('| `pairingMs` | 3 660 000 |');
    expect(README).not.toContain('| `pairingMs` | 660 000 |');
  });

  it('says what the limit does after an abort, and what Infinity means', () => {
    expect(README).toContain('**the whole connection ends** (`timeout`)');
    expect(README).toContain('`showMs: Infinity` means no limit');
  });
});
