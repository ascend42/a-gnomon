/**
 * #net-guard (8.2.4 D4 chunk D2; arky-d4-plan §2d + Addendum 1, 2, 5; spec §3.4.6, §15.5 row `session-guarded`): the
 * GUARDED variant of the session profile, as text. The only outbound allows are the proxy port and the kernel socket;
 * the endpoint deny stays; every IP bind is denied with NO allow; nsurlsessiond is denied; the per-spawn marker is
 * read-denied after every read allow. The plan reports its network class `full`. Enforcement: session-guard-sandbox.test.ts.
 */
// @gnomon-platform: darwin, linux
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSessionPolicy } from '../src/kernel/manifest/policy.js';
import { guardSbpl, SbplError, sessionProfileSbpl, SESSION_PROFILE_VERSION, type SessionGuard } from '../src/platform/darwin/session-sbpl.js';
import { NETWORK_EGRESS_PARTIAL, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { GOLDEN_EXTRAS, GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const G = '/gnomon-golden-nonexistent';
const guard: SessionGuard = { proxyPort: 51234, kernelSock: `${G}/home/.gnomon/run/k.sock`, markerPath: `${G}/home/.gnomon/sessions/abc/spawn-marker` };
const policy = buildSessionPolicy(GOLDEN_INPUT);
const lines = (sb: string): string[] => sb.split('\n');

describe('#net-guard the guarded session profile (text)', () => {
  it('v14 (v13 + the p-tasks-writes tasks carve); the un-guarded profile carries no guard rule and no marker', () => {
    expect(SESSION_PROFILE_VERSION).toBe(14);
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS);
    expect(sb).not.toContain('(deny network-outbound)\n');
    expect(sb).not.toContain('nsurlsessiond');
    expect(sb).not.toContain('file-read-data');
    expect(lines(sb)[0]).toMatch(/^;; gnomon session profile v14 \(spec/);
  });

  it('the only outbound allows are the proxy port and the kernel socket, after every other network line', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    const L = lines(sb);
    expect(L[0]).toMatch(/^;; gnomon session profile v14 guarded /);
    const allows = L.filter((l) => l.startsWith('(allow network'));
    expect(allows).toEqual([`(allow network-outbound (remote ip "localhost:51234"))`, `(allow network-outbound (remote unix-socket (path-literal "${guard.kernelSock}")))`]);
    const blanket = L.indexOf('(deny network-outbound)');
    expect(blanket).toBeGreaterThan(0);
    // the endpoint-port deny stays, and is BEFORE the blanket (last match wins: the proxy allow names another port)
    const endpoint = L.indexOf('(deny network-outbound (remote ip "localhost:4123"))');
    expect(endpoint).toBeGreaterThan(0);
    expect(endpoint).toBeLessThan(blanket);
    // every other network-outbound line (tmux, screen) comes before the blanket; the credential denies after it
    for (const [i, l] of L.entries()) if (l.startsWith('(deny network-outbound (remote unix-socket') && !l.includes('com\\.apple\\.launchd')) expect(i).toBeLessThan(blanket);
    expect(L.findIndex((l) => l.includes('com\\.apple\\.launchd'))).toBeGreaterThan(blanket);
    expect(allows.every((a) => L.indexOf(a) > blanket)).toBe(true);
  });

  it('every IP bind is denied with no allow (Addendum 1); nsurlsessiond is denied (Addendum 5)', () => {
    const sb = sessionProfileSbpl(policy, GOLDEN_EXTRAS, guard);
    expect(sb).toContain('(deny network-bind (local ip "*:*"))');
    expect(sb).not.toMatch(/\(allow network-bind/);
    expect(sb).toContain('(deny mach-lookup (global-name "com.apple.nsurlsessiond"))');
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
