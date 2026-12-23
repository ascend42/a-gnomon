/**
 * #gui-session-flags, Mika's 8.2.4 review M3, S2, S3, S4: the contained-check and Resume cards key their face off the
 * contentHash-verified work-check node (kernel workCheckBlock): the k-line on the face (never folded), the check's
 * why-it-asks in the raised meta, the composed title with the command in <code>, Resume · Keep paused, and a plain
 * Always key on a card taint changed names its cost. Times are LOCAL: run under UTC and America/Los_Angeles.
 */
import { describe, expect, it } from 'vitest';
import { cardContentHash, renderCard, workCheckOf, type MiniDoc, type MiniEl } from '../src/core/render.js';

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
const H = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const base = { kind: 'permission', requestedBy: 'p:x/s-1', hsid: H };

function card(lines: string[], detail: Record<string, unknown>, decisions = ['allow', 'deny']) {
  const block = { schemaVersion: 'display-block:v1', type: 'Box', children: [...lines.map((text) => ({ type: 'Text', text, ...(text.startsWith('This session read ') ? { taint: 'line' } : {}) })), { type: 'work-check', detail }] };
  const c = { ...base, block, contentHash: cardContentHash(base, detail) };
  const v = { cardId: 'card:01J', kind: 'permission', requestedBy: base.requestedBy, hsid: null, repo: null, state: 'pending', contentHash: c.contentHash, flags: [], decisions, decidable: true, workCheck: workCheckOf(c), raisedAt: new Date(2026, 10, 30, 10, 7).toISOString(), now: new Date(2026, 10, 30, 10, 7, 20).getTime() };
  return { c, el: renderCard({ doc: fdoc }, v, block) as unknown as FEl };
}
const CHECK = { op: 'work.check', family: 'js', argv: ['/usr/local/bin/npm', 'run', 'lint'], cwd: '/r/packages/a', inputHash: 'sha256:' + 'c'.repeat(64) };
const K = "contained: no network, can't change protected files · in packages/a";

describe('Mika M3/S4: the contained-check card', () => {
  it('reads op and the shown command only from a verified node', () => {
    const { c } = card(['Allow contained check npm run lint', K], CHECK);
    expect(workCheckOf(c)).toEqual({ op: 'work.check', shown: 'npm run lint' });
    expect(workCheckOf({ ...c, contentHash: 'sha256:' + '0'.repeat(64) })).toBeNull();
  });
  it('face: composed title with <code>, the contained k-line, the why in the raised meta; none of it under details', () => {
    const { el } = card(['Allow contained check npm run lint', K, 'asks because run mode is ask'], CHECK);
    const title = el.all().find((e) => e.className.startsWith('card-title'))!;
    expect(title.className).toContain('composed');
    expect(title.text).toBe('Allow contained check npm run lint');
    expect(title.all().find((e) => e.tag === 'code')!.text).toBe('npm run lint');
    expect(el.all().find((e) => e.className === 'k-line kernel-owned')!.text).toBe(K);
    expect(el.all().find((e) => e.className.includes('card-raised'))!.text).toBe('raised 10:07 · waiting just now · asks because run mode is ask');
    const details = el.all().find((e) => e.className === 'card-details')!;
    expect(details.text).not.toContain('contained:');
    expect(details.text).not.toContain('asks because');
  });
  it('tainted: title, contained k-line, then the taint line (the renderer orders them)', () => {
    const taint = 'This session read a web page at 10:06, so this check asks first.';
    const { el } = card(['Allow contained check npm run lint', taint, K], CHECK);
    const ks = el.all().filter((e) => e.className.startsWith('k-line'));
    expect(ks.map((e) => e.text)).toEqual([K, taint]);
  });
});

describe('Mika M3/S2: the Resume card', () => {
  const R = { op: 'auto-work.resume', hsid: H, paths: ['package.json'] };
  it('the paused line is on the face; the keys say Resume · Keep paused (wire stays allow / deny)', () => {
    const { el } = card(['Resume auto-work in Fix the totals', 'paused 10:06 · package.json changed', 'Checks pass with no card again, against these files as they are now:', '  file: package.json'], R);
    expect(el.all().find((e) => e.className === 'card-details')!.text).toContain('  file: package.json');
    expect(el.all().find((e) => e.className === 'k-line kernel-owned')!.text).toBe('paused 10:06 · package.json changed');
    const keys = el.all().filter((e) => e.attrs.has('data-decision'));
    expect(keys.map((e) => [e.attrs.get('data-decision'), e.text])).toEqual([['allow', 'Resume'], ['deny', 'Keep paused']]);
    expect(keys[1]!.className).toContain('key-words');
  });
});

describe('Mika S3: a plain Always key on a card taint changed', () => {
  it('reads Always · Touch ID, with the same accessible name', () => {
    const taint = 'This session read a web page at 10:06, so Always takes Touch ID or your password.';
    const block = { schemaVersion: 'display-block:v1', type: 'Box', children: [{ type: 'Text', text: 'Some title' }, { type: 'Text', text: taint, taint: 'always' }] };
    const v = { cardId: 'card:01J', kind: 'permission', requestedBy: 'p:x/s-1', hsid: null, repo: null, state: 'pending', contentHash: 'sha256:' + 'a'.repeat(64), flags: [], decisions: ['allow', 'deny', 'always'], decidable: true };
    const el = renderCard({ doc: fdoc }, v, block) as unknown as FEl;
    const k = el.all().find((e) => e.attrs.get('data-decision') === 'always')!;
    expect(k.text).toBe('Always · Touch ID');
    expect(k.attrs.get('aria-label')).toBe('Always · Touch ID');
  });
});
