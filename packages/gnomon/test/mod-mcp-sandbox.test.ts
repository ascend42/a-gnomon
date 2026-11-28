/**
 * T-2026-11-28-004 (#mod-mcp-sandbox): the `mod-mcp` profile. A golden test that the SESSION profile's bytes are
 * unchanged (session profile v9), the profile's derivation, and the attack tests of Aegis conditions 10 and addendum
 * 13 under the real `sandbox-exec` (darwin, macOS 15+, SIP enabled): a throwaway world, never the real home or vault.
 */
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionPolicy, realpathLoose, type SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import { sessionProfileSbpl, SESSION_PROFILE_VERSION, type DarwinSessionExtras } from '../src/platform/darwin/session-sbpl.js';
import { allowedAgentSocket, credentialAllowSbpl, modMcpProfileSbpl, MOD_MCP_PROFILE_VERSION } from '../src/platform/darwin/mod-mcp-sbpl.js';
import { buildModMcpPolicy, modMcpEnv, modMcpLaunchPlan, modMcpPolicyInput, MOD_MCP_ENV_ALLOW } from '../src/kernel/sandbox/mod-mcp.js';
import { darwinFloor, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { GOLDEN_EXTRAS, GOLDEN_INPUT } from './fixtures/session-golden-input.js';

const SANDBOX_OK = darwinFloor().ok;

describe('the session profile is unchanged by the mod-mcp work (golden; session profile v9)', () => {
  it('session SBPL bytes for a rich fixed input equal the pre-relay bytes', () => {
    // measured on 9a668cb7 (before T-2026-11-28-004) and on this branch: the same 12433 bytes
    const sb = sessionProfileSbpl(buildSessionPolicy(GOLDEN_INPUT), GOLDEN_EXTRAS);
    expect(SESSION_PROFILE_VERSION).toBe(9);
    expect(sb.length).toBe(12433);
    expect(createHash('sha256').update(sb).digest('hex')).toBe('fe8f9fe5e2cb72b10d3408e126eb336cf016dad059b6a87f8b57fbe5efd07d99');
  });
});

describe('the mod-mcp policy derivation (one builder)', () => {
  const neutral = '/gnomon-golden-nonexistent/home/.gnomon/sessions/abc-mcp';
  it('drops claude\'s own carve-backs and the session dir, keeps the roots writable', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    expect(p.allowWrite.some((a) => a.class === 'transcripts' || a.class === 'session-env')).toBe(false);
    expect(p.allowRead.map((a) => a.path)).toEqual([neutral]);
    expect(p.writeAllow.some((a) => a.class === 'root' && a.path === '/gnomon-golden-nonexistent/repo')).toBe(true);
    expect(p.denyWrite.some((d) => d.path === neutral && d.match === 'subpath')).toBe(true);
  });
  it('the plain form equals the local-session mcpPolicy it replaced (no write roots, no temp denies)', () => {
    const local: SessionPolicyInput = { ...GOLDEN_INPUT, claudeTranscripts: undefined, claudeSessionEnv: undefined, claudeTmp: undefined } as SessionPolicyInput;
    for (const k of ['claudeTranscripts', 'claudeSessionEnv', 'claudeTmp'] as const) delete (local as Record<string, unknown>)[k];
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
    const plain = modMcpProfileSbpl(p, GOLDEN_EXTRAS);
    expect(MOD_MCP_PROFILE_VERSION).toBe(1);
    expect(plain.split('\n')[0]).toMatch(/^;; gnomon mod-mcp profile v1 /);
    expect(plain).not.toMatch(/\(allow network-outbound|\(allow process-exec/);
    const creds = modMcpProfileSbpl(p, GOLDEN_EXTRAS, { agentSockets: ['/private/tmp/com.apple.launchd.x/Listeners'], keychainHelper: '/x/git-credential-osxkeychain' });
    const lines = creds.split('\n');
    const allowAt = lines.findIndex((l) => l.startsWith('(allow network-outbound'));
    const denyAt = lines.findIndex((l) => l.startsWith('(deny network-outbound (remote unix-socket (regex #"^/private/tmp/com'));
    expect(allowAt).toBeGreaterThan(denyAt); // rendered after the credential denies (last match wins)
    expect(creds).toContain('(allow process-exec (literal "/x/git-credential-osxkeychain"))');
    expect(lines.at(-3)).toMatch(/^\(deny process-exec \(regex #"\/GnomonHelper/); // the M5 helper denies stay last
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
    const env = modMcpEnv({ sessionEnv: { PATH: '/usr/bin', GNOMON_SOCK: '/s', CLAUDE_CODE_MESSAGING_TOKEN: 't', SSH_AUTH_SOCK: '/a', TMPDIR: '/t', USER: 'u' }, userHome: '/h', launchEnv: { NEURONS_VAULT: '/h/vault', GNOMON_X: 'no' }, projectDir: '/repo/wt', extended: true, tmpDir: '/own' });
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_PROJECT_DIR', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_KEY_2', 'GIT_CONFIG_KEY_3', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_1', 'GIT_CONFIG_VALUE_2', 'GIT_CONFIG_VALUE_3', 'GIT_TERMINAL_PROMPT', 'HOME', 'NEURONS_VAULT', 'PATH', 'TMPDIR', 'USER']);
    expect(env.CLAUDE_PROJECT_DIR).toBe('/repo/wt');
    expect(env.TMPDIR).toBe('/own');
    expect([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_KEY_2, env.GIT_CONFIG_KEY_3]).toEqual(['core.hooksPath', 'core.fsmonitor', 'safe.bareRepository', 'protocol.ext.allow']);
    expect(MOD_MCP_ENV_ALLOW).not.toContain('SSH_AUTH_SOCK');
    const g = modMcpEnv({ sessionEnv: {}, userHome: '/h', launchEnv: {}, projectDir: '/r', extended: true, git: { globalConfig: '/snap/gitconfig', sshAuthSock: '/a' } });
    expect([g.GIT_CONFIG_NOSYSTEM, g.GIT_CONFIG_GLOBAL, g.SSH_AUTH_SOCK]).toEqual(['1', '/snap/gitconfig', '/a']);
  });
  it('win32 (and any platform without a backend) refuses sandbox-unavailable', () => {
    const p = buildModMcpPolicy(GOLDEN_INPUT, { neutralCwd: neutral });
    try {
      modMcpLaunchPlan({ policy: p, extras: GOLDEN_EXTRAS, command: '/bin/true', args: [] }, 'win32');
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
    server = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault] }, command: '/bin/sh', args: [] }).args[1]!;
    serverEnv = modMcpEnv({ sessionEnv: { PATH: '/usr/bin:/bin' }, userHome: w.userHome, launchEnv: { NEURONS_VAULT: w.vault }, projectDir: w.cwd, extended: true, tmpDir: w.own });
  });
  afterAll(() => {
    fs.chmodSync(w.neutral, 0o700);
    fs.rmSync(w.root, { recursive: true, force: true });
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
    const prof = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, empty] }, command: '/bin/sh', args: [] }).args[1]!;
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
      const granted = modMcpLaunchPlan({ policy: p, extras: { ...w.extras, roots: [w.cwd, w.vault], agentSockets: [sock] }, command: '/bin/sh', args: [], credentials: { agentSockets: [sock], keychainHelper: helper } }).args[1]!;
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
