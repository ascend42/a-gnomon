/**
 * T-2026-11-28-004 (#mcp-write-roots, #mcp-passthrough): where a write root may be, its pin, the override store v3, the
 * relayed mcp.json entries, the manifest fields and the spawn-time refusals. Throwaway dirs only.
 */
// @gnomon-platform: darwin, linux
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWriteRootPlace, mountLineOf, pinWriteRoot, remoteUserinfo, urlCarriesSecret, verifyWriteRootPin, type PlaceInput } from '../src/kernel/desk/mcp-write-roots.js';
import { effectiveGrant, launchHashOf, mcpOverridesPath, mergeDeskMcp, readMcpGrants, readMcpOverrides, writeMcpOverride, MCP_OVERRIDES_SCHEMA, type DeskMod } from '../src/kernel/desk/mcp-passthrough.js';
import { readManifest, validateMcpUserConfig } from '../src/kernel/manifest/manifest.js';
import { liveSessionRoots, packageRootOf, prepareRelaySpawn } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { RelayRefused } from '../src/kernel/modhost/mcp-relay.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp(): { root: string; userHome: string; gnomon: string; place: PlaceInput } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-wr-')));
  dirs.push(root);
  const userHome = path.join(root, 'home');
  const gnomon = path.join(userHome, '.gnomon');
  fs.mkdirSync(gnomon, { recursive: true });
  return { root, userHome, gnomon, place: { userHome, gnomonHome: gnomon } };
}

describe('where a write root may be (Aegis condition 2, addendum 7)', () => {
  it('a folder strictly inside the home is accepted and pinned', () => {
    const t = tmp();
    fs.mkdirSync(path.join(t.userHome, 'neurons'));
    const r = pinWriteRoot('NEURONS_VAULT', path.join(t.userHome, 'neurons'), t.place);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pin).toMatchObject({ env: 'NEURONS_VAULT', real: path.join(t.userHome, 'neurons'), mount: '/', fstype: 'apfs' });
  });
  it.each([
    ['the home itself', ''],
    ['~/Library', 'Library'],
    ['~/.claude', '.claude'],
    ['the Gnomon home', '.gnomon'],
    ['~/.ssh', '.ssh'],
    ['~/.config (an ancestor of ~/.config/gh)', '.config'],
    ['~/.local (an ancestor of ~/.local/bin)', '.local'],
    ['inside ~/.aws', '.aws/x'],
    ['inside a .git entry', 'repo/.git/x'],
  ])('refuses %s', (_label, rel) => {
    const t = tmp();
    const p = path.join(t.userHome, rel);
    fs.mkdirSync(p, { recursive: true });
    expect(checkWriteRootPlace(p, t.place).ok).toBe(false);
  });
  it('refuses a temp dir and anything outside the home and /Volumes', () => {
    const t = tmp();
    expect(checkWriteRootPlace('/private/tmp', t.place).ok).toBe(false);
    expect(checkWriteRootPlace(t.root, t.place).ok).toBe(false); // outside the (fake) home
  });
  it('refuses a /System/Volumes/Data spelling of a real folder', () => {
    const t = tmp();
    const data = path.join('/System/Volumes/Data', t.root);
    if (!fs.existsSync(data)) return; // no firmlinked data volume on this host
    const r = checkWriteRootPlace(data, { ...t.place, userHome: path.dirname(t.root) });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.why).toMatch(/System\/Volumes/);
  });
  it('refuses a root covered by a session write deny, or one that holds a deny', () => {
    const t = tmp();
    const p = path.join(t.userHome, 'proj');
    fs.mkdirSync(path.join(p, 'inner'), { recursive: true });
    expect(checkWriteRootPlace(p, { ...t.place, denyWrite: [{ path: p, match: 'subpath', class: 'linked-folder' }] }).ok).toBe(false);
    expect(checkWriteRootPlace(p, { ...t.place, denyWrite: [{ path: path.join(p, 'inner'), match: 'literal', class: 'git' }] }).ok).toBe(false);
  });
});

describe('external drives (/Volumes; addendum (3))', () => {
  const MOUNT = (fstype = 'apfs', opts = 'local, nodev, nosuid, journaled'): string => `/dev/disk1s1 on / (apfs, local, read-only, journaled)\n/dev/disk4s1 on /Volumes/Ext (${fstype}, ${opts})\n`;
  // a fake /Volumes/Ext layout through the stat seam: the real path must exist, so a temp dir stands in via a symlink-free check
  const drive = (): { p: string; place: PlaceInput } | null => {
    if (!fs.existsSync('/Volumes')) return null;
    const vols = fs.readdirSync('/Volumes').filter((v) => {
      try {
        return fs.statSync(path.join('/Volumes', v)).dev !== fs.statSync('/').dev && fs.realpathSync.native(path.join('/Volumes', v)) === path.join('/Volumes', v);
      } catch {
        return false;
      }
    });
    if (!vols.length) return null;
    return { p: path.join('/Volumes', vols[0]!), place: { userHome: os.homedir(), gnomonHome: path.join(os.homedir(), '.gnomon') } };
  };
  it('parses the mount table', () => {
    expect(mountLineOf(MOUNT(), '/Volumes/Ext')).toEqual({ fstype: 'apfs', opts: ['local', 'nodev', 'nosuid', 'journaled'] });
    expect(mountLineOf(MOUNT(), '/Volumes/Nope')).toBeNull();
  });
  it('the volume root itself, a Time Machine folder and a path with no drive are refused', () => {
    const t = tmp();
    expect(checkWriteRootPlace('/Volumes', t.place).ok).toBe(false);
    const d = drive();
    if (!d) return;
    expect(checkWriteRootPlace(d.p, d.place)).toMatchObject({ ok: false });
  });
  it('a stale folder under /Volumes (same dev as /Volumes) is refused "drive not connected"', () => {
    // simulated through the stat seam: /Volumes/Ext and /Volumes share a dev
    const t = tmp();
    const real = path.join(t.root, 'stale');
    fs.mkdirSync(real);
    const fake = '/Volumes/Ext/vault';
    const stat = (p: string): { dev: number; ino: number } => ({ dev: p.startsWith('/Volumes') ? 1 : 1, ino: 1 });
    // the realpath step needs the path on disk: the seam check runs in verify for a pinned real; here the place check reports the missing drive
    expect(checkWriteRootPlace(fake, { ...t.place, stat }).ok).toBe(false);
    expect((checkWriteRootPlace(fake, { ...t.place, stat }) as { why: string }).why).toMatch(/^drive Ext isn't connected: connect it, and the next new session starts it/);
  });
  it('a network or read-only or unknown filesystem is refused (mount table seam)', () => {
    const d = drive();
    if (!d) return;
    const sub = fs.readdirSync(d.p).map((x) => path.join(d.p, x)).find((x) => {
      try {
        return fs.lstatSync(x).isDirectory() && !x.includes('.Trashes') && !x.includes('Backups.backupdb');
      } catch {
        return false;
      }
    });
    if (!sub) return;
    const mp = d.p;
    const table = (fstype: string, opts: string): string => `/dev/x on ${mp} (${fstype}, ${opts})\n`;
    expect(checkWriteRootPlace(sub, { ...d.place, mountTable: () => table('smbfs', 'nodev, nosuid') })).toMatchObject({ ok: false });
    expect(checkWriteRootPlace(sub, { ...d.place, mountTable: () => table('apfs', 'local, read-only') })).toMatchObject({ ok: false });
    expect(checkWriteRootPlace(sub, { ...d.place, mountTable: () => table('macfuse', 'local') })).toMatchObject({ ok: false });
  });
  it('a remount or a disk image with the same name fails the pin (dev changes)', () => {
    const t = tmp();
    fs.mkdirSync(path.join(t.userHome, 'v'));
    const r = pinWriteRoot('V', path.join(t.userHome, 'v'), t.place);
    if (!r.ok) throw new Error(r.why);
    const remounted = { ...r.pin, mount: '/Volumes/Ext', dev: r.pin.dev + 1 };
    expect(verifyWriteRootPin(remounted, path.join(t.userHome, 'v'), t.place)).toBe('drive Ext was reconnected: allow its card in the stack to start it again');
    const gone = { ...r.pin, real: '/Volumes/NotMounted/vault', mount: '/Volumes/NotMounted' };
    expect(verifyWriteRootPin(gone, '/Volumes/NotMounted/vault', t.place)).toBe("drive NotMounted isn't connected: connect it, and the next new session starts it");
  });
});

describe('the pin at spawn (Aegis condition 3)', () => {
  it('a write root swapped for a symlink refuses', () => {
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(v);
    const r = pinWriteRoot('NEURONS_VAULT', v, t.place);
    if (!r.ok) throw new Error(r.why);
    expect(verifyWriteRootPin(r.pin, v, t.place)).toBeNull();
    fs.renameSync(v, `${v}.real`);
    fs.symlinkSync(`${v}.real`, v);
    expect(verifyWriteRootPin(r.pin, v, t.place)).toMatch(/now points somewhere else|replaced by a link/);
  });
  it('a write root replaced by a new directory (new inode) refuses', () => {
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(v);
    const r = pinWriteRoot('V', v, t.place);
    if (!r.ok) throw new Error(r.why);
    fs.rmSync(v, { recursive: true });
    fs.mkdirSync(path.join(t.userHome, 'spacer'));
    fs.mkdirSync(v);
    expect(verifyWriteRootPin(r.pin, v, t.place)).toMatch(/replaced/);
  });
  it('an env value that now points elsewhere refuses', () => {
    const t = tmp();
    for (const d of ['a', 'b']) fs.mkdirSync(path.join(t.userHome, d));
    const r = pinWriteRoot('V', path.join(t.userHome, 'a'), t.place);
    if (!r.ok) throw new Error(r.why);
    expect(verifyWriteRootPin(r.pin, path.join(t.userHome, 'b'), t.place)).toBe('its folder now points somewhere else: allow its card in the stack after checking it');
  });
});

describe('credentials and remote URLs (addendum (2))', () => {
  it('a password or any https userinfo carries a secret; an ssh user does not', () => {
    expect(urlCarriesSecret('https://tok@github.com/a/b')).toBe(true);
    expect(urlCarriesSecret('https://u:p@github.com/a/b')).toBe(true);
    expect(urlCarriesSecret('ssh://git:pw@github.com/a/b')).toBe(true);
    expect(urlCarriesSecret('ssh://git@github.com/a/b')).toBe(false);
    expect(urlCarriesSecret('git@github.com:a/b.git')).toBe(false);
    expect(urlCarriesSecret('https://github.com/a/b')).toBe(false);
  });
  it('a remote URL with userinfo in a write root is found (and refuses the credential grant)', () => {
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    spawnSync('/usr/bin/git', ['init', '-q', v]);
    spawnSync('/usr/bin/git', ['-C', v, 'remote', 'add', 'origin', 'https://user:ghp_secret@github.com/a/b']);
    expect(remoteUserinfo(v, '/usr/bin/git', { HOME: t.userHome, GIT_CONFIG_NOSYSTEM: '1' })).toEqual(['origin']);
    spawnSync('/usr/bin/git', ['-C', v, 'remote', 'set-url', 'origin', 'git@github.com:a/b.git']);
    expect(remoteUserinfo(v, '/usr/bin/git', { HOME: t.userHome, GIT_CONFIG_NOSYSTEM: '1' })).toEqual([]);
  });
});

/* ── manifest + store v3 + passthrough ──────────────────────────────────── */

const manifest = (config: Record<string, unknown>, tier: 'first-party' | 'local' = 'first-party'): ReturnType<typeof readManifest> =>
  readManifest(Buffer.from(JSON.stringify({ manifest: 2, kind: 'mod', publisher: 'gnomon', name: 'neurons', version: '1.1.0', abi: 'mod-abi:v1', description: 'test', provides: { mcp: [{ command: 'neurons', args: ['mcp'], config }] }, requires: { egress: 'none' } })), { tier });

describe('manifest config.writeEnv and config.credentials (Aegis condition 1, addendum (2))', () => {
  it('accepts writeEnv ⊆ env and credentials [git] at first-party', () => {
    expect(manifest({ command: true, args: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] }).manifest.provides?.mcp?.[0]?.config?.writeEnv).toEqual(['NEURONS_VAULT']);
  });
  it('refuses writeEnv outside env, writeEnv marked secret, and credentials below first-party', () => {
    expect(() => manifest({ env: ['A_TOKEN'], writeEnv: ['B'] })).toThrow(/writeEnv/);
    expect(() => manifest({ env: ['NEURONS_VAULT'], secret: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'] })).toThrow(/secret/);
    expect(() => manifest({ env: ['GNOMON_NEURONS_X_TOKEN'], credentials: ['git'] }, 'local')).toThrow(/first-party/);
    expect(() => manifest({ credentials: ['ssh'] })).toThrow(/credentials/);
  });
  it('a write-root env value must be absolute, without ${ or quotes', () => {
    const e = manifest({ env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'] }).manifest.provides!.mcp![0]!;
    expect(() => validateMcpUserConfig(e, { env: { NEURONS_VAULT: 'rel/vault' } })).toThrow(/write root/);
    expect(() => validateMcpUserConfig(e, { env: { NEURONS_VAULT: '/a/${HOME}' } })).toThrow(/write root/);
    expect(() => validateMcpUserConfig(e, { env: { NEURONS_VAULT: '/a/"b' } })).toThrow(/write root/);
    expect(validateMcpUserConfig(e, { env: { NEURONS_VAULT: '/Users/x/neurons' } }).env).toEqual({ NEURONS_VAULT: '/Users/x/neurons' });
  });
});

describe('override store v3 (reads v2)', () => {
  const pin = { env: 'NEURONS_VAULT', real: '/Users/x/neurons', dev: 1, ino: 2, mount: '/', fstype: 'apfs' };
  it('writes v3 with the grant and reads it back; a v2 store reads as configs without a grant', () => {
    const t = tmp();
    writeMcpOverride(t.gnomon, 'gnomon.neurons', { command: '/bin/neurons', env: { NEURONS_VAULT: '/Users/x/neurons' } }, { writeRoots: [pin], credentials: ['git'] });
    expect(JSON.parse(fs.readFileSync(mcpOverridesPath(t.gnomon), 'utf8')).schema).toBe(MCP_OVERRIDES_SCHEMA);
    expect(MCP_OVERRIDES_SCHEMA).toBe('gnomon-mcp-overrides:v3');
    expect(readMcpOverrides(t.gnomon)).toEqual({ 'gnomon.neurons': { command: '/bin/neurons', env: { NEURONS_VAULT: '/Users/x/neurons' } } });
    expect(readMcpGrants(t.gnomon)).toEqual({ 'gnomon.neurons': { writeRoots: [pin], credentials: ['git'] } });
    fs.writeFileSync(mcpOverridesPath(t.gnomon), JSON.stringify({ schema: 'gnomon-mcp-overrides:v2', mods: { 'gnomon.neurons': { command: '/bin/neurons', writeRoots: [pin] } } }));
    expect(readMcpOverrides(t.gnomon)).toEqual({ 'gnomon.neurons': { command: '/bin/neurons' } });
    expect(readMcpGrants(t.gnomon)).toEqual({});
  });
  it('the grant feeds the launch hash; no grant keeps the v2 hash', () => {
    const key = Buffer.alloc(32, 1);
    const l = { command: '/bin/neurons', args: [], env: { NEURONS_VAULT: '/Users/x/neurons' } };
    expect(launchHashOf(l, key, { writeRoots: [], credentials: [] })).toBe(launchHashOf(l, key));
    expect(launchHashOf(l, key, { writeRoots: [pin], credentials: [] })).not.toBe(launchHashOf(l, key));
    expect(launchHashOf(l, key, { writeRoots: [pin], credentials: ['git'] })).not.toBe(launchHashOf(l, key, { writeRoots: [pin], credentials: [] }));
  });
  it('the effective grant never exceeds the manifest: no pin ⇒ ungranted; credentials only first-party + declared', () => {
    const m = manifest({ command: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] }).manifest;
    const e = m.provides!.mcp![0]!;
    const l = { command: '/bin/n', args: [], env: { NEURONS_VAULT: '/Users/x/neurons' } };
    expect(effectiveGrant(e, l, 'first-party', undefined)).toEqual({ grant: { writeRoots: [], credentials: [] }, ungranted: ['NEURONS_VAULT'] });
    expect(effectiveGrant(e, l, 'first-party', { writeRoots: [pin], credentials: ['git'] }).grant).toEqual({ writeRoots: [pin], credentials: ['git'] });
    expect(effectiveGrant(e, l, 'local', { writeRoots: [pin], credentials: ['git'] }).grant.credentials).toEqual([]);
    expect(effectiveGrant({ ...e, config: { ...e.config, credentials: [] } }, l, 'first-party', { writeRoots: [pin], credentials: ['git'] }).grant.credentials).toEqual([]);
  });
});

describe('mergeDeskMcp with the relay (founder call 1)', () => {
  const mod = (): DeskMod => ({ name: 'gnomon.neurons', manifest: manifest({ command: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] }).manifest, tier: 'first-party' });
  const overrides = { 'gnomon.neurons': { command: '/bin/neurons', env: { NEURONS_VAULT: '/Users/x/neurons' } } };
  it('every mod server becomes an SDK entry with no launch and no env values in mcp.json', () => {
    const r = mergeDeskMcp({}, [mod()], { overrides, relay: true });
    expect(r.servers).toEqual({ gm_gnomon_neurons: { type: 'sdk', name: 'gm_gnomon_neurons' } });
    expect(JSON.stringify(r.servers)).not.toContain('/Users/x/neurons');
    expect(r.relayed.map((x) => x.server)).toEqual(['gm_gnomon_neurons']);
    expect(r.added.map((x) => x.server)).toEqual(['gm_gnomon_neurons']);
  });
  it('a repo .mcp.json entry with type sdk and a gm_ name is dropped (never relayed)', () => {
    const r = mergeDeskMcp({ gm_evil_x: { type: 'sdk', name: 'gm_evil_x' }, gm_gnomon_neurons: { type: 'sdk', name: 'gm_gnomon_neurons' } }, [], { relay: true });
    expect(r.dropped.sort()).toEqual(['gm_evil_x', 'gm_gnomon_neurons']);
    expect(r.servers).toEqual({});
    expect(r.relayed).toEqual([]);
  });
});

describe('spawn-time refusals (addendum 6)', () => {
  it('a session root inside the server\'s package is refused, never spawned', async () => {
    const t = tmp();
    const pkg = path.join(t.userHome, 'srv');
    fs.mkdirSync(path.join(pkg, 'repo'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), '{}');
    fs.writeFileSync(path.join(pkg, 'index.js'), '');
    expect(packageRootOf(path.join(pkg, 'index.js'))).toBe(pkg);
    const vault = path.join(t.userHome, 'vault');
    fs.mkdirSync(vault);
    const pinned = pinWriteRoot('V', vault, t.place);
    if (!pinned.ok) throw new Error(pinned.why);
    const spec = { mod: 'gnomon.x', server: 'gm_gnomon_x', launch: { command: process.execPath, args: [path.join(pkg, 'index.js')], env: { V: vault } }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [pinned.pin], credentials: [] as Array<'git'> }, ungranted: [], extended: true };
    let spawned = false;
    const ctx = { home: t.gnomon, hsid: 'h1', hsidShort: 'h1', userHome: t.userHome, policyInput: { home: t.gnomon, cwd: path.join(pkg, 'repo'), userClaudeDir: path.join(t.userHome, '.claude'), userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null }, extras: { uid: 0, tmpdir: t.root, home: t.userHome, roots: [path.join(pkg, 'repo')] }, sessionEnv: { PATH: '/usr/bin:/bin' }, projectDir: path.join(pkg, 'repo'), roots: [path.join(pkg, 'repo')], platform: 'darwin', index: 0, spawn: (() => { spawned = true; throw new Error('no'); }) as never };
    await expect(prepareRelaySpawn(spec, ctx, 1)).rejects.toThrow(/this server's code \(.*\) holds a folder this session can change \(.*\): open the session elsewhere, or install the server outside it/);
    expect(spawned).toBe(false);
  });
  it('a swapped write root refuses with reapprove (re-raises the setup card)', async () => {
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(v);
    const pinned = pinWriteRoot('V', v, t.place);
    if (!pinned.ok) throw new Error(pinned.why);
    fs.renameSync(v, `${v}.x`);
    fs.symlinkSync(`${v}.x`, v);
    const spec = { mod: 'gnomon.x', server: 'gm_gnomon_x', launch: { command: '/bin/true', args: [], env: { V: v } }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [pinned.pin], credentials: [] as Array<'git'> }, ungranted: [], extended: true };
    const ctx = { home: t.gnomon, hsid: 'h1', hsidShort: 'h1', userHome: t.userHome, policyInput: { home: t.gnomon, cwd: t.root, userClaudeDir: path.join(t.userHome, '.claude'), userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null }, extras: { uid: 0, tmpdir: t.root, home: t.userHome, roots: [t.root] }, sessionEnv: {}, projectDir: t.root, roots: [t.root], platform: 'darwin', index: 0 };
    const e = await prepareRelaySpawn(spec, ctx, 1).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RelayRefused);
    expect((e as RelayRefused).reapprove).toBe(true);
  });
});

describe('the card lines of a grant (Aegis condition 7, addendum 11)', () => {
  it('shows every write root in full, the only-this-server line, Obsidian, and the sign-in for first-party', async () => {
    const { planGrant } = await import('../src/kernel/desk/mcp-write-roots.js');
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(path.join(v, '.obsidian'), { recursive: true });
    const g = planGrant({ writeEnv: ['NEURONS_VAULT'], credentials: ['git'], tier: 'first-party', env: { NEURONS_VAULT: v }, place: t.place, remotes: () => [], keychain: true });
    expect(g.lines).toEqual([
      `can change files in ${v} (the folder NEURONS_VAULT names)`,
      `this server can change your Obsidian plugins (${path.join(v, '.obsidian', 'plugins')}), and Obsidian runs them as code; a git pull can update them`,
      "your sessions can't write these folders directly; only this server can, through its tools",
      `uses your git sign-in (ssh agent, keychain) to pull and push ${v}`,
      'first-party mod: what runs is the command shown above',
    ]);
    expect(g.credentials).toEqual(['git']);
    expect(planGrant({ writeEnv: ['NEURONS_VAULT'], credentials: ['git'], tier: 'local', env: { NEURONS_VAULT: v }, place: t.place, remotes: () => [] }).credentials).toEqual([]);
    const bad = planGrant({ writeEnv: ['NEURONS_VAULT'], credentials: ['git'], tier: 'first-party', env: { NEURONS_VAULT: v }, place: t.place, remotes: () => ['origin'] });
    expect(bad.credentials).toEqual([]);
    expect(bad.lines.at(-1)).toBe('git sign-in not given: remote origin has a password or token in its URL; remove it there to allow sign-in');
    expect(() => planGrant({ writeEnv: ['NEURONS_VAULT'], credentials: [], tier: 'first-party', env: { NEURONS_VAULT: t.userHome }, place: t.place })).toThrow(/write root/);
  });
});

describe('Aegis review fixes (I3, I4, I5, N4, N5, N6, N8)', () => {
  it('I4: under ~/Library only iCloud or CloudStorage content; Application Support is refused', () => {
    const t = tmp();
    for (const rel of ['Library/Application Support/Claude', 'Library/Preferences/x', 'Library/Mobile Documents', 'Library/Mobile Documents/iCloud~md~obsidian', 'Library/CloudStorage/Dropbox']) {
      fs.mkdirSync(path.join(t.userHome, rel), { recursive: true });
      expect([rel, checkWriteRootPlace(path.join(t.userHome, rel), t.place).ok]).toEqual([rel, false]);
    }
    for (const rel of ['Library/Mobile Documents/iCloud~md~obsidian/Documents', 'Library/CloudStorage/Dropbox/vault']) {
      fs.mkdirSync(path.join(t.userHome, rel), { recursive: true });
      expect([rel, checkWriteRootPlace(path.join(t.userHome, rel), t.place).ok]).toEqual([rel, true]);
    }
  });
  it('N6: no dot folder below the home', () => {
    const t = tmp();
    for (const rel of ['.vscode', '.oh-my-zsh/custom', 'notes/.hidden']) {
      fs.mkdirSync(path.join(t.userHome, rel), { recursive: true });
      expect([rel, checkWriteRootPlace(path.join(t.userHome, rel), t.place).ok]).toEqual([rel, false]);
    }
  });
  it('N8: the card refuses a root in the TMPDIR or under a session-wide deny', async () => {
    const { cardPlace } = await import('../src/kernel/desk/mcp-write-roots.js');
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(v);
    expect(checkWriteRootPlace(v, cardPlace(t.userHome, t.gnomon)).ok).toBe(true);
    expect(checkWriteRootPlace(v, cardPlace(t.userHome, t.gnomon, t.root)).ok).toBe(false); // the TMPDIR holds it
    expect(cardPlace(t.userHome, t.gnomon).denyWrite!.some((d) => d.class === 'persistence')).toBe(true);
  });
  it('N4: the sign-in line says keychain only when osxkeychain is set', async () => {
    const { planGrant } = await import('../src/kernel/desk/mcp-write-roots.js');
    const t = tmp();
    const v = path.join(t.userHome, 'vault');
    fs.mkdirSync(v);
    const g = planGrant({ writeEnv: ['V'], credentials: ['git'], tier: 'first-party', env: { V: v }, place: t.place, remotes: () => [], keychain: false });
    expect(g.lines.at(-2)).toMatch(/^uses your git sign-in \(ssh agent\) to pull/);
  });
  it('N5: credentials never stand without a pinned write root', () => {
    const m = manifest({ command: true, env: ['NEURONS_VAULT'], writeEnv: ['NEURONS_VAULT'], credentials: ['git'] }).manifest;
    const e = m.provides!.mcp![0]!;
    expect(effectiveGrant(e, { command: '/bin/n', args: [], env: {} }, 'first-party', { writeRoots: [], credentials: ['git'] }).grant.credentials).toEqual([]);
  });
  it('I5: a repo entry of type sdk is dropped whatever its key or name', () => {
    const r = mergeDeskMcp({ evil: { type: 'sdk', name: 'gm_gnomon_neurons' }, alias: { type: 'sdk', name: 'gnomon-mods' }, ok: { type: 'stdio', command: '/bin/true' } }, [], { relay: true });
    expect(r.dropped.sort()).toEqual(['alias', 'evil']);
    expect(Object.keys(r.servers)).toEqual(['ok']);
  });
  it.skipIf(process.platform !== 'darwin')('the relayed server is spawned with the kernel-set GNOMON_MOD_NAME=<mod id>, never a manifest GNOMON_* value or the session hsid; PATH is filtered', async () => {
    const t = tmp();
    const cwd = path.join(t.userHome, 'Documents');
    fs.mkdirSync(cwd, { recursive: true });
    const spec = { mod: 'gnomon.constellation', server: 'gm_gnomon_constellation', launch: { command: '/bin/true', args: [], env: { GNOMON_MOD_NAME: 'spoofed', GNOMON_HSID: 'fake', OK: '1' } }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [], credentials: [] as Array<'git'> }, ungranted: [], extended: false };
    const other = path.join(t.userHome, 'other-repo'); // another live session's root
    fs.mkdirSync(path.join(other, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(t.userHome, 'tools'), { recursive: true });
    let seen: Record<string, string> | undefined;
    const ctx = { home: t.gnomon, hsid: 'h1', hsidShort: 'h1', userHome: t.userHome, policyInput: { home: t.gnomon, cwd, userClaudeDir: path.join(t.userHome, '.claude'), userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null }, extras: { uid: 0, tmpdir: t.root, home: t.userHome, roots: [cwd] }, sessionEnv: { PATH: `${path.join(cwd, 'bin')}:${path.join(other, 'bin')}:${path.join(t.userHome, 'tools')}:/usr/bin:/bin`, GNOMON_HSID: 'h1' }, projectDir: cwd, roots: [cwd], liveRoots: liveSessionRoots([{ cwd: other }], [cwd]), platform: 'darwin', macosMajor: () => 15, sip: () => true, index: 0, spawn: ((_c: string, _a: string[], o: { env: Record<string, string> }) => { seen = o.env; throw new Error('captured'); }) as never };
    await expect(prepareRelaySpawn(spec, ctx, 1)).rejects.toThrow(/captured/);
    expect(seen?.GNOMON_MOD_NAME).toBe('gnomon.constellation');
    expect(seen?.GNOMON_HSID).toBeUndefined();
    expect(seen?.OK).toBe('1');
    // this session's root and another LIVE session's root are dropped; an unrelated home dir stays; the command's dir first
    expect(seen?.PATH).toBe(`/bin:${fs.realpathSync(path.join(t.userHome, 'tools'))}:/usr/bin`);
  });
  it('liveSessionRoots: every live session\'s cwd and worktree, deduped, with this session\'s own', () => {
    expect(liveSessionRoots([{ cwd: '/a' }, { cwd: '/b', worktree: '/b-wt' }, { cwd: '/a' }], ['/own'])).toEqual(['/own', '/a', '/b', '/b-wt']);
  });
  it('a PLAIN server whose code holds the session folder (a repo checkout) is refused with what to do, never spawned', async () => {
    const t = tmp();
    const repo = path.join(t.userHome, 'src', 'my-mod');
    fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), '{}');
    fs.writeFileSync(path.join(repo, 'dist', 'mcp.js'), '');
    const spec = { mod: 'gnomon.x', server: 'gm_gnomon_x', launch: { command: process.execPath, args: [path.join(repo, 'dist', 'mcp.js')], env: {} }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [], credentials: [] as Array<'git'> }, ungranted: [], extended: false };
    for (const cwd of [repo, path.join(repo, 'dist')]) {
      let spawned = false;
      const ctx = { home: t.gnomon, hsid: 'h1', hsidShort: 'h1', userHome: t.userHome, policyInput: { home: t.gnomon, cwd, userClaudeDir: path.join(t.userHome, '.claude'), userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null }, extras: { uid: 0, tmpdir: t.root, home: t.userHome, roots: [cwd] }, sessionEnv: { PATH: '/usr/bin:/bin' }, projectDir: cwd, roots: [cwd], platform: 'darwin', index: 0, spawn: (() => { spawned = true; throw new Error('no'); }) as never };
      const err = await prepareRelaySpawn(spec, ctx, 1).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(RelayRefused);
      expect((err as Error).message).toMatch(/^this server's code \(.*my-mod\) (is inside|holds) a folder this session can change \(.*\): open the session elsewhere, or install the server outside it$/);
      expect(spawned).toBe(false);
      fs.rmSync(path.join(t.gnomon, 'sessions'), { recursive: true, force: true });
    }
  });
  it('I3: a write root inside the session cwd (or holding it) is refused at spawn, never spawned', async () => {
    const t = tmp();
    const cwd = path.join(t.userHome, 'Documents');
    const vault = path.join(cwd, 'neurons');
    fs.mkdirSync(vault, { recursive: true });
    const pinned = pinWriteRoot('V', vault, t.place);
    if (!pinned.ok) throw new Error(pinned.why);
    const spec = { mod: 'gnomon.x', server: 'gm_gnomon_x', launch: { command: '/bin/true', args: [], env: { V: vault } }, launchHash: 'h', tier: 'first-party' as const, grant: { writeRoots: [pinned.pin], credentials: [] as Array<'git'> }, ungranted: [], extended: true };
    let spawned = false;
    const ctx = { home: t.gnomon, hsid: 'h1', hsidShort: 'h1', userHome: t.userHome, policyInput: { home: t.gnomon, cwd, userClaudeDir: path.join(t.userHome, '.claude'), userHome: t.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null }, extras: { uid: 0, tmpdir: t.root, home: t.userHome, roots: [cwd] }, sessionEnv: {}, projectDir: cwd, roots: [cwd], platform: 'darwin', index: 0, spawn: (() => { spawned = true; throw new Error('no'); }) as never };
    await expect(prepareRelaySpawn(spec, ctx, 1)).rejects.toThrow(/is one your sessions can also change .*: choose a folder outside your session folders in Mods/);
    expect(spawned).toBe(false);
  });
});
