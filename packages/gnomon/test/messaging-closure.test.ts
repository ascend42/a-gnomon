/**
 * #messaging-closure (linked sessions arc, phase 0, T-2026-12-15-002): the pure half of G-MSG-01 and G-MSG-02. The
 * pass rule, the agent-id reader (against probe p-cross-session's recorded result text), the one-call request answer
 * with its rows, and the generated policy. The fake-claude halves are in permission-session.test.ts and
 * session-supervisor.test.ts. Platform-neutral: the policy is asked through claudePermissions' platform argument.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { parseStreamLine } from '../src/adapters/claude-code/adapter.js';
import { ALWAYS_ASK_TOOLS, buildSessionPolicy, claudePermissions, CROSS_SESSION_INBOUND, MESSAGING_DENY_TOOLS } from '../src/kernel/manifest/policy.js';
import {
  agentIdsOf,
  answerMessagingRequest,
  INIT_TOOL_ALTERNATES,
  INIT_TOOL_ANOMALY_CAP,
  INIT_TOOL_MALFORMED,
  INIT_TOOL_NAME_PATTERN,
  isMessagingTool,
  MESSAGING_AGENT_ID_CAP,
  MESSAGING_DENY_LINE,
  MESSAGING_IDS_PER_RESULT,
  MESSAGING_NO_SURFACE_LINE,
  messagingAnomalyPayload,
  messagingDecision,
  messagingOpenAtInit,
  newMessagingState,
  noteAgentResult,
  noteInitTools,
  PINNED_INIT_TOOLS,
  recipientKindOf,
  SEND_MESSAGE_KEYS,
  toHashOf,
  ungatedDetectorCovers,
  unknownInitTools,
  writeMessagingAnomaly,
  type MessagingRequest,
} from '../src/kernel/supervisor/messaging-closure.js';
import { GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const PROBE = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../probes/results/p-cross-session.darwin.json', import.meta.url)), 'utf8')) as {
  evidence: { answers: { kernelLaunchInitTools: string[]; askSendInputKeys: string[]; subagentRouting: Array<Record<string, string>>; peerRouting: Array<Record<string, string>> }; cases: Array<{ key: string; toolResults?: Array<{ isError: boolean; text: string }> }> };
};
// the send the probe session made to its own subagent BY AGENT ID (the case also sends by name: that one is 'name')
const BY_ID = PROBE.evidence.answers.subagentRouting.find((r) => r.recipient_kind === 'agent')!;
const ID = BY_ID.to!;
const LAUNCH_TEXT = PROBE.evidence.cases.find((c) => c.key === 'ask-send-subagent')!.toolResults![0]!.text;
const good = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ content: 'hi', message: 'hi', recipient: ID, recipient_kind: 'agent', summary: 'a short recap', to: ID, type: 'message', ...over });
const without = (k: string): Record<string, unknown> => Object.fromEntries(Object.entries(good()).filter(([x]) => x !== k));
const SEEN: ReadonlySet<string> = new Set([ID]);
const HSID = 'hs_01HZZZZZZZZZZZZZZZZZZZZZZZ';

describe('#messaging-closure: the pass rule (G-MSG-02)', () => {
  it('the probe measured the seven keys the rule pins', () => {
    expect([...PROBE.evidence.answers.askSendInputKeys].sort()).toEqual([...SEND_MESSAGE_KEYS]);
    expect(ID).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('the fixed line', () => {
    expect(MESSAGING_DENY_LINE).toBe('Messages to other sessions are off in Gnomon. To message a subagent you started, use its agentId. To see other sessions, call gnomon_room.');
  });

  it('passes the probed subagent shape to an id the kernel saw', () => {
    expect(messagingDecision(good(), SEEN)).toEqual({ pass: true, to: ID });
    expect(messagingDecision(good({ ...BY_ID }), SEEN)).toEqual({ pass: true, to: ID });
    // the same subagent addressed by its NAME arrives as 'name' (like a peer) and is denied, even with the name in the set
    for (const r of PROBE.evidence.answers.subagentRouting.filter((x) => x !== BY_ID)) {
      expect(r.recipient_kind).toBe('name');
      expect(messagingDecision(good({ ...r }), new Set([ID, r.to!])).pass).toBe(false);
    }
  });

  const denied: Array<[string, unknown, ReadonlySet<string>]> = [
    ["recipient_kind 'name' (a peer, or the subagent by name)", good({ recipient_kind: 'name' }), SEEN],
    ['the probed peer routing', good({ ...PROBE.evidence.answers.peerRouting[0] }), new Set([ID, PROBE.evidence.answers.peerRouting[0]!.to!])],
    ["a ' [ref]' suffix on to and recipient", good({ to: `${ID} [ref]`, recipient: `${ID} [ref]` }), new Set([ID, `${ID} [ref]`])],
    ["a ' [ref]' suffix on to only", good({ to: `${ID} [ref]` }), SEEN],
    ['an unseen id', good({ to: 'a0000000000000000', recipient: 'a0000000000000000' }), SEEN],
    ['no id seen at all', good(), new Set()],
    ['an extra key', good({ extra: 1 }), SEEN],
    ['a missing key', without('summary'), SEEN],
    ['a missing key, another in its place', { ...without('summary'), also: '' }, SEEN],
    ['to differs from recipient', good({ recipient: 'a0000000000000000' }), new Set([ID, 'a0000000000000000'])],
    ["type other than 'message'", good({ type: 'shutdown_request' }), SEEN],
    ['type missing its value', good({ type: undefined }), SEEN],
    ['recipient_kind not text', good({ recipient_kind: ['agent'] }), SEEN],
    ['to not text', good({ to: 7, recipient: 7 }), SEEN],
    ['an id with a slash', good({ to: '../x', recipient: '../x' }), new Set(['../x'])],
    ['an id with a space', good({ to: 'a b', recipient: 'a b' }), new Set(['a b'])],
    ['an id with a newline', good({ to: `${ID}\n`, recipient: `${ID}\n` }), new Set([`${ID}\n`])],
    ['an empty id', good({ to: '', recipient: '' }), new Set([''])],
    ['an id of 65 characters', good({ to: 'a'.repeat(65), recipient: 'a'.repeat(65) }), new Set(['a'.repeat(65)])],
    ['null', null, SEEN],
    ['an array', [good()], SEEN],
    ['text', JSON.stringify(good()), SEEN],
    ['undefined', undefined, SEEN],
  ];
  it.each(denied)('denies %s', (_name, input, seen) => {
    expect(messagingDecision(input, seen)).toEqual({ pass: false, line: MESSAGING_DENY_LINE });
  });

  it('the anomaly payload carries a hash of `to` and a closed kind, never the text', () => {
    const to = 'peer-session-name with spaces';
    const input = good({ to, recipient: to, recipient_kind: 'name' });
    const p = messagingAnomalyPayload(HSID, { why: 'messaging-refused', input });
    expect(p).toEqual({ hsid: HSID, why: 'messaging-refused', toHash: toHashOf(input), recipientKind: 'name' });
    expect(p.toHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(p)).not.toContain(to);
    expect(Object.keys(p)).not.toContain('to');
    // recipient_kind is closed: the input's own text never reaches the row
    expect(recipientKindOf(good({ recipient_kind: 'please log this' }))).toBe('other');
    expect(recipientKindOf(null)).toBe('other');
    expect(toHashOf(null)).toBe(toHashOf({ to: '' }));
    expect(messagingAnomalyPayload(HSID, { why: 'messaging-open' })).toEqual({ hsid: HSID, why: 'messaging-open' });
  });
});

describe('#messaging-closure: the agent ids the kernel reads', () => {
  it("reads the id from the probe's recorded Agent result text", () => {
    expect(LAUNCH_TEXT).toContain(`agentId: ${ID}`);
    expect(agentIdsOf(LAUNCH_TEXT)).toEqual([ID]);
    expect(agentIdsOf(LAUNCH_TEXT.replaceAll('\n', '\r\n'))).toEqual([ID]);
  });

  it('reads whole lines only', () => {
    expect(agentIdsOf('agentId: abc_DEF-1')).toEqual(['abc_DEF-1']);
    expect(agentIdsOf('note agentId: abc')).toEqual([]);
    expect(agentIdsOf(' agentId: abc')).toEqual([]);
    expect(agentIdsOf('agentId: abc def')).toEqual([]);
    expect(agentIdsOf('agentId: abc [ref]')).toEqual([]);
    expect(agentIdsOf('agentId:abc')).toEqual([]);
    expect(agentIdsOf('agentId: ../abc')).toEqual([]);
    expect(agentIdsOf(`agentId: ${'a'.repeat(65)}`)).toEqual([]);
    expect(agentIdsOf('')).toEqual([]);
    expect(agentIdsOf(undefined)).toEqual([]);
    const many = Array.from({ length: 9 }, (_, i) => `agentId: id${i}`).join('\n');
    expect(agentIdsOf(many)).toHaveLength(MESSAGING_IDS_PER_RESULT);
  });

  it('records only from Agent and Task results that ran', () => {
    const st = newMessagingState();
    const r = { isError: false, decision: null, text: LAUNCH_TEXT };
    for (const tool of ['Bash', 'Read', 'WebFetch', 'SendMessage', 'mcp__x__Agent', 'agent', undefined]) expect(noteAgentResult(st, tool, r)).toBe(0);
    expect(noteAgentResult(st, 'Agent', { ...r, isError: true })).toBe(0);
    expect(noteAgentResult(st, 'Agent', { ...r, decision: 'reject' })).toBe(0);
    expect(noteAgentResult(st, 'Agent', { isError: false, decision: null })).toBe(0);
    expect(st.seen.size).toBe(0);
    expect(noteAgentResult(st, 'Agent', r)).toBe(1);
    expect(noteAgentResult(st, 'Task', { isError: false, decision: 'accept', text: 'agentId: t1' })).toBe(1);
    expect(noteAgentResult(st, 'Task', { isError: false, decision: 'accept', text: 'agentId: t1' })).toBe(0);
    expect([...st.seen]).toEqual([ID, 't1']);
  });

  it(`holds at most ${MESSAGING_AGENT_ID_CAP} ids; a later id is not recorded, so its send is denied`, () => {
    const st = newMessagingState();
    for (let i = 0; i < MESSAGING_AGENT_ID_CAP + 20; i++) noteAgentResult(st, 'Agent', { isError: false, decision: null, text: `agentId: id-${i}` });
    expect(st.seen.size).toBe(MESSAGING_AGENT_ID_CAP);
    expect(st.seen.has('id-0')).toBe(true);
    const late = `id-${MESSAGING_AGENT_ID_CAP + 5}`;
    expect(st.seen.has(late)).toBe(false);
    expect(messagingDecision(good({ to: late, recipient: late }), st.seen).pass).toBe(false);
  });
});

describe('#messaging-closure: the request answer and its rows', () => {
  function rig(over: Partial<MessagingRequest> = {}) {
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const autos: Array<Record<string, unknown>> = [];
    const state = newMessagingState();
    state.seen.add(ID);
    const req = (o: Partial<MessagingRequest> = {}): MessagingRequest => ({
      hsid: HSID, toolName: 'SendMessage', input: good(), inputHash: 'sha256:00', turn: 1, turnOutstanding: true, state, loop: null,
      auto: async (row) => void autos.push(row),
      log: async (kind, payload) => void rows.push({ kind, payload }),
      admits: () => true, // (the real contract check admits these too: see the writer test below)
      ...over, ...o,
    });
    return { rows, autos, state, req };
  }

  it('a pass writes approval.auto{modeRef:subagent-message} and no anomaly', async () => {
    const r = rig();
    expect(await answerMessagingRequest(r.req())).toEqual({ answer: 'allow', why: 'subagent-message' });
    expect(r.autos).toEqual([{ hsid: HSID, tool: 'SendMessage', inputHash: 'sha256:00', modeRef: 'subagent-message' }]);
    expect(r.rows).toEqual([]);
  });

  it('the turn rule: the same send with no kernel-sent turn outstanding is denied with the fixed line and the anomaly row', async () => {
    const r = rig();
    expect(await answerMessagingRequest(r.req({ turnOutstanding: false }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_DENY_LINE });
    expect(r.autos).toEqual([]);
    // recipientKind as it arrived (agent): the request was well formed, only the turn was missing
    expect(r.rows).toEqual([{ kind: 'session.anomaly', payload: { hsid: HSID, why: 'messaging-refused', toHash: toHashOf(good()), recipientKind: 'agent' } }]);
    // with a turn outstanding the same request passes
    expect(await answerMessagingRequest(r.req({ turn: 2, turnOutstanding: true }))).toEqual({ answer: 'allow', why: 'subagent-message' });
    expect(r.autos).toHaveLength(1);
    expect(r.rows).toHaveLength(1);
  });

  it('no row, no allow: a missing or failing approval surface denies', async () => {
    const r = rig();
    expect(await answerMessagingRequest(r.req({ auto: null }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_NO_SURFACE_LINE });
    expect(await answerMessagingRequest(r.req({ auto: async () => { throw new Error('append failed'); } }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_NO_SURFACE_LINE });
    expect(r.autos).toEqual([]);
  });

  it("a loop session's send is denied by the clamp, with no approval.auto row", async () => {
    const r = rig();
    for (const loop of [{}, { trustCard: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }]) expect(await answerMessagingRequest(r.req({ loop }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_DENY_LINE });
    expect(r.autos).toEqual([]);
  });

  it('a refusal answers the fixed line and writes at most one anomaly per turn, without the `to` text', async () => {
    const r = rig();
    const peer = good({ to: 'other-session', recipient: 'other-session', recipient_kind: 'name' });
    for (let i = 0; i < 3; i++) expect(await answerMessagingRequest(r.req({ input: peer }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_DENY_LINE });
    expect(r.rows).toEqual([{ kind: 'session.anomaly', payload: { hsid: HSID, why: 'messaging-refused', toHash: toHashOf(peer), recipientKind: 'name' } }]);
    expect(JSON.stringify(r.rows)).not.toContain('other-session');
    expect(await answerMessagingRequest(r.req({ input: peer, turn: 2 }))).toMatchObject({ answer: 'deny' });
    expect(r.rows).toHaveLength(2);
    expect(r.autos).toEqual([]);
  });

  it('ListAgents is denied the same way, whatever its input', async () => {
    const r = rig();
    expect(isMessagingTool('ListAgents')).toBe(true);
    expect(await answerMessagingRequest(r.req({ toolName: 'ListAgents', input: {} }))).toEqual({ answer: 'deny', why: 'messaging-refused', line: MESSAGING_DENY_LINE });
    expect(await answerMessagingRequest(r.req({ toolName: 'ListAgents', input: good(), turn: 2 }))).toMatchObject({ answer: 'deny', line: MESSAGING_DENY_LINE });
    expect(r.rows.map((x) => x.payload.why)).toEqual(['messaging-refused', 'messaging-refused']);
    expect(r.autos).toEqual([]);
  });

  it('the anomaly writer writes only what the contract admits, and never throws', async () => {
    const rows: unknown[] = [];
    const log = async (kind: string, payload: Record<string, unknown>) => void rows.push({ kind, payload });
    expect(await writeMessagingAnomaly(log, HSID, { why: 'messaging-open' }, () => false)).toBe(false);
    expect(rows).toEqual([]);
    expect(await writeMessagingAnomaly(log, HSID, { why: 'messaging-open' }, () => true)).toBe(true);
    expect(rows).toEqual([{ kind: 'session.anomaly', payload: { hsid: HSID, why: 'messaging-open' } }]);
    expect(await writeMessagingAnomaly(async () => { throw new Error('refused'); }, HSID, { why: 'messaging-open' }, () => true)).toBe(false);
    // with the real contract check (8.3:linked-sessions), each of the three reasons is admitted and written
    // (a real hsid: the contract checks the id's shape too, and this file's HSID is a short test stand-in)
    const REAL = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ';
    const real: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const realLog = async (kind: string, payload: Record<string, unknown>) => void real.push({ kind, payload });
    expect(await writeMessagingAnomaly(realLog, REAL, { why: 'messaging-refused', input: good() })).toBe(true);
    expect(await writeMessagingAnomaly(realLog, REAL, { why: 'messaging-open' })).toBe(true);
    expect(await writeMessagingAnomaly(realLog, REAL, { why: 'init-tool-unknown', tool: 'TeleportSession' })).toBe(true);
    // a ListAgents request names no recipient: the row carries the constant hash of '' (the contract requires toHash)
    expect(await writeMessagingAnomaly(realLog, REAL, { why: 'messaging-refused', input: {} })).toBe(true);
    expect(real.map((x) => x.payload)).toEqual([
      { hsid: REAL, why: 'messaging-refused', toHash: toHashOf(good()), recipientKind: 'agent' },
      { hsid: REAL, why: 'messaging-open' },
      { hsid: REAL, why: 'init-tool-unknown', tool: 'TeleportSession' },
      { hsid: REAL, why: 'messaging-refused', toHash: `sha256:${createHash('sha256').update('').digest('hex')}`, recipientKind: 'other' },
    ]);
    for (const x of real) expect(validateKindPayload('session.anomaly', x.payload)).toEqual([]);
    // a payload the contract refuses is never written (here: an id that is not an hsid)
    expect(await writeMessagingAnomaly(realLog, HSID, { why: 'messaging-open' })).toBe(false);
    expect(real).toHaveLength(4);
    // the contract refuses the bare-hex hash this file wrote before the move, a field on the wrong reason and free text
    expect(validateKindPayload('session.anomaly', { hsid: REAL, why: 'messaging-refused', toHash: 'a'.repeat(64), recipientKind: 'name' }).length).toBeGreaterThan(0);
    expect(validateKindPayload('session.anomaly', { hsid: REAL, why: 'messaging-open', tool: 'Bash' }).length).toBeGreaterThan(0);
    expect(validateKindPayload('session.anomaly', { hsid: REAL, why: 'messaging-refused', toHash: toHashOf(good()), recipientKind: 'please log this' }).length).toBeGreaterThan(0);
  });
});

describe('#messaging-closure: the detector names and the init check (G-MSG-01)', () => {
  it('the ungated-tool detector covers both messaging tools and every always-asked tool', () => {
    for (const t of ['SendMessage', 'ListAgents', ...ALWAYS_ASK_TOOLS]) expect(ungatedDetectorCovers(t)).toBe(true);
    for (const t of ['Read', 'Grep', 'Task', 'Agent', 'sendmessage', '']) expect(ungatedDetectorCovers(t)).toBe(false);
  });

  it('an init tool list naming ListAgents is open; anything else is not', () => {
    expect(messagingOpenAtInit(['Bash', 'ListAgents', 'SendMessage'])).toBe(true);
    expect(messagingOpenAtInit(['Bash', 'SendMessage', 'Task'])).toBe(false);
    expect(messagingOpenAtInit(['mcp__x__ListAgents', 'listagents'])).toBe(false);
    expect(messagingOpenAtInit([])).toBe(false);
    // no tool list proves nothing: fail closed (Aegis slice 2 review, required fix 2)
    expect(messagingOpenAtInit(undefined)).toBe(true);
    expect(messagingOpenAtInit(null)).toBe(true);
    expect(messagingOpenAtInit('ListAgents')).toBe(true);
    expect(messagingOpenAtInit({ 0: 'Bash' })).toBe(true);
  });

  it('fallback mode (not in force): on, a list naming SendMessage is open too; off, which is the default, it is not', () => {
    const tools = ['Bash', 'SendMessage', 'Task'];
    expect(messagingOpenAtInit(tools, { fallback: true })).toBe(true);
    expect(messagingOpenAtInit(tools, { fallback: false })).toBe(false);
    expect(messagingOpenAtInit(tools, {})).toBe(false);
    expect(messagingOpenAtInit(tools)).toBe(false);
    expect(messagingOpenAtInit(['Bash', 'Task'], { fallback: true })).toBe(false);
    expect(messagingOpenAtInit(['Bash', 'ListAgents'], { fallback: true })).toBe(true);
    expect(messagingOpenAtInit(undefined, { fallback: true })).toBe(true);
    expect(messagingOpenAtInit(['mcp__x__SendMessage', 'sendmessage'], { fallback: true })).toBe(false);
  });

  it("the pin is the probe's recorded kernel-launch tool list, name for name", () => {
    const probed = PROBE.evidence.answers.kernelLaunchInitTools;
    expect(probed).toHaveLength(25);
    expect([...PINNED_INIT_TOOLS]).toEqual(probed);
    expect([...PINNED_INIT_TOOLS]).toEqual([...PINNED_INIT_TOOLS].sort());
    expect(new Set(PINNED_INIT_TOOLS).size).toBe(PINNED_INIT_TOOLS.length);
    expect(Object.isFrozen(PINNED_INIT_TOOLS)).toBe(true);
    expect(Object.isFrozen(INIT_TOOL_ALTERNATES)).toBe(true);
    for (const t of [...PINNED_INIT_TOOLS, ...INIT_TOOL_ALTERNATES]) {
      expect(t).toMatch(INIT_TOOL_NAME_PATTERN);
      expect(t.startsWith('mcp__')).toBe(false);
    }
    // ListAgents is never tolerated, and no alternate repeats a pinned name or is a messaging tool
    expect([...PINNED_INIT_TOOLS, ...INIT_TOOL_ALTERNATES]).not.toContain('ListAgents');
    expect(INIT_TOOL_ALTERNATES.filter((t) => PINNED_INIT_TOOLS.includes(t) || isMessagingTool(t))).toEqual([]);
    // every always-asked tool is known (win32's PowerShell included)
    for (const t of ALWAYS_ASK_TOOLS) expect(unknownInitTools([t])).toEqual([]);
  });

  it('the pinned list is clean; a built-in outside it is reported; mcp__ names are ignored', () => {
    expect(unknownInitTools(PROBE.evidence.answers.kernelLaunchInitTools)).toEqual([]);
    expect(unknownInitTools(['Bash'])).toEqual([]);
    expect(unknownInitTools([])).toEqual([]);
    expect(unknownInitTools([...PINNED_INIT_TOOLS, 'TeleportSession'])).toEqual(['TeleportSession']);
    expect(unknownInitTools(['Bash', 'mcp__x__y', 'mcp__gnomon__gnomon_room', 'mcp__'])).toEqual([]);
    // a denied messaging tool is messagingOpenAtInit's finding (one messaging-open row), never also an unknown tool
    expect(unknownInitTools(['NewOne', 'Bash', 'NewOne', 'ListAgents', 'bash'])).toEqual(['NewOne', 'bash']);
    for (const t of MESSAGING_DENY_TOOLS) expect(unknownInitTools([t])).toEqual([]);
    expect(messagingOpenAtInit(['Bash', 'ListAgents'])).toBe(true);
    // win32 lists PowerShell and no Bash: neither form is unknown
    expect(unknownInitTools(PINNED_INIT_TOOLS.map((t) => (t === 'Bash' ? 'PowerShell' : t)))).toEqual([]);
  });

  it(`at most ${INIT_TOOL_ANOMALY_CAP} names an init; an entry that is not a plain name is reported once as ${INIT_TOOL_MALFORMED}; a non-list has none`, () => {
    const many = Array.from({ length: 40 }, (_, i) => `Novel${i}`);
    expect(unknownInitTools(many)).toEqual(many.slice(0, INIT_TOOL_ANOMALY_CAP));
    expect(unknownInitTools(['x'.repeat(65), 'has space', 'a-b', '9lives', '', 7, null, 'Fine_1'])).toEqual([INIT_TOOL_MALFORMED, 'Fine_1']);
    expect(unknownInitTools(['A'.repeat(64)])).toEqual(['A'.repeat(64)]);
    for (const v of [undefined, null, 'TeleportSession', 7, { 0: 'TeleportSession', length: 1 }]) expect(unknownInitTools(v)).toEqual([]);
  });

  it('noteInitTools writes one init-tool-unknown row a name, only what the contract admits, and never throws', async () => {
    const rows: Array<{ kind: string; payload: Record<string, unknown>; ids: unknown }> = [];
    const log = async (kind: string, payload: Record<string, unknown>, ids: unknown) => void rows.push({ kind, payload, ids });
    expect(await noteInitTools(log, HSID, [...PINNED_INIT_TOOLS, 'mcp__x__y'], () => true)).toBe(0);
    expect(await noteInitTools(log, HSID, undefined, () => true)).toBe(0);
    expect(rows).toEqual([]);
    expect(await noteInitTools(log, HSID, ['Bash', 'TeleportSession', 'mcp__x__y', 'a b'], () => true)).toBe(2);
    expect(rows).toEqual([
      { kind: 'session.anomaly', payload: { hsid: HSID, why: 'init-tool-unknown', tool: 'TeleportSession' }, ids: { session: HSID } },
      { kind: 'session.anomaly', payload: { hsid: HSID, why: 'init-tool-unknown', tool: INIT_TOOL_MALFORMED }, ids: { session: HSID } },
    ]);
    expect(await noteInitTools(log, HSID, Array.from({ length: 40 }, (_, i) => `Novel${i}`), () => true)).toBe(INIT_TOOL_ANOMALY_CAP);
    expect(await noteInitTools(log, HSID, ['TeleportSession'], () => false)).toBe(0);
    expect(await noteInitTools(async () => { throw new Error('refused'); }, HSID, ['TeleportSession'], () => true)).toBe(0);
    // the payload never carries a name outside the contract's shape, whatever the caller hands it
    expect(messagingAnomalyPayload(HSID, { why: 'init-tool-unknown', tool: 'a b' })).toEqual({ hsid: HSID, why: 'init-tool-unknown', tool: INIT_TOOL_MALFORMED });
    // with the real contract check, a written row is always one the log's own append check accepts
    const real: unknown[] = [];
    const wrote = await noteInitTools(async (kind, payload) => void real.push({ kind, payload }), HSID, ['TeleportSession']);
    expect(real).toHaveLength(wrote);
  });

  it("the adapter hands the supervisor init's tool names", () => {
    const ev = parseStreamLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm', apiKeySource: 'none', tools: ['Bash', 7, 'ListAgents', null] }));
    expect(ev).toMatchObject({ kind: 'init', tools: ['Bash', 'ListAgents'] });
    const none = parseStreamLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }));
    expect(none.kind).toBe('init');
    expect('tools' in none).toBe(false);
  });
});

describe('#messaging-closure: the generated policy (G-MSG-01, policy half)', () => {
  it.each(['darwin', 'win32', 'linux'])('%s: denies ListAgents, asks SendMessage, refuses cross-session inbound', (platform) => {
    const perms = claudePermissions(buildSessionPolicy(GOLDEN_INPUT), platform);
    expect(perms.permissions.deny).toContain('ListAgents');
    expect(perms.permissions.deny).not.toContain('SendMessage');
    expect(perms.permissions.ask).toContain('SendMessage');
    expect(perms.permissions.ask).not.toContain('ListAgents');
    expect(perms.crossSessionInbound).toBe('refuse');
    // what the supervisor writes: the object is spread into policy.json, so the key is top-level there
    expect(JSON.parse(JSON.stringify({ ...perms, permissions: { ...perms.permissions } }))).toMatchObject({ crossSessionInbound: 'refuse', permissions: { deny: expect.arrayContaining(['ListAgents']), ask: expect.arrayContaining(['SendMessage']) } });
  });

  it('the constants', () => {
    expect([...MESSAGING_DENY_TOOLS]).toEqual(['ListAgents']);
    expect(CROSS_SESSION_INBOUND).toBe('refuse');
    expect(ALWAYS_ASK_TOOLS).toContain('SendMessage');
  });
});
