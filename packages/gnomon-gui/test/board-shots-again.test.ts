/**
 * scripts/board-leaf-shots.mjs `{again: true}` (T-2026-11-28-009): the second press of a double press lands exactly
 * where the first did, with nothing read in between, even when the first press hid the element it was aimed at.
 * (The #gui-board-turn double-press tests re-resolved the key for the second press: once the fold had hidden the
 * strip the key's rect was 0×0, so the press went to the page's top-left corner and the chat lost focus to BODY.)
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
// a key that hides itself on its first press; every mousedown on the page is logged with where it landed
const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><body style="margin:0"><div style="height:300px"></div><button id="k" style="position:absolute;left:200px;top:150px;width:80px;height:40px">key</button><script>
globalThis.__md = []; document.addEventListener('mousedown', (e) => __md.push([e.clientX, e.clientY, e.target.id || e.target.tagName]), true);
document.getElementById('k').addEventListener('mousedown', (e) => (e.currentTarget.hidden = true));
</script></body>`)}`;

describe.skipIf(ASKED ? false : !!process.env.CI || !chrome)('the harness double press', () => {
  it('{again} presses the first press\'s point once more, after the element it was aimed at has gone', async () => {
    const r = (await shootLeaf({ chrome, url: PAGE, width: 640, height: 400, ready: 'Array.isArray(globalThis.__md)', actions: [{ press: '#k', settle: 0 }, { again: true }, { read: 'globalThis.__md', as: 'md' }] })) as { acted: { md: Array<[number, number, string]> } };
    const md = r.acted.md;
    expect(md).toHaveLength(2);
    expect(md[0]).toEqual([240, 170, 'k']);
    // the same point, now on the page behind the hidden key (never 0,0)
    expect(md[1]).toEqual([240, 170, 'DIV']);
  }, 120_000);

  it('{again} with no press before it fails by name', async () => {
    await expect(shootLeaf({ chrome, url: PAGE, width: 640, height: 400, ready: 'true', actions: [{ again: true }] })).rejects.toThrow('{again} with no press before it');
  }, 120_000);
});
