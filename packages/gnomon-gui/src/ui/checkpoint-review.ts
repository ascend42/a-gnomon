/**
 * @symbol #gui-checkpoint-review
 *
 * #gui-checkpoint-review (8.2.4 taint arc C8; Luna 824 §6, A1, A4; Mika N7, N8). The session-reset card unfolded over
 * the centre column (the loop-trust-unfolded pattern: the same card at most 96ch wide, sections in .lt-sec, a sticky
 * .lt-foot with the keys and the presence line). The sessions rail, the stack and the header stay in view.
 *
 *   - Sections 1–4 are the kernel's facts; each has `Leave out` / `Put back` (aria-pressed); a left-out section folds
 *     to its head and leaves the preview.
 *   - Claude's five notes are `field` textareas inside ONE data box (dashed --key-edge edge, label `data`). Flagged
 *     passages show through an aria-hidden mirror laid over each textarea (the composer's dictation mirror), redrawn as
 *     the human types; the kernel re-marks on each preview.
 *   - The preview is the seed exactly, in the raw fold's text box; it refreshes 400 ms after the last edit.
 *   - Restart from this sends request.session.reset{…, shownHash} (one press, Luna A4). Back (and Esc) sends
 *     request.session.back{hsid} (C7), falling back to the session-reset card's deny on a kernel without it (A1).
 * core/checkpoint-review.ts holds the words and the model. Display only: the kernel recomposes and refuses.
 */
import { h, type MiniDoc, type MiniEl } from '../core/render.js';
import {
  charCount, countLine, fileStat, foot, groupN, leftOutHead, messageWho, NOTE_CAPS, NOTE_FIELDS, orderedFiles, overCap, parseReview, refusalState, resetRequest, REVIEW, reviewTitle, sectionHead, segments, writingClock,
  type FootState, type Marked, type NoteKey, type ReviewModel, type SectionKey,
} from '../core/checkpoint-review.js';
import { tickMarksOf, TICK, type TickMark } from '../core/file-review.js';

export interface ReviewDeps {
  doc: Document;
  /** the centre column the view lies over */
  host: HTMLElement;
  /** a kernel call; throws a refusal {code, message, data} */
  call: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** Back on a kernel with no request.session.back: deny the session-reset card (A1) */
  backByCard: (hsid: string) => Promise<boolean>;
  /** the new session started: focus it */
  started: (hsid: string, fromHsid: string) => void;
  say: (text: string) => void;
  now: () => number;
}
export interface CheckpointReview {
  open(hsid: string, title: string, project: { name: string; hue: number } | null): Promise<void>;
  close(refocus: boolean): void;
  isOpen(): boolean;
  hsid(): string | null;
}

const PREVIEW_REST_MS = 400;
const POLL_MS = 2000;
const MSGS_MORE = { more: '↓ more below: scroll your messages', end: 'end of your messages' } as const;
type Refusal = { code?: string; message?: string; data?: unknown };

export function mountCheckpointReview(d: ReviewDeps): CheckpointReview {
  const doc = d.doc as unknown as MiniDoc;
  const wrap = d.doc.createElement('div');
  wrap.className = 'lt-wrap ck-wrap';
  wrap.hidden = true;
  d.host.appendChild(wrap);

  let cur: {
    hsid: string; title: string; project: { name: string; hue: number } | null; m: ReviewModel; notes: Record<NoteKey, string>; edited: boolean;
    left: Set<SectionKey>; foot: FootState; updating: boolean; flagAt: number; openFiles: Set<string>; opener: Element | null;
    /** #gui-file-review (Luna D9 §6b): the files offered a `reviewed` tick (the kernel's marks) and the ticked paths */
    marks: TickMark[]; ticked: Set<string>;
  } | null = null;
  let rest: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  // edits are kept for the session (Back returns to the choice; a second Review shows them again)
  const kept = new Map<string, { notes: Record<NoteKey, string>; left: Set<SectionKey> }>();

  const include = (): SectionKey[] | null => (cur && cur.left.size ? cur.m.include.filter((k) => !cur!.left.has(k)) : null);
  const ticks = (): TickMark[] => (cur ? cur.marks.filter((m) => cur!.ticked.has(m.path)) : []);
  const req = (shownHash?: string) => resetRequest(cur!.hsid, { notes: cur!.edited ? cur!.notes : null, include: include(), reviewed: ticks(), ...(shownHash ? { shownHash } : {}) });

  async function preview(): Promise<void> {
    if (!cur) return;
    const at = cur;
    const r = req();
    try {
      const raw = await d.call(r.kind, r.payload);
      const m = parseReview(raw);
      if (!m || cur !== at) return;
      at.m = m;
      at.marks = tickMarksOf(raw);
      if (!at.edited) at.notes = { ...m.notes };
      if (at.foot.kind === 'writing' && m.phase !== 'writing') at.foot = { kind: 'ready' };
    } catch {
      // the preview keeps what it showed; the foot says nothing new
    }
    if (cur === at) {
      at.updating = false;
      paint(false);
    }
  }

  /**
   * `zeroWidth` (Mika 824 S10): in the mirror over a note's textarea the `¦` takes no advance (a zero-width wrapper,
   * the glyph absolute inside it), so the caret and the visible text never drift apart after a stripped point.
   */
  function markedEl(m: Marked, cls = '', zeroWidth = false): MiniEl {
    return h(doc, 'span', cls ? { class: cls } : null, ...segments(m).map((s) =>
      s.stripped ? (zeroWidth ? h(doc, 'span', { class: 'ck-strip zw', title: REVIEW.strippedTitle, 'aria-label': REVIEW.strippedTitle }, h(doc, 'span', { class: 'ck-strip-g' }, '¦')) : h(doc, 'span', { class: 'ck-strip', title: REVIEW.strippedTitle, 'aria-label': REVIEW.strippedTitle }, '¦')) : s.why ? h(doc, 'span', { class: 'ck-mark', tabindex: '-1', title: s.why }, s.text) : s.text));
  }

  function section(k: SectionKey, body: Array<MiniEl | null>, extra: MiniEl | null = null): MiniEl {
    const out = !!cur?.left.has(k);
    return h(doc, 'div', { class: `lt-sec ck-sec${out ? ' closed' : ''}`, 'data-sec': k },
      h(doc, 'h3', null, out ? leftOutHead(k) : sectionHead(k, cur!.m), h(doc, 'button', { class: 'key quiet', type: 'button', 'data-ck': 'leave', 'data-k': k, 'aria-pressed': String(out) }, out ? REVIEW.putBack : REVIEW.leaveOut), k === 'files' && !out ? tickAllEl() : null),
      ...(out ? [] : body), out ? null : extra);
  }

  /** Luna D9 §6b: a row's `reviewed` checkbox (checked set here: the allowlist takes no `checked`, a constant shape) */
  function tickBox(path: string, ticked: boolean): MiniEl {
    const cb = h(doc, 'input', { type: 'checkbox', 'data-ck': 'tick', 'data-k': path, 'aria-label': TICK.name(path) });
    if (ticked) cb.setAttribute('checked', '');
    return cb;
  }

  /** Luna D9 §6b: the files section head's quiet Review all, which toggles to Untick all */
  function tickAllEl(): MiniEl | null {
    if (!cur) return null;
    const tickable = cur.m.files.filter((x) => x.mark === 'after' && cur!.marks.some((t) => t.path === x.path.text));
    if (!tickable.length) return null;
    const all = tickable.every((x) => cur!.ticked.has(x.path.text));
    return h(doc, 'button', { class: 'key quiet', type: 'button', 'data-ck': 'tick-all' }, all ? TICK.none : TICK.all);
  }

  function notesEl(): MiniEl {
    const box = h(doc, 'div', { class: 'ck-data', role: 'group', 'aria-label': REVIEW.dataLabel }, h(doc, 'span', { class: 'ck-data-l', 'aria-hidden': 'true' }, REVIEW.dataLabel));
    for (const f of NOTE_FIELDS) {
      const ta = d.doc.createElement('textarea');
      ta.className = 'field ck-note ghosting'; // the composer's mirror: the textarea's text hides, the mirror draws it
      ta.rows = f.key === 'goal' || f.key === 'open_questions' ? 2 : 4;
      ta.spellcheck = true;
      ta.value = cur!.notes[f.key] ?? '';
      ta.dataset.note = f.key;
      ta.setAttribute('aria-label', f.label);
      const mirror = h(doc, 'div', { class: 'ck-mirror', 'aria-hidden': 'true' }, ...mirrorKids(f.key, ta.value));
      const cc = charCount(ta.value, NOTE_CAPS[f.key]);
      const row = h(doc, 'label', { class: 'ck-field' }, h(doc, 'span', { class: 'ck-flabel' }, f.label), h(doc, 'span', { class: 'ck-ta' }, mirror, ta as unknown as MiniEl), h(doc, 'span', { class: `ck-count${cc?.over ? ' over' : ''}`, 'data-count': f.key }, cc?.text ?? ''));
      box.appendChild(row);
    }
    return box;
  }

  /** the mirror under a note: the kernel's spans while the text is the one it marked, else plain text */
  function mirrorKids(k: NoteKey, text: string): Array<MiniEl | string> {
    const ns = cur?.m.noteSpans[k];
    const m: Marked = ns && ns.text === text ? ns : { text, spans: [], stripped: [] };
    return [markedEl(m, '', true), '\n'];
  }

  /** the line under the messages: they scroll, or their end is in view (hidden when they all fit) */
  function markMsgs(): void {
    const b = wrap.querySelector<HTMLElement>('.ck-msgs-box');
    const cue = b?.nextElementSibling;
    if (!b || !cue) return;
    const over = b.scrollHeight > b.clientHeight + 1;
    cue.classList.toggle('is-off', !over);
    cue.textContent = over && b.scrollTop + b.clientHeight >= b.scrollHeight - 2 ? MSGS_MORE.end : MSGS_MORE.more;
  }

  function paint(refocus: boolean): void {
    if (!cur) return;
    const m = cur.m;
    const focusSel = (() => {
      const a = d.doc.activeElement as HTMLElement | null;
      if (!a || !wrap.contains(a)) return null;
      if (a.dataset.note) return { note: a.dataset.note, start: (a as HTMLTextAreaElement).selectionStart, end: (a as HTMLTextAreaElement).selectionEnd };
      return { ck: a.dataset.ck ?? null, k: a.dataset.k ?? null };
    })();
    const over = overCap(cur.notes);
    const f = foot(cur.foot.kind === 'ready' && m.phase === 'writing' ? { kind: 'writing' } : cur.foot, { over });
    const writing = m.phase === 'writing';
    const ordered = orderedFiles(m.files);
    const t = reviewTitle(cur.title);
    const card = h(doc, 'section', { class: `card kind-session-reset long${cur.project ? ` pe-h${cur.project.hue}` : ''}`, role: 'group', 'aria-label': t.label },
      h(doc, 'header', { class: 'card-head k' }, h(doc, 'span', { class: 'fam' }, '◇ session'), ' · ', cur.project ? h(doc, 'span', { class: `card-project pink h${cur.project.hue}` }, `■ ${cur.project.name}`) : null, cur.project ? ' · ' : null, h(doc, 'span', { class: 'card-kind' }, 'restart'), ' · ', h(doc, 'span', { class: 'card-requester' }, 'by you'), ' ', h(doc, 'span', { class: 'chip card-voice kernel-owned' }, 'hand only')),
      h(doc, 'h2', { class: 'card-title', ...(t.title ? { title: t.title } : {}) }, t.text),
      h(doc, 'span', { class: 'k-line kernel-owned' }, REVIEW.meta),
      h(doc, 'p', { class: 'ck-count-line', title: REVIEW.countTitle }, countLine(m.flagged),
        m.flagged ? ' ' : null, m.flagged ? h(doc, 'button', { class: 'key quiet', type: 'button', 'data-ck': 'next', 'aria-label': `Next flagged passage, ${Math.min(cur.flagAt + 2, m.flagged)} of ${m.flagged}` }, REVIEW.next) : null,
        m.flagged ? ' ' : null, m.flagged ? h(doc, 'button', { class: 'key quiet', type: 'button', 'data-ck': 'prev', 'aria-label': `Previous flagged passage, ${Math.max(cur.flagAt, 1)} of ${m.flagged}` }, REVIEW.prev) : null),
      section('messages', [
        h(doc, 'div', { class: 'ck-msgs-box', tabindex: '0', role: 'group', 'aria-label': 'your messages' }, h(doc, 'dl', { class: 'ck-msgs' }, ...m.messages.flatMap((x) => {
          const w = messageWho(x);
          return [h(doc, 'dt', null, w.time), h(doc, 'dd', null, h(doc, 'span', { class: 'q' }, `${w.who} `), x.text)];
        }))),
        h(doc, 'p', { class: 'meta card-more is-off', 'aria-hidden': 'true' }, MSGS_MORE.more),
        m.dropped ? h(doc, 'p', { class: 'meta' }, REVIEW.dropped(m.dropped)) : null,
      ]),
      section('files', [
        h(doc, 'ul', { class: 'ck-files' }, ...ordered.map((x) => {
          const open = cur!.openFiles.has(x.path.text);
          const diff = m.diffs[x.path.text];
          // Luna D9 §6b (N6): a row written after outside text that the kernel offers a tick for gets a checkbox
          const tickable = x.mark === 'after' && cur!.marks.some((t) => t.path === x.path.text);
          const ticked = tickable && cur!.ticked.has(x.path.text);
          return h(doc, 'li', tickable ? { class: 'ck-tickrow' } : null,
            h(doc, 'button', { class: 'ck-file', type: 'button', 'data-ck': 'file', 'data-k': x.path.text, 'aria-expanded': String(open), ...(diff ? {} : { 'aria-disabled': 'true' }) },
              h(doc, 'span', { class: 'caret', 'aria-hidden': 'true' }, diff ? (open ? '▾ ' : '▸ ') : '  '), h(doc, 'code', null, markedEl(x.path)), ' ', h(doc, 'span', { class: 'ck-stat' }, fileStat(x)), ' ', h(doc, 'span', { class: 'q' }, REVIEW.markWords[x.mark] ?? '')),
            tickable ? h(doc, 'label', { class: 'ck-tick' }, tickBox(x.path.text, ticked), ' ', TICK.label) : null,
            tickable ? h(doc, 'p', { class: 'meta ck-tick-note' }, ticked ? TICK.ticked : TICK.unticked) : null,
            open && diff ? h(doc, 'pre', { class: 'raw-line loop-diff ck-diff', tabindex: '0', 'aria-label': `the diff of ${x.path.text}` }, diff) : null);
        }), m.filesMore ? h(doc, 'li', { class: 'meta' }, `and ${groupN(m.filesMore)} more`) : null),
      ], h(doc, 'p', { class: 'meta' }, REVIEW.filesFoot)),
      m.steering.length + m.steeringMore > 0
        ? section('steering', [h(doc, 'ul', { class: 'ck-steer' }, ...m.steering.map((x) => h(doc, 'li', null, h(doc, 'code', null, markedEl(x.ref)), x.after ? h(doc, 'span', { class: 'q' }, ' · after outside text') : null)), m.steeringMore ? h(doc, 'li', { class: 'meta' }, `and ${m.steeringMore} more`) : null)])
        : null,
      section('tasks', [
        h(doc, 'ul', { class: 'ck-todos' }, ...m.todos.map((t) => h(doc, 'li', null, `[${t.status}] `, markedEl(t.content), t.after ? h(doc, 'span', { class: 'q' }, ' · changed after outside text') : null)), m.todosMore ? h(doc, 'li', { class: 'meta' }, `and ${m.todosMore} more`) : null),
        m.taskIds.length ? h(doc, 'p', { class: 'meta' }, `Paradigm tasks: ${m.taskIds.join(', ')}`) : null,
      ]),
      h(doc, 'div', { class: 'lt-sec ck-sec' }, h(doc, 'h3', null, REVIEW.notesHead),
        writing
          ? h(doc, 'div', { class: 'ck-writing' }, h(doc, 'p', null, REVIEW.writing, ' · ', h(doc, 'span', { class: 'live-clock', 'data-ck-clock': '' }, writingClock(m.startedAt, d.now()))), h(doc, 'p', { class: 'meta' }, REVIEW.writingWhy))
          : h(doc, 'div', null, m.phase === 'timeout' ? h(doc, 'p', { class: 'ck-lead' }, REVIEW.timeout) : m.phase === 'bad-input' ? h(doc, 'p', { class: 'ck-lead' }, REVIEW.badInput) : null, notesEl())),
      h(doc, 'div', { class: 'lt-sec ck-sec' }, h(doc, 'h3', null, cur.updating ? REVIEW.previewBusy : REVIEW.previewHead), h(doc, 'pre', { class: 'raw-line ck-preview', tabindex: '0', 'aria-label': 'the new session’s first message' }, m.seed)),
      h(doc, 'div', { class: 'lt-foot' },
        h(doc, 'div', { class: 'card-keys' },
          h(doc, 'button', { class: 'key pri', type: 'button', 'data-ck': 'restart', ...(f.disabled ? { 'aria-disabled': 'true' } : {}), ...(f.busy ? { 'aria-busy': 'true' } : {}) }, f.key),
          h(doc, 'button', { class: 'key', type: 'button', 'data-ck': 'back', 'aria-description': REVIEW.backDesc, title: `${REVIEW.backDesc} (Esc)` }, REVIEW.back),
          f.note ? h(doc, 'span', { class: 'ck-foot-note', role: 'status' }, f.note) : null),
        ticks().length ? h(doc, 'div', { class: 'lt-presence' }, TICK.foot(ticks().length)) : null,
        h(doc, 'div', { class: 'lt-presence' }, f.presence),
        h(doc, 'div', { class: 'lt-presence' }, REVIEW.stops)),
    );
    // the card is rebuilt on every edit: the long texts stay where the human had scrolled them
    const tops = ['.ck-msgs-box', '.ck-preview'].map((q) => [q, wrap.querySelector<HTMLElement>(q)?.scrollTop ?? 0] as const);
    wrap.replaceChildren(card as unknown as Node);
    for (const [q, top] of tops) {
      const el = top > 0 ? wrap.querySelector<HTMLElement>(q) : null;
      if (el) el.scrollTop = top;
    }
    markMsgs();
    if (refocus) (wrap.querySelector('.ck-note') as HTMLElement | null ?? wrap.querySelector<HTMLElement>('[data-ck="back"]'))?.focus({ preventScroll: true });
    else if (focusSel && 'note' in focusSel) {
      const ta = wrap.querySelector<HTMLTextAreaElement>(`[data-note="${focusSel.note}"]`);
      ta?.focus({ preventScroll: true });
      ta?.setSelectionRange(focusSel.start ?? null, focusSel.end ?? null);
    } else if (focusSel && 'ck' in focusSel && focusSel.ck) wrap.querySelector<HTMLElement>(`[data-ck="${focusSel.ck}"]${focusSel.k ? `[data-k="${CSS.escape(focusSel.k)}"]` : ''}`)?.focus({ preventScroll: true });
  }

  async function open(hsid: string, title: string, project: { name: string; hue: number } | null): Promise<void> {
    const r = resetRequest(hsid, { notes: null, include: null });
    let m: ReviewModel | null = null;
    let raw0: unknown = null;
    try {
      raw0 = await d.call(r.kind, r.payload);
      m = parseReview(raw0);
    } catch (e) {
      d.say(`The checkpoint review didn’t open: ${(e as Refusal).message ?? 'the kernel refused'}`);
      return;
    }
    if (!m) return;
    const k = kept.get(hsid);
    cur = { hsid, title, project, m, notes: k ? { ...k.notes } : { ...m.notes }, edited: !!k, left: new Set(k?.left ?? []), foot: m.phase === 'writing' ? { kind: 'writing' } : { kind: 'ready' }, updating: false, flagAt: -1, openFiles: new Set(), opener: d.doc.activeElement, marks: tickMarksOf(raw0), ticked: new Set() };
    wrap.hidden = false;
    paint(true);
    if (k) void preview();
    if (poll) clearInterval(poll);
    poll = setInterval(() => {
      if (!cur) return;
      const c = wrap.querySelector('[data-ck-clock]');
      if (c) c.textContent = writingClock(cur.m.startedAt, d.now());
      if (cur.m.phase === 'writing' && Math.floor(d.now() / 1000) % (POLL_MS / 1000) === 0) void preview();
    }, 1000);
    if (m.phase === 'writing') d.say(REVIEW.writing);
  }

  function close(refocus: boolean): void {
    if (!cur) return;
    kept.set(cur.hsid, { notes: { ...cur.notes }, left: new Set(cur.left) });
    const opener = cur.opener;
    cur = null;
    if (poll) clearInterval(poll);
    poll = null;
    wrap.hidden = true;
    wrap.replaceChildren();
    if (refocus && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }

  async function back(): Promise<void> {
    if (!cur) return;
    const hsid = cur.hsid;
    close(true);
    try {
      await d.call('request.session.back', { hsid });
    } catch (e) {
      // C7's free Back is not on this kernel: deny the session-reset card (A1: the choice returns to pending)
      if (!(await d.backByCard(hsid))) d.say(`Back didn’t go through: ${(e as Refusal).message ?? 'the kernel refused'}`);
    }
  }

  async function restart(): Promise<void> {
    if (!cur) return;
    const btn = wrap.querySelector('[data-ck="restart"]');
    if (btn?.getAttribute('aria-disabled') === 'true') return;
    const at = cur;
    at.foot = { kind: 'presence' };
    paint(false);
    const r = req(at.m.seedHash);
    try {
      const v = (await d.call(r.kind, r.payload)) as { hsid?: unknown };
      if (cur !== at) return;
      kept.delete(at.hsid);
      close(false);
      if (typeof v?.hsid === 'string') d.started(v.hsid, at.hsid);
    } catch (e) {
      if (cur !== at) return;
      const x = e as Refusal;
      at.foot = refusalState(x.code ?? '', x.data, x.message ?? '');
      if (at.foot.kind === 'seed-changed') {
        at.updating = true;
        paint(false);
        await preview();
        at.foot = { kind: 'seed-changed' };
      }
      paint(false);
      wrap.querySelector<HTMLElement>('[data-ck="restart"]')?.focus({ preventScroll: true });
    }
  }

  function moveFlag(by: 1 | -1): void {
    if (!cur) return;
    const marks = [...wrap.querySelectorAll<HTMLElement>('.ck-mark')];
    if (!marks.length) return;
    cur.flagAt = (cur.flagAt + by + marks.length) % marks.length;
    for (const m of marks) m.classList.remove('at');
    const t = marks[cur.flagAt]!;
    t.classList.add('at');
    t.scrollIntoView({ block: 'center' });
    const btn = wrap.querySelector<HTMLElement>(`[data-ck="${by > 0 ? 'next' : 'prev'}"]`);
    btn?.setAttribute('aria-label', `${by > 0 ? 'Next' : 'Previous'} flagged passage, ${cur.flagAt + 1} of ${marks.length}`);
    d.say(`flagged passage ${cur.flagAt + 1} of ${marks.length}: ${t.title}`);
  }

  wrap.addEventListener('click', (e) => {
    if (!e.isTrusted || !cur) return; // G-GUI-04: the human's own press
    const b = (e.target as HTMLElement).closest('[data-ck]') as HTMLElement | null;
    const ck = b?.dataset.ck;
    if (!b || !ck) return;
    if (ck === 'back') return void back();
    if (ck === 'restart') return void restart();
    if (ck === 'next') return moveFlag(1);
    if (ck === 'prev') return moveFlag(-1);
    if (ck === 'tick' || ck === 'tick-all') {
      // Luna D9 §6b: a tick (or Review all / Untick all) re-previews: the ticked files fold into what Restart sends
      const tickable = cur.m.files.filter((x) => x.mark === 'after' && cur!.marks.some((t) => t.path === x.path.text)).map((x) => x.path.text);
      if (ck === 'tick-all') {
        const all = tickable.every((p) => cur!.ticked.has(p));
        cur.ticked = all ? new Set() : new Set(tickable);
      } else if (cur.ticked.has(b.dataset.k!)) cur.ticked.delete(b.dataset.k!);
      else cur.ticked.add(b.dataset.k!);
      cur.updating = true;
      paint(false);
      return void preview();
    }
    if (ck === 'leave') {
      const k = b.dataset.k as SectionKey;
      if (cur.left.has(k)) cur.left.delete(k);
      else cur.left.add(k);
      cur.updating = true;
      paint(false);
      return void preview();
    }
    if (ck === 'file' && b.getAttribute('aria-disabled') !== 'true') {
      const k = b.dataset.k!;
      if (cur.openFiles.has(k)) cur.openFiles.delete(k);
      else cur.openFiles.add(k);
      paint(false);
    }
  });
  wrap.addEventListener('input', (e) => {
    const ta = e.target as HTMLTextAreaElement;
    const k = ta.dataset?.note as NoteKey | undefined;
    if (!cur || !k) return;
    cur.notes[k] = ta.value;
    cur.edited = true;
    // the mirror redraws as the human types (the kernel's spans fall away until the next preview re-marks)
    const mirror = ta.parentElement?.querySelector('.ck-mirror');
    if (mirror) mirror.replaceChildren(...(mirrorKids(k, ta.value) as unknown as Node[]));
    const cc = charCount(ta.value, NOTE_CAPS[k]);
    const c = wrap.querySelector<HTMLElement>(`[data-count="${k}"]`);
    if (c) {
      c.textContent = cc?.text ?? '';
      c.classList.toggle('over', !!cc?.over);
    }
    const head = [...wrap.querySelectorAll('.ck-sec > h3')].find((x) => x.textContent === REVIEW.previewHead);
    if (head) head.textContent = REVIEW.previewBusy;
    cur.updating = true;
    if (rest) clearTimeout(rest);
    rest = setTimeout(() => void preview(), PREVIEW_REST_MS);
  });
  wrap.addEventListener('scroll', (e) => {
    const ta = e.target as HTMLElement;
    if (ta.classList?.contains('ck-msgs-box')) markMsgs();
    if (ta.dataset?.note) {
      const mirror = ta.parentElement?.querySelector<HTMLElement>('.ck-mirror');
      if (mirror) mirror.scrollTop = ta.scrollTop;
    }
  }, true);
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cur) {
      e.preventDefault();
      e.stopPropagation();
      void back();
    }
  });

  return { open, close, isOpen: () => !!cur, hsid: () => cur?.hsid ?? null };
}
