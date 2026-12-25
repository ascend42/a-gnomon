import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * #gui small session window, the pure rules (design 4b; screen F; the R1 and R3 rules of the Aegis re-check) with a fake
 * clock. The DOM is in session-window-dom.test.ts. Real pointer durations and double clicks are in the manual checks.
 */
import { describe, expect, it } from 'vitest';
import { APP_OPENED_CARD_LINE, AnswersInFlight, DEFAULT_SHOW_WAIT_MS, SESSION_RECORD_KEY, SessionPressGate, askAllowed, cardActions, cardNoteShown, clickCounts, epochOfPerf, inUse, landingHolds, openMainCounts, openedByAppOf, pendingLabelOf, planShow, readSessionRecord, sessionRecordFor, sessionShortcutOf, showWaitOf, staleChannelAllowed, type UseFacts, type WindowAsk } from '../src/core/session-window.js';
import { parseLaunchFragment } from '../src/core/launch.js';
import { parseGuiShow, showAnswer } from '../src/core/session-show.js';
import { RaiseGuard } from '../src/core/session-window.js';

const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAW';
const QUIET: UseFacts = { active: false, draft: false, cardPressed: false, typing: false };

describe('the show wait', () => {
  it('is the kernel value when it is a whole number of at least 200 ms, else 500 ms', () => {
    expect(DEFAULT_SHOW_WAIT_MS).toBe(500);
    expect([showWaitOf(500), showWaitOf(200), showWaitOf(3000)]).toEqual([500, 200, 3000]);
    for (const bad of [undefined, null, '500', 199, 0, -5, 500.5, Number.NaN, Infinity, true]) expect(showWaitOf(bad)).toBe(500);
  });
});

describe('a held window (shown by an app): nothing works until a press', () => {
  it('is not live when shown, and time alone never makes it live', () => {
    const g = new SessionPressGate('held', 1000, 500);
    expect(g.woken).toBe(false);
    expect(g.liveAt).toBeNull();
    expect(g.live(10_000)).toBe(false);
  });

  it('swallows the first press, which wakes it; keys go live when the wait from that press has passed', () => {
    const g = new SessionPressGate('held', 1000, 500);
    expect(g.press(2000)).toBe('wake');
    expect(g.liveAt).toBe(2500);
    expect(g.live(2499)).toBe(false);
    expect(g.live(2500)).toBe(true);
  });

  it('refuses presses inside the wait (a double click), then counts them', () => {
    const g = new SessionPressGate('held', 0, 500);
    expect(g.press(100)).toBe('wake'); // the wait runs from this press: live at 600
    expect(g.press(150)).toBe('ignored');
    expect(g.press(599)).toBe('ignored');
    expect(g.press(600)).toBe('count');
  });

  it('uses the wait it was given, the default below the floor', () => {
    const a = new SessionPressGate('held', 0, 200);
    a.press(0);
    expect(a.liveAt).toBe(200);
    const b = new SessionPressGate('held', 0, 50);
    expect(b.liveAt).toBeNull();
    b.press(0);
    expect(b.liveAt).toBe(500);
  });
});

describe('a click acts only when its press counted (real durations)', () => {
  it('a held press longer than the wait does not act: its pointerdown was the wake', () => {
    const g = new SessionPressGate('held', 0, 500);
    const down = g.press(0); // pointerdown: wake
    const clickAt700 = clickCounts(1, down === 'count', g.live(700));
    expect(clickAt700).toBe(false);
  });

  it('a press on a live window acts once', () => {
    const g = new SessionPressGate('held', 0, 500);
    g.press(0);
    const down = g.press(900);
    expect(clickCounts(1, down === 'count', g.live(900))).toBe(true);
  });

  it('a double click at wait 200 acts on neither click: the first was a wake, the second is the second of a double click', () => {
    const g = new SessionPressGate('held', 0, 200);
    const d1 = g.press(0);
    const d2 = g.press(120);
    expect(clickCounts(1, d1 === 'count', g.live(40))).toBe(false);
    expect(clickCounts(2, d2 === 'count', g.live(120))).toBe(false);
  });

  it('a double click on a live window acts once: the second click never acts', () => {
    const g = new SessionPressGate('held', 0, 200);
    g.press(0);
    const d = g.press(300);
    expect(clickCounts(1, d === 'count', g.live(300))).toBe(true);
    expect(clickCounts(2, d === 'count', g.live(310))).toBe(false);
  });

  it('a keyboard activation (no pointer) acts only when live', () => {
    expect(clickCounts(0, false, false)).toBe(false);
    expect(clickCounts(0, false, true)).toBe(true);
  });

  it('Open in Gnomon needs only the connection: first press works, a double click sends once', () => {
    expect(openMainCounts(1, true)).toBe(true);
    expect(openMainCounts(0, true)).toBe(true);
    expect(openMainCounts(2, true)).toBe(false);
    expect(openMainCounts(1, false)).toBe(false);
  });
});

describe('an armed window (after a raise of the main window, R3)', () => {
  it('is awake at once and ignores presses until the wait has passed', () => {
    const g = new SessionPressGate('armed', 1000, 500);
    expect(g.woken).toBe(true);
    expect(g.press(1100)).toBe('ignored');
    expect(g.live(1499)).toBe(false);
    expect(g.live(1500)).toBe(true);
    expect(g.press(1500)).toBe('count');
  });
});

describe('in use: a window the person is in is never swapped, and an idle one is reused', () => {
  it('is in use when active, with a draft, a card being answered, or typing; never for being merely awake', () => {
    expect(inUse(QUIET)).toBe(false);
    expect(inUse({ ...QUIET, active: true })).toBe(true);
    expect(inUse({ ...QUIET, draft: true })).toBe(true);
    expect(inUse({ ...QUIET, cardPressed: true })).toBe(true);
    expect(inUse({ ...QUIET, typing: true })).toBe(true);
  });

  it('answers in-use and keeps the session while the window is in use, to a different session', () => {
    expect(planShow(HSID, OTHER, { ...QUIET, active: true })).toEqual({ answer: 'in-use', swap: false });
    expect(planShow(HSID, OTHER, { ...QUIET, draft: true })).toEqual({ answer: 'in-use', swap: false });
  });

  it('swaps an idle window (awake or held) and answers shown; the same session is shown with no swap', () => {
    expect(planShow(HSID, OTHER, QUIET)).toEqual({ answer: 'shown', swap: true });
    expect(planShow(HSID, HSID, { ...QUIET, draft: true })).toEqual({ answer: 'in-use', swap: false }); // M2: in use is checked first
    expect(planShow(null, HSID, QUIET)).toEqual({ answer: 'shown', swap: true });
  });
});

describe('the cards of a window', () => {
  it('say Open in Gnomon and Deny when another app opened the window; Allow and Always come back only when approving there is on', () => {
    expect(cardActions({ openedByApp: true, appWindowApprove: false })).toEqual(['open-main', 'deny']);
    expect(cardActions({ openedByApp: true, appWindowApprove: true })).toEqual(['open-main', 'allow', 'always', 'deny']);
    expect(cardActions({ openedByApp: false, appWindowApprove: false })).toEqual(['allow', 'always', 'deny']);
  });

  it('shows the app-opened line only when another app opened the window and approving there is off', () => {
    expect(cardNoteShown({ openedByApp: true, appWindowApprove: false })).toBe(true);
    expect(cardNoteShown({ openedByApp: true, appWindowApprove: true })).toBe(false);
    expect(cardNoteShown({ openedByApp: false, appWindowApprove: false })).toBe(false);
  });
});

describe('what the small window may ask: no widening, pairing or revoking, and approving only when allowed', () => {
  const app = { openedByApp: true, appWindowApprove: false };
  const approve = { openedByApp: true, appWindowApprove: true };
  const allowedAsks: WindowAsk[] = ['session.send', 'session.stop', 'card.deny', 'card.open-main', 'window.open-main', 'window.shown', 'window.in-use'];
  const refused: WindowAsk[] = ['settings.set', 'pair.open', 'pair.close', 'revoke'];

  it('allows the send, stop, deny, open-main and answer asks, and never settings, pairing or revoke', () => {
    for (const a of allowedAsks) expect(askAllowed(a, app), a).toBe(true);
    for (const a of refused) expect(askAllowed(a, approve), a).toBe(false);
    for (const a of refused) expect(askAllowed(a, app), a).toBe(false);
  });

  it('refuses Allow and Always unless appWindowApprove is on', () => {
    expect(askAllowed('card.allow', app)).toBe(false);
    expect(askAllowed('card.always', app)).toBe(false);
    expect(askAllowed('card.allow', approve)).toBe(true);
  });

  it('leaves a window the person opened to the kernel', () => {
    expect(askAllowed('settings.set', { openedByApp: false, appWindowApprove: false })).toBe(true);
  });
});

describe('the opened-by-an-app mark and the open time survive a reload', () => {
  it('a record without the mark counts as opened by an app; only an explicit false does not', () => {
    expect(openedByAppOf(null)).toBe(true);
    expect(openedByAppOf({ hsid: HSID })).toBe(true);
    expect(openedByAppOf({ openedByApp: false })).toBe(false);
  });

  it('a stored record round-trips the mark and the open time; a record of another shape is no record', () => {
    expect(readSessionRecord(JSON.stringify(sessionRecordFor(HSID, 42)))).toEqual({ window: 'session', hsid: HSID, openedAt: 42, openedByApp: true });
    expect(readSessionRecord(JSON.stringify({ window: 'session', hsid: HSID }))).toEqual({ window: 'session', hsid: HSID, openedAt: undefined, openedByApp: true });
    expect(readSessionRecord(null)).toBeNull();
    expect(readSessionRecord('not json')).toBeNull();
    expect(readSessionRecord(JSON.stringify({ window: 'main', hsid: HSID }))).toBeNull();
    expect(readSessionRecord(JSON.stringify({ window: 'session' }))).toBeNull();
    expect(SESSION_RECORD_KEY).toBe('gnomon.sessionWindow.v1');
  });
});

describe('the launch fragment of a small window (the session form)', () => {
  const base = 'launch=abc_-1&k=MCow';

  it('parses window=session with its hsid, with the look hint in its place', () => {
    expect(parseLaunchFragment(`#${base}&window=session&hsid=${HSID}`)).toEqual({ launchToken: 'abc_-1', kernelPublicKey: 'MCow', window: 'session', hsid: HSID });
    expect(parseLaunchFragment(`#${base}&look=night&window=session&hsid=${HSID}`)).toEqual({ launchToken: 'abc_-1', kernelPublicKey: 'MCow', look: 'night', window: 'session', hsid: HSID });
    expect(parseLaunchFragment(`#${base}&window=session&hsid=hsid:v1d:ABCDEFGHJKMNPQRSTVWXYZ0123`)?.hsid).toBe('hsid:v1d:ABCDEFGHJKMNPQRSTVWXYZ0123');
  });

  it('refuses every form the kernel does not build', () => {
    for (const bad of [
      `#${base}&window=main&hsid=${HSID}`,
      `#${base}&window=session`,
      `#${base}&hsid=${HSID}`,
      `#${base}&window=session&hsid=hsid:v2:01ARZ3NDEKTSV4RRFFQ69G5FAV`,
      `#${base}&window=session&hsid=hsid:v1:01arz3ndektsv4rrffq69g5fav`,
      `#${base}&window=session&hsid=hsid:v1:81ARZ3NDEKTSV4RRFFQ69G5FAV`,
      `#${base}&window=session&hsid=hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FA`,
      `#${base}&window=session&hsid=${HSID}&cwd=L2V0Yw`,
      `#${base}&window=session&window=session&hsid=${HSID}`,
      `#${base}&window=session&look=day&hsid=${HSID}`,
      `#${base}&hsid=${HSID}&window=session`,
    ]) {
      expect(parseLaunchFragment(bad), bad).toBeNull();
    }
  });

  it('a main-window launch with no session keys is unchanged', () => {
    expect(parseLaunchFragment(`#${base}`)).toEqual({ launchToken: 'abc_-1', kernelPublicKey: 'MCow' });
  });
});

describe('gui.show is checked by the contract validator, and answers match request.app.window', () => {
  const good = {
    showId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    hsid: HSID,
    window: 'small',
    openedAt: '2026-12-25T14:06:00.000Z',
    keyboard: false,
    showWait: 500,
    appWindowApprove: false,
    app: { appId: 'app:01ARZ3NDEKTSV4RRFFQ69G5FAV', identifier: 'com.example.tideboard' },
  };

  it('parses a valid show into the page shape', () => {
    expect(parseGuiShow(good)).toEqual({
      showId: good.showId,
      hsid: HSID,
      window: 'small',
      openedAt: Date.parse('2026-12-25T14:06:00.000Z'),
      keyboard: false,
      showWait: 500,
      appWindowApprove: false,
      app: { appId: good.app.appId, identifier: 'com.example.tideboard' },
    });
  });

  it('refuses what the validator refuses: a missing field, an extra key, app null, a showWait outside 200 to 3000, a bad hsid', () => {
    const bad: unknown[] = [
      null,
      { ...good, showWait: undefined },
      { ...good, extra: 1 },
      { ...good, app: null },
      { ...good, showWait: 150 },
      { ...good, showWait: 3001 },
      { ...good, hsid: 'hsid:v2:01ARZ3NDEKTSV4RRFFQ69G5FAV' },
      { ...good, window: 'page' },
      { ...good, openedAt: 'yesterday' },
      { ...good, app: { appId: 'app:01ARZ3NDEKTSV4RRFFQ69G5FAV' } },
      { ...good, keyboard: 'no' },
    ];
    for (const b of bad) expect(parseGuiShow(b), JSON.stringify(b)).toBeNull();
  });

  it('answers shown and in-use with showId and hsid; open-main carries hsid and no showId (the request rules)', () => {
    expect(showAnswer('shown', good.showId, HSID)).toEqual({ op: 'shown', showId: good.showId, hsid: HSID });
    expect(showAnswer('in-use', good.showId, HSID)).toEqual({ op: 'in-use', showId: good.showId, hsid: HSID });
  });
});

describe('the main window R3 guard: inert without an app raise', () => {
  it('counts every approval with no raise, so a person working normally notices nothing', () => {
    const g = new RaiseGuard();
    expect(g.armed).toBe(false);
    expect(g.counts(0)).toBe(true);
    expect(g.counts(1)).toBe(true);
  });

  it('after a raise, approvals wait for the wait, and a second press inside it is refused', () => {
    const g = new RaiseGuard();
    g.arm(1000, 500);
    expect(g.armed).toBe(true);
    expect(g.counts(1000)).toBe(false);
    expect(g.counts(1400)).toBe(false);
    expect(g.counts(1500)).toBe(true);
  });
});

describe('the main window R3 press rule: whole window, for the wait after an app raise', () => {
  it('with no raise every press counts: a person working normally notices nothing (no wait, no extra press)', () => {
    const g = new RaiseGuard();
    expect(g.press(0, 1)).toBe(true);
    expect(g.press(1, 1)).toBe(true);
    expect(g.press(2, 1)).toBe(true);
    expect(g.armed).toBe(false);
  });

  it('after a raise a press inside the wait does not count, and one after it does, once', () => {
    const g = new RaiseGuard();
    g.arm(1000, 500);
    expect(g.press(1100, 1)).toBe(false);
    expect(g.press(1499, 1)).toBe(false);
    expect(g.press(1500, 1)).toBe(true);
    expect(g.armed).toBe(false);
  });

  it('refuses the second click of a double click while the raise is armed, and for the double-click gap after the counted press', () => {
    const g = new RaiseGuard();
    g.arm(1000, 500);
    expect(g.press(1600, 2)).toBe(false);
    expect(g.press(1600, 1)).toBe(true);
    expect(g.press(1700, 2)).toBe(false); // the second click of the pair
    expect(g.press(1600 + 500, 2)).toBe(true); // past the gap: a press with no raise counts again
  });

  it('a raise runs the wait again: a second arm holds the window for its own wait', () => {
    const g = new RaiseGuard();
    g.arm(1000, 500);
    g.arm(2000, 500);
    expect(g.press(2400, 1)).toBe(false);
    expect(g.press(2500, 1)).toBe(true);
  });
});

describe('the small window keys and the card line', () => {
  const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}, code?: string) => ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

  it('blocks the shortcuts that open a hidden part: ⌘K, ⌘N, ⌘, and ⌥B (on Mac and Ctrl)', () => {
    expect(sessionShortcutOf(key('k', { metaKey: true }))).toBe(true);
    expect(sessionShortcutOf(key('K', { ctrlKey: true }))).toBe(true);
    expect(sessionShortcutOf(key('n', { metaKey: true }))).toBe(true);
    expect(sessionShortcutOf(key(',', { metaKey: true }))).toBe(true);
    expect(sessionShortcutOf(key('Tab', { shiftKey: true }))).toBe(false); // ⇧Tab is left to the composer, which does not cycle here
    expect(sessionShortcutOf(key('∫', { altKey: true }, 'KeyB'))).toBe(true);
  });

  it('lets the keys that do not open anything through: Tab, ⇧Tab, Enter, plain letters, Cmd-Enter', () => {
    expect(sessionShortcutOf(key('Tab', { shiftKey: true }))).toBe(false);
    expect(sessionShortcutOf(key('Tab'))).toBe(false);
    expect(sessionShortcutOf(key('Enter'))).toBe(false);
    expect(sessionShortcutOf(key('k'))).toBe(false);
    expect(sessionShortcutOf(key('Enter', { metaKey: true }))).toBe(false);
    expect(sessionShortcutOf(key('k', { metaKey: true, shiftKey: true }))).toBe(false);
  });

  it('the card line is the one fixed sentence, and it shows only for an app-opened window with approving off', () => {
    expect(APP_OPENED_CARD_LINE).toBe('Approve it in Gnomon’s own window: another app opened this one.');
    expect(cardNoteShown({ openedByApp: true, appWindowApprove: false })).toBe(true);
    expect(cardNoteShown({ openedByApp: true, appWindowApprove: true })).toBe(false);
    expect(cardNoteShown({ openedByApp: false, appWindowApprove: false })).toBe(false);
  });
});

describe('in use is checked before the same session (M2): a show never makes a typed window read-only', () => {
  const busy: UseFacts = { active: false, draft: true, cardPressed: false, typing: false };
  it('a same-session show while the window is in use answers in-use and does not swap', () => {
    expect(planShow(HSID, HSID, busy)).toEqual({ answer: 'in-use', swap: false });
  });
  it('the first show after launch answers shown for its own session even when in use (it names the app)', () => {
    expect(planShow(HSID, HSID, busy, true)).toEqual({ answer: 'shown', swap: false });
  });
  it('a different session while in use answers in-use, first show or not', () => {
    expect(planShow(HSID, OTHER, busy, true)).toEqual({ answer: 'in-use', swap: false });
  });
  it('an idle window answers shown: same session with no swap, another with one', () => {
    expect(planShow(HSID, HSID, QUIET)).toEqual({ answer: 'shown', swap: false });
    expect(planShow(HSID, OTHER, QUIET)).toEqual({ answer: 'shown', swap: true });
  });
});

describe('the answer line of questions and outside text, and the raise wait end (N2, a)', () => {
  it('questions and outside text say Answer it, and the other cards say Approve it', async () => {
    const { ANSWER_CARD_LINE } = await import('../src/core/session-window.js');
    expect(ANSWER_CARD_LINE).toBe('Answer it in Gnomon’s own window: another app opened this one.');
  });
  it('a raise exposes the instant its wait ends, and none once a press has counted', () => {
    const g = new RaiseGuard();
    expect(g.liveAt).toBeNull();
    g.arm(1000, 500);
    expect(g.liveAt).toBe(1500);
    g.press(1600, 1);
    expect(g.liveAt).toBeNull();
  });
});

describe('the main window clock: a performance.now() stamp read against Date.now()', () => {
  it('epochOfPerf puts a stamp on the Date.now() clock, so the cards-settling wait is measured on one clock', () => {
    // the stack moved 200 ms after the page origin; the page read Date.now() 1 000 000 at performance.now() 5 000
    const moved = epochOfPerf(4_800, 1_000_000, 5_000);
    expect(moved).toBe(999_800);
    // settling lasts CARD_ARM_MS (500): still settling at 1 000 100, settled from 1 000 300
    expect(1_000_100 < moved + 500).toBe(true);
    expect(1_000_300 < moved + 500).toBe(false);
  });
  it('a stamp that never happened stays at the far past', () => {
    expect(epochOfPerf(-Infinity, 1_000_000, 5_000)).toBe(-Infinity);
  });
});

describe('F12: the pending count over the pinned cards is the small window\'s (a person with no app sees the plain label)', () => {
  it('the main window says "Pending in this session" whatever the count; the small window adds the count from two cards', () => {
    expect(pendingLabelOf(1, false)).toBe('Pending in this session');
    expect(pendingLabelOf(2, false)).toBe('Pending in this session');
    expect(pendingLabelOf(3, false)).toBe('Pending in this session');
    expect(pendingLabelOf(1, true)).toBe('Pending in this session');
    expect(pendingLabelOf(2, true)).toBe('Pending in this session · 2');
  });
});

describe('F7: the stale-tab channel is not the small window’s (the wrapper’s web views share it)', () => {
  it('the main window may use it; the session window may not', () => {
    expect(staleChannelAllowed(false)).toBe(true);
    expect(staleChannelAllowed(true)).toBe(false);
  });
});

describe('F13 (A2): a card landing stops when the person types after the press, not where the focus is', () => {
  it('lands while the focused session is still the one landed on and nothing was typed since the press (the composer may have the focus)', () => {
    expect(landingHolds('hsid:v1:A', 'hsid:v1:A', false)).toBe(true);
  });
  it('stops when another session is shown, or when the person typed since the press', () => {
    expect(landingHolds('hsid:v1:B', 'hsid:v1:A', false)).toBe(false);
    expect(landingHolds('hsid:v1:A', 'hsid:v1:A', true)).toBe(false);
  });
});

describe('F4 (W4): a card being answered is in use while any of its answers is out, and each answer settles on its own', () => {
  it('two answers in flight: the first to settle does not clear the second', () => {
    const f = new AnswersInFlight();
    expect(f.begin()).toBe(true);
    expect(f.begin()).toBe(true);
    expect(f.end()).toBe(true);
    expect(f.end()).toBe(false);
    expect(f.busy).toBe(false);
  });
  it('a settle with none out stays at none (no negative count)', () => {
    const f = new AnswersInFlight();
    expect(f.end()).toBe(false);
    expect(f.begin()).toBe(true);
    expect(f.end()).toBe(false);
  });
  it('decide() marks its own answer (an Enter in a question goes through decide too), and the page clears the mark when the answer settles', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'app.ts'), 'utf8');
    const body = src.slice(src.indexOf('async function decide('), src.indexOf('\n}\n', src.indexOf('async function decide(')));
    expect(body).toContain('markAnswering(answersOut.begin())');
    expect(body).toMatch(/\} finally \{\s*markAnswering\(answersOut\.end\(\)\);/);
    const click = src.slice(src.indexOf("if (b && e.isTrusted) {"), src.indexOf("if (b && e.isTrusted) {") + 400);
    expect(click).not.toContain('mainCardPressed = true');
  });
});
