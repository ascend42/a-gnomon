/**
 * #intake (8.2.4 taint arc, arky-plan §1, §3b, §5; spec §3.4.5, G-TNT-14): the pure half. Source extraction (never a
 * full URL, never page text), the anchor chain, the ledger fold and request.session.outside's class gate.
 */
import { describe, expect, it } from 'vitest';
import { mintHsid, validateKindPayload, validateSessionOutside } from '@a-company/gnomon-contracts';
import { CHAIN_GENESIS, ChainTracker, chainStep, foldOutside, fullOutside, ledgerAdd, newLedger, searchSrcOf, smallOutside, UNKNOWN_HOST, webSrcOf, type IntakeRow } from '../src/kernel/supervisor/intake.js';
import { sessionOutsideRequest, type OutsideRequestDeps } from '../src/kernel/supervisor/outside-request.js';

const HSID = mintHsid();
const UUID = '00000000-0000-4000-8000-000000000001';
const HUMAN = 'p:abcdefgh/founder';
const row = (n: number, over: Partial<IntakeRow> = {}): IntakeRow => ({
  hsid: HSID, uuid: UUID, intakeId: `intake:01HZZZZZZZZZZZZZZZZZZZZZ${String(n).padStart(2, '0')}`.replace(/[^0-9A-Z:a-z]/g, '0'), cause: 'web-fetch', tool: 'WebFetch', toolUseId: `toolu_${n}`, at: new Date(Date.UTC(2026, 11, 1, 14, n)).toISOString(), via: 'main', src: { kind: 'web', host: 'docs.example.com', urlHash: `sha256:${'a'.repeat(64)}` }, ...over,
});

describe('#intake sources', () => {
  it('a page is its host and a url hash; an unreadable URL names the reserved unknown host', () => {
    const s = webSrcOf({ url: 'https://User:Pw@Docs.Example.com:8443/a/b?k=SECRET' });
    expect(s).toMatchObject({ kind: 'web', host: 'docs.example.com' });
    expect(JSON.stringify(s)).not.toMatch(/SECRET|\/a\/b|Pw|https:/);
    expect(webSrcOf({ url: 'not a url' })).toMatchObject({ host: UNKNOWN_HOST });
    expect(webSrcOf({ url: 'http://[::1]/x' })).toMatchObject({ host: UNKNOWN_HOST });
    expect(webSrcOf(null)).toMatchObject({ host: UNKNOWN_HOST });
  });

  it('a search is its query without control characters or URLs, capped, with the raw query\'s hash', () => {
    const s = searchSrcOf({ query: 'a\u0007b see https://x.example/p and ftp://y' });
    expect(s).toMatchObject({ kind: 'search', query: 'a b see <url> and <url>' });
    const long = searchSrcOf({ query: 'q'.repeat(2000) });
    expect([...(long as { query: string }).query].length).toBe(512);
    expect(searchSrcOf({})).toMatchObject({ query: '(empty)' });
    for (const src of [s, long, webSrcOf({ url: 'https://h.example/' })]) {
      expect(validateKindPayload('session.intake', { ...row(1), src, ...(src.kind === 'search' ? { cause: 'web-search', tool: 'WebSearch' } : {}) })).toEqual([]);
    }
  });
});

describe('#intake anchor chain (§3b)', () => {
  it('a tool_use maps to the main-chain message before the first line of its assistant message; the digest is the rolling chain', () => {
    const c = new ChainTracker();
    c.onLine({ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', parentToolUseId: null, content: 'hi' }, 1);
    c.onLine({ uuid: 'aaaaaaaa-0000-4000-8000-000000000002', parentToolUseId: null, messageId: 'm2', content: [{ type: 'text', text: 'x' }], toolUses: [] }, 1);
    c.onLine({ uuid: 'aaaaaaaa-0000-4000-8000-000000000003', parentToolUseId: null, messageId: 'm2', content: [{ type: 'tool_use' }], toolUses: [{ id: 't1', name: 'WebFetch', input: {} }] }, 1);
    const p = c.placeOf('t1');
    expect(p).toEqual({ point: { messageUuid: 'aaaaaaaa-0000-4000-8000-000000000001', chainDigest: chainStep(CHAIN_GENESIS, 'hi'), turn: 1 }, via: 'main' });
    expect(c.placeOf('unknown').point.messageUuid).toBe('aaaaaaaa-0000-4000-8000-000000000003'); // the tip
  });

  it('a subagent\'s tool_use resolves through parent_tool_use_id to the Agent call (its point, its subagent_type); nested agents name the nearest', () => {
    const c = new ChainTracker();
    c.onLine({ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', parentToolUseId: null, messageId: 'm1', content: [], toolUses: [{ id: 'ag', name: 'Agent', input: { subagent_type: 'Explore' } }] }, 1);
    c.onLine({ parentToolUseId: 'ag', messageId: 's1', content: [], toolUses: [{ id: 'ag2', name: 'Task', input: { subagent_type: 'deep-dive' } }, { id: 'w1', name: 'WebFetch', input: {} }] }, 1);
    c.onLine({ parentToolUseId: 'ag2', messageId: 's2', content: [], toolUses: [{ id: 'w2', name: 'WebSearch', input: {} }] }, 1);
    expect(c.placeOf('w1')).toEqual({ point: { chainDigest: CHAIN_GENESIS, turn: 0 }, via: 'subagent', subagentType: 'Explore' });
    expect(c.placeOf('w2')).toMatchObject({ via: 'subagent', subagentType: 'deep-dive' });
    // a subagent line never moves the main chain
    expect(c.tip().messageUuid).toBe('aaaaaaaa-0000-4000-8000-000000000001');
  });
});

describe('#intake ledger (§5)', () => {
  it('the small shape is the contract\'s; first holds at most three; a clean session has none', () => {
    const l = newLedger();
    for (let i = 1; i <= 5; i++) ledgerAdd(l, row(i, i === 2 ? { cause: 'web-search', tool: 'WebSearch', src: { kind: 'search', query: 'q', queryHash: `sha256:${'b'.repeat(64)}` } } : {}));
    l.cardsChanged = { permission: 2, plan: 1 };
    const small = smallOutside(l, { at: row(1).at })!;
    expect(validateSessionOutside(small)).toEqual([]);
    expect(small).toMatchObject({ intakes: 5, cards: 3, since: row(1).at, rewind: 'unavailable', choice: null });
    expect((small.first as unknown[]).length).toBe(3);
    expect(JSON.stringify(small)).not.toContain('"q"'); // the query never rides in status
    expect(smallOutside(newLedger(), null)).toBeNull();
  });

  it('the fold reads a key\'s intake rows, its first anchor and its taint (a kernel restart keeps the ledger)', () => {
    const rows = [
      { kind: 'session.tainted', at: row(1).at, payload: { hsid: HSID, uuid: UUID, cause: 'web-fetch' } },
      { kind: 'session.intake', at: row(1).at, payload: row(1) },
      { kind: 'rewind.anchor', at: row(1).at, payload: { hsid: HSID, uuid: UUID, chainDigest: CHAIN_GENESIS } },
      { kind: 'session.intake', at: row(2).at, payload: row(2) },
      { kind: 'session.intake', at: row(3).at, payload: { ...row(3), hsid: mintHsid(), uuid: '00000000-0000-4000-8000-000000000009' } },
    ];
    const byUuid = foldOutside(rows, { uuid: UUID });
    expect(byUuid.ledger.count).toBe(2);
    expect(byUuid.anchor).toMatchObject({ chainDigest: CHAIN_GENESIS });
    expect(byUuid.taint).toMatchObject({ cause: 'web-fetch' });
    const full = fullOutside(HSID, byUuid.ledger, byUuid.taint, byUuid.anchor);
    expect(full).toMatchObject({ hsid: HSID, count: 2, anchor: { at: row(1).at }, cards: { total: 0, byKind: {} } });
  });
});

describe('request.session.outside (human, gui or device; owner only)', () => {
  const deps = (appended: unknown[]): OutsideRequestDeps => ({
    ownerOf: (h) => (h === HSID ? HUMAN : undefined),
    live: () => undefined,
    fold: () => foldOutside([{ kind: 'session.intake', at: row(1).at, payload: row(1) }], { hsid: HSID }),
    append: async (kind, payload) => void appended.push({ kind, payload }),
  });
  const asker = (over: Record<string, unknown> = {}) => ({ connId: 'conn:gui', principal: HUMAN, principalClass: 'human', credential: 'gui', ...over }) as never;

  it('returns the full ledger to the human owner and writes its request row', async () => {
    const appended: unknown[] = [];
    const out = await sessionOutsideRequest(deps(appended), asker(), { hsid: HSID });
    expect(out).toMatchObject({ hsid: HSID, count: 1, intakes: [{ toolUseId: 'toolu_1' }] });
    expect(appended).toEqual([{ kind: 'request.session.outside', payload: { hsid: HSID } }]);
  });

  it('refuses a non-human principal or credential FORBIDDEN, another human\'s session NOT_FOUND, a bad payload BAD_REQUEST', async () => {
    const appended: unknown[] = [];
    for (const a of [{ principalClass: 'agent' }, { principalClass: 'voice' }, { principalClass: 'session' }, { credential: 'read-token' }, { principal: undefined }]) {
      await expect(sessionOutsideRequest(deps(appended), asker(a), { hsid: HSID })).rejects.toMatchObject({ refusal: { code: 'FORBIDDEN' } });
    }
    await expect(sessionOutsideRequest(deps(appended), asker({ principal: 'p:abcdefgh/other' }), { hsid: HSID })).rejects.toMatchObject({ refusal: { code: 'NOT_FOUND' } });
    await expect(sessionOutsideRequest(deps(appended), asker(), { hsid: HSID, extra: 1 })).rejects.toMatchObject({ refusal: { code: 'BAD_REQUEST' } });
    await expect(sessionOutsideRequest(deps(appended), asker(), { hsid: 'nope' })).rejects.toMatchObject({ refusal: { code: 'BAD_REQUEST' } });
    expect(appended).toEqual([]);
  });
});
