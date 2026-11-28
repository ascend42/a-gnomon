/**
 * T-2026-11-28-004: one REAL claude turn through the relay to a stub server under the real `mod-mcp` profile. Gated:
 * runs only with GNOMON_REAL_CLAUDE=1 (it spends a haiku turn on the human's subscription). The method is the relay
 * probe's (item-4-relay-probe.md): the kernel argv, --setting-sources '', --strict-mcp-config, CLAUDE and MCP vars
 * stripped from the child env, the SDK server answered over the control channel. Claude is killed at the end.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RelaySpec } from '../src/kernel/desk/mcp-passthrough.js';
import type { SessionPolicyInput } from '../src/kernel/manifest/policy.js';
import { ModMcpRelay } from '../src/kernel/modhost/mcp-relay.js';
import { prepareRelaySpawn, removeRelayDirs } from '../src/kernel/modhost/mcp-relay-spawn.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { mcpMessageLine, mcpResponseLine } from '../src/adapters/claude-code/adapter.js';
import { waitFor } from './session-helpers.js';

const CLAUDE = path.join(os.homedir(), '.local', 'bin', 'claude');
const RUN = process.env.GNOMON_REAL_CLAUDE === '1' && darwinFloor().ok && fs.existsSync(CLAUDE);
const STUB = path.join(import.meta.dirname, 'fixtures', 'relay-stub-server.mjs');

describe.skipIf(!RUN)('a real claude turn through the relay (GNOMON_REAL_CLAUDE=1)', () => {
  it('claude calls mcp__gm_test_stub__echo and gets the sandboxed stub server\'s answer', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-relay-claude-')));
    const home = path.join(root, 'gnomon-home');
    const cwd = path.join(root, 'repo');
    for (const d of [path.join(home, 'keys'), path.join(home, 'sessions', 'rc'), cwd]) fs.mkdirSync(d, { recursive: true });
    const server = 'gm_test_stub';
    fs.writeFileSync(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { [server]: { type: 'sdk', name: server } } }));
    fs.writeFileSync(path.join(root, 'policy.json'), JSON.stringify({ permissions: { deny: [], ask: ['Bash', 'Edit', 'Write'] } }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT$|MCP_)/.test(k))) as Record<string, string>;
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--permission-prompt-tool', 'stdio', '--session-id', randomUUID(), '--settings', path.join(root, 'policy.json'), '--setting-sources', '', '--mcp-config', path.join(root, 'mcp.json'), '--strict-mcp-config', '--model', 'haiku', '--no-session-persistence'];
    const child = spawn(CLAUDE, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const write = (l: string): void => void child.stdin.write(l);
    const spec: RelaySpec = { mod: 'test.stub', server, launch: { command: fs.realpathSync(process.execPath), args: [STUB], env: {} }, launchHash: 'h', tier: 'local', grant: { writeRoots: [], credentials: [] }, ungranted: [], extended: false };
    const policyInput: SessionPolicyInput = { home, cwd, userClaudeDir: path.join(os.homedir(), '.claude'), userHome: os.homedir(), managedSettingsPaths: [], linkedFolders: [], endpointPort: null, homeReadable: [{ path: path.join(home, 'sessions', 'rc'), match: 'subpath' }] };
    const methods: string[] = [];
    const dirs: string[] = [];
    let started = false;
    const relay = new ModMcpRelay([spec], {
      spawn: async (s, attempt) => {
        const r = await prepareRelaySpawn(s, { home, hsid: 'rc', hsidShort: 'rc', userHome: os.homedir(), policyInput, extras: { uid: process.getuid?.() ?? 0, tmpdir: os.tmpdir(), home: os.homedir(), roots: [cwd] }, sessionEnv: { PATH: '/usr/bin:/bin' }, projectDir: cwd, roots: [cwd], index: 0 }, attempt);
        dirs.push(...r.dirs);
        started = true;
        return { child: r.child, profileHash: r.profileHash };
      },
      answer: (id, resp) => write(mcpResponseLine(id, resp)),
      notify: (srv, m) => write(mcpMessageLine(`relay-${randomUUID()}`, srv, m)),
      roots: () => [cwd],
      event: () => undefined,
    });
    let result = '';
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let o: Record<string, unknown>;
        try {
          o = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (o.type === 'control_request') {
          const r = o.request as Record<string, unknown>;
          if (r.subtype === 'mcp_message' && r.server_name === server) {
            methods.push(String((r.message as Record<string, unknown>).method ?? 'response'));
            relay.onMessage(server, String(o.request_id), r.message);
          } else if (r.subtype === 'can_use_tool') write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: r.input ?? {} } } })}\n`);
          else write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: 'unsupported' } })}\n`);
        } else if (o.type === 'result') result = String(o.result ?? '');
      }
    });
    try {
      write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Call the mcp__${server}__echo tool with v set to "relay-ok", then reply with exactly the text it returned.` }] } })}\n`);
      expect(await waitFor(() => result !== '', 150_000, 200)).toBe(true);
      expect(started).toBe(true);
      expect(methods).toContain('initialize');
      expect(methods).toContain('tools/call');
      expect(result).toContain('echo:relay-ok');
      fs.writeFileSync(path.join(import.meta.dirname, '..', '..', '..', '.relay-logs', 'real-claude.txt'), `${JSON.stringify({ methods, result })}\n`);
    } finally {
      child.kill('SIGKILL');
      await relay.close();
      removeRelayDirs(home, 'rc', dirs);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
