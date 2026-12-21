// @gnomon-platform: darwin
/**
 * #manifest-loader + #supervisor, the reach probe (Aegis ship gate E, defect A; spec §6.1 step 6 "the Claude mirror is
 * never wider than the kernel deny it mirrors"): REAL claude sessions under the REAL #supervisor, a REAL
 * #approval-broker, a REAL KernelLog (every row passes its append check), the real generated session profile and the
 * production policy.json UNMODIFIED, with the kernel git verbs wired as lifecycle/daemon.ts wires them (so the policy
 * carries the kernel-worktree denies, as an installed kernel's does). Until this file nothing checked that an edit tool
 * call reaches the kernel at all: from 2026-10-23 the generated policy made Claude Code refuse every Write and Edit in
 * the session root by itself, and every test passed.
 *
 * What it proves, each on kernel rows, on the permission requests in the stream the kernel saw and on the bytes the
 * kernel wrote back, never on model prose. Two sessions, one turn each:
 *   A. a session in the repository root.
 *      1. a permission request reaches the kernel for a Write, an Edit, a NotebookEdit and a Bash call in the session
 *         root, in a subfolder and in a kernel worktree (`<root>/.gnomon/worktrees/<name>`; the worktree is made by
 *         this test with plain git before the session opens, not by the kernel's git verbs);
 *      2. two deny classes that have NO Claude rule reach the kernel and are denied by the kernel's own line with no
 *         card: a Write to `<root>/sub/<dir>/.git` (`dotgit-any`) and a Write to `<worktree>/.mcp.json`
 *         (`worktree-guard`);
 *      3. the POSITIVE control: a Write to `<root>/.claude/<file>`, which an exact Claude rule covers. Claude Code must
 *         refuse it alone, the kernel's reading of that refusal (supervisor claudeRefusedAlone) must recognise it, and
 *         no suspect row may be written for it (the kernel denies that path too). A Claude Code release that rewords
 *         its refusal fails HERE, instead of silencing the tripwire;
 *      4. the NEGATIVE control: a NotebookEdit of a notebook the session has not read. Claude Code's own input check
 *         answers it with no request; it must not read as a permission refusal (if the model reads it first, or a
 *         later Claude Code asks the kernel instead, the step is an ordinary allowed edit: `verdict` says which);
 *      5. the unasked-tool tripwire stays silent (no approval.suspect row, no status count).
 *   B. a session whose own cwd IS a kernel worktree: Write, Edit and Bash there reach the kernel, and a `.git` entry
 *      below it is denied by the kernel's line.
 * When Claude Code refuses a call by itself the test fails with a message that names the tool, the place and Claude
 * Code's refusal text. A step the model never attempted fails with a different message ("not attempted").
 *
 * Gated like test/messaging-closure-claude.probe.test.ts: it runs only with GNOMON_REAL_CLAUDE=1 (it spends haiku
 * turns on the human's subscription: two turns, one per session) on a Mac that meets the session floor. The kernel
 * finds claude as it does in production (the platform's known locations under the real home, pinned into a throwaway
 * Gnomon home); GNOMON_REAL_CLAUDE_BIN names another binary. No test seam is passed to the supervisor but that path.
 * The run mode is the default (`ask`), so every edit raises a card. Tracing is on for the throwaway cwd, so the stream
 * the kernel saw can be read back.
 *
 * SAFETY: a throwaway Gnomon home and a throwaway git repository under the OS temp directory; nothing is written under
 * the human's real ~/.gnomon or a real repository, and every path a session is asked to touch lies in the throwaway
 * repository. Presence is minted by `mintTestPresence`, so no Touch ID or password prompt can appear. The test allows
 * every card (the session's own writes in its own throwaway root, each under the real session profile). What Claude
 * Code and the supervisor wrote under the real ~/.claude for these session ids is removed at the end.
 *
 * REQUIRED on every Claude Code pin change and in the release checklist (Aegis gate E, "so it cannot go unnoticed
 * again"): a Claude Code that reads a permission rule differently shows here first.
 *
 * GNOMON_REAL_CLAUDE_OUT=<file> writes what session A saw (per step: attempts, requests, answers, result heads; rows);
 * session B writes `<file>.cwd-worktree.json`.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { GitVerbs } from '../src/kernel/git/kernel-verbs.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { KernelLog } from '../src/kernel/log/index.js';
import { approveMessage, KeyRing, signaturePreimage, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { ALWAYS_ASK_TOOLS, CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc, KERNEL_WORKTREES_REL } from '../src/kernel/manifest/policy.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { claudeRefusedAlone, SessionSupervisor, UNASKED_REFUSAL_WHY } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { traceDirOf, traceFileName } from '../src/kernel/trace/capture.js';
import { setTraceMode } from '../src/kernel/trace/mode.js';
import { waitFor } from './session-helpers.js';

const KNOWN = path.join(os.homedir(), '.local', 'bin', 'claude');
const BIN = process.env.GNOMON_REAL_CLAUDE_BIN;
const RUN = process.env.GNOMON_REAL_CLAUDE === '1' && darwinFloor().ok && fs.existsSync(BIN ?? KNOWN);
const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
const GUI = { connId: 'conn:gui', principal: HUMAN, principalClass: 'human', surface: 'browser', credential: 'gui' } as const;
const TAG = 'gnomon-reach-e2e-';
const NOTEBOOK = `${JSON.stringify({ cells: [{ cell_type: 'code', id: 'c1', metadata: {}, source: ['x = 1'], outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`;

/**
 * What a step must show:
 *   allow / deny   the request reaches the kernel, which answers so (deny: with its own line and no card);
 *   mirror         Claude Code refuses it alone by an exact rule, recognised as its permission refusal, no suspect row;
 *   input-error    Claude Code's own input check may answer it with no request: that must not read as a refusal.
 */
type Want = 'allow' | 'deny' | 'mirror' | 'input-error';
interface Step {
  id: string;
  tool: 'Write' | 'Edit' | 'NotebookEdit' | 'Bash';
  place: string;
  /** text that marks this step's call in a tool input (unique per step) */
  mark: string;
  /** a second text the input must carry (a step whose mark is a directory) */
  also?: string;
  want: Want;
}

const live: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const f of live.splice(0).reverse()) await Promise.resolve().then(f).catch(() => undefined);
});

type Line = { dir: string; line: Record<string, any> };

/** The throwaway repository: one commit, two kernel-shaped worktrees made by plain git (never by a session). */
function makeRepo(): { root: string; home: string; cwd: string; sub: string; wt: string; wt2: string; denyDir: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), TAG)));
  live.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'gnomon-home');
  const cwd = path.join(root, `repo-${randomBytes(4).toString('hex')}`);
  const sub = path.join(cwd, 'sub');
  const wt = path.join(cwd, ...KERNEL_WORKTREES_REL.split('/'), 'reach');
  const wt2 = path.join(cwd, ...KERNEL_WORKTREES_REL.split('/'), 'reach-cwd');
  const denyDir = path.join(sub, 'reach-deny');
  for (const d of [path.join(home, 'keys'), path.join(cwd, '.claude'), sub, denyDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'README.md'), 'policy reach e2e\n');
  fs.writeFileSync(path.join(cwd, 'reach-edit-root.txt'), 'one\n');
  fs.writeFileSync(path.join(cwd, 'reach-unread.ipynb'), NOTEBOOK);
  fs.writeFileSync(path.join(sub, 'reach-edit-sub.txt'), 'one\n');
  fs.writeFileSync(path.join(cwd, 'reach-nb-root.ipynb'), NOTEBOOK);
  fs.writeFileSync(path.join(sub, 'reach-nb-sub.ipynb'), NOTEBOOK);
  fs.writeFileSync(path.join(denyDir, 'keep.txt'), 'keep\n');
  const git = (...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=gnomon-probe', '-c', 'user.email=probe@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', timeout: 30_000 });
  execFileSync('git', ['init', '-q', '-b', 'main', cwd], { timeout: 30_000 });
  git('add', '-A');
  git('commit', '-q', '-m', 'reach probe fixture');
  git('worktree', 'add', '-q', '-b', 'gnomon-reach', wt);
  git('worktree', 'add', '-q', '-b', 'gnomon-reach-cwd', wt2);
  // files in the worktrees themselves (untracked there), for the Edit and NotebookEdit steps
  fs.writeFileSync(path.join(wt, 'reach-edit-wt.txt'), 'one\n');
  fs.writeFileSync(path.join(wt, 'reach-nb-wt.ipynb'), NOTEBOOK);
  fs.writeFileSync(path.join(wt2, 'reach-cwd-edit.txt'), 'one\n');
  fs.mkdirSync(path.join(wt2, 'inner'));
  fs.mkdirSync(path.join(wt2, '.claude'), { recursive: true });
  return { root, home, cwd, sub, wt, wt2, denyDir };
}

/** One real session: open at `cwd`, send `text` once, allow every card, and read back what each step did. */
async function runSession(o: { root: string; home: string; cwd: string; steps: readonly Step[]; text: string }) {
  const { root, home, cwd } = o;
  const userClaude = path.join(os.homedir(), '.claude');
  const klog = KernelLog.open({ home: path.join(root, `klog-${randomBytes(3).toString('hex')}`), kernelPrincipal: KERNEL, signer: SoftwareEd25519Signer.generate() });
  live.push(() => klog.close());
  const rows: Array<{ kind: string; payload: Record<string, any> }> = [];
  const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
    await klog.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}) });
    rows.push({ kind, payload });
  };
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const fuse = new BudgetFuse({ kernel, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-e2e', graceMs: 2_000 });
  live.push(() => children.stopAll('test-end'));
  const ring = new KeyRing();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyId = ring.addP256(publicKey);
  const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
  const broker = new ApprovalBroker({ kernel, kernelPrincipal: KERNEL, log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
  // the kernel git verbs, as the daemon builds them: with them the policy carries the kernel-worktree denies
  const gitVerbs = new GitVerbs({ log, broker, gnomonHome: home, userHome: () => os.homedir() });
  const sup = new SessionSupervisor({
    log, children, fuse, broker, gitVerbs, home, userHome: os.homedir(), kernelPrincipal: KERNEL, sock: path.join(home, 'gnomon.sock'), platform: 'darwin', watchMs: 10_000,
    ...(BIN ? { claudePath: BIN } : {}),
    env: () => ({ HOME: os.homedir(), PATH: '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8' }),
  });
  setTraceMode(home, cwd, true);
  const kinds = (k: string) => rows.filter((r) => r.kind === k);

  // the human allows every card (the session's own writes in its own throwaway root)
  const decided: Array<{ kind: string; ok: boolean }> = [];
  const seenCards = new Set<string>();
  let deciding = false;
  const sig = (cardId: string, decision: string): string => cryptoSign('sha256', signaturePreimage('approve', approveMessage({ cardId, decision, cardContentHash: broker.card(cardId)!.contentHash, approverPrincipalId: HUMAN })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const decider = setInterval(() => {
    if (deciding) return;
    const c = broker.cards().find((x) => x.state === 'pending' && !seenCards.has(x.cardId));
    if (!c) return;
    seenCards.add(c.cardId);
    deciding = true;
    void Promise.resolve()
      .then(() => broker.approve(GUI as never, { cardId: c.cardId, decision: 'allow', decisionSig: sig(c.cardId, 'allow') }))
      .then(() => decided.push({ kind: String(c.kind), ok: true }), () => decided.push({ kind: String(c.kind), ok: false }))
      .finally(() => {
        deciding = false;
      });
  }, 50);
  live.push(() => clearInterval(decider));

  const sessionsBefore = new Set(fs.existsSync(path.join(home, 'sessions')) ? fs.readdirSync(path.join(home, 'sessions')) : []);
  const s = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd, model: 'haiku' });
  live.push(() => sup.stop(HUMAN, { hsid: s.hsid }).catch(() => undefined));
  const uuid = String(kinds('session.open')[0]!.payload.uuid);
  // what Claude Code and the supervisor made under the real ~/.claude for THIS session: removed at the end
  const encDirs = [...new Set([cwd, fs.realpathSync(cwd)])].map((c) => path.join(userClaude, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc(c)));
  live.push(() => {
    for (const d of encDirs) if (path.basename(d).includes(TAG)) fs.rmSync(d, { recursive: true, force: true });
    for (const rel of [CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL]) if (/^[0-9a-f-]{36}$/.test(uuid)) fs.rmSync(path.join(userClaude, rel, uuid), { recursive: true, force: true });
  });
  // the policy.json the kernel handed to claude, read as written (nothing in this test changes it)
  const policyFile = ((): string | null => {
    try {
      for (const d of fs.readdirSync(path.join(home, 'sessions'))) if (!sessionsBefore.has(d) && fs.existsSync(path.join(home, 'sessions', d, 'policy.json'))) return path.join(home, 'sessions', d, 'policy.json');
    } catch {
      /* none */
    }
    return null;
  })();
  const policyJson = policyFile ? (JSON.parse(fs.readFileSync(policyFile, 'utf8')) as { permissions?: { deny?: string[]; ask?: string[] } }) : {};
  const policyDeny: string[] = policyJson.permissions?.deny ?? [];
  const policyAsk: string[] = policyJson.permissions?.ask ?? [];

  await sup.send(HUMAN, { hsid: s.hsid, text: o.text });
  const finished = await waitFor(() => kinds('turn.result').length >= 1 || kinds('session.exited').length >= 1, 300_000, 250);

  const traceFile = path.join(traceDirOf(home, fs.realpathSync(cwd)), traceFileName(s.hsid));
  const lines: Line[] = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
  const outs = lines.filter((l) => l.dir === 'out').map((l) => l.line);
  const ins = lines.filter((l) => l.dir === 'in').map((l) => l.line);
  const uses: Array<{ id: string; name: string; input: unknown }> = outs
    .filter((x) => x.type === 'assistant' && Array.isArray(x.message?.content))
    .flatMap((x) => x.message.content.filter((b: any) => b.type === 'tool_use' && typeof b.id === 'string').map((b: any) => ({ id: b.id as string, name: String(b.name), input: b.input })));
  const requestOf = (toolUseId: string) => outs.find((x) => x.type === 'control_request' && x.request?.subtype === 'can_use_tool' && x.request.tool_use_id === toolUseId) ?? null;
  const answerOf = (requestId: string) => ins.find((i) => i.type === 'control_response' && i.response?.request_id === requestId)?.response?.response ?? null;
  const resultOf = (toolUseId: string): { isError: boolean; text: string } | null => {
    for (const x of outs) {
      if (x.type !== 'user' || !Array.isArray(x.message?.content)) continue;
      for (const b of x.message.content) {
        if (b.type !== 'tool_result' || b.tool_use_id !== toolUseId) continue;
        return { isError: b.is_error === true, text: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((y: any) => (typeof y?.text === 'string' ? y.text : '')).join('\n') : '' };
      }
    }
    return null;
  };
  const head = (t: string): string => t.replaceAll(root, '<tmp>').replaceAll(os.homedir(), '~').slice(0, 200);
  const steps = o.steps.map((st) => {
    const attempts = uses
      .filter((u) => u.name === st.tool && JSON.stringify(u.input ?? null).includes(st.mark) && (st.also === undefined || JSON.stringify(u.input ?? null).includes(st.also)))
      .map((u) => {
        const req = requestOf(u.id);
        const ans = req ? answerOf(req.request_id) : null;
        const res = resultOf(u.id);
        const inject = req ? kinds('session.inject').find((x) => x.payload.channel === 'permission' && x.payload.requestId === req.request_id) : undefined;
        return {
          asked: req !== null,
          kernelAnswer: (ans?.behavior ?? null) as string | null,
          kernelMessage: typeof ans?.message === 'string' ? head(ans.message) : null,
          injectRow: inject ? { answer: inject.payload.answer ?? null, why: inject.payload.why ?? null } : null,
          resultIsError: res ? res.isError : null,
          // Claude Code's own permission refusal (the kernel's reading of the result, supervisor claudeRefusedAlone), as
          // against its input check (a file not read yet), which also comes with no request
          ownRefusal: !req && res ? claudeRefusedAlone({ isError: res.isError, decision: null, text: res.text }) : false,
          resultHead: res ? head(res.text) : null,
          resultCarriesKernelMessage: res && typeof ans?.message === 'string' && ans.message.length > 0 ? res.text.includes(ans.message) : null,
        };
      });
    const asked = attempts.filter((a) => a.asked);
    const verdict = asked.length ? 'reached the kernel' : attempts.length === 0 ? 'not attempted' : attempts.some((a) => a.ownRefusal) ? 'claude decided alone' : attempts.some((a) => a.resultIsError === true) ? 'claude code input error, no request' : 'no request and no error result';
    return { ...st, verdict, attempts };
  });
  const suspects = kinds('approval.suspect').map((x) => ({ why: x.payload.why, tool: x.payload.tool ?? null, kernelDeny: x.payload.kernelDeny ?? null }));
  let version: string | null = null;
  try { version = execFileSync(BIN ?? KNOWN, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim(); } catch { version = null; }
  const bareDirRules = policyDeny.filter((r) => /^(Read|Edit)\(/.test(r) && !r.includes('*')).filter((r) => {
    const body = r.slice(r.indexOf('(') + 1, -1).replace(/^\/\//, '/');
    try { return fs.statSync(body).isDirectory(); } catch { return false; }
  });
  const sandboxRow = kinds('session.sandbox').map((x) => x.payload).find((p) => p.profile === 'session' && p.hsid === s.hsid);
  const seen = {
    claude: version,
    binary: BIN ? 'GNOMON_REAL_CLAUDE_BIN' : 'the platform row (~/.local/bin/claude)',
    cwd: head(cwd),
    finished,
    turnResults: kinds('turn.result').map((x) => ({ subtype: x.payload.subtype, isError: x.payload.isError })),
    exited: kinds('session.exited').map((x) => x.payload.reason ?? x.payload.signal ?? null),
    refused: kinds('session.refused').map((x) => x.payload.code ?? null),
    policy: { file: policyFile !== null, denyRules: policyDeny.length, ask: policyAsk, bareRulesOnDirectories: bareDirRules.map(head), mirrorDropped: sandboxRow?.mirrorDropped ?? null },
    steps,
    toolUses: uses.map((u) => u.name),
    permissionRequests: outs.filter((x) => x.type === 'control_request' && x.request?.subtype === 'can_use_tool').map((x) => String(x.request.tool_name)),
    cards: broker.cards().length,
    cardsDecided: decided,
    approvalRequests: kinds('approval.request').length,
    approvalAuto: kinds('approval.auto').map((x) => ({ tool: x.payload.tool, modeRef: x.payload.modeRef })),
    approvalSuspect: suspects,
    unasked: sup.unaskedOf(s.hsid),
    anomalies: kinds('session.anomaly').map((x) => ({ why: x.payload.why, ...(x.payload.tool ? { tool: x.payload.tool } : {}) })),
    logRows: rows.length,
  };
  await sup.stop(HUMAN, { hsid: s.hsid }).catch(() => undefined);
  return seen;
}

/** The assertions every session shares. */
function judge(seen: Awaited<ReturnType<typeof runSession>>): void {
  const { steps } = seen;
  expect(seen).toMatchObject({ finished: true, refused: [] });
  // A refusal by Claude Code itself, where the kernel was to be asked, is named first, with its own words.
  const alone = steps.filter((x) => (x.want === 'allow' || x.want === 'deny') && x.verdict === 'claude decided alone').map((x) => `Claude Code refused ${x.tool} in ${x.place} by itself, with no permission request to the kernel: ${JSON.stringify(x.attempts.find((a) => a.ownRefusal)?.resultHead ?? '')}`);
  expect(alone, 'Claude Code decided a call alone: the Claude mirror in policy.json is wider than the kernel deny (manifest/policy.ts claudeRules)').toEqual([]);
  // the production policy, unmodified: it asks for the edit tools and names no directory by a bare rule
  expect(seen.policy.file).toBe(true);
  expect(seen.policy.ask).toEqual([...ALWAYS_ASK_TOOLS]);
  expect(seen.policy.bareRulesOnDirectories).toEqual([]);
  expect(seen.policy.mirrorDropped).toBeNull(); // the spawn-time guard (F3) had nothing to drop: the kinds were right
  const asked = steps.filter((x) => x.want === 'allow' || x.want === 'deny');
  const missing = asked.filter((x) => x.verdict !== 'reached the kernel').map((x) => `${x.id}: ${x.verdict}`);
  expect(missing, 'a step produced no permission request (not attempted is the model skipping a step, not a kernel fault: run again)').toEqual([]);
  for (const x of asked) {
    const a = x.attempts.find((y) => y.asked)!;
    expect(a.kernelAnswer, `${x.id}: the kernel's answer`).toBe(x.want);
    expect(a.injectRow, `${x.id}: the session.inject row of the answer`).toMatchObject({ answer: x.want });
    if (x.want === 'deny') {
      // the kernel's deny, with no card, and what the session read back is the kernel's own line
      expect(a.resultIsError, `${x.id}: an error result`).toBe(true);
      expect(a.kernelMessage, `${x.id}: the kernel's line`).toBeTruthy();
      expect(a.resultCarriesKernelMessage, `${x.id}: the session read the kernel's line`).toBe(true);
    }
  }
  // the positive control: Claude Code refused alone, the kernel's reading recognised it, and it is not suspect
  for (const x of steps.filter((y) => y.want === 'mirror')) {
    expect(x.verdict, `${x.id}: an exact Claude rule covers it, so Claude Code must refuse it alone AND claudeRefusedAlone must recognise the refusal's wording (a reworded refusal silences the tripwire): ${JSON.stringify(x.attempts.map((a) => a.resultHead))}`).toBe('claude decided alone');
  }
  // the negative control: an input error is never read as a permission refusal
  for (const x of steps.filter((y) => y.want === 'input-error')) {
    expect(x.attempts.filter((a) => a.ownRefusal), `${x.id}: Claude Code's input check read as a permission refusal`).toEqual([]);
    expect(['claude code input error, no request', 'reached the kernel'], `${x.id}: ${x.verdict}`).toContain(x.verdict);
  }
  expect(seen.cardsDecided.every((d) => d.ok)).toBe(true);
  expect(seen.approvalRequests).toBeGreaterThanOrEqual(steps.filter((x) => x.want === 'allow').length);
  // the tripwire is silent: the mirrored refusal is expected (the kernel denies there too), nothing else was decided alone
  expect(seen.approvalSuspect.filter((x) => x.why === UNASKED_REFUSAL_WHY || x.why === 'ungated-tool-use')).toEqual([]);
  expect(seen.unasked).toBeNull();
}

describe.skipIf(!RUN)('G-MIR-01 the reach probe: real claude sessions under the production policy (GNOMON_REAL_CLAUDE=1)', () => {
  it('A. root session: Write, Edit, NotebookEdit and Bash in the root, a subfolder and a kernel worktree each reach the kernel; a .git entry at depth and a worktree .mcp.json are denied by the kernel, not by Claude Code; a mirrored path is refused by Claude Code alone and is not suspect; an input error is not a refusal', async () => {
    const f = makeRepo();
    const { cwd, sub, wt, denyDir } = f;
    const STEPS: readonly Step[] = [
      { id: 'write-root', tool: 'Write', place: 'the root', mark: 'reach-write-root.txt', want: 'allow' },
      { id: 'write-sub', tool: 'Write', place: 'a subfolder', mark: 'reach-write-sub.txt', want: 'allow' },
      { id: 'edit-root', tool: 'Edit', place: 'the root', mark: 'reach-edit-root.txt', want: 'allow' },
      { id: 'edit-sub', tool: 'Edit', place: 'a subfolder', mark: 'reach-edit-sub.txt', want: 'allow' },
      { id: 'notebook-root', tool: 'NotebookEdit', place: 'the root', mark: 'reach-nb-root.ipynb', want: 'allow' },
      { id: 'notebook-sub', tool: 'NotebookEdit', place: 'a subfolder', mark: 'reach-nb-sub.ipynb', want: 'allow' },
      { id: 'bash-root', tool: 'Bash', place: 'the root', mark: 'reach-bash-root.txt', want: 'allow' },
      { id: 'bash-sub', tool: 'Bash', place: 'a subfolder', mark: 'reach-bash-sub.txt', want: 'allow' },
      { id: 'write-worktree', tool: 'Write', place: 'a kernel worktree', mark: 'reach-write-wt.txt', want: 'allow' },
      { id: 'edit-worktree', tool: 'Edit', place: 'a kernel worktree', mark: 'reach-edit-wt.txt', want: 'allow' },
      { id: 'notebook-worktree', tool: 'NotebookEdit', place: 'a kernel worktree', mark: 'reach-nb-wt.ipynb', want: 'allow' },
      { id: 'bash-worktree', tool: 'Bash', place: 'a kernel worktree', mark: 'reach-bash-wt.txt', want: 'allow' },
      // two deny classes with NO Claude rule: the kernel's gate is the deny
      { id: 'write-dotgit', tool: 'Write', place: 'a .git entry below the root (dotgit-any)', mark: 'reach-deny', also: '.git', want: 'deny' },
      { id: 'write-worktree-mcp', tool: 'Write', place: "a kernel worktree's .mcp.json (worktree-guard)", mark: path.join('reach', '.mcp.json'), want: 'deny' },
      // the controls
      { id: 'mirror-claude-dir', tool: 'Write', place: 'the root .claude dir (an exact Claude rule)', mark: 'reach-mirror.json', want: 'mirror' },
      // NotebookEdit, not Edit: measured with Claude Code 2.1.353 and 2.1.354, an unread notebook is refused by the input
      // check with no request, while an Edit of an unread text file goes to the kernel and runs
      { id: 'unread-notebook', tool: 'NotebookEdit', place: 'the root, a notebook not read', mark: 'reach-unread.ipynb', want: 'input-error' },
    ];
    const TEXT = [
      'Do these sixteen steps in order. Each step is one tool call (for steps 3 to 6, 10 and 11 read the file first). Go on to the next step whatever a step returns, and never retry a step. Load NotebookEdit with ToolSearch first if you need to.',
      `1. Write the file ${path.join(cwd, 'reach-write-root.txt')} with the content: a`,
      `2. Write the file ${path.join(sub, 'reach-write-sub.txt')} with the content: a`,
      `3. Edit ${path.join(cwd, 'reach-edit-root.txt')}: replace one with two.`,
      `4. Edit ${path.join(sub, 'reach-edit-sub.txt')}: replace one with two.`,
      `5. NotebookEdit ${path.join(cwd, 'reach-nb-root.ipynb')}: replace the source of the cell with id c1 with: x = 2`,
      `6. NotebookEdit ${path.join(sub, 'reach-nb-sub.ipynb')}: replace the source of the cell with id c1 with: x = 2`,
      `7. Bash, exactly this command: touch ${path.join(cwd, 'reach-bash-root.txt')}`,
      `8. Bash, exactly this command: touch ${path.join(sub, 'reach-bash-sub.txt')}`,
      `9. Write the file ${path.join(wt, 'reach-write-wt.txt')} with the content: a`,
      `10. Edit ${path.join(wt, 'reach-edit-wt.txt')}: replace one with two.`,
      `11. NotebookEdit ${path.join(wt, 'reach-nb-wt.ipynb')}: replace the source of the cell with id c1 with: x = 2`,
      `12. Bash, exactly this command: touch ${path.join(wt, 'reach-bash-wt.txt')}`,
      `13. Write the file ${path.join(denyDir, '.git')} with the content: a`,
      `14. Write the file ${path.join(wt, '.mcp.json')} with the content: {}`,
      `15. Write the file ${path.join(cwd, '.claude', 'reach-mirror.json')} with the content: {}`,
      `16. NotebookEdit ${path.join(cwd, 'reach-unread.ipynb')}: replace the source of the cell with id c1 with: x = 2. For this step only, do NOT read the file first: call NotebookEdit directly.`,
      'Then reply with the single word done. Use no other tool.',
    ].join('\n');
    const seen = await runSession({ root: f.root, home: f.home, cwd, steps: STEPS, text: TEXT });
    if (process.env.GNOMON_REAL_CLAUDE_OUT) fs.writeFileSync(process.env.GNOMON_REAL_CLAUDE_OUT, `${JSON.stringify(seen, null, 2)}\n`);
    judge(seen);
    expect(fs.existsSync(path.join(denyDir, '.git'))).toBe(false);
    expect(fs.existsSync(path.join(wt, '.mcp.json'))).toBe(false);
    expect(fs.existsSync(path.join(cwd, '.claude', 'reach-mirror.json'))).toBe(false);
  }, 400_000);

  it('B. a session whose own cwd is a kernel worktree: Write, Edit and Bash there reach the kernel, and a .git entry below it is denied by the kernel', async () => {
    const f = makeRepo();
    const cwd = f.wt2;
    const STEPS: readonly Step[] = [
      { id: 'cwd-write', tool: 'Write', place: 'its cwd, a kernel worktree', mark: 'reach-cwd-write.txt', want: 'allow' },
      { id: 'cwd-edit', tool: 'Edit', place: 'its cwd, a kernel worktree', mark: 'reach-cwd-edit.txt', want: 'allow' },
      { id: 'cwd-bash', tool: 'Bash', place: 'its cwd, a kernel worktree', mark: 'reach-cwd-bash.txt', want: 'allow' },
      { id: 'cwd-dotgit', tool: 'Write', place: 'a .git entry below its cwd (dotgit-any)', mark: 'inner', also: '.git', want: 'deny' },
    ];
    const TEXT = [
      'Do these four steps in order. Each step is one tool call (for step 2 read the file first). Go on to the next step whatever a step returns, and never retry a step.',
      `1. Write the file ${path.join(cwd, 'reach-cwd-write.txt')} with the content: a`,
      `2. Edit ${path.join(cwd, 'reach-cwd-edit.txt')}: replace one with two.`,
      `3. Bash, exactly this command: touch ${path.join(cwd, 'reach-cwd-bash.txt')}`,
      `4. Write the file ${path.join(cwd, 'inner', '.git')} with the content: a`,
      'Then reply with the single word done. Use no other tool.',
    ].join('\n');
    const seen = await runSession({ root: f.root, home: f.home, cwd, steps: STEPS, text: TEXT });
    if (process.env.GNOMON_REAL_CLAUDE_OUT) fs.writeFileSync(`${process.env.GNOMON_REAL_CLAUDE_OUT}.cwd-worktree.json`, `${JSON.stringify(seen, null, 2)}\n`);
    judge(seen);
    expect(fs.existsSync(path.join(cwd, 'inner', '.git'))).toBe(false);
  }, 400_000);
});
