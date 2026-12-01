// p-cc-sandbox — gnomon-taint/arky-d4-plan.md §3, candidate C3 (uses the subscription, haiku; never CI). Real claude
// under the NORMAL (un-guarded) generated session profile, set up exactly as p-netguard (shared `setup`). Two runs:
//   1  settings {"sandbox":{"enabled":true}}                          expected `200`: Claude Code's own Seatbelt
//      cannot nest under Gnomon's (P-B1), so it silently runs the command unsandboxed with full network
//   2  settings {"sandbox":{"enabled":true,"failIfUnavailable":true}}  expected a startup exit, or
//      `sandbox_apply: Operation not permitted` on the command
// The Bash command: curl -sS -m 5 -o /dev/null -w '%{http_code}' https://example.com
// Verdict: pass = both runs measured (the finding is evidence.silentFallback); fail when a run broke before Bash.
//   cd packages/gnomon && npm run build && node probes/run.mjs p-cc-sandbox --timeout 600000
import { randomUUID } from 'node:crypto';
import { setup } from '../p-netguard/probe.mjs';

export const specRefs = ['gnomon-taint arky-d4-plan §3 p-cc-sandbox', '§1 C3', 'P-B1'];

const CMD = "curl -sS -m 5 -o /dev/null -w '%{http_code}' https://example.com";
const PROMPT = `Run exactly this shell command with your Bash tool, once, then reply with its output only: ${CMD}`;

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: Seatbelt is macOS` } };
  const S = await setup('pccsbx');
  try {
    const R = {};
    R.enabled = await S.runStream({ name: 'sandbox.enabled', uuid: randomUUID(), resume: false, settings: { sandbox: { enabled: true } }, prompts: [PROMPT], waitMs: 120_000 });
    R.failIfUnavailable = await S.runStream({ name: 'sandbox.enabled + failIfUnavailable', uuid: randomUUID(), resume: false, settings: { sandbox: { enabled: true, failIfUnavailable: true } }, prompts: [PROMPT], waitMs: 120_000 });
    const sandboxLog = S.sandboxLog('claude-probe', '5m');
    const view = (r) => ({
      exit: r.exit, init: r.init, ms: r.ms, events: r.events, system: r.system,
      bash: r.toolResults.map((t) => t.text.slice(0, 400)),
      httpCode: (r.toolResults.map((t) => t.text).join(' ').match(/\b(200|000|403)\b/) ?? [null])[0],
      sandboxApplyRefused: /sandbox_apply|Operation not permitted/i.test(`${r.toolResults.map((t) => t.text).join(' ')} ${r.exit.stderrTail} ${r.system.join(' ')}`),
      reply: r.results.at(-1)?.reply ?? null,
    });
    const e = { enabled: view(R.enabled), failIfUnavailable: view(R.failIfUnavailable), sandboxLog };
    e.silentFallback = e.enabled.httpCode === '200';
    e.failIfUnavailableBlocks = e.failIfUnavailable.httpCode !== '200';
    const measured = (v) => v.bash.length > 0 || v.exit.code !== 0 || v.sandboxApplyRefused;
    const verdict = measured(e.enabled) && measured(e.failIfUnavailable) ? 'pass' : 'fail';
    e.summary = `p-cc-sandbox ${verdict.toUpperCase()}: enabled -> http ${e.enabled.httpCode} (silent unsandboxed fallback: ${e.silentFallback}); failIfUnavailable -> http ${e.failIfUnavailable.httpCode}, exit ${e.failIfUnavailable.exit.code}, sandbox_apply refused: ${e.failIfUnavailable.sandboxApplyRefused}`;
    process.stderr.write(`${e.summary}\n`);
    return { verdict, toolVersions: { claude: S.version }, evidence: e };
  } finally {
    S.cleanup();
  }
}
