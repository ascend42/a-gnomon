/**
 * @symbol #session-runner
 *
 * T-2026-10-21-013 (session profile v13, probe p-projects-writes): the supervisor's pre-step for the SCOPED transcript
 * carve (policy.ts `claudeTranscriptScope`). Before a darwin Claude spawn it creates, owner-only (0700) and only where
 * nothing is at the path, every dir the profile literal re-denies — `projects`, each `projects/<enc>` the cwd encodes
 * to, `projects/<enc>/<uuid>` and `projects/<enc>/memory` — so each literal deny names a real dir the session can
 * neither remove, rename nor swap for a link. It `lstat`s each first and refuses, leaving it alone, on a symlink, a
 * non-directory, a dir owned by another uid, or one that is group- or world-writable (the ensureSessionEnvDir rules).
 * An existing `<enc>/<uuid>.jsonl` must be a regular file of this uid with one link (a planted symlink or hardlink
 * would carry this session's appends into another file). Any refusal is returned; the supervisor then withholds the
 * whole transcript carve (fail closed, `session.sandbox{phase:'transcripts-withheld'}`) and a resume is refused.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CLAUDE_MEMORY_REL, CLAUDE_PROJECT_ENC_MAX, CLAUDE_TASKS_REL, CLAUDE_TRANSCRIPTS_REL, SESSION_UUID_RE, claudeProjectEnc } from '../manifest/policy.js';
import { privateToUser } from '../../platform/owner-only.js';

/** Pre-create this spawn's transcript dirs (see the file header). Returns the refusal reason, or null. Never throws. */
export function ensureTranscriptScope(userClaudeDir: string, uuid: string, cwds: readonly string[]): string | null {
  if (!SESSION_UUID_RE.test(uuid)) return 'malformed session uuid';
  if (!cwds.length || cwds.some((c) => !path.isAbsolute(c))) return 'no absolute cwd';
  const projects = path.join(userClaudeDir, CLAUDE_TRANSCRIPTS_REL);
  const encs = [...new Set(cwds.map(claudeProjectEnc))];
  if (encs.some((e) => e.length > CLAUDE_PROJECT_ENC_MAX)) return `the cwd encodes to a projects dir name over ${CLAUDE_PROJECT_ENC_MAX} characters`;
  const uid = process.getuid?.();
  const dirs = [projects, ...encs.flatMap((e) => [path.join(projects, e), path.join(projects, e, uuid), path.join(projects, e, CLAUDE_MEMORY_REL)])];
  for (const dir of dirs) {
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dir);
    } catch {
      st = null;
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return `${dir} is ${st.isSymbolicLink() ? 'a symlink' : 'not a directory'}`;
    if (st && uid !== undefined && st.uid !== uid) return `${dir} is owned by uid ${st.uid}, not ${uid}`;
    if (st && !privateToUser(dir, st)) return `${dir} is group- or world-writable (mode ${(st.mode & 0o777).toString(8)})`;
    if (!st) {
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        return `cannot create ${dir}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`;
      }
    }
  }
  for (const e of encs) {
    const t = path.join(projects, e, `${uuid}.jsonl`);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(t);
    } catch {
      continue; // a new session: Claude Code creates it
    }
    if (st.isSymbolicLink() || !st.isFile()) return `${t} is ${st.isSymbolicLink() ? 'a symlink' : 'not a regular file'}`;
    if (uid !== undefined && st.uid !== uid) return `${t} is owned by uid ${st.uid}, not ${uid}`;
    if (st.nlink !== 1) return `${t} has ${st.nlink} hard links`;
  }
  return null;
}

/**
 * Session profile v14 (probe p-tasks-writes, Claude Code 2.1.333): TaskCreate / TaskUpdate / TaskList keep the
 * session's task list in `~/.claude/tasks/<session-id>/` (`.lock`, `.highwatermark`, `<n>.json`). Pre-create `tasks`
 * and `tasks/<uuid>` owner-only (0700), only where nothing is at the path, so the profile's literal re-deny of both
 * names a real dir the session can neither remove, rename nor swap for a link. Refuses (returns the reason, leaves the
 * entry alone) on a malformed uuid, a symlink, a non-directory, a dir of another uid, or a group- or world-writable
 * one. Never throws.
 */
export function ensureTasksDir(userClaudeDir: string, uuid: string): string | null {
  if (!SESSION_UUID_RE.test(uuid)) return 'malformed session uuid';
  const root = path.join(userClaudeDir, CLAUDE_TASKS_REL);
  const uid = process.getuid?.();
  for (const dir of [root, path.join(root, uuid)]) {
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dir);
    } catch {
      st = null;
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return `${dir} is ${st.isSymbolicLink() ? 'a symlink' : 'not a directory'}`;
    if (st && uid !== undefined && st.uid !== uid) return `${dir} is owned by uid ${st.uid}, not ${uid}`;
    if (st && !privateToUser(dir, st)) return `${dir} is group- or world-writable (mode ${(st.mode & 0o777).toString(8)})`;
    if (!st) {
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        return `cannot create ${dir}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`;
      }
    }
  }
  return null;
}

/**
 * The supervisor's one-call v14 pre-step, spread into the session policy input: on darwin it pre-creates this spawn's
 * `tasks/<uuid>` (ensureTasksDir) and returns `{ claudeTasks: uuid }`; on a refusal it reports the reason through
 * `onWithheld` (fire and forget; a logging failure is swallowed) and returns `{}`, so the carve is withheld (fail
 * closed: task tools fail, nothing else changes). Other platforms: `{}` (no ~/.claude write deny to carve out of).
 */
export function claudeTasksInput(platform: string, userClaudeDir: string, uuid: string, onWithheld: (reason: string) => unknown): { claudeTasks?: string } {
  if (platform !== 'darwin') return {};
  const refused = ensureTasksDir(userClaudeDir, uuid);
  if (refused === null) return { claudeTasks: uuid };
  try {
    void Promise.resolve(onWithheld(refused)).catch(() => undefined);
  } catch {
    /* the report is best effort; the carve is withheld either way */
  }
  return {};
}
