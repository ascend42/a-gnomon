/**
 * Founder TD (Constellation listens on a random port and records it in connection.json): the kernel's unsandboxed read
 * of a declared loopback file (src/kernel/modhost/loopback-file.ts). Fixed path under the app-data dir, no symlink
 * anywhere below it, the uid's, a regular file, a size cap, a port 1024..65535; everything else fails closed with a
 * reason. POSIX only (uid ownership and symlinks); the manifest and profile halves are in test/mod-mcp-network.test.ts.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDataDirOf, LOOPBACK_FILE_MAX_BYTES, loopbackFilePortsOf, readLoopbackFilePort } from '../src/kernel/modhost/loopback-file.js';

describe('founder TD: readLoopbackFilePort', () => {
  let root: string;
  let base: string;
  const entry = { fromFile: 'Constellation/connection.json', key: 'port' };
  const write = (body: string): void => {
    const d = path.join(base, 'Constellation');
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'connection.json'), body, { mode: 0o600 });
  };
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lbfile-')));
    base = path.join(root, 'Application Support');
    fs.mkdirSync(base, { recursive: true });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reads the key of a well-formed file (Constellation shape), the ephemeral range included', () => {
    write(JSON.stringify({ port: 55123, token: 'x'.repeat(64), pid: 1, version: '1.0.0' }));
    expect(readLoopbackFilePort(base, entry)).toEqual({ ok: true, port: 55123, file: path.join(base, 'Constellation', 'connection.json') });
    expect(loopbackFilePortsOf(base, [entry])).toEqual({ ports: [55123], refused: [] });
  });

  it('the macOS app-data dir is ~/Library/Application Support', () => {
    expect(appDataDirOf('/Users/u', 'darwin')).toBe('/Users/u/Library/Application Support');
  });

  it('missing file or directory: no port, said why', () => {
    fs.rmSync(path.join(base, 'Constellation'), { recursive: true, force: true });
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'missing' });
    const r = loopbackFilePortsOf(base, [entry]);
    expect(r.ports).toEqual([]);
    expect(r.refused).toEqual(["localhost port from Constellation's connection.json: missing (no loopback allow)"]);
  });

  it('a symlinked file or directory is refused', () => {
    const real = path.join(root, 'elsewhere.json');
    fs.writeFileSync(real, JSON.stringify({ port: 5555 }));
    const d = path.join(base, 'Constellation');
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d);
    fs.symlinkSync(real, path.join(d, 'connection.json'));
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'symlink' });
    fs.rmSync(d, { recursive: true, force: true });
    const realDir = path.join(root, 'realdir');
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(path.join(realDir, 'connection.json'), JSON.stringify({ port: 5555 }));
    fs.symlinkSync(realDir, d);
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'symlink: Constellation' });
    fs.rmSync(d);
  });

  it('a file of another owner is refused (the uid seam stands in for a foreign uid)', () => {
    write(JSON.stringify({ port: 5555 }));
    const other = (process.getuid?.() ?? 0) + 1;
    expect(readLoopbackFilePort(base, entry, { uid: other })).toMatchObject({ ok: false, why: 'not yours: Constellation' });
    // the directory passes for its owner; the file itself is checked too
    expect(readLoopbackFilePort(base, { fromFile: 'connection.json', key: 'port' }, { uid: other })).toMatchObject({ ok: false });
    fs.writeFileSync(path.join(base, 'connection.json'), JSON.stringify({ port: 5555 }));
    expect(readLoopbackFilePort(base, { fromFile: 'connection.json', key: 'port' }, { uid: other })).toMatchObject({ ok: false, why: 'not yours' });
    expect(readLoopbackFilePort(base, { fromFile: 'connection.json', key: 'port' })).toMatchObject({ ok: true, port: 5555 });
    fs.rmSync(path.join(base, 'connection.json'));
  });

  it('not a regular file (a directory, a fifo) is refused', () => {
    const d = path.join(base, 'Constellation');
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(path.join(d, 'connection.json'), { recursive: true });
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'not a regular file' });
  });

  it('too large, bad JSON, no key, or a port out of range: no port', () => {
    write(JSON.stringify({ port: 5555, pad: 'x'.repeat(LOOPBACK_FILE_MAX_BYTES) }));
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: `larger than ${LOOPBACK_FILE_MAX_BYTES} bytes` });
    write('{"port": 5555');
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'not JSON' });
    write('[5555]');
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'no port' });
    write(JSON.stringify({ token: 'x' }));
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: false, why: 'no port' });
    for (const port of [0, 80, 1023, 65536, 4747.5, '4747', null, -1]) {
      write(JSON.stringify({ port }));
      expect(readLoopbackFilePort(base, entry), String(port)).toMatchObject({ ok: false, why: 'port is not a port 1024..65535' });
    }
    write(JSON.stringify({ port: 1024 }));
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: true, port: 1024 });
    write(JSON.stringify({ port: 65535 }));
    expect(readLoopbackFilePort(base, entry)).toMatchObject({ ok: true, port: 65535 });
  });

  it('a path that escapes the app-data dir is refused before any read', () => {
    for (const fromFile of ['../x.json', '/etc/hosts', 'a/../../b']) expect(readLoopbackFilePort(base, { fromFile, key: 'port' })).toMatchObject({ ok: false });
  });
});
