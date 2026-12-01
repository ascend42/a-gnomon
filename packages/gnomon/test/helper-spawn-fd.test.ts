// @gnomon-platform: darwin, linux
/**
 * #wrapper-identity (8.2.4, TD-2026-11-30-560, plan C step 2): the `serve` helper gets the wrapper channel as fd 3
 * ONLY in a `--wrapper` launch whose fd 0 is a socket; every other launch spawns it with three pipes and no fd 3.
 * The real check spawns a kernel-shaped child (tsx) whose fd 0 is a socket (node's child 'pipe' is a socketpair on
 * POSIX) or a regular file, has it run HelperProcess.start over a fake pin whose exe reports its own fd 3, and reads
 * the report. POSIX only: the channel is a unix socketpair (Windows has no wrapper socket and never passes fd 3).
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { helperSpawnStdio } from '../src/kernel/identity/helper.js';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER_TS = path.join(PKG, 'src/kernel/identity/helper.ts');

const tmps: string[] = [];
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe('helperSpawnStdio: fd 3 only for a wrapper launch with a socket on fd 0', () => {
  it('the four cases', () => {
    expect(helperSpawnStdio({ wrapper: true, fd0IsSocket: () => true })).toEqual(['pipe', 'pipe', 'pipe', 0]);
    expect(helperSpawnStdio({ wrapper: true, fd0IsSocket: () => false })).toEqual(['pipe', 'pipe', 'pipe']);
    expect(helperSpawnStdio({ wrapper: false, fd0IsSocket: () => true })).toEqual(['pipe', 'pipe', 'pipe']);
    expect(helperSpawnStdio({ wrapper: false, fd0IsSocket: () => false })).toEqual(['pipe', 'pipe', 'pipe']);
  });
  it('an unmarked process never passes fd 3, whatever fd 0 is', () => {
    expect(helperSpawnStdio()).toHaveLength(3);
  });
  it('no kernel source spawns a child with inherited stdio (the channel never leaks as anyone\'s fd 0)', () => {
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.ts$/.test(e.name) && /stdio:[^\n]*'inherit'|stdio:\s*\[\s*0\b|stdio:[^\n]*process\.stdin/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(PKG, p));
      }
    };
    walk(path.join(PKG, 'src'));
    expect(hits).toEqual([]);
  });
});

/** Run a kernel-shaped child with the given fd 0; it starts the helper over a fake pin and returns the exe's report. */
async function helperFd3(o: { mark: boolean; stdin: 'socket' | 'file' }): Promise<string> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-fd3-')));
  tmps.push(dir);
  const out = path.join(dir, 'report');
  const exe = path.join(dir, 'fake-helper');
  // the fake helper: is fd 3 open, and is it a socket? (then it exits; the kernel side sees an exited helper)
  fs.writeFileSync(exe, `#!/bin/sh\nif [ -e /dev/fd/3 ]; then if [ -S /dev/fd/3 ]; then r=fd3-socket; else r=fd3-other; fi; else r=no-fd3; fi\nprintf '%s' "$r" > '${out}.tmp' && mv '${out}.tmp' '${out}'\n`, { mode: 0o755 });
  const script = path.join(dir, 'kernel.mts');
  fs.writeFileSync(
    script,
    [
      `import * as fs from 'node:fs';`,
      `import { HelperProcess, markWrapperChannel } from ${JSON.stringify(HELPER_TS)};`,
      o.mark ? 'markWrapperChannel();' : '',
      `const pin = { exe: ${JSON.stringify(exe)}, recheck() {}, verifier: { verifyRunning() {} } };`,
      `HelperProcess.start(pin as never);`,
      `const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(out)})) { clearInterval(t); process.exit(0); } }, 20);`,
      `setTimeout(() => process.exit(3), 20000);`,
    ].join('\n'),
  );
  const fileIn = path.join(dir, 'stdin.txt');
  fs.writeFileSync(fileIn, '');
  const fd = o.stdin === 'file' ? fs.openSync(fileIn, 'r') : null;
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: PKG, stdio: [fd ?? 'pipe', 'ignore', 'pipe'] });
    let err = '';
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    const code = await new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    child.stdin?.end();
    expect({ code, err: code === 0 ? '' : err }).toEqual({ code: 0, err: '' });
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return fs.readFileSync(out, 'utf8');
}

describe('HelperProcess.start: what the spawned helper actually holds on fd 3', () => {
  it('FALSIFIER: a marked wrapper launch with a socket on fd 0 hands the socket to the helper as fd 3', async () => {
    expect(await helperFd3({ mark: true, stdin: 'socket' })).toBe('fd3-socket');
  }, 30_000);
  it('an unmarked launch with a socket on fd 0 (a terminal or another parent) passes no fd 3', async () => {
    expect(await helperFd3({ mark: false, stdin: 'socket' })).toBe('no-fd3');
  }, 30_000);
  it('a marked launch whose fd 0 is no longer a socket passes no fd 3 (re-checked at every spawn)', async () => {
    expect(await helperFd3({ mark: true, stdin: 'file' })).toBe('no-fd3');
  }, 30_000);
});
