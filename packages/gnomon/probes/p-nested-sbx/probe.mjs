// p-nested-sbx — P-B1 (nesting; does NOT block 8.2.4; arky-8.2.4-plan.md §B). Agent-runnable, darwin, needs `npm run build`
// (the session profile comes from dist's sessionProfileSbpl).
//   node packages/gnomon/probes/run.mjs p-nested-sbx
// It records whether a sandboxed process can apply a second sandbox (sandbox-exec inside sandbox-exec), for a
// possible Bash-transparent auto-work rewrite in 8.3:
//   1. `(allow default)` outer, `(allow default)(deny network*)` inner, /usr/bin/true;
//   2. the real session profile outer (sessionProfileSbpl, this user's paths, a tmp cwd), the same inner, curl.
// "sandbox_apply: Operation not permitted" (rc 71) means nesting is refused. Verdict: `pass` = measured either way
// (the finding is evidence.nestingWorks), `fail` only when the measurement itself broke.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { onAbort } from '../_shared/abort.mjs';

export const specRefs = ['arky-8.2.4-plan P-B1', 'T-2026-11-29-009', 'gnomon.md §15.5'];

const SBX = '/usr/bin/sandbox-exec';
const INNER = '(version 1)(allow default)(deny network*)';
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...opts });
  return { rc: r.status, stdout: (r.stdout ?? '').slice(0, 400), stderr: (r.stderr ?? '').slice(0, 400) };
};

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: sandbox-exec is macOS` } };
  const src = path.resolve(ctx.probeDir, '..', '..', 'src');
  const tsxApi = path.resolve(ctx.probeDir, '..', '..', '..', '..', 'node_modules', 'tsx', 'dist', 'esm', 'api', 'index.mjs');
  if (!existsSync(tsxApi)) return { verdict: 'partial', evidence: { blocked: 'no tsx in the worktree node_modules: run `npm ci`' } };
  const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pnest-')));
  const done = onAbort(() => rmSync(work, { recursive: true, force: true }), ctx.signal);
  try {
    const { tsImport } = await import(pathToFileURL(tsxApi).href);
    const { buildSessionPolicy } = await tsImport(pathToFileURL(path.join(src, 'kernel', 'manifest', 'policy.ts')).href, import.meta.url);
    const { sessionProfileSbpl } = await tsImport(pathToFileURL(path.join(src, 'platform', 'darwin', 'session-sbpl.ts')).href, import.meta.url);
    const userHome = realpathSync.native(os.homedir());
    const repo = path.join(work, 'repo');
    mkdirSync(repo);
    const tmpdir = realpathSync.native(os.tmpdir());
    const policy = buildSessionPolicy({
      home: path.join(userHome, '.gnomon'), cwd: repo, userClaudeDir: path.join(userHome, '.claude'), userClaudeJson: path.join(userHome, '.claude.json'),
      userHome, managedSettingsPaths: ['/Library/Application Support/ClaudeCode/managed-settings.json'], linkedFolders: [], endpointPort: 4123, tmpdir, sessionCache: path.join(work, 'cache'),
    });
    const sbpl = sessionProfileSbpl(policy, { uid: process.getuid(), tmpdir, home: userHome, roots: [repo] });
    const sb = path.join(work, 'session.sb');
    writeFileSync(sb, sbpl);
    const step1 = run(SBX, ['-p', '(version 1)(allow default)', SBX, '-p', INNER, '/usr/bin/true']);
    const step2 = run(SBX, ['-f', sb, SBX, '-p', INNER, '/usr/bin/curl', '-sS', '-m', '3', 'https://example.com'], { cwd: repo });
    // controls: the outer profiles alone work (so a refusal is the NESTING, not the profile)
    const ctlOuter1 = run(SBX, ['-p', '(version 1)(allow default)', '/usr/bin/true']);
    const ctlSession = run(SBX, ['-f', sb, '/usr/bin/true'], { cwd: repo });
    const refused = (s) => s.rc === 71 && /sandbox_apply: Operation not permitted/.test(s.stderr);
    const evidence = {
      step1: { cmd: `sandbox-exec -p '(version 1)(allow default)' /usr/bin/sandbox-exec -p '${INNER}' /usr/bin/true`, ...step1, nestingRefused: refused(step1) },
      step2: { cmd: `sandbox-exec -f <session.sb> /usr/bin/sandbox-exec -p '${INNER}' /usr/bin/curl -sS -m 3 https://example.com`, ...step2, nestingRefused: refused(step2) },
      controls: { outerAllowDefaultAlone: ctlOuter1.rc, sessionProfileAlone: ctlSession.rc, sessionStderr: ctlSession.stderr },
      sessionProfileFirstLine: sbpl.split('\n')[0],
    };
    evidence.nestingWorks = !evidence.step1.nestingRefused && !evidence.step2.nestingRefused && step1.rc === 0;
    const measured = ctlOuter1.rc === 0 && ctlSession.rc === 0;
    evidence.summary = `P-B1: nesting ${evidence.nestingWorks ? 'WORKS' : 'REFUSED'} (step1 rc=${step1.rc}, step2 rc=${step2.rc}; controls ${ctlOuter1.rc}/${ctlSession.rc})`;
    process.stderr.write(`${evidence.summary}\n`);
    return { verdict: measured ? 'pass' : 'fail', evidence };
  } finally {
    done();
  }
}
