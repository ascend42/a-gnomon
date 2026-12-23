/**
 * #gui-checkpoint-review in a REAL Chrome (opt-in: GNOMON_BROWSER_TESTS=1) over the fixture preview's app: the two keys
 * of the sticky foot take their own presses on arrival, the messages scroll and say so, and a field reached with Tab is
 * not hidden behind the foot. CK_SHOTS=<folder> also writes a PNG of each view.
 */
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';

const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const chrome = findChrome() as string | null;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.CK_SHOTS;

/** the share of a 9 x 5 grid of points over each key where a press lands on that key */
const KEYS = `(() => Object.fromEntries(['restart', 'back'].map((k) => {
  const e = document.querySelector('.ck-wrap:not([hidden]) .lt-foot [data-ck="' + k + '"]'), b = e.getBoundingClientRect();
  let hit = 0;
  for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) if (document.elementFromPoint(b.x + b.width * (i + 0.5) / 9, b.y + b.height * (j + 0.5) / 5)?.closest('[data-ck]') === e) hit++;
  return [k, Math.round(100 * hit / 45)];
})))()`;
const CUE = `(() => { const b = document.querySelector('.ck-wrap:not([hidden]) .ck-msgs-box'), c = b.nextElementSibling; return { text: c.textContent, shown: c.getClientRects().length > 0, over: b.scrollHeight > b.clientHeight }; })()`;
/** each stop of a Tab walk through the page: is any of it under the foot? and: does anything of the card show below the foot? */
const COVERED = `(() => { const a = document.activeElement, w = document.querySelector('.ck-wrap:not([hidden])'), f = w.querySelector('.lt-foot').getBoundingClientRect(), b = a.getBoundingClientRect(); return { what: a.dataset.note ?? a.dataset.ck ?? a.className, inside: w.contains(a), foot: !!a.closest('.lt-foot'), under: Math.max(0, Math.round(b.bottom - f.top)), tall: Math.round(b.height) }; })()`;
const BELOW = `(() => { const w = document.querySelector('.ck-wrap:not([hidden])'), f = w.querySelector('.lt-foot').getBoundingClientRect(), v = w.getBoundingClientRect(), out = []; for (let y = Math.ceil(f.bottom); y < v.bottom; y++) for (let x = v.x + 8; x < v.right - 8; x += 12) { const e = document.elementFromPoint(x, y); if (e && e !== w && w.contains(e) && !e.matches('.card')) out.push(e.className || e.tagName); } return { gap: Math.round(v.bottom - f.bottom), text: [...new Set(out)] }; })()`;

describe.skipIf(!ASKED)('#gui-checkpoint-review in a real Chrome', () => {
  let preview: { url: string; close: () => Promise<void> };
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
    const js = await build({ entryPoints: [path.join(HERE, 'checkpoint-review-page.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', charset: 'utf8', write: false, logLevel: 'silent', legalComments: 'none', define: { __GNOMON_PREVIEW__: 'true' } });
    preview = await startPreview({ port: 0 });
    // the preview's own server, with this page's app.js in place of its own
    server = http.createServer((q, a) => {
      if (q.url === '/app.js') return void a.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(js.outputFiles[0]!.text);
      void fetch(preview.url + q.url).then(async (f) => a.writeHead(f.status, { 'content-type': f.headers.get('content-type') ?? 'text/plain' }).end(Buffer.from(await f.arrayBuffer())));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 90_000);
  afterAll(async () => {
    server?.closeAllConnections();
    server?.close();
    await preview?.close();
  });

  const see = async (o: { long: boolean; width: number; theme: string; name: string }, actions: unknown[]): Promise<Record<string, never>> => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(base, 'desk', o.theme, 'off'), width: o.width, height: 900, timeoutMs: 60_000, actions: [{ await: `ckOpen(${o.long})`, as: 'open' }, { until: `document.querySelector('.ck-wrap:not([hidden]) .ck-msgs-box')`, as: 'the review' }, { wait: 200 }, ...actions] })) as { png: Buffer; acted: Record<string, never> };
    if (SHOTS) writeFileSync(path.join(SHOTS, `${o.name}-${o.theme}-${o.width}.png`), r.png);
    return r.acted;
  };

  describe.each([1280, 1440])('at %i', (width) => {
    it.each(['day', 'night'])('%s: a short review: both keys take their own press on arrival; nothing says the messages scroll', async (theme) => {
      const a = await see({ long: false, width, theme, name: 'short' }, [{ read: KEYS, as: 'keys' }, { read: CUE, as: 'cue' }, { read: BELOW, as: 'below' }]);
      if (SHOTS) process.stdout.write(`short ${theme} ${width} ${JSON.stringify(a)}\n`);
      expect(a.keys).toEqual({ restart: 100, back: 100 });
      expect(a.cue).toMatchObject({ shown: false, over: false });
      expect(a.below).toMatchObject({ text: [] });
    }, 90_000);

    it.each(['day', 'night'])('%s: a long review: the messages scroll, and the line under them says so and says the end', async (theme) => {
      const a = await see({ long: true, width, theme, name: 'long' }, [{ read: KEYS, as: 'keys' }, { read: CUE, as: 'cue' }, { read: BELOW, as: 'below' }]);
      expect(a.keys).toEqual({ restart: 100, back: 100 });
      expect(a.cue).toEqual({ text: '↓ more below: scroll your messages', shown: true, over: true });
      expect(a.below).toMatchObject({ text: [] });
      const end = await see({ long: true, width, theme, name: 'long-end' }, [{ read: `(() => { document.querySelector('.ck-wrap:not([hidden]) .ck-msgs-box').scrollTop = 1e9; return true; })()`, as: 'to' }, { wait: 150 }, { read: CUE, as: 'cue' }]);
      expect(end.cue).toMatchObject({ text: 'end of your messages', shown: true });
    }, 180_000);

    it('a field reached with Tab is not hidden behind the foot', async () => {
      const walk = Array.from({ length: 8 }, (_, i) => [{ key: 'Tab' }, { wait: 60 }, { read: COVERED, as: `t${i}` }]).flat();
      const a = (await see({ long: false, width, theme: 'day', name: 'tab' }, walk)) as unknown as Record<string, { what: string; inside: boolean; foot: boolean; under: number; tall: number }>;
      const stops = Object.entries(a).filter(([k, v]) => /^t\d$/.test(k) && v.inside && !v.foot).map(([, v]) => v);
      expect(stops.map((x) => x.what)).toEqual(expect.arrayContaining(['done', 'state', 'next', 'open_questions']));
      if (SHOTS) process.stdout.write(`tab ${width} ${JSON.stringify(stops)}\n`);
      // Chrome brings a field's caret into view, not its whole box: its last lines may lie under the foot, never its text line
      expect(stops.filter((x) => x.under > x.tall / 4)).toEqual([]);
    }, 90_000);
  });
});
