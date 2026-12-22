// @gnomon-platform: darwin
/**
 * #net-run-verb, #gui-net-guard (Aegis S1, T-2026-12-22-010; spec G-TNT-71, G-GNG-02) in a REAL Chrome, only when asked
 * (GNOMON_BROWSER_TESTS=1, `npm run test:browser`): the approval.request row the real supervisor and broker wrote for a
 * Run with network card, drawn by the page with its details closed. The page draws its own face of that card (never the
 * fallback), with every line about files not yet reviewed in view above the keys. The page checks the card against its
 * contentHash, which covers the session's id: so the fixture's session is given the card's id, never the other way.
 *   Falsifier: a mark taken off the row's nodes gives the lost card, not the face.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PKG_ROOT } from './helpers.js';
import { ruleRepoKeyOf } from '../src/kernel/supervisor/repo-identity.js';
import { chainWorld } from './link-chain.js';
import { call, endRig, rig, SANDBOX_OK, w } from './net-run-rig.js';
import { waitFor } from './session-helpers.js';

const GUI = path.join(PKG_ROOT, '..', 'gnomon-gui');
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const j = (v: unknown): string => JSON.stringify(v);
type Kid = Record<string, unknown>;
type Payload = { card: { cardId: string; hsid: string; block: { children: Kid[] } } } & Record<string, unknown>;

afterEach(endRig);

/** What the pinned card shows as it arrives, nothing scrolled. */
interface Drawn {
  face: boolean;
  marks: Array<{ text: string; inView: boolean; aboveKeys: boolean }>;
  keysInView: boolean;
  /** the first character of the command is in view, inside its body */
  starts: boolean;
  body: string;
  allowSays: string | null;
  /** the names fence ends under what the body shows, and the cue's words ('' when it is not drawn) */
  namesBelow: boolean;
  cue: string;
}
const READ = `(() => {
  const z = document.getElementById('pinned'); const c = z.querySelector('section.card'); c.style.transition = 'none'; c.style.transform = 'none';
  const box = (e) => e.getBoundingClientRect(); const zone = box(z); const keys = box(c.querySelector('.card-keys'));
  const body = [...c.querySelectorAll('.card-body')].find((e) => e.getClientRects().length > 0 && !e.closest('details:not([open])')); const b = box(body);
  const t = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode(); const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 1); const f = r.getBoundingClientRect();
  const inside = (x, y) => x.height > 0 && x.top >= y.top - 0.5 && x.bottom <= y.bottom + 0.5;
  const names = body.querySelector('.nr-names'); const cue = body.nextElementSibling;
  return {
    namesBelow: !!names && box(names).bottom > b.bottom + 2, cue: cue.classList.contains('card-more') && cue.getClientRects().length > 0 ? cue.textContent : '',
    face: !!c.querySelector('.nr-body') && !c.querySelector('details[open]') && z.scrollTop === 0,
    marks: [...c.querySelectorAll('.nr-mark')].map((e) => ({ text: e.textContent, inView: inside(box(e), zone) && !e.closest('.card-body'), aboveKeys: box(e).bottom <= keys.top })),
    keysInView: inside(keys, zone), starts: inside(f, b) && inside(f, zone), body: body.textContent, allowSays: c.querySelector('[data-decision="allow"]').getAttribute('aria-description'),
  };
})()`;

/** The row drawn by the page's own code: the preview's `card-marks` fixture holding this card alone, its session renamed to the card's. */
async function draw(payload: Payload): Promise<Drawn> {
  const shots = (await import(new URL('../../gnomon-gui/scripts/board-leaf-shots.mjs', import.meta.url).href)) as { findChrome: () => string | null; shootLeaf: (o: Record<string, unknown>) => Promise<{ acted: Record<string, unknown> }> };
  const chrome = shots.findChrome();
  expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
  const { build } = await import('esbuild');
  const src = path.join(GUI, 'src', 'preview');
  const contents = `import { BILLING, FIXTURES } from ${j(path.join(src, 'fixtures.ts'))};
const given = ${j(payload)};
const was = FIXTURES['card-marks'];
let put = false;
for (const r of was.rows) { const e = r.event; if (e?.kind !== 'approval.request') continue; if (put || e.payload.card.hsid !== BILLING) { e.kind = 'preview.none'; e.payload = {}; continue; } put = true; e.payload = { ...given, card: { ...given.card, expiresAt: e.payload.card.expiresAt } }; }
Object.assign(was, JSON.parse(JSON.stringify(was).replaceAll(BILLING, given.card.hsid)));
void import(${j(path.join(src, 'main.ts'))});`;
  const out = await build({ stdin: { contents, resolveDir: src, loader: 'ts' }, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', charset: 'utf8', write: false, logLevel: 'silent', define: { __GNOMON_PREVIEW__: 'true' } });
  const files: Record<string, [type: string, body: Buffer | string]> = {
    '/': ['text/html; charset=utf-8', fs.readFileSync(path.join(GUI, 'static', 'index.html'))],
    '/boot.js': ['text/javascript; charset=utf-8', fs.readFileSync(path.join(GUI, 'static', 'boot.js'))],
    '/styles.css': ['text/css; charset=utf-8', fs.readFileSync(path.join(GUI, 'static', 'styles.css'))],
    '/app.js': ['text/javascript; charset=utf-8', out.outputFiles[0]!.text],
  };
  const server = http.createServer((q, r) => {
    const f = files[new URL(q.url ?? '/', 'http://127.0.0.1').pathname];
    r.writeHead(f ? 200 : 404, { 'content-type': f?.[0] ?? 'text/plain' });
    r.end(f?.[1] ?? '');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const r = await shots.shootLeaf({ chrome, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?fixture=card-marks&theme=day&motion=off`, width: 1024, height: 768, timeoutMs: 60_000, actions: [
      { until: `!!document.querySelector('#pinned section.card[data-card-id=${j(payload.card.cardId)}]')`, as: 'the card in the pinned zone' },
      { wait: 200 },
      { read: READ, as: 'card' },
    ] });
    return r.acted.card as Drawn;
  } finally {
    await new Promise((ok) => server.close(ok));
  }
}

describe.skipIf(!SANDBOX_OK || !ASKED)('#net-run-verb: the card the kernel made, as the page draws it', () => {
  it('G-TNT-71, G-GNG-02: the lines about files not yet reviewed are on the face and in view, over the keys, with nothing opened or scrolled', async () => {
    const odd = 'ev\u0001il.sh';
    const names = ['evil.sh', odd];
    const r = await rig({
      markRows: () => names.map((file) => ({ kind: 'file.written', at: '2026-12-01T00:00:00.000Z', payload: { hsid: 'hsid:v1:01J0000000000000000000000A', path: file, tool: 'Write', postHash: `sha256:${createHash('sha256').update(file).digest('hex')}`, tainted: true, root: fs.realpathSync(w.cwd), repo: ruleRepoKeyOf([w.cwd]) } })) as never,
      markAnchorBlob: () => null,
    });
    for (const n of names) fs.writeFileSync(path.join(w.cwd, n), n);
    const { deep } = chainWorld(fs.realpathSync(w.cwd));
    for (let i = 0; i < 4; i++) fs.symlinkSync(`${deep}/k1`, path.join(w.cwd, `way${i}`));
    const SAYS = 'this command may run code written after outside text came in, not yet reviewed: ';
    const OTHERS = 'Gnomon could not check the other files this command names';
    const long = `sh evil.sh *; npm install ${Array.from({ length: 60 }, (_, i) => `@scope/a-package-with-a-name-${i}@1.0.${i}`).join(' ')}`;
    const cases: Array<[command: string, lines: string[], fence: string | null]> = [
      ['sh evil.sh way0/f way1/f way2/f way3/f', [`${SAYS}evil.sh`, OTHERS], null], // a word spends the budget
      [`sh '${odd}' *`, [`${SAYS}(file name, shown below)`, OTHERS], '  │ "ev\\u0001il.sh"'],
      [`sh '${odd}' *; ${long.slice(long.indexOf('npm'))}`, [`${SAYS}(file name, shown below)`, OTHERS], '  │ "ev\\u0001il.sh"'], // its fence is below the fold
      [long, [`${SAYS}evil.sh`, OTHERS], null],
      ['sh "evil.sh"', [`${SAYS}evil.sh`], null],
    ];
    let last: Payload | null = null;
    for (const [i, [command, lines, fence]] of cases.entries()) {
      await r.guarded([call(`mcp-drawn${i}`, { command })]);
      const row = () => r.rows.filter((x) => x.kind === 'approval.request').map((x) => x.payload as Payload).find((p) => p.card.block.children.some((k) => (k.detail as { command?: string } | undefined)?.command === command));
      expect(await waitFor(() => row() !== undefined, 20_000), command).toBe(true);
      last = row()!;
      const seen = await draw(last);
      expect(seen, command).toMatchObject({ face: true, keysInView: true, starts: true, marks: lines.map((text) => ({ text, inView: true, aboveKeys: true })) });
      expect(seen.body.startsWith(command.split('\u0001')[0]!), command).toBe(true); // the page never draws a control character raw
      if (fence) expect(seen.body, command).toContain(fence);
      if (seen.namesBelow) expect(seen.cue, command).toBe('↓ more below, with the file names');
      if (command.includes(odd) && command.length > 500) expect(seen.namesBelow, command).toBe(true);
      expect(seen.allowSays, command).toContain(lines.join('. '));
      await r.approve(last.card.cardId, 'deny');
    }
    // the rig proves something: the same row with its mark gone is the lost card
    const lost = await draw({ ...last!, card: { ...last!.card, block: { ...last!.card.block, children: last!.card.block.children.filter((k) => !('fileMarks' in k)) } } });
    expect(lost).toMatchObject({ face: false, keysInView: true, marks: [{ text: expect.stringMatching(/^This card did not pass Gnomon’s check/), inView: true, aboveKeys: true }] });
  }, 300_000);
});
