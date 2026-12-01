/**
 * #session-names, 8.2:session-hide (TD-2026-11-28-897; Aegis item 2 conditions 1-6): the human's
 * request.session.hide{hsid, hidden}. Owner only (NOT_FOUND for anyone else), refused while live through the
 * supervisor's own state, a repeat is a no-op, a later session.open clears it, the fold survives a replay, the hidden
 * entry goes with its evicted owner, and session.hidden never reaches the mod feed. The socket path, status and a real
 * kernel restart are in socket-abi.test.ts; the CLI form is at the end.
 */
import { withoutClickDelta } from '../../gnomon-contracts/test/click-delta.js';
import { withoutSessionPanelDelta } from '../../gnomon-contracts/test/session-panel-delta.js';
import { withoutRuleRekeyDelta } from '../../gnomon-contracts/test/rule-rekey-delta.js';
import { withoutApprovals824Delta } from '../../gnomon-contracts/test/approvals-824-delta.js';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KernelLog, SoftwareEd25519Signer, KeyRing } from '../src/kernel/log/index.js';
import { SessionNames, SESSION_NAME_SEED_KINDS, SESSION_NAMES_CAP, sessionLive, type NameRow, type RenameAsker } from '../src/kernel/supervisor/session-names.js';
import { RpcRefusal } from '../src/kernel/socket/rpc.js';
import { FEED_BACKLOG_KINDS, FEED_KINDS, FEED_USAGE_KINDS } from '../src/kernel/modhost/feed.js';
import { HSID, HSID2, HUMAN, KERNEL } from './desk-fixtures.js';
import { startDaemon, kernelPrincipalOf } from '../src/kernel/lifecycle/index.js';
import { loadDevHome, provisionDevHome } from '../src/cli/dev-home.js';
import { recordKernelPub } from '../src/kernel/identity/index.js';
import { openKernelLog } from '../src/kernel/testing.js';
import { runSessionCommand } from '../src/cli/session-cli.js';
import { tempHome } from './daemon-helpers.js';

const GUI: RenameAsker = { connId: 'conn:01J00000000000000000000000', principal: HUMAN, principalClass: 'human', credential: 'gui' };
const OTHER = 'p:zzzzzzzz/other';
const open = (hsid: string, by: string, principal = KERNEL): NameRow => ({ kind: 'session.open', principal, session: hsid, payload: { hsid, by, cwd: '/tmp/x' } });
const hiddenRow = (hsid: string, hidden: boolean, principal = KERNEL): NameRow => ({ kind: 'session.hidden', principal, session: hsid, payload: { hsid, hidden } });
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const hsidN = (n: number): string => {
  let t = '';
  for (let i = 0; i < 6; i++, n = Math.floor(n / 32)) t = CROCKFORD[n % 32] + t;
  return `hsid:v1:01K${'0'.repeat(17)}${t}`;
};

function rig(live: Set<string> = new Set()) {
  const written: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  // Aegis N-2: as in the daemon, the fold sees a committed row through onCommit only (here: the append itself)
  const names: SessionNames = new SessionNames({ kernelPrincipal: KERNEL, append: async (kind, payload) => { written.push({ kind, payload }); names.observe({ kind, principal: KERNEL, payload }); }, isLive: (h) => live.has(h) });
  names.seed([open(HSID, HUMAN), open(HSID2, OTHER)]);
  return { names, written, live };
}
async function refusal(p: Promise<unknown>): Promise<RpcRefusal> {
  const e = await p.then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(RpcRefusal);
  return e as RpcRefusal;
}

describe('#session-names hide: the request', () => {
  it('writes request.session.hide then session.hidden; hiddenFor shows it; hidden:false brings it back', async () => {
    const t = rig();
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: true })).toEqual({ hsid: HSID, hidden: true, changed: true });
    expect(t.written).toEqual([
      { kind: 'request.session.hide', payload: { hsid: HSID, hidden: true } },
      { kind: 'session.hidden', payload: { hsid: HSID, hidden: true } },
    ]);
    expect(t.names.isHidden(HSID)).toBe(true);
    expect(t.names.hiddenFor(HUMAN)).toEqual([HSID]);
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: false })).toEqual({ hsid: HSID, hidden: false, changed: true });
    expect(t.written.at(-1)).toEqual({ kind: 'session.hidden', payload: { hsid: HSID, hidden: false } });
    expect(t.names.hiddenFor(HUMAN)).toEqual([]);
  });
  it('a repeat is a no-op: nothing is written, changed:false (hide twice, restore a shown session)', async () => {
    const t = rig();
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: false })).toEqual({ hsid: HSID, hidden: false, changed: false });
    expect(t.written).toEqual([]);
    await t.names.hide(GUI, { hsid: HSID, hidden: true });
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: true })).toEqual({ hsid: HSID, hidden: true, changed: false });
    expect(t.written).toHaveLength(2);
  });
  it("another principal's session and an unknown hsid are NOT_FOUND (owner only); nothing is written", async () => {
    const t = rig();
    expect((await refusal(t.names.hide(GUI, { hsid: HSID2, hidden: true }))).refusal.code).toBe('NOT_FOUND');
    expect((await refusal(t.names.hide({ ...GUI, credential: 'device' }, { hsid: HSID2, hidden: false }))).refusal.code).toBe('NOT_FOUND');
    expect((await refusal(t.names.hide(GUI, { hsid: 'hsid:v1:01J000000000000000000000ZZ', hidden: true }))).refusal.code).toBe('NOT_FOUND');
    expect(t.written).toEqual([]);
    expect(t.names.hiddenFor(OTHER)).toEqual([]);
  });
  it('human only, on a gui or device connection', async () => {
    const t = rig();
    for (const a of [{ ...GUI, principalClass: 'agent' }, { ...GUI, principalClass: 'mod' }, { ...GUI, credential: 'read-token' }, { ...GUI, credential: undefined }, { ...GUI, principal: undefined }]) {
      expect((await refusal(t.names.hide(a, { hsid: HSID, hidden: true }))).refusal.code).toBe('FORBIDDEN');
    }
    expect(t.written).toEqual([]);
  });
  it('a closed payload: {hsid, hidden:boolean}, nothing else', async () => {
    const t = rig();
    for (const p of [{ hsid: HSID, hidden: true, by: 'x' }, { hsid: HSID, hidden: 'yes' }, { hsid: HSID }, { hsid: 'nope', hidden: true }, { hidden: true }, [], 'x', null]) {
      expect((await refusal(t.names.hide(GUI, p))).refusal.code, JSON.stringify(p)).toBe('BAD_REQUEST');
    }
    expect(t.written).toEqual([]);
  });
  it('Aegis 1: a LIVE session is refused (UNSUPPORTED, why live) and nothing is written; once it ends it hides at once; restoring a live one is fine', async () => {
    const t = rig(new Set([HSID]));
    const e = await refusal(t.names.hide(GUI, { hsid: HSID, hidden: true }));
    expect(e.refusal.code).toBe('UNSUPPORTED');
    expect(e.refusal.data).toMatchObject({ reason: 'live', why: 'live' });
    expect(t.written).toEqual([]);
    expect(t.names.isHidden(HSID)).toBe(false);
    t.live.delete(HSID); // Stop and remove: the session ended
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: true })).toMatchObject({ changed: true });
    t.live.add(HSID);
    expect(await t.names.hide(GUI, { hsid: HSID, hidden: false })).toMatchObject({ changed: true });
  });
  it('Aegis 1: with no liveness callback every session counts as live (never trust an unknown)', async () => {
    const names = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined });
    names.seed([open(HSID, HUMAN)]);
    expect((await refusal(names.hide(GUI, { hsid: HSID, hidden: true }))).refusal.data).toMatchObject({ why: 'live' });
  });
  it('Aegis 2: the race, a session that went live between the check and the append, is taken back and refused', async () => {
    const live = new Set<string>();
    const written: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const names: SessionNames = new SessionNames({
      kernelPrincipal: KERNEL,
      isLive: (h) => live.has(h),
      append: async (kind, payload) => {
        written.push({ kind, payload });
        names.observe({ kind, principal: KERNEL, payload });
        if (kind === 'request.session.hide') live.add(HSID); // a resume lands while the hide is being written
      },
    });
    names.seed([open(HSID, HUMAN)]);
    expect((await refusal(names.hide(GUI, { hsid: HSID, hidden: true }))).refusal.data).toMatchObject({ why: 'live' });
    expect(written.map((w) => [w.kind, w.payload.hidden])).toEqual([['request.session.hide', true], ['session.hidden', true], ['session.hidden', false]]);
    expect(names.isHidden(HSID)).toBe(false);
  });
  it('Aegis N-2: hide() folds nothing itself (onCommit is the only path); a failed take-back append is reported by name, never thrown past the refusal', async () => {
    const quiet = new SessionNames({ kernelPrincipal: KERNEL, isLive: () => false, append: async () => undefined });
    quiet.seed([open(HSID, HUMAN)]);
    expect(await quiet.hide(GUI, { hsid: HSID, hidden: true })).toMatchObject({ changed: true });
    expect(quiet.isHidden(HSID)).toBe(false); // no row committed, so nothing folded
    const live = new Set<string>();
    const errs: Array<[string, unknown]> = [];
    const names = new SessionNames({
      kernelPrincipal: KERNEL,
      isLive: (h) => live.has(h),
      onError: (e, d) => void errs.push([e, d]),
      append: async (kind, payload) => {
        if (kind === 'request.session.hide') live.add(HSID);
        if (kind === 'session.hidden' && payload.hidden === false) throw new Error('disk full');
      },
    });
    names.seed([open(HSID, HUMAN)]);
    const e = await refusal(names.hide(GUI, { hsid: HSID, hidden: true }));
    expect(e.refusal.data).toMatchObject({ why: 'live' });
    expect(errs).toEqual([['hide.takeback-failed', { hsid: HSID }]]);
  });
  it('sessionLive: starting (Aegis I-1), running and stopping are live; exited, null (orphaned or unknown) are not', () => {
    expect(sessionLive('starting')).toBe(true);
    expect(['running', 'stopping'].map(sessionLive)).toEqual([true, true]);
    expect(['exited', null, undefined, 'failed'].map(sessionLive)).toEqual([false, false, false, false]);
  });
});

describe('#session-names hide: the fold', () => {
  it('Aegis 2: a later kernel session.open on the hsid (a resume, a respawn) clears hidden', () => {
    const n = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined });
    n.seed([open(HSID, HUMAN), hiddenRow(HSID, true)]);
    expect(n.isHidden(HSID)).toBe(true);
    n.observe(open(HSID, HUMAN));
    expect(n.isHidden(HSID)).toBe(false);
    expect(n.hiddenFor(HUMAN)).toEqual([]);
  });
  it("only the kernel's rows count; a malformed row and an unowned hsid are ignored; the last row wins", () => {
    const n = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined });
    n.seed([
      open(HSID, HUMAN),
      hiddenRow(HSID, true, 'p:agent/claude'),
      { kind: 'session.hidden', principal: KERNEL, payload: { hsid: HSID, hidden: 'true' } },
      hiddenRow(HSID2, true), // no session.open for it: no owner, never hidden
    ]);
    expect(n.isHidden(HSID)).toBe(false);
    expect(n.isHidden(HSID2)).toBe(false);
    n.seed([hiddenRow(HSID, true), hiddenRow(HSID, false), hiddenRow(HSID, true)]);
    expect(n.hiddenFor(HUMAN)).toEqual([HSID]);
    // Aegis 5: status.sessionsHidden is the asker's own sessions only
    n.seed([open(HSID2, OTHER), hiddenRow(HSID2, true)]);
    expect(n.hiddenFor(HUMAN)).toEqual([HSID]);
    expect(n.hiddenFor(OTHER)).toEqual([HSID2]);
  });
  it('Aegis 4, the owner-cap edge: the hidden entry is evicted WITH its owner, so it comes back (the safe direction)', () => {
    const n = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined });
    n.seed([open(HSID, HUMAN), hiddenRow(HSID, true)]);
    const rows: NameRow[] = [];
    for (let i = 1; i < SESSION_NAMES_CAP; i++) rows.push(open(hsidN(i), HUMAN));
    n.seed(rows);
    expect(n.isHidden(HSID)).toBe(true); // exactly at the cap: still owned, still hidden
    n.observe(open(hsidN(SESSION_NAMES_CAP), HUMAN)); // one more: the oldest owner (HSID) falls out
    expect(n.isHidden(HSID)).toBe(false);
    expect(n.hiddenFor(HUMAN)).toEqual([]);
    // and a late hide row for the evicted hsid sets nothing (no owner)
    n.observe(hiddenRow(HSID, true));
    expect(n.isHidden(HSID)).toBe(false);
  });
  it('Aegis 5: session.hidden is not in the mod feed (live, backlog or usage kinds)', () => {
    for (const k of ['session.hidden', 'request.session.hide']) {
      expect(FEED_KINDS).not.toContain(k);
      expect(FEED_BACKLOG_KINDS).not.toContain(k);
      expect(FEED_USAGE_KINDS).not.toContain(k);
    }
  });
  it('survives a replay at boot: the rows go on a real kernel log; a fresh fold seeded from log.read has the last state', async () => {
    expect(SESSION_NAME_SEED_KINDS).toContain('session.hidden');
    const parent = mkdtempSync(path.join(os.tmpdir(), 'gnomon-hide-'));
    try {
      const home = path.join(parent, '.gnomon');
      mkdirSync(home, { mode: 0o700 });
      const signer = SoftwareEd25519Signer.generate();
      const log = KernelLog.open({ home, kernelPrincipal: KERNEL, signer });
      const names = new SessionNames({ kernelPrincipal: KERNEL, isLive: () => false, append: (kind, payload, ids) => log.append({ kind, principal: KERNEL, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined) });
      log.onCommit((e) => names.observe(e)); // the daemon's only fold path (Aegis N-2)
      for (const h of [HSID, HSID2]) {
        const row = open(h, HUMAN);
        await log.append({ kind: row.kind, principal: KERNEL, session: h, payload: row.payload as Record<string, unknown> });
        names.observe(row);
      }
      await names.hide(GUI, { hsid: HSID, hidden: true });
      await names.hide(GUI, { hsid: HSID2, hidden: true });
      await names.hide(GUI, { hsid: HSID2, hidden: false });
      // a payload outside the closed check never reaches the chain (checked at append)
      await expect(log.append({ kind: 'session.hidden', principal: KERNEL, session: HSID, payload: { hsid: HSID, hidden: 1 } })).rejects.toThrow();
      await expect(log.append({ kind: 'request.session.hide', principal: KERNEL, session: HSID, payload: { hsid: HSID } })).rejects.toThrow();
      await log.close();
      const again = KernelLog.open({ home, kernelPrincipal: KERNEL, signer });
      const fresh = new SessionNames({ kernelPrincipal: KERNEL, isLive: () => false, append: async () => undefined });
      const seed: NameRow[] = [];
      for (const v of again.read({ reader: { class: 'human' }, kinds: SESSION_NAME_SEED_KINDS })) if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, payload: v.event.payload });
      fresh.seed(seed);
      expect(fresh.hiddenFor(HUMAN)).toEqual([HSID]);
      expect(fresh.isHidden(HSID2)).toBe(false);
      // the restored fold knows the state: a repeat is a no-op, a restore works
      await expect(fresh.hide(GUI, { hsid: HSID, hidden: true })).resolves.toMatchObject({ changed: false });
      await expect(fresh.hide(GUI, { hsid: HSID, hidden: false })).resolves.toMatchObject({ changed: true });
      await again.close();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('gnomon session hide|unhide (the raw form)', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { stdin: process.stdin, stdout: { write: (x: string) => (out.push(x), true) }, stderr: { write: (x: string) => (err.push(x), true) } } };
  };
  it("removes and restores the human's session over the socket (an ended one); a repeat changes nothing; an unknown hsid and bad usage are refused", async () => {
    const t = tempHome('hd-');
    try {
      fs.mkdirSync(path.dirname(t.home), { recursive: true });
      const userHome = fs.realpathSync.native(path.dirname(t.home));
      const home = path.join(userHome, 'devhome');
      provisionDevHome(home, { userHome });
      const l = loadDevHome(home, { userHome });
      const K = kernelPrincipalOf(l.root);
      recordKernelPub(home, l.kernelKey.publicKeyPem);
      const ring = new KeyRing();
      ring.addEd25519(l.kernelKey.publicKeyPem);
      const log = openKernelLog({ home, kernelPrincipal: K, signer: l.kernel, keyRing: ring });
      await log.append({ kind: 'session.open', principal: K, session: HSID, payload: { hsid: HSID, by: l.device.principalId, cwd: '/tmp/x' } });
      await log.close();
      const d = await startDaemon({ home, idleMs: 60_000, kernelSigner: l.kernel, rootAuthority: l.root });
      try {
        const ok = io();
        // a previous boot's session: the supervisor holds no such live session, so it hides at once
        expect(await runSessionCommand(['hide', '--home', home, '--json', HSID], ok.io)).toBe(0);
        expect(JSON.parse(ok.out.join(''))).toEqual({ hsid: HSID, hidden: true, changed: true });
        const again = io();
        expect(await runSessionCommand(['hide', HSID, '--home', home], again.io)).toBe(0);
        expect(again.out.join('')).toContain('already removed');
        const back = io();
        expect(await runSessionCommand(['unhide', HSID, '--home', home], back.io)).toBe(0);
        expect(back.out.join('')).toContain('back in the sidebar');
        const kinds = [...d.log.read({ reader: { class: 'human' }, kinds: ['request.session.hide', 'session.hidden'] })].map((v) => (v.view === 'full' ? [v.event.kind, (v.event.payload as { hidden: boolean }).hidden] : null));
        expect(kinds).toEqual([['request.session.hide', true], ['session.hidden', true], ['request.session.hide', false], ['session.hidden', false]]);
        const unknown = io();
        expect(await runSessionCommand(['hide', HSID2, '--home', home], unknown.io)).toBe(1);
        expect(unknown.err.join('')).toContain('NOT_FOUND');
        const usage = io();
        expect(await runSessionCommand(['hide', '--home', home], usage.io)).toBe(64);
        expect(await runSessionCommand(['unhide', HSID, HSID2, '--home', home], io().io)).toBe(64);
      } finally {
        await d.shutdown('signal');
      }
    } finally {
      t.cleanup();
    }
  }, 60_000);
});

describe('8.2:session-hide: the one id move, inverted (Aegis N-5)', () => {
  it('removing exactly the item-2 delta from the descriptor gives back the released clientApiId; modAbiId and abiId did not move', async () => {
    const c = await import('@a-company/gnomon-contracts');
    const { ABI_ID } = await import('../src/kernel/socket/dispatch.js');
    const d = JSON.parse(JSON.stringify(c.CLIENT_API_DESCRIPTOR));
    // the delta: the descriptor key, the two kinds (list, reservation, closed payload), and the reason 'live'
    withoutApprovals824Delta(d); // 8.2.4:approvals (the 8.2.4 batch's second move) sits on top of everything: strip it first
    withoutRuleRekeyDelta(d); // 8.2:rule-rekey (the 8.2.4 batch's first move) sits on top of everything: strip it first
    withoutSessionPanelDelta(d); // 8.2:session-panel (folded into the same 8.2.3 move) sits on top: strip it first
    withoutClickDelta(d); // 8.2:click (8.2.3) moved the id once more on top: strip that delta first
    delete d.sessionHide;
    const ev = d.schemas['event.v1.schema.json'];
    ev['x-gnomon-kinds'] = ev['x-gnomon-kinds'].filter((k: string) => k !== 'request.session.hide' && k !== 'session.hidden');
    for (const m of ['x-gnomon-reserved-kinds', 'x-gnomon-kind-payloads']) for (const k of ['request.session.hide', 'session.hidden']) delete ev[m][k];
    const drop = (a: string[]): string[] => a.filter((r) => r !== 'live');
    d.additiveEnums['refusal.reason'] = drop(d.additiveEnums['refusal.reason']);
    const en = d.schemas['refusal.v1.schema.json'].properties.data.properties.reason;
    en.enum = drop(en.enum);
    expect(c.computeClientApiId(d)).toBe('sha256:e21ffbb2ca618808d3692028d0457a8bf1010f23698e56bd1dd3c115d60142ea');
    expect(c.CLIENT_API_ID).toBe('sha256:0af735877f9b2294c05bf79b3de76f5f92543950b771038d46da72629b89bbf5');
    expect(c.MOD_ABI_ID).toBe('sha256:fb9bd26ac5577300dee3d6dc9c3dbe1e5927eca0655e976d7f4f372c273d3f66');
    expect(ABI_ID).toBe('sha256:f54aa03625d414234bce961059fb6584a9acc31ea8b97b3dc28b9afa0db26a35');
  });
});

describe('8.2:session-hide: the daemon wires the hide to the live view, never to stateOf', () => {
  it('isLive is sessionLive(supervisor.liveStateOf(hsid)): stateOf says exited only once the exit path is done, which a hide must not wait for (Aegis I-2) and which never says starting (Aegis I-1)', () => {
    const src = fs.readFileSync(new URL('../src/kernel/lifecycle/daemon.ts', import.meta.url), 'utf8');
    expect(src).toContain('isLive: (hsid) => sessionLive(supervisor.liveStateOf(hsid)),');
  });
});
