/**
 * #config-prefs fence (spec §11.3 "Never in prefs"): the kernel never reads the prefs fold to decide anything. No
 * kernel check, no voice capture or send and no permission depends on a preference.
 *
 * Proved on the source, the house way (test/seams-fence.test.ts, test/agent-entry-fence.test.ts):
 *   1. only the daemon imports config/prefs.ts, and config/prefs.ts imports nothing of the kernel but the refusal type;
 *   2. the fold has ONE reader, `forDevice`, and no other way out (its public surface is pinned);
 *   3. the daemon touches the fold in named places only (build, seed, follow, and the dispatcher port);
 *   6. no file under src/ but the fold names the row kind, in code or in a comment (so none can read the rows);
 *   4. the dispatcher reads the port's `forDevice` in ONE function, `authPrefs`, used only for the `auth` result;
 *   5. nothing else under src/ names the fold, its reader or the port.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigPrefs } from '../src/kernel/config/prefs.js';
import { extractSpecifiers, PKG_ROOT, rel, walk } from './helpers.js';

const SRC = path.join(PKG_ROOT, 'src');
const FOLD = 'src/kernel/config/prefs.ts';
const DAEMON = 'src/kernel/lifecycle/daemon.ts';
const DISPATCH = 'src/kernel/socket/dispatch.ts';
const files = walk(SRC, (f) => f.endsWith('.ts')).map((f) => ({ file: rel(f), abs: f, text: readFileSync(f, 'utf8') }));
const textOf = (file: string): string => files.find((f) => f.file === file)!.text;
/** Code only: block and line comments removed (a comment may name the fold; code may not). */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n\r]*/g, '$1');
const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length;
/** Does this specifier, written in `from`, name config/prefs.ts? */
const namesFold = (from: string, spec: string): boolean => spec.startsWith('.') && rel(path.resolve(path.dirname(from), spec)).replace(/\.js$/, '.ts') === FOLD;

describe('#config-prefs: the kernel never reads the prefs fold to decide anything', () => {
  it('the scan sees the files it is about', () => {
    expect(files.length).toBeGreaterThan(100);
    for (const f of [FOLD, DAEMON, DISPATCH]) expect(files.some((x) => x.file === f), f).toBe(true);
  });

  it('only the daemon imports config/prefs.ts; the fold imports nothing of the kernel but the refusal type', () => {
    const importers = files.filter((f) => extractSpecifiers(f.text).some((s) => namesFold(f.abs, s))).map((f) => f.file);
    expect(importers).toEqual([DAEMON]);
    expect(extractSpecifiers(textOf(FOLD)).sort()).toEqual(['../socket/rpc.js', '@a-company/gnomon-contracts']);
  });

  it('the fold has one reader, forDevice, and no other way out', () => {
    expect(Object.getOwnPropertyNames(ConfigPrefs.prototype).sort()).toEqual(['constructor', 'forDevice', 'observe', 'request', 'seed']);
    expect(Object.getOwnPropertyNames(ConfigPrefs).filter((k) => !['length', 'name', 'prototype'].includes(k))).toEqual([]);
    const fold = code(textOf(FOLD));
    // the private state is read by forDevice, by the write (its own previous object) and by observe (the held rev), nowhere else
    expect(count(fold, /#byDevice\.get\(/g)).toBe(3);
    expect(count(fold, /export (?:function|const \w+ = \()/g)).toBe(0); // no exported helper reads it either
  });

  it('the daemon touches the fold only to build it, seed it, follow the log and hand the dispatcher its port', () => {
    const d = code(textOf(DAEMON));
    const uses = [...d.matchAll(/\bconfigPrefs\b(\.\w+)?/g)].map((m) => m[1] ?? '(declared)');
    expect(uses.sort()).toEqual(['(declared)', '.forDevice', '.observe', '.request', '.seed']);
    expect(count(d, /\bConfigPrefs\b/g)).toBe(2); // the import and the one `new`
    // forDevice is handed to the dispatcher's `prefs` port and nothing else
    const line = d.split('\n').find((l) => l.includes('configPrefs.forDevice'))!;
    expect(line.trim().startsWith('prefs: {')).toBe(true);
    expect(count(d, /\bforDevice\b/g)).toBe(2); // the port's key and the call it forwards
  });

  it('the dispatcher reads the port in authPrefs only, and authPrefs is used only for the auth result', () => {
    const d = code(textOf(DISPATCH));
    expect(count(d, /\.forDevice\(/g)).toBe(1);
    expect(count(d, /requests\??\.prefs\b/g)).toBe(3); // authPrefs and the request route (guard and call)
    const fn = d.slice(d.indexOf('const authPrefs = '), d.indexOf('const relayAvailable = '));
    expect(fn).toContain('.forDevice(s.deviceId)'); // the CONNECTION's own device, never a parameter
    expect(fn).toContain("s.principalKind !== 'human'");
    const calls = d.split('\n').filter((l) => /\bauthPrefs\(/.test(l));
    expect(calls.length).toBe(2);
    for (const l of calls) expect(l.trim()).toMatch(/^return \{ (guiToken: out\.guiToken, )?principal: out\.principal, connId: s\.connId, \.\.\.authPrefs\(s\) \};$/);
  });

  it('no file under src/ but the fold names the row kind config.prefs, in code or in a comment (the request kind aside)', () => {
    // every file, comments included: a reader of the rows would have to name the kind, and the daemon seeds through
    // CONFIG_PREFS_SEED_KINDS, a constant of the fold itself
    const KIND = /(?<!request\.)config\.prefs/;
    expect(KIND.test(textOf(FOLD))).toBe(true);
    expect(KIND.test("log.read({ kinds: ['config.prefs'] })")).toBe(true);
    expect(KIND.test("kind === 'request.config.prefs'")).toBe(false);
    expect(files.filter((f) => f.file !== FOLD && KIND.test(f.text)).map((f) => f.file)).toEqual([]);
  });

  it('nothing else under src/ names the fold, its reader or its port', () => {
    const allowed = new Set([FOLD, DAEMON, DISPATCH]);
    const naming = files.filter((f) => !allowed.has(f.file) && /\b(ConfigPrefs|configPrefs|forDevice|authPrefs|CONFIG_PREFS_\w+|validateAuthPrefs|applyPrefsSet)\b|config\/prefs|requests\??\.prefs\b/.test(code(f.text))).map((f) => f.file);
    expect(naming).toEqual([]);
    // the places that decide things do not mention a preference at all
    for (const dir of ['src/kernel/voice/', 'src/kernel/broker/', 'src/kernel/supervisor/', 'src/kernel/sandbox/', 'src/kernel/identity/']) {
      const hits = files.filter((f) => f.file.startsWith(dir) && /config\.prefs|\bPrefs\b|\bprefs\./.test(code(f.text))).map((f) => f.file);
      expect(hits, dir).toEqual([]);
    }
  });
});
