/**
 * @symbol #gnomon-local
 *
 * The child's half of the local-lane WRITE CHECK (#repo-room, spec §3.10 "Where the kernel acts on another
 * participant's lease"). A session whose config says `roomCheck: true` asks the kernel before every file write
 * (confine.ts `writeLocked`: write_file and edit, the child's only two writes) and writes only on an allow.
 *
 *   child → kernel  {type:'write_check', id:'wc-<n>', toolCallId, tool:'write_file'|'edit', paths:[1..3 absolute]}
 *   kernel → child  {type:'write_verdict', id, allow, line?}
 *
 * The child holds NO lease logic: it sends the forms of the path and obeys the answer. A deny is refused with the
 * kernel's line as given. No verdict within WRITE_CHECK_TIMEOUT_MS, or the run's abort, is refused with the one fixed
 * line WRITE_CHECK_SILENT_LINE (fail closed, whether or not the room holds a lease). `write_verdict` is a closed
 * command: unknown fields are refused, the id must be a check id, `line` is at most WRITE_VERDICT_LINE_MAX chars and
 * its control and format characters are removed; a verdict for an id that is not open is refused.
 *
 * `toolCallId` is a label for the kernel's own bookkeeping: a model call id that fits WRITE_CHECK_LABEL_RE goes as
 * is, any other as `h:` and the first 32 hex chars of its sha256 (writeCheckLabel; the kernel computes the same).
 */
import { createHash } from 'node:crypto';

export type WriteTool = 'write_file' | 'edit';
export const WRITE_TOOLS: readonly WriteTool[] = Object.freeze(['write_file', 'edit']);

/** How long one check waits for its verdict. */
export const WRITE_CHECK_TIMEOUT_MS = 5_000;
/** The one line of a write refused because no verdict came (a timeout or the run's abort). */
export const WRITE_CHECK_SILENT_LINE = 'Refused: the Gnomon kernel did not answer the write check, so nothing was written. Retry the write.';
/** The line of a deny verdict that carried no line of its own. */
export const WRITE_CHECK_DENIED_LINE = 'Refused: the Gnomon kernel denied this write. Nothing was written.';
export const WRITE_VERDICT_LINE_MAX = 512;
export const WRITE_CHECK_ID_RE = /^wc-[1-9]\d{0,9}$/;
export const WRITE_CHECK_LABEL_RE = /^[A-Za-z0-9_:-]{1,64}$/;
/** Checks waiting for a verdict at once (a turn runs at most a few writes in parallel). */
export const WRITE_CHECK_OPEN_MAX = 64;

/** The label a model call id travels under (see the header). */
export function writeCheckLabel(toolCallId: string): string {
  return WRITE_CHECK_LABEL_RE.test(toolCallId) ? toolCallId : `h:${createHash('sha256').update(toolCallId, 'utf8').digest('hex').slice(0, 32)}`;
}

export interface LeaseVerdict {
  allow: boolean;
  line?: string;
}
export interface WriteVerdict extends LeaseVerdict {
  id: string;
}

const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** write_verdict → the verdict, or why the command is refused (closed keys, bounded fields). */
export function parseWriteVerdict(cmd: Record<string, unknown>): WriteVerdict | { error: string } {
  const extra = Object.keys(cmd).find((k) => !['type', 'id', 'allow', 'line'].includes(k));
  if (extra !== undefined) return { error: `unknown field ${extra.slice(0, 32)}` };
  if (typeof cmd.id !== 'string' || !WRITE_CHECK_ID_RE.test(cmd.id)) return { error: 'id is not a write check id' };
  if (typeof cmd.allow !== 'boolean') return { error: 'allow must be a boolean' };
  if (cmd.line === undefined) return { id: cmd.id, allow: cmd.allow };
  if (typeof cmd.line !== 'string' || cmd.line.length > WRITE_VERDICT_LINE_MAX) return { error: `line must be text of at most ${WRITE_VERDICT_LINE_MAX} chars` };
  const line = cmd.line.replace(CONTROL, '');
  return { id: cmd.id, allow: cmd.allow, ...(line ? { line } : {}) };
}

export interface WriteCheckerOptions {
  emit: (ev: Record<string, unknown>) => void;
  timeoutMs?: number;
  /** the clock (tests): arm `fn` after `ms`, return how to disarm it */
  setTimer?: (fn: () => void, ms: number) => () => void;
}

const realTimer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** The child's write-check port: write_check out, write_verdict in, the timeout and the abort. */
export class WriteChecker {
  readonly #o: WriteCheckerOptions;
  readonly #open = new Map<string, (v: LeaseVerdict) => void>();
  #n = 0;

  constructor(o: WriteCheckerOptions) {
    this.#o = o;
  }

  get open(): number {
    return this.#open.size;
  }

  /** Ask the kernel about one write. Resolves with its verdict, or a deny carrying the fixed line (silence, abort). */
  check(q: { tool: WriteTool; toolCallId: string; paths: readonly string[] }, signal?: AbortSignal): Promise<LeaseVerdict> {
    const silent: LeaseVerdict = { allow: false, line: WRITE_CHECK_SILENT_LINE };
    if (signal?.aborted || this.#open.size >= WRITE_CHECK_OPEN_MAX) return Promise.resolve(silent);
    const id = `wc-${++this.#n}`;
    return new Promise<LeaseVerdict>((resolve) => {
      const onAbort = (): void => settle(silent);
      const disarm = (this.#o.setTimer ?? realTimer)(() => settle(silent), this.#o.timeoutMs ?? WRITE_CHECK_TIMEOUT_MS);
      const settle = (v: LeaseVerdict): void => {
        if (!this.#open.delete(id)) return;
        disarm();
        signal?.removeEventListener('abort', onAbort);
        resolve(v);
      };
      this.#open.set(id, settle);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#o.emit({ type: 'write_check', id, toolCallId: writeCheckLabel(q.toolCallId), tool: q.tool, paths: [...q.paths] });
    });
  }

  /** A write_verdict: settles its check (false when no check with that id is open). */
  verdict(v: WriteVerdict): boolean {
    const settle = this.#open.get(v.id);
    if (!settle) return false;
    settle(v.allow ? { allow: true } : { allow: false, line: v.line ?? WRITE_CHECK_DENIED_LINE });
    return true;
  }
}
