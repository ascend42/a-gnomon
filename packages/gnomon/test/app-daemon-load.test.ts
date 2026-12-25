// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 7: eight connected apps while sessions change. The first test always runs and
 * checks behaviour. The second only measures: set GNOMON_APP_MEASURE to a file path and it writes the times there
 * (approve and session.send as a page sees them, with no app and with eight, under the same changes).
 */
import * as fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DaemonRig, eventually, type Page } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
const MEASURE = process.env.GNOMON_APP_MEASURE;
let r: DaemonRig;
afterEach(async () => {
  await r?.cleanup();
});

/** Renames a session over and over (its title is in every app's view) until stopped. */
function changing(page: Page, hsid: string): { stop(): Promise<number> } {
  let on = true;
  const run = (async () => {
    let n = 0;
    while (on) {
      const a = await page.request('request.session.rename', { hsid, name: `Title ${n++}` });
      if (!a.ok) throw new Error(`rename refused: ${JSON.stringify(a.error)}`);
      await new Promise((x) => setTimeout(x, 25));
    }
    return n;
  })();
  run.catch(() => undefined);
  return { stop: () => ((on = false), run) };
}

/** How many turns of a session have ended. */
const ended = (hsid: string): number => r.rows('turn.result').filter((x) => x.payload.hsid === hsid).length;

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: eight apps', () => {
  it('all eight follow the changes and end on the same view; a send and an approval go on as usual', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    const apps = await r.pairedApps(main, 8);
    const hsid = await r.openSession(main, r.repo('alpha'));
    const work = changing(browser, hsid);
    await eventually('several changes at every app', () => apps.every((a) => a.conn.changes >= 3));
    const card = await r.raiseCard(main, hsid, 'plan-1');
    expect((await main.call('approve', { cardId: card.cardId, decision: 'approve-plan' })).error).toBeNull();
    r.claude({}); // the next turn just answers
    await eventually('the end of the turn', () => ended(hsid) === 1);
    expect((await r.send(main, hsid, 'go on')).error).toBeNull();
    const last = `Title ${(await work.stop()) - 1}`;
    await eventually('the last title at every app', () => apps.every((a) => a.conn.list().length === 1 && a.conn.list()[0]!.title === last && a.conn.list()[0]!.state === 'idle'));
    expect(apps.map((a) => a.conn.gaps)).toEqual(Array(8).fill(0));
    expect(apps.some((a) => a.conn.ended)).toBe(false);
  }, 60_000);

  it.runIf(MEASURE !== undefined)('measures approve and session.send with no app and with eight', async () => {
    const out: Array<{ apps: number; approve: number[]; send: number[]; renames: number; changes: number }> = [];
    for (const n of [0, 8, 8, 0]) {
      r = await DaemonRig.create();
      const main = await r.mainWindow();
      const browser = await r.browserPage();
      const apps = await r.pairedApps(main, n);
      const [cards, sends, titles] = [await r.openSession(main, r.repo('alpha')), await r.openSession(main, r.repo('beta')), await r.openSession(main, r.repo('gamma'))];
      const work = changing(browser, titles);
      const approve: number[] = [];
      const send: number[] = [];
      // one of each first, not counted: the password and the first use
      for (let i = 0; i < 61; i++) {
        const card = await r.raiseCard(main, cards, `plan-${i}`);
        let t = performance.now();
        const a = await main.call('approve', { cardId: card.cardId, decision: 'approve-plan' });
        if (i > 0) approve.push(performance.now() - t);
        expect(a.error).toBeNull();
        await eventually('the end of the turn with the card', () => ended(cards) === i + 1);
        r.claude({});
        t = performance.now();
        const b = await r.send(main, sends, `message ${i}`);
        if (i > 0) send.push(performance.now() - t);
        expect(b.error).toBeNull();
        await eventually('the end of the plain turn', () => ended(sends) === i + 1);
      }
      out.push({ apps: n, approve, send, renames: await work.stop(), changes: apps.reduce((x, a) => x + a.conn.changes, 0) });
      expect(apps.some((a) => a.conn.ended || a.conn.gaps > 0)).toBe(false);
      await r.cleanup();
    }
    fs.writeFileSync(MEASURE!, JSON.stringify(out));
  }, 600_000);
});
