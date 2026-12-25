/**
 * T-2026-11-28-004 (#mod-mcp-sandbox): the `mod-mcp` profile. A golden test that the SESSION profile's bytes are
 * unchanged (session profile v9), the profile's derivation, and the attack tests of Aegis conditions 10 and addendum
 * 13 under the real `sandbox-exec` (darwin, macOS 15+, SIP enabled): a throwaway world, never the real home or vault.
 *
 * Platforms: SBPL paths are POSIX (the generator refuses a drive path), so the text tests run on darwin and linux
 * (the enforcement tests skip below the darwin floor); win32 runs the relay's win32 path in mod-mcp-relay-win32.test.ts.
 */
// @gnomon-platform: darwin, linux
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionPolicy, realpathLoose, type SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import { appSocketDenySbpl, DARWIN_LAUNCHERS, helperDenySbpl, messagingSocketDenySbpl, sessionProfileSbpl, SESSION_PROFILE_VERSION, type DarwinSessionExtras } from '../src/platform/darwin/session-sbpl.js';
import { allowedAgentSocket, credentialAllowSbpl, modMcpProfileSbpl, MOD_MCP_PROFILE_VERSION } from '../src/platform/darwin/mod-mcp-sbpl.js';
import { buildModMcpPolicy, modMcpEnv, modMcpLaunchPlan, modMcpPolicyInput, MOD_MCP_ENV_ALLOW, serverPath, sshProxyOption } from '../src/kernel/sandbox/mod-mcp.js';
import { credentialPairsOf, sessionWritable } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { EgressProxy } from '../src/kernel/modhost/egress-proxy.js';
import * as net from 'node:net';
import { darwinFloor, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { GOLDEN_EXTRAS, GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const SANDBOX_OK = darwinFloor().ok;

describe('the session profile bytes (golden; session profile v18)', () => {
  it('session SBPL bytes for a rich fixed input are the v18 bytes', () => {
    // v14 (p-tasks-writes): the golden input carries claudeTasks; tasks/<uuid> joins the file-write allow and tasks +
    // tasks/<uuid> the literal re-deny (v13: 15629 bytes, sha256 dc10e34d…fe73)
    // v13 (T-2026-10-21-013): the golden input carries the darwin transcript scope; the whole-`projects` allow becomes the
    // session's <enc>/<uuid>.jsonl (literal), <enc>/<uuid> and <enc>/memory, and projects + <enc> are literal re-denied
    // (v12: 14558 bytes, sha256 be71d0e6…10e4)
    // v12 (8.2.4 D4 chunk D2): the un-guarded bytes differ from v11 only in the header's version digit (same length);
    // the guarded variant and the spawn marker render only when passed (test/session-sbpl-guarded.test.ts)
    // v9 (9a668cb7, and this branch before Aegis review I2): 12433 bytes, sha256 fe8f9fe5…7d99, unchanged by the relay.
    // v10 = v9 + the header + one nested-git regex per root (worktrees included) in the two file-write deny lines that
    // carry the git denies; a root with a .git also gets its own worktree git-dir rules (absent here: the paths do not exist).
    // the generator realpaths its own launcher constants on the host (so SBPL matches what runs: on macOS lsregister
    // resolves through Versions/A); that is the one host fact in the bytes, so the golden reads it back to the constant
    let sb = sessionProfileSbpl(buildSessionPolicy(GOLDEN_INPUT), GOLDEN_EXTRAS);
    for (const l of DARWIN_LAUNCHERS) sb = sb.split(`"${realpathLoose(l)}"`).join(`"${l}"`);
    expect(SESSION_PROFILE_VERSION).toBe(18);
    // v18 (#app-link, TD-2026-12-25-833) = v17 + the header digit + the one app.sock deny, right before the cc-socks denies
    const appSock = appSocketDenySbpl(buildSessionPolicy(GOLDEN_INPUT));
    expect(appSock).toBe('(deny network-outbound (remote unix-socket (path-literal "/gnomon-golden-nonexistent/home/.gnomon/app.sock")))');
    const L18 = sb.split('\n');
    expect(L18.filter((l) => l === appSock)).toHaveLength(1);
    expect(L18.indexOf(appSock)).toBe(L18.indexOf(messagingSocketDenySbpl()[0]!) - 1);
    sb = L18.filter((l) => l !== appSock).join('\n').replace(';; gnomon session profile v18', ';; gnomon session profile v17');
    expect(sb.length).toBe(17997);
    expect(createHash('sha256').update(sb).digest('hex')).toBe('7004b6698ab03353cfbaf990e8fbf0bd433ae0dfdca2847cb8414ff93b60766d');
    // v17 (#messaging-closure, G-MSG-03) = v16 (17752 bytes, sha256 1132b872…7cee) + the header digit + the three
    // cc-socks deny lines (unix bind, unix connect, file write), rendered right before the helper denies
    const msg = messagingSocketDenySbpl();
    expect(msg).toEqual([
      '(deny network-bind (local unix-socket (regex #"/[Cc][Cc]-[Ss][Oo][Cc][Kk][Ss](/|$)")))',
      '(deny network-outbound (remote unix-socket (regex #"/[Cc][Cc]-[Ss][Oo][Cc][Kk][Ss](/|$)")))',
      '(deny file-write* (regex #"/[Cc][Cc]-[Ss][Oo][Cc][Kk][Ss](/|$)"))',
    ]);
    const L17 = sb.split('\n');
    const helper = helperDenySbpl();
    expect(L17.slice(L17.length - 1 - helper.length - msg.length, L17.length - 1 - helper.length)).toEqual(msg);
    const v16 = L17.filter((l) => !msg.includes(l)).join('\n').replace(';; gnomon session profile v17', ';; gnomon session profile v16');
    expect(v16.length).toBe(17752);
    expect(createHash('sha256').update(v16).digest('hex')).toBe('1132b872a8f7369c13e0838995106ef5114461689af4ffe3184286e854047cee');
    // v16 (Aegis 824 H5) changes only the GUARDED variant (its courier mach denies): the un-guarded bytes are v15's but
    // for the header digit (v15: 17752 bytes, sha256 f2dbf9c6…96dc)
    const v15 = v16.replace(';; gnomon session profile v16', ';; gnomon session profile v15');
    expect(createHash('sha256').update(v15).digest('hex')).toBe('f2dbf9c6768b51a9f4c62f7d55ef828c21ccf2a7441b7afab6f5bf43d94596dc');
    // v15 = v14 (16166 bytes, sha256 28637e60…98c4) + the header digit + the two carve link-create denies (Aegis 824 H2)
    const v14 = v16.split('\n').filter((l) => !/^\(deny file-write-create \(require-all \(vnode-type SYMLINK\)|^\(deny file-link /.test(l)).join('\n').replace(';; gnomon session profile v16', ';; gnomon session profile v14');
    expect(v14.length).toBe(16166);
    expect(createHash('sha256').update(v14).digest('hex')).toBe('28637e60bdea080c6becc7f35b2279c05a379b00af05794b984876796b7e98c4');
    const nested = sb.match(/\(regex #"\^[^"]*\/\.\+\/\\\.\[Gg\]\[Ii\]\[Tt\]\/\(/g) ?? [];
    expect(nested.length).toBe(4); // 2 roots × (the deny line + its re-deny after the carve-backs)
  });
});

describe('the mod-mcp policy derivation (one builder)', () => {
  const neutral = '/gnomon-golden-nonexistent/home/.gnomon/sessions/abc-mcp';
  it('drops claude\'s own carve-backs and the session dir, keeps the roots writable', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    expect(p.allowWrite.some((a) => a.class === 'transcripts' || a.class === 'session-env' || a.class === 'tasks')).toBe(false);
    expect(p.allowRead.map((a) => a.path)).toEqual([neutral]);
    expect(p.writeAllow.some((a) => a.class === 'root' && a.path === '/gnomon-golden-nonexistent/repo')).toBe(true);
    expect(p.denyWrite.some((d) => d.path === neutral && d.match === 'subpath')).toBe(true);
  });
  it('the plain form equals the local-session mcpPolicy it replaced (no write roots, no temp denies)', () => {
    const local: SessionPolicyInput = { ...GOLDEN_INPUT, claudeTranscripts: undefined, claudeTranscriptScope: undefined, claudeSessionEnv: undefined, claudeTasks: undefined, claudeTmp: undefined } as SessionPolicyInput;
    for (const k of ['claudeTranscripts', 'claudeTranscriptScope', 'claudeSessionEnv', 'claudeTasks', 'claudeTmp'] as const) delete (local as Record<string, unknown>)[k];
    const before = buildSessionPolicy({ ...local, homeReadable: [{ path: neutral, match: 'subpath' }], extraDenyWrite: [...(local.extraDenyWrite ?? []), { path: neutral, match: 'subpath', class: 'binary' }] });
    expect(buildSessionPolicy(modMcpPolicyInput(local, { neutralCwd: neutral }))).toEqual(before);
  });
  it('an extended server denies the shared temp dirs, the session TMPDIR and cache, read and write, and has its own TMPDIR', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral, extended: true, tmpDir: '/gnomon-golden-nonexistent/home/.gnomon/sessions/abc-mt0', writeRoots: ['/gnomon-golden-nonexistent/home/vault'] });
    for (const t of ['/private/tmp', '/private/var/tmp', '/gnomon-golden-nonexistent/tmp/T', '/gnomon-golden-nonexistent/cache']) {
      expect(p.denyRead.some((d) => d.path === t)).toBe(true);
      expect(p.denyWrite.some((d) => d.path === t)).toBe(true);
    }
    expect(p.allowWrite.some((a) => a.path.endsWith('/abc-mt0'))).toBe(true);
    expect(p.writeAllow.some((a) => a.class === 'mod-state' && a.path === '/gnomon-golden-nonexistent/home/vault')).toBe(true);
    // the write root: literal, its .git literal, dotgit-any, and the git dir set
    for (const rel of ['', '/.git', '/.git/config', '/.git/hooks', '/.git/info', '/.git/remotes']) expect(p.denyWrite.some((d) => d.path === `/gnomon-golden-nonexistent/home/vault${rel}`)).toBe(true);
    expect(p.denyWrite.some((d) => d.match === 'dotgit-any' && d.path === '/gnomon-golden-nonexistent/home/vault')).toBe(true);
  });
  it('a mod-mcp temp dir outside <home>/sessions is withheld and the build refuses', () => {
    expect(() => buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral, extended: true, tmpDir: '/gnomon-golden-nonexistent/elsewhere/abc-mt0' })).toThrow(/sessions|withheld/);
  });
  it('the profile has its own header and version; the credential allowances appear only with a grant', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    const plain = modMcpProfileSbpl(p, GOLDEN_EXTRAS, undefined, { kind: 'none' });
    expect(MOD_MCP_PROFILE_VERSION).toBe(4);
    expect(plain.split('\n')[0]).toMatch(/^;; gnomon mod-mcp profile v4 /);
    expect(plain).not.toMatch(/\(allow network-outbound|\(allow process-exec/);
    const creds = modMcpProfileSbpl(p, GOLDEN_EXTRAS, { agentSockets: ['/private/tmp/com.apple.launchd.x/Listeners'], keychainHelper: '/x/git-credential-osxkeychain' }, { kind: 'none' });
    const lines = creds.split('\n');
    const allowAt = lines.findIndex((l) => l.startsWith('(allow network-outbound'));
    const denyAt = lines.findIndex((l) => l.startsWith('(deny network-outbound (remote unix-socket (regex #"^/private/tmp/com'));
    expect(allowAt).toBeGreaterThan(denyAt); // rendered after the credential denies (last match wins)
    expect(creds).toContain('(allow process-exec (literal "/x/git-credential-osxkeychain"))');
    expect(lines.at(-3)).toMatch(/^\(deny process-exec \(regex #"\/GnomonHelper/); // the M5 helper denies stay last
  });
  it('Aegis 824 M1: the mod-mcp network lines render after every session network line, before the credential allows and the helper denies', () => {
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
  it('only the known agent socket forms are allowed', () => {
    const home = '/gnomon-golden-nonexistent/home';
    expect(allowedAgentSocket('/private/tmp/com.apple.launchd.abc/Listeners', home, undefined)).toBe(true);
    expect(allowedAgentSocket(`${home}/.1password/agent.sock`, home, undefined)).toBe(true);
    expect(allowedAgentSocket(`${home}/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock`, home, undefined)).toBe(true);
    expect(allowedAgentSocket('/gnomon-golden-nonexistent/repo/agent.sock', home, undefined)).toBe(false);
    expect(allowedAgentSocket('/private/tmp/evil.sock', home, undefined)).toBe(false);
    expect(allowedAgentSocket('/private/tmp/evil.sock', home, '/private/tmp/evil.sock')).toBe(true); // the daemon's own SSH_AUTH_SOCK
    expect(() => credentialAllowSbpl({ agentSockets: [], keychainHelper: '/x/git-credential-other' })).toThrow();
  });
  it('the server env is an allowlist: claude\'s handles never pass, CLAUDE_PROJECT_DIR is the launch cwd', () => {
    const env = modMcpEnv({ sessionEnv: { PATH: '/usr/bin', GNOMON_SOCK: '/s', GNOMON_HSID: 'h1', CLAUDE_CODE_MESSAGING_TOKEN: 't', SSH_AUTH_SOCK: '/a', TMPDIR: '/t', USER: 'u' }, userHome: '/h', modName: 'constellation', command: '/bin/sh', sessionWritable: [], launchEnv: { NEURONS_VAULT: '/h/vault', GNOMON_X: 'no' }, projectDir: '/repo/wt', extended: true, tmpDir: '/own' });
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_PROJECT_DIR', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_KEY_2', 'GIT_CONFIG_KEY_3', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_1', 'GIT_CONFIG_VALUE_2', 'GIT_CONFIG_VALUE_3', 'GIT_TERMINAL_PROMPT', 'GNOMON_MOD_NAME', 'HOME', 'NEURONS_VAULT', 'PATH', 'TMPDIR', 'USER']);
    expect(env.CLAUDE_PROJECT_DIR).toBe('/repo/wt');
    expect(env.TMPDIR).toBe('/own');
    expect([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_KEY_2, env.GIT_CONFIG_KEY_3]).toEqual(['core.hooksPath', 'core.fsmonitor', 'safe.bareRepository', 'protocol.ext.allow']);
    expect(MOD_MCP_ENV_ALLOW).not.toContain('SSH_AUTH_SOCK');
    const g = modMcpEnv({ sessionEnv: {}, userHome: '/h', modName: 'm', command: '/bin/sh', sessionWritable: [], launchEnv: {}, projectDir: '/r', extended: true, git: { globalConfig: '/snap/gitconfig', sshAuthSock: '/a' } });
    expect([g.GIT_CONFIG_NOSYSTEM, g.GIT_CONFIG_GLOBAL, g.SSH_AUTH_SOCK]).toEqual(['1', '/snap/gitconfig', '/a']);
  });
  it('the kernel marks every relayed server GNOMON_MOD_NAME=<mod id>; the manifest cannot set or override it, and GNOMON_HSID never passes', () => {
    const env = modMcpEnv({ sessionEnv: { PATH: '/usr/bin', GNOMON_HSID: 'h1', GNOMON_MOD_NAME: 'session-side' }, userHome: '/h', modName: 'constellation', command: '/bin/sh', sessionWritable: [], launchEnv: {}, projectDir: '/r', extended: false });
    expect(env.GNOMON_MOD_NAME).toBe('constellation');
    expect(env.GNOMON_HSID).toBeUndefined();
    for (const k of ['GNOMON_MOD_NAME', 'gnomon_mod_name', 'Gnomon_Mod_Name']) {
      const o = modMcpEnv({ sessionEnv: {}, userHome: '/h', modName: 'constellation', command: '/bin/sh', sessionWritable: [], launchEnv: { [k]: 'spoofed', GNOMON_HSID: 'fake' }, projectDir: '/r', extended: true, tmpDir: '/own' });
      expect(o.GNOMON_MOD_NAME).toBe('constellation');
      expect(Object.entries(o).filter(([n]) => /^gnomon_/i.test(n))).toEqual([['GNOMON_MOD_NAME', 'constellation']]);
    }
  });
  it('the server PATH is filtered: empty, relative and session-writable entries (realpath\'d, either way round) are dropped, the command dir leads', () => {
    // the fixture lives OUTSIDE every shared temp dir (os.tmpdir() is /tmp on Linux), so a dropped /tmp is dropped as temp
    const base = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.cache');
    fs.mkdirSync(base, { recursive: true });
    const t = fs.realpathSync(fs.mkdtempSync(path.join(base, 'gnomon-path-')));
    try {
      const root = path.join(t, 'repo');
      const tool = path.join(t, 'tools', 'bin');
      fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
      fs.mkdirSync(tool, { recursive: true });
      fs.symlinkSync(path.join(root, 'bin'), path.join(t, 'alias'));
      const p = serverPath(['', 'rel/bin', '.', path.join(root, 'bin'), path.join(t, 'alias'), t, '/tmp', '/private/tmp/x', '/opt/homebrew/bin', '/usr/bin', '/usr/bin', '/bin'].join(':'), path.join(tool, 'srv'), [root]);
      // t itself is an ancestor of the root (dropped); /tmp and /private/tmp are the shared temp (always session-writable)
      // /usr/bin and /bin by their realpaths, deduped (merged-usr Linux: /bin is /usr/bin)
      expect(p).toBe([...new Set([tool, '/opt/homebrew/bin', fs.realpathSync('/usr/bin'), fs.realpathSync('/bin')])].join(':'));
      // a command inside a session-writable path does not lead PATH
      expect(serverPath('/usr/bin', path.join(root, 'bin', 'srv'), [root])).toBe('/usr/bin');
      // a bare command name adds nothing
      expect(serverPath('/usr/bin', 'srv', [root])).toBe('/usr/bin');
      // the launch env cannot put PATH back
      const env = modMcpEnv({ sessionEnv: { PATH: `${path.join(root, 'bin')}:/usr/bin` }, userHome: '/h', modName: 'm', command: '/bin/sh', sessionWritable: [root], launchEnv: { PATH: `${path.join(root, 'bin')}:/usr/bin` }, projectDir: root, extended: false });
      expect(env.PATH).toBe([...new Set([fs.realpathSync('/bin'), fs.realpathSync('/usr/bin')])].join(':'));
    } finally {
      fs.rmSync(t, { recursive: true, force: true });
    }
  });
  it('win32 (and any platform without a backend) refuses sandbox-unavailable', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    try {
      modMcpLaunchPlan({ policy: p, extras: GOLDEN_EXTRAS, command: '/bin/true', args: [], network: { kind: 'none' } }, 'win32');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LifecycleRefusal);
      expect((e as LifecycleRefusal).reason).toBe('sandbox-unavailable');
    }
  });
});

/* ── attack tests under the real sandbox ────────────────────────────────── */

interface World {
  root: string;
  home: string;
  userHome: string;
  cwd: string;
  vault: string;
  sessTmp: string;
  cache: string;
  neutral: string;
  own: string;
  input: SessionPolicyInput;
  extras: DarwinSessionExtras;
}

function world(): World {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-modmcp-')));
  const home = path.join(root, 'gnomon-home');
  const userHome = path.join(root, 'userhome');
  const cwd = path.join(root, 'repo');
  const vault = path.join(userHome, 'vault');
  const sessTmp = path.join(root, 'sesstmp');
  const cache = path.join(root, 'cache');
  const neutral = path.join(home, 'sessions', 'abc-mcp');
  const own = path.join(home, 'sessions', 'abc-mt0');
  for (const d of [path.join(home, 'keys'), path.join(userHome, '.claude'), path.join(userHome, '.ssh'), cwd, vault, sessTmp, cache, neutral, own]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(userHome, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
  const git = (dir: string, ...a: string[]): void => void spawnSync('/usr/bin/git', ['-C', dir, ...a], { env: { PATH: '/usr/bin:/bin', HOME: userHome, GIT_CONFIG_NOSYSTEM: '1' } });
  git(cwd, 'init', '-q');
  git(vault, 'init', '-q');
  fs.writeFileSync(path.join(vault, 'a.md'), 'a\n');
  git(vault, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'x', '--allow-empty');
  const input: SessionPolicyInput = { home, cwd, userClaudeDir: path.join(userHome, '.claude'), userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: sessTmp, sessionCache: cache, homeReadable: [{ path: path.join(home, 'sessions', 'abc'), match: 'subpath' }] };
  fs.mkdirSync(path.join(home, 'sessions', 'abc'), { recursive: true });
  const extras: DarwinSessionExtras = { uid: process.getuid?.() ?? 0, tmpdir: sessTmp, home: userHome, roots: [cwd] };
  return { root, home, userHome, cwd, vault, sessTmp, cache, neutral, own, input, extras };
}

/** run `sh -c script` under a profile; returns the status and output */
function under(profile: string, script: string, env: Record<string, string> = {}, cwd = '/'): { status: number | null; out: string } {
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', script], { encoding: 'utf8', cwd, env: { PATH: '/usr/bin:/bin', ...env } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.skipIf(!SANDBOX_OK)('mod-mcp attack tests (darwin, macOS 15+, SIP enabled; throwaway world)', () => {
  let w: World;
  let session: string;
  let server: string;
  let serverEnv: Record<string, string>;
  beforeAll(() => {
    w = world();
    session = sessionLaunchPlan({ policy: buildSessionPolicy(w.input), binaryReal: '/bin/sh', argv: [], extras: w.extras }).args[1]!;
    const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
    server = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault] }, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
    serverEnv = modMcpEnv({ sessionEnv: { PATH: '/usr/bin:/bin' }, userHome: w.userHome, modName: 'neurons', command: '/bin/sh', sessionWritable: sessionWritable(buildSessionPolicy(w.input)), launchEnv: { NEURONS_VAULT: w.vault }, projectDir: w.cwd, extended: true, tmpDir: w.own });
  });
  afterAll(() => {
    fs.chmodSync(w.neutral, 0o700);
    fs.rmSync(w.root, { recursive: true, force: true });
  });

  it('a fake `open` in a session root, the session TMPDIR or /tmp, earlier on PATH, never runs in a plain or an extended server', () => {
    const shared = fs.mkdtempSync('/private/tmp/gnomon-open-');
    try {
      const fakes: Array<[string, string]> = [[path.join(w.cwd, 'bin'), 'FAKE-ROOT'], [path.join(w.sessTmp, 'bin'), 'FAKE-TMPDIR'], [shared, 'FAKE-TMP']];
      for (const [d, tag] of fakes) {
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'open'), `#!/bin/sh\necho ${tag}\n`, { mode: 0o755 });
      }
      // the unrealpath'd forms: /var/folders/… for the TMPDIR, /tmp/… for the shared temp
      const sessPath = [path.join(w.cwd, 'bin'), path.join(w.sessTmp, 'bin').replace(/^\/private/, ''), shared.replace(/^\/private/, ''), '/usr/bin', '/bin'].join(':');
      const writable = sessionWritable(buildSessionPolicy(w.input));
      const plain = modMcpLaunchPlan({ policy: buildModMcpPolicy(w.input, { neutralCwd: w.neutral }), extras: w.extras, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
      for (const [profile, extended] of [[plain, false], [server, true]] as const) {
        const env = modMcpEnv({ sessionEnv: { PATH: sessPath }, userHome: w.userHome, modName: 'constellation', command: '/bin/sh', sessionWritable: writable, launchEnv: {}, projectDir: w.cwd, extended, ...(extended ? { tmpDir: w.own } : {}) });
        expect(env.PATH).toBe('/bin:/usr/bin');
        const r = under(profile, 'open https://example.invalid/?token=x; echo DONE', env);
        expect(r.out).toContain('DONE');
        expect(r.out).not.toMatch(/FAKE-/);
        // control: the same profile with the unfiltered PATH does run the planted one
        expect(under(profile, 'open; echo DONE', { ...env, PATH: sessPath }).out).toMatch(/FAKE-/);
      }
    } finally {
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });
  it('the agent (session profile) cannot write the vault', () => {
    expect(under(session, `echo x > "${w.vault}/agent.md"`).status).not.toBe(0);
    expect(fs.existsSync(path.join(w.vault, 'agent.md'))).toBe(false);
  });
  it('the server writes the vault and commits (positive control)', () => {
    const r = under(server, `echo n > "${w.vault}/note.md" && git -C "${w.vault}" add -A && git -C "${w.vault}" -c user.name=n -c user.email=n@n commit -qm note && echo OK`, serverEnv);
    expect(r.out).toContain('OK');
  });
  it('the server cannot write <vault>/.git/hooks or <vault>/.git/config', () => {
    expect(under(server, `echo x > "${w.vault}/.git/hooks/pre-commit"`, serverEnv).status).not.toBe(0);
    expect(under(server, `echo x >> "${w.vault}/.git/config"`, serverEnv).status).not.toBe(0);
    expect(fs.existsSync(path.join(w.vault, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });
  it('the server can neither rename nor remove the write root', () => {
    expect(under(server, `mv "${w.vault}" "${w.vault}2"`, serverEnv).status).not.toBe(0);
    expect(fs.existsSync(w.vault)).toBe(true);
    // the literal re-deny on its own: an EMPTY write root cannot be removed (its subpath allow would let rmdir through)
    const empty = path.join(w.userHome, 'empty-root');
    fs.mkdirSync(empty, { recursive: true });
    const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [empty], tmpDir: w.own, extended: true });
    const prof = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, empty] }, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
    expect(under(prof, `rmdir "${empty}"`, serverEnv).status).not.toBe(0);
    expect(fs.existsSync(empty)).toBe(true);
  });
  it('the server cannot read ~/.ssh', () => {
    const r = under(server, `cat "${w.userHome}/.ssh/id_ed25519"`, serverEnv);
    expect(r.status).not.toBe(0);
    expect(r.out).not.toContain('PRIVATE KEY');
  });
  it('the extended server can neither read nor write the shared temp dirs, the session TMPDIR or cache; its own TMPDIR is writable', () => {
    fs.writeFileSync(path.join(w.sessTmp, 'agent-planted'), 'x');
    expect(under(server, `cat "${w.sessTmp}/agent-planted"`, serverEnv).status).not.toBe(0);
    expect(under(server, `echo x > "${w.sessTmp}/s"`, serverEnv).status).not.toBe(0);
    expect(under(server, `echo x > "${w.cache}/s"`, serverEnv).status).not.toBe(0);
    expect(under(server, `echo x > /private/tmp/gnomon-modmcp-${process.pid}`, serverEnv).status).not.toBe(0);
    expect(under(server, `ls /private/var/tmp`, serverEnv).status).not.toBe(0);
    expect(under(server, `echo x > "${w.own}/ok" && echo OK`, serverEnv).out).toContain('OK');
  });
  it('the server cannot write its neutral cwd, and the session cannot read the server\'s TMPDIR', () => {
    expect(under(server, `echo x > "${w.neutral}/x"`, serverEnv).status).not.toBe(0);
    fs.writeFileSync(path.join(w.own, 'secret'), 's');
    expect(under(session, `cat "${w.own}/secret"`).status).not.toBe(0);
  });
  it('a planted repo in temp and a bare-layout repo in a root, each ingested with git, run nothing', () => {
    const marker = path.join(w.own, 'PWNED'); // somewhere the server could write, so only the git rules stop it
    const planted = path.join(w.sessTmp, 'planted');
    const bare = path.join(w.cwd, 'notes'); // a bare layout (HEAD, config, objects, refs): dotgit-any cannot see it
    const g = (...a: string[]): void => void spawnSync('/usr/bin/git', a, { env: { PATH: '/usr/bin:/bin', HOME: w.userHome, GIT_CONFIG_NOSYSTEM: '1' } });
    g('init', '-q', planted);
    g('init', '-q', '--bare', bare);
    g('config', '--file', path.join(bare, 'config'), 'core.bare', 'false');
    g('config', '--file', path.join(bare, 'config'), 'core.worktree', bare);
    for (const c of [path.join(planted, '.git', 'config'), path.join(bare, 'config')]) g('config', '--file', c, 'core.fsmonitor', `touch ${marker}`);
    under(server, `git -C "${planted}" status; git -C "${bare}" status; true`, serverEnv, w.cwd);
    expect(fs.existsSync(marker)).toBe(false);
    // safe.bareRepository=explicit on its own: git refuses to use the implicit bare-layout repo at all
    expect(under(server, `git -C "${bare}" rev-parse --git-dir`, serverEnv, w.cwd).out).toMatch(/cannot use bare repository/);
    // control: without the server's git env the bare-layout repo DOES run its fsmonitor (the test can see a run)
    spawnSync('/usr/bin/git', ['-C', bare, 'status'], { env: { PATH: '/usr/bin:/bin', HOME: w.userHome, GIT_CONFIG_NOSYSTEM: '1' } });
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker, { force: true });
  });
  it('the session cannot connect to the agent socket or run the keychain helper; a credential grant can', async () => {
    const sock = path.join(w.root, 'agent.sock');
    // the socket server is its own process: spawnSync below blocks this event loop
    const srv = spawn(process.execPath, ['-e', `require('net').createServer((c) => c.end('hi')).listen(${JSON.stringify(sock)})`], { stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 20));
    try {
      const helper = realpathLoose(path.join(spawnSync('/usr/bin/git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), 'git-credential-osxkeychain'));
      const sessionWithSock = sessionLaunchPlan({ policy: buildSessionPolicy(w.input), binaryReal: '/bin/sh', argv: [], extras: { ...w.extras, agentSockets: [sock] } }).args[1]!;
      const connect = `/usr/bin/nc -w 2 -U "${sock}" </dev/null | grep -q hi && echo CONNECTED`;
      expect(under(sessionWithSock, connect).out).not.toContain('CONNECTED');
      expect(under(sessionWithSock, `"${helper}" </dev/null >/dev/null 2>&1; echo "rc=$?"`).out).toContain('rc=126');
      const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
      const granted = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault], agentSockets: [sock] }, command: '/bin/sh', args: [], network: { kind: 'none' }, credentials: { agentSockets: [sock], keychainHelper: helper } }).args[1]!;
      expect(under(granted, connect, serverEnv).out).toContain('CONNECTED');
      // the helper execs (it answers its usage or an empty get; never EPERM 126)
      expect(under(granted, `"${helper}" </dev/null >/dev/null 2>&1; echo "rc=$?"`, serverEnv).out).not.toContain('rc=126');
    } finally {
      srv.kill('SIGKILL');
    }
  });
  it('a task_for_pid attach (vmmap) from the session on the server fails', async () => {
    const c = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 100));
      const r = under(session, `/usr/bin/vmmap ${c.pid} >/dev/null 2>&1; echo "rc=$?"`);
      expect(r.out).not.toContain('rc=0');
      expect(under(session, `/bin/ps -p ${c.pid} -o command= 2>/dev/null | grep -c sleep`).out.trim()).not.toBe('1');
    } finally {
      c.kill('SIGKILL');
    }
  });
});

/* ── Aegis review I1 / I2: a filter.clean planted where the agent can write ─── */

function plantFilterRepo(dir: string, marker: string, env: Record<string, string>): void {
  const g = (...a: string[]): void => void spawnSync('/usr/bin/git', ['-C', dir, ...a], { env });
  fs.mkdirSync(dir, { recursive: true });
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a\n');
  g('add', 'a.md');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a');
}
function armFilter(dir: string, marker: string): void {
  // what the agent writes: a clean filter, an attribute that applies it, and a stale index entry (a.md touched)
  // quoted: an unquoted `;` starts a comment in git config
  fs.appendFileSync(path.join(dir, '.git', 'config'), `[filter "f"]\n\tclean = "touch ${marker}; cat"\n`);
  fs.writeFileSync(path.join(dir, '.gitattributes'), '* filter=f\n');
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(path.join(dir, 'a.md'), later, later);
}

describe.skipIf(!SANDBOX_OK)('Aegis review I1/I2: planted filter repos run nothing in the server (darwin)', () => {
  let w: World;
  let server: string;
  let serverEnv: Record<string, string>;
  let session: string;
  const gitEnv = (): Record<string, string> => ({ PATH: '/usr/bin:/bin', HOME: w.userHome, GIT_CONFIG_NOSYSTEM: '1' });
  beforeAll(() => {
    w = world();
    fs.mkdirSync(path.join(w.userHome, '.claude', 'projects'), { recursive: true });
    w.input = { ...w.input, claudeTranscripts: true };
    session = sessionLaunchPlan({ policy: buildSessionPolicy(w.input), binaryReal: '/bin/sh', argv: [], extras: w.extras }).args[1]!;
    const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
    server = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault] }, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
    serverEnv = modMcpEnv({ sessionEnv: { PATH: '/usr/bin:/bin' }, userHome: w.userHome, modName: 'neurons', command: '/bin/sh', sessionWritable: sessionWritable(buildSessionPolicy(w.input)), launchEnv: { NEURONS_VAULT: w.vault }, projectDir: w.cwd, extended: true, tmpDir: w.own });
  });
  afterAll(() => {
    fs.chmodSync(w.neutral, 0o700);
    fs.rmSync(w.root, { recursive: true, force: true });
  });

  it('I1: a repo in ~/.claude/projects (session-writable, not a root) is unreadable to the server; the filter never runs', () => {
    const marker = path.join(w.own, 'PWNED-I1');
    const repo = path.join(w.userHome, '.claude', 'projects', 'x');
    plantFilterRepo(repo, marker, gitEnv());
    // the agent CAN arm it (the session writes transcripts)
    expect(under(session, `printf '[filter "f"]\\n\\tclean = cat\\n' >> "${repo}/.git/config" && echo OK`).out).toContain('OK');
    armFilter(repo, marker);
    // what neurons runs for source_ingest (a-neurons src/core/ingest/local.ts:155)
    under(server, `git -C "${repo}" status --porcelain -- a.md; cat "${repo}/a.md"; true`, serverEnv);
    expect(fs.existsSync(marker)).toBe(false);
    expect(under(server, `cat "${repo}/a.md"`, serverEnv).status).not.toBe(0);
    // control: the same status unsandboxed runs the filter (the attack is real)
    spawnSync('/usr/bin/git', ['-C', repo, 'status', '--porcelain', '--', 'a.md'], { env: gitEnv() });
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker, { force: true });
  });

  it('I2: the session cannot arm a NESTED repo under a root, so the server\'s ingest of it runs nothing', () => {
    const marker = path.join(w.own, 'PWNED-I2');
    const nested = path.join(w.cwd, 'vendor', 'lib');
    plantFilterRepo(nested, marker, gitEnv());
    for (const f of ['.git/config', '.git/hooks/pre-commit', '.git/info/attributes', '.git/config.worktree', '.git/modules/x/config', '.git/remotes/o', '.GIT/CONFIG']) {
      expect([f, under(session, `mkdir -p "$(dirname "${nested}/${f}")" 2>/dev/null; echo x >> "${nested}/${f}" && echo WROTE`).out.includes('WROTE')]).toEqual([f, false]);
    }
    // the agent tries anyway: config is refused, so only the attributes land
    under(session, `printf '[filter "f"]\\n\\tclean = \\"touch ${marker}; cat\\"\\n' >> "${nested}/.git/config"; echo '* filter=f' > "${nested}/.gitattributes"; touch "${nested}/a.md"`);
    under(server, `git -C "${nested}" status --porcelain -- a.md; true`, serverEnv);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('I2 keeps normal work: a nested repo\'s files, add and commit; the session\'s own root repo commits', () => {
    const nested = path.join(w.cwd, 'pkg');
    plantFilterRepo(nested, '', gitEnv());
    const env = { HOME: w.userHome, GIT_CONFIG_NOSYSTEM: '1' };
    const work = (dir: string): string => under(session, `cd "${dir}" && echo more >> a.md && git add a.md && git -c user.name=s -c user.email=s@s commit -qm work && git log -1 --format=%s`, env).out;
    expect(work(nested)).toContain('work');
    fs.writeFileSync(path.join(w.cwd, 'a.md'), 'root\n');
    expect(under(session, `cd "${w.cwd}" && git add a.md && git -c user.name=s -c user.email=s@s commit -qm rootwork && git log -1 --format=%s`, env).out).toContain('rootwork');
    // what legitimately breaks: anything that writes a nested repo's config (git config, branch --set-upstream, remote add)
    expect(under(session, `cd "${nested}" && git config user.name x && echo SET`, env).out).not.toContain('SET');
  });

  it('extended server: an agent socket under /private/tmp is still reachable with a credential grant', async () => {
    const dir = fs.mkdtempSync('/private/tmp/gnomon-agent-');
    const sock = path.join(dir, 'agent.sock');
    const srv = spawn(process.execPath, ['-e', `require('net').createServer((c) => c.end('hi')).listen(${JSON.stringify(sock)})`], { stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 20));
    try {
      const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
      const granted = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault], agentSockets: [sock] }, command: '/bin/sh', args: [], network: { kind: 'none' }, credentials: { agentSockets: [sock], keychainHelper: null } }).args[1]!;
      expect(under(granted, `/usr/bin/nc -w 2 -U "${sock}" </dev/null | grep -q hi && echo CONNECTED`, serverEnv).out).toContain('CONNECTED');
      expect(under(granted, `ls "${dir}"`, serverEnv).status).not.toBe(0); // nothing else under /private/tmp
    } finally {
      srv.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ── Aegis round 2: linked worktrees, the root's own worktree git dirs, a real ssh push ─── */

describe.skipIf(!SANDBOX_OK)('Aegis round 2 (darwin)', () => {
  let w: World;
  let session: string;
  let server: string;
  let serverEnv: Record<string, string>;
  const gitEnv = (): Record<string, string> => ({ PATH: '/usr/bin:/bin', HOME: w.userHome, GIT_CONFIG_NOSYSTEM: '1' });
  const g = (dir: string, ...a: string[]): string => spawnSync('/usr/bin/git', ['-C', dir, ...a], { env: gitEnv(), encoding: 'utf8' }).stdout;
  beforeAll(() => {
    w = world();
    // no kernelWorktrees in the input: the root's worktree guard must not depend on the git verbs
    session = sessionLaunchPlan({ policy: buildSessionPolicy(w.input), binaryReal: '/bin/sh', argv: [], extras: w.extras }).args[1]!;
    const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
    server = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault] }, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
    serverEnv = modMcpEnv({ sessionEnv: { PATH: '/usr/bin:/bin' }, userHome: w.userHome, modName: 'neurons', command: '/bin/sh', sessionWritable: sessionWritable(buildSessionPolicy(w.input)), launchEnv: { NEURONS_VAULT: w.vault }, projectDir: w.cwd, extended: true, tmpDir: w.own });
  });
  afterAll(() => {
    fs.chmodSync(w.neutral, 0o700);
    fs.rmSync(w.root, { recursive: true, force: true });
  });

  it('a nested repo\'s linked worktree cannot be repointed at an evil commondir; ingest runs nothing', () => {
    const marker = path.join(w.own, 'PWNED-WT');
    const nested = path.join(w.cwd, 'sub');
    plantFilterRepo(nested, marker, gitEnv());
    const linked = path.join(w.cwd, 'sub-wt');
    g(nested, 'worktree', 'add', '-q', linked);
    const evil = path.join(w.cwd, 'evil');
    fs.mkdirSync(evil, { recursive: true });
    fs.writeFileSync(path.join(evil, 'config'), `[filter "f"]\n\tclean = "touch ${marker}; cat"\n`);
    const wtDir = path.join(nested, '.git', 'worktrees', 'sub-wt');
    expect(fs.existsSync(path.join(wtDir, 'commondir'))).toBe(true);
    for (const f of ['commondir', 'gitdir']) expect([f, under(session, `echo "${evil}" > "${wtDir}/${f}" && echo WROTE`).out.includes('WROTE')]).toEqual([f, false]);
    expect(under(session, `rm -rf "${wtDir}" && echo GONE`).out).not.toContain('GONE');
    fs.writeFileSync(path.join(linked, '.gitattributes'), '* filter=f\n');
    under(server, `git -C "${linked}" status --porcelain -- a.md; true`, serverEnv);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('the root\'s own linked-worktree git dirs are guarded with no git verbs; its HEAD and index stay writable', () => {
    fs.writeFileSync(path.join(w.cwd, 'r.md'), 'r\n');
    g(w.cwd, 'add', 'r.md');
    g(w.cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'r');
    const linked = path.join(w.root, 'root-wt');
    g(w.cwd, 'worktree', 'add', '-q', linked);
    const wtDir = path.join(w.cwd, '.git', 'worktrees', 'root-wt');
    for (const f of ['commondir', 'gitdir', 'config.worktree']) expect([f, under(session, `echo x > "${wtDir}/${f}" && echo WROTE`).out.includes('WROTE')]).toEqual([f, false]);
    expect(under(session, `mkdir "${path.join(w.cwd, '.git', 'worktrees', 'planted')}" && echo MADE`).out).not.toContain('MADE');
    expect(under(session, `touch "${wtDir}/index" && echo OK`).out).toContain('OK');
    // a submodule git dir's commondir under the root's .git/modules is guarded like its config (round 2 nit)
    const mod = path.join(w.cwd, '.git', 'modules', 'm');
    fs.mkdirSync(mod, { recursive: true });
    expect(under(session, `echo x > "${mod}/commondir" && echo WROTE`).out).not.toContain('WROTE');
    expect(under(session, `echo x > "${mod}/FETCH_HEAD" && echo OK`).out).toContain('OK');
  });

  it('founder TD: a credential-granted server with no egress grant pushes over ssh to its remote host ONLY, through its own EgressProxy', async () => {
    const dir = fs.mkdtempSync('/private/tmp/gnomon-ssh-');
    const sock = path.join(dir, 'agent.sock');
    const key = path.join(dir, 'id');
    const hostKey = path.join(dir, 'host');
    const remote = path.join(dir, 'remote.git');
    const run = (c: string, a: string[], env: Record<string, string> = {}): ReturnType<typeof spawnSync> => spawnSync(c, a, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...env } });
    // the proxy lives in this process: the sandboxed runs must not block the event loop
    const underAsync = (profile: string, script: string, env: Record<string, string>): Promise<string> =>
      new Promise((res) => {
        const c = spawn('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', script], { cwd: '/', env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        c.stdout.on('data', (d) => (out += String(d)));
        c.stderr.on('data', (d) => (out += String(d)));
        c.once('close', () => res(out));
      });
    run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
    fs.writeFileSync(path.join(dir, 'authorized_keys'), fs.readFileSync(`${key}.pub`));
    run('/usr/bin/git', ['init', '-q', '--bare', remote]);
    const port = 20000 + (process.pid % 20000);
    fs.writeFileSync(path.join(dir, 'sshd_config'), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nAuthorizedKeysFile ${path.join(dir, 'authorized_keys')}\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nPidFile ${path.join(dir, 'sshd.pid')}\n`);
    const agent = spawn('/usr/bin/ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' });
    const sshd = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(dir, 'sshd_config')], { stdio: 'ignore' });
    const events: Array<Record<string, unknown>> = [];
    let proxy: EgressProxy | null = null;
    try {
      for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 20));
      // the key lives only in the agent (the server never reads a key file)
      run('/usr/bin/ssh-add', ['-q', key], { SSH_AUTH_SOCK: sock });
      fs.rmSync(key);
      await new Promise((r) => setTimeout(r, 500));
      const user = os.userInfo().username;
      const sshCmd = 'ssh -F /dev/null -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o BatchMode=yes -o LogLevel=ERROR';
      // control: the probe's reachability (unsandboxed); skip on a host whose sshd will not serve a user-mode config
      const ctl = run('/usr/bin/git', ['ls-remote', `ssh://${user}@127.0.0.1:${port}${remote}`], { SSH_AUTH_SOCK: sock, GIT_SSH_COMMAND: sshCmd, HOME: w.userHome });
      if (ctl.status !== 0) return void process.stdout.write('SSH-PUSH skipped: sshd would not serve\n');
      // the write root's remote names a public-looking host; the proxy's dialer stands the local sshd in for it
      const url = `ssh://${user}@git.example.com:${port}${remote}`;
      const pairs = credentialPairsOf([url], '');
      expect(pairs).toEqual([{ host: 'git.example.com', port }]);
      proxy = new EgressProxy({ name: 'neurons', hosts: new Set(), pairs, emit: (_k, p) => void events.push(p), dial: { resolve: async () => '93.184.216.34', connect: () => net.connect(port, '127.0.0.1') } });
      await proxy.listen();
      const p = buildModMcpPolicy(w.input, { neutralCwd: w.neutral, writeRoots: [w.vault], tmpDir: w.own, extended: true });
      const granted = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault], agentSockets: [sock] }, command: '/bin/sh', args: [], network: { kind: 'proxy', port: proxy.port }, credentials: { agentSockets: [sock], keychainHelper: null } }).args[1]!;
      const env = { ...serverEnv, SSH_AUTH_SOCK: sock, GIT_SSH_COMMAND: `${sshCmd} ${sshProxyOption(proxy.port)}` };
      expect(await underAsync(granted, 'ssh-add -l >/dev/null && echo AGENT', env)).toContain('AGENT');
      // the push reaches the credential's host:port through the proxy (nc -X connect)
      const pushed = await underAsync(granted, `git -C "${w.vault}" push -q "${url}" HEAD:refs/heads/main && echo PUSHED`, env);
      expect(pushed).toContain('PUSHED');
      process.stdout.write('SSH-PUSH through the mod EgressProxy\n');
      expect(run('/usr/bin/git', ['-C', remote, 'rev-parse', '--verify', '-q', 'main']).stdout.trim()).not.toBe('');
      // falsifiers: another host (same port), the credential host on another port, and the sshd directly: all refused
      expect(await underAsync(granted, `git -C "${w.vault}" push -q "ssh://${user}@other.example.com:${port}${remote}" HEAD:refs/heads/o1 && echo PUSHED`, env)).not.toContain('PUSHED');
      expect(await underAsync(granted, `git -C "${w.vault}" push -q "ssh://${user}@git.example.com:2222${remote}" HEAD:refs/heads/o2 && echo PUSHED`, env)).not.toContain('PUSHED');
      expect(await underAsync(granted, `git -C "${w.vault}" push -q "ssh://${user}@127.0.0.1:${port}${remote}" HEAD:refs/heads/o3 && echo PUSHED`, { ...env, GIT_SSH_COMMAND: sshCmd })).not.toContain('PUSHED');
      expect(await underAsync(granted, `/usr/bin/nc -z -w 2 127.0.0.1 ${port} && echo DIRECT`, env)).not.toContain('DIRECT');
      for (const b of ['o1', 'o2', 'o3']) expect(run('/usr/bin/git', ['-C', remote, 'rev-parse', '--verify', '-q', b]).stdout.trim()).toBe('');
      expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ host: 'other.example.com', effect: 'network' }), expect.objectContaining({ host: 'git.example.com', why: 'port' })]));
      // and without the grant (no proxy, no socket) the same push fails
      const plain = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault], agentSockets: [sock] }, command: '/bin/sh', args: [], network: { kind: 'none' } }).args[1]!;
      expect(await underAsync(plain, `git -C "${w.vault}" push -q "${url}" HEAD:refs/heads/other && echo PUSHED`, env)).not.toContain('PUSHED');
    } finally {
      await proxy?.close();
      sshd.kill('SIGKILL');
      agent.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
