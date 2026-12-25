/**
 * #net-guard (8.2.4 D4 chunk D2; arky-d4-plan §2d + Addendum 1, 2, 5; spec §3.4.6, §15.5 row `session-guarded`): the
 * GUARDED variant of the session profile, as text. The only outbound allows are the proxy port and the kernel socket;
 * the endpoint deny stays; every IP bind is denied with NO allow; nsurlsessiond is denied; the per-spawn marker is
 * read-denied after every read allow. The plan reports its network class `full`. Enforcement: session-guard-sandbox.test.ts.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSessionPolicy } from '../src/kernel/manifest/policy.js';
import { appSocketDenySbpl, carveLinkDenySbpl, FETCH_COURIER_MACH_SERVICES, GUARD_DENIED_MACH_SERVICES, guardSbpl, messagingSocketDenySbpl, SbplError, scrubCarvedLinks, sessionProfileSbpl, SESSION_PROFILE_VERSION, URL_OPEN_MACH_SERVICES, type SessionGuard } from '../src/platform/darwin/session-sbpl.js';
import { NETWORK_EGRESS_PARTIAL, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { GOLDEN_EXTRAS, GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const G = '/gnomon-golden-nonexistent';
const guard: SessionGuard = { proxyPort: 51234, kernelSock: `${G}/home/.gnomon/run/k.sock`, markerPath: `${G}/home/.gnomon/sessions/abc/spawn-marker` };
const policy = buildSessionPolicy(GOLDEN_INPUT);
const lines = (sb: string): string[] => sb.split('\n');

describe('#net-guard the guarded session profile (text)', () => {
  it('v14 (v13 + the p-tasks-writes tasks carve); the un-guarded profile carries no guard rule and no marker', () => {
    expect(SESSION_PROFILE_VERSION).toBe(18);
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS);
    expect(sb).not.toContain('(deny network-outbound)\n');
    expect(sb).not.toContain('nsurlsessiond');
    expect(sb).not.toContain('file-read-data');
    expect(lines(sb)[0]).toMatch(/^;; gnomon session profile v18 \(spec/);
  });

  it('the only outbound allows are the proxy port and the kernel socket, after every other network line', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    const L = lines(sb);
    expect(L[0]).toMatch(/^;; gnomon session profile v18 guarded /);
    const allows = L.filter((l) => l.startsWith('(allow network'));
    expect(allows).toEqual([`(allow network-outbound (remote ip "localhost:51234"))`, `(allow network-outbound (remote unix-socket (path-literal "${guard.kernelSock}")))`]);
    const blanket = L.indexOf('(deny network-outbound)');
    expect(blanket).toBeGreaterThan(0);
    // the endpoint-port deny stays, and is BEFORE the blanket (last match wins: the proxy allow names another port)
    const endpoint = L.indexOf('(deny network-outbound (remote ip "localhost:4123"))');
    expect(endpoint).toBeGreaterThan(0);
    expect(endpoint).toBeLessThan(blanket);
    // every other network-outbound line (tmux, screen) comes before the blanket; the credential denies after it
    // (the #messaging-closure cc-socks deny is the exception: it is rendered after every allow, see below)
    const ccSocks = messagingSocketDenySbpl();
    const appSock = appSocketDenySbpl(policy);
    for (const [i, l] of L.entries()) if (l.startsWith('(deny network-outbound (remote unix-socket') && !l.includes('com\\.apple\\.launchd') && !ccSocks.includes(l) && l !== appSock) expect(i).toBeLessThan(blanket);
    // G-MSG-03 (v17): the three cc-socks denies follow every allow of the guarded profile (the kernel-socket allow
    // included) and sit right before the helper denies, so nothing re-opens them
    const lastAllow = L.reduce((a, l, i) => (l.startsWith('(allow') ? i : a), -1);
    expect(ccSocks).toHaveLength(3);
    // #app-link (v18): the app.sock deny follows every allow too, right before them
    expect(L.indexOf(appSock)).toBeGreaterThan(lastAllow);
    expect(L.indexOf(appSock)).toBe(L.indexOf(ccSocks[0]!) - 1);
    expect(L.indexOf(ccSocks[0]!)).toBeGreaterThan(lastAllow);
    expect(L.slice(L.indexOf(ccSocks[0]!), L.indexOf(ccSocks[0]!) + 3)).toEqual(ccSocks);
    expect(L.filter((l) => ccSocks.includes(l))).toEqual(ccSocks);
    expect(L.findIndex((l) => l.includes('com\\.apple\\.launchd'))).toBeGreaterThan(blanket);
    expect(allows.every((a) => L.indexOf(a) > blanket)).toBe(true);
  });

  // G-TNT-74 (8.2.4 netguard-leak triage): nothing after the blanket outbound deny re-opens egress. Only the two named
  // allows follow it; no `(allow default)`, `(allow network*)` (bare or filtered) or `(allow network-outbound ...)` on
  // another address is rendered after it, and `(allow default)` appears once, as line 3
  it('G-TNT-74: nothing after the blanket deny re-allows outbound (no allow default, no allow network*, no other address)', () => {
    const L = lines(sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard));
    const blanket = L.indexOf('(deny network-outbound)');
    expect(L.filter((l) => l.startsWith('(allow default'))).toEqual(['(allow default)']);
    expect(L.indexOf('(allow default)')).toBe(2);
    const after = L.slice(blanket + 1).filter((l) => /^\(allow\b/.test(l));
    expect(after.filter((l) => /^\(allow (default|network)/.test(l))).toEqual([`(allow network-outbound (remote ip "localhost:51234"))`, `(allow network-outbound (remote unix-socket (path-literal "${guard.kernelSock}")))`]);
    expect(after.filter((l) => /network\*|\(allow network\)/.test(l))).toEqual([]);
    // the kernel's launch plan carries the same bytes (the supervisor renders through sessionLaunchPlan with `guard`)
    if (existsSync('/usr/bin/sandbox-exec')) {
      const plan = sessionLaunchPlan({ policy, binaryReal: '/usr/bin/nc', argv: ['-z', '1.1.1.1', '443'], extras: GOLDEN_EXTRAS, guard }, 'darwin', () => 15, () => true);
      expect(plan.args[1]).toBe(sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard));
    }
  });

  it('every IP bind is denied with no allow (Addendum 1); nsurlsessiond is denied (Addendum 5)', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    expect(sb).toContain('(deny network-bind (local ip "*:*"))');
    expect(sb).not.toMatch(/\(allow network-bind/);
    expect(sb).toContain('(global-name "com.apple.nsurlsessiond")');
  });

  it('Aegis 824 H5: the fetch and URL-open couriers are denied (p-guard-sbpl H5); configd is not; un-guarded has none', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    const mach = lines(sb).filter((l) => l.startsWith('(deny mach-lookup') && l.includes('nsurlsessiond'));
    expect(mach).toHaveLength(1);
    for (const n of ['com.apple.nsurlsessiond', 'com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.ocspd', 'com.apple.coreservices.launchservicesd', 'com.apple.lsd.open', 'com.apple.lsd.openurl', 'com.apple.coreservices.quarantine-resolver', 'com.apple.coreservices.appleevents']) {
      expect(mach[0]).toContain(`(global-name "${n}")`);
    }
    expect([...GUARD_DENIED_MACH_SERVICES]).toEqual([...FETCH_COURIER_MACH_SERVICES, ...URL_OPEN_MACH_SERVICES]);
    expect(sb).toContain('(deny appleevent-send)');
    expect(sb).not.toContain('SystemConfiguration');
    const plain = sessionProfileSbpl(policy, GOLDEN_EXTRAS);
    expect(plain).not.toContain('trustd');
    expect(plain).not.toContain('quarantine-resolver');
  });

  it('the per-spawn marker is read-denied after every read allow, before the helper denies', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    const L = lines(sb);
    const m = L.indexOf(`(deny file-read-data (literal "${guard.markerPath}"))`);
    expect(m).toBeGreaterThan(0);
    const lastAllowRead = Math.max(...L.map((l, i) => (/^\(allow file-read/.test(l) ? i : -1)));
    expect(m).toBeGreaterThan(lastAllowRead);
    expect(L.findIndex((l) => l.startsWith('(deny process-exec (regex #"/GnomonHelper'))).toBeGreaterThan(m);
  });

  it('an un-guarded profile can carry the marker too (the old tree is swept by it)', () => {
    const sb = sessionProfileSbpl(policy, { ...GOLDEN_EXTRAS, spawnMarker: guard.markerPath });
    expect(sb).toContain(`(deny file-read-data (literal "${guard.markerPath}"))`);
    expect(sb).not.toContain('(deny network-outbound)\n');
  });

  it('fails closed: a bad port, an inexpressible socket path, no marker', () => {
    expect(() => guardSbpl({ ...guard, proxyPort: 0 })).toThrow(SbplError);
    expect(() => guardSbpl({ ...guard, proxyPort: 70000 })).toThrow(SbplError);
    expect(() => guardSbpl({ ...guard, kernelSock: '/tmp/a"b.sock' })).toThrow(SbplError);
    expect(() => sessionProfileSbpl(policy, GOLDEN_EXTRAS, { ...guard, markerPath: '' })).toThrow(SbplError);
    // #app-link: a policy that names no Gnomon home cannot close app.sock, so it is refused
    expect(() => sessionProfileSbpl({ ...policy, denyRead: policy.denyRead.filter((d) => d.class !== 'gnomon-home') }, GOLDEN_EXTRAS)).toThrow(/names no Gnomon home/);
  });

  // the plan needs /usr/bin/sandbox-exec on the host (the backend checks it); the text cases above run anywhere
  it.runIf(existsSync('/usr/bin/sandbox-exec'))('the darwin plan reports a guarded launch network:full without NETWORK_EGRESS_PARTIAL; win32 refuses a guard', () => {
    const base = { policy, binaryReal: '/bin/true', argv: [], extras: GOLDEN_EXTRAS };
    const plain = sessionLaunchPlan(base, 'darwin', () => 15, () => true);
    const guarded = sessionLaunchPlan({ ...base, guard }, 'darwin', () => 15, () => true);
    expect(plain.network).toBe('partial');
    expect(plain.partial).toContain(NETWORK_EGRESS_PARTIAL);
    expect(guarded.network).toBe('full');
    expect(guarded.partial).not.toContain(NETWORK_EGRESS_PARTIAL);
    expect(guarded.profileHash).not.toBe(plain.profileHash);
    expect(guarded.args[1]).toContain('(deny network-outbound)');
    expect(() => sessionLaunchPlan({ ...base, guard, hsid: 'h1' }, 'win32')).toThrow(LifecycleRefusal);
    // an inexpressible guard path refuses the launch sandbox-unavailable (never a weaker profile)
    expect(() => sessionLaunchPlan({ ...base, guard: { ...guard, kernelSock: '/x"y' } }, 'darwin', () => 15, () => true)).toThrow(LifecycleRefusal);
  });
});

describe('Aegis 824 H2: no links in the carve-backs (v15)', () => {
  it('every carve-back gets a symlink-create deny (require-all: an OR would deny every create) and a file-link deny, after the carve allow', () => {
    const policy = buildSessionPolicy(GOLDEN_INPUT);
    const L = sessionProfileSbpl(policy, GOLDEN_EXTRAS).split('\n');
    const allow = L.findIndex((l) => l.startsWith('(allow file-write* ') && l.includes('.jsonl'));
    const sym = L.findIndex((l) => l.startsWith('(deny file-write-create '));
    const link = L.findIndex((l) => l.startsWith('(deny file-link '));
    expect(allow).toBeGreaterThan(0);
    expect(sym).toBeGreaterThan(allow);
    expect(link).toBe(sym + 1);
    expect(L.slice(sym + 2).some((l) => l.startsWith('(allow file-write'))).toBe(false); // nothing later re-opens a create
    const carves = policy.allowWrite ?? [];
    expect(carves.length).toBeGreaterThanOrEqual(4); // transcript, <uuid>/**, memory/**, session-env, tasks/<uuid>
    expect(L[sym]!.match(/\(require-all \(vnode-type SYMLINK\) /g)).toHaveLength(carves.length);
    expect(carveLinkDenySbpl([])).toEqual([]);
  });

  it('scrubCarvedLinks unlinks only symlinks (lstat first, never followed), reports multi-linked files, skips a missing path', () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-scrub-')));
    try {
      const outside = path.join(d, 'outside');
      fs.mkdirSync(path.join(outside, 'deep'), { recursive: true });
      fs.writeFileSync(path.join(outside, 'zshrc'), 'keep');
      const carve = path.join(d, 'carve');
      fs.mkdirSync(path.join(carve, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(carve, 'a.jsonl'), 'x');
      fs.symlinkSync(path.join(outside, 'zshrc'), path.join(carve, 'b.jsonl'));
      fs.symlinkSync(outside, path.join(carve, 'sub', 'dirlink')); // a dir link is removed, its target never walked
      fs.linkSync(path.join(outside, 'zshrc'), path.join(carve, 'sub', 'hard'));
      const r = scrubCarvedLinks([carve, path.join(d, 'missing')]);
      expect(r.removed.sort()).toEqual([path.join(carve, 'b.jsonl'), path.join(carve, 'sub', 'dirlink')]);
      expect(r.multiLinked).toEqual([path.join(carve, 'sub', 'hard')]);
      expect(r.errors).toEqual([]);
      expect(fs.readFileSync(path.join(outside, 'zshrc'), 'utf8')).toBe('keep');
      expect(fs.existsSync(path.join(outside, 'deep'))).toBe(true);
      expect(fs.readFileSync(path.join(carve, 'a.jsonl'), 'utf8')).toBe('x');
      // a carve path that IS a link is itself removed (never followed)
      fs.symlinkSync(outside, path.join(d, 'carve2'));
      expect(scrubCarvedLinks([path.join(d, 'carve2')]).removed).toEqual([path.join(d, 'carve2')]);
      expect(fs.existsSync(outside)).toBe(true);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
