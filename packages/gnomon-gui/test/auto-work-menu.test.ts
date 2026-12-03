/**
 * #gui-session-flags + #gui run-mode control, 8.2.4 GUI chunk (Luna's brief §2 and §4; founder T2, T3): auto-work in
 * the run mode menu (never in ⇧Tab), T3's disabled reasons, a standing grant's note, the palette, the paused key's
 * words, the Resume row and the transcript notes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GUI_COMMANDS } from '../src/core/commands.js';
import { settingsModel } from '../src/core/settings.js';
import { FF_COPY } from '../src/core/folder-field.js';
import { AUTO_WORK_FROM_AUTO_EDITS, AUTO_WORK_GRANT_ADD_NAME, AUTO_WORK_GRANT_NAME, autoWorkGrantNote, autoWorkGrantRow, AUTO_WORK_OFF_HOME, autoWorkAvailable, autoWorkOffer, GRANT_COVERS, menuEntries, MODE_HELP, MODE_ROW_KINDS, nextRunMode, sessionModeOf, T3_DISABLED_WITH_REASON, type SessionModeView } from '../src/core/modes.js';
import { autoWorkPausedOf, cutPaths, pausedNote, RESUMED_NOTE, resumeRow } from '../src/core/session-flags.js';
import { chatItems, type Row } from '../src/core/store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HSID = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA';
const KERNEL = 'p:0123abcd/kernel';
const view = (s: Partial<SessionModeView> = {}): SessionModeView => ({ hsid: HSID, repo: `sha256:${'a'.repeat(64)}`, cwd: 'app', autoWorkOff: null, chosen: 'auto-edits', source: 'repo', repoMode: 'auto-edits', ceiling: 'auto-work', effective: 'auto-edits', level: 'L0', pendingCardId: null, ...s });

describe('G-GAW-01: auto-work in the run mode menu (Luna §2, T3)', () => {
  it('is the fourth entry when the kernel offers it, with MODE_HELP and its Touch ID note; never in the ⇧Tab cycle', () => {
    const m = menuEntries(view(), 'repo', { autoWork: autoWorkOffer(view(), true) });
    expect(m.map((e) => e.mode)).toEqual(['manual', 'ask', 'auto-edits', 'auto-work']);
    expect(m[3]).toMatchObject({ disabled: false, note: `${MODE_HELP['auto-work']} · needs Touch ID` });
    expect(MODE_HELP['auto-work']).toBe('as auto-edits, and tests, builds, lint and type checks run with no card · contained: no network, can’t change package.json or other protected files');
    for (const x of ['manual', 'ask', 'auto-edits'] as const) expect(nextRunMode(x)).not.toBe('auto-work');
  });
  it('today’s standing grant on mode.loosen:auto-work says so instead of Touch ID', () => {
    const m = menuEntries(view(), 'repo', { autoWork: { kind: 'shown' }, grantCovers: new Set(['mode.loosen:auto-work']) });
    expect(m[3]!.note).toBe(`${MODE_HELP['auto-work']} · ${GRANT_COVERS}`);
  });
  it('the current mode reads as MODE_HELP', () => {
    const v = view({ chosen: 'auto-work', repoMode: 'auto-work', effective: 'auto-work' });
    expect(menuEntries(v, 'repo', { autoWork: { kind: 'shown' } })[3]).toMatchObject({ current: true, note: MODE_HELP['auto-work'] });
  });
  it('T3 (one isolated branch): the kernel says why (autoWorkOff); home-root and level are disabled with their reason', () => {
    expect(T3_DISABLED_WITH_REASON).toBe(true);
    expect(autoWorkOffer(view(), false)).toEqual({ kind: 'hidden' });
    expect(menuEntries(view({ ceiling: 'auto-work' }), 'repo', { autoWork: { kind: 'hidden' } }).map((e) => e.mode)).not.toContain('auto-work');
    expect(autoWorkOffer(view({ level: 'L1', ceiling: 'auto-edits', autoWorkOff: 'level' }), true)).toEqual({ kind: 'disabled', note: 'only at strictness L0 · this folder is at L1' });
    expect(autoWorkOffer(view({ autoWorkOff: 'home-root' }), true)).toEqual({ kind: 'disabled', note: AUTO_WORK_OFF_HOME });
    expect(AUTO_WORK_OFF_HOME).toBe('off in your home folder or above it');
    const m = menuEntries(view({ level: 'L1', ceiling: 'auto-edits' }), 'repo', { autoWork: autoWorkOffer(view({ level: 'L1', autoWorkOff: 'level' }), true) });
    expect(m[3]).toMatchObject({ mode: 'auto-work', disabled: true, note: 'only at strictness L0 · this folder is at L1' });
  });
  it('8.2.5: the four machine reasons, an unknown reason, or no field (an older kernel) keep the row hidden', () => {
    for (const why of ['platform', 'macos-version', 'sip', 'no-sandbox-exec'] as const) expect(autoWorkOffer(view({ autoWorkOff: why }), true)).toEqual({ kind: 'hidden' });
    const { autoWorkOff: _drop, ...older } = view();
    expect(autoWorkOffer(older, true)).toEqual({ kind: 'hidden' });
    // status.runModes.sessions[] read fail safe: an unknown reason reads as no field
    const st = (x: unknown): unknown => ({ runModes: { sessions: [{ hsid: HSID, repo: 'r', chosen: 'auto-edits', ceiling: 'auto-work', effective: 'auto-edits', level: 'L0', ...(x === undefined ? {} : { autoWorkOff: x }) }] } });
    expect(sessionModeOf(st('later-reason'), HSID)).not.toHaveProperty('autoWorkOff');
    expect(sessionModeOf(st(undefined), HSID)).not.toHaveProperty('autoWorkOff');
    expect(sessionModeOf(st(null), HSID)?.autoWorkOff).toBeNull();
    expect(sessionModeOf(st('home-root'), HSID)?.autoWorkOff).toBe('home-root');
    expect(autoWorkOffer(sessionModeOf(st('later-reason'), HSID)!, true)).toEqual({ kind: 'hidden' });
  });
  it('8.2.5: the GUI no longer guesses home from the path: a shared folder the kernel offers is offered', () => {
    // /Users/Shared once read as a home folder by its shape; the kernel's autoWorkOff (null) is the only truth now
    const shared = view({ cwd: ['', 'Users', 'Shared'].join('/'), autoWorkOff: null });
    expect(autoWorkOffer(shared, true)).toEqual({ kind: 'shown' });
    expect(menuEntries(shared, 'repo', { autoWork: autoWorkOffer(shared, true) })[3]).toMatchObject({ mode: 'auto-work', disabled: false });
    const modes = readFileSync(path.join(ROOT, 'src/core/modes.ts'), 'utf8');
    expect(modes).not.toMatch(/homeShaped/);
  });
  it('Mika M5: from manual or ask (the scope\'s own mode) the row is disabled: the kernel enters auto-work from auto-edits only', () => {
    for (const from of ['manual', 'ask'] as const) {
      const v = view({ chosen: from, repoMode: from, effective: from });
      expect(menuEntries(v, 'repo', { autoWork: autoWorkOffer(v, true) })[3]).toMatchObject({ mode: 'auto-work', disabled: true, note: AUTO_WORK_FROM_AUTO_EDITS });
      // the session scope measures from the session's own mode
      expect(menuEntries(view({ chosen: from }), 'session', { autoWork: { kind: 'shown' } })[3]).toMatchObject({ disabled: true, note: AUTO_WORK_FROM_AUTO_EDITS });
    }
    expect(AUTO_WORK_FROM_AUTO_EDITS).toBe('from auto-edits only · choose auto-edits first');
    // T3's reasons come first: they hold whatever the mode
    const home = view({ autoWorkOff: 'home-root', chosen: 'ask', repoMode: 'ask' });
    expect(menuEntries(home, 'repo', { autoWork: autoWorkOffer(home, true) })[3]!.note).toBe(AUTO_WORK_OFF_HOME);
    // Settings › Run mode · this folder says the same
    const rows = settingsModel({ theme: 'auto', motion: 'system', prefersDark: false, prefersReduced: false, layout: { name: 'desk', visible: { sessions: true, stack: true, workshop: true }, workshop: 'footer' } as never, status: null, mode: view({ chosen: 'ask', repoMode: 'ask', effective: 'ask' }), autoWork: { kind: 'shown' }, dictationDelayMs: null, connection: null, gui: { name: 'g', version: '1' }, unlock: { state: 'none', at: null, reason: null } }).flatMap((x) => x.rows).find((r) => r.id === 'folder-mode') as unknown as { options: Array<{ label: string; disabled: boolean; note: string }> };
    expect(rows.options.find((o) => o.label === 'auto-work')).toMatchObject({ disabled: true, note: AUTO_WORK_FROM_AUTO_EDITS });
  });
  it('status.autoWork.available is fail safe', () => {
    expect(autoWorkAvailable({ autoWork: { available: true } })).toBe(true);
    expect(autoWorkAvailable({ autoWork: { available: 'yes' } })).toBe(false);
    expect(autoWorkAvailable(null)).toBe(false);
  });
  it('the palette, the folder field and the repaint rows', () => {
    expect(GUI_COMMANDS.find((c) => c.id === 'mode.repo.auto-work')?.title).toBe('Mode: auto-work (this folder) · checks run with no card');
    expect(GUI_COMMANDS.find((c) => c.id === 'mode.auto-work')?.title).toBe('Mode: auto-work (this session only)');
    expect(FF_COPY.homeRest).toContain('and auto-edits and auto-work are off here.');
    for (const k of ['auto-work.suspended', 'auto-work.resumed', 'session.tainted']) expect(MODE_ROW_KINDS.has(k)).toBe(true);
  });
});

describe('luna 825: auto-work in today’s grant (menu.run_mode_825.auto_work_grant)', () => {
  const none = { built: true, anyLive: false, covers: new Set<string>(), pendingCardId: null };
  it('offered under the auto-work row only while that row is enabled and needs Touch ID', () => {
    expect(autoWorkGrantRow(view(), true, none, false)).toEqual({ kind: 'offered', addOn: false, name: AUTO_WORK_GRANT_NAME, note: autoWorkGrantNote(false, 'repo') });
    expect(AUTO_WORK_GRANT_NAME).toBe('auto-work with today’s grant…');
    expect(autoWorkGrantNote(false, 'repo')).toBe('one password now · switching this folder to auto-work, and the rest of today’s grant, then just notify you until the screen locks');
    // a grant is live without auto-work: the add-on (that tuple only)
    expect(autoWorkGrantRow(view(), true, { ...none, anyLive: true }, false)).toMatchObject({ kind: 'offered', addOn: true, name: AUTO_WORK_GRANT_ADD_NAME, note: 'one password now · switching this folder to auto-work then just notifies you until the screen locks' });
    expect(AUTO_WORK_GRANT_ADD_NAME).toBe('add auto-work to today’s grant…');
  });
  it('the note follows the switch\'s scope: a session with its own run mode says "this session" (Luna addendum)', () => {
    const own = view({ source: 'session' });
    expect(autoWorkGrantRow(own, true, none, false)).toMatchObject({ note: 'one password now · switching this session to auto-work, and the rest of today’s grant, then just notify you until the screen locks' });
    expect(autoWorkGrantRow(own, true, { ...none, anyLive: true }, false)).toMatchObject({ note: 'one password now · switching this session to auto-work then just notifies you until the screen locks' });
  });
  it('asking (aria-disabled, still focusable) and card waiting (a press focuses that card)', () => {
    expect(autoWorkGrantRow(view(), true, none, true)).toMatchObject({ kind: 'asking', note: 'asking…' });
    expect(autoWorkGrantRow(view(), true, { ...none, pendingCardId: 'card:g' }, false)).toMatchObject({ kind: 'waiting', note: 'card waiting in the stack', cardId: 'card:g' });
  });
  it('hidden, never disabled: off macOS, home, above L0, no repo, no grants built, from manual or ask, once a grant covers it', () => {
    const hidden = { kind: 'hidden' };
    expect(autoWorkGrantRow(view(), false, none, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view({ autoWorkOff: 'home-root' }), true, none, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view({ autoWorkOff: 'level', level: 'L1' }), true, none, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view({ repo: null, source: 'session' }), true, none, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view(), true, { ...none, built: false }, false)).toEqual(hidden);
    for (const from of ['manual', 'ask'] as const) expect(autoWorkGrantRow(view({ chosen: from, repoMode: from, effective: from }), true, none, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view(), true, { ...none, anyLive: true, covers: new Set(['mode.loosen:auto-work']) }, false)).toEqual(hidden);
    expect(autoWorkGrantRow(view({ chosen: 'auto-work', repoMode: 'auto-work', effective: 'auto-work' }), true, none, false)).toEqual(hidden);
    const { autoWorkOff: _d, ...older } = view();
    expect(autoWorkGrantRow(older, true, none, false)).toEqual(hidden);
  });
  it('no string carries a repo key, and none says it switches now, covers resume or names access', () => {
    const all = [AUTO_WORK_GRANT_NAME, AUTO_WORK_GRANT_ADD_NAME, autoWorkGrantNote(false, 'repo'), autoWorkGrantNote(true, 'repo'), autoWorkGrantNote(false, 'session'), autoWorkGrantNote(true, 'session')];
    for (const t of all) {
      expect(t).not.toMatch(/sha256|resume|access|permission|unlimited|everything|trusted/i);
      expect(t).toMatch(/today’s grant|screen locks/);
    }
  });
  it('the page appends the row right after the auto-work entry and files it through the standing feed', () => {
    const app = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');
    expect(app).toMatch(/menu\.appendChild\(b\);\s*\}\s*\/\/ luna 825[^\n]*\n\s*const gr = autoWorkGrantRow\(/);
    expect(app).toContain("standingFeed.request(addOn ? autoWorkGrantRequest(v.repo) : grantRequest(v.repo, { autoWork: true }), trusted)");
    expect(app).toMatch(/async function autoWorkGrant\(b: HTMLButtonElement, trusted: boolean\): Promise<void> \{\s*if \(!trusted/);
    const fn = app.slice(app.indexOf('async function autoWorkGrant('), app.indexOf('async function resumeAutoWork('));
    expect(fn).not.toMatch(/'approve'/); // neither entry decides the card
  });
  it('Mika 825: "asking…" shows: the busy repaint waits for the row\'s click, focus stays on the row, the menu stays open', () => {
    const app = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');
    // onBusy fires inside the press: the repaint is deferred, never run while the click is still dispatching
    expect(app).toMatch(/onBusy: \(\) => queueMicrotask\(\(\) => \{\s*if \(!\$\('mode-menu'\)\.hidden\) paintModeMenu\(\);\s*\}\),/);
    // the outside-click check reads the path fixed at dispatch: a row repainted by its own click is still inside
    expect(app).toMatch(/if \(\$\('mode-menu'\)\.hidden\) return;\s*\/\/[^\n]*\n\s*if \(!e\.composedPath\(\)\.some\(\(n\) => n instanceof Element && n\.classList\.contains\('mode-wrap'\)\)\) closeModeMenu\(\);/);
    expect(app).not.toContain("if (!(e.target as HTMLElement).closest('.mode-wrap')) closeModeMenu();");
    // the repaint brings focus back to the row with the same data-* key (the grant row's value changes to 'asking')
    const paint = app.slice(app.indexOf('function paintModeMenu(): void {'), app.indexOf('function paintModeMenuRows('));
    expect(paint).toContain('const had = menu.contains(document.activeElement) ? modeRowKey(document.activeElement as HTMLElement) : null;');
    expect(paint).toContain('if (had) refocusModeRow(menu, had);');
    expect(app).toMatch(/MODE_ROW_KEYS = \['data-mode', 'data-mode-scope', 'data-revoke-rule', 'data-open-rules', 'data-resume-auto-work', 'data-auto-work-grant'\]/);
    expect(app).toContain('same.find((x) => x.getAttribute(k.name) === k.value) ?? (same.length === 1 ? same[0] : undefined)');
  });
});

describe('G-GAW-02: auto-work paused (Luna §4, founder T2)', () => {
  const sus = (seq: number, paths: string[], why = 'gate-class-changed', principal = KERNEL): Row => ({ seq, kind: 'auto-work.suspended', session: HSID, principal, at: '2026-11-30T14:06:00.000Z', payload: { hsid: HSID, why, paths } });
  const res = (seq: number): Row => ({ seq, kind: 'auto-work.resumed', session: HSID, principal: KERNEL, payload: { hsid: HSID, cardId: 'card:x' } });
  it('paths: up to 3, then and N more', () => {
    expect(cutPaths(['package.json'])).toBe('package.json');
    expect(cutPaths(['package.json', 'tsconfig.json'])).toBe('package.json and tsconfig.json');
    expect(cutPaths(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more');
  });
  it('the pause is the last suspension with no resume after it; a non-kernel row is never read as one', () => {
    expect(autoWorkPausedOf([sus(1, ['package.json'])])?.paths).toEqual(['package.json']);
    expect(autoWorkPausedOf([sus(1, ['package.json']), res(2)])).toBeNull();
    expect(autoWorkPausedOf([sus(1, ['package.json'], 'gate-class-changed', 'p:0123abcd/somebody')])).toBeNull();
  });
  it('the Resume row: name, note (an edit leads with its path), every path in title', () => {
    const p = autoWorkPausedOf([sus(1, ['package.json', 'tsconfig.json', 'a', 'b'])])!;
    expect(resumeRow(p)).toEqual({ name: 'resume auto-work', note: 'paused: package.json, tsconfig.json, a and 1 more changed · checks ask first until you resume', title: 'package.json\ntsconfig.json\na\nb' });
    expect(resumeRow(autoWorkPausedOf([sus(1, ['.claude/settings.json'], 'gate-class-edit')])!).note).toMatch(/^paused: an edit to \.claude\/settings\.json asked for a card · /);
  });
  it('one transcript note per pause and per resume', () => {
    const its = chatItems([sus(1, ['package.json']), res(2)]).items.filter((i) => i.role === 'system');
    expect(its.map((i) => i.text)).toEqual([pausedNote({ why: 'gate-class-changed', paths: ['package.json'], at: null }), RESUMED_NOTE]);
    expect(its[0]!.text).toBe('auto-work paused: package.json changed. Contained checks ask first until you resume (run mode menu).');
    expect(RESUMED_NOTE).toBe('auto-work resumed. Checks pass with no card again.');
  });
  it('the page wires the paused key, the Resume row and the menu offer', () => {
    const app = readFileSync(path.join(ROOT, 'src/ui/app.ts'), 'utf8');
    expect(app).toContain("'data-resume-auto-work'");
    expect(app).toContain('autoWorkOffer(v, autoWorkAvailable(status))');
    expect(app).toContain('PAUSED_KEY_NARROW');
  });
});
