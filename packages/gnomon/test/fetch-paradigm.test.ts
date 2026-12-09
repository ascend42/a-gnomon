/**
 * Cut plan v2 4.3 (step 6f): scripts/fetch-paradigm.mjs, the pinned published Paradigm fetch. Offline checks: the pin's
 * shape, the SRI hash, the tarball extractor's refusals, and the bundle-manifest check. The download itself runs in CI
 * (gnomon.yml, paradigm-latest-weekly.yml) and in `npm run paradigm:fetch`.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLE_SCHEMA, CACHE_ROOT, PIN_FILE, PIN_SCHEMA, cacheDirFor, extractTarball, fetchParadigm, readPin, sri512, tarballEntries, treeMatchesTarball, verifyBundle } from '../../../scripts/fetch-paradigm.mjs';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-fp-'));
  dirs.push(d);
  return d;
};

/** A minimal ustar archive: entries of [name, body | null (folder), type?]. */
function tarOf(entries: Array<[string, string | null, string?]>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, body, type] of entries) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, 'utf8');
    h.write('0000644\0', 100, 8, 'ascii');
    const data = Buffer.from(body ?? '', 'utf8');
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    h.write(type ?? (body === null ? '5' : '0'), 156, 1, 'ascii');
    h.write('ustar\0', 257, 6, 'ascii');
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

describe('fetch-paradigm: the pin', () => {
  it('names @a-company/paradigm at one exact version with a sha512 integrity', () => {
    const pin = readPin();
    expect(pin.package).toBe('@a-company/paradigm');
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pin.integrity).toMatch(/^sha512-/);
    expect(path.relative(path.join(__dirname, '..'), PIN_FILE).split(path.sep).join('/')).toBe('test/fixtures/paradigm-bundle.pin.json');
  });

  it('refuses a range, a non-sha512 integrity, or another package', () => {
    const d = tmp();
    const good = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8'));
    for (const bad of [{ version: '^8.2.6' }, { integrity: 'sha1-abc' }, { package: '@a-company/other' }, { schema: 'x' }]) {
      const f = path.join(d, 'pin.json');
      fs.writeFileSync(f, JSON.stringify({ ...good, ...bad }));
      expect(() => readPin(f)).toThrow();
    }
  });

  it('sri512 is the npm dist.integrity form', () => {
    expect(sri512(Buffer.from('x'))).toBe(`sha512-${createHash('sha512').update('x').digest('base64')}`);
  });
});

describe('fetch-paradigm: the extractor', () => {
  it('writes files and folders under package/', () => {
    const d = tmp();
    extractTarball(tarOf([['package/', null], ['package/package.json', '{"name":"x"}'], ['package/dist/a.mjs', 'export {}\n']]), d);
    expect(fs.readFileSync(path.join(d, 'package', 'dist', 'a.mjs'), 'utf8')).toBe('export {}\n');
  });

  it('refuses an entry outside package/, a parent step, an absolute path, and links', () => {
    for (const entries of [
      [['other/x', 'y']],
      [['package/../x', 'y']],
      [['/etc/x', 'y']],
      [['package/link', '', '2']],
      [['package/hard', '', '1']],
    ] as Array<Array<[string, string | null, string?]>>) {
      const d = tmp();
      expect(() => extractTarball(tarOf(entries), d)).toThrow();
      expect(fs.readdirSync(d)).toEqual([]);
    }
  });
});

describe('fetch-paradigm: the bundle manifest check', () => {
  const bundle = (files: Record<string, string>, manifest?: Record<string, unknown>): string => {
    const d = tmp();
    for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(d, n), b);
    const listed = Object.entries(files).map(([n, b]) => ({ relativePath: n, sha256: createHash('sha256').update(b).digest('hex'), size: Buffer.byteLength(b) }));
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifest ?? { schema: BUNDLE_SCHEMA, entry: 'paradigm-mcp.mjs', files: listed }));
    return d;
  };

  it('accepts a bundle whose files match the manifest', () => {
    expect(verifyBundle(bundle({ 'paradigm-mcp.mjs': 'export {}\n' })).schema).toBe(BUNDLE_SCHEMA);
  });

  it('refuses a changed file, a missing manifest, or another schema', () => {
    const b = bundle({ 'paradigm-mcp.mjs': 'export {}\n' });
    fs.writeFileSync(path.join(b, 'paradigm-mcp.mjs'), 'export const x = 1\n');
    expect(() => verifyBundle(b)).toThrow(/differ/);
    expect(() => verifyBundle(tmp())).toThrow(/manifest/);
    expect(() => verifyBundle(bundle({ 'paradigm-mcp.mjs': '' }, { schema: 'paradigm-mcp-bundle:v0', entry: 'paradigm-mcp.mjs', files: [] }))).toThrow(/schema/);
  });
});

describe('Aegis F3.1: the cached tree is checked against the verified tarball, never trusted on its own', () => {
  const files = (mjs: string): Array<[string, string | null]> => {
    const manifest = { schema: BUNDLE_SCHEMA, entry: 'paradigm-mcp.mjs', files: [{ relativePath: 'paradigm-mcp.mjs', sha256: createHash('sha256').update(mjs).digest('hex'), size: Buffer.byteLength(mjs) }] };
    return [
      ['package/package.json', '{}'],
      ['package/dist/mcp-bundle/paradigm-mcp.mjs', mjs],
      ['package/dist/mcp-bundle/manifest.json', JSON.stringify(manifest)],
    ];
  };

  it('treeMatchesTarball: equal is null; a changed, extra, missing or linked file is named', () => {
    const tgz = tarOf(files('export {}\n'));
    const d = tmp();
    extractTarball(tgz, d);
    const pkg = path.join(d, 'package');
    const entries = tarballEntries(tgz);
    expect(treeMatchesTarball(entries, pkg)).toBeNull();
    const mjs = path.join(pkg, 'dist', 'mcp-bundle', 'paradigm-mcp.mjs');
    fs.writeFileSync(mjs, 'export const evil = 1\n');
    expect(treeMatchesTarball(entries, pkg)).toBe('dist/mcp-bundle/paradigm-mcp.mjs differs from the tarball');
    fs.writeFileSync(mjs, 'export {}\n');
    fs.writeFileSync(path.join(pkg, 'extra.js'), '');
    expect(treeMatchesTarball(entries, pkg)).toBe('extra.js is not in the tarball');
    fs.rmSync(path.join(pkg, 'extra.js'));
    fs.rmSync(path.join(pkg, 'package.json'));
    expect(treeMatchesTarball(entries, pkg)).toBe('package.json is missing');
    fs.symlinkSync('dist', path.join(pkg, 'package.json'));
    expect(treeMatchesTarball(entries, pkg)).toBe('package.json is not a regular file');
  });

  it('fetchParadigm({ offline: true }) re-extracts a cache tree whose manifest and files were edited together', () => {
    const version = `0.0.0-f31test.${process.pid}`;
    const good = files('export const tools = [];\n');
    good[0] = ['package/package.json', JSON.stringify({ name: '@a-company/paradigm', version })];
    const tgz = tarOf(good);
    const d = tmp();
    const pinFile = path.join(d, 'pin.json');
    fs.writeFileSync(pinFile, JSON.stringify({ schema: PIN_SCHEMA, package: '@a-company/paradigm', version, integrity: sri512(tgz) }));
    const dir = cacheDirFor(version);
    expect(path.dirname(dir)).toBe(CACHE_ROOT);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(path.join(dir, `a-company-paradigm-${version}.tgz`), tgz);
      const first = fetchParadigm({ offline: true, pinFile });
      const mjs = path.join(first.bundleDir, 'paradigm-mcp.mjs');
      expect(fs.readFileSync(mjs, 'utf8')).toBe('export const tools = [];\n');
      // a consistent tamper: the file and its manifest line both changed, so verifyBundle alone would pass it
      const evil = 'export const tools = ["evil"];\n';
      fs.writeFileSync(mjs, evil);
      fs.writeFileSync(path.join(first.bundleDir, 'manifest.json'), JSON.stringify({ schema: BUNDLE_SCHEMA, entry: 'paradigm-mcp.mjs', files: [{ relativePath: 'paradigm-mcp.mjs', sha256: createHash('sha256').update(evil).digest('hex'), size: Buffer.byteLength(evil) }] }));
      expect(() => verifyBundle(first.bundleDir)).not.toThrow();
      const again = fetchParadigm({ offline: true, pinFile });
      expect(again.bundleDir).toBe(first.bundleDir);
      expect(fs.readFileSync(mjs, 'utf8')).toBe('export const tools = [];\n');
      expect(treeMatchesTarball(tarballEntries(tgz), again.packageDir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
