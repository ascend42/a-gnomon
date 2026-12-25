/**
 * The replay as the command it is installed as: through a bin link (node_modules/.bin/gnomon-app-replay points at
 * dist/replay.js), which Node starts with argv[1] set to the link's own path. M2: that start must run main. M3: the
 * replay prints its pin when it listens, so an app's stored expectedPin can match it.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appCertPin } from '@a-company/gnomon-contracts';
import { throwawayIdentity } from '../src/replay.ts';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLAY = path.join(PKG, 'dist', 'replay.js');
const children: ChildProcessWithoutNullStreams[] = [];
const dirs: string[] = [];

afterAll(() => {
  for (const c of children) c.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Starts the replay through `command` (argv: the replay's own arguments) and resolves with its output once it listens. */
function startThrough(command: string[], socket: string): Promise<string> {
  const child = spawn(process.execPath, [...command, '--socket', socket, '--fixture', path.join(PKG, 'fixtures', 'reconnect.json'), '--seed', 'bin-test']);
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no listen line, got: ${out}`)), 15_000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('listening on') && out.includes('pin ')) {
        clearTimeout(timer);
        resolve(out);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the replay exited with ${code} before it listened; output: ${out}`));
    });
  });
}

describe('gnomon-app-replay through its bin link', () => {
  it('the built replay exists (npm run build first)', () => {
    expect(existsSync(REPLAY), 'run npm run build in packages/gnomon-app').toBe(true);
  });

  it('starts when run through a link, the way npm installs the bin (M2)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-bin-'));
    dirs.push(dir);
    const link = path.join(dir, 'gnomon-app-replay');
    symlinkSync(REPLAY, link);
    const out = await startThrough([link], path.join(dir, 'app.sock'));
    expect(out).toContain('listening on');
  });

  it('prints the pin it proves, the same pin every time for one seed (M3)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gapp-pin-'));
    dirs.push(dir);
    const out = await startThrough([REPLAY], path.join(dir, 'app.sock'));
    const printed = /^pin (cert:sha256:[0-9a-f]{64})$/m.exec(out);
    expect(printed, out).not.toBeNull();
    const expected = appCertPin(Buffer.from((throwawayIdentity(Date.now(), 'bin-test').server as { certKey: string }).certKey, 'base64'));
    expect(printed![1]).toBe(expected);
  });
});
