/**
 * #config-prefs fence (spec §11.3 "Never in prefs"): the kernel never reads the prefs fold to decide anything. No
 * kernel check, no voice capture or send and no permission depends on a preference.
 *
 * Proved on the source, the house way (test/seams-fence.test.ts, test/agent-entry-fence.test.ts):
 *   1. only the daemon imports config/prefs.ts, and config/prefs.ts imports nothing of the kernel but the refusal type;
 *   2. the fold has TWO readers, `forDevice` and `lookHint`, and no other way out (its public surface is pinned);
 *      `lookHint` returns only 'day' | 'night' | null and cannot throw;
 *   3. the daemon touches the fold in named places only (build, seed, follow, the dispatcher port, and the web
 *      endpoint's `launchLook`, which the endpoint calls once, with the asking connection's own device);
 *   6. no file under src/ but the fold names the row kind, in code or in a comment (so none can read the rows);
 *   4. the dispatcher reads the port's `forDevice` in ONE function, `authPrefs`, used only for the `auth` result;
 *   5. nothing else under src/ names the fold, its reader or the port.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigPrefs, type PrefsRow } from '../src/kernel/config/prefs.js';
import { extractSpecifiers, PKG_ROOT, rel, walk } from './helpers.js';

const SRC = path.join(PKG_ROOT, 'src');
const FOLD = 'src/kernel/config/prefs.ts';
const DAEMON = 'src/kernel/lifecycle/daemon.ts';
const DISPATCH = 'src/kernel/socket/dispatch.ts';
const ENDPOINT = 'src/kernel/web/endpoint.ts';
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
    for (const f of [FOLD, DAEMON, DISPATCH, ENDPOINT]) expect(files.some((x) => x.file === f), f).toBe(true);
  });

  it('only the daemon imports config/prefs.ts; the fold imports nothing of the kernel but the refusal type', () => {
    const importers = files.filter((f) => extractSpecifiers(f.text).some((s) => namesFold(f.abs, s))).map((f) => f.file);
    expect(importers).toEqual([DAEMON]);
    expect(extractSpecifiers(textOf(FOLD)).sort()).toEqual(['../socket/rpc.js', '@a-company/gnomon-contracts']);
  });

  it('the fold has two readers, forDevice and lookHint, and no other way out', () => {
    expect(Object.getOwnPropertyNames(ConfigPrefs.prototype).sort()).toEqual(['constructor', 'forDevice', 'lookHint', 'observe', 'request', 'seed']);
    expect(Object.getOwnPropertyNames(ConfigPrefs).filter((k) => !['length', 'name', 'prototype'].includes(k))).toEqual([]);
    const fold = code(textOf(FOLD));
    // the private state is read by forDevice, by lookHint, by the write (its own previous object) and by observe (the held rev), nowhere else
    expect(count(fold, /#byDevice\.get\(/g)).toBe(4);
    expect(count(fold, /export (?:function|const \w+ = \()/g)).toBe(0); // no exported helper reads it either
  });

  it('lookHint returns only day, night or null, and cannot throw', () => {
    const KERNEL = 'p:abcdefgh/kernel';
    const DEV = (n: number): string => `dev:abcdefgh/mac-${n}`;
    const fold = new ConfigPrefs({ kernelPrincipal: KERNEL, append: () => Promise.resolve() });
    const row = (deviceId: string, rev: number, prefs: Record<string, unknown>): PrefsRow => ({ kind: 'config.prefs', principal: KERNEL, deviceId, payload: { principal: 'p:abcdefgh/founder', deviceId, connId: `conn:01J${'0'.repeat(21)}01`, rev, prefs } });
    const seen = new Set<unknown>();
    const ask = (d: unknown): unknown => {
      const v = fold.lookHint(d as string);
      seen.add(v);
      return v;
    };
    expect(ask(DEV(1))).toBeNull(); // nothing stored
    fold.seed([row(DEV(1), 1, { theme: 'day' }), row(DEV(2), 1, { theme: 'night' }), row(DEV(3), 1, { theme: 'auto' }), row(DEV(4), 1, { motion: 'reduced' })]);
    expect(fold.forDevice(DEV(1)).rev, 'the rig rows are folded (a row the fold ignores proves nothing)').toBe(1);
    expect([ask(DEV(1)), ask(DEV(2)), ask(DEV(3)), ask(DEV(4)), ask(DEV(5))]).toEqual(['day', 'night', null, null, null]);
    // a theme outside the closed set never becomes a row, so it never becomes a hint
    fold.observe(row(DEV(6), 1, { theme: 'dusk' }));
    expect(ask(DEV(6))).toBeNull();
    // anything that is not a device id: null, never a throw
    for (const odd of [undefined, null, 7, {}, [], '', '__proto__', 'constructor', Symbol.iterator]) expect(() => ask(odd), String(odd)).not.toThrow();
    expect([...seen].sort()).toEqual(['day', 'night', null].sort());
    // the stored value is compared, never returned: the reader's body names the two literals and nothing else leaves it
    const body = code(textOf(FOLD));
    const fn = body.slice(body.indexOf('lookHint(deviceId: string)'), body.indexOf('request(asker: PrefsAsker'));
    expect(fn).toContain("return theme === 'day' ? 'day' : theme === 'night' ? 'night' : null;");
    expect(count(fn, /\breturn\b/g)).toBe(2); // that line, and the catch's `return null`
    expect(fn).toMatch(/catch \{\s*return null;\s*\}/);
  });

  it('the daemon touches the fold only to build it, seed it, follow the log, hand the dispatcher its port and hand the web endpoint its look hint', () => {
    const d = code(textOf(DAEMON));
    const uses = [...d.matchAll(/\bconfigPrefs\b(\.\w+)?/g)].map((m) => m[1] ?? '(declared)');
    expect(uses.sort()).toEqual(['(declared)', '.forDevice', '.lookHint', '.observe', '.request', '.seed']);
    // lookHint is named once, handed to the web endpoint's `launchLook` and nothing else
    expect(count(d, /\blookHint\b/g)).toBe(1);
    expect(count(d, /\blaunchLook\b/g)).toBe(1);
    expect(d.split('\n').find((l) => l.includes('configPrefs.lookHint'))!.trim().startsWith('launchLook:')).toBe(true);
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

  it('the web endpoint calls launchLook once, with the asking connection own device, before the mint, and keeps the look out of the binding, status and every row', () => {
    const e = code(textOf(ENDPOINT));
    expect(count(e, /\blaunchLook\b/g)).toBe(2); // the option and the one call
    expect(count(e, /launchLook\?\.\(asker\.deviceId\)/g)).toBe(1); // the CONNECTION's own device, never a parameter
    expect(count(e, /\blookHint\b/g)).toBe(0);
    const mint = e.slice(e.indexOf('async #mintLaunch('), e.indexOf('detachListener()'));
    expect(mint.indexOf('launchLook?.(')).toBeGreaterThan(0);
    expect(mint.indexOf('launchLook?.(')).toBeLessThan(mint.indexOf('this.access.mint(binding)')); // before the token exists
    expect(mint).toMatch(/try \{\s*const hint: unknown = this\.#o\.launchLook\?\.\(asker\.deviceId\);[^}]*\} catch \{\s*look = null;\s*\}/); // a throw is no hint
    // the URL is composed from the fixed table, never from the value
    expect(e).toContain("LAUNCH_LOOK_FRAGMENT: Readonly<Record<LaunchLook, string>> = Object.freeze({ day: '&look=day', night: '&look=night' })");
    expect(mint).toContain("${look === null ? '' : LAUNCH_LOOK_FRAGMENT[look]}`");
    expect(mint).not.toMatch(/&look=/);
    // the look is named in #mintLaunch and the grant type only: not in the binding, status() or any row the endpoint writes
    const binding = mint.split('\n').find((l) => l.includes('const binding: LaunchBinding'))!;
    expect(binding).not.toMatch(/look/i);
    const rest = e.replace(mint, '');
    expect([...rest.matchAll(/^.*look.*$/gim)].map((m) => m[0].trim())).toEqual([
      "launchLook?: (deviceId: string) => 'day' | 'night' | null;",
      'look?: LaunchLook;',
      "export type LaunchLook = 'day' | 'night';",
      "export const LAUNCH_LOOK_FRAGMENT: Readonly<Record<LaunchLook, string>> = Object.freeze({ day: '&look=day', night: '&look=night' });",
    ]);
    const status = e.slice(e.indexOf('status(): Record<string, unknown>'), e.indexOf('revokeAll'));
    expect(status.length).toBeGreaterThan(100);
    expect(status).not.toMatch(/look/i);
    expect(count(mint, /#o\.log\(|#log/g)).toBe(0);
    // launch.ts (the token store and its binding) does not know the look at all
    expect(code(textOf('src/kernel/web/launch.ts'))).not.toMatch(/look/i);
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
    const naming = files.filter((f) => !allowed.has(f.file) && /\b(ConfigPrefs|configPrefs|forDevice|authPrefs|CONFIG_PREFS_\w+|validateAuthPrefs|applyPrefsSet|lookHint|launchLook)\b|config\/prefs|requests\??\.prefs\b/.test(code(f.text))).map((f) => f.file);
    expect(naming).toEqual([ENDPOINT]); // the web endpoint, for `launchLook` only (pinned above: the option and one call)
    expect(/\b(ConfigPrefs|configPrefs|forDevice|authPrefs|CONFIG_PREFS_\w+|validateAuthPrefs|applyPrefsSet|lookHint)\b|config\/prefs|requests\??\.prefs\b/.test(code(textOf(ENDPOINT)))).toBe(false);
    expect(count(code(textOf(DISPATCH)), /\b(lookHint|launchLook)\b/g)).toBe(0);
    // the places that decide things do not mention a preference at all
    for (const dir of ['src/kernel/voice/', 'src/kernel/broker/', 'src/kernel/supervisor/', 'src/kernel/sandbox/', 'src/kernel/identity/']) {
      const hits = files.filter((f) => f.file.startsWith(dir) && /config\.prefs|\bPrefs\b|\bprefs\./.test(code(f.text))).map((f) => f.file);
      expect(hits, dir).toEqual([]);
    }
  });
});
