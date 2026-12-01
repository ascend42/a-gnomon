/**
 * #gui-session-flags, Mika's 8.2.4 re-check (M6): a strictness card's `scope: …` line is its k-line, on the face and not
 * under details, and the kernel's `Loosen to auto-work: <folder>` title shows the verb, then the folder in <code>, on
 * one line, so a long folder name is what the ellipsis cuts, never "to auto-work".
 */
import { describe, expect, it } from 'vitest';
import { renderCard, type MiniDoc, type MiniEl } from '../src/core/render.js';
import { AUTO_WORK_LOOSEN_LINE, autoWorkLoosenLines } from '../../gnomon/src/kernel/broker/run-mode.js';

class FText {
  constructor(readonly data: string) {}
}
class FEl implements MiniEl {
  className = '';
  readonly attrs = new Map<string, string>();
  readonly children: Array<FEl | FText> = [];
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl | FText);
    return c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs.set(n, v);
  }
  get text(): string {
    return this.children.map((c) => (c instanceof FText ? c.data : c.text)).join('');
  }
  all(): FEl[] {
    return [this, ...this.children.flatMap((c) => (c instanceof FEl ? c.all() : []))];
  }
}
const fdoc: MiniDoc = { createElement: (t) => new FEl(t), createTextNode: (s) => new FText(s) };
function card(lines: string[]) {
  const block = { schemaVersion: 'display-block:v1', type: 'Box', children: lines.map((text) => ({ type: 'Text', text })) };
  const v = { cardId: 'card:01J', kind: 'strictness', requestedBy: 'p:x/s-1', hsid: null, repo: null, state: 'pending', contentHash: 'sha256:' + 'a'.repeat(64), flags: [], decisions: ['allow', 'deny'], decidable: true };
  return renderCard({ doc: fdoc }, v, block) as unknown as FEl;
}
const find = (el: FEl, cls: string) => el.all().find((e) => e.className.split(' ').includes(cls));

describe('Mika M6 re-check: the loosen-to-auto-work card', () => {
  it('the title is the verb, then the folder in <code>; one line (not composed), so a cut lands on the folder', () => {
    const lines = autoWorkLoosenLines('/Users/me/code/billing-reconciliation', true, 'auto-edits');
    expect(lines[0]).toBe('Loosen to auto-work: billing-reconciliation');
    const el = card(lines);
    const title = find(el, 'card-title')!;
    expect(title.className).not.toContain('composed');
    expect(title.text).toBe('Loosen to auto-work billing-reconciliation');
    expect(title.attrs.get('title')).toBe('Loosen to auto-work billing-reconciliation');
    expect(title.all().find((e) => e.tag === 'code')!.text).toBe('billing-reconciliation');
  });
  it('the scope line is the k-line, on the face, and not repeated under details; the two scopes differ on the face', () => {
    for (const session of [true, false]) {
      const lines = autoWorkLoosenLines('/Users/me/code/billing', session, 'auto-edits');
      const el = card(lines);
      expect(find(el, 'k-line')!.text).toBe(lines[2]);
      expect(lines[2]).toContain(session ? 'this session only' : 'every new session in this folder');
      const details = find(el, 'card-details')!;
      expect(details.text).not.toContain('scope: ');
      expect(details.text).toContain(AUTO_WORK_LOOSEN_LINE);
    }
  });
  it('a folderless loosen and any other strictness card keep the kernel title as is; their scope line is still the k-line', () => {
    expect(find(card(autoWorkLoosenLines(null, false, 'auto-edits')), 'card-title')!.text).toBe('Loosen this folder to auto-work');
    const el = card(['Loosen run mode: repo r ask → auto-edits', 'edits pass', 'scope: this session only (repo r)', 'Allow needs Touch ID; deny or no answer keeps ask']);
    expect(find(el, 'card-title')!.text).toBe('Loosen run mode: repo r ask → auto-edits');
    expect(find(el, 'k-line')!.text).toBe('scope: this session only (repo r)');
  });
});
