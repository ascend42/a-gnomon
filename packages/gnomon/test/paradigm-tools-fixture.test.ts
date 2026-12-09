/**
 * Cut plan v2 4.1 item 2 (step 6f): Gnomon's own copy of Paradigm's staged tools/list and op-annotations
 * (test/fixtures/paradigm-tools-list.json, paradigm-tool-annotations.json) must match the REAL published bundle at the
 * pinned version (test/fixtures/paradigm-bundle.pin.json). Regenerate with
 * `node packages/gnomon/scripts/paradigm-tools-fixture.mjs --write`.
 * GNOMON_PARADIGM_BUNDLE points the check at another bundle (the weekly `latest` job).
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureProblems, liveList } from '../scripts/paradigm-tools-fixture.mjs';
import { PKG_ROOT } from './helpers.js';

const PIN = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'test', 'fixtures', 'paradigm-bundle.pin.json'), 'utf8')) as { version: string };
const BUNDLE = process.env.GNOMON_PARADIGM_BUNDLE || path.join(PKG_ROOT, '..', '..', '.cache', 'paradigm', PIN.version, 'package', 'dist', 'mcp-bundle');

describe('the Paradigm tool-list fixtures match the pinned published bundle', () => {
  it('names the same tools as the staged tools/list and carries the same op-annotations', async () => {
    expect(fs.existsSync(path.join(BUNDLE, 'manifest.json')), 'run `node scripts/fetch-paradigm.mjs` (the pinned published @a-company/paradigm bundle)').toBe(true);
    const live = await liveList(BUNDLE);
    expect(live.tools.length).toBeGreaterThan(0);
    expect(fixtureProblems(live), 'regenerate with `node packages/gnomon/scripts/paradigm-tools-fixture.mjs --write`').toEqual([]);
  }, 60_000);
});
