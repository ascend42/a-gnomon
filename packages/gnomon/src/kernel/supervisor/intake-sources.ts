/**
 * @symbol #intake-sources
 * @symbol #session-taint
 * Gnomon taint arc C3/C4 (arky-plan §1a–1c, §5; Aegis 3g): the PURE half of the supervisor's new outside-text sources
 * and its provenance rows. No filesystem, no process: the supervisor reads the stream, this file names what it saw.
 *
 *   bash-network   a Bash can_use_tool whose command #net-class classifies ⇒ {kind:'bash', class, host?}
 *   mcp-outside    a tool named mcp__<server>__<tool> ⇒ {kind:'mcp', server, tool} (the daemon port decides whether it taints)
 *   plugin-skill   a Skill tool_use whose `skill` is <plugin>:<name> of a plugin that is not first-party (Paradigm) and
 *                  not the kernel-staged repo plugin ⇒ {kind:'skill', plugin, skill}
 *
 * C4 (recorded only, the D4 slot): the file an editing tool wrote (file.written), a first-party Paradigm write op
 * (paradigm.written), and which repo paths steer later sessions (Aegis 3g: on a tainted session these never auto-pass).
 */
import { INTAKE_PLUGIN_PATTERN, INTAKE_SERVER_PATTERN, INTAKE_SKILL_PATTERN, PARADIGM_ID_PATTERN, PARADIGM_OP_PATTERN, TOOL_BROKER_TOOL_PATTERN, type TaintCause } from '@a-company/gnomon-contracts';
import type { IntakeSrc } from './intake.js';
import type { NetHit } from './net-class.js';
import { FIRST_PARTY_READ_OPS, FIRST_PARTY_TOOL_PREFIX, mcpOpOf } from './first-party-reads.js';

/** A name a row cannot carry (it fails the contract pattern) is named by this placeholder; the intake still happens. */
export const UNNAMED = 'unnamed';

/** The plugins whose skills are first-party (decision 5: Paradigm only). */
export const FIRST_PARTY_PLUGINS: readonly string[] = Object.freeze(['paradigm']);

/** The cause a held source brings when its result arrives (or its id is evicted). */
export function causeOfSrc(src: IntakeSrc): TaintCause {
  switch (src.kind) {
    case 'web': return 'web-fetch';
    case 'search': return 'web-search';
    case 'mcp': return 'mcp-outside';
    case 'bash': return 'bash-network';
    case 'skill': return 'plugin-skill';
    case 'peer': return 'peer-handoff';
    case 'file': return 'inherited-file';
  }
}

/** The tool a held source's intake row names when only the source is left (an evicted id). */
export function toolOfSrc(src: IntakeSrc): string {
  return src.kind === 'file' ? (src.via === 'paradigm' || src.via === 'context' ? 'Read' : src.via) : src.kind === 'bash' ? 'Bash' : src.kind === 'skill' ? 'Skill' : src.kind === 'mcp' ? `mcp__${src.server}__${src.tool}` : src.kind === 'search' ? 'WebSearch' : 'WebFetch';
}

/**
 * inherited-file's source from a #file-marks hit: a file mark names its path and markHash; a Paradigm-id hit (8.2.4
 * gaps) names the write's op and id, and is always via paradigm.
 */
export function fileSrcOf(hit: { repo: string; fromHsid?: string } & ({ path: string; markHash: string } | { op: string; id: string }), via: 'Read' | 'Grep' | 'Bash' | 'paradigm' | 'context'): IntakeSrc {
  const from = hit.fromHsid ? { fromHsid: hit.fromHsid } : {};
  if ('op' in hit) return { kind: 'file', repo: hit.repo, op: hit.op, id: hit.id, via: 'paradigm', ...from };
  return { kind: 'file', repo: hit.repo, path: hit.path, markHash: hit.markHash, via, ...from };
}

/** bash-network's source: the class and the host when #net-class saw a plain one. */
export function bashSrcOf(hit: NetHit): IntakeSrc {
  return { kind: 'bash', class: hit.class, ...(hit.host ? { host: hit.host } : {}) };
}

/** `mcp__<server>__<tool>` ⇒ its parts (the server is the part before the first `__` after the prefix); else null. */
export function mcpToolParts(tool: string | null | undefined): { server: string; tool: string } | null {
  if (typeof tool !== 'string' || !tool.startsWith('mcp__')) return null;
  const rest = tool.slice(5);
  const i = rest.indexOf('__');
  if (i <= 0 || i + 2 >= rest.length) return null;
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) };
}

/** mcp-outside's source, its names fitted to the row (a name the contract refuses is UNNAMED, never dropped). */
export function mcpSrcOf(parts: { server: string; tool: string }): IntakeSrc {
  return { kind: 'mcp', server: INTAKE_SERVER_PATTERN.test(parts.server) ? parts.server : UNNAMED, tool: TOOL_BROKER_TOOL_PATTERN.test(parts.tool) ? parts.tool : UNNAMED };
}

/**
 * plugin-skill's source for a Skill tool_use input, or null when it brings no plugin text: no `<plugin>:<name>` form, a
 * first-party plugin, or a skill of the kernel-staged repo plugin (`staged(plugin, name)`: the repo is the trust root).
 */
export function skillSrcOf(input: unknown, staged: (plugin: string, skill: string) => boolean): IntakeSrc | null {
  const raw = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).skill : undefined;
  if (typeof raw !== 'string') return null;
  const i = raw.indexOf(':');
  if (i <= 0 || i === raw.length - 1) return null;
  const plugin = raw.slice(0, i);
  const skill = raw.slice(i + 1);
  if (FIRST_PARTY_PLUGINS.includes(plugin)) return null;
  if (staged(plugin, skill)) return null;
  return { kind: 'skill', plugin: INTAKE_PLUGIN_PATTERN.test(plugin) ? plugin : UNNAMED, skill: INTAKE_SKILL_PATTERN.test(skill) ? skill : UNNAMED };
}

/* ── C4 ──────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** file.written{tool} (contracts FILE_WRITE_TOOLS): the editing tools whose results the kernel hashes. */
export const FILE_WRITE_TOOL_SET: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** The path an editing tool_use names, as written and of any length (file_path; NotebookEdit's notebook_path, else its file_path), or null. */
export function editPathOf(tool: string, input: unknown): string | null {
  if (!FILE_WRITE_TOOL_SET.has(tool) || input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const p = tool === 'NotebookEdit' ? (o.notebook_path ?? o.file_path) : o.file_path;
  return typeof p === 'string' && p.length > 0 ? p : null;
}

/**
 * A first-party Paradigm write: a `mcp__paradigm__*` call that is not on the read allowlist. `op` is the tool (family
 * tools: `<tool>.<op>`), `id` the input's own id when it names one (an update); the id a create mints is not known here.
 */
export function paradigmWriteOf(tool: string, input: unknown): { op: string; id?: string } | null {
  if (!tool.startsWith(FIRST_PARTY_TOOL_PREFIX)) return null;
  const name = tool.slice(FIRST_PARTY_TOOL_PREFIX.length);
  const op = mcpOpOf(input);
  if (Object.hasOwn(FIRST_PARTY_READ_OPS, name) && FIRST_PARTY_READ_OPS[name]!.includes(op)) return null;
  const opName = (op !== null ? `${name}.${op}` : name).toLowerCase();
  if (!PARADIGM_OP_PATTERN.test(opName)) return null;
  const o = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const id = [o.id, o.taskId, o.task_id, o.decisionId, o.loreId].find((v): v is string => typeof v === 'string' && PARADIGM_ID_PATTERN.test(v));
  return { op: opName, ...(id ? { id } : {}) };
}

/** Paradigm write ops that steer later sessions (lore, decisions, notebook, habits): counted in the ledger's steers. */
export function paradigmSteers(op: string): boolean {
  return /^paradigm_(lore|decision|notebook|habits?)\b/.test(op);
}

/** The Paradigm families a text for Claude may name. */
export const PARADIGM_FAMILIES: readonly string[] = Object.freeze(['lore', 'decision', 'notebook', 'habit', 'habits', 'task']);

/**
 * The family a Paradigm write went to, for the checkpoint seed and the rewind note: the agent picks an op's own words,
 * so only a name on the closed list is carried (`paradigm_lore.record` is `lore`), and any other op is `Paradigm`.
 */
export function paradigmFamily(op: string): string {
  const family = op.replace(/^paradigm_/, '').replace(/[^a-z][^]*$/, '');
  return PARADIGM_FAMILIES.includes(family) ? family : 'Paradigm';
}

/**
 * Aegis 3g (G-TNT-25): a repo-relative path ('/'-separated) that steers later sessions. On a tainted session an
 * auto-edits pass (or an "edits in this repo" / "this file" rule) never passes it; it becomes a card. Also counted in
 * the ledger's steers: `.purpose` files, README*, docs/**\/*.md, skill dirs (.claude/skills/**, any skills/<name>/ dir
 * holding a SKILL.md), CLAUDE.md, .claude/** and memory files.
 */
export function steeringPath(rel: string): boolean {
  const segs = rel.split('/').filter(Boolean);
  if (!segs.length) return false;
  const base = segs[segs.length - 1]!;
  const lower = base.toLowerCase();
  if (base === '.purpose' || lower.endsWith('.purpose')) return true;
  if (/^readme(\..*)?$/i.test(base)) return true;
  if (segs[0]!.toLowerCase() === 'docs' && lower.endsWith('.md')) return true;
  if (lower === 'claude.md' || lower === 'claude.local.md' || lower === 'agents.md' || lower === 'memory.md') return true;
  if (segs.includes('.claude')) return true;
  const sk = segs.findIndex((s) => s.toLowerCase() === 'skills');
  if (sk >= 0 && sk < segs.length - 1) return true;
  return false;
}
