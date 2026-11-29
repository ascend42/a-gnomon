/**
 * T-2026-11-29-008 / T-2026-11-29-006 (#gui-mod-setup, #gui-mods-panel): a mod server that NEEDS APPROVAL (a declared
 * write root with no pin; the kernel refuses to start it), the kernel's reason on the session line and the Mods row,
 * and a failure from before an approval reading "approved: starts in new sessions". Names and kernel words only.
 */
import { describe, expect, it } from 'vitest';
import { approveRequest, mcpText, modServerNotices, modsViewOf, noticeLines } from '../src/core/mods.js';
import type { MiniDoc, MiniEl } from '../src/core/render.js';
import { emptyUi, paintMods } from '../src/ui/mods-panel.js';

class FText {
  constructor(readonly data: string) {}
}
class FEl implements MiniEl {
  className = '';
  disabled = false;
  readonly attrs = new Map<string, string>();
  children: Array<FEl | FText> = [];
  constructor(readonly tag: string) {}
  appendChild(c: unknown): unknown {
    this.children.push(c as FEl | FText);
    return c;
  }
  removeChild(c: unknown): unknown {
    this.children = this.children.filter((x) => x !== c);
    return c;
  }
  get firstChild(): unknown {
    return this.children[0] ?? null;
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

const H = `sha256:${'9'.repeat(64)}`;
const mcp = (over: Record<string, unknown> = {}) => ({ server: 'gm_gnomon_neurons', overridden: true, configRequested: false, configurable: { command: true, args: true, env: ['NEURONS_VAULT'], secret: [] }, command: '/opt/homebrew/bin/node', args: ['main.js', 'mcp'], launch: 'ok', setup: [], setupPending: null, relayRefused: null, ...over });
const statusOf = (m: Record<string, unknown>) => ({ mods: { installed: [{ name: 'gnomon.neurons', publisher: 'gnomon', version: '1.2.0', description: null, tier: 'first-party', source: 'package', packageHash: H, dev: false, state: 'running', pausedWhy: null, uninstallRequested: false, mcp: mcp(m), offers: [], desk: { shown: 0, suppressed: 0, kept: 0 }, update: null }], available: [], catalog: { root: null } } });
const init = (at: string) => ({ kind: 'turn.event', at, payload: { line: JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'gm_gnomon_neurons', status: 'failed' }] }) } });
const bar = (m: Record<string, unknown>, at = '2026-11-29T17:00:00.000Z') => {
  const v = modsViewOf(statusOf(m));
  return noticeLines(modServerNotices(v, [init(at)]), v);
};
const NEEDS = { needsApproval: { folders: ['vault folder'], signIn: true } };

describe('the session line says the kernel reason (T-2026-11-29-008)', () => {
  it('needs approval: "neurons needs your approval for its vault folder · Approve in Mods"', () => {
    expect(bar(NEEDS)).toEqual([{ state: 'failed', text: 'neurons needs your approval for its vault folder ·', keys: [{ label: 'Approve in Mods', act: 'mods', mod: 'gnomon.neurons' }] }]);
  });
  it('needs approval with its card waiting: Show the card', () => {
    expect(bar({ ...NEEDS, setupPending: 'card:A1' })).toEqual([{ state: 'pending', text: 'neurons waits on its approval card in the stack ·', keys: [{ label: 'Show the card', act: 'card', cardId: 'card:A1' }] }]);
  });
  it('an EPERM under its write root: "neurons can\'t write its vault folder"', () => {
    expect(bar({ relayFailed: { cause: 'write-denied', code: 1, folder: 'vault folder' } })[0]).toMatchObject({ state: 'failed', text: "neurons can't write its vault folder ·", keys: [{ label: 'Open Mods', act: 'mods' }] });
  });
  it('any other exit: "neurons stopped as it started (exit code N); see Mods"', () => {
    expect(bar({ relayFailed: { cause: 'exited', code: 3, folder: null } })[0]!.text).toBe('neurons stopped as it started (exit code 3); see Mods ·');
  });
  it('a refusal: the kernel refused it (the row says why)', () => {
    expect(bar({ relayRefused: 'drive Vault isn\'t connected' })[0]!.text).toBe("neurons wasn't started; see Mods for why ·");
  });
  it('"Gnomon can\'t see why" only when the kernel has no reason', () => {
    expect(bar({})[0]!.text).toBe("neurons failed to start in this session · Gnomon can't see why from here ·");
    for (const m of [NEEDS, { relayFailed: { cause: 'exited', code: 1, folder: null } }, { relayRefused: 'x' }]) expect(JSON.stringify(bar(m))).not.toContain("can't see why");
  });
  it('a malformed cause from status is dropped, never shown raw', () => {
    expect(bar({ relayFailed: { cause: 'evil', code: 1 } })[0]!.text).toContain("can't see why");
    expect(bar({ needsApproval: { folders: ['/Users/x/neurons'], signIn: false } })[0]!.text).toBe('neurons needs your approval for its write folder ·');
  });
});

describe('stale state after an approval (T-2026-11-29-006)', () => {
  it('a session opened before the approval says "approved: starts in new sessions"', () => {
    expect(bar({ approvedAt: '2026-11-29T18:00:00.000Z' }, '2026-11-29T17:00:00.000Z')).toEqual([{ state: 'approved', text: 'neurons approved: starts in new sessions', keys: [] }]);
  });
  it('a session opened after it keeps its own failure', () => {
    expect(bar({ approvedAt: '2026-11-29T18:00:00.000Z' }, '2026-11-29T18:05:00.000Z')[0]!.text).toContain('failed to start');
    expect(bar({ approvedAt: '2026-11-29T18:00:00.000Z', relayFailed: { cause: 'exited', code: 1, folder: null } }, '2026-11-29T18:05:00.000Z')[0]!.text).toBe('neurons stopped as it started (exit code 1); see Mods ·');
  });
});

describe('the Mods row (T-2026-11-29-008)', () => {
  it('needs approval: the state in plain words and Approve…, which sends request.mod.setup{approve}', () => {
    const v = modsViewOf(statusOf(NEEDS));
    expect(mcpText(v.installed[0]!)).toBe('gm_gnomon_neurons · needs your approval: its vault folder and git sign-in · your launch override');
    const body = new FEl('div');
    paintMods(fdoc, body, v, emptyUi());
    const key = body.all().find((e) => e.attrs.get('data-mod-act') === 'approve');
    expect(key?.text).toBe('Approve…');
    expect(key?.attrs.get('data-mod-name')).toBe('gnomon.neurons');
    expect(approveRequest('gnomon.neurons')).toEqual({ kind: 'request.mod.setup', payload: { approve: 'gnomon.neurons' } });
  });
  it('no Approve… while its card waits, nor when it needs nothing', () => {
    for (const m of [{ ...NEEDS, setupPending: 'card:A1' }, {}]) {
      const body = new FEl('div');
      paintMods(fdoc, body, modsViewOf(statusOf(m)), emptyUi());
      expect(body.all().some((e) => e.attrs.get('data-mod-act') === 'approve')).toBe(false);
    }
  });
  it("the last failed start's cause is on the row", () => {
    const body = new FEl('div');
    paintMods(fdoc, body, modsViewOf(statusOf({ relayFailed: { cause: 'write-denied', code: 1, folder: 'vault folder' } })), emptyUi());
    expect(body.text).toContain("last start: can't write its vault folder");
  });
});

describe('review fixes (Mika, Aegis L1 / L2)', () => {
  const keyOf = (m: Record<string, unknown>, ui = emptyUi()) => {
    const body = new FEl('div');
    paintMods(fdoc, body, modsViewOf(statusOf(m)), ui);
    return { body, key: body.all().find((e) => e.attrs.get('data-mod-act') === 'approve') };
  };
  it('a busy Approve… reads "Approve…", never "Approve……"', () => {
    const ui = emptyUi();
    ui.busy.add('approve:gnomon.neurons');
    expect(keyOf(NEEDS, ui).key?.text).toBe('Approve…');
  });
  it('a waiting approval card is said on the row', () => {
    expect(mcpText(modsViewOf(statusOf({ ...NEEDS, setupPending: 'card:A1' })).installed[0]!)).toBe('gm_gnomon_neurons · needs your approval: its vault folder and git sign-in · an approval card waits · your launch override');
  });
  it('the row says "last start: stopped (exit code N)"', () => {
    expect(keyOf({ relayFailed: { cause: 'exited', code: 2, folder: null } }).body.text).toContain('last start: stopped (exit code 2)');
  });
  it('L1: a folder the card cannot grant: the row and bar say why, and no Approve…', () => {
    const blocked = { needsApproval: { folders: ['vault folder'], signIn: true, blocked: { env: 'NEURONS_VAULT', folder: 'vault folder' }, declined: false } };
    expect(mcpText(modsViewOf(statusOf(blocked)).installed[0]!)).toBe("gm_gnomon_neurons · its vault folder (NEURONS_VAULT) isn't a folder Gnomon can grant: choose another in Mods · your launch override");
    expect(keyOf(blocked).key).toBeUndefined();
    expect(bar(blocked)[0]).toMatchObject({ text: "neurons: its vault folder (NEURONS_VAULT) isn't a folder Gnomon can grant: choose another in Mods ·", keys: [{ label: 'Open Mods' }] });
    expect(bar({ needsApproval: { folders: ['vault folder'], blocked: { env: '/Users/x', folder: 'x' } } })[0]!.text).toBe('neurons needs your approval for its vault folder ·');
  });
  it('L2: a declined card: "approval declined" with Approve…, and the bar says so', () => {
    const declined = { needsApproval: { folders: ['vault folder'], signIn: true, blocked: null, declined: true } };
    expect(mcpText(modsViewOf(statusOf(declined)).installed[0]!)).toBe('gm_gnomon_neurons · approval declined: its vault folder and git sign-in · your launch override');
    expect(keyOf(declined).key?.text).toBe('Approve…');
    expect(bar(declined)[0]).toMatchObject({ text: "neurons wasn't started: you declined its approval ·", keys: [{ label: 'Approve in Mods' }] });
  });
});
