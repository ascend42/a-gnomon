/**
 * G-TNT-41 (8.2.4 D4, arky-d4-plan §1 C3 + Addendum 3; spec §3.4.6): Gnomon never writes `sandbox.enabled`, and a
 * settings layer the child reads that sets it is refused by the same per-spawn / mid-session scan as law 7.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sandboxSettingHits, writesCcSandbox, CC_SANDBOX_KEY } from '../src/kernel/runner/settings-guard.js';
import { law7Scan } from '../src/kernel/runner/preflight.js';
import { fileLayers } from '../src/kernel/budget/billing.js';
import { buildSessionPolicy, claudePermissions } from '../src/kernel/manifest/policy.js';
import { REPO_CONTEXT_SETTINGS } from '../src/kernel/supervisor/repo-context.js';
import { GOLDEN_INPUT } from './fixtures/session-golden-input.js';

let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('G-TNT-41 the Claude Code sandbox settings guard', () => {
  it('a layer that turns sandbox on is a hit (any value but absent or false; a non-object sandbox too); mcp layers are not settings', () => {
    const L = (json: unknown, kind: 'settings' | 'mcp' = 'settings') => [{ where: 'user:settings.json', json, kind }];
    expect(sandboxSettingHits(L({ sandbox: { enabled: true } }))).toEqual([{ where: 'user:settings.json', key: CC_SANDBOX_KEY }]);
    expect(sandboxSettingHits(L({ sandbox: { enabled: 'yes' } }))).toHaveLength(1);
    expect(sandboxSettingHits(L({ sandbox: { enabled: 1, failIfUnavailable: true } }))).toHaveLength(1);
    expect(sandboxSettingHits(L({ sandbox: true }))).toHaveLength(1);
    expect(sandboxSettingHits(L({ sandbox: [] }))).toHaveLength(1);
    expect(sandboxSettingHits(L({ sandbox: { enabled: false } }))).toEqual([]);
    expect(sandboxSettingHits(L({ sandbox: {} }))).toEqual([]);
    expect(sandboxSettingHits(L({ sandbox: null }))).toEqual([]);
    expect(sandboxSettingHits(L({ permissions: {} }))).toEqual([]);
    expect(sandboxSettingHits(L({ sandbox: { enabled: true } }, 'mcp'))).toEqual([]);
  });

  it('law7Scan refuses it from a project settings file, beside any billing hit', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-sbguard-'));
    const f = path.join(dir, 'settings.local.json');
    fs.writeFileSync(f, JSON.stringify({ sandbox: { enabled: true, failIfUnavailable: true } }));
    const hits = law7Scan({}, fileLayers([{ where: 'project:.claude/settings.local.json', path: f, kind: 'settings' }]));
    expect(hits).toEqual([{ where: 'project:.claude/settings.local.json', key: 'sandbox.enabled' }]);
    fs.writeFileSync(f, JSON.stringify({ sandbox: { enabled: false } }));
    expect(law7Scan({}, fileLayers([{ where: 'p', path: f, kind: 'settings' }]))).toEqual([]);
  });

  it('what Gnomon writes into policy.json never turns it on', () => {
    const perms = claudePermissions(buildSessionPolicy(GOLDEN_INPUT), 'darwin');
    const composed = { ...perms, env: { ...perms.env }, ...REPO_CONTEXT_SETTINGS, hooks: {} };
    expect(writesCcSandbox(composed)).toBe(false);
    expect('sandbox' in composed).toBe(false);
    expect(writesCcSandbox({ ...composed, sandbox: { enabled: true } })).toBe(true);
  });
});
