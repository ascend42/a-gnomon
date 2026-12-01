/**
 * #session-egress (8.2.4 D4 chunk D2; arky-d4-plan §2e, §2g; spec §3.4.6): the guarded session's egress proxy. The
 * policy table (pure), then the proxy on loopback with the peer pids through a seam and a local server standing in for
 * the internet: the nonce, CONNECT 443 only, resolve-then-check, the claude pid to GUARD_API_HOSTS / MCP hosts /
 * WebFetch windows, every child refused with the body, net.refused aggregated per (host, by) per minute.
 */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GUARD_API_HOSTS } from '../src/kernel/manifest/egress.js';
import { guardedProxyEnv, NET_GUARD_DENY_BODY, proxyAuthOk, SESSION_EGRESS_LIMITS, SessionEgressProxy, sessionEgressDecide, type NetRefusedRow, type SessionEgressInput } from '../src/kernel/sandbox/session-egress.js';

const CLAUDE = 4242;
const base: SessionEgressInput = { peerPids: [CLAUDE], claudePid: CLAUDE, host: 'api.anthropic.com', port: 443, authOk: true, apiHosts: GUARD_API_HOSTS, mcpHosts: new Set(['mcp.example.com']), windowHosts: new Set(['docs.example.org']) };

describe('#session-egress policy table', () => {
  it('GUARD_API_HOSTS is exactly the API and the OAuth refresh (Addendum 4)', () => {
    expect([...GUARD_API_HOSTS]).toEqual(['api.anthropic.com', 'platform.claude.com']);
    expect(Object.isFrozen(GUARD_API_HOSTS)).toBe(true);
  });

  const cases: Array<[string, Partial<SessionEgressInput>, boolean, string, string]> = [
    ['claude → API host', {}, true, 'api', 'claude'],
    ['claude → OAuth host', { host: 'platform.claude.com' }, true, 'api', 'claude'],
    ['claude → API host, any case and trailing dot', { host: 'API.Anthropic.com.' }, true, 'api', 'claude'],
    ['claude → http MCP host', { host: 'mcp.example.com' }, true, 'mcp', 'claude'],
    ['claude → live WebFetch window', { host: 'docs.example.org' }, true, 'window', 'claude'],
    ['claude → claude.ai (not in the set)', { host: 'claude.ai' }, false, 'no-network', 'claude'],
    ['claude → a subdomain of an API host', { host: 'x.api.anthropic.com' }, false, 'no-network', 'claude'],
    ['claude → anything else', { host: 'example.com' }, false, 'no-network', 'claude'],
    ['child → API host (the Files-API exfil route)', { peerPids: [777] }, false, 'peer-not-claude', 'child'],
    ['claude + a child sharing the fd', { peerPids: [CLAUDE, 777] }, false, 'peer-not-claude', 'child'],
    ['no owner (lsof failed)', { peerPids: [] }, false, 'no-owner', 'child'],
    ['no claude pid yet', { claudePid: null }, false, 'no-claude-pid', 'child'],
    ['bad nonce', { authOk: false }, false, 'auth', 'claude'],
    ['port 80', { port: 80 }, false, 'port', 'claude'],
    ['an IP literal', { host: '160.79.104.10' }, false, 'not-a-host', 'claude'],
    ['a wildcard', { host: '*.anthropic.com' }, false, 'not-a-host', 'claude'],
  ];
  for (const [name, over, allow, why, by] of cases) {
    it(name, () => {
      const v = sessionEgressDecide({ ...base, ...over });
      expect([v.allow, v.why, v.by]).toEqual([allow, why, by]);
    });
  }

  it('the nonce is checked in constant time on a Basic gnomon:<nonce> credential', () => {
    const b = (s: string): string => `Basic ${Buffer.from(s).toString('base64')}`;
    expect(proxyAuthOk(b('gnomon:n1'), 'n1')).toBe(true);
    expect(proxyAuthOk(b('gnomon:n2'), 'n1')).toBe(false);
    expect(proxyAuthOk(b('other:n1'), 'n1')).toBe(false);
    expect(proxyAuthOk(undefined, 'n1')).toBe(false);
    expect(proxyAuthOk('Bearer n1', 'n1')).toBe(false);
  });

  it('the guarded env carries the proxy with the nonce, an empty NO_PROXY and the courier routes off', () => {
    const e = guardedProxyEnv('http://gnomon:abc@127.0.0.1:1');
    expect(e.HTTPS_PROXY).toBe('http://gnomon:abc@127.0.0.1:1');
    expect(e.https_proxy).toBe(e.HTTPS_PROXY);
    expect(e.NO_PROXY).toBe('');
    expect(e.CLAUDE_CODE_DISABLE_ARTIFACT).toBe('1');
    expect(e.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    expect(SESSION_EGRESS_LIMITS).toEqual({ headMs: 5_000, maxConnections: 64, idleMs: 60_000 });
  });
});

describe('#session-egress the proxy', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
  });

  async function rig(o: { resolved?: () => string; now?: () => number } = {}) {
    const target = net.createServer((s) => s.on('data', (d) => s.write(`echo:${String(d)}`)));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const tport = (target.address() as net.AddressInfo).port;
    const rows: NetRefusedRow[] = [];
    let peer = [CLAUDE];
    const p = new SessionEgressProxy({
      hsid: 'h1',
      nonce: 'n0nce',
      append: (_k, r) => void rows.push(r),
      peer: async () => peer,
      mcpHosts: () => new Set(['mcp.example.com']),
      dial: { resolve: async () => o.resolved?.() ?? '93.184.216.34', connect: () => net.connect({ host: '127.0.0.1', port: tport }) },
      ...(o.now ? { now: o.now } : {}),
    });
    const port = await p.listen();
    p.setClaudePid(CLAUDE);
    cleanups.push(async () => {
      await p.close();
      target.close();
    });
    return { p, port, rows, setPeer: (x: number[]) => void (peer = x) };
  }

  const auth = `Proxy-Authorization: Basic ${Buffer.from('gnomon:n0nce').toString('base64')}\r\n`;
  const connect = (port: number, target: string, withAuth = true): Promise<{ head: string; sock: net.Socket }> =>
    new Promise((res) => {
      const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${withAuth ? auth : ''}\r\n`));
      let b = '';
      s.on('data', (d) => {
        b += String(d);
        if (b.includes('\r\n\r\n')) res({ head: b, sock: s });
      });
      s.on('error', () => res({ head: b || 'error', sock: s }));
      s.on('close', () => res({ head: b || 'closed', sock: s }));
    });

  it('claude reaches the API host; a child, no nonce, port 80 and a private resolution are refused with the body', async () => {
    const { p, port, rows, setPeer } = await rig();
    const ok = await connect(port, 'api.anthropic.com:443');
    expect(ok.head).toMatch(/^HTTP\/1\.1 200/);
    ok.sock.write('ping');
    await new Promise<void>((r) => ok.sock.once('data', (d) => (expect(String(d)).toBe('echo:ping'), r())));
    ok.sock.destroy();
    expect(p.claudeConnectSeen).toBe(true);
    expect((await connect(port, 'api.anthropic.com:443', false)).head).toMatch(/^HTTP\/1\.1 407[\s\S]*Proxy-Authenticate: Basic/);
    expect((await connect(port, 'api.anthropic.com:80')).head).toMatch(/^HTTP\/1\.1 403/);
    setPeer([777]);
    const child = await connect(port, 'api.anthropic.com:443');
    expect(child.head).toMatch(/^HTTP\/1\.1 403/);
    expect(child.head).toContain(NET_GUARD_DENY_BODY);
    setPeer([]);
    expect((await connect(port, 'example.com:443')).head).toMatch(/^HTTP\/1\.1 403/);
    expect(rows.map((r) => [r.host, r.by, r.why, r.count])).toEqual([
      ['api.anthropic.com', 'claude', 'auth', 1], // the port refusal is the same (host, by) in the same minute: counted
      ['api.anthropic.com', 'child', 'peer-not-claude', 1],
      ['example.com', 'child', 'no-owner', 1],
    ]);
    p.flushRefused(true);
    expect(rows.at(-1)).toMatchObject({ host: 'api.anthropic.com', by: 'claude', count: 1 });
  });

  it('resolve-then-check: an allowed name that resolves to a private address is refused', async () => {
    const { port, rows } = await rig({ resolved: () => '127.0.0.1' });
    expect((await connect(port, 'api.anthropic.com:443')).head).toMatch(/^HTTP\/1\.1 403/);
    expect(rows.at(-1)).toMatchObject({ host: 'api.anthropic.com', by: 'claude', why: 'private-address' });
  });

  it('a WebFetch window admits its host for claude only, and closing it destroys its tunnels', async () => {
    const { p, port, setPeer } = await rig();
    expect((await connect(port, 'docs.example.org:443')).head).toMatch(/^HTTP\/1\.1 403/);
    expect(p.openWindow('tu1', 'Docs.Example.org')).toBe(true);
    expect(p.openWindow('tu2', '*.evil.com')).toBe(false);
    const t = await connect(port, 'docs.example.org:443');
    expect(t.head).toMatch(/^HTTP\/1\.1 200/);
    setPeer([777]);
    expect((await connect(port, 'docs.example.org:443')).head).toMatch(/^HTTP\/1\.1 403/);
    setPeer([CLAUDE]);
    const closed = new Promise<void>((r) => t.sock.once('close', () => r()));
    p.closeWindow('tu1');
    await closed;
    expect((await connect(port, 'docs.example.org:443')).head).toMatch(/^HTTP\/1\.1 403/);
    expect((await connect(port, 'mcp.example.com:443')).head).toMatch(/^HTTP\/1\.1 200/);
  });

  it('net.refused is aggregated per (host, by) per minute: the first at once, the repeats at the window end', async () => {
    let now = 1_000_000;
    const { p, port, rows, setPeer } = await rig({ now: () => now });
    setPeer([777]);
    for (let i = 0; i < 3; i++) await connect(port, 'example.com:443');
    await connect(port, 'other.example.com:443');
    expect(rows.map((r) => [r.host, r.count])).toEqual([['example.com', 1], ['other.example.com', 1]]);
    now += 60_001;
    p.flushRefused();
    expect(rows.map((r) => [r.host, r.by, r.count])).toEqual([['example.com', 'child', 1], ['other.example.com', 'child', 1], ['example.com', 'child', 2]]);
    await connect(port, 'example.com:443');
    expect(rows).toHaveLength(4); // a new window starts with an immediate row
    await connect(port, 'example.com:443');
    await p.close();
    expect(rows.at(-1)).toMatchObject({ host: 'example.com', count: 1, windowMs: 60_000 });
  });
});
