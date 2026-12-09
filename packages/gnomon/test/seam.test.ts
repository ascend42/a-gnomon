/**
 * #gnomon-launcher seam.json (D5, gnomon split; cut plan v2 section 4.2 and 4.1 item 3): @a-company/gnomon publishes
 * the facts paradigm's tests compare against, so paradigm never reads Gnomon's source. Today: the launcher API id and
 * the kernel's repoId rule (local-session.ts repoIdOf: `.gnomon/project.yaml` repoId when it matches the pattern, else
 * `path:` + the first 16 hex of sha256(realpath(cwd))). This test keeps seam.json and the kernel in agreement: the
 * pattern is the regex repoIdOf runs, and every vector gives the kernel's answer.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoIdOf } from '../src/kernel/supervisor/local-session.js';
// @ts-expect-error -- plain .js launcher, no declarations
import { LAUNCHER_API } from '../launcher/launch.js';
import { PKG_ROOT } from './helpers.js';

interface Seam {
  schema: string;
  launcherApi: string;
  repoId: { file: string; pattern: string; flags: string; fallback: { prefix: string; digest: string; of: string; hexChars: number }; vectors: Array<{ projectYaml: string | null; repoId: string | null }> };
}
const seam = JSON.parse(readFileSync(path.join(PKG_ROOT, 'seam.json'), 'utf8')) as Seam;
const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as { files: string[]; exports: Record<string, unknown> };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('#gnomon-launcher seam.json', () => {
  it('is gnomon-seam:v1, names the launcher\'s API id, and ships (files + exports)', () => {
    expect(seam.schema).toBe('gnomon-seam:v1');
    expect(seam.launcherApi).toBe(LAUNCHER_API);
    expect(pkg.files).toContain('seam.json');
    expect(pkg.exports['./seam.json']).toBe('./seam.json');
  });

  it('repoId.pattern and flags are the regex the kernel\'s repoIdOf runs', () => {
    const literal = `/${seam.repoId.pattern}/${seam.repoId.flags}`;
    expect(repoIdOf.toString()).toContain(literal); // the function as loaded
    const file = readFileSync(path.join(PKG_ROOT, 'src', 'kernel', 'supervisor', 'local-session.ts'), 'utf8');
    const at = file.indexOf('export function repoIdOf(');
    const src = file.slice(at, file.indexOf('\n}\n', at));
    expect(src).toContain(literal);
    expect(src).toContain("path.join(cwd, '.gnomon', 'project.yaml')");
    expect(src).toContain('fs.realpathSync(cwd)');
    expect(src).toContain(".digest('hex').slice(0, 16)}`");
    expect(seam.repoId.file).toBe('.gnomon/project.yaml');
    expect(seam.repoId.fallback).toEqual({ prefix: 'path:', digest: 'sha256', of: 'realpath(cwd)', hexChars: 16 });
  });

  it('every vector gives the kernel\'s answer (repoId null = the path fallback)', () => {
    expect(seam.repoId.vectors.length).toBeGreaterThanOrEqual(8);
    expect(seam.repoId.vectors.some((v) => v.repoId === null)).toBe(true);
    expect(seam.repoId.vectors.some((v) => v.repoId !== null)).toBe(true);
    const re = new RegExp(seam.repoId.pattern, seam.repoId.flags);
    for (const v of seam.repoId.vectors) {
      const cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-seam-')));
      dirs.push(cwd);
      if (v.projectYaml !== null) {
        mkdirSync(path.join(cwd, '.gnomon'));
        writeFileSync(path.join(cwd, '.gnomon', 'project.yaml'), v.projectYaml);
      }
      const fallback = `${seam.repoId.fallback.prefix}${createHash('sha256').update(cwd).digest('hex').slice(0, seam.repoId.fallback.hexChars)}`;
      const want = v.repoId ?? fallback;
      expect(repoIdOf(cwd), JSON.stringify(v)).toBe(want);
      // the published pattern alone reproduces it (what a consumer of seam.json runs)
      const m = v.projectYaml === null ? null : re.exec(v.projectYaml);
      expect(m ? m[1] : null, JSON.stringify(v)).toBe(v.repoId);
    }
  });
});
