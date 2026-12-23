/**
 * #gui-chrome-temp (T-2026-11-27-007): every real Chrome the harness starts writes into a folder the harness owns and
 * removes; the start sweep takes only folders it can prove it made. Measured before the fix: one run of
 * test/board-tray-contrast.test.ts left four `com.google.Chrome.*` folders in the system temp folder (2,300 such
 * folders, about 1.2 GB, once failed a full run with ENOSPC); after it, none.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { chromeLaunchDirs, isOwnLeftover, RUN_MARK, RUN_PREFIX, RUN_TOOL, sweepChromeLeftovers } from '../scripts/chrome-temp.mjs';

const scratch = mkdtempSync(path.join(os.tmpdir(), 'gnomon-chrome-temp-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const mark = (dir: string, m: Record<string, unknown>): void => writeFileSync(path.join(dir, RUN_MARK), JSON.stringify(m));

describe('the start sweep removes only the harness\'s own leftovers', () => {
  it('a marked run folder of a process that is gone goes; everything else stays', () => {
    const base = mkdtempSync(path.join(scratch, 'base-'));
    const dead = 999_001;
    const liveP = 999_002;
    const alive = (pid: number): boolean => pid === liveP;
    const make = (name: string): string => {
      const d = path.join(base, name);
      mkdirSync(d);
      writeFileSync(path.join(d, 'x'), 'x');
      return d;
    };
    const own = make(`${RUN_PREFIX}${dead}-aaaaaa`);
    mark(own, { tool: RUN_TOOL, root: own, pid: dead });
    const running = make(`${RUN_PREFIX}${liveP}-bbbbbb`);
    mark(running, { tool: RUN_TOOL, root: running, pid: liveP });
    const unmarked = make(`${RUN_PREFIX}${dead}-cccccc`);
    const otherTool = make(`${RUN_PREFIX}${dead}-dddddd`);
    mark(otherTool, { tool: 'someone else', root: otherTool, pid: dead });
    const copied = make(`${RUN_PREFIX}${dead}-eeeeee`);
    mark(copied, { tool: RUN_TOOL, root: own, pid: dead }); // a mark naming another folder is not this folder's
    const garbled = make(`${RUN_PREFIX}${dead}-ffffff`);
    writeFileSync(path.join(garbled, RUN_MARK), '{not json');
    // what other apps (and a Chrome run before this fix) left: never the harness's to remove
    const scoped = make('scoped_dirAbC123');
    const chromeOwn = make('com.google.Chrome.XyZ789');
    const lookalike = make('gnomon-leaf-old');
    // a link with the prefix, pointing at a marked folder elsewhere: never followed, never removed
    const target = mkdtempSync(path.join(scratch, 'target-'));
    mark(target, { tool: RUN_TOOL, root: path.join(base, `${RUN_PREFIX}${dead}-link`), pid: dead });
    const link = path.join(base, `${RUN_PREFIX}${dead}-link`);
    symlinkSync(target, link);

    const removed = sweepChromeLeftovers({ base, alive });
    expect(removed).toEqual([own]);
    expect(existsSync(own)).toBe(false);
    for (const kept of [running, unmarked, otherTool, copied, garbled, scoped, chromeOwn, lookalike, link, target]) expect(existsSync(kept), kept).toBe(true);
    expect(existsSync(path.join(target, RUN_MARK))).toBe(true);
    expect(isOwnLeftover(running, { alive })).toBe(false);
    expect(isOwnLeftover(running, { alive: () => false })).toBe(true);
  });

  it('a base that does not exist sweeps nothing and throws nothing', () => {
    expect(sweepChromeLeftovers({ base: path.join(scratch, 'nowhere') })).toEqual([]);
  });
});

describe('one launch\'s folders', () => {
  it('the profile and the temp folder are inside one marked run folder; Chrome\'s temp variables point there; dispose of the last launch removes the run folder', () => {
    const a = chromeLaunchDirs('t-');
    const b = chromeLaunchDirs('t-');
    const root = path.dirname(a.dir);
    expect(path.basename(root).startsWith(`${RUN_PREFIX}${process.pid}-`)).toBe(true);
    expect(path.dirname(b.dir)).toBe(root);
    expect(JSON.parse(readFileSync(path.join(root, RUN_MARK), 'utf8'))).toMatchObject({ tool: RUN_TOOL, root, pid: process.pid });
    expect(a.profile).toBe(path.join(a.dir, 'profile'));
    for (const k of ['TMPDIR', 'TMP', 'TEMP', 'MAC_CHROMIUM_TMPDIR']) expect(path.resolve(a.env[k]), k).toBe(a.tmp);
    expect(existsSync(a.tmp) && existsSync(a.profile)).toBe(true);
    a.dispose();
    expect(existsSync(a.dir)).toBe(false);
    expect(existsSync(root), 'the run folder stays while a launch is live').toBe(true);
    b.dispose();
    b.dispose(); // twice is once
    expect(existsSync(root), 'the run folder goes with its last launch').toBe(false);
  });
});

describe('no Chrome a test or a script starts touches the keychain', () => {
  it('every argument list that starts one has --use-mock-keychain (without it macOS asks the person at the Mac for their keychain)', () => {
    const root = path.join(__dirname, '..', '..', '..');
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory() && !/^(?:node_modules|dist|\.git)$/.test(e.name)) walk(path.join(d, e.name));
        else if (e.isFile() && /\.(?:[cm]?[jt]s)$/.test(e.name)) files.push(path.join(d, e.name));
      }
    };
    for (const d of ['packages', 'scripts', '.atelier']) walk(path.join(root, d));
    const launches = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\[[^\]]*['"`]--(?:headless|remote-debugging|user-data-dir)[^\]]*\]/g)].map((m) => ({ f: path.relative(root, f), args: m[0] })));
    const chromes = launches.filter((l) => !l.args.includes('--no-remote')); // Firefox keeps its own store
    expect(chromes.length).toBeGreaterThanOrEqual(6);
    expect(chromes.filter((l) => !l.args.includes("'--use-mock-keychain'")).map((l) => l.f)).toEqual([]);
  });
});

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
describe.skipIf(!ASKED || process.platform === 'win32')('a real Chrome writes its temp files into the launch\'s own folder, and the folder is gone after', () => {
  it('TMPDIR, MAC_CHROMIUM_TMPDIR and the profile are the launch\'s; Chrome wrote there; nothing of the launch is left', async () => {
    const log = path.join(scratch, 'stub.log');
    const stub = path.join(scratch, 'chrome-stub.sh');
    // a stand-in in front of the real Chrome: logs the variables and the profile it was given, and on the harness's
    // stop lists what Chrome wrote in its temp folder before that folder is removed
    writeFileSync(stub, `#!/bin/sh
printf 'TMPDIR=%s\\nMAC=%s\\n' "$TMPDIR" "$MAC_CHROMIUM_TMPDIR" >> '${log}'
for a in "$@"; do case "$a" in --user-data-dir=*) printf 'UDD=%s\\n' "\${a#--user-data-dir=}" >> '${log}';; esac; done
'${chrome}' "$@" &
c=$!
trap 'kill $c 2>/dev/null; wait $c; ls -a "$MAC_CHROMIUM_TMPDIR" | sed "s/^/IN=/" >> '"'${log}'"'; exit 0' TERM
wait $c
`);
    chmodSync(stub, 0o755);
    const r = (await shootLeaf({ chrome: stub, url: 'data:text/html,<title>t</title><p>x</p>', width: 800, height: 600, ready: 'true', portWaitMs: 60_000 })) as { attempts: number };
    expect(r.attempts).toBe(1);
    const lines = readFileSync(log, 'utf8').split('\n');
    const val = (k: string): string => lines.find((l) => l.startsWith(`${k}=`))!.slice(k.length + 1);
    const tmp = val('MAC');
    expect(path.resolve(val('TMPDIR'))).toBe(tmp);
    expect(path.basename(tmp)).toBe('tmp');
    const launchDir = path.dirname(tmp);
    expect(val('UDD')).toBe(path.join(launchDir, 'profile'));
    expect(path.basename(path.dirname(launchDir)).startsWith(RUN_PREFIX)).toBe(true);
    expect(path.dirname(path.dirname(launchDir))).toBe(path.resolve(os.tmpdir()));
    // Chrome really used it (what it used to leave in the system temp folder)
    expect(lines.filter((l) => l.startsWith('IN=') && /chrom|scoped_dir/i.test(l)).length, lines.join('\n')).toBeGreaterThan(0);
    // and the launch, and its run folder (this file's only launch), are gone
    expect(existsSync(launchDir)).toBe(false);
    expect(existsSync(path.dirname(launchDir))).toBe(false);
  }, 120_000);
});
