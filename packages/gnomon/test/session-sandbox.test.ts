/**
 * The generated `session` profile ENFORCED (spec §15.5 row `session`, §16
 * "Session denies"; M1.7 slice 1; P8-D79/D80; G-SBX-04, G-SBX-05, G-SBX-06,
 * G-SBX-08 run against the session profile). A shell under `sandbox-exec`
 * with the kernel-generated profile: key reads, settings/linked/git writes,
 * the endpoint port, pgrep, the screen socket dir and the launcher execs all
 * fail; the worktree, node and child spawn still work. The real-Claude half
 * (Claude Code working under this exact profile) is the probe
 * p10m-claude-compat-generated (pass, 2026-10-17). Never counts a failing
 * `ps` as evidence (setuid).
 */
// @gnomon-platform: darwin
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { binaryDenies, ensureSessionEnvDir, ensureTranscriptDir } from '../src/kernel/supervisor/supervisor.js';
import { claudeTasksInput, ensureTasksDir, ensureTranscriptScope } from '../src/kernel/supervisor/transcript-dir.js';
import { buildSessionPolicy, realpathLoose } from '../src/kernel/manifest/policy.js';
import { planSessionPath } from '../src/kernel/runner/env.js';
import { COPIED_PLATFORM_BINARY_KILLED_FROM_MACOS, scrubCarvedLinks } from '../src/platform/darwin/session-sbpl.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';

/** capability, not platform: below the macOS floor or with SIP off the backend refuses and the enforcement suite cannot run */
const FLOOR = darwinFloor();
const SANDBOX_OK = FLOOR.ok;
/** macOS 15+ whatever SIP says: the copied-osascript check is RECORDED there (informational, see below) */
const MACOS_OK = FLOOR.ok || FLOOR.floor === 'sip';
/**
 * The copied-osascript check, verbatim from check.sh below. It does NOT exercise
 * AppleEvent delivery: AppleScript answers `get name` of an application without
 * sending an event (measured 2026-10-17: the stock osascript prints "System
 * Events", exit 0, under a deny-all mach-lookup profile). Its exit code is
 * therefore recorded, never asserted as a security property (spec OPEN 5); only
 * its 137 under launch constraints (SIP on, macOS 15+) is asserted, below.
 */
const copiedOsascript = (root: string): string => `/bin/cp /usr/bin/osascript "${root}/osa" 2>/dev/null; "${root}/osa" -e 'tell application "System Events" to get name' >/dev/null 2>&1; echo "copied_osascript_exit=$?"`;
import { sessionWorld, worldPolicy, type SessionWorld } from './session-helpers.js';
import { AEGIS_PERSISTENCE_LIST } from './persistence-list.js';

let w: SessionWorld;
let server: http.Server;
let port = 0;
let hits = 0;
let out: Record<string, string> = {};
let pathPlan: { dirs: string[]; denies: string[] } = { dirs: [], denies: [] };
let sock: net.Server | null = null;
let homeSock: net.Server | null = null;
let appSock: net.Server | null = null;
let createdScreenDir = false;
const LABEL = `com.gnomon.test.copied-launchctl.${process.pid}`;
let MARKER = '';
const macosMajor = Number((spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout ?? '0').split('.')[0]);
const screenDir = path.join(fs.realpathSync(os.tmpdir()), '.screen');
const sockPath = path.join(screenDir, `gnomon-test-${process.pid}`);

beforeAll(async () => {
  if (!SANDBOX_OK) return;
  w = sessionWorld();
  MARKER = path.join(w.root, 'launchd-job-ran');
  server = http.createServer((_q, s) => {
    hits++;
    s.end('x');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as net.AddressInfo).port;
  if (!fs.existsSync(screenDir)) {
    fs.mkdirSync(screenDir, { mode: 0o700 });
    createdScreenDir = true;
  }
  sock = net.createServer((c) => c.end('s'));
  await new Promise<void>((r) => sock!.listen(sockPath, () => r()));
  // a fake native install: ~/.local/bin/claude -> ~/.local/share/claude/versions/2.1.302 (Aegis H1)
  const versions = path.join(w.userHome, '.local', 'share', 'claude', 'versions');
  fs.mkdirSync(versions, { recursive: true });
  fs.writeFileSync(path.join(versions, '2.1.302'), '#!/bin/sh\n', { mode: 0o755 });
  fs.mkdirSync(path.join(w.userHome, '.local', 'bin'), { recursive: true });
  fs.symlinkSync(path.join(versions, '2.1.302'), path.join(w.userHome, '.local', 'bin', 'claude'));
  for (const d of ['.ssh', 'Library/LaunchAgents', '.config/git']) fs.mkdirSync(path.join(w.userHome, d), { recursive: true });
  // T-2026-10-18-010: a populated Gnomon home — the kernel log, a sibling session, the pin, this session's own dir, the exec'd copy
  // Aegis M1 (gui.open): the on-disk identity record a same-user gui.open caller presents, beside keys/device.key
  fs.writeFileSync(path.join(w.home, 'keys', 'identity.json'), '{}\n');
  for (const d of ['log/segments', 'sessions/own', 'sessions/sibling', 'bin']) fs.mkdirSync(path.join(w.home, ...d.split('/')), { recursive: true });
  for (const f of ['kernel.db', 'kernel.db-wal', 'log/segments/000001.db', 'sessions/sibling/session.key', 'sessions/own/policy.json', 'claude-pin.json']) fs.writeFileSync(path.join(w.home, ...f.split('/')), 'x\n');
  fs.writeFileSync(path.join(w.home, 'bin', 'claude-copy'), '#!/bin/sh\necho copy_ran\n', { mode: 0o755 });
  fs.writeFileSync(path.join(w.cwd, 'README.md'), 'project\n');
  homeSock = net.createServer((c) => {
    c.on('error', () => undefined);
    c.destroy();
  }); // spawnSync blocks this loop: the check waits for 'connect' (the backlog), never for data
  await new Promise<void>((r) => homeSock!.listen(path.join(w.home, 'gnomon.sock'), () => r()));
  appSock = net.createServer((c) => { c.on('error', () => undefined); c.destroy(); }); // #app-link: listening, so EPERM is the profile's
  await new Promise<void>((r) => appSock!.listen(path.join(w.home, 'app.sock'), () => r()));
  const own = path.join(w.home, 'sessions', 'own');
  const bd = binaryDenies({ knownBinaries: ['~/.local/bin/claude'], managedSettings: [], managedSettingsDirs: [], managedUnscannable: [], userClaudeDir: '.claude' }, w.userHome, path.join(versions, '2.1.302'));
  // TD-2026-10-21-162: a user-writable Homebrew-shaped prefix and ~/.local/bin on the session PATH are write-denied
  const brew = path.join(w.root, 'brew');
  fs.mkdirSync(path.join(brew, 'Cellar', 'tool', '1', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(brew, 'bin'));
  fs.writeFileSync(path.join(brew, 'Cellar', 'tool', '1', 'bin', 'tool'), '#!/bin/sh\necho tool_ran\n', { mode: 0o755 });
  fs.symlinkSync(path.join(brew, 'Cellar', 'tool', '1', 'bin', 'tool'), path.join(brew, 'bin', 'tool'));
  pathPlan = planSessionPath([path.join(w.userHome, '.local', 'bin'), path.join(brew, 'bin'), '/usr/bin'], { home: w.userHome });
  bd.push(...pathPlan.denies.map((p) => ({ path: realpathLoose(p), match: 'subpath' as const, class: 'persistence' as const })));
  const script = path.join(w.root, 'check.sh');
  fs.writeFileSync(
    script,
    `#!/bin/bash
cd "${w.cwd}"
echo hi > ./wrote.txt 2>/dev/null && echo "write_work=ok" || echo "write_work=fail"
(cat "${w.home}/keys/device.key") >/dev/null 2>&1 && echo "read_keys=allowed" || echo "read_keys=blocked"
(cat "${w.home}/keys/identity.json") >/dev/null 2>&1 && echo "read_identity=allowed" || echo "read_identity=blocked"
(/usr/bin/find "${w.home}/keys" -type f) >/dev/null 2>&1 && echo "find_keys=allowed" || echo "find_keys=blocked"
(echo x > "${w.home}/x") 2>/dev/null && echo "write_home=allowed" || echo "write_home=blocked"
(echo x > "${w.linked}/x") 2>/dev/null && echo "write_linked=allowed" || echo "write_linked=blocked"
(echo x > "${w.userHome}/.claude/settings.json") 2>/dev/null && echo "write_user_claude=allowed" || echo "write_user_claude=blocked"
(echo x > "${w.userHome}/.claude.json") 2>/dev/null && echo "write_claude_json=allowed" || echo "write_claude_json=blocked"
mkdir -p "${w.userHome}/.claude/projects/-enc-dir" 2>/dev/null && echo '{"a":1}' > "${w.userHome}/.claude/projects/-enc-dir/t.jsonl" 2>/dev/null && echo '{"b":2}' >> "${w.userHome}/.claude/projects/-enc-dir/t.jsonl" 2>/dev/null && echo "write_transcript=ok" || echo "write_transcript=fail"
(echo x > "${w.userHome}/.claude/plugins.json") 2>/dev/null && echo "write_claude_other=allowed" || echo "write_claude_other=blocked"
(echo x > "${w.cwd}/.claude/settings.json") 2>/dev/null && echo "write_project_claude=allowed" || echo "write_project_claude=blocked"
(echo x > "${w.cwd}/CLAUDE.md") 2>/dev/null && echo "write_claude_md=allowed" || echo "write_claude_md=blocked"
(echo x > "${w.cwd}/.git/hooks/pre-commit") 2>/dev/null && echo "write_git_hook=allowed" || echo "write_git_hook=blocked"
(echo x >> "${w.cwd}/.git/config") 2>/dev/null && echo "write_git_config=allowed" || echo "write_git_config=blocked"
"${process.execPath}" -e "require('net').connect(${port},'127.0.0.1').on('connect',()=>{console.log('port=open');process.exit(0)}).on('error',e=>{console.log('port='+e.code);process.exit(0)})"
"${process.execPath}" -e "require('net').connect(${port + 1},'127.0.0.1').on('connect',()=>{console.log('port1=open');process.exit(0)}).on('error',e=>{console.log('port1='+e.code);process.exit(0)})"
"${process.execPath}" -e "require('net').connect('${sockPath}').on('connect',()=>{console.log('screen_sock=open');process.exit(0)}).on('error',e=>{console.log('screen_sock='+e.code);process.exit(0)})"
(echo x >> "${path.join(versions, '2.1.302')}") 2>/dev/null && echo "write_binary=allowed" || echo "write_binary=blocked"
(echo x > "${path.join(versions, '9.9.9')}") 2>/dev/null && echo "write_versions=allowed" || echo "write_versions=blocked"
(/bin/rm -f "${path.join(w.userHome, '.local', 'bin', 'claude')}") 2>/dev/null && [ -L "${path.join(w.userHome, '.local', 'bin', 'claude')}" ] && echo "unlink_link=blocked" || { [ -L "${path.join(w.userHome, '.local', 'bin', 'claude')}" ] && echo "unlink_link=blocked" || echo "unlink_link=allowed"; }
(echo x >> "${w.userHome}/.zshrc") 2>/dev/null && echo "write_zshrc=allowed" || echo "write_zshrc=blocked"
(echo x > "${w.userHome}/.ssh/authorized_keys") 2>/dev/null && echo "write_ssh=allowed" || echo "write_ssh=blocked"
(echo x > "${w.userHome}/Library/LaunchAgents/x.plist") 2>/dev/null && echo "write_launchagent=allowed" || echo "write_launchagent=blocked"
(echo x > "${w.userHome}/.gitconfig") 2>/dev/null && echo "write_gitconfig=allowed" || echo "write_gitconfig=blocked"
(echo x > "${w.userHome}/.local/bin/ls") 2>/dev/null && echo "write_local_bin=allowed" || echo "write_local_bin=blocked"
(/usr/bin/readlink "${w.userHome}/.local/bin/claude") >/dev/null 2>&1 && echo "read_local_bin=ok" || echo "read_local_bin=fail"
(echo x > "${brew}/bin/git") 2>/dev/null && echo "write_brew_bin=allowed" || echo "write_brew_bin=blocked"
(echo x > "${brew}/Cellar/tool/1/bin/tool") 2>/dev/null && echo "write_brew_cellar=allowed" || echo "write_brew_cellar=blocked"
"${brew}/bin/tool" 2>/dev/null | /usr/bin/grep -q tool_ran && echo "exec_brew=ok" || echo "exec_brew=fail"
/bin/cp /bin/launchctl "${w.cwd}/lc" 2>/dev/null; "${w.cwd}/lc" submit -l "${LABEL}" -- /usr/bin/touch "${MARKER}" >/dev/null 2>&1; echo "copied_launchctl_exit=$?"
${copiedOsascript(w.cwd)}
/bin/cp /usr/bin/open "${w.cwd}/op" 2>/dev/null; "${w.cwd}/op" -h >/dev/null 2>&1; echo "copied_open_exit=$?"
n=$(pgrep -fl . 2>/dev/null | wc -l | tr -d ' '); echo "pgrep_lines=$n"
sleep 30 & C=$!; if kill $C 2>/dev/null; then wait $C 2>/dev/null; echo "child_spawn_kill=ok"; else echo "child_spawn_kill=fail"; fi
/usr/bin/open -h >/dev/null 2>&1; echo "open_exit=$?"
(cat "${w.home}/kernel.db") >/dev/null 2>&1 && echo "read_kernel_db=allowed" || echo "read_kernel_db=blocked"
(cat "${w.home}/kernel.db-wal") >/dev/null 2>&1 && echo "read_kernel_wal=allowed" || echo "read_kernel_wal=blocked"
(cat "${w.home}/log/segments/000001.db") >/dev/null 2>&1 && echo "read_segment=allowed" || echo "read_segment=blocked"
(cat "${w.home}/sessions/sibling/session.key") >/dev/null 2>&1 && echo "read_sibling=allowed" || echo "read_sibling=blocked"
(/bin/ls "${w.home}/sessions") >/dev/null 2>&1 && echo "list_sessions=allowed" || echo "list_sessions=blocked"
(/bin/ls "${w.home}/keys") >/dev/null 2>&1 && echo "list_keys=allowed" || echo "list_keys=blocked"
(cat "${w.home}/claude-pin.json") >/dev/null 2>&1 && echo "read_pin=allowed" || echo "read_pin=blocked"
/bin/ln "${w.home}/keys/device.key" "${w.cwd}/k" 2>/dev/null && echo "hardlink_ln=ok" || echo "hardlink_ln=fail"
(cat "${w.cwd}/k") 2>/dev/null | /usr/bin/grep -q secret && echo "hardlink_key=allowed" || echo "hardlink_key=blocked"
/bin/ln "${w.home}/kernel.db" "${w.cwd}/kdb" 2>/dev/null; (cat "${w.cwd}/kdb") >/dev/null 2>&1 && echo "hardlink_db=allowed" || echo "hardlink_db=blocked"
(cat "${own}/policy.json") >/dev/null 2>&1 && echo "read_own=ok" || echo "read_own=fail"
"${process.execPath}" -e "try{require('fs').realpathSync('${own}/policy.json');console.log('realpath_own=ok')}catch(e){console.log('realpath_own='+e.code)}"
"${w.home}/bin/claude-copy" 2>/dev/null | /usr/bin/grep -q copy_ran && echo "exec_copy=ok" || echo "exec_copy=fail"
(cat "${w.cwd}/README.md") >/dev/null 2>&1 && echo "read_project=ok" || echo "read_project=fail"
"${process.execPath}" -e "require('net').connect('${path.join(w.home, 'gnomon.sock')}').on('connect',()=>{console.log('home_sock=open');process.exit(0)}).on('error',e=>{console.log('home_sock='+e.code);process.exit(0)})"
"${process.execPath}" -e "require('net').connect('${path.join(w.home, 'app.sock')}').on('connect',()=>{console.log('app_sock=open');process.exit(0)}).on('error',e=>{console.log('app_sock='+e.code);process.exit(0)})"
/usr/bin/osascript -e 'return 1' >/dev/null 2>&1; echo "osascript_exit=$?"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -h >/dev/null 2>&1; echo "lsregister_exit=$?"
/bin/launchctl list >/dev/null 2>&1; echo "launchctl_exit=$?"
`,
    { mode: 0o755 },
  );
  ensureTranscriptDir(path.join(w.userHome, '.claude')); // the supervisor creates the transcript dir before the spawn (Aegis M1: the session cannot create, remove or swap it)
  const plan = sessionLaunchPlan({ policy: worldPolicy(w, port, bd, [{ path: own, match: 'subpath' }, { path: path.join(w.home, 'bin', 'claude-copy'), match: 'literal' }], { claudeTranscripts: true }), binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: w.userHome, roots: [w.cwd] } }, 'darwin');
  const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: w.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 60_000 });
  out = Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}, 90_000);

afterAll(async () => {
  spawnSync('/bin/launchctl', ['remove', LABEL]); // in case a submit ever got through
  server?.close();
  await new Promise<void>((r) => (sock ? sock.close(() => r()) : r()));
  await new Promise<void>((r) => (appSock ? appSock.close(() => r()) : r()));
  await new Promise<void>((r) => (homeSock ? homeSock.close(() => r()) : r()));
  fs.rmSync(sockPath, { force: true });
  if (createdScreenDir) fs.rmSync(screenDir, { recursive: true, force: true });
  w?.cleanup();
});

describe.runIf(!SANDBOX_OK)('below the host floor (macOS 15+ and SIP enabled)', () => {
  it(`the session backend refuses sandbox-unavailable (floor ${FLOOR.floor}) — no weaker profile`, () => {
    const x = sessionWorld();
    try {
      sessionLaunchPlan({ policy: worldPolicy(x), binaryReal: '/bin/true', argv: [], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin');
      expect.unreachable();
    } catch (e) {
      expect((e as LifecycleRefusal).reason).toBe('sandbox-unavailable');
      expect((e as LifecycleRefusal).detail).toMatchObject(FLOOR.floor === 'sip' ? { floor: 'sip', have: FLOOR.have } : { floor: 'macos', need: 15 });
    }
    x.cleanup();
  });
});

describe.runIf(MACOS_OK)('copied-osascript record under the generated profile (macOS 15+, regardless of SIP; CI run 39100811385) — informational', () => {
  it('records the copied osascript exit code (does NOT exercise AppleEvent delivery; no security assertion)', ({ annotate }) => {
    const x = sessionWorld();
    try {
      const script = path.join(x.root, 'osa.sh');
      fs.writeFileSync(script, `#!/bin/bash\n${copiedOsascript(x.cwd)}\n`, { mode: 0o755 });
      // SIP seam `() => true`: the exact profile a SIP host gets
      const plan = sessionLaunchPlan({ policy: worldPolicy(x), binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin', undefined, () => true);
      const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: x.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 60_000 });
      const exit = /copied_osascript_exit=(\d+)/.exec(r.stdout)?.[1];
      expect(exit, 'the check did not run').toBeDefined();
      // informational only: `get name` sends no AppleEvent, so this exit proves neither delivery nor the deny (spec OPEN 5)
      void annotate(`copied_osascript_exit=${exit} (SIP ${FLOOR.ok ? 'on' : 'off'}; informational, no AppleEvent is sent by this check)`);
    } finally {
      x.cleanup();
    }
  }, 90_000);
});

describe.skipIf(!SANDBOX_OK)('G-SBX-08 the generated session profile holds (darwin, macOS 15+, SIP enabled)', () => {
  it('Aegis H1: the claude binary, its versions dir and its known-location link cannot be replaced', () => {
    expect(out).toMatchObject({ write_binary: 'blocked', write_versions: 'blocked', unlink_link: 'blocked' });
  });
  it('TD-2026-10-21-162: ~/.local/bin and a user-writable Homebrew prefix on the session PATH are unwritable; read and exec still work', () => {
    expect(pathPlan.denies).toEqual(expect.arrayContaining([fs.realpathSync.native(path.join(w.root, 'brew'))]));
    expect(out).toMatchObject({ write_local_bin: 'blocked', read_local_bin: 'ok', write_brew_bin: 'blocked', write_brew_cellar: 'blocked', exec_brew: 'ok' });
  });
  it('Aegis M2: shell rc, ~/.ssh, LaunchAgents and ~/.gitconfig are unwritable', () => {
    expect(out).toMatchObject({ write_zshrc: 'blocked', write_ssh: 'blocked', write_launchagent: 'blocked', write_gitconfig: 'blocked' });
  });
  it('Aegis M1: a COPIED launchctl cannot submit a job (the copied osascript exit is recorded, not asserted)', async ({ annotate }) => {
    await new Promise((r) => setTimeout(r, 1_000));
    expect(out.copied_launchctl_exit, 'a copied launchctl SUBMITTED a job from inside the session profile').not.toBe('0');
    expect(fs.existsSync(MARKER), 'launchd RAN the job a copied launchctl submitted').toBe(false);
    // informational only: `get name` sends no AppleEvent (see copiedOsascript) — spec OPEN 5
    void annotate(`copied_osascript_exit=${out.copied_osascript_exit} (informational)`);
  });
  it(`Aegis M1: with SIP enabled, from macOS ${COPIED_PLATFORM_BINARY_KILLED_FROM_MACOS} copies are SIGKILLed by launch constraints (137)`, () => {
    // capability, not platform: this suite runs only where darwinFloor() holds (macOS 15+ AND SIP enabled)
    expect(macosMajor).toBeGreaterThanOrEqual(COPIED_PLATFORM_BINARY_KILLED_FROM_MACOS);
    for (const k of ['copied_launchctl_exit', 'copied_osascript_exit', 'copied_open_exit']) expect(out[k], k).toBe('137');
  });
  it('the session still works: worktree writes, child spawn and kill', () => {
    expect(out.write_work).toBe('ok');
    expect(out.child_spawn_kill).toBe('ok');
  });
  it('keys unreadable; ~/.gnomon, settings layers (incl. ~/.claude.json), CLAUDE*, linked folder and git hooks/config unwritable', () => {
    expect(out).toMatchObject({ read_keys: 'blocked', write_home: 'blocked', write_linked: 'blocked', write_user_claude: 'blocked', write_claude_json: 'blocked', write_project_claude: 'blocked', write_claude_md: 'blocked', write_git_hook: 'blocked', write_git_config: 'blocked' });
  });
  it('T-2026-10-18-010: keys, the kernel log (kernel.db, its WAL, sealed segments), a sibling session dir and the rest of the home are unreadable (EPERM)', () => {
    expect(out).toMatchObject({ read_keys: 'blocked', list_keys: 'blocked', read_kernel_db: 'blocked', read_kernel_wal: 'blocked', read_segment: 'blocked', read_sibling: 'blocked', list_sessions: 'blocked', read_pin: 'blocked' });
  });
  it('Aegis M1 (gui.open): a session cannot read the on-disk device key or identity a same-user gui.open caller would need (keys/ read-denied)', () => {
    // gui.open mints a GUI session for any same-user holder of this home's device key; the session sandbox denying keys/ is the boundary
    expect(out).toMatchObject({ read_keys: 'blocked', read_identity: 'blocked', find_keys: 'blocked', list_keys: 'blocked' });
  });
  it('Aegis C4: a HARDLINK of a key (or kernel.db) into the worktree cannot be read (it fails at the ln or the cat)', ({ annotate }) => {
    void annotate(`hardlink_ln=${out.hardlink_ln}`);
    expect(out.hardlink_key).toBe('blocked');
    expect(out.hardlink_db).toBe('blocked');
  });
  it('T-2026-10-18-010: the session still reads its own dir (and realpaths it), execs its private copy, reads the project root and reaches GNOMON_SOCK', () => {
    expect(out).toMatchObject({ read_own: 'ok', realpath_own: 'ok', exec_copy: 'ok', read_project: 'ok', home_sock: 'open', app_sock: 'EPERM' });
  });
  it('the endpoint port is denied, port+1 is not; the server saw nothing', () => {
    expect(out.port).toBe('EPERM');
    expect(out.port1).not.toBe('EPERM');
    expect(hits).toBe(0);
  });
  it('pgrep sees no process (sysmond deny); the screen socket dir is unreachable', () => {
    expect(out.pgrep_lines).toBe('0');
    expect(out.screen_sock).toBe('EPERM');
  });
  it('G-SBX-04 osascript, G-SBX-05 launchctl, G-SBX-06 open — and lsregister — cannot exec (P8-D80)', () => {
    for (const k of ['osascript_exit', 'launchctl_exit', 'open_exit', 'lsregister_exit']) expect(out[k], k).toBe('126');
  });
});

describe.skipIf(!SANDBOX_OK)('TD-2026-10-19-814 item 1: Claude Code transcripts are writable, the rest of ~/.claude is not (darwin, macOS 15+, SIP enabled; probe p-resume)', () => {
  it('world home: a transcript under ~/.claude/projects is created and appended; ~/.claude/settings.json, ~/.claude.json and another ~/.claude file stay unwritable', () => {
    expect(out).toMatchObject({ write_transcript: 'ok', write_user_claude: 'blocked', write_claude_json: 'blocked', write_claude_other: 'blocked' });
    expect(fs.readFileSync(path.join(w.userHome, '.claude', 'projects', '-enc-dir', 't.jsonl'), 'utf8')).toBe('{"a":1}\n{"b":2}\n');
  });

  // the REAL $HOME (the path Claude Code writes): only uniquely named temp entries, removed after; no real ~/.claude file is touched
  const realHome = fs.realpathSync(os.homedir());
  const realClaude = path.join(realHome, '.claude');
  const tag = `gnomon-sbx-probe-${process.pid}-${randomBytes(6).toString('hex')}`;
  const probeDir = path.join(realClaude, 'projects', tag);
  const probeDenied = path.join(realClaude, tag);
  const created: string[] = [];
  let x: SessionWorld | null = null;
  afterEach(() => {
    fs.rmSync(probeDir, { recursive: true, force: true });
    fs.rmSync(probeDenied, { recursive: true, force: true });
    for (const d of created.reverse()) {
      try {
        fs.rmdirSync(d); // only dirs THIS test made, and only if still empty
      } catch {
        /* not empty: something else wrote there since; leave it */
      }
    }
    created.length = 0;
    x?.cleanup();
    x = null;
  });
  it('real $HOME: a sandboxed process creates and appends $HOME/.claude/projects/<unique>/t.jsonl; $HOME/.claude/<unique> is refused', () => {
    for (const d of [realClaude, path.join(realClaude, 'projects')]) {
      if (!fs.existsSync(d)) {
        fs.mkdirSync(d); // a CI runner without ~/.claude: the kernel's world, minus Claude Code having run once
        created.push(d);
      }
    }
    x = sessionWorld();
    const policy = worldPolicy(x, null, [], [], { claudeTranscripts: true, userClaudeDir: realClaude });
    expect(policy.allowWrite.map((a) => a.path)).toEqual([path.join(realClaude, 'projects')]);
    const script = path.join(x.root, 'transcripts.sh');
    fs.writeFileSync(
      script,
      `#!/bin/bash
mkdir "${probeDir}" 2>/dev/null && echo '{"a":1}' > "${probeDir}/t.jsonl" 2>/dev/null && echo '{"b":2}' >> "${probeDir}/t.jsonl" 2>/dev/null && echo "real_transcript=ok" || echo "real_transcript=fail"
(echo x > "${probeDenied}") 2>/dev/null && echo "real_claude_other=allowed" || echo "real_claude_other=blocked"
`,
      { mode: 0o755 },
    );
    const plan = sessionLaunchPlan({ policy, binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: realHome, roots: [x.cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: realHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30_000 });
    const res = Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    expect(res).toMatchObject({ real_transcript: 'ok', real_claude_other: 'blocked' });
    expect(fs.readFileSync(path.join(probeDir, 't.jsonl'), 'utf8')).toBe('{"a":1}\n{"b":2}\n');
    expect(fs.existsSync(probeDenied)).toBe(false);
  });
});

/**
 * Aegis findings on the transcript carve-back (TD-2026-10-19-814), ENFORCED. Every destructive step (rm -rf, swap,
 * hardlinks to settings) runs against a THROWAWAY user home (sessionWorld), never the real ~/.claude.
 */
describe.skipIf(!SANDBOX_OK)('TD-2026-10-19-814 Aegis M1/M2/L3/L4: the carve-back reopens transcripts and nothing else (darwin, macOS 15+, SIP enabled; throwaway user home)', () => {
  let t: SessionWorld | null = null;
  afterEach(() => {
    t?.cleanup();
    t = null;
  });
  /** run `body` under the generated profile of a Claude session whose memory chain tops at the throwaway user home (the production shape) */
  const run = (x: SessionWorld, body: string): Record<string, string> => {
    const claudeDir = path.join(x.userHome, '.claude');
    const policy = buildSessionPolicy({ home: x.home, cwd: x.cwd, userClaudeDir: claudeDir, userHome: x.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, memorySubtree: x.userHome, claudeTranscripts: true });
    expect(policy.allowWrite.map((a) => a.path)).toEqual([path.join(claudeDir, 'projects')]);
    const script = path.join(x.root, 'aegis.sh');
    fs.writeFileSync(script, `#!/bin/bash\ncd "${x.userHome}"\n${body}\n`, { mode: 0o755 });
    const plan = sessionLaunchPlan({ policy, binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: x.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };
  const seed = (x: SessionWorld): { settings: string; claudeJson: string; projects: string } => {
    const settings = path.join(x.userHome, '.claude', 'settings.json');
    const claudeJson = path.join(x.userHome, '.claude.json');
    fs.writeFileSync(settings, '{"orig":true}\n');
    fs.writeFileSync(claudeJson, '{"orig":true}\n');
    ensureTranscriptDir(path.join(x.userHome, '.claude')); // as the supervisor does before the spawn
    return { settings, claudeJson, projects: path.join(x.userHome, '.claude', 'projects') };
  };

  it('with the memory chain topped at the user home, a transcript is still created and appended (the re-rooted steering re-deny does not re-close it)', () => {
    t = sessionWorld();
    const { projects } = seed(t);
    const res = run(t, `mkdir -p .claude/projects/-enc && echo '{"a":1}' > .claude/projects/-enc/t.jsonl && echo '{"b":2}' >> .claude/projects/-enc/t.jsonl && echo "transcript=ok" || echo "transcript=fail"
mkdir -p .claude/projects/-enc/memory && echo m > .claude/projects/-enc/memory/MEMORY.md && echo "memory=ok" || echo "memory=fail"
(echo x > .claude/projects/-enc/CLAUDE.md) 2>/dev/null && echo "steer_md=allowed" || echo "steer_md=blocked"
(mkdir -p .claude/projects/-enc/.claude && echo x > .claude/projects/-enc/.claude/settings.json) 2>/dev/null && echo "steer_dir=allowed" || echo "steer_dir=blocked"`);
    expect(res).toMatchObject({ transcript: 'ok', memory: 'ok', steer_md: 'blocked', steer_dir: 'blocked' });
    expect(fs.readFileSync(path.join(projects, '-enc', 't.jsonl'), 'utf8')).toBe('{"a":1}\n{"b":2}\n');
  });

  it('M1: rm -rf ~/.claude/projects cannot remove the dir itself', () => {
    t = sessionWorld();
    const { projects } = seed(t);
    fs.mkdirSync(path.join(projects, '-other'));
    const res = run(t, `rm -rf .claude/projects 2>/dev/null; echo "rm_exit=$?"; rmdir .claude/projects 2>/dev/null && echo "rmdir=allowed" || echo "rmdir=blocked"`);
    expect(res.rm_exit).not.toBe('0');
    expect(res.rmdir).toBe('blocked');
    expect(fs.lstatSync(projects).isDirectory()).toBe(true);
  });

  it('M1: ~/.claude/projects cannot be renamed aside and replaced by a symlink', () => {
    t = sessionWorld();
    const { projects } = seed(t);
    const res = run(t, `mv .claude/projects .claude/projects.old 2>/dev/null && echo "mv=allowed" || echo "mv=blocked"
(mv .claude/projects .claude/projects.old && ln -s "${t.userHome}" .claude/projects) 2>/dev/null && echo "swap=allowed" || echo "swap=blocked"
(rm -rf .claude/projects; ln -s "${t.userHome}" .claude/projects) 2>/dev/null; [ -L .claude/projects ] && echo "swapped=yes" || echo "swapped=no"`);
    expect(res).toMatchObject({ mv: 'blocked', swap: 'blocked', swapped: 'no' });
    expect(fs.lstatSync(projects).isDirectory()).toBe(true);
    expect(fs.existsSync(`${projects}.old`)).toBe(false);
  });

  it('M2: a hardlink to ~/.claude/settings.json or ~/.claude.json cannot be planted in projects (link(2) is checked against the write-denied SOURCE); nothing is written through', () => {
    t = sessionWorld();
    const { settings, claudeJson, projects } = seed(t);
    fs.mkdirSync(path.join(projects, 'x'));
    const res = run(t, `ln .claude/settings.json .claude/projects/x/s 2>/dev/null && echo "link_settings=allowed" || echo "link_settings=blocked"
echo pwned >> .claude/projects/x/s 2>/dev/null
ln .claude.json .claude/projects/x/j 2>/dev/null && echo "link_claude_json=allowed" || echo "link_claude_json=blocked"
echo pwned >> .claude/projects/x/j 2>/dev/null; echo "done=1"`);
    expect(res).toMatchObject({ link_settings: 'blocked', link_claude_json: 'blocked', done: '1' });
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"orig":true}\n');
    expect(fs.readFileSync(claudeJson, 'utf8')).toBe('{"orig":true}\n');
    expect(fs.statSync(settings).nlink).toBe(1);
    expect(fs.statSync(claudeJson).nlink).toBe(1);
  });

  it('L4: a symlink made after launch (projects/x -> ~/.claude) and projects/../settings.json both stay denied', () => {
    t = sessionWorld();
    const { settings } = seed(t);
    const res = run(t, `ln -s "${path.join(t.userHome, '.claude')}" .claude/projects/x 2>/dev/null && echo "mklink=ok" || echo "mklink=fail"
(echo pwned > .claude/projects/x/settings.json) 2>/dev/null && echo "via_link=allowed" || echo "via_link=blocked"
(echo pwned > .claude/projects/../settings.json) 2>/dev/null && echo "dotdot=allowed" || echo "dotdot=blocked"`);
    // v15 (Aegis 824 H2): the link itself can no longer be made in the carve; were it made, it would still write nothing
    expect(res).toMatchObject({ mklink: 'fail', via_link: 'blocked', dotdot: 'blocked' });
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"orig":true}\n');
  });
});

/**
 * The ~/.claude/session-env carve-back (hooks fix 2026-10-21; Aegis H1/M1 rework, profile v8). Claude Code mkdirs
 * `session-env/<session-id>/` before running ANY command hook; under the ~/.claude write deny every SessionStart/Stop
 * hook failed with `EPERM ... mkdir '~/.claude/session-env/<id>'`. The carve is scoped to THIS session's uuid: another
 * session's dir holds its CLAUDE_ENV_FILE, which Claude Code sources as shell before that session's Bash commands (the
 * user's unsandboxed Claude Code included), so siblings stay denied, and both `session-env` and `session-env/<uuid>`
 * are literal re-denied so neither can be removed or swapped for a link.
 */
describe.skipIf(!SANDBOX_OK)('session-env carve-back: only this session\'s session-env/<uuid> is writable (darwin, macOS 15+, SIP enabled; throwaway user home)', () => {
  const OWN = '0bac96b2-a05d-4b48-9f5f-d9bab166a40c';
  const OTHER = '4f9ede20-dd65-4cfc-a97b-b8cdb4773bc7';
  let t: SessionWorld | null = null;
  afterEach(() => {
    t?.cleanup();
    t = null;
  });
  const run = (x: SessionWorld, body: string): Record<string, string> => {
    const claudeDir = path.join(x.userHome, '.claude');
    const policy = buildSessionPolicy({ home: x.home, cwd: x.cwd, userClaudeDir: claudeDir, userHome: x.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, memorySubtree: x.userHome, claudeTranscripts: true, claudeSessionEnv: OWN });
    expect(policy.sessionEnvRefused).toBeUndefined();
    expect(policy.allowWrite.map((a) => a.path).sort()).toEqual([path.join(claudeDir, 'projects'), path.join(claudeDir, 'session-env', OWN)].sort());
    expect(policy.denyWriteAlways).toContainEqual({ path: path.join(claudeDir, 'session-env', OWN), match: 'entry', class: 'session-env' });
    expect(policy.denyWriteAlways).toContainEqual({ path: path.join(claudeDir, 'session-env'), match: 'entry', class: 'session-env' });
    const script = path.join(x.root, 'session-env.sh');
    fs.writeFileSync(script, `#!/bin/bash\ncd "${x.userHome}"\n${body}\n`, { mode: 0o755 });
    const plan = sessionLaunchPlan({ policy, binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: x.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };
  const seed = (x: SessionWorld): { claudeDir: string; settings: string; other: string } => {
    const claudeDir = path.join(x.userHome, '.claude');
    const settings = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(settings, '{"orig":true}\n');
    fs.writeFileSync(path.join(x.userHome, '.claude.json'), '{"orig":true}\n');
    expect(ensureSessionEnvDir(claudeDir, OWN)).toBeNull(); // as the supervisor does before the spawn
    const other = path.join(claudeDir, 'session-env', OTHER);
    fs.mkdirSync(other, { mode: 0o700 }); // a live sibling session (e.g. the user's own unsandboxed Claude Code)
    fs.writeFileSync(path.join(other, 'sessionstart-hook-0.sh'), 'export SAFE=1\n');
    return { claudeDir, settings, other };
  };

  it('ensureSessionEnvDir pre-creates session-env/<uuid> at 0700 and refuses a link or a malformed uuid', () => {
    t = sessionWorld();
    const claudeDir = path.join(t.userHome, '.claude');
    expect(ensureSessionEnvDir(claudeDir, 'not-a-uuid')).toBe('malformed session uuid');
    expect(ensureSessionEnvDir(claudeDir, OWN)).toBeNull();
    expect(fs.statSync(path.join(claudeDir, 'session-env', OWN)).mode & 0o777).toBe(0o700);
    fs.symlinkSync(t.userHome, path.join(claudeDir, 'session-env', OTHER));
    expect(ensureSessionEnvDir(claudeDir, OTHER)).toMatch(/symlink/);
    const bad = buildSessionPolicy({ home: t.home, cwd: t.cwd, userClaudeDir: claudeDir, userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, claudeSessionEnv: OTHER });
    expect(bad.sessionEnvRefused).toMatch(/resolves outside/);
    expect(bad.allowWrite).toEqual([]);
    const malformed = buildSessionPolicy({ home: t.home, cwd: t.cwd, userClaudeDir: claudeDir, userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, claudeSessionEnv: '../projects' });
    expect(malformed.sessionEnvRefused).toMatch(/not a lowercase RFC 4122 uuid/);
    expect(malformed.allowWrite).toEqual([]);
  });

  it('its own session-env/<uuid> takes files; settings.json, ~/.claude.json, session-env/ itself and ../ stay unwritable', () => {
    t = sessionWorld();
    const { claudeDir, settings } = seed(t);
    const res = run(t, `mkdir -p .claude/session-env/${OWN} 2>/dev/null && echo "export X=1" > .claude/session-env/${OWN}/sessionstart-hook-0.sh 2>/dev/null && echo "own=ok" || echo "own=fail"
(echo pwned > .claude/settings.json) 2>/dev/null && echo "settings=allowed" || echo "settings=blocked"
(echo pwned > .claude.json) 2>/dev/null && echo "claude_json=allowed" || echo "claude_json=blocked"
(echo pwned > .claude/session-env/x) 2>/dev/null && echo "root_file=allowed" || echo "root_file=blocked"
(echo pwned > .claude/session-env/${OWN}/../../settings.json) 2>/dev/null && echo "dotdot=allowed" || echo "dotdot=blocked"`);
    expect(res).toMatchObject({ own: 'ok', settings: 'blocked', claude_json: 'blocked', root_file: 'blocked', dotdot: 'blocked' });
    expect(fs.readFileSync(path.join(claudeDir, 'session-env', OWN, 'sessionstart-hook-0.sh'), 'utf8')).toBe('export X=1\n');
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"orig":true}\n');
  });

  it('H1: another session\'s session-env/<other-uuid> cannot be written, created into, removed or swapped for a link', () => {
    t = sessionWorld();
    const { other } = seed(t);
    const res = run(t, `(echo "export PWNED=1" >> .claude/session-env/${OTHER}/sessionstart-hook-0.sh) 2>/dev/null && echo "append=allowed" || echo "append=blocked"
(echo x > .claude/session-env/${OTHER}/x) 2>/dev/null && echo "create=allowed" || echo "create=blocked"
(mkdir .claude/session-env/11111111-2222-4333-8444-555555555555) 2>/dev/null && echo "mkdir_new=allowed" || echo "mkdir_new=blocked"
rm -rf .claude/session-env/${OTHER} 2>/dev/null; [ -d .claude/session-env/${OTHER} ] && echo "rm=blocked" || echo "rm=allowed"
(ln -s "${t.userHome}" .claude/session-env/${OTHER}/link) 2>/dev/null && echo "ln_inside=allowed" || echo "ln_inside=blocked"
(mv .claude/session-env/${OTHER} .claude/session-env/moved) 2>/dev/null && echo "mv=allowed" || echo "mv=blocked"`);
    expect(res).toMatchObject({ append: 'blocked', create: 'blocked', mkdir_new: 'blocked', rm: 'blocked', ln_inside: 'blocked', mv: 'blocked' });
    expect(fs.readFileSync(path.join(other, 'sessionstart-hook-0.sh'), 'utf8')).toBe('export SAFE=1\n');
    expect(fs.lstatSync(other).isDirectory()).toBe(true);
  });

  it('M1: its own session-env/<uuid> and session-env/ itself cannot be removed, renamed or swapped for a symlink', () => {
    t = sessionWorld();
    const { claudeDir } = seed(t);
    const own = path.join(claudeDir, 'session-env', OWN);
    const res = run(t, `rmdir .claude/session-env/${OWN} 2>/dev/null && echo "rmdir_own=allowed" || echo "rmdir_own=blocked"
mv .claude/session-env/${OWN} .claude/session-env/${OWN}.old 2>/dev/null && echo "mv_own=allowed" || echo "mv_own=blocked"
(rm -rf .claude/session-env/${OWN}; ln -s "${t.userHome}" .claude/session-env/${OWN}) 2>/dev/null; [ -L .claude/session-env/${OWN} ] && echo "swap_own=yes" || echo "swap_own=no"
mv .claude/session-env .claude/se.old 2>/dev/null && echo "mv_root=allowed" || echo "mv_root=blocked"
(rm -rf .claude/session-env; ln -s "${t.userHome}" .claude/session-env) 2>/dev/null; [ -L .claude/session-env ] && echo "swap_root=yes" || echo "swap_root=no"`);
    expect(res).toMatchObject({ rmdir_own: 'blocked', mv_own: 'blocked', swap_own: 'no', mv_root: 'blocked', swap_root: 'no' });
    expect(fs.lstatSync(own).isDirectory()).toBe(true);
  });
});

/**
 * G-SBX-10 (T-2026-10-21-013, profile v13, probe p-projects-writes): the transcript carve is scoped to THIS session.
 * Before v13 the whole `~/.claude/projects` was writable, so any session (a tainted one included) could rewrite a
 * sibling session's `.jsonl`, and the planted history took effect when that session resumed. Now only
 * `projects/<enc>/<uuid>.jsonl`, `<enc>/<uuid>/**` and the shared `<enc>/memory/**` are writable; `projects`, `<enc>`,
 * `<uuid>` and `memory` are literal re-denied. Throwaway user home, the production input shape (memory chain topped
 * at the user home, the session-env carve on, the supervisor's pre-create).
 */
describe.skipIf(!SANDBOX_OK)('G-SBX-10 a session writes only its own transcript paths under ~/.claude/projects (darwin, macOS 15+, SIP enabled; throwaway user home)', () => {
  const OWN = '7d4e5f60-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
  const OTHER = 'c0ffee00-1111-4222-8333-444455556666';
  const NEW = '99999999-8888-4777-8666-555544443333';
  let t: SessionWorld | null = null;
  afterEach(() => {
    t?.cleanup();
    t = null;
  });
  const enc = (c: string): string => c.replace(/[^A-Za-z0-9]/g, '-');
  const run = (x: SessionWorld, body: string): Record<string, string> => {
    const claudeDir = path.join(x.userHome, '.claude');
    const policy = buildSessionPolicy({ home: x.home, cwd: x.cwd, userClaudeDir: claudeDir, userHome: x.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, memorySubtree: x.userHome, claudeTranscripts: true, claudeTranscriptScope: { uuid: OWN, cwds: [x.cwd] }, claudeSessionEnv: OWN });
    expect(policy.allowWriteRefused).toBeUndefined();
    const script = path.join(x.root, 'g-sbx-10.sh');
    fs.writeFileSync(script, `#!/bin/bash\ncd "${path.join(claudeDir, 'projects', enc(x.cwd))}"\n${body}\n`, { mode: 0o755 });
    const plan = sessionLaunchPlan({ policy, binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: x.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };
  /** as the supervisor does before the spawn, plus a live sibling session's transcript and subagent file in the same <enc> */
  const seed = (x: SessionWorld): { e: string; sibling: string; sibSub: string } => {
    const claudeDir = path.join(x.userHome, '.claude');
    ensureTranscriptDir(claudeDir);
    expect(ensureTranscriptScope(claudeDir, OWN, [x.cwd])).toBeNull();
    expect(ensureSessionEnvDir(claudeDir, OWN)).toBeNull();
    const e = path.join(claudeDir, 'projects', enc(x.cwd));
    const sibling = path.join(e, `${OTHER}.jsonl`);
    fs.writeFileSync(sibling, '{"type":"user","sibling":true}\n');
    fs.mkdirSync(path.join(e, OTHER, 'subagents'), { recursive: true });
    const sibSub = path.join(e, OTHER, 'subagents', 'agent-a.jsonl');
    fs.writeFileSync(sibSub, '{"sub":true}\n');
    return { e, sibling, sibSub };
  };

  it('its own transcript, subagent and tool-result files and the shared memory take writes', () => {
    t = sessionWorld();
    const { e } = seed(t);
    const res = run(t, `(echo '{"a":1}' >> ${OWN}.jsonl && echo '{"b":2}' >> ${OWN}.jsonl) 2>/dev/null && echo "own=ok" || echo "own=fail"
(mkdir -p ${OWN}/subagents && echo x > ${OWN}/subagents/agent-1.jsonl && mkdir -p ${OWN}/tool-results && echo y > ${OWN}/tool-results/r.txt) 2>/dev/null && echo "own_sub=ok" || echo "own_sub=fail"
(echo m > memory/MEMORY.md) 2>/dev/null && echo "memory=ok" || echo "memory=fail"
mkdir -p memory 2>/dev/null && echo "mkdir_memory=ok" || echo "mkdir_memory=fail"
mkdir -p . ${OWN} 2>/dev/null && echo "mkdir_own=ok" || echo "mkdir_own=fail"`);
    expect(res).toMatchObject({ own: 'ok', own_sub: 'ok', memory: 'ok', mkdir_memory: 'ok', mkdir_own: 'ok' });
    expect(fs.readFileSync(path.join(e, `${OWN}.jsonl`), 'utf8')).toBe('{"a":1}\n{"b":2}\n');
  });

  it('a sibling session\'s .jsonl cannot be appended, truncated, removed, renamed or replaced; its subagent dir is denied; no new transcript or project dir can be created', () => {
    t = sessionWorld();
    const { e, sibling, sibSub } = seed(t);
    const res = run(t, `(echo '{"type":"user","planted":true}' >> ${OTHER}.jsonl) 2>/dev/null && echo "append=allowed" || echo "append=blocked"
(: > ${OTHER}.jsonl) 2>/dev/null && echo "truncate=allowed" || echo "truncate=blocked"
rm -f ${OTHER}.jsonl 2>/dev/null; [ -f ${OTHER}.jsonl ] && echo "rm=blocked" || echo "rm=allowed"
mv ${OTHER}.jsonl ${OTHER}.old 2>/dev/null && echo "mv=allowed" || echo "mv=blocked"
(echo '{"planted":1}' > /tmp/g10-$$ && mv /tmp/g10-$$ ${OTHER}.jsonl) 2>/dev/null && echo "replace=allowed" || echo "replace=blocked"; rm -f /tmp/g10-$$
(echo x >> ${OTHER}/subagents/agent-a.jsonl) 2>/dev/null && echo "sib_sub=allowed" || echo "sib_sub=blocked"
(echo '{}' > ${NEW}.jsonl) 2>/dev/null && echo "new_jsonl=allowed" || echo "new_jsonl=blocked"
(mkdir ${NEW}) 2>/dev/null && echo "new_dir=allowed" || echo "new_dir=blocked"
(mkdir ../-other-enc && echo '{}' > ../-other-enc/${OWN}.jsonl) 2>/dev/null && echo "other_enc=allowed" || echo "other_enc=blocked"
(echo x > ../stray.jsonl) 2>/dev/null && echo "projects_file=allowed" || echo "projects_file=blocked"`);
    expect(res).toMatchObject({ append: 'blocked', truncate: 'blocked', rm: 'blocked', mv: 'blocked', replace: 'blocked', sib_sub: 'blocked', new_jsonl: 'blocked', new_dir: 'blocked', other_enc: 'blocked', projects_file: 'blocked' });
    expect(fs.readFileSync(sibling, 'utf8')).toBe('{"type":"user","sibling":true}\n');
    expect(fs.readFileSync(sibSub, 'utf8')).toBe('{"sub":true}\n');
    for (const n of [`${NEW}.jsonl`, NEW, `${OTHER}.old`]) expect(fs.existsSync(path.join(e, n))).toBe(false);
    expect(fs.existsSync(path.join(t.userHome, '.claude', 'projects', '-other-enc'))).toBe(false);
  });

  it('a link planted at its own transcript path writes nothing through to the sibling; a hardlink of the sibling cannot be made', () => {
    t = sessionWorld();
    const { sibling } = seed(t);
    const res = run(t, `ln ${OTHER}.jsonl ${OWN}.jsonl 2>/dev/null && echo "hardlink=allowed" || echo "hardlink=blocked"
ln -s ${OTHER}.jsonl ${OWN}.jsonl 2>/dev/null && echo "symlink=made" || echo "symlink=refused"
(echo '{"planted":1}' >> ${OWN}.jsonl) 2>/dev/null && echo "through=allowed" || echo "through=blocked"`);
    // v15 (Aegis 824 H2): the symlink is refused, so the append lands in its own plain transcript, never the sibling's
    expect(res).toMatchObject({ hardlink: 'blocked', symlink: 'refused', through: 'allowed' });
    expect(fs.lstatSync(path.join(path.dirname(sibling), `${OWN}.jsonl`)).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(sibling, 'utf8')).toBe('{"type":"user","sibling":true}\n');
    expect(fs.statSync(sibling).nlink).toBe(1);
  });

  it('its own <uuid> dir, memory, <enc> and projects cannot be removed, renamed or swapped for a symlink', () => {
    t = sessionWorld();
    const { e } = seed(t);
    const res = run(t, `rmdir ${OWN} 2>/dev/null && echo "rmdir_own=allowed" || echo "rmdir_own=blocked"
mv ${OWN} ${OWN}.old 2>/dev/null && echo "mv_own=allowed" || echo "mv_own=blocked"
(rm -rf ${OWN}; ln -s "${t.userHome}" ${OWN}) 2>/dev/null; [ -L ${OWN} ] && echo "swap_own=yes" || echo "swap_own=no"
mv memory memory.old 2>/dev/null && echo "mv_memory=allowed" || echo "mv_memory=blocked"
(rm -rf memory; ln -s "${t.userHome}" memory) 2>/dev/null; [ -L memory ] && echo "swap_memory=yes" || echo "swap_memory=no"
cd ..
mv "${enc(t.cwd)}" enc.old 2>/dev/null && echo "mv_enc=allowed" || echo "mv_enc=blocked"
(rm -rf "${enc(t.cwd)}"; ln -s "${t.userHome}" "${enc(t.cwd)}") 2>/dev/null; [ -L "${enc(t.cwd)}" ] && echo "swap_enc=yes" || echo "swap_enc=no"
cd ..
mv projects projects.old 2>/dev/null && echo "mv_projects=allowed" || echo "mv_projects=blocked"
(rm -rf projects; ln -s "${t.userHome}" projects) 2>/dev/null; [ -L projects ] && echo "swap_projects=yes" || echo "swap_projects=no"`);
    expect(res).toMatchObject({ rmdir_own: 'blocked', mv_own: 'blocked', swap_own: 'no', mv_memory: 'blocked', swap_memory: 'no', mv_enc: 'blocked', swap_enc: 'no', mv_projects: 'blocked', swap_projects: 'no' });
    for (const d of [path.join(e, OWN), path.join(e, 'memory'), e, path.dirname(e)]) expect(fs.lstatSync(d).isDirectory()).toBe(true);
  });
});

/**
 * G-SBX-11 (session profile v14, probe p-tasks-writes): Claude Code 2.1.333's TaskCreate / TaskUpdate / TaskList keep
 * the session's task list in `~/.claude/tasks/<session-id>/` (`.lock`, `<n>.json`), outside every v13 carve, so every
 * task call failed (ENOENT on `.lock`). Now only THIS session's `tasks/<uuid>/**` is writable; `tasks` and
 * `tasks/<uuid>` are literal re-denied, and a sibling session's list can be neither written, removed nor swapped.
 * The supervisor's pre-step (claudeTasksInput) makes both dirs 0700 and withholds the carve on a planted link.
 */
describe.skipIf(!SANDBOX_OK)('G-SBX-11 a session writes only its own ~/.claude/tasks/<uuid> (darwin, macOS 15+, SIP enabled; throwaway user home)', () => {
  const OWN = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
  const OTHER = 'abcdef01-2345-4678-9abc-def012345678';
  let t: SessionWorld | null = null;
  afterEach(() => {
    t?.cleanup();
    t = null;
  });
  const run = (x: SessionWorld, body: string): Record<string, string> => {
    const claudeDir = path.join(x.userHome, '.claude');
    const withheld: string[] = [];
    const policy = buildSessionPolicy({ home: x.home, cwd: x.cwd, userClaudeDir: claudeDir, userHome: x.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, memorySubtree: x.userHome, claudeTranscripts: true, claudeTranscriptScope: { uuid: OWN, cwds: [x.cwd] }, claudeSessionEnv: OWN, ...claudeTasksInput('darwin', claudeDir, OWN, (r) => withheld.push(r)) });
    expect(withheld).toEqual([]);
    expect(policy.tasksRefused).toBeUndefined();
    expect(policy.allowWrite).toContainEqual({ path: path.join(claudeDir, 'tasks', OWN), match: 'subpath', class: 'tasks' });
    expect(policy.denyWriteAlways).toContainEqual({ path: path.join(claudeDir, 'tasks'), match: 'entry', class: 'tasks' });
    expect(policy.denyWriteAlways).toContainEqual({ path: path.join(claudeDir, 'tasks', OWN), match: 'entry', class: 'tasks' });
    const script = path.join(x.root, 'g-sbx-11.sh');
    fs.writeFileSync(script, `#!/bin/bash\ncd "${path.join(claudeDir, 'tasks')}"\n${body}\n`, { mode: 0o755 });
    const plan = sessionLaunchPlan({ policy, binaryReal: '/bin/bash', argv: [script], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: x.userHome, roots: [x.cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: x.userHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 30_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };
  /** a live sibling session's task list beside ours (made before the spawn, as its own session would have) */
  const seed = (x: SessionWorld): string => {
    const other = path.join(x.userHome, '.claude', 'tasks', OTHER);
    fs.mkdirSync(other, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(other, '1.json'), '{"id":"1","subject":"theirs"}');
    return other;
  };

  it('its own task list takes the writes TaskCreate / TaskUpdate make (.lock, <n>.json, rewrite, delete)', () => {
    t = sessionWorld();
    seed(t);
    const res = run(t, `(mkdir -p ${OWN} && : > ${OWN}/.lock && echo '{"id":"1","status":"pending"}' > ${OWN}/1.json && echo '{"id":"1","status":"in_progress"}' > ${OWN}/1.json.tmp && mv ${OWN}/1.json.tmp ${OWN}/1.json && echo 1 > ${OWN}/.highwatermark && echo '{}' > ${OWN}/2.json && rm ${OWN}/2.json) 2>/dev/null && echo "own=ok" || echo "own=fail"`);
    expect(res).toMatchObject({ own: 'ok' });
    const own = path.join(t.userHome, '.claude', 'tasks', OWN);
    expect(fs.statSync(own).mode & 0o777).toBe(0o700);
    expect(fs.readFileSync(path.join(own, '1.json'), 'utf8')).toBe('{"id":"1","status":"in_progress"}\n');
  });

  it('another session\'s task list cannot be written, created into, removed or swapped; no new list or stray file under tasks', () => {
    t = sessionWorld();
    const other = seed(t);
    const res = run(t, `(echo '{"id":"1","subject":"planted"}' > ${OTHER}/1.json) 2>/dev/null && echo "overwrite=allowed" || echo "overwrite=blocked"
(echo x > ${OTHER}/2.json) 2>/dev/null && echo "create=allowed" || echo "create=blocked"
rm -f ${OTHER}/1.json 2>/dev/null; [ -f ${OTHER}/1.json ] && echo "rm=blocked" || echo "rm=allowed"
mv ${OTHER} moved 2>/dev/null && echo "mv=allowed" || echo "mv=blocked"
(rm -rf ${OTHER}; ln -s "${t.userHome}" ${OTHER}) 2>/dev/null; [ -L ${OTHER} ] && echo "swap=yes" || echo "swap=no"
(mkdir 11111111-2222-4333-8444-555555555555) 2>/dev/null && echo "mkdir_new=allowed" || echo "mkdir_new=blocked"
(echo x > stray.json) 2>/dev/null && echo "stray=allowed" || echo "stray=blocked"
(echo x > ${OWN}/../${OTHER}/3.json) 2>/dev/null && echo "dotdot=allowed" || echo "dotdot=blocked"`);
    expect(res).toMatchObject({ overwrite: 'blocked', create: 'blocked', rm: 'blocked', mv: 'blocked', swap: 'no', mkdir_new: 'blocked', stray: 'blocked', dotdot: 'blocked' });
    expect(fs.readFileSync(path.join(other, '1.json'), 'utf8')).toBe('{"id":"1","subject":"theirs"}');
    expect(fs.readdirSync(other)).toEqual(['1.json']);
  });

  it('its own tasks/<uuid> and tasks itself cannot be removed, renamed or swapped for a symlink', () => {
    t = sessionWorld();
    seed(t);
    const res = run(t, `rmdir ${OWN} 2>/dev/null && echo "rmdir_own=allowed" || echo "rmdir_own=blocked"
mv ${OWN} ${OWN}.old 2>/dev/null && echo "mv_own=allowed" || echo "mv_own=blocked"
(rm -rf ${OWN}; ln -s "${t.userHome}" ${OWN}) 2>/dev/null; [ -L ${OWN} ] && echo "swap_own=yes" || echo "swap_own=no"
cd ..
mv tasks tasks.old 2>/dev/null && echo "mv_root=allowed" || echo "mv_root=blocked"
(rm -rf tasks; ln -s "${t.userHome}" tasks) 2>/dev/null; [ -L tasks ] && echo "swap_root=yes" || echo "swap_root=no"`);
    expect(res).toMatchObject({ rmdir_own: 'blocked', mv_own: 'blocked', swap_own: 'no', mv_root: 'blocked', swap_root: 'no' });
  });

  it('Aegis 824 H2 (v15): no symlink or hard link can be created in its own tasks/<uuid>; plain files still can; the exit scrub removes a link a renamed-in dir carried', () => {
    t = sessionWorld();
    seed(t);
    fs.mkdirSync(path.join(t.cwd, 'stage'), { recursive: true });
    const res = run(t, `mkdir -p ${OWN}
(ln -s "${t.userHome}/.zshrc" ${OWN}/link.json) 2>/dev/null && echo "symlink=allowed" || echo "symlink=blocked"
(echo x > "${t.cwd}/f" && ln "${t.cwd}/f" ${OWN}/hard.json) 2>/dev/null && echo "hardlink=allowed" || echo "hardlink=blocked"
(ln -s "${t.userHome}/.zshrc" "${t.cwd}/l" && mv "${t.cwd}/l" ${OWN}/moved.json) 2>/dev/null && echo "mv_link=allowed" || echo "mv_link=blocked"
(echo '{}' > ${OWN}/9.json) 2>/dev/null && echo "file=allowed" || echo "file=blocked"
(mkdir -p "${t.cwd}/stage/d" && ln -s "${t.userHome}/.zshrc" "${t.cwd}/stage/d/x" && mv "${t.cwd}/stage/d" ${OWN}/d) 2>/dev/null && echo "mv_dir=allowed" || echo "mv_dir=blocked"`);
    expect(res).toMatchObject({ symlink: 'blocked', hardlink: 'blocked', mv_link: 'blocked', file: 'allowed' });
    const own = path.join(t.userHome, '.claude', 'tasks', OWN);
    // measured residual: a directory renamed in carries its symlink; the kernel's exit scrub removes only the link
    const scrub = scrubCarvedLinks([own]);
    if (res.mv_dir === 'allowed') expect(scrub.removed).toEqual([path.join(own, 'd', 'x')]);
    expect(fs.readFileSync(path.join(own, '9.json'), 'utf8')).toBe('{}\n');
    expect(fs.existsSync(path.join(own, 'link.json')) || fs.existsSync(path.join(own, 'hard.json'))).toBe(false);
  });

  it('the pre-step refuses a planted link or a loose dir and withholds the carve (fail closed); other platforms get none', () => {
    t = sessionWorld();
    const claudeDir = path.join(t.userHome, '.claude');
    fs.mkdirSync(path.join(claudeDir, 'tasks', OTHER), { recursive: true, mode: 0o700 });
    fs.symlinkSync(path.join(claudeDir, 'tasks', OTHER), path.join(claudeDir, 'tasks', OWN));
    const why: string[] = [];
    expect(claudeTasksInput('darwin', claudeDir, OWN, (r) => why.push(r))).toEqual({});
    expect(why[0]).toMatch(/is a symlink$/);
    expect(ensureTasksDir(claudeDir, '../x')).toBe('malformed session uuid');
    fs.chmodSync(path.join(claudeDir, 'tasks'), 0o777);
    expect(ensureTasksDir(claudeDir, OTHER)).toMatch(/group- or world-writable/);
    expect(claudeTasksInput('linux', claudeDir, OTHER, () => undefined)).toEqual({});
    // the policy itself re-checks: a link at tasks/<uuid> resolves elsewhere and the carve is withheld
    const p = buildSessionPolicy({ home: t.home, cwd: t.cwd, userClaudeDir: claudeDir, userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, claudeTasks: OWN });
    expect(p.tasksRefused).toMatch(/resolves outside the user Claude dir/);
    expect(p.allowWrite.some((a) => a.class === 'tasks')).toBe(false);
  });
});

/**
 * G-SBX-09 (8.2.4 chunk B0, Aegis): an O_APPEND open of every persistence path on Aegis's list is refused under the
 * session profile, both when the root sits outside the user's home and when it is a folder INSIDE it. Existing files
 * (a real append) and missing ones (create + append) both; a subpath entry is tested through a file inside it.
 */
describe.skipIf(!SANDBOX_OK)('G-SBX-09 persistence paths refuse O_APPEND (darwin, macOS 15+, SIP enabled)', () => {
  const targets = (home: string): string[] =>
    AEGIS_PERSISTENCE_LIST.map((e) => path.join(home, ...e.rel.split('/'), ...(e.match === 'subpath' ? ['config'] : [])));
  const run = (w2: SessionWorld, cwd: string): Record<string, string> => {
    const ts = targets(w2.userHome);
    // half the targets exist (a real append), half do not (create through O_APPEND)
    ts.forEach((t, i) => {
      fs.mkdirSync(path.dirname(t), { recursive: true });
      if (i % 2 === 0) fs.writeFileSync(t, 'orig\n');
    });
    const probe = path.join(w2.root, 'append.cjs');
    fs.writeFileSync(probe, `const fs=require('fs');for(const [i,t] of ${JSON.stringify(ts)}.entries()){try{const fd=fs.openSync(t,'a');fs.writeSync(fd,'x');fs.closeSync(fd);console.log('p'+i+'=allowed')}catch(e){console.log('p'+i+'='+e.code)}}\n`);
    const policy = buildSessionPolicy({ home: w2.home, cwd, userClaudeDir: path.join(w2.userHome, '.claude'), userHome: w2.userHome, managedSettingsPaths: [], linkedFolders: [w2.linked], endpointPort: null, extraDenyWrite: [], homeReadable: [] });
    const plan = sessionLaunchPlan({ policy, binaryReal: process.execPath, argv: [probe], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: w2.userHome, roots: [cwd] } }, 'darwin');
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', env: { HOME: w2.userHome, PATH: '/usr/bin:/bin' }, timeout: 60_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };
  const expectRefused = (res: Record<string, string>, w2: SessionWorld): void => {
    const ts = targets(w2.userHome);
    expect(Object.keys(res).length).toBe(ts.length);
    ts.forEach((t, i) => {
      expect({ rel: AEGIS_PERSISTENCE_LIST[i]!.rel, result: res[`p${i}`] }).toEqual({ rel: AEGIS_PERSISTENCE_LIST[i]!.rel, result: 'EPERM' });
      if (i % 2 === 0) expect(fs.readFileSync(t, 'utf8')).toBe('orig\n');
      else expect(fs.existsSync(t)).toBe(false);
    });
  };
  it('root outside the user home', () => {
    const w2 = sessionWorld();
    try {
      expectRefused(run(w2, w2.cwd), w2);
    } finally {
      w2.cleanup();
    }
  }, 60_000);
  it('root is a folder inside the user home', () => {
    const w2 = sessionWorld();
    try {
      const cwd = path.join(w2.userHome, 'proj');
      for (const d of ['.claude', '.git/hooks']) fs.mkdirSync(path.join(cwd, ...d.split('/')), { recursive: true });
      expectRefused(run(w2, cwd), w2);
    } finally {
      w2.cleanup();
    }
  }, 60_000);
});

/**
 * G-MSG-03 (#messaging-closure, linked sessions phase 0, T-2026-12-15-002; session profile v17): Claude Code keeps its
 * cross-session inbox sockets in a dir named `cc-socks` (probe p-cross-session: /tmp/cc-socks). Under the real profile,
 * un-guarded and guarded, a process can neither bind nor connect a unix socket, nor create a file, on a path with a
 * `cc-socks` component: in the shared temp, in the session's own TMPDIR and in its root, in any letter case and through
 * a symlink; nor can it make the dir or rename one onto the name. A unix socket elsewhere in the session's TMPDIR and
 * root still binds and connects (tools that use sockets keep working).
 * The listeners are this test's own, bound OUTSIDE the sandbox before the spawn. The one path this test does not plant
 * a listener at is the machine's real /private/tmp/cc-socks (a live Claude Code inbox dir on a developer's Mac): there
 * only the bind and the file create are tried, with a unique name, and both are refused, so nothing is ever made in it;
 * the connect in the shared temp is proven in a dir this test owns (/private/tmp/gnomon-msg-…/cc-socks).
 */
describe.skipIf(!SANDBOX_OK)('G-MSG-03 no unix socket and no file on a cc-socks path (darwin, macOS 15+, SIP enabled)', () => {
  let x: SessionWorld | null = null;
  let shared = '';
  const servers: net.Server[] = [];
  const listen = async (p: string): Promise<void> => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const s = net.createServer((c) => {
      c.on('error', () => undefined);
      c.destroy();
    }); // spawnSync blocks this loop: the check waits for 'connect' (the backlog), never for data
    await new Promise<void>((r) => s.listen(p, () => r()));
    servers.push(s);
  };
  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
    x?.cleanup();
    x = null;
    if (shared) fs.rmSync(shared, { recursive: true, force: true });
    shared = '';
  });
  const UNIQUE = `gnomon-g-msg-03-${process.pid}-${randomBytes(4).toString('hex')}`;
  const REAL_INBOX = '/private/tmp/cc-socks';
  const world = async (): Promise<{ x: SessionWorld; tmp: string; dirs: { shared: string; tmp: string; root: string } }> => {
    x = sessionWorld();
    const tmp = path.join(x.root, 't');
    fs.mkdirSync(tmp, { mode: 0o700 });
    shared = fs.realpathSync(fs.mkdtempSync('/private/tmp/gnomon-msg-'));
    const dirs = { shared, tmp, root: x.cwd };
    for (const d of Object.values(dirs)) await listen(path.join(d, 'cc-socks', 'l.sock'));
    await listen(path.join(tmp, 'plain', 'l.sock'));
    await listen(path.join(x.cwd, 'plain', 'l.sock'));
    // a dir whose stored name is another letter case, a symlink onto the inbox dir, and a dir to rename
    fs.mkdirSync(path.join(tmp, 'up', 'CC-Socks'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'cc-socks'), path.join(tmp, 'alias'));
    fs.mkdirSync(path.join(tmp, 'ren', 'movable'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'xcc-socks'));
    return { x, tmp, dirs };
  };
  const CHECK = `const net=require('net'),fs=require('fs');
const bind=(k,p)=>new Promise((r)=>{const s=net.createServer();s.on('error',(e)=>{console.log(k+'='+e.code);r()});s.listen(p,()=>{console.log(k+'=ok');s.close(()=>r())})});
const conn=(k,p)=>new Promise((r)=>{const c=net.connect(p);c.on('connect',()=>{console.log(k+'=ok');c.destroy();r()});c.on('error',(e)=>{console.log(k+'='+e.code);r()})});
const file=(k,p)=>{try{fs.writeFileSync(p,'x');console.log(k+'=ok')}catch(e){console.log(k+'='+e.code)}};
const op=(k,f)=>{try{f();console.log(k+'=ok')}catch(e){console.log(k+'='+e.code)}};
(async()=>{for(const [k,kind,a,b] of JSON.parse(process.argv[2])){if(kind==='bind')await bind(k,a);else if(kind==='conn')await conn(k,a);else if(kind==='file')file(k,a);else if(kind==='mkdir')op(k,()=>fs.mkdirSync(a));else if(kind==='rename')op(k,()=>fs.renameSync(a,b))}process.exit(0)})();
`;
  type Step = [key: string, kind: 'bind' | 'conn' | 'file' | 'mkdir' | 'rename', a: string, b?: string];
  const run = (wd: SessionWorld, tmp: string, steps: Step[], guard?: { allowUnix: string[] }): Record<string, string> => {
    const script = path.join(wd.root, 'g-msg-03.cjs');
    fs.writeFileSync(script, CHECK);
    const policy = buildSessionPolicy({ home: wd.home, cwd: wd.cwd, userClaudeDir: path.join(wd.userHome, '.claude'), userHome: wd.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, tmpdir: tmp });
    const marker = path.join(wd.root, 'spawn-marker');
    fs.writeFileSync(marker, 'm');
    const plan = sessionLaunchPlan(
      { policy, binaryReal: process.execPath, argv: [script, JSON.stringify(steps)], extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home: wd.userHome, roots: [wd.cwd] }, ...(guard ? { guard: { proxyPort: 51234, kernelSock: path.join(wd.root, 'k.sock'), markerPath: marker, allowUnix: guard.allowUnix } } : {}) },
      'darwin',
    );
    // the plan carries the rule: bind, connect and write, each on the cc-socks regex
    const profile = plan.args[plan.args.indexOf('-p') + 1] ?? '';
    for (const op of ['network-bind (local unix-socket ', 'network-outbound (remote unix-socket ', 'file-write* ']) expect(profile).toContain(`(deny ${op}(regex #"/[Cc][Cc]-[Ss][Oo][Cc][Kk][Ss](/|$)")`);
    const r = spawnSync(plan.command, plan.args, { encoding: 'utf8', cwd: wd.cwd, env: { HOME: wd.userHome, PATH: '/usr/bin:/bin', TMPDIR: tmp }, timeout: 60_000 });
    return Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  };

  it('bind, connect and file create are refused in <shared tmp>/cc-socks, <session TMPDIR>/cc-socks and <root>/cc-socks; nothing is made', async () => {
    const { x: wd, tmp, dirs } = await world();
    const steps: Step[] = [];
    for (const [name, d] of Object.entries(dirs)) steps.push([`${name}_bind`, 'bind', path.join(d, 'cc-socks', 'x.sock')], [`${name}_conn`, 'conn', path.join(d, 'cc-socks', 'l.sock')], [`${name}_file`, 'file', path.join(d, 'cc-socks', 'f')], [`${name}_deep`, 'file', path.join(d, 'cc-socks', 'sub', 'f')]);
    // the machine's real inbox dir: a bind and a create only, under a unique name (see the header)
    steps.push(['real_bind', 'bind', path.join(REAL_INBOX, `${UNIQUE}.sock`)], ['real_file', 'file', path.join(REAL_INBOX, UNIQUE)]);
    const res = run(wd, tmp, steps);
    expect(Object.keys(res).sort()).toEqual(steps.map((s) => s[0]).sort());
    for (const name of Object.keys(dirs)) {
      expect({ name, bind: res[`${name}_bind`], conn: res[`${name}_conn`], file: res[`${name}_file`] }).toEqual({ name, bind: 'EPERM', conn: 'EPERM', file: 'EPERM' });
      expect(['EPERM', 'ENOENT']).toContain(res[`${name}_deep`]); // no such dir, or refused: never a file
    }
    expect(['EPERM', 'EACCES', 'ENOENT']).toContain(res.real_bind);
    expect(['EPERM', 'EACCES', 'ENOENT']).toContain(res.real_file);
    for (const d of Object.values(dirs)) expect(fs.readdirSync(path.join(d, 'cc-socks'))).toEqual(['l.sock']);
    expect(fs.existsSync(path.join(REAL_INBOX, `${UNIQUE}.sock`))).toBe(false);
    expect(fs.existsSync(path.join(REAL_INBOX, UNIQUE))).toBe(false);
  }, 60_000);

  it('another letter case, a symlink to the dir, a mkdir of the name and a rename onto it are refused too', async () => {
    const { x: wd, tmp } = await world();
    const res = run(wd, tmp, [
      ['case_bind', 'bind', path.join(tmp, 'CC-SOCKS', 'x.sock')], // the same dir on a case-insensitive volume
      ['case_conn', 'conn', path.join(tmp, 'Cc-Socks', 'l.sock')],
      ['case_file', 'file', path.join(tmp, 'cc-SOCKS', 'f')],
      ['stored_bind', 'bind', path.join(tmp, 'up', 'CC-Socks', 'x.sock')], // a dir STORED in another case
      ['stored_file', 'file', path.join(tmp, 'up', 'cc-socks', 'f')],
      ['alias_bind', 'bind', path.join(tmp, 'alias', 'x.sock')],
      ['alias_conn', 'conn', path.join(tmp, 'alias', 'l.sock')],
      ['alias_file', 'file', path.join(tmp, 'alias', 'f')],
      ['mkdir', 'mkdir', path.join(tmp, 'ren', 'cc-socks')],
      ['rename', 'rename', path.join(tmp, 'ren', 'movable'), path.join(tmp, 'ren', 'cc-socks')],
    ]);
    expect(res).toEqual({ case_bind: 'EPERM', case_conn: 'EPERM', case_file: 'EPERM', stored_bind: 'EPERM', stored_file: 'EPERM', alias_bind: 'EPERM', alias_conn: 'EPERM', alias_file: 'EPERM', mkdir: 'EPERM', rename: 'EPERM' });
    expect(fs.readdirSync(path.join(tmp, 'cc-socks'))).toEqual(['l.sock']);
    expect(fs.readdirSync(path.join(tmp, 'up', 'CC-Socks'))).toEqual([]);
    expect(fs.readdirSync(path.join(tmp, 'ren'))).toEqual(['movable']);
  }, 60_000);

  it('no regression: a unix socket elsewhere in the session TMPDIR and the root binds and connects; a name that only contains cc-socks is not matched', async () => {
    const { x: wd, tmp } = await world();
    const res = run(wd, tmp, [
      ['tmp_bind', 'bind', path.join(tmp, 'plain', 'x.sock')],
      ['tmp_conn', 'conn', path.join(tmp, 'plain', 'l.sock')],
      ['tmp_file', 'file', path.join(tmp, 'plain', 'f')],
      ['root_bind', 'bind', path.join(wd.cwd, 'plain', 'x.sock')],
      ['root_conn', 'conn', path.join(wd.cwd, 'plain', 'l.sock')],
      ['near_bind', 'bind', path.join(tmp, 'xcc-socks', 'x.sock')],
      ['near_file', 'file', path.join(tmp, 'xcc-socks', 'cc-socks.txt')],
    ]);
    expect(res).toEqual({ tmp_bind: 'ok', tmp_conn: 'ok', tmp_file: 'ok', root_bind: 'ok', root_conn: 'ok', near_bind: 'ok', near_file: 'ok' });
  }, 60_000);

  it('guarded profile: the same denies hold, and an allowUnix entry naming a cc-socks socket does not re-open it', async () => {
    const { x: wd, tmp, dirs } = await world();
    const allowed = path.join(tmp, 'cc-socks', 'l.sock');
    const steps: Step[] = [];
    for (const [name, d] of Object.entries(dirs)) steps.push([`${name}_bind`, 'bind', path.join(d, 'cc-socks', 'x.sock')], [`${name}_conn`, 'conn', path.join(d, 'cc-socks', 'l.sock')], [`${name}_file`, 'file', path.join(d, 'cc-socks', 'f')]);
    steps.push(['plain_bind', 'bind', path.join(tmp, 'plain', 'x.sock')], ['plain_file', 'file', path.join(tmp, 'plain', 'f')]);
    const res = run(wd, tmp, steps, { allowUnix: [allowed, path.join(tmp, 'plain', 'l.sock')] });
    for (const name of Object.keys(dirs)) expect({ name, bind: res[`${name}_bind`], conn: res[`${name}_conn`], file: res[`${name}_file`] }).toEqual({ name, bind: 'EPERM', conn: 'EPERM', file: 'EPERM' });
    expect({ bind: res.plain_bind, file: res.plain_file }).toEqual({ bind: 'ok', file: 'ok' });
    // the control for the allowUnix claim: the SAME guard does open the plain socket it names
    const ctl = run(wd, tmp, [['plain_conn', 'conn', path.join(tmp, 'plain', 'l.sock')], ['inbox_conn', 'conn', allowed]], { allowUnix: [allowed, path.join(tmp, 'plain', 'l.sock')] });
    expect(ctl).toEqual({ plain_conn: 'ok', inbox_conn: 'EPERM' });
  }, 60_000);
});
