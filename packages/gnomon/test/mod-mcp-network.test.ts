/**
 * Aegis 824 M1 (Q2 a/b), the pure half: a relayed mod server's network is `none` (no egress grant) or only its own mod
 * EgressProxy port (granted hosts); the env names the proxy only then; a desk mod's egress hosts come from its manifest.
 * The enforced half is test/mod-mcp-network-sandbox.test.ts (darwin, real sandbox-exec).
 */
import { describe, expect, it } from 'vitest';
import { modMcpNetworkSbpl, modMcpProfileSbpl } from '../src/platform/darwin/mod-mcp-sbpl.js';
import { FETCH_COURIER_MACH_SERVICES, helperDenySbpl, SbplError } from '../src/platform/darwin/session-sbpl.js';
import { buildModMcpPolicy, modMcpEnv, MOD_MCP_PROXY_ENV } from '../src/kernel/sandbox/mod-mcp.js';
import { modEgressHosts, modLoopbackFiles, modLoopbackPorts } from '../src/kernel/desk/mcp-passthrough.js';
import { credentialPairsOf, loopbackPortsOf, remoteTarget, sshResolve } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { modEgressDecide } from '../src/kernel/modhost/egress-proxy.js';
import { sshProxyOption } from '../src/kernel/sandbox/mod-mcp.js';
import { detectWidening, loopbackFileWord, loopbackWords, validateManifest } from '../src/kernel/manifest/manifest.js';
import type { ManifestV2 } from '../src/kernel/manifest/manifest.js';
import { GOLDEN_EXTRAS, GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const neutral = '/gnomon-golden-nonexistent/home/.gnomon/sessions/abc-mcp';

describe('Aegis 824 M1 the mod-mcp network lines', () => {
  it('none: outbound and every IP bind denied, the fetch couriers denied, no allow', () => {
    const L = modMcpNetworkSbpl({ kind: 'none' });
    expect(L[0]).toBe('(deny network-outbound)');
    expect(L).toContain('(deny network-bind (local ip "*:*"))');
    for (const n of FETCH_COURIER_MACH_SERVICES) expect(L.join('\n')).toContain(`(global-name "${n}")`);
    expect(L.some((l) => l.startsWith('(allow'))).toBe(false);
  });

  it('proxy: the only allow is the EgressProxy loopback port; a bad port refuses', () => {
    const L = modMcpNetworkSbpl({ kind: 'proxy', port: 50123 });
    expect(L.filter((l) => l.startsWith('(allow'))).toEqual(['(allow network-outbound (remote ip "localhost:50123"))']);
    for (const port of [0, -1, 70000, 1.5, Number.NaN]) expect(() => modMcpNetworkSbpl({ kind: 'proxy', port })).toThrow(SbplError);
    expect(() => modMcpNetworkSbpl({ kind: 'open' } as never)).toThrow(SbplError);
  });

  it('the profile renders them after every session network line, before the credential allows and the helper denies', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    const sb = modMcpProfileSbpl(p, GOLDEN_EXTRAS, { agentSockets: ['/private/tmp/com.apple.launchd.x/Listeners'], keychainHelper: null }, { kind: 'proxy', port: 50123 }).split('\n');
    const blanket = sb.indexOf('(deny network-outbound)');
    expect(blanket).toBeGreaterThan(0);
    for (const [i, l] of sb.entries()) if (/^\(deny network-outbound \(remote ip/.test(l)) expect(i).toBeLessThan(blanket);
    const proxyAt = sb.indexOf('(allow network-outbound (remote ip "localhost:50123"))');
    const agentAt = sb.findIndex((l) => l.startsWith('(allow network-outbound (remote unix-socket'));
    expect(proxyAt).toBeGreaterThan(blanket);
    expect(agentAt).toBeGreaterThan(proxyAt);
    const helper = helperDenySbpl();
    expect(sb.slice(sb.length - 1 - helper.length, sb.length - 1)).toEqual(helper);
    // the kernel socket (an agentSockets entry of the extras) stays denied: no allow names it
    expect(sb.some((l) => l.startsWith('(allow') && l.includes('agent.sock'))).toBe(false);
  });
});

describe('Aegis 824 M1 the server env', () => {
  const base = { sessionEnv: { PATH: '/usr/bin:/bin', HTTPS_PROXY: 'http://session-proxy' }, userHome: '/Users/x', modName: 'gnomon/web', command: '/bin/sh', sessionWritable: [], projectDir: '/r', extended: false };
  it('no egress: no proxy variable, and the launch env cannot set one', () => {
    const env = modMcpEnv({ ...base, launchEnv: { HTTPS_PROXY: 'http://evil:1', no_proxy: '*', KEEP: 'v' } });
    for (const k of MOD_MCP_PROXY_ENV) expect(env[k]).toBeUndefined();
    expect(env.KEEP).toBe('v');
  });
  it('granted egress: HTTPS_PROXY / HTTP_PROXY name the server EgressProxy and NO_PROXY is empty', () => {
    const env = modMcpEnv({ ...base, launchEnv: { HTTPS_PROXY: 'http://evil:1' }, egressProxyPort: 50123 });
    for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) expect(env[k]).toBe('http://127.0.0.1:50123');
    expect(env.NO_PROXY).toBe('');
    expect(env.no_proxy).toBe('');
  });
});

describe('Aegis 824 M1 a desk mod egress hosts', () => {
  const m = (egress: unknown): { manifest: ManifestV2 } => ({ manifest: { requires: { egress } } as unknown as ManifestV2 });
  it('none, a string, or no requires: no hosts (no network)', () => {
    expect(modEgressHosts(m('none'))).toEqual([]);
    expect(modEgressHosts(m(undefined))).toEqual([]);
    expect(modEgressHosts({ manifest: {} as ManifestV2 })).toEqual([]);
  });
  it('declared hosts, checked like grants (no IP literal, no Anthropic host), deduplicated and sorted', () => {
    expect(modEgressHosts(m([{ host: 'b.example.com' }, { host: 'a.example.com' }, { host: 'b.example.com' }, { host: '10.0.0.1' }, { host: 'api.anthropic.com' }]))).toEqual(['a.example.com', 'b.example.com']);
  });
});

describe('founder TD: credential hosts through the mod EgressProxy', () => {
  it('remote targets: ssh URL and scp forms (port null = ssh default), https 443; local, file, git and http are none', () => {
    expect(remoteTarget('git@github.com:a/b.git')).toEqual({ host: 'github.com', port: null, ssh: true });
    expect(remoteTarget('ssh://git@GitHub.com:2222/a/b')).toEqual({ host: 'github.com', port: 2222, ssh: true });
    expect(remoteTarget('https://github.com/a/b')).toEqual({ host: 'github.com', port: 443, ssh: false });
    for (const u of ['/srv/repo.git', './x', 'file:///x', 'git://github.com/a', 'http://github.com/a']) expect(remoteTarget(u)).toBeNull();
  });
  it('the ssh config HostName and Port apply (first value wins); the URL port wins over the config port', () => {
    const cfg = 'Host gh\n  HostName github.com\n  Port 443\nHost *\n  Port 2200\n';
    expect(sshResolve(cfg, 'gh')).toEqual({ host: 'github.com', port: 443 });
    expect(sshResolve(cfg, 'gitlab.com')).toEqual({ host: 'gitlab.com', port: 2200 });
    expect(credentialPairsOf(['gh:me/vault.git', 'ssh://git@gh:22/x', 'https://github.com/me/vault'], cfg)).toEqual([{ host: 'github.com', port: 22 }, { host: 'github.com', port: 443 }]);
  });
  it('pairs fail closed on an IP literal, a single label or a private name', () => {
    expect(credentialPairsOf(['git@127.0.0.1:x', 'git@intranet:x', 'git@nas.local:x', 'https://10.0.0.2/x'], '')).toEqual([]);
  });
  it('the proxy policy admits exactly the pairs: another port of the host, another host, refused', () => {
    const o = { hosts: new Set<string>(), pairs: [{ host: 'github.com', port: 22 }] };
    expect(modEgressDecide(o, 'github.com', 22)).toEqual({ allow: true, host: 'github.com' });
    expect(modEgressDecide(o, 'GitHub.com', 22)).toMatchObject({ allow: true });
    expect(modEgressDecide(o, 'github.com', 443)).toMatchObject({ allow: false });
    expect(modEgressDecide(o, 'gitlab.com', 22)).toMatchObject({ allow: false });
    expect(modEgressDecide({ ...o, allowNow: () => false }, 'github.com', 22)).toMatchObject({ allow: false, why: 'effect' });
  });
  it('the ssh option: nc CONNECT through the server proxy (macOS nc supports -X connect)', () => {
    expect(sshProxyOption(50123)).toBe("-o 'ProxyCommand=/usr/bin/nc -X connect -x 127.0.0.1:50123 %h %p'");
    expect(() => sshProxyOption(0)).toThrow();
  });
});

describe('founder TD: declared loopback ports (Constellation)', () => {
  it('each declared port is one localhost allow, with either network; out of range refuses', () => {
    const none = modMcpNetworkSbpl({ kind: 'none', loopback: [4747] });
    expect(none.filter((l) => l.startsWith('(allow'))).toEqual(['(allow network-outbound (remote ip "localhost:4747"))']);
    const proxy = modMcpNetworkSbpl({ kind: 'proxy', port: 50123, loopback: [4747] });
    expect(proxy.filter((l) => l.startsWith('(allow'))).toEqual(['(allow network-outbound (remote ip "localhost:50123"))', '(allow network-outbound (remote ip "localhost:4747"))']);
    for (const p of [80, 1023, 49152, 65535, 1.5]) expect(() => modMcpNetworkSbpl({ kind: 'none', loopback: [p] })).toThrow(SbplError);
    expect(loopbackPortsOf([4747, 80, 49152, 4747])).toEqual([4747]);
    expect(modLoopbackPorts({ manifest: { requires: { loopback: [4747] } } as unknown as ManifestV2 })).toEqual([4747]);
  });
  it('the manifest: requires.loopback needs provides.mcp, a port 1024..49151, no repeats, and the egress rules', () => {
    const base = { manifest: 2, kind: 'mod', publisher: 'gnomon', name: 'constellation', version: '1.0.0', abi: 'mod-abi:v1', provides: { mcp: [{ command: 'constellation-mcp', args: [] }] } };
    const ok = (requires: unknown, extra: Record<string, unknown> = {}): unknown => validateManifest({ ...base, ...extra, requires } as never, { tier: 'first-party' } as never);
    expect(() => ok({ egress: 'none', loopback: [4747] })).not.toThrow();
    for (const bad of [[80], [49152], [4747, 4747], ['4747'], [1, 2, 3, 4, 5].map((n) => 4000 + n)]) expect(() => ok({ loopback: bad })).toThrow();
    expect(() => ok({ loopback: [4747] }, { provides: {} })).toThrow();
  });
});

describe('founder TD: a loopback file names the port (Constellation connection.json)', () => {
  const base = { manifest: 2, kind: 'mod', publisher: 'gnomon', name: 'constellation', version: '1.0.0', abi: 'mod-abi:v1', provides: { mcp: [{ command: 'constellation-mcp', args: [] }] } };
  const ok = (loopback: unknown): unknown => validateManifest({ ...base, requires: { egress: 'none', loopback } } as never, { tier: 'first-party' } as never);
  const f = { fromFile: 'Constellation/connection.json', key: 'port' };
  it('the manifest takes {fromFile, key} beside ports; a bad path, key, extra field or repeat refuses', () => {
    expect(() => ok([4747, f])).not.toThrow();
    for (const fromFile of ['/etc/passwd', '../x.json', 'a/../b', '.hidden/x', 'a/./b', 'a//b', '', 'a/b/c/d/e', 'x'.repeat(129), 'a\\b', 'a/b.']) expect(() => ok([{ fromFile, key: 'port' }]), fromFile).toThrow();
    for (const key of ['', '1port', 'po-rt', 'x'.repeat(33), 3]) expect(() => ok([{ fromFile: f.fromFile, key }])).toThrow();
    expect(() => ok([{ ...f, extra: 1 }])).toThrow();
    expect(() => ok([f, { ...f }])).toThrow();
    expect(() => ok([f, 4741, 4742, 4743, 4744])).toThrow();
  });
  it('the card word, the widening surface and the RelaySpec split', () => {
    expect(loopbackFileWord(f)).toBe("localhost port from Constellation's connection.json");
    expect(loopbackWords([4747, f])).toEqual(['localhost:4747', "localhost port from Constellation's connection.json"]);
    const m = (loopback: unknown[]): ManifestV2 => ({ ...base, requires: { egress: 'none', loopback } }) as unknown as ManifestV2;
    expect(detectWidening(m([4747]), m([4747, f])).map((w) => w.field)).toContain('egress');
    expect(modLoopbackPorts({ manifest: m([4747, f]) })).toEqual([4747]);
    expect(modLoopbackFiles({ manifest: m([4747, f]) })).toEqual([f]);
  });
  it('the profile allows a file port 1024..65535 (the ephemeral range included), never twice, and refuses out of range', () => {
    const lines = modMcpNetworkSbpl({ kind: 'none', loopback: [4747], loopbackFile: [55123, 4747] }).filter((l) => l.startsWith('(allow'));
    expect(lines).toEqual(['(allow network-outbound (remote ip "localhost:4747"))', '(allow network-outbound (remote ip "localhost:55123"))']);
    const proxy = modMcpNetworkSbpl({ kind: 'proxy', port: 50123, loopbackFile: [50123] }).filter((l) => l.startsWith('(allow'));
    expect(proxy).toEqual(['(allow network-outbound (remote ip "localhost:50123"))']);
    for (const p of [80, 1023, 65536, 1.5]) expect(() => modMcpNetworkSbpl({ kind: 'none', loopbackFile: [p] })).toThrow(SbplError);
  });
});
