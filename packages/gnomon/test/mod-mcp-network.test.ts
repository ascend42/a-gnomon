/**
 * Aegis 824 M1 (Q2 a/b), the pure half: a relayed mod server's network is `none` (no egress grant) or only its own mod
 * EgressProxy port (granted hosts); the env names the proxy only then; a desk mod's egress hosts come from its manifest.
 * The enforced half is test/mod-mcp-network-sandbox.test.ts (darwin, real sandbox-exec).
 */
import { describe, expect, it } from 'vitest';
import { modMcpNetworkSbpl, modMcpProfileSbpl } from '../src/platform/darwin/mod-mcp-sbpl.js';
import { FETCH_COURIER_MACH_SERVICES, helperDenySbpl, SbplError } from '../src/platform/darwin/session-sbpl.js';
import { buildModMcpPolicy, modMcpEnv, MOD_MCP_PROXY_ENV } from '../src/kernel/sandbox/mod-mcp.js';
import { modEgressHosts } from '../src/kernel/desk/mcp-passthrough.js';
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
