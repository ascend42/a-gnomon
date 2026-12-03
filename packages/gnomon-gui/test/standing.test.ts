/**
 * #gui standing-grant feed (TD-2026-10-20-086 F6): the pure core (core/standing.ts) and the page wiring read from
 * the source (ui/standing-feed.ts is browser glue; its decisions are the pure functions tested here).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { A_FOLDER, autoWorkGrantRequest, cutFolder, dayKey, feedItemOf, folderMapOf, folderName, folderOfRepo, GRANT_END_AUTO_WORK, grantCoversFor, KERNEL_PRINCIPAL, grantRequest, OFFER_LEAD, revokeOutcome, revokeRequest, shouldOffer, STANDING_TUPLES, standingStatusOf, todaysGrantCovers, todaysGrantOf } from '../src/core/standing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const G = 'card:01HZZZZZZZZZZZZZZZZZZZZZZG';
const REPO = `sha256:${'a'.repeat(64)}`;
const live = { standing: { built: true, active: [{ grantId: G, tuples: ['permission:always'], repos: [REPO], expiresAt: '2026-10-20T21:00:00.000Z', uses: 2 }] } };

describe('standing feed: status and rows', () => {
  it('status.standing is read fail-safe: anything unreadable is no grant', () => {
    expect(standingStatusOf(live)).toMatchObject({ built: true, active: [{ grantId: G, uses: 2 }] });
    expect(standingStatusOf({})).toEqual({ built: false, active: [], pendingCardId: null });
    expect(standingStatusOf({ standing: { built: true, active: [{ grantId: 1 }] } }).active).toEqual([]);
  });
  it('only KERNEL rows feed it (Aegis #12): a row from any other principal, or none, is ignored', () => {
    const used = { seq: 5, kind: 'grant.standing.used', payload: { grantId: G, tuple: 'permission:always' } };
    expect(feedItemOf({ ...used, principal: 'p:abcdefgh/kernel' })).not.toBeNull();
    expect(feedItemOf({ ...used, principal: 'p:abcdefgh/s-01hzzzzz' })).toBeNull();
    expect(feedItemOf({ ...used, principal: 'p:abcdefgh/kernelx' })).toBeNull();
    expect(feedItemOf(used)).toBeNull();
    expect(KERNEL_PRINCIPAL.test('p:abcdefgh/kernel')).toBe(true);
  });
  it('Aegis M1: a joined row is a toast: "another Gnomon window joined your unlock"', () => {
    expect(feedItemOf({ seq: 9, kind: 'approval.unlock.joined', principal: 'p:abcdefgh/kernel', payload: { connId: 'conn:01HZZZZZZZZZZZZZZZZZZZZZZB', scope: 'device' } })).toMatchObject({ kind: 'joined', toast: true, text: expect.stringContaining('Another Gnomon window joined your unlock') });
  });
  it('a use row is a toast and a feed line naming what was done; minted and revoked rows are feed lines', () => {
    expect(feedItemOf({ principal: 'p:abcdefgh/kernel', seq: 5, kind: 'grant.standing.used', payload: { grantId: G, tuple: 'mode.loosen:auto-edits', decision: 'allow', repo: REPO, hsid: null } })).toMatchObject({ kind: 'used', toast: true, text: expect.stringContaining('switched a folder to auto-edits') });
    expect(feedItemOf({ principal: 'p:abcdefgh/kernel', seq: 6, kind: 'grant.standing.revoked', payload: { grantId: G, reason: 'screen-lock' } })).toMatchObject({ kind: 'revoked', toast: false, text: "Today's grant ended: the screen locked" });
    expect(feedItemOf({ seq: 7, kind: 'approval.decide', payload: { grantId: G } })).toBeNull();
  });
  it('luna 825 G10u: a use names the folder (repo → cwd), else "a folder"; never a repo key or an id fragment', () => {
    const K = 'p:abcdefgh/kernel';
    const folders = folderMapOf({ runModes: { sessions: [{ hsid: 'h', repo: REPO, cwd: ['', 'Users', 'me', 'code', 'app'].join('/') }] } });
    const used = (tuple: string, repo: unknown) => feedItemOf({ principal: K, seq: 5, kind: 'grant.standing.used', payload: { grantId: G, tuple, decision: 'allow', repo, hsid: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZA' } }, undefined, { folders })!.text;
    expect(used('mode.loosen:auto-work', REPO)).toBe("Gnomon switched app to auto-work · no password: today's grant");
    expect(used('mode.loosen:auto-edits', REPO)).toBe("Gnomon switched app to auto-edits · no password: today's grant");
    expect(used('mode.loosen:auto-work', `sha256:${'b'.repeat(64)}`)).toBe(`Gnomon switched ${A_FOLDER} to auto-work · no password: today's grant`);
    for (const t of [used('mode.loosen:auto-work', REPO), used('permission:always', REPO), used('mode.loosen:auto-work', 'x')]) {
      expect(t).not.toContain('sha256');
      expect(t).not.toContain('…');
      expect(t).not.toContain('session');
    }
  });
  it('luna 825 G10, G13: minted with auto-work names its folder; an end says why in words, and that auto-work stays on', () => {
    const K = 'p:abcdefgh/kernel';
    const folders = new Map([[REPO, 'app']]);
    expect(feedItemOf({ principal: K, seq: 1, kind: 'grant.standing', payload: { grantId: G, tuples: ['permission:always', 'mode.loosen:auto-work'], repos: [REPO] } }, undefined, { folders })!.text).toBe("Today's grant is on (2 kinds, auto-work in app included) until the screen locks");
    expect(feedItemOf({ principal: K, seq: 1, kind: 'grant.standing', payload: { grantId: G, tuples: ['permission:always'], repos: [REPO] } })!.text).toBe("Today's grant is on (1 kinds) until the screen locks");
    // Mika 825: a grant that includes auto-work says so as an info toast; the plain bundle stays a feed line
    expect(feedItemOf({ principal: K, seq: 1, kind: 'grant.standing', payload: { grantId: G, tuples: ['mode.loosen:auto-work'], repos: [REPO] } }, undefined, { folders })!.toast).toBe(true);
    expect(feedItemOf({ principal: K, seq: 1, kind: 'grant.standing', payload: { grantId: G, tuples: ['permission:always'], repos: [REPO] } })!.toast).toBe(false);
    const end = (reason: string, held: boolean) => feedItemOf({ principal: K, seq: 2, kind: 'grant.standing.revoked', payload: { grantId: G, reason } }, undefined, { heldAutoWork: () => held })!.text;
    expect(end('human', false)).toBe("Today's grant ended: you revoked it");
    expect(end('system-sleep', true)).toBe(`Today's grant ended: the Mac slept${GRANT_END_AUTO_WORK}`);
    expect(GRANT_END_AUTO_WORK).toBe(' · auto-work stays on where it is; switching to it again asks for your password');
    for (const [r, w] of [['display-sleep', 'the display slept'], ['user-switch', 'you switched users'], ['helper-exit', 'Gnomon’s helper stopped']]) expect(end(r!, false)).toBe(`Today's grant ended: ${w}`);
  });
  it('luna 825: folder names: the last segment (either separator), cut at 22 with …', () => {
    expect(folderName(['', 'a', 'b', 'app'].join('/'))).toBe('app');
    expect(folderName(['C:', 'code', 'app', ''].join('\\'))).toBe('app');
    expect(cutFolder('a'.repeat(22))).toBe('a'.repeat(22));
    expect(cutFolder('a'.repeat(23))).toBe(`${'a'.repeat(21)}…`);
    expect([...cutFolder('a'.repeat(40))]).toHaveLength(22);
    expect(folderOfRepo(null, new Map())).toBe(A_FOLDER);
  });
});

describe('luna 825: today’s grant as ONE (content.todays_grant)', () => {
  const R2 = `sha256:${'c'.repeat(64)}`;
  const st = standingStatusOf({
    standing: {
      built: true,
      active: [
        { grantId: 'g1', tuples: ['mode.loosen:auto-edits', 'permission:always', 'voice.widen'], repos: [REPO], expiresAt: '2026-10-20T21:00:00.000Z', uses: 2 },
        { grantId: 'g2', tuples: ['mode.loosen:auto-work'], repos: [R2], expiresAt: '2026-10-20T20:00:00.000Z', uses: 3 },
      ],
    },
  });
  it('the union of what they cover (per repo), uses summed, the earliest end, every grant id for Revoke', () => {
    const t = todaysGrantOf(st)!;
    expect(t.grantIds).toEqual(['g1', 'g2']);
    expect(t.uses).toBe(5);
    expect(t.expiresAt).toBe('2026-10-20T20:00:00.000Z');
    expect(t.tuples).toEqual(['mode.loosen:auto-edits', 'permission:always', 'voice.widen', 'mode.loosen:auto-work']);
    expect(t.reposByTuple.get('mode.loosen:auto-work')).toEqual([R2]);
    expect(todaysGrantCovers(t, new Map([[R2, 'web']]))).toEqual(['switched a folder to auto-edits', 'made an "always" rule', 'opened the mic past Talk (Dictate, Send word, Pieces)', 'switched web to auto-work']);
    // Mika 825: every repo tuple names its folder (the settings line has no trailing '· in <folder>')
    expect(todaysGrantCovers(t, new Map([[REPO, 'app'], [R2, 'web']]))).toEqual(['switched app to auto-edits', 'made an "always" rule in app', 'opened the mic past Talk (Dictate, Send word, Pieces)', 'switched web to auto-work']);
    expect(todaysGrantOf(standingStatusOf({ standing: { built: true, active: [] } }))).toBeNull();
  });
  it('a repo tuple covers only the repos its grant names; a session with no repo is never covered', () => {
    expect(grantCoversFor(st, R2).has('mode.loosen:auto-work')).toBe(true);
    expect(grantCoversFor(st, REPO).has('mode.loosen:auto-work')).toBe(false);
    expect(grantCoversFor(st, null).has('mode.loosen:auto-edits')).toBe(false);
    expect(grantCoversFor(st, null).has('voice.widen')).toBe(true);
  });
  it('the add-on asks for the auto-work tuple in this repo only', () => {
    expect(autoWorkGrantRequest(REPO)).toEqual({ kind: 'request.grant.standing', payload: { tuples: ['mode.loosen:auto-work'], repos: [REPO] } });
  });
});

describe('standing feed: the once-a-day offer', () => {
  const v = (active = false, pending: string | null = null) => ({ built: true, active: active ? standingStatusOf(live).active : [], pendingCardId: pending });
  it('offered at the first presence-needing card of the day with no live grant, never twice a day', () => {
    expect(shouldOffer(['strictness'], v(), null, '2026-10-20')).toBe(true);
    expect(shouldOffer(['permission'], v(), '2026-10-19', '2026-10-20')).toBe(true);
    expect(shouldOffer(['strictness'], v(), '2026-10-20', '2026-10-20')).toBe(false);
    expect(shouldOffer(['strictness'], v(true), null, '2026-10-20')).toBe(false);
    expect(shouldOffer(['strictness'], v(false, 'card:x'), null, '2026-10-20')).toBe(false);
    expect(shouldOffer(['gate-class', 'install', 'fallback'], v(), null, '2026-10-20')).toBe(false); // never-standing kinds never offer
    expect(shouldOffer(['strictness'], { ...v(), built: false }, null, '2026-10-20')).toBe(false); // an older kernel
    expect(dayKey(new Date(2026, 9, 20, 23, 59))).toBe('2026-10-20');
  });
  it('the requests: every tuple for the focused repo; revoke by grantId', () => {
    // Aegis 8.2.4 M5: the default bundle leaves out mode.loosen:auto-work; it is added only on an explicit opt-in
    expect(grantRequest(REPO)).toEqual({ kind: 'request.grant.standing', payload: { tuples: STANDING_TUPLES.filter((t) => t !== 'mode.loosen:auto-work'), repos: [REPO] } });
    expect(grantRequest(REPO).payload.tuples).not.toContain('mode.loosen:auto-work');
    expect(grantRequest(REPO, { autoWork: true }).payload.tuples).toEqual([...STANDING_TUPLES.filter((t) => t !== 'mode.loosen:auto-work'), 'mode.loosen:auto-work']);
    expect(grantRequest(null).payload.repos).toEqual([]);
    expect(revokeRequest(G)).toEqual({ kind: 'request.grant.standing.revoke', payload: { grantId: G } });
  });
});

describe('standing feed: the page wiring (source read)', () => {
  const feed = readFileSync(path.join(ROOT, 'src', 'ui', 'standing-feed.ts'), 'utf8');
  const app = readFileSync(path.join(ROOT, 'src', 'ui', 'app.ts'), 'utf8');
  it('offer and Revoke send only on a trusted gesture; the offer files the request and focuses the grant card, never approves it', () => {
    expect(feed).toMatch(/function makeStanding\(e: MouseEvent\): void \{\s*if \(!e\.isTrusted/);
    expect(feed).toMatch(/onPress: makeStanding/);
    expect(feed).toMatch(/revoke\.addEventListener\('click', \(e\) => \{[\s\S]{0,120}if \(!e\.isTrusted/);
    expect(feed).toContain('void request(grantRequest(d.focusRepo()), true);');
    // luna 825: both entries file through request(); it focuses the grant card, never decides it
    expect(feed).toMatch(/async function request\(req: GrantReq, trusted: boolean\): Promise<boolean> \{\s*if \(!trusted/);
    expect(feed).toMatch(/c\.call<Record<string, unknown>>\('log\.append', req\);[\s\S]{0,200}if \(r\.pending === true && typeof r\.cardId === 'string'\) \{\s*d\.focusCard\(r\.cardId\);/);
    // Mika binding: the opt-in key's request names the repo its face names, captured when the key is drawn
    expect(feed).toMatch(/const repo = v\.repo;[\s\S]{0,600}onPress: \(e\) => void request\(grantRequest\(repo, \{ autoWork: true \}\), e\.isTrusted\)/);
    expect(feed).not.toMatch(/'approve'/); // founder decision with Aegis: a toast never decides a card
    expect(feed).toContain("closeLabel: 'Not today'");
    // Mika #5: the offer names what is granted, no vague "these" / "they"
    expect(OFFER_LEAD).toBe("Let Gnomon handle today's approvals?");
    expect(feed).toContain('const OFFER_TEXT = `${OFFER_LEAD} ` + \'One password now: mode switches, "always" rules, voice and same-build restarts then notify you instead of asking, until the screen locks\';');
    expect(feed).toContain("kind: i.kind === 'joined' ? 'warn' : 'info'");
  });
  it('Mika 825: Revoke settles every request and says what happened (a partial failure is not "not revoked")', () => {
    expect(revokeOutcome(2, 0)).toBeNull();
    expect(revokeOutcome(2, 2)).toBe('the grant was not revoked');
    expect(revokeOutcome(1, 1, 'the kernel refused')).toBe('the kernel refused');
    expect(revokeOutcome(3, 1)).toBe('revoked 2 of 3 grants; 1 still on');
    expect(revokeOutcome(2, 1, 'not found')).toBe('revoked 1 of 2 grants; 1 still on: not found');
    expect(feed).toContain("Promise.allSettled(ids.map((id) => c.call('log.append', revokeRequest(id))))");
    expect(app).toContain("Promise.allSettled(grantIds.split(' ').filter(Boolean).map((id) => c.call('log.append', revokeRequest(id))))");
    expect(feed + app).not.toMatch(/Promise\.all\([^)]*revokeRequest/);
  });
  it('app.ts mounts the module once and forwards live rows and status reads (a minimal mount)', () => {
    expect(app.match(/mountStandingFeed\(/g)).toHaveLength(1);
    expect(app).toContain('standingFeed.row(r);');
    expect(app).toContain('standingFeed.repaint();');
  });
});
