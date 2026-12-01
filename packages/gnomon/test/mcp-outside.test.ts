/**
 * G-TNT-11 at the book level (#mcp-outside, taint arc §1b): the per-server outside-text mark. PURE and Windows-safe
 * (in-memory rows, no filesystem, no daemon). The desk request and its card are in mcp-outside-desk.test.ts.
 *   - unknown by default (and unknown taints); a kernel-signed human `no` binds {launchHash, pluginVersion, textHash};
 *   - a launch, plugin or text change drops it: one kernel row {outside:'unknown', why}, hidden at once;
 *   - no listing (text cannot be checked) answers unknown without a drop; http/sse never answer `no`;
 *   - forged rows are ignored; first-party Paradigm, kernel verbs and the mod bridge are exempt; mods taint on egress, and
 *     a mod is `no` only when relayed with no network (Aegis 824 M1).
 */
import { describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { KERNEL_VERB_SERVER, McpOutside, mcpOutsidePort, MOD_BRIDGE_SERVER, OutsideBook, outsideVerdict, sessionOutside, type OutsideFacts } from '../src/kernel/desk/mcp-outside.js';
import { FIRST_PARTY_PARADIGM } from '../src/kernel/desk/mcp-servers.js';
import type { RuleRow } from '../src/kernel/supervisor/rules.js';

const ID = 'user::neurons';
const L1 = `hmac-sha256:${'1'.repeat(64)}`;
const L2 = `hmac-sha256:${'2'.repeat(64)}`;
const T1 = `sha256:${'a'.repeat(64)}`;
const T2 = `sha256:${'b'.repeat(64)}`;

function world(f: Partial<OutsideFacts> | null = {}) {
  const rows: RuleRow[] = [];
  let facts: OutsideFacts | null = f === null ? null : { id: ID, transport: 'stdio', launchHash: L1, pluginVersion: null, textHash: T1, ...f };
  let now = 0;
  const o = new McpOutside({
    principal: 'k:kernel',
    isKernelKey: (k) => k === 'kk',
    source: { head: () => rows.length, read: (from, to) => rows.slice(from - 1, to) },
    append: async (kind, payload) => void rows.push({ seq: rows.length + 1, kind, principal: 'k:kernel', keyId: 'kk', payload }),
    facts: () => facts,
    clock: () => now,
  });
  return {
    o,
    rows,
    set: (p: Partial<OutsideFacts>) => {
      facts = { ...facts!, ...p };
      now += 10_000; // past the facts cache
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('G-TNT-11 #mcp-outside book', () => {
  it('unknown by default; a human no mark answers no while its binding holds', async () => {
    const w = world();
    expect(w.o.outsideOf(ID)).toBe('unknown');
    await w.o.mark({ id: ID, launchHash: L1, textHash: T1, pluginVersion: null });
    expect(w.rows[0]!.payload).toEqual({ id: ID, outside: 'no', why: 'human', launchHash: L1, textHash: T1 });
    // the row the kernel writes is one the contract accepts
    expect(validateKindPayload('mcp.outside.mark', w.rows[0]!.payload)).toEqual([]);
    expect(w.o.outsideOf(ID)).toBe('no');
  });

  it.each([
    ['launch', { launchHash: L2 }, 'launch-changed'],
    ['text', { textHash: T2 }, 'text-changed'],
    ['plugin version', { pluginVersion: '2.0.0' }, 'plugin-changed'],
  ] as const)('a %s change drops the mark: one kernel row, hidden at once', async (_n, change, why) => {
    const w = world();
    await w.o.mark({ id: ID, launchHash: L1, textHash: T1, pluginVersion: null });
    w.set(change);
    expect(w.o.outsideOf(ID)).toBe('unknown');
    expect(w.o.outsideOf(ID)).toBe('unknown'); // hidden before its row lands
    await tick();
    const drops = w.rows.filter((r) => (r.payload as { why: string }).why === why);
    expect(drops).toHaveLength(1);
    expect(drops[0]!.payload).toEqual({ id: ID, outside: 'unknown', why });
    expect(validateKindPayload('mcp.outside.mark', drops[0]!.payload)).toEqual([]);
    // changing back does not revive it (the drop is on the chain)
    w.set({ launchHash: L1, textHash: T1, pluginVersion: null });
    expect(w.o.outsideOf(ID)).toBe('unknown');
  });

  it('no listing: the text cannot be checked, so unknown (not dropped)', async () => {
    const w = world();
    await w.o.mark({ id: ID, launchHash: L1, textHash: T1, pluginVersion: null });
    w.set({ textHash: null });
    expect(w.o.outsideOf(ID)).toBe('unknown');
    await tick();
    expect(w.rows).toHaveLength(1);
    w.set({ textHash: T1 });
    expect(w.o.outsideOf(ID)).toBe('no');
  });

  it('http and sse never answer no (the contract refuses a remote no at the desk; a row for one is dropped here)', () => {
    const e = { id: ID, outside: 'no' as const, launchHash: L1, textHash: T1, pluginVersion: null, seq: 1 };
    for (const transport of ['http', 'sse'] as const) expect(outsideVerdict(e, { id: ID, transport, launchHash: L1, pluginVersion: null, textHash: T1 }).outside).toBe('unknown');
  });

  it('clear goes back to unknown with one human row', async () => {
    const w = world();
    await w.o.mark({ id: ID, launchHash: L1, textHash: T1, pluginVersion: null });
    expect(await w.o.clear(ID)).toBe(true);
    expect(w.rows[1]!.payload).toEqual({ id: ID, outside: 'unknown', why: 'human' });
    expect(w.o.outsideOf(ID)).toBe('unknown');
    expect(await w.o.clear(ID)).toBe(false);
  });

  it('forged rows widen nothing: another principal, a non-kernel key, a kernel-written why', () => {
    const b = new OutsideBook({ principal: 'k:kernel', isKernelKey: (k) => k === 'kk' });
    const no = { id: ID, outside: 'no', why: 'human', launchHash: L1, textHash: T1 };
    b.fold({ seq: 1, kind: 'mcp.outside.mark', principal: 'h:human', keyId: 'kk', payload: no });
    b.fold({ seq: 2, kind: 'mcp.outside.mark', principal: 'k:kernel', keyId: 'other', payload: no });
    b.fold({ seq: 3, kind: 'mcp.outside.mark', principal: 'k:kernel', keyId: 'kk', payload: { ...no, why: 'text-changed' } });
    b.fold({ seq: 4, kind: 'mcp.outside.mark', principal: 'k:kernel', keyId: 'kk', payload: { ...no, textHash: 'nope' } });
    expect(b.of(ID)).toBeNull();
    b.fold({ seq: 5, kind: 'mcp.outside.mark', principal: 'k:kernel', keyId: 'kk', payload: no });
    expect(b.of(ID)?.outside).toBe('no');
    // narrowing back to unknown is honoured from any kernel-principal key
    b.fold({ seq: 6, kind: 'mcp.outside.mark', principal: 'k:kernel', keyId: 'old', payload: { id: ID, outside: 'unknown', why: 'launch-changed' } });
    expect(b.of(ID)).toBeNull();
  });

  it('exempt: first-party Paradigm, the kernel verbs and the mod bridge; mods taint on egress; unresolved is unknown', async () => {
    const w = world();
    expect(w.o.outsideOf(FIRST_PARTY_PARADIGM)).toBe('no');
    await w.o.mark({ id: ID, launchHash: L1, textHash: T1, pluginVersion: null });
    const port = mcpOutsidePort({
      outside: w.o,
      firstPartyServed: (h) => h === 'h1',
      servedId: (h, n) => (h === 'h1' && n === 'neurons' ? ID : h === 'h1' && n === 'fresh' ? 'user::fresh' : null),
      modNetwork: (h, n) => (n === 'gm_acme_web' ? 'egress' : n === 'gm_acme_local' ? (h === 'h1' ? 'none' : 'open') : null),
    });
    expect(port('h1', KERNEL_VERB_SERVER)).toBe('no');
    expect(port('h1', MOD_BRIDGE_SERVER)).toBe('no');
    expect(port('h1', 'paradigm')).toBe('no');
    expect(port('h2', 'paradigm')).toBe('unknown'); // a user server named paradigm is not the first-party one
    expect(port('h1', 'neurons')).toBe('no');
    expect(port('h1', 'fresh')).toBe('unknown');
    expect(port('h1', 'gm_acme_web')).toBe('yes');
    expect(port('h1', 'gm_acme_local')).toBe('no'); // relayed in h1 with no egress grant: no network at all
    expect(port('h2', 'gm_acme_local')).toBe('unknown'); // Aegis 824 M1: not relayed there, so it has the session's network
    expect(port('h1', 'nobody')).toBe('unknown');
  });

  it('Aegis 824 M1: sessionOutside never answers no for a mod that has network', () => {
    const book = { outsideOf: (): 'no' => 'no' as const };
    expect(sessionOutside({ kind: 'mod', network: 'none' }, book)).toBe('no');
    expect(sessionOutside({ kind: 'mod', network: 'egress' }, book)).toBe('yes');
    expect(sessionOutside({ kind: 'mod', network: 'open' }, book)).toBe('unknown');
  });
});
