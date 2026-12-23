// @gnomon-platform: darwin
/**
 * T-2026-12-23-006 / -013 (Aegis, text that can freeze the kernel): a Bash command has no length limit, and every request
 * runs the whole permission path on the kernel's one thread. A 1 MB command goes through a REAL #supervisor and
 * #approval-broker with the FAKE claude (test/fixtures/fake-claude.mjs permissionAsk), and the event loop is watched: no
 * step may hold it for LIMIT_MS. Never the real claude.
 */
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { KeyRing, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { RuleBook } from '../src/kernel/supervisor/rules.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { sessionWorld, setMode, trace, waitFor, type SessionWorld } from './session-helpers.js';

const SANDBOX_OK = darwinFloor().ok;
const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
const MB = 1024 * 1024;
const LIMIT_MS = 2_000;

let w: SessionWorld;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  w?.cleanup();
});

function rig() {
  w = sessionWorld();
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const book = new RuleBook({ principal: KERNEL, isKernelKey: (k) => k === 'kernel-key' });
  const log = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
    rows.push({ kind, payload });
    book.fold({ seq: rows.length, kind, principal: KERNEL, keyId: 'kernel-key', payload: structuredClone(payload) });
  };
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const fuse = new BudgetFuse({ kernel, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 50 });
  const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
  const broker = new ApprovalBroker({ kernel, kernelPrincipal: KERNEL, log, approvals: approvalsKeyFrom(new KeyRing(), () => undefined), presence, guiSessions: () => 1 });
  const sup = new SessionSupervisor({
    log, children, fuse, broker, home: w.home, userHome: w.userHome, kernelPrincipal: KERNEL, sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ HOME: w.userHome, PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 10_000, allowScripts: true,
    alwaysRule: (repoKey, tool, hash, input, ctx) => book.match(repoKey, tool, hash, input, ctx), runMode: () => ({ effective: 'auto-edits', ceiling: 'auto-edits' }),
  });
  live.push(() => children.stopAll('test-end'));
  return { rows, broker, sup };
}

/**
 * 1 MB is classified whole, then refused by the card's size cap (MAX_CARD_CHARS, 512 K). At 250 K (one shape: past the parser's cap
 * they all take the same steps) the card, its hash and
 * the rules run too (not nearer the cap: composing a card is linear but slow, near 1 s at 500 K on an idle machine, and a
 * busy one would fail the limit; a quadratic step at 250 K still takes far more than 2 s). Just under the shell parser's own cap (64 K) the parser, the read-only and auto-edits
 * checks and their glob work run. The session's mode is auto-edits: it runs every check ask does, and its own.
 */
const SIZES = [MB, 250_000, 60_000] as const;
type Shape = (size: number) => string;
const fill = (unit: string, head = '', tail = ''): Shape => (size) => `${head}${unit.repeat(Math.ceil(size / unit.length))}${tail}`;

describe.skipIf(!SANDBOX_OK)('a Bash command of 1 MB, 250 KB and 60 KB through the whole permission path', () => {
  it.each([
    ['one word', fill('a')],
    ['many words', fill('a ', 'echo ')],
    ['a dotted word after curl', fill('a.', 'curl ', '!')],
    ['words the parser refuses', fill('x ', 'echo "')],
    ['many commands', fill('ls;')],
    ['blank lines', fill('\n', 'ls', 'ls')],
    ['spaces', fill(' ', 'ls', 'x')],
    ['a slashed path', fill('a/', 'cat ')],
    ['stars', fill('a*', 'ls ')],
    ['a read-only command of many paths', fill('./a ', 'cat ')],
    ['a read-only command of many globs', fill('*a* ', 'ls ')],
    ['nested substitutions', fill('$(')],
    ['a git fetch of slashes', fill('/', 'git fetch https://h.example', 'x')],
    ['eval of eval', fill('eval ', '', 'x')],
    ['a here-document', fill('git a\n', 'cat <<E\n', 'E')],
    ['many redirects', fill('>a ', 'ls ')],
    ['many assignments', fill('A=1 ', '', 'ls')],
    ['braces', fill('{a,b}', 'ls ')],
    ['cd and list', fill('cd a;')],
  ])('%s: answered or carded, and the event loop is never held for 2 s', async (name, shape) => {
    for (const size of name === 'many words' ? SIZES : [MB, 60_000]) {
      const command = shape(size);
      const r = rig();
      let longest = 0;
      let last = performance.now();
      const watch = setInterval(() => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }, 5);
      try {
        setMode(w, { permissionAsk: { steps: [{ request: { id: 'req-big', tool: 'Bash', input: { command } } }], hold: true } });
        const s = await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
        await r.sup.send(HUMAN, { hsid: s.hsid, text: 'go' });
        const done = (): boolean => r.broker.cards().some((c) => c.state === 'pending') || trace(w).some((t) => t.t === 'perm-answer');
        expect(await waitFor(done, 60_000)).toBe(true);
        await new Promise((res) => setTimeout(res, 30)); // the gap that ended with the card is counted too
      } finally {
        clearInterval(watch);
      }
      expect(longest, `${size} characters`).toBeLessThan(LIMIT_MS);
      for (const f of live.splice(0)) await f().catch(() => undefined);
      w.cleanup();
    }
  }, 120_000);
});
