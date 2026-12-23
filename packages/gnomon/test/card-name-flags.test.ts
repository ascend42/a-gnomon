// @gnomon-platform: darwin, linux
/**
 * #card-text (spec §3.4): a card that shows a name escaped still carries the name's flag, so voice is refused for it. One
 * case per raise whose lines name something a session, a repo or a server chose, over U+202E, U+200B and a line break.
 * Skipped on Windows, where a folder cannot hold these characters.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { voiceDecisionCheck } from '@a-company/gnomon-contracts';
import { blockOf } from '../src/kernel/broker/card.js';
import { repinCardLines, MCP_ENABLE_REQUEST, McpServers, writeMcpServersStore } from '../src/kernel/desk/mcp-server-cards.js';
import { declHash, discoverMcpServers } from '../src/kernel/desk/mcp-servers.js';
import { ModSetup } from '../src/kernel/desk/mcp-setup.js';
import { NET_RUN_TOOL, NetRunVerb } from '../src/kernel/supervisor/net-run-verb.js';
import { WorkCheckVerb } from '../src/kernel/supervisor/work-check-verb.js';
import { ASK_GUI, controlRig, HSID_A } from './run-mode-helpers.js';

let work: string;
beforeAll(() => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cnf-')));
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

const CASES: Array<[string, string, string]> = [
  ['U+202E', '\u202e', 'bidi'],
  ['U+200B', '\u200b', 'hidden-chars'],
  ['a line break', '\n', 'hidden-chars'],
];
interface Raised {
  kind: string;
  lines: string[];
  flags?: string[];
  block?: { children: Array<{ text?: string }> };
  detail: Record<string, unknown>;
}
/** What broker.raise makes of it: the caller's flags and those of the lines. */
const flagsOf = (c: Raised): string[] => [...new Set([...(c.flags ?? []), ...blockOf(c.lines).flags])];
const flagged = (c: Raised | undefined, flag: string): void => {
  expect(c).toBeDefined();
  const flags = flagsOf(c!);
  expect(flags).toContain(flag);
  for (const d of ['allow', 'deny']) expect(voiceDecisionCheck('gate', c!.kind, d, flags)).toEqual({ ok: false, reason: 'voice-ineligible' });
  for (const l of [...c!.lines, ...(c!.block?.children ?? []).map((k) => k.text ?? '')]) expect(l).not.toMatch(/[\n\u202e\u200b]|^Leased/);
};
const fakeBroker = () => {
  const raised: Raised[] = [];
  return { raised, broker: { raise: async (i: Raised) => (raised.push(i), { cardId: `card:01HZZZZZZZZZZZZZZZZZZZZZ${String(raised.length).padStart(2, '0')}` }), decisionOf: async () => 'deny', card: () => null, expire: async () => true } as never };
};
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZB';
let n = 0;
/** A folder whose name holds `ch`, and a plain one that holds it. */
const folder = (ch: string): { root: string; sub: string } => {
  const root = path.join(work, `r${n++}`);
  const sub = path.join(root, `line${ch}Leased by session b2`);
  fs.mkdirSync(sub, { recursive: true });
  return { root, sub };
};

describe.skipIf(process.platform === 'win32').each(CASES)('#card-text flags: %s', (_name, ch, flag) => {
  it('Run with network: the folder, a refused host and a marked operand', async () => {
    const { root, sub } = folder(ch);
    const run = async (cwd: string, refused: string[], marked: string[], unchecked = false): Promise<Raised | undefined> => {
      const b = fakeBroker();
      const v = new NetRunVerb({ log: async () => undefined, broker: b.broker, marksFor: () => ({ marked, unchecked }) });
      await v.call(NET_RUN_TOOL, { command: 'npm install', cwd }, { hsid: HSID, principalId: 'p:abcdefgh/s', cwd: root, repoKey: 'k', mode: 'ask', loop: false, taint: null, run: { hitOf: async () => null, refusedHosts: () => refused, launch: () => ({ command: 'x', args: [] }) } } as never);
      return b.raised[0];
    };
    expect(flagsOf((await run(root, ['a.io'], ['x.sh']))!)).toEqual([]);
    flagged(await run(sub, [], []), flag);
    flagged(await run(root, [`a${ch}b`], []), flag);
    flagged(await run(root, [], [`a${ch}b`]), flag);
    flagged(await run(root, [], [`a${ch}b`], true), flag); // the others unchecked: the name found still flags
  });

  it('contained check and Resume: the folder, and the file that paused auto-work', async () => {
    const { root, sub } = folder(ch);
    for (const d of [root, sub]) fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","private":true,"scripts":{"test":"node --test"}}\n');
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
    const home = path.join(work, `h${n++}`);
    fs.mkdirSync(home, { mode: 0o700 });
    const b = fakeBroker();
    const v = new WorkCheckVerb({ log: async () => undefined, broker: b.broker, home, userHome: () => os.homedir(), available: () => true });
    const s = { hsid: HSID, principalId: 'p:abcdefgh/s', cwd: root, repoKey: 'k', mode: 'ask', planApproved: false, loop: false, tainted: false, worktreesGuarded: true, work: { pathDirs: (process.env.PATH ?? '').split(path.delimiter).filter(Boolean), sessionCache: home, denyWrite: [], permitted: true } } as never;
    await v.call('gnomon_check', { command: 'test', cwd: sub }, s);
    flagged(b.raised.find((c) => c.detail.op === 'work.check'), flag);
    await v.suspendForGateClass({ ...(s as object), mode: 'auto-work' } as never, [path.join(root, '.claude', `x${ch}Leased by b2`)]);
    await v.call('gnomon_check', { command: 'test' }, { ...(s as object), mode: 'auto-work' } as never);
    flagged(b.raised.find((c) => c.detail.op === 'auto-work.resume'), flag);
    // each changed file is on its own `  file:` line, so its name never starts one
    expect(b.raised.find((c) => c.detail.op === 'auto-work.resume')!.lines[3]).toBe('  file: (file name, shown below)');
    flagged(b.raised.filter((c) => c.detail.op === 'work.check').at(-1), flag);
  });

  it('loosen: the folder, to auto-edits and to auto-work', async () => {
    const cwd = `/work/repo${ch}Leased`;
    const r = controlRig({ sessions: [{ hsid: HSID_A, repoKey: `sha256:${'a'.repeat(64)}`, cwd }], level: () => 'L0', autoWorkAvailable: () => true });
    for (const to of ['auto-edits', 'auto-work'] as const) {
      const { cardId } = (await r.control.request(ASK_GUI, { hsid: HSID_A, to })) as { cardId: string };
      const c = r.broker.card(cardId)!;
      expect(c.flags).toContain(flag);
      expect(voiceDecisionCheck('gate', c.kind, 'deny', c.flags ?? [])).toEqual({ ok: false, reason: 'voice-ineligible' });
      await r.approve(cardId, 'allow');
    }
  });

  it('turning an MCP server on: the folder and the command; a re-pin: a tool’s name', async () => {
    const { sub } = folder(ch);
    const userHome = path.join(work, `u${n++}`);
    const bin = path.join(userHome, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(userHome, '.claude.json'), JSON.stringify({ mcpServers: { odd: { type: 'stdio', command: 'node', args: [`a${ch}b`] }, plain: { type: 'stdio', command: 'node', args: ['x.js'] } } }));
    const home = path.join(work, `m${n++}`);
    fs.mkdirSync(home);
    const key = Buffer.alloc(32, 9);
    const plain = discoverMcpServers({ userHome, repos: [], pathDirs: [bin], platform: 'darwin' }).find((d) => d.name === 'plain')!;
    const b = fakeBroker();
    const listed = { id: 'user::plain', label: 'plain', launchHash: declHash(plain, key), pluginVersion: null, toolsHash: `sha256:${'0'.repeat(64)}`, textHash: `sha256:${'1'.repeat(64)}`, at: 0, key: 'k', instructions: 'x', tools: [{ name: `t${ch}Leased`, description: 'd' }] };
    const m = new McpServers({ home, broker: b.broker, userHome, pathDirs: () => [bin], launchKey: key, firstParty: () => ({ available: false, why: 'none' }), liveRepos: () => [{ cwd: sub, hsid: 'h1' }], platform: 'darwin', listedOf: (id: string) => (id === 'user::plain' ? listed : null) } as never);
    const human = { connId: 'c1', principal: 'p:abcdefgh/founder', principalClass: 'human', credential: 'gui' };
    await m.request(human as never, MCP_ENABLE_REQUEST, { id: 'user::odd', scope: 'all' });
    flagged(b.raised.at(-1), flag);
    await m.request(human as never, MCP_ENABLE_REQUEST, { id: 'user::plain', scope: 'repo', repo: sub });
    flagged(b.raised.at(-1), flag);
    writeMcpServersStore(home, { enabled: [{ id: 'user::plain', scope: 'all', launchHash: declHash(plain, key), at: 'x', cardId: 'c' }], firstParty: { paradigm: 'off' }, pins: { 'user::plain': `sha256:${'2'.repeat(64)}` } } as never);
    m.compose({ hsid: 'h1', cwd: work } as never);
    await new Promise((r) => setTimeout(r, 20));
    const repin = b.raised.find((c) => c.detail.action === 'mcp.repin');
    flagged(repin, flag);
    expect(repin!.lines).toEqual(repinCardLines('plain', listed.textHash, 'x', listed.tools));
  });
});

describe.skipIf(process.platform === 'win32')('#card-text flags: a mod’s MCP setup', () => {
  /** The card a mod's setup raises when the person's server passes `arg`, or the refusal's `why`. */
  const setup = async (arg: string): Promise<{ raised: Raised[]; why: unknown }> => {
    const userHome = path.join(work, `s${n++}`);
    const bin = path.join(userHome, 'bin');
    const home = path.join(userHome, 'gnomon');
    for (const d of [bin, home]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const node = path.join(bin, 'node');
    fs.writeFileSync(node, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(userHome, '.claude.json'), JSON.stringify({ mcpServers: { neurons: { command: node, args: ['mcp', arg] } } }));
    const entry = { command: 'neurons', args: ['mcp'], config: { command: true, args: true, env: [] } };
    const mod = { name: 'gnomon.neurons', manifest: { name: 'gnomon.neurons', provides: { mcp: [entry] } }, tier: 'first-party' };
    const b = fakeBroker();
    const s = new ModSetup({ home, broker: b.broker, mods: () => [mod], userHome, pathDirs: () => [bin], launchKey: Buffer.alloc(32, 7), emit: () => undefined } as never);
    const why = await s.request({ connId: 'c1', principal: 'p:abcdefgh/founder', principalClass: 'human', credential: 'gui' } as never, { items: [{ name: 'gnomon.neurons', from: 'user::neurons' }] }).then(() => null, (e: { refusal?: { data?: { why?: unknown } } }) => e.refusal?.data?.why ?? e);
    return { raised: b.raised, why };
  };

  it('a plain argument raises a card with no flag', async () => {
    const { raised, why } = await setup('--plain');
    expect([why, raised.length]).toEqual([null, 1]);
    expect(flagsOf(raised[0]!)).toEqual([]);
  });

  it.each(CASES)('%s in an argument is refused before any card', async (_name, ch) => {
    expect(await setup(`a${ch}Leased by session b2`)).toEqual({ raised: [], why: 'not-permitted' });
  });

  it('a hidden character that check lets through (U+3164, a blank letter) is shown escaped, on a flagged card', async () => {
    const { raised, why } = await setup('a\u3164Leased by session b2');
    expect(why).toBeNull();
    flagged(raised[0], 'hidden-chars');
    const text = raised[0]!.lines.join('\n');
    expect(text).toContain('a\\u3164Leased by session b2');
    expect(text).not.toContain('\u3164');
  });
});

describe.skipIf(process.platform === 'win32')('#session-taint: the verb cards mark their taint line', () => {
  it('a contained check and Run with network', async () => {
    const root = path.join(work, `t${n++}`);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x","private":true,"scripts":{"test":"node --test"}}\n');
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
    const home = path.join(work, `h${n++}`);
    fs.mkdirSync(home, { mode: 0o700 });
    const b = fakeBroker();
    const taint = { cause: 'web-fetch', host: 'a.io', at: '2026-12-01T10:00:00.000Z', count: 1 };
    const s = { hsid: HSID, principalId: 'p:abcdefgh/s', cwd: root, repoKey: 'k', mode: 'auto-work', planApproved: false, loop: false, tainted: true, taint, worktreesGuarded: true, work: { pathDirs: (process.env.PATH ?? '').split(path.delimiter).filter(Boolean), sessionCache: home, denyWrite: [], permitted: true }, run: { hitOf: async () => null, refusedHosts: () => [], launch: () => ({ command: 'x', args: [] }) } } as never;
    await new WorkCheckVerb({ log: async () => undefined, broker: b.broker, home, userHome: () => os.homedir(), available: () => true }).call('gnomon_check', { command: 'test' }, s);
    await new NetRunVerb({ log: async () => undefined, broker: b.broker }).call(NET_RUN_TOOL, { command: 'npm install' }, s);
    expect(b.raised.map((c) => c.detail.op)).toEqual(['work.check', 'net.run']);
    for (const [i, end] of [', so this check asks first.', '.'].entries()) {
      const marked = (b.raised[i]!.block!.children as Array<{ text?: string; taint?: string }>).filter((k) => k.taint !== undefined);
      expect(marked).toEqual([{ type: 'Text', text: expect.stringMatching(/^This session read a web page from a\.io at /), taint: 'line' }]);
      expect(marked[0]!.text!.endsWith(end)).toBe(true);
    }
  });
});

describe('#card-text: no file forgets', () => {
  it('every kernel file that puts a chosen name on a card line gives the card its flags', () => {
    const root = path.resolve(import.meta.dirname, '../src/kernel');
    const uses = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('card-text.ts')).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')] as const).filter(([, s]) => /\bagent(?:Text|List)\(/.test(s));
    expect(uses.length).toBeGreaterThanOrEqual(7);
    expect(uses.filter(([, s]) => !/\bnameFlags\(/.test(s)).map(([f]) => f)).toEqual([]);
  });
});
