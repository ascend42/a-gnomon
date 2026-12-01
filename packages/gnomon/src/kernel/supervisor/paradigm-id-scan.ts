/**
 * @symbol #paradigm-id-scan
 * @symbol #file-marks
 * Gnomon taint arc D4 §4b "Paradigm reads" (arky-d4-plan): the PURE half of first-party Paradigm read detection.
 *
 *   ids        extractParadigmIds(text): lore `L-…`, decisions `TD-…`, tasks `T-…`, notebook `nb-…` ids in a text
 *   writes     paradigmWriteIdOf(op, resultText, inputId?): the id a Paradigm write produced, by a per-op-family
 *              regex over its result; null = id-unknown (an op outside the table, or no id in the result)
 *   fold       foldParadigmMarks(rows): live tainted paradigm.written ids, the id-unknown rows, and the live
 *              session-recovery writes (checkpoint, handoff); paradigm.reviewed retires them
 *   steering   paradigmConsumedPath(rel): `.purpose`, `.paradigm/**`, `portal.yaml` — a live file mark on one of these
 *              (or an id-unknown row) makes EVERY Paradigm read in that repo taint until review (fail closed)
 *   read       paradigmReadTaint(text, state): the reason a Paradigm read result taints, or null
 *
 * Ids are global: a workspace read is scanned against every repo's live ids. No filesystem, no process.
 */
import { PARADIGM_ID_PATTERN } from '@a-company/gnomon-contracts';
import type { FileMarks, MarkLogRow } from './file-marks.js';
import { normRel } from './file-marks.js';

/** The id shapes Paradigm mints (paradigm-mcp task-loader, lore, decision-loader, notebook-loader). */
export const PARADIGM_ID_SHAPES: Readonly<Record<'lore' | 'decision' | 'task' | 'notebook', RegExp>> = Object.freeze({
  lore: /(?<![A-Za-z0-9_-])L-\d{4}-\d{2}-\d{2}-[A-Za-z0-9][A-Za-z0-9_-]{0,96}/g,
  decision: /(?<![A-Za-z0-9_-])TD-\d{4}-\d{2}-\d{2}-[A-Za-z0-9]{1,16}(?![A-Za-z0-9_])/g,
  task: /(?<![A-Za-z0-9_-])T-\d{4}-\d{2}-\d{2}-[A-Za-z0-9]{1,16}(?![A-Za-z0-9_])/g,
  notebook: /(?<![A-Za-z0-9_-])nb-[a-z0-9][a-z0-9-]{0,120}/g,
});

const trimId = (s: string): string => s.replace(/-+$/, '');

/** Every Paradigm id in a text (deduplicated, in first-seen order; each one a valid contract id). */
export function extractParadigmIds(text: string): string[] {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set<string>();
  for (const re of Object.values(PARADIGM_ID_SHAPES)) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const id = trimId(m[0]);
      if (PARADIGM_ID_PATTERN.test(id)) seen.add(id);
    }
  }
  return [...seen];
}

/** Write op families → the id shape their result names (ops are paradigm.written{op}: `<tool>` or `<tool>.<op>`). */
const WRITE_FAMILIES: ReadonlyArray<readonly [RegExp, keyof typeof PARADIGM_ID_SHAPES]> = Object.freeze([
  [/^paradigm_lore([._]|$)/, 'lore'],
  [/^paradigm_decision([._]|$)/, 'decision'],
  [/^paradigm_task([._]|$)/, 'task'],
  [/^paradigm_notebook([._]|$)/, 'notebook'],
] as const);

/**
 * The id a Paradigm write produced: the input's own id when it named one (an update), else the first id of the op
 * family's shape in its result text. null = id-unknown (the op is outside the table or its result names no id), which
 * the read check treats as a steering mark (every Paradigm read in the repo taints until review).
 */
export function paradigmWriteIdOf(op: string, resultText: string, inputId?: string): string | null {
  if (inputId !== undefined && PARADIGM_ID_PATTERN.test(inputId)) return inputId;
  const fam = WRITE_FAMILIES.find(([re]) => re.test(op));
  if (!fam || typeof resultText !== 'string') return null;
  const re = PARADIGM_ID_SHAPES[fam[1]];
  re.lastIndex = 0;
  const m = re.exec(resultText);
  re.lastIndex = 0;
  if (!m) return null;
  const id = trimId(m[0]);
  return PARADIGM_ID_PATTERN.test(id) ? id : null;
}

/** A repo-relative path Paradigm itself reads back into sessions: `.purpose`, `.paradigm/**`, `portal.yaml`. */
export function paradigmConsumedPath(rel: string): boolean {
  const segs = normRel(rel).split('/').filter(Boolean);
  if (!segs.length) return false;
  const base = segs[segs.length - 1]!;
  if (base === '.purpose' || base.endsWith('.purpose')) return true;
  if (segs.slice(0, -1).includes('.paradigm')) return true;
  return base === 'portal.yaml' || base === 'portal.yml';
}

/** Session-recovery writes whose content a NEW session's auto-recovery preamble reads (§4b auto-recovery). */
export function recoveryWriteOp(op: string): boolean {
  return /^paradigm_session[._]checkpoint$/.test(op) || /^paradigm_handoff([._]|$)/.test(op) || /^paradigm_session[._]handoff/.test(op);
}

/**
 * Addendum 2: the write families whose id-less tainted rows are id-unknown (lore, decision, task, notebook, habits,
 * protocol). Ops that carry no model-written content (reindex) and `.purpose` writes (tracked as file marks on the
 * path, by the sweep) are not id-unknown; session-recovery writes are tracked as `recovery`.
 */
export function idUnknownOp(op: string): boolean {
  return /^paradigm_(lore|decision|task|notebook|habits?|protocol)([._]|$)/.test(op);
}

/** The log kinds foldParadigmMarks reads. */
export const PARADIGM_MARK_FOLD_KINDS: readonly string[] = Object.freeze(['paradigm.written', 'paradigm.reviewed']);

export interface ParadigmWrite { op: string; hsid: string; at: string; repo: string | null; /** recovery writes only: the written id, when the row named one */ id?: string }

export interface ParadigmMarks {
  /** live tainted ids → the write that made them */
  ids: Map<string, ParadigmWrite>;
  /**
   * live tainted writes with no id (id-unknown). D6 retires them with paradigm.reviewed{op, id: <the writer's hsid>}:
   * the writer's hsid is the review handle of its id-unknown rows of that op.
   */
  unknown: ParadigmWrite[];
  /** live tainted session-recovery writes (checkpoint, handoff), with or without an id */
  recovery: ParadigmWrite[];
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Fold paradigm.written / paradigm.reviewed rows (log order). `repoOf(hsid)` places a writer's rows (else null = every repo). */
export function foldParadigmMarks(rows: Iterable<MarkLogRow>, o: { kernelPrincipal?: string; repoOf?: (hsid: string) => string | null } = {}): ParadigmMarks {
  const ids = new Map<string, ParadigmWrite>();
  let unknown: ParadigmWrite[] = [];
  let recovery: Array<Omit<ParadigmWrite, 'id'> & { id: string | null }> = [];
  for (const r of rows) {
    if (o.kernelPrincipal !== undefined && r.principal !== undefined && r.principal !== o.kernelPrincipal) continue;
    const p = r.payload;
    if (!isObj(p) || typeof p.op !== 'string') continue;
    if (r.kind === 'paradigm.written') {
      if (p.tainted !== true) continue;
      const hsid = typeof p.hsid === 'string' ? p.hsid : '';
      const w: ParadigmWrite = { op: p.op, hsid, at: r.at, repo: hsid && o.repoOf ? o.repoOf(hsid) : null };
      const id = typeof p.id === 'string' ? p.id : null;
      if (id !== null) ids.set(id, w);
      else if (idUnknownOp(p.op)) unknown.push(w);
      if (recoveryWriteOp(p.op)) recovery.push({ ...w, id });
    } else if (r.kind === 'paradigm.reviewed' && typeof p.id === 'string') {
      const id = p.id;
      ids.delete(id);
      unknown = unknown.filter((u) => !(u.hsid === id && u.op === p.op));
      recovery = recovery.filter((u) => (u.id === null ? !(u.hsid === id && u.op === p.op) : u.id !== id));
    }
  }
  return { ids, unknown, recovery: recovery.map(({ id, ...w }) => (id !== null ? { ...w, id } : w)) };
}

/** Does any live mark in this repo steer Paradigm (a consumed path, or an id-unknown write placed here or nowhere)? */
export function paradigmSteeringLive(marks: FileMarks, pm: ParadigmMarks, repo: string): boolean {
  if (pm.unknown.some((u) => u.repo === null || u.repo === repo)) return true;
  return marks.liveFor(repo).some((m) => paradigmConsumedPath(m.rel));
}

/** Is a live tainted session-recovery write placed in this repo (or unplaced)? Then new sessions there run with
 *  PARADIGM_AUTO_RECOVERY=0 (§4b auto-recovery). */
export function recoveryMarkLive(pm: ParadigmMarks, repo: string): boolean {
  return pm.recovery.some((w) => w.repo === null || w.repo === repo);
}

export type ParadigmReadTaint = { why: 'id'; id: string } | { why: 'steering' } | null;

const ID_CHAR = /[A-Za-z0-9_-]/;

/** Is `id` in `text` as a whole id (no id character on either side)? */
function containsId(text: string, id: string): boolean {
  for (let k = text.indexOf(id); k >= 0; k = text.indexOf(id, k + 1)) {
    const before = k > 0 ? text[k - 1]! : '';
    const after = text[k + id.length] ?? '';
    if (!ID_CHAR.test(before) && !ID_CHAR.test(after)) return true;
  }
  return false;
}

/**
 * Why a first-party Paradigm read result taints (spec §3.4.7), or null. (ii) first: a live steering mark in the repo
 * (`steering`, from paradigmSteeringLive) taints every read; then (i) any live tainted id named in the text.
 */
export function paradigmReadTaint(text: string, st: { liveIds: Iterable<string>; steering: boolean }): ParadigmReadTaint {
  if (st.steering) return { why: 'steering' };
  if (typeof text !== 'string' || !text) return null;
  for (const id of st.liveIds) if (containsId(text, id)) return { why: 'id', id };
  return null;
}
