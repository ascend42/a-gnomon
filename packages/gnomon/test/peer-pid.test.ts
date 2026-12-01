/**
 * #session-egress peer attribution (8.2.4 D4 chunk D2; arky-d4-plan §2e): lsof `-Fp` parsing and the fail-closed
 * lookup behind the PeerPidSource seam. Pure (the lsof run is a seam).
 */
import { describe, expect, it } from 'vitest';
import { lsofPeerArgs, lsofPeerPids, parseLsofPids } from '../src/platform/darwin/peer-pid.js';

describe('#session-egress peerPids (lsof -Fp)', () => {
  it('parses p lines, drops the kernel pid, duplicates, other fields and malformed lines', () => {
    const out = 'p4242\nf12\np100\nf7\np4242\np100\npabc\np-3\np0\n\nc node\np777 \n';
    expect(parseLsofPids(out, 100)).toEqual([4242, 777]);
    expect(parseLsofPids('', 1)).toEqual([]);
  });

  it('asks lsof for the established client end on 127.0.0.1', () => {
    expect(lsofPeerArgs(53211)).toEqual(['-nP', '-iTCP@127.0.0.1:53211', '-sTCP:ESTABLISHED', '-Fp']);
  });

  it('fails closed: an error, a throw or a bad port is no owner', async () => {
    const seen: string[][] = [];
    const ok = lsofPeerPids({ excludePid: 9, run: async (_f, a) => (seen.push(a), { stdout: 'p9\np31\n', error: false }) });
    expect(await ok(1234)).toEqual([31]);
    expect(seen[0]).toEqual(lsofPeerArgs(1234));
    expect(await lsofPeerPids({ run: async () => ({ stdout: 'p31\n', error: true }) })(1234)).toEqual([]);
    expect(await lsofPeerPids({ run: async () => Promise.reject(new Error('boom')) })(1234)).toEqual([]);
    for (const bad of [0, -1, 70000, 1.5]) expect(await ok(bad)).toEqual([]);
  });
});
