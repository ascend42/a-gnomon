/**
 * #loop-check, platform-neutral half (docs/specs/gnomon-loops.md §2 `pass`, §4 "Sandboxes" and "Evidence";
 * build plan step 4): the pass-rule parsers (tap, junit, tsc, json with every op), the evidence secret scanner,
 * the check env (G-SEC-02: NODE_OPTIONS, GNOMON_* and secrets never reach a check child), the profile registry
 * (win32 and linux refuse `sandbox-unavailable`; no network rule in the darwin SBPL), the repo copy (git ls-files,
 * caps, the ignored worktrees dir, cleanup) and the kept-on-error retention. The enforcement half, under
 * sandbox-exec, is test/loop-check-sandbox.test.ts (darwin).
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPassRule, compareJson, jsonPathGet, parseJunit, parseTap, parseTsc } from '../src/kernel/loops/check-parse.js';
import { compileSecretRules } from '@a-company/gnomon-contracts';
import { scanSecrets } from '../src/kernel/loops/secret-scan.js';
import { buildCheckEnv, buildSessionEnv, isScrubbed, loopEnvHazard } from '../src/kernel/runner/env.js';
import { envCardLines, loopEnvFilesOf, loopLiterals, parseDotenv, readEnvFile, repoEnvFiles, resolveLoopEnvFiles } from '../src/kernel/loops/loop-env.js';
import { landHazards, proposeReasons } from '../src/kernel/loops/propose.js';
import { LOOP_CHECK_BACKENDS, loopCheckLaunchPlan } from '../src/kernel/sandbox/loop-check.js';
import { loopCheckProfileSbpl, LoopCheckSbplError } from '../src/platform/darwin/loop-check-sbpl.js';
import { CheckCopyRefusal, checkRunDir, makeCheckCopy, pinParadigmCli, runCheck, sweepCheckCopies } from '../src/kernel/loops/check-exec.js';
import { resolveShebangInterpreter, shebangProgram } from '../src/kernel/loops/shebang.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lc-')));
  dirs.push(d);
  return d;
};
const gitEnv = { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1' } as Record<string, string>;
function repo(files: Record<string, string>): string {
  const r = tmp();
  expect(spawnSync('git', ['init', '-q'], { cwd: r, env: gitEnv }).status).toBe(0);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true });
    fs.writeFileSync(path.join(r, rel), body);
  }
  return r;
}

describe('pass-rule parsers', () => {
  it('TAP: ok / not ok at the top level, SKIP and TODO never fail, subtests not double counted', () => {
    expect(parseTap('TAP version 13\n1..3\nok 1 a\nnot ok 2 b\nok 3 c # SKIP x\n')).toEqual({ passed: 2, failed: 1, total: 3 });
    expect(parseTap('TAP version 14\n    ok 1 sub\n    not ok 2 sub\nnot ok 1 parent\nok 2 other\n')).toEqual({ passed: 1, failed: 1, total: 2 });
    expect(parseTap('not ok 1 later # TODO not yet\n')).toEqual({ passed: 1, failed: 0, total: 1 });
    expect(parseTap('1..0 # no tests\n')).toEqual({ passed: 0, failed: 0, total: 0 });
    expect(parseTap('Bail out! db down\n')).toMatchObject({ failed: 1 });
    expect(parseTap('hello world\n')).toBeNull();
  });
  it('TAP: the empty plan and Bail out! read as they always did, on 60,000 random short outputs', () => {
    const before = (text: string): unknown => (/^\s*1\.\.0\b/m.test(text) ? { passed: 0, failed: 0, total: 0 } : /^\s*Bail out!/m.test(text) ? { passed: 0, failed: 1, total: 1 } : null);
    let seed = 20261222;
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    const pool = ['\n', '\n', '\r\n', '\r', '\u2028', '\u2029', ' ', ' ', '\t', '1..0', '1..0', '1..01', '1..', 'Bail out!', 'Bail out!', 'Bail', '#', 'x'];
    const seen = [0, 0, 0];
    for (let i = 0; i < 60_000; i++) {
      let t = '';
      for (let n = next(9); n > 0; n--) t += pool[next(pool.length)];
      const want = before(t) as { failed: number } | null;
      const got = parseTap(t);
      if (JSON.stringify(got) !== JSON.stringify(want)) expect(got, JSON.stringify(t)).toEqual(want);
      seen[want === null ? 0 : 1 + want.failed]!++;
    }
    expect(Math.min(...seen)).toBeGreaterThan(1_000);
    expect([parseTap('\u00a01..0'), parseTap('\v1..0')]).toEqual([null, null]); // only spaces and tabs indent a line now
  });
  it.each(['\n', '\r\n', '\r', '\u2028', ' ', ' \n'])('TAP: 1 MB of %j is read in under 2 s', (unit) => {
    const text = unit.repeat(Math.ceil((1024 * 1024) / unit.length));
    const t0 = performance.now();
    expect(parseTap(text)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(2_000);
  });
  it('JUnit: the same counts as the patterns it replaced, on 60,000 random short reports', () => {
    const num = (tag: string, name: string): number | null => {
      const m = new RegExp(`\\s${name}\\s*=\\s*["'](\\d+)["']`).exec(tag);
      return m ? Number(m[1]) : null;
    };
    const before = (text: string): unknown => {
      const totals = (tag: string) => {
        const [tests, failures, errors] = [num(tag, 'tests'), num(tag, 'failures'), num(tag, 'errors')];
        if (tests === null && failures === null && errors === null) return null;
        const failed = (failures ?? 0) + (errors ?? 0);
        return { failed, ...(tests !== null ? { total: tests, passed: Math.max(0, tests - failed - (num(tag, 'skipped') ?? 0)) } : {}) } as { failed: number; total?: number; passed?: number };
      };
      const root = /<testsuites\b[^>]*>/.exec(text);
      const fromRoot = root ? totals(root[0]) : null;
      if (fromRoot) return fromRoot;
      const suites = [...text.matchAll(/<testsuite\b[^>]*>/g)].map((m) => totals(m[0]));
      if (suites.length && suites.every((x) => x !== null)) return suites.reduce((a, x) => ({ failed: a!.failed + x!.failed, ...(a!.total !== undefined && x!.total !== undefined ? { total: a!.total + x!.total, passed: (a!.passed ?? 0) + (x!.passed ?? 0) } : {}) }), { failed: 0, total: 0, passed: 0 });
      const cases = [...text.matchAll(/<testcase\b[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)];
      const failed = cases.filter((c) => /<(failure|error)\b/.test(c[2] ?? '')).length;
      return cases.length ? { failed, total: cases.length, passed: cases.length - failed } : null;
    };
    let seed = 20261222;
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    const pool = ['<testsuites ', '<testsuites', '<testsuite ', '<testsuite', '<testcase', '<testcase ', '</testcase>', '</testcase>', '>', '>', '/>', ' tests="3"', ' failures="1"', ' errors="2"', ' skipped="1"', '<failure', '<error ', 'x', '\n', '/', '<', 's'];
    let read = 0;
    for (let i = 0; i < 60_000; i++) {
      let t = '';
      for (let n = 1 + next(14); n > 0; n--) t += pool[next(pool.length)];
      const want = JSON.stringify(before(t));
      if (JSON.stringify(parseJunit(t)) !== want) expect(JSON.stringify(parseJunit(t)), JSON.stringify(t)).toBe(want);
      if (want !== 'null') read++;
    }
    expect(read).toBeGreaterThan(5_000);
  });
  it.each(['<testsuites ', '<testsuite ', '<testcase ', '<testcase>', '<testcase a="1">x', '<testcase><testsuite>'])('JUnit: 1 MB of %j is read in under 2 s', (unit) => {
    const text = unit.repeat(Math.ceil((1024 * 1024) / unit.length));
    const t0 = performance.now();
    expect(parseJunit(text)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(2_000);
  });
  it('JUnit: the testsuites totals, else summed testsuite totals, else counted testcases', () => {
    expect(parseJunit('<?xml version="1.0"?><testsuites tests="5" failures="1" errors="1"><testsuite tests="5"/></testsuites>')).toEqual({ failed: 2, total: 5, passed: 3 });
    expect(parseJunit('<testsuite name="a" tests="2" failures="0"></testsuite><testsuite name="b" tests="3" failures="2"></testsuite>')).toEqual({ failed: 2, total: 5, passed: 3 });
    expect(parseJunit('<testcase name="a"/><testcase name="b"><failure>x</failure></testcase>')).toEqual({ failed: 1, total: 2, passed: 1 });
    expect(parseJunit('no xml')).toBeNull();
  });
  it('tsc: one failure per error TSnnnn, Found N errors as the summary; a silent non-zero exit is unparseable', () => {
    expect(parseTsc("src/a.ts(1,7): error TS2322: Type 'string' is not assignable.\nsrc/b.ts(2,1): error TS2304: Cannot find name 'x'.\n", 2)).toEqual({ failed: 2 });
    expect(parseTsc('\u001b[91merror\u001b[0m TS2322 ...\nFound 3 errors in 2 files.\n', 2)).toEqual({ failed: 3 });
    expect(parseTsc('', 0)).toEqual({ failed: 0 });
    expect(parseTsc('Segmentation fault\n', 139)).toBeNull();
  });
  it('JSONPath subset and every op (==, !=, <, <=, >, >=); ordering needs matching types', () => {
    const doc = { summary: { failed: 2, name: 'b' }, list: [{ v: true }] };
    expect(jsonPathGet(doc, '$.summary.failed')).toBe(2);
    expect(jsonPathGet(doc, '$.list[0].v')).toBe(true);
    expect(jsonPathGet(doc, '$.list[3]')).toBeUndefined();
    expect(jsonPathGet(doc, '$.nope')).toBeUndefined();
    expect(jsonPathGet(doc, '$')).toEqual(doc);
    expect([compareJson(2, '==', 2), compareJson(2, '!=', 2), compareJson(1, '<', 2), compareJson(2, '<=', 2), compareJson(3, '>', 2), compareJson(2, '>=', 3)]).toEqual([true, false, true, true, true, false]);
    expect(compareJson('a', '<', 'b')).toBe(true);
    expect(compareJson('1', '<', 2)).toBeNull();
    expect(compareJson(null, '==', null)).toBe(true);
  });
  it('applyPassRule: exit, parse (failed is the allowed maximum) and json give pass or fail; unparseable is error', () => {
    expect(applyPassRule({ exit: 0 }, { exitCode: 0, stdout: '' }).verdict).toBe('pass');
    expect(applyPassRule({ exit: 0 }, { exitCode: 1, stdout: '' }).verdict).toBe('fail');
    expect(applyPassRule({ parse: 'tap', failed: 0 }, { exitCode: 1, stdout: 'ok 1\nnot ok 2\n' })).toMatchObject({ verdict: 'fail', counts: { failed: 1 } });
    expect(applyPassRule({ parse: 'tap', failed: 1 }, { exitCode: 1, stdout: 'ok 1\nnot ok 2\n' }).verdict).toBe('pass');
    expect(applyPassRule({ parse: 'junit', failed: 0 }, { exitCode: 0, stdout: 'garbage' })).toMatchObject({ verdict: 'error', reason: 'unparseable' });
    expect(applyPassRule({ json: '$.failed', op: '==', value: 0 }, { exitCode: 1, stdout: '{"failed":0,"passed":4}' })).toMatchObject({ verdict: 'pass', value: 0, counts: { failed: 0, passed: 4 } });
    expect(applyPassRule({ json: '$.failed', op: '<', value: 1 }, { exitCode: 0, stdout: '{"failed":3}' }).verdict).toBe('fail');
    expect(applyPassRule({ json: '$.failed', op: '==', value: 0 }, { exitCode: 0, stdout: 'not json' })).toMatchObject({ verdict: 'error', reason: 'unparseable' });
    expect(applyPassRule({ json: '$.missing', op: '==', value: 0 }, { exitCode: 0, stdout: '{}' })).toMatchObject({ verdict: 'error' });
    expect(applyPassRule({ json: '$.name', op: '>', value: 1 }, { exitCode: 0, stdout: '{"name":"x"}' })).toMatchObject({ verdict: 'error' });
  });
});

describe('the evidence secret scanner (G-LOOP-27 evidence half)', () => {
  it('gives the text and counts the table regexes gave, in 20,000 random texts (T-2026-12-23-006)', () => {
    /** scanSecrets as it was: each rule's regex over the text the earlier rules left. */
    const before = (text: string): { text: string; redactions: Array<{ kind: string; count: number }> } => {
      const counts = new Map<string, number>();
      let out = text;
      for (const rule of compileSecretRules()) {
        out = out.replace(rule.re, (...m: unknown[]) => {
          const whole = m[0] as string;
          if (whole.startsWith('[REDACTED:')) return whole;
          const value = rule.group === undefined ? whole : (m[rule.group] as string);
          if (value.startsWith('[REDACTED:')) return whole;
          counts.set(rule.kind, (counts.get(rule.kind) ?? 0) + 1);
          if (rule.group === undefined) return `[REDACTED:${rule.kind}]`;
          const groups = m.slice(1, m.findIndex((x, i) => i > 0 && typeof x === 'number')) as string[];
          return groups.map((g, i) => (i + 1 === rule.group ? `[REDACTED:${rule.kind}]` : g)).join('');
        });
      }
      return { text: out, redactions: [...counts].map(([kind, count]) => ({ kind, count })) };
    };
    const parts = ['token', 'secret', 'api_key', 'API-key', 'passwd', 'password', 'credential', 'pass', 'a', 'Z', '9', '_', '-', '.', ':', '=', ' ', '\n', '"', "'", ',', '/', '://', 'http://', 'u:p@', '@', '+', '\u00e9', 'abcdefgh', 'x1y2z3w4v5', 'eyJ', 'eyJabcdefgh', '.eyJabcdefgh.', 'eyJabcdefgh.eyJabcdefgh.abcdefgh', '-----BEGIN ', '-----END ', 'RSA ', 'PRIVATE KEY-----', 'PRIVATE KEY BLOCK-----', 'AKIA' + 'Q7RX'.repeat(4), 'ghp_' + 'a1B2'.repeat(9), 'npm_' + 'a1B2'.repeat(9), 'sk-ant-', 'sk-', 'xoxb-', 'glpat-', 'sk_live_', 'AIza', 'a1B2'.repeat(9), 'aws_secret_access_key', 'Authorization: Bearer ', '[REDACTED:x]'];
    let seed = 5;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    let hits = 0;
    for (let i = 0; i < 20_000; i++) {
      const t = Array.from({ length: 2 + rnd(14) }, () => parts[rnd(parts.length)]!).join('');
      const want = before(t);
      hits += want.redactions.length;
      const got = scanSecrets(t);
      if (JSON.stringify(got) !== JSON.stringify(want)) expect(got, JSON.stringify(t)).toEqual(want);
    }
    expect(hits).toBeGreaterThan(5000);
  });
  for (const unit of ['token.', 'a.a.token.', '-eyJ', '-eyJaaaaaaaa.eyJ', 'a://b:', 'password=12345678 ']) {
    it(`reads 256 KB of ${JSON.stringify(unit)} in under a second`, () => {
      const text = unit.repeat(Math.ceil((256 * 1024) / unit.length));
      const t = performance.now();
      scanSecrets(text);
      expect(performance.now() - t).toBeLessThan(1000);
    });
  }
  it('redacts AWS keys, GitHub tokens, private key blocks and generic api_key= assignments, reporting kinds only', () => {
    const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAx', 'abc', '-----END RSA PRIVATE KEY-----'].join('\n');
    const gh = `ghp_${'a1B2'.repeat(9)}`;
    const text = [`key AKIAIOSFODNN7EXAMPLE here`, `aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`, `token ${gh}`, pem, 'api_key=sk_live_abcdef123456', 'Authorization: Bearer abc.def.ghi123', 'all 3 tests passed'].join('\n');
    const r = scanSecrets(text);
    for (const secret of ['AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI', gh, 'MIIEowIBAAKCAQEAx', 'sk_live_abcdef123456', 'abc.def.ghi123']) expect(r.text).not.toContain(secret);
    expect(r.text).toContain('all 3 tests passed');
    expect(r.text).toContain('aws_secret_access_key = [REDACTED:aws-secret]');
    expect(r.text).toContain('api_key=[REDACTED:stripe-key]');
    const kinds = Object.fromEntries(r.redactions.map((x) => [x.kind, x.count]));
    expect(kinds).toMatchObject({ 'private-key': 1, 'aws-access-key': 1, 'aws-secret': 1, 'github-token': 1, 'stripe-key': 1, bearer: 1 });
    expect(JSON.stringify(r.redactions)).not.toContain('AKIA');
  });
  it('JWTs, npm_ tokens, sk_live_/sk_test_, glpat- and passwords in URLs are redacted', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const npm = `npm_${'a1'.repeat(18)}`;
    // Stripe's public docs example key, assembled at runtime so secret scanners don't flag the fixture
    const stripeTest = ['sk', 'test', '4eC39HqLyjWDarjtT1zdp7dc'].join('_');
    const t = [jwt, npm, stripeTest, 'glpat-xxxxxxxxxxxxxxxxxxxx', 'postgres://admin:hunter2pass@db.local:5432/x', 'https://example.com/a/b'].join('\n');
    const r = scanSecrets(t);
    for (const secret of [jwt, npm, stripeTest, 'glpat-xxxxxxxxxxxxxxxxxxxx', 'hunter2pass']) expect(r.text).not.toContain(secret);
    expect(r.text).toContain('postgres://admin:[REDACTED:url-password]@db.local:5432/x');
    expect(r.text).toContain('https://example.com/a/b');
    expect(r.redactions.map((x) => x.kind).sort()).toEqual(['gitlab-token', 'jwt', 'npm-token', 'stripe-key', 'url-password']);
  });
  it('a private key block cut by the tail window (no BEGIN, or no END) is still redacted', () => {
    expect(scanSecrets('Zm9vYmFy\nbase64tail\n-----END OPENSSH PRIVATE KEY-----\nafter').text).toBe('[REDACTED:private-key]\nafter');
    expect(scanSecrets('before\n-----BEGIN PRIVATE KEY-----\nMIIE...').text).toBe('before\n[REDACTED:private-key]');
  });
  it('leaves ordinary test output alone', () => {
    const t = 'ok 1 adds numbers\nTests: 12 passed, 0 failed\nDuration 1.2s\n';
    expect(scanSecrets(t)).toEqual({ text: t, redactions: [] });
  });
});

describe('the one shebang parser (shared with the registry hash)', () => {
  it('env skips flags and NAME=value assignments; a direct interpreter is its first word', () => {
    expect(shebangProgram('/usr/bin/env node')).toMatchObject({ program: 'node', viaEnv: true });
    expect(shebangProgram('/usr/bin/env -S FOO=1 node --no-warnings')).toMatchObject({ program: 'node', viaEnv: true });
    expect(shebangProgram('/bin/sh -e')).toMatchObject({ program: '/bin/sh', viaEnv: false });
    expect(shebangProgram('/usr/bin/env')).toMatchObject({ program: '', viaEnv: true });
  });
  it('env node resolves to the kernel node; an unknown program is unresolved', () => {
    const k = resolveShebangInterpreter('/usr/bin/env node', { execPath: process.execPath, pathDirs: [] });
    expect(k).toMatchObject({ via: 'kernel-node', real: fs.realpathSync.native(process.execPath) });
    expect(resolveShebangInterpreter('/usr/bin/env no-such-prog-xyz', { pathDirs: [os.tmpdir()] })).toMatchObject({ via: 'unresolved', real: null });
    expect(resolveShebangInterpreter('relative/interp', { pathDirs: [] })).toMatchObject({ via: 'unresolved' });
  });
});

describe('G-SEC-02: the check env (runner/env.ts buildCheckEnv)', () => {
  it('allowlist and scrub: NODE_OPTIONS, GNOMON_*, ANTHROPIC_* and secrets never reach the child; HOME and TMPDIR are the check’s own', () => {
    const from = { PATH: '/evil/bin', HOME: '/Users/me', USER: 'me', LANG: 'en_US.UTF-8', NODE_OPTIONS: '--require /tmp/x.js', GNOMON_SOCK: '/s', GNOMON_HOME: '/h', ANTHROPIC_API_KEY: 'sk-ant-x', AWS_SECRET_ACCESS_KEY: 'k', GITHUB_TOKEN: 't', NPM_TOKEN: 'n', OPENAI_BASE_URL: 'u' };
    const { env, envKeys } = buildCheckEnv({ from, identity: { user: 'me' }, path: '/kernel/node/bin:/usr/bin:/bin', home: '/c/home', tmpdir: '/c/tmp', inject: { NO_COLOR: '1', NODE_OPTIONS: '--inspect', GNOMON_HSID: 'x' } });
    for (const k of ['NODE_OPTIONS', 'GNOMON_SOCK', 'GNOMON_HOME', 'GNOMON_HSID', 'GNOMON_SESSION_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN', 'OPENAI_BASE_URL']) expect(env[k], k).toBeUndefined();
    expect(env).toMatchObject({ HOME: '/c/home', TMPDIR: '/c/tmp', PATH: '/kernel/node/bin:/usr/bin:/bin', USER: 'me', LOGNAME: 'me', LANG: 'en_US.UTF-8', NO_COLOR: '1' });
    expect(envKeys).toEqual(Object.keys(env).sort());
  });
});

describe('the loop-check profile registry', () => {
  const input = { home: '/h', copyDir: '/c', nodeModules: [], argv: ['/bin/x'], env: {} };
  it('win32 (W5 fills it) and linux have no backend and refuse sandbox-unavailable; darwin is registered', () => {
    expect(Object.keys(LOOP_CHECK_BACKENDS)).toEqual(['darwin']);
    for (const p of ['win32', 'linux']) {
      expect(() => loopCheckLaunchPlan(input, p)).toThrow(LifecycleRefusal);
      try {
        loopCheckLaunchPlan(input, p);
      } catch (e) {
        expect((e as LifecycleRefusal).reason).toBe('sandbox-unavailable');
      }
    }
  });
  it('darwin below the floor (macOS < 15 or SIP off) refuses, never a weaker profile', () => {
    expect(() => loopCheckLaunchPlan(input, 'darwin', () => 14, () => true)).toThrow(/macOS 15/);
    expect(() => loopCheckLaunchPlan(input, 'darwin', () => 15, () => false)).toThrow(/System Integrity Protection/);
  });
  it('the SBPL is default-deny with no network rule, exec literals only, node_modules write-denied and credential stores denied last', () => {
    const sbpl = loopCheckProfileSbpl({ nodeReal: '/opt/n/bin/node', copyReal: '/Users/u/.gnomon/loop-work/check-1', nodeModulesReal: ['/r/node_modules'], execReal: ['/r/node_modules/typescript/bin/tsc', '/usr/bin/env'], readReal: [], homeReal: '/Users/u/.gnomon', denyReal: ['/Users/u/.ssh', '/Users/u/.gnomon/keys'] });
    expect(sbpl).toContain('(deny default)');
    expect(sbpl).not.toMatch(/network/);
    expect(sbpl).toContain('(allow process-exec (literal "/opt/n/bin/node") (literal "/r/node_modules/typescript/bin/tsc") (literal "/usr/bin/env"))');
    expect(sbpl).toContain('(allow file-write* (subpath "/Users/u/.gnomon/loop-work/check-1") (literal "/dev/null"))');
    // the Gnomon home is denied as a whole, then only the run dir is re-allowed after it
    const homeDeny = sbpl.indexOf('(deny file-read* file-write* (subpath "/Users/u/.gnomon"))');
    expect(homeDeny).toBeGreaterThan(0);
    expect(sbpl.indexOf('(allow file-read* file-write* (subpath "/Users/u/.gnomon/loop-work/check-1"))')).toBeGreaterThan(homeDeny);
    const lines = sbpl.trim().split('\n');
    expect(lines.at(-2)).toBe('(deny file-write* (subpath "/r/node_modules"))');
    expect(lines.at(-1)).toBe('(deny file-read* file-write* (subpath "/Users/u/.ssh") (subpath "/Users/u/.gnomon/keys"))');
    expect(() => loopCheckProfileSbpl({ nodeReal: '/n', copyReal: '/c"x', nodeModulesReal: [], execReal: [], readReal: [], homeReal: '/h', denyReal: [] })).toThrow(LoopCheckSbplError);
  });
});

describe('the check copy', () => {
  it('copies tracked and untracked-not-ignored files, never ignored ones, node_modules or the Gnomon dir, into the kernel-owned run dir under the Gnomon home', () => {
    const r = repo({ '.gitignore': 'ignored.txt\nnode_modules/\n', 'a.txt': 'A', 'src/b.ts': 'B', 'ignored.txt': 'I', '.gnomon/sessions/x': 'S', '.warpline/keys/k': 'K' });
    const h = tmp();
    const c = makeCheckCopy(r, 'run1', gitEnv, undefined, h);
    expect(c.runDir).toBe(checkRunDir(h, 'run1'));
    expect(fs.readFileSync(path.join(c.tree, 'a.txt'), 'utf8')).toBe('A');
    expect(fs.readFileSync(path.join(c.tree, 'src', 'b.ts'), 'utf8')).toBe('B');
    for (const gone of ['ignored.txt', path.join('.gnomon', 'sessions', 'x'), path.join('.warpline', 'keys', 'k')]) expect(fs.existsSync(path.join(c.tree, gone)), gone).toBe(false);
    expect(c.files).toBe(3);
    // nothing is written inside the repo
    const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: r, env: gitEnv, encoding: 'utf8' }).stdout;
    expect(st.split('\n').filter(Boolean).sort()).toEqual(['?? .gitignore', '?? .gnomon/sessions/x', '?? .warpline/keys/k', '?? a.txt', '?? src/b.ts']);
    expect(fs.existsSync(path.join(r, '.gnomon', 'worktrees'))).toBe(false);
    fs.rmSync(c.runDir, { recursive: true, force: true });
  });
  it('refuses past the file and size caps with a clear reason, leaving nothing behind', () => {
    const r = repo({ 'a.txt': 'x'.repeat(2000), 'b.txt': 'y', 'c.txt': 'z' });
    const h3 = tmp();
    expect(() => makeCheckCopy(r, 'r2', gitEnv, { maxFiles: 2, maxBytes: 1e9, maxNodeModules: 10 }, tmp())).toThrow(/3 files, over the 2-file cap/);
    try {
      makeCheckCopy(r, 'r3', gitEnv, { maxFiles: 10, maxBytes: 1000, maxNodeModules: 10 }, h3);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CheckCopyRefusal);
      expect((e as CheckCopyRefusal).reason).toBe('copy-too-large');
    }
    expect(fs.existsSync(checkRunDir(h3, 'r3'))).toBe(false);
  });
  it('a runId is one path component', () => {
    const r = repo({ 'a.txt': 'A' });
    expect(() => makeCheckCopy(r, '../escape', gitEnv, undefined, tmp())).toThrow(/runId/);
    expect(() => makeCheckCopy(r, 'nohome', gitEnv)).toThrow(/Gnomon home/);
  });
  it('runCheck on a platform with no backend is error sandbox-unavailable; the copy is kept with a retention note, and the sweep removes it past the window', async () => {
    const r = repo({ 'a.txt': 'A' });
    const h = tmp();
    const dist = path.join(tmp(), 'dist');
    fs.mkdirSync(dist);
    fs.writeFileSync(path.join(dist, 'index.js'), '');
    fs.writeFileSync(path.join(dist, 'chunk.js'), '');
    const res = await runCheck({ runId: 'w1', repo: r, home: h, node: { id: 'c', builtin: 'git.clean', pass: { exit: 0 }, timeoutSec: 5 }, paradigmCli: pinParadigmCli(path.join(dist, 'index.js')), platform: 'win32', envFrom: gitEnv });
    expect(res).toMatchObject({ verdict: 'error', reason: 'sandbox-unavailable', copy: { kept: true } });
    expect(res.copy.retention).toMatch(/kept for debugging/);
    expect(fs.existsSync(res.copy.dir)).toBe(true);
    expect(path.dirname(res.copy.dir)).toBe(path.join(h, 'loop-work'));
    expect(sweepCheckCopies(h, 60_000)).toEqual([]);
    expect(sweepCheckCopies(h, 60_000, Date.now() + 120_000)).toEqual([res.copy.dir]);
    expect(fs.existsSync(res.copy.dir)).toBe(false);
  });
  it('a pin mismatch is error, never a run: any file of the paradigm CLI dist changing breaks the pin', async () => {
    const r = repo({ 'a.txt': 'A' });
    const h = tmp();
    const dist = path.join(tmp(), 'dist');
    fs.mkdirSync(dist);
    fs.writeFileSync(path.join(dist, 'index.js'), '');
    fs.writeFileSync(path.join(dist, 'chunk-1.js'), 'a');
    const pin = pinParadigmCli(path.join(dist, 'index.js'));
    fs.writeFileSync(path.join(dist, 'chunk-1.js'), 'b'); // a chunk, not the entry
    const res = await runCheck({ runId: 'p1', repo: r, home: h, node: { id: 'c', builtin: 'paradigm.drift', pass: { exit: 0 }, timeoutSec: 5 }, paradigmCli: pin, platform: 'win32', envFrom: gitEnv, keepOnError: false });
    expect(res).toMatchObject({ verdict: 'error', reason: 'pin-mismatch', copy: { kept: false } });
    expect(fs.existsSync(checkRunDir(h, 'p1'))).toBe(false);
  });
});

describe('TD-2026-10-23-268: a loop names the variables its check child gets, read from env files', () => {
  const from = { PATH: '/usr/bin', HOME: '/Users/me', STRIPE_KEY: 'from-daemon', GITHUB_TOKEN: 'ghp_1', NODE_OPTIONS: '--require x', GNOMON_SOCK: '/s' };
  const envFile = (dir: string, name: string, body: string, mode = 0o600): string => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body, { mode });
    fs.chmodSync(p, mode);
    return p;
  };
  it('dotenv: export, quotes, comments, CRLF and multi-line quotes; no expansion and no command substitution', () => {
    const m = parseDotenv('\uFEFF# c\r\nexport A=1\r\nB = "two words" # c\nC=\'$HOME and $(rm -rf /)\'\nD=plain # tail\nE="a\\nb \\"q\\""\nF="line1\nline2"\nG=$A\n  H=x#y\nnot a line\nB=last\n');
    expect(Object.fromEntries(m)).toEqual({ A: '1', B: 'last', C: '$HOME and $(rm -rf /)', D: 'plain', E: 'a\nb "q"', F: 'line1\nline2', G: '$A', H: 'x#y' });
  });
  it('the split: secrets and tool settings are allowed when named; GNOMON_*, the runtime loaders and kernel-set names never are', () => {
    for (const n of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL']) {
      expect(isScrubbed(n), n).toBe(true);
      expect(loopEnvHazard(n), n).toBeNull();
    }
    for (const n of ['STRIPE_SECRET_KEY', 'AWS_ACCESS_KEY_ID', 'GITHUB_TOKEN', 'DATABASE_URL', 'BASH_ENV', 'ENV', 'PYTHONPATH', 'PERL5LIB', 'RUBYOPT', 'JAVA_TOOL_OPTIONS', 'GIT_CONFIG_GLOBAL', 'GIT_EXEC_PATH', 'GIT_SSH_COMMAND']) expect(loopEnvHazard(n), n).toBeNull();
    for (const n of ['GNOMON_SOCK', 'GNOMON_SESSION_KEY', 'NODE_OPTIONS', 'NODE_PATH', 'DYLD_INSERT_LIBRARIES', 'LD_PRELOAD', 'HOME', 'PATH', 'TMPDIR', 'USER', 'NO_COLOR']) expect(loopEnvHazard(n), n).not.toBeNull();
  });
  it('lookup order: ~/.gnomon/loop-env FIRST, then the loop\'s files in order; only declared names; never the daemon env', () => {
    const d = tmp();
    const a = envFile(d, 'a.env', 'STRIPE_KEY=from-a\nOTHER=x\n', 0o644);
    const b = envFile(d, 'b.env', 'STRIPE_KEY=from-b\nDATABASE_URL=postgres://b\nGITHUB_TOKEN=ghp_b\n', 0o644);
    const home = envFile(tmp(), 'loop-env', 'DATABASE_URL=from-home\n');
    const src = { files: [{ path: a, shown: 'a.env', repoRoot: d }, { path: b, shown: 'b.env', repoRoot: d }], home };
    expect(resolveLoopEnvFiles(['STRIPE_KEY', 'DATABASE_URL', 'GITHUB_TOKEN'], src)).toEqual({ ok: true, env: { STRIPE_KEY: 'from-a', DATABASE_URL: 'from-home', GITHUB_TOKEN: 'ghp_b' } });
    const named = resolveLoopEnvFiles(['STRIPE_KEY'], src);
    const { env, envKeys } = buildCheckEnv({ from, identity: null, path: '/usr/bin', home: '/c/home', tmpdir: '/c/tmp', named: named.ok ? named.env : {} });
    expect(env.STRIPE_KEY).toBe('from-a');
    for (const k of ['OTHER', 'DATABASE_URL', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'GNOMON_SOCK']) expect(envKeys, k).not.toContain(k);
    // the host's path joins (win32 joins with backslashes); an absolute entry is kept as written
    expect(loopEnvFilesOf(['.env.local', '~/s/app.env', '/abs/x.env'], '/repo', '/Users/me')).toEqual([{ shown: '.env.local', path: path.join('/repo', '.env.local'), repoRoot: '/repo' }, { shown: '~/s/app.env', path: path.join('/Users/me', 's/app.env') }, { shown: '/abs/x.env', path: '/abs/x.env' }]);
    expect(repoEnvFiles(['./.env.local', '~/s/app.env', '/abs/x.env', 'cfg/app.env'])).toEqual(['.env.local', 'cfg/app.env']);
  });
  // the symlink, loose-mode (0644/0400) and FIFO cases are POSIX semantics: test/loop-env-posix.test.ts (darwin, linux)
  it('failures: a repo file names itself; a file outside the repo says only "cannot be used: <path>" (L3); a name found nowhere names the files tried', () => {
    const d = tmp();
    const repoF = (shown: string) => ({ path: path.join(d, shown), shown, repoRoot: d });
    envFile(d, 'a.env', 'X=1\n', 0o644);
    expect(resolveLoopEnvFiles(['X'], { files: [repoF('.env.gone')] })).toEqual({ ok: false, code: 'env-file', reason: 'the env file .env.gone does not exist' });
    envFile(d, 'big.env', `X=${'a'.repeat(1024 * 1024)}\n`, 0o644);
    expect(resolveLoopEnvFiles(['X'], { files: [repoF('big.env')] })).toMatchObject({ ok: false, reason: 'the env file big.env is larger than 1 MiB' });
    // outside the repo: short, whatever went wrong
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(d, 'big.env'), shown: '~/big.env' }] })).toEqual({ ok: false, code: 'env-file', reason: 'the env file cannot be used: ~/big.env' });
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(d, 'nope.env'), shown: '/x/nope.env' }] })).toEqual({ ok: false, code: 'env-file', reason: 'the env file cannot be used: /x/nope.env' });
    const empty = envFile(d, 'e.env', 'STRIPE_KEY=\n', 0o644);
    expect(resolveLoopEnvFiles(['STRIPE_KEY'], { files: [{ path: empty, shown: 'e.env', repoRoot: d }], home: path.join(tmp(), 'loop-env') })).toEqual({ ok: false, code: 'env-missing', reason: 'env STRIPE_KEY was not found in ~/.gnomon/loop-env, e.env' });
    expect(readEnvFile(d, 'dir').ok).toBe(false);
    expect(resolveLoopEnvFiles(['STRIPE_KEY', 'NODE_OPTIONS'], { files: [] })).toMatchObject({ ok: false, code: 'env-refused', reason: expect.stringContaining('NODE_OPTIONS') });
    expect(() => buildCheckEnv({ from, identity: null, path: null, home: '/h', tmpdir: '/t', named: { GNOMON_SOCK: '/evil' } })).toThrow(/GNOMON_SOCK is refused/);
    expect(buildSessionEnv({ from, hsid: 'h', sock: '/s', sessionKeyPath: '/k', identity: null, path: null }).envKeys).not.toContain('STRIPE_KEY');
  });
  it('Aegis M3: a repo file behind a directory link cannot leave the repo; nothing in the Gnomon home but loop-env; a credential path is allowed', () => {
    // a linked loop-env that turns 0644 is refused: POSIX modes, test/loop-env-posix.test.ts
    const repoDir = tmp();
    const outside = tmp();
    envFile(outside, 'app.env', 'X=outside\n', 0o644);
    fs.symlinkSync(outside, path.join(repoDir, 'cfg'), 'dir');
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(repoDir, 'cfg', 'app.env'), shown: 'cfg/app.env', repoRoot: repoDir }] })).toMatchObject({ ok: false, code: 'env-file', reason: expect.stringContaining('cfg/app.env resolves outside this repo') });
    const gh = tmp();
    const homeFile = envFile(gh, 'loop-env', 'X=home\n');
    envFile(gh, 'other.env', 'X=kernel\n', 0o644);
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(gh, 'other.env'), shown: '~/.gnomon/other.env' }], home: path.join(tmp(), 'loop-env') })).toMatchObject({ ok: true });
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(gh, 'other.env'), shown: '~/.gnomon/other.env' }], home: homeFile })).toEqual({ ok: false, code: 'env-file', reason: 'the env file cannot be used: ~/.gnomon/other.env (inside the Gnomon home)' });
    // loop-env itself may be linked; it keeps the owner-only rule
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: homeFile, shown: '~/.gnomon/loop-env' }], home: homeFile })).toEqual({ ok: true, env: { X: 'home' } });
    // founder: no gatekeeping: a credential-store path is the human's to link (the card shows it)
    const fakeHome = tmp();
    fs.mkdirSync(path.join(fakeHome, '.aws'));
    envFile(path.join(fakeHome, '.aws'), 'credentials', 'AWS_SECRET_ACCESS_KEY=abc123def\n', 0o600);
    expect(resolveLoopEnvFiles(['AWS_SECRET_ACCESS_KEY'], { files: loopEnvFilesOf(['~/.aws/credentials'], repoDir, fakeHome) })).toEqual({ ok: true, env: { AWS_SECRET_ACCESS_KEY: 'abc123def' } });
  });
  it('L1: an env file named like a config tools run is refused in the kernel; a .env* dotenv is fine', () => {
    const d = tmp();
    envFile(d, 'package.json', 'X=1\n', 0o644);
    envFile(d, '.env.loop', 'X=1\n', 0o644);
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(d, 'package.json'), shown: 'package.json', repoRoot: d }] })).toMatchObject({ ok: false, reason: expect.stringContaining('named like a config file tools run') });
    expect(resolveLoopEnvFiles(['X'], { files: [{ path: path.join(d, '.env.loop'), shown: '.env.loop', repoRoot: d }] })).toEqual({ ok: true, env: { X: '1' } });
  });
  it('Aegis M4: the card names each variable\'s source and each file\'s real path and place; with network on, the plain warning', () => {
    const repoDir = tmp();
    const gh = tmp();
    const userHome = tmp();
    envFile(gh, 'loop-env', 'STRIPE_KEY=sk_home_value\n');
    envFile(repoDir, '.env.loop', 'API_BASE_URL=http://x\nSTRIPE_KEY=shadowed\n', 0o644);
    fs.mkdirSync(path.join(userHome, 'secrets'));
    envFile(path.join(userHome, 'secrets'), 'app.env', 'DATABASE_URL=postgres://u\n', 0o600);
    const c = { nodes: [{ id: 't', type: 'check', env: ['STRIPE_KEY', 'API_BASE_URL', 'DATABASE_URL', 'NOT_YET'] }], envFiles: ['.env.loop', '~/secrets/app.env'], network: 'on' as const } as any;
    const lines = envCardLines(c, { repoRoot: repoDir, userHome, gnomonHome: gh, tracked: (rel) => rel === '.env.loop' });
    expect(lines).toEqual([
      `reads env from: ~/.gnomon/loop-env (read first), then .env.loop (repo, tracked by git) → ${path.join(repoDir, '.env.loop')}, then ~/secrets/app.env (outside this repo) → ${path.join(userHome, 'secrets', 'app.env')}`,
      'STRIPE_KEY ← ~/.gnomon/loop-env',
      'API_BASE_URL ← .env.loop (repo, tracked by git)',
      'DATABASE_URL ← ~/secrets/app.env (outside this repo)',
      'NOT_YET ← not set yet (looks in ~/.gnomon/loop-env, then .env.loop (repo, tracked by git), then ~/secrets/app.env (outside this repo))',
      "this loop runs this repo's code with STRIPE_KEY, API_BASE_URL, DATABASE_URL, NOT_YET and network access: anyone who can change the repo's code can read and send them.",
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/sk_home_value|shadowed|postgres:\/\/u/);
    expect(envCardLines({ ...c, network: undefined }, { repoRoot: repoDir, userHome, gnomonHome: gh }).some((l) => l.includes('anyone who can change'))).toBe(false);
  });
  it('Aegis F2: literal values (6+ chars) and their URL-encoded form redact as [REDACTED:env:NAME]; short ones never', () => {
    const lits = [{ name: 'DB_PASS', value: 'p@ss w0rd!' }, { name: 'SHORT', value: 'abc' }];
    const out = scanSecrets('pw=p@ss w0rd! url=postgres://u:p%40ss%20w0rd!@h abc', lits);
    expect(out.text).not.toContain('p@ss w0rd!');
    expect(out.text).not.toContain('p%40ss%20w0rd!');
    expect(out.text).toContain('[REDACTED:env:DB_PASS]');
    expect(out.text).toContain(' abc');
    expect(out.redactions.find((x) => x.kind === 'env:DB_PASS')!.count).toBe(2);
  });
  it('Aegis F3: an added line carrying a handed-out value is a land hazard naming the variable and file, never the value', () => {
    const parked = { changes: [{ path: 'src/config.ts', status: 'modified' as const }], scanComplete: true, scanDiff: 'diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n@@ -1 +1 @@\n-const k = "";\n+const k = "sk_live_handed_out";\n' };
    const hz = landHazards(parked, [], [{ name: 'STRIPE_KEY', value: 'sk_live_handed_out' }]);
    expect(hz).toEqual([{ kind: 'env-value', path: 'src/config.ts', name: 'STRIPE_KEY' }]);
    expect(proposeReasons({ declared: 'act', autonomy: 'act', level: 'L0' } as any, hz)).toContain('the change contains the value of STRIPE_KEY in src/config.ts');
    expect(landHazards(parked, [], [])).toEqual([]);
    const d = tmp();
    const f = envFile(d, 'a.env', 'STRIPE_KEY=sk_live_handed_out\n', 0o644);
    expect(loopLiterals(['STRIPE_KEY', 'NOPE'], { files: [{ path: f, shown: 'a.env' }, { path: path.join(d, 'gone'), shown: 'gone' }] })).toEqual([{ name: 'STRIPE_KEY', value: 'sk_live_handed_out' }]);
  });
});
