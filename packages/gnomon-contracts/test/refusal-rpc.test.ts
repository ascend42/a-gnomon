/**
 * refusal:v1 (G-CON-02 partial: Warpline's refusal shape is a strict subset)
 * and gnomon-rpc:v1 (hello negotiation, frozen verbs, clientApiId).
 *
 * Warpline is NEVER imported. Before the repo split its refusal.ts/admit.ts/
 * predict.ts sources were read as text from the sibling package; Warpline
 * stays in a-paradigm, so a-gnomon reads a snapshot of the same enums and exit
 * table (test/fixtures/warpline-refusal.snapshot.json, taken with the same
 * extraction at the a-paradigm commit it names; cut plan v2 step 6f: no test
 * reads outside the repo). Fixtures of Warpline's shape are built from it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  refuse,
  refusalOf,
  validateRefusalV1,
  exitCodeFor,
  exitCodeForResult,
  jsonRpcCodeFor,
  REFUSAL_CODES,
  REFUSAL_GATES,
  RETRIABILITIES,
  WARPLINE_REFUSAL_CODES,
  MAX_CONTESTED,
  VOICE_REFUSAL_REASONS,
  LINK_REFUSAL_REASONS,
  RefusedError,
  negotiateHello,
  GNOMON_RPC_V1,
  VERBS,
  VERB_NAMES,
  RELAY_NAMES,
  CLIENT_METHODS,
  renderEnumValue,
  computeClientApiId,
  computeKitId,
  CLIENT_API_DESCRIPTOR,
  CLIENT_API_ID,
  KIT_ID,
  KIT_V1_DESCRIPTOR,
  CARD_KINDS,
  CARD_RESERVED_VALUES,
  type RefusalCode,
} from '../src/index.js';
import { jsonSchemaErrors } from './helpers.js';

const WARPLINE = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/warpline-refusal.snapshot.json', import.meta.url)), 'utf8')) as {
  RefusalCode: string[];
  RefusalGate: string[];
  Retriability: string[];
  AdmitStatus: string[];
  KnotRule: string[];
  EXIT_FOR: Record<string, number>;
  RefusalKeys: string[];
  MAX_CONTESTED: number;
};
const W_CODES = WARPLINE.RefusalCode;
const W_GATES = WARPLINE.RefusalGate;
const W_RETRY = WARPLINE.Retriability;
const W_ADMIT = WARPLINE.AdmitStatus;
const W_RULES = WARPLINE.KnotRule;
const W_EXIT: Record<string, number> = WARPLINE.EXIT_FOR;
const refusalSchema = JSON.parse(readFileSync(fileURLToPath(new URL('../schemas/refusal.v1.schema.json', import.meta.url)), 'utf8'));

/** Build a refusal exactly as Warpline's shape would (no `data`, Warpline enums). */
function warplineRefusal(code: string, gate: string, retriable: string, verdict: string | null, rule: string | null, withOverride: boolean) {
  return {
    schemaVersion: 'refusal:v1',
    code,
    verdict,
    gate,
    retriable,
    contested: [{ stableKey: 'src/a.ts#f', symbol: 'f', rule, conflictingSlots: ['body'], rank: 'direct' }],
    contestedTotal: 40,
    pointers: { knotPayloadId: 'kp:abc', proposedStateId: 'st:1', rebasedOnto: 'sv:2', claimId: 'claim:v1:x', symbols: ['f'] },
    next: [{ verb: 'resolve', params: { knot: 'kp:abc' }, requires: ['resolution'], principal: 'human' }],
    ...(withOverride ? { override: { flag: 'acceptBreach', principal: 'human' } } : {}),
  };
}

describe('G-CON-02 (partial): Warpline refusal:v1 is a strict subset of Gnomon refusal:v1', () => {
  it('extracted Warpline enums are non-empty (the parse worked)', () => {
    expect(W_CODES).toHaveLength(12);
    expect(W_GATES.length).toBeGreaterThan(0);
    expect(W_ADMIT.length).toBeGreaterThan(0);
    expect(W_RULES.length).toBeGreaterThan(0);
  });
  it('codes, gates and retriability are subsets; the twelve codes are listed in order', () => {
    expect([...WARPLINE_REFUSAL_CODES]).toEqual(W_CODES);
    for (const c of W_CODES) expect(REFUSAL_CODES).toContain(c);
    for (const g of W_GATES) expect(REFUSAL_GATES).toContain(g);
    expect([...RETRIABILITIES]).toEqual(W_RETRY);
  });
  it('exit codes for Warpline codes equal Warpline’s table', () => {
    for (const c of W_CODES) expect(exitCodeFor(c as RefusalCode)).toBe(W_EXIT[c]);
  });
  it('the Refusal interface keys are a subset of Gnomon’s', () => {
    const keys = WARPLINE.RefusalKeys;
    expect(keys.length).toBeGreaterThanOrEqual(9);
    for (const k of keys) expect(Object.keys(refusalSchema.properties)).toContain(k);
    expect(refusalOf({ refusal: refuse({ code: 'AUTH' }) })).toBeDefined();
    expect(MAX_CONTESTED).toBe(WARPLINE.MAX_CONTESTED);
  });
  it('every Warpline-shaped refusal validates (TS strict + JSON Schema), over the full enum product', () => {
    let n = 0;
    for (const code of W_CODES)
      for (const gate of W_GATES)
        for (const retriable of W_RETRY)
          for (const verdict of [...W_ADMIT, null])
            for (const rule of [W_RULES[n % W_RULES.length]!, null]) {
              const r = warplineRefusal(code, gate, retriable, verdict, rule, n % 2 === 0);
              const errs = validateRefusalV1(r);
              if (errs.length) throw new Error(`${JSON.stringify(r)}: ${errs.join('; ')}`);
              expect(jsonSchemaErrors(refusalSchema, r)).toEqual([]);
              n++;
            }
    expect(n).toBeGreaterThan(1000);
  });
});

describe('refuse() / refusalOf() (Warpline semantics + Gnomon codes)', () => {
  it('ranks direct before ripple, caps at 32, keeps the full total, prunes pointers', () => {
    const contested = Array.from({ length: 40 }, (_, i) => ({
      stableKey: `k${String(i).padStart(2, '0')}`,
      symbol: 's',
      rule: null,
      conflictingSlots: [],
      rank: (i % 2 ? 'direct' : 'ripple') as 'direct' | 'ripple',
    }));
    const r = refuse({ code: 'GATE_REFUSED', verdict: 'KNOT', contested, pointers: { knotPayloadId: '', symbols: [] } });
    expect(r.contested).toHaveLength(32);
    expect(r.contestedTotal).toBe(40);
    expect(r.contested.slice(0, 20).every((c) => c.rank === 'direct')).toBe(true);
    expect(r.pointers).toEqual({});
    expect(JSON.stringify(refuse({ code: 'GATE_REFUSED', verdict: 'KNOT', contested }))).toBe(
      JSON.stringify(refuse({ code: 'GATE_REFUSED', verdict: 'KNOT', contested: [...contested].reverse() })),
    );
  });
  it('Gnomon code defaults per §4.6', () => {
    const b = refuse({ code: 'BUDGET_DENIED' });
    expect([b.gate, b.retriable, b.next[0]!.verb, b.next[0]!.principal, exitCodeFor('BUDGET_DENIED')]).toEqual(['budget', 'retry-with-override', 'approve', 'human', 6]);
    const p = refuse({ code: 'PERMIT_REQUIRED' });
    expect([p.gate, p.retriable, p.next[0]!.verb, p.next[0]!.principal, exitCodeFor('PERMIT_REQUIRED')]).toEqual(['budget', 'retry-corrected', 'permit.reserve', 'agent', 2]);
    const c = refuse({ code: 'CAS_LOST' });
    expect([c.gate, c.retriable, c.next[0]!.verb, exitCodeFor('CAS_LOST')]).toEqual(['claim', 'retry-corrected', 'status', 7]);
    const bi = refuse({ code: 'BILLING_REFUSED' });
    expect([bi.gate, bi.retriable, bi.next[0]!.verb, exitCodeFor('BILLING_REFUSED')]).toEqual(['billing', 'never', 'approve', 8]);
    const m = refuse({ code: 'MODEL_UNAVAILABLE' });
    expect([m.gate, m.retriable, m.next[0]!.verb, exitCodeFor('MODEL_UNAVAILABLE')]).toEqual(['model', 'retry-with-override', 'approve', 9]);
    expect(refuse({ code: 'AUTH' }).next).toEqual([]);
  });
  it('exit and JSON-RPC code maps are total and the RPC codes distinct', () => {
    const rpc = REFUSAL_CODES.map((c) => jsonRpcCodeFor(c));
    expect(new Set(rpc).size).toBe(REFUSAL_CODES.length);
    expect(jsonRpcCodeFor('MODEL_UNAVAILABLE')).toBe(-32031);
    for (const c of REFUSAL_CODES) expect(Number.isInteger(exitCodeFor(c))).toBe(true);
    expect(exitCodeForResult({})).toBe(0);
    expect(exitCodeForResult({ refusal: refuse({ code: 'STALE_BASE' }) })).toBe(5);
  });
  it('refusalOf finds direct, one-envelope, and JSON-RPC error refusals only', () => {
    const r = refuse({ code: 'FORBIDDEN', gate: 'voice', data: { reason: 'voice-off' } });
    expect(refusalOf({ refusal: r })).toBe(r);
    expect(refusalOf({ shadow: true, result: { refusal: r } })).toBe(r);
    expect(refusalOf({ error: { code: -32002, message: 'x', data: r } })).toBe(r);
    expect(refusalOf({ a: { b: { refusal: r } } })).toBeUndefined();
    expect(refusalOf({ refusal: { code: 'AUTH' } })).toBeUndefined();
    expect(new RefusedError(r, 'no').refusal).toBe(r);
  });
  it('voice and link reasons are reserved (M1.1) and validate', () => {
    expect(VOICE_REFUSAL_REASONS).toContain('voice-off');
    // 25 from §14.7 (P8-D58) + voice-strictness (§4.11, P8-D86–D88).
    expect(VOICE_REFUSAL_REASONS).toHaveLength(26);
    expect(VOICE_REFUSAL_REASONS).toContain('voice-strictness');
    expect(LINK_REFUSAL_REASONS).toContain('warpline-sync-absent');
    for (const reason of [...VOICE_REFUSAL_REASONS, ...LINK_REFUSAL_REASONS]) {
      expect(validateRefusalV1(refuse({ code: 'FORBIDDEN', gate: reason.startsWith('voice') ? 'voice' : 'link', data: { reason } }))).toEqual([]);
    }
  });
});

describe('gnomon-rpc:v1 hello negotiation (§4.9)', () => {
  it('chooses the highest shared version and intersects features', () => {
    const r = negotiateHello({ clientApis: ['gnomon-rpc:v1', 'gnomon-rpc:v2'], features: ['a', 'b'] }, ['gnomon-rpc:v1', 'gnomon-rpc:v2'], ['b', 'c']);
    expect(r).toEqual({ ok: true, clientApi: 'gnomon-rpc:v2', features: ['b'] });
    expect(negotiateHello({ clientApis: ['gnomon-rpc:v2', 'gnomon-rpc:v1'], features: [] })).toMatchObject({ ok: true, clientApi: GNOMON_RPC_V1 });
  });
  it('a client naming none the kernel speaks ⇒ UNSUPPORTED{data:{offered[]}}', () => {
    const r = negotiateHello({ clientApis: ['gnomon-rpc:v7'], features: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusal.code).toBe('UNSUPPORTED');
      expect(r.refusal.data).toEqual({ offered: ['gnomon-rpc:v7'] });
      expect(validateRefusalV1(r.refusal)).toEqual([]);
    }
  });
});

describe('frozen client surface (§5): 12 verbs + 2 relays', () => {
  it('names, order and freezing', () => {
    expect(VERB_NAMES).toEqual([
      'status', 'session.open', 'session.send', 'session.stop', 'log.append', 'log.read',
      'permit.reserve', 'approve', 'contract.register', 'contract.claim', 'oracle.run', 'ref.resolve',
    ]);
    expect(RELAY_NAMES).toEqual(['mod.view', 'mod.command']);
    expect(CLIENT_METHODS).toHaveLength(17); // + gui.open, rules.revoke, daemon.stop (human-device verbs, P8-D98)
    expect(Object.isFrozen(VERBS)).toBe(true);
    expect(Object.isFrozen(VERBS[0]!.access)).toBe(true);
    expect(() => (VERBS as unknown as unknown[]).push({})).toThrow();
  });
  it('approve is the only human-only verb; the peer column is refused everywhere', () => {
    expect(VERBS.filter((v) => v.humanOnly).map((v) => v.verb)).toEqual(['approve']);
    expect(VERBS.every((v) => v.access.peer === false)).toBe(true);
  });
  it('unknown additive enum values render opaquely', () => {
    expect(renderEnumValue('card.kind', 'permission')).toEqual({ known: true, value: 'permission' });
    expect(renderEnumValue('card.kind', 'quorum')).toEqual({ known: false, opaque: 'quorum' });
    expect(renderEnumValue('principal.kind', 'peer').known).toBe(true);
  });
  it('M1.1 reservations (P8-D58, P8-R9) are in the card enums', () => {
    for (const set of Object.values(CARD_RESERVED_VALUES)) for (const k of set.kind) expect(CARD_KINDS).toContain(k);
  });
});

describe('clientApiId / kitId (§12.3, §12.8)', () => {
  it('stable: recomputation is identical and well-formed', () => {
    expect(computeClientApiId()).toBe(CLIENT_API_ID);
    expect(computeKitId()).toBe(KIT_ID);
    expect(CLIENT_API_ID).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
  it('moves with a verb change and with a kit change; key order does not matter', () => {
    const d = JSON.parse(JSON.stringify(CLIENT_API_DESCRIPTOR));
    expect(computeClientApiId(d)).toBe(CLIENT_API_ID);
    d.verbs[0].params = ['x?'];
    expect(computeClientApiId(d)).not.toBe(CLIENT_API_ID);
    const kit2 = computeKitId({ ...KIT_V1_DESCRIPTOR, blocks: [...KIT_V1_DESCRIPTOR.blocks, 'Chart'] });
    expect(computeClientApiId(CLIENT_API_DESCRIPTOR, kit2)).not.toBe(CLIENT_API_ID);
    const reordered = Object.fromEntries(Object.entries(CLIENT_API_DESCRIPTOR).reverse());
    expect(computeClientApiId(reordered)).toBe(CLIENT_API_ID);
  });
});

describe('auth preimages bind the negotiated hello (M1.4 slice 3, T-2026-10-17-017, P8-D89a)', () => {
  it('server, device and read-token messages append clientApi + canonical features; there is no unbound form; the three domains differ', async () => {
    const c = await import('../src/index.js');
    const n = { clientApi: 'gnomon-rpc:v1', features: ['b', 'a'] };
    expect(c.authServerMessage('N', 'CN', '/s', n)).toBe('N\nCN\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(c.authServerPreimage('N', 'CN', '/s', n)).toBe('gnomon:auth-server:v2\nN\nCN\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(c.authClientMessage('N', 'k', 'p', 'd', '/s', n)).toBe('N\nk\np\nd\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(c.authClientPreimage('N', 'k', 'p', 'd', '/s', n)).toBe(`gnomon:auth:v1\n${c.authClientMessage('N', 'k', 'p', 'd', '/s', n)}`);
    expect(c.authTokenMessage('N', 'k', 'rtk:X', '/s', n)).toBe('N\nk\nrtk:X\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(c.authTokenPreimage('N', 'k', 'rtk:X', '/s', n)).toBe(`gnomon:auth-token:v1\n${c.authTokenMessage('N', 'k', 'rtk:X', '/s', n)}`);
    expect(new Set([c.AUTH_SERVER_DOMAIN, c.AUTH_CLIENT_DOMAIN, c.AUTH_TOKEN_DOMAIN]).size).toBe(3);
    expect(c.authServerPreimage.length).toBe(4); // clientNonce (T-2026-10-18-016) and negotiated are required
    // T-2026-10-18-016: the client nonce is bound — a different clientNonce is a different preimage
    expect(c.authServerPreimage('N', 'CN2', '/s', n)).not.toBe(c.authServerPreimage('N', 'CN', '/s', n));
    expect(c.CLIENT_LOCAL_REFUSAL_REASONS).toContain('client-nonce-mismatch');
  });

  it('P8-D89: the slice-3 socket reasons and the client-local hello-not-offered are registered; log.append lists ENGINE', async () => {
    const c = await import('../src/index.js');
    for (const r of ['kernel-owned', 'ungranted', 'modns-not-own', 'bad-kind', 'unknown-token', 'token-expired', 'token-revoked', 'token-in-use', 'token-not-yet-valid', 'token-store-untrusted', 'gone', 'hello-not-offered']) expect(c.REFUSAL_REASONS, r).toContain(r);
    expect(c.VERBS.find((v) => v.verb === 'log.append')!.refusals).toEqual(['FORBIDDEN', 'BAD_REQUEST', 'ENGINE']);
    expect(c.EVENT_KINDS['daemon.log.quarantined']).toMatchObject({ owner: 'kernel', sensitivity: 'normal', reserved: 'M1.4:P8-D89', fieldLabels: { evidencePath: 'sensitive' } });
    expect(c.RESERVED_KIND_PAYLOADS['daemon.log.quarantined']).toEqual(['quarantinedLog', 'quarantinedHead', 'evidencePath', 'authorizedBy']);
  });
});

describe('session.compacted (T-2026-10-18-016, P8-D93)', () => {
  it('is a kernel-owned normal kind with summaryHash a sensitive field; its payload is closed and typed; the schema publishes the field list', async () => {
    const c = await import('../src/index.js');
    expect(c.EVENT_KINDS['session.compacted']).toEqual({ kind: 'session.compacted', owner: 'kernel', sensitivity: 'normal', fieldLabels: { summaryHash: 'sensitive' } });
    expect(c.KIND_PAYLOADS['session.compacted']).toEqual(['hsid', 'turn', 'reason', 'summaryHash', 'tokensBefore', 'tokensAfter']);
    const hsid = c.mintHsid();
    const good = { hsid, turn: c.turnId(hsid, 3), reason: 'threshold', summaryHash: `sha256:${'a'.repeat(64)}`, tokensBefore: 9000, tokensAfter: 700 };
    expect(c.validateSessionCompactedPayload(good)).toEqual([]);
    expect(c.validateSessionCompactedPayload({ ...good, turn: null })).toEqual([]);
    const { reason: _r, ...noReason } = good;
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, summaryHash: 'nope' },
      { ...good, tokensAfter: -1 },
      { ...good, tokensBefore: 1.5 },
      { ...good, reason: '' },
      { ...good, reason: 'because' },
      { ...good, hsid: 'x' },
      { ...good, turn: 'turn:x/1' },
      noReason,
    ]) expect(c.validateSessionCompactedPayload(bad).length, JSON.stringify(bad)).toBeGreaterThan(0);
    expect((c.EVENT_V1_SCHEMA as Record<string, unknown>)['x-gnomon-kind-payloads']).toEqual(c.KIND_PAYLOADS);
    // Aegis r2: reason is a closed enum
    expect(c.COMPACTION_REASONS).toEqual(['threshold', 'overflow', 'manual', 'unspecified']);
    for (const reason of c.COMPACTION_REASONS) expect(c.validateSessionCompactedPayload({ ...good, reason })).toEqual([]);
    expect((c.EVENT_V1_SCHEMA as Record<string, unknown>)['x-gnomon-compaction-reasons']).toEqual([...c.COMPACTION_REASONS]);
  });
});

describe('the auth wire format is a clientApiId input (P8-D93 round 3, Aegis)', () => {
  it('domains and the exact preimage vectors are in the descriptor; changing a domain or a layout moves the id', async () => {
    const c = await import('../src/index.js');
    const a = c.CLIENT_API_DESCRIPTOR.auth;
    expect(a.domains).toEqual({ server: 'gnomon:auth-server:v2', client: 'gnomon:auth:v1', token: 'gnomon:auth-token:v1' });
    expect(a.vectors.server.preimage).toBe('gnomon:auth-server:v2\nN\nCN\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(a.vectors.client.preimage).toBe('gnomon:auth:v1\nN\nk\np\nd\n/s\ngnomon-rpc:v1\n["b","a"]');
    expect(a.vectors.token.preimage).toBe('gnomon:auth-token:v1\nN\nk\nrtk:X\n/s\ngnomon-rpc:v1\n["b","a"]');
    const d = JSON.parse(JSON.stringify(c.CLIENT_API_DESCRIPTOR));
    expect(c.computeClientApiId(d)).toBe(c.CLIENT_API_ID);
    const domain = JSON.parse(JSON.stringify(d));
    domain.auth.domains.server = 'gnomon:auth-server:v1';
    expect(c.computeClientApiId(domain)).not.toBe(c.CLIENT_API_ID);
    const layout = JSON.parse(JSON.stringify(d));
    layout.auth.vectors.client.preimage = 'gnomon:auth:v1\nN\nk\np\nd\n/s';
    expect(c.computeClientApiId(layout)).not.toBe(c.CLIENT_API_ID);
  });
});
