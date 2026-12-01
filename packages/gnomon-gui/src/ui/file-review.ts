/**
 * @symbol #gui-file-review
 *
 * #gui-file-review (Gnomon 8.2.4 D9; Luna §6a; Mika N5). "Files written after outside text": a centre view over the chat
 * on the loop-trust-unfolded pattern (the same card at most 96ch wide, sections in .lt-sec, a sticky .lt-foot with the
 * keys and the presence line), as the checkpoint review. The sessions rail, the stack and the header stay in view.
 *
 *   - Files: the path in mono, its stat, `by <session name> · <time>` (the name a quiet in-text key that opens it), a
 *     quiet `Reviewed` key at the row's right, the diff unfolded in the loop-diff look (over 80 lines it folds).
 *   - Paradigm entries: each entry's text in a data box (founder ruling: shown before it can be reviewed).
 *   - Foot: `Review all · N` (one press decides the batch: the kernel's confirm card is decided by it) and Back.
 *   - Esc or Back folds it. A refusal shows the state by its `why` and the list refreshes.
 * core/file-review.ts holds the words and the model. Display only: the kernel re-hashes and refuses.
 */
import { h, type MiniDoc, type MiniEl } from '../core/render.js';
import { byWords, doneToast, EARLIER_SESSION, emptyLine, entriesHead, entryInReviewAll, entryReviewable, entryReviewedKey, entryWords, filesHead, fileReviewPayload, fileStatWords, FR, headMeta, paradigmReviewPayload, paradigmShownHashOf, parseMarks, refusalLine, reviewAllKey, shownHashOf, type MarkEntry, type MarkFile, type Marks } from '../core/file-review.js';

export interface FileReviewDeps {
  doc: Document;
  host: HTMLElement;
  call: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  armed: () => boolean;
  nameOf: (hsid: string) => string;
  /** whether the page has this session loaded (its name can show and open it) */
  known?: (hsid: string) => boolean;
  openSession: (hsid: string) => void;
  say: (text: string) => void;
  toast: (text: string) => void;
  now: () => number;
}
export interface FileReview {
  open(o: { repo: string | null; project: { name: string; hue: number } | null }): Promise<void>;
  close(refocus: boolean): void;
  isOpen(): boolean;
}
type Refusal = { code?: string; message?: string; data?: Record<string, unknown> | null };

export function mountFileReview(d: FileReviewDeps): FileReview {
  const doc = d.doc as unknown as MiniDoc;
  const wrap = d.doc.createElement('div');
  wrap.className = 'lt-wrap ck-wrap fr-wrap';
  wrap.hidden = true;
  d.host.appendChild(wrap);

  let cur: { repo: string | null; project: { name: string; hue: number } | null; m: Marks | null; busy: string | null; note: string | null; unfolded: Set<string>; opener: Element | null } | null = null;
  const projectName = (): string => cur?.project?.name ?? 'this repo';

  function diffEl(f: MarkFile): MiniEl | null {
    if (!f.diff) return null;
    const lines = f.diff.split('\n');
    const long = lines.length > FR.foldAt && !cur!.unfolded.has(f.path);
    return h(doc, 'div', { class: 'fr-diff' },
      long
        ? h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-fr': 'unfold', 'data-k': f.path, 'aria-expanded': 'false' }, `▸ show ${lines.length} lines`)
        : h(doc, 'pre', { class: 'raw-line loop-diff', tabindex: '0', 'aria-label': `the change to ${f.path}` }, f.diff));
  }
  const keyAttrs = (id: string): Record<string, string> => (cur?.busy ? (cur.busy === id ? { 'aria-busy': 'true' } : { 'aria-disabled': 'true' }) : {});

  function fileRow(f: MarkFile): MiniEl {
    return h(doc, 'li', { class: 'fr-row' },
      h(doc, 'div', { class: 'fr-line' },
        h(doc, 'code', { class: 'fr-path' }, f.path), ' ', h(doc, 'span', { class: 'ck-stat' }, fileStatWords(f)),
        h(doc, 'button', { class: 'key quiet fr-one', type: 'button', 'data-fr': 'one', 'data-k': `f:${f.path}`, 'aria-label': `Reviewed: ${f.path}`, ...keyAttrs(`f:${f.path}`) }, cur?.busy === `f:${f.path}` ? FR.reviewing : FR.reviewed)),
      h(doc, 'p', { class: 'meta' }, ...bySpans(f.hsid, f.at), f.memory ? ` · in Claude’s memory · ${f.memory}` : null, f.cut ? ` · ${FR.cutNote}` : null),
      diffEl(f));
  }
  function bySpans(hsid: string, at: string | null): Array<MiniEl | string> {
    const name = d.nameOf(hsid);
    const w = byWords(name, at, d.now());
    // Mika 824 S14: a session this page hasn't loaded has no name to show and nothing to open
    if (d.known && !d.known(hsid)) return [byWords(EARLIER_SESSION, at, d.now())];
    return ['by ', h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-fr': 'session', 'data-k': hsid }, name), w.slice(3 + name.length)];
  }
  function entryRow(e: MarkEntry): MiniEl {
    const ok = entryReviewable(e);
    const id = `p:${e.op}:${e.id}`;
    return h(doc, 'li', { class: 'fr-row' },
      h(doc, 'div', { class: 'fr-line' },
        h(doc, 'code', { class: 'fr-path' }, entryWords(e)),
        ok ? h(doc, 'button', { class: 'key quiet fr-one', type: 'button', 'data-fr': 'one', 'data-k': id, 'aria-label': `${entryReviewedKey(e)}: ${entryWords(e)}`, ...keyAttrs(id) }, cur?.busy === id ? FR.reviewing : entryReviewedKey(e)) : null),
      h(doc, 'p', { class: 'meta' }, ...bySpans(e.hsid, e.at)),
      e.text
        ? h(doc, 'div', { class: 'ck-data', role: 'group', 'aria-label': FR.textHead }, h(doc, 'span', { class: 'ck-data-l', 'aria-hidden': 'true' }, FR.textHead), h(doc, 'pre', { class: 'raw-line fr-text', tabindex: '0' }, e.text.body, e.text.truncated ? `\n${FR.textCut}` : ''))
        : h(doc, 'p', { class: 'meta' }, FR.textWhy[e.textWhy ?? ''] ?? FR.textWhy.unreadable!));
  }

  function paint(refocus: boolean): void {
    if (!cur) return;
    const m = cur.m;
    const proj = cur.project;
    const head = h(doc, 'header', { class: 'card-head k' }, h(doc, 'span', { class: 'fam' }, '◇ session'), ' · ', proj ? h(doc, 'span', { class: `card-project pink h${proj.hue}` }, `■ ${proj.name}`) : null, proj ? ' · ' : null, h(doc, 'span', { class: 'card-kind' }, 'review'), ' · ', h(doc, 'span', { class: 'card-requester' }, 'by you'));
    const empty = !!m && m.files.length === 0 && m.paradigm.length === 0;
    const card = h(doc, 'section', { class: `card kind-file-review long${proj ? ` pe-h${proj.hue}` : ''}`, role: 'group', 'aria-label': FR.title, ...(m ? {} : { 'aria-busy': 'true' }) },
      head,
      h(doc, 'h2', { class: 'card-title' }, FR.title),
      m && !empty ? h(doc, 'span', { class: 'k-line kernel-owned' }, headMeta(m)) : null,
      !m ? h(doc, 'p', { class: 'meta' }, FR.loading) : empty ? h(doc, 'p', null, emptyLine(projectName())) : h(doc, 'p', { class: 'ck-lead' }, FR.lead),
      m && m.files.length ? h(doc, 'div', { class: 'lt-sec ck-sec' }, h(doc, 'h3', null, filesHead(m.files.length)), h(doc, 'ul', { class: 'fr-list' }, ...m.files.map(fileRow))) : null,
      m && m.paradigm.length ? h(doc, 'div', { class: 'lt-sec ck-sec' }, h(doc, 'h3', null, entriesHead(m.paradigm.length)), h(doc, 'ul', { class: 'fr-list' }, ...m.paradigm.map(entryRow))) : null,
      h(doc, 'div', { class: 'lt-foot' },
        h(doc, 'div', { class: 'card-keys' },
          m && !empty ? h(doc, 'button', { class: 'key pri', type: 'button', 'data-fr': 'all', ...keyAttrs('all') }, cur.busy === 'all' ? FR.reviewing : reviewAllKey(m, d.armed())) : null,
          h(doc, 'button', { class: 'key', type: 'button', 'data-fr': 'back', title: `${empty ? FR.close : FR.back} (Esc)` }, empty ? FR.close : FR.back),
          cur.note ? h(doc, 'span', { class: 'ck-foot-note fr-note', role: 'status' }, cur.note) : null),
        m && !empty ? h(doc, 'div', { class: 'lt-presence' }, d.armed() ? FR.presence : FR.presenceTouch) : null,
        m && !empty ? h(doc, 'div', { class: 'lt-presence' }, FR.confirm) : null),
    );
    wrap.replaceChildren(card as unknown as Node);
    if (refocus) wrap.querySelector<HTMLElement>('[data-fr="all"], [data-fr="back"]')?.focus({ preventScroll: true });
  }

  async function load(): Promise<void> {
    if (!cur) return;
    const at = cur;
    try {
      const m = parseMarks(await d.call('request.file.marks', at.repo ? { repo: at.repo } : {}));
      if (cur !== at) return;
      at.m = m ?? { files: [], paradigm: [], shownHash: null };
    } catch (e) {
      if (cur !== at) return;
      d.say(`The review didn’t open: ${(e as Refusal).message ?? 'the kernel refused'}`);
      return close(true);
    }
    paint(false);
  }

  async function open(o: { repo: string | null; project: { name: string; hue: number } | null }): Promise<void> {
    cur = { repo: o.repo, project: o.project, m: null, busy: null, note: null, unfolded: new Set(), opener: d.doc.activeElement };
    wrap.hidden = false;
    paint(false);
    await load();
    paint(true);
  }

  function close(refocus: boolean): void {
    if (!cur) return;
    const opener = cur.opener;
    cur = null;
    wrap.hidden = true;
    wrap.replaceChildren();
    if (refocus && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }

  /** one press: the files bound to the list's shownHash, then the entries (each its own confirm, the same press) */
  async function review(files: readonly MarkFile[], entries: readonly MarkEntry[], key: string): Promise<void> {
    if (!cur?.m || cur.busy) return;
    const at = cur;
    const m = at.m!;
    at.busy = key;
    at.note = null;
    paint(false);
    let n = 0;
    try {
      if (files.length) {
        const hash = files.length === m.files.length ? m.shownHash : await shownHashOf(files);
        const p = hash ? fileReviewPayload(files, hash) : null;
        if (!p) throw { data: { why: 'not-live', path: files.find((f) => f.root === null || f.postHash === null)?.path ?? null } } as Refusal;
        await d.call('request.file.review', p);
        n += files.length;
      }
      if (entries.length) {
        await d.call('request.paradigm.review', paradigmReviewPayload(entries, await paradigmShownHashOf(entries)));
        n += entries.length;
      }
      if (cur !== at) return;
      d.toast(doneToast(n, projectName()));
    } catch (e) {
      if (cur !== at) return;
      const data = (e as Refusal).data ?? null;
      const why = typeof data?.why === 'string' ? data.why : null;
      const path = typeof data?.path === 'string' ? data.path : typeof data?.id === 'string' ? data.id : null;
      at.note = refusalLine(why, path);
      if (n) d.toast(doneToast(n, projectName()));
    }
    at.busy = null;
    at.m = null;
    paint(false);
    await load();
    wrap.querySelector<HTMLElement>('[data-fr="all"], [data-fr="back"]')?.focus({ preventScroll: true });
  }

  wrap.addEventListener('click', (e) => {
    if (!e.isTrusted || !cur) return; // G-GUI-04: the human's own press
    const b = (e.target as HTMLElement).closest('[data-fr]') as HTMLElement | null;
    const k = b?.dataset.fr;
    if (!b || !k || b.getAttribute('aria-disabled') === 'true') return;
    if (k === 'back') return close(true);
    if (k === 'session') {
      const hsid = b.dataset.k!;
      close(false);
      return d.openSession(hsid);
    }
    if (k === 'unfold') {
      cur.unfolded.add(b.dataset.k!);
      return paint(false);
    }
    const m = cur.m;
    if (!m) return;
    if (k === 'all') return void review(m.files, m.paradigm.filter(entryInReviewAll), 'all');
    if (k === 'one') {
      const id = b.dataset.k!;
      if (id.startsWith('f:')) return void review(m.files.filter((f) => `f:${f.path}` === id), [], id);
      return void review([], m.paradigm.filter((x) => `p:${x.op}:${x.id}` === id), id);
    }
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cur) {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  });

  return { open, close, isOpen: () => !!cur };
}
